import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApogeeConfig,
  DaemonCapabilities,
  PluginId,
  ServerMessage,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import { DomEventHub } from '../dom-hub';
import { LocalFontLoader } from '../font-loader';
import { HostAdapter } from '../host-adapter';
import * as hostSelectors from '../host-adapter/selectors';
import { HostLifecycleStream } from '../host-lifecycle';
import * as hostLocaleMod from '../host-locale';
import {
  isValidLocaleTag,
  readHostDocumentLocale,
  readHostLocaleState,
  resolveApogeeUiLocale,
  type ApogeeUiLocale,
  type HostLocaleState,
} from '../host-locale';
import * as kernelMod from '../index';
import { bootApogee } from '../index';
import { GatewayModuleLoader } from '../module-loader';
import { PerfGovernor } from '../perf-governor';
import type { ApogeePlugin, PluginContext } from '../plugin-registry';
import type { RpcClient } from '../rpc-client';
import consolePlugin, { buildDefaultConfigResetPatch } from '../../../plugins/console/src/index';
import { flushMicrotasks, makeDefaultV4Config } from './_harness';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

const DEFAULT_WALLPAPER_STATUS: WallpaperStatus = {
  workerRunning: false,
  paused: true,
  activeFps: 0,
  mediaUrl: null,
  backend: 'off',
  lastError: null,
};

function makeCapabilities(): DaemonCapabilities {
  return {
    platform: 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: true,
    weLiveCaptureSupported: true,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    systemTerminalFont: undefined,
    recommendedFonts: [],
  };
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = FakeWebSocket.OPEN;
  sent: unknown[] = [];
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitOpen(): void {
    for (const cb of this.listeners.get('open') ?? []) cb({});
  }

  emitMessage(msg: ServerMessage): void {
    const payload = { data: JSON.stringify(msg) };
    for (const cb of this.listeners.get('message') ?? []) cb(payload);
  }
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

function setGlobalChrome(descriptor: PropertyDescriptor | undefined): () => void {
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, 'chrome');
  const prevDescriptor = hadOwn ? Object.getOwnPropertyDescriptor(globalThis, 'chrome') : undefined;

  if (descriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'chrome');
  } else {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      ...descriptor,
    });
  }

  return () => {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'chrome', prevDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'chrome');
    }
  };
}

async function flushMutations(): Promise<void> {
  await flushMicrotasks(6);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushMicrotasks(4);
}

describe('Passive Host Locale Tracking — Adversarial Black-Box Suite', () => {
  let restoreChrome: (() => void) | null = null;
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
    document.documentElement.className = '';
    for (const node of Array.from(document.documentElement.children)) {
      if (node !== document.head && node !== document.body) node.remove();
    }
    restoreChrome = setGlobalChrome(undefined);
  });

  afterEach(() => {
    const teardown = (globalThis as Record<string, unknown>).__apogeeTeardown;
    if (typeof teardown === 'function') {
      (teardown as () => void)();
    }
    delete (globalThis as Record<string, unknown>).__apogeeTeardown;
    delete (globalThis as Record<string, unknown>).__apogeeDiagnostics;
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
    restoreChrome?.();
    restoreChrome = null;
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
    for (const node of Array.from(document.documentElement.children)) {
      if (node !== document.head && node !== document.body) node.remove();
    }
  });

  // ===========================================================================
  // 1. isValidLocaleTag — strict BCP-47 & boundary validation
  // ===========================================================================
  describe('isValidLocaleTag', () => {
    it('accepts valid BCP-47 hyphen-separated ASCII alphanumeric tags up to trimmed length 64', () => {
      const exact64 = 'en-' + Array(10).fill('abcde').join('-') + '-x';
      expect(exact64.length).toBe(64);

      const validTags = [
        'a',
        'en',
        'zh',
        'zh-CN',
        'zh-TW',
        'zh-HK',
        'zh-MO',
        'zh-SG',
        'zh-Hans',
        'zh-Hant',
        'zh-Hans-CN',
        'zh-Hant-HK',
        'es-419',
        'ja-JP',
        'de-DE',
        'pt-BR',
        'sr-Cyrl-RS',
        'en-US-x-twain',
        '  zh-CN  ',
        `\t${exact64}\n`,
        exact64,
      ];

      for (const tag of validTags) {
        expect(isValidLocaleTag(tag), `expected valid locale tag: ${JSON.stringify(tag)}`).toBe(
          true
        );
      }
    });

    it('rejects empty, whitespace, non-strings, underscores, >64 chars, path traversal, control/unicode, and malformed hyphens', () => {
      const exact65 = 'en-' + Array(10).fill('abcde').join('-') + '-xy';
      expect(exact65.length).toBe(65);

      const invalidValues: unknown[] = [
        // Empty / whitespace
        '',
        ' ',
        '   ',
        '\t',
        '\n',
        '\r\n',
        // Non-strings
        null,
        undefined,
        0,
        42,
        NaN,
        Infinity,
        true,
        false,
        {},
        [],
        ['en'],
        Symbol('en'),
        () => 'en',
        new String('en'),
        { toString: () => 'en' },
        // Underscores
        'zh_CN',
        'en_US',
        'zh-Hans_CN',
        '_',
        'en_',
        '_en',
        // Overlong (> 64 trimmed chars)
        exact65,
        `  ${exact65}  `,
        'a'.repeat(65),
        'en-' + 'a'.repeat(200),
        // Path traversal / filesystem separators
        '../en',
        '..\\en',
        'en/../zh-CN',
        'en/zh',
        'en\\zh',
        '/etc/passwd',
        '..',
        '.',
        // Query / hash / punctuation / encoding
        'en?foo=bar',
        'en#frag',
        'en&x=1',
        'en%20US',
        'en.US',
        'en:US',
        'en;q=0.9',
        'en@euro',
        'en+US',
        'en=US',
        'en*',
        // Control chars / NUL / header injection
        'en\x00',
        'en\x00-US',
        'en\r\nX-Inject: 1',
        'en\nUS',
        'en\tUS',
        'en\x1fUS',
        'en\x7f',
        // Internal whitespace
        'en US',
        'zh -CN',
        'zh- CN',
        // Non-ASCII / homoglyphs / zero-width / fullwidth
        'zh-ＣＮ',
        'еn', // Cyrillic 'е'
        '中文',
        'en-🚀',
        'en\u200b-US',
        'en\u00a0US',
        'fr-é',
        // Leading / trailing / consecutive hyphens
        '-',
        '--',
        '-en',
        'en-',
        'zh--CN',
        'en---US',
        '-zh-CN-',
        // Injection payloads
        '<script>alert(1)</script>',
        'en" onload="1',
        "en' OR '1'='1",
      ];

      for (const bad of invalidValues) {
        expect(isValidLocaleTag(bad), `expected invalid locale tag: ${String(bad)}`).toBe(false);
      }
    });
  });

  // ===========================================================================
  // 2. readHostDocumentLocale — priority order, filtering & hostile envs
  // ===========================================================================
  describe('readHostDocumentLocale', () => {
    it('follows priority order: html[lang] > chrome.i18n.getUILanguage() (normalizing _ to -) > "en"', () => {
      restoreChrome?.();
      restoreChrome = setGlobalChrome({
        value: { i18n: { getUILanguage: () => 'zh_CN' } },
      });

      // Priority 1 overrides Priority 2
      document.documentElement.setAttribute('lang', 'zh-TW');
      expect(readHostDocumentLocale(document)).toBe('zh-TW');

      // Trims whitespace around valid html[lang]
      document.documentElement.setAttribute('lang', '  ja-JP  ');
      expect(readHostDocumentLocale(document)).toBe('ja-JP');

      // Preserves valid non-Chinese / non-English locales verbatim
      for (const tag of ['de-DE', 'ko-KR', 'pt-BR', 'es-419', 'ar-SA', 'he-IL']) {
        document.documentElement.setAttribute('lang', tag);
        expect(readHostDocumentLocale(document)).toBe(tag);
      }

      // Falls through to Priority 2 when html[lang] is absent or empty, normalizing _ -> -
      document.documentElement.removeAttribute('lang');
      expect(readHostDocumentLocale(document)).toBe('zh-CN');

      document.documentElement.setAttribute('lang', '   ');
      expect(readHostDocumentLocale(document)).toBe('zh-CN');

      // Multi-underscore normalization in chrome.i18n.getUILanguage()
      restoreChrome();
      restoreChrome = setGlobalChrome({
        value: { i18n: { getUILanguage: () => '  zh_Hant_HK  ' } },
      });
      expect(readHostDocumentLocale(document)).toBe('zh-Hant-HK');

      // Falls through to 'en' when both html[lang] and chrome.i18n are absent
      restoreChrome();
      restoreChrome = setGlobalChrome(undefined);
      expect(readHostDocumentLocale(document)).toBe('en');
    });

    it('rejects "auto", pseudo-locales en-XA / en-XB (case-insensitive), and invalid tags at every tier', () => {
      restoreChrome?.();
      restoreChrome = setGlobalChrome({
        value: { i18n: { getUILanguage: () => 'fr_CA' } },
      });

      const rejectedHtmlLangs = [
        'auto',
        'AUTO',
        'Auto',
        '  AuTo  ',
        'en-XA',
        'en-xa',
        'EN-XA',
        'En-Xa',
        '  en-xa  ',
        'en-XB',
        'en-xb',
        'EN-XB',
        'En-Xb',
        'zh_CN', // underscores in html[lang] are invalid BCP-47
        '../etc/passwd',
        'en?query=1',
        'zh--CN',
        'a'.repeat(65),
        '',
      ];

      for (const rejected of rejectedHtmlLangs) {
        document.documentElement.setAttribute('lang', rejected);
        expect(
          readHostDocumentLocale(document),
          `html[lang]=${JSON.stringify(rejected)} must fall through to chrome.i18n`
        ).toBe('fr-CA');
      }

      // Now reject every invalid / auto / pseudo-locale returned by chrome.i18n.getUILanguage()
      document.documentElement.removeAttribute('lang');
      const rejectedChromeReturns: unknown[] = [
        'auto',
        'AUTO',
        'Auto',
        'en-XA',
        'en_XA',
        'EN_xa',
        'en-XB',
        'en_XB',
        'EN_xb',
        '../zh-CN',
        'en?x=1',
        'zh--CN',
        'a'.repeat(65),
        '',
        '   ',
        null,
        undefined,
        123,
        {},
        ['zh-CN'],
      ];

      for (const bad of rejectedChromeReturns) {
        restoreChrome();
        restoreChrome = setGlobalChrome({
          value: { i18n: { getUILanguage: () => bad } },
        });
        expect(
          readHostDocumentLocale(document),
          `chrome.i18n return ${String(bad)} must fall back to "en"`
        ).toBe('en');
      }
    });

    it('reads either getAttribute("lang") or .lang on custom documents and never mutates host state', () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        throw new Error('passive locale reader must never call fetch');
      });

      const attrOnlyDoc = {
        documentElement: {
          getAttribute: (name: string) => (name === 'lang' ? 'zh-SG' : null),
          lang: '',
        },
      } as unknown as Document;
      expect(readHostDocumentLocale(attrOnlyDoc)).toBe('zh-SG');

      const propOnlyDoc = {
        documentElement: {
          getAttribute: () => null,
          lang: 'zh-MO',
        },
      } as unknown as Document;
      expect(readHostDocumentLocale(propOnlyDoc)).toBe('zh-MO');

      // Passive invariant: does not mutate documentElement.lang or call fetch
      document.documentElement.setAttribute('lang', 'en-XA');
      expect(readHostDocumentLocale(document)).toBe('en');
      expect(document.documentElement.getAttribute('lang')).toBe('en-XA');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('never throws on detached, null, or hostile/throwing documentElement and chrome.i18n getters', () => {
      // 1. Detached documentElement === null
      const detachedDoc = { documentElement: null } as unknown as Document;
      expect(() => readHostDocumentLocale(detachedDoc)).not.toThrow();
      expect(readHostDocumentLocale(detachedDoc)).toBe('en');

      // 2. Hostile documentElement getter throws -> still falls back to chrome.i18n
      restoreChrome?.();
      restoreChrome = setGlobalChrome({
        value: { i18n: { getUILanguage: () => 'zh_TW' } },
      });
      const throwingDoc = {} as Document;
      Object.defineProperty(throwingDoc, 'documentElement', {
        get() {
          throw new Error('detached frame SecurityError');
        },
      });
      expect(() => readHostDocumentLocale(throwingDoc)).not.toThrow();
      expect(readHostDocumentLocale(throwingDoc)).toBe('zh-TW');

      // 3. Hostile getAttribute + throwing .lang -> falls back cleanly
      const poisonedRoot = {} as HTMLElement;
      Object.defineProperty(poisonedRoot, 'getAttribute', {
        value: () => {
          throw new TypeError('getAttribute exploded');
        },
      });
      Object.defineProperty(poisonedRoot, 'lang', {
        get() {
          throw new TypeError('lang getter exploded');
        },
      });
      const poisonedDoc = { documentElement: poisonedRoot } as unknown as Document;
      expect(() => readHostDocumentLocale(poisonedDoc)).not.toThrow();
      expect(readHostDocumentLocale(poisonedDoc)).toBe('zh-TW');

      // 4. Throwing globalThis.chrome getter -> falls back to 'en'
      restoreChrome();
      restoreChrome = setGlobalChrome({
        get() {
          throw new Error('chrome getter blocked');
        },
      });
      expect(() => readHostDocumentLocale(detachedDoc)).not.toThrow();
      expect(readHostDocumentLocale(detachedDoc)).toBe('en');

      // 5. Throwing chrome.i18n getter -> falls back to 'en'
      restoreChrome();
      const throwingChrome = {};
      Object.defineProperty(throwingChrome, 'i18n', {
        get() {
          throw new Error('i18n getter blocked');
        },
      });
      restoreChrome = setGlobalChrome({ value: throwingChrome });
      expect(() => readHostDocumentLocale(detachedDoc)).not.toThrow();
      expect(readHostDocumentLocale(detachedDoc)).toBe('en');

      // 6. Throwing chrome.i18n.getUILanguage() -> falls back to 'en'
      restoreChrome();
      restoreChrome = setGlobalChrome({
        value: {
          i18n: {
            getUILanguage() {
              throw new Error('getUILanguage crashed');
            },
          },
        },
      });
      expect(() => readHostDocumentLocale(detachedDoc)).not.toThrow();
      expect(readHostDocumentLocale(detachedDoc)).toBe('en');

      // 7. Non-callable getUILanguage -> falls back to 'en'
      for (const nonFn of [null, 42, 'zh-CN', {}]) {
        restoreChrome();
        restoreChrome = setGlobalChrome({
          value: { i18n: { getUILanguage: nonFn } },
        });
        expect(() => readHostDocumentLocale(detachedDoc)).not.toThrow();
        expect(readHostDocumentLocale(detachedDoc)).toBe('en');
      }
    });
  });

  // ===========================================================================
  // 3. resolveApogeeUiLocale & readHostLocaleState
  // ===========================================================================
  describe('resolveApogeeUiLocale & readHostLocaleState', () => {
    it('maps Simplified Chinese tags (including zh-Hans-*) to zh-CN, prioritizing script Hans over region', () => {
      const simplifiedCases = [
        'zh',
        'ZH',
        'Zh',
        'zh-CN',
        'zh-cn',
        'ZH-CN',
        'Zh-Cn',
        'zh-SG',
        'zh-sg',
        'ZH-SG',
        'zh-Hans',
        'zh-hans',
        'ZH-HANS',
        'zh-Hans-CN',
        'zh-Hans-SG',
        'zh-Hans-US',
        'zh-Hans-HK', // script Hans takes precedence over region HK
        'zh-Hans-TW', // script Hans takes precedence over region TW
        '  zh-CN  ',
      ];

      const failures: string[] = [];
      for (const tag of simplifiedCases) {
        const actual = resolveApogeeUiLocale(tag);
        if (actual !== 'zh-CN') {
          failures.push(`${JSON.stringify(tag)} -> ${JSON.stringify(actual)} (expected "zh-CN")`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('maps Traditional Chinese tags (including zh-Hant-*) to zh-TW, prioritizing script Hant over region', () => {
      const traditionalCases = [
        'zh-TW',
        'zh-tw',
        'ZH-TW',
        'zh-HK',
        'zh-hk',
        'ZH-HK',
        'zh-MO',
        'zh-mo',
        'ZH-MO',
        'zh-Hant',
        'zh-hant',
        'ZH-HANT',
        'zh-Hant-TW',
        'zh-Hant-HK',
        'zh-Hant-MO',
        'zh-Hant-US',
        'zh-Hant-CN', // script Hant takes precedence over region CN
        '  zh-TW  ',
      ];

      const failures: string[] = [];
      for (const tag of traditionalCases) {
        const actual = resolveApogeeUiLocale(tag);
        if (actual !== 'zh-TW') {
          failures.push(`${JSON.stringify(tag)} -> ${JSON.stringify(actual)} (expected "zh-TW")`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('maps all other, unsupported, nullish, and invalid locales to en', () => {
      const fallbackEnCases: Array<string | null | undefined> = [
        null,
        undefined,
        '',
        '   ',
        'en',
        'en-US',
        'en-GB',
        'en-XA',
        'en-XB',
        'auto',
        'ja',
        'ja-JP',
        'ko',
        'ko-KR',
        'de',
        'de-DE',
        'fr-FR',
        'es-419',
        'pt-BR',
        'ru-RU',
        'ar-SA',
        'he-IL',
        // Non-zh prefix spoofing
        'zhx',
        'zhx-CN',
        'x-zh-CN',
        'en-zh-CN',
        'en-zh-TW',
        // Invalid tags
        'zh_CN',
        'zh_TW',
        '../zh-CN',
        'zh--CN',
        'zh-CN\x00',
        'zh-CN?a=1',
        123 as unknown as string,
      ];

      const failures: string[] = [];
      for (const tag of fallbackEnCases) {
        const actual = resolveApogeeUiLocale(tag);
        if (actual !== 'en') {
          failures.push(`${String(tag)} -> ${JSON.stringify(actual)} (expected "en")`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('maps unsupported or spoofed zh-* subtags (outside zh-CN/zh-SG/zh-Hans-* and zh-TW/zh-HK/zh-MO/zh-Hant-*) to en', () => {
      const unsupportedZhSubtags = [
        'zh-CNx',
        'zh-TWx',
        'zh-Hansx',
        'zh-Hantx',
        'zh-Latn',
        'zh-Latn-pinyin',
      ];

      const failures: string[] = [];
      for (const tag of unsupportedZhSubtags) {
        const actual = resolveApogeeUiLocale(tag);
        if (actual !== 'en') {
          failures.push(`${JSON.stringify(tag)} -> ${JSON.stringify(actual)} (expected "en")`);
        }
      }
      expect(failures).toEqual([]);
    });

    it('readHostLocaleState pairs exact effectiveLocale with mapped uiLocale', () => {
      const matrix: Array<{
        htmlLang: string | null;
        chromeLang?: string;
        expected: HostLocaleState;
      }> = [
        { htmlLang: 'zh-CN', expected: { effectiveLocale: 'zh-CN', uiLocale: 'zh-CN' } },
        { htmlLang: 'zh-SG', expected: { effectiveLocale: 'zh-SG', uiLocale: 'zh-CN' } },
        { htmlLang: 'zh-HK', expected: { effectiveLocale: 'zh-HK', uiLocale: 'zh-TW' } },
        { htmlLang: 'zh-MO', expected: { effectiveLocale: 'zh-MO', uiLocale: 'zh-TW' } },
        { htmlLang: 'zh-TW', expected: { effectiveLocale: 'zh-TW', uiLocale: 'zh-TW' } },
        { htmlLang: 'ja-JP', expected: { effectiveLocale: 'ja-JP', uiLocale: 'en' } },
        { htmlLang: 'de-DE', expected: { effectiveLocale: 'de-DE', uiLocale: 'en' } },
        { htmlLang: 'en-XA', expected: { effectiveLocale: 'en', uiLocale: 'en' } },
        {
          htmlLang: 'auto',
          chromeLang: 'zh_MO',
          expected: { effectiveLocale: 'zh-MO', uiLocale: 'zh-TW' },
        },
        {
          htmlLang: null,
          chromeLang: 'zh_Hans_SG',
          expected: { effectiveLocale: 'zh-Hans-SG', uiLocale: 'zh-CN' },
        },
      ];

      for (const row of matrix) {
        if (row.htmlLang === null) {
          document.documentElement.removeAttribute('lang');
        } else {
          document.documentElement.setAttribute('lang', row.htmlLang);
        }
        restoreChrome?.();
        restoreChrome = setGlobalChrome(
          row.chromeLang
            ? { value: { i18n: { getUILanguage: () => row.chromeLang } } }
            : undefined
        );
        expect(readHostLocaleState(document)).toEqual(row.expected);
      }
    });
  });

  // ===========================================================================
  // 4. Permanent removal & architectural boundary invariants
  // ===========================================================================
  describe('Permanent host-i18n removal invariants', () => {
    const FORBIDDEN_LEGACY_EXPORTS = [
      'HOST_LOCALE_API',
      'discoverOfficialHostI18n',
      'formatChromeI18nMessage',
      'resolveHostI18nCatalogUrl',
      'DEFAULT_SUPPORTED_HOST_LOCALES',
      'normalizeHostLocale',
      'resolveEffectiveLocale',
      'isRtlLocale',
      'filterSupportedLocales',
      'readOriginalHostI18nSnapshot',
    ] as const;

    it('exposes zero deleted host-i18n exports from host-locale.ts or kernel index.ts', () => {
      for (const name of FORBIDDEN_LEGACY_EXPORTS) {
        expect(name in hostLocaleMod, `host-locale.ts must not export ${name}`).toBe(false);
        expect(name in kernelMod, `kernel/index.ts must not export ${name}`).toBe(false);
      }

      expect(Object.keys(hostLocaleMod).sort()).toEqual([
        'isValidLocaleTag',
        'readHostDocumentLocale',
        'readHostLocaleState',
        'resolveApogeeUiLocale',
      ]);
    });

    it('confirms packages/plugins/host-i18n directory is deleted and vite.config.ts does not bundle it', () => {
      const hostI18nDir = path.join(REPO_ROOT, 'packages/plugins/host-i18n');
      expect(fs.existsSync(hostI18nDir)).toBe(false);

      const viteConfig = fs.readFileSync(path.join(REPO_ROOT, 'vite.config.ts'), 'utf8');
      expect(viteConfig).not.toContain('plugins/host-i18n');
      expect(viteConfig).not.toContain('host-i18n');
    });

    it('confirms HostAdapter removed getChromeContainers & isProtectedContentNode and selectors removed CHROME_SLOTS while preserving PROTECTED_SEL & SWARM_SLOTS', () => {
      const adapter = new HostAdapter(document);
      expect('getChromeContainers' in HostAdapter.prototype).toBe(false);
      expect('isProtectedContentNode' in HostAdapter.prototype).toBe(false);
      expect('getChromeContainers' in adapter).toBe(false);
      expect('isProtectedContentNode' in adapter).toBe(false);

      expect('CHROME_SLOTS' in hostSelectors).toBe(false);
      expect('PROTECTED_SEL' in hostSelectors).toBe(true);
      expect('SWARM_SLOTS' in hostSelectors).toBe(true);
      expect(typeof hostSelectors.PROTECTED_SEL).toBe('string');
      expect(hostSelectors.PROTECTED_SEL.trim().length).toBeGreaterThan(0);
      expect(typeof hostSelectors.SWARM_SLOTS).toBe('object');
      expect(Object.keys(hostSelectors.SWARM_SLOTS).length).toBeGreaterThan(0);
    });
  });

  // ===========================================================================
  // 5. Kernel live passive reactivity & zero-residue teardown
  // ===========================================================================
  describe('Kernel bootApogee passive locale reactivity & zero-residue teardown', () => {
    it('reacts passively to html[lang] changes via HostLifecycleStream without mutating host or fetching /i18n/, and tears down with zero lingering observers', async () => {
      FakeWebSocket.instances = [];
      (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('{}', { status: 200 }));
      vi.spyOn(LocalFontLoader.prototype, 'loadAll').mockResolvedValue([]);

      let capturedCtx: PluginContext | null = null;
      const loadedPaths: string[] = [];
      vi.spyOn(GatewayModuleLoader.prototype, 'load').mockImplementation(
        async (modulePath: string) => {
          loadedPaths.push(modulePath);
          const id: PluginId = modulePath.includes('console') ? 'console' : 'theme-optics';
          const plugin: ApogeePlugin = {
            id,
            tier: id === 'theme-optics' ? 'core' : 'workbench',
            mount(ctx) {
              if (id === 'theme-optics') capturedCtx = ctx;
            },
          };
          return { default: plugin } as never;
        }
      );

      // Watch any writes to html[lang] or html[dir] to confirm kernel never writes them
      const rawSetAttribute = document.documentElement.setAttribute.bind(document.documentElement);
      const langWrites: Array<{ byTest: boolean; attr: string; val: string }> = [];
      let testMutating = false;
      vi.spyOn(document.documentElement, 'setAttribute').mockImplementation(
        (attr: string, val: string) => {
          if (attr === 'lang' || attr === 'dir') {
            langWrites.push({ byTest: testMutating, attr, val });
          }
          return rawSetAttribute(attr, val);
        }
      );

      const setHostLang = (value: string | null) => {
        testMutating = true;
        try {
          if (value === null) {
            document.documentElement.removeAttribute('lang');
          } else {
            document.documentElement.setAttribute('lang', value);
          }
        } finally {
          testMutating = false;
        }
      };

      setHostLang('en');

      bootApogee({
        origin: 'http://127.0.0.1:49995',
        token: 'test-token',
        epoch: 1,
        role: 'primary',
      });

      const ws = FakeWebSocket.instances[0];
      expect(ws).toBeDefined();
      ws.emitOpen();
      ws.emitMessage({
        type: 'welcome',
        daemon_version: '0.1.0',
        boot_epoch: 1,
        config: makeDefaultV4Config(),
        capabilities: makeCapabilities(),
        wallpaper: DEFAULT_WALLPAPER_STATUS,
      });

      await vi.waitFor(() => {
        expect(capturedCtx).not.toBeNull();
      });
      const ctx = capturedCtx!;

      // Never attempts to load host-i18n plugin
      expect(loadedPaths.some((p) => p.includes('host-i18n'))).toBe(false);
      expect(ctx.getActivePlugins()).not.toContain('host-i18n');
      expect(ctx.getHostLocale?.()).toEqual({ effectiveLocale: 'en', uiLocale: 'en' });

      const stateSpy = vi.fn();
      const remountSpy = vi.fn();
      const listenerAc = new AbortController();
      ctx.onStateChange(stateSpy, listenerAc.signal);
      ctx.lifecycle.onShellRemount(remountSpy, listenerAc.signal);

      const transitions: Array<{
        lang: string | null;
        expected: HostLocaleState;
        expectStateNotify: boolean;
      }> = [
        { lang: 'zh-CN', expected: { effectiveLocale: 'zh-CN', uiLocale: 'zh-CN' }, expectStateNotify: true },
        // Redundant same-value mutation must NOT fire a duplicate state notification
        { lang: 'zh-CN', expected: { effectiveLocale: 'zh-CN', uiLocale: 'zh-CN' }, expectStateNotify: false },
        { lang: 'zh-TW', expected: { effectiveLocale: 'zh-TW', uiLocale: 'zh-TW' }, expectStateNotify: true },
        { lang: 'ja', expected: { effectiveLocale: 'ja', uiLocale: 'en' }, expectStateNotify: true },
        { lang: 'en-XA', expected: { effectiveLocale: 'en', uiLocale: 'en' }, expectStateNotify: true },
        // '' still resolves to en/en so state is unchanged
        { lang: '', expected: { effectiveLocale: 'en', uiLocale: 'en' }, expectStateNotify: false },
        { lang: 'zh-HK', expected: { effectiveLocale: 'zh-HK', uiLocale: 'zh-TW' }, expectStateNotify: true },
        { lang: null, expected: { effectiveLocale: 'en', uiLocale: 'en' }, expectStateNotify: true },
      ];

      for (const step of transitions) {
        const beforeStateCalls = stateSpy.mock.calls.length;
        setHostLang(step.lang);
        await flushMutations();

        expect(
          ctx.getHostLocale?.(),
          `after html[lang]=${JSON.stringify(step.lang)}`
        ).toEqual(step.expected);

        if (step.expectStateNotify) {
          expect(
            stateSpy.mock.calls.length,
            `expected onStateChange for html[lang]=${JSON.stringify(step.lang)}`
          ).toBeGreaterThan(beforeStateCalls);
        } else {
          expect(
            stateSpy.mock.calls.length,
            `expected no spurious onStateChange for html[lang]=${JSON.stringify(step.lang)}`
          ).toBe(beforeStateCalls);
        }
      }

      expect(remountSpy.mock.calls.some(([ev]) => ev?.reason === 'lang-changed')).toBe(true);

      // Zero kernel-initiated writes to html[lang] or html[dir]
      expect(langWrites.filter((w) => !w.byTest)).toEqual([]);

      // Zero /i18n/ network fetches ever performed
      for (const [urlArg] of fetchSpy.mock.calls) {
        expect(String(urlArg)).not.toMatch(/\/i18n\b|i18n/i);
      }

      // 1. Aborting individual subscriber stops its callbacks while kernel remains alive
      listenerAc.abort();
      const afterAbortStateCalls = stateSpy.mock.calls.length;
      const afterAbortRemountCalls = remountSpy.mock.calls.length;
      const postTeardownSpy = vi.fn();
      const secondAc = new AbortController();
      ctx.onStateChange(postTeardownSpy, secondAc.signal);

      setHostLang('zh-CN');
      await flushMutations();
      expect(stateSpy.mock.calls.length).toBe(afterAbortStateCalls);
      expect(remountSpy.mock.calls.length).toBe(afterAbortRemountCalls);
      expect(postTeardownSpy).toHaveBeenCalledTimes(1);
      expect(ctx.getHostLocale?.()).toEqual({ effectiveLocale: 'zh-CN', uiLocale: 'zh-CN' });

      // 2. Shutdown / teardown disconnects all observers & listeners cleanly and is idempotent
      const teardown = (globalThis as Record<string, unknown>).__apogeeTeardown as () => void;
      expect(typeof teardown).toBe('function');
      ws.emitMessage({ type: 'shutdown', reason: 'test-teardown' });
      expect(() => teardown()).not.toThrow();

      const afterTeardownCalls = postTeardownSpy.mock.calls.length;
      setHostLang('zh-TW');
      await flushMutations();
      setHostLang('de-DE');
      await flushMutations();
      expect(postTeardownSpy.mock.calls.length).toBe(afterTeardownCalls);
      // Host locale snapshot stops updating once kernel lifecycle observers are torn down
      expect(ctx.getHostLocale?.()).toEqual({ effectiveLocale: 'zh-CN', uiLocale: 'zh-CN' });
    });

    it('sub-panel bootApogee never loads host-i18n, stays passive on html[lang] changes, and tears down cleanly', async () => {
      FakeWebSocket.instances = [];
      (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('{}', { status: 200 }));
      vi.spyOn(LocalFontLoader.prototype, 'loadAll').mockResolvedValue([]);

      const loadedPaths: string[] = [];
      let capturedCtx: PluginContext | null = null;
      vi.spyOn(GatewayModuleLoader.prototype, 'load').mockImplementation(
        async (modulePath: string) => {
          loadedPaths.push(modulePath);
          const plugin: ApogeePlugin = {
            id: 'theme-optics',
            tier: 'core',
            mount(ctx) {
              capturedCtx = ctx;
            },
          };
          return { default: plugin } as never;
        }
      );

      document.documentElement.setAttribute('lang', 'zh-TW');
      bootApogee({
        origin: 'http://127.0.0.1:49997',
        token: 'subpanel-token',
        epoch: 2,
        role: 'sub-panel',
      });

      const ws = FakeWebSocket.instances[0];
      ws.emitOpen();
      ws.emitMessage({
        type: 'welcome',
        daemon_version: '0.1.0',
        boot_epoch: 2,
        config: makeDefaultV4Config(),
        capabilities: makeCapabilities(),
        wallpaper: DEFAULT_WALLPAPER_STATUS,
      });

      await vi.waitFor(() => {
        expect(capturedCtx).not.toBeNull();
      });

      expect(loadedPaths).toEqual(['plugins/theme-optics.js']);
      expect(capturedCtx!.getHostLocale?.()).toEqual({
        effectiveLocale: 'zh-TW',
        uiLocale: 'zh-TW',
      });

      document.documentElement.setAttribute('lang', 'ja');
      await flushMutations();
      expect(fetchSpy).not.toHaveBeenCalled();

      const teardown = (globalThis as Record<string, unknown>).__apogeeTeardown as () => void;
      expect(() => teardown()).not.toThrow();
      expect(() => teardown()).not.toThrow();
    });
  });

  // ===========================================================================
  // 6. Console passive locale contract (no language controls + live re-render)
  // ===========================================================================
  describe('Console passive locale contract', () => {
    let raf: ReturnType<typeof installManualRaf> | null = null;

    beforeEach(() => {
      raf = installManualRaf();
    });

    afterEach(() => {
      raf?.restore();
      raf = null;
    });

    function mountConsoleWithLiveLocale(initialLang = 'en') {
      document.documentElement.setAttribute('lang', initialLang);

      // Mount a realistic Antigravity titlebar anchor for the Console trigger button
      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const moreBtn = document.createElement('button');
      moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
      toolbar.appendChild(moreBtn);
      document.body.appendChild(toolbar);

      const config: ApogeeConfig = makeDefaultV4Config({ kind: 'aurora-ripple' });
      const host = new HostAdapter(document);
      const domHub = new DomEventHub();
      const lifecycle = new HostLifecycleStream(host, domHub, document);
      const perf = new PerfGovernor(host);
      const fontLoader = new LocalFontLoader(
        { origin: 'http://127.0.0.1:49996', token: 'tok' },
        { doc: document, fetch: vi.fn() as unknown as typeof fetch }
      );
      const rpc = {
        buildMediaUrl: (p: string) => `http://127.0.0.1:49996${p}`,
      } as unknown as RpcClient;
      const patchConfig = vi.fn();
      const stateListeners = new Set<() => void>();
      const ac = new AbortController();

      let localeState: HostLocaleState = readHostLocaleState(document);
      const notify = () => {
        for (const fn of Array.from(stateListeners)) fn();
      };

      lifecycle.onShellRemount(() => {
        const next = readHostLocaleState(document);
        if (
          next.effectiveLocale !== localeState.effectiveLocale ||
          next.uiLocale !== localeState.uiLocale
        ) {
          localeState = next;
          notify();
        }
      }, ac.signal);

      const ctx: PluginContext = {
        host,
        domHub,
        lifecycle,
        fontLoader,
        perf,
        rpc,
        surfaceRole: 'primary',
        getConfig: () => config,
        patchConfig,
        getCapabilities: () => makeCapabilities(),
        getWallpaperStatus: () => DEFAULT_WALLPAPER_STATUS,
        getAdaptivePalette: () => null,
        getTelemetry: () => null,
        getHostLocale: () => localeState,
        getActivePlugins: () => ['theme-optics', 'console'],
        getDiagnostics: () => host.inspectDiagnostics('primary'),
        onStateChange: (fn, signal) => {
          stateListeners.add(fn);
          signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
        },
      };

      consolePlugin.mount(ctx, ac.signal);
      raf!.flushAll();

      const trigger = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(trigger).not.toBeNull();
      trigger!.click();
      raf!.flushAll();

      const consoleHost = document.getElementById('apogee-console-host');
      expect(consoleHost?.shadowRoot).not.toBeNull();
      const shadow = consoleHost!.shadowRoot!;

      return {
        shadow,
        trigger: trigger!,
        patchConfig,
        setExplicitLocale(next: HostLocaleState) {
          localeState = next;
          notify();
          raf!.flushAll();
        },
        dispose() {
          ac.abort();
          stateListeners.clear();
          lifecycle.dispose();
          domHub.dispose();
          perf.dispose();
          fontLoader.dispose();
        },
      };
    }

    it('console.css and buildDefaultConfigResetPatch contain zero legacy language-chip / popover-layer / i18n artifacts', () => {
      const consoleCss = fs.readFileSync(
        path.join(REPO_ROOT, 'packages/plugins/console/src/console.css'),
        'utf8'
      );
      expect(consoleCss).not.toContain('.ap-light-grid');
      expect(consoleCss).not.toContain('.ap-light-chip');
      expect(consoleCss).not.toContain('.ap-popover-layer');

      const resetPatch = buildDefaultConfigResetPatch(makeDefaultV4Config());
      expect('i18n' in (resetPatch as Record<string, unknown>)).toBe(false);
    });

    it('renders zero language-switching controls, chips, or popover layers across all tabs and exposes a read-only Host Locale diagnostic', () => {
      const mounted = mountConsoleWithLiveLocale('en');
      try {
        const tabButtons = Array.from(
          mounted.shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')
        );
        expect(tabButtons).toHaveLength(4);

        for (const tabBtn of tabButtons) {
          tabBtn.click();
          raf!.flushAll();

          expect(mounted.shadow.querySelector('.ap-light-grid')).toBeNull();
          expect(mounted.shadow.querySelector('.ap-light-chip')).toBeNull();
          expect(mounted.shadow.querySelector('.ap-popover-layer')).toBeNull();
          expect(mounted.shadow.querySelector('[data-apogee-i18n-controls="1"]')).toBeNull();
        }

        // Inspect Workbench / Tools tab specifically: zero <select>, zero .ap-select, zero combobox/listbox,
        // zero language/locale switching controls
        tabButtons[2].click();
        raf!.flushAll();
        const rail = mounted.shadow.querySelector<HTMLElement>('.ap-rail')!;
        expect(rail.querySelectorAll('select')).toHaveLength(0);
        expect(rail.querySelectorAll('.ap-select')).toHaveLength(0);
        expect(rail.querySelectorAll('[role="combobox"]')).toHaveLength(0);
        expect(rail.querySelectorAll('[role="listbox"]')).toHaveLength(0);
        expect(rail.textContent).not.toMatch(
          /Interface Language|Host Language|Host Localization|Localize Swarm|Language Switch|界面语言|宿主界面语言|宿主界面本地化/i
        );

        // Inspect System / Core tab: read-only Host Locale diagnostic row
        tabButtons[3].click();
        raf!.flushAll();
        const kvRows = Array.from(mounted.shadow.querySelectorAll<HTMLElement>('.ap-kv'));
        const localeRow = kvRows.find(
          (r) => r.querySelector('.ap-kv-k')?.textContent?.trim() === 'Host Locale'
        );
        expect(localeRow, 'System tab must render a Host Locale diagnostic row').toBeDefined();
        expect(localeRow!.querySelector('.ap-kv-v')?.textContent?.trim()).toBe('en');
        // Must be strictly read-only (no interactive inputs/selects/buttons/contenteditable)
        expect(
          localeRow!.querySelector('input, select, button, textarea, [contenteditable="true"]')
        ).toBeNull();
      } finally {
        mounted.dispose();
      }
    });

    it('re-renders Console labels cleanly across en, zh-CN, zh-TW and falls back to English UI while preserving raw effectiveLocale for ja / de-DE / regional Chinese', async () => {
      const mounted = mountConsoleWithLiveLocale('en');
      try {
        const getTabLabels = () =>
          Array.from(mounted.shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]')).map((b) =>
            b.textContent?.trim()
          );

        const openSystemTabAndFindLocaleRow = (expectedLabel: string) => {
          const tabs = Array.from(mounted.shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          tabs[3].click();
          raf!.flushAll();
          const rows = Array.from(mounted.shadow.querySelectorAll<HTMLElement>('.ap-kv'));
          return rows.find(
            (r) => r.querySelector('.ap-kv-k')?.textContent?.trim() === expectedLabel
          );
        };

        const expectations: Array<{
          langAttr: string;
          expectedUi: ApogeeUiLocale;
          expectedTabs: string[];
          expectedTriggerAria: string;
          expectedDiagLabel: string;
          expectedDiagValue: string;
        }> = [
          {
            langAttr: 'en',
            expectedUi: 'en',
            expectedTabs: ['Optics', 'Stage', 'Tools', 'Core'],
            expectedTriggerAria: 'Apogee Console',
            expectedDiagLabel: 'Host Locale',
            expectedDiagValue: 'en',
          },
          {
            langAttr: 'zh-CN',
            expectedUi: 'zh-CN',
            expectedTabs: ['光学', '舞台', '工具', '核心'],
            expectedTriggerAria: 'Apogee 控制台',
            expectedDiagLabel: '宿主语言',
            expectedDiagValue: 'zh-CN',
          },
          {
            langAttr: 'zh-TW',
            expectedUi: 'zh-TW',
            expectedTabs: ['光學', '舞台', '工具', '核心'],
            expectedTriggerAria: 'Apogee 控制台',
            expectedDiagLabel: '宿主語系',
            expectedDiagValue: 'zh-TW',
          },
          {
            langAttr: 'ja',
            expectedUi: 'en',
            expectedTabs: ['Optics', 'Stage', 'Tools', 'Core'],
            expectedTriggerAria: 'Apogee Console',
            expectedDiagLabel: 'Host Locale',
            expectedDiagValue: 'ja',
          },
          {
            langAttr: 'de-DE',
            expectedUi: 'en',
            expectedTabs: ['Optics', 'Stage', 'Tools', 'Core'],
            expectedTriggerAria: 'Apogee Console',
            expectedDiagLabel: 'Host Locale',
            expectedDiagValue: 'de-DE',
          },
          {
            langAttr: 'zh-HK',
            expectedUi: 'zh-TW',
            expectedTabs: ['光學', '舞台', '工具', '核心'],
            expectedTriggerAria: 'Apogee 控制台',
            expectedDiagLabel: '宿主語系',
            expectedDiagValue: 'zh-HK',
          },
          {
            langAttr: 'zh-SG',
            expectedUi: 'zh-CN',
            expectedTabs: ['光学', '舞台', '工具', '核心'],
            expectedTriggerAria: 'Apogee 控制台',
            expectedDiagLabel: '宿主语言',
            expectedDiagValue: 'zh-SG',
          },
          {
            langAttr: 'en-XA',
            expectedUi: 'en',
            expectedTabs: ['Optics', 'Stage', 'Tools', 'Core'],
            expectedTriggerAria: 'Apogee Console',
            expectedDiagLabel: 'Host Locale',
            expectedDiagValue: 'en',
          },
        ];

        for (const step of expectations) {
          document.documentElement.setAttribute('lang', step.langAttr);
          await flushMutations();
          raf!.flushAll();

          expect(resolveApogeeUiLocale(readHostDocumentLocale(document))).toBe(step.expectedUi);
          expect(getTabLabels(), `tabs for html[lang]=${step.langAttr}`).toEqual(step.expectedTabs);
          expect(mounted.trigger.getAttribute('aria-label')).toBe(step.expectedTriggerAria);

          const localeRow = openSystemTabAndFindLocaleRow(step.expectedDiagLabel);
          expect(
            localeRow,
            `missing diagnostic label ${step.expectedDiagLabel} for html[lang]=${step.langAttr}`
          ).toBeDefined();
          expect(localeRow!.querySelector('.ap-kv-v')?.textContent?.trim()).toBe(
            step.expectedDiagValue
          );
          expect(
            localeRow!.querySelector('input, select, button, textarea, [contenteditable="true"]')
          ).toBeNull();
        }

        // Purely passive: zero patchConfig writes triggered by locale transitions
        expect(mounted.patchConfig).not.toHaveBeenCalled();
      } finally {
        mounted.dispose();
      }

      // Zero-residue teardown verification
      expect(document.getElementById('apogee-console-host')).toBeNull();
      expect(document.querySelector('[data-apogee-trigger="1"]')).toBeNull();
      expect(document.getElementById('apogee-console-trigger-css')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });
});
