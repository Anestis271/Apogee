/**
 * Passive host-locale reader & Apogee plugin UI locale mapper.
 *
 * Antigravity natively manages its own official i18n setting and updates
 * `document.documentElement.lang` (and `window.chrome.i18n.getUILanguage()`).
 * Apogee strictly observes that host locale without mutating host controllers
 * or fetching host catalogs, keeping `@apogee/kernel` self-contained and small.
 */

export type ApogeeUiLocale = 'en' | 'zh-CN' | 'zh-TW';

export interface HostLocaleState {
  readonly effectiveLocale: string;
  readonly uiLocale: ApogeeUiLocale;
}

const VALID_LOCALE_TAG_RE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const PSEUDO_LOCALES = new Set<string>(['en-xa', 'en-xb']);

export function isValidLocaleTag(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 64 && VALID_LOCALE_TAG_RE.test(trimmed);
}

function readUsableLocaleTag(raw: unknown, allowUnderscore = false): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = allowUnderscore ? raw.trim().replace(/_/g, '-') : raw.trim();
  if (!isValidLocaleTag(normalized)) return null;
  const lower = normalized.toLowerCase();
  if (lower === 'auto' || PSEUDO_LOCALES.has(lower)) return null;
  return normalized;
}

interface ChromeI18nReadOnly {
  getUILanguage?: () => unknown;
}

function readChromeUiLanguage(doc: Document): string | null {
  const candidates: unknown[] = [];
  if (doc.defaultView) candidates.push(doc.defaultView);
  if (typeof globalThis !== 'undefined' && globalThis !== doc.defaultView) {
    candidates.push(globalThis);
  }
  for (const scope of candidates) {
    try {
      const i18nObj = (scope as { chrome?: { i18n?: ChromeI18nReadOnly } }).chrome?.i18n;
      const getUiLang = i18nObj?.getUILanguage;
      if (typeof getUiLang !== 'function' || !i18nObj) continue;
      const hit = readUsableLocaleTag(getUiLang.call(i18nObj), true);
      if (hit) return hit;
    } catch {
      // Ignore hostile/unavailable chrome.i18n accessors.
    }
  }
  return null;
}

/**
 * Passively reads Antigravity's active host locale:
 * 1. `document.documentElement.lang` (official Antigravity setting SSOT)
 * 2. `window.chrome?.i18n?.getUILanguage?.()` fallback (when `html[lang]` is absent)
 * 3. `'en'` safe fallback
 */
export function readHostDocumentLocale(doc: Document = document): string {
  try {
    const html = doc?.documentElement;
    if (html) {
      const attrLang =
        typeof html.getAttribute === 'function' ? html.getAttribute('lang') : html.lang;
      const fromDoc = readUsableLocaleTag(attrLang ?? html.lang);
      if (fromDoc) return fromDoc;
    }
  } catch {
    // Ignore detached/hostile documentElement accessors.
  }

  const fromChrome = readChromeUiLanguage(doc);
  if (fromChrome) return fromChrome;

  return 'en';
}

/**
 * Maps any active host locale to Apogee's own plugin UI dictionary locale.
 * Follows BCP-47 script-over-region precedence:
 * - Simplified Chinese (`zh`, `zh-CN`, `zh-SG`, `zh-Hans`, `zh-Hans-*`) -> `'zh-CN'`
 * - Traditional Chinese (`zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant`, `zh-Hant-*`) -> `'zh-TW'`
 * - All other / unsupported / invalid locales cleanly fall back to `'en'`.
 */
export function resolveApogeeUiLocale(locale: string | null | undefined): ApogeeUiLocale {
  if (!isValidLocaleTag(locale)) return 'en';
  const parts = locale.trim().toLowerCase().split('-');
  if (parts[0] !== 'zh') return 'en';
  if (parts.length === 1) return 'zh-CN';

  const subtag = parts[1];
  // Explicit BCP-47 script subtag takes precedence over any following region subtag.
  if (subtag === 'hans') return 'zh-CN';
  if (subtag === 'hant') return 'zh-TW';

  // Without an explicit Han script, map recognized Chinese region subtags only.
  if (subtag === 'tw' || subtag === 'hk' || subtag === 'mo') return 'zh-TW';
  if (subtag === 'cn' || subtag === 'sg') return 'zh-CN';

  return 'en';
}

export function readHostLocaleState(doc: Document = document): HostLocaleState {
  const effectiveLocale = readHostDocumentLocale(doc);
  return {
    effectiveLocale,
    uiLocale: resolveApogeeUiLocale(effectiveLocale),
  };
}
