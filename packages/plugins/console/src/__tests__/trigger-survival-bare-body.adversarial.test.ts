import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import consolePlugin from '../index';

function makeConfig(): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
    typography: { preferVfCjk: true, useLocalFonts: false, monoFamily: 'Maple Mono' },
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
    mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
    i18n: { enabled: false, locale: 'en', localizeSwarm: false },
    telemetry: { enabled: false, showHomeDashboard: false, showQuotaBar: false },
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

function makeToolbar(id: string): HTMLDivElement {
  const toolbar = document.createElement('div');
  toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
  toolbar.setAttribute('data-toolbar-id', id);
  const moreBtn = document.createElement('button');
  moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
  toolbar.appendChild(moreBtn);
  return toolbar;
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

describe('Console Embedded Trigger Survival Under Bare document.body Adversarial Suite', () => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  let rafQueue: FrameRequestCallback[] = [];

  const flushRaf = (rounds = 8) => {
    for (let i = 0; i < rounds && rafQueue.length > 0; i += 1) {
      const batch = rafQueue.splice(0);
      for (const fn of batch) fn(16);
    }
  };

  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    rafQueue = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function createHarness() {
    const host = new HostAdapter(document);
    const domHub = new DomEventHub();
    const lifecycle = new HostLifecycleStream(host, domHub, document);
    const perf = new PerfGovernor(host, { pollStreaming: false });
    const fontLoader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'tok' },
      { doc: document, fetch: vi.fn() as unknown as typeof fetch }
    );
    const cfg = makeConfig();
    const wp: WallpaperStatus = {
      workerRunning: false,
      paused: true,
      activeFps: 0,
      mediaUrl: null,
      backend: 'off',
      lastError: null,
    };
    const ctx: PluginContext = {
      host,
      domHub,
      lifecycle,
      fontLoader,
      perf,
      rpc: {} as RpcClient,
      surfaceRole: 'primary',
      locale: HOST_LOCALE_API,
      getConfig: () => cfg,
      patchConfig: vi.fn(),
      getCapabilities: () => null,
      getWallpaperStatus: () => wp,
      getAdaptivePalette: () => null,
      getTelemetry: () => null,
      getActivePlugins: () => ['console'],
      getDiagnostics: () => host.inspectDiagnostics('primary'),
      onStateChange: () => {},
    };
    return {
      ctx,
      dispose: () => {
        lifecycle.dispose();
        domHub.dispose();
        perf.dispose();
        fontLoader.dispose();
      },
    };
  }

  it('survives delayed toolbar mount, full toolbar node replacement, trigger eviction, trailing sibling insertion, and toolbar removal under bare document.body with zero teardown residue', async () => {
    const h = createHarness();
    const ac = new AbortController();
    try {
      // 1. Mount onto completely bare document.body (no #root, no .agy-shell, no toolbar) -> fallback trigger active
      consolePlugin.mount(h.ctx, ac.signal);
      flushRaf();
      expect(document.querySelector('[data-apogee-trigger="1"]')).toBeNull();
      const shadowHost = document.getElementById('apogee-console-host')!;
      expect(shadowHost).not.toBeNull();

      // 2. Host mounts toolbar directly under bare document.body -> embedded trigger auto-mounts rightmost!
      const tb1 = makeToolbar('tb1');
      document.body.appendChild(tb1);
      await flushMicrotasks();
      flushRaf();
      const trigger1 = tb1.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(trigger1).not.toBeNull();
      expect(tb1.lastElementChild).toBe(trigger1);

      // 3. Host appends a new button AFTER embedded trigger -> trigger re-asserts rightmost position!
      const newNativeBtn = document.createElement('button');
      newNativeBtn.textContent = 'Overview';
      tb1.appendChild(newNativeBtn);
      await flushMicrotasks();
      flushRaf();
      expect(tb1.lastElementChild).toBe(trigger1);

      // 4. React reconciler removes ONLY embedded trigger from tb1 -> trigger immediately re-attaches!
      trigger1!.remove();
      await flushMicrotasks();
      flushRaf();
      expect(tb1.querySelector('[data-apogee-trigger="1"]')).not.toBeNull();

      // 5. Host replaces tb1 itself with brand-new tb2 directly under bare document.body!
      const tb2 = makeToolbar('tb2');
      tb1.replaceWith(tb2);
      await flushMicrotasks();
      flushRaf();
      const trigger2 = tb2.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(trigger2).not.toBeNull();
      expect(tb2.lastElementChild).toBe(trigger2);

      // 6. Toolbar removed completely -> embedded trigger detaches cleanly without throwing
      tb2.remove();
      await flushMicrotasks();
      flushRaf();
      expect(document.querySelector('[data-apogee-trigger="1"]')).toBeNull();

      // 7. Abort teardown leaves strict zero owned DOM/style residue
      ac.abort();
      expect(document.getElementById('apogee-console-host')).toBeNull();
      expect(document.getElementById('apogee-console-trigger-css')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      ac.abort();
      h.dispose();
    }
  });

  it('leaves strict zero residue when mounted with a pre-aborted AbortSignal', () => {
    const h = createHarness();
    const ac = new AbortController();
    ac.abort();
    try {
      consolePlugin.mount(h.ctx, ac.signal);
      flushRaf();
      expect(document.getElementById('apogee-console-host')).toBeNull();
      expect(document.getElementById('apogee-console-trigger-css')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    } finally {
      h.dispose();
    }
  });
});
