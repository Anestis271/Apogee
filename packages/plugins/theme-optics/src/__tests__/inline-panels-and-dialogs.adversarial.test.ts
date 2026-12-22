import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, SurfaceRole, WallpaperStatus } from '@apogee/protocol';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  type SurfaceOptions,
} from '@apogee/soft-glass';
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

function createHarness(options?: { config?: ApogeeConfig; surfaceRole?: SurfaceRole }) {
  let config = options?.config ?? makeDefaultConfig();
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
    getConfig: () => config,
    patchConfig: () => {},
    getCapabilities: () => null,
    getWallpaperStatus: () => makeWallpaperStatus(),
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics(options?.surfaceRole ?? 'primary'),
    onStateChange: () => {},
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
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}

function mountBaseWorkbench() {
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

  const header = document.createElement('div');
  header.setAttribute('data-main-content-header', 'true');
  mockRect(header, { top: 0, left: 281, width: 1319, height: 46 });

  const mainBody = document.createElement('div');
  mainBody.setAttribute('data-main-content-body', 'true');
  mockRect(mainBody, { top: 46, left: 281, width: 1319, height: 914 });

  const convView = document.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const autoScroll = document.createElement('div');
  autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
  convView.appendChild(autoScroll);

  const composerOuter = document.createElement('div');
  composerOuter.className = 'surface-composer';
  const composerCard = document.createElement('div');
  composerCard.className = 'surface-composer-card';
  composerCard.style.borderRadius = '20px';
  mockRect(composerCard, { top: 820, left: 420, width: 880, height: 84 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, convView, autoScroll, composerOuter, composerCard };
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
      expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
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

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('theme-optics Plane-2 inline panels & floating dialogs (adversarial black-box)', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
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

  describe('1. Attachment, native geometry, inner-clear & empty-bubble preservation', () => {
    it('attaches all 5 panel families with exact native radii, sets inner-clear ONLY on .agy-takeover-card (never archived Restore button), and preserves :empty bubbles', async () => {
      const dom = mountBaseWorkbench();

      // 1a. Collapsed changed-files-card (12px header)
      const cfCollapsed = document.createElement('div');
      cfCollapsed.setAttribute('data-testid', 'changed-files-card');
      cfCollapsed.style.borderRadius = '0px';
      const cfCollapsedHdr = document.createElement('button');
      cfCollapsedHdr.setAttribute('data-testid', 'changed-files-card-header');
      cfCollapsedHdr.style.borderRadius = '12px';
      cfCollapsed.appendChild(cfCollapsedHdr);
      mockRect(cfCollapsed, { top: 80, left: 420, width: 640, height: 44 });

      // 1b. Expanded changed-files-card (15px top header radius)
      const cfExpanded = document.createElement('div');
      cfExpanded.setAttribute('data-testid', 'changed-files-card');
      cfExpanded.style.borderRadius = '0px';
      const cfExpandedHdr = document.createElement('button');
      cfExpandedHdr.setAttribute('data-testid', 'changed-files-card-header');
      cfExpandedHdr.style.borderTopLeftRadius = '15px';
      cfExpandedHdr.style.borderTopRightRadius = '15px';
      cfExpandedHdr.style.borderBottomLeftRadius = '0px';
      cfExpandedHdr.style.borderBottomRightRadius = '0px';
      const cfFiles = document.createElement('div');
      const cfFilesInner = document.createElement('div');
      cfFilesInner.textContent = 'foo.ts';
      cfFiles.appendChild(cfFilesInner);
      cfExpanded.append(cfExpandedHdr, cfFiles);
      mockRect(cfExpanded, { top: 140, left: 420, width: 640, height: 180 });

      // 2a. Takeover frame > scrollable takeover card + inner button
      const takeoverFrame = document.createElement('div');
      takeoverFrame.className = 'agy-takeover-frame';
      takeoverFrame.style.borderRadius = '0px';
      const takeoverCard = document.createElement('div');
      takeoverCard.className = 'agy-takeover-card';
      takeoverCard.style.borderRadius = '18px';
      takeoverCard.style.overflowY = 'auto';
      const resumeBtn = document.createElement('button');
      resumeBtn.textContent = 'Resume';
      takeoverCard.appendChild(resumeBtn);
      takeoverFrame.appendChild(takeoverCard);
      mockRect(takeoverFrame, { top: 700, left: 420, width: 880, height: 96 });
      mockRect(takeoverCard, { top: 700, left: 420, width: 880, height: 96 });

      // 2b. Archived chat banner + Restore button
      const archivedBanner = document.createElement('div');
      archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
      archivedBanner.style.borderRadius = '14px';
      const archivedText = document.createElement('span');
      archivedText.textContent = 'Archived conversation';
      const restoreBtn = document.createElement('button');
      restoreBtn.textContent = 'Restore';
      restoreBtn.style.borderRadius = '8px';
      archivedBanner.append(archivedText, restoreBtn);
      mockRect(archivedBanner, { top: 640, left: 420, width: 880, height: 48 });

      // 3. Frame-0 modal dialog wrapped in .animate-modalFadeIn (opacity: 0)
      const modalWrapper = document.createElement('div');
      modalWrapper.className = 'fixed inset-0 animate-modalFadeIn';
      modalWrapper.style.opacity = '0';
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'alertdialog');
      dialog.className = 'agy-dialog animate-modalScaleIn';
      dialog.style.opacity = '0';
      dialog.style.borderRadius = '16px';
      dialog.textContent = '确认撤销';
      modalWrapper.appendChild(dialog);
      mockRect(dialog, { top: 280, left: 560, width: 460, height: 210 });

      // 4a & 4b. Artifact cards (standard & NUX bubble-artifact-card)
      const artifactCard = document.createElement('div');
      artifactCard.setAttribute('data-testid', 'artifact-card');
      artifactCard.style.borderRadius = '12px';
      mockRect(artifactCard, { top: 340, left: 420, width: 640, height: 110 });

      const bubbleArtifact = document.createElement('div');
      bubbleArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      bubbleArtifact.style.borderRadius = '20px';
      mockRect(bubbleArtifact, { top: 460, left: 420, width: 640, height: 90 });

      // 5. Proceeded / Rewind .agy-user-bubble pills + empty placeholder
      const bubbleFrame = document.createElement('div');
      bubbleFrame.className = 'agy-user-bubble-frame';

      const proceededPill = document.createElement('div');
      proceededPill.className = 'agy-user-bubble';
      proceededPill.style.borderRadius = '18px';
      const proceededText = document.createElement('span');
      proceededText.textContent = '已继续处理';
      proceededPill.appendChild(proceededText);
      mockRect(proceededPill, { top: 560, left: 960, width: 110, height: 36 });

      const emptyPill = document.createElement('div');
      emptyPill.className = 'agy-user-bubble';
      emptyPill.style.borderRadius = '18px';
      mockRect(emptyPill, { top: 560, left: 820, width: 110, height: 36 });

      bubbleFrame.append(proceededPill, emptyPill);

      dom.autoScroll.append(cfCollapsed, cfExpanded, artifactCard, bubbleArtifact, bubbleFrame);
      dom.mainBody.append(takeoverFrame, archivedBanner);
      document.body.appendChild(modalWrapper);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Verify all expected leaf-plate attachments and inherited native radii
      const expected: Array<[HTMLElement, string, string]> = [
        [cfCollapsed, 'changed-files-card', '12px'],
        [cfExpanded, 'changed-files-card', '15px'],
        [takeoverFrame, 'takeover-card', '18px'],
        [archivedBanner, 'takeover-card', '14px'],
        [dialog, 'dialog', '16px'],
        [artifactCard, 'artifact-card', '12px'],
        [bubbleArtifact, 'artifact-card', '20px'],
        [proceededPill, 'user-bubble', '18px'],
      ];

      for (const [el, role, radius] of expected) {
        expect(el.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(el.getAttribute('data-apogee-glass-role')).toBe(role);
        const plate = getOwnLeafPlate(el);
        expect(plate).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(plate!.style.borderRadius).toBe(radius);
        expect(plate!.style.clipPath).toBe('');
      }

      // Takeover inner-clear contract vs archived Restore button protection
      expect(takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
      expect(takeoverCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(takeoverCard.style.overflowY).toBe('auto');
      expect(resumeBtn.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
      expect(restoreBtn.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
      expect(archivedText.getAttribute('data-apogee-glass-inner-clear')).toBeNull();

      // Frame-0 modal centering wrapper neutralized
      expect(modalWrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');

      // Empty .agy-user-bubble MUST NOT be attached and MUST stay genuinely :empty!
      expect(emptyPill.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(emptyPill.childNodes.length).toBe(0);
      expect(emptyPill.matches(':empty')).toBe(true);

      // Dynamic emptying: if React empties a previously attached .agy-user-bubble, plate MUST detach so :empty is restored!
      proceededText.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(proceededPill.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(proceededPill)).toBeNull();
      expect(proceededPill.childNodes.length).toBe(0);
      expect(proceededPill.matches(':empty')).toBe(true);

      // Detaching takeoverFrame cleans up data-apogee-glass-inner-clear on takeoverCard
      takeoverFrame.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBeNull();

      assertZeroNestedGlass();
    });
  });

  describe('2. Dialog exclusions, non-glass occluders & browser-hole/owned skips', () => {
    it('excludes .settings-modal-container, rounded-none .agy-dialog, and plain [role="dialog"] from Soft Glass and forwards their rects as point-light occluders while excluding open glass .agy-dialog', () => {
      mountBaseWorkbench();

      const settingsModal = document.createElement('div');
      settingsModal.setAttribute('role', 'dialog');
      settingsModal.className = 'agy-dialog settings-modal-container';
      settingsModal.style.borderRadius = '12px';
      mockRect(settingsModal, { top: 40, left: 100, width: 1200, height: 840 });

      const roundedNoneModal = document.createElement('div');
      roundedNoneModal.setAttribute('role', 'dialog');
      roundedNoneModal.className = 'agy-dialog rounded-none';
      mockRect(roundedNoneModal, { top: 0, left: 0, width: 1600, height: 960 });

      const plainModal = document.createElement('div');
      plainModal.setAttribute('role', 'dialog');
      mockRect(plainModal, { top: 180, left: 300, width: 420, height: 240 });

      const glassModal = document.createElement('div');
      glassModal.setAttribute('role', 'dialog');
      glassModal.className = 'agy-dialog';
      glassModal.style.borderRadius = '16px';
      mockRect(glassModal, { top: 240, left: 520, width: 480, height: 220 });

      document.body.append(settingsModal, roundedNoneModal, plainModal, glassModal);

      const occluderSpy = vi.spyOn(SoftGlassEngine.prototype, 'setPointLightOccluderRects');

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(settingsModal.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(settingsModal)).toBeNull();
      expect(roundedNoneModal.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(roundedNoneModal)).toBeNull();
      expect(plainModal.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(plainModal)).toBeNull();

      expect(glassModal.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(glassModal)).not.toBeNull();

      expect(occluderSpy).toHaveBeenCalled();
      const lastRects = occluderSpy.mock.calls.at(-1)?.[0] ?? [];
      expect(lastRects).toEqual(
        expect.arrayContaining([
          { top: 40, left: 100, width: 1200, height: 840 },
          { top: 0, left: 0, width: 1600, height: 960 },
          { top: 180, left: 300, width: 420, height: 240 },
        ])
      );
      expect(lastRects).not.toContainEqual({ top: 240, left: 520, width: 480, height: 220 });
    });

    it('never attaches any of the 5 panel families mounted inside [data-browser-hole="true"] or [data-apogee-owned="1"]', () => {
      const dom = mountBaseWorkbench();

      function buildAllFiveIn(container: HTMLElement) {
        const cf = document.createElement('div');
        cf.setAttribute('data-testid', 'changed-files-card');
        const cfHdr = document.createElement('div');
        cfHdr.setAttribute('data-testid', 'changed-files-card-header');
        cfHdr.style.borderRadius = '12px';
        cf.appendChild(cfHdr);
        mockRect(cf, { top: 80, left: 420, width: 400, height: 48 });

        const tf = document.createElement('div');
        tf.className = 'agy-takeover-frame';
        const tc = document.createElement('div');
        tc.className = 'agy-takeover-card';
        tc.style.borderRadius = '16px';
        tf.appendChild(tc);
        mockRect(tf, { top: 140, left: 420, width: 400, height: 70 });

        const ab = document.createElement('div');
        ab.setAttribute('data-testid', 'archived-chat-banner');
        ab.style.borderRadius = '14px';
        mockRect(ab, { top: 220, left: 420, width: 400, height: 48 });

        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        dlg.className = 'agy-dialog';
        dlg.style.borderRadius = '16px';
        mockRect(dlg, { top: 280, left: 420, width: 400, height: 180 });

        const art = document.createElement('div');
        art.setAttribute('data-testid', 'artifact-card');
        art.style.borderRadius = '12px';
        mockRect(art, { top: 470, left: 420, width: 400, height: 90 });

        const ubf = document.createElement('div');
        ubf.className = 'agy-user-bubble-frame';
        const ub = document.createElement('div');
        ub.className = 'agy-user-bubble';
        ub.style.borderRadius = '18px';
        ub.textContent = 'Proceeded';
        ubf.appendChild(ub);
        mockRect(ub, { top: 570, left: 420, width: 120, height: 36 });

        container.append(cf, tf, ab, dlg, art, ubf);
        return { hosts: [cf, tf, ab, dlg, art, ub], takeoverCard: tc };
      }

      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', 'true');
      const holeSet = buildAllFiveIn(hole);

      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      const ownedSet = buildAllFiveIn(owned);

      dom.mainBody.append(hole, owned);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const leakedHole = holeSet.hosts
        .filter((el) => el.getAttribute('data-apogee-glass-host') !== null || getOwnLeafPlate(el) !== null)
        .map((el) => el.getAttribute('data-apogee-glass-role') ?? el.className);
      const leakedOwned = ownedSet.hosts
        .filter((el) => el.getAttribute('data-apogee-glass-host') !== null || getOwnLeafPlate(el) !== null)
        .map((el) => el.getAttribute('data-apogee-glass-role') ?? el.className);

      expect(leakedHole).toEqual([]);
      expect(leakedOwned).toEqual([]);
      expect(holeSet.takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
      expect(ownedSet.takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
    });
  });

  describe('3. Strict non-nesting invariant vs permitted floating portal overlays inside dialog', () => {
    function makeInlineCards(prefixTop: number) {
      const cf = document.createElement('div');
      cf.setAttribute('data-testid', 'changed-files-card');
      const cfHdr = document.createElement('div');
      cfHdr.setAttribute('data-testid', 'changed-files-card-header');
      cfHdr.style.borderRadius = '12px';
      cf.appendChild(cfHdr);
      mockRect(cf, { top: prefixTop, left: 440, width: 320, height: 40 });

      const art = document.createElement('div');
      art.setAttribute('data-testid', 'artifact-card');
      art.style.borderRadius = '12px';
      mockRect(art, { top: prefixTop + 44, left: 440, width: 320, height: 40 });

      const ubFrame = document.createElement('div');
      ubFrame.className = 'agy-user-bubble-frame';
      const ub = document.createElement('div');
      ub.className = 'agy-user-bubble';
      ub.style.borderRadius = '16px';
      ub.textContent = 'Proceeded';
      ubFrame.appendChild(ub);
      mockRect(ub, { top: prefixTop + 88, left: 440, width: 120, height: 32 });

      const tf = document.createElement('div');
      tf.className = 'agy-takeover-frame';
      const tc = document.createElement('div');
      tc.className = 'agy-takeover-card';
      tc.style.borderRadius = '16px';
      tf.appendChild(tc);
      mockRect(tf, { top: prefixTop + 124, left: 440, width: 320, height: 48 });

      const archived = document.createElement('div');
      archived.setAttribute('data-testid', 'archived-chat-banner');
      archived.style.borderRadius = '12px';
      mockRect(archived, { top: prefixTop + 176, left: 440, width: 320, height: 40 });

      return { containerNodes: [cf, art, ubFrame, tf, archived], hosts: [cf, art, ub, tf, archived], takeoverCard: tc };
    }

    it('refuses inline cards (changed-files-card, artifact-card, user-bubble, takeover-card) nested inside composer, user-bubble, dialog, overview, and GPU glass hosts', async () => {
      const dom = mountBaseWorkbench();

      // 1. Inside Prompt Composer
      const inComposer = makeInlineCards(820);
      dom.composerCard.append(...inComposer.containerNodes);

      // 2. Inside User Message Bubble
      const outerBubble = document.createElement('div');
      outerBubble.setAttribute('data-testid', 'user-message-bubble');
      outerBubble.style.borderRadius = '20px';
      mockRect(outerBubble, { top: 80, left: 420, width: 520, height: 260 });
      const inBubble = makeInlineCards(100);
      outerBubble.append(...inBubble.containerNodes);
      dom.autoScroll.appendChild(outerBubble);

      // 3. Inside Floating Modal Dialog
      const outerDialog = document.createElement('div');
      outerDialog.setAttribute('role', 'dialog');
      outerDialog.className = 'agy-dialog';
      outerDialog.style.borderRadius = '16px';
      mockRect(outerDialog, { top: 140, left: 420, width: 520, height: 320 });
      const inDialog = makeInlineCards(160);
      outerDialog.append(...inDialog.containerNodes);
      document.body.appendChild(outerDialog);

      // 4. Inside Overview Panel (single mode)
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.style.borderRadius = '14px';
      mockRect(overviewHost, { top: 60, left: 980, width: 380, height: 360 });
      mockRect(overviewPanel, { top: 60, left: 980, width: 380, height: 360 });
      const inOverview = makeInlineCards(80);
      overviewPanel.append(...inOverview.containerNodes);
      overviewHost.appendChild(overviewPanel);
      document.body.appendChild(overviewHost);

      // 5. Inside GPU Glass Host ([data-apogee-gpu-glass-host="1"])
      const gpuGlassHost = document.createElement('div');
      gpuGlassHost.setAttribute('data-apogee-gpu-glass-host', '1');
      mockRect(gpuGlassHost, { top: 460, left: 420, width: 500, height: 260 });
      const inGpuHost = makeInlineCards(480);
      gpuGlassHost.append(...inGpuHost.containerNodes);
      dom.mainBody.appendChild(gpuGlassHost);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Outer leaf-plate hosts MUST be attached
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(outerBubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(outerDialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Every nested inline card across ALL 5 outer host categories MUST be refused!
      for (const group of [inComposer, inBubble, inDialog, inOverview, inGpuHost]) {
        for (const nestedEl of group.hosts) {
          expect(nestedEl.getAttribute('data-apogee-glass-host')).toBeNull();
          expect(nestedEl.getAttribute('data-apogee-glass-role')).toBeNull();
          expect(nestedEl.getAttribute('data-apogee-glass-attached')).toBeNull();
          expect(getOwnLeafPlate(nestedEl)).toBeNull();
        }
        expect(group.takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
      }

      // Dynamic late insertion into an already-attached dialog MUST also be refused
      const lateArtifact = document.createElement('div');
      lateArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      lateArtifact.style.borderRadius = '16px';
      mockRect(lateArtifact, { top: 200, left: 460, width: 300, height: 80 });
      outerDialog.appendChild(lateArtifact);
      await flushMicrotasks();
      raf!.flushAll();

      expect(lateArtifact.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(lateArtifact)).toBeNull();

      assertZeroNestedGlass();
    });

    it('permits floating portal overlays (menu, popover, nested dialog) mounted inside a dialog leaf-plate host as non-nested siblings while still refusing inline cards in the same dialog', () => {
      mountBaseWorkbench();

      const parentDialog = document.createElement('div');
      parentDialog.setAttribute('role', 'dialog');
      parentDialog.className = 'agy-dialog';
      parentDialog.style.borderRadius = '16px';
      mockRect(parentDialog, { top: 140, left: 400, width: 560, height: 420 });

      // Portal container mounted inside dialog (e.g. Base UI Portal container={dialogRef})
      const portalContainer = document.createElement('div');
      portalContainer.setAttribute('data-base-ui-portal', '');

      const portaledMenu = document.createElement('div');
      portaledMenu.setAttribute('role', 'menu');
      portaledMenu.className = 'agy-overlay surface-glass';
      portaledMenu.style.borderRadius = '10px';
      mockRect(portaledMenu, { top: 220, left: 520, width: 240, height: 180 });

      const portaledPopover = document.createElement('div');
      portaledPopover.setAttribute('data-popover-popup', '');
      portaledPopover.className = 'agy-overlay surface-glass';
      portaledPopover.style.borderRadius = '12px';
      mockRect(portaledPopover, { top: 240, left: 780, width: 260, height: 160 });

      const nestedDialog = document.createElement('div');
      nestedDialog.setAttribute('role', 'alertdialog');
      nestedDialog.className = 'agy-dialog';
      nestedDialog.style.borderRadius = '14px';
      mockRect(nestedDialog, { top: 260, left: 540, width: 380, height: 180 });

      // Inline card inside the same dialog MUST still be refused
      const inlineArtifact = document.createElement('div');
      inlineArtifact.setAttribute('data-testid', 'artifact-card');
      inlineArtifact.style.borderRadius = '12px';
      mockRect(inlineArtifact, { top: 380, left: 440, width: 360, height: 80 });

      portalContainer.append(portaledMenu, portaledPopover, nestedDialog);
      parentDialog.append(inlineArtifact, portalContainer);
      document.body.appendChild(parentDialog);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const parentPlate = getOwnLeafPlate(parentDialog);
      expect(parentDialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(parentPlate).not.toBeNull();
      expect(parentPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');

      for (const [overlay, expectedRole, expectedRadius] of [
        [portaledMenu, 'menu', '10px'],
        [portaledPopover, 'popover', '12px'],
        [nestedDialog, 'dialog', '14px'],
      ] as const) {
        expect(overlay.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(overlay.getAttribute('data-apogee-glass-role')).toBe(expectedRole);
        const plate = getOwnLeafPlate(overlay);
        expect(plate).not.toBeNull();
        expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        expect(plate!.style.borderRadius).toBe(expectedRadius);
        expect(parentPlate!.contains(plate)).toBe(false);
      }

      // Inline card in the same dialog MUST remain refused
      expect(inlineArtifact.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(inlineArtifact)).toBeNull();

      assertZeroNestedGlass();
    });
  });

  describe('4. Viewport culling, dialog enter motion, portal microtask sync & theme.css invariants', () => {
    it('attaches changed-files-card, artifact-card, and .agy-user-bubble with viewportCulling: true, and takeover-card & dialog with viewportCulling: false', () => {
      const dom = mountBaseWorkbench();

      const cfCard = document.createElement('div');
      cfCard.setAttribute('data-testid', 'changed-files-card');
      const cfHdr = document.createElement('div');
      cfHdr.setAttribute('data-testid', 'changed-files-card-header');
      cfHdr.style.borderRadius = '12px';
      cfCard.appendChild(cfHdr);
      mockRect(cfCard, { top: 80, left: 420, width: 600, height: 44 });

      const artifactCard = document.createElement('div');
      artifactCard.setAttribute('data-testid', 'artifact-card');
      artifactCard.style.borderRadius = '12px';
      mockRect(artifactCard, { top: 140, left: 420, width: 600, height: 100 });

      const bubbleArtifact = document.createElement('div');
      bubbleArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      bubbleArtifact.style.borderRadius = '16px';
      mockRect(bubbleArtifact, { top: 260, left: 420, width: 600, height: 80 });

      const ubFrame = document.createElement('div');
      ubFrame.className = 'agy-user-bubble-frame';
      const userBubble = document.createElement('div');
      userBubble.className = 'agy-user-bubble';
      userBubble.style.borderRadius = '18px';
      userBubble.textContent = '已继续处理';
      ubFrame.appendChild(userBubble);
      mockRect(userBubble, { top: 360, left: 860, width: 120, height: 36 });

      const takeoverFrame = document.createElement('div');
      takeoverFrame.className = 'agy-takeover-frame';
      const takeoverCard = document.createElement('div');
      takeoverCard.className = 'agy-takeover-card';
      takeoverCard.style.borderRadius = '18px';
      takeoverFrame.appendChild(takeoverCard);
      mockRect(takeoverFrame, { top: 700, left: 420, width: 880, height: 84 });

      const archivedBanner = document.createElement('div');
      archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
      archivedBanner.style.borderRadius = '14px';
      mockRect(archivedBanner, { top: 640, left: 420, width: 880, height: 48 });

      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      mockRect(dialog, { top: 240, left: 520, width: 460, height: 220 });

      dom.autoScroll.append(cfCard, artifactCard, bubbleArtifact, ubFrame);
      dom.mainBody.append(takeoverFrame, archivedBanner);
      document.body.appendChild(dialog);

      const attachOptionsByHost = new Map<HTMLElement, SurfaceOptions | undefined>();
      const origAttach = SoftGlassEngine.prototype.attachSurface;
      vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
        this: SoftGlassEngine,
        el: HTMLElement,
        opts?: SurfaceOptions
      ) {
        if (el.getAttribute('data-apogee-glass-plate') === '1' && el.parentElement) {
          attachOptionsByHost.set(el.parentElement, opts);
        }
        return origAttach.call(this, el, opts);
      });

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(attachOptionsByHost.get(cfCard)?.viewportCulling).toBe(true);
      expect(attachOptionsByHost.get(artifactCard)?.viewportCulling).toBe(true);
      expect(attachOptionsByHost.get(bubbleArtifact)?.viewportCulling).toBe(true);
      expect(attachOptionsByHost.get(userBubble)?.viewportCulling).toBe(true);

      expect(attachOptionsByHost.get(takeoverFrame)?.viewportCulling).toBe(false);
      expect(attachOptionsByHost.get(archivedBanner)?.viewportCulling).toBe(false);
      expect(attachOptionsByHost.get(dialog)?.viewportCulling).toBe(false);
    });

    it('reuses zero-overshoot SmoothHeight on changed-files-card, takeover-frame, artifact-card, and dialog while keeping user-bubble and archived-chat-banner direct 1:1', () => {
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = HTMLElement.prototype.animate;

      const instances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      class ControlledResizeObserver {
        private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set<Element>() };
          instances.push(this.rec);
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

      const animatedCalls = new Map<HTMLElement, Array<{ keyframes: Keyframe[] | PropertyIndexedKeyframes | null; options: KeyframeAnimationOptions | number | undefined }>>();
      HTMLElement.prototype.animate = vi.fn(function (
        this: HTMLElement,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: KeyframeAnimationOptions | number
      ) {
        const list = animatedCalls.get(this) ?? [];
        list.push({ keyframes, options });
        animatedCalls.set(this, list);
        const listeners: Record<string, Array<() => void>> = {};
        return {
          playState: 'running',
          currentTime: 0,
          cancel: vi.fn(),
          finish: vi.fn(() => {
            for (const fn of listeners.finish ?? []) fn();
          }),
          addEventListener: vi.fn((type: string, fn: () => void) => {
            (listeners[type] ??= []).push(fn);
          }),
          removeEventListener: vi.fn(),
        } as unknown as Animation;
      });
      window.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;

      const fireResize = (el: HTMLElement, width: number, height: number) => {
        mockRect(el, { top: 100, left: 420, width, height });
        const entry = {
          target: el,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const inst of instances) {
          if (inst.targets.has(el)) {
            inst.cb([entry], {} as ResizeObserver);
          }
        }
      };

      try {
        const dom = mountBaseWorkbench();

        const cfCard = document.createElement('div');
        cfCard.setAttribute('data-testid', 'changed-files-card');
        const cfHdr = document.createElement('div');
        cfHdr.setAttribute('data-testid', 'changed-files-card-header');
        cfHdr.style.borderRadius = '12px';
        cfCard.appendChild(cfHdr);
        mockRect(cfCard, { top: 80, left: 420, width: 600, height: 44 });

        const takeoverFrame = document.createElement('div');
        takeoverFrame.className = 'agy-takeover-frame';
        const takeoverCard = document.createElement('div');
        takeoverCard.className = 'agy-takeover-card';
        takeoverCard.style.borderRadius = '18px';
        takeoverFrame.appendChild(takeoverCard);
        mockRect(takeoverFrame, { top: 680, left: 420, width: 880, height: 80 });

        const archivedBanner = document.createElement('div');
        archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
        archivedBanner.style.borderRadius = '14px';
        mockRect(archivedBanner, { top: 620, left: 420, width: 880, height: 48 });

        const artifactCard = document.createElement('div');
        artifactCard.setAttribute('data-testid', 'artifact-card');
        artifactCard.style.borderRadius = '12px';
        mockRect(artifactCard, { top: 140, left: 420, width: 600, height: 140 });

        const ubFrame = document.createElement('div');
        ubFrame.className = 'agy-user-bubble-frame';
        const userBubble = document.createElement('div');
        userBubble.className = 'agy-user-bubble';
        userBubble.style.borderRadius = '18px';
        userBubble.textContent = 'Proceeded';
        ubFrame.appendChild(userBubble);
        mockRect(userBubble, { top: 300, left: 860, width: 120, height: 36 });

        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        dialog.className = 'agy-dialog';
        dialog.style.borderRadius = '16px';
        mockRect(dialog, { top: 240, left: 520, width: 460, height: 200 });

        dom.autoScroll.append(cfCard, artifactCard, ubFrame);
        dom.mainBody.append(takeoverFrame, archivedBanner);
        document.body.appendChild(dialog);

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        // Let dialog enter phase settle so SmoothHeight is not suppressed by starting/entering
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Seed initial ResizeObserver measurements, then trigger discrete width-invariant height deltas
        fireResize(cfCard, 600, 44);
        fireResize(takeoverFrame, 880, 80);
        fireResize(archivedBanner, 880, 48);
        fireResize(artifactCard, 600, 140);
        fireResize(userBubble, 120, 36);
        fireResize(dialog, 460, 200);
        animatedCalls.clear();

        fireResize(cfCard, 600, 220); // expanded
        fireResize(takeoverFrame, 880, 180);
        fireResize(archivedBanner, 880, 80);
        fireResize(artifactCard, 600, 96); // Proceed button collapsed
        fireResize(userBubble, 120, 72);
        fireResize(dialog, 460, 320);

        for (const smoothEl of [cfCard, takeoverFrame, artifactCard, dialog]) {
          const calls = animatedCalls.get(smoothEl) ?? [];
          expect(calls.length).toBeGreaterThanOrEqual(1);
          const opts = calls[0].options as KeyframeAnimationOptions | undefined;
          expect(String(opts?.easing ?? '')).toContain('linear(');
        }

        // User bubbles & fixed single-line archived banner stay direct 1:1 (zero SmoothHeight WAAPI)
        expect(animatedCalls.get(userBubble) ?? []).toHaveLength(0);
        expect(animatedCalls.get(archivedBanner) ?? []).toHaveLength(0);
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });

    it('synchronously mounts/detaches .agy-dialog in the portal mutation microtask, drives starting -> entering -> steady across precision/reduced/off, and cancels immediately on [data-closed]', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      // 1. motion: 'precision' — synchronous microtask mount + starting -> entering -> steady
      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const wrapper1 = document.createElement('div');
      wrapper1.className = 'fixed inset-0 animate-modalFadeIn';
      wrapper1.style.opacity = '0';
      const dialog1 = document.createElement('div');
      dialog1.setAttribute('role', 'dialog');
      dialog1.className = 'agy-dialog animate-modalScaleIn';
      dialog1.style.opacity = '0';
      dialog1.style.borderRadius = '16px';
      mockRect(dialog1, { top: 240, left: 520, width: 460, height: 220 });
      wrapper1.appendChild(dialog1);
      portal.appendChild(wrapper1);

      // Await microtasks ONLY (ZERO rAF flushed yet!) -> synchronous pre-first-paint mount!
      await flushMicrotasks();
      expect(dialog1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dialog1.getAttribute('data-apogee-glass-role')).toBe('dialog');
      expect(getOwnLeafPlate(dialog1)?.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(wrapper1.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(dialog1.getAttribute('data-apogee-dialog-phase')).toBe('starting');

      // Advance rAF(s) -> transitions to entering
      raf!.flushNext();
      if (dialog1.getAttribute('data-apogee-dialog-phase') === 'starting') {
        raf!.flushNext();
      }
      expect(dialog1.getAttribute('data-apogee-dialog-phase')).toBe('entering');

      // Advance settle timer -> steady (phase attribute cleared, glass plate intact)
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(dialog1.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(dialog1.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(getOwnLeafPlate(dialog1)).not.toBeNull();

      // Synchronous microtask detach when [data-closed] toggles on!
      dialog1.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(dialog1.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(dialog1.getAttribute('data-apogee-glass-role')).toBeNull();
      expect(dialog1.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(dialog1)).toBeNull();
      expect(wrapper1.getAttribute('data-apogee-modal-wrapper')).toBeNull();
      wrapper1.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 2. Immediate cancel on [data-closed] BEFORE rAF leaves zero stale 'entering' phase
      const wrapperCancel = document.createElement('div');
      wrapperCancel.className = 'animate-modalFadeIn';
      wrapperCancel.style.opacity = '0';
      const dialogCancel = document.createElement('div');
      dialogCancel.setAttribute('role', 'alertdialog');
      dialogCancel.className = 'agy-dialog';
      dialogCancel.style.borderRadius = '14px';
      mockRect(dialogCancel, { top: 260, left: 540, width: 420, height: 180 });
      wrapperCancel.appendChild(dialogCancel);
      portal.appendChild(wrapperCancel);

      await flushMicrotasks();
      expect(dialogCancel.getAttribute('data-apogee-dialog-phase')).toBe('starting');

      // Close immediately mid-starting before any rAF runs!
      dialogCancel.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(dialogCancel.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(dialogCancel.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(wrapperCancel.getAttribute('data-apogee-modal-wrapper')).toBeNull();

      // Flushing rAFs and timers MUST NOT re-stamp 'entering' or wrapper attr onto the closed dialog
      raf!.flushAll();
      vi.advanceTimersByTime(1000);
      raf!.flushAll();
      expect(dialogCancel.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(dialogCancel.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(wrapperCancel.getAttribute('data-apogee-modal-wrapper')).toBeNull();
      wrapperCancel.remove();

      // 3. motion: 'reduced' — runs starting -> entering -> steady without getting stuck
      const reducedCfg = makeDefaultConfig({ theme: { motion: 'reduced' } });
      h.setConfig(reducedCfg);
      themeOpticsPlugin.onConfig?.(reducedCfg);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-motion')).toBe('reduced');

      const dialogReduced = document.createElement('div');
      dialogReduced.setAttribute('role', 'dialog');
      dialogReduced.className = 'agy-dialog';
      dialogReduced.style.borderRadius = '16px';
      mockRect(dialogReduced, { top: 240, left: 520, width: 460, height: 220 });
      portal.appendChild(dialogReduced);

      await flushMicrotasks();
      expect(dialogReduced.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dialogReduced.getAttribute('data-apogee-dialog-phase')).toBe('starting');
      raf!.flushNext();
      if (dialogReduced.getAttribute('data-apogee-dialog-phase') === 'starting') {
        raf!.flushNext();
      }
      expect(dialogReduced.getAttribute('data-apogee-dialog-phase')).toBe('entering');
      vi.advanceTimersByTime(400);
      raf!.flushAll();
      expect(dialogReduced.getAttribute('data-apogee-dialog-phase')).toBeNull();
      dialogReduced.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 4. motion: 'off' — attaches immediately with ZERO enter phase animation
      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();
      expect(document.documentElement.getAttribute('data-apogee-motion')).toBe('off');

      const dialogOff = document.createElement('div');
      dialogOff.setAttribute('role', 'dialog');
      dialogOff.className = 'agy-dialog';
      dialogOff.style.borderRadius = '16px';
      mockRect(dialogOff, { top: 240, left: 520, width: 460, height: 220 });
      portal.appendChild(dialogOff);

      await flushMicrotasks();
      expect(dialogOff.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dialogOff.getAttribute('data-apogee-dialog-phase')).toBeNull();
      raf!.flushAll();
      expect(dialogOff.getAttribute('data-apogee-dialog-phase')).toBeNull();

      // Closing via `hidden` and `data-state="closed"` also detaches immediately
      dialogOff.hidden = true;
      await flushMicrotasks();
      expect(dialogOff.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(dialogOff)).toBeNull();
      dialogOff.hidden = false;
      await flushMicrotasks();
      expect(dialogOff.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      dialogOff.setAttribute('data-state', 'closed');
      await flushMicrotasks();
      expect(dialogOff.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(dialogOff)).toBeNull();
    });

    it('enforces zero @keyframes, zero border-radius:, and zero raw host selectors (data-testid= / .agy-) in theme.css (both raw and LightningCSS-minified)', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      for (const css of [rawNoComments, minified]) {
        expect(css.length).toBeGreaterThan(500);
        expect(css).not.toMatch(/@keyframes\b/i);
        expect(css).not.toMatch(/@property\b/i);
        expect(css).not.toMatch(/border-radius\s*:/i);
        expect(css).not.toMatch(/backdrop-filter\s*:\s*blur\(/i);
        expect(css).not.toMatch(/data-testid\s*=/i);
        expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);
      }

      // Verify essential new panel & dialog CSS rules compile intact through LightningCSS
      expect(minified).toContain('data-apogee-glass-inner-clear');
      expect(minified).toContain('changed-files-card');
      expect(minified).toContain('data-apogee-modal-wrapper');
      expect(minified).toContain('data-apogee-dialog-phase');
      expect(minified).toContain('[data-closed]');
    });
  });

  describe('5. Lifecycle idempotency & zero-residue teardown', () => {
    it('stays idempotent across repeated config updates, cleans up completely when stage disables (kind: "none"), re-attaches cleanly, and leaves zero residue or dangling timers on abort', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const dom = mountBaseWorkbench();

      const cfCard = document.createElement('div');
      cfCard.setAttribute('data-testid', 'changed-files-card');
      const cfHdr = document.createElement('div');
      cfHdr.setAttribute('data-testid', 'changed-files-card-header');
      cfHdr.style.borderRadius = '12px';
      cfCard.appendChild(cfHdr);
      mockRect(cfCard, { top: 80, left: 420, width: 600, height: 48 });

      const takeoverFrame = document.createElement('div');
      takeoverFrame.className = 'agy-takeover-frame';
      const takeoverCard = document.createElement('div');
      takeoverCard.className = 'agy-takeover-card';
      takeoverCard.style.borderRadius = '18px';
      takeoverFrame.appendChild(takeoverCard);
      mockRect(takeoverFrame, { top: 700, left: 420, width: 880, height: 84 });

      const archivedBanner = document.createElement('div');
      archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
      archivedBanner.style.borderRadius = '14px';
      const restoreBtn = document.createElement('button');
      restoreBtn.textContent = 'Restore';
      archivedBanner.appendChild(restoreBtn);
      mockRect(archivedBanner, { top: 640, left: 420, width: 880, height: 48 });

      const artifactCard = document.createElement('div');
      artifactCard.setAttribute('data-testid', 'artifact-card');
      artifactCard.style.borderRadius = '12px';
      mockRect(artifactCard, { top: 140, left: 420, width: 600, height: 100 });

      const ubFrame = document.createElement('div');
      ubFrame.className = 'agy-user-bubble-frame';
      const userBubble = document.createElement('div');
      userBubble.className = 'agy-user-bubble';
      userBubble.style.borderRadius = '18px';
      userBubble.textContent = 'Rewind';
      ubFrame.appendChild(userBubble);
      mockRect(userBubble, { top: 260, left: 860, width: 110, height: 34 });

      const modalWrapper = document.createElement('div');
      modalWrapper.className = 'animate-modalFadeIn';
      modalWrapper.style.opacity = '0';
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      modalWrapper.appendChild(dialog);
      mockRect(dialog, { top: 240, left: 520, width: 460, height: 220 });

      dom.autoScroll.append(cfCard, artifactCard, ubFrame);
      dom.mainBody.append(takeoverFrame, archivedBanner);
      document.body.appendChild(modalWrapper);

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Idempotency: repeated onConfig calls MUST NOT duplicate plates or leak refcounts
      for (const preset of ['aurora', 'cobalt', 'prism'] as const) {
        const next = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset } },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        raf!.flushAll();
      }

      const hosts = [cfCard, takeoverFrame, archivedBanner, artifactCard, userBubble, dialog];
      for (const hostEl of hosts) {
        expect(hostEl.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      // Disable stage (source: { kind: 'none' }) -> ZERO glass plates or glass/dialog/inner-clear attrs
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-light="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-role]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-inner-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-modal-wrapper]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-dialog-phase]')).toHaveLength(0);
      expect(takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBeNull();
      expect(modalWrapper.getAttribute('data-apogee-modal-wrapper')).toBeNull();
      expect(dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();

      // Re-enable stage -> clean re-attachment (dialog starts fresh in 'starting'/'entering' phase)
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      for (const hostEl of hosts) {
        expect(hostEl.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(hostEl.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
      }
      expect(takeoverCard.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
      expect(modalWrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');

      // Mount a fresh dialog so its enter-phase rAF + settle timer are actively pending when aborting
      const midFlightWrapper = document.createElement('div');
      midFlightWrapper.className = 'animate-modalFadeIn';
      midFlightWrapper.style.opacity = '0';
      const midFlightDialog = document.createElement('div');
      midFlightDialog.setAttribute('role', 'alertdialog');
      midFlightDialog.className = 'agy-dialog';
      midFlightDialog.style.borderRadius = '14px';
      mockRect(midFlightDialog, { top: 300, left: 540, width: 420, height: 180 });
      midFlightWrapper.appendChild(midFlightDialog);
      document.body.appendChild(midFlightWrapper);
      await flushMicrotasks();
      expect(midFlightDialog.getAttribute('data-apogee-dialog-phase')).toBe('starting');

      // Abort mid-flight (while dialog phase timers/rAFs are active!) -> ZERO residue anywhere
      ac.abort();

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Flush pending rAFs, advance timers, trigger resize & DOM mutations -> ZERO post-abort writes!
      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();
      window.dispatchEvent(new Event('resize'));

      const postAbortDialog = document.createElement('div');
      postAbortDialog.setAttribute('role', 'dialog');
      postAbortDialog.className = 'agy-dialog';
      mockRect(postAbortDialog, { top: 200, left: 400, width: 400, height: 200 });
      document.body.appendChild(postAbortDialog);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(1000);

      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });
  });

  describe('Inline Step Plan / Checklist Cards ([data-testid="step-plan"])', () => {
    function installMockCanvasContexts(): () => void {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
      const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
      let dataUrlSeq = 0;

      const makeGrad = () => ({ addColorStop: vi.fn() });

      HTMLCanvasElement.prototype.getContext = vi.fn(function (
        this: HTMLCanvasElement,
        type: string
      ) {
        if (type === 'webgl2') {
          const existing = glByCanvas.get(this);
          if (existing) return existing;
          const gl = {
            canvas: this,
            VERTEX_SHADER: 0x8b31,
            FRAGMENT_SHADER: 0x8b30,
            COMPILE_STATUS: 0x8b81,
            LINK_STATUS: 0x8b82,
            ARRAY_BUFFER: 0x8892,
            STATIC_DRAW: 0x88e4,
            FLOAT: 0x1406,
            TEXTURE_2D: 0x0de1,
            TEXTURE_MIN_FILTER: 0x2801,
            TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802,
            TEXTURE_WRAP_T: 0x2803,
            LINEAR: 0x2601,
            REPEAT: 0x2901,
            CLAMP_TO_EDGE: 0x812f,
            UNPACK_ALIGNMENT: 0x0cf5,
            RGBA: 0x1908,
            UNSIGNED_BYTE: 0x1401,
            TEXTURE0: 0x84c0,
            TEXTURE1: 0x84c1,
            SCISSOR_TEST: 0x0c11,
            COLOR_BUFFER_BIT: 0x4000,
            BLEND: 0x0be2,
            ZERO: 0,
            ONE: 1,
            ONE_MINUS_SRC_ALPHA: 0x0303,
            TRIANGLES: 0x0004,
            MAX_TEXTURE_SIZE: 0x0d33,
            createShader: vi.fn(() => ({} as WebGLShader)),
            shaderSource: vi.fn(),
            compileShader: vi.fn(),
            getShaderParameter: vi.fn(() => true),
            getShaderInfoLog: vi.fn(() => ''),
            deleteShader: vi.fn(),
            createProgram: vi.fn(() => ({} as WebGLProgram)),
            attachShader: vi.fn(),
            linkProgram: vi.fn(),
            getProgramParameter: vi.fn(() => true),
            getProgramInfoLog: vi.fn(() => ''),
            deleteProgram: vi.fn(),
            createVertexArray: vi.fn(() => ({} as WebGLVertexArrayObject)),
            bindVertexArray: vi.fn(),
            deleteVertexArray: vi.fn(),
            createBuffer: vi.fn(() => ({} as WebGLBuffer)),
            bindBuffer: vi.fn(),
            bufferData: vi.fn(),
            deleteBuffer: vi.fn(),
            getAttribLocation: vi.fn(() => 0),
            enableVertexAttribArray: vi.fn(),
            vertexAttribPointer: vi.fn(),
            createTexture: vi.fn(() => ({} as WebGLTexture)),
            bindTexture: vi.fn(),
            texParameteri: vi.fn(),
            texImage2D: vi.fn(),
            deleteTexture: vi.fn(),
            pixelStorei: vi.fn(),
            activeTexture: vi.fn(),
            getUniformLocation: vi.fn(() => ({} as WebGLUniformLocation)),
            useProgram: vi.fn(),
            enable: vi.fn(),
            disable: vi.fn(),
            viewport: vi.fn(),
            scissor: vi.fn(),
            clearColor: vi.fn(),
            clear: vi.fn(),
            blendFunc: vi.fn(),
            blendFuncSeparate: vi.fn(),
            getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
            uniform1i: vi.fn(),
            uniform1f: vi.fn(),
            uniform2f: vi.fn(),
            uniform4f: vi.fn(),
            uniform4fv: vi.fn(),
            uniform1fv: vi.fn(),
            drawArrays: vi.fn(),
            getExtension: vi.fn(() => ({ loseContext: vi.fn() })),
          } as unknown as WebGL2RenderingContext;
          glByCanvas.set(this, gl);
          return gl;
        }
        if (type === '2d') {
          if (glByCanvas.has(this)) return null;
          const existing = ctx2dByCanvas.get(this);
          if (existing) return existing;
          const ctx2d = {
            canvas: this,
            globalAlpha: 1,
            globalCompositeOperation: 'source-over',
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            save: vi.fn(),
            restore: vi.fn(),
            setTransform: vi.fn(),
            translate: vi.fn(),
            scale: vi.fn(),
            beginPath: vi.fn(),
            closePath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            arc: vi.fn(),
            rect: vi.fn(),
            clip: vi.fn(),
            fill: vi.fn(),
            stroke: vi.fn(),
            clearRect: vi.fn(),
            fillRect: vi.fn(),
            fillText: vi.fn(),
            drawImage: vi.fn(),
            createLinearGradient: vi.fn(makeGrad),
            createRadialGradient: vi.fn(makeGrad),
            createImageData: vi.fn((w: number, h: number) => ({
              width: w,
              height: h,
              data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
            })),
            putImageData: vi.fn(),
            getImageData: vi.fn(() => {
              throw new Error('getImageData is strictly forbidden on renderer main thread');
            }),
          } as unknown as CanvasRenderingContext2D;
          ctx2dByCanvas.set(this, ctx2d);
          return ctx2d;
        }
        return null;
      }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

      HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
        dataUrlSeq += 1;
        return `data:image/png;base64,${btoa(`mock-step-plan-${dataUrlSeq}`)}`;
      }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

      return () => {
        HTMLCanvasElement.prototype.getContext = origGetContext;
        HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      };
    }

    function buildStepPlanCard(options?: {
      scrollable?: boolean;
      radius?: string;
      rect?: { top: number; left: number; width: number; height: number };
      steps?: Array<{ status: 'done' | 'in_progress' | 'pending'; text: string }>;
    }) {
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'step-plan');
      card.className = options?.scrollable
        ? 'rounded-xl border border-border overflow-hidden my-1.5'
        : 'rounded-xl border border-border px-3 py-2 my-1.5';
      if (options?.radius !== undefined) {
        card.style.borderRadius = options.radius;
      }
      mockRect(card, options?.rect ?? { top: 140, left: 420, width: 620, height: 120 });

      const steps = options?.steps ?? [
        { status: 'done', text: 'Analyze requirements' },
        { status: 'in_progress', text: 'Implement step plan glass' },
        { status: 'pending', text: 'Verify zero-residue teardown' },
      ];
      const ol = document.createElement('ol');
      ol.setAttribute(
        'aria-label',
        `${steps.filter((s) => s.status === 'done').length} of ${steps.length} steps completed`
      );
      ol.className = 'm-0 flex list-none flex-col gap-2 p-0';

      const items: HTMLLIElement[] = [];
      for (const step of steps) {
        const li = document.createElement('li');
        li.setAttribute('data-testid', 'step-plan-item');
        li.setAttribute('data-status', step.status);
        li.textContent = step.text;
        ol.appendChild(li);
        items.push(li);
      }

      let scrollWrapper: HTMLDivElement | null = null;
      if (options?.scrollable) {
        scrollWrapper = document.createElement('div');
        scrollWrapper.className = 'px-3 py-2 outline-none max-h-48 overflow-y-auto';
        scrollWrapper.style.overflowY = 'auto';
        scrollWrapper.appendChild(ol);
        card.appendChild(scrollWrapper);
      } else {
        card.appendChild(ol);
      }

      return { card, scrollWrapper, ol, items };
    }

    it('attaches Tier-2 leaf-plate + sg-point-light-local strictly before <ol> (and before inner scroll wrapper), enables viewportCulling: true & sizeQuantization: 4, and ignores [data-testid="step-plan-chip"]', () => {
      const restoreCanvas = installMockCanvasContexts();
      try {
        const dom = mountBaseWorkbench();

        const liveCard = buildStepPlanCard({
          rect: { top: 120, left: 420, width: 620, height: 120 },
        });
        const customRadiusCard = buildStepPlanCard({
          radius: '16px',
          rect: { top: 260, left: 420, width: 620, height: 120 },
        });
        const scrollableCard = buildStepPlanCard({
          scrollable: true,
          radius: '14px',
          rect: { top: 400, left: 420, width: 620, height: 192 },
        });

        const chipTrigger = document.createElement('button');
        chipTrigger.type = 'button';
        chipTrigger.setAttribute('data-testid', 'step-plan-chip');
        chipTrigger.className = 'rounded-xl border border-border px-2.5 py-1';
        chipTrigger.style.borderRadius = '12px';
        chipTrigger.textContent = '1 of 3 steps completed';
        mockRect(chipTrigger, { top: 80, left: 420, width: 180, height: 32 });

        dom.autoScroll.append(
          chipTrigger,
          liveCard.card,
          customRadiusCard.card,
          scrollableCard.card
        );

        const attachOptionsByHost = new Map<HTMLElement, SurfaceOptions | undefined>();
        const origAttach = SoftGlassEngine.prototype.attachSurface;
        vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
          this: SoftGlassEngine,
          el: HTMLElement,
          opts?: SurfaceOptions
        ) {
          if (el.getAttribute('data-apogee-glass-plate') === '1' && el.parentElement) {
            attachOptionsByHost.set(el.parentElement, opts);
          }
          return origAttach.call(this, el, opts);
        });

        const h = trackHarness({ config: makeDefaultConfig() });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Sweep pointer over both live and scrollable cards so local point-light canvases mount
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(560, 180, true, true);
          raf!.flushAll();
          engine.setPointLightCursor(560, 460, true, true);
          raf!.flushAll();
        } finally {
          releaseSharedSoftGlassEngine(document);
        }

        const expectedCards: Array<[typeof liveCard, string]> = [
          [liveCard, '12px'],
          [customRadiusCard, '16px'],
          [scrollableCard, '14px'],
        ];

        for (const [entry, expectedRadius] of expectedCards) {
          const { card } = entry;
          expect(card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
          expect(card.getAttribute('data-apogee-glass-role')).toBe('step-plan');

          const plate = getOwnLeafPlate(card);
          expect(plate).not.toBeNull();
          expect(plate!.getAttribute('data-apogee-glass-attached')).toBe('1');
          expect(plate!.style.borderRadius).toBe(expectedRadius);
          expect(plate!.style.clipPath).toBe('');

          const opts = attachOptionsByHost.get(card);
          expect(opts?.viewportCulling).toBe(true);
          expect(opts?.sizeQuantization).toBe(4);
        }

        // Strict child ordering on live card: [data-apogee-glass-plate="1"] -> canvas.sg-point-light-local -> <ol>
        const livePlate = getOwnLeafPlate(liveCard.card)!;
        const liveCanvas = liveCard.card.querySelector<HTMLCanvasElement>(
          ':scope > canvas.sg-point-light-local'
        );
        expect(liveCanvas).not.toBeNull();
        expect(liveCanvas!.getAttribute('data-apogee-owned')).toBe('1');
        expect(liveCanvas!.getAttribute('data-apogee-glass-light')).toBe('1');

        const liveChildren = Array.from(liveCard.card.children);
        expect(liveChildren.indexOf(livePlate)).toBe(0);
        expect(liveChildren.indexOf(liveCanvas!)).toBe(1);
        expect(liveChildren.indexOf(liveCard.ol)).toBe(2);

        // Strict child ordering on scrollable card: plate -> canvas.sg-point-light-local -> inner scroll wrapper (with <ol> intact inside)
        const scrollPlate = getOwnLeafPlate(scrollableCard.card)!;
        const scrollCanvas = scrollableCard.card.querySelector<HTMLCanvasElement>(
          ':scope > canvas.sg-point-light-local'
        );
        expect(scrollCanvas).not.toBeNull();
        const scrollChildren = Array.from(scrollableCard.card.children);
        expect(scrollChildren.indexOf(scrollPlate)).toBe(0);
        expect(scrollChildren.indexOf(scrollCanvas!)).toBe(1);
        expect(scrollChildren.indexOf(scrollableCard.scrollWrapper!)).toBe(2);
        expect(scrollableCard.scrollWrapper!.contains(scrollableCard.ol)).toBe(true);
        expect(scrollableCard.scrollWrapper!.style.overflowY).toBe('auto');

        // Collapsed chip trigger MUST NEVER receive Soft Glass
        expect(chipTrigger.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(chipTrigger.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(getOwnLeafPlate(chipTrigger)).toBeNull();
        expect(chipTrigger.querySelector('canvas.sg-point-light-local')).toBeNull();

        assertZeroNestedGlass();
      } finally {
        restoreCanvas();
      }
    });

    it('enables zero-overshoot SmoothHeight on [data-testid="step-plan"] inside .agy-sheet / autoscroll-viewport across dynamic step insertion and removal, respecting MotionTier', async () => {
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = HTMLElement.prototype.animate;

      const instances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      class ControlledResizeObserver {
        private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set<Element>() };
          instances.push(this.rec);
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

      const animatedCalls = new Map<
        HTMLElement,
        Array<{
          keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
          options: KeyframeAnimationOptions | number | undefined;
        }>
      >();
      const activeMockAnims = new Set<{ finish: () => void }>();
      HTMLElement.prototype.animate = vi.fn(function (
        this: HTMLElement,
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: KeyframeAnimationOptions | number
      ) {
        const list = animatedCalls.get(this) ?? [];
        list.push({ keyframes, options });
        animatedCalls.set(this, list);
        const listeners: Record<string, Array<() => void>> = {};
        const anim: {
          playState: string;
          currentTime: number;
          onfinish: (() => void) | null;
          oncancel: (() => void) | null;
          cancel: () => void;
          finish: () => void;
          addEventListener: (type: string, fn: () => void) => void;
          removeEventListener: (type: string, fn: () => void) => void;
        } = {
          playState: 'running',
          currentTime: 0,
          onfinish: null,
          oncancel: null,
          cancel: vi.fn<() => void>(() => {
            anim.playState = 'idle';
            activeMockAnims.delete(anim);
            anim.oncancel?.();
            for (const fn of listeners.cancel ?? []) fn();
          }),
          finish: vi.fn<() => void>(() => {
            anim.playState = 'finished';
            activeMockAnims.delete(anim);
            anim.onfinish?.();
            for (const fn of listeners.finish ?? []) fn();
          }),
          addEventListener: vi.fn<(type: string, fn: () => void) => void>(
            (type: string, fn: () => void) => {
              (listeners[type] ??= []).push(fn);
            }
          ),
          removeEventListener: vi.fn<(type: string, fn: () => void) => void>(
            (type: string, fn: () => void) => {
              const arr = listeners[type];
              if (!arr) return;
              const idx = arr.indexOf(fn);
              if (idx >= 0) arr.splice(idx, 1);
            }
          ),
        };
        activeMockAnims.add(anim);
        return anim as unknown as Animation;
      });
      const finishRunningAnimations = () => {
        for (const anim of Array.from(activeMockAnims)) {
          anim.finish();
        }
      };
      window.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;

      const fireResize = (el: HTMLElement, width: number, height: number) => {
        mockRect(el, { top: 140, left: 420, width, height });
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
        for (const inst of instances) {
          if (inst.targets.has(el)) {
            inst.cb([entry], {} as ResizeObserver);
          }
        }
      };

      try {
        const dom = mountBaseWorkbench();
        const plan = buildStepPlanCard({
          rect: { top: 140, left: 420, width: 600, height: 96 },
        });
        dom.autoScroll.appendChild(plan.card);
        expect(dom.sheet.contains(plan.card)).toBe(true);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        expect(plan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(plan.card.getAttribute('data-apogee-glass-role')).toBe('step-plan');

        // Seed baseline measurement
        fireResize(plan.card, 600, 96);
        animatedCalls.clear();

        // 1. Dynamic step insertion (growing card height smoothly)
        plan.items[1].setAttribute('data-status', 'done');
        const addedStep4 = document.createElement('li');
        addedStep4.setAttribute('data-testid', 'step-plan-item');
        addedStep4.setAttribute('data-status', 'in_progress');
        addedStep4.textContent = 'Run typecheck';
        const addedStep5 = document.createElement('li');
        addedStep5.setAttribute('data-testid', 'step-plan-item');
        addedStep5.setAttribute('data-status', 'pending');
        addedStep5.textContent = 'Report results';
        plan.ol.append(addedStep4, addedStep5);
        await flushMicrotasks();
        raf!.flushAll();

        fireResize(plan.card, 600, 176);

        const growCalls = animatedCalls.get(plan.card) ?? [];
        expect(growCalls.length).toBeGreaterThanOrEqual(1);
        expect(
          String((growCalls[0].options as KeyframeAnimationOptions | undefined)?.easing ?? '')
        ).toContain('linear(');
        expect(plan.card.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(
          1
        );
        expect(plan.ol.querySelectorAll('li[data-testid="step-plan-item"]')).toHaveLength(5);

        // 2. Dynamic step removal after grow settles (shrinking card height smoothly)
        finishRunningAnimations();
        raf!.flushAll();
        animatedCalls.clear();
        addedStep5.remove();
        addedStep4.remove();
        await flushMicrotasks();
        raf!.flushAll();

        fireResize(plan.card, 600, 96);

        const shrinkCalls = animatedCalls.get(plan.card) ?? [];
        expect(shrinkCalls.length).toBeGreaterThanOrEqual(1);
        expect(
          String((shrinkCalls[0].options as KeyframeAnimationOptions | undefined)?.easing ?? '')
        ).toContain('linear(');
        expect(plan.card.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(
          1
        );
        expect(plan.ol.querySelectorAll('li[data-testid="step-plan-item"]')).toHaveLength(3);

        // 2b. Late dynamically inserted [data-testid="step-plan"] (mid-conversation update_steps) also wires SmoothHeight
        finishRunningAnimations();
        raf!.flushAll();
        const latePlan = buildStepPlanCard({
          rect: { top: 280, left: 420, width: 600, height: 88 },
        });
        dom.autoScroll.appendChild(latePlan.card);
        await flushMicrotasks();
        raf!.flushAll();
        expect(latePlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(latePlan.card.getAttribute('data-apogee-glass-role')).toBe('step-plan');

        fireResize(latePlan.card, 600, 88);
        animatedCalls.clear();
        fireResize(latePlan.card, 600, 152);
        const lateCalls = animatedCalls.get(latePlan.card) ?? [];
        expect(lateCalls.length).toBeGreaterThanOrEqual(1);
        expect(
          String((lateCalls[0].options as KeyframeAnimationOptions | undefined)?.easing ?? '')
        ).toContain('linear(');

        // 3. MotionTier 'reduced' & 'off' must disable SmoothHeight interpolation while preserving Soft Glass
        finishRunningAnimations();
        raf!.flushAll();
        for (const tier of ['reduced', 'off'] as const) {
          const nextCfg = makeDefaultConfig({ theme: { motion: tier } });
          h.setConfig(nextCfg);
          themeOpticsPlugin.onConfig?.(nextCfg);
          raf!.flushAll();
          animatedCalls.clear();

          fireResize(plan.card, 600, tier === 'reduced' ? 148 : 112);
          expect(animatedCalls.get(plan.card) ?? []).toHaveLength(0);
          expect(plan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
          expect(getOwnLeafPlate(plan.card)).not.toBeNull();
        }
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });

    it('strictly forbids nested Soft Glass when [data-testid="step-plan"] sits inside .agy-dialog, Overview panel, [data-hover-card-popup], user-bubble, composer, GPU glass host, or another step-plan (initial and late-inserted)', async () => {
      const dom = mountBaseWorkbench();

      // Positive control: top-level inline step-plan in autoscroll-viewport
      const topLevelPlan = buildStepPlanCard({
        rect: { top: 60, left: 420, width: 520, height: 100 },
      });
      dom.autoScroll.appendChild(topLevelPlan.card);

      // 1. Inside floating .agy-dialog
      const outerDialog = document.createElement('div');
      outerDialog.setAttribute('role', 'dialog');
      outerDialog.className = 'agy-dialog';
      outerDialog.style.borderRadius = '16px';
      mockRect(outerDialog, { top: 140, left: 440, width: 520, height: 280 });
      const planInDialog = buildStepPlanCard({
        rect: { top: 160, left: 460, width: 460, height: 100 },
      });
      outerDialog.appendChild(planInDialog.card);
      document.body.appendChild(outerDialog);

      // 2a. Inside Overview panel (single mode — outer overview host is the leaf-plate host)
      const overviewHost = document.createElement('div');
      overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
      overviewHost.style.borderRadius = '14px';
      const overviewPanel = document.createElement('div');
      overviewPanel.setAttribute('data-testid', 'overview-panel');
      overviewPanel.setAttribute('data-layout', 'single');
      mockRect(overviewHost, { top: 60, left: 1000, width: 380, height: 340 });
      mockRect(overviewPanel, { top: 60, left: 1000, width: 380, height: 340 });
      const planInOverviewSingle = buildStepPlanCard({
        rect: { top: 90, left: 1020, width: 340, height: 100 },
      });
      overviewPanel.appendChild(planInOverviewSingle.card);
      overviewHost.appendChild(overviewPanel);
      document.body.appendChild(overviewHost);

      // 2b. Inside Overview panel (cards mode — overview-panel-overview-card is the leaf-plate host)
      const overviewCardsHost = document.createElement('div');
      overviewCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
      mockRect(overviewCardsHost, { top: 640, left: 1000, width: 380, height: 240 });
      const overviewCardsPanel = document.createElement('div');
      overviewCardsPanel.setAttribute('data-testid', 'overview-panel');
      overviewCardsPanel.setAttribute('data-layout', 'cards');
      const overviewCard = document.createElement('div');
      overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
      overviewCard.style.borderRadius = '14px';
      mockRect(overviewCard, { top: 652, left: 1012, width: 356, height: 180 });
      const planInOverviewCard = buildStepPlanCard({
        rect: { top: 672, left: 1024, width: 320, height: 100 },
      });
      overviewCard.appendChild(planInOverviewCard.card);
      overviewCardsPanel.appendChild(overviewCard);
      overviewCardsHost.appendChild(overviewCardsPanel);
      document.body.appendChild(overviewCardsHost);

      // 3. Inside [data-hover-card-popup]
      const hoverPortal = document.createElement('div');
      hoverPortal.setAttribute('data-base-ui-portal', '');
      const hoverPopup = document.createElement('div');
      hoverPopup.setAttribute('data-hover-card-popup', '');
      hoverPopup.setAttribute('data-open', '');
      hoverPopup.className = 'agy-overlay surface-glass rounded-xl';
      hoverPopup.style.borderRadius = '12px';
      mockRect(hoverPopup, { top: 420, left: 1000, width: 340, height: 200 });
      const planInHoverCard = buildStepPlanCard({
        rect: { top: 440, left: 1016, width: 300, height: 100 },
      });
      hoverPopup.appendChild(planInHoverCard.card);
      hoverPortal.appendChild(hoverPopup);
      document.body.appendChild(hoverPortal);

      // 4. Inside User Message Bubble
      const outerBubble = document.createElement('div');
      outerBubble.setAttribute('data-testid', 'user-message-bubble');
      outerBubble.style.borderRadius = '20px';
      mockRect(outerBubble, { top: 200, left: 420, width: 520, height: 180 });
      const planInBubble = buildStepPlanCard({
        rect: { top: 220, left: 440, width: 460, height: 100 },
      });
      outerBubble.appendChild(planInBubble.card);
      dom.autoScroll.appendChild(outerBubble);

      // 5. Inside Prompt Composer
      const planInComposer = buildStepPlanCard({
        rect: { top: 824, left: 440, width: 520, height: 64 },
      });
      dom.composerCard.appendChild(planInComposer.card);

      // 6. Inside GPU glass host ([data-apogee-gpu-glass-host="1"])
      const gpuHost = document.createElement('div');
      gpuHost.setAttribute('data-apogee-gpu-glass-host', '1');
      mockRect(gpuHost, { top: 440, left: 420, width: 500, height: 140 });
      const planInGpuHost = buildStepPlanCard({
        rect: { top: 460, left: 440, width: 440, height: 90 },
      });
      gpuHost.appendChild(planInGpuHost.card);
      dom.mainBody.appendChild(gpuHost);

      // 7. Nested step-plan inside top-level step-plan
      const planInPlan = buildStepPlanCard({
        rect: { top: 80, left: 440, width: 440, height: 60 },
      });
      topLevelPlan.items[0].appendChild(planInPlan.card);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Outer hosts MUST win and stay attached
      expect(topLevelPlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(outerDialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(overviewHost.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(overviewCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(hoverPopup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(outerBubble.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(dom.composerCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Every nested step-plan MUST be refused (zero inner leaf-plate or light canvas)
      const nestedPlans: Array<[string, HTMLElement]> = [
        ['dialog', planInDialog.card],
        ['overview-single', planInOverviewSingle.card],
        ['overview-card', planInOverviewCard.card],
        ['hover-card-popup', planInHoverCard.card],
        ['user-bubble', planInBubble.card],
        ['composer', planInComposer.card],
        ['gpu-glass-host', planInGpuHost.card],
        ['outer-step-plan', planInPlan.card],
      ];
      for (const [label, nestedEl] of nestedPlans) {
        expect(nestedEl.getAttribute('data-apogee-glass-host'), label).toBeNull();
        expect(nestedEl.getAttribute('data-apogee-glass-role'), label).toBeNull();
        expect(nestedEl.getAttribute('data-apogee-glass-attached'), label).toBeNull();
        expect(getOwnLeafPlate(nestedEl), label).toBeNull();
        expect(nestedEl.querySelector(':scope > canvas.sg-point-light-local'), label).toBeNull();
      }

      // Dynamic late insertion into already-attached dialog & hover-card-popup MUST also be refused
      const lateInDialog = buildStepPlanCard({
        rect: { top: 280, left: 460, width: 420, height: 80 },
      });
      const lateInHover = buildStepPlanCard({
        rect: { top: 520, left: 1016, width: 300, height: 70 },
      });
      outerDialog.appendChild(lateInDialog.card);
      hoverPopup.appendChild(lateInHover.card);
      await flushMicrotasks();
      raf!.flushAll();

      for (const lateEl of [lateInDialog.card, lateInHover.card]) {
        expect(lateEl.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(lateEl.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(getOwnLeafPlate(lateEl)).toBeNull();
      }

      assertZeroNestedGlass();
    });

    it('performs zero-residue teardown on dynamic collapse via step-plan-chip, stage disable (kind: "none"), re-enable, and plugin ac.abort()', async () => {
      const restoreCanvas = installMockCanvasContexts();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const dom = mountBaseWorkbench();

        const livePlan = buildStepPlanCard({
          radius: '12px',
          rect: { top: 120, left: 420, width: 620, height: 120 },
        });
        const scrollablePlan = buildStepPlanCard({
          scrollable: true,
          radius: '14px',
          rect: { top: 260, left: 420, width: 620, height: 180 },
        });
        dom.autoScroll.append(livePlan.card, scrollablePlan.card);

        const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
        const h = trackHarness({ config: activeCfg });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Trigger local point-light canvases on both cards
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(560, 170, true, true);
          raf!.flushAll();
          engine.setPointLightCursor(560, 320, true, true);
          raf!.flushAll();
        } finally {
          releaseSharedSoftGlassEngine(document);
        }

        expect(livePlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(livePlan.card)).not.toBeNull();
        expect(
          livePlan.card.querySelector(':scope > canvas.sg-point-light-local')
        ).not.toBeNull();
        expect(scrollablePlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(scrollablePlan.card)).not.toBeNull();

        // 1. Dynamic collapse: remove live [data-testid="step-plan"] and replace with [data-testid="step-plan-chip"]
        const collapsedChip = document.createElement('button');
        collapsedChip.type = 'button';
        collapsedChip.setAttribute('data-testid', 'step-plan-chip');
        collapsedChip.style.borderRadius = '12px';
        collapsedChip.textContent = '1 of 3 steps completed';
        mockRect(collapsedChip, { top: 120, left: 420, width: 180, height: 32 });
        livePlan.card.replaceWith(collapsedChip);
        await flushMicrotasks();
        raf!.flushAll();

        // Collapsed (removed) step-plan card must be detached cleanly with zero Apogee residue
        expect(livePlan.card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(livePlan.card.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(livePlan.card.getAttribute('data-apogee-glass-attached')).toBeNull();
        expect(getOwnLeafPlate(livePlan.card)).toBeNull();
        expect(livePlan.card.querySelector('canvas.sg-point-light-local')).toBeNull();
        expect(livePlan.card.querySelector('[data-apogee-owned="1"]')).toBeNull();

        // Replacement chip stays unattached, while sibling scrollable card remains intact
        expect(collapsedChip.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(collapsedChip)).toBeNull();
        expect(scrollablePlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(
          scrollablePlan.card.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')
        ).toHaveLength(1);

        // Re-expand chip into a fresh [data-testid="step-plan"] -> attaches cleanly
        const reExpandedPlan = buildStepPlanCard({
          radius: '12px',
          rect: { top: 120, left: 420, width: 620, height: 120 },
        });
        collapsedChip.replaceWith(reExpandedPlan.card);
        await flushMicrotasks();
        raf!.flushAll();
        expect(reExpandedPlan.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(reExpandedPlan.card.getAttribute('data-apogee-glass-role')).toBe('step-plan');
        expect(
          reExpandedPlan.card.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')
        ).toHaveLength(1);

        // 2. Stage disable (wallpaper.source = { kind: 'none' }) -> complete Soft Glass teardown
        const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        h.setConfig(disabledCfg);
        themeOpticsPlugin.onConfig?.(disabledCfg);
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        expect(document.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('canvas.sg-point-light-local')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-light="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-role]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-glass-attached]')).toHaveLength(0);
        expect(reExpandedPlan.card.contains(reExpandedPlan.ol)).toBe(true);
        expect(scrollablePlan.card.contains(scrollablePlan.ol)).toBe(true);

        // 3. Stage re-enable -> clean re-attachment with zero duplicate plates
        h.setConfig(activeCfg);
        themeOpticsPlugin.onConfig?.(activeCfg);
        raf!.flushAll();

        for (const cardEl of [reExpandedPlan.card, scrollablePlan.card]) {
          expect(cardEl.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
          expect(cardEl.getAttribute('data-apogee-glass-role')).toBe('step-plan');
          expect(cardEl.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
        }
        expect(getSharedSoftGlassRefCount(document)).toBe(1);

        // 4. Plugin ac.abort() -> absolute zero residue & zero post-abort mutations
        ac.abort();

        expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('canvas.sg-point-light-local')).toHaveLength(0);
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        // Post-abort mutations, rAFs, timers, and resize MUST NOT re-attach anything
        raf!.flushAll();
        vi.advanceTimersByTime(2000);
        raf!.flushAll();
        window.dispatchEvent(new Event('resize'));

        const postAbortPlan = buildStepPlanCard({
          rect: { top: 460, left: 420, width: 620, height: 120 },
        });
        dom.autoScroll.appendChild(postAbortPlan.card);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(1000);

        expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('canvas.sg-point-light-local')).toHaveLength(0);
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);
      } finally {
        restoreCanvas();
      }
    });

    it('never mounts Soft Glass on [data-testid="step-plan"] inside active browser-hole, owned containers, or sub-panel satellite surfaces', () => {
      const dom = mountBaseWorkbench();
      document.body.setAttribute('data-has-browser-hole', 'true');
      try {
        const holeTrue = document.createElement('div');
        holeTrue.setAttribute('data-browser-hole', 'true');
        const planInHoleTrue = buildStepPlanCard({
          rect: { top: 120, left: 420, width: 520, height: 110 },
        });
        holeTrue.appendChild(planInHoleTrue.card);

        const holeEmpty = document.createElement('div');
        holeEmpty.setAttribute('data-browser-hole', '');
        const planInHoleEmpty = buildStepPlanCard({
          rect: { top: 240, left: 420, width: 520, height: 110 },
        });
        holeEmpty.appendChild(planInHoleEmpty.card);

        const holeFalse = document.createElement('div');
        holeFalse.setAttribute('data-browser-hole', 'false');
        const planInHoleFalse = buildStepPlanCard({
          rect: { top: 360, left: 420, width: 520, height: 110 },
        });
        holeFalse.appendChild(planInHoleFalse.card);

        const ownedWrap = document.createElement('div');
        ownedWrap.setAttribute('data-apogee-owned', '1');
        const planInOwned = buildStepPlanCard({
          rect: { top: 480, left: 420, width: 520, height: 110 },
        });
        ownedWrap.appendChild(planInOwned.card);

        dom.autoScroll.append(holeTrue, holeEmpty, holeFalse, ownedWrap);

        // 1. Sub-panel satellite mode must NEVER initialize Soft Glass on step-plan cards
        const subH = trackHarness({ config: makeDefaultConfig(), surfaceRole: 'sub-panel' });
        const subAc = trackAc();
        themeOpticsPlugin.mount(subH.ctx, subAc.signal);
        raf!.flushAll();
        expect(planInHoleFalse.card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(getOwnLeafPlate(planInHoleFalse.card)).toBeNull();
        subAc.abort();

        // 2. Primary surface attaches [data-browser-hole="false"] under body[data-has-browser-hole="true"],
        //    while skipping [data-browser-hole="true"], [data-browser-hole=""], and [data-apogee-owned="1"]
        const h = trackHarness({ config: makeDefaultConfig(), surfaceRole: 'primary' });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        expect(planInHoleFalse.card.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(planInHoleFalse.card.getAttribute('data-apogee-glass-role')).toBe('step-plan');
        expect(getOwnLeafPlate(planInHoleFalse.card)).not.toBeNull();

        for (const blocked of [planInHoleTrue.card, planInHoleEmpty.card, planInOwned.card]) {
          expect(blocked.getAttribute('data-apogee-glass-host')).toBeNull();
          expect(blocked.getAttribute('data-apogee-glass-role')).toBeNull();
          expect(getOwnLeafPlate(blocked)).toBeNull();
        }

        assertZeroNestedGlass();
      } finally {
        document.body.removeAttribute('data-has-browser-hole');
      }
    });
  });

  describe('Inline Soft Glass card overflow-wrapper unlocking ([data-apogee-glass-overflow-unlock])', () => {
    function buildStepPlan(rect = { top: 120, left: 420, width: 600, height: 112 }): HTMLDivElement {
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'step-plan');
      card.className = 'rounded-xl border border-border px-3 py-2 my-1.5';
      card.style.borderRadius = '12px';
      mockRect(card, rect);

      const ol = document.createElement('ol');
      const li = document.createElement('li');
      li.setAttribute('data-testid', 'step-plan-item');
      li.setAttribute('data-status', 'in_progress');
      li.textContent = 'Verify overflow unlock';
      ol.appendChild(li);
      card.appendChild(ol);
      return card;
    }

    function buildChangedFilesCard(
      rect = { top: 250, left: 420, width: 600, height: 48 }
    ): HTMLDivElement {
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'changed-files-card');
      card.style.borderRadius = '0px';
      mockRect(card, rect);

      const hdr = document.createElement('button');
      hdr.type = 'button';
      hdr.setAttribute('data-testid', 'changed-files-card-header');
      hdr.style.borderRadius = '12px';
      hdr.textContent = '3 files changed';
      mockRect(hdr, rect);
      card.appendChild(hdr);
      return card;
    }

    function buildArtifactCard(
      rect = { top: 320, left: 420, width: 600, height: 110 }
    ): HTMLDivElement {
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'artifact-card');
      card.style.borderRadius = '12px';
      mockRect(card, rect);
      return card;
    }

    function buildWorkedForCollapsible(children: HTMLElement[]) {
      const rel = document.createElement('div');
      rel.className = 'relative';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', 'worked-for-collapsible');
      btn.setAttribute('aria-expanded', 'true');
      btn.textContent = 'Worked for 12s';

      const body = document.createElement('div');
      body.className = 'overflow-y-auto outline-none rounded bleed-contain pl-3 pt-0.5';

      const inner = document.createElement('div');
      const stepRows = document.createElement('div');
      stepRows.setAttribute('data-step-rows', 'true');
      stepRows.className = 'flex flex-col gap-0.5';
      stepRows.append(...children);
      inner.appendChild(stepRows);
      body.appendChild(inner);
      rel.append(btn, body);

      return { rel, btn, body, inner, stepRows };
    }

    it('stamps "visible" on unbounded worked-for-collapsible body and "clip-x" on bounded max-h-64 overflow-y-auto wrapper, stays flip-flop-free under real theme.css, and dynamically toggles "visible" <-> "clip-x" when max-height changes', async () => {
      const dom = mountBaseWorkbench();
      dom.autoScroll.className = 'overflow-y-auto scrollbar-hide';

      const stepPlan = buildStepPlan({ top: 100, left: 420, width: 600, height: 112 });
      const workedFor = buildWorkedForCollapsible([stepPlan]);

      const boundedWrap = document.createElement('div');
      boundedWrap.className = 'overflow-y-auto max-h-64 pl-3';
      const boundedArtifact = buildArtifactCard({ top: 240, left: 420, width: 600, height: 110 });
      boundedWrap.appendChild(boundedArtifact);

      const cfUnboundedWrap = document.createElement('div');
      cfUnboundedWrap.className = 'overflow-y-auto h-auto max-h-none';
      const cfCard = buildChangedFilesCard({ top: 370, left: 420, width: 600, height: 48 });
      cfUnboundedWrap.appendChild(cfCard);

      // Negative control: wrapper already suppressing horizontal overflow MUST NOT be stamped
      const alreadyXHiddenWrap = document.createElement('div');
      alreadyXHiddenWrap.className = 'overflow-y-auto overflow-x-hidden';
      const clippedStepPlan = buildStepPlan({ top: 440, left: 420, width: 600, height: 100 });
      alreadyXHiddenWrap.appendChild(clippedStepPlan);

      dom.autoScroll.append(workedFor.rel, boundedWrap, cfUnboundedWrap, alreadyXHiddenWrap);

      const activeCfg = makeDefaultConfig();
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Cards attached cleanly
      expect(stepPlan.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(boundedArtifact.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(cfCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(clippedStepPlan.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Exact overflow-unlock stamping
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');
      expect(cfUnboundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(alreadyXHiddenWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();
      expect(dom.autoScroll.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      // Flip-flop check under real injected theme.css across repeated resyncs
      for (let i = 0; i < 3; i += 1) {
        themeOpticsPlugin.onConfig?.(activeCfg);
        window.dispatchEvent(new Event('resize'));
        const ping = document.createElement('span');
        ping.textContent = `tick-${i}`;
        dom.autoScroll.appendChild(ping);
        ping.remove();
        await flushMicrotasks();
        raf!.flushAll();

        expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
        expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');
        expect(cfUnboundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      }

      // Dynamic inline max-height & class toggle with DOM/layout resync: "visible" <-> "clip-x"
      workedFor.body.style.maxHeight = '240px';
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      workedFor.body.style.maxHeight = '';
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      workedFor.body.classList.add('max-h-64');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      workedFor.body.classList.remove('max-h-64');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // Bounded wrapper becoming unbounded: "clip-x" -> "visible"
      boundedWrap.classList.remove('max-h-64');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      assertZeroNestedGlass();
    });

    it('reacts automatically to attribute-only style.maxHeight, max-h-64, and overflow-x-hidden toggles on an unlocked wrapper without requiring an unrelated resize or childList mutation', async () => {
      const dom = mountBaseWorkbench();
      dom.autoScroll.className = 'overflow-y-auto scrollbar-hide';

      const stepPlan = buildStepPlan({ top: 100, left: 420, width: 600, height: 112 });
      const workedFor = buildWorkedForCollapsible([stepPlan]);
      dom.autoScroll.appendChild(workedFor.rel);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // Attribute-only inline max-height toggle: "visible" -> "clip-x" -> "visible"
      workedFor.body.style.maxHeight = '240px';
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      workedFor.body.style.maxHeight = '';
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // Attribute-only class toggle: max-h-64 -> "clip-x", then remove -> "visible"
      workedFor.body.classList.add('max-h-64');
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      workedFor.body.classList.remove('max-h-64');
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // Attribute-only overflow-x-hidden added by host -> must strip unlock attribute instead of overriding with overflow: visible !important
      workedFor.body.classList.add('overflow-x-hidden');
      await flushMicrotasks();
      raf!.flushAll();
      expect(workedFor.body.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();
    });

    it('reference-counts shared worked-for-collapsible wrapper across step-plan + changed-files-card, resists repeated resyncs, strips cleanly on last card removal, and never unlocks wrappers for refused nested cards', async () => {
      const dom = mountBaseWorkbench();
      dom.autoScroll.className = 'overflow-y-auto scrollbar-hide';

      const stepPlan = buildStepPlan({ top: 100, left: 420, width: 600, height: 112 });
      const cfCard = buildChangedFilesCard({ top: 230, left: 420, width: 600, height: 48 });
      const shared = buildWorkedForCollapsible([stepPlan, cfCard]);
      dom.autoScroll.appendChild(shared.rel);

      // Refused nested card inside a floating dialog MUST NOT stamp an inner overflow-y-auto wrapper
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      dialog.style.borderRadius = '16px';
      mockRect(dialog, { top: 180, left: 500, width: 480, height: 260 });
      const nestedOverflowWrap = document.createElement('div');
      nestedOverflowWrap.className = 'overflow-y-auto';
      const refusedPlan = buildStepPlan({ top: 200, left: 520, width: 420, height: 96 });
      nestedOverflowWrap.appendChild(refusedPlan);
      dialog.appendChild(nestedOverflowWrap);
      document.body.appendChild(dialog);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(stepPlan.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(cfCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // Refused nested step-plan inside dialog stays unattached and leaves its wrapper untouched
      expect(refusedPlan.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(nestedOverflowWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      // Repeated config/resync passes MUST NOT double-count wrapper references
      for (const preset of ['aurora', 'cobalt', 'prism'] as const) {
        const next = makeDefaultConfig({ theme: { colorScheme: { mode: 'preset', preset } } });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        window.dispatchEvent(new Event('resize'));
        raf!.flushAll();
      }
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // 1. Remove ONLY step-plan (simulating collapse to step-plan-chip) while changed-files-card remains
      const collapsedChip = document.createElement('button');
      collapsedChip.type = 'button';
      collapsedChip.setAttribute('data-testid', 'step-plan-chip');
      collapsedChip.textContent = '1 of 1 steps completed';
      mockRect(collapsedChip, { top: 100, left: 420, width: 160, height: 32 });
      stepPlan.replaceWith(collapsedChip);
      await flushMicrotasks();
      raf!.flushAll();

      expect(stepPlan.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(stepPlan)).toBeNull();
      expect(cfCard.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      // Shared wrapper MUST STAY unlocked while changed-files-card remains!
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      // 2. Remove the second (last) card -> shared wrapper MUST strip attribute with zero residue
      cfCard.remove();
      await flushMicrotasks();
      raf!.flushAll();

      expect(cfCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(getOwnLeafPlate(cfCard)).toBeNull();
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();
      expect(
        Array.from(shared.body.attributes).filter((a) => a.name.startsWith('data-apogee-'))
      ).toEqual([]);

      // 3. Re-mounting an inline card into the same shared wrapper re-stamps cleanly, and removing strips cleanly
      const lateArtifact = buildArtifactCard({ top: 160, left: 420, width: 600, height: 100 });
      shared.stepRows.appendChild(lateArtifact);
      await flushMicrotasks();
      raf!.flushAll();
      expect(lateArtifact.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      lateArtifact.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      assertZeroNestedGlass();
    });

    it('performs zero-residue teardown of data-apogee-glass-overflow-unlock on stage disable (kind: "none"), restores intact refcounting on re-enable, and leaves zero residue on ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const dom = mountBaseWorkbench();
      dom.autoScroll.className = 'overflow-y-auto scrollbar-hide';

      const stepPlan = buildStepPlan({ top: 100, left: 420, width: 600, height: 112 });
      const cfCard = buildChangedFilesCard({ top: 230, left: 420, width: 600, height: 48 });
      const shared = buildWorkedForCollapsible([stepPlan, cfCard]);

      const boundedWrap = document.createElement('div');
      boundedWrap.className = 'overflow-y-auto max-h-64';
      const boundedArt = buildArtifactCard({ top: 300, left: 420, width: 600, height: 100 });
      boundedWrap.appendChild(boundedArt);

      dom.autoScroll.append(shared.rel, boundedWrap);

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });

      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      // 1. Stage disable -> zero overflow-unlock residue anywhere
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      // 2. Stage re-enable -> cleanly restores both modes and intact refcounting
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      // Verify refcount wasn't corrupted across disable/re-enable
      stepPlan.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');

      cfCard.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBeNull();

      // Re-add step-plan so both wrappers are actively unlocked right before plugin abort
      shared.stepRows.appendChild(stepPlan);
      await flushMicrotasks();
      raf!.flushAll();
      expect(shared.body.getAttribute('data-apogee-glass-overflow-unlock')).toBe('visible');
      expect(boundedWrap.getAttribute('data-apogee-glass-overflow-unlock')).toBe('clip-x');

      // 3. Plugin ac.abort() -> absolute zero residue & zero post-abort re-stamping
      ac.abort();

      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort DOM additions, style toggles, rAFs, timers, and resize MUST NOT re-stamp
      const postAbortPlan = buildStepPlan({ top: 440, left: 420, width: 600, height: 100 });
      const postAbortWorked = buildWorkedForCollapsible([postAbortPlan]);
      dom.autoScroll.appendChild(postAbortWorked.rel);
      shared.body.style.maxHeight = '240px';
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(1000);
      window.dispatchEvent(new Event('resize'));
      raf!.flushAll();

      expect(document.querySelectorAll('[data-apogee-glass-overflow-unlock]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });

    it('enforces active-stage-scoped overflow-unlock CSS rules and clean-room invariants in theme.css (both raw and LightningCSS-minified)', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        expect(css.length, label).toBeGreaterThan(500);

        // Global clean-room & architectural invariants
        expect(css, `${label}: no @keyframes`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: no @property`).not.toMatch(/@property\b/i);
        expect(css, `${label}: no border-radius:`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: no backdrop-filter: blur(`).not.toMatch(
          /backdrop-filter\s*:\s*blur\(/i
        );
        expect(css, `${label}: no raw data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: no raw .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);

        // Extract every CSS rule block whose selector references data-apogee-glass-overflow-unlock
        const rulePattern = /([^{}]*\[data-apogee-glass-overflow-unlock[^\]]*\][^{]*)\{([^}]*)\}/gi;
        const matches = Array.from(css.matchAll(rulePattern));
        expect(matches.length, `${label}: expected overflow-unlock rules`).toBeGreaterThanOrEqual(
          2
        );

        let foundVisibleRule = false;
        let foundClipXRule = false;

        for (const match of matches) {
          const selectorGroup = match[1].trim();
          const body = match[2];

          for (const sel of selectorGroup.split(',').map((s) => s.trim())) {
            if (!sel.includes('data-apogee-glass-overflow-unlock')) continue;

            // Every selector MUST be active-stage-scoped (never leaks when stage is inactive)
            expect(
              sel,
              `${label}: selector "${sel}" must be scoped to active stage`
            ).toMatch(/\[data-apogee-stage-active=['"]?1['"]?\][\s\S]*\[data-apogee-glass-overflow-unlock/);

            if (/\[data-apogee-glass-overflow-unlock\s*=\s*['"]?visible['"]?\]/i.test(sel)) {
              if (/(?:^|;|\s)overflow\s*:\s*visible\s*!important/i.test(body)) {
                foundVisibleRule = true;
              }
            }
            if (/\[data-apogee-glass-overflow-unlock\s*=\s*['"]?clip-x['"]?\]/i.test(sel)) {
              if (/(?:^|;|\s)overflow-x\s*:\s*hidden\s*!important/i.test(body)) {
                foundClipXRule = true;
              }
              expect(
                body,
                `${label}: clip-x rule must not override vertical overflow with overflow: visible`
              ).not.toMatch(/(?:^|;|\s)overflow\s*:\s*visible/i);
            }
          }
        }

        expect(
          foundVisibleRule,
          `${label}: active-stage-scoped [data-apogee-glass-overflow-unlock='visible'] must set overflow: visible !important`
        ).toBe(true);
        expect(
          foundClipXRule,
          `${label}: active-stage-scoped [data-apogee-glass-overflow-unlock='clip-x'] must set overflow-x: hidden !important`
        ).toBe(true);
      }
    });
  });
});
