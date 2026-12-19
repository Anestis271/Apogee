import type {
  ApogeePlugin,
  ApogeeUiLocale,
  BridgeableControllerProp,
  ChromeI18nFormatOptions,
  ChromeI18nMessageEntry,
  HostI18nSnapshot,
  OfficialHostI18nDiscovery,
  OriginalHostI18nCapture,
  PluginContext,
} from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import { translateSwarmOrFallbackText } from './swarm-dict';

type CatalogMap = Record<string, ChromeI18nMessageEntry>;

interface ChromeI18nLike {
  getUILanguage?: () => string;
  getMessage?: (
    messageName: string,
    substitutions?: string | number | readonly (string | number | null | undefined)[] | null,
    options?: ChromeI18nFormatOptions
  ) => string;
}

const BRIDGE_PROPS: readonly BridgeableControllerProp[] = [
  'locale',
  'preference',
  'enabled',
  'getLocaleSnapshot',
  'subscribe',
  'setLocale',
];

function getChromeI18nObject(): ChromeI18nLike | null {
  const win = globalThis as unknown as { chrome?: { i18n?: ChromeI18nLike } };
  if (!win.chrome || typeof win.chrome !== 'object') return null;
  if (!win.chrome.i18n || typeof win.chrome.i18n !== 'object') return null;
  return win.chrome.i18n;
}

function restorePropertyDescriptor(
  obj: object,
  prop: string,
  desc: PropertyDescriptor | undefined
): void {
  try {
    if (desc) {
      Object.defineProperty(obj, prop, desc);
    } else {
      delete (obj as Record<string, unknown>)[prop];
    }
  } catch {
    // Ignore non-configurable property restore edge cases.
  }
}

/**
 * Tier-1 Host Localization Plugin (`host-i18n`).
 *
 * Architecture:
 * 1. **Primary Workbench — Official Entry Runtime Bridge (Option B)**:
 *    - Discovers Antigravity's built-in React `i18n` controller structurally (zero minified
 *      identifiers, zero `app.asar` patching, zero host storage writes).
 *    - Loads Antigravity's own same-origin `/i18n/<locale>.json?v=...` catalog (7,311 keys
 *      across 29 official languages) into memory and proxies `window.chrome.i18n` + the
 *      official `useSyncExternalStore` locale snapshot while keeping `enabled: false`
 *      (Option B: language switching stays exclusively in Apogee Console).
 *    - Automatically detects if Antigravity natively turns on official `enable-i18n` (either
 *      at boot or late via Mendel), immediately yielding control and following the official
 *      host locale.
 *    - 100% lossless teardown: restores original `chrome.i18n`, controller descriptors, and
 *      `html[lang/dir]`, notifying React to cleanly revert to English.
 * 2. **Swarm Sub-Panel (`sub-panel`) & Emergency DOM Fallback**:
 *    - Container-pruned `O(1)` Map + prefix-bucketed template translator skipping message
 *      bodies, code blocks, Monaco, and editable inputs, with `WeakMap<Text, string>`
 *      lossless restore (falling back to English for languages without a plugin dictionary).
 */
const hostI18nPlugin: ApogeePlugin = {
  id: 'host-i18n',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const localeApi = ctx.locale;
    const defaultSupported = localeApi?.defaultSupportedLocales ?? ['en', 'zh-CN', 'zh-TW'];
    const resolveLocale = (pref: string, supported: readonly string[]) =>
      localeApi
        ? localeApi.resolveEffectiveLocale(pref, supported)
        : pref && pref.toLowerCase() !== 'auto'
          ? pref
          : 'en';
    const resolveUiLocale = (loc: string): ApogeeUiLocale => {
      if (localeApi) return localeApi.resolveApogeeUiLocale(loc);
      const trimmed = loc.trim();
      if (!trimmed || trimmed.length > 64 || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(trimmed)) {
        return 'en';
      }
      const lower = trimmed.toLowerCase();
      if (lower === 'zh' || lower.startsWith('zh-')) {
        return /-(?:tw|hk|mo|hant)(?:$|-)/.test(lower) ? 'zh-TW' : 'zh-CN';
      }
      return 'en';
    };
    const readOrigSnap = (capture: OriginalHostI18nCapture): HostI18nSnapshot =>
      localeApi
        ? localeApi.readOriginalHostI18nSnapshot(capture)
        : capture.origGetLocaleSnapshot();
    const discoverOfficial = () =>
      localeApi ? localeApi.discoverOfficialHostI18n(document) : null;
    const resolveCatalogUrl = (loc: string) =>
      localeApi ? localeApi.resolveHostI18nCatalogUrl(loc, document) : null;
    const formatMsg = (
      entry: ChromeI18nMessageEntry,
      subs?: string | number | readonly (string | number | null | undefined)[] | null,
      opts?: ChromeI18nFormatOptions
    ) => (localeApi ? localeApi.formatChromeI18nMessage(entry, subs, opts) : (entry.message ?? ''));
    const checkRtl = (loc: string) => (localeApi ? localeApi.isRtlLocale(loc) : false);

    const catalogCache = new Map<string, CatalogMap>();
    let fetchAc: AbortController | null = null;
    let applySeq = 0;

    // Official-entry bridge state (Primary only).
    let discovery: OfficialHostI18nDiscovery | null = null;
    let bridgeInstalled = false;
    let bridgeTornDown = false;
    let bridgeListeners = new Set<() => void>();
    let activeSnapshot: HostI18nSnapshot = { locale: 'en', preference: null, enabled: false };
    let activeCatalog: CatalogMap | null = null;
    let origChromeI18n: ChromeI18nLike | null = null;
    let origGetMessageDesc: PropertyDescriptor | undefined;
    let origGetUILanguageDesc: PropertyDescriptor | undefined;
    let origGetMessageFn: ChromeI18nLike['getMessage'] | null = null;
    let origGetUILanguageFn: ChromeI18nLike['getUILanguage'] | null = null;
    let origHtmlLang: string | null = null;
    let origHtmlDir: string | null = null;
    let htmlAttrsCaptured = false;
    let officialWatcherUnsub: (() => void) | null = null;
    let rootDiscoveryAc: AbortController | null = null;

    // Container-pruned DOM translator state (Sub-panel Swarm UI & primary fallback).
    const domOriginals = new WeakMap<Text, string>();
    const domWritten = new WeakMap<Text, string>();
    const domTranslatedNodes = new Set<Text>();
    const domObservedContainers = new Set<HTMLElement>();
    let domTranslatorAc: AbortController | null = null;
    let activeDomUiLocale: ApogeeUiLocale = 'en';
    let activeDomIncludeHostFallback = false;

    const restoreAllDomText = () => {
      for (const node of domTranslatedNodes) {
        const orig = domOriginals.get(node);
        const written = domWritten.get(node);
        if (orig !== undefined && node.isConnected && node.nodeValue === written) {
          node.nodeValue = orig;
        }
        domOriginals.delete(node);
        domWritten.delete(node);
      }
      domTranslatedNodes.clear();
    };

    const stopDomTranslator = () => {
      domTranslatorAc?.abort();
      domTranslatorAc = null;
      domObservedContainers.clear();
      restoreAllDomText();
    };

    const translateTextNode = (node: Text) => {
      if (ctx.host.isProtectedContentNode(node)) return;
      const currentVal = node.nodeValue;
      if (!currentVal) return;

      let origRaw: string;
      if (domOriginals.has(node) && currentVal === domWritten.get(node)) {
        origRaw = domOriginals.get(node)!;
      } else {
        // Live host update (or first visit): treat current text as the authoritative original.
        origRaw = currentVal;
        if (domOriginals.has(node)) {
          domOriginals.delete(node);
          domWritten.delete(node);
          domTranslatedNodes.delete(node);
        }
      }

      const trimmed = origRaw.trim();
      if (!trimmed) return;

      const mapped = translateSwarmOrFallbackText(
        trimmed,
        activeDomUiLocale,
        activeDomIncludeHostFallback
      );
      if (!mapped || mapped === trimmed) {
        if (domOriginals.has(node)) {
          if (node.nodeValue === domWritten.get(node) && node.nodeValue !== origRaw) {
            node.nodeValue = origRaw;
          }
          domOriginals.delete(node);
          domWritten.delete(node);
          domTranslatedNodes.delete(node);
        }
        return;
      }

      const nextVal = origRaw.replace(trimmed, mapped);
      domOriginals.set(node, origRaw);
      domWritten.set(node, nextVal);
      domTranslatedNodes.add(node);
      if (node.nodeValue !== nextVal) {
        node.nodeValue = nextVal;
      }
    };

    const scanDomContainer = (root: HTMLElement | null) => {
      if (!root || signal.aborted) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let current = walker.nextNode();
      while (current) {
        if (current instanceof Text) translateTextNode(current);
        current = walker.nextNode();
      }
    };

    const syncDomTranslator = (
      cfg: ApogeeConfig,
      uiLocale: ApogeeUiLocale,
      includeHostFallback: boolean
    ) => {
      activeDomUiLocale = uiLocale;
      activeDomIncludeHostFallback = includeHostFallback;

      if (uiLocale === 'en') {
        restoreAllDomText();
        return;
      }

      if (!domTranslatorAc || domTranslatorAc.signal.aborted) {
        domTranslatorAc = new AbortController();
      }
      const localSignal = domTranslatorAc.signal;
      const containers = ctx.host.getChromeContainers(cfg.i18n.localizeSwarm, ctx.surfaceRole);

      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || localSignal.aborted) return;
        for (const container of containers) {
          scanDomContainer(container);
        }
      });

      for (const container of containers) {
        if (domObservedContainers.has(container)) continue;
        domObservedContainers.add(container);
        ctx.domHub.observeMutations(
          container,
          { childList: true, subtree: true, characterData: true },
          (records) => {
            ctx.domHub.scheduleWrite(() => {
              if (signal.aborted || localSignal.aborted || activeDomUiLocale === 'en') return;
              for (const rec of records) {
                if (rec.type === 'characterData' && rec.target instanceof Text) {
                  translateTextNode(rec.target);
                } else {
                  for (const added of rec.addedNodes) {
                    if (added instanceof Text) translateTextNode(added);
                    else if (added instanceof HTMLElement) scanDomContainer(added);
                  }
                }
              }
            });
          },
          localSignal
        );
      }
    };

    const notifyBridgeListeners = () => {
      for (const fn of Array.from(bridgeListeners)) {
        try {
          fn();
        } catch {
          // Ignore individual subscriber errors.
        }
      }
    };

    const restoreHtmlAttrs = () => {
      if (!htmlAttrsCaptured) return;
      htmlAttrsCaptured = false;
      const html = document.documentElement;
      if (!html) return;
      if (origHtmlLang === null) {
        html.removeAttribute('lang');
      } else {
        html.setAttribute('lang', origHtmlLang);
      }
      if (origHtmlDir === null) {
        html.removeAttribute('dir');
      } else {
        html.setAttribute('dir', origHtmlDir);
      }
    };

    const applyHtmlLocaleAttrs = (locale: string) => {
      const html = document.documentElement;
      if (!html) return;
      if (!htmlAttrsCaptured) {
        origHtmlLang = html.getAttribute('lang');
        origHtmlDir = html.getAttribute('dir');
        htmlAttrsCaptured = true;
      }
      if (html.lang !== locale) {
        html.lang = locale;
      }
      const nextDir = checkRtl(locale) ? 'rtl' : 'ltr';
      if (html.dir !== nextDir) {
        html.dir = nextDir;
      }
    };

    const uninstallOfficialBridge = (restoreHostLocaleToOriginal: boolean) => {
      if (!bridgeInstalled) return;
      bridgeInstalled = false;
      bridgeTornDown = true;

      const capture = discovery?.capture ?? null;
      const listenersToNotify = Array.from(bridgeListeners);

      // 1. Restore `window.chrome.i18n` first so React re-renders read original English strings.
      if (origChromeI18n) {
        restorePropertyDescriptor(origChromeI18n, 'getMessage', origGetMessageDesc);
        restorePropertyDescriptor(origChromeI18n, 'getUILanguage', origGetUILanguageDesc);
      }
      origChromeI18n = null;
      origGetMessageDesc = undefined;
      origGetUILanguageDesc = undefined;
      origGetMessageFn = null;
      origGetUILanguageFn = null;
      activeCatalog = null;

      // 2. Restore original descriptors on Antigravity's `i18n` controller so React's upcoming
      //    render re-subscribes to `origSubscribe` and `origGetLocaleSnapshot`.
      if (capture) {
        for (const prop of BRIDGE_PROPS) {
          restorePropertyDescriptor(capture.controller, prop, capture.origDescriptors[prop]);
        }
        activeSnapshot = readOrigSnap(capture);
      }

      // 3. Restore `html[lang]` / `html[dir]` if tearing down (not when yielding to native i18n).
      if (restoreHostLocaleToOriginal) {
        restoreHtmlAttrs();
        ctx.host.invalidateCache();
      } else {
        htmlAttrsCaptured = false;
      }

      // 4. Notify captured React `useSyncExternalStore` listeners once so `HLd` cleanly
      //    reverts from the bridged locale back to Antigravity's own snapshot.
      bridgeListeners.clear();
      if (restoreHostLocaleToOriginal && listenersToNotify.length > 0) {
        for (const fn of listenersToNotify) {
          try {
            fn();
          } catch {
            // Ignore subscriber errors during teardown.
          }
        }
      }
    };

    const installOfficialBridge = (capture: OriginalHostI18nCapture) => {
      if (bridgeInstalled) return;
      bridgeInstalled = true;
      bridgeTornDown = false;

      const chromeI18n = getChromeI18nObject();
      if (chromeI18n) {
        origChromeI18n = chromeI18n;
        origGetMessageDesc = Object.getOwnPropertyDescriptor(chromeI18n, 'getMessage');
        origGetUILanguageDesc = Object.getOwnPropertyDescriptor(chromeI18n, 'getUILanguage');
        origGetMessageFn =
          typeof chromeI18n.getMessage === 'function'
            ? chromeI18n.getMessage.bind(chromeI18n)
            : null;
        origGetUILanguageFn =
          typeof chromeI18n.getUILanguage === 'function'
            ? chromeI18n.getUILanguage.bind(chromeI18n)
            : null;

        chromeI18n.getUILanguage = () =>
          bridgeTornDown
            ? (origGetUILanguageFn ? origGetUILanguageFn() : 'en')
            : activeSnapshot.locale;

        chromeI18n.getMessage = (id, substitutions, options) => {
          if (!bridgeTornDown && activeCatalog && Object.prototype.hasOwnProperty.call(activeCatalog, id)) {
            const entry = activeCatalog[id];
            if (entry && typeof entry.message === 'string') {
              return formatMsg(entry, substitutions, options);
            }
          }
          return origGetMessageFn ? origGetMessageFn(id, substitutions, options) : '';
        };
      }

      const controller = capture.controller;
      const readBridgeSnapshot = (): HostI18nSnapshot =>
        bridgeTornDown ? readOrigSnap(capture) : activeSnapshot;

      Object.defineProperty(controller, 'locale', {
        configurable: true,
        enumerable: true,
        get: () => readBridgeSnapshot().locale,
      });
      Object.defineProperty(controller, 'preference', {
        configurable: true,
        enumerable: true,
        get: () => readBridgeSnapshot().preference,
      });
      // Option B: keep Antigravity's native Settings language entry hidden while official flag is off.
      Object.defineProperty(controller, 'enabled', {
        configurable: true,
        enumerable: true,
        get: () => (bridgeTornDown ? readOrigSnap(capture).enabled : false),
      });

      controller.getLocaleSnapshot = readBridgeSnapshot;
      controller.subscribe = (listener: () => void) => {
        bridgeListeners.add(listener);
        const unsubOrig = capture.origSubscribe(listener);
        return () => {
          bridgeListeners.delete(listener);
          unsubOrig();
        };
      };
    };

    const fetchCatalog = async (
      locale: string,
      reqSignal: AbortSignal
    ): Promise<CatalogMap | null> => {
      if (locale === 'en') return null;
      const cached = catalogCache.get(locale);
      if (cached) return cached;

      const url = resolveCatalogUrl(locale);
      if (!url) return null;

      try {
        const res = await fetch(url, { credentials: 'same-origin', signal: reqSignal });
        if (!res.ok) return null;
        const json: unknown = await res.json();
        if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
        const catalog = json as CatalogMap;
        catalogCache.set(locale, catalog);
        return catalog;
      } catch {
        return null;
      }
    };

    const ensureOfficialWatcher = (capture: OriginalHostI18nCapture) => {
      if (officialWatcherUnsub) return;
      try {
        officialWatcherUnsub = capture.origSubscribe(() => {
          if (signal.aborted) return;
          const origSnap = readOrigSnap(capture);
          if (origSnap.enabled) {
            fetchAc?.abort();
            fetchAc = null;
            uninstallOfficialBridge(false);
            stopDomTranslator();
            ctx.reportHostLocale?.({
              mode: 'official-native',
              officialEnabled: true,
              effectiveLocale: origSnap.locale,
              uiLocale: resolveUiLocale(origSnap.locale),
              supportedLocales: capture.supportedLocales,
            });
          }
        });
      } catch {
        officialWatcherUnsub = null;
      }
    };

    const applyPrimaryConfig = async (cfg: ApogeeConfig): Promise<void> => {
      if (signal.aborted) return;
      const seq = ++applySeq;

      fetchAc?.abort();
      fetchAc = null;

      if (!discovery) {
        discovery = discoverOfficial();
      }

      if (discovery) {
        rootDiscoveryAc?.abort();
        rootDiscoveryAc = null;
        ensureOfficialWatcher(discovery.capture);

        const origSnap = readOrigSnap(discovery.capture);
        if (origSnap.enabled) {
          // Official Antigravity i18n is enabled: yield 100% and mirror native locale.
          uninstallOfficialBridge(false);
          stopDomTranslator();
          ctx.reportHostLocale?.({
            mode: 'official-native',
            officialEnabled: true,
            effectiveLocale: origSnap.locale,
            uiLocale: resolveUiLocale(origSnap.locale),
            supportedLocales: discovery.capture.supportedLocales,
          });
          return;
        }

        const supported = discovery.capture.supportedLocales;
        const targetLocale = resolveLocale(cfg.i18n.locale, supported);
        const prefTrimmed = cfg.i18n.locale.trim();
        const nextPreference =
          !prefTrimmed || prefTrimmed.toLowerCase() === 'auto' ? null : targetLocale;

        let nextCatalog: CatalogMap | null = null;
        let resolvedLocale = targetLocale;
        if (targetLocale !== 'en') {
          const reqAc = new AbortController();
          fetchAc = reqAc;
          nextCatalog = await fetchCatalog(targetLocale, reqAc.signal);
          if (signal.aborted || seq !== applySeq) return;
          if (!nextCatalog) {
            // Catalog failed to load -> fail safe back to English.
            resolvedLocale = 'en';
          }
        }

        // Re-verify official flag after async fetch in case Mendel resolved mid-flight.
        const postFetchOrig = readOrigSnap(discovery.capture);
        if (postFetchOrig.enabled) {
          uninstallOfficialBridge(false);
          stopDomTranslator();
          ctx.reportHostLocale?.({
            mode: 'official-native',
            officialEnabled: true,
            effectiveLocale: postFetchOrig.locale,
            uiLocale: resolveUiLocale(postFetchOrig.locale),
            supportedLocales: supported,
          });
          return;
        }

        stopDomTranslator();
        const prevLocale = activeSnapshot.locale;
        const prevPref = activeSnapshot.preference;
        const wasInstalled = bridgeInstalled;

        installOfficialBridge(discovery.capture);
        activeCatalog = resolvedLocale === 'en' ? null : nextCatalog;

        const changed =
          !wasInstalled || prevLocale !== resolvedLocale || prevPref !== nextPreference;
        if (changed) {
          activeSnapshot = {
            locale: resolvedLocale,
            preference: nextPreference,
            enabled: false,
          };
        }

        applyHtmlLocaleAttrs(resolvedLocale);

        if (bridgeListeners.size === 0) {
          discovery.triggerInitialSync();
        } else if (changed) {
          notifyBridgeListeners();
        }

        ctx.host.invalidateCache();
        ctx.reportHostLocale?.({
          mode: 'official-bridge',
          officialEnabled: false,
          effectiveLocale: resolvedLocale,
          uiLocale: resolveUiLocale(resolvedLocale),
          supportedLocales: supported,
        });
        return;
      }

      // Cold-boot / fallback path: observe `#root` once so if React mounts shortly after
      // bootstrap we upgrade automatically into the official entry bridge; meanwhile fall
      // back cleanly to container-pruned DOM translation.
      const appRoot = ctx.host.getAppRoot();
      if (appRoot && !rootDiscoveryAc) {
        const ac = new AbortController();
        rootDiscoveryAc = ac;
        signal.addEventListener('abort', () => ac.abort(), { once: true });
        ctx.domHub.observeMutations(
          appRoot,
          { childList: true, subtree: false },
          () => {
            if (signal.aborted || discovery) return;
            const found = discoverOfficial();
            if (found) {
              discovery = found;
              ac.abort();
              rootDiscoveryAc = null;
              void applyPrimaryConfig(ctx.getConfig());
            }
          },
          ac.signal
        );
      }

      const fallbackLocale = resolveLocale(cfg.i18n.locale, defaultSupported);
      const fallbackUiLocale = resolveUiLocale(fallbackLocale);
      syncDomTranslator(cfg, fallbackUiLocale, true);
      ctx.reportHostLocale?.({
        mode: 'dom-fallback',
        officialEnabled: false,
        effectiveLocale: fallbackLocale,
        uiLocale: fallbackUiLocale,
        supportedLocales: defaultSupported,
      });
    };

    const applySubPanelConfig = (cfg: ApogeeConfig) => {
      if (signal.aborted) return;
      const effectiveLocale = resolveLocale(cfg.i18n.locale, defaultSupported);
      const uiLocale = resolveUiLocale(effectiveLocale);
      if (!cfg.i18n.localizeSwarm || uiLocale === 'en') {
        stopDomTranslator();
        ctx.reportHostLocale?.({
          mode: 'off',
          officialEnabled: false,
          effectiveLocale,
          uiLocale,
        });
        return;
      }
      syncDomTranslator(cfg, uiLocale, false);
      ctx.reportHostLocale?.({
        mode: 'dom-fallback',
        officialEnabled: false,
        effectiveLocale,
        uiLocale,
      });
    };

    const applyConfig = (cfg: ApogeeConfig) => {
      if (ctx.surfaceRole === 'sub-panel') {
        applySubPanelConfig(cfg);
      } else {
        void applyPrimaryConfig(cfg);
      }
    };

    this.onConfig = applyConfig;
    applyConfig(ctx.getConfig());

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        applySeq += 1;
        fetchAc?.abort();
        fetchAc = null;
        rootDiscoveryAc?.abort();
        rootDiscoveryAc = null;
        try {
          officialWatcherUnsub?.();
        } catch {
          // Ignore unsubscribe failure.
        }
        officialWatcherUnsub = null;
        uninstallOfficialBridge(true);
        stopDomTranslator();
        catalogCache.clear();
        ctx.reportHostLocale?.({ mode: 'off' });
      },
      { once: true }
    );
  },
};

export default hostI18nPlugin;
