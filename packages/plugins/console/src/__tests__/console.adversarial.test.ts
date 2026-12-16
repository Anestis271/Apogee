import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import consolePlugin from '../index';

const TRIGGER_STYLE_ID = 'apogee-console-trigger-css';
const CONSOLE_HOST_ID = 'apogee-console-host';

function makeDefaultConfig(): ApogeeConfig {
  return {
    schemaVersion: 2,
    theme: {
      palette: 'zenith-dark',
      followHostScheme: false,
      motion: 'precision',
      horizonAura: true,
      smoothCaret: true,
      streamingInkFade: true,
      canvasScrimOpacity: 0.84,
    },
    material: {
      wellOpacity: 0.86,
      wellBlurPx: 8,
      shellOpacity: 0.78,
      shellBlurPx: 20,
      surfaceOpacity: 0.72,
      surfaceBlurPx: 12,
      blurStrategy: 'gpu-downsampled-blur',
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      enabled: false,
      source: { kind: 'none' },
      sidebarGlass: 'prebaked',
      opacity: 1,
      blurPx: 16,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: false,
      locale: 'zh-CN',
      localizeSwarm: true,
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

function createHarness(config = makeDefaultConfig()) {
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig: vi.fn(),
    getCapabilities: () => null,
    getWallpaperStatus: () => ({
      workerRunning: false,
      paused: true,
      activeFps: 0,
      mediaUrl: null,
      preblurUrl: null,
      backend: 'off',
      lastError: null,
    }),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    host,
    domHub,
    dispose() {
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

async function flushMutationsAndRaf(raf: ReturnType<typeof installManualRaf>) {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  raf.flushAll();
}

describe('M1 Adversarial: Console native-embedded titlebar A trigger & Shadow DOM rail', () => {
  const controllers: AbortController[] = [];
  const harnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: ReturnType<typeof installManualRaf> | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of controllers.splice(0)) ac.abort();
    for (const h of harnesses.splice(0)) h.dispose();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  it('mounts native-embedded A trigger at rightmost titlebar position (⋮ [≡] A and ⋮ A) with owned & no-drag invariants and toggles Shadow DOM .ap-rail', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';

    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');

    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    moreBtn.textContent = '⋮';

    const overviewBtn = document.createElement('button');
    overviewBtn.setAttribute('data-testid', 'toggle-overview');
    overviewBtn.textContent = '≡';

    toolbar.append(moreBtn, overviewBtn);
    sheet.appendChild(toolbar);
    document.body.appendChild(sheet);

    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    // Verify trigger style enforces no-drag and data-apogee-owned="1"
    const triggerStyle = document.getElementById(TRIGGER_STYLE_ID) as HTMLStyleElement | null;
    expect(triggerStyle).not.toBeNull();
    expect(triggerStyle!.getAttribute('data-apogee-owned')).toBe('1');
    expect(triggerStyle!.textContent).toMatch(/-webkit-app-region:\s*no-drag/i);
    expect(triggerStyle!.textContent).toMatch(/\bapp-region:\s*no-drag/i);

    // Mounted rightmost inside toolbar: ⋮ [≡] A
    const btn = toolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
    expect(btn).not.toBeNull();
    expect(btn!.getAttribute('data-apogee-owned')).toBe('1');
    expect(btn!.textContent).toBe('A');
    expect(btn!.getAttribute('aria-expanded')).toBe('false');
    expect(Array.from(toolbar.children)).toEqual([moreBtn, overviewBtn, btn]);

    // Click A -> opens Shadow DOM .ap-rail
    const consoleHost = document.getElementById(CONSOLE_HOST_ID);
    expect(consoleHost).not.toBeNull();
    expect(consoleHost!.getAttribute('data-apogee-owned')).toBe('1');
    expect(consoleHost!.shadowRoot).not.toBeNull();
    expect(consoleHost!.shadowRoot!.querySelector('.ap-rail')).toBeNull();

    btn!.click();
    expect(btn!.getAttribute('aria-expanded')).toBe('true');
    expect(consoleHost!.shadowRoot!.querySelector('.ap-rail')).not.toBeNull();

    // Click A again -> closes Shadow DOM .ap-rail
    btn!.click();
    expect(btn!.getAttribute('aria-expanded')).toBe('false');
    expect(consoleHost!.shadowRoot!.querySelector('.ap-rail')).toBeNull();

    // Remove Overview button (New Conversation layout) -> ⋮ A remains rightmost
    overviewBtn.remove();
    expect(Array.from(toolbar.children)).toEqual([moreBtn, btn]);
  });

  it('re-attaches A trigger when titlebar container is remounted inside title-menu-bar alongside sidebar (outside .agy-sheet) and leaves zero residue on abort', async () => {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');

    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');

    const titleBar = document.createElement('header');
    titleBar.setAttribute('data-testid', 'title-menu-bar');

    const toolbar1 = document.createElement('div');
    toolbar1.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const more1 = document.createElement('button');
    more1.setAttribute('data-testid', 'titlebar-more-actions');
    more1.textContent = '⋮';
    toolbar1.appendChild(more1);
    titleBar.appendChild(toolbar1);

    shell.append(sidebar, titleBar);
    document.body.appendChild(shell);

    const h = createHarness();
    harnesses.push(h);
    const ac = new AbortController();
    controllers.push(ac);

    consolePlugin.mount(h.ctx, ac.signal);
    raf!.flushAll();

    const initialBtn = toolbar1.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
    expect(initialBtn).not.toBeNull();

    // Host remounts the titlebar action container (e.g. route transition to New Conversation)
    toolbar1.remove();
    const toolbar2 = document.createElement('div');
    toolbar2.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const more2 = document.createElement('button');
    more2.setAttribute('data-testid', 'titlebar-more-actions');
    more2.textContent = '⋮';
    const overview2 = document.createElement('button');
    overview2.textContent = '≡';
    toolbar2.append(more2, overview2);
    titleBar.appendChild(toolbar2);

    await flushMutationsAndRaf(raf!);

    const reattachedBtn = toolbar2.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
    expect(reattachedBtn).not.toBeNull();
    expect(Array.from(toolbar2.children)).toEqual([more2, overview2, reattachedBtn]);

    // Open rail before abort, then abort -> ZERO DOM/style residue anywhere
    reattachedBtn!.click();
    expect(document.getElementById(CONSOLE_HOST_ID)!.shadowRoot!.querySelector('.ap-rail')).not.toBeNull();

    ac.abort();
    raf!.flushAll();

    expect(document.getElementById(CONSOLE_HOST_ID)).toBeNull();
    expect(document.getElementById(TRIGGER_STYLE_ID)).toBeNull();
    expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-apogee-trigger="1"]')).toHaveLength(0);
    expect(Array.from(toolbar2.children)).toEqual([more2, overview2]);
  });
});
