import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApogeeConfig,
  DaemonCapabilities,
  FontSyncState,
  RecommendedFontStatus,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  RpcClient,
  type FontSyncStatusListener,
  type PluginContext,
} from '@apogee/kernel';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import consolePlugin from '../index';

function makeConfig(): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'off',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: true,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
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
        motionSpeed: 1,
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
      enabled: false,
      locale: 'en',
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
      chatMode: false,
      codeFolding: false,
      railOutline: false,
      contextMenuBtw: false,
      composerDraftGuard: false,
      projectPartitions: false,
    },
  };
}

const DEFAULT_WALLPAPER: WallpaperStatus = {
  workerRunning: false,
  paused: true,
  activeFps: 0,
  mediaUrl: null,
  backend: 'off',
  lastError: null,
};

interface ConsoleHarness {
  shadow: ShadowRoot;
  syncFontsSpy: ReturnType<typeof vi.fn>;
  emitFontSyncStatus(state: FontSyncState): void;
  setCapabilities(caps: DaemonCapabilities | null): void;
  openDrawer(): Promise<void>;
  selectTabByIndex(index: number): Promise<void>;
  dispose(): void;
}

async function flushUi(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

async function mountConsoleHarness(
  recommendedFonts?: RecommendedFontStatus[],
  initialSyncState: FontSyncState | null = null
): Promise<ConsoleHarness> {
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.documentElement.lang = 'en';
  document.documentElement.className = 'dark';

  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const fontLoader = new LocalFontLoader({
    origin: 'http://127.0.0.1:41234',
    token: 'tok',
  });
  const perf = new PerfGovernor(host);
  const rpc = new RpcClient({
    origin: 'http://127.0.0.1:41234',
    token: 'tok',
    epoch: 1,
  });

  let config = makeConfig();
  let capabilities: DaemonCapabilities | null = {
    platform: 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    recommendedFonts,
  };
  let fontSyncState: FontSyncState | null = initialSyncState;

  const stateListeners = new Set<() => void>();
  const fontSyncListeners = new Set<FontSyncStatusListener>();
  const syncFontsSpy = vi.fn();

  const notifyState = () => {
    for (const fn of stateListeners) fn();
  };

  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig: () => {},
    getCapabilities: () => capabilities,
    getWallpaperStatus: () => DEFAULT_WALLPAPER,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getFontSyncState: () => fontSyncState,
    onFontSyncStatus: (fn, signal) => {
      fontSyncListeners.add(fn);
      const unsub = () => fontSyncListeners.delete(fn);
      signal?.addEventListener('abort', unsub, { once: true });
      return unsub;
    },
    syncFonts: (mirror?: string) => {
      syncFontsSpy(mirror);
    },
    getHostLocale: () => ({
      effectiveLocale: 'en',
      uiLocale: 'en',
      officialEnabled: false,
      mode: 'off',
      supportedLocales: ['en', 'zh-CN', 'zh-TW'],
    }),
    getActivePlugins: () => ['theme-optics', 'console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  const ac = new AbortController();
  await consolePlugin.mount(ctx, ac.signal);
  consolePlugin.onConfig?.(config);
  await flushUi();

  const hostEl = document.getElementById('apogee-console-host');
  if (!hostEl || !hostEl.shadowRoot) {
    throw new Error('Expected #apogee-console-host with attached shadowRoot');
  }
  const shadow = hostEl.shadowRoot;

  const openDrawer = async () => {
    // Open via global shortcut Alt+Shift+A if rail is not yet open.
    const ev = new KeyboardEvent('keydown', {
      key: 'A',
      code: 'KeyA',
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(ev);
    await flushUi(6);
  };

  const selectTabByIndex = async (index: number) => {
    const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    if (tabs[index]) {
      tabs[index].click();
      await flushUi(6);
    }
  };

  return {
    shadow,
    syncFontsSpy,
    emitFontSyncStatus: (state: FontSyncState) => {
      fontSyncState = state;
      if (capabilities && Array.isArray(state.fonts)) {
        capabilities = { ...capabilities, recommendedFonts: state.fonts };
      }
      for (const fn of fontSyncListeners) fn(state);
      notifyState();
    },
    setCapabilities: (caps: DaemonCapabilities | null) => {
      capabilities = caps;
      notifyState();
    },
    openDrawer,
    selectTabByIndex,
    dispose: () => {
      ac.abort();
      lifecycle.dispose();
      perf.dispose();
      domHub.dispose();
      fontLoader.dispose();
      rpc.dispose();
      stateListeners.clear();
      fontSyncListeners.clear();
    },
  };
}

/**
 * Locates the conditional missing-font hint card across the Console ShadowRoot without coupling
 * to private implementation internals: matches the container holding the missing-font notice /
 * CLI mirror hint / font sync action button.
 */
function findFontHintCards(shadow: ShadowRoot): HTMLElement[] {
  const byAttr = Array.from(
    shadow.querySelectorAll<HTMLElement>(
      '[data-apogee-font-sync-card], [data-font-sync-card], .ap-font-sync-card'
    )
  );
  if (byAttr.length > 0) return byAttr;

  // Fallback structural discovery: any card/callout containing sync button or CLI mirror hint
  // or explicit missing-font copy.
  const candidates = Array.from(shadow.querySelectorAll<HTMLElement>('div, section, aside'));
  return candidates.filter((el) => {
    if (el.closest('.ap-tabs') || el.getAttribute('role') === 'tablist') return false;
    const text = el.textContent ?? '';
    const hasFontSyncCue =
      text.includes('apogee-daemon fonts sync') ||
      /\bmissing\b.*\bfont/i.test(text) ||
      /\bfont.*\bmissing\b/i.test(text) ||
      /download.*\bfont/i.test(text);
    if (!hasFontSyncCue) return false;
    // Keep only leaf-most card containers (not the whole rail/panel wrapper)
    return !el.querySelector('.ap-rail-inner') && !el.querySelector('[role="tablist"]');
  });
}

function findSyncActionButton(card: HTMLElement): HTMLButtonElement | null {
  const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>('button'));
  return (
    buttons.find((b) =>
      /download|retry|sync|install|downloading|verifying|extracting|下载|重试|同步|校验|解压/i.test(
        b.textContent ?? ''
      )
    ) ??
    buttons[0] ??
    null
  );
}

describe('Console — conditional missing-font hint card', () => {
  let harness: ConsoleHarness | null = null;

  beforeEach(() => {
    clearSoftGlassModuleCaches();
  });

  afterEach(() => {
    harness?.dispose();
    harness = null;
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('STRICT SILENT-WHEN-PRESENT: renders ZERO missing-font hint card DOM nodes when all fonts are system/local-dir/not-needed, empty, or undefined', async () => {
    const cases: Array<RecommendedFontStatus[] | undefined> = [
      undefined,
      [],
      [
        { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'system', downloadMb: 17 },
        { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'local-dir', downloadMb: 12 },
      ],
      [
        { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'not-needed', downloadMb: 17 },
        { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'system', downloadMb: 12 },
      ],
    ];

    for (const recommendedFonts of cases) {
      harness = await mountConsoleHarness(recommendedFonts);
      await harness.openDrawer();

      // Check every tab to prove strict invisibility everywhere in the Console.
      const tabCount = harness.shadow.querySelectorAll('[role="tab"]').length;
      for (let i = 0; i < Math.max(1, tabCount); i += 1) {
        await harness.selectTabByIndex(i);
        expect(findFontHintCards(harness.shadow)).toHaveLength(0);
        expect(harness.shadow.textContent ?? '').not.toContain('apogee-daemon fonts sync');
      }

      harness.dispose();
      harness = null;
    }
  });

  it('MISSING STATE: renders a flat-on-glass (zero nested glass hosts) card listing missing fonts & sizes with an enabled Download button calling ctx.syncFonts()', async () => {
    harness = await mountConsoleHarness([
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'system', downloadMb: 12 },
    ]);
    await harness.openDrawer();

    // Locate the tab containing the missing-font hint card (default Appearance tab, or scan tabs).
    let cards = findFontHintCards(harness.shadow);
    if (cards.length === 0) {
      const tabCount = harness.shadow.querySelectorAll('[role="tab"]').length;
      for (let i = 0; i < tabCount && cards.length === 0; i += 1) {
        await harness.selectTabByIndex(i);
        cards = findFontHintCards(harness.shadow);
      }
    }

    expect(cards.length).toBeGreaterThan(0);
    const card = cards[0];

    // Strict Non-Nesting Invariant: card and its descendants MUST NOT host nested Soft Glass.
    expect(card.hasAttribute('data-apogee-glass-host')).toBe(false);
    expect(card.hasAttribute('data-apogee-gpu-glass-host')).toBe(false);
    expect(card.querySelector('[data-apogee-glass-host]')).toBeNull();
    expect(card.querySelector('[data-apogee-gpu-glass-host]')).toBeNull();
    expect(card.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();

    // Lists missing font family & download size, and does not misreport already-installed font as missing.
    const text = card.textContent ?? '';
    expect(text).toContain('Noto Sans SC');
    expect(text).toMatch(/17\s*MB/i);
    expect(text).not.toContain('Maple Mono NF CN');

    const btn = findSyncActionButton(card);
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(false);

    btn!.click();
    await flushUi();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(1);
    expect(harness.syncFontsSpy).toHaveBeenCalledWith(undefined);
  });

  it('IN-FLIGHT PROGRESS: disables action button to prevent double-clicks and displays progress/phase during downloading, verifying, and extracting', async () => {
    const missingFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'missing', downloadMb: 12 },
    ];
    harness = await mountConsoleHarness(missingFonts);
    await harness.openDrawer();

    let cards = findFontHintCards(harness.shadow);
    if (cards.length === 0) {
      const tabCount = harness.shadow.querySelectorAll('[role="tab"]').length;
      for (let i = 0; i < tabCount && cards.length === 0; i += 1) {
        await harness.selectTabByIndex(i);
        cards = findFontHintCards(harness.shadow);
      }
    }
    expect(cards.length).toBeGreaterThan(0);

    // 1. Downloading phase (50%)
    harness.emitFontSyncStatus({
      phase: 'downloading',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 8_500_000,
      bytesTotal: 17_000_000,
      fonts: missingFonts,
    });
    await flushUi();

    let card = findFontHintCards(harness.shadow)[0];
    expect(card).toBeDefined();
    let btn = findSyncActionButton(card);
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(true);
    btn!.click();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(0);
    expect(card.textContent ?? '').toMatch(/50%|downloading|下载/i);

    // 2. Verifying phase
    harness.emitFontSyncStatus({
      phase: 'verifying',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 17_000_000,
      bytesTotal: 17_000_000,
      fonts: missingFonts,
    });
    await flushUi();

    card = findFontHintCards(harness.shadow)[0];
    expect(card).toBeDefined();
    btn = findSyncActionButton(card);
    expect(btn!.disabled).toBe(true);
    btn!.click();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(0);
    expect(card.textContent ?? '').toMatch(/verif|sha-?256|校验/i);

    // 3. Extracting phase
    harness.emitFontSyncStatus({
      phase: 'extracting',
      activeFontId: 'maple-mono',
      bytesDownloaded: 12_000_000,
      bytesTotal: 12_000_000,
      fonts: missingFonts,
    });
    await flushUi();

    card = findFontHintCards(harness.shadow)[0];
    expect(card).toBeDefined();
    btn = findSyncActionButton(card);
    expect(btn!.disabled).toBe(true);
    btn!.click();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(0);
    expect(card.textContent ?? '').toMatch(/extract|unpack|install|解压|安装/i);
  });

  it('FAILED STATE & AUTO-DISMISS ON COMPLETION: displays error + CLI mirror hint + Retry button, then vanishes completely (0 DOM nodes) on completed sync', async () => {
    const missingFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'missing', downloadMb: 12 },
    ];
    harness = await mountConsoleHarness(missingFonts);
    await harness.openDrawer();

    let cards = findFontHintCards(harness.shadow);
    if (cards.length === 0) {
      const tabCount = harness.shadow.querySelectorAll('[role="tab"]').length;
      for (let i = 0; i < tabCount && cards.length === 0; i += 1) {
        await harness.selectTabByIndex(i);
        cards = findFontHintCards(harness.shadow);
      }
    }
    expect(cards.length).toBeGreaterThan(0);

    // Transition to failed state
    const errorMessage = 'TLS handshake timed out against upstream release host';
    harness.emitFontSyncStatus({
      phase: 'failed',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 0,
      bytesTotal: 17_000_000,
      error: errorMessage,
      fonts: missingFonts,
    });
    await flushUi();

    const failedCard = findFontHintCards(harness.shadow)[0];
    expect(failedCard).toBeDefined();
    const failedText = failedCard.textContent ?? '';
    expect(failedText).toContain(errorMessage);
    expect(failedText).toContain('apogee-daemon fonts sync --mirror');

    const retryBtn = findSyncActionButton(failedCard);
    expect(retryBtn).not.toBeNull();
    expect(retryBtn!.disabled).toBe(false);
    expect(retryBtn!.textContent ?? '').toMatch(/retry|重试/i);

    retryBtn!.click();
    await flushUi();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(1);

    // Transition to completed with all fonts installed -> card MUST vanish completely (0 DOM nodes).
    harness.emitFontSyncStatus({
      phase: 'completed',
      bytesDownloaded: 29_000_000,
      bytesTotal: 29_000_000,
      fonts: [
        { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'local-dir', downloadMb: 17 },
        { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'local-dir', downloadMb: 12 },
      ],
    });
    await flushUi(6);

    expect(findFontHintCards(harness.shadow)).toHaveLength(0);
    expect(harness.shadow.textContent ?? '').not.toContain('apogee-daemon fonts sync --mirror');
    expect(harness.shadow.textContent ?? '').not.toContain(errorMessage);

    // Clean teardown leaves zero console host nodes and ignores subsequent status broadcasts.
    harness.dispose();
    expect(document.getElementById('apogee-console-host')).toBeNull();
    expect(() =>
      harness!.emitFontSyncStatus({
        phase: 'failed',
        bytesDownloaded: 0,
        bytesTotal: 0,
        error: 'post-teardown',
        fonts: missingFonts,
      })
    ).not.toThrow();
    harness = null;
  });

  it('starts disabled if Console mounts mid-flight during downloading, and stays silent when capabilities is null', async () => {
    // 1. Capabilities === null -> strictly silent (0 hint cards)
    harness = await mountConsoleHarness(undefined, null);
    harness.setCapabilities(null);
    await harness.openDrawer();
    await flushUi();
    expect(findFontHintCards(harness.shadow)).toHaveLength(0);
    harness.dispose();
    harness = null;

    // 2. Mount with pre-existing in-flight downloading state -> button immediately disabled
    const missingFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
    ];
    harness = await mountConsoleHarness(missingFonts, {
      phase: 'downloading',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 1_700_000,
      bytesTotal: 17_000_000,
      fonts: missingFonts,
    });
    await harness.openDrawer();

    let cards = findFontHintCards(harness.shadow);
    if (cards.length === 0) {
      const tabCount = harness.shadow.querySelectorAll('[role="tab"]').length;
      for (let i = 0; i < tabCount && cards.length === 0; i += 1) {
        await harness.selectTabByIndex(i);
        cards = findFontHintCards(harness.shadow);
      }
    }
    expect(cards.length).toBeGreaterThan(0);
    const btn = findSyncActionButton(cards[0]);
    expect(btn).not.toBeNull();
    expect(btn!.disabled).toBe(true);
    btn!.click();
    expect(harness.syncFontsSpy).toHaveBeenCalledTimes(0);
  });
});
