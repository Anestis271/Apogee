import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SUPPORTED_HOST_LOCALES,
  HOST_LOCALE_API,
  discoverOfficialHostI18n,
  filterSupportedLocales,
  formatChromeI18nMessage,
  isRtlLocale,
  isValidLocaleTag,
  normalizeHostLocale,
  readOriginalHostI18nSnapshot,
  resolveApogeeUiLocale,
  resolveEffectiveLocale,
  resolveHostI18nCatalogUrl,
  type HostI18nSnapshot,
  type OfficialHostI18nController,
} from '@apogee/kernel';

function makeMockController(
  initial: HostI18nSnapshot,
  supportedLocales: readonly string[] = ['en', 'zh-CN', 'zh-TW', 'ja', 'en-XA', 'en-XB']
) {
  let snap = { ...initial };
  const listeners = new Set<() => void>();
  const controller: OfficialHostI18nController = {
    get locale() {
      return snap.locale;
    },
    get preference() {
      return snap.preference;
    },
    get enabled() {
      return snap.enabled;
    },
    supportedLocales: [...supportedLocales],
    setLocale: vi.fn(async (next: string | null) => {
      snap = { ...snap, preference: next, locale: next ?? 'en' };
      for (const fn of Array.from(listeners)) fn();
      return true;
    }),
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    getLocaleSnapshot: vi.fn(() => snap),
  };

  return {
    controller,
    setSnapshot(next: HostI18nSnapshot) {
      snap = { ...next };
    },
    emit() {
      for (const fn of Array.from(listeners)) fn();
    },
  };
}

describe('host-locale: BCP-47 resolution, Chrome i18n formatting, catalog URL & React fiber discovery', () => {
  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('exposes frozen HOST_LOCALE_API matching all public re-exports', () => {
    expect(Object.isFrozen(HOST_LOCALE_API)).toBe(true);
    expect(HOST_LOCALE_API.defaultSupportedLocales).toBe(DEFAULT_SUPPORTED_HOST_LOCALES);
    expect(HOST_LOCALE_API.isValidLocaleTag).toBe(isValidLocaleTag);
    expect(HOST_LOCALE_API.filterSupportedLocales).toBe(filterSupportedLocales);
    expect(HOST_LOCALE_API.normalizeHostLocale).toBe(normalizeHostLocale);
    expect(HOST_LOCALE_API.resolveEffectiveLocale).toBe(resolveEffectiveLocale);
    expect(HOST_LOCALE_API.resolveApogeeUiLocale).toBe(resolveApogeeUiLocale);
    expect(HOST_LOCALE_API.isRtlLocale).toBe(isRtlLocale);
    expect(HOST_LOCALE_API.formatChromeI18nMessage).toBe(formatChromeI18nMessage);
    expect(HOST_LOCALE_API.resolveHostI18nCatalogUrl).toBe(resolveHostI18nCatalogUrl);
    expect(HOST_LOCALE_API.discoverOfficialHostI18n).toBe(discoverOfficialHostI18n);
    expect(HOST_LOCALE_API.readOriginalHostI18nSnapshot).toBe(readOriginalHostI18nSnapshot);
  });

  it('validates BCP-47 locale tags strictly and rejects traversal, query, control chars, and >64-char inputs', () => {
    const exact64 = `en-${'a'.repeat(61)}`;
    expect(exact64.length).toBe(64);
    const over64 = `en-${'a'.repeat(62)}`;
    expect(over64.length).toBe(65);

    for (const valid of ['en', 'zh-CN', 'zh-TW', 'es-419', 'zh-Hans-CN', '  ja  ', exact64]) {
      expect(isValidLocaleTag(valid), `expected valid tag: ${valid}`).toBe(true);
    }

    const invalid: unknown[] = [
      '',
      '   ',
      null,
      undefined,
      42,
      true,
      {},
      ['zh-CN'],
      over64,
      '-en',
      'en-',
      '-',
      'zh--CN',
      'zh_CN',
      'en_US',
      '../zh-CN',
      'zh-CN/../en',
      'zh/CN',
      'zh\\CN',
      'zh-CN?v=1',
      'zh-CN#frag',
      'zh CN',
      'zh\tCN',
      'zh\nCN',
      'zh\0CN',
      'en\x1f',
      'zh.CN',
      'zh%2FCN',
      '中文',
    ];
    for (const bad of invalid) {
      expect(isValidLocaleTag(bad), `expected invalid tag: ${String(bad)}`).toBe(false);
    }
  });

  it('excludes pseudo-locales (en-XA, en-XB, case variants), auto, invalid tags, and duplicates in filterSupportedLocales', () => {
    const filtered = filterSupportedLocales([
      'en',
      'en-XA',
      'en-XB',
      'EN-xa',
      'En-Xb',
      '  en-XA  ',
      'auto',
      'AUTO',
      'zh-CN',
      'zh-cn',
      'ZH-CN',
      '  zh-TW  ',
      '../evil',
      'zh_CN',
      '',
      null,
      undefined,
      123,
      'ja',
    ]);
    expect(filtered).toEqual(['en', 'zh-CN', 'zh-TW', 'ja']);

    // Empty / null / all-excluded inputs fall back to a fresh copy of DEFAULT_SUPPORTED_HOST_LOCALES
    for (const emptyLike of [
      null,
      undefined,
      [],
      ['en-XA', 'en-XB', 'EN-XA', 'auto', '../bad', ''],
    ]) {
      const fb = filterSupportedLocales(emptyLike);
      expect(fb).toEqual(DEFAULT_SUPPORTED_HOST_LOCALES);
      expect(fb).not.toBe(DEFAULT_SUPPORTED_HOST_LOCALES);
      expect(fb).not.toContain('en-XA');
      expect(fb).not.toContain('en-XB');
    }
  });

  it('matches BCP-47 tags accurately, rejects pseudo-locales, and works even when Intl.Locale is unavailable', () => {
    const supportedWithPseudos = [...DEFAULT_SUPPORTED_HOST_LOCALES, 'en-XA', 'en-XB'];

    // Pseudo-locales & auto MUST always be rejected even if present in `supported`
    for (const rejected of ['en-XA', 'en-XB', 'en-xa', 'EN-XB', '  En-Xa  ', 'auto', 'AUTO', '../zh-CN', '']) {
      expect(normalizeHostLocale(rejected, supportedWithPseudos), `must reject ${rejected}`).toBeNull();
    }

    // Standard BCP-47 resolution matrix
    const cases: ReadonlyArray<readonly [string, string | null]> = [
      ['zh-Hans-CN', 'zh-CN'],
      ['zh-Hans-SG', 'zh-CN'],
      ['zh-SG', 'zh-CN'],
      ['zh-Hans', 'zh-CN'],
      ['zh-cn', 'zh-CN'],
      ['zh', 'zh-CN'],
      ['zh-Hant-HK', 'zh-TW'],
      ['zh-HK', 'zh-TW'],
      ['zh-MO', 'zh-TW'],
      ['zh-Hant-TW', 'zh-TW'],
      ['zh-Hant', 'zh-TW'],
      ['zh-tw', 'zh-TW'],
      ['es-MX', 'es-419'],
      ['es-AR', 'es-419'],
      ['es-CO', 'es-419'],
      ['es-US', 'es-419'],
      ['es-419', 'es-419'],
      ['es-ES', 'es'],
      ['ja-JP', 'ja'],
      ['en-US', 'en'],
      ['en-GB', 'en'],
      ['pt-BR-x-custom', 'pt-BR'],
      ['xx-YY', null],
      ['tlh', null],
    ];
    for (const [input, expected] of cases) {
      expect(normalizeHostLocale(input, supportedWithPseudos), `normalizeHostLocale(${input})`).toBe(expected);
    }

    // Order-independence: zh-TW listed before zh-CN MUST still map zh-Hans-SG -> zh-CN
    expect(normalizeHostLocale('zh-Hans-SG', ['en', 'zh-TW', 'zh-CN'])).toBe('zh-CN');
    expect(normalizeHostLocale('zh-Hant-HK', ['en', 'zh-CN', 'zh-TW'])).toBe('zh-TW');

    // Unsupported-only supported list returns null
    expect(normalizeHostLocale('en-US', ['en-XA', '../bad'])).toBeNull();

    // Pure-string Chinese fallback when Intl.Locale is absent
    const origIntlLocale = Object.getOwnPropertyDescriptor(Intl, 'Locale');
    try {
      Object.defineProperty(Intl, 'Locale', { configurable: true, value: undefined });
      expect(normalizeHostLocale('zh-Hans-CN')).toBe('zh-CN');
      expect(normalizeHostLocale('zh-Hans-SG')).toBe('zh-CN');
      expect(normalizeHostLocale('zh-SG')).toBe('zh-CN');
      expect(normalizeHostLocale('zh-Hant-HK')).toBe('zh-TW');
      expect(normalizeHostLocale('zh-HK')).toBe('zh-TW');
      expect(normalizeHostLocale('zh-MO')).toBe('zh-TW');
      expect(normalizeHostLocale('es-MX')).toBe('es-419');
      expect(normalizeHostLocale('ja-JP')).toBe('ja');
      expect(normalizeHostLocale('en-US')).toBe('en');
    } finally {
      if (origIntlLocale) {
        Object.defineProperty(Intl, 'Locale', origIntlLocale);
      }
    }
  });

  it('resolves effective locale with preference > navigatorLanguages > en fallback', () => {
    expect(resolveEffectiveLocale('zh-Hant-HK', DEFAULT_SUPPORTED_HOST_LOCALES, ['ja-JP'])).toBe('zh-TW');
    expect(resolveEffectiveLocale('auto', DEFAULT_SUPPORTED_HOST_LOCALES, ['en-XA', 'xx-YY', 'es-MX', 'ja-JP'])).toBe('es-419');
    expect(resolveEffectiveLocale('AUTO', DEFAULT_SUPPORTED_HOST_LOCALES, ['zh-Hans-SG'])).toBe('zh-CN');
    expect(resolveEffectiveLocale('en-XA', DEFAULT_SUPPORTED_HOST_LOCALES, ['ja-JP'])).toBe('ja');
    expect(resolveEffectiveLocale('xx-YY', DEFAULT_SUPPORTED_HOST_LOCALES, ['tlh', 'en-XB'])).toBe('en');
    expect(resolveEffectiveLocale(null, DEFAULT_SUPPORTED_HOST_LOCALES, [])).toBe('en');
    expect(resolveEffectiveLocale(undefined, ['en', 'en-XA', 'ja'], ['en-XA', 'ja-JP'])).toBe('ja');

    // Reads navigator.languages when navigatorLanguages is omitted
    const origLangs = Object.getOwnPropertyDescriptor(navigator, 'languages');
    try {
      Object.defineProperty(navigator, 'languages', {
        configurable: true,
        get: () => ['xx-YY', 'zh-HK'],
      });
      expect(resolveEffectiveLocale('auto')).toBe('zh-TW');
    } finally {
      if (origLangs) {
        Object.defineProperty(navigator, 'languages', origLangs);
      } else {
        delete (navigator as unknown as Record<string, unknown>).languages;
      }
    }
  });

  it('maps zh-CN/zh-TW in resolveApogeeUiLocale and falls back ALL other and malformed locales to en', () => {
    for (const sc of ['zh', 'ZH', '  zh-CN  ', 'zh-cn', 'zh-Hans', 'zh-Hans-CN', 'zh-Hans-SG', 'zh-SG']) {
      expect(resolveApogeeUiLocale(sc), `expected zh-CN for ${sc}`).toBe('zh-CN');
    }
    for (const tc of ['zh-TW', 'zh-tw', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW', 'zh-Hant-HK', 'zh-Hant-MO']) {
      expect(resolveApogeeUiLocale(tc), `expected zh-TW for ${tc}`).toBe('zh-TW');
    }
    for (const fallbackEn of [
      'en',
      'en-US',
      'ja',
      'ja-JP',
      'ko',
      'fr',
      'de',
      'es',
      'es-419',
      'ru',
      'ar',
      'he',
      'pt-BR',
      'en-XA',
      'auto',
      '',
      '   ',
      null,
      undefined,
      '../zh-CN',
      'zh_TW',
      'zh-',
      'zh--TW',
      'zh-../evil',
      'zh-TW?v=1',
      'zh-CN#frag',
    ]) {
      expect(resolveApogeeUiLocale(fallbackEn), `expected en fallback for ${String(fallbackEn)}`).toBe('en');
    }
  });

  it('detects RTL locales accurately and excludes Latin/Cyrillic script overrides', () => {
    for (const rtl of ['ar', 'ar-SA', 'he', 'he-IL', 'iw', 'fa-IR', 'ur-PK', 'ps', 'ckb', 'sd', 'ug', 'yi', 'dv', 'nqo', 'pa-Arab-PK', 'uz-Arab']) {
      expect(isRtlLocale(rtl), `expected RTL for ${rtl}`).toBe(true);
    }
    for (const ltr of ['en', 'en-US', 'zh-CN', 'zh-TW', 'ja', 'ko', 'fr', 'ar-Latn', 'uz-Latn', 'ug-Cyrl', '', '  ', null, undefined]) {
      expect(isRtlLocale(ltr), `expected LTR for ${String(ltr)}`).toBe(false);
    }
  });

  it('formats Chrome i18n messages in a single pass with $$ escaping, case-insensitive named placeholders, escapeLt, and regex-safe keys', () => {
    // Missing / non-string message
    expect(formatChromeI18nMessage(null)).toBe('');
    expect(formatChromeI18nMessage(undefined)).toBe('');
    expect(formatChromeI18nMessage({})).toBe('');
    expect(formatChromeI18nMessage({ message: 123 as unknown as string })).toBe('');

    // Single-pass positional anti-double-expansion (substitution containing $2 or $$ must NOT expand)
    expect(formatChromeI18nMessage({ message: 'A=$1 B=$2 C=$9' }, ['$2 $$', 'REAL'])).toBe('A=$2 $$ B=REAL C=');

    // Single-pass named placeholder anti-double-expansion (substitution containing $OTHER$ or $1 must NOT expand)
    expect(
      formatChromeI18nMessage(
        {
          message: 'Hi $USER$, see $OTHER$ and $user$ ($$5, $9)',
          placeholders: {
            UsEr: { content: '$1' },
            other: { content: '$2' },
          },
        },
        ['$OTHER$ $1', 'TARGET']
      )
    ).toBe('Hi $OTHER$ $1, see TARGET and $OTHER$ $1 ($5, )');

    // $$ escaping before digits and named placeholders
    expect(formatChromeI18nMessage({ message: 'Cost: $$1, $$$1, $$TAG$' }, ['42'])).toBe('Cost: $1, $42, $TAG$');
    expect(
      formatChromeI18nMessage(
        {
          message: '$$TAG$ -> $TAG$',
          placeholders: { tag: { content: '$$1=$1' } },
        },
        ['OK']
      )
    ).toBe('$TAG$ -> $1=OK');

    // Numeric 0 substitution and null/undefined array holes
    expect(formatChromeI18nMessage({ message: 'Count=$1' }, 0)).toBe('Count=0');
    expect(formatChromeI18nMessage({ message: '$1|$2|$3' }, [0, null, undefined])).toBe('0||');

    // escapeLt escapes `<` in message template (matching Chrome i18n spec)
    expect(
      formatChromeI18nMessage({ message: '<b>$1</b> < $2' }, ['x', 'y'], { escapeLt: true })
    ).toBe('&lt;b>x&lt;/b> &lt; y');
    expect(formatChromeI18nMessage({ message: 'a < b' }, undefined, { escapeLt: true })).toBe('a &lt; b');

    // Regex metacharacters and Object.prototype keys in placeholder names (no crash / no ReDoS)
    const regexKey = 'a+b(c)[0].*?^$\\';
    expect(
      formatChromeI18nMessage(
        {
          message: `Val=$${regexKey}$ & $constructor$ & $toString$`,
          placeholders: {
            [regexKey]: { content: 'METASAFE:$1' },
            constructor: { content: 'CTOR' },
            toString: { content: 'STR' },
          },
        },
        ['1']
      )
    ).toBe('Val=METASAFE:1 & CTOR & STR');

    const start = performance.now();
    const longMsg = `${'$a+'.repeat(1500)} tail`;
    const out = formatChromeI18nMessage(
      {
        message: longMsg,
        placeholders: { '(a+)+': { content: 'X' } },
      },
      []
    );
    expect(out).toBe(longMsg);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('resolves same-origin catalog URLs, preserves base path & ?v=, and rejects invalid locales or cross-origin scripts', () => {
    const loc = { href: 'https://workbench.local/nested/index.html', origin: 'https://workbench.local' };

    // Reject invalid / traversal / query / hash locale tags
    for (const bad of ['', '  ', '../en', 'zh-CN/../en', 'zh/CN', 'zh\\CN', 'zh-CN?v=evil', 'zh-CN#frag', 'zh_CN', '-zh', 'zh-', 'zh--CN', 'a'.repeat(65)]) {
      expect(resolveHostI18nCatalogUrl(bad, document, loc), `must reject ${bad}`).toBeNull();
    }

    // Cross-origin, protocol-relative, pathname-double-slash, and query-spoofed scripts MUST be ignored
    const evilCross = document.createElement('script');
    evilCross.setAttribute('src', 'https://evil.example/hijack/main.js?v=evil1');
    const evilProtoRel = document.createElement('script');
    evilProtoRel.setAttribute('src', '//evil.example/hijack/main.js?v=evil2');
    const evilDoubleSlashPath = document.createElement('script');
    evilDoubleSlashPath.setAttribute('src', 'https://workbench.local//evil.example/main.js?v=evil3');
    const spoofQuery = document.createElement('script');
    spoofQuery.setAttribute('src', 'https://workbench.local/other.js?ref=/main.js&v=evil4');
    document.head.append(evilCross, evilProtoRel, evilDoubleSlashPath, spoofQuery);

    // With ONLY evil/spoofed scripts present -> clean root fallback without evil prefix or ?v=
    expect(resolveHostI18nCatalogUrl('zh-CN', document, loc)).toBe('/i18n/zh-CN.json');

    // Adding a legitimate same-origin main.js with subpath and ?v= -> preserves subpath & ?v=
    const legit = document.createElement('script');
    legit.setAttribute('src', '/app/assets/main.js?v=2026.12%2Brc1&other=ignored');
    document.head.appendChild(legit);

    expect(resolveHostI18nCatalogUrl('  zh-TW  ', document, loc)).toBe(
      '/app/assets/i18n/zh-TW.json?v=2026.12%2Brc1'
    );

    // Null origin safely falls back to /i18n/<locale>.json without reading scripts
    expect(
      resolveHostI18nCatalogUrl('ja', document, { href: 'file:///app/index.html', origin: 'null' })
    ).toBe('/i18n/ja.json');
  });

  it('discovers official i18n controller structurally, preserves first-sight descriptors across patching, and triggers ONLY pure empty-object ancestor dispatch', () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);

    // No React fiber yet -> null
    expect(discoverOfficialHostI18n(document)).toBeNull();

    const { controller, setSnapshot } = makeMockController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'zh-TW', 'en-XA', 'en-XB']
    );

    // Decoy fiber WITH controller prop but WITHOUT useSyncExternalStore hook MUST be ignored
    const decoyNoHook: Record<string, unknown> = {
      memoizedProps: { i18n: controller },
      memoizedState: { memoizedState: { count: 1 }, queue: { dispatch: vi.fn() }, next: null },
      child: null,
      sibling: null,
      return: null,
    };

    // Decoy fiber WITH useSyncExternalStore hook but malformed i18n prop MUST be ignored
    const decoyBadController: Record<string, unknown> = {
      memoizedProps: { i18n: { subscribe: () => () => {}, getLocaleSnapshot: () => ({}), supportedLocales: 'not-array' } },
      memoizedState: { queue: { getSnapshot: () => ({}), value: {} }, next: null },
      child: null,
      sibling: null,
      return: null,
    };

    // Ancestor with non-empty hooks + throwing empty hook + valid pure empty-object useState({}) hook
    const nonEmptyDispatch = vi.fn();
    const arrayDispatch = vi.fn();
    const mapDispatch = vi.fn();
    const primitiveDispatch = vi.fn();
    const throwingEmptyDispatch = vi.fn(() => {
      throw new Error('stale hook');
    });
    const validEmptyDispatch = vi.fn();

    const ancestorFiber: Record<string, unknown> = {
      memoizedProps: {},
      memoizedState: {
        memoizedState: { count: 1 },
        queue: { dispatch: nonEmptyDispatch },
        next: {
          memoizedState: [],
          queue: { dispatch: arrayDispatch },
          next: {
            memoizedState: new Map(),
            queue: { dispatch: mapDispatch },
            next: {
              memoizedState: 'hello',
              queue: { dispatch: primitiveDispatch },
              next: {
                memoizedState: {},
                queue: { dispatch: throwingEmptyDispatch },
                next: {
                  memoizedState: Object.create(null),
                  queue: { dispatch: validEmptyDispatch },
                  next: null,
                },
              },
            },
          },
        },
      },
      child: null,
      sibling: null,
      return: null,
    };

    // Real i18n fiber (zero component name reliance) with useSyncExternalStore hook
    const i18nFiber: Record<string, unknown> = {
      memoizedProps: { i18n: controller },
      memoizedState: {
        memoizedState: null,
        queue: null,
        next: {
          memoizedState: { locale: 'en' },
          queue: { getSnapshot: () => controller.getLocaleSnapshot(), value: { locale: 'en' } },
          next: null,
        },
      },
      child: null,
      sibling: null,
      return: ancestorFiber,
    };

    // Wire a cyclic fiber graph to prove BFS cycle safety
    const rootFiber: Record<string, unknown> = {
      memoizedProps: {},
      memoizedState: null,
      child: decoyNoHook,
      sibling: null,
      return: null,
    };
    decoyNoHook.sibling = decoyBadController;
    decoyBadController.child = rootFiber; // cycle back to root!
    decoyBadController.sibling = ancestorFiber;
    ancestorFiber.child = i18nFiber;

    (root as unknown as Record<string, unknown>)['__reactContainer$xyz123'] = rootFiber;

    const first = discoverOfficialHostI18n(document);
    expect(first).not.toBeNull();
    expect(first!.officialEnabled).toBe(false);
    expect(first!.officialLocale).toBe('en');
    expect(first!.capture.controller).toBe(controller);
    expect(first!.capture.supportedLocales).toEqual(['en', 'zh-CN', 'zh-TW']);

    // Mutate/patch controller.enabled & controller.getLocaleSnapshot AFTER first capture
    // -> subsequent discovery & readOriginalHostI18nSnapshot MUST still read unpatched original!
    setSnapshot({ locale: 'ja', preference: 'ja', enabled: true });
    Object.defineProperty(controller, 'enabled', {
      configurable: true,
      enumerable: true,
      get: () => false,
    });
    controller.getLocaleSnapshot = () => ({ locale: 'zh-CN', preference: 'zh-CN', enabled: false });

    const second = discoverOfficialHostI18n(document);
    expect(second).not.toBeNull();
    expect(second!.capture).toBe(first!.capture);
    expect(second!.officialEnabled).toBe(true);
    expect(second!.officialLocale).toBe('ja');
    expect(readOriginalHostI18nSnapshot(first!.capture)).toEqual({
      locale: 'ja',
      preference: 'ja',
      enabled: true,
    });

    // triggerInitialSync() MUST invoke ONLY empty-object dispatch (falling past throwing one)
    // and NEVER touch non-empty/array/Map/primitive hooks
    expect(first!.triggerInitialSync()).toBe(true);
    expect(nonEmptyDispatch).not.toHaveBeenCalled();
    expect(arrayDispatch).not.toHaveBeenCalled();
    expect(mapDispatch).not.toHaveBeenCalled();
    expect(primitiveDispatch).not.toHaveBeenCalled();
    expect(throwingEmptyDispatch).toHaveBeenCalledTimes(1);
    expect(validEmptyDispatch).toHaveBeenCalledTimes(1);
    expect(validEmptyDispatch).toHaveBeenCalledWith({});

    // Sanitization & throw resilience in readOriginalHostI18nSnapshot
    setSnapshot({ locale: '../evil', preference: 'bad/pref', enabled: true });
    expect(readOriginalHostI18nSnapshot(first!.capture)).toEqual({
      locale: 'en',
      preference: null,
      enabled: true,
    });

    const throwingCapture = {
      ...first!.capture,
      origGetLocaleSnapshot: () => {
        throw new Error('boom');
      },
    };
    expect(readOriginalHostI18nSnapshot(throwingCapture)).toEqual({
      locale: 'en',
      preference: null,
      enabled: false,
    });
  });

  it('returns false from triggerInitialSync when no ancestor within depth 4 has a pure empty-object hook', () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);

    const { controller } = makeMockController({ locale: 'en', preference: null, enabled: false });
    const tooDeepDispatch = vi.fn();
    const depth5: Record<string, unknown> = {
      memoizedState: { memoizedState: {}, queue: { dispatch: tooDeepDispatch }, next: null },
      return: null,
    };
    const depth4: Record<string, unknown> = { memoizedState: null, return: depth5 };
    const depth3: Record<string, unknown> = { memoizedState: null, return: depth4 };
    const depth2: Record<string, unknown> = { memoizedState: null, return: depth3 };
    const depth1: Record<string, unknown> = {
      memoizedState: { memoizedState: { x: 1 }, queue: { dispatch: vi.fn() }, next: null },
      return: depth2,
    };
    const i18nFiber: Record<string, unknown> = {
      memoizedProps: { i18n: controller },
      memoizedState: { queue: { getSnapshot: () => controller.getLocaleSnapshot(), value: {} }, next: null },
      return: depth1,
    };
    (root as unknown as Record<string, unknown>)['__reactFiber$abc'] = i18nFiber;

    const found = discoverOfficialHostI18n(document);
    expect(found).not.toBeNull();
    expect(found!.triggerInitialSync()).toBe(false);
    expect(tooDeepDispatch).not.toHaveBeenCalled();
  });
});
