import type { DomEventHub } from './dom-hub';
import type { HostAdapter, HostThemeTokenSnapshot } from './host-adapter';

export type HostColorScheme = 'dark' | 'light';

export interface HostThemeChangeEvent {
  readonly scheme: HostColorScheme;
  readonly tokens: HostThemeTokenSnapshot;
  readonly tokenFingerprint: string;
  readonly schemeChanged: boolean;
  readonly tokensChanged: boolean;
  /** True when a host theme attribute (`class`, `data-theme`) or OS `prefers-color-scheme` changed. */
  readonly hostAttrChanged: boolean;
  /** True when Apogee's root mirror attrs (`data-apogee-color-theme`, `data-apogee-scheme`) changed. */
  readonly apogeeRootAttrChanged: boolean;
  /** True when host theme/scheme/tokens actually changed (strictly false for `--apogee-*` inline writes). */
  readonly hostThemeChanged: boolean;
}

export type HostShellRemountReason = 'app-root-childlist' | 'shell-replaced' | 'lang-changed';

export interface HostShellRemountEvent {
  readonly reason: HostShellRemountReason;
  readonly lang: string;
  readonly shell: HTMLElement | null;
}

export type HostThemeChangeListener = (event: HostThemeChangeEvent) => void;
export type ReducedMotionChangeListener = (reduced: boolean) => void;
export type HostShellRemountListener = (event: HostShellRemountEvent) => void;

const APOGEE_ROOT_THEME_ATTRS = new Set(['data-apogee-color-theme', 'data-apogee-scheme']);

export function fingerprintHostThemeTokens(tokens: HostThemeTokenSnapshot | null): string {
  if (!tokens) return '';
  return [
    tokens.background ?? '',
    tokens.foreground ?? '',
    tokens.primary ?? '',
    tokens.primaryForeground ?? '',
    tokens.link ?? '',
    tokens.success ?? '',
    tokens.warning ?? '',
    tokens.error ?? '',
    tokens.codeForeground ?? '',
  ].join('|');
}

function isApogeeOwnedNode(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.getAttribute('data-apogee-owned') === '1') return true;
  const id = node.id;
  return Boolean(id && id.startsWith('apogee-'));
}

function isOwnedOnlyChildListRecord(rec: MutationRecord): boolean {
  if (rec.type !== 'childList') return false;
  if (rec.addedNodes.length === 0 && rec.removedNodes.length === 0) return true;
  for (let i = 0; i < rec.addedNodes.length; i += 1) {
    if (!isApogeeOwnedNode(rec.addedNodes[i])) return false;
  }
  for (let i = 0; i < rec.removedNodes.length; i += 1) {
    if (!isApogeeOwnedNode(rec.removedNodes[i])) return false;
  }
  return true;
}

/**
 * HostLifecycleStream — Unified, demand-driven kernel observer for host theme/color-scheme/token
 * fingerprints, OS `prefers-reduced-motion` changes, and `appRoot` shell-remount / locale events.
 *
 * Consolidates root observers across `@apogee/kernel`, `theme-optics`, `console`, and `wallpaper`:
 * - Single `<html>` attribute observer via `DomEventHub` (filters out `--apogee-*` self-writes
 *   by comparing `HostAdapter.detectHostColorScheme()` + `HostAdapter.readHostThemeTokens()`).
 * - Single `prefers-color-scheme` and `prefers-reduced-motion` `matchMedia` watcher pair.
 * - Single `#root` (`appRoot`) shell-remount / `html[lang]` stream (eliminates per-plugin
 *   `80ms` blind remount timers and unfiltered `document.body` `childList` observers).
 * - Demand-driven: attaches underlying DOM/media watchers strictly while `>= 1` subscriber is
 *   active and releases them immediately when all subscribers abort (`0` idle listener residue).
 */
export class HostLifecycleStream {
  private readonly host: HostAdapter;
  private readonly domHub: DomEventHub;
  private readonly doc: Document;

  private readonly themeListeners = new Set<HostThemeChangeListener>();
  private readonly reducedMotionListeners = new Set<ReducedMotionChangeListener>();
  private readonly shellRemountListeners = new Set<HostShellRemountListener>();

  private lastScheme: HostColorScheme;
  private lastTokens: HostThemeTokenSnapshot;
  private lastTokenFingerprint: string;
  private lastHostDataTheme: string;
  private lastApogeeRootSig: string;
  private lastLang: string;
  private lastReducedMotion: boolean;
  private lastKnownShell: HTMLElement | null;
  private lastKnownTitleAnchor: HTMLElement | null;

  private themeDomObserverAc: AbortController | null = null;
  private htmlLangObserverAc: AbortController | null = null;
  private colorSchemeMql: MediaQueryList | null = null;
  private colorSchemeHandler: ((ev: MediaQueryListEvent) => void) | null = null;
  private reducedMotionMql: MediaQueryList | null = null;
  private reducedMotionHandler: ((ev: MediaQueryListEvent) => void) | null = null;

  private observedAppRoot: HTMLElement | null = null;
  private appRootObserverAc: AbortController | null = null;
  private bodyRootWatcherAc: AbortController | null = null;
  private disposed = false;

  constructor(host: HostAdapter, domHub: DomEventHub, doc: Document = document) {
    this.host = host;
    this.domHub = domHub;
    this.doc = doc;

    this.lastScheme = host.detectHostColorScheme();
    this.lastTokens = host.readHostThemeTokens();
    this.lastTokenFingerprint = fingerprintHostThemeTokens(this.lastTokens);
    this.lastHostDataTheme = this.readHostDataThemeSig();
    this.lastApogeeRootSig = this.readApogeeRootSig();
    this.lastLang = doc.documentElement?.lang ?? '';
    this.lastKnownShell = host.getSlot('shell');
    this.lastKnownTitleAnchor = host.getTitleBarActionAnchor();
    this.lastReducedMotion = this.readReducedMotionLive();
  }

  get scheme(): HostColorScheme {
    return this.lastScheme;
  }

  get tokens(): HostThemeTokenSnapshot {
    return this.lastTokens;
  }

  get tokenFingerprint(): string {
    return this.lastTokenFingerprint;
  }

  get lang(): string {
    return this.lastLang;
  }

  get reducedMotion(): boolean {
    if (this.reducedMotionMql) {
      return Boolean(this.reducedMotionMql.matches);
    }
    return this.readReducedMotionLive();
  }

  onThemeChange(listener: HostThemeChangeListener, signal?: AbortSignal): () => void {
    if (this.disposed || signal?.aborted) return () => {};
    const wasEmpty = this.themeListeners.size === 0;
    this.themeListeners.add(listener);
    if (wasEmpty) {
      this.refreshThemeBaseline();
      this.syncWatchers();
    }
    const unsub = () => {
      signal?.removeEventListener('abort', unsub);
      if (!this.themeListeners.delete(listener)) return;
      if (this.themeListeners.size === 0) {
        this.syncWatchers();
      }
    };
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  onReducedMotionChange(listener: ReducedMotionChangeListener, signal?: AbortSignal): () => void {
    if (this.disposed || signal?.aborted) return () => {};
    const wasEmpty = this.reducedMotionListeners.size === 0;
    this.reducedMotionListeners.add(listener);
    if (wasEmpty) {
      this.syncWatchers();
    }
    const unsub = () => {
      signal?.removeEventListener('abort', unsub);
      if (!this.reducedMotionListeners.delete(listener)) return;
      if (this.reducedMotionListeners.size === 0) {
        this.syncWatchers();
      }
    };
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  onShellRemount(listener: HostShellRemountListener, signal?: AbortSignal): () => void {
    if (this.disposed || signal?.aborted) return () => {};
    const wasEmpty = this.shellRemountListeners.size === 0;
    this.shellRemountListeners.add(listener);
    if (wasEmpty) {
      this.lastLang = this.doc.documentElement?.lang ?? '';
      this.lastKnownShell = this.host.getSlot('shell');
      this.lastKnownTitleAnchor = this.host.getTitleBarActionAnchor();
      this.syncWatchers();
    }
    const unsub = () => {
      signal?.removeEventListener('abort', unsub);
      if (!this.shellRemountListeners.delete(listener)) return;
      if (this.shellRemountListeners.size === 0) {
        this.syncWatchers();
      }
    };
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  private readHostDataThemeSig(): string {
    const htmlTheme = this.doc.documentElement?.getAttribute('data-theme') ?? '';
    const bodyTheme = this.doc.body?.getAttribute('data-theme') ?? '';
    return `${htmlTheme}|${bodyTheme}`;
  }

  private readApogeeRootSig(): string {
    const html = this.doc.documentElement;
    if (!html) return '|';
    return `${html.getAttribute('data-apogee-color-theme') ?? ''}|${html.getAttribute('data-apogee-scheme') ?? ''}`;
  }

  private refreshThemeBaseline(): void {
    this.lastScheme = this.host.detectHostColorScheme();
    this.lastTokens = this.host.readHostThemeTokens();
    this.lastTokenFingerprint = fingerprintHostThemeTokens(this.lastTokens);
    this.lastHostDataTheme = this.readHostDataThemeSig();
    this.lastApogeeRootSig = this.readApogeeRootSig();
  }

  private readReducedMotionLive(): boolean {
    const win = this.doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win || typeof win.matchMedia !== 'function') return false;
    try {
      return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }

  private syncWatchers(): void {
    if (this.disposed) return;

    if (this.themeListeners.size > 0) {
      this.ensureThemeDomObservers();
      this.ensureColorSchemeWatcher();
    } else {
      this.detachThemeDomObservers();
      this.detachColorSchemeWatcher();
    }

    if (this.reducedMotionListeners.size > 0) {
      this.ensureReducedMotionWatcher();
    } else {
      this.detachReducedMotionWatcher();
    }

    if (this.shellRemountListeners.size > 0) {
      this.ensureHtmlLangObserver();
      this.bindAppRootObserver();
      this.ensureBodyRootWatcher();
    } else {
      this.detachHtmlLangObserver();
      this.detachAppRootObserver();
      this.detachBodyRootWatcher();
    }
  }

  private emitThemeChange(event: HostThemeChangeEvent): void {
    for (const fn of Array.from(this.themeListeners)) {
      if (this.disposed) return;
      if (!this.themeListeners.has(fn)) continue;
      try {
        fn(event);
      } catch (err) {
        console.error('[Apogee/HostLifecycle] theme listener error:', err);
      }
    }
  }

  private emitReducedMotionChange(reduced: boolean): void {
    for (const fn of Array.from(this.reducedMotionListeners)) {
      if (this.disposed) return;
      if (!this.reducedMotionListeners.has(fn)) continue;
      try {
        fn(reduced);
      } catch (err) {
        console.error('[Apogee/HostLifecycle] reduced-motion listener error:', err);
      }
    }
  }

  private emitShellRemount(reason: HostShellRemountReason): void {
    if (this.disposed || this.shellRemountListeners.size === 0) return;
    this.host.invalidateCache();
    this.lastKnownShell = this.host.getSlot('shell');
    this.lastKnownTitleAnchor = this.host.getTitleBarActionAnchor();
    const event: HostShellRemountEvent = {
      reason,
      lang: this.doc.documentElement?.lang ?? this.lastLang,
      shell: this.lastKnownShell,
    };
    this.lastLang = event.lang;
    for (const fn of Array.from(this.shellRemountListeners)) {
      if (this.disposed) return;
      if (!this.shellRemountListeners.has(fn)) continue;
      try {
        fn(event);
      } catch (err) {
        console.error('[Apogee/HostLifecycle] shell-remount listener error:', err);
      }
    }
  }

  private evaluateThemeChange(
    forceHostAttrChanged: boolean,
    checkDataTheme: boolean,
    checkApogeeRootAttrs: boolean
  ): void {
    if (this.disposed || this.themeListeners.size === 0) return;
    const nextScheme = this.host.detectHostColorScheme();
    const nextTokens = this.host.readHostThemeTokens();
    const nextFp = fingerprintHostThemeTokens(nextTokens);
    const schemeChanged = nextScheme !== this.lastScheme;
    const tokensChanged = nextFp !== this.lastTokenFingerprint;

    let hostAttrChanged = forceHostAttrChanged;
    if (checkDataTheme) {
      const nextDataTheme = this.readHostDataThemeSig();
      if (nextDataTheme !== this.lastHostDataTheme) {
        hostAttrChanged = true;
      }
      this.lastHostDataTheme = nextDataTheme;
    }

    let apogeeRootAttrChanged = false;
    if (checkApogeeRootAttrs) {
      const nextApogeeSig = this.readApogeeRootSig();
      if (nextApogeeSig !== this.lastApogeeRootSig) {
        apogeeRootAttrChanged = true;
      }
      this.lastApogeeRootSig = nextApogeeSig;
    }

    this.lastScheme = nextScheme;
    this.lastTokens = nextTokens;
    this.lastTokenFingerprint = nextFp;

    const hostThemeChanged = hostAttrChanged || schemeChanged || tokensChanged;
    if (!hostThemeChanged && !apogeeRootAttrChanged) {
      return;
    }

    this.emitThemeChange({
      scheme: nextScheme,
      tokens: nextTokens,
      tokenFingerprint: nextFp,
      schemeChanged,
      tokensChanged,
      hostAttrChanged,
      apogeeRootAttrChanged,
      hostThemeChanged,
    });
  }

  private detachThemeDomObservers(): void {
    this.themeDomObserverAc?.abort();
    this.themeDomObserverAc = null;
  }

  private ensureThemeDomObservers(): void {
    if (this.themeDomObserverAc || this.disposed) return;
    const ac = new AbortController();
    this.themeDomObserverAc = ac;

    const html = this.doc.documentElement;
    const observedHostAttrs = this.host.getObservedHostAttributes();
    const themeAttrSet = new Set(observedHostAttrs.theme);

    if (html) {
      const htmlThemeFilter = Array.from(
        new Set([
          ...observedHostAttrs.theme,
          'style',
          'data-apogee-color-theme',
          'data-apogee-scheme',
        ])
      );
      this.domHub.observeMutations(
        html,
        { attributes: true, attributeFilter: htmlThemeFilter },
        (records) => {
          if (this.disposed) return;
          let sawClassOrStyle = false;
          let sawDataTheme = false;
          let sawApogeeRootAttr = false;

          for (const rec of records) {
            if (rec.type !== 'attributes' || !rec.attributeName) continue;
            const attr = rec.attributeName;
            if (attr === 'data-theme') {
              sawDataTheme = true;
            } else if (APOGEE_ROOT_THEME_ATTRS.has(attr)) {
              sawApogeeRootAttr = true;
            } else if (attr === 'style' || themeAttrSet.has(attr)) {
              sawClassOrStyle = true;
            }
          }

          if (sawClassOrStyle || sawDataTheme || sawApogeeRootAttr) {
            this.evaluateThemeChange(false, sawDataTheme, sawApogeeRootAttr);
          }
        },
        ac.signal
      );
    }

    if (this.doc.body) {
      const bodyFilter = Array.from(new Set([...observedHostAttrs.theme, 'style']));
      this.domHub.observeMutations(
        this.doc.body,
        { attributes: true, attributeFilter: bodyFilter },
        (records) => {
          if (this.disposed) return;
          let sawClassOrStyle = false;
          let sawDataTheme = false;
          for (const rec of records) {
            if (rec.type !== 'attributes' || !rec.attributeName) continue;
            if (rec.attributeName === 'data-theme') {
              sawDataTheme = true;
            } else if (rec.attributeName === 'style' || themeAttrSet.has(rec.attributeName)) {
              sawClassOrStyle = true;
            }
          }
          if (sawClassOrStyle || sawDataTheme) {
            this.evaluateThemeChange(false, sawDataTheme, false);
          }
        },
        ac.signal
      );
    }
  }

  private detachHtmlLangObserver(): void {
    this.htmlLangObserverAc?.abort();
    this.htmlLangObserverAc = null;
  }

  private ensureHtmlLangObserver(): void {
    if (this.htmlLangObserverAc || this.disposed) return;
    const html = this.doc.documentElement;
    if (!html) return;
    const ac = new AbortController();
    this.htmlLangObserverAc = ac;
    this.domHub.observeMutations(
      html,
      { attributes: true, attributeFilter: ['lang'] },
      (records) => {
        if (this.disposed || this.shellRemountListeners.size === 0) return;
        const sawLang = records.some(
          (rec) => rec.type === 'attributes' && rec.attributeName === 'lang'
        );
        if (!sawLang) return;
        const nextLang = html.lang ?? '';
        if (nextLang === this.lastLang) return;
        this.lastLang = nextLang;
        this.bindAppRootObserver();
        this.emitShellRemount('lang-changed');
      },
      ac.signal
    );
  }

  private detachColorSchemeWatcher(): void {
    if (this.colorSchemeMql && this.colorSchemeHandler) {
      try {
        this.colorSchemeMql.removeEventListener('change', this.colorSchemeHandler);
      } catch {
        // Ignore cleanup errors on mocked MediaQueryList.
      }
    }
    this.colorSchemeMql = null;
    this.colorSchemeHandler = null;
  }

  private ensureColorSchemeWatcher(): void {
    if (this.colorSchemeMql || this.disposed) return;
    const win = this.doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win || typeof win.matchMedia !== 'function') return;
    try {
      const colorMql = win.matchMedia('(prefers-color-scheme: light)');
      if (colorMql && typeof colorMql.addEventListener === 'function') {
        const handler = (ev: MediaQueryListEvent) => {
          if (this.disposed) return;
          if (ev.media && !ev.media.includes('prefers-color-scheme')) return;
          this.evaluateThemeChange(true, false, false);
        };
        colorMql.addEventListener('change', handler);
        this.colorSchemeMql = colorMql;
        this.colorSchemeHandler = handler;
      }
    } catch {
      // Ignore environments without matchMedia listener support.
    }
  }

  private detachReducedMotionWatcher(): void {
    if (this.reducedMotionMql && this.reducedMotionHandler) {
      try {
        this.reducedMotionMql.removeEventListener('change', this.reducedMotionHandler);
      } catch {
        // Ignore cleanup errors on mocked MediaQueryList.
      }
    }
    this.reducedMotionMql = null;
    this.reducedMotionHandler = null;
  }

  private ensureReducedMotionWatcher(): void {
    if (this.reducedMotionMql || this.disposed) return;
    const win = this.doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win || typeof win.matchMedia !== 'function') return;
    try {
      const reducedMql = win.matchMedia('(prefers-reduced-motion: reduce)');
      if (reducedMql && typeof reducedMql.addEventListener === 'function') {
        this.lastReducedMotion = Boolean(reducedMql.matches);
        const handler = (ev: MediaQueryListEvent) => {
          if (this.disposed) return;
          if (ev.media && !ev.media.includes('prefers-reduced-motion')) return;
          const next = typeof ev.matches === 'boolean' ? ev.matches : Boolean(reducedMql.matches);
          if (next === this.lastReducedMotion) return;
          this.lastReducedMotion = next;
          this.emitReducedMotionChange(next);
        };
        reducedMql.addEventListener('change', handler);
        this.reducedMotionMql = reducedMql;
        this.reducedMotionHandler = handler;
      }
    } catch {
      // Ignore environments without matchMedia listener support.
    }
  }

  private detachAppRootObserver(): void {
    this.appRootObserverAc?.abort();
    this.appRootObserverAc = null;
    this.observedAppRoot = null;
  }

  private detachBodyRootWatcher(): void {
    this.bodyRootWatcherAc?.abort();
    this.bodyRootWatcherAc = null;
  }

  private bindAppRootObserver(): void {
    if (this.disposed || this.shellRemountListeners.size === 0) return;
    const appRoot = this.host.getAppRoot();

    if (appRoot && appRoot.isConnected) {
      if (this.observedAppRoot === appRoot && this.appRootObserverAc) return;
      this.detachAppRootObserver();

      const ac = new AbortController();
      this.appRootObserverAc = ac;
      this.observedAppRoot = appRoot;
      this.domHub.observeMutations(
        appRoot,
        { childList: true, subtree: false },
        (records) => {
          if (this.disposed) return;
          if (records.every(isOwnedOnlyChildListRecord)) return;
          this.emitShellRemount('app-root-childlist');
        },
        ac.signal
      );
      return;
    }

    this.detachAppRootObserver();
  }

  private ensureBodyRootWatcher(): void {
    if (this.disposed || this.shellRemountListeners.size === 0) return;
    if (!this.doc.body || this.bodyRootWatcherAc) return;

    // Lightweight direct-child (`subtree: false`) body watcher that detects:
    // 1. `#root` (`appRoot`) initial mount, removal, or full replacement (O(1) no-op when
    //    `#root` is unchanged — completely ignoring portals/tooltips/Apogee overlays).
    // 2. Minimal DOMs without `#root` where shell / titlebar anchor mounts directly under body.
    const ac = new AbortController();
    this.bodyRootWatcherAc = ac;
    this.domHub.observeMutations(
      this.doc.body,
      { childList: true, subtree: false },
      (records) => {
        if (this.disposed) return;
        if (records.every(isOwnedOnlyChildListRecord)) return;
        const mountedRoot = this.host.getAppRoot();
        if (mountedRoot && mountedRoot.isConnected) {
          if (mountedRoot === this.observedAppRoot && this.appRootObserverAc) {
            return;
          }
          const hadRoot = this.observedAppRoot !== null;
          this.bindAppRootObserver();
          this.emitShellRemount(hadRoot ? 'shell-replaced' : 'app-root-childlist');
          return;
        }
        if (this.observedAppRoot !== null) {
          this.detachAppRootObserver();
          this.emitShellRemount('shell-replaced');
          return;
        }
        this.host.invalidateCache();
        const nextShell = this.host.getSlot('shell');
        const nextAnchor = this.host.getTitleBarActionAnchor();
        if (nextShell !== this.lastKnownShell || nextAnchor !== this.lastKnownTitleAnchor) {
          this.emitShellRemount('shell-replaced');
        }
      },
      ac.signal
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachThemeDomObservers();
    this.detachHtmlLangObserver();
    this.detachAppRootObserver();
    this.detachBodyRootWatcher();
    this.detachColorSchemeWatcher();
    this.detachReducedMotionWatcher();
    this.themeListeners.clear();
    this.reducedMotionListeners.clear();
    this.shellRemountListeners.clear();
  }
}
