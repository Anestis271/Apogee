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
  MotionTier,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import { Select, Tooltip, mountShadowSolid, type SelectOption } from '@apogee/ui-kit';
import consolePlugin from '../index';
import { getConsoleMessages } from '../i18n';

const CONSOLE_HOST_ID = 'apogee-console-host';
const TOKENS_CSS_PATH = path.resolve(import.meta.dirname, '../../../../ui-kit/src/tokens.css');
const CONSOLE_CSS_PATH = path.resolve(import.meta.dirname, '../console.css');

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
  opts?: { topLevelOnly?: boolean; insideSupportsNotWebkit?: boolean }
): ParsedCssRule[] {
  const target = normalizeSelector(exactNormalizedSelector);
  return rules.filter((r) => {
    if (opts?.topLevelOnly && r.atRuleChain.length > 0) return false;
    if (opts?.insideSupportsNotWebkit && !isSupportsNotWebkitScrollbar(r.atRuleChain)) return false;
    return r.selectorParts.includes(target);
  });
}

function isTransparentCssColor(value: string | undefined): boolean {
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

function isSupportsNotWebkitScrollbar(atRuleChain: readonly string[]): boolean {
  return atRuleChain.some((at) =>
    /^@supports\s+not\s+selector\(\s*::-webkit-scrollbar\s*\)$/i.test(at)
  );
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
// Console & DOM test harness helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides?: {
  source?: WallpaperSource;
  motion?: MotionTier;
  i18nEnabled?: boolean;
  i18nLocale?: string;
  localizeSwarm?: boolean;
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
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: overrides?.source ?? { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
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
  }
) {
  let config = initialConfig;
  let localeState = opts?.hostLocale ?? makeHostLocale('en', { officialEnabled: false });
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
    getFontSyncState: () => null,
    onFontSyncStatus: () => () => {},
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
    emitStateChange,
    dispose() {
      stateListeners.clear();
      lifecycle.dispose();
      domHub.dispose();
      fontLoader.dispose();
    },
  };
}

function openConsole(raf: ReturnType<typeof installManualRaf>): ShadowRoot {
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
        getUniformLocation: vi.fn(() => ({ id: nextUniformId++ }) as unknown as WebGLUniformLocation),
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
    return `data:image/png;base64,${btoa(`mock-plate-${dataUrlSeq}`)}`;
  });

  return {
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

// ---------------------------------------------------------------------------
// Adversarial Test Suite
// ---------------------------------------------------------------------------

describe('Adversarial Black-Box: Tooltip, Custom Select, Scroll-Reveal Scrollbar & Footerless Console', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  const solidDisposers: Array<() => void> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;

  const rawTokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
  const minTokensCss = minifyCss('tokens.css', rawTokensCss);
  const rawConsoleCss = fs.readFileSync(CONSOLE_CSS_PATH, 'utf8');
  const minConsoleCss = minifyCss('console.css', rawConsoleCss);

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
    vi.useRealTimers();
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
  // INVARIANT 1: AGY Compact Pill Tooltip (@apogee/ui-kit & Console Header)
  // =========================================================================
  describe('1. AGY Compact Pill Tooltip (@apogee/ui-kit & Console Header)', () => {
    it('enforces 150ms default & custom delayMs, cancels cleanly on mid-delay mouseleave with zero resurrection, resets on rapid re-hover, and leaves zero stray timers on unmount', () => {
      useFakeJsTimers();
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.textContent = 'Action';

      const dispose = render(
        () =>
          Tooltip({
            label: 'Compact tooltip',
            children: trigger,
          }),
        mount
      );
      solidDisposers.push(dispose);

      const host = mount.querySelector<HTMLElement>('.ap-tooltip-host')!;
      expect(host).not.toBeNull();
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      // Default 150ms delay: MUST NOT render at 149ms, MUST render at 150ms
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(149);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      vi.advanceTimersByTime(1);
      const tip = mount.querySelector<HTMLElement>('[role="tooltip"]');
      expect(tip).not.toBeNull();
      expect(tip!.classList.contains('ap-tooltip')).toBe(true);
      expect(tip!.textContent).toBe('Compact tooltip');
      expect(tip!.getAttribute('data-placement')).toBe('bottom-end');
      expect(tip!.id.length).toBeGreaterThan(0);
      expect(vi.getTimerCount()).toBe(0);

      // Mouseleave hides immediately
      host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      // Mid-delay cancellation: mouseleave at 80ms MUST clear timer and NEVER resurrect
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(80);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
      host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(0);

      vi.advanceTimersByTime(2000);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      // Rapid re-hover: timer MUST reset from the second mouseenter (not fire early from the first)
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      vi.advanceTimersByTime(100);
      host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      vi.advanceTimersByTime(100);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
      vi.advanceTimersByTime(50);
      expect(mount.querySelector('[role="tooltip"]')).not.toBeNull();
      host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));

      // Unmount mid-delay MUST clear timer immediately (zero stray timers, zero throws)
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(50);
      dispose();
      solidDisposers.pop();
      expect(vi.getTimerCount()).toBe(0);
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      // Custom delayMs (320ms), zero delay (0ms), and negative delay (-25ms)
      const mountCustom = document.createElement('div');
      document.body.appendChild(mountCustom);
      const customBtn = document.createElement('button');
      const disposeCustom = render(
        () =>
          Tooltip({
            label: 'Delayed 320',
            id: 'custom-tip-id',
            placement: 'top',
            delayMs: 320,
            children: customBtn,
          }),
        mountCustom
      );
      solidDisposers.push(disposeCustom);
      const customHost = mountCustom.querySelector<HTMLElement>('.ap-tooltip-host')!;
      customHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      vi.advanceTimersByTime(319);
      expect(mountCustom.querySelector('[role="tooltip"]')).toBeNull();
      vi.advanceTimersByTime(1);
      const customTip = mountCustom.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(customTip).not.toBeNull();
      expect(customTip.id).toBe('custom-tip-id');
      expect(customTip.getAttribute('data-placement')).toBe('top');
      expect(customTip.textContent).toBe('Delayed 320');
      disposeCustom();
      solidDisposers.pop();

      for (const immediateDelay of [0, -25]) {
        const mImm = document.createElement('div');
        document.body.appendChild(mImm);
        const immBtn = document.createElement('button');
        const dispImm = render(
          () =>
            Tooltip({
              label: `Immediate ${immediateDelay}`,
              delayMs: immediateDelay,
              children: immBtn,
            }),
          mImm
        );
        solidDisposers.push(dispImm);
        const immHost = mImm.querySelector<HTMLElement>('.ap-tooltip-host')!;
        immHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        expect(vi.getTimerCount()).toBe(0);
        expect(mImm.querySelector('[role="tooltip"]')?.textContent).toBe(
          `Immediate ${immediateDelay}`
        );
        dispImm();
        solidDisposers.pop();
      }
    });

    it('shows immediately (0ms) on keyboard focusin, dismisses immediately on focusout and Escape, and preempts pending hover timers without resurrection', () => {
      useFakeJsTimers();
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const trigger = document.createElement('button');
      trigger.type = 'button';

      const dispose = render(
        () =>
          Tooltip({
            label: 'Keyboard reachable',
            placement: 'bottom',
            children: trigger,
          }),
        mount
      );
      solidDisposers.push(dispose);

      const host = mount.querySelector<HTMLElement>('.ap-tooltip-host')!;

      // focusin bubbles from child button -> renders synchronously at 0ms with zero timers
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(vi.getTimerCount()).toBe(0);
      const tip1 = mount.querySelector<HTMLElement>('[role="tooltip"]');
      expect(tip1).not.toBeNull();
      expect(tip1!.textContent).toBe('Keyboard reachable');
      expect(tip1!.getAttribute('data-placement')).toBe('bottom');

      // focusout dismisses immediately
      trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      // focusin + Escape dismisses immediately
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(mount.querySelector('[role="tooltip"]')).not.toBeNull();
      dispatchKey(trigger, 'Escape');
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      // Non-Escape keys do not dismiss
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      dispatchKey(trigger, 'ArrowDown');
      expect(mount.querySelector('[role="tooltip"]')).not.toBeNull();
      trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

      // Hover timer preempted by focusin -> focusout must NOT resurrect after hover delay elapses
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(40);
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(vi.getTimerCount()).toBe(0);
      expect(mount.querySelector('[role="tooltip"]')).not.toBeNull();
      trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
      vi.advanceTimersByTime(500);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      // Hover timer cancelled mid-delay by Escape -> MUST NOT resurrect
      host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(40);
      dispatchKey(trigger, 'Escape');
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(500);
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();
    });

    it('never mounts an empty [role="tooltip"] for blank or whitespace-only labels (initial or reactive)', () => {
      useFakeJsTimers();
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const [label, setLabel] = createSignal('');
      const trigger = document.createElement('button');
      trigger.type = 'button';

      const dispose = render(
        () =>
          Tooltip({
            get label() {
              return label();
            },
            children: trigger,
          }),
        mount
      );
      solidDisposers.push(dispose);

      const host = mount.querySelector<HTMLElement>('.ap-tooltip-host')!;

      for (const blank of ['', ' ', '   ', '\t\n  ']) {
        setLabel(blank);
        host.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        vi.advanceTimersByTime(500);
        expect(
          mount.querySelector('[role="tooltip"]'),
          `hover with blank label ${JSON.stringify(blank)} must not render tooltip`
        ).toBeNull();
        host.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));

        trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(
          mount.querySelector('[role="tooltip"]'),
          `focusin with blank label ${JSON.stringify(blank)} must not render tooltip`
        ).toBeNull();
        trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }

      // Reactive transition: valid -> blank -> valid while focused
      setLabel('Visible Tip');
      trigger.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(mount.querySelector('[role="tooltip"]')?.textContent).toBe('Visible Tip');

      setLabel('   \t ');
      expect(mount.querySelector('[role="tooltip"]')).toBeNull();

      setLabel('Restored Tip');
      expect(mount.querySelector('[role="tooltip"]')?.textContent).toBe('Restored Tip');
    });

    it('renders Console header .ap-reset-btn & .ap-close with zero native title and AGY compact pill tooltips via .ap-tooltip-host (including abort timer cleanup)', () => {
      useFakeJsTimers();
      const h = createHarness(makeConfig({ motion: 'off' }), {
        hostLocale: makeHostLocale('en'),
      });
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      expect(vi.getTimerCount()).toBe(0);

      const resetBtn = shadow.querySelector<HTMLButtonElement>('.ap-header .ap-reset-btn')!;
      const closeBtn = shadow.querySelector<HTMLButtonElement>('.ap-header .ap-close')!;
      expect(resetBtn).not.toBeNull();
      expect(closeBtn).not.toBeNull();

      const resetHost = resetBtn.closest<HTMLElement>('.ap-tooltip-host')!;
      const closeHost = closeBtn.closest<HTMLElement>('.ap-tooltip-host')!;
      expect(resetHost).not.toBeNull();
      expect(closeHost).not.toBeNull();

      // Zero native `title` attribute across en / zh-CN / zh-TW
      for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
        h.setHostLocale(makeHostLocale(locale));
        h.emitStateChange();
        const msg = getConsoleMessages(locale);

        expect(resetBtn.hasAttribute('title')).toBe(false);
        expect(closeBtn.hasAttribute('title')).toBe(false);

        // Hover delay check on .ap-reset-btn
        resetHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        vi.advanceTimersByTime(149);
        expect(resetHost.querySelector('[role="tooltip"]')).toBeNull();
        vi.advanceTimersByTime(1);
        const rTip = resetHost.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(rTip).not.toBeNull();
        expect(rTip.classList.contains('ap-tooltip')).toBe(true);
        expect(rTip.getAttribute('data-placement')).toBe('bottom-end');
        expect(rTip.textContent).toBe(msg.resetDefaultsTitle);
        resetHost.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        expect(resetHost.querySelector('[role="tooltip"]')).toBeNull();

        // Immediate keyboard focus check on .ap-close
        closeBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        const cTip = closeHost.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(cTip).not.toBeNull();
        expect(cTip.classList.contains('ap-tooltip')).toBe(true);
        expect(cTip.getAttribute('data-placement')).toBe('bottom-end');
        expect(cTip.textContent).toBe(msg.closeEsc);
        closeBtn.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        expect(closeHost.querySelector('[role="tooltip"]')).toBeNull();
      }

      // Abort while a header tooltip hover delay is pending -> ZERO stray timers
      expect(vi.getTimerCount()).toBe(0);
      closeHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      ac.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
    });

    it.each([
      ['raw tokens.css', rawTokensCss],
      ['lightningcss-minified tokens.css', minTokensCss],
    ])(
      '%s enforces .ap-tooltip compact pill CSS contract (border-radius: 9999px, --ap-popover-bg, --ap-popover-shadow, zero backdrop-filter)',
      (_label, cssText) => {
        expect(cssText).not.toMatch(/backdrop-filter/i);
        const rules = parseCssRules(cssText);

        const tipRule = findMatchingRules(rules, '.ap-tooltip', { topLevelOnly: true })[0];
        expect(tipRule, '.ap-tooltip rule must exist').toBeDefined();
        expect(getDecl(tipRule, 'border-radius')).toBe('9999px');
        const bg = getDecl(tipRule, 'background') ?? getDecl(tipRule, 'background-color');
        expect(bg).toBe('var(--ap-popover-bg)');
        expect(getDecl(tipRule, 'box-shadow')).toBe('var(--ap-popover-shadow)');
        expect(getDecl(tipRule, 'pointer-events')).toBe('none');
        expect(getDecl(tipRule, 'backdrop-filter')).toBeUndefined();
        expect(getDecl(tipRule, '-webkit-backdrop-filter')).toBeUndefined();

        // Dark and light host token definitions exist
        const darkHost = findMatchingRules(rules, ':host', { topLevelOnly: true })[0];
        const lightHost = findMatchingRules(rules, ':host([data-scheme=light])', {
          topLevelOnly: true,
        })[0];
        expect(darkHost).toBeDefined();
        expect(lightHost).toBeDefined();
        for (const hostRule of [darkHost, lightHost]) {
          expect(getDecl(hostRule, '--ap-popover-bg')).toBeDefined();
          expect(getDecl(hostRule, '--ap-popover-shadow')).toBeDefined();
        }
      }
    );
  });

  // =========================================================================
  // INVARIANT 2: AGY Custom Select (@apogee/ui-kit & Console WorkbenchTab)
  // =========================================================================
  describe('2. AGY Custom Select (@apogee/ui-kit & Console WorkbenchTab)', () => {
    const SAMPLE_OPTIONS: readonly SelectOption[] = [
      { value: 'auto', label: 'Auto' },
      { value: 'en', label: 'English' },
      { value: 'zh-CN', label: '简体中文' },
      { value: 'ja', label: '日本語' },
    ];

    it('supports full keyboard navigation (ArrowDown/ArrowUp wrap-around, Home/End, Enter/Space commit, Escape cancel + focus restore, Tab close, no duplicate onChange)', () => {
      const mount = document.createElement('div');
      document.body.appendChild(mount);

      const [val, setVal] = createSignal('en');
      const onChange = vi.fn((next: string) => setVal(next));

      const dispose = render(
        () =>
          Select({
            options: SAMPLE_OPTIONS,
            get value() {
              return val();
            },
            ariaLabel: 'Language',
            onChange,
          }),
        mount
      );
      solidDisposers.push(dispose);

      const trigger = mount.querySelector<HTMLButtonElement>('button.ap-select[role="combobox"]')!;
      expect(trigger).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(trigger.getAttribute('aria-controls')).toBeNull();

      const getHighlightedValue = (): string | null => {
        const highlighted = Array.from(
          mount.querySelectorAll<HTMLElement>('[role="option"][data-highlighted="1"]')
        );
        expect(highlighted, 'strictly one option highlighted while open').toHaveLength(1);
        return highlighted[0].getAttribute('data-value');
      };

      // Focus trigger & open with ArrowDown -> starts highlighted on active value ('en', idx 1)
      trigger.focus();
      expect(document.activeElement).toBe(trigger);
      dispatchKey(trigger, 'ArrowDown');

      const listbox = mount.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(listbox).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
      expect(getHighlightedValue()).toBe('en');

      // ArrowDown wraps cleanly from last ('ja') -> first ('auto')
      dispatchKey(trigger, 'ArrowDown');
      expect(getHighlightedValue()).toBe('zh-CN');
      dispatchKey(trigger, 'ArrowDown');
      expect(getHighlightedValue()).toBe('ja');
      dispatchKey(trigger, 'ArrowDown');
      expect(getHighlightedValue()).toBe('auto');

      // ArrowUp wraps cleanly from first ('auto') -> last ('ja')
      dispatchKey(trigger, 'ArrowUp');
      expect(getHighlightedValue()).toBe('ja');

      // Home -> first ('auto'), End -> last ('ja')
      dispatchKey(trigger, 'Home');
      expect(getHighlightedValue()).toBe('auto');
      dispatchKey(trigger, 'End');
      expect(getHighlightedValue()).toBe('ja');

      // Enter commits highlighted ('ja'), closes menu, restores focus to trigger
      dispatchKey(trigger, 'Enter');
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith('ja');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      // Space opens menu (starts at 'ja'), ArrowUp -> 'zh-CN', Space commits
      dispatchKey(trigger, ' ');
      expect(mount.querySelector('[role="listbox"]')).not.toBeNull();
      expect(getHighlightedValue()).toBe('ja');
      dispatchKey(trigger, 'ArrowUp');
      expect(getHighlightedValue()).toBe('zh-CN');
      dispatchKey(trigger, ' ');
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onChange).toHaveBeenLastCalledWith('zh-CN');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      // Selecting already-active option ('zh-CN') via Enter, Space, AND click -> closes with ZERO duplicate onChange
      dispatchKey(trigger, 'Enter');
      expect(getHighlightedValue()).toBe('zh-CN');
      dispatchKey(trigger, 'Enter');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(2);

      dispatchKey(trigger, ' ');
      dispatchKey(trigger, ' ');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(2);

      trigger.click();
      const activeOpt = mount.querySelector<HTMLButtonElement>('[role="option"][data-value="zh-CN"]')!;
      const mdEv = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      activeOpt.dispatchEvent(mdEv);
      expect(mdEv.defaultPrevented).toBe(true);
      activeOpt.click();
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(trigger);

      // Escape after navigating highlight -> closes menu WITHOUT onChange, restores focus, resets highlight on reopen
      trigger.click();
      dispatchKey(trigger, 'Home');
      expect(getHighlightedValue()).toBe('auto');
      // Blur focus away to verify Escape actively restores focus back to trigger
      trigger.blur();
      expect(document.activeElement).not.toBe(trigger);
      dispatchKey(document.body, 'Escape');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(trigger);

      // Reopen starts highlight back on 'zh-CN' (not stale 'auto')
      dispatchKey(trigger, 'ArrowUp');
      expect(getHighlightedValue()).toBe('zh-CN');

      // Hover moves highlight, Tab closes cleanly without dispatching onChange
      const autoOpt = mount.querySelector<HTMLButtonElement>('[role="option"][data-value="auto"]')!;
      autoOpt.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(getHighlightedValue()).toBe('auto');
      dispatchKey(trigger, 'Tab');
      expect(mount.querySelector('[role="listbox"]')).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('handles single-option lists, empty options: [], and unmatched value without crashing or opening an empty listbox', () => {
      // 1. Empty options: []
      const mountEmpty = document.createElement('div');
      document.body.appendChild(mountEmpty);
      const onChangeEmpty = vi.fn();

      const dispEmpty = render(
        () =>
          Select({
            options: [],
            value: 'fallback',
            ariaLabel: 'Empty Select',
            onChange: onChangeEmpty,
          }),
        mountEmpty
      );
      solidDisposers.push(dispEmpty);

      const emptyTrigger = mountEmpty.querySelector<HTMLButtonElement>('button.ap-select')!;
      expect(emptyTrigger).not.toBeNull();
      expect(emptyTrigger.querySelector('.ap-select-label')?.textContent).toBe('fallback');

      expect(() => emptyTrigger.click()).not.toThrow();
      expect(emptyTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(mountEmpty.querySelector('[role="listbox"]')).toBeNull();

      for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Home', 'End', 'Escape', 'Tab']) {
        expect(() => dispatchKey(emptyTrigger, key)).not.toThrow();
        expect(emptyTrigger.getAttribute('aria-expanded')).toBe('false');
        expect(mountEmpty.querySelector('[role="listbox"]')).toBeNull();
      }
      expect(onChangeEmpty).not.toHaveBeenCalled();

      // 2. Single option wrap-around & unmatched initial value
      const mountOne = document.createElement('div');
      document.body.appendChild(mountOne);
      const onChangeOne = vi.fn();
      const dispOne = render(
        () =>
          Select({
            options: [{ value: 'only', label: 'Only Choice' }],
            value: 'stale-missing',
            ariaLabel: 'Single Select',
            onChange: onChangeOne,
          }),
        mountOne
      );
      solidDisposers.push(dispOne);

      const oneTrigger = mountOne.querySelector<HTMLButtonElement>('button.ap-select')!;
      oneTrigger.focus();
      dispatchKey(oneTrigger, 'ArrowDown');
      expect(mountOne.querySelectorAll('[role="option"]')).toHaveLength(1);
      dispatchKey(oneTrigger, 'ArrowDown');
      dispatchKey(oneTrigger, 'ArrowUp');
      dispatchKey(oneTrigger, 'End');
      dispatchKey(oneTrigger, 'Home');
      expect(
        mountOne.querySelector('[role="option"][data-highlighted="1"]')?.getAttribute('data-value')
      ).toBe('only');
      dispatchKey(oneTrigger, 'Enter');
      expect(onChangeOne).toHaveBeenCalledTimes(1);
      expect(onChangeOne).toHaveBeenCalledWith('only');
    });

    it('closes on outside pointerdown and ancestor .ap-body scroll, stays open on menu pointerdown/scroll, and keeps Console .ap-rail open on Escape in WorkbenchTab', () => {
      useFakeJsTimers();
      const h = createHarness(
        makeConfig({
          motion: 'off',
          i18nEnabled: true,
          i18nLocale: 'en',
          localizeSwarm: false,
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

      // Strictly ZERO native <select> elements anywhere in Console Shadow DOM
      expect(shadow.querySelectorAll('select')).toHaveLength(0);

      const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
      const header = shadow.querySelector<HTMLElement>('.ap-header')!;
      const body = shadow.querySelector<HTMLElement>('.ap-body')!;
      const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
      const selectWrap = shadow.querySelector<HTMLElement>('.ap-select-wrap')!;
      const trigger = selectWrap.querySelector<HTMLButtonElement>('button.ap-select[role="combobox"]')!;
      expect(popoverLayer).not.toBeNull();
      expect(trigger).not.toBeNull();

      // Open -> listbox is portaled into .ap-popover-layer (NOT inside .ap-select-wrap)
      trigger.click();
      const listbox = popoverLayer.querySelector<HTMLElement>('.ap-select-menu[role="listbox"]')!;
      expect(listbox).not.toBeNull();
      expect(selectWrap.querySelector('[role="listbox"]')).toBeNull();

      // pointerdown inside listbox MUST NOT prematurely close menu
      const optJa = listbox.querySelector<HTMLButtonElement>('[role="option"][data-value="ja"]')!;
      dispatchPointerDown(optJa);
      expect(popoverLayer.querySelector('[role="listbox"]')).not.toBeNull();

      // Scrolling listbox reveals its own scrollbar without closing menu or marking .ap-body
      expect(listbox.hasAttribute('data-apogee-scrolling')).toBe(false);
      listbox.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(popoverLayer.querySelector('[role="listbox"]')).not.toBeNull();
      expect(listbox.getAttribute('data-apogee-scrolling')).toBe('1');
      expect(body.hasAttribute('data-apogee-scrolling')).toBe(false);

      // Extended scroll window on listbox: 500ms -> scroll -> +699ms still set -> +1ms cleared
      vi.advanceTimersByTime(500);
      listbox.dispatchEvent(new Event('scroll', { bubbles: false }));
      vi.advanceTimersByTime(699);
      expect(listbox.getAttribute('data-apogee-scrolling')).toBe('1');
      vi.advanceTimersByTime(1);
      expect(listbox.hasAttribute('data-apogee-scrolling')).toBe(false);

      // Clicking outside (on .ap-header inside ShadowRoot) closes menu cleanly
      dispatchPointerDown(header);
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      expect(h.patchConfig).not.toHaveBeenCalled();

      // Clicking outside (on Light DOM document.body) closes menu cleanly
      trigger.click();
      expect(popoverLayer.querySelector('[role="listbox"]')).not.toBeNull();
      dispatchPointerDown(document.body);
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();

      // pointerdown + click on trigger when open toggles cleanly closed (never close-then-reopen)
      trigger.click();
      expect(popoverLayer.querySelector('[role="listbox"]')).not.toBeNull();
      dispatchPointerDown(trigger);
      trigger.click();
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();

      // Scrolling ancestor .ap-body closes open listbox immediately and clears listbox scroll timer
      trigger.click();
      const lb2 = popoverLayer.querySelector<HTMLElement>('[role="listbox"]')!;
      lb2.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      // Only .ap-body's single 700ms timer should remain (listbox timer cleared!)
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(700);
      expect(vi.getTimerCount()).toBe(0);

      // Escape while open (dispatched on trigger, on an option, and on window):
      // closes ONLY listbox, dispatches ZERO patchConfig, restores focus to trigger, keeps Console .ap-rail open!
      for (const getTarget of [
        () => trigger,
        () => popoverLayer.querySelector<HTMLElement>('[role="option"]')!,
        () => window,
      ]) {
        trigger.click();
        expect(popoverLayer.querySelector('[role="listbox"]')).not.toBeNull();
        trigger.blur();
        dispatchKey(getTarget(), 'Escape');
        expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
        expect(rail.isConnected).toBe(true);
        expect(shadow.querySelector('.ap-rail')).toBe(rail);
        expect(rail.getAttribute('data-apogee-presence')).not.toBe('exiting');
        expect(shadow.activeElement).toBe(trigger);
        expect(h.patchConfig).not.toHaveBeenCalled();
      }

      // Selecting already-active option ('en') does not emit duplicate patchConfig
      trigger.click();
      popoverLayer
        .querySelector<HTMLButtonElement>('[role="option"][data-value="en"]')!
        .click();
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      expect(h.patchConfig).not.toHaveBeenCalled();

      // Selecting a new option ('ja') patches i18n cleanly while preserving localizeSwarm: false
      trigger.click();
      popoverLayer
        .querySelector<HTMLButtonElement>('[role="option"][data-value="ja"]')!
        .click();
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      expect(h.patchConfig).toHaveBeenCalledTimes(1);
      expect(h.patchConfig).toHaveBeenCalledWith({
        i18n: { enabled: true, locale: 'ja', localizeSwarm: false },
      });
    });

    it('positions portaled menu downward when spaceBelow >= 180, flips upward (bottom without conflicting top: calc(100% + 6px)) when spaceBelow < 180 && spaceAbove > spaceBelow, and reflows on window resize', () => {
      const ac = new AbortController();
      controllers.push(ac);

      let hostRect = { top: 60, left: 600, width: 398, height: 700 };
      let triggerRect = { top: 200, left: 626, width: 346, height: 30 };

      let popoverLayerEl: HTMLDivElement | null = null;
      const hostEl = mountShadowSolid(
        'apogee-test-select-portal-host',
        `.ap-popover-layer { position: absolute; inset: 0; }`,
        () => {
          const wrap = document.createElement('div');
          const layer = document.createElement('div');
          layer.className = 'ap-popover-layer';
          popoverLayerEl = layer;

          const selectContainer = document.createElement('div');
          render(
            () =>
              Select({
                options: SAMPLE_OPTIONS,
                value: 'en',
                ariaLabel: 'Portal Placement',
                onChange: vi.fn(),
                popoverHost: () => popoverLayerEl,
              }),
            selectContainer
          );

          wrap.append(selectContainer, layer);
          return wrap;
        },
        ac.signal
      );

      const shadow = hostEl.shadowRoot!;
      const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
      const trigger = shadow.querySelector<HTMLButtonElement>('button.ap-select')!;

      const applyCurrentRects = () => {
        mockRect(popoverLayer, hostRect);
        mockRect(trigger, triggerRect);
      };

      const tokensRules = parseCssRules(rawTokensCss);
      const consoleRules = parseCssRules(rawConsoleCss);
      const bareMenuHostRule = findMatchingRules(tokensRules, '.ap-select-menu-host', {
        topLevelOnly: true,
      })[0];
      const bareMenuTop = bareMenuHostRule ? getDecl(bareMenuHostRule, 'top') : undefined;
      const portalLayerResetsTop = [
        ...findMatchingRules(consoleRules, '.ap-popover-layer > .ap-select-menu-host', {
          topLevelOnly: true,
        }),
        ...findMatchingRules(consoleRules, '.ap-popover-layer .ap-select-menu-host', {
          topLevelOnly: true,
        }),
        ...findMatchingRules(tokensRules, '.ap-popover-layer > .ap-select-menu-host', {
          topLevelOnly: true,
        }),
        ...findMatchingRules(tokensRules, '.ap-popover-layer .ap-select-menu-host', {
          topLevelOnly: true,
        }),
      ].some((r) => getDecl(r, 'top') === 'auto');
      const assertNoConflictingTopOnFlip = (el: HTMLElement) => {
        if (bareMenuTop && bareMenuTop !== 'auto' && !portalLayerResetsTop) {
          expect(
            el.style.top,
            `Upward-flipped portaled .ap-select-menu-host must set inline top:'auto' (or scope CSS 'top: ${bareMenuTop}' away from portaled menus) so it does not collide with inline bottom:${el.style.bottom}`
          ).toBe('auto');
        } else {
          expect(['', 'auto']).toContain(el.style.top);
        }
      };

      // Case 1: Ample space below (spaceBelow = 760 - 230 - 14 = 516 >= 180) -> downward
      applyCurrentRects();
      trigger.click();
      let menuHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
      let listbox = popoverLayer.querySelector<HTMLElement>('.ap-select-menu[role="listbox"]')!;
      expect(menuHost).not.toBeNull();
      expect(listbox).not.toBeNull();
      expect(menuHost.style.position).toBe('absolute');
      expect(menuHost.style.left).toBe('26px');
      expect(menuHost.style.width).toBe('346px');
      expect(menuHost.style.top).toBe('176px');
      expect(['', 'auto']).toContain(menuHost.style.bottom);
      expect(listbox.style.maxHeight).toBe('232px');

      // Case 2: Exact boundary spaceBelow === 180 (hr.bottom=760, tr.bottom=566 => 760-566-14=180) -> stays downward!
      triggerRect = { top: 536, left: 626, width: 346, height: 30 };
      applyCurrentRects();
      window.dispatchEvent(new Event('resize'));
      expect(menuHost.style.top).toBe('512px');
      expect(['', 'auto']).toContain(menuHost.style.bottom);

      // Case 3: Exact boundary spaceBelow === 179 (tr.bottom=567, spaceBelow=179 < 180, spaceAbove=463 > 179) -> flips upward!
      triggerRect = { top: 537, left: 626, width: 346, height: 30 };
      applyCurrentRects();
      window.dispatchEvent(new Event('resize'));
      expect(menuHost.style.bottom).toBe('229px'); // hr.bottom(760) - tr.top(537) + gap(6) = 229
      expect(listbox.style.maxHeight).toBe('232px');
      assertNoConflictingTopOnFlip(menuHost);

      // Case 4: Close & reopen directly near bottom (spaceBelow = 66 < 180, spaceAbove = 576) -> opens flipped upward
      trigger.click();
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      triggerRect = { top: 650, left: 626, width: 346, height: 30 };
      applyCurrentRects();
      trigger.click();
      menuHost = popoverLayer.querySelector<HTMLElement>('.ap-select-menu-host')!;
      listbox = popoverLayer.querySelector<HTMLElement>('.ap-select-menu[role="listbox"]')!;
      expect(menuHost.style.bottom).toBe('116px');
      assertNoConflictingTopOnFlip(menuHost);

      // Case 5: Tiny viewport where spaceBelow < 180 AND spaceAbove <= spaceBelow -> stays downward, max-height floored >= 96px
      hostRect = { top: 0, left: 600, width: 398, height: 150 };
      triggerRect = { top: 30, left: 602, width: 346, height: 30 };
      // spaceBelow = 150 - 60 - 14 = 76 (< 180), spaceAbove = 30 - 0 - 14 = 16 (<= spaceBelow)
      applyCurrentRects();
      window.dispatchEvent(new Event('resize'));
      expect(menuHost.style.top).toBe('66px');
      expect(['', 'auto']).toContain(menuHost.style.bottom);
      expect(menuHost.style.left).toBe('8px'); // Math.max(8, 2)
      expect(listbox.style.maxHeight).toBe('96px'); // Math.max(96, 76)
    });

    it('cleans up ALL window listeners, .ap-body scroll listeners, and listbox scroll-hide timers on close, tab switch, unmount, and ac.abort()', () => {
      useFakeJsTimers();

      const winListeners = new Set<string>();
      const origWinAdd = window.addEventListener.bind(window);
      const origWinRemove = window.removeEventListener.bind(window);
      let listenerSeq = 1;
      const fnIds = new WeakMap<EventListenerOrEventListenerObject, number>();
      const tag = (
        type: string,
        fn: EventListenerOrEventListenerObject | null,
        opts?: boolean | AddEventListenerOptions
      ): string => {
        if (!fn) return `${type}:null`;
        let id = fnIds.get(fn);
        if (!id) {
          id = listenerSeq++;
          fnIds.set(fn, id);
        }
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        return `${type}:${id}:${capture}`;
      };

      const addSpy = vi.spyOn(window, 'addEventListener').mockImplementation((type, fn, opts) => {
        winListeners.add(tag(type, fn, opts));
        return origWinAdd(type, fn, opts);
      });
      const removeSpy = vi
        .spyOn(window, 'removeEventListener')
        .mockImplementation((type, fn, opts) => {
          winListeners.delete(tag(type, fn, opts));
          return origWinRemove(type, fn, opts);
        });

      const h = createHarness(
        makeConfig({ motion: 'off', i18nEnabled: true, i18nLocale: 'en' }),
        { hostLocale: makeHostLocale('en', { officialEnabled: false }) }
      );
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      selectTab(shadow, 2);

      const baselineWinCount = winListeners.size;
      const body = shadow.querySelector<HTMLElement>('.ap-body')!;
      const bodyAddSpy = vi.spyOn(body, 'addEventListener');
      const bodyRemoveSpy = vi.spyOn(body, 'removeEventListener');
      const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer')!;
      const getTrigger = () =>
        shadow.querySelector<HTMLButtonElement>('.ap-select-wrap button.ap-select')!;

      // 1. Open -> scroll menu -> close via Escape -> ALL added window & body listeners + timer removed
      getTrigger().click();
      expect(winListeners.size).toBe(baselineWinCount + 3); // pointerdown, keydown, resize
      expect(bodyAddSpy).toHaveBeenCalledTimes(1);
      const lb1 = popoverLayer.querySelector<HTMLElement>('[role="listbox"]')!;
      lb1.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);

      dispatchKey(window, 'Escape');
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      expect(winListeners.size).toBe(baselineWinCount);
      expect(bodyRemoveSpy).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);

      // 2. Open -> scroll menu -> unmount Select via tab switch -> zero leaked listeners & timers
      getTrigger().click();
      expect(winListeners.size).toBe(baselineWinCount + 3);
      popoverLayer
        .querySelector<HTMLElement>('[role="listbox"]')!
        .dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);

      selectTab(shadow, 0);
      expect(popoverLayer.querySelector('[role="listbox"]')).toBeNull();
      expect(winListeners.size).toBe(baselineWinCount);
      expect(bodyRemoveSpy).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);

      // 3. Open -> scroll menu -> unmount via ac.abort() -> zero leaked listeners & timers
      selectTab(shadow, 2);
      getTrigger().click();
      expect(winListeners.size).toBe(baselineWinCount + 3);
      popoverLayer
        .querySelector<HTMLElement>('[role="listbox"]')!
        .dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);

      ac.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(winListeners.size).toBeLessThanOrEqual(baselineWinCount);
      expect(bodyRemoveSpy).toHaveBeenCalledTimes(3);
      expect(() => vi.advanceTimersByTime(5000)).not.toThrow();

      addSpy.mockRestore();
      removeSpy.mockRestore();
    });

    it.each([
      ['raw tokens.css', rawTokensCss],
      ['lightningcss-minified tokens.css', minTokensCss],
    ])(
      '%s enforces Select listbox & scrollbar CSS contract (12px/5px menu, 7px option, zero backdrop-filter, transparent-at-rest scroll-reveal thumb, zero scrollbar-button)',
      (_label, cssText) => {
        expect(cssText).not.toMatch(/backdrop-filter/i);
        const rules = parseCssRules(cssText);

        // .ap-select-menu-host outer geometry + fallback surface + Soft Glass leaf-plate & zero backdrop-filter
        const menuHostRule = findMatchingRules(rules, '.ap-select-menu-host', {
          topLevelOnly: true,
        })[0];
        expect(menuHostRule, '.ap-select-menu-host rule must exist').toBeDefined();
        expect(getDecl(menuHostRule, 'border-radius')).toBe('12px');
        expect(getDecl(menuHostRule, 'background') ?? getDecl(menuHostRule, 'background-color')).toBe(
          'var(--ap-popover-bg)'
        );
        expect(getDecl(menuHostRule, 'box-shadow')).toBe('var(--ap-menu-shadow)');
        expect(getDecl(menuHostRule, 'backdrop-filter')).toBeUndefined();

        // .ap-select-menu scrollable inner list (concentric padding + inherited radius)
        const menuRule = findMatchingRules(rules, '.ap-select-menu', { topLevelOnly: true })[0];
        expect(menuRule, '.ap-select-menu rule must exist').toBeDefined();
        expect(getDecl(menuRule, 'border-radius')).toBe('inherit');
        expect(getDecl(menuRule, 'padding')).toBe('5px');
        expect(getDecl(menuRule, 'backdrop-filter')).toBeUndefined();

        // .ap-select-option concentric 7px radius & zero backdrop-filter
        const optRule = findMatchingRules(rules, '.ap-select-option', { topLevelOnly: true })[0];
        expect(optRule, '.ap-select-option rule must exist').toBeDefined();
        expect(getDecl(optRule, 'border-radius')).toBe('7px');
        expect(getDecl(optRule, 'backdrop-filter')).toBeUndefined();

        // Anchor trigger restraint (DESIGN_SYSTEM.md §6.3 #4): zero press scale() on .ap-select
        const selectScaleRules = rules.filter(
          (r) =>
            r.selectorParts.some((p) => p.includes('.ap-select')) &&
            /scale\(/i.test(getDecl(r, 'transform') ?? '')
        );
        expect(selectScaleRules).toHaveLength(0);

        // Scrollbar arrow button suppression (zero arrow buttons)
        const btnRule = findMatchingRules(rules, '.ap-select-menu::-webkit-scrollbar-button', {
          topLevelOnly: true,
        })[0];
        expect(btnRule, '.ap-select-menu::-webkit-scrollbar-button must exist').toBeDefined();
        expect(getDecl(btnRule, 'display')).toBe('none');
        expect(getDecl(btnRule, 'width')).toMatch(/^0(?:px)?$/);
        expect(getDecl(btnRule, 'height')).toMatch(/^0(?:px)?$/);

        // Transparent thumb at rest
        const thumbRest = findMatchingRules(rules, '.ap-select-menu::-webkit-scrollbar-thumb', {
          topLevelOnly: true,
        })[0];
        expect(thumbRest, '.ap-select-menu::-webkit-scrollbar-thumb must exist').toBeDefined();
        expect(
          isTransparentCssColor(
            getDecl(thumbRest, 'background-color') ?? getDecl(thumbRest, 'background')
          ),
          `listbox thumb must be transparent at rest (got '${getDecl(thumbRest, 'background-color')}')`
        ).toBe(true);

        // Revealed thumb on [data-apogee-scrolling="1"]
        const thumbScrolling = findMatchingRules(
          rules,
          '.ap-select-menu[data-apogee-scrolling=1]::-webkit-scrollbar-thumb',
          { topLevelOnly: true }
        )[0];
        expect(
          thumbScrolling,
          '.ap-select-menu[data-apogee-scrolling="1"]::-webkit-scrollbar-thumb must exist'
        ).toBeDefined();
        const scrollingBg =
          getDecl(thumbScrolling, 'background-color') ?? getDecl(thumbScrolling, 'background');
        expect(scrollingBg).toBeDefined();
        expect(isTransparentCssColor(scrollingBg)).toBe(false);

        // Hover & active thumbs remain visible
        for (const pseudo of [':hover', ':active'] as const) {
          const rule = findMatchingRules(
            rules,
            `.ap-select-menu::-webkit-scrollbar-thumb${pseudo}`,
            { topLevelOnly: true }
          )[0];
          expect(rule, `.ap-select-menu::-webkit-scrollbar-thumb${pseudo} must exist`).toBeDefined();
          const bg = getDecl(rule, 'background-color') ?? getDecl(rule, 'background');
          expect(bg).toBeDefined();
          expect(isTransparentCssColor(bg)).toBe(false);
        }

        // Standard scrollbar-width / scrollbar-color strictly inside @supports not selector(::-webkit-scrollbar)
        const stdRules = rules.filter(
          (r) =>
            getDecl(r, 'scrollbar-width') !== undefined ||
            getDecl(r, 'scrollbar-color') !== undefined
        );
        expect(stdRules.length).toBeGreaterThanOrEqual(2);
        for (const r of stdRules) {
          expect(isSupportsNotWebkitScrollbar(r.atRuleChain)).toBe(true);
        }
      }
    );
  });

  // =========================================================================
  // INVARIANT 3: Scroll-Reveal Scrollbar & Footerless Console Shell
  // =========================================================================
  describe('3. Scroll-Reveal Scrollbar & Footerless Console Shell', () => {
    it('keeps .ap-body clean at rest, reveals data-apogee-scrolling="1" on scroll, extends 700ms window on repeated scrolls, clears at 700ms idle, and cancels timer on ac.abort()', () => {
      useFakeJsTimers();
      const h = createHarness(makeConfig({ motion: 'off' }));
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      const body = shadow.querySelector<HTMLElement>('.ap-body')!;
      expect(body).not.toBeNull();

      // Starts WITHOUT data-apogee-scrolling
      expect(body.hasAttribute('data-apogee-scrolling')).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Scroll -> sets data-apogee-scrolling="1" immediately
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      expect(vi.getTimerCount()).toBe(1);

      // Remains visible at 699ms, hides cleanly at 700ms
      vi.advanceTimersByTime(699);
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      vi.advanceTimersByTime(1);
      expect(body.hasAttribute('data-apogee-scrolling')).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Repeated scrolls extend the 700ms window from the latest scroll event
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      vi.advanceTimersByTime(500);
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(vi.getTimerCount()).toBe(1);

      vi.advanceTimersByTime(699);
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      vi.advanceTimersByTime(1);
      expect(body.hasAttribute('data-apogee-scrolling')).toBe(false);
      expect(vi.getTimerCount()).toBe(0);

      // Pending scroll timer is cancelled immediately on ac.abort() (zero stray timers!)
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(250);
      ac.abort();
      expect(vi.getTimerCount()).toBe(0);
      expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
    });

    it('cancels pending .ap-body scroll-reveal timer with zero stray timers when Console .ap-rail closes (unmounts) without full plugin abort', () => {
      useFakeJsTimers();
      const h = createHarness(makeConfig({ motion: 'off' }));
      harnesses.push(h);
      const ac = new AbortController();
      controllers.push(ac);

      consolePlugin.mount(h.ctx, ac.signal);
      const shadow = openConsole(raf!);
      const body = shadow.querySelector<HTMLElement>('.ap-body')!;
      const closeBtn = shadow.querySelector<HTMLButtonElement>('.ap-close')!;

      expect(vi.getTimerCount()).toBe(0);
      body.dispatchEvent(new Event('scroll', { bubbles: false }));
      expect(body.getAttribute('data-apogee-scrolling')).toBe('1');
      expect(vi.getTimerCount()).toBe(1);

      // Closing .ap-rail unmounts .ap-body immediately (motion: 'off') -> MUST cancel the pending 700ms timer!
      closeBtn.click();
      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(
        vi.getTimerCount(),
        'Unmounting .ap-body on Console close must clear pending bodyScrollHideTimer (zero stray timers)'
      ).toBe(0);
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
    });

    it.each([
      ['raw console.css', rawConsoleCss],
      ['lightningcss-minified console.css', minConsoleCss],
    ])(
      '%s enforces transparent-at-rest scroll-reveal .ap-body thumb, visible hover/active states, arrowless button suppression, and ZERO .ap-statusbar rules',
      (_label, cssText) => {
        // Strictly ZERO .ap-statusbar anywhere in raw or minified console.css
        expect(cssText).not.toMatch(/\.ap-statusbar\b/i);
        expect(rawTokensCss).not.toMatch(/\.ap-statusbar\b/i);
        expect(minTokensCss).not.toMatch(/\.ap-statusbar\b/i);

        const rules = parseCssRules(cssText);

        // No rule may target .ap-statusbar
        const statusbarRules = rules.filter((r) =>
          r.selectorParts.some((p) => p.includes('.ap-statusbar'))
        );
        expect(statusbarRules).toHaveLength(0);

        // .ap-body::-webkit-scrollbar-thumb MUST be transparent at rest
        const thumbRest = findMatchingRules(rules, '.ap-body::-webkit-scrollbar-thumb', {
          topLevelOnly: true,
        })[0];
        expect(thumbRest, '.ap-body::-webkit-scrollbar-thumb rule must exist').toBeDefined();
        expect(
          isTransparentCssColor(
            getDecl(thumbRest, 'background-color') ?? getDecl(thumbRest, 'background')
          ),
          `.ap-body thumb must be transparent at rest (got '${getDecl(thumbRest, 'background-color')}')`
        ).toBe(true);

        // .ap-body[data-apogee-scrolling="1"]::-webkit-scrollbar-thumb reveals visible thumb
        const thumbScrolling = findMatchingRules(
          rules,
          '.ap-body[data-apogee-scrolling=1]::-webkit-scrollbar-thumb',
          { topLevelOnly: true }
        )[0];
        expect(
          thumbScrolling,
          '.ap-body[data-apogee-scrolling="1"]::-webkit-scrollbar-thumb must exist'
        ).toBeDefined();
        const revealBg =
          getDecl(thumbScrolling, 'background-color') ?? getDecl(thumbScrolling, 'background');
        expect(revealBg).toBeDefined();
        expect(isTransparentCssColor(revealBg)).toBe(false);

        // Hover and active thumbs stay visible
        for (const pseudo of [':hover', ':active'] as const) {
          const rule = findMatchingRules(rules, `.ap-body::-webkit-scrollbar-thumb${pseudo}`, {
            topLevelOnly: true,
          })[0];
          expect(rule, `.ap-body::-webkit-scrollbar-thumb${pseudo} must exist`).toBeDefined();
          const bg = getDecl(rule, 'background-color') ?? getDecl(rule, 'background');
          expect(bg).toBeDefined();
          expect(isTransparentCssColor(bg)).toBe(false);
        }

        // Arrow buttons explicitly suppressed
        const btnRule = findMatchingRules(rules, '.ap-body::-webkit-scrollbar-button', {
          topLevelOnly: true,
        })[0];
        expect(btnRule).toBeDefined();
        expect(getDecl(btnRule, 'display')).toBe('none');
        expect(getDecl(btnRule, 'width')).toMatch(/^0(?:px)?$/);
        expect(getDecl(btnRule, 'height')).toMatch(/^0(?:px)?$/);

        // Firefox fallback transparent at rest and revealed on [data-apogee-scrolling="1"], strictly inside @supports
        const ffRest = findMatchingRules(rules, '.ap-body', { insideSupportsNotWebkit: true })[0];
        const ffScroll = findMatchingRules(rules, '.ap-body[data-apogee-scrolling=1]', {
          insideSupportsNotWebkit: true,
        })[0];
        expect(ffRest).toBeDefined();
        expect(getDecl(ffRest, 'scrollbar-color')?.toLowerCase()).toMatch(
          /^transparent\s+transparent$|^#0000\s+#0000$/
        );
        expect(ffScroll).toBeDefined();
        expect(getDecl(ffScroll, 'scrollbar-color')).toBeDefined();
        expect(getDecl(ffScroll, 'scrollbar-color')?.toLowerCase()).not.toMatch(
          /^transparent\s+transparent$|^#0000\s+#0000$/
        );
      }
    );

    it('renders a strictly footerless Console across ALL 4 tabs with zero .ap-statusbar/<footer> and exact rail.children === [railPlate, localCanvas, railInner]', () => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
      Object.defineProperty(document.documentElement, 'clientWidth', {
        configurable: true,
        value: 1440,
      });
      Object.defineProperty(document.documentElement, 'clientHeight', {
        configurable: true,
        value: 900,
      });

      const canvasMock = installWebGL2And2dCanvasMock();
      const railRect = { top: 58, left: 1030, width: 398, height: 830 };
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      const attachSpy = vi
        .spyOn(SoftGlassEngine.prototype, 'attachSurface')
        .mockImplementation(function (this: SoftGlassEngine, el, opts) {
          mockRect(el, railRect);
          return origAttach.call(this, el, opts);
        });

      try {
        const h = createHarness(
          makeConfig({
            source: { kind: 'static-image', path: 'C:\\Walls\\hero.avif' },
            i18nEnabled: true,
            i18nLocale: 'en',
          }),
          { hostLocale: makeHostLocale('en', { officialEnabled: false }) }
        );
        harnesses.push(h);
        const ac = new AbortController();
        controllers.push(ac);

        consolePlugin.mount(h.ctx, ac.signal);
        const shadow = openConsole(raf!);

        const rail = shadow.querySelector<HTMLElement>('.ap-rail')!;
        const railPlate = rail.querySelector<HTMLElement>(':scope > .ap-rail-glass-plate')!;
        const railInner = rail.querySelector<HTMLElement>(':scope > .ap-rail-inner')!;
        expect(rail).not.toBeNull();
        expect(railPlate).not.toBeNull();
        expect(railInner).not.toBeNull();

        // Trigger local point-light underlay canvas creation inside ShadowRoot
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(1180, 260, true, true);
          const localCanvas = railPlate.nextElementSibling as HTMLCanvasElement | null;
          expect(localCanvas, 'sg-point-light-local canvas must mount between railPlate and railInner').not.toBeNull();
          expect(localCanvas!.tagName).toBe('CANVAS');
          expect(localCanvas!.classList.contains('sg-point-light-local')).toBe(true);

          const assertFooterlessAndRailChildren = (label: string) => {
            expect(shadow.querySelector('.ap-statusbar'), `${label}: zero .ap-statusbar`).toBeNull();
            expect(shadow.querySelector('footer'), `${label}: zero <footer>`).toBeNull();
            expect(
              shadow.querySelector('[role="contentinfo"]'),
              `${label}: zero contentinfo footer`
            ).toBeNull();
            expect(
              Array.from(rail.children),
              `${label}: rail.children must strictly remain [railPlate, localCanvas, railInner]`
            ).toEqual([railPlate, localCanvas, railInner]);

            const innerChildren = Array.from(railInner.children);
            expect(
              innerChildren.map((el) => `${el.tagName}.${el.className}`),
              `${label}: railInner has only header, tabs, body (zero footer & non-nested popover-layer)`
            ).toEqual([
              'HEADER.ap-header',
              'NAV.ap-tabs',
              'DIV.ap-body',
            ]);
            const popoverLayer = shadow.querySelector<HTMLElement>('.ap-popover-layer');
            expect(popoverLayer, `${label}: .ap-popover-layer must exist`).not.toBeNull();
            expect(
              rail.nextElementSibling,
              `${label}: .ap-popover-layer must be a non-nested sibling of .ap-rail`
            ).toBe(popoverLayer);
            expect(
              popoverLayer!.closest('[data-apogee-glass-host]'),
              `${label}: .ap-popover-layer must never be nested inside any Soft Glass host`
            ).toBeNull();
          };

          // Verify across ALL 4 tabs: Appearance (0), Stage (1), Workbench (2), System (3)
          for (const tabIdx of [0, 1, 2, 3] as const) {
            selectTab(shadow, tabIdx);
            engine.setPointLightCursor(1185 + tabIdx * 5, 270, true, true);
            assertFooterlessAndRailChildren(`Tab ${tabIdx}`);
          }

          // Also verify while header Tooltip AND Workbench Select listbox are simultaneously open!
          selectTab(shadow, 2);
          const resetBtn = shadow.querySelector<HTMLButtonElement>('.ap-reset-btn')!;
          resetBtn.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
          expect(shadow.querySelector('[role="tooltip"]')).not.toBeNull();

          const selectTrigger = shadow.querySelector<HTMLButtonElement>('button.ap-select')!;
          selectTrigger.click();
          expect(shadow.querySelector('.ap-popover-layer [role="listbox"]')).not.toBeNull();

          engine.setPointLightCursor(1210, 320, true, true);
          assertFooterlessAndRailChildren('Workbench with open Tooltip + portaled Select listbox');
        } finally {
          releaseSharedSoftGlassEngine(document);
        }
      } finally {
        attachSpy.mockRestore();
        canvasMock.restore();
      }
    });
  });
});
