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
      opacity: 1,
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
});
