import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApogeeConfig, DaemonCapabilities, WallpaperStatus } from '@apogee/protocol';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  PerfGovernor,
  type HostTerminalProcess,
  type HostXtermTerminal,
  type LocalFontLoader,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOpticsPlugin, { buildTerminalFontStack } from '../index';

const THEME_CSS_PATH = path.resolve(import.meta.dirname, '../theme.css');

function makeConfig(overrides: {
  stageKind?: 'none' | 'aurora-ripple';
  terminalFontFamily?: string;
  motion?: 'precision' | 'reduced' | 'off';
} = {}): ApogeeConfig {
  const stageKind = overrides.stageKind ?? 'aurora-ripple';
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: overrides.motion ?? 'precision',
      smoothCaret: false,
      streamingInkFade: false,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...(overrides.terminalFontFamily !== undefined
        ? { terminalFontFamily: overrides.terminalFontFamily }
        : {}),
    },
    wallpaper: {
      source: stageKind === 'none' ? { kind: 'none' } : { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 60,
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
    mascot: {
      enabled: false,
      variant: 'default',
      stackable: false,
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

function makeCapabilities(overrides: Partial<DaemonCapabilities> = {}): DaemonCapabilities {
  return {
    platform: 'windows',
    wallpaperWorkerAvailable: false,
    weWorkshopSupported: false,
    weLiveCaptureSupported: false,
    pureRustDiff: true,
    subpanelAttachSupported: true,
    ...overrides,
  };
}

function makePluginHarness(
  initialConfig: ApogeeConfig,
  initialCapabilities: DaemonCapabilities = makeCapabilities()
) {
  let config = initialConfig;
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const perf = new PerfGovernor(host);
  const wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
  const stateListeners = new Set<() => void>();

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader: {
      loadAll: vi.fn(async () => []),
      dispose: vi.fn(),
    } as unknown as LocalFontLoader,
    perf,
    rpc: {
      send: vi.fn(),
      subscribe: vi.fn(() => () => {}),
      connect: vi.fn(),
      dispose: vi.fn(),
    } as unknown as RpcClient,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig: vi.fn(),
    getCapabilities: () => initialCapabilities,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    perf,
    setConfig(next: ApogeeConfig) {
      config = next;
    },
    dispose() {
      lifecycle.dispose();
      perf.dispose();
      domHub.dispose();
    },
  };
}

function setRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number }
): void {
  const domRect: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON() {
      return this;
    },
  };
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    writable: true,
    value: () => domRect,
  });
  Object.defineProperty(el, 'clientWidth', {
    configurable: true,
    get: () => rect.width,
  });
  Object.defineProperty(el, 'clientHeight', {
    configurable: true,
    get: () => rect.height,
  });
}

function setOffsetParent(el: Element, parent: Element | null): void {
  Object.defineProperty(el, 'offsetParent', {
    configurable: true,
    get: () => parent,
  });
}

interface MockWaapiAnimation {
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: number | KeyframeAnimationOptions | undefined;
  playState: 'running' | 'finished' | 'idle';
  onfinish: ((ev: Event) => void) | null;
  oncancel: ((ev: Event) => void) | null;
  finished: Promise<MockWaapiAnimation>;
  addEventListener: (type: string, fn: (ev: Event) => void) => void;
  removeEventListener: (type: string, fn: (ev: Event) => void) => void;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
}

function installWaapiRecorder(el: HTMLElement): { calls: MockWaapiAnimation[] } {
  const calls: MockWaapiAnimation[] = [];
  Object.defineProperty(el, 'animate', {
    configurable: true,
    writable: true,
    value: (
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) => {
      const listeners = new Map<string, Set<(ev: Event) => void>>();
      let resolveFinished!: (anim: MockWaapiAnimation) => void;
      const finished = new Promise<MockWaapiAnimation>((res) => {
        resolveFinished = res;
      });
      const anim: MockWaapiAnimation = {
        keyframes,
        options,
        playState: 'running',
        onfinish: null,
        oncancel: null,
        finished,
        addEventListener(type, fn) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        cancel: vi.fn(() => {
          if (anim.playState === 'idle') return;
          anim.playState = 'idle';
          const ev = new Event('cancel');
          anim.oncancel?.(ev);
          for (const fn of listeners.get('cancel') ?? []) fn(ev);
        }),
        finish() {
          if (anim.playState === 'finished') return;
          anim.playState = 'finished';
          const ev = new Event('finish');
          anim.onfinish?.(ev);
          for (const fn of listeners.get('finish') ?? []) fn(ev);
          resolveFinished(anim);
        },
      };
      calls.push(anim);
      return anim as unknown as Animation;
    },
  });
  return { calls };
}

function createFakeFontsFaceSet() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let resolveReady!: () => void;
  const ready = new Promise<void>((res) => {
    resolveReady = res;
  });
  const fontSet = {
    status: 'loading',
    ready,
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      const ev = new Event(type);
      for (const fn of listeners.get(type) ?? []) {
        if (typeof fn === 'function') fn(ev);
        else fn.handleEvent(ev);
      }
    },
    resolveReady() {
      fontSet.status = 'loaded';
      resolveReady();
    },
  };
  return fontSet;
}

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
    vi.advanceTimersByTime(20);
  }
}

describe('theme-optics adversarial suite: restore-flash, composer-tray-card CSS, and terminal font sync', () => {
  let origFontsDesc: PropertyDescriptor | undefined;
  let origRaf: typeof globalThis.requestAnimationFrame;
  let origCaf: typeof globalThis.cancelAnimationFrame;

  beforeEach(() => {
    vi.useFakeTimers();
    clearSoftGlassModuleCaches();
    document.head.textContent = '';
    document.body.textContent = '';
    document.documentElement.removeAttribute('data-apogee-active');
    document.documentElement.removeAttribute('data-apogee-stage-active');
    document.documentElement.removeAttribute('data-apogee-scheme');
    document.documentElement.removeAttribute('data-apogee-motion');
    origFontsDesc = Object.getOwnPropertyDescriptor(document, 'fonts');
    origRaf = globalThis.requestAnimationFrame;
    origCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      setTimeout(() => cb(performance.now()), 16) as unknown as number) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) =>
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>)) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    clearSoftGlassModuleCaches();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    if (origFontsDesc) {
      Object.defineProperty(document, 'fonts', origFontsDesc);
    } else {
      delete (document as unknown as Record<string, unknown>).fonts;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.head.textContent = '';
    document.body.textContent = '';
  });

  describe('1. Side-Panel Maximize -> Restore Zero-Flash Invariant', () => {
    function createAuxSplitFixture() {
      const splitRoot = document.createElement('div');
      splitRoot.setAttribute('data-testid', 'aux-pane-split');
      splitRoot.setAttribute('data-split-three-layer-slide', 'true');
      setRect(splitRoot, { left: 0, top: 0, width: 1200, height: 800 });

      const overlaidPane = document.createElement('div');
      overlaidPane.setAttribute('data-split-fill-edge', 'right');
      const innerChild = document.createElement('div');
      innerChild.className = 'pane-inner';
      overlaidPane.appendChild(innerChild);
      setRect(overlaidPane, { left: 0, top: 0, width: 600, height: 800 });

      const slidingPane = document.createElement('div');
      slidingPane.setAttribute('data-split-sized', 'true');
      setRect(slidingPane, { left: 600, top: 0, width: 600, height: 800 });

      splitRoot.appendChild(overlaidPane);
      splitRoot.appendChild(slidingPane);
      document.body.appendChild(splitRoot);

      return { splitRoot, overlaidPane, innerChild, slidingPane };
    }

    it('never restarts WAAPI restore wipe, never re-applies data-apogee-split-clipping, and never collapses back to 0px when WAAPI finishes before host clears data-split-transition="restoring"', async () => {
      const { splitRoot, overlaidPane, slidingPane } = createAuxSplitFixture();
      const waapi = installWaapiRecorder(overlaidPane);
      const cfg = makeConfig({ stageKind: 'aurora-ripple' });
      const harness = makePluginHarness(cfg);
      const ac = new AbortController();

      // Verify fixture matches HostAdapter public contract
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      const probe = harness.host.collectAuxSplitOverlayPanes();
      expect(probe).toHaveLength(1);
      expect(probe[0]).toMatchObject({
        splitRoot,
        overlaidPane,
        slidingPane,
        fillEdge: 'right',
        transition: 'maximizing',
        overlaid: true,
      });

      // Reset to idle before mount
      splitRoot.removeAttribute('data-split-transition');
      overlaidPane.removeAttribute('data-split-overlaid');

      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Phase 1: Maximize
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      setRect(slidingPane, { left: 600, top: 0, width: 600, height: 800 });
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(waapi.calls.length).toBeGreaterThanOrEqual(1);
      const maxAnim = waapi.calls[waapi.calls.length - 1]!;
      // Finish maximize slide; sliding pane now covers overlaidPane completely
      setRect(slidingPane, { left: 0, top: 0, width: 1200, height: 800 });
      maxAnim.finish();
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');

      // Phase 2: Restore starts (slidingPane still covering at left: 0, data-split-overlaid removed)
      const callsBeforeRestore = waapi.calls.length;
      overlaidPane.removeAttribute('data-split-overlaid');
      splitRoot.setAttribute('data-split-transition', 'restoring');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(waapi.calls.length).toBe(callsBeforeRestore + 1);
      const restoreAnim = waapi.calls[waapi.calls.length - 1]!;

      // Fire WAAPI finish BEFORE host removes data-split-transition="restoring"
      // Deliberately keep slidingPane at an intermediate covered rect (left: 120 -> fromPx=120 < 599)
      // to adversarially test that the completed-restore state machine itself blocks any second wipe!
      setRect(slidingPane, { left: 120, top: 0, width: 1080, height: 800 });
      restoreAnim.finish();
      await flushAsync(2);

      const callsAfterFinish = waapi.calls.length;
      expect(overlaidPane.hasAttribute('data-apogee-split-clipping')).toBe(false);
      expect(overlaidPane.style.width).not.toBe('0px');

      // Trigger repeated DOM mutations, resize events, and config syncs while data-split-transition="restoring" is STILL present
      for (let i = 0; i < 5; i++) {
        const churn = document.createElement('span');
        churn.textContent = `mut-${i}`;
        splitRoot.appendChild(churn);
        window.dispatchEvent(new Event('resize'));
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync(2);
      }

      expect(waapi.calls.length).toBe(callsAfterFinish);
      expect(overlaidPane.hasAttribute('data-apogee-split-clipping')).toBe(false);
      expect(overlaidPane.style.width).not.toBe('0px');

      // (a) Host later clears data-split-transition -> subsequent maximize -> restore cycle works normally
      setRect(slidingPane, { left: 600, top: 0, width: 600, height: 800 });
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Cycle 2 maximize
      const callsBeforeCycle2Max = waapi.calls.length;
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      expect(waapi.calls.length).toBe(callsBeforeCycle2Max + 1);
      setRect(slidingPane, { left: 0, top: 0, width: 1200, height: 800 });
      waapi.calls[waapi.calls.length - 1]!.finish();
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Cycle 2 restore
      const callsBeforeCycle2Restore = waapi.calls.length;
      overlaidPane.removeAttribute('data-split-overlaid');
      splitRoot.setAttribute('data-split-transition', 'restoring');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      expect(waapi.calls.length).toBe(callsBeforeCycle2Restore + 1);

      ac.abort();
      harness.dispose();
    });

    it('(b) allows clean re-maximize when user maximizes again while completed restoring attribute has not yet cleared', async () => {
      const { splitRoot, overlaidPane, slidingPane } = createAuxSplitFixture();
      const waapi = installWaapiRecorder(overlaidPane);
      const cfg = makeConfig({ stageKind: 'aurora-ripple' });
      const harness = makePluginHarness(cfg);
      const ac = new AbortController();

      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Maximize -> finish -> settle
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      setRect(slidingPane, { left: 0, top: 0, width: 1200, height: 800 });
      waapi.calls[waapi.calls.length - 1]!.finish();
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Restore -> finish BEFORE data-split-transition="restoring" clears
      overlaidPane.removeAttribute('data-split-overlaid');
      splitRoot.setAttribute('data-split-transition', 'restoring');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      setRect(slidingPane, { left: 600, top: 0, width: 600, height: 800 });
      waapi.calls[waapi.calls.length - 1]!.finish();
      await flushAsync(2);

      // User immediately re-maximizes while splitRoot transitioned directly from restoring -> maximizing
      const callsBeforeReMax = waapi.calls.length;
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(waapi.calls.length).toBe(callsBeforeReMax + 1);
      expect(overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');

      // Finishing re-maximize hides overlaid pane cleanly
      setRect(slidingPane, { left: 0, top: 0, width: 1200, height: 800 });
      waapi.calls[waapi.calls.length - 1]!.finish();
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      expect(overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');

      ac.abort();
      harness.dispose();
    });

    it('(c) defense-in-depth skips launching 0px -> full WAAPI restore wipe when overlaidPane is already uncovered (fromPx >= fullSizePx - 1)', async () => {
      const { splitRoot, overlaidPane, slidingPane } = createAuxSplitFixture();
      const waapi = installWaapiRecorder(overlaidPane);
      const cfg = makeConfig({ stageKind: 'aurora-ripple' });
      const harness = makePluginHarness(cfg);
      const ac = new AbortController();

      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Sliding pane is ALREADY fully uncovered (left: 599.5 on a 600px overlaidPane => fromPx = 599.5 >= 600 - 1)
      setRect(overlaidPane, { left: 0, top: 0, width: 600, height: 800 });
      setRect(slidingPane, { left: 599.5, top: 0, width: 600.5, height: 800 });

      const callsBefore = waapi.calls.length;
      splitRoot.setAttribute('data-split-transition', 'restoring');
      overlaidPane.removeAttribute('data-split-overlaid');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(waapi.calls.length).toBe(callsBefore);
      expect(overlaidPane.hasAttribute('data-apogee-split-clipping')).toBe(false);
      expect(overlaidPane.style.width).not.toBe('0px');

      ac.abort();
      harness.dispose();
    });

    it('(d) vertical split (fillEdge="bottom") also obeys completed-restore latch and zero-residue teardown', async () => {
      const splitRoot = document.createElement('div');
      splitRoot.setAttribute('data-testid', 'aux-pane-split');
      splitRoot.setAttribute('data-split-three-layer-slide', 'true');
      setRect(splitRoot, { left: 0, top: 0, width: 1000, height: 800 });

      const overlaidPane = document.createElement('div');
      overlaidPane.setAttribute('data-split-fill-edge', 'bottom');
      const innerChild = document.createElement('div');
      overlaidPane.appendChild(innerChild);
      setRect(overlaidPane, { left: 0, top: 0, width: 1000, height: 400 });

      const slidingPane = document.createElement('div');
      slidingPane.setAttribute('data-split-sized', 'true');
      setRect(slidingPane, { left: 0, top: 400, width: 1000, height: 400 });

      splitRoot.append(overlaidPane, slidingPane);
      document.body.appendChild(splitRoot);

      const waapi = installWaapiRecorder(overlaidPane);
      const cfg = makeConfig({ stageKind: 'aurora-ripple' });
      const harness = makePluginHarness(cfg);
      const ac = new AbortController();

      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      // Maximize vertically
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      expect(overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('y');
      setRect(slidingPane, { left: 0, top: 0, width: 1000, height: 800 });
      waapi.calls[waapi.calls.length - 1]!.finish();
      splitRoot.removeAttribute('data-split-transition');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      expect(overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');

      // Restore vertically -> WAAPI finish before attribute clears
      overlaidPane.removeAttribute('data-split-overlaid');
      splitRoot.setAttribute('data-split-transition', 'restoring');
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();
      const restoreAnim = waapi.calls[waapi.calls.length - 1]!;
      setRect(slidingPane, { left: 0, top: 80, width: 1000, height: 720 });
      restoreAnim.finish();
      await flushAsync(2);

      const callsAfterFinish = waapi.calls.length;
      themeOpticsPlugin.onConfig?.(cfg);
      window.dispatchEvent(new Event('resize'));
      await flushAsync(2);

      expect(waapi.calls.length).toBe(callsAfterFinish);
      expect(overlaidPane.hasAttribute('data-apogee-split-clipping')).toBe(false);
      expect(overlaidPane.style.height).not.toBe('0px');

      // Teardown while mid-maximize leaves zero split-clip attributes or inline styles
      splitRoot.setAttribute('data-split-transition', 'maximizing');
      overlaidPane.setAttribute('data-split-overlaid', 'true');
      setRect(slidingPane, { left: 0, top: 400, width: 1000, height: 400 });
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      ac.abort();
      await flushAsync();

      expect(overlaidPane.hasAttribute('data-apogee-split-clipping')).toBe(false);
      expect(overlaidPane.hasAttribute('data-apogee-split-overlaid')).toBe(false);
      expect(innerChild.hasAttribute('data-apogee-split-clip-inner')).toBe(false);
      expect(overlaidPane.style.height).toBe('');
      harness.dispose();
    });
  });

  describe('2. Composer Tray Card Backdrop-Root Safety & Runtime Mounting', () => {
    it('sets animation: none !important on [data-apogee-glass-role=\'composer-tray-card\'][data-apogee-glass-host=\'leaf-plate\']', () => {
      const css = fs.readFileSync(THEME_CSS_PATH, 'utf8');
      const ruleRe =
        /\[data-apogee-glass-role=['"]composer-tray-card['"]\]\[data-apogee-glass-host=['"]leaf-plate['"]\]\s*\{([^}]*)\}/;
      const match = css.match(ruleRe);
      expect(match).not.toBeNull();
      expect(match?.[1]).toMatch(/animation\s*:\s*none\s*!important\s*;/);
    });

    it('mounts composer-tray-card on leaf-plate with scroll-body stamping, rejects nested fake card inside composer, and cleans up with zero residue', async () => {
      const inputBox = document.createElement('div');
      inputBox.setAttribute('data-testid', 'agent-input-box');
      const traySlot = document.createElement('div');
      traySlot.className = 'hidden-if-empty';

      const queuedCard = document.createElement('div');
      queuedCard.setAttribute('data-testid', 'queued-messages-card');
      queuedCard.style.overflowY = 'auto';
      const queuedScrollBody = document.createElement('div');
      queuedScrollBody.className = 'text-foreground';
      queuedCard.appendChild(queuedScrollBody);
      setRect(queuedCard, { left: 100, top: 380, width: 480, height: 96 });

      const bannerCard = document.createElement('div');
      bannerCard.setAttribute('data-testid', 'feature-banner');
      const bannerBody = document.createElement('div');
      bannerBody.className = 'text-foreground';
      bannerCard.appendChild(bannerBody);
      setRect(bannerCard, { left: 100, top: 310, width: 480, height: 52 });

      traySlot.append(queuedCard, bannerCard);

      const composerCard = document.createElement('div');
      composerCard.className = 'surface-composer-card';
      setRect(composerCard, { left: 100, top: 490, width: 480, height: 110 });
      const nestedFake = document.createElement('div');
      nestedFake.className = 'rounded-2xl bg-card';
      setRect(nestedFake, { left: 110, top: 500, width: 440, height: 40 });
      composerCard.appendChild(nestedFake);

      inputBox.append(traySlot, composerCard);
      document.body.appendChild(inputBox);

      const cfg = makeConfig({ stageKind: 'aurora-ripple' });
      const harness = makePluginHarness(cfg);
      const ac = new AbortController();

      await themeOpticsPlugin.mount(harness.ctx, ac.signal);
      themeOpticsPlugin.onConfig?.(cfg);
      await flushAsync();

      expect(queuedCard.getAttribute('data-apogee-glass-role')).toBe('composer-tray-card');
      expect(queuedCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(queuedCard.hasAttribute('data-apogee-gpu-glass-host')).toBe(false);
      expect(queuedScrollBody.getAttribute('data-apogee-glass-scroll-body')).toBe('1');

      expect(bannerCard.getAttribute('data-apogee-glass-role')).toBe('composer-tray-card');
      expect(bannerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(bannerBody.hasAttribute('data-apogee-glass-scroll-body')).toBe(false);

      expect(nestedFake.hasAttribute('data-apogee-glass-role')).toBe(false);
      expect(nestedFake.hasAttribute('data-apogee-glass-host')).toBe(false);

      ac.abort();
      await flushAsync();

      expect(queuedCard.hasAttribute('data-apogee-glass-role')).toBe(false);
      expect(queuedCard.hasAttribute('data-apogee-glass-host')).toBe(false);
      expect(queuedScrollBody.hasAttribute('data-apogee-glass-scroll-body')).toBe(false);
      expect(bannerCard.hasAttribute('data-apogee-glass-role')).toBe(false);
      expect(queuedCard.querySelector('[data-apogee-owned="1"]')).toBeNull();
      harness.dispose();
    });
  });

  describe('3. Seamless Automatic System Terminal Font Sync', () => {
    describe('buildTerminalFontStack(overrideFont, systemTerminalFont, platform)', () => {
      it('enforces priority: explicit overrideFont > systemTerminalFont > platform fallback', () => {
        const withOverride = buildTerminalFontStack('JetBrains Mono', 'Cascadia Mono', 'windows');
        expect(withOverride.startsWith("'JetBrains Mono',")).toBe(true);
        expect(withOverride.indexOf("'JetBrains Mono'")).toBeLessThan(
          withOverride.indexOf("'Cascadia Mono'")
        );

        const withSystem = buildTerminalFontStack(null, 'Cascadia Mono', 'windows');
        expect(withSystem.startsWith("'Cascadia Mono',")).toBe(true);

        const withBlankOverride = buildTerminalFontStack('   ', 'SF Mono', 'macos');
        expect(withBlankOverride.startsWith("'SF Mono',")).toBe(true);

        const fallbackOnly = buildTerminalFontStack(undefined, undefined, 'windows');
        expect(fallbackOnly.length).toBeGreaterThan(0);
        expect(fallbackOnly).toContain("'Maple Mono NF CN'");
      });

      it('rejects/strips CSS injection, var(--font-mono), control chars, quotes, braces, semicolons, and pure generic tokens; NEVER outputs var(', () => {
        const attacks = [
          "'; } body { display: none",
          'var(--font-mono)',
          'var(--apogee-font-mono), monospace',
          'monospace',
          'ui-monospace',
          'inherit',
          'initial',
          'unset',
          'sans-serif',
          'serif',
          'system-ui',
          'Bad\x00Font\r\nName\t\x1b[31m',
          'Evil"Font\'With{Braces};and\\slash',
          'url(https://evil.example/a.woff2)',
        ];

        for (const platform of ['windows', 'macos', 'linux', null, undefined]) {
          for (const payload of attacks) {
            const out1 = buildTerminalFontStack(payload, null, platform);
            const out2 = buildTerminalFontStack(null, payload, platform);
            const out3 = buildTerminalFontStack(payload, payload, platform);

            for (const out of [out1, out2, out3]) {
              expect(out).not.toMatch(/var\s*\(/i);
              expect(out).not.toMatch(/display\s*:\s*none/i);
              expect(out).not.toMatch(/[;{}\r\n\x00-\x1f\x7f]/);
              // Must not place a bare generic token at the start of the stack
              const firstToken = out.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
              expect([
                'monospace',
                'ui-monospace',
                'inherit',
                'initial',
                'unset',
                'sans-serif',
                'serif',
                'system-ui',
                '',
              ]).not.toContain(firstToken);
            }
          }
        }

        // Mixed valid + malicious comma list retains safe families in order while stripping attacks & generics
        const mixed = buildTerminalFontStack(
          "JetBrains Mono, '; } body { display: none }, var(--font-mono), monospace, Fira Code",
          'ui-monospace, inherit',
          'linux'
        );
        expect(mixed).not.toMatch(/var\s*\(/i);
        expect(mixed).not.toMatch(/[;{}]/);
        expect(mixed.indexOf("'JetBrains Mono'")).toBe(0);
        expect(mixed.indexOf("'Fira Code'")).toBeGreaterThan(0);
        expect(mixed.indexOf("'JetBrains Mono'")).toBeLessThan(mixed.indexOf("'Fira Code'"));
      });

      it('preserves ordering invariants: Maple Mono NF CN before Maple Mono, monospace fallbacks strictly before platform CJK sans fallbacks, and case-insensitive dedup keeping first occurrence', () => {
        const platforms: Array<{ platform: string; cjk: string }> = [
          { platform: 'windows', cjk: "'Noto Sans SC'" },
          { platform: 'macos', cjk: "'PingFang SC'" },
          { platform: 'linux', cjk: "'Noto Sans CJK SC'" },
        ];

        for (const { platform, cjk } of platforms) {
          const stack = buildTerminalFontStack(null, 'Custom Mono', platform);
          const idxNfCn = stack.indexOf("'Maple Mono NF CN'");
          const idxMaple = stack.indexOf("'Maple Mono'");
          const idxCjk = stack.indexOf(cjk);

          expect(idxNfCn).toBeGreaterThanOrEqual(0);
          expect(idxMaple).toBeGreaterThanOrEqual(0);
          expect(idxCjk).toBeGreaterThanOrEqual(0);
          expect(idxNfCn).toBeLessThan(idxMaple);
          expect(idxMaple).toBeLessThan(idxCjk);

          // Every non-generic monospace fallback before CJK must not appear after CJK
          const tokens = stack.split(',').map((t) => t.trim());
          const cjkPos = tokens.findIndex((t) => t === cjk);
          expect(cjkPos).toBeGreaterThan(0);
          const afterCjk = tokens.slice(cjkPos + 1).map((t) => t.toLowerCase());
          expect(afterCjk).not.toContain("'maple mono'");
          expect(afterCjk).not.toContain("'maple mono nf cn'");
          expect(afterCjk).not.toContain("'cascadia mono'");
          expect(afterCjk).not.toContain("'consolas'");
          expect(afterCjk).not.toContain("'sf mono'");
          expect(afterCjk).not.toContain("'menlo'");
        }

        // Case-insensitive deduplication preserves first occurrence
        const deduped = buildTerminalFontStack(
          'consolas, Fira Code, CONSOLAS',
          'fira code, MAPLE MONO NF CN',
          'windows'
        );
        const tokens = deduped.split(',').map((t) => t.trim());
        const unquoted = tokens.map((t) => t.replace(/^['"]|['"]$/g, ''));
        const lowerTokens = unquoted.map((t) => t.toLowerCase());
        expect(new Set(lowerTokens).size).toBe(lowerTokens.length);
        expect(unquoted[0]).toBe('consolas');
        expect(unquoted[1]).toBe('Fira Code');
      });
    });

    describe('theme-optics terminal runtime lifecycle', () => {
      function mountTerminalFixture(opts: {
        visible?: boolean;
        rect?: { left: number; top: number; width: number; height: number };
        initialFont?: string;
        initialCols?: number;
        initialRows?: number;
        cellBefore?: { width: number; height: number };
        cellAfter?: { width: number; height: number };
      } = {}) {
        const visible = opts.visible ?? true;
        const rect = opts.rect ?? (visible ? { left: 0, top: 0, width: 800, height: 400 } : { left: 0, top: 0, width: 0, height: 0 });
        const initialFont = opts.initialFont ?? 'monospace';
        const cellBefore = opts.cellBefore ?? { width: 10, height: 20 };
        const cellAfter = opts.cellAfter ?? { width: 8, height: 16 };

        const containerEl = document.createElement('div');
        containerEl.setAttribute('data-testid', 'terminal-active');
        const xtermEl = document.createElement('div');
        xtermEl.className = 'xterm';
        const screenEl = document.createElement('div');
        screenEl.className = 'xterm-screen';
        const viewportEl = document.createElement('div');
        viewportEl.className = 'xterm-viewport';
        xtermEl.appendChild(viewportEl);
        xtermEl.appendChild(screenEl);
        containerEl.appendChild(xtermEl);
        document.body.appendChild(containerEl);

        setRect(containerEl, rect);
        setRect(xtermEl, rect);
        setRect(screenEl, rect);
        setRect(viewportEl, rect);
        setOffsetParent(containerEl, visible ? document.body : null);
        setOffsetParent(xtermEl, visible ? containerEl : null);

        const cell = { ...cellBefore };
        let currentFont = initialFont;
        let cols = opts.initialCols ?? Math.max(2, Math.floor(800 / cellBefore.width));
        let rows = opts.initialRows ?? Math.max(1, Math.floor(400 / cellBefore.height));

        const syncCellForFont = () => {
          if (currentFont !== initialFont) {
            cell.width = cellAfter.width;
            cell.height = cellAfter.height;
          } else {
            cell.width = cellBefore.width;
            cell.height = cellBefore.height;
          }
          setRect(screenEl, {
            left: rect.left,
            top: rect.top,
            width: Math.min(rect.width, cols * cell.width),
            height: Math.min(rect.height, rows * cell.height),
          });
        };

        // Faithfully emulate xterm.js OptionsService: setting a different fontFamily
        // recalculates cell metrics, whereas assigning the same string is a no-op.
        const options: { fontFamily: string; fontSize: number } = {
          get fontFamily() {
            return currentFont;
          },
          set fontFamily(next: string) {
            if (next === currentFont) return;
            currentFont = next;
            syncCellForFont();
          },
          fontSize: 14,
        };

        const measure = vi.fn(() => {
          syncCellForFont();
        });
        const clear = vi.fn();
        const handleCharSizeChanged = vi.fn();
        const refresh = vi.fn();
        const termResize = vi.fn((nextCols: number, nextRows: number) => {
          cols = nextCols;
          rows = nextRows;
          syncCellForFont();
        });
        const procResize = vi.fn();

        const terminal = {
          element: xtermEl,
          get cols() {
            return cols;
          },
          get rows() {
            return rows;
          },
          options,
          _core: {
            _charSizeService: { measure },
            _renderService: {
              dimensions: { css: { cell } },
              clear,
              handleCharSizeChanged,
            },
          },
          open: vi.fn(),
          resize: termResize,
          refresh,
          dispose: vi.fn(),
        } as unknown as HostXtermTerminal;

        const process: HostTerminalProcess = {
          terminalId: 'term-adv-1',
          resize: procResize,
        };

        (containerEl as unknown as Record<string, unknown>).__reactFiber$advTerm = {
          memoizedProps: { process },
          memoizedState: { memoizedState: { current: terminal }, next: null },
          return: null,
        };

        return {
          containerEl,
          xtermEl,
          terminal,
          process,
          spies: {
            measure,
            clear,
            handleCharSizeChanged,
            refresh,
            termResize,
            procResize,
          },
          setCell(w: number, h: number) {
            cell.width = w;
            cell.height = h;
          },
        };
      }

      it('applies resolved concrete font stack on BOTH stage: "none" and active stage ("aurora-ripple")', async () => {
        const fx = mountTerminalFixture({ visible: true });
        const caps = makeCapabilities({ platform: 'windows', systemTerminalFont: 'Cascadia Mono' });
        const noneCfg = makeConfig({ stageKind: 'none' });
        const harness = makePluginHarness(noneCfg, caps);
        const ac = new AbortController();

        await themeOpticsPlugin.mount(harness.ctx, ac.signal);
        themeOpticsPlugin.onConfig?.(noneCfg);
        await flushAsync();

        const expectedSystem = buildTerminalFontStack(undefined, 'Cascadia Mono', 'windows');
        expect(fx.terminal.options.fontFamily).toBe(expectedSystem);
        expect(fx.terminal.options.fontFamily).not.toContain('var(');

        // Switch to active stage + explicit override
        const activeCfg = makeConfig({
          stageKind: 'aurora-ripple',
          terminalFontFamily: 'JetBrains Mono',
        });
        harness.setConfig(activeCfg);
        themeOpticsPlugin.onConfig?.(activeCfg);
        await flushAsync();

        const expectedOverride = buildTerminalFontStack('JetBrains Mono', 'Cascadia Mono', 'windows');
        expect(fx.terminal.options.fontFamily).toBe(expectedOverride);
        expect(fx.terminal.options.fontFamily).not.toContain('var(');

        ac.abort();
        harness.dispose();
      });

      it('forces re-measurement when document.fonts fires loadingdone or resolves ready even when fontFamily string is unchanged', async () => {
        const fakeFonts = createFakeFontsFaceSet();
        Object.defineProperty(document, 'fonts', {
          configurable: true,
          value: fakeFonts,
        });

        const fx = mountTerminalFixture({ visible: true });
        const caps = makeCapabilities({ platform: 'windows', systemTerminalFont: 'Cascadia Mono' });
        const cfg = makeConfig({ stageKind: 'none' });
        const harness = makePluginHarness(cfg, caps);
        const ac = new AbortController();

        await themeOpticsPlugin.mount(harness.ctx, ac.signal);
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync();

        const appliedStack = fx.terminal.options.fontFamily;
        expect(appliedStack).toBe(buildTerminalFontStack(undefined, 'Cascadia Mono', 'windows'));

        // Clear spies and trigger loadingdone without changing fontFamily
        fx.spies.measure.mockClear();
        fx.spies.handleCharSizeChanged.mockClear();
        fx.spies.clear.mockClear();
        fx.spies.refresh.mockClear();

        fakeFonts.dispatch('loadingdone');
        await flushAsync();

        expect(fx.terminal.options.fontFamily).toBe(appliedStack);
        expect(fx.spies.measure).toHaveBeenCalled();

        // Clear spies and resolve document.fonts.ready without changing fontFamily
        fx.spies.measure.mockClear();
        fx.spies.handleCharSizeChanged.mockClear();
        fx.spies.clear.mockClear();
        fx.spies.refresh.mockClear();

        fakeFonts.resolveReady();
        await flushAsync();

        expect(fx.terminal.options.fontFamily).toBe(appliedStack);
        expect(fx.spies.measure).toHaveBeenCalled();

        ac.abort();
        harness.dispose();
      });

      it('visibility-guards dFc refit: skips terminal.resize(2, 1) & process.resize when hidden (offsetParent === null or rect < 32x24), while updating fontFamily; refits when visible >= 32x24', async () => {
        // Case A: Hidden via offsetParent === null
        const hiddenA = mountTerminalFixture({
          visible: false,
          rect: { left: 0, top: 0, width: 0, height: 0 },
        });
        const caps = makeCapabilities({ platform: 'windows', systemTerminalFont: 'Cascadia Mono' });
        const cfg = makeConfig({ stageKind: 'aurora-ripple' });
        const harnessA = makePluginHarness(cfg, caps);
        const acA = new AbortController();

        await themeOpticsPlugin.mount(harnessA.ctx, acA.signal);
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync();

        expect(hiddenA.terminal.options.fontFamily).toBe(
          buildTerminalFontStack(undefined, 'Cascadia Mono', 'windows')
        );
        expect(hiddenA.spies.termResize).not.toHaveBeenCalled();
        expect(hiddenA.spies.procResize).not.toHaveBeenCalled();

        acA.abort();
        harnessA.dispose();
        document.body.textContent = '';

        // Case B: Tiny rect < 32x24 (31x24, 32x23, and offsetParent === null with stale 800x400 rect)
        for (const badCase of [
          { visible: true, rect: { left: 0, top: 0, width: 31, height: 24 } },
          { visible: true, rect: { left: 0, top: 0, width: 32, height: 23 } },
          { visible: false, rect: { left: 0, top: 0, width: 800, height: 400 } },
        ]) {
          const tiny = mountTerminalFixture(badCase);
          const harnessB = makePluginHarness(cfg, caps);
          const acB = new AbortController();

          await themeOpticsPlugin.mount(harnessB.ctx, acB.signal);
          themeOpticsPlugin.onConfig?.(cfg);
          await flushAsync();

          expect(tiny.terminal.options.fontFamily).toBe(
            buildTerminalFontStack(undefined, 'Cascadia Mono', 'windows')
          );
          expect(tiny.spies.termResize).not.toHaveBeenCalled();
          expect(tiny.spies.procResize).not.toHaveBeenCalled();

          acB.abort();
          harnessB.dispose();
          document.body.textContent = '';
        }

        // Case C: Visible >= 32x24 with changing metrics -> refits and calls process.resize(cols, rows) after 1-rAF defer
        const visC = mountTerminalFixture({
          visible: true,
          rect: { left: 0, top: 0, width: 800, height: 400 },
          initialCols: 80,
          initialRows: 20,
          cellBefore: { width: 10, height: 20 },
          cellAfter: { width: 8, height: 16 },
        });
        const harnessC = makePluginHarness(cfg, caps);
        const acC = new AbortController();

        await themeOpticsPlugin.mount(harnessC.ctx, acC.signal);
        themeOpticsPlugin.onConfig?.(cfg);

        // Before rAF fires, newly mounted terminal defers dFc refit by 1 rAF
        expect(visC.terminal.options.fontFamily).toBe(
          buildTerminalFontStack(undefined, 'Cascadia Mono', 'windows')
        );
        expect(visC.spies.procResize).not.toHaveBeenCalled();

        // Flush rAFs for 1-rAF defer on newly mounted terminal
        await flushAsync();

        expect(visC.spies.termResize).toHaveBeenCalled();
        expect(visC.spies.procResize).toHaveBeenCalled();
        const [newCols, newRows] = visC.spies.procResize.mock.calls[
          visC.spies.procResize.mock.calls.length - 1
        ] as [number, number];
        expect(newCols).toBeGreaterThan(80);
        expect(newRows).toBeGreaterThan(20);
        expect(visC.spies.termResize).toHaveBeenLastCalledWith(newCols, newRows);

        acC.abort();
        harnessC.dispose();
      });

      it('syncs dynamically mounted split terminals via MutationObserver and restores distinct original fonts on teardown', async () => {
        const caps = makeCapabilities({ platform: 'macos', systemTerminalFont: 'SF Mono' });
        const cfg = makeConfig({ stageKind: 'none' });
        const harness = makePluginHarness(cfg, caps);
        const ac = new AbortController();

        await themeOpticsPlugin.mount(harness.ctx, ac.signal);
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync();

        // Dynamically mount two split terminals (one visible, one hidden) AFTER mount
        const t1 = mountTerminalFixture({
          visible: true,
          rect: { left: 0, top: 0, width: 800, height: 400 },
          initialFont: 'monospace',
          initialCols: 80,
          initialRows: 20,
          cellBefore: { width: 10, height: 20 },
          cellAfter: { width: 8, height: 16 },
        });
        const t2 = mountTerminalFixture({
          visible: false,
          rect: { left: 0, top: 0, width: 0, height: 0 },
          initialFont: 'Menlo, monospace',
        });

        await flushAsync(8);

        const expectedStack = buildTerminalFontStack(undefined, 'SF Mono', 'macos');
        expect(t1.terminal.options.fontFamily).toBe(expectedStack);
        expect(t2.terminal.options.fontFamily).toBe(expectedStack);
        expect(t1.spies.procResize).toHaveBeenCalled();
        expect(t2.spies.termResize).not.toHaveBeenCalled();
        expect(t2.spies.procResize).not.toHaveBeenCalled();

        ac.abort();
        await flushAsync();

        expect(t1.terminal.options.fontFamily).toBe('monospace');
        expect(t2.terminal.options.fontFamily).toBe('Menlo, monospace');
        expect(t2.spies.termResize).not.toHaveBeenCalled();
        expect(t2.spies.procResize).not.toHaveBeenCalled();
        harness.dispose();
      });

      it('zero-residue teardown restores exact original terminal.options.fontFamily ("monospace") and performs visibility-guarded refit', async () => {
        // Visible terminal: restores 'monospace' AND refits back
        const vis = mountTerminalFixture({
          visible: true,
          rect: { left: 0, top: 0, width: 800, height: 400 },
          initialFont: 'monospace',
          initialCols: 80,
          initialRows: 20,
          cellBefore: { width: 10, height: 20 },
          cellAfter: { width: 8, height: 16 },
        });
        const caps = makeCapabilities({ platform: 'windows', systemTerminalFont: 'Cascadia Mono' });
        const cfg = makeConfig({ stageKind: 'aurora-ripple' });
        const harness = makePluginHarness(cfg, caps);
        const ac = new AbortController();

        await themeOpticsPlugin.mount(harness.ctx, ac.signal);
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync();

        expect(vis.terminal.options.fontFamily).not.toBe('monospace');
        vis.spies.termResize.mockClear();
        vis.spies.procResize.mockClear();

        // Teardown
        ac.abort();
        await flushAsync();

        expect(vis.terminal.options.fontFamily).toBe('monospace');
        expect(vis.spies.termResize).toHaveBeenCalled();
        expect(vis.spies.procResize).toHaveBeenCalled();
        const [restoredCols, restoredRows] = vis.spies.procResize.mock.calls[
          vis.spies.procResize.mock.calls.length - 1
        ] as [number, number];
        expect(restoredCols).toBeLessThanOrEqual(80);
        expect(restoredRows).toBeLessThanOrEqual(20);
        harness.dispose();

        // Hidden terminal on teardown: STILL restores 'monospace', MUST NOT call resize
        document.body.textContent = '';
        const hidden = mountTerminalFixture({
          visible: true,
          rect: { left: 0, top: 0, width: 800, height: 400 },
          initialFont: 'monospace',
        });
        const harness2 = makePluginHarness(cfg, caps);
        const ac2 = new AbortController();

        await themeOpticsPlugin.mount(harness2.ctx, ac2.signal);
        themeOpticsPlugin.onConfig?.(cfg);
        await flushAsync();

        expect(hidden.terminal.options.fontFamily).not.toBe('monospace');
        hidden.spies.termResize.mockClear();
        hidden.spies.procResize.mockClear();

        // Hide terminal before teardown
        setOffsetParent(hidden.containerEl, null);
        setOffsetParent(hidden.xtermEl, null);
        setRect(hidden.containerEl, { left: 0, top: 0, width: 0, height: 0 });
        setRect(hidden.xtermEl, { left: 0, top: 0, width: 0, height: 0 });

        ac2.abort();
        await flushAsync();

        expect(hidden.terminal.options.fontFamily).toBe('monospace');
        expect(hidden.spies.termResize).not.toHaveBeenCalled();
        expect(hidden.spies.procResize).not.toHaveBeenCalled();
        harness2.dispose();
      });
    });
  });
});
