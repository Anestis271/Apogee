import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HOST_LOCALE_API,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import consolePlugin from '../../../console/src/index';
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  typography?: Partial<ApogeeConfig['typography']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
}): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: {
        mode: 'preset',
        preset: 'prism',
      },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
      ...overrides?.softGlass,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
      ...overrides?.typography,
    },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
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
      ...overrides?.wallpaper,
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

function makeWallpaperStatus(): WallpaperStatus {
  return {
    workerRunning: false,
    paused: false,
    activeFps: 60,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
}

function mockRect(
  el: HTMLElement,
  rect: { top: number; left: number; width: number; height: number }
): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
  Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => rect.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => rect.height });
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

interface RafController {
  readonly pendingCount: () => number;
  flushNext(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = 100;
  const callbacks = new Map<number, FrameRequestCallback>();

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  const flushNext = (nowMs?: number): number => {
    if (callbacks.size === 0) return 0;
    now = nowMs ?? now + 16;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    flushNext,
    flushAll: (maxSteps = 12, stepMs = 16) => {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(now + stepMs);
      }
      return total;
    },
    restore: () => {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
    },
  };
}

interface ControlledResizeHarness {
  readonly animCalls: Map<Element, Array<KeyframeAnimationOptions | number | undefined>>;
  fireResize(el: HTMLElement, width: number, height: number, top?: number, left?: number): void;
  isObserved(el: Element): boolean;
  clearAnimCalls(): void;
  restore(): void;
}

function installControlledResizeAndAnimate(): ControlledResizeHarness {
  const origWinRO = window.ResizeObserver;
  const origGlobalRO = globalThis.ResizeObserver;
  const origElemAnimate = Element.prototype.animate;
  const origHtmlAnimate = HTMLElement.prototype.animate;

  const roInstances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
  class ControlledRO {
    private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
    constructor(cb: ResizeObserverCallback) {
      this.rec = { cb, targets: new Set<Element>() };
      roInstances.push(this.rec);
    }
    observe(target: Element): void {
      this.rec.targets.add(target);
    }
    unobserve(target: Element): void {
      this.rec.targets.delete(target);
    }
    disconnect(): void {
      this.rec.targets.clear();
    }
  }

  const animCalls = new Map<Element, Array<KeyframeAnimationOptions | number | undefined>>();
  const mockAnimate = vi.fn(function (
    this: Element,
    _kf: Keyframe[] | PropertyIndexedKeyframes | null,
    opts?: KeyframeAnimationOptions | number
  ) {
    const list = animCalls.get(this) ?? [];
    list.push(opts);
    animCalls.set(this, list);
    return {
      playState: 'running',
      currentTime: 0,
      cancel: vi.fn(),
      finish: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Animation;
  });

  window.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;
  globalThis.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;
  Element.prototype.animate = mockAnimate as typeof Element.prototype.animate;
  if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')) {
    HTMLElement.prototype.animate = mockAnimate as typeof HTMLElement.prototype.animate;
  }

  const fireResize = (
    el: HTMLElement,
    width: number,
    height: number,
    top?: number,
    left?: number
  ) => {
    const prev = el.getBoundingClientRect();
    mockRect(el, {
      top: top ?? prev.top,
      left: left ?? prev.left,
      width,
      height,
    });
    const entry = {
      target: el,
      borderBoxSize: [{ inlineSize: width, blockSize: height }],
      contentBoxSize: [{ inlineSize: width, blockSize: height }],
      contentRect: {
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        x: 0,
        y: 0,
      },
    } as unknown as ResizeObserverEntry;
    for (const inst of Array.from(roInstances)) {
      if (inst.targets.has(el)) {
        inst.cb([entry], {} as ResizeObserver);
      }
    }
  };

  return {
    animCalls,
    fireResize,
    isObserved: (el: Element) => roInstances.some((inst) => inst.targets.has(el)),
    clearAnimCalls: () => animCalls.clear(),
    restore: () => {
      window.ResizeObserver = origWinRO;
      globalThis.ResizeObserver = origGlobalRO;
      Element.prototype.animate = origElemAnimate;
      HTMLElement.prototype.animate = origHtmlAnimate;
    },
  };
}

function createHarness(options?: { config?: ApogeeConfig; surfaceRole?: SurfaceRole }) {
  let config = options?.config ?? makeDefaultConfig();
  const stateListeners = new Set<() => void>();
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
    surfaceRole: options?.surfaceRole ?? 'primary',
    locale: HOST_LOCALE_API,
    getConfig: () => config,
    patchConfig: () => {},
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics', 'console'],
    getDiagnostics: () => host.inspectDiagnostics(options?.surfaceRole ?? 'primary'),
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
      stateListeners.clear();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function buildCollapsedFloatingComposer(options?: { shelfOpen?: boolean; omitShelf?: boolean }) {
  const root = document.createElement('div');
  root.setAttribute('data-testid', 'aux-pane-floating-composer');
  root.setAttribute('data-mode', 'collapsed');
  root.className = 'agy-floating-composer-pill surface-composer';
  root.style.borderRadius = '20px';
  mockRect(root, { top: 812, left: 560, width: 480, height: 96 });

  let shelf: HTMLDivElement | null = null;
  if (!options?.omitShelf) {
    shelf = document.createElement('div');
    shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
    shelf.setAttribute('data-open', options?.shelfOpen === false ? 'false' : 'true');
    shelf.textContent = '2 files changed';
    mockRect(shelf, { top: 812, left: 560, width: 480, height: 32 });
    root.appendChild(shelf);
  }

  const card = document.createElement('div');
  card.className = 'surface-composer-card';
  card.style.position = 'static';
  card.style.borderRadius = '20px';
  card.textContent = 'Ask follow-up...';
  mockRect(card, { top: 844, left: 560, width: 480, height: 64 });
  root.appendChild(card);

  return { root, shell: root, shelf, card };
}

function buildExpandedFloatingComposer(options?: { shelfOpen?: boolean; omitShelf?: boolean }) {
  const root = document.createElement('div');
  root.setAttribute('data-testid', 'aux-pane-floating-composer');
  root.setAttribute('data-mode', 'expanded');
  root.className = 'agy-floating-composer-expanded';
  mockRect(root, { top: 720, left: 460, width: 680, height: 196 });

  const shell = document.createElement('div');
  shell.className = 'surface-composer flex flex-col';
  shell.style.borderRadius = '20px';
  mockRect(shell, { top: 720, left: 460, width: 680, height: 196 });

  const wrapperDiv = document.createElement('div');
  wrapperDiv.className = 'flex flex-col';
  mockRect(wrapperDiv, { top: 720, left: 460, width: 680, height: 196 });

  let shelf: HTMLDivElement | null = null;
  if (!options?.omitShelf) {
    shelf = document.createElement('div');
    shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
    shelf.setAttribute('data-open', options?.shelfOpen === false ? 'false' : 'true');
    shelf.textContent = 'Review changes';
    mockRect(shelf, { top: 720, left: 460, width: 680, height: 36 });
    wrapperDiv.appendChild(shelf);
  }

  const card = document.createElement('div');
  card.className = 'surface-composer-card';
  card.style.position = 'static';
  card.style.borderRadius = '20px';
  card.textContent = 'Expanded floating composer input';
  mockRect(card, { top: 756, left: 460, width: 680, height: 160 });

  wrapperDiv.appendChild(card);
  shell.appendChild(wrapperDiv);
  root.appendChild(shell);

  return { root, shell, wrapperDiv, shelf, card };
}

function mountWorkbenchWithAuxSplit(options?: {
  withFloatingPresence?: boolean;
  floatingVisible?: boolean;
  withToolbar?: boolean;
}) {
  const shell = document.createElement('div');
  shell.className = 'agy-shell';

  const insetShell = document.createElement('div');
  insetShell.className = 'agy-inset-shell';
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = document.createElement('div');
  sidebarNav.setAttribute('role', 'navigation');
  sidebarNav.className = 'bg-sidebar';
  mockRect(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = document.createElement('div');
  sheet.className = 'agy-sheet';
  mockRect(sheet, { top: 0, left: 281, width: 1319, height: 960 });

  const auxSplit = document.createElement('div');
  auxSplit.setAttribute('data-testid', 'aux-pane-split');
  mockRect(auxSplit, { top: 0, left: 281, width: 1319, height: 960 });

  const mainPane = document.createElement('div');
  mainPane.className = 'flex flex-col';
  mockRect(mainPane, { top: 0, left: 281, width: 660, height: 960 });

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 281, width: 660, height: 46 });

  let toolbar: HTMLDivElement | null = null;
  if (options?.withToolbar !== false) {
    toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    moreBtn.textContent = '⋮';
    const overviewBtn = document.createElement('button');
    overviewBtn.setAttribute('data-testid', 'toggle-overview');
    overviewBtn.textContent = '≡';
    toolbar.append(moreBtn, overviewBtn);
    header.appendChild(toolbar);
  }

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 281, width: 660, height: 914 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  convView.appendChild(autoScroll);

  const dockedComposerOuter = document.createElement('div');
  dockedComposerOuter.className = 'surface-composer relative flex flex-col';
  mockRect(dockedComposerOuter, { top: 820, left: 320, width: 580, height: 84 });

  const dockedComposerCard = document.createElement('div');
  dockedComposerCard.className = 'surface-composer-card';
  dockedComposerCard.style.borderRadius = '20px';
  mockRect(dockedComposerCard, { top: 820, left: 320, width: 580, height: 84 });
  dockedComposerOuter.appendChild(dockedComposerCard);

  mainBody.append(convView, dockedComposerOuter);
  mainPane.append(header, mainBody);

  const sidePane = document.createElement('div');
  sidePane.className = 'flex flex-col relative';
  mockRect(sidePane, { top: 0, left: 941, width: 659, height: 960 });

  const sidePanelBody = document.createElement('div');
  sidePanelBody.setAttribute('data-side-panel-body', '');
  mockRect(sidePanelBody, { top: 46, left: 941, width: 659, height: 914 });
  sidePane.appendChild(sidePanelBody);

  let presence: HTMLDivElement | null = null;
  let floating: ReturnType<typeof buildCollapsedFloatingComposer> | null = null;
  if (options?.withFloatingPresence !== false) {
    const visible = options?.floatingVisible === true;
    presence = document.createElement('div');
    presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
    presence.setAttribute('data-visible', visible ? 'true' : 'false');
    presence.className = 'agy-floating-composer-presence';
    presence.style.opacity = visible ? '1' : '0';
    mockRect(presence, { top: 812, left: 560, width: 480, height: 96 });

    floating = buildCollapsedFloatingComposer({ shelfOpen: true });
    presence.appendChild(floating.root);
    sidePane.appendChild(presence);
  }

  auxSplit.append(mainPane, sidePane);
  sheet.appendChild(auxSplit);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return {
    shell,
    insetShell,
    sidebarNav,
    sheet,
    auxSplit,
    mainPane,
    header,
    toolbar,
    mainBody,
    convView,
    autoScroll,
    dockedComposerOuter,
    dockedComposerCard,
    sidePane,
    sidePanelBody,
    presence,
    floating,
  };
}

function getOwnLeafPlate(hostEl: HTMLElement): HTMLElement | null {
  return hostEl.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
}

function assertZeroNestedGlass(): void {
  const allAttached = Array.from(
    document.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]')
  );
  for (const el of allAttached) {
    let cur = el.parentElement;
    while (cur) {
      expect(
        cur.getAttribute('data-apogee-glass-attached'),
        `Nested [data-apogee-glass-attached="1"] detected inside ancestor <${cur.tagName.toLowerCase()} class="${cur.className}">`
      ).toBeNull();
      cur = cur.parentElement;
    }
  }
}

function collectAllApogeeAttributes(): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: el.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

async function flushMicrotasks(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('Maximized-Pane Floating Composer, Leaf-Plate Anti-Escape, Split-Transition Deferral & Console Short-Circuit (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1600, 960);
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.useRealTimers();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    for (const el of Array.from(document.documentElement.children)) {
      if (el !== document.head && el !== document.body) el.remove();
    }
  });

  function trackAc(): AbortController {
    const ac = new AbortController();
    activeControllers.push(ac);
    return ac;
  }

  function trackHarness(opts?: Parameters<typeof createHarness>[0]) {
    const h = createHarness(opts);
    activeHarnesses.push(h);
    return h;
  }

  describe('1. Unified Maximized-Pane Floating Composer Soft Glass & Zero-Flash Presence', () => {
    it('stamps presence on mount before reveal (0-rAF microtask fast-path), attaches leaf-plate in 0 rAFs on data-visible="true" at Frame-0 opacity: 0, disables SmoothHeight in collapsed & expanded modes, handles wrapper-nested shelf, collapses cleanly without escaped plates, and cleans up on stage disable', async () => {
      const resizeHarness = installControlledResizeAndAnimate();
      try {
        const dom = mountWorkbenchWithAuxSplit({ withFloatingPresence: true, floatingVisible: false });
        const presence = dom.presence!;
        const collapsed = dom.floating!;

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Presence already mounted with data-visible="false" MUST already be stamped before reveal.
        expect(presence.getAttribute('data-apogee-floating-presence')).toBe('1');
        expect(presence.getAttribute('data-visible')).toBe('false');

        // Dynamically inserted hidden presence wrapper MUST get stamped in 0 rAFs (zero-reflow microtask fast-path before reveal).
        const dynamicPresence = document.createElement('div');
        dynamicPresence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
        dynamicPresence.setAttribute('data-visible', 'false');
        dynamicPresence.className = 'agy-floating-composer-presence';
        dynamicPresence.style.opacity = '0';
        mockRect(dynamicPresence, { top: 812, left: 560, width: 480, height: 96 });
        dom.sidePane.appendChild(dynamicPresence);
        await flushMicrotasks();
        expect(dynamicPresence.getAttribute('data-apogee-floating-presence')).toBe('1');
        dynamicPresence.remove();
        await flushMicrotasks();
        raf!.flushAll();

        // Flip data-visible="true" while KEEPING native inline opacity: 0 (simulating Frame 0 of CSS fade).
        expect(presence.style.opacity).toBe('0');
        presence.setAttribute('data-visible', 'true');

        // ZERO rAF ticks! Microtask fast-path ONLY!
        await flushMicrotasks();

        expect(presence.getAttribute('data-apogee-floating-presence')).toBe('1');
        expect(collapsed.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
        expect(collapsed.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(collapsed.shell.getAttribute('data-apogee-glass-role')).toBe('composer');
        expect(collapsed.shell.getAttribute('data-apogee-leaf-host-static')).toBe('1');
        expect(collapsed.card.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
        expect(collapsed.card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(collapsed.card)).toBeNull();
        expect(collapsed.shelf!.getAttribute('data-apogee-floating-shelf')).toBe('1');

        const collapsedPlate = getOwnLeafPlate(collapsed.shell);
        expect(collapsedPlate).not.toBeNull();
        expect(collapsedPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(collapsed.shell.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
        assertZeroNestedGlass();

        // Settle and verify SmoothHeight is strictly DISABLED on collapsed floating composer
        raf!.flushAll();
        // Sanity check: confirm our ControlledRO + animate spy DOES capture SmoothHeight on docked composer card
        resizeHarness.fireResize(dom.dockedComposerCard, 580, 84);
        resizeHarness.fireResize(collapsed.shell, 480, 96);
        resizeHarness.clearAnimCalls();

        resizeHarness.fireResize(dom.dockedComposerCard, 580, 144);
        expect(
          (resizeHarness.animCalls.get(dom.dockedComposerCard) ?? []).length,
          'sanity check: docked composer card should trigger SmoothHeight on height change'
        ).toBeGreaterThanOrEqual(1);

        resizeHarness.clearAnimCalls();
        resizeHarness.fireResize(collapsed.shell, 480, 148);
        resizeHarness.fireResize(collapsed.shell, 480, 96);
        expect(resizeHarness.animCalls.get(collapsed.shell) ?? []).toHaveLength(0);
        expect(resizeHarness.animCalls.get(collapsed.card) ?? []).toHaveLength(0);

        // Switch to EXPANDED mode:
        // [data-testid="aux-pane-floating-composer"][data-mode="expanded"].agy-floating-composer-expanded
        // > .surface-composer > wrapper div > [data-testid="aux-pane-floating-composer-shelf"][data-open="true"] + .surface-composer-card
        const expanded = buildExpandedFloatingComposer({ shelfOpen: true });
        presence.replaceChildren(expanded.root);
        await flushMicrotasks();

        // Unified `.surface-composer` shell mounts leaf-plate (NOT outer `.agy-floating-composer-expanded`, NOT inner `.surface-composer-card`)
        expect(expanded.root.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(expanded.root)).toBeNull();

        expect(expanded.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
        expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(expanded.shell.getAttribute('data-apogee-glass-role')).toBe('composer');
        expect(expanded.shell.getAttribute('data-apogee-leaf-host-static')).toBe('1');

        const expandedPlate = getOwnLeafPlate(expanded.shell);
        expect(expandedPlate).not.toBeNull();
        expect(expandedPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(expanded.shell.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

        expect(expanded.card.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
        expect(expanded.card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(expanded.card)).toBeNull();

        // Shelf nested inside wrapper div STILL receives data-apogee-floating-shelf="1"
        expect(expanded.shelf!.parentElement).toBe(expanded.wrapperDiv);
        expect(expanded.shelf!.getAttribute('data-apogee-floating-shelf')).toBe('1');
        expect(presence.getAttribute('data-apogee-floating-presence')).toBe('1');
        assertZeroNestedGlass();

        // Verify SmoothHeight is strictly DISABLED on expanded floating composer
        raf!.flushAll();
        resizeHarness.fireResize(expanded.shell, 680, 196);
        resizeHarness.clearAnimCalls();
        resizeHarness.fireResize(expanded.shell, 680, 276);
        resizeHarness.fireResize(expanded.shell, 680, 180);
        expect(resizeHarness.animCalls.get(expanded.shell) ?? []).toHaveLength(0);
        expect(resizeHarness.animCalls.get(expanded.root) ?? []).toHaveLength(0);
        expect(resizeHarness.animCalls.get(expanded.card) ?? []).toHaveLength(0);

        // Collapse BACK to collapsed mode: verify plate stays strictly inside unified `.surface-composer` shell
        // with zero escaped plates and clean attributes on detached expanded nodes.
        const collapsedAgain = buildCollapsedFloatingComposer({ shelfOpen: true });
        presence.replaceChildren(collapsedAgain.root);
        await flushMicrotasks();
        raf!.flushAll();

        expect(collapsedAgain.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
        expect(collapsedAgain.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(collapsedAgain.shell.getAttribute('data-apogee-glass-role')).toBe('composer');
        expect(collapsedAgain.shell.getAttribute('data-apogee-leaf-host-static')).toBe('1');
        expect(collapsedAgain.card.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
        expect(collapsedAgain.card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(collapsedAgain.shelf!.getAttribute('data-apogee-floating-shelf')).toBe('1');
        expect(collapsedAgain.shell.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Strictly zero escaped plates anywhere on presence, sidePane, or inner card
        expect(getOwnLeafPlate(presence)).toBeNull();
        expect(getOwnLeafPlate(dom.sidePane)).toBeNull();
        expect(getOwnLeafPlate(collapsedAgain.card)).toBeNull();
        expect(presence.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Detached expanded shell, card, and shelf must be scrubbed clean
        expect(expanded.shell.getAttribute('data-apogee-floating-composer')).toBeNull();
        expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(expanded.card.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
        expect(expanded.shelf!.getAttribute('data-apogee-floating-shelf')).toBeNull();
        expect(getOwnLeafPlate(expanded.shell)).toBeNull();

        // Rapid visibility toggle false -> true keeps exactly 1 plate and clean state
        presence.setAttribute('data-visible', 'false');
        await flushMicrotasks();
        raf!.flushAll();
        presence.setAttribute('data-visible', 'true');
        await flushMicrotasks();
        expect(collapsedAgain.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
        expect(collapsedAgain.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(collapsedAgain.shell.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Disabling Stage (`source.kind = 'none'`) must scrub ALL floating-* & glass attrs cleanly
        const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        h.setConfig(disabledCfg);
        themeOpticsPlugin.onConfig?.(disabledCfg);
        raf!.flushAll();

        expect(presence.getAttribute('data-apogee-floating-presence')).toBeNull();
        expect(collapsedAgain.shell.getAttribute('data-apogee-floating-composer')).toBeNull();
        expect(collapsedAgain.shell.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(collapsedAgain.shell.getAttribute('data-apogee-leaf-host-static')).toBeNull();
        expect(collapsedAgain.card.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
        expect(collapsedAgain.shelf!.getAttribute('data-apogee-floating-shelf')).toBeNull();
        expect(getOwnLeafPlate(collapsedAgain.shell)).toBeNull();

        assertZeroNestedGlass();
      } finally {
        resizeHarness.restore();
      }
    });
  });

  describe('2. Transient Inline position: relative -> "" Healing Guard (Universal leaf-plate Anti-Escape)', () => {
    it('does NOT spuriously stamp data-apogee-leaf-host-static while inline position: relative is active on a bare .agy-floating-composer-pill card, and heals immediately when inline position clears to "" (static)', async () => {
      const dom = mountWorkbenchWithAuxSplit({ withFloatingPresence: false });

      // Legacy/bare `.agy-floating-composer-pill` (NO shelf, NO aux-pane-floating-composer testid)
      // simulating Antigravity's `prepareCollapse` Frame-0 inline `position: relative` on `.surface-composer-card`.
      const barePill = document.createElement('div');
      barePill.className = 'agy-floating-composer-pill surface-composer';
      mockRect(barePill, { top: 824, left: 560, width: 420, height: 64 });

      const bareCard = document.createElement('div');
      bareCard.className = 'surface-composer-card';
      bareCard.style.position = 'relative';
      bareCard.style.borderRadius = '20px';
      bareCard.textContent = 'Legacy pill composer';
      mockRect(bareCard, { top: 824, left: 560, width: 420, height: 64 });

      barePill.appendChild(bareCard);
      dom.sidePane.appendChild(barePill);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Leaf-plate mounts on bareCard (NOT barePill) and does NOT spuriously stamp static guard while inline relative is active
      expect(bareCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const plate = getOwnLeafPlate(bareCard);
      expect(plate).not.toBeNull();
      expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(getComputedStyle(bareCard).position).toBe('relative');
      expect(bareCard.getAttribute('data-apogee-leaf-host-static')).toBeNull();

      // Simulate `prepareCollapse` `onfinish`: clear inline position -> computed position reverts to static ('' in happy-dom)
      bareCard.style.position = '';
      expect(['', 'static']).toContain(getComputedStyle(bareCard).position);

      // Trigger a realistic DOM reconciliation pass (sibling/child mutation simulating React collapse commit,
      // NOT a settings `onConfig` push!) -> universal leaf-plate anti-escape guard MUST heal immediately!
      const collapseNote = document.createElement('span');
      collapseNote.textContent = 'collapsed';
      barePill.appendChild(collapseNote);
      await flushMicrotasks();
      raf!.flushAll();

      expect(bareCard.getAttribute('data-apogee-leaf-host-static')).toBe('1');
      expect(getOwnLeafPlate(bareCard)).toBe(plate);
      expect(getOwnLeafPlate(barePill)).toBeNull();
      expect(getOwnLeafPlate(dom.sidePane)).toBeNull();

      // Also verify the universal guard heals a unified floating composer shell whose transient inline
      // `position: relative` clears back to `""` on collapse/settle via reconciliation pass!
      const presence = document.createElement('div');
      presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
      presence.setAttribute('data-visible', 'true');
      presence.className = 'agy-floating-composer-presence';
      mockRect(presence, { top: 720, left: 460, width: 680, height: 196 });

      const expanded = buildExpandedFloatingComposer({ shelfOpen: true });
      expanded.shell.style.position = 'relative';
      presence.appendChild(expanded.root);
      dom.sidePane.appendChild(presence);
      await flushMicrotasks();
      raf!.flushAll();

      expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(expanded.shell.getAttribute('data-apogee-leaf-host-static')).toBeNull();

      expanded.shell.style.position = '';
      expect(['', 'static']).toContain(getComputedStyle(expanded.shell).position);
      const settleBadge = document.createElement('span');
      expanded.shell.appendChild(settleBadge);
      await flushMicrotasks();
      raf!.flushAll();

      expect(expanded.shell.getAttribute('data-apogee-leaf-host-static')).toBe('1');
      expect(getOwnLeafPlate(expanded.shell)).not.toBeNull();
      assertZeroNestedGlass();

      // Zero-residue teardown must scrub `data-apogee-leaf-host-static`
      ac.abort();
      expect(bareCard.getAttribute('data-apogee-leaf-host-static')).toBeNull();
      expect(expanded.shell.getAttribute('data-apogee-leaf-host-static')).toBeNull();
      expect(collectAllApogeeAttributes()).toEqual([]);
    });
  });

  describe('3. Non-Nested Floating / & @ Mention Popover Coexistence Inside Expanded Floating Composer', () => {
    it('grants non-nested leaf-plate Soft Glass in 0 rAFs to [role="listbox"][data-mention-menu] mounted inside expanded floating composer while strictly REJECTING inline non-overlay cards planted inside it', async () => {
      const dom = mountWorkbenchWithAuxSplit({ withFloatingPresence: true, floatingVisible: true });
      const presence = dom.presence!;

      const expanded = buildExpandedFloatingComposer({ shelfOpen: true });
      presence.replaceChildren(expanded.root);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(expanded.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
      expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      const composerPlate = getOwnLeafPlate(expanded.shell);
      expect(composerPlate).not.toBeNull();
      expect(composerPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');

      // Dynamically mount `/` & `@` mention popover as a DOM child of `.surface-composer`
      const mentionMenu = document.createElement('div');
      mentionMenu.setAttribute('role', 'listbox');
      mentionMenu.setAttribute('data-mention-menu', '');
      mentionMenu.className = 'bottom-full rounded-2xl bg-card';
      mentionMenu.style.borderRadius = '16px';
      mockRect(mentionMenu, { top: 500, left: 460, width: 340, height: 210 });
      for (const item of ['/plan', '/review', '@ARCHITECTURE.md']) {
        const opt = document.createElement('div');
        opt.setAttribute('role', 'option');
        opt.textContent = item;
        mentionMenu.appendChild(opt);
      }

      // Adversarially plant inline non-overlay cards inside the floating composer (both shell & card)
      const plantedBubble = document.createElement('div');
      plantedBubble.setAttribute('data-testid', 'user-message-bubble');
      plantedBubble.className = 'agy-user-bubble rounded-2xl';
      plantedBubble.textContent = 'Planted inline bubble';
      mockRect(plantedBubble, { top: 760, left: 480, width: 260, height: 48 });

      const plantedBubbleInCard = document.createElement('div');
      plantedBubbleInCard.setAttribute('data-testid', 'user-message-bubble');
      plantedBubbleInCard.className = 'agy-user-bubble rounded-2xl';
      plantedBubbleInCard.textContent = 'Planted inline bubble inside card';
      mockRect(plantedBubbleInCard, { top: 770, left: 490, width: 240, height: 40 });
      expanded.card.appendChild(plantedBubbleInCard);

      const plantedChangedFiles = document.createElement('div');
      plantedChangedFiles.setAttribute('data-testid', 'changed-files-card');
      plantedChangedFiles.className = 'rounded-xl';
      plantedChangedFiles.textContent = 'Planted changed files';
      mockRect(plantedChangedFiles, { top: 816, left: 480, width: 300, height: 60 });

      const plantedArtifact = document.createElement('div');
      plantedArtifact.setAttribute('data-testid', 'artifact-card');
      plantedArtifact.className = 'rounded-xl';
      plantedArtifact.textContent = 'Planted artifact card';
      mockRect(plantedArtifact, { top: 840, left: 480, width: 300, height: 50 });

      const bareMention = document.createElement('div');
      bareMention.setAttribute('data-mention-menu', '');
      bareMention.textContent = 'Bare non-listbox mention';
      mockRect(bareMention, { top: 740, left: 780, width: 160, height: 40 });

      expanded.shell.append(mentionMenu, plantedBubble, plantedChangedFiles, plantedArtifact, bareMention);

      // Flush microtasks ONLY (ZERO rAF!) -> mention menu attaches synchronously before first paint
      await flushMicrotasks();

      expect(mentionMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(mentionMenu.getAttribute('data-apogee-glass-role')).toBe('popover');
      const mentionPlate = getOwnLeafPlate(mentionMenu);
      expect(mentionPlate).not.toBeNull();
      expect(mentionPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(composerPlate!.contains(mentionPlate!)).toBe(false);
      expect(mentionPlate!.contains(composerPlate!)).toBe(false);

      // Flush rAFs to confirm full reconciliation keeps mentionMenu non-nested & rejects all planted inline cards
      raf!.flushAll();

      expect(mentionMenu.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(mentionMenu)).toBe(mentionPlate);
      expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(expanded.shell)).toBe(composerPlate);

      for (const rejected of [
        plantedBubble,
        plantedBubbleInCard,
        plantedChangedFiles,
        plantedArtifact,
        bareMention,
      ]) {
        expect(rejected.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(rejected.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(rejected.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        expect(getOwnLeafPlate(rejected)).toBeNull();
      }

      assertZeroNestedGlass();

      // Unmounting mentionMenu cleans up with zero residue while floating composer stays intact
      mentionMenu.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(mentionMenu.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(mentionMenu)).toBeNull();
      expect(expanded.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(expanded.shell)).toBe(composerPlate);
      assertZeroNestedGlass();
    });
  });

  describe('4. Auxiliary Split Transition (data-split-transition) Deferral, Region A Skip, Console Short-Circuit & Zero-Residue Cleanup', () => {
    it('defers full schedulePrimarySync() scans during maximizing & restoring bursts while keeping 0-rAF floating composer reveal active, runs exactly 1 catch-up scan on settle, fires 650ms safety fallback once, and cancels cleanly on ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const resizeHarness = installControlledResizeAndAnimate();
      try {
        const dom = mountWorkbenchWithAuxSplit({ withFloatingPresence: true, floatingVisible: false });
        const presence = dom.presence!;
        const collapsed = dom.floating!;

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();

        const scrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
        const sidebarFadeSpy = vi.spyOn(h.host, 'collectSidebarRowFades');
        const backdropClearSpy = vi.spyOn(h.host, 'collectCanvasBackdropClearTargets');
        const regionAFrameSpy = vi.spyOn(h.host, 'measureRegionAFrame');

        themeOpticsPlugin.mount(h.ctx, ac.signal);
        await flushMicrotasks();
        raf!.flushAll();

        // Confirm initial mount settled and spies observed baseline calls
        expect(scrimSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(regionAFrameSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

        const clearAllSpies = () => {
          scrimSpy.mockClear();
          sidebarFadeSpy.mockClear();
          backdropClearSpy.mockClear();
          regionAFrameSpy.mockClear();
        };

        // Outside transition: spurious ResizeObserver on `.agy-sheet` with unchanged RegionAFrame
        // MUST skip full collector scans, while a genuine RegionAFrame change DOES re-sync.
        clearAllSpies();
        resizeHarness.fireResize(dom.sheet, 1319, 960, 0, 281);
        await flushMicrotasks();
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);

        // Genuine sidebar width change (280 -> 240) triggers RegionAFrame re-measurement cleanly
        clearAllSpies();
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 240, height: 960 });
        resizeHarness.fireResize(dom.sheet, 1359, 960, 0, 241);
        await flushMicrotasks();
        raf!.flushAll();
        expect(regionAFrameSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        // Restore sidebar/sheet geometry for transition tests
        mockRect(dom.sidebarNav, { top: 0, left: 0, width: 280, height: 960 });
        resizeHarness.fireResize(dom.sheet, 1319, 960, 0, 281);
        await flushMicrotasks();
        raf!.flushAll();

        // --- Phase A: data-split-transition="maximizing" ---
        clearAllSpies();
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();

        // 10 diff-line childList mutations inside [data-side-panel-body]
        for (let i = 0; i < 10; i += 1) {
          const line = document.createElement('div');
          line.className = 'diff-line';
          line.textContent = `+ diff line ${i}`;
          dom.sidePanelBody.appendChild(line);
        }
        // 5 ResizeObserver events on auxSplit.lastElementChild (sidePane)
        expect(dom.auxSplit.lastElementChild).toBe(dom.sidePane);
        for (let step = 1; step <= 5; step += 1) {
          const w = 659 + step * 120;
          resizeHarness.fireResize(dom.sidePane, w, 960, 0, 1600 - w);
        }
        // Spurious ResizeObserver on `.agy-sheet` with unchanged RegionAFrame
        resizeHarness.fireResize(dom.sheet, 1319, 960, 0, 281);

        await flushMicrotasks();
        raf!.flushAll();

        // STRICT INVARIANT: 0 full schedulePrimarySync() scans during active transition!
        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);

        // Meanwhile, floating-composer `data-visible="true"` reveal AND portal popup mounts STILL attach synchronously in 0 rAFs!
        presence.setAttribute('data-visible', 'true');
        const portal = document.createElement('div');
        portal.setAttribute('data-base-ui-portal', '');
        const popup = document.createElement('div');
        popup.setAttribute('role', 'listbox');
        popup.setAttribute('data-select-popup', '');
        popup.setAttribute('data-open', '');
        popup.className = 'agy-overlay surface-glass rounded-lg';
        mockRect(popup, { top: 140, left: 920, width: 180, height: 120 });
        portal.appendChild(popup);
        document.body.appendChild(portal);

        await flushMicrotasks();

        expect(collapsed.shell.getAttribute('data-apogee-floating-composer')).toBe('1');
        expect(collapsed.shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(collapsed.shell.getAttribute('data-apogee-glass-role')).toBe('composer');
        expect(getOwnLeafPlate(collapsed.shell)?.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(collapsed.card.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
        expect(collapsed.shelf!.getAttribute('data-apogee-floating-shelf')).toBe('1');
        expect(popup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(popup)?.getAttribute('data-apogee-glass-attached')).toBe('1');

        // Still 0 full collector scans while transition remains active!
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);

        portal.remove();

        // Remove data-split-transition -> EXACTLY 1 single catch-up schedulePrimarySync() runs!
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(scrimSpy).toHaveBeenCalledTimes(1);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(1);
        expect(backdropClearSpy).toHaveBeenCalledTimes(1);

        // --- Phase B: data-split-transition="restoring" (including rapid maximizing -> restoring handoff) ---
        clearAllSpies();
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();
        dom.auxSplit.setAttribute('data-split-transition', 'restoring');
        await flushMicrotasks();

        for (let i = 0; i < 10; i += 1) {
          const line = document.createElement('div');
          line.className = 'diff-line';
          line.textContent = `- restore line ${i}`;
          dom.sidePanelBody.appendChild(line);
        }
        for (let step = 1; step <= 5; step += 1) {
          const w = 1259 - step * 120;
          resizeHarness.fireResize(dom.sidePane, w, 960, 0, 1600 - w);
        }
        resizeHarness.fireResize(dom.sheet, 1319, 960, 0, 281);

        await flushMicrotasks();
        raf!.flushAll();

        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);

        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(scrimSpy).toHaveBeenCalledTimes(1);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(1);
        expect(backdropClearSpy).toHaveBeenCalledTimes(1);

        // --- Phase C: 650ms safety fallback timer if data-split-transition is never removed ---
        clearAllSpies();
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();

        const stuckLine = document.createElement('div');
        stuckLine.textContent = 'stuck transition mutation';
        dom.sidePanelBody.appendChild(stuckLine);
        resizeHarness.fireResize(dom.sidePane, 1100, 960, 0, 500);
        await flushMicrotasks();
        raf!.flushAll();

        expect(scrimSpy).toHaveBeenCalledTimes(0);

        // Just before 650ms: still deferred
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);

        // Past 650ms: safety fallback fires catch-up sync ONCE
        vi.advanceTimersByTime(60);
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(1);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(1);
        expect(backdropClearSpy).toHaveBeenCalledTimes(1);

        // Does NOT repeatedly fire in a timer loop
        vi.advanceTimersByTime(2000);
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(1);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(1);
        expect(backdropClearSpy).toHaveBeenCalledTimes(1);

        // Clear attribute cleanly before Phase D
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        // --- Phase D: ac.abort() cancels pending 650ms fallback timer with zero post-abort calls & zero residue ---
        clearAllSpies();
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();
        const abortLine = document.createElement('div');
        abortLine.textContent = 'pending before abort';
        dom.sidePanelBody.appendChild(abortLine);
        resizeHarness.fireResize(dom.sidePane, 1200, 960, 0, 400);
        await flushMicrotasks();
        raf!.flushAll();
        expect(scrimSpy).toHaveBeenCalledTimes(0);

        ac.abort();

        // Zero residual data-apogee-floating-* (or any data-apogee-*) attributes or owned DOM nodes!
        expect(presence.getAttribute('data-apogee-floating-presence')).toBeNull();
        expect(collapsed.shell.getAttribute('data-apogee-floating-composer')).toBeNull();
        expect(collapsed.shelf!.getAttribute('data-apogee-floating-shelf')).toBeNull();
        expect(collapsed.card.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
        expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        // Advancing timers past 650ms & mutating DOM post-abort MUST produce 0 calls and 0 residue
        vi.advanceTimersByTime(2000);
        raf!.flushAll();
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(scrimSpy).toHaveBeenCalledTimes(0);
        expect(sidebarFadeSpy).toHaveBeenCalledTimes(0);
        expect(backdropClearSpy).toHaveBeenCalledTimes(0);
        expect(collectAllApogeeAttributes()).toEqual([]);
      } finally {
        resizeHarness.restore();
      }
    });

    it('consolePlugin embedded trigger observer ignores unrelated deep childList mutations inside [data-side-panel-body] while embeddedBtn stays connected (0 getTitleBarActionAnchor rescans) and re-attaches immediately when titlebar toolbar or button is detached', async () => {
      const dom = mountWorkbenchWithAuxSplit({ withFloatingPresence: false, withToolbar: true });
      const initialToolbar = dom.toolbar!;

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();

      const anchorSpy = vi.spyOn(h.host, 'getTitleBarActionAnchor');
      consolePlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf!.flushAll();

      const embeddedBtn = initialToolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(embeddedBtn).not.toBeNull();
      expect(embeddedBtn!.isConnected).toBe(true);
      expect(embeddedBtn!.textContent).toBe('A');

      anchorSpy.mockClear();

      // Burst of 20 unrelated deep childList mutations inside [data-side-panel-body]
      // (both at rest and during active data-split-transition)
      const diffContainer = document.createElement('div');
      dom.sidePanelBody.appendChild(diffContainer);
      for (let i = 0; i < 10; i += 1) {
        const row = document.createElement('div');
        const span = document.createElement('span');
        span.textContent = `diff hunk ${i}`;
        row.appendChild(span);
        diffContainer.appendChild(row);
      }
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      for (let i = 0; i < 10; i += 1) {
        const row = document.createElement('div');
        row.textContent = `transition diff hunk ${i}`;
        diffContainer.appendChild(row);
      }

      await flushMicrotasks();
      raf!.flushAll();

      // STRICT SHORT-CIRCUIT: 0 getTitleBarActionAnchor rescans while embeddedBtn stays connected!
      expect(anchorSpy).toHaveBeenCalledTimes(0);
      expect(embeddedBtn!.isConnected).toBe(true);
      expect(initialToolbar.querySelector('[data-apogee-trigger="1"]')).toBe(embeddedBtn);

      // Case A: React detaches only the embedded button inside the existing toolbar -> immediate re-attach!
      dom.auxSplit.removeAttribute('data-split-transition');
      embeddedBtn!.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(anchorSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      const restoredBtn = initialToolbar.querySelector<HTMLButtonElement>('[data-apogee-trigger="1"]');
      expect(restoredBtn).not.toBeNull();
      expect(restoredBtn!.isConnected).toBe(true);

      // Case B: React replaces/detaches the entire titlebar toolbar -> immediate re-attach into replacement toolbar!
      anchorSpy.mockClear();
      initialToolbar.remove();

      const replacementToolbar = document.createElement('div');
      replacementToolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const newMoreBtn = document.createElement('button');
      newMoreBtn.setAttribute('data-testid', 'titlebar-more-actions');
      newMoreBtn.textContent = '⋮';
      replacementToolbar.appendChild(newMoreBtn);
      dom.header.appendChild(replacementToolbar);

      await flushMicrotasks();
      raf!.flushAll();

      expect(anchorSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      const reattachedBtn = replacementToolbar.querySelector<HTMLButtonElement>(
        '[data-apogee-trigger="1"]'
      );
      expect(reattachedBtn).not.toBeNull();
      expect(reattachedBtn!.isConnected).toBe(true);
      expect(reattachedBtn!.textContent).toBe('A');
      expect(Array.from(replacementToolbar.children)).toEqual([newMoreBtn, reattachedBtn]);

      // Zero-residue teardown & zero post-abort rescans
      anchorSpy.mockClear();
      ac.abort();
      expect(document.querySelector('[data-apogee-trigger="1"]')).toBeNull();
      replacementToolbar.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(anchorSpy).toHaveBeenCalledTimes(0);
    });
  });

  describe('5. CSS Contract (theme.css raw & LightningCSS-minified)', () => {
    it('enforces zero border-radius / zero raw host selectors, locks floating presence opacity: 1 !important, forwards opacity strictly to non-leaf-plate children, honors motion=off, draws open shelf 1px hairline border-bottom, and enforces leaf-host-static relative positioning', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      // Hard architectural CSS boundary invariants
      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        expect(css.length, `${label}: CSS must be non-empty`).toBeGreaterThan(500);
        expect(css, `${label}: zero border-radius declarations allowed`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: zero raw data-testid selectors allowed`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero raw .agy- class selectors allowed`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: zero @keyframes allowed`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: zero @property allowed`).not.toMatch(/@property\b/i);
        expect(css, `${label}: zero legacy backdrop-filter: blur(...)`).not.toMatch(
          /backdrop-filter\s*:\s*blur\(/i
        );
      }

      const extractRules = (css: string): Array<{ selector: string; body: string }> => {
        const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
        const out: Array<{ selector: string; body: string }> = [];
        let m: RegExpExecArray | null;
        while ((m = ruleRe.exec(css)) !== null) {
          out.push({ selector: m[1].trim(), body: m[2].trim() });
        }
        return out;
      };

      // Build real DOM probe tree to verify selectors actually match in both raw & minified CSS
      document.documentElement.setAttribute('data-apogee-active', '1');
      document.documentElement.setAttribute('data-apogee-stage-active', '1');

      const presenceProbe = document.createElement('div');
      presenceProbe.setAttribute('data-apogee-floating-presence', '1');
      presenceProbe.setAttribute('data-visible', 'false');

      const shellProbe = document.createElement('div');
      shellProbe.setAttribute('data-apogee-floating-composer', '1');
      shellProbe.setAttribute('data-apogee-glass-host', 'leaf-plate');
      shellProbe.setAttribute('data-apogee-leaf-host-static', '1');

      const plateProbe = document.createElement('div');
      plateProbe.setAttribute('data-apogee-glass-plate', '1');

      const shelfOpenProbe = document.createElement('div');
      shelfOpenProbe.setAttribute('data-apogee-floating-shelf', '1');
      shelfOpenProbe.setAttribute('data-open', 'true');

      const shelfClosedProbe = document.createElement('div');
      shelfClosedProbe.setAttribute('data-apogee-floating-shelf', '1');
      shelfClosedProbe.setAttribute('data-open', 'false');

      const nestedOverlayProbe = document.createElement('div');
      nestedOverlayProbe.setAttribute('data-apogee-glass-host', 'leaf-plate');

      shellProbe.append(plateProbe, shelfOpenProbe, shelfClosedProbe, nestedOverlayProbe);
      presenceProbe.appendChild(shellProbe);
      document.body.appendChild(presenceProbe);

      const safeMatches = (el: Element, selector: string): boolean => {
        try {
          return el.matches(selector);
        } catch {
          return false;
        }
      };

      try {
        for (const [label, css] of [
          ['raw', rawNoComments],
          ['minified', minified],
        ] as const) {
          const rules = extractRules(css);

          // 1. [data-apogee-floating-presence='1'] locks opacity: 1 !important, will-change: auto !important,
          //    and declares explicit 2-property transform + 0s-duration visibility transition (never opacity)
          const presenceLockRules = rules.filter(
            (r) =>
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              /opacity\s*:\s*1\s*!important/i.test(r.body) &&
              /will-change\s*:\s*auto\s*!important/i.test(r.body) &&
              /transition\s*:[^;]*transform[^;]*visibility\s+0s\s+linear[^;]*!important/i.test(
                r.body
              ) &&
              !/transition\s*:[^;]*opacity/i.test(r.body) &&
              safeMatches(presenceProbe, r.selector)
          );
          expect(
            presenceLockRules.length,
            `${label}: [data-apogee-floating-presence='1'] must lock opacity: 1 !important, will-change: auto !important, and explicit transform + 0s visibility transition`
          ).toBeGreaterThanOrEqual(1);

          // 2. Opacity forwarding on data-visible="false" strictly to `leaf-plate > :not([data-apogee-glass-host='leaf-plate'])`
          presenceProbe.setAttribute('data-visible', 'false');
          const hiddenForwardRules = rules.filter(
            (r) =>
              /opacity\s*:\s*0\s*!important/i.test(r.body) &&
              safeMatches(plateProbe, r.selector) &&
              !safeMatches(nestedOverlayProbe, r.selector)
          );
          expect(
            hiddenForwardRules.length,
            `${label}: missing hidden opacity: 0 !important forwarding to non-leaf-plate children`
          ).toBeGreaterThanOrEqual(1);

          // 3. Opacity forwarding on data-visible="true" strictly to `leaf-plate > :not([data-apogee-glass-host='leaf-plate'])`
          presenceProbe.setAttribute('data-visible', 'true');
          const visibleForwardRules = rules.filter(
            (r) =>
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              /opacity\s*:\s*1(?:\s*!important)?(?:\s*;|$)/i.test(r.body) &&
              safeMatches(plateProbe, r.selector) &&
              !safeMatches(nestedOverlayProbe, r.selector)
          );
          expect(
            visibleForwardRules.length,
            `${label}: missing visible opacity: 1 forwarding to non-leaf-plate children`
          ).toBeGreaterThanOrEqual(1);

          // 4. [data-apogee-motion='off'] disables transitions on both presence wrapper & forwarded children
          document.documentElement.setAttribute('data-apogee-motion', 'off');
          const motionOffPresenceRules = rules.filter(
            (r) =>
              /\[data-apogee-motion=['"]?off['"]?\]/.test(r.selector) &&
              /transition\s*:\s*none\s*!important/i.test(r.body) &&
              safeMatches(presenceProbe, r.selector)
          );
          const motionOffChildRules = rules.filter(
            (r) =>
              /\[data-apogee-motion=['"]?off['"]?\]/.test(r.selector) &&
              /transition\s*:\s*none\s*!important/i.test(r.body) &&
              safeMatches(plateProbe, r.selector) &&
              !safeMatches(nestedOverlayProbe, r.selector)
          );
          expect(
            motionOffPresenceRules.length,
            `${label}: missing [data-apogee-motion='off'] transition: none !important on floating presence`
          ).toBeGreaterThanOrEqual(1);
          expect(
            motionOffChildRules.length,
            `${label}: missing [data-apogee-motion='off'] transition: none !important on forwarded leaf-plate children`
          ).toBeGreaterThanOrEqual(1);
          document.documentElement.removeAttribute('data-apogee-motion');

          // 5. [data-apogee-floating-composer='1'] keeps padding: 0 !important
          const composerFlushRules = rules.filter(
            (r) =>
              /padding\s*:\s*0(?:px)?\s*!important/i.test(r.body) &&
              safeMatches(shellProbe, r.selector)
          );
          expect(
            composerFlushRules.length,
            `${label}: [data-apogee-floating-composer='1'] must set padding: 0 !important`
          ).toBeGreaterThanOrEqual(1);

          // 6. [data-apogee-floating-shelf='1'][data-open='true'] draws 1px hairline border-bottom
          const shelfHairlineRules = rules.filter(
            (r) =>
              /border-bottom\s*:\s*1px\s+solid\s+var\(--apogee-hairline\)\s*!important/i.test(r.body) &&
              safeMatches(shelfOpenProbe, r.selector) &&
              !safeMatches(shelfClosedProbe, r.selector)
          );
          expect(
            shelfHairlineRules.length,
            `${label}: [data-apogee-floating-shelf='1'][data-open='true'] must draw border-bottom: 1px solid var(--apogee-hairline) !important`
          ).toBeGreaterThanOrEqual(1);

          // 7. Universal leaf-plate anti-escape rule: [data-apogee-leaf-host-static='1'] sets position: relative !important
          const staticGuardRules = rules.filter(
            (r) =>
              /position\s*:\s*relative\s*!important/i.test(r.body) &&
              safeMatches(shellProbe, r.selector)
          );
          expect(
            staticGuardRules.length,
            `${label}: [data-apogee-leaf-host-static='1'] must enforce position: relative !important`
          ).toBeGreaterThanOrEqual(1);
        }
      } finally {
        presenceProbe.remove();
        document.documentElement.removeAttribute('data-apogee-active');
        document.documentElement.removeAttribute('data-apogee-stage-active');
        document.documentElement.removeAttribute('data-apogee-motion');
      }
    });
  });
});
