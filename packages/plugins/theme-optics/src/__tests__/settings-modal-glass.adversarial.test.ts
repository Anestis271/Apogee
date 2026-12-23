import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import {
  createThemeOpticsHarness as createHarness,
  flushMicrotasks,
  installManualRaf,
  installMockCanvasContexts,
  makeDefaultConfig,
  mockRect,
  setViewportSize,
  stripCssComments,
  type RafController,
  type RectLike,
} from './_harness';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function getOwnLeafPlate(hostEl: HTMLElement): HTMLElement | null {
  return hostEl.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
}

function assertZeroNestedGlass(): void {
  const allAttached = Array.from(
    document.querySelectorAll<HTMLElement>('[data-apogee-glass-attached="1"]')
  );
  for (const node of allAttached) {
    let cur = node.parentElement;
    while (cur) {
      expect(cur.getAttribute('data-apogee-glass-attached')).toBeNull();
      cur = cur.parentElement;
    }
  }
  const allHosts = Array.from(
    document.querySelectorAll<HTMLElement>('[data-apogee-glass-host], [data-apogee-gpu-glass-host]')
  );
  for (const hostEl of allHosts) {
    let cur = hostEl.parentElement;
    while (cur) {
      if (
        cur.hasAttribute('data-apogee-glass-host') ||
        cur.hasAttribute('data-apogee-gpu-glass-host')
      ) {
        // Only settings-modal descendants are checked strictly here; non-settings dialogs may have portal sub-overlays,
        // so specifically assert zero nested glass inside any .settings-modal-container
        expect(cur.classList.contains('settings-modal-container')).toBe(false);
      }
      cur = cur.parentElement;
    }
  }
}

function collectAllApogeeAttributes(): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const node of all) {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: node.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

function mountBaseWorkbench() {
  const shell = el('div', { class: 'agy-shell' });
  const insetShell = el('div', { class: 'agy-inset-shell' });
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = el('div', { role: 'navigation', class: 'bg-sidebar' });
  mockRect(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = el('div', { class: 'agy-sheet' });
  mockRect(sheet, { top: 0, left: 281, width: 1319, height: 960 });

  const header = el('div', { 'data-main-content-header': 'true' });
  mockRect(header, { top: 0, left: 281, width: 1319, height: 46 });

  const mainBody = el('div', { 'data-main-content-body': 'true' });
  mockRect(mainBody, { top: 46, left: 281, width: 1319, height: 914 });

  const convView = el('div', { 'data-testid': 'conversation-view' });
  const autoScroll = el('div', { 'data-testid': 'autoscroll-viewport' });
  convView.appendChild(autoScroll);

  const composerOuter = el('div', { class: 'surface-composer' });
  const composerCard = el('div', { class: 'surface-composer-card' });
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

interface SettingsModalFixtureOptions {
  shellMode?: 'dialog' | 'alertdialog' | 'modal-shell';
  withAgyDialog?: boolean;
  extraDialogClasses?: string;
  radius?: string | null;
  borderLeftWidth?: string;
  rect?: RectLike;
  withCenterWrapper?: boolean;
  withEnclosingDialog?: boolean;
  withSidebar?: boolean;
  stickyMode?: 'class' | 'inline-style' | 'none';
  withToggleGroup?: boolean;
}

function buildSettingsModalFixture(options?: SettingsModalFixtureOptions) {
  const shellMode = options?.shellMode ?? 'dialog';
  const withAgyDialog = options?.withAgyDialog !== false;

  const dialog = document.createElement('div');
  if (shellMode === 'dialog') dialog.setAttribute('role', 'dialog');
  else if (shellMode === 'alertdialog') dialog.setAttribute('role', 'alertdialog');
  else dialog.setAttribute('data-modal-shell', '');

  dialog.className = [
    ...(withAgyDialog ? ['agy-dialog'] : []),
    'settings-modal-container',
    options?.extraDialogClasses ?? 'rounded-2xl',
  ]
    .join(' ')
    .trim();

  if (options?.radius !== null) {
    dialog.style.borderRadius = options?.radius ?? '24px';
  }
  if (options?.borderLeftWidth !== undefined) {
    dialog.style.borderLeftWidth = options.borderLeftWidth;
    dialog.style.borderLeftStyle = 'solid';
  }

  const rect = options?.rect ?? { top: 80, left: 260, width: 1024, height: 780 };
  mockRect(dialog, rect);

  const body = el('div', { class: 'flex h-full w-full bg-background' });
  mockRect(body, {
    top: rect.top + 1,
    left: rect.left + 1,
    width: rect.width - 2,
    height: rect.height - 2,
  });

  let sidebar: HTMLElement | null = null;
  let sidebarSticky: HTMLElement | null = null;
  if (options?.withSidebar !== false) {
    sidebar = el('div', { 'data-testid': 'settings-sidebar', class: 'w-60 shrink-0 overflow-y-auto bg-sidebar' });
    mockRect(sidebar, { top: rect.top + 1, left: rect.left + 1, width: 240, height: rect.height - 2 });

    const stickyMode = options?.stickyMode ?? 'class';
    if (stickyMode === 'class') {
      sidebarSticky = el('div', { class: 'sticky top-0 z-10 bg-sidebar px-3 py-2' });
      sidebarSticky.appendChild(el('input', { type: 'search', placeholder: 'Search settings' }));
      sidebar.appendChild(sidebarSticky);
    } else if (stickyMode === 'inline-style') {
      sidebarSticky = el('div', { class: 'top-0 z-10 bg-sidebar px-3 py-2' });
      sidebarSticky.style.position = 'sticky';
      sidebarSticky.appendChild(el('input', { type: 'search', placeholder: 'Search settings' }));
      sidebar.appendChild(sidebarSticky);
    }

    sidebar.appendChild(el('button', { type: 'button' }, 'Appearance'));
    body.appendChild(sidebar);
  }

  const contentPane = el('div', { class: 'flex-1 overflow-y-auto p-6' });
  mockRect(contentPane, {
    top: rect.top + 1,
    left: rect.left + 241,
    width: rect.width - 242,
    height: rect.height - 2,
  });

  let toggleGroup: HTMLElement | null = null;
  if (options?.withToggleGroup !== false) {
    toggleGroup = el('div', { 'data-slot': 'toggle-group', role: 'group', class: 'inline-flex rounded-lg' });
    toggleGroup.append(
      el('button', { type: 'button', 'aria-pressed': 'true' }, 'System'),
      el('button', { type: 'button', 'aria-pressed': 'false' }, 'Dark')
    );
    contentPane.appendChild(toggleGroup);
  }

  body.appendChild(contentPane);
  dialog.appendChild(body);

  let root: HTMLElement = dialog;
  let enclosingDialog: HTMLElement | null = null;
  if (options?.withEnclosingDialog) {
    enclosingDialog = el('div', { role: 'dialog', 'data-open': '' });
    mockRect(enclosingDialog, { top: 0, left: 0, width: 1600, height: 960 });
    enclosingDialog.appendChild(root);
    root = enclosingDialog;
  }

  let centerWrapper: HTMLElement | null = null;
  if (options?.withCenterWrapper) {
    centerWrapper = el('div', { class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn' });
    centerWrapper.style.opacity = '0';
    mockRect(centerWrapper, { top: 0, left: 0, width: 1600, height: 960 });
    centerWrapper.appendChild(root);
    root = centerWrapper;
  }

  return {
    root,
    centerWrapper,
    enclosingDialog,
    dialog,
    body,
    sidebar,
    sidebarSticky,
    contentPane,
    toggleGroup,
  };
}

describe('theme-optics Single-Shell Floating Settings Modal Soft Glass (adversarial black-box)', () => {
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
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 960 });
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

  // ==========================================================================
  // 1. Mount, Stage gating, concentric --apogee-settings-radius & Frame-0 sync
  // ==========================================================================

  describe('1. Single-shell leaf-plate mount, Stage=none gating & Frame-0 synchronous stamping', () => {
    it('mounts single-shell leaf-plate with concentric --apogee-settings-radius (clamped >= 0), sidebar, sticky header, and toggle-group when Stage is active, and applies ZERO glass/settings attrs when Stage = none or sub-panel', () => {
      mountBaseWorkbench();

      const standard = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });

      const fractionalBorder = buildSettingsModalFixture({
        shellMode: 'alertdialog',
        radius: '20px',
        borderLeftWidth: '1.5px',
        stickyMode: 'inline-style',
        rect: { top: 90, left: 270, width: 960, height: 740 },
      });

      const clampedZero = buildSettingsModalFixture({
        shellMode: 'modal-shell',
        radius: '2px',
        borderLeftWidth: '4px',
        withSidebar: false,
        rect: { top: 100, left: 280, width: 900, height: 700 },
      });

      document.body.append(standard.root, fractionalBorder.root, clampedZero.root);

      // 1a. Stage = none -> ZERO glass plates & ZERO settings/toggle-group attributes
      const noneHarness = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
      });
      const noneAc = trackAc();
      themeOpticsPlugin.mount(noneHarness.ctx, noneAc.signal);
      raf!.flushAll();

      for (const fx of [standard, fractionalBorder, clampedZero]) {
        expect(fx.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(fx.dialog.getAttribute('data-apogee-glass-role')).toBeNull();
        expect(getOwnLeafPlate(fx.dialog)).toBeNull();
        expect(fx.body.getAttribute('data-apogee-settings-body')).toBeNull();
        expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
        expect(fx.body.getAttribute('data-apogee-stage-clear')).toBeNull();
        expect(fx.sidebar?.getAttribute('data-apogee-settings-sidebar') ?? null).toBeNull();
        expect(fx.sidebarSticky?.getAttribute('data-apogee-settings-sidebar-sticky') ?? null).toBeNull();
        expect(fx.toggleGroup?.getAttribute('data-apogee-toggle-group') ?? null).toBeNull();
      }
      noneAc.abort();

      // 1b. sub-panel surfaceRole with active stage -> ZERO glass/settings attrs
      const subHarness = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
        surfaceRole: 'sub-panel',
      });
      const subAc = trackAc();
      themeOpticsPlugin.mount(subHarness.ctx, subAc.signal);
      raf!.flushAll();
      expect(standard.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(standard.body.getAttribute('data-apogee-settings-body')).toBeNull();
      expect(standard.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
      subAc.abort();

      // 1c. Primary + active Stage -> single-shell leaf-plate & exact concentric radii
      const h = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Standard: 24px - 1px = 23px
      expect(standard.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(standard.dialog.getAttribute('data-apogee-glass-role')).toBe('dialog');
      const standardPlate = getOwnLeafPlate(standard.dialog);
      expect(standardPlate).not.toBeNull();
      expect(standardPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(standardPlate!.style.borderRadius).toBe('24px');
      expect(standard.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(standard.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(standard.body.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(standard.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
      expect(standard.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(standard.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(standard.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Fractional border + inline position:sticky sidebar header: 20px - 1.5px = 18.5px
      expect(fractionalBorder.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fractionalBorder.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(fractionalBorder.body.style.getPropertyValue('--apogee-settings-radius')).toBe('18.5px');
      expect(fractionalBorder.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(fractionalBorder.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(fractionalBorder.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Border > radius: clamped >= 0 ('0px', never negative)
      expect(clampedZero.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(clampedZero.body.getAttribute('data-apogee-settings-body')).toBe('1');
      const clampedVal = parseFloat(clampedZero.body.style.getPropertyValue('--apogee-settings-radius'));
      expect(Number.isFinite(clampedVal)).toBe(true);
      expect(clampedVal).toBe(0);
      expect(clampedZero.body.style.getPropertyValue('--apogee-settings-radius')).toBe('0px');

      assertZeroNestedGlass();
    });

    it('synchronously stamps plate, settings body/sidebar/sticky, concentric radius, and toggle-group on Frame 0 portal mount and dynamic tab switch (before any rAF)', async () => {
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Dynamically mount floating Settings modal inside portal
      const fx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx.root);

      // Flush microtasks ONLY (ZERO rAF flushed!) -> synchronous Frame-0 stamping!
      await flushMicrotasks();

      expect(fx.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fx.dialog.getAttribute('data-apogee-glass-role')).toBe('dialog');
      expect(getOwnLeafPlate(fx.dialog)?.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(fx.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(fx.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
      expect(fx.body.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(fx.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(fx.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(fx.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Settle rAFs
      raf!.flushAll();

      // Dynamic tab switch inside open Settings portal -> new toggle-group stamped on Frame 0 (microtask only!)
      const newTabPanel = el('div', { class: 'space-y-4' });
      const newTabToggle = el('div', { 'data-slot': 'toggle-group', role: 'group' });
      newTabToggle.append(
        el('button', { type: 'button', 'aria-pressed': 'true' }, 'Compact'),
        el('button', { type: 'button', 'aria-pressed': 'false' }, 'Comfortable')
      );
      newTabPanel.appendChild(newTabToggle);
      fx.contentPane.replaceChildren(newTabPanel);

      await flushMicrotasks();
      expect(newTabToggle.getAttribute('data-apogee-toggle-group')).toBe('1');
      raf!.flushAll();
    });

    it('updates --apogee-settings-radius when Settings modal radiusPx changes via rect clamp', async () => {
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');

      // Radius change driven by geometry clamp (height = 24 => radiusPx = 12, minus 1px border = 11px)
      mockRect(fx.dialog, { top: 80, left: 260, width: 1024, height: 24 });
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(
        fx.body.style.getPropertyValue('--apogee-settings-radius'),
        'rect-clamped radiusPx update'
      ).toBe('11px');

      // Restore tall rect -> returns to 23px
      mockRect(fx.dialog, { top: 80, left: 260, width: 1024, height: 780 });
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
    });

    it('updates --apogee-settings-radius when Settings modal computed border-radius or border-left-width changes on resize', async () => {
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');

      fx.dialog.style.borderRadius = '16px';
      fx.dialog.style.borderLeftWidth = '2px';
      fx.dialog.classList.replace('rounded-2xl', 'rounded-xl');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(
        fx.body.style.getPropertyValue('--apogee-settings-radius'),
        'computed borderRadius/borderLeftWidth update'
      ).toBe('14px');
    });
  });

  // ==========================================================================
  // 2. SmoothHeight strictly disabled on Settings modal
  // ==========================================================================

  describe('2. SmoothHeight never runs on Settings modal (disableSmoothHeight: true)', () => {
    it('never runs WAAPI SmoothHeight on floating Settings modal while still running SmoothHeight on a standard floating .agy-dialog', () => {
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

      const animatedCalls = new Map<HTMLElement, number>();
      HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
        animatedCalls.set(this, (animatedCalls.get(this) ?? 0) + 1);
        return {
          playState: 'running',
          currentTime: 0,
          cancel: vi.fn(),
          finish: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        } as unknown as Animation;
      });
      window.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;

      const fireResize = (target: HTMLElement, width: number, height: number) => {
        mockRect(target, { top: 100, left: 300, width, height });
        const entry = {
          target,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const inst of instances) {
          if (inst.targets.has(target)) {
            inst.cb([entry], {} as ResizeObserver);
          }
        }
      };

      try {
        mountBaseWorkbench();

        const settings = buildSettingsModalFixture({
          rect: { top: 80, left: 260, width: 1024, height: 700 },
        });

        const normalDialog = el('div', { role: 'dialog', class: 'agy-dialog rounded-2xl' });
        normalDialog.style.borderRadius = '16px';
        mockRect(normalDialog, { top: 240, left: 520, width: 460, height: 200 });

        document.body.append(settings.root, normalDialog);

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Seed baseline height measurements
        fireResize(settings.dialog, 1024, 700);
        fireResize(normalDialog, 460, 200);
        animatedCalls.clear();

        // Discrete width-invariant height deltas
        fireResize(settings.dialog, 1024, 820);
        fireResize(normalDialog, 460, 320);

        // Positive control: standard dialog DOES run SmoothHeight
        expect(animatedCalls.get(normalDialog) ?? 0).toBeGreaterThanOrEqual(1);

        // Settings modal MUST NEVER run SmoothHeight
        expect(animatedCalls.get(settings.dialog) ?? 0).toBe(0);
        expect(settings.dialog.getAttribute('data-apogee-smooth-height')).toBeNull();
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });
  });

  // ==========================================================================
  // 3. Strict non-nesting, sibling portals, occluders & excluded Settings
  // ==========================================================================

  describe('3. Zero nested glass inside .settings-modal-container, sibling portal coexistence & occluder exclusion', () => {
    it('leaves ZERO nested [data-apogee-glass-host] or [data-apogee-gpu-glass-host] inside .settings-modal-container (both initial and late-inserted), keeps sibling body portals glassed, and excludes only floating rounded Settings from occluders', async () => {
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();

        const settings = buildSettingsModalFixture({
          withEnclosingDialog: true,
          rect: { top: 80, left: 260, width: 1024, height: 760 },
        });

        // Inject nested glass candidates directly inside .settings-modal-container
        const nestedDialog = el('div', { role: 'dialog', class: 'agy-dialog rounded-xl' });
        nestedDialog.style.borderRadius = '14px';
        mockRect(nestedDialog, { top: 200, left: 560, width: 380, height: 180 });

        const nestedFastPick = el('div', { 'data-testid': 'fastpick', class: 'agy-fastpick rounded-xl' });
        nestedFastPick.style.borderRadius = '14px';
        mockRect(nestedFastPick, { top: 220, left: 560, width: 420, height: 200 });

        const nestedQuickInput = el('div', { class: 'quick-input-widget rounded-xl' });
        nestedQuickInput.style.borderRadius = '12px';
        mockRect(nestedQuickInput, { top: 240, left: 560, width: 420, height: 180 });

        const spoofVp = el('div', { 'data-testid': 'autoscroll-viewport' });
        mockRect(spoofVp, { top: 260, left: 520, width: 640, height: 320 });
        const nestedCode = el('div', { class: 'md-code-surface rounded-lg' });
        nestedCode.style.borderRadius = '10px';
        nestedCode.appendChild(el('pre', {}, 'const secret = 42;'));
        mockRect(nestedCode, { top: 270, left: 530, width: 500, height: 90 });

        const nestedBubble = el('div', { 'data-testid': 'user-message-bubble' }, 'Nested message');
        nestedBubble.style.borderRadius = '18px';
        mockRect(nestedBubble, { top: 370, left: 530, width: 300, height: 48 });
        spoofVp.append(nestedCode, nestedBubble);

        const nestedSidecars = el('div', { 'data-testid': 'sidecars-view' });
        const nestedAutoCard = el('div', { 'data-testid': 'remote-automation-chat-card', class: 'rounded-xl' });
        nestedAutoCard.style.borderRadius = '12px';
        mockRect(nestedAutoCard, { top: 430, left: 530, width: 500, height: 90 });
        nestedSidecars.appendChild(nestedAutoCard);

        const nestedSpotlight = el('div', { class: 'agy-spotlight-card rounded-3xl' });
        nestedSpotlight.style.borderRadius = '24px';
        mockRect(nestedSpotlight, { top: 530, left: 530, width: 500, height: 120 });

        settings.contentPane.append(
          nestedDialog,
          nestedFastPick,
          nestedQuickInput,
          spoofVp,
          nestedSidecars,
          nestedSpotlight
        );

        // Sibling portals mounted OUTSIDE .settings-modal-container in document.body
        const selectPortal = el('div', { 'data-base-ui-portal': '' });
        const selectPopup = el('div', {
          'data-select-popup': '',
          'data-open': '',
          class: 'agy-overlay surface-glass rounded-xl',
        });
        selectPopup.style.borderRadius = '12px';
        mockRect(selectPopup, { top: 260, left: 740, width: 220, height: 180 });
        selectPortal.appendChild(selectPopup);

        const confirmPortal = el('div', { 'data-base-ui-portal': '' });
        const confirmDialog = el('div', { role: 'alertdialog', class: 'agy-dialog rounded-2xl' });
        confirmDialog.style.borderRadius = '16px';
        mockRect(confirmDialog, { top: 300, left: 560, width: 420, height: 200 });
        confirmPortal.appendChild(confirmDialog);

        // Excluded sharp Settings & plain .settings-modal-container without .agy-dialog
        const sharpSettings = buildSettingsModalFixture({
          extraDialogClasses: 'rounded-none',
          radius: '0px',
          rect: { top: 20, left: 30, width: 1400, height: 900 },
        });
        const plainSettings = buildSettingsModalFixture({
          withAgyDialog: false,
          extraDialogClasses: 'rounded-2xl',
          rect: { top: 140, left: 120, width: 880, height: 640 },
        });

        document.body.append(
          settings.root,
          selectPortal,
          confirmPortal,
          sharpSettings.root,
          plainSettings.root
        );

        const occluderSpy = vi.spyOn(SoftGlassEngine.prototype, 'setPointLightOccluderRects');

        const h = trackHarness({ config: makeDefaultConfig() });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Floating rounded Settings mounted as single shell
        expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(settings.dialog.getAttribute('data-apogee-glass-role')).toBe('dialog');
        expect(getOwnLeafPlate(settings.dialog)).not.toBeNull();

        // ZERO nested glass hosts (Tier-2 OR Tier-1 GPU) inside .settings-modal-container
        expect(
          settings.dialog.querySelectorAll('[data-apogee-glass-host], [data-apogee-gpu-glass-host]')
        ).toHaveLength(0);
        expect(settings.dialog.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Late dynamic insertion of nested glass candidates inside open Settings modal MUST ALSO be refused
        const lateNestedDialog = el('div', { role: 'dialog', class: 'agy-dialog rounded-xl' });
        lateNestedDialog.style.borderRadius = '14px';
        mockRect(lateNestedDialog, { top: 320, left: 560, width: 340, height: 150 });
        const lateNestedCode = el('div', { class: 'md-code-surface rounded-lg' });
        lateNestedCode.style.borderRadius = '10px';
        mockRect(lateNestedCode, { top: 480, left: 560, width: 420, height: 80 });
        spoofVp.append(lateNestedDialog, lateNestedCode);
        await flushMicrotasks();
        raf!.flushAll();

        expect(
          settings.dialog.querySelectorAll('[data-apogee-glass-host], [data-apogee-gpu-glass-host]')
        ).toHaveLength(0);
        expect(settings.dialog.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(1);

        // Sibling body portals remain eligible non-nested Soft Glass overlays
        expect(selectPopup.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(selectPopup)).not.toBeNull();
        expect(confirmDialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(confirmDialog)).not.toBeNull();

        // Excluded sharp & plain Settings modals receive ZERO glass, ZERO settings attrs, ZERO toggle-group attrs
        for (const excluded of [sharpSettings, plainSettings]) {
          expect(excluded.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
          expect(getOwnLeafPlate(excluded.dialog)).toBeNull();
          expect(excluded.body.getAttribute('data-apogee-settings-body')).toBeNull();
          expect(excluded.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
          expect(excluded.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBeNull();
          expect(excluded.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBeNull();
          expect(excluded.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBeNull();
        }

        // Occluder contract: sharp & plain Settings occlude, floating rounded Settings & its enclosing dialog do NOT
        expect(occluderSpy).toHaveBeenCalled();
        const lastRects = occluderSpy.mock.calls.at(-1)?.[0] ?? [];
        expect(lastRects).toContainEqual({ top: 20, left: 30, width: 1400, height: 900 });
        expect(lastRects).toContainEqual({ top: 140, left: 120, width: 880, height: 640 });
        expect(lastRects).not.toContainEqual({ top: 80, left: 260, width: 1024, height: 760 });
        expect(lastRects).not.toContainEqual({ top: 0, left: 0, width: 1600, height: 960 });

        assertZeroNestedGlass();
      } finally {
        restoreCanvas();
      }
    });
  });

  // ==========================================================================
  // 4. Zero-residue teardown across all exit paths & idempotency
  // ==========================================================================

  describe('4. Zero-residue teardown (close, remove, rounded-none transition, Stage=none, ac.abort) & idempotency', () => {
    function assertSettingsSubtreeClean(fx: ReturnType<typeof buildSettingsModalFixture>): void {
      expect(fx.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(fx.dialog.getAttribute('data-apogee-glass-role')).toBeNull();
      expect(fx.dialog.getAttribute('data-apogee-glass-attached')).toBeNull();
      expect(fx.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(fx.dialog)).toBeNull();
      expect(fx.dialog.querySelector('[data-apogee-owned="1"]')).toBeNull();
      expect(fx.centerWrapper?.getAttribute('data-apogee-modal-wrapper') ?? null).toBeNull();
      expect(fx.body.getAttribute('data-apogee-settings-body')).toBeNull();
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
      expect(fx.body.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(fx.sidebar?.getAttribute('data-apogee-settings-sidebar') ?? null).toBeNull();
      expect(fx.sidebarSticky?.getAttribute('data-apogee-settings-sidebar-sticky') ?? null).toBeNull();
      expect(fx.toggleGroup?.getAttribute('data-apogee-toggle-group') ?? null).toBeNull();
    }

    it('cleans up 100% of Settings attributes, --apogee-settings-radius, toggle-groups, and plates on [data-closed] and re-attaches cleanly on reopen', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      // Idempotency across repeated config updates
      for (const preset of ['aurora', 'cobalt', 'prism'] as const) {
        const next = makeDefaultConfig({
          theme: { colorScheme: { mode: 'preset', preset } },
          wallpaper: { source: { kind: 'aurora-ripple' } },
        });
        h.setConfig(next);
        themeOpticsPlugin.onConfig?.(next);
        raf!.flushAll();
      }
      expect(fx.dialog.querySelectorAll(':scope > [data-apogee-glass-plate="1"]')).toHaveLength(1);
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
      expect(getSharedSoftGlassRefCount(document)).toBe(1);

      // Close via [data-closed] -> immediate zero-residue cleanup (including toggle-group!)
      fx.dialog.setAttribute('data-closed', '');
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(400);
      raf!.flushAll();
      assertSettingsSubtreeClean(fx);

      // Re-open -> clean re-attachment
      fx.dialog.removeAttribute('data-closed');
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fx.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(fx.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
      expect(fx.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(fx.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(fx.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');
    });

    it('cleans up 100% of Settings attributes, --apogee-settings-radius, toggle-groups, and plates on DOM removal', async () => {
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx1 = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx1.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx1.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fx1.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(fx1.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      fx1.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      assertSettingsSubtreeClean(fx1);
    });

    it('cleans up 100% of Settings attributes, --apogee-settings-radius, toggle-groups, and plates on Stage=none, re-attaches on Stage re-enable, and leaves zero residue on plugin ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const activeCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } });
      const disabledCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });

      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx2 = buildSettingsModalFixture({
        radius: '20px',
        borderLeftWidth: '1px',
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx2.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx2.body.style.getPropertyValue('--apogee-settings-radius')).toBe('19px');
      expect(fx2.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Switch to Stage = none -> zero residue everywhere
      h.setConfig(disabledCfg);
      themeOpticsPlugin.onConfig?.(disabledCfg);
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      assertSettingsSubtreeClean(fx2);
      expect(document.querySelectorAll('[data-apogee-settings-body]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-settings-sidebar]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-settings-sidebar-sticky]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-toggle-group]')).toHaveLength(0);

      // Re-enable Stage -> clean re-attachment
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      expect(fx2.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fx2.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(fx2.body.style.getPropertyValue('--apogee-settings-radius')).toBe('19px');
      expect(fx2.sidebar!.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(fx2.sidebarSticky!.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(fx2.toggleGroup!.getAttribute('data-apogee-toggle-group')).toBe('1');

      // Abort themeOpticsPlugin -> absolute zero residue & zero post-abort writes
      ac.abort();
      assertSettingsSubtreeClean(fx2);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Post-abort timers, rAFs, resize & fresh Settings portal mount MUST write zero attributes
      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();
      window.dispatchEvent(new Event('resize'));

      const postAbortFx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(postAbortFx.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(1000);

      assertSettingsSubtreeClean(postAbortFx);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });

    it('cleans up Settings glass and attributes when a live floating modal switches to sharp rounded-none', async () => {
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const fx = buildSettingsModalFixture({
        radius: '24px',
        borderLeftWidth: '1px',
        rect: { top: 80, left: 260, width: 1024, height: 780 },
      });
      portal.appendChild(fx.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(fx.body.getAttribute('data-apogee-settings-body')).toBe('1');

      fx.dialog.classList.add('rounded-none');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      assertSettingsSubtreeClean(fx);
    });
  });

  // ==========================================================================
  // 5. Static CSS invariants on theme.css (raw & LightningCSS-minified)
  // ==========================================================================

  describe('5. Static theme.css invariants', () => {
    it('enforces zero border-radius:, zero raw host selectors (data-testid=, .agy-, .settings-modal-container), zero @keyframes/backdrop-filter:blur(, and active-stage-scoped Settings rules', () => {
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
        expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: zero .settings-modal-container`).not.toMatch(
          /\.settings-modal-container\b/
        );
        expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
        expect(css, `${label}: zero backdrop-filter: blur(`).not.toMatch(
          /backdrop-filter\s*:\s*blur\(/i
        );
      }

      // Verify all Settings rules exist in minified output, are active-stage-scoped, and enforce concentric clip-path + static sticky header
      expect(minified).toContain('data-apogee-settings-body');
      expect(minified).toContain('--apogee-settings-radius');
      expect(minified).toContain('data-apogee-settings-sidebar');
      expect(minified).toContain('data-apogee-settings-sidebar-sticky');
      expect(minified).toContain('data-apogee-toggle-group');

      const settingsRulePattern =
        /([^{}]*\[data-apogee-settings-(?:body|sidebar|sidebar-sticky)[^\]]*\][^{]*)\{([^}]*)\}/gi;
      const matches = Array.from(minified.matchAll(settingsRulePattern));
      expect(matches.length).toBeGreaterThanOrEqual(3);

      let foundBodyClipPath = false;
      let foundStickyStatic = false;

      for (const match of matches) {
        const selectorGroup = match[1].trim();
        const body = match[2];

        for (const sel of selectorGroup.split(',').map((s) => s.trim())) {
          if (!sel.includes('data-apogee-settings-')) continue;
          expect(sel, `must be active-scoped: ${sel}`).toMatch(/data-apogee-active=['"]?1['"]?/);
          expect(sel, `must be stage-active-scoped: ${sel}`).toMatch(
            /data-apogee-stage-active=['"]?1['"]?/
          );
          if (sel.includes('data-apogee-settings-body') && /clip-path\s*:[^;]*--apogee-settings-radius/i.test(body)) {
            foundBodyClipPath = true;
          }
          if (sel.includes('data-apogee-settings-sidebar-sticky') && /position\s*:\s*static/i.test(body)) {
            foundStickyStatic = true;
          }
        }
      }

      expect(foundBodyClipPath).toBe(true);
      expect(foundStickyStatic).toBe(true);
    });
  });
});
