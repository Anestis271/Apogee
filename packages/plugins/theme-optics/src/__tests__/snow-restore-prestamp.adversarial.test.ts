import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApogeeConfig, DaemonCapabilities, WallpaperStatus } from '@apogee/protocol';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  RpcClient,
  type PluginContext,
} from '@apogee/kernel';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

function makeActiveStageConfig(
  source: ApogeeConfig['wallpaper']['source'] = { kind: 'aurora-ripple' }
): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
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
      source,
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
      locale: 'auto',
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

const DEFAULT_CAPABILITIES: DaemonCapabilities = {
  platform: 'windows',
  wallpaperWorkerAvailable: true,
  weWorkshopSupported: false,
  weLiveCaptureSupported: false,
  pureRustDiff: true,
  subpanelAttachSupported: true,
};

const DEFAULT_WALLPAPER: WallpaperStatus = {
  workerRunning: false,
  paused: true,
  activeFps: 0,
  mediaUrl: null,
  backend: 'off',
  lastError: null,
};

interface ManualRafHarness {
  pendingCount(): number;
  executedCount(): number;
  resetExecutedCount(): void;
  flushAll(): void;
  restore(): void;
}

function installManualRaf(): ManualRafHarness {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCancel = window.cancelAnimationFrame;

  let nextId = 1;
  let executed = 0;
  const queue = new Map<number, FrameRequestCallback>();

  const raf = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cancel = (id: number): void => {
    queue.delete(id);
  };

  globalThis.requestAnimationFrame = raf;
  globalThis.cancelAnimationFrame = cancel;
  window.requestAnimationFrame = raf;
  window.cancelAnimationFrame = cancel;

  return {
    pendingCount: () => queue.size,
    executedCount: () => executed,
    resetExecutedCount: () => {
      executed = 0;
    },
    flushAll: () => {
      let guard = 0;
      while (queue.size > 0 && guard < 16) {
        guard += 1;
        const entries = Array.from(queue.entries());
        queue.clear();
        for (const [, cb] of entries) {
          executed += 1;
          cb(performance.now());
        }
      }
    },
    restore: () => {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCancel;
    },
  };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function createHolidayNodes(): {
  snow: HTMLDivElement;
  dismiss: HTMLButtonElement;
  frost: HTMLDivElement;
} {
  const snow = document.createElement('div');
  snow.setAttribute('data-testid', 'holiday-snow-overlay');
  const dismiss = document.createElement('button');
  dismiss.setAttribute('data-testid', 'holiday-frost-dismiss-button');
  const frost = document.createElement('div');
  frost.setAttribute('data-testid', 'holiday-frost-overlay');
  return { snow, dismiss, frost };
}

describe('theme-optics — synchronous pre-first-paint holiday snow/frost stamping during aux split restore', () => {
  let host: HostAdapter;
  let domHub: DomEventHub;
  let fontLoader: LocalFontLoader;
  let perf: PerfGovernor;
  let lifecycle: HostLifecycleStream;
  let rpc: RpcClient;
  let ac: AbortController;
  let rafHarness: ManualRafHarness;
  let currentConfig: ApogeeConfig;
  let ctx: PluginContext;

  let auxSplit: HTMLDivElement;
  let mainPane: HTMLDivElement;
  let composer: HTMLDivElement;

  beforeEach(async () => {
    vi.useFakeTimers();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.className = 'dark';

    // Build Antigravity shell with aux-pane-split + main pane + .surface-composer
    const root = document.createElement('div');
    root.id = 'root';
    const shell = document.createElement('div');
    shell.className = 'agy-shell';

    auxSplit = document.createElement('div');
    auxSplit.setAttribute('data-testid', 'aux-pane-split');
    auxSplit.setAttribute('data-split-three-layer-slide', 'true');

    mainPane = document.createElement('div');
    mainPane.setAttribute('data-split-sized', 'true');
    mainPane.setAttribute('data-split-fill-edge', 'left');

    composer = document.createElement('div');
    composer.className = 'surface-composer';
    const composerCard = document.createElement('div');
    composerCard.className = 'surface-composer-card';
    composer.appendChild(composerCard);

    mainPane.appendChild(composer);
    auxSplit.appendChild(mainPane);
    shell.appendChild(auxSplit);
    root.appendChild(shell);
    document.body.appendChild(root);

    rafHarness = installManualRaf();

    host = new HostAdapter(document);
    domHub = new DomEventHub();
    lifecycle = new HostLifecycleStream(host, domHub, document);
    fontLoader = new LocalFontLoader({
      origin: 'http://127.0.0.1:41234',
      token: 'tok',
    });
    perf = new PerfGovernor(host);
    rpc = new RpcClient({
      origin: 'http://127.0.0.1:41234',
      token: 'tok',
      epoch: 1,
    });
    currentConfig = makeActiveStageConfig({ kind: 'aurora-ripple' });

    ctx = {
      host,
      domHub,
      lifecycle,
      fontLoader,
      perf,
      rpc,
      surfaceRole: 'primary',
      getConfig: () => currentConfig,
      patchConfig: () => {},
      getCapabilities: () => DEFAULT_CAPABILITIES,
      getWallpaperStatus: () => DEFAULT_WALLPAPER,
      getAdaptivePalette: () => null,
      getTelemetry: () => null,
      getActivePlugins: () => ['theme-optics'],
      getDiagnostics: () => host.inspectDiagnostics('primary'),
      onStateChange: () => {},
    };

    ac = new AbortController();
    await themeOpticsPlugin.mount(ctx, ac.signal);
    themeOpticsPlugin.onConfig?.(currentConfig);

    // Let initial mount sync settle completely.
    rafHarness.flushAll();
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();
    rafHarness.flushAll();
  });

  afterEach(() => {
    ac.abort();
    lifecycle.dispose();
    perf.dispose();
    domHub.dispose();
    fontLoader.dispose();
    rpc.dispose();
    rafHarness.restore();
    vi.useRealTimers();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('stamps snow, snow-dismiss, and frost attributes synchronously in the mutation microtask during data-split-transition="restoring" BEFORE any rAF or settle timer', async () => {
    // Enter aux-pane-split restoring transition (which defers full schedulePrimarySync()).
    auxSplit.setAttribute('data-split-transition', 'restoring');
    expect(host.isAuxSplitTransitioning()).toBe(true);

    // Drain any transition-attribute mutation microtasks first, then freeze rAF/timers completely.
    await flushMicrotasks();
    rafHarness.resetExecutedCount();

    // Case 1: Remount direct holiday overlay children inside .surface-composer during restore.
    const direct = createHolidayNodes();
    composer.append(direct.snow, direct.dismiss, direct.frost);

    // Wait ONLY for the MutationObserver microtask — zero rAF callbacks and zero timers executed!
    await flushMicrotasks();
    expect(rafHarness.executedCount()).toBe(0);

    expect(direct.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(direct.dismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    expect(direct.frost.getAttribute('data-apogee-composer-frost')).toBe('1');

    // Case 2: Remount a brand-new .surface-composer subtree containing nested holiday overlays
    // while still inside data-split-transition="restoring" (still 0 rAF / 0 timers).
    const replacementComposer = document.createElement('div');
    replacementComposer.className = 'surface-composer';
    const replacementCard = document.createElement('div');
    replacementCard.className = 'surface-composer-card';
    const nested = createHolidayNodes();
    const innerLayer = document.createElement('div');
    innerLayer.append(nested.snow, nested.dismiss, nested.frost);
    replacementComposer.append(replacementCard, innerLayer);

    mainPane.replaceChild(replacementComposer, composer);
    composer = replacementComposer;

    await flushMicrotasks();
    expect(rafHarness.executedCount()).toBe(0);

    expect(nested.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(nested.dismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    expect(nested.frost.getAttribute('data-apogee-composer-frost')).toBe('1');

    // Case 3 (Adversarial exclusions during restore): floating composer, active browser hole,
    // and Apogee-owned subtrees MUST NOT be stamped in the fast path.
    const floatingWrap = document.createElement('div');
    floatingWrap.setAttribute('data-testid', 'aux-pane-floating-composer');
    const floatingNodes = createHolidayNodes();
    floatingWrap.append(floatingNodes.snow, floatingNodes.dismiss, floatingNodes.frost);

    const holeWrap = document.createElement('div');
    holeWrap.setAttribute('data-browser-hole', 'true');
    const holeNodes = createHolidayNodes();
    holeWrap.append(holeNodes.snow, holeNodes.dismiss, holeNodes.frost);

    const ownedWrap = document.createElement('div');
    ownedWrap.setAttribute('data-apogee-owned', '1');
    const ownedNodes = createHolidayNodes();
    ownedWrap.append(ownedNodes.snow, ownedNodes.dismiss, ownedNodes.frost);

    mainPane.append(floatingWrap, holeWrap, ownedWrap);

    await flushMicrotasks();
    expect(rafHarness.executedCount()).toBe(0);

    for (const el of [
      floatingNodes.snow,
      floatingNodes.dismiss,
      floatingNodes.frost,
      holeNodes.snow,
      holeNodes.dismiss,
      holeNodes.frost,
      ownedNodes.snow,
      ownedNodes.dismiss,
      ownedNodes.frost,
    ]) {
      expect(el.hasAttribute('data-apogee-composer-snow')).toBe(false);
      expect(el.hasAttribute('data-apogee-composer-snow-dismiss')).toBe(false);
      expect(el.hasAttribute('data-apogee-composer-frost')).toBe(false);
    }
  });

  it('reconciles cleanly after restore settles and leaves zero stale attributes on stage disable and plugin teardown', async () => {
    auxSplit.setAttribute('data-split-transition', 'restoring');
    await flushMicrotasks();
    rafHarness.resetExecutedCount();

    const first = createHolidayNodes();
    composer.append(first.snow, first.dismiss, first.frost);
    await flushMicrotasks();
    expect(rafHarness.executedCount()).toBe(0);
    expect(first.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(first.dismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    expect(first.frost.getAttribute('data-apogee-composer-frost')).toBe('1');

    // Move previously stamped nodes into an unrelated non-composer container before settle
    // (simulating stale pre-stamped elements that should be reconciled away once full sync runs).
    const outsideContainer = document.createElement('div');
    outsideContainer.append(first.snow, first.dismiss, first.frost);
    mainPane.appendChild(outsideContainer);

    // Mount fresh active overlays in the real composer (frost inside .surface-composer-card
    // or directly inside .surface-composer — verify what collectComposerParts() sees).
    const second = createHolidayNodes();
    const cardEl = composer.querySelector('.surface-composer-card') as HTMLElement;
    composer.append(second.snow, second.dismiss);
    cardEl.appendChild(second.frost);
    await flushMicrotasks();

    // End the restoring transition and run post-settle reconciliation (rAFs + timers).
    auxSplit.removeAttribute('data-split-transition');
    expect(host.isAuxSplitTransitioning()).toBe(false);
    await flushMicrotasks();
    rafHarness.flushAll();
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();
    rafHarness.flushAll();

    // Active composer overlays stay stamped; moved/stale nodes are cleanly unstamped.
    expect(second.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(second.dismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    expect(second.frost.getAttribute('data-apogee-composer-frost')).toBe('1');

    expect(first.snow.hasAttribute('data-apogee-composer-snow')).toBe(false);
    expect(first.dismiss.hasAttribute('data-apogee-composer-snow-dismiss')).toBe(false);
    expect(first.frost.hasAttribute('data-apogee-composer-frost')).toBe(false);

    // Switching stage to 'none' must remove all composer snow/frost attributes cleanly.
    currentConfig = makeActiveStageConfig({ kind: 'none' });
    themeOpticsPlugin.onConfig?.(currentConfig);
    rafHarness.flushAll();
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();

    expect(document.querySelectorAll('[data-apogee-composer-snow]').length).toBe(0);
    expect(document.querySelectorAll('[data-apogee-composer-snow-dismiss]').length).toBe(0);
    expect(document.querySelectorAll('[data-apogee-composer-frost]').length).toBe(0);

    // Re-enable stage, verify re-stamping, then verify plugin teardown leaves zero residue
    // and ignores subsequent DOM mutations.
    currentConfig = makeActiveStageConfig({ kind: 'aurora-ripple' });
    themeOpticsPlugin.onConfig?.(currentConfig);
    rafHarness.flushAll();
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();

    expect(second.snow.getAttribute('data-apogee-composer-snow')).toBe('1');
    expect(second.dismiss.getAttribute('data-apogee-composer-snow-dismiss')).toBe('1');
    expect(second.frost.getAttribute('data-apogee-composer-frost')).toBe('1');

    ac.abort();

    expect(document.querySelectorAll('[data-apogee-composer-snow]').length).toBe(0);
    expect(document.querySelectorAll('[data-apogee-composer-snow-dismiss]').length).toBe(0);
    expect(document.querySelectorAll('[data-apogee-composer-frost]').length).toBe(0);

    // Post-teardown insertion must NOT trigger any fast-path stamping.
    const postTeardown = createHolidayNodes();
    composer.append(postTeardown.snow, postTeardown.dismiss, postTeardown.frost);
    await flushMicrotasks();
    expect(postTeardown.snow.hasAttribute('data-apogee-composer-snow')).toBe(false);
    expect(postTeardown.dismiss.hasAttribute('data-apogee-composer-snow-dismiss')).toBe(false);
    expect(postTeardown.frost.hasAttribute('data-apogee-composer-frost')).toBe(false);
  });

  it('does NOT pre-stamp holiday overlays during restoring when stage source is "none"', async () => {
    currentConfig = makeActiveStageConfig({ kind: 'none' });
    themeOpticsPlugin.onConfig?.(currentConfig);
    rafHarness.flushAll();
    vi.advanceTimersByTime(1000);
    await flushMicrotasks();

    auxSplit.setAttribute('data-split-transition', 'restoring');
    await flushMicrotasks();
    rafHarness.resetExecutedCount();

    const nodes = createHolidayNodes();
    composer.append(nodes.snow, nodes.dismiss, nodes.frost);
    await flushMicrotasks();

    expect(nodes.snow.hasAttribute('data-apogee-composer-snow')).toBe(false);
    expect(nodes.dismiss.hasAttribute('data-apogee-composer-snow-dismiss')).toBe(false);
    expect(nodes.frost.hasAttribute('data-apogee-composer-frost')).toBe(false);
  });
});
