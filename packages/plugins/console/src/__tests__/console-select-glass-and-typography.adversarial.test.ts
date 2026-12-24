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
  type ApogeeUiLocale,
  type HostLocaleState,
  type PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  FontSyncState,
  MotionTier,
  RecommendedFontStatus,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  type SurfaceOptions,
} from '@apogee/soft-glass';
import {
  AnimatedNumber,
  RangeRow,
  Select,
  mountShadowSolid,
  type SelectOption,
} from '@apogee/ui-kit';
import consolePlugin from '../index';
import { getConsoleMessages } from '../i18n';
import { WorkbenchTab } from '../tabs/WorkbenchTab';

const CONSOLE_HOST_ID = 'apogee-console-host';
const TOKENS_CSS_PATH = path.resolve(import.meta.dirname, '../../../../ui-kit/src/tokens.css');
const UI_KIT_TSX_PATH = path.resolve(import.meta.dirname, '../../../../ui-kit/src/index.tsx');
const CONSOLE_CSS_PATH = path.resolve(import.meta.dirname, '../console.css');
const CONSOLE_INDEX_TSX_PATH = path.resolve(import.meta.dirname, '../index.tsx');
const CONSOLE_TABS_DIR = path.resolve(import.meta.dirname, '../tabs');

// ---------------------------------------------------------------------------
// Balanced CSS parser & LightningCSS helpers (raw + minified verification)
// ---------------------------------------------------------------------------

interface CssDecl {
  readonly prop: string;
  readonly value: string;
}

interface ParsedCssRule {
  readonly selector: string;
  readonly normalizedSelector: string;
  readonly selectorParts: readonly string[];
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
    .replace(/\s*>\s*/g, ' > ')
    .replace(/=(["'])([A-Za-z0-9_-]+)\1\]/g, '=$2]');
}

function splitTopLevelSelectors(selector: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      const part = normalizeSelector(selector.slice(start, i));
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = normalizeSelector(selector.slice(start));
  if (tail) parts.push(tail);
  return parts;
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
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === ';' && depthParen === 0) {
      pushChunk(body.slice(start, i));
      start = i + 1;
    }
  }
  pushChunk(body.slice(start));
  return decls;
}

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
          selectorParts: splitTopLevelSelectors(header),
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

function findMatchingRules(
  rules: readonly ParsedCssRule[],
  exactNormalizedSelector: string,
  opts?: { topLevelOnly?: boolean }
): ParsedCssRule[] {
  const target = normalizeSelector(exactNormalizedSelector);
  return rules.filter((r) => {
    if (opts?.topLevelOnly && r.atRuleChain.length > 0) return false;
    return r.selectorParts.includes(target);
  });
}

function isTransparentCssValue(value: string | undefined): boolean {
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

function isNearTransparentCompositorTrigger(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  if (v === '#ffffff01' || v === '#fff01') return true;
  const rgbaMatch = /^rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*(0?\.\d+)\s*\)$/.exec(v);
  if (rgbaMatch) {
    const alpha = Number.parseFloat(rgbaMatch[1]);
    return Number.isFinite(alpha) && alpha > 0 && alpha <= 0.01;
  }
  const modernRgbMatch = /^rgb\(\s*255\s+255\s+255\s*\/\s*(0?\.\d+|\d+(?:\.\d+)?%)\s*\)$/.exec(v);
  if (modernRgbMatch) {
    const raw = modernRgbMatch[1];
    const alpha = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
    return Number.isFinite(alpha) && alpha > 0 && alpha <= 0.01;
  }
  return false;
}

function hasZeroInset(rule: ParsedCssRule): boolean {
  const inset = getDecl(rule, 'inset');
  if (inset && /^(?:0(?:px)?(?:\s+0(?:px)?){0,3})$/.test(inset.trim())) {
    return true;
  }
  const sides = ['top', 'right', 'bottom', 'left'] as const;
  return sides.every((s) => /^0(?:px)?$/.test((getDecl(rule, s) ?? '').trim()));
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

// ---------------------------------------------------------------------------
// Test harness & DOM/WebGL2 mock helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides?: {
  source?: WallpaperSource;
  motion?: MotionTier;
  i18nEnabled?: boolean;
  i18nLocale?: string;
  localizeSwarm?: boolean;
  readabilityVeil?: number;
  glassVeilRelief?: number;
  masterIntensity?: number;
  pureWhiteLight?: boolean;
}): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: overrides?.motion ?? 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: overrides?.masterIntensity ?? 1.65,
      pureWhiteLight: overrides?.pureWhiteLight ?? false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: overrides?.source ?? { kind: 'aurora-ripple' },
      readabilityVeil: overrides?.readabilityVeil ?? 0,
      glassVeilRelief: overrides?.glassVeilRelief ?? 0,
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
  return {
    effectiveLocale: opts?.effectiveLocale ?? uiLocale,
    uiLocale,
    officialEnabled: opts?.officialEnabled ?? false,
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
    flushAll(maxSteps = 12) {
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

function useFakeJsTimers(): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
}

function createHarness(
  initialConfig: ApogeeConfig,
  opts?: {
    hostLocale?: HostLocaleState;
    autoApplyPatch?: boolean;
    wallpaperStatus?: Partial<WallpaperStatus>;
    recommendedFonts?: readonly RecommendedFontStatus[];
    fontSyncState?: FontSyncState | null;
    platform?: DaemonCapabilities['platform'];
  }
) {
  let config = initialConfig;
  let localeState = opts?.hostLocale ?? makeHostLocale('en', { officialEnabled: false });
  let fontSyncState: FontSyncState | null = opts?.fontSyncState ?? null;
  let capabilities: DaemonCapabilities = {
    platform: opts?.platform ?? 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    recommendedFonts: [...(opts?.recommendedFonts ?? [])],
  };
  let wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
    ...opts?.wallpaperStatus,
  };

  const stateListeners = new Set<() => void>();
  const fontSyncListeners = new Set<(st: FontSyncState) => void>();
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const perf = { state: 'active' } as unknown as PerfGovernor;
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
    getAdaptivePalette: () => null,
    getTelemetry: () => ({
      contextTokens: 2048,
      contextLimit: 200000,
      cacheHitPct: 68.0,
      activeModel: 'gemini-pro',
      quota5h: null,
      quotaWeekly: null,
      daemonRssKb: 11264,
    }),
    getHostLocale: () => localeState,
    getFontSyncState: () => fontSyncState,
    onFontSyncStatus: (fn, signal) => {
      fontSyncListeners.add(fn);
      signal?.addEventListener('abort', () => fontSyncListeners.delete(fn), { once: true });
      return () => fontSyncListeners.delete(fn);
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
    setWallpaperStatus(next: Partial<WallpaperStatus>) {
      wallpaperStatus = { ...wallpaperStatus, ...next };
    },
    setRecommendedFonts(next: readonly RecommendedFontStatus[]) {
      capabilities = { ...capabilities, recommendedFonts: [...next] };
    },
    emitFontSyncStatus(next: FontSyncState) {
      fontSyncState = next;
      for (const fn of Array.from(fontSyncListeners)) fn(next);
    },
    setHostLocale(next: HostLocaleState) {
      localeState = next;
    },
    emitStateChange,
    dispose() {
      stateListeners.clear();
      fontSyncListeners.clear();
      lifecycle.dispose();
      domHub.dispose();
      fontLoader.dispose();
    },
  };
}

function toggleConsoleShortcut(raf: ReturnType<typeof installManualRaf>): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'a',
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  raf.flushAll();
}

function openConsole(raf: ReturnType<typeof installManualRaf>): ShadowRoot {
  toggleConsoleShortcut(raf);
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

function dispatchKey(target: EventTarget, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(ev);
  return ev;
}

function dispatchPointerDown(target: EventTarget): Event {
  const ev = new Event('pointerdown', {
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(ev);
  return ev;
}

function mockRect(
  el: Element,
  rect: { top: number; left: number; width: number; height: number }
): void {
  const full = {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  };
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => full,
  });
}

function setupViewport(width = 1440, height = 900): void {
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

function installWebGL2And2dCanvasMock() {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let dataUrlSeq = 0;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    const canvas = this;
    if (type === 'webgl2') {
      if (ctx2dByCanvas.has(canvas)) return null;
      const existing = glByCanvas.get(canvas);
      if (existing) return existing;
      let nextUniformId = 1;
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
        createShader: vi.fn(() => ({}) as WebGLShader),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({}) as WebGLProgram),
        attachShader: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        deleteProgram: vi.fn(),
        createVertexArray: vi.fn(() => ({}) as WebGLVertexArrayObject),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        createBuffer: vi.fn(() => ({}) as WebGLBuffer),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        createTexture: vi.fn(() => ({}) as WebGLTexture),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        texImage2D: vi.fn(),
        deleteTexture: vi.fn(),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),
        getUniformLocation: vi.fn(
          () => ({ id: nextUniformId++ }) as unknown as WebGLUniformLocation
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
      glByCanvas.set(canvas, gl);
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
        save: vi.fn(),
        restore: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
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
      ctx2dByCanvas.set(canvas, ctx2d);
      return ctx2d;
    }
    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`mock-select-plate-${dataUrlSeq}`)}`;
  });

  return {
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

interface AttachRecord {
  readonly engine: SoftGlassEngine;
  readonly el: HTMLElement;
  readonly opts: SurfaceOptions | undefined;
}

function spyAttachSurfaceWithRects(
  rectForEl?: (el: HTMLElement) => { top: number; left: number; width: number; height: number }
) {
  const records: AttachRecord[] = [];
  const origAttach = SoftGlassEngine.prototype.attachSurface;
  const spy = vi
    .spyOn(SoftGlassEngine.prototype, 'attachSurface')
    .mockImplementation(function (this: SoftGlassEngine, el, opts) {
      if (rectForEl) {
        mockRect(el, rectForEl(el));
      } else if (el.classList.contains('ap-select-menu-glass-plate')) {
        mockRect(el, { top: 280, left: 1056, width: 346, height: 180 });
      } else {
        mockRect(el, { top: 58, left: 1030, width: 398, height: 830 });
      }
      records.push({ engine: this, el, opts });
      return origAttach.call(this, el, opts);
    });
  return {
    records,
    getLatestEngine(): SoftGlassEngine | null {
      return records.length > 0 ? records[records.length - 1].engine : null;
    },
    restore() {
      spy.mockRestore();
    },
  };
}

function extractFilterIdFromElement(el: HTMLElement): string | null {
  const raw =
    el.style.backdropFilter ||
    el.style.getPropertyValue('backdrop-filter') ||
    el.style.getPropertyValue('-webkit-backdrop-filter') ||
    '';
  const match = /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/.exec(raw);
  return match ? match[1] : null;
}

// ---------------------------------------------------------------------------
// Adversarial Black-Box Test Suite
// ---------------------------------------------------------------------------

describe('Adversarial Black-Box: Console Select Tier-2 Soft Glass, Anti-Nesting Guard & Typography Contract', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  const solidDisposers: Array<() => void> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;
  let canvasMock: ReturnType<typeof installWebGL2And2dCanvasMock> | null = null;

  const rawTokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
  const minTokensCss = minifyCss('tokens.css', rawTokensCss);
  const rawConsoleCss = fs.readFileSync(CONSOLE_CSS_PATH, 'utf8');
  const minConsoleCss = minifyCss('console.css', rawConsoleCss);

  beforeEach(() => {
    setupViewport(1440, 900);
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    raf = installManualRaf();
    canvasMock = installWebGL2And2dCanvasMock();
  });

  afterEach(() => {
    for (const dispose of solidDisposers.splice(0)) dispose();
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.useRealTimers();
    canvasMock?.restore();
    canvasMock = null;
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  // =========================================================================
  // 1. Non-Nested Overlapping Tier-2 Soft Glass on Console Select Dropdown
  // =========================================================================
  describe('1. Non-Nested Overlapping Tier-2 Soft Glass on Console Select Dropdown', () => {
    it('mounts .ap-popover-layer as a non-nested sibling of .ap-rail, attaches Tier-2 leaf-plate Soft Glass under Console ShadowRoot TreeScope with exact params/options, and cleanly cycles 1 -> 2 -> 1 across every close vector', () => {
      useFakeJsTimers();
      const attachSpy = spyAttachSurfaceWithRects();
      try {
        const h = createHarness(
          makeConfig({
            motion: 'off',
            i18nEnabled: true,
            i18nLocale: 'en',
            localizeSwarm: true,
          }),
          {
            hostLocale: makeHostLocale('en', { officialEnabled: false }),
            autoApplyPatch: true,
          }
        );
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        const shadow = openConsole(raf!);
        selectTab(shadow, 2);

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
        const trigger = shadow.querySelector<HTMLButtonElement>('button.ap-select[role="combobox"]')!;
        expect(rail).not.toBeNull();
        expect(popoverLayer).not.toBeNull();
        expect(trigger).not.toBeNull();

        // Structural non-nesting contract: .ap-popover-layer is immediate sibling of .ap-rail
        expect(rail.nextElementSibling).toBe(popoverLayer);
        expect(rail.contains(popoverLayer)).toBe(false);
        expect(popoverLayer.closest('[data-apogee-glass-host]')).toBeNull();

        const engine = attachSpy.getLatestEngine()!;
        expect(engine).not.toBeNull();
        expect(getSharedSoftGlassRefCount(document)).toBe(1);
        expect(engine.getSurfaceCount()).toBe(1);

        // ShadowRoot TreeScope SVG <defs> isolation (zero Light DOM SVG defs for Console)
        const shadowSvgDefs = shadow.querySelector('svg[data-apogee-owned="1"] defs');
        expect(shadowSvgDefs, 'Console Soft Glass SVG <defs> must live in ShadowRoot TreeScope').not.toBeNull();
        expect(document.querySelector('svg[data-apogee-owned="1"]')).toBeNull();

        const verifyOpenSelectGlass = (stageLabel: string) => {
          const menuHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
          expect(menuHost, `${stageLabel}: .ap-select-menu-host must mount inside .ap-popover-layer`).not.toBeNull();
          expect(popoverLayer.contains(menuHost)).toBe(true);
          expect(menuHost.getAttribute('data-apogee-soft-glass')).toBe('1');
          expect(menuHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
          expect(
            menuHost.parentElement?.closest('[data-apogee-glass-host]'),
            `${stageLabel}: zero ancestor [data-apogee-glass-host] above .ap-select-menu-host`
          ).toBeNull();

          const menuPlate = menuHost.querySelector<HTMLElement>(':scope > .ap-select-menu-glass-plate')!;
          const menuListbox = menuHost.querySelector<HTMLElement>(':scope > .ap-select-menu[role="listbox"]')!;
          expect(menuPlate, `${stageLabel}: direct child .ap-select-menu-glass-plate required`).not.toBeNull();
          expect(menuListbox, `${stageLabel}: direct child .ap-select-menu[role="listbox"] required`).not.toBeNull();
          expect(menuPlate.getAttribute('data-apogee-owned')).toBe('1');
          expect(menuPlate.getAttribute('data-apogee-glass-plate')).toBe('1');
          expect(menuPlate.getAttribute('data-apogee-glass-attached')).toBe('1');
          expect(menuPlate.getRootNode()).toBe(shadow);

          // Shared SoftGlassEngine incremented 1 -> 2 and registered exact surface options
          expect(engine.getSurfaceCount(), `${stageLabel}: active surface count must be 2`).toBe(2);
          const lastAttach = attachSpy.records[attachSpy.records.length - 1];
          expect(lastAttach.el).toBe(menuPlate);
          expect(lastAttach.opts?.shape).toEqual({ kind: 'rect' });
          expect(lastAttach.opts?.params?.cornerRadius).toBe(12);
          expect(lastAttach.opts?.params?.squircleExponent).toBe(2.0);
          expect(lastAttach.opts?.viewportCulling).toBe(false);
          expect(lastAttach.opts?.pointLightLayer).toBe('local-underlay');

          // Per-TreeScope SVG filter verification inside Console ShadowRoot
          const filterId = extractFilterIdFromElement(menuPlate);
          expect(filterId, `${stageLabel}: plate backdrop-filter must reference ShadowRoot filterId`).not.toBeNull();
          expect(
            shadow.querySelector(`svg[data-apogee-owned="1"] defs filter#${CSS.escape(filterId!)}`),
            `${stageLabel}: referenced <filter> must exist inside Console ShadowRoot <defs>`
          ).not.toBeNull();
          expect(document.querySelector('svg[data-apogee-owned="1"]')).toBeNull();

          return { menuHost, menuPlate, menuListbox, filterId: filterId! };
        };

        const verifyCleanClose = (
          stageLabel: string,
          detached: { menuHost: HTMLElement; menuPlate: HTMLElement; filterId: string }
        ) => {
          expect(popoverLayer.querySelector('.ap-select-menu-host'), `${stageLabel}: host removed`).toBeNull();
          expect(popoverLayer.querySelector('canvas.sg-point-light-local'), `${stageLabel}: zero dangling canvas`).toBeNull();
          expect(engine.getSurfaceCount(), `${stageLabel}: active surface count back to 1`).toBe(1);
          expect(detached.menuHost.hasAttribute('data-apogee-soft-glass'), `${stageLabel}: stale soft-glass attr`).toBe(false);
          expect(detached.menuHost.hasAttribute('data-apogee-glass-host'), `${stageLabel}: stale glass-host attr`).toBe(false);
          expect(detached.menuPlate.hasAttribute('data-apogee-glass-attached'), `${stageLabel}: stale attached attr`).toBe(false);
          expect(
            shadow.querySelector(`svg[data-apogee-owned="1"] defs filter#${CSS.escape(detached.filterId)}`),
            `${stageLabel}: unused Select <filter> detached from live ShadowRoot <defs>`
          ).toBeNull();
        };

        // Close Vector 1: Option pick (new value)
        trigger.click();
        const open1 = verifyOpenSelectGlass('option-pick-new');
        open1.menuListbox
          .querySelector<HTMLButtonElement>('[role="option"][data-value="ja"]')!
          .click();
        verifyCleanClose('option-pick-new', open1);

        // Close Vector 2: Option pick (already-selected value)
        trigger.click();
        const open2 = verifyOpenSelectGlass('option-pick-same');
        open2.menuListbox
          .querySelector<HTMLButtonElement>('[role="option"][data-value="ja"]')!
          .click();
        verifyCleanClose('option-pick-same', open2);

        // Close Vector 3: Escape key (on trigger, option, and window)
        for (const [label, getTarget] of [
          ['escape-trigger', () => trigger],
          ['escape-option', () => popoverLayer.querySelector<HTMLElement>('[role="option"]')!],
          ['escape-window', () => window],
        ] as const) {
          trigger.click();
          const opened = verifyOpenSelectGlass(label);
          dispatchKey(getTarget(), 'Escape');
          verifyCleanClose(label, opened);
          expect(rail.isConnected).toBe(true);
        }

        // Close Vector 4: Outside pointerdown (Shadow DOM header + Light DOM document.body)
        const header = shadow.querySelector<HTMLElement>('.ap-header')!;
        trigger.click();
        const open4a = verifyOpenSelectGlass('outside-shadow-header');
        dispatchPointerDown(header);
        verifyCleanClose('outside-shadow-header', open4a);

        trigger.click();
        const open4b = verifyOpenSelectGlass('outside-light-body');
        dispatchPointerDown(document.body);
        verifyCleanClose('outside-light-body', open4b);

        // Close Vector 5: Ancestor .ap-body scroll
        const body = shadow.querySelector<HTMLElement>('.ap-body')!;
        trigger.click();
        const open5 = verifyOpenSelectGlass('ancestor-body-scroll');
        body.dispatchEvent(new Event('scroll', { bubbles: false }));
        verifyCleanClose('ancestor-body-scroll', open5);
        vi.advanceTimersByTime(700);

        // Close Vector 6: Trigger toggle click & Tab key
        trigger.click();
        const open6a = verifyOpenSelectGlass('trigger-toggle');
        trigger.click();
        verifyCleanClose('trigger-toggle', open6a);

        trigger.click();
        const open6b = verifyOpenSelectGlass('tab-close');
        dispatchKey(trigger, 'Tab');
        verifyCleanClose('tab-close', open6b);
      } finally {
        attachSpy.restore();
      }
    });

    it('mounts canvas.sg-point-light-local strictly between .ap-select-menu-glass-plate (z-index: -2) and .ap-select-menu (z-index: 0) without altering .ap-rail.children, and cleans it on close', () => {
      const attachSpy = spyAttachSurfaceWithRects((el) =>
        el.classList.contains('ap-select-menu-glass-plate')
          ? { top: 280, left: 1056, width: 346, height: 180 }
          : { top: 58, left: 1030, width: 398, height: 830 }
      );
      try {
        const h = createHarness(makeConfig({ motion: 'precision', i18nEnabled: true }), {
          hostLocale: makeHostLocale('en', { officialEnabled: false }),
          autoApplyPatch: true,
        });
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        const shadow = openConsole(raf!);
        selectTab(shadow, 2);

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        const railPlate = rail.querySelector<HTMLElement>(':scope > .ap-rail-glass-plate')!;
        const railInner = rail.querySelector<HTMLElement>(':scope > .ap-rail-inner')!;
        const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
        const trigger = shadow.querySelector<HTMLButtonElement>('button.ap-select')!;

        const engine = attachSpy.getLatestEngine()!;
        engine.setPointLightCursor(1190, 200, true, true);

        const railLocalCanvas = railPlate.nextElementSibling as HTMLCanvasElement | null;
        expect(railLocalCanvas).not.toBeNull();
        expect(railLocalCanvas!.tagName).toBe('CANVAS');
        expect(railLocalCanvas!.classList.contains('sg-point-light-local')).toBe(true);
        expect(Array.from(rail.children)).toEqual([railPlate, railLocalCanvas, railInner]);

        // Open Select dropdown and illuminate cursor across BOTH overlapping surfaces
        trigger.click();
        expect(engine.getSurfaceCount()).toBe(2);

        const menuHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
        expect(menuHost, '.ap-select-menu-host must mount inside .ap-popover-layer').not.toBeNull();
        const menuPlate = menuHost.querySelector<HTMLElement>(':scope > .ap-select-menu-glass-plate')!;
        const menuListbox = menuHost.querySelector<HTMLElement>(':scope > .ap-select-menu[role="listbox"]')!;

        engine.setPointLightCursor(1200, 350, true, true);
        raf!.flushAll();

        const menuLocalCanvas = menuPlate.nextElementSibling as HTMLCanvasElement | null;
        expect(
          menuLocalCanvas,
          'canvas.sg-point-light-local must mount immediately after .ap-select-menu-glass-plate'
        ).not.toBeNull();
        expect(menuLocalCanvas!.tagName).toBe('CANVAS');
        expect(menuLocalCanvas!.classList.contains('sg-point-light-local')).toBe(true);
        expect(menuLocalCanvas!.getAttribute('data-apogee-owned')).toBe('1');
        expect(menuLocalCanvas!.style.zIndex).toBe('-1');
        expect(menuLocalCanvas).not.toBe(railLocalCanvas);

        // Exact child stacking order inside .ap-select-menu-host: [plate(-2), localCanvas(-1), listbox(0)]
        expect(Array.from(menuHost.children)).toEqual([menuPlate, menuLocalCanvas, menuListbox]);
        // .ap-rail child stacking order MUST remain strictly untouched
        expect(Array.from(rail.children)).toEqual([railPlate, railLocalCanvas, railInner]);

        // Live optical config patch (pureWhiteLight / masterIntensity), dark<->light scheme switch,
        // and window resize while open all preserve surface count & exact child stacking order
        h.ctx.patchConfig({
          softGlass: { masterIntensity: 2.2, pureWhiteLight: true },
        });
        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.style.colorScheme = 'light';
        h.emitStateChange();
        window.dispatchEvent(new Event('resize'));
        engine.setPointLightCursor(1210, 360, true, true);
        expect(engine.getSurfaceCount()).toBe(2);
        expect(Array.from(menuHost.children)).toEqual([menuPlate, menuLocalCanvas, menuListbox]);
        expect(Array.from(rail.children)).toEqual([railPlate, railLocalCanvas, railInner]);
        document.documentElement.removeAttribute('data-theme');
        document.documentElement.style.colorScheme = '';

        // Close Select -> local canvas removed, zero dangling canvases, rail remains intact
        dispatchKey(window, 'Escape');
        expect(popoverLayer.querySelector('.ap-select-menu-host')).toBeNull();
        expect(menuLocalCanvas!.isConnected).toBe(false);
        expect(shadow.querySelectorAll('canvas.sg-point-light-local')).toHaveLength(1);
        expect(shadow.querySelector('canvas.sg-point-light-local')).toBe(railLocalCanvas);
        expect(Array.from(rail.children)).toEqual([railPlate, railLocalCanvas, railInner]);
        expect(engine.getSurfaceCount()).toBe(1);

        // Subsequent cursor lighting throws zero errors after menu canvas teardown
        expect(() => engine.setPointLightCursor(1160, 220, true, true)).not.toThrow();
        expect(shadow.querySelectorAll('canvas.sg-point-light-local')).toHaveLength(1);
      } finally {
        attachSpy.restore();
      }
    });

    it('survives rapid open/close churn, tab switches while open, Console close (.ap-close / Escape / precision & reduced presence exit / mid-flight reopen), ac.abort() while open, and multi-plugin engine sharing with zero leaks', () => {
      useFakeJsTimers();
      const attachSpy = spyAttachSurfaceWithRects();
      try {
        // --- Part A: Rapid open/close churn + Tab switches while open ---
        {
          const h = createHarness(makeConfig({ motion: 'precision', i18nEnabled: true }), {
            hostLocale: makeHostLocale('en', { officialEnabled: false }),
            autoApplyPatch: true,
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          const shadow = openConsole(raf!);
          selectTab(shadow, 2);

          const engine = attachSpy.getLatestEngine()!;
          const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
          const body = shadow.querySelector<HTMLElement>('.ap-body')!;
          const getTrigger = () => shadow.querySelector<HTMLButtonElement>('button.ap-select')!;

          // 20 rapid open/close cycles mixing click, keyboard, outside pointerdown, and scroll
          for (let i = 0; i < 20; i += 1) {
            getTrigger().click();
            expect(engine.getSurfaceCount()).toBe(2);
            engine.setPointLightCursor(1180 + (i % 5) * 8, 340 + (i % 4) * 6, true, true);
            if (i % 4 === 0) {
              dispatchKey(window, 'Escape');
            } else if (i % 4 === 1) {
              dispatchPointerDown(document.body);
            } else if (i % 4 === 2) {
              body.dispatchEvent(new Event('scroll', { bubbles: false }));
            } else {
              getTrigger().click();
            }
            expect(engine.getSurfaceCount()).toBe(1);
            expect(popoverLayer.children).toHaveLength(0);
          }
          vi.advanceTimersByTime(1000);
          expect(shadow.querySelectorAll('canvas.sg-point-light-local').length).toBeLessThanOrEqual(1);

          // Tab switching while Select is open across Appearance (0), Stage (1), System (3)
          for (const targetTab of [0, 1, 3] as const) {
            selectTab(shadow, 2);
            getTrigger().click();
            const capturedHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
            const capturedPlate = capturedHost.querySelector<HTMLElement>('.ap-select-menu-glass-plate')!;
            engine.setPointLightCursor(1200, 350, true, true);
            expect(engine.getSurfaceCount()).toBe(2);

            selectTab(shadow, targetTab);
            expect(popoverLayer.querySelector('.ap-select-menu-host')).toBeNull();
            expect(popoverLayer.querySelector('canvas.sg-point-light-local')).toBeNull();
            expect(engine.getSurfaceCount()).toBe(1);
            expect(capturedHost.hasAttribute('data-apogee-soft-glass')).toBe(false);
            expect(capturedHost.hasAttribute('data-apogee-glass-host')).toBe(false);
            expect(capturedPlate.hasAttribute('data-apogee-glass-attached')).toBe(false);
          }

          // Reactive unmount of <Select> while open via i18n.enabled -> false AND officialEnabled -> true
          selectTab(shadow, 2);
          getTrigger().click();
          const capturedHostI18n = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
          const capturedPlateI18n = capturedHostI18n.querySelector<HTMLElement>('.ap-select-menu-glass-plate')!;
          engine.setPointLightCursor(1200, 350, true, true);
          expect(engine.getSurfaceCount()).toBe(2);

          h.ctx.patchConfig({ i18n: { ...h.ctx.getConfig().i18n, enabled: false } });
          expect(popoverLayer.querySelector('.ap-select-menu-host')).toBeNull();
          expect(popoverLayer.querySelector('canvas.sg-point-light-local')).toBeNull();
          expect(engine.getSurfaceCount()).toBe(1);
          expect(capturedHostI18n.hasAttribute('data-apogee-soft-glass')).toBe(false);
          expect(capturedHostI18n.hasAttribute('data-apogee-glass-host')).toBe(false);
          expect(capturedPlateI18n.hasAttribute('data-apogee-glass-attached')).toBe(false);

          h.ctx.patchConfig({ i18n: { ...h.ctx.getConfig().i18n, enabled: true } });
          getTrigger().click();
          expect(engine.getSurfaceCount()).toBe(2);
          h.setHostLocale(makeHostLocale('en', { officialEnabled: true }));
          h.emitStateChange();
          expect(popoverLayer.querySelector('.ap-select-menu-host')).toBeNull();
          expect(engine.getSurfaceCount()).toBe(1);
          h.setHostLocale(makeHostLocale('en', { officialEnabled: false }));
          h.emitStateChange();

          // Console close via .ap-close (realistic pointerdown + click) under motion: 'precision'
          selectTab(shadow, 2);
          getTrigger().click();
          engine.setPointLightCursor(1200, 350, true, true);
          expect(engine.getSurfaceCount()).toBe(2);
          const closeBtn = shadow.querySelector<HTMLButtonElement>('.ap-close')!;
          dispatchPointerDown(closeBtn);
          closeBtn.click();
          raf!.flushAll();
          vi.advanceTimersByTime(500);
          raf!.flushAll();
          expect(shadow.querySelector('.ap-rail')).toBeNull();
          expect(shadow.querySelector('.ap-popover-layer')).toBeNull();
          expect(engine.getSurfaceCount()).toBe(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(engine.isDisposed()).toBe(true);

          // Reopen Console -> Open Select -> Escape sequence (1: close Select, 2: blur combobox, 3: close Console)
          openConsole(raf!);
          selectTab(shadow, 2);
          const engine2 = attachSpy.getLatestEngine()!;
          expect(engine2.isDisposed()).toBe(false);
          expect(engine2.getSurfaceCount()).toBe(1);
          getTrigger().click();
          expect(engine2.getSurfaceCount()).toBe(2);

          dispatchKey(window, 'Escape'); // closes Select only
          expect(engine2.getSurfaceCount()).toBe(1);
          expect(shadow.querySelector('.ap-rail')).not.toBeNull();
          dispatchKey(window, 'Escape'); // blurs focused combobox trigger
          expect(shadow.querySelector('.ap-rail')).not.toBeNull();
          dispatchKey(window, 'Escape'); // closes Console (presence exit)
          raf!.flushAll();
          vi.advanceTimersByTime(500);
          raf!.flushAll();
          expect(shadow.querySelector('.ap-rail')).toBeNull();
          expect(engine2.getSurfaceCount()).toBe(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(engine2.isDisposed()).toBe(true);

          // Reopen Console -> Open Select -> Keyboard Alt+Shift+A presence exit with mid-flight reopen, then full exit
          openConsole(raf!);
          selectTab(shadow, 2);
          const engine3 = attachSpy.getLatestEngine()!;
          getTrigger().click();
          engine3.setPointLightCursor(1200, 350, true, true);
          expect(engine3.getSurfaceCount()).toBe(2);

          // Begin presence exit while Select is open (no preceding pointerdown)
          toggleConsoleShortcut(raf!);
          vi.advanceTimersByTime(50);
          // Interrupt exit mid-flight by reopening Console
          toggleConsoleShortcut(raf!);
          expect(shadow.querySelector('.ap-rail')).not.toBeNull();
          // Now close cleanly and allow full presence exit to complete
          toggleConsoleShortcut(raf!);
          vi.advanceTimersByTime(500);
          raf!.flushAll();
          expect(shadow.querySelector('.ap-rail')).toBeNull();
          expect(shadow.querySelector('.ap-popover-layer')).toBeNull();
          expect(engine3.getSurfaceCount()).toBe(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(engine3.isDisposed()).toBe(true);

          // ac.abort() while Select is open + local-underlay point-light + listbox scroll timer active
          openConsole(raf!);
          selectTab(shadow, 2);
          const engine4 = attachSpy.getLatestEngine()!;
          getTrigger().click();
          engine4.setPointLightCursor(1200, 350, true, true);
          shadow
            .querySelector<HTMLElement>('.ap-select-menu[role="listbox"]')!
            .dispatchEvent(new Event('scroll', { bubbles: false }));
          expect(engine4.getSurfaceCount()).toBe(2);

          expect(() => ac.abort()).not.toThrow();
          expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
          expect(engine4.getSurfaceCount()).toBe(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(engine4.isDisposed()).toBe(true);
          expect(vi.getTimerCount()).toBe(0);
          expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
        }

        // --- Part B: Console close while Select is open under motion: 'reduced' ---
        {
          const h = createHarness(makeConfig({ motion: 'reduced', i18nEnabled: true }), {
            hostLocale: makeHostLocale('en', { officialEnabled: false }),
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          const shadow = openConsole(raf!);
          selectTab(shadow, 2);
          const engine = attachSpy.getLatestEngine()!;

          shadow.querySelector<HTMLButtonElement>('button.ap-select')!.click();
          expect(engine.getSurfaceCount()).toBe(2);

          // Direct click on .ap-close without pointerdown under reduced motion
          shadow.querySelector<HTMLButtonElement>('.ap-close')!.click();
          raf!.flushAll();
          vi.advanceTimersByTime(400);
          raf!.flushAll();
          expect(shadow.querySelector('.ap-rail')).toBeNull();
          expect(engine.getSurfaceCount()).toBe(0);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(engine.isDisposed()).toBe(true);
          ac.abort();
        }

        // --- Part C: Coexistence with an external plugin holding shared SoftGlassEngine ---
        {
          const externalEngine = getSharedSoftGlassEngine(document);
          const externalPlate = document.createElement('div');
          document.body.appendChild(externalPlate);
          mockRect(externalPlate, { top: 0, left: 0, width: 320, height: 600 });
          const externalHandle = externalEngine.attachSurface(externalPlate, {
            shape: { kind: 'rect' },
            viewportCulling: false,
            pointLightLayer: 'local-underlay',
          });
          expect(getSharedSoftGlassRefCount(document)).toBe(1);
          expect(externalEngine.getSurfaceCount()).toBe(1);

          const h = createHarness(makeConfig({ motion: 'off', i18nEnabled: true }), {
            hostLocale: makeHostLocale('en', { officialEnabled: false }),
          });
          harnesses.push(h);
          const ac = new AbortController();
          controllers.push(ac);

          consolePlugin.mount(h.ctx, ac.signal);
          const shadow = openConsole(raf!);
          selectTab(shadow, 2);
          expect(getSharedSoftGlassRefCount(document)).toBe(2);
          expect(externalEngine.getSurfaceCount()).toBe(2);

          shadow.querySelector<HTMLButtonElement>('button.ap-select')!.click();
          expect(externalEngine.getSurfaceCount()).toBe(3);

          // Abort Console while Select is open: MUST release only Console's 2 surfaces & 1 refcount
          ac.abort();
          expect(externalEngine.isDisposed()).toBe(false);
          expect(getSharedSoftGlassRefCount(document)).toBe(1);
          expect(externalEngine.getSurfaceCount()).toBe(1);

          externalHandle.dispose();
          releaseSharedSoftGlassEngine(document);
          expect(getSharedSoftGlassRefCount(document)).toBe(0);
          expect(externalEngine.isDisposed()).toBe(true);
        }
      } finally {
        attachSpy.restore();
      }
    });
  });

  // =========================================================================
  // 2. Runtime Anti-Nesting Guard
  // =========================================================================
  describe('2. Runtime Anti-Nesting Guard', () => {
    it('strictly refuses to attach nested Soft Glass in live Console when .ap-popover-layer descends from .ap-rail[data-apogee-glass-host], descends from another [data-apogee-glass-host], carries [data-apogee-glass-host] itself, or is detached', () => {
      const attachSpy = spyAttachSurfaceWithRects();
      try {
        const h = createHarness(makeConfig({ motion: 'off', i18nEnabled: true }), {
          hostLocale: makeHostLocale('en', { officialEnabled: false }),
          autoApplyPatch: true,
        });
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        const shadow = openConsole(raf!);
        selectTab(shadow, 2);

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        const railInner = shadow.querySelector<HTMLElement>('.ap-rail-inner')!;
        const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
        const trigger = shadow.querySelector<HTMLButtonElement>('button.ap-select')!;
        const engine = attachSpy.getLatestEngine()!;
        expect(engine.getSurfaceCount()).toBe(1);

        const assertRefusedNestedGlass = (label: string, expectConnected: boolean) => {
          trigger.click();
          const menuHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
          const menuPlate = menuHost.querySelector<HTMLElement>('.ap-select-menu-glass-plate')!;
          expect(menuHost, `${label}: menuHost must still render`).not.toBeNull();
          expect(menuPlate, `${label}: menuPlate must exist`).not.toBeNull();
          expect(menuHost.isConnected, `${label}: connected state`).toBe(expectConnected);

          // Strict anti-nesting assertions
          expect(
            menuHost.hasAttribute('data-apogee-soft-glass'),
            `${label}: MUST NOT set data-apogee-soft-glass="1" on nested host`
          ).toBe(false);
          expect(
            menuHost.hasAttribute('data-apogee-glass-host'),
            `${label}: MUST NOT set data-apogee-glass-host on nested host`
          ).toBe(false);
          expect(
            menuPlate.hasAttribute('data-apogee-glass-attached'),
            `${label}: MUST NOT set data-apogee-glass-attached="1" on nested plate`
          ).toBe(false);
          expect(
            engine.getSurfaceCount(),
            `${label}: engine surface count must stay strictly 1 (never 2)`
          ).toBe(1);

          // Point-light must never attach a local-underlay canvas into refused menuHost
          engine.setPointLightCursor(1200, 350, true, true);
          expect(menuHost.querySelector('canvas.sg-point-light-local')).toBeNull();

          // Menu still closes cleanly without throwing or corrupting engine count
          dispatchKey(window, 'Escape');
          expect(popoverLayer.querySelector('.ap-select-menu-host')).toBeNull();
          expect(engine.getSurfaceCount()).toBe(1);
        };

        // Case A: Reparent .ap-popover-layer directly INSIDE .ap-rail-inner (descendant of .ap-rail[data-apogee-glass-host="leaf-plate"])
        railInner.appendChild(popoverLayer);
        expect(popoverLayer.closest('[data-apogee-glass-host]')).toBe(rail);
        assertRefusedNestedGlass('nested-inside-rail', true);

        // Case B: Wrap .ap-popover-layer inside deeply nested arbitrary [data-apogee-glass-host] containers
        // (both named "direct" and empty-string "" attribute value)
        for (const hostAttrVal of ['direct', ''] as const) {
          const outerHostWrapper = document.createElement('div');
          outerHostWrapper.setAttribute('data-apogee-glass-host', hostAttrVal);
          const midWrapper = document.createElement('div');
          outerHostWrapper.appendChild(midWrapper);
          rail.parentElement!.appendChild(outerHostWrapper);
          midWrapper.appendChild(popoverLayer);
          assertRefusedNestedGlass(`nested-inside-host-${hostAttrVal || 'empty'}`, true);
          rail.after(popoverLayer);
          outerHostWrapper.remove();
        }

        // Case C: Stamp [data-apogee-glass-host] directly on .ap-popover-layer
        popoverLayer.setAttribute('data-apogee-glass-host', 'leaf-plate');
        assertRefusedNestedGlass('popover-layer-itself-is-glass-host', true);
        popoverLayer.removeAttribute('data-apogee-glass-host');

        // Case D: Detach .ap-popover-layer from live DOM
        popoverLayer.remove();
        assertRefusedNestedGlass('detached-popover-layer', false);

        // Case E: Restoring .ap-popover-layer as a clean non-nested sibling re-enables Tier-2 Soft Glass cleanly
        rail.after(popoverLayer);
        trigger.click();
        const recoveredHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
        expect(recoveredHost.getAttribute('data-apogee-soft-glass')).toBe('1');
        expect(recoveredHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(
          recoveredHost
            .querySelector<HTMLElement>('.ap-select-menu-glass-plate')!
            .getAttribute('data-apogee-glass-attached')
        ).toBe('1');
        expect(engine.getSurfaceCount()).toBe(2);
        dispatchKey(window, 'Escape');
        expect(engine.getSurfaceCount()).toBe(1);
      } finally {
        attachSpy.restore();
      }
    });

    it('rendering <Select> or WorkbenchTab inline without a non-nested popoverHost inside a [data-apogee-glass-host] container never sets Soft Glass attributes and falls back cleanly to flat --ap-popover-bg', () => {
      const sampleOptions: readonly SelectOption[] = [
        { value: 'auto', label: 'Auto' },
        { value: 'en', label: 'English' },
        { value: 'zh-CN', label: '简体中文' },
      ];

      // 1. Standalone <Select> rendered with popoverHost={undefined} and popoverHost={() => null} inside [data-apogee-glass-host]
      for (const [label, popoverHost] of [
        ['popoverHost-undefined', undefined],
        ['popoverHost-returns-null', () => null],
      ] as const) {
        const ac = new AbortController();
        controllers.push(ac);

        const hostEl = mountShadowSolid(
          `apogee-test-inline-select-${label}`,
          '',
          () => {
            const glassAncestor = document.createElement('div');
            glassAncestor.setAttribute('data-apogee-glass-host', 'leaf-plate');
            const dispose = render(
              () =>
                Select({
                  options: sampleOptions,
                  value: 'en',
                  ariaLabel: 'Inline Select',
                  onChange: vi.fn(),
                  popoverHost,
                }),
              glassAncestor
            );
            solidDisposers.push(dispose);
            return glassAncestor;
          },
          ac.signal
        );

        const shadow = hostEl.shadowRoot!;
        const trigger = shadow.querySelector<HTMLButtonElement>('button.ap-select')!;
        trigger.click();

        const wrap = shadow.querySelector<HTMLElement>('.ap-select-wrap')!;
        const menuHost = wrap.querySelector<HTMLElement>(':scope > .ap-select-menu-host')!;
        const menuPlate = menuHost.querySelector<HTMLElement>(':scope > .ap-select-menu-glass-plate')!;
        expect(menuHost, `${label}: inline menuHost must render inside .ap-select-wrap`).not.toBeNull();
        expect(menuHost.closest('[data-apogee-glass-host]')).not.toBeNull();
        expect(menuHost.hasAttribute('data-apogee-soft-glass')).toBe(false);
        expect(menuHost.hasAttribute('data-apogee-glass-host')).toBe(false);
        expect(menuPlate.hasAttribute('data-apogee-glass-attached')).toBe(false);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        // Selecting an option still works cleanly in flat fallback mode
        menuHost.querySelector<HTMLButtonElement>('[role="option"][data-value="zh-CN"]')!.click();
        expect(wrap.querySelector('.ap-select-menu-host')).toBeNull();
      }

      // 2. WorkbenchTab rendered directly inside [data-apogee-glass-host] without popoverHost
      const h = createHarness(makeConfig({ motion: 'off', i18nEnabled: true }), {
        hostLocale: makeHostLocale('en', { officialEnabled: false }),
      });
      harnesses.push(h);
      const acWb = new AbortController();
      controllers.push(acWb);

      const wbHost = mountShadowSolid(
        'apogee-test-workbench-nested',
        '',
        () => {
          const glassAncestor = document.createElement('div');
          glassAncestor.setAttribute('data-apogee-glass-host', 'leaf-plate');
          const dispose = render(
            () =>
              WorkbenchTab({
                ctx: h.ctx,
                cfg: () => h.ctx.getConfig(),
                msg: () => getConsoleMessages('en'),
                hostLocale: () => makeHostLocale('en', { officialEnabled: false }),
                quickLocaleCodes: () => ['auto', 'en', 'zh-CN'],
                allLocaleCodes: () => ['auto', 'en', 'zh-CN', 'ja'],
                selectedLocaleValue: () => 'en',
                onApplyLocaleSelection: vi.fn(),
                onStopInputEvent: (e) => e.stopPropagation(),
              }),
            glassAncestor
          );
          solidDisposers.push(dispose);
          return glassAncestor;
        },
        acWb.signal
      );

      const wbShadow = wbHost.shadowRoot!;
      const wbTrigger = wbShadow.querySelector<HTMLButtonElement>('button.ap-select')!;
      wbTrigger.click();
      const wbMenuHost = wbShadow.querySelector<HTMLElement>('.ap-select-menu-host')!;
      const wbMenuPlate = wbMenuHost.querySelector<HTMLElement>('.ap-select-menu-glass-plate')!;
      expect(wbMenuHost).not.toBeNull();
      expect(wbMenuHost.hasAttribute('data-apogee-soft-glass')).toBe(false);
      expect(wbMenuHost.hasAttribute('data-apogee-glass-host')).toBe(false);
      expect(wbMenuPlate.hasAttribute('data-apogee-glass-attached')).toBe(false);
    });
  });

  // =========================================================================
  // 3. Typography Contract — Zero Redundant Monospace Across Console UI
  // =========================================================================
  describe('3. Typography Contract — Zero Redundant Monospace Across Console UI', () => {
    it('enforces zero .ap-mono across ALL 4 Console tabs (all Stage sources, error alerts, and Font Sync idle/downloading/failed states), keeps ap-tabular-num on numeric/diagnostic readouts, and retains .ap-font-sync-mirror for CLI snippets', () => {
      const missingFonts: readonly RecommendedFontStatus[] = [
        {
          id: 'noto-sans-sc',
          family: 'Noto Sans SC',
          source: 'missing',
          downloadMb: 12.4,
        },
        {
          id: 'maple-mono',
          family: 'Maple Mono',
          source: 'missing',
          downloadMb: 6.2,
        },
      ];

      const h = createHarness(
        makeConfig({
          motion: 'off',
          source: { kind: 'aurora-ripple' },
          i18nEnabled: true,
          i18nLocale: 'en',
        }),
        {
          hostLocale: makeHostLocale('en', { officialEnabled: false }),
          autoApplyPatch: true,
          recommendedFonts: missingFonts,
          platform: 'windows',
        }
      );
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);

      const assertNoApMonoAnywhere = (context: string) => {
        const monoNodes = Array.from(shadow.querySelectorAll('.ap-mono'));
        expect(
          monoNodes.map((n) => `${n.tagName}.${n.className}`),
          `${context}: zero elements may carry .ap-mono`
        ).toEqual([]);
      };

      const assertRangeReadouts = (context: string, expectedMinCount: number) => {
        const readouts = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-range-value'));
        expect(
          readouts.length,
          `${context}: expected at least ${expectedMinCount} .ap-range-value readouts`
        ).toBeGreaterThanOrEqual(expectedMinCount);
        for (const el of readouts) {
          expect(el.classList.contains('ap-mono'), `${context}: .ap-range-value must not have .ap-mono`).toBe(false);
          expect(el.classList.contains('ap-tabular-num'), `${context}: .ap-range-value must carry .ap-tabular-num`).toBe(true);
        }
      };

      // --- Tab 0: Appearance (Font Sync idle -> downloading -> failed) ---
      selectTab(shadow, 0);
      assertNoApMonoAnywhere('Appearance (font-sync idle)');
      assertRangeReadouts('Appearance', 1);

      const monoInput = shadow.querySelector<HTMLInputElement>('input.ap-input');
      expect(monoInput, 'Appearance mono family .ap-input must mount').not.toBeNull();
      expect(monoInput!.classList.contains('ap-mono')).toBe(false);

      const pillsIdle = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-font-sync-pill'));
      expect(pillsIdle).toHaveLength(2);
      for (const pill of pillsIdle) {
        expect(pill.classList.contains('ap-mono')).toBe(false);
      }

      // Font Sync downloading state -> renders .ap-font-sync-status
      h.emitFontSyncStatus({
        phase: 'downloading',
        activeFontId: 'noto-sans-sc',
        bytesDownloaded: 3 * 1024 * 1024,
        bytesTotal: 12 * 1024 * 1024,
        fonts: [...missingFonts],
      });
      assertNoApMonoAnywhere('Appearance (font-sync downloading)');
      const statusRow = shadow.querySelector<HTMLElement>('.ap-font-sync-status');
      expect(statusRow, '.ap-font-sync-status must render during downloading').not.toBeNull();
      expect(statusRow!.classList.contains('ap-mono')).toBe(false);

      // Font Sync failed state -> renders .ap-field-error AND literal CLI .ap-font-sync-mirror
      h.emitFontSyncStatus({
        phase: 'failed',
        activeFontId: 'noto-sans-sc',
        bytesDownloaded: 0,
        bytesTotal: 0,
        fonts: [...missingFonts],
        error: 'TLS handshake failed',
      });
      assertNoApMonoAnywhere('Appearance (font-sync failed)');
      const fontErr = shadow.querySelector<HTMLElement>('.ap-font-sync-card .ap-field-error');
      const cliMirror = shadow.querySelector<HTMLElement>('.ap-font-sync-mirror');
      expect(fontErr, 'font-sync .ap-field-error must render on failure').not.toBeNull();
      expect(fontErr!.classList.contains('ap-mono')).toBe(false);
      expect(cliMirror, '.ap-font-sync-mirror CLI snippet must render on failure').not.toBeNull();
      expect(cliMirror!.textContent).toContain('apogee-daemon fonts sync');

      // --- Tab 1: Stage across aurora-ripple, static-image, video-loop, wallpaper-engine-baked/live ---
      selectTab(shadow, 1);

      // Stage 1a: aurora-ripple
      assertNoApMonoAnywhere('Stage (aurora-ripple)');
      assertRangeReadouts('Stage (aurora-ripple)', 4);

      // Stage 1b: static-image with media error + readabilityVeil/glassVeilRelief
      h.setConfig(
        makeConfig({
          motion: 'off',
          source: { kind: 'static-image', path: 'C:\\Walls\\missing.avif' },
          readabilityVeil: 0.4,
          glassVeilRelief: 0.15,
        })
      );
      h.setWallpaperStatus({ lastError: 'File does not exist' });
      h.emitStateChange();
      assertNoApMonoAnywhere('Stage (static-image)');
      assertRangeReadouts('Stage (static-image)', 2);
      const staticInputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
      expect(staticInputs).toHaveLength(1);
      expect(staticInputs[0].classList.contains('ap-mono')).toBe(false);
      const staticErr = shadow.querySelector<HTMLElement>('.ap-field-error');
      expect(staticErr, 'Stage static-image .ap-field-error must mount').not.toBeNull();
      expect(staticErr!.classList.contains('ap-mono')).toBe(false);

      // Stage 1c: video-loop with error
      h.setConfig(
        makeConfig({
          motion: 'off',
          source: { kind: 'video-loop', path: 'C:\\Walls\\loop.mp4' },
          readabilityVeil: 0.25,
          glassVeilRelief: 0.1,
        })
      );
      h.setWallpaperStatus({ lastError: 'Unsupported video container' });
      h.emitStateChange();
      assertNoApMonoAnywhere('Stage (video-loop)');
      assertRangeReadouts('Stage (video-loop)', 2);
      const videoInputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
      expect(videoInputs).toHaveLength(1);
      expect(videoInputs[0].classList.contains('ap-mono')).toBe(false);
      const videoErr = shadow.querySelector<HTMLElement>('.ap-field-error');
      expect(videoErr).not.toBeNull();
      expect(videoErr!.classList.contains('ap-mono')).toBe(false);

      // Stage 1d: wallpaper-engine-baked (Workshop ID + Baked Video Path inputs)
      h.setConfig(
        makeConfig({
          motion: 'off',
          source: {
            kind: 'wallpaper-engine-baked',
            workshop_id: '2849103842',
            baked_video_path: 'C:\\Walls\\baked.mp4',
          },
          readabilityVeil: 0.2,
          glassVeilRelief: 0.05,
        })
      );
      h.setWallpaperStatus({ lastError: null });
      h.emitStateChange();
      assertNoApMonoAnywhere('Stage (wallpaper-engine-baked)');
      assertRangeReadouts('Stage (wallpaper-engine-baked)', 2);
      const weInputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
      expect(weInputs, 'WE baked mode renders Workshop ID + Baked Path .ap-input fields').toHaveLength(2);
      for (const inp of weInputs) {
        expect(inp.classList.contains('ap-mono')).toBe(false);
      }

      // Stage 1e: wallpaper-engine-live (Workshop ID input)
      h.setConfig(
        makeConfig({
          motion: 'off',
          source: {
            kind: 'wallpaper-engine-live',
            workshop_id: '2849103842',
            scene_title: 'Night Rain',
          },
        })
      );
      h.emitStateChange();
      assertNoApMonoAnywhere('Stage (wallpaper-engine-live)');
      const weLiveInputs = Array.from(shadow.querySelectorAll<HTMLInputElement>('input.ap-input'));
      expect(weLiveInputs).toHaveLength(1);
      expect(weLiveInputs[0].classList.contains('ap-mono')).toBe(false);

      // --- Tab 2: Workbench (closed & open Select) ---
      selectTab(shadow, 2);
      assertNoApMonoAnywhere('Workbench (Select closed)');
      shadow.querySelector<HTMLButtonElement>('button.ap-select')!.click();
      expect(shadow.querySelector('.ap-popover-layer [role="listbox"]')).not.toBeNull();
      assertNoApMonoAnywhere('Workbench (Select open)');
      dispatchKey(window, 'Escape');

      // --- Tab 3: System (all diagnostic .ap-kv-v rows across en / zh-CN / zh-TW) ---
      selectTab(shadow, 3);
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        h.setHostLocale(makeHostLocale(locale, { officialEnabled: false }));
        h.emitStateChange();
        assertNoApMonoAnywhere(`System (${locale})`);
        const kvValues = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-kv-v'));
        expect(
          kvValues.length,
          `SystemTab (${locale}) must render all 13 diagnostic .ap-kv-v rows`
        ).toBe(13);
        for (const kv of kvValues) {
          expect(kv.classList.contains('ap-mono'), `${locale}: .ap-kv-v must not carry .ap-mono`).toBe(false);
          expect(kv.classList.contains('ap-tabular-num'), `${locale}: .ap-kv-v must carry .ap-tabular-num`).toBe(true);
        }
      }
    });

    it('RangeRow and AnimatedNumber from @apogee/ui-kit default to ap-tabular-num without .ap-mono', () => {
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const [num, setNum] = createSignal(42.5);
      const rangeContainer = document.createElement('div');
      const animDefaultContainer = document.createElement('div');
      const animCustomContainer = document.createElement('div');
      mount.append(rangeContainer, animDefaultContainer, animCustomContainer);

      solidDisposers.push(
        render(
          () =>
            RangeRow({
              title: 'Intensity',
              valueLabel: '1.65',
              min: 0,
              max: 3,
              step: 0.05,
              value: 1.65,
              onChange: vi.fn(),
            }),
          rangeContainer
        ),
        render(
          () =>
            AnimatedNumber({
              get value() {
                return num();
              },
              decimals: 1,
              suffix: '%',
              motionTier: 'off',
            }),
          animDefaultContainer
        ),
        render(
          () =>
            AnimatedNumber({
              value: 128,
              class: 'custom-telemetry-stat',
              motionTier: 'off',
            }),
          animCustomContainer
        )
      );

      const rangeVal = mount.querySelector<HTMLElement>('.ap-range-value')!;
      expect(rangeVal).not.toBeNull();
      expect(rangeVal.classList.contains('ap-tabular-num')).toBe(true);
      expect(rangeVal.classList.contains('ap-mono')).toBe(false);

      const animSpans = Array.from(mount.querySelectorAll<HTMLElement>('span.ap-tabular-num')).filter(
        (el) => !el.classList.contains('ap-range-value')
      );
      expect(animSpans).toHaveLength(2);
      expect(animSpans[0].className).toBe('ap-tabular-num');
      expect(animSpans[0].classList.contains('ap-mono')).toBe(false);
      expect(animSpans[0].textContent).toBe('42.5%');

      expect(animSpans[1].classList.contains('ap-tabular-num')).toBe(true);
      expect(animSpans[1].classList.contains('custom-telemetry-stat')).toBe(true);
      expect(animSpans[1].classList.contains('ap-mono')).toBe(false);

      setNum(99.0);
      expect(animSpans[0].textContent).toBe('99.0%');
      expect(mount.querySelectorAll('.ap-mono')).toHaveLength(0);
    });
  });

  // =========================================================================
  // 4. Raw & LightningCSS-Minified CSS Invariants & Boundary Hygiene
  // =========================================================================
  describe('4. Raw & LightningCSS-Minified CSS Invariants (tokens.css & console.css)', () => {
    it.each([
      ['raw', rawTokensCss, rawConsoleCss],
      ['lightningcss-minified', minTokensCss, minConsoleCss],
    ])(
      '%s CSS enforces .ap-popover-layer stacking, Tier-2 Soft Glass Select host/plate/menu rules, zero backdrop-filter, and UI Sans vs CLI monospace typography',
      (_variant, tokensCss, consoleCss) => {
        // Zero backdrop-filter / -webkit-backdrop-filter anywhere in tokens.css or console.css
        expect(tokensCss).not.toMatch(/backdrop-filter/i);
        expect(consoleCss).not.toMatch(/backdrop-filter/i);

        const tokensRules = parseCssRules(tokensCss);
        const consoleRules = parseCssRules(consoleCss);

        // --- 4a. .ap-popover-layer & .ap-rail stacking invariant ---
        const railRule = findMatchingRules(consoleRules, '.ap-rail', { topLevelOnly: true })[0];
        const popoverLayerRule = findMatchingRules(consoleRules, '.ap-popover-layer', {
          topLevelOnly: true,
        })[0];
        const popoverChildRule = findMatchingRules(consoleRules, '.ap-popover-layer > *', {
          topLevelOnly: true,
        })[0];

        expect(railRule, '.ap-rail rule required').toBeDefined();
        expect(popoverLayerRule, '.ap-popover-layer rule required').toBeDefined();
        expect(popoverChildRule, '.ap-popover-layer > * rule required').toBeDefined();

        const railZ = Number(getDecl(railRule, 'z-index'));
        const popoverZ = Number(getDecl(popoverLayerRule, 'z-index'));
        expect(railZ).toBe(2147483001);
        expect(popoverZ).toBe(2147483002);
        expect(popoverZ).toBeGreaterThan(railZ);

        expect(getDecl(popoverLayerRule, 'position')).toBe('fixed');
        expect(hasZeroInset(popoverLayerRule), '.ap-popover-layer must have inset: 0').toBe(true);
        expect(getDecl(popoverLayerRule, 'pointer-events')).toBe('none');
        expect(getDecl(popoverChildRule, 'pointer-events')).toBe('auto');

        // --- 4b. .ap-select-menu-host Soft Glass & flat fallback rules ---
        const menuHostFlat = findMatchingRules(tokensRules, '.ap-select-menu-host', {
          topLevelOnly: true,
        })[0];
        expect(menuHostFlat, '.ap-select-menu-host flat fallback rule required').toBeDefined();
        expect(
          getDecl(menuHostFlat, 'background') ?? getDecl(menuHostFlat, 'background-color')
        ).toBe('var(--ap-popover-bg)');

        const menuHostGlass = findMatchingRules(
          tokensRules,
          '.ap-select-menu-host[data-apogee-soft-glass=1]',
          { topLevelOnly: true }
        )[0];
        expect(
          menuHostGlass,
          '.ap-select-menu-host[data-apogee-soft-glass="1"] rule required'
        ).toBeDefined();
        expect(
          isTransparentCssValue(
            getDecl(menuHostGlass, 'background') ?? getDecl(menuHostGlass, 'background-color')
          ),
          'Soft Glass select menu host background must be transparent'
        ).toBe(true);
        expect(
          isTransparentCssValue(getDecl(menuHostGlass, 'border-color')),
          'Soft Glass select menu host border-color must be transparent'
        ).toBe(true);
        expect(getDecl(menuHostGlass, 'box-shadow')).toBe('none');
        expect(getDecl(menuHostGlass, 'isolation')).toBe('auto');
        expect(getDecl(menuHostGlass, 'overflow')).toBe('visible');
        expect(getDecl(menuHostGlass, 'backdrop-filter')).toBeUndefined();
        expect(getDecl(menuHostGlass, '-webkit-backdrop-filter')).toBeUndefined();

        // --- 4c. .ap-select-menu-glass-plate compositor trigger & visibility toggle ---
        const menuPlateRule = findMatchingRules(tokensRules, '.ap-select-menu-glass-plate', {
          topLevelOnly: true,
        })[0];
        const menuPlateShownRule = findMatchingRules(
          tokensRules,
          '.ap-select-menu-host[data-apogee-soft-glass=1] > .ap-select-menu-glass-plate',
          { topLevelOnly: true }
        )[0];

        expect(menuPlateRule, '.ap-select-menu-glass-plate rule required').toBeDefined();
        expect(
          menuPlateShownRule,
          '.ap-select-menu-host[data-apogee-soft-glass="1"] > .ap-select-menu-glass-plate rule required'
        ).toBeDefined();

        expect(getDecl(menuPlateRule, 'display')).toBe('none');
        expect(getDecl(menuPlateRule, 'position')).toBe('absolute');
        expect(hasZeroInset(menuPlateRule), '.ap-select-menu-glass-plate must have inset: 0').toBe(
          true
        );
        expect(getDecl(menuPlateRule, 'z-index')).toBe('-2');
        expect(getDecl(menuPlateRule, 'pointer-events')).toBe('none');
        expect(getDecl(menuPlateRule, 'border-radius')).toBe('inherit');
        const plateBg =
          getDecl(menuPlateRule, 'background') ?? getDecl(menuPlateRule, 'background-color');
        expect(
          isNearTransparentCompositorTrigger(plateBg),
          `.ap-select-menu-glass-plate must enforce compositor alpha trigger (#ffffff01 / rgba(255,255,255,0.002)), got '${plateBg}'`
        ).toBe(true);
        expect(getDecl(menuPlateShownRule, 'display')).toBe('block');

        // --- 4d. .ap-select-menu stays transparent under Soft Glass (zero murky veil) ---
        const menuListRule = findMatchingRules(tokensRules, '.ap-select-menu', {
          topLevelOnly: true,
        })[0];
        expect(menuListRule, '.ap-select-menu rule required').toBeDefined();
        expect(getDecl(menuListRule, 'position')).toBe('relative');
        expect(getDecl(menuListRule, 'z-index')).toBe('0');
        expect(
          isTransparentCssValue(
            getDecl(menuListRule, 'background') ?? getDecl(menuListRule, 'background-color')
          ),
          '.ap-select-menu must stay transparent for crisp crystal refraction'
        ).toBe(true);

        // No rule in either stylesheet may paint a murky/opaque background onto .ap-select-menu
        for (const r of [...tokensRules, ...consoleRules]) {
          const targetsMenu = r.selectorParts.some(
            (part) => /(?:^|\s|>)(\.ap-select-menu)(?:$|\[|:)/.test(part) && !part.includes('::-webkit-scrollbar')
          );
          if (!targetsMenu) continue;
          const bg = getDecl(r, 'background') ?? getDecl(r, 'background-color');
          if (bg !== undefined) {
            expect(
              isTransparentCssValue(bg),
              `Rule '${r.selector}' must not apply non-transparent background '${bg}' to .ap-select-menu`
            ).toBe(true);
          }
        }

        // --- 4e. Typography contract (UI Sans + tabular-nums; CLI mirror stays mono) ---
        const rangeValueRule = findMatchingRules(tokensRules, '.ap-range-value', {
          topLevelOnly: true,
        })[0];
        expect(rangeValueRule).toBeDefined();
        expect(getDecl(rangeValueRule, 'font-family')).toBe('var(--ap-font-sans)');
        expect(getDecl(rangeValueRule, 'font-variant-numeric')).toBe('tabular-nums');

        const tabularRule = findMatchingRules(tokensRules, '.ap-tabular-num', {
          topLevelOnly: true,
        })[0];
        expect(tabularRule).toBeDefined();
        expect(getDecl(tabularRule, 'font-variant-numeric')).toBe('tabular-nums');
        expect(getDecl(tabularRule, 'font-family')).toBeUndefined();

        const inputRule = findMatchingRules(consoleRules, '.ap-input', { topLevelOnly: true })[0];
        expect(inputRule).toBeDefined();
        expect(getDecl(inputRule, 'font-family')).toBe('var(--ap-font-sans)');

        const fieldErrorRule = findMatchingRules(consoleRules, '.ap-field-error', {
          topLevelOnly: true,
        })[0];
        expect(fieldErrorRule).toBeDefined();
        expect(getDecl(fieldErrorRule, 'font-family')).toBe('var(--ap-font-sans)');

        const fontSyncPillRule = findMatchingRules(consoleRules, '.ap-font-sync-pill', {
          topLevelOnly: true,
        })[0];
        expect(fontSyncPillRule).toBeDefined();
        expect(getDecl(fontSyncPillRule, 'font-family')).toBe('var(--ap-font-sans)');
        expect(getDecl(fontSyncPillRule, 'font-variant-numeric')).toBe('tabular-nums');

        const fontSyncStatusRule = findMatchingRules(consoleRules, '.ap-font-sync-status', {
          topLevelOnly: true,
        })[0];
        expect(fontSyncStatusRule).toBeDefined();
        expect(getDecl(fontSyncStatusRule, 'font-family')).toBe('var(--ap-font-sans)');
        expect(getDecl(fontSyncStatusRule, 'font-variant-numeric')).toBe('tabular-nums');

        // Literal CLI mirror snippet MUST retain var(--ap-font-mono)
        const cliMirrorRule = findMatchingRules(consoleRules, '.ap-font-sync-mirror', {
          topLevelOnly: true,
        })[0];
        expect(cliMirrorRule, '.ap-font-sync-mirror rule required').toBeDefined();
        expect(getDecl(cliMirrorRule, 'font-family')).toBe('var(--ap-font-mono)');

        // Exhaustive check: NONE of the non-code UI selectors may declare var(--ap-font-mono) or monospace
        const forbiddenMonoSelectors = [
          '.ap-input',
          '.ap-range-value',
          '.ap-field-error',
          '.ap-font-sync-pill',
          '.ap-font-sync-status',
          '.ap-kv',
          '.ap-kv-v',
          '.ap-tabular-num',
          '.ap-select',
          '.ap-select-option',
        ];
        for (const r of [...tokensRules, ...consoleRules]) {
          const hitsUiSelector = r.selectorParts.some((part) =>
            forbiddenMonoSelectors.some((sel) =>
              new RegExp(`${sel.replace('.', '\\.')}(?:$|[\\s\\[:>+~])`).test(part)
            )
          );
          if (!hitsUiSelector) continue;
          const ff = getDecl(r, 'font-family') ?? getDecl(r, 'font') ?? '';
          expect(
            ff,
            `Rule '${r.selector}' must never declare var(--ap-font-mono) or monospace`
          ).not.toMatch(/--ap-font-mono|\bmonospace\b/i);
        }
      }
    );

    it('contains zero leaked raw host selectors in tokens.css, console.css, ui-kit, and console TSX sources', () => {
      // Construct boundary patterns dynamically so this test file itself stays selector-free.
      const hostTestIdRe = new RegExp(['data', 'testid'].join('-') + '\\s*=', 'i');
      const hostClassRe = new RegExp('(?:^|[^\\w-])\\.' + ['ag', 'y-'].join(''));

      const tabFiles = fs
        .readdirSync(CONSOLE_TABS_DIR)
        .filter((f) => /\.(ts|tsx)$/.test(f))
        .map((f) => path.join(CONSOLE_TABS_DIR, f));

      const targetFiles = [
        TOKENS_CSS_PATH,
        UI_KIT_TSX_PATH,
        CONSOLE_CSS_PATH,
        CONSOLE_INDEX_TSX_PATH,
        ...tabFiles,
      ];

      for (const filePath of targetFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        expect(content, `${path.basename(filePath)} must have zero raw host test-id selectors`).not.toMatch(
          hostTestIdRe
        );
        expect(content, `${path.basename(filePath)} must have zero raw host class selectors`).not.toMatch(
          hostClassRe
        );
      }
    });
  });
});
