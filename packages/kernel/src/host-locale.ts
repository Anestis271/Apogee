/**
 * Clean-room BCP-47 locale resolution, Chrome `messages.json` placeholder formatting,
 * and structural (minification-agnostic) discovery of Antigravity's official runtime
 * `i18n` React controller.
 *
 * Strictly zero external/UI imports so `@apogee/kernel` stays a single self-contained
 * chunk for CSP Blob bootstrap fallback.
 */

export type ApogeeUiLocale = 'en' | 'zh-CN' | 'zh-TW';
export type HostI18nMode = 'off' | 'official-native' | 'official-bridge' | 'dom-fallback';

export interface HostLocaleState {
  readonly effectiveLocale: string;
  readonly uiLocale: ApogeeUiLocale;
  readonly officialEnabled: boolean;
  readonly mode: HostI18nMode;
  readonly supportedLocales: readonly string[];
}

export interface HostI18nSnapshot {
  readonly locale: string;
  readonly preference: string | null;
  readonly enabled: boolean;
}

export interface OfficialHostI18nController {
  readonly locale: string;
  readonly preference: string | null;
  readonly enabled: boolean;
  readonly supportedLocales: readonly string[];
  setLocale(next: string | null): Promise<boolean>;
  subscribe(listener: () => void): () => void;
  getLocaleSnapshot(): HostI18nSnapshot;
  dispose?(): void;
}

export type BridgeableControllerProp =
  | 'locale'
  | 'preference'
  | 'enabled'
  | 'getLocaleSnapshot'
  | 'subscribe'
  | 'setLocale';

export interface OriginalHostI18nCapture {
  readonly controller: OfficialHostI18nController;
  readonly origGetLocaleSnapshot: () => HostI18nSnapshot;
  readonly origSubscribe: (listener: () => void) => () => void;
  readonly origSetLocale: (next: string | null) => Promise<boolean>;
  readonly origDescriptors: Partial<Record<BridgeableControllerProp, PropertyDescriptor>>;
  readonly supportedLocales: readonly string[];
}

export interface OfficialHostI18nDiscovery {
  readonly capture: OriginalHostI18nCapture;
  readonly officialEnabled: boolean;
  readonly officialLocale: string;
  readonly triggerInitialSync: () => boolean;
}

export interface ChromeI18nPlaceholder {
  readonly content?: string;
}

export interface ChromeI18nMessageEntry {
  readonly message?: string;
  readonly placeholders?: Readonly<Record<string, ChromeI18nPlaceholder | undefined>>;
}

export interface ChromeI18nFormatOptions {
  readonly escapeLt?: boolean;
}

export const DEFAULT_SUPPORTED_HOST_LOCALES: readonly string[] = [
  'en',
  'fr',
  'de',
  'it',
  'zh-CN',
  'zh-TW',
  'vi',
  'ko',
  'ja',
  'pt-BR',
  'es',
  'ru',
  'id',
  'th',
  'tr',
  'hi',
  'es-419',
  'bn',
  'pl',
  'nl',
  'fil',
  'uk',
  'ms',
  'ro',
  'sv',
  'si',
  'cs',
  'fi',
  'uz',
  'kk',
];

const PSEUDO_LOCALES = new Set<string>(['en-xa', 'en-xb']);

const LATAM_ES_REGIONS = new Set<string>([
  'ar',
  'bo',
  'br',
  'bz',
  'cl',
  'co',
  'cr',
  'cu',
  'do',
  'ec',
  'gt',
  'hn',
  'mx',
  'ni',
  'pa',
  'pe',
  'pr',
  'py',
  'sv',
  'us',
  'uy',
  've',
]);

const VALID_LOCALE_TAG_RE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const PRIVATE_USE_REGION_RE = /^(?:AA|ZZ|Q[M-Z]|X[A-Z])$/;
const RTL_LOCALE_RE =
  /^(?:ar|ckb|dv|he|iw|fa|nqo|ps|sd|ug|ur|yi|.*-(?:Adlm|Arab|Hebr|Nkoo|Rohg|Syrc|Thaa))(?!.*-(?:Latn|Cyrl)(?:$|-))(?:$|-)/i;

const CAPTURE_CACHE = new WeakMap<object, OriginalHostI18nCapture>();

const BRIDGEABLE_PROPS: readonly BridgeableControllerProp[] = [
  'locale',
  'preference',
  'enabled',
  'getLocaleSnapshot',
  'subscribe',
  'setLocale',
];

export function isValidLocaleTag(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 64 && VALID_LOCALE_TAG_RE.test(trimmed);
}

export function filterSupportedLocales(raw: readonly unknown[] | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isValidLocaleTag(item)) continue;
      const trimmed = item.trim();
      const lower = trimmed.toLowerCase();
      if (PSEUDO_LOCALES.has(lower) || lower === 'auto' || seen.has(lower)) continue;
      seen.add(lower);
      out.push(trimmed);
    }
  }
  return out.length > 0 ? out : [...DEFAULT_SUPPORTED_HOST_LOCALES];
}

function getIntlLocaleCtor(): (new (tag: string) => Intl.Locale) | null {
  if (typeof Intl !== 'object' || Intl === null) return null;
  const ctor = (Intl as { Locale?: unknown }).Locale;
  return typeof ctor === 'function' ? (ctor as new (tag: string) => Intl.Locale) : null;
}

function tryMaximizeLocale(
  tag: string,
  LocaleCtor: (new (t: string) => Intl.Locale) | null
): { language: string; script?: string; region?: string } | null {
  if (!LocaleCtor) return null;
  try {
    const parsed = new LocaleCtor(tag);
    if (typeof parsed.maximize === 'function') {
      const max = parsed.maximize();
      return {
        language: max.language,
        script: max.script,
        region: max.region,
      };
    }
    return {
      language: parsed.language,
      script: parsed.script,
      region: parsed.region,
    };
  } catch {
    return null;
  }
}

/**
 * Matches a BCP-47 locale tag against `supported` using exact match, progressive
 * subtag fallback, Latin American Spanish `es-419` mapping, and `Intl.Locale`
 * script maximization (`zh-Hans-SG` -> `zh-CN`, `zh-Hant-HK` -> `zh-TW`).
 */
export function normalizeHostLocale(
  raw: string | null | undefined,
  supported: readonly string[] = DEFAULT_SUPPORTED_HOST_LOCALES
): string | null {
  if (!isValidLocaleTag(raw)) return null;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'auto' || PSEUDO_LOCALES.has(lower)) return null;

  const exact = new Map<string, string>();
  for (const loc of supported) {
    if (!isValidLocaleTag(loc)) continue;
    const locLower = loc.trim().toLowerCase();
    if (PSEUDO_LOCALES.has(locLower)) continue;
    if (!exact.has(locLower)) exact.set(locLower, loc.trim());
  }
  if (exact.size === 0) return null;

  const direct = exact.get(lower);
  if (direct) return direct;

  const parts = lower.split('-');
  // Check progressively truncated subtags (e.g., zh-Hans-CN -> zh-Hans -> zh).
  const prefixes: string[] = [];
  for (let len = parts.length - 1; len >= 1; len -= 1) {
    prefixes.push(parts.slice(0, len).join('-'));
  }

  // Latin American Spanish region mapping (`es-MX`, `es-AR`, etc. -> `es-419`).
  if (parts[0] === 'es' && parts.length >= 2) {
    const region = parts.find((seg, idx) => idx > 0 && seg.length === 2);
    if (region && LATAM_ES_REGIONS.has(region)) {
      const es419 = exact.get('es-419');
      if (es419) return es419;
    }
  }

  // Try exact match on multi-subtag prefixes before script fallback (e.g. pt-BR-x -> pt-BR).
  for (const prefix of prefixes) {
    if (prefix.includes('-')) {
      const hit = exact.get(prefix);
      if (hit) return hit;
    }
  }

  // Script maximization (`zh-Hans-SG` -> `zh-hans` -> `zh-CN`; `zh-HK`/`zh-Hant` -> `zh-hant` -> `zh-TW`).
  const LocaleCtor = getIntlLocaleCtor();
  const maxInput = tryMaximizeLocale(trimmed, LocaleCtor);
  if (maxInput?.language && maxInput.script) {
    const targetScriptKey = `${maxInput.language}-${maxInput.script}`.toLowerCase();
    for (const loc of exact.values()) {
      const maxSup = tryMaximizeLocale(loc, LocaleCtor);
      if (!maxSup?.language || !maxSup.script) continue;
      const supRegion = maxSup.region?.toUpperCase();
      if (supRegion && PRIVATE_USE_REGION_RE.test(supRegion)) continue;
      if (`${maxSup.language}-${maxSup.script}`.toLowerCase() === targetScriptKey) {
        return loc;
      }
    }
  }

  // Pure-string Chinese script/region fallback when `Intl.Locale` is unavailable.
  if (parts[0] === 'zh') {
    const isTraditional = parts.some(
      (p) => p === 'hant' || p === 'tw' || p === 'hk' || p === 'mo'
    );
    const hit = exact.get(isTraditional ? 'zh-tw' : 'zh-cn');
    if (hit) return hit;
  }

  // Base language subtag fallback (e.g., `ja-JP` -> `ja`, `en-US` -> `en`).
  const primaryHit = exact.get(parts[0]);
  if (primaryHit) return primaryHit;

  return null;
}

export function resolveEffectiveLocale(
  preference: string | null | undefined,
  supported: readonly string[] = DEFAULT_SUPPORTED_HOST_LOCALES,
  navigatorLanguages?: readonly string[] | null
): string {
  const safeSupported = filterSupportedLocales(supported);
  const trimmedPref = typeof preference === 'string' ? preference.trim() : '';
  if (trimmedPref && trimmedPref.toLowerCase() !== 'auto') {
    const explicit = normalizeHostLocale(trimmedPref, safeSupported);
    if (explicit) return explicit;
  }

  let candidates: readonly string[] = [];
  if (Array.isArray(navigatorLanguages)) {
    candidates = navigatorLanguages;
  } else if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
      candidates = navigator.languages;
    } else if (typeof navigator.language === 'string' && navigator.language) {
      candidates = [navigator.language];
    }
  }

  for (const candidate of candidates) {
    const matched = normalizeHostLocale(candidate, safeSupported);
    if (matched) return matched;
  }

  return normalizeHostLocale('en', safeSupported) ?? 'en';
}

/**
 * Maps any active host locale to Apogee's own plugin UI dictionary locale.
 * Languages without a dedicated Apogee plugin dictionary cleanly fall back to `'en'`.
 */
export function resolveApogeeUiLocale(locale: string | null | undefined): ApogeeUiLocale {
  if (!isValidLocaleTag(locale)) return 'en';
  const lower = locale.trim().toLowerCase();
  if (lower === 'zh' || lower.startsWith('zh-')) {
    const parts = lower.split('-');
    if (parts.some((p) => p === 'tw' || p === 'hk' || p === 'mo' || p === 'hant')) {
      return 'zh-TW';
    }
    return 'zh-CN';
  }
  return 'en';
}

export function isRtlLocale(locale: string | null | undefined): boolean {
  return typeof locale === 'string' && RTL_LOCALE_RE.test(locale.trim());
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expandPositional(template: string, subs: readonly string[]): string {
  return template.replace(/\$(\$|([1-9]))/g, (_full, token: string, digit?: string) => {
    if (token === '$') return '$';
    const idx = Number(digit) - 1;
    return idx >= 0 && idx < subs.length ? subs[idx] : '';
  });
}

/**
 * Clean-room Chrome Extensions `chrome.i18n.getMessage` placeholder formatter.
 * Performs single-pass expansion so user substitutions containing `$1` or `$KEY$`
 * are never double-expanded.
 */
export function formatChromeI18nMessage(
  entry: ChromeI18nMessageEntry | null | undefined,
  substitutions?: string | number | readonly (string | number | null | undefined)[] | null,
  options?: ChromeI18nFormatOptions
): string {
  if (!entry || typeof entry.message !== 'string') return '';
  let message = entry.message;
  if (options?.escapeLt) {
    message = message.replace(/</g, '&lt;');
  }
  if (!message.includes('$')) return message;

  const rawSubs = Array.isArray(substitutions)
    ? substitutions
    : substitutions !== undefined && substitutions !== null
      ? [substitutions]
      : [];
  const subs = rawSubs.map((v) => (v === undefined || v === null ? '' : String(v)));

  const placeholderValues = new Map<string, string>();
  if (entry.placeholders && typeof entry.placeholders === 'object') {
    for (const [key, spec] of Object.entries(entry.placeholders)) {
      if (!key) continue;
      const content = spec && typeof spec.content === 'string' ? spec.content : '';
      placeholderValues.set(key.toLowerCase(), expandPositional(content, subs));
    }
  }

  if (placeholderValues.size === 0) {
    return expandPositional(message, subs);
  }

  const names = Array.from(placeholderValues.keys()).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`\\$(?:\\$|(${names.map(escapeRegExp).join('|')})\\$|([1-9]))`, 'gi');
  return message.replace(pattern, (full, named?: string, digit?: string) => {
    if (full === '$$') return '$';
    if (named) {
      const resolved = placeholderValues.get(named.toLowerCase());
      return resolved !== undefined ? resolved : full;
    }
    if (digit) {
      const idx = Number(digit) - 1;
      return idx >= 0 && idx < subs.length ? subs[idx] : '';
    }
    return full;
  });
}

/**
 * Resolves Antigravity's strictly same-origin `/i18n/<locale>.json` catalog URL from
 * the host's `<script src=".../main.js?v=...">` entry. Never accepts cross-origin URLs
 * or malformed locale tags.
 */
export function resolveHostI18nCatalogUrl(
  locale: string,
  doc: Document = document,
  winLocation?: { href?: string; origin?: string } | null
): string | null {
  if (!isValidLocaleTag(locale)) return null;
  const trimmed = locale.trim();
  const loc =
    winLocation ??
    (doc.defaultView?.location
      ? { href: doc.defaultView.location.href, origin: doc.defaultView.location.origin }
      : typeof window !== 'undefined' && window.location
        ? { href: window.location.href, origin: window.location.origin }
        : null);

  let basePrefix = '';
  let versionParam: string | null = null;
  const baseHref = loc?.href;
  const expectedOrigin = loc?.origin;

  if (baseHref && expectedOrigin && expectedOrigin !== 'null') {
    try {
      const scripts = doc.querySelectorAll('script[src]');
      for (const script of scripts) {
        const src = script.getAttribute('src');
        if (!src || !src.includes('/main.js')) continue;
        try {
          const parsed = new URL(src, baseHref);
          if (parsed.origin !== expectedOrigin) continue;
          if (!parsed.pathname.endsWith('/main.js') || parsed.pathname.startsWith('//')) continue;
          const prefix = parsed.pathname.slice(0, -'/main.js'.length);
          if (prefix.startsWith('//')) continue;
          basePrefix = prefix;
          versionParam = parsed.searchParams.get('v');
          break;
        } catch {
          // Ignore malformed script src attributes.
        }
      }
    } catch {
      // Ignore query failures on detached documents.
    }
  }

  const path = `${basePrefix}/i18n/${encodeURIComponent(trimmed)}.json`;
  return versionParam ? `${path}?v=${encodeURIComponent(versionParam)}` : path;
}

interface ReactLikeHook {
  memoizedState?: unknown;
  queue?: {
    value?: unknown;
    getSnapshot?: unknown;
    dispatch?: unknown;
    lastRenderedReducer?: unknown;
  } | null;
  next?: ReactLikeHook | null;
}

interface ReactLikeFiber {
  memoizedProps?: Record<string, unknown> | null;
  memoizedState?: ReactLikeHook | null;
  child?: ReactLikeFiber | null;
  sibling?: ReactLikeFiber | null;
  return?: ReactLikeFiber | null;
}

function isOfficialI18nControllerCandidate(value: unknown): value is OfficialHostI18nController {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.subscribe === 'function' &&
    typeof obj.getLocaleSnapshot === 'function' &&
    typeof obj.setLocale === 'function' &&
    Array.isArray(obj.supportedLocales)
  );
}

function hasSyncExternalStoreHook(fiber: ReactLikeFiber): boolean {
  let hook = fiber.memoizedState;
  let steps = 0;
  while (hook && typeof hook === 'object' && steps < 20) {
    const q = hook.queue;
    if (q && typeof q === 'object' && typeof q.getSnapshot === 'function' && 'value' in q) {
      return true;
    }
    hook = hook.next;
    steps += 1;
  }
  return false;
}

function isPlainEmptyObject(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Object.keys(value).length === 0;
}

function findParentForceUpdateDispatch(i18nFiber: ReactLikeFiber): (() => boolean) {
  return () => {
    let ancestor = i18nFiber.return;
    let depth = 0;
    while (ancestor && depth < 4) {
      let hook = ancestor.memoizedState;
      let hookSteps = 0;
      while (hook && typeof hook === 'object' && hookSteps < 20) {
        const dispatch = hook.queue?.dispatch;
        if (typeof dispatch === 'function' && isPlainEmptyObject(hook.memoizedState)) {
          try {
            (dispatch as (action: Record<string, never>) => void)({});
            return true;
          } catch {
            // Try next hook/ancestor if dispatch fails.
          }
        }
        hook = hook.next;
        hookSteps += 1;
      }
      ancestor = ancestor.return;
      depth += 1;
    }
    return false;
  };
}

function getOrCaptureController(controller: OfficialHostI18nController): OriginalHostI18nCapture {
  const existing = CAPTURE_CACHE.get(controller);
  if (existing) return existing;

  const origDescriptors: Partial<Record<BridgeableControllerProp, PropertyDescriptor>> = {};
  for (const prop of BRIDGEABLE_PROPS) {
    const desc = Object.getOwnPropertyDescriptor(controller, prop);
    if (desc) origDescriptors[prop] = desc;
  }

  const capture: OriginalHostI18nCapture = {
    controller,
    origGetLocaleSnapshot: controller.getLocaleSnapshot.bind(controller),
    origSubscribe: controller.subscribe.bind(controller),
    origSetLocale: controller.setLocale.bind(controller),
    origDescriptors,
    supportedLocales: filterSupportedLocales(controller.supportedLocales),
  };
  CAPTURE_CACHE.set(controller, capture);
  return capture;
}

export function readOriginalHostI18nSnapshot(
  capture: OriginalHostI18nCapture
): HostI18nSnapshot {
  try {
    const snap = capture.origGetLocaleSnapshot();
    if (snap && typeof snap === 'object') {
      return {
        locale: isValidLocaleTag(snap.locale) ? snap.locale.trim() : 'en',
        preference:
          typeof snap.preference === 'string' && isValidLocaleTag(snap.preference)
            ? snap.preference.trim()
            : null,
        enabled: Boolean(snap.enabled),
      };
    }
  } catch {
    // Ignore snapshot readout failure.
  }
  return { locale: 'en', preference: null, enabled: false };
}

/**
 * Structurally discovers Antigravity's official React i18n controller without relying on
 * any minified component or symbol names. Captures original unpatched descriptors on
 * first discovery so `officialEnabled` always reflects Antigravity's genuine flag state.
 */
export function discoverOfficialHostI18n(
  doc: Document = document,
  rootElement?: HTMLElement | null
): OfficialHostI18nDiscovery | null {
  const rootEl = rootElement ?? doc.getElementById('root');
  if (!rootEl) return null;

  const record = rootEl as unknown as Record<string, unknown>;
  const fiberKey = Object.keys(record).find(
    (k) => k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$')
  );
  if (!fiberKey) return null;

  const rootFiber = record[fiberKey] as ReactLikeFiber | null;
  if (!rootFiber || typeof rootFiber !== 'object') return null;

  const queue: ReactLikeFiber[] = [rootFiber];
  const visited = new Set<ReactLikeFiber>();
  let checked = 0;

  while (queue.length > 0 && checked < 250) {
    const fiber = queue.shift()!;
    if (visited.has(fiber)) continue;
    visited.add(fiber);
    checked += 1;

    const candidate = fiber.memoizedProps?.i18n;
    if (isOfficialI18nControllerCandidate(candidate) && hasSyncExternalStoreHook(fiber)) {
      const capture = getOrCaptureController(candidate);
      const snap = readOriginalHostI18nSnapshot(capture);
      return {
        capture,
        officialEnabled: snap.enabled,
        officialLocale: snap.locale,
        triggerInitialSync: findParentForceUpdateDispatch(fiber),
      };
    }

    if (fiber.child && !visited.has(fiber.child)) queue.push(fiber.child);
    if (fiber.sibling && !visited.has(fiber.sibling)) queue.push(fiber.sibling);
  }

  return null;
}

export interface HostLocaleApi {
  readonly defaultSupportedLocales: readonly string[];
  isValidLocaleTag: typeof isValidLocaleTag;
  filterSupportedLocales: typeof filterSupportedLocales;
  normalizeHostLocale: typeof normalizeHostLocale;
  resolveEffectiveLocale: typeof resolveEffectiveLocale;
  resolveApogeeUiLocale: typeof resolveApogeeUiLocale;
  isRtlLocale: typeof isRtlLocale;
  formatChromeI18nMessage: typeof formatChromeI18nMessage;
  resolveHostI18nCatalogUrl: typeof resolveHostI18nCatalogUrl;
  discoverOfficialHostI18n: typeof discoverOfficialHostI18n;
  readOriginalHostI18nSnapshot: typeof readOriginalHostI18nSnapshot;
}

export const HOST_LOCALE_API: HostLocaleApi = Object.freeze({
  defaultSupportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
  isValidLocaleTag,
  filterSupportedLocales,
  normalizeHostLocale,
  resolveEffectiveLocale,
  resolveApogeeUiLocale,
  isRtlLocale,
  formatChromeI18nMessage,
  resolveHostI18nCatalogUrl,
  discoverOfficialHostI18n,
  readOriginalHostI18nSnapshot,
});

