import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ApogeeConfig,
  DaemonCapabilities,
  FontSyncState,
  RecommendedFontStatus,
  ServerMessage,
  WallpaperStatus,
} from '@apogee/protocol';
import {
  GatewayModuleLoader,
  HostAdapter,
  LocalFontLoader,
  RpcClient,
  bootApogee,
  type ApogeePlugin,
  type PluginContext,
} from '../index';

function makeChildListRecord(
  target: Node,
  addedNodes: readonly Node[],
  removedNodes: readonly Node[] = []
): MutationRecord {
  return {
    type: 'childList',
    target,
    addedNodes: addedNodes as unknown as NodeList,
    removedNodes: removedNodes as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: null,
    attributeNamespace: null,
    oldValue: null,
  };
}

function makeAttrRecord(target: Node, attributeName: string): MutationRecord {
  return {
    type: 'attributes',
    target,
    addedNodes: [] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName,
    attributeNamespace: null,
    oldValue: null,
  };
}

function createHolidayNodes(doc: Document): {
  snow: HTMLDivElement;
  dismiss: HTMLButtonElement;
  frost: HTMLDivElement;
} {
  const snow = doc.createElement('div');
  snow.setAttribute('data-testid', 'holiday-snow-overlay');
  const dismiss = doc.createElement('button');
  dismiss.setAttribute('data-testid', 'holiday-frost-dismiss-button');
  const frost = doc.createElement('div');
  frost.setAttribute('data-testid', 'holiday-frost-overlay');
  return { snow, dismiss, frost };
}

function makeConfig(): ApogeeConfig {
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

function makeCapabilities(recommendedFonts?: RecommendedFontStatus[]): DaemonCapabilities {
  return {
    platform: 'windows',
    wallpaperWorkerAvailable: true,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    recommendedFonts,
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

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  readonly sent: string[] = [];
  closed = false;

  private readonly listeners = new Map<string, Set<(evt: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, fn: (evt: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (evt: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    for (const fn of this.listeners.get('open') ?? []) fn({});
  }

  emitMessage(payload: ServerMessage | string): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const fn of this.listeners.get('message') ?? []) fn({ data });
  }

  emitRawMessage(data: unknown): void {
    for (const fn of this.listeners.get('message') ?? []) fn({ data });
  }

  emitClose(): void {
    this.readyState = FakeWebSocket.CLOSED;
    for (const fn of this.listeners.get('close') ?? []) fn({});
  }

  parsedSent(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

describe('HostAdapter.collectImmediateStageFastTargets — holiday snow/frost pre-first-paint targets', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.body.replaceChildren();
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('collects directly inserted snow, frost-dismiss, and frost overlay elements into their exact buckets', () => {
    const composer = document.createElement('div');
    composer.className = 'surface-composer';
    document.body.appendChild(composer);

    const { snow, dismiss, frost } = createHolidayNodes(document);
    composer.append(snow, dismiss, frost);

    const result = host.collectImmediateStageFastTargets([
      makeChildListRecord(composer, [snow, dismiss, frost]),
    ]);

    expect(result.composerSnows).toEqual([snow]);
    expect(result.composerSnowDismisses).toEqual([dismiss]);
    expect(result.composerFrosts).toEqual([frost]);
  });

  it('collects snow, frost-dismiss, and frost overlay elements nested deeply inside a newly inserted subtree', () => {
    const hostContainer = document.createElement('div');
    document.body.appendChild(hostContainer);

    const wrapper = document.createElement('div');
    const composer = document.createElement('div');
    composer.className = 'surface-composer';
    const deepLayer = document.createElement('section');
    const { snow, dismiss, frost } = createHolidayNodes(document);
    deepLayer.append(snow, dismiss, frost);
    composer.appendChild(deepLayer);
    wrapper.appendChild(composer);
    hostContainer.appendChild(wrapper);

    // Duplicate record referencing both the outer subtree and inner node should deduplicate cleanly.
    const result = host.collectImmediateStageFastTargets([
      makeChildListRecord(hostContainer, [wrapper]),
      makeChildListRecord(deepLayer, [snow, dismiss, frost]),
    ]);

    expect(result.composerSnows).toEqual([snow]);
    expect(result.composerSnowDismisses).toEqual([dismiss]);
    expect(result.composerFrosts).toEqual([frost]);
  });

  it('ignores non-element nodes, attribute records, and empty records without throwing', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const textNode = document.createTextNode('streaming token');
    const commentNode = document.createComment('react-marker');
    container.append(textNode, commentNode);

    const result = host.collectImmediateStageFastTargets([
      makeAttrRecord(container, 'class'),
      makeChildListRecord(container, [textNode, commentNode]),
      makeChildListRecord(container, []),
    ]);

    expect(result.composerSnows ?? []).toEqual([]);
    expect(result.composerSnowDismisses ?? []).toEqual([]);
    expect(result.composerFrosts ?? []).toEqual([]);
  });

  it('excludes snow/frost/dismiss nodes inside [data-apogee-owned="1"] (existing ancestor OR newly added owned subtree)', () => {
    // Case A: Existing Apogee-owned ancestor
    const ownedHost = document.createElement('div');
    ownedHost.setAttribute('data-apogee-owned', '1');
    document.body.appendChild(ownedHost);

    const directOwned = createHolidayNodes(document);
    ownedHost.append(directOwned.snow, directOwned.dismiss, directOwned.frost);

    // Case B: Newly inserted subtree tagged data-apogee-owned="1"
    const ownedSubtree = document.createElement('div');
    ownedSubtree.setAttribute('data-apogee-owned', '1');
    const nestedOwned = createHolidayNodes(document);
    ownedSubtree.append(nestedOwned.snow, nestedOwned.dismiss, nestedOwned.frost);
    document.body.appendChild(ownedSubtree);

    // Case C: Self-tagged data-apogee-owned="1"
    const selfOwned = createHolidayNodes(document);
    selfOwned.snow.setAttribute('data-apogee-owned', '1');
    selfOwned.dismiss.setAttribute('data-apogee-owned', '1');
    selfOwned.frost.setAttribute('data-apogee-owned', '1');
    document.body.append(selfOwned.snow, selfOwned.dismiss, selfOwned.frost);

    const result = host.collectImmediateStageFastTargets([
      makeChildListRecord(ownedHost, [directOwned.snow, directOwned.dismiss, directOwned.frost]),
      makeChildListRecord(document.body, [ownedSubtree]),
      makeChildListRecord(document.body, [selfOwned.snow, selfOwned.dismiss, selfOwned.frost]),
    ]);

    expect(result.composerSnows ?? []).toEqual([]);
    expect(result.composerSnowDismisses ?? []).toEqual([]);
    expect(result.composerFrosts ?? []).toEqual([]);
  });

  it('excludes snow/frost/dismiss nodes inside an active browser hole while preserving nodes inside inactive browser-hole="false"', () => {
    // Active browser hole with explicit "true"
    const activeHole = document.createElement('div');
    activeHole.setAttribute('data-browser-hole', 'true');
    const activeDirect = createHolidayNodes(document);
    const activeSubtree = document.createElement('div');
    const activeNested = createHolidayNodes(document);
    activeSubtree.append(activeNested.snow, activeNested.dismiss, activeNested.frost);
    activeHole.append(activeDirect.snow, activeDirect.dismiss, activeDirect.frost, activeSubtree);
    document.body.appendChild(activeHole);

    // Active browser hole with empty attribute value
    const bareHole = document.createElement('div');
    bareHole.setAttribute('data-browser-hole', '');
    const bareNodes = createHolidayNodes(document);
    bareHole.append(bareNodes.snow, bareNodes.dismiss, bareNodes.frost);
    document.body.appendChild(bareHole);

    // Inactive browser hole ("false") should NOT suppress legitimate composer overlays
    const inactiveHole = document.createElement('div');
    inactiveHole.setAttribute('data-browser-hole', 'false');
    const validComposer = document.createElement('div');
    validComposer.className = 'surface-composer';
    const validNodes = createHolidayNodes(document);
    validComposer.append(validNodes.snow, validNodes.dismiss, validNodes.frost);
    inactiveHole.appendChild(validComposer);
    document.body.appendChild(inactiveHole);

    expect(host.hasActiveBrowserHole()).toBe(true);

    const result = host.collectImmediateStageFastTargets([
      makeChildListRecord(activeHole, [
        activeDirect.snow,
        activeDirect.dismiss,
        activeDirect.frost,
        activeSubtree,
      ]),
      makeChildListRecord(bareHole, [bareNodes.snow, bareNodes.dismiss, bareNodes.frost]),
      makeChildListRecord(inactiveHole, [validComposer]),
    ]);

    expect(result.composerSnows).toEqual([validNodes.snow]);
    expect(result.composerSnowDismisses).toEqual([validNodes.dismiss]);
    expect(result.composerFrosts).toEqual([validNodes.frost]);
  });

  it('excludes snow/frost/dismiss nodes inside floating maximized-pane composer wrappers (direct & nested) while collecting main composer peers', () => {
    // Floating maximized-pane composer wrapper (data-testid="aux-pane-floating-composer")
    const floatingWrapper = document.createElement('div');
    floatingWrapper.setAttribute('data-testid', 'aux-pane-floating-composer');
    const floatingSubtree = document.createElement('div');
    floatingSubtree.className = 'surface-composer agy-floating-composer-expanded';
    const floatingDirect = createHolidayNodes(document);
    const floatingNested = createHolidayNodes(document);
    floatingSubtree.append(floatingNested.snow, floatingNested.dismiss, floatingNested.frost);
    floatingWrapper.append(
      floatingDirect.snow,
      floatingDirect.dismiss,
      floatingDirect.frost,
      floatingSubtree
    );
    document.body.appendChild(floatingWrapper);

    // Floating presence wrapper (.agy-floating-composer-presence) without explicit aux-pane-floating-composer
    const presenceWrapper = document.createElement('div');
    presenceWrapper.className = 'agy-floating-composer-presence';
    const pillSubtree = document.createElement('div');
    pillSubtree.className = 'surface-composer agy-floating-composer-pill';
    const pillCard = document.createElement('div');
    pillCard.className = 'surface-composer-card';
    const pillNodes = createHolidayNodes(document);
    pillSubtree.append(pillCard, pillNodes.snow, pillNodes.dismiss, pillNodes.frost);
    presenceWrapper.appendChild(pillSubtree);
    document.body.appendChild(presenceWrapper);

    // Legitimate non-floating main composer in the same mutation batch
    const mainComposer = document.createElement('div');
    mainComposer.className = 'surface-composer';
    const mainCard = document.createElement('div');
    mainCard.className = 'surface-composer-card';
    const mainNodes = createHolidayNodes(document);
    mainComposer.append(mainCard, mainNodes.snow, mainNodes.dismiss, mainNodes.frost);
    document.body.appendChild(mainComposer);

    // Verify public collectComposerParts() classification parity vs fast-target exclusions.
    const parts = host.collectComposerParts();
    const pillPart = parts.find((p) => p.outer === pillSubtree);
    expect(pillPart?.isFloatingPill).toBe(true);

    const floatingOnlyResult = host.collectImmediateStageFastTargets([
      makeChildListRecord(floatingWrapper, [
        floatingDirect.snow,
        floatingDirect.dismiss,
        floatingDirect.frost,
        floatingSubtree,
      ]),
      makeChildListRecord(document.body, [mainComposer]),
    ]);

    expect(floatingOnlyResult.composerSnows).toEqual([mainNodes.snow]);
    expect(floatingOnlyResult.composerSnowDismisses).toEqual([mainNodes.dismiss]);
    expect(floatingOnlyResult.composerFrosts).toEqual([mainNodes.frost]);

    // Parity invariant: since collectComposerParts() classifies `.agy-floating-composer-pill`
    // inside `.agy-floating-composer-presence` as `isFloatingPill: true`,
    // collectImmediateStageFastTargets() MUST also exclude its holiday overlays.
    const presenceResult = host.collectImmediateStageFastTargets([
      makeChildListRecord(presenceWrapper, [pillSubtree]),
      makeChildListRecord(document.body, [mainComposer]),
    ]);
    expect(presenceResult.composerSnows).toEqual([mainNodes.snow]);
    expect(presenceResult.composerSnowDismisses).toEqual([mainNodes.dismiss]);
    expect(presenceResult.composerFrosts).toEqual([mainNodes.frost]);
  });
});

describe('RpcClient — font_sync_status tracking, listeners, and syncFonts RPC', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
    vi.restoreAllMocks();
  });

  it('tracks font_sync_status state, delivers to listeners, honors manual unsubscribe and AbortSignal, and resets on dispose', () => {
    const rpc = new RpcClient({ origin: 'http://127.0.0.1:41234', token: 'tok', epoch: 1 });
    expect(rpc.getFontSyncState()).toBeNull();

    rpc.connect();
    const ws = FakeWebSocket.instances[0];
    expect(ws).toBeDefined();
    ws.emitOpen();

    const receivedA: FontSyncState[] = [];
    const receivedB: FontSyncState[] = [];
    const rawMsgs: ServerMessage[] = [];

    const unsubA = rpc.onFontSyncStatus((s) => receivedA.push(s));
    const ac = new AbortController();
    rpc.onFontSyncStatus((s) => receivedB.push(s), ac.signal);
    rpc.subscribe((m) => rawMsgs.push(m));

    const fontsDownloading: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'system', downloadMb: 12 },
    ];
    ws.emitMessage({
      type: 'font_sync_status',
      phase: 'downloading',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 4096,
      bytesTotal: 17_000_000,
      fonts: fontsDownloading,
    });

    expect(rpc.getFontSyncState()).toEqual({
      phase: 'downloading',
      activeFontId: 'noto-sans-sc',
      bytesDownloaded: 4096,
      bytesTotal: 17_000_000,
      fonts: fontsDownloading,
    });
    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect(rawMsgs).toHaveLength(1);
    expect(rawMsgs[0].type).toBe('font_sync_status');

    // Unsubscribe listener A manually; abort listener B via AbortSignal.
    unsubA();
    ac.abort();

    const fontsCompleted: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'local-dir', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'system', downloadMb: 12 },
    ];
    ws.emitMessage({
      type: 'font_sync_status',
      phase: 'completed',
      bytesDownloaded: 17_000_000,
      bytesTotal: 17_000_000,
      fonts: fontsCompleted,
    });

    expect(receivedA).toHaveLength(1);
    expect(receivedB).toHaveLength(1);
    expect(rpc.getFontSyncState()?.phase).toBe('completed');
    expect(rpc.getFontSyncState()?.fonts).toEqual(fontsCompleted);

    // Malformed & non-string payloads must not corrupt cached fontSyncState.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    ws.emitMessage('{not-valid-json');
    ws.emitRawMessage(new ArrayBuffer(8));
    expect(rpc.getFontSyncState()?.phase).toBe('completed');
    warnSpy.mockRestore();

    // Dispose clears state and prevents further callbacks.
    rpc.dispose();
    expect(rpc.getFontSyncState()).toBeNull();
  });

  it('sends { type: "sync_fonts" } without mirror, trims/omits whitespace mirror, queues pre-open calls, and ignores post-dispose calls', () => {
    const rpc = new RpcClient({ origin: 'http://127.0.0.1:41234', token: 'tok', epoch: 2 });
    rpc.connect();
    const ws = FakeWebSocket.instances[0];

    // Queued before socket opens
    rpc.syncFonts();
    rpc.syncFonts('   ');
    rpc.syncFonts('  https://mirror.example.org/fonts  ');
    expect(ws.sent).toHaveLength(0);

    ws.emitOpen();
    const messages = ws.parsedSent();
    expect(messages[0].type).toBe('hello');
    expect(messages.slice(1)).toEqual([
      { type: 'sync_fonts' },
      { type: 'sync_fonts' },
      { type: 'sync_fonts', mirror: 'https://mirror.example.org/fonts' },
    ]);

    // Live send while open
    rpc.syncFonts('https://cdn.local.test/mirror');
    expect(ws.parsedSent().at(-1)).toEqual({
      type: 'sync_fonts',
      mirror: 'https://cdn.local.test/mirror',
    });

    // Post-dispose send is a no-op
    const countBeforeDispose = ws.sent.length;
    rpc.dispose();
    rpc.syncFonts('https://should-not-send.test');
    expect(ws.sent).toHaveLength(countBeforeDispose);
  });
});

describe('Kernel bootApogee — capabilities.recommendedFonts sync & primary-only fontLoader hot-reload', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    (globalThis as Record<string, unknown>).WebSocket = FakeWebSocket;
    document.body.replaceChildren();
  });

  afterEach(() => {
    const teardown = (globalThis as Record<string, unknown>).__apogeeTeardown;
    if (typeof teardown === 'function') {
      (teardown as () => void)();
    }
    delete (globalThis as Record<string, unknown>).__apogeeTeardown;
    (globalThis as Record<string, unknown>).WebSocket = originalWebSocket;
    vi.restoreAllMocks();
  });

  function stubPluginCapture(): { getCapturedCtx: () => PluginContext | null } {
    let captured: PluginContext | null = null;
    vi.spyOn(GatewayModuleLoader.prototype, 'load').mockImplementation(async (path: string) => {
      const id = path.includes('console') ? 'console' : 'theme-optics';
      const plugin: ApogeePlugin = {
        id,
        tier: id === 'theme-optics' ? 'core' : 'workbench',
        mount(ctx) {
          if (id === 'theme-optics') captured = ctx;
        },
      };
      return { default: plugin } as never;
    });
    return { getCapturedCtx: () => captured };
  }

  it('updates cached capabilities.recommendedFonts and triggers fontLoader.loadAll() ONLY on completed phase for primary', async () => {
    const loadAllSpy = vi.spyOn(LocalFontLoader.prototype, 'loadAll').mockResolvedValue([]);
    const { getCapturedCtx } = stubPluginCapture();

    bootApogee({
      origin: 'http://127.0.0.1:49991',
      token: 'secret-token',
      epoch: 10,
      role: 'primary',
    });

    // Initial primary boot invokes loadAll() once.
    expect(loadAllSpy).toHaveBeenCalledTimes(1);

    const ws = FakeWebSocket.instances[0];
    ws.emitOpen();

    // Adversarial: font_sync_status arriving BEFORE welcome must not throw or fabricate capabilities.
    ws.emitMessage({
      type: 'font_sync_status',
      phase: 'downloading',
      bytesDownloaded: 10,
      bytesTotal: 100,
      fonts: [{ id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 }],
    });
    expect(loadAllSpy).toHaveBeenCalledTimes(1);

    const initialFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'missing', downloadMb: 12 },
    ];
    ws.emitMessage({
      type: 'welcome',
      daemon_version: '0.1.0',
      boot_epoch: 10,
      config: makeConfig(),
      capabilities: makeCapabilities(initialFonts),
      wallpaper: DEFAULT_WALLPAPER,
    });

    await vi.waitFor(() => {
      expect(getCapturedCtx()).not.toBeNull();
    });
    const ctx = getCapturedCtx()!;
    expect(ctx.getCapabilities()?.recommendedFonts).toEqual(initialFonts);

    const stateChanges = vi.fn();
    const ac = new AbortController();
    ctx.onStateChange(stateChanges, ac.signal);

    // Non-completed phases must NOT spam fontLoader.loadAll().
    for (const phase of ['idle', 'downloading', 'verifying', 'extracting', 'failed'] as const) {
      const partialFonts: RecommendedFontStatus[] = [
        {
          id: 'noto-sans-sc',
          family: 'Noto Sans SC',
          source: phase === 'extracting' ? 'local-dir' : 'missing',
          downloadMb: 17,
        },
        { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'missing', downloadMb: 12 },
      ];
      ws.emitMessage({
        type: 'font_sync_status',
        phase,
        bytesDownloaded: 100,
        bytesTotal: 1000,
        error: phase === 'failed' ? 'checksum mismatch' : undefined,
        fonts: partialFonts,
      });
      expect(ctx.getCapabilities()?.recommendedFonts).toEqual(partialFonts);
      expect(ctx.getFontSyncState?.()?.phase).toBe(phase);
    }
    expect(loadAllSpy).toHaveBeenCalledTimes(1);

    // Phase === 'completed' on primary MUST update capabilities.recommendedFonts AND trigger loadAll().
    const completedFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'local-dir', downloadMb: 17 },
      { id: 'maple-mono', family: 'Maple Mono NF CN', source: 'local-dir', downloadMb: 12 },
    ];
    const stateChangesBeforeComplete = stateChanges.mock.calls.length;
    ws.emitMessage({
      type: 'font_sync_status',
      phase: 'completed',
      bytesDownloaded: 29_000_000,
      bytesTotal: 29_000_000,
      fonts: completedFonts,
    });

    expect(ctx.getCapabilities()?.recommendedFonts).toEqual(completedFonts);
    expect(loadAllSpy).toHaveBeenCalledTimes(2);

    // Wait for loadAll() promise microtask to fire post-reload notifyState().
    await Promise.resolve();
    await Promise.resolve();
    expect(stateChanges.mock.calls.length).toBeGreaterThanOrEqual(stateChangesBeforeComplete + 2);

    // Verify ctx.syncFonts forwards through RpcClient.
    ctx.syncFonts?.('https://mirror.test/fonts');
    expect(ws.parsedSent().at(-1)).toEqual({
      type: 'sync_fonts',
      mirror: 'https://mirror.test/fonts',
    });

    ac.abort();
  });

  it('NEVER calls fontLoader.loadAll() on sub-panel even when font_sync_status completes', async () => {
    const loadAllSpy = vi.spyOn(LocalFontLoader.prototype, 'loadAll').mockResolvedValue([]);
    const { getCapturedCtx } = stubPluginCapture();

    bootApogee({
      origin: 'http://127.0.0.1:49991',
      token: 'secret-token',
      epoch: 11,
      role: 'sub-panel',
    });

    expect(loadAllSpy).toHaveBeenCalledTimes(0);

    const ws = FakeWebSocket.instances[0];
    ws.emitOpen();

    ws.emitMessage({
      type: 'welcome',
      daemon_version: '0.1.0',
      boot_epoch: 11,
      config: makeConfig(),
      capabilities: makeCapabilities([
        { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'missing', downloadMb: 17 },
      ]),
      wallpaper: DEFAULT_WALLPAPER,
    });

    await vi.waitFor(() => {
      expect(getCapturedCtx()).not.toBeNull();
    });
    const ctx = getCapturedCtx()!;

    const completedFonts: RecommendedFontStatus[] = [
      { id: 'noto-sans-sc', family: 'Noto Sans SC', source: 'local-dir', downloadMb: 17 },
    ];
    ws.emitMessage({
      type: 'font_sync_status',
      phase: 'completed',
      bytesDownloaded: 17_000_000,
      bytesTotal: 17_000_000,
      fonts: completedFonts,
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(ctx.getCapabilities()?.recommendedFonts).toEqual(completedFonts);
    expect(loadAllSpy).toHaveBeenCalledTimes(0);
  });
});
