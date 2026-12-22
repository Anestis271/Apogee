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
import themeOpticsPlugin from '../index';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface ParsedCssRule {
  readonly selector: string;
  readonly body: string;
  readonly atStack: readonly string[];
}

/**
 * Brace-aware CSS rule extractor that preserves the enclosing `@container` / `@supports` / `@media`
 * at-rule prelude stack for every leaf style rule.
 */
function extractCssRulesWithContext(css: string): ParsedCssRule[] {
  const clean = stripCssComments(css);
  const rules: ParsedCssRule[] = [];

  function walk(input: string, atStack: readonly string[]): void {
    let i = 0;
    const len = input.length;
    while (i < len) {
      while (i < len && /\s/.test(input[i])) i += 1;
      if (i >= len) break;

      const start = i;
      let braceIdx = -1;
      let semiIdx = -1;
      let inStr: string | null = null;
      while (i < len) {
        const ch = input[i];
        if (inStr) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'") {
          inStr = ch;
        } else if (ch === '{') {
          braceIdx = i;
          break;
        } else if (ch === ';') {
          semiIdx = i;
          break;
        }
        i += 1;
      }

      if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
        i = semiIdx + 1;
        continue;
      }
      if (braceIdx === -1) break;

      const prelude = input.slice(start, braceIdx).trim();
      let depth = 1;
      let j = braceIdx + 1;
      inStr = null;
      while (j < len && depth > 0) {
        const ch = input[j];
        if (inStr) {
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === inStr) inStr = null;
        } else if (ch === '"' || ch === "'") {
          inStr = ch;
        } else if (ch === '{') {
          depth += 1;
        } else if (ch === '}') {
          depth -= 1;
        }
        j += 1;
      }

      const body = input.slice(braceIdx + 1, j - 1);
      if (prelude.startsWith('@')) {
        walk(body, [...atStack, prelude]);
      } else {
        rules.push({ selector: prelude, body: body.trim(), atStack });
      }
      i = j;
    }
  }

  walk(clean, []);
  return rules;
}

interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

function mockRect(el: HTMLElement, rect: RectLike): void {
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

interface RecordedAnimation {
  readonly target: Element;
  readonly keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  readonly options: KeyframeAnimationOptions | number | undefined;
  readonly cancel: ReturnType<typeof vi.fn>;
  readonly finish: ReturnType<typeof vi.fn>;
  readonly triggerFinish: () => void;
  readonly animation: Animation;
  get playState(): AnimationPlayState;
}

interface AnimateSpyHarness {
  readonly allCalls: RecordedAnimation[];
  allClipPathCalls(): RecordedAnimation[];
  clipPathCallsFor(el: Element): RecordedAnimation[];
  sizeWipeCallsFor(el: Element, axis?: 'x' | 'y'): RecordedAnimation[];
  runningSizeWipeCallsFor(el: Element): RecordedAnimation[];
  clear(): void;
  restore(): void;
}

function isClipPathKeyframes(kf: Keyframe[] | PropertyIndexedKeyframes | null): boolean {
  if (!kf) return false;
  if (Array.isArray(kf)) {
    return kf.some((frame) => frame && Object.prototype.hasOwnProperty.call(frame, 'clipPath'));
  }
  return Object.prototype.hasOwnProperty.call(kf, 'clipPath');
}

function hasKeyframeProp(
  kf: Keyframe[] | PropertyIndexedKeyframes | null,
  prop: 'width' | 'height'
): boolean {
  if (!kf) return false;
  if (Array.isArray(kf)) {
    return kf.some((frame) => frame && Object.prototype.hasOwnProperty.call(frame, prop));
  }
  return Object.prototype.hasOwnProperty.call(kf, prop);
}

function isSizeWipeKeyframes(
  kf: Keyframe[] | PropertyIndexedKeyframes | null,
  axis?: 'x' | 'y'
): boolean {
  if (axis === 'x') return hasKeyframeProp(kf, 'width');
  if (axis === 'y') return hasKeyframeProp(kf, 'height');
  return hasKeyframeProp(kf, 'width') || hasKeyframeProp(kf, 'height');
}

function extractSizeFrameStrings(
  kf: Keyframe[] | PropertyIndexedKeyframes | null,
  prop: 'width' | 'height'
): string[] {
  if (!kf) return [];
  if (Array.isArray(kf)) {
    return kf
      .map((frame) => (frame && prop in frame ? String((frame as Record<string, unknown>)[prop]) : ''))
      .filter(Boolean);
  }
  const val = (kf as Record<string, unknown>)[prop];
  if (Array.isArray(val)) return val.map(String);
  if (typeof val === 'string') return [val];
  return [];
}

function parsePxFrames(frames: string[]): number[] {
  return frames.map((token) => {
    const trimmed = token.trim();
    const m = /^(-?\d+(?:\.\d+)?)px$/.exec(trimmed);
    if (!m) {
      throw new Error(`Expected finite "<number>px" keyframe value, received: "${token}"`);
    }
    const n = Number.parseFloat(m[1]);
    if (!Number.isFinite(n)) {
      throw new Error(`Non-finite px token "${token}"`);
    }
    return n;
  });
}

function readClipSizeVar(overlaidPane: HTMLElement, innerEl: HTMLElement): string {
  return (
    innerEl.style.getPropertyValue('--apogee-split-clip-size').trim() ||
    overlaidPane.style.getPropertyValue('--apogee-split-clip-size').trim()
  );
}

function installAnimateSpy(): AnimateSpyHarness {
  const origElemAnimate = Element.prototype.animate;
  const origHtmlAnimate = HTMLElement.prototype.animate;

  const allCalls: RecordedAnimation[] = [];

  const mockAnimate = vi.fn(function (
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: KeyframeAnimationOptions | number
  ): Animation {
    let state: AnimationPlayState = 'running';
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    let resolveFinished!: (anim: Animation) => void;
    const finished = new Promise<Animation>((res) => {
      resolveFinished = res;
    });

    const dispatch = (type: string) => {
      const ev = new Event(type);
      if (type === 'finish') {
        animObj.onfinish?.(ev as AnimationPlaybackEvent);
      } else if (type === 'cancel') {
        animObj.oncancel?.(ev as AnimationPlaybackEvent);
      }
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        if (typeof listener === 'function') {
          listener.call(animObj, ev);
        } else if (typeof listener.handleEvent === 'function') {
          listener.handleEvent(ev);
        }
      }
    };

    const cancel = vi.fn(() => {
      if (state === 'idle') return;
      state = 'idle';
      dispatch('cancel');
    });
    const triggerFinish = () => {
      if (state === 'finished') return;
      state = 'finished';
      resolveFinished(animObj);
      dispatch('finish');
    };
    const finish = vi.fn(() => {
      triggerFinish();
    });
    const animObj = {
      get playState() {
        return state;
      },
      set playState(next: AnimationPlayState) {
        state = next;
      },
      currentTime: 0,
      finished,
      cancel,
      finish,
      addEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(cb);
      }),
      onfinish: null as ((ev: AnimationPlaybackEvent) => void) | null,
      oncancel: null as ((ev: AnimationPlaybackEvent) => void) | null,
    } as unknown as Animation;

    const record: RecordedAnimation = {
      target: this,
      keyframes,
      options,
      cancel,
      finish,
      triggerFinish,
      animation: animObj,
      get playState() {
        return state;
      },
    };
    allCalls.push(record);
    return animObj;
  });

  Element.prototype.animate = mockAnimate as typeof Element.prototype.animate;
  if (Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'animate')) {
    HTMLElement.prototype.animate = mockAnimate as typeof HTMLElement.prototype.animate;
  }

  return {
    allCalls,
    allClipPathCalls: () => allCalls.filter((c) => isClipPathKeyframes(c.keyframes)),
    clipPathCallsFor: (el: Element) =>
      allCalls.filter((c) => c.target === el && isClipPathKeyframes(c.keyframes)),
    sizeWipeCallsFor: (el: Element, axis?: 'x' | 'y') =>
      allCalls.filter((c) => c.target === el && isSizeWipeKeyframes(c.keyframes, axis)),
    runningSizeWipeCallsFor: (el: Element) =>
      allCalls.filter(
        (c) => c.target === el && isSizeWipeKeyframes(c.keyframes) && c.playState === 'running'
      ),
    clear: () => {
      allCalls.length = 0;
    },
    restore: () => {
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
    getActivePlugins: () => ['theme-optics'],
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

function mountThreeLayerWorkbench(options?: {
  fillEdge?: 'right' | 'left' | 'top' | 'bottom';
  initialOverlaid?: boolean;
  overlaidRect?: RectLike;
  slidingRect?: RectLike;
}) {
  const fillEdge = options?.fillEdge ?? 'right';
  const overlaidRect = options?.overlaidRect ?? { top: 0, left: 280, width: 1000, height: 960 };
  const slidingRect = options?.slidingRect ?? { top: 0, left: 1280, width: 320, height: 960 };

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
  mockRect(sheet, { top: 0, left: 280, width: 1320, height: 960 });

  const auxSplit = document.createElement('div');
  auxSplit.setAttribute('data-testid', 'aux-pane-split');
  auxSplit.setAttribute('data-split-three-layer-slide', 'true');
  mockRect(auxSplit, { top: 0, left: 280, width: 1320, height: 960 });

  // Overlaid main pane
  const overlaidPane = document.createElement('div');
  overlaidPane.setAttribute('data-split-fill-edge', fillEdge);
  if (options?.initialOverlaid) {
    overlaidPane.setAttribute('data-split-overlaid', 'true');
  }
  mockRect(overlaidPane, overlaidRect);

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: overlaidRect.left, width: overlaidRect.width, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, {
    top: 46,
    left: overlaidRect.left,
    width: overlaidRect.width,
    height: overlaidRect.height - 46,
  });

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

  const overlaidInner = document.createElement('div');
  overlaidInner.className = 'flex flex-col w-full h-full';
  mockRect(overlaidInner, overlaidRect);
  overlaidInner.append(header, mainBody);
  overlaidPane.appendChild(overlaidInner);

  // Split sash
  const sash = document.createElement('div');
  sash.setAttribute('role', 'separator');
  sash.setAttribute('data-split-sash', 'true');
  sash.className = 'agy-split-sash';

  // Sliding auxiliary side pane
  const slidingPane = document.createElement('div');
  slidingPane.setAttribute('data-split-sized', 'true');
  mockRect(slidingPane, slidingRect);

  const holeAncestor = document.createElement('div');
  holeAncestor.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
  mockRect(holeAncestor, slidingRect);

  const sidePanelBody = document.createElement('div');
  sidePanelBody.setAttribute('data-side-panel-body', '');
  mockRect(sidePanelBody, {
    top: slidingRect.top + 46,
    left: slidingRect.left,
    width: slidingRect.width,
    height: Math.max(0, slidingRect.height - 46),
  });

  holeAncestor.appendChild(sidePanelBody);
  slidingPane.appendChild(holeAncestor);

  auxSplit.append(overlaidPane, sash, slidingPane);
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
    overlaidPane,
    overlaidInner,
    sash,
    slidingPane,
    holeAncestor,
    sidePanelBody,
    dockedComposerCard,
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
        `Nested glass inside <${cur.tagName.toLowerCase()} class="${cur.className}">`
      ).toBeNull();
      cur = cur.parentElement;
    }
  }
}

function collectAllApogeeAttributes(extraRoots: Element[] = []): Array<{
  tag: string;
  attr: string;
  value: string;
}> {
  const seen = new Set<Element>();
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const r of extraRoots) {
    all.push(r, ...Array.from(r.querySelectorAll('*')));
  }
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  for (const el of all) {
    if (seen.has(el)) continue;
    seen.add(el);
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: el.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('theme-optics: Backdrop-Root-Free Three-Layer Split overflow: clip Wipe, Virtualized Review Sticky Headers, Zero-Flash Floating Composer Reveal & CSS Contract (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;
  let animateSpy: AnimateSpyHarness | null = null;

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
    animateSpy = installAnimateSpy();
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
    animateSpy?.restore();
    animateSpy = null;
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

  describe('1. Maximized Side Panel Backdrop-Root-Free overflow: clip Wipe & Overlaid Occlusion', () => {
    it('runs synchronous WAAPI width/height wipe (ZERO clipPath keyframes!) with frozen direct non-owned child across all 4 fillEdge values (right/left/top/bottom), settles cleanly to data-apogee-split-overlaid="1" with cancelled animation & stripped freeze attrs, reverses on restoring (fill: "none"), and strips freeze attrs on animation finish & restore settle', async () => {
      const edgeExpectations: Array<{
        fillEdge: 'right' | 'left' | 'top' | 'bottom';
        axis: 'x' | 'y';
        prop: 'width' | 'height';
        fullSizePx: number;
      }> = [
        { fillEdge: 'right', axis: 'x', prop: 'width', fullSizePx: 1000 },
        { fillEdge: 'left', axis: 'x', prop: 'width', fullSizePx: 1000 },
        { fillEdge: 'top', axis: 'y', prop: 'height', fullSizePx: 960 },
        { fillEdge: 'bottom', axis: 'y', prop: 'height', fullSizePx: 960 },
      ];

      for (const spec of edgeExpectations) {
        document.body.replaceChildren();
        animateSpy!.clear();

        const dom = mountThreeLayerWorkbench({
          fillEdge: spec.fillEdge,
          overlaidRect: { top: 0, left: 280, width: 1000, height: 960 },
        });
        // Add an Apogee-owned direct sibling to prove ONLY direct non-owned children are frozen
        const ownedSibling = document.createElement('div');
        ownedSibling.setAttribute('data-apogee-owned', '1');
        dom.overlaidPane.appendChild(ownedSibling);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Maximized side-panel .browser-hole-ancestor backdrop wrapper is cleared
        expect(dom.holeAncestor.getAttribute('data-apogee-stage-clear')).toBe('1');
        expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
        expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane)).toHaveLength(0);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();

        // 1. Trigger maximizing -> synchronous Backdrop-Root-free WAAPI width/height wipe in 0 rAFs!
        dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
        await flushMicrotasks();

        // Strictly ZERO clipPath keyframes anywhere (never establish a Chromium Backdrop Root!)
        expect(
          animateSpy!.allClipPathCalls(),
          `${spec.fillEdge}: maximizing must emit ZERO clipPath keyframes`
        ).toHaveLength(0);
        expect(dom.overlaidPane.style.clipPath).toBe('');

        expect(
          dom.overlaidPane.getAttribute('data-apogee-split-clipping'),
          `${spec.fillEdge}: split-clipping axis`
        ).toBe(spec.axis);
        expect(
          dom.overlaidPane.getAttribute('data-apogee-split-clip-edge'),
          `${spec.fillEdge}: split-clip-edge`
        ).toBe(spec.fillEdge);
        expect(
          dom.overlaidInner.getAttribute('data-apogee-split-clip-inner'),
          `${spec.fillEdge}: direct non-owned child frozen`
        ).toBe('1');
        expect(
          ownedSibling.getAttribute('data-apogee-split-clip-inner'),
          `${spec.fillEdge}: owned direct child must NEVER be stamped as split-clip-inner`
        ).toBeNull();
        expect(
          readClipSizeVar(dom.overlaidPane, dom.overlaidInner),
          `${spec.fillEdge}: --apogee-split-clip-size equals fullSizePx`
        ).toBe(`${spec.fullSizePx}px`);

        const maxCalls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, spec.axis);
        expect(
          maxCalls,
          `${spec.fillEdge}: maximizing must start 1 ${spec.prop} WAAPI animation in 0 rAFs`
        ).toHaveLength(1);
        const maxPx = parsePxFrames(extractSizeFrameStrings(maxCalls[0].keyframes, spec.prop));
        expect(maxPx, `${spec.fillEdge}: maximizing ${spec.prop} keyframes`).toEqual([
          spec.fullSizePx,
          0,
        ]);
        expect(maxCalls[0].options, `${spec.fillEdge}: max options`).toMatchObject({
          fill: 'forwards',
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        });
        expect(
          typeof maxCalls[0].options === 'object' &&
            Number(maxCalls[0].options?.duration ?? 0) > 0,
          `${spec.fillEdge}: positive duration`
        ).toBe(true);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();

        // 2. Settle maximized: stamp data-split-overlaid="true" + remove data-split-transition
        dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
        expect(maxCalls[0].cancel, `${spec.fillEdge}: settle must cancel WAAPI wipe`).toHaveBeenCalled();
        expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane)).toHaveLength(0);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
        expect(dom.overlaidInner.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
        expect(dom.overlaidPane.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
        expect(dom.overlaidPane.style.clipPath).toBe('');

        // 3. Trigger restoring -> removes data-apogee-split-overlaid immediately (Frame 0, zero Backdrop Root)
        //    and starts reverse width/height wipe (0px -> fullSizePx, fill: "none")
        dom.auxSplit.setAttribute('data-split-transition', 'restoring');
        await flushMicrotasks();

        expect(
          dom.overlaidPane.getAttribute('data-apogee-split-overlaid'),
          `${spec.fillEdge}: restoring must clear data-apogee-split-overlaid immediately on Frame 0`
        ).toBeNull();
        expect(
          animateSpy!.allClipPathCalls(),
          `${spec.fillEdge}: restoring must emit ZERO clipPath keyframes`
        ).toHaveLength(0);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe(spec.axis);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBe(spec.fillEdge);
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBe('1');
        expect(readClipSizeVar(dom.overlaidPane, dom.overlaidInner)).toBe(`${spec.fullSizePx}px`);

        const restoreCalls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, spec.axis);
        expect(restoreCalls, `${spec.fillEdge}: restoring starts 2nd animation`).toHaveLength(2);
        const restorePx = parsePxFrames(
          extractSizeFrameStrings(restoreCalls[1].keyframes, spec.prop)
        );
        expect(restorePx, `${spec.fillEdge}: restoring ${spec.prop} keyframes`).toEqual([
          0,
          spec.fullSizePx,
        ]);
        expect(restoreCalls[1].options, `${spec.fillEdge}: restore options`).toMatchObject({
          fill: 'none',
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        });

        // 4a. Restore WAAPI finish event strips freeze attributes cleanly
        restoreCalls[1].triggerFinish();
        await flushMicrotasks();

        expect(
          dom.overlaidPane.getAttribute('data-apogee-split-clipping'),
          `${spec.fillEdge}: animation finish must strip data-apogee-split-clipping`
        ).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
        expect(dom.overlaidInner.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
        expect(dom.overlaidPane.style.getPropertyValue('--apogee-split-clip-size')).toBe('');

        // 4b. Settle restored: remove data-split-overlaid & data-split-transition
        dom.overlaidPane.removeAttribute('data-split-overlaid');
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();

        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
        expect(dom.overlaidInner.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
        expect(dom.overlaidPane.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
        expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane)).toHaveLength(0);
        expect(animateSpy!.allClipPathCalls()).toHaveLength(0);

        ac.abort();
        h.dispose();
      }
    });

    it('handles mid-flight interruptions (maximizing -> immediate restoring AND restoring -> immediate maximizing) preserving fullSizePx and measuring live visible px without NaN/crash, avoids duplicate running animations, and survives zero-dimension rects without NaN or 0px -> 0px WAAPI', async () => {
      const dom = mountThreeLayerWorkbench({
        fillEdge: 'right',
        // overlaidPane covers x in [280, 1280], full width = 1000
        overlaidRect: { top: 0, left: 280, width: 1000, height: 960 },
        slidingRect: { top: 0, left: 1280, width: 320, height: 960 },
      });

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // 1. Start maximizing (1000px -> 0px)
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();

      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      let calls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, 'x');
      expect(calls).toHaveLength(1);
      expect(parsePxFrames(extractSizeFrameStrings(calls[0].keyframes, 'width'))).toEqual([1000, 0]);
      expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane)).toHaveLength(1);
      expect(readClipSizeVar(dom.overlaidPane, dom.overlaidInner)).toBe('1000px');

      // 2. Mid-flight reversal (maximizing -> restoring):
      //    overlaidPane live clipped width is now 600px while slidingPane overlaps [880, 1280] (400px).
      //    MUST preserve fullSizePx = 1000px and animate live visible 600px -> 1000px!
      mockRect(dom.overlaidPane, { top: 0, left: 280, width: 600, height: 960 });
      mockRect(dom.slidingPane, { top: 0, left: 880, width: 720, height: 960 });
      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();

      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      calls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, 'x');
      expect(calls).toHaveLength(2);
      expect(calls[0].cancel, 'first maximizing animation must be cancelled on reversal').toHaveBeenCalled();
      expect(
        animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane),
        'never leave duplicate running animations'
      ).toHaveLength(1);

      // Frozen inner child MUST stay at preserved fullSizePx = 1000px (never shrunk to 600px!)
      expect(readClipSizeVar(dom.overlaidPane, dom.overlaidInner)).toBe('1000px');
      const revPx = parsePxFrames(extractSizeFrameStrings(calls[1].keyframes, 'width'));
      expect(revPx).toHaveLength(2);
      expect(revPx[0]).toBeCloseTo(600, 1);
      expect(revPx[1]).toBeCloseTo(1000, 1);
      expect(calls[1].options).toMatchObject({ fill: 'none' });

      // 3. Mid-flight reversal back to maximizing (restoring -> maximizing):
      //    overlaidPane live visible width is now 350px while slidingPane overlaps [630, 1280] (650px).
      //    MUST STILL preserve fullSizePx = 1000px and animate 350px -> 0px!
      mockRect(dom.overlaidPane, { top: 0, left: 280, width: 350, height: 960 });
      mockRect(dom.slidingPane, { top: 0, left: 630, width: 970, height: 960 });
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();

      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      calls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, 'x');
      expect(calls).toHaveLength(3);
      expect(calls[1].cancel, 'restoring animation must be cancelled on reversal').toHaveBeenCalled();
      expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane)).toHaveLength(1);
      expect(readClipSizeVar(dom.overlaidPane, dom.overlaidInner)).toBe('1000px');

      const reMaxPx = parsePxFrames(extractSizeFrameStrings(calls[2].keyframes, 'width'));
      expect(reMaxPx).toHaveLength(2);
      expect(reMaxPx[0]).toBeCloseTo(350, 1);
      expect(reMaxPx[1]).toBe(0);
      expect(calls[2].options).toMatchObject({ fill: 'forwards' });

      // 4a. Degenerate zero-width rect mid-flight -> MUST NOT throw, emit NaN/Infinity, or 0px -> 0px WAAPI
      mockRect(dom.overlaidPane, { top: 0, left: 280, width: 0, height: 960 });
      mockRect(dom.slidingPane, { top: 0, left: 0, width: 0, height: 960 });
      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();

      calls = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, 'x');
      expect(calls[2].cancel).toHaveBeenCalled();
      expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane).length).toBeLessThanOrEqual(1);
      for (const c of calls) {
        const rawFrames = extractSizeFrameStrings(c.keyframes, 'width');
        for (const frame of rawFrames) {
          expect(frame).not.toMatch(/NaN|Infinity/i);
        }
        const px = parsePxFrames(rawFrames);
        expect(px).toHaveLength(2);
        expect(px[0]).toBeGreaterThanOrEqual(0);
        expect(px[1]).toBeGreaterThanOrEqual(0);
        expect(px[0] === 0 && px[1] === 0, 'never launch a degenerate 0px -> 0px WAAPI animation').toBe(false);
      }

      ac.abort();
      h.dispose();

      // 4b. Fresh start on zero-dimension overlaidPane -> falls back cleanly with ZERO 0px -> 0px WAAPI
      document.body.replaceChildren();
      animateSpy!.clear();
      const zeroDom = mountThreeLayerWorkbench({
        fillEdge: 'right',
        overlaidRect: { top: 0, left: 280, width: 0, height: 0 },
        slidingRect: { top: 0, left: 280, width: 0, height: 0 },
      });
      const hZero = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const acZero = trackAc();
      themeOpticsPlugin.mount(hZero.ctx, acZero.signal);
      raf!.flushAll();

      zeroDom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();

      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      expect(
        animateSpy!.sizeWipeCallsFor(zeroDom.overlaidPane),
        'zero-dimension fresh start must fall back cleanly with 0 WAAPI calls (no 0px -> 0px)'
      ).toHaveLength(0);
      expect(zeroDom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
      expect(zeroDom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
      expect(zeroDom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
      expect(readClipSizeVar(zeroDom.overlaidPane, zeroDom.overlaidInner)).toBe('');

      zeroDom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();
      expect(animateSpy!.sizeWipeCallsFor(zeroDom.overlaidPane)).toHaveLength(0);
      expect(zeroDom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();

      acZero.abort();
      hZero.dispose();

      // 4c. Vertical (fillEdge="top") mid-flight interruption preserves fullSizePx=720px and measures live height
      document.body.replaceChildren();
      animateSpy!.clear();
      const topDom = mountThreeLayerWorkbench({
        fillEdge: 'top',
        // At rest: slidingPane occupies y in [0, 240], overlaidPane sits adjacent below in [240, 960] (height = 720)
        overlaidRect: { top: 240, left: 280, width: 1000, height: 720 },
        slidingRect: { top: 0, left: 280, width: 1000, height: 240 },
      });
      const hTop = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const acTop = trackAc();
      themeOpticsPlugin.mount(hTop.ctx, acTop.signal);
      raf!.flushAll();

      topDom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();
      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      let topCalls = animateSpy!.sizeWipeCallsFor(topDom.overlaidPane, 'y');
      expect(topCalls).toHaveLength(1);
      expect(parsePxFrames(extractSizeFrameStrings(topCalls[0].keyframes, 'height'))).toEqual([720, 0]);
      expect(readClipSizeVar(topDom.overlaidPane, topDom.overlaidInner)).toBe('720px');

      // Mid-flight: slidingPane expands down to y=420 (overlapping 180px of overlaidPane),
      // so live visible height is 540px ([420, 960]); restoring MUST preserve fullSizePx=720px & animate 540px -> 720px
      mockRect(topDom.slidingPane, { top: 0, left: 280, width: 1000, height: 420 });
      mockRect(topDom.overlaidPane, { top: 420, left: 280, width: 1000, height: 540 });
      topDom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();
      topCalls = animateSpy!.sizeWipeCallsFor(topDom.overlaidPane, 'y');
      expect(topCalls).toHaveLength(2);
      expect(topCalls[0].cancel).toHaveBeenCalled();
      expect(readClipSizeVar(topDom.overlaidPane, topDom.overlaidInner)).toBe('720px');
      expect(parsePxFrames(extractSizeFrameStrings(topCalls[1].keyframes, 'height'))).toEqual([540, 720]);

      acTop.abort();
      hTop.dispose();

      // 4d. Plugin mounts while pane is ALREADY data-split-overlaid="true", then restores cleanly (0px -> 1000px)
      document.body.replaceChildren();
      animateSpy!.clear();
      const preOverlaidDom = mountThreeLayerWorkbench({
        fillEdge: 'right',
        initialOverlaid: true,
        overlaidRect: { top: 0, left: 280, width: 1000, height: 960 },
      });
      const hPre = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const acPre = trackAc();
      themeOpticsPlugin.mount(hPre.ctx, acPre.signal);
      raf!.flushAll();

      expect(preOverlaidDom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
      preOverlaidDom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();

      expect(preOverlaidDom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
      expect(preOverlaidDom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');
      expect(readClipSizeVar(preOverlaidDom.overlaidPane, preOverlaidDom.overlaidInner)).toBe('1000px');
      const preRestoreCalls = animateSpy!.sizeWipeCallsFor(preOverlaidDom.overlaidPane, 'x');
      expect(preRestoreCalls).toHaveLength(1);
      expect(parsePxFrames(extractSizeFrameStrings(preRestoreCalls[0].keyframes, 'width'))).toEqual([0, 1000]);
      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
    });

    it('does NOT wipe or stamp data-apogee-split-overlaid on opening/closing transitions, skips WAAPI and toggles immediately on motion: "off" or 0s transition duration, and cleans up completely with zero residue on stage disable and ac.abort()', async () => {
      const dom = mountThreeLayerWorkbench({ fillEdge: 'right' });
      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // 1. opening & closing MUST NOT wipe or stamp overlaid/clipping
      for (const state of ['opening', 'closing'] as const) {
        dom.auxSplit.setAttribute('data-split-transition', state);
        await flushMicrotasks();
        raf!.flushAll();
        expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane), `${state}: 0 wipe calls`).toHaveLength(0);
        expect(animateSpy!.allClipPathCalls(), `${state}: 0 clipPath calls`).toHaveLength(0);
        expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
        expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
        expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
        dom.auxSplit.removeAttribute('data-split-transition');
        await flushMicrotasks();
        raf!.flushAll();
      }

      // 2. motion: 'off' skips WAAPI and toggles data-apogee-split-overlaid="1" immediately
      const motionOffCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(motionOffCfg);
      themeOpticsPlugin.onConfig?.(motionOffCfg);
      raf!.flushAll();

      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();
      expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane), 'motion=off skips WAAPI').toHaveLength(0);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
      expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();

      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();
      expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane), 'motion=off restore skips WAAPI').toHaveLength(0);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();

      dom.auxSplit.removeAttribute('data-split-transition');
      await flushMicrotasks();

      // 3. 0s transition duration (while motion is back to 'precision') skips WAAPI and toggles immediately
      const precisionCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      h.setConfig(precisionCfg);
      themeOpticsPlugin.onConfig?.(precisionCfg);
      raf!.flushAll();

      dom.slidingPane.style.transitionDuration = '0s';
      dom.auxSplit.style.transitionDuration = '0s';
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();
      expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane), '0s duration skips WAAPI').toHaveLength(0);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();

      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      await flushMicrotasks();
      expect(animateSpy!.sizeWipeCallsFor(dom.overlaidPane)).toHaveLength(0);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();

      dom.auxSplit.removeAttribute('data-split-transition');
      dom.slidingPane.style.transitionDuration = '';
      dom.auxSplit.style.transitionDuration = '';
      await flushMicrotasks();

      // 4. Stage disable (source.kind = 'none') cancels active wipe animation & strips all split attributes
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();
      const activeAnimBeforeDisable = animateSpy!.sizeWipeCallsFor(dom.overlaidPane, 'x');
      expect(activeAnimBeforeDisable).toHaveLength(1);
      expect(activeAnimBeforeDisable[0].playState).toBe('running');
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');
      expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBe('1');

      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();

      expect(activeAnimBeforeDisable[0].cancel).toHaveBeenCalled();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
      expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
      expect(dom.overlaidInner.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
      expect(dom.overlaidPane.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
      expect(dom.holeAncestor.getAttribute('data-apogee-stage-clear')).toBeNull();

      // Also test stage disable when settled with data-apogee-split-overlaid="1"
      h.setConfig(precisionCfg);
      themeOpticsPlugin.onConfig?.(precisionCfg);
      dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
      dom.auxSplit.removeAttribute('data-split-transition');
      await flushMicrotasks();
      raf!.flushAll();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');

      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();

      // 5. ac.abort() during an active maximizing wipe cancels it with ZERO residual attributes/vars
      h.setConfig(precisionCfg);
      themeOpticsPlugin.onConfig?.(precisionCfg);
      dom.overlaidPane.removeAttribute('data-split-overlaid');
      await flushMicrotasks();
      raf!.flushAll();

      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();
      const runningBeforeAbort = animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane);
      expect(runningBeforeAbort).toHaveLength(1);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBe('x');
      expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBe('1');

      ac.abort();

      expect(runningBeforeAbort[0].cancel).toHaveBeenCalled();
      expect(animateSpy!.runningSizeWipeCallsFor(dom.overlaidPane)).toHaveLength(0);
      expect(animateSpy!.allClipPathCalls()).toHaveLength(0);
      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clipping')).toBeNull();
      expect(dom.overlaidPane.getAttribute('data-apogee-split-clip-edge')).toBeNull();
      expect(dom.overlaidInner.getAttribute('data-apogee-split-clip-inner')).toBeNull();
      expect(dom.overlaidInner.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
      expect(dom.overlaidPane.style.getPropertyValue('--apogee-split-clip-size')).toBe('');
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });

  describe('2. Code Review Virtualized Sticky Header Lifecycle', () => {
    it('stamps dynamically mounted virtualized [data-file-uri] sticky headers synchronously in 0 rAFs, NEVER stamps data-apogee-stage-clear="1" on them, and leaves zero residual attributes on unmount, stage disable, and ac.abort()', async () => {
      const dom = mountThreeLayerWorkbench();
      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Dynamically mount a virtualized [data-file-uri] two-layer sticky header + non-sticky diff row
      const fileItem = document.createElement('div');
      fileItem.setAttribute('data-file-uri', 'file:///packages/plugins/theme-optics/src/theme.css');

      const stickyWrap = document.createElement('div');
      stickyWrap.setAttribute('style', 'position: sticky; top: 0px;');

      const stickyHeader = document.createElement('div');
      stickyHeader.className = 'bg-background sticky top-0 transition-colors';

      const stickyInner = document.createElement('div');
      stickyInner.className = 'bg-background flex items-center gap-2 transition-colors';
      stickyInner.textContent = 'theme.css';

      stickyHeader.appendChild(stickyInner);
      stickyWrap.appendChild(stickyHeader);

      const diffRow = document.createElement('div');
      diffRow.className = 'bg-background diff-line';
      diffRow.textContent = '+ container-type: scroll-state;';

      fileItem.append(stickyWrap, diffRow);

      // Also mount a single-layer sticky header and a leaf sticky header
      const singleFileItem = document.createElement('div');
      singleFileItem.setAttribute('data-file-uri', 'file:///single.ts');
      const singleWrap = document.createElement('div');
      singleWrap.className = 'bg-background sticky top-0';
      const singleHeader = document.createElement('div');
      singleHeader.textContent = 'single.ts';
      singleWrap.appendChild(singleHeader);
      singleFileItem.appendChild(singleWrap);

      const leafFileItem = document.createElement('div');
      leafFileItem.setAttribute('data-file-uri', 'file:///leaf.ts');
      const leafHeader = document.createElement('div');
      leafHeader.className = 'bg-background sticky top-0';
      leafHeader.textContent = 'leaf.ts';
      leafFileItem.appendChild(leafHeader);

      dom.sidePanelBody.append(fileItem, singleFileItem, leafFileItem);

      // ZERO rAFs — synchronous microtask fast-path!
      await flushMicrotasks();

      expect(stickyWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(stickyInner.getAttribute('data-apogee-review-sticky-inner')).toBe('1');

      expect(singleWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(singleHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');

      expect(leafHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(leafHeader.getAttribute('data-apogee-review-sticky-wrap')).toBeNull();

      // NEVER receives data-apogee-stage-clear="1" or data-apogee-no-bg-transition="1"
      for (const stickyNode of [
        stickyWrap,
        stickyHeader,
        stickyInner,
        singleWrap,
        singleHeader,
        leafHeader,
      ]) {
        expect(stickyNode.getAttribute('data-apogee-stage-clear')).toBeNull();
        expect(stickyNode.getAttribute('data-apogee-no-bg-transition')).toBeNull();
      }

      // Non-sticky diff row IS cleared!
      expect(diffRow.getAttribute('data-apogee-stage-clear')).toBe('1');

      // Full rAF reconciliation must preserve sticky classification and never overwrite with stage-clear
      raf!.flushAll();
      expect(stickyWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(stickyInner.getAttribute('data-apogee-review-sticky-inner')).toBe('1');
      expect(stickyWrap.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(stickyHeader.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(stickyInner.getAttribute('data-apogee-stage-clear')).toBeNull();

      // Unmount/detach virtualized item -> zero residual attributes on detached nodes!
      fileItem.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(stickyWrap.getAttribute('data-apogee-review-sticky-wrap')).toBeNull();
      expect(stickyHeader.getAttribute('data-apogee-review-sticky-header')).toBeNull();
      expect(stickyInner.getAttribute('data-apogee-review-sticky-inner')).toBeNull();

      // Stage disable -> strips sticky attributes on remaining connected headers
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();

      expect(singleWrap.getAttribute('data-apogee-review-sticky-wrap')).toBeNull();
      expect(singleHeader.getAttribute('data-apogee-review-sticky-header')).toBeNull();
      expect(leafHeader.getAttribute('data-apogee-review-sticky-header')).toBeNull();

      // Re-enable stage -> re-stamps cleanly, then ac.abort() leaves 0 residual attributes
      const enabledCfg = makeDefaultConfig();
      h.setConfig(enabledCfg);
      themeOpticsPlugin.onConfig?.(enabledCfg);
      raf!.flushAll();

      expect(singleWrap.getAttribute('data-apogee-review-sticky-wrap')).toBe('1');
      expect(singleHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');
      expect(leafHeader.getAttribute('data-apogee-review-sticky-header')).toBe('1');

      ac.abort();

      expect(collectAllApogeeAttributes([fileItem, singleFileItem, leafFileItem])).toEqual([]);
    });
  });

  describe('3. Floating Composer Zero-Flash Frame-0 Reveal During Maximizing Transition', () => {
    it('stamps data-apogee-floating-presence="1" synchronously in 0 rAFs on hidden mount (without attaching leaf-plate), then attaches leaf-plate + data-apogee-floating-composer="1" + data-apogee-glass-inner-clear="1" synchronously in 0 rAFs the exact microtask data-visible flips to "true" BEFORE data-split-transition clears — even while computed visibility is transiently "hidden"', async () => {
      const dom = mountThreeLayerWorkbench({ fillEdge: 'right' });
      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Start maximizing split transition
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      await flushMicrotasks();

      // Mount floating composer presence with data-visible="false" AND visibility: hidden + opacity: 0
      const presence = document.createElement('div');
      presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
      presence.setAttribute('data-visible', 'false');
      presence.className = 'agy-floating-composer-presence';
      presence.style.visibility = 'hidden';
      presence.style.opacity = '0';
      mockRect(presence, { top: 812, left: 560, width: 480, height: 96 });

      const shell = document.createElement('div');
      shell.setAttribute('data-testid', 'aux-pane-floating-composer');
      shell.setAttribute('data-mode', 'collapsed');
      shell.setAttribute('data-has-status', 'true');
      shell.className = 'agy-floating-composer-pill surface-composer';
      shell.style.borderRadius = '20px';
      mockRect(shell, { top: 812, left: 560, width: 480, height: 96 });

      const shelf = document.createElement('div');
      shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
      shelf.setAttribute('data-open', 'true');
      mockRect(shelf, { top: 812, left: 560, width: 480, height: 32 });

      const card = document.createElement('div');
      card.className = 'surface-composer-card';
      card.style.borderRadius = '20px';
      mockRect(card, { top: 844, left: 560, width: 480, height: 64 });

      shell.append(shelf, card);
      presence.appendChild(shell);
      dom.slidingPane.appendChild(presence);

      // Flush microtasks ONLY (0 rAFs!)
      await flushMicrotasks();

      // Presence wrapper is stamped immediately; leaf-plate is NOT mounted yet while data-visible="false"
      expect(presence.getAttribute('data-apogee-floating-presence')).toBe('1');
      expect(shell.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(shell.getAttribute('data-apogee-floating-composer')).toBeNull();
      expect(getOwnLeafPlate(shell)).toBeNull();
      expect(card.getAttribute('data-apogee-glass-inner-clear')).toBeNull();

      // Exact microtask data-visible flips to "true" while:
      // - data-split-transition="maximizing" is STILL active
      // - computed visibility on presence is STILL transiently 'hidden' (and opacity is '0')
      expect(dom.auxSplit.getAttribute('data-split-transition')).toBe('maximizing');
      expect(getComputedStyle(presence).visibility).toBe('hidden');
      expect(getComputedStyle(presence).opacity).toBe('0');

      presence.setAttribute('data-visible', 'true');

      // ZERO rAFs! Microtask only! BEFORE data-split-transition clears!
      await flushMicrotasks();

      expect(dom.auxSplit.getAttribute('data-split-transition')).toBe('maximizing');
      expect(presence.getAttribute('data-apogee-floating-presence')).toBe('1');
      expect(shell.getAttribute('data-apogee-floating-composer')).toBe('1');
      expect(shell.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(shell.getAttribute('data-apogee-glass-role')).toBe('composer');
      expect(card.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
      expect(card.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(shelf.getAttribute('data-apogee-floating-shelf')).toBe('1');

      const plate = getOwnLeafPlate(shell);
      expect(plate).not.toBeNull();
      expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(shell.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
      assertZeroNestedGlass();

      // Now clear data-split-transition and settle overlaid -> floating composer stays cleanly attached
      dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
      dom.auxSplit.removeAttribute('data-split-transition');
      await flushMicrotasks();
      raf!.flushAll();

      expect(dom.overlaidPane.getAttribute('data-apogee-split-overlaid')).toBe('1');
      expect(getOwnLeafPlate(shell)).toBe(plate);
      expect(shell.getAttribute('data-apogee-floating-composer')).toBe('1');
      assertZeroNestedGlass();
    });
  });

  describe('4. Raw & LightningCSS-Minified theme.css Contract', () => {
    it('enforces architectural CSS boundaries, explicit floating-presence transition + 0s reveal visibility + reduced/off motion rules, split-overlaid occlusion rules, and @container scroll-state(stuck: top) + @supports fallback survival through LightningCSS', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      // 1. Hard architectural CSS boundaries in BOTH raw and minified output
      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        expect(css.length, `${label}: CSS must be non-empty`).toBeGreaterThan(500);
        expect(css, `${label}: 0 border-radius declarations`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: 0 raw data-testid selectors`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: 0 raw .agy- selectors`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: 0 @keyframes`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: 0 @property`).not.toMatch(/@property\b/i);
        expect(css, `${label}: 0 legacy backdrop-filter: blur(`).not.toMatch(
          /backdrop-filter\s*:\s*blur\(/i
        );
      }

      // Build live DOM probes to verify real selector matching against both raw and minified CSS
      document.documentElement.setAttribute('data-apogee-active', '1');
      document.documentElement.setAttribute('data-apogee-stage-active', '1');

      const presenceHiddenProbe = document.createElement('div');
      presenceHiddenProbe.setAttribute('data-apogee-floating-presence', '1');
      presenceHiddenProbe.setAttribute('data-visible', 'false');

      const presenceVisibleProbe = document.createElement('div');
      presenceVisibleProbe.setAttribute('data-apogee-floating-presence', '1');
      presenceVisibleProbe.setAttribute('data-visible', 'true');

      const splitOverlaidProbe = document.createElement('div');
      splitOverlaidProbe.setAttribute('data-apogee-split-overlaid', '1');

      const splitClipXRightProbe = document.createElement('div');
      splitClipXRightProbe.setAttribute('data-apogee-split-clipping', 'x');
      splitClipXRightProbe.setAttribute('data-apogee-split-clip-edge', 'right');
      const splitClipXInnerProbe = document.createElement('div');
      splitClipXInnerProbe.setAttribute('data-apogee-split-clip-inner', '1');
      splitClipXRightProbe.appendChild(splitClipXInnerProbe);

      const splitClipXLeftProbe = document.createElement('div');
      splitClipXLeftProbe.setAttribute('data-apogee-split-clipping', 'x');
      splitClipXLeftProbe.setAttribute('data-apogee-split-clip-edge', 'left');

      const splitClipYBottomProbe = document.createElement('div');
      splitClipYBottomProbe.setAttribute('data-apogee-split-clipping', 'y');
      splitClipYBottomProbe.setAttribute('data-apogee-split-clip-edge', 'bottom');
      const splitClipYInnerProbe = document.createElement('div');
      splitClipYInnerProbe.setAttribute('data-apogee-split-clip-inner', '1');
      splitClipYBottomProbe.appendChild(splitClipYInnerProbe);

      const splitClipYTopProbe = document.createElement('div');
      splitClipYTopProbe.setAttribute('data-apogee-split-clipping', 'y');
      splitClipYTopProbe.setAttribute('data-apogee-split-clip-edge', 'top');

      const stickyWrapProbe = document.createElement('div');
      stickyWrapProbe.setAttribute('data-apogee-review-sticky-wrap', '1');
      const stickyHeaderProbe = document.createElement('div');
      stickyHeaderProbe.setAttribute('data-apogee-review-sticky-header', '1');
      const stickyCanvasProbe = document.createElement('canvas');
      stickyCanvasProbe.setAttribute('data-apogee-review-sticky-canvas', '1');
      const stickyInnerProbe = document.createElement('div');
      stickyInnerProbe.setAttribute('data-apogee-review-sticky-inner', '1');
      stickyHeaderProbe.append(stickyCanvasProbe, stickyInnerProbe);
      stickyWrapProbe.appendChild(stickyHeaderProbe);

      document.body.append(
        presenceHiddenProbe,
        presenceVisibleProbe,
        splitOverlaidProbe,
        splitClipXRightProbe,
        splitClipXLeftProbe,
        splitClipYBottomProbe,
        splitClipYTopProbe,
        stickyWrapProbe
      );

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
          const rules = extractCssRulesWithContext(css);

          // 2a. [data-apogee-floating-presence='1'] uses explicit `transition:` (NEVER transition-property-only!)
          const presenceBaseRules = rules.filter(
            (r) =>
              r.atStack.length === 0 &&
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              !/data-apogee-motion/.test(r.selector) &&
              safeMatches(presenceHiddenProbe, r.selector)
          );
          expect(
            presenceBaseRules.some(
              (r) =>
                /(?:^|;)\s*transition\s*:[^;]*transform[^;]*visibility[^;]*!important/i.test(
                  r.body
                ) &&
                !/transition-property\s*:/i.test(r.body) &&
                !/transition\s*:[^;]*opacity/i.test(r.body) &&
                /opacity\s*:\s*1\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-floating-presence='1'] must declare explicit transition (not transition-property-only) with transform + visibility, zero opacity transition, and opacity: 1 !important`
          ).toBe(true);

          // Ensure no floating-presence rule anywhere uses transition-property-only
          const anyFloatingTransitionPropOnly = rules.some(
            (r) =>
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              /transition-property\s*:/i.test(r.body) &&
              !/(?:^|;)\s*transition\s*:/i.test(r.body)
          );
          expect(
            anyFloatingTransitionPropOnly,
            `${label}: floating presence must NOT rely on transition-property-only`
          ).toBe(false);

          // 2b. [data-apogee-floating-presence='1'][data-visible='true'] declares 0s reveal visibility (0s delay!)
          const presenceRevealRules = rules.filter(
            (r) =>
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              /\[data-visible=['"]?true['"]?\]/.test(r.selector) &&
              !/data-apogee-motion/.test(r.selector) &&
              safeMatches(presenceVisibleProbe, r.selector) &&
              !safeMatches(presenceHiddenProbe, r.selector)
          );
          expect(
            presenceRevealRules.some((r) =>
              /(?:^|;)\s*transition\s*:[^;]*visibility\s+0s(?:\s+linear)?(?:\s+0s)?(?:\s*,|\s*!important|\s*;|$)/i.test(
                r.body
              )
            ),
            `${label}: [data-apogee-floating-presence='1'][data-visible='true'] must declare 0s reveal visibility transition (zero delay)`
          ).toBe(true);

          // 2c. Motion rules for BOTH reduced AND off tiers on floating presence
          document.documentElement.setAttribute('data-apogee-motion', 'reduced');
          const reducedPresenceRules = rules.filter(
            (r) =>
              /\[data-apogee-motion=['"]?reduced['"]?\]/.test(r.selector) &&
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(presenceVisibleProbe, r.selector)
          );
          expect(
            reducedPresenceRules.length,
            `${label}: must define [data-apogee-motion='reduced'] rules for floating presence`
          ).toBeGreaterThanOrEqual(1);

          document.documentElement.setAttribute('data-apogee-motion', 'off');
          const offPresenceRules = rules.filter(
            (r) =>
              /\[data-apogee-motion=['"]?off['"]?\]/.test(r.selector) &&
              /\[data-apogee-floating-presence=['"]?1['"]?\]/.test(r.selector) &&
              /transition\s*:\s*none\s*!important/i.test(r.body) &&
              safeMatches(presenceVisibleProbe, r.selector)
          );
          expect(
            offPresenceRules.length,
            `${label}: must define [data-apogee-motion='off'] transition: none !important for floating presence`
          ).toBeGreaterThanOrEqual(1);
          document.documentElement.removeAttribute('data-apogee-motion');

          // 3. [data-apogee-split-overlaid='1'] enforces opacity: 0 !important AND pointer-events: none !important
          //    (O(1) non-inherited EffectNode toggle — NEVER inherited visibility: hidden!)
          const splitOverlaidRules = rules.filter(
            (r) =>
              /\[data-apogee-split-overlaid=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(splitOverlaidProbe, r.selector)
          );
          expect(
            splitOverlaidRules.some(
              (r) =>
                /opacity\s*:\s*0\s*!important/i.test(r.body) &&
                /pointer-events\s*:\s*none\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-split-overlaid='1'] must enforce opacity: 0 !important and pointer-events: none !important`
          ).toBe(true);
          expect(
            splitOverlaidRules.some((r) => /visibility\s*:\s*hidden/i.test(r.body)),
            `${label}: [data-apogee-split-overlaid='1'] must NOT use inherited visibility: hidden`
          ).toBe(false);

          // 3b. Backdrop-Root-free [data-apogee-split-clipping='x'|'y'] overflow: clip + frozen inner child rules
          const hasFlexZeroAuto = (body: string): boolean => {
            const explicitThree =
              /flex-grow\s*:\s*0\s*!important/i.test(body) &&
              /flex-shrink\s*:\s*0\s*!important/i.test(body) &&
              /flex-basis\s*:\s*auto\s*!important/i.test(body);
            const shorthand = /flex\s*:\s*(?:0\s+0\s+auto|none)\s*!important/i.test(body);
            return explicitThree || shorthand;
          };

          const clipXRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clipping=['"]?x['"]?\]/.test(r.selector) &&
              !r.selector.includes('data-apogee-split-clip-edge') &&
              !r.selector.includes('data-apogee-split-clip-inner') &&
              safeMatches(splitClipXRightProbe, r.selector)
          );
          expect(
            clipXRules.some(
              (r) =>
                /overflow\s*:\s*clip\s*!important/i.test(r.body) &&
                !/clip-path\s*:/i.test(r.body) &&
                /min-width\s*:\s*0(?:px)?\s*!important/i.test(r.body) &&
                hasFlexZeroAuto(r.body) &&
                /transition\s*:\s*none\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-split-clipping='x'] must use overflow: clip (no clip-path), min-width: 0, flex 0 0 auto, and transition: none`
          ).toBe(true);

          const clipYRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clipping=['"]?y['"]?\]/.test(r.selector) &&
              !r.selector.includes('data-apogee-split-clip-edge') &&
              !r.selector.includes('data-apogee-split-clip-inner') &&
              safeMatches(splitClipYBottomProbe, r.selector)
          );
          expect(
            clipYRules.some(
              (r) =>
                /overflow\s*:\s*clip\s*!important/i.test(r.body) &&
                !/clip-path\s*:/i.test(r.body) &&
                /min-height\s*:\s*0(?:px)?\s*!important/i.test(r.body) &&
                hasFlexZeroAuto(r.body) &&
                /transition\s*:\s*none\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-split-clipping='y'] must use overflow: clip (no clip-path), min-height: 0, flex 0 0 auto, and transition: none`
          ).toBe(true);

          // Ensure NO split-clipping rule anywhere introduces clip-path
          const anySplitClippingClipPath = rules.some(
            (r) => /data-apogee-split-clip/.test(r.selector) && /clip-path\s*:/i.test(r.body)
          );
          expect(
            anySplitClippingClipPath,
            `${label}: split-clipping rules must NEVER declare clip-path`
          ).toBe(false);

          // Left & top edge pinning via justify-content: flex-end + margin-left/top: auto
          const clipLeftEdgeRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clip-edge=['"]?left['"]?\]/.test(r.selector) &&
              safeMatches(splitClipXLeftProbe, r.selector) &&
              !safeMatches(splitClipXRightProbe, r.selector)
          );
          expect(
            clipLeftEdgeRules.some(
              (r) =>
                /justify-content\s*:\s*flex-end\s*!important/i.test(r.body) &&
                /margin-left\s*:\s*auto\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-split-clipping='x'][data-apogee-split-clip-edge='left'] must pin via justify-content: flex-end + margin-left: auto`
          ).toBe(true);

          const clipTopEdgeRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clip-edge=['"]?top['"]?\]/.test(r.selector) &&
              safeMatches(splitClipYTopProbe, r.selector) &&
              !safeMatches(splitClipYBottomProbe, r.selector)
          );
          expect(
            clipTopEdgeRules.some(
              (r) =>
                /flex-direction\s*:\s*column\s*!important/i.test(r.body) &&
                /justify-content\s*:\s*flex-end\s*!important/i.test(r.body) &&
                /margin-top\s*:\s*auto\s*!important/i.test(r.body)
            ),
            `${label}: [data-apogee-split-clipping='y'][data-apogee-split-clip-edge='top'] must pin via flex-direction: column + justify-content: flex-end + margin-top: auto`
          ).toBe(true);

          // Frozen direct child > [data-apogee-split-clip-inner='1'] locked to --apogee-split-clip-size
          const clipInnerXRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clipping=['"]?x['"]?\]/.test(r.selector) &&
              /\[data-apogee-split-clip-inner=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(splitClipXInnerProbe, r.selector)
          );
          expect(
            clipInnerXRules.some(
              (r) =>
                /(?:^|;)\s*width\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                /min-width\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                /max-width\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                hasFlexZeroAuto(r.body)
            ),
            `${label}: [data-apogee-split-clipping='x'] > [data-apogee-split-clip-inner='1'] must freeze width/min-width/max-width via --apogee-split-clip-size`
          ).toBe(true);

          const clipInnerYRules = rules.filter(
            (r) =>
              /\[data-apogee-split-clipping=['"]?y['"]?\]/.test(r.selector) &&
              /\[data-apogee-split-clip-inner=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(splitClipYInnerProbe, r.selector)
          );
          expect(
            clipInnerYRules.some(
              (r) =>
                /(?:^|;)\s*height\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                /min-height\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                /max-height\s*:\s*var\(--apogee-split-clip-size\)\s*!important/i.test(r.body) &&
                hasFlexZeroAuto(r.body)
            ),
            `${label}: [data-apogee-split-clipping='y'] > [data-apogee-split-clip-inner='1'] must freeze height/min-height/max-height via --apogee-split-clip-size`
          ).toBe(true);

          // 4a. [data-apogee-review-sticky-wrap='1'] declares container-type: scroll-state
          //     and [data-apogee-review-sticky-canvas='1'] starts hidden behind header content (z-index: -1)
          const stickyWrapRules = rules.filter(
            (r) =>
              /\[data-apogee-review-sticky-wrap=['"]?1['"]?\]/.test(r.selector) &&
              /container-type\s*:\s*scroll-state\b/i.test(r.body) &&
              safeMatches(stickyWrapProbe, r.selector)
          );
          expect(
            stickyWrapRules.length,
            `${label}: [data-apogee-review-sticky-wrap='1'] must survive with container-type: scroll-state`
          ).toBeGreaterThanOrEqual(1);

          const stickyCanvasBaseRules = rules.filter(
            (r) =>
              r.atStack.length === 0 &&
              /\[data-apogee-review-sticky-canvas=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(stickyCanvasProbe, r.selector)
          );
          expect(
            stickyCanvasBaseRules.some(
              (r) =>
                /display\s*:\s*none\b/i.test(r.body) &&
                /position\s*:\s*absolute\b/i.test(r.body) &&
                /z-index\s*:\s*-1\b/i.test(r.body) &&
                /pointer-events\s*:\s*none\b/i.test(r.body)
            ),
            `${label}: [data-apogee-review-sticky-canvas='1'] base rule must hide canvas at absolute z-index: -1, pointer-events: none`
          ).toBe(true);

          // 4b. @container scroll-state(stuck: top) WITH :root[data-apogee-gpu-glass-active='1']:
          //     transparent background + isolation: isolate on header AND display: block on > [data-apogee-review-sticky-canvas='1']
          const flushHappyDomSelectorCache = (...els: Element[]) => {
            for (const el of els) {
              el.setAttribute('data-probe-cache-bump', '1');
              el.removeAttribute('data-probe-cache-bump');
            }
          };
          document.documentElement.setAttribute('data-apogee-gpu-glass-active', '1');
          flushHappyDomSelectorCache(stickyHeaderProbe, stickyCanvasProbe);
          const stuckGpuHeaderRules = rules.filter(
            (r) =>
              r.atStack.some((at) =>
                /@container\s+scroll-state\(\s*stuck\s*:\s*top\s*\)/i.test(at)
              ) &&
              /\[data-apogee-review-sticky-header=['"]?1['"]?\]/.test(r.selector) &&
              !r.selector.includes('data-apogee-review-sticky-canvas') &&
              safeMatches(stickyHeaderProbe, r.selector)
          );
          expect(
            stuckGpuHeaderRules.some(
              (r) =>
                /background(?:-color)?\s*:\s*(?:transparent|#0000)\s*!important/i.test(r.body) &&
                /isolation\s*:\s*isolate\s*!important/i.test(r.body) &&
                !/backdrop-filter/i.test(r.body)
            ),
            `${label}: @container scroll-state(stuck: top) with gpu-glass-active="1" must keep sticky header background transparent + isolation: isolate`
          ).toBe(true);

          const stuckGpuCanvasRules = rules.filter(
            (r) =>
              r.atStack.some((at) =>
                /@container\s+scroll-state\(\s*stuck\s*:\s*top\s*\)/i.test(at)
              ) &&
              /\[data-apogee-review-sticky-canvas=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(stickyCanvasProbe, r.selector)
          );
          expect(
            stuckGpuCanvasRules.some((r) => /display\s*:\s*block\s*!important/i.test(r.body)),
            `${label}: @container scroll-state(stuck: top) with gpu-glass-active="1" must reveal > [data-apogee-review-sticky-canvas='1'] via display: block !important`
          ).toBe(true);

          // 4c. @container scroll-state(stuck: top) WITHOUT gpu-glass-active:
          //     solid color-mix fallback on header, and canvas stays hidden
          document.documentElement.removeAttribute('data-apogee-gpu-glass-active');
          flushHappyDomSelectorCache(stickyHeaderProbe, stickyCanvasProbe);
          const stuckFallbackHeaderRules = rules.filter(
            (r) =>
              r.atStack.some((at) =>
                /@container\s+scroll-state\(\s*stuck\s*:\s*top\s*\)/i.test(at)
              ) &&
              /\[data-apogee-review-sticky-header=['"]?1['"]?\]/.test(r.selector) &&
              !r.selector.includes('data-apogee-review-sticky-canvas') &&
              safeMatches(stickyHeaderProbe, r.selector)
          );
          expect(
            stuckFallbackHeaderRules.length,
            `${label}: @container scroll-state(stuck: top) fallback rule for :not([data-apogee-gpu-glass-active='1']) must survive LightningCSS minification`
          ).toBeGreaterThanOrEqual(1);
          expect(
            stuckFallbackHeaderRules.some(
              (r) =>
                /background(?:-color)?\s*:[^;]*color-mix\([^;]*var\(--apogee-zone-a\)[^;]*var\(--apogee-accent\)[^;]*\)[^;]*!important/i.test(
                  r.body
                ) && !/backdrop-filter/i.test(r.body)
            ),
            `${label}: @container scroll-state(stuck: top) fallback must apply solid color-mix(var(--apogee-zone-a), var(--apogee-accent)) with zero backdrop-filter`
          ).toBe(true);
          expect(
            rules.some(
              (r) =>
                r.atStack.some((at) =>
                  /@container\s+scroll-state\(\s*stuck\s*:\s*top\s*\)/i.test(at)
                ) &&
                /\[data-apogee-review-sticky-canvas=['"]?1['"]?\]/.test(r.selector) &&
                safeMatches(stickyCanvasProbe, r.selector)
            ),
            `${label}: sticky canvas reveal rule must NOT match when gpu-glass-active is absent`
          ).toBe(false);

          // 4d. @supports not (container-type: scroll-state) fallback on [data-apogee-review-sticky-header='1']
          const fallbackStickyRules = rules.filter(
            (r) =>
              r.atStack.some((at) =>
                /@supports\s+not\s*\(\s*container-type\s*:\s*scroll-state\s*\)/i.test(at)
              ) &&
              /\[data-apogee-review-sticky-header=['"]?1['"]?\]/.test(r.selector) &&
              safeMatches(stickyHeaderProbe, r.selector)
          );
          expect(
            fallbackStickyRules.length,
            `${label}: @supports not (container-type: scroll-state) fallback for [data-apogee-review-sticky-header='1'] must survive LightningCSS minification`
          ).toBeGreaterThanOrEqual(1);
          expect(
            fallbackStickyRules.some(
              (r) =>
                /background(?:-color)?\s*:[^;]*(?:color-mix|var\(--apogee-zone-a\))[^;]*!important/i.test(
                  r.body
                ) && !/backdrop-filter/i.test(r.body)
            ),
            `${label}: @supports not (container-type: scroll-state) fallback must provide opaque theme-tinted backing with zero backdrop-filter`
          ).toBe(true);
        }
      } finally {
        presenceHiddenProbe.remove();
        presenceVisibleProbe.remove();
        splitOverlaidProbe.remove();
        splitClipXRightProbe.remove();
        splitClipXLeftProbe.remove();
        splitClipYBottomProbe.remove();
        splitClipYTopProbe.remove();
        stickyWrapProbe.remove();
        document.documentElement.removeAttribute('data-apogee-active');
        document.documentElement.removeAttribute('data-apogee-stage-active');
        document.documentElement.removeAttribute('data-apogee-gpu-glass-active');
        document.documentElement.removeAttribute('data-apogee-motion');
      }
    });
  });
});
