import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type HostI18nSnapshot,
  type HostLocaleState,
  type OfficialHostI18nController,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole } from '@apogee/protocol';
import hostI18nPlugin from '../index';
import { translateSwarmOrFallbackText } from '../swarm-dict';

function makeConfig(i18nOverrides?: Partial<ApogeeConfig['i18n']>): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: 1.08,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: { kind: 'none' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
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
      enabled: true,
      locale: 'zh-CN',
      localizeSwarm: true,
      ...i18nOverrides,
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

class PrototypeHostI18nController implements OfficialHostI18nController {
  private snap: HostI18nSnapshot;
  private readonly listeners = new Set<() => void>();
  readonly supportedLocales: readonly string[];
  readonly setLocaleCalls: Array<string | null> = [];

  constructor(initial: HostI18nSnapshot, supported: readonly string[]) {
    this.snap = { ...initial };
    this.supportedLocales = [...supported];
  }

  get locale(): string {
    return this.snap.locale;
  }

  get preference(): string | null {
    return this.snap.preference;
  }

  get enabled(): boolean {
    return this.snap.enabled;
  }

  getLocaleSnapshot(): HostI18nSnapshot {
    return this.snap;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async setLocale(next: string | null): Promise<boolean> {
    this.setLocaleCalls.push(next);
    this.snap = { ...this.snap, preference: next, locale: next ?? 'en' };
    this.emit();
    return true;
  }

  setSnapshot(next: HostI18nSnapshot, notify = false): void {
    this.snap = { ...next };
    if (notify) this.emit();
  }

  emit(): void {
    for (const fn of Array.from(this.listeners)) fn();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

function attachReactI18nRoot(
  controller: OfficialHostI18nController,
  existingRoot?: HTMLElement
): { root: HTMLElement; forceUpdateDispatch: ReturnType<typeof vi.fn> } {
  const root = existingRoot ?? document.createElement('div');
  root.id = 'root';
  if (!root.isConnected) {
    document.body.appendChild(root);
  }

  const forceUpdateDispatch = vi.fn();
  const parentFiber: Record<string, unknown> = {
    memoizedProps: {},
    memoizedState: {
      memoizedState: {},
      queue: { dispatch: forceUpdateDispatch },
      next: null,
    },
    child: null,
    sibling: null,
    return: null,
  };
  const i18nFiber: Record<string, unknown> = {
    memoizedProps: { i18n: controller },
    memoizedState: {
      memoizedState: controller.getLocaleSnapshot(),
      queue: {
        getSnapshot: () => controller.getLocaleSnapshot(),
        value: controller.getLocaleSnapshot(),
      },
      next: null,
    },
    child: null,
    sibling: null,
    return: parentFiber,
  };
  parentFiber.child = i18nFiber;
  (root as unknown as Record<string, unknown>)['__reactContainer$apogee'] = parentFiber;

  return { root, forceUpdateDispatch };
}

function createHarness(options?: {
  config?: ApogeeConfig;
  surfaceRole?: SurfaceRole;
}) {
  let config = options?.config ?? makeConfig();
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
  const reportedLocales: Array<Partial<HostLocaleState>> = [];
  const reportHostLocale = vi.fn((patch: Partial<HostLocaleState>) => {
    reportedLocales.push(patch);
  });

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: options?.surfaceRole ?? 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig: vi.fn(),
    getCapabilities: () => null,
    getWallpaperStatus: () => ({
      workerRunning: false,
      paused: true,
      activeFps: 0,
      mediaUrl: null,
      backend: 'off',
      lastError: null,
    }),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    reportHostLocale,
    getActivePlugins: () => ['host-i18n'],
    getDiagnostics: () => host.inspectDiagnostics(options?.surfaceRole ?? 'primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    host,
    domHub,
    reportHostLocale,
    reportedLocales,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    dispose() {
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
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

async function flushAsync(raf?: ReturnType<typeof installManualRaf>) {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  raf?.flushAll();
  await Promise.resolve();
}

function setHappyDomUrl(url: string): void {
  const w = window as unknown as { happyDOM?: { setURL?: (u: string) => void } };
  if (typeof w.happyDOM?.setURL === 'function') {
    w.happyDOM.setURL(url);
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('host-i18n plugin: Official Entry Bridge (Option B), Official Handoff, Teardown, Cold-Boot & Swarm Sub-Panel', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;
  let origFetch: typeof fetch;
  let origChromeDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    origFetch = globalThis.fetch;
    origChromeDesc = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
    setHappyDomUrl('https://workbench.local/index.html');
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    globalThis.fetch = origFetch;
    if (origChromeDesc) {
      Object.defineProperty(globalThis, 'chrome', origChromeDesc);
    } else {
      delete (globalThis as Record<string, unknown>).chrome;
    }
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
  });

  function trackAc(): AbortController {
    const ac = new AbortController();
    controllers.push(ac);
    return ac;
  }

  function trackHarness(opts?: Parameters<typeof createHarness>[0]) {
    const h = createHarness(opts);
    harnesses.push(h);
    return h;
  }

  function installChromeI18nMock(
    fallbackMessages: Record<string, string> = {
      app_greeting: 'Hello $1',
      only_english: 'English Fallback',
      toString: 'English ToString Key',
    }
  ) {
    const origGetMessage = vi.fn(
      (
        id: string,
        _substitutions?: string | number | readonly (string | number | null | undefined)[] | null,
        _options?: { escapeLt?: boolean }
      ) => fallbackMessages[id] ?? `EN:${id}`
    );
    const origGetUILanguage = vi.fn(() => 'en');
    const chromeI18n = {
      getMessage: origGetMessage,
      getUILanguage: origGetUILanguage,
    };
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: { i18n: chromeI18n },
    });
    return { chromeI18n, origGetMessage, origGetUILanguage };
  }

  it('bridges same-origin catalog, proxies chrome.i18n with English fallback, updates html[lang/dir] incl. RTL, enforces Option B enabled=false, and uses subscribe after initial sync', async () => {
    const script = document.createElement('script');
    script.setAttribute('src', '/app/main.js?v=2026.12');
    document.head.appendChild(script);

    const { chromeI18n, origGetMessage } = installChromeI18nMock();
    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'zh-TW', 'ja', 'ar', 'en-XA']
    );
    const { forceUpdateDispatch } = attachReactI18nRoot(ctrl);

    const catalogs: Record<string, Record<string, unknown>> = {
      '/app/i18n/zh-CN.json?v=2026.12': {
        app_greeting: {
          message: '你好，$USER$ <tag>',
          placeholders: { user: { content: '$1' } },
        },
        broken_entry: { message: 999 },
      },
      '/app/i18n/ar.json?v=2026.12': {
        app_greeting: { message: 'مرحبا $1' },
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.credentials).toBe('same-origin');
      const body = catalogs[url];
      if (!body) {
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();

    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    // 1. Same-origin versioned fetch executed once; initial sync dispatched once
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/app/i18n/zh-CN.json?v=2026.12');
    expect(forceUpdateDispatch).toHaveBeenCalledTimes(1);
    expect(forceUpdateDispatch).toHaveBeenCalledWith({});

    // 2. Option B invariants: enabled stays false; locale & preference reflect bridge
    expect(ctrl.enabled).toBe(false);
    expect(ctrl.locale).toBe('zh-CN');
    expect(ctrl.preference).toBe('zh-CN');
    expect(ctrl.getLocaleSnapshot()).toEqual({
      locale: 'zh-CN',
      preference: 'zh-CN',
      enabled: false,
    });

    // 3. chrome.i18n proxied with placeholder formatting, escapeLt, missing-key & prototype-key fallback
    expect(chromeI18n.getUILanguage()).toBe('zh-CN');
    expect(chromeI18n.getMessage('app_greeting', ['Apogee'])).toBe('你好，Apogee <tag>');
    expect(chromeI18n.getMessage('app_greeting', ['Apogee'], { escapeLt: true })).toBe(
      '你好，Apogee &lt;tag>'
    );
    expect(chromeI18n.getMessage('only_english')).toBe('English Fallback');
    expect(chromeI18n.getMessage('broken_entry')).toBe('EN:broken_entry');
    expect(chromeI18n.getMessage('toString')).toBe('English ToString Key');
    expect(origGetMessage).toHaveBeenCalledWith('only_english', undefined, undefined);

    // 4. html[lang] & html[dir] updated for LTR
    expect(document.documentElement.getAttribute('lang')).toBe('zh-CN');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith({
      mode: 'official-bridge',
      officialEnabled: false,
      effectiveLocale: 'zh-CN',
      uiLocale: 'zh-CN',
      supportedLocales: ['en', 'zh-CN', 'zh-TW', 'ja', 'ar'],
    });

    // 5. Simulate React useSyncExternalStore subscribing after initial sync
    const reactListener = vi.fn();
    const unsubReact = ctrl.subscribe(reactListener);

    // Switch to RTL locale `ar` -> uses reactListener (NOT triggerInitialSync!) and sets dir="rtl"
    const arCfg = makeConfig({ enabled: true, locale: 'ar' });
    h.setConfig(arCfg);
    hostI18nPlugin.onConfig?.(arCfg);
    await flushAsync(raf!);

    expect(forceUpdateDispatch).toHaveBeenCalledTimes(1);
    expect(reactListener).toHaveBeenCalledTimes(1);
    expect(ctrl.enabled).toBe(false);
    expect(ctrl.locale).toBe('ar');
    expect(chromeI18n.getUILanguage()).toBe('ar');
    expect(chromeI18n.getMessage('app_greeting', ['Apogee'])).toBe('مرحبا Apogee');
    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'official-bridge',
        officialEnabled: false,
        effectiveLocale: 'ar',
        uiLocale: 'en',
      })
    );

    // Switch to `en` -> zero fetch, English fallback, dir="ltr"
    const enCfg = makeConfig({ enabled: true, locale: 'en' });
    h.setConfig(enCfg);
    hostI18nPlugin.onConfig?.(enCfg);
    await flushAsync(raf!);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(reactListener).toHaveBeenCalledTimes(2);
    expect(document.documentElement.getAttribute('lang')).toBe('en');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');
    expect(chromeI18n.getUILanguage()).toBe('en');
    expect(chromeI18n.getMessage('app_greeting', ['Apogee'])).toBe('Hello $1');

    // Switch back to `zh-CN` -> hits in-memory catalogCache (0 new fetches!)
    const zhAgainCfg = makeConfig({ enabled: true, locale: 'zh-CN' });
    h.setConfig(zhAgainCfg);
    hostI18nPlugin.onConfig?.(zhAgainCfg);
    await flushAsync(raf!);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(reactListener).toHaveBeenCalledTimes(3);
    expect(chromeI18n.getMessage('app_greeting', ['Cached'])).toBe('你好，Cached <tag>');

    unsubReact();
  });

  it('aborts superseded in-flight fetches on rapid locale switching and ignores out-of-order stale resolutions', async () => {
    const { chromeI18n } = installChromeI18nMock();
    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'ja']
    );
    attachReactI18nRoot(ctrl);

    const firstDef = createDeferred<Response>();
    const secondDef = createDeferred<Response>();
    const signals: AbortSignal[] = [];

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      const url = String(input);
      if (url.includes('zh-CN')) return firstDef.promise;
      return secondDef.promise;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();

    hostI18nPlugin.mount(h.ctx, ac.signal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(false);

    // Rapidly switch to `ja` while `zh-CN` fetch is still in flight
    const jaCfg = makeConfig({ enabled: true, locale: 'ja' });
    h.setConfig(jaCfg);
    hostI18nPlugin.onConfig?.(jaCfg);

    expect(signals[0].aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[1].aborted).toBe(false);

    // Resolve `ja` FIRST
    secondDef.resolve({
      ok: true,
      status: 200,
      json: async () => ({ title: { message: '日本語タイトル' } }),
    } as Response);
    await flushAsync(raf!);

    expect(ctrl.locale).toBe('ja');
    expect(chromeI18n.getMessage('title')).toBe('日本語タイトル');
    expect(document.documentElement.getAttribute('lang')).toBe('ja');

    // Now resolve stale `zh-CN` fetch AFTER `ja` -> MUST be ignored!
    firstDef.resolve({
      ok: true,
      status: 200,
      json: async () => ({ title: { message: '过期的中文标题' } }),
    } as Response);
    await flushAsync(raf!);

    expect(ctrl.locale).toBe('ja');
    expect(chromeI18n.getMessage('title')).toBe('日本語タイトル');
    expect(document.documentElement.getAttribute('lang')).toBe('ja');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'official-bridge',
        effectiveLocale: 'ja',
        uiLocale: 'en',
      })
    );
  });

  it('degrades safely to en on HTTP 500, malformed JSON, array payload, and network errors without poisoning cache', async () => {
    const { chromeI18n } = installChromeI18nMock({ greeting: 'Hello English' });
    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'zh-TW', 'ja', 'fr']
    );
    attachReactI18nRoot(ctrl);

    const responses: Record<string, () => Promise<Response>> = {
      '/i18n/zh-CN.json': async () => ({ ok: false, status: 500, json: async () => ({}) } as Response),
      '/i18n/zh-TW.json': async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected token');
          },
        }) as unknown as Response,
      '/i18n/ja.json': async () =>
        ({ ok: true, status: 200, json: async () => ['not', 'an', 'object'] }) as Response,
      '/i18n/fr.json': async () => {
        throw new Error('network down');
      },
    };
    const fetchMock = vi.fn((input: RequestInfo | URL) => responses[String(input)]());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    // HTTP 500 -> degrades to en
    expect(ctrl.locale).toBe('en');
    expect(chromeI18n.getUILanguage()).toBe('en');
    expect(chromeI18n.getMessage('greeting')).toBe('Hello English');
    expect(document.documentElement.getAttribute('lang')).toBe('en');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'official-bridge', effectiveLocale: 'en', uiLocale: 'en' })
    );

    // Malformed JSON, array payload, network error -> ALL degrade to en
    for (const loc of ['zh-TW', 'ja', 'fr']) {
      const nextCfg = makeConfig({ enabled: true, locale: loc });
      h.setConfig(nextCfg);
      hostI18nPlugin.onConfig?.(nextCfg);
      await flushAsync(raf!);

      expect(ctrl.locale, `expected en degradation for ${loc}`).toBe('en');
      expect(chromeI18n.getMessage('greeting')).toBe('Hello English');
      expect(document.documentElement.getAttribute('lang')).toBe('en');
    }

    // Transient 500 for zh-CN was NOT cached -> retrying after server recovers succeeds!
    responses['/i18n/zh-CN.json'] = async () =>
      ({ ok: true, status: 200, json: async () => ({ greeting: { message: '你好世界' } }) }) as Response;
    const retryCfg = makeConfig({ enabled: true, locale: 'zh-CN' });
    h.setConfig(retryCfg);
    hostI18nPlugin.onConfig?.(retryCfg);
    await flushAsync(raf!);

    expect(ctrl.locale).toBe('zh-CN');
    expect(chromeI18n.getMessage('greeting')).toBe('你好世界');
  });

  it('yields immediately when official i18n is already enabled at mount (zero override, zero fetch)', async () => {
    document.documentElement.setAttribute('lang', 'ja');
    document.documentElement.setAttribute('dir', 'ltr');

    const { chromeI18n, origGetMessage, origGetUILanguage } = installChromeI18nMock();
    const ctrl = new PrototypeHostI18nController(
      { locale: 'ja', preference: 'ja', enabled: true },
      ['en', 'zh-CN', 'ja']
    );
    const { forceUpdateDispatch } = attachReactI18nRoot(ctrl);
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(forceUpdateDispatch).not.toHaveBeenCalled();
    expect(chromeI18n.getMessage).toBe(origGetMessage);
    expect(chromeI18n.getUILanguage).toBe(origGetUILanguage);
    expect(Object.getOwnPropertyDescriptor(ctrl, 'enabled')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(ctrl, 'getLocaleSnapshot')).toBeUndefined();
    expect(ctrl.enabled).toBe(true);
    expect(ctrl.locale).toBe('ja');
    expect(document.documentElement.getAttribute('lang')).toBe('ja');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith({
      mode: 'official-native',
      officialEnabled: true,
      effectiveLocale: 'ja',
      uiLocale: 'en',
      supportedLocales: ['en', 'zh-CN', 'ja'],
    });

    // Dynamic official locale switch while in official-native mode is tracked cleanly
    ctrl.setSnapshot({ locale: 'zh-CN', preference: 'zh-CN', enabled: true }, true);
    expect(h.reportHostLocale).toHaveBeenLastCalledWith({
      mode: 'official-native',
      officialEnabled: true,
      effectiveLocale: 'zh-CN',
      uiLocale: 'zh-CN',
      supportedLocales: ['en', 'zh-CN', 'ja'],
    });
  });

  it('hands off seamlessly when official enabled flips true asynchronously (both after bridge mount and mid-flight during fetch)', async () => {
    // Part A: Bridge already active on zh-CN -> official flips enabled: true via origSubscribe
    const { chromeI18n, origGetMessage, origGetUILanguage } = installChromeI18nMock();
    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'fr']
    );
    attachReactI18nRoot(ctrl);

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ hello: { message: '你好' } }),
    })) as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    expect(ctrl.locale).toBe('zh-CN');
    expect(chromeI18n.getMessage('hello')).toBe('你好');

    // Simulate Antigravity enabling official i18n asynchronously and setting html[lang]="fr"
    document.documentElement.setAttribute('lang', 'fr');
    ctrl.setSnapshot({ locale: 'fr', preference: 'fr', enabled: true }, true);

    expect(chromeI18n.getMessage).toBe(origGetMessage);
    expect(chromeI18n.getUILanguage).toBe(origGetUILanguage);
    expect(Object.getOwnPropertyDescriptor(ctrl, 'enabled')).toBeUndefined();
    expect(ctrl.enabled).toBe(true);
    expect(ctrl.locale).toBe('fr');
    // Must NOT clobber official html[lang] back to pre-bridge value
    expect(document.documentElement.getAttribute('lang')).toBe('fr');
    expect(h.reportHostLocale).toHaveBeenLastCalledWith({
      mode: 'official-native',
      officialEnabled: true,
      effectiveLocale: 'fr',
      uiLocale: 'en',
      supportedLocales: ['en', 'zh-CN', 'fr'],
    });

    ac.abort();
    // Aborting after handoff still does NOT clobber official html[lang]
    expect(document.documentElement.getAttribute('lang')).toBe('fr');

    // Part B: Mid-flight handoff while catalog fetch is pending (both silent flip & subscribe flip)
    document.body.replaceChildren();
    document.documentElement.removeAttribute('lang');
    const chrome2 = installChromeI18nMock();
    const ctrl2 = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'zh-TW']
    );
    attachReactI18nRoot(ctrl2);

    const pending = createDeferred<Response>();
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return pending.promise;
    }) as unknown as typeof fetch;

    const h2 = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac2 = trackAc();
    hostI18nPlugin.mount(h2.ctx, ac2.signal);
    expect(capturedSignal?.aborted).toBe(false);

    // Flip official enabled=true WITHOUT firing subscribe yet, then resolve fetch -> post-fetch guard MUST catch it!
    ctrl2.setSnapshot({ locale: 'zh-TW', preference: 'zh-TW', enabled: true }, false);
    pending.resolve({
      ok: true,
      status: 200,
      json: async () => ({ hello: { message: '不应安装' } }),
    } as Response);
    await flushAsync(raf!);

    expect(chrome2.chromeI18n.getMessage).toBe(chrome2.origGetMessage);
    expect(Object.getOwnPropertyDescriptor(ctrl2, 'enabled')).toBeUndefined();
    expect(ctrl2.enabled).toBe(true);
    expect(ctrl2.locale).toBe('zh-TW');
    expect(h2.reportHostLocale).toHaveBeenLastCalledWith({
      mode: 'official-native',
      officialEnabled: true,
      effectiveLocale: 'zh-TW',
      uiLocale: 'zh-TW',
      supportedLocales: ['en', 'zh-CN', 'zh-TW'],
    });
  });

  it('performs 100% zero-residue teardown on signal.abort(): restores descriptors, html[lang/dir], notifies React once with original snapshot, and leaves zero stray listeners', async () => {
    // Verify BOTH pre-existing html[lang/dir] restoration AND originally-absent attribute removal
    document.documentElement.setAttribute('lang', 'en-US');
    document.documentElement.setAttribute('dir', 'ltr');

    const { chromeI18n, origGetMessage, origGetUILanguage } = installChromeI18nMock({
      title: 'Original Title',
    });
    const origGetMsgDescBefore = Object.getOwnPropertyDescriptor(chromeI18n, 'getMessage');
    const origGetUiDescBefore = Object.getOwnPropertyDescriptor(chromeI18n, 'getUILanguage');

    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'ar', 'zh-CN']
    );
    attachReactI18nRoot(ctrl);

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ title: { message: 'عنوان' } }),
    })) as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'ar' }) });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    expect(document.documentElement.getAttribute('lang')).toBe('ar');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(chromeI18n.getMessage('title')).toBe('عنوان');

    // Subscribe React listener that inspects state AT THE MOMENT teardown notifies it
    const observedAtTeardown: Array<{ snap: HostI18nSnapshot; msg: string; lang: string | null }> = [];
    const reactListener = vi.fn(() => {
      observedAtTeardown.push({
        snap: ctrl.getLocaleSnapshot(),
        msg: chromeI18n.getMessage('title'),
        lang: document.documentElement.getAttribute('lang'),
      });
    });
    const unsubReact = ctrl.subscribe(reactListener);

    ac.abort();

    // 1. React listener notified ONCE with original English snapshot, original chrome.i18n, and restored html[lang]
    expect(reactListener).toHaveBeenCalledTimes(1);
    expect(observedAtTeardown).toEqual([
      {
        snap: { locale: 'en', preference: null, enabled: false },
        msg: 'Original Title',
        lang: 'en-US',
      },
    ]);

    // 2. Exact chrome.i18n descriptors restored
    expect(chromeI18n.getMessage).toBe(origGetMessage);
    expect(chromeI18n.getUILanguage).toBe(origGetUILanguage);
    expect(Object.getOwnPropertyDescriptor(chromeI18n, 'getMessage')).toEqual(origGetMsgDescBefore);
    expect(Object.getOwnPropertyDescriptor(chromeI18n, 'getUILanguage')).toEqual(origGetUiDescBefore);

    // 3. Exact controller descriptors restored (own shadowing props deleted -> prototype methods active)
    for (const prop of ['locale', 'preference', 'enabled', 'getLocaleSnapshot', 'subscribe', 'setLocale']) {
      expect(Object.getOwnPropertyDescriptor(ctrl, prop), `controller.${prop} should be restored`).toBeUndefined();
    }
    expect(ctrl.locale).toBe('en');
    expect(ctrl.enabled).toBe(false);

    // 4. Original html[lang/dir] restored
    expect(document.documentElement.getAttribute('lang')).toBe('en-US');
    expect(document.documentElement.getAttribute('dir')).toBe('ltr');

    // 5. Official watcher unsubscribed, onConfig cleared, mode reported as off
    unsubReact();
    expect(ctrl.listenerCount).toBe(0);
    expect(hostI18nPlugin.onConfig).toBeUndefined();
    expect(h.reportHostLocale).toHaveBeenLastCalledWith({ mode: 'off' });

    // Verify originally-absent html[lang] / html[dir] are completely removed on abort
    document.documentElement.removeAttribute('lang');
    document.documentElement.removeAttribute('dir');
    const h2 = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac2 = trackAc();
    hostI18nPlugin.mount(h2.ctx, ac2.signal);
    await flushAsync(raf!);
    expect(document.documentElement.getAttribute('lang')).toBe('zh-CN');
    ac2.abort();
    expect(document.documentElement.hasAttribute('lang')).toBe(false);
    expect(document.documentElement.hasAttribute('dir')).toBe(false);
  });

  it('upgrades cleanly on cold boot from dom-fallback into official-bridge once #root mounts React fiber', async () => {
    const root = document.createElement('div');
    root.id = 'root';
    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    const newConv = document.createElement('span');
    newConv.textContent = 'New Conversation';
    const settings = document.createElement('span');
    settings.textContent = 'Settings';
    sidebar.append(newConv, settings);
    root.appendChild(sidebar);
    document.body.appendChild(root);

    const { chromeI18n } = installChromeI18nMock();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ nav_new: { message: '新建对话' } }),
    })) as unknown as typeof fetch;

    const h = trackHarness({ config: makeConfig({ enabled: true, locale: 'zh-CN' }) });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    // Initially in dom-fallback because React fiber has not mounted on #root yet
    expect(h.reportHostLocale).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'dom-fallback',
        officialEnabled: false,
        effectiveLocale: 'zh-CN',
        uiLocale: 'zh-CN',
      })
    );
    expect(newConv.textContent).toBe('新对话');
    expect(settings.textContent).toBe('设置');

    // Now React mounts onto #root and appends its rendered shell child
    const ctrl = new PrototypeHostI18nController(
      { locale: 'en', preference: null, enabled: false },
      ['en', 'zh-CN', 'zh-TW']
    );
    attachReactI18nRoot(ctrl, root);
    const hydratedApp = document.createElement('div');
    root.appendChild(hydratedApp);

    await flushAsync(raf!);

    // Upgraded seamlessly into official-bridge and restored DOM-fallback nodes
    expect(h.reportHostLocale).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mode: 'official-bridge',
        officialEnabled: false,
        effectiveLocale: 'zh-CN',
        uiLocale: 'zh-CN',
      })
    );
    expect(newConv.textContent).toBe('New Conversation');
    expect(settings.textContent).toBe('Settings');
    expect(chromeI18n.getMessage('nav_new')).toBe('新建对话');
    expect(ctrl.locale).toBe('zh-CN');
  });

  it('translates Swarm sub-panel chrome & prefix templates in zh-CN/zh-TW, strictly skips protected content nodes, and losslessly restores English on unsupported locale / en / localizeSwarm=false / abort', async () => {
    const swarmRoot = document.createElement('div');
    swarmRoot.setAttribute('data-testid', 'swarm-root');

    // Translatable Swarm chrome elements
    const tabOverview = document.createElement('button');
    tabOverview.textContent = '  Overview  ';
    const tabBoard = document.createElement('button');
    tabBoard.textContent = 'Board';
    const tabThreads = document.createElement('button');
    tabThreads.textContent = 'Threads';
    const fromLabel = document.createElement('span');
    fromLabel.textContent = 'From coordinator';
    const toAllLabel = document.createElement('span');
    toAllLabel.textContent = 'To @all';
    const toWorkerLabel = document.createElement('span');
    toWorkerLabel.textContent = 'To worker-1';
    const tasksDone = document.createElement('span');
    tasksDone.textContent = '11 of 11 tasks done';
    const singleTaskDone = document.createElement('span');
    singleTaskDone.textContent = '1 of 1 task done';
    const fractionOnly = document.createElement('span');
    fractionOnly.textContent = '3 of 5';
    const youBadge = document.createElement('span');
    youBadge.textContent = 'coordinator (you)';
    const statusBadge = document.createElement('span');
    statusBadge.textContent = 'Waiting';

    // Protected nodes containing EXACT translatable Swarm strings — MUST NEVER be modified!
    const msgBody = document.createElement('div');
    msgBody.className = 'msg-body';
    msgBody.textContent = 'Overview';

    const mdBlock = document.createElement('div');
    mdBlock.className = 'md';
    mdBlock.textContent = 'From coordinator';

    const preBlock = document.createElement('pre');
    preBlock.textContent = '11 of 11 tasks done';

    const codeBlock = document.createElement('code');
    codeBlock.textContent = 'To @all';

    const textareaEl = document.createElement('textarea');
    textareaEl.textContent = 'Board';

    const inputWrap = document.createElement('input');
    inputWrap.value = 'Members';

    const editableDiv = document.createElement('div');
    editableDiv.setAttribute('contenteditable', 'true');
    editableDiv.textContent = 'coordinator (you)';

    const apogeeOwned = document.createElement('div');
    apogeeOwned.setAttribute('data-apogee-owned', '1');
    apogeeOwned.textContent = 'Overview';

    swarmRoot.append(
      tabOverview,
      tabBoard,
      tabThreads,
      fromLabel,
      toAllLabel,
      toWorkerLabel,
      tasksDone,
      singleTaskDone,
      fractionOnly,
      youBadge,
      statusBadge,
      msgBody,
      mdBlock,
      preBlock,
      codeBlock,
      textareaEl,
      inputWrap,
      editableDiv,
      apogeeOwned
    );
    document.body.appendChild(swarmRoot);

    const assertProtectedUntouched = () => {
      expect(msgBody.textContent).toBe('Overview');
      expect(mdBlock.textContent).toBe('From coordinator');
      expect(preBlock.textContent).toBe('11 of 11 tasks done');
      expect(codeBlock.textContent).toBe('To @all');
      expect(textareaEl.textContent).toBe('Board');
      expect(inputWrap.value).toBe('Members');
      expect(editableDiv.textContent).toBe('coordinator (you)');
      expect(apogeeOwned.textContent).toBe('Overview');
    };

    const h = trackHarness({
      surfaceRole: 'sub-panel',
      config: makeConfig({ enabled: true, locale: 'zh-CN', localizeSwarm: true }),
    });
    const ac = trackAc();

    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    // 1. zh-CN translations applied with whitespace preservation
    expect(tabOverview.textContent).toBe('  概览  ');
    expect(tabBoard.textContent).toBe('看板');
    expect(tabThreads.textContent).toBe('线程');
    expect(fromLabel.textContent).toBe('来自 coordinator');
    expect(toAllLabel.textContent).toBe('发给 @all');
    expect(toWorkerLabel.textContent).toBe('发给 worker-1');
    expect(tasksDone.textContent).toBe('已完成 11 / 11 项任务');
    expect(singleTaskDone.textContent).toBe('已完成 1 / 1 项任务');
    expect(fractionOnly.textContent).toBe('3 / 5');
    expect(youBadge.textContent).toBe('coordinator（你）');
    expect(statusBadge.textContent).toBe('等待中');
    assertProtectedUntouched();

    // 2. Switch to zh-TW -> re-translates directly from WeakMap English originals
    const twCfg = makeConfig({ enabled: true, locale: 'zh-TW', localizeSwarm: true });
    h.setConfig(twCfg);
    hostI18nPlugin.onConfig?.(twCfg);
    await flushAsync(raf!);

    expect(tabOverview.textContent).toBe('  概覽  ');
    expect(tabThreads.textContent).toBe('執行緒');
    expect(fromLabel.textContent).toBe('來自 coordinator');
    expect(toAllLabel.textContent).toBe('傳送給 @all');
    expect(toWorkerLabel.textContent).toBe('傳送給 worker-1');
    expect(tasksDone.textContent).toBe('已完成 11 / 11 項任務');
    expect(youBadge.textContent).toBe('coordinator（你）');
    assertProtectedUntouched();

    // 3. Switch to unsupported plugin locale (`ja` and `fr`) -> losslessly restores 100% English
    for (const unsupportedLoc of ['ja', 'fr']) {
      // First set back to zh-CN so each unsupported locale proves full restoration
      const scCfg = makeConfig({ enabled: true, locale: 'zh-CN', localizeSwarm: true });
      h.setConfig(scCfg);
      hostI18nPlugin.onConfig?.(scCfg);
      await flushAsync(raf!);
      expect(tabOverview.textContent).toBe('  概览  ');

      const uCfg = makeConfig({ enabled: true, locale: unsupportedLoc, localizeSwarm: true });
      h.setConfig(uCfg);
      hostI18nPlugin.onConfig?.(uCfg);
      await flushAsync(raf!);

      expect(tabOverview.textContent, `restore on ${unsupportedLoc}`).toBe('  Overview  ');
      expect(tabBoard.textContent).toBe('Board');
      expect(tabThreads.textContent).toBe('Threads');
      expect(fromLabel.textContent).toBe('From coordinator');
      expect(toAllLabel.textContent).toBe('To @all');
      expect(toWorkerLabel.textContent).toBe('To worker-1');
      expect(tasksDone.textContent).toBe('11 of 11 tasks done');
      expect(singleTaskDone.textContent).toBe('1 of 1 task done');
      expect(fractionOnly.textContent).toBe('3 of 5');
      expect(youBadge.textContent).toBe('coordinator (you)');
      expect(statusBadge.textContent).toBe('Waiting');
      assertProtectedUntouched();
    }

    // 4. Switch zh-CN -> `en` -> restores 100% English
    const sc2 = makeConfig({ enabled: true, locale: 'zh-CN', localizeSwarm: true });
    h.setConfig(sc2);
    hostI18nPlugin.onConfig?.(sc2);
    await flushAsync(raf!);
    expect(tabOverview.textContent).toBe('  概览  ');

    const enCfg = makeConfig({ enabled: true, locale: 'en', localizeSwarm: true });
    h.setConfig(enCfg);
    hostI18nPlugin.onConfig?.(enCfg);
    await flushAsync(raf!);
    expect(tabOverview.textContent).toBe('  Overview  ');
    expect(tasksDone.textContent).toBe('11 of 11 tasks done');

    // 5. Switch back to zh-CN, then `localizeSwarm: false` -> restores 100% English
    h.setConfig(sc2);
    hostI18nPlugin.onConfig?.(sc2);
    await flushAsync(raf!);
    expect(tabOverview.textContent).toBe('  概览  ');

    const swarmOff = makeConfig({ enabled: true, locale: 'zh-CN', localizeSwarm: false });
    h.setConfig(swarmOff);
    hostI18nPlugin.onConfig?.(swarmOff);
    await flushAsync(raf!);
    expect(tabOverview.textContent).toBe('  Overview  ');
    expect(fromLabel.textContent).toBe('From coordinator');
    expect(tasksDone.textContent).toBe('11 of 11 tasks done');

    // 6. Re-enable `localizeSwarm: true`, dynamically append a new chrome node, then abort -> restores 100% English
    h.setConfig(sc2);
    hostI18nPlugin.onConfig?.(sc2);
    await flushAsync(raf!);
    expect(tabOverview.textContent).toBe('  概览  ');

    const dynamicNode = document.createElement('span');
    dynamicNode.textContent = 'Reconnecting';
    swarmRoot.appendChild(dynamicNode);
    await flushAsync(raf!);
    expect(dynamicNode.textContent).toBe('正在重连');

    ac.abort();
    expect(tabOverview.textContent).toBe('  Overview  ');
    expect(tabBoard.textContent).toBe('Board');
    expect(fromLabel.textContent).toBe('From coordinator');
    expect(tasksDone.textContent).toBe('11 of 11 tasks done');
    expect(dynamicNode.textContent).toBe('Reconnecting');
    assertProtectedUntouched();
  });

  it('tracks live in-place characterData updates on previously translated Swarm text nodes instead of reverting to stale WeakMap text', async () => {
    const swarmRoot = document.createElement('div');
    swarmRoot.setAttribute('data-testid', 'swarm-root');
    const statusSpan = document.createElement('span');
    const statusText = document.createTextNode('Waiting');
    statusSpan.appendChild(statusText);

    const progressSpan = document.createElement('span');
    const progressText = document.createTextNode('1 of 5 tasks done');
    progressSpan.appendChild(progressText);

    swarmRoot.append(statusSpan, progressSpan);
    document.body.appendChild(swarmRoot);

    const h = trackHarness({
      surfaceRole: 'sub-panel',
      config: makeConfig({ enabled: true, locale: 'zh-CN', localizeSwarm: true }),
    });
    const ac = trackAc();
    hostI18nPlugin.mount(h.ctx, ac.signal);
    await flushAsync(raf!);

    expect(statusText.nodeValue).toBe('等待中');
    expect(progressText.nodeValue).toBe('已完成 1 / 5 项任务');

    // Host Swarm UI updates existing text nodes in-place via characterData
    statusText.nodeValue = 'Working';
    progressText.nodeValue = '2 of 5 tasks done';
    await flushAsync(raf!);

    expect(statusText.nodeValue).toBe('工作中');
    expect(progressText.nodeValue).toBe('已完成 2 / 5 项任务');

    // Teardown MUST restore the latest host English text ('Working', '2 of 5 tasks done'), not stale 'Waiting'
    ac.abort();
    expect(statusText.nodeValue).toBe('Working');
    expect(progressText.nodeValue).toBe('2 of 5 tasks done');
  });

  it('enforces swarm-dict boundaries: en no-op, length caps, exact precedence over prefix, and host-fallback gating', () => {
    expect(translateSwarmOrFallbackText('Overview', 'en')).toBeNull();
    expect(translateSwarmOrFallbackText('', 'zh-CN')).toBeNull();
    expect(translateSwarmOrFallbackText('A'.repeat(141), 'zh-CN')).toBeNull();
    expect(translateSwarmOrFallbackText(`From ${'x'.repeat(50)}`, 'zh-CN')).toBeNull();
    expect(translateSwarmOrFallbackText(`To ${'x'.repeat(50)}`, 'zh-TW')).toBeNull();

    // Exact Swarm phrases take priority over generic prefix templates
    expect(translateSwarmOrFallbackText('From anyone', 'zh-CN')).toBe('来自任何人');
    expect(translateSwarmOrFallbackText('From anyone', 'zh-TW')).toBe('來自任何人');
    expect(translateSwarmOrFallbackText('To anyone', 'zh-CN')).toBe('发给任何人');
    expect(translateSwarmOrFallbackText('To no one', 'zh-CN')).toBe('未指定对象');
    expect(translateSwarmOrFallbackText('To @all', 'zh-CN')).toBe('发给 @all');
    expect(translateSwarmOrFallbackText('To @all', 'zh-TW')).toBe('傳送給 @all');

    // Host fallback keys stay disabled unless includeHostFallback === true
    expect(translateSwarmOrFallbackText('New Conversation', 'zh-CN', false)).toBeNull();
    expect(translateSwarmOrFallbackText('New Conversation', 'zh-CN', true)).toBe('新对话');
    expect(translateSwarmOrFallbackText('New Conversation', 'zh-TW', true)).toBe('新對話');
  });
});
