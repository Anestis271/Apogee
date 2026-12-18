import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter } from '../host-adapter';
import { LocalFontLoader, isMacPlatform } from '../font-loader';
import { GatewayModuleLoader } from '../module-loader';
import { applyHostGeometry } from '@apogee/ui-kit';

function mockRect(el: HTMLElement, rect: { top: number; left: number; width: number; height: number }): void {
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
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

function setNavigatorPlatform(platform: string, userAgent: string): () => void {
  const nav = globalThis.navigator;
  const origPlatformDesc = Object.getOwnPropertyDescriptor(nav, 'platform');
  const origUaDesc = Object.getOwnPropertyDescriptor(nav, 'userAgent');

  Object.defineProperty(nav, 'platform', {
    configurable: true,
    get: () => platform,
  });
  Object.defineProperty(nav, 'userAgent', {
    configurable: true,
    get: () => userAgent,
  });

  return () => {
    if (origPlatformDesc) Object.defineProperty(nav, 'platform', origPlatformDesc);
    else delete (nav as unknown as Record<string, unknown>).platform;

    if (origUaDesc) Object.defineProperty(nav, 'userAgent', origUaDesc);
    else delete (nav as unknown as Record<string, unknown>).userAgent;
  };
}

interface MockFontFaceInstance {
  family: string;
  source: ArrayBuffer | string;
  descriptors?: FontFaceDescriptors;
  load: () => Promise<MockFontFaceInstance>;
}

function installMockFontSystem(
  loadFactory?: (face: MockFontFaceInstance) => Promise<MockFontFaceInstance>
): {
  fontSet: Set<MockFontFaceInstance>;
  constructed: MockFontFaceInstance[];
  restore: () => void;
} {
  const fontSet = new Set<MockFontFaceInstance>();
  const constructed: MockFontFaceInstance[] = [];

  const origFontFace = (globalThis as Record<string, unknown>).FontFace;
  const origDocFontsDesc = Object.getOwnPropertyDescriptor(document, 'fonts');

  class FakeFontFace {
    readonly family: string;
    readonly source: ArrayBuffer | string;
    readonly descriptors?: FontFaceDescriptors;

    constructor(family: string, source: ArrayBuffer | string, descriptors?: FontFaceDescriptors) {
      this.family = family;
      this.source = source;
      this.descriptors = descriptors;
      constructed.push(this);
    }

    load(): Promise<MockFontFaceInstance> {
      if (loadFactory) return loadFactory(this);
      return Promise.resolve(this);
    }
  }

  (globalThis as Record<string, unknown>).FontFace = FakeFontFace;
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: fontSet,
  });

  return {
    fontSet,
    constructed,
    restore: () => {
      if (origFontFace === undefined) {
        delete (globalThis as Record<string, unknown>).FontFace;
      } else {
        (globalThis as Record<string, unknown>).FontFace = origFontFace;
      }
      if (origDocFontsDesc) {
        Object.defineProperty(document, 'fonts', origDocFontsDesc);
      } else {
        delete (document as unknown as Record<string, unknown>).fonts;
      }
    },
  };
}

function makeJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBinaryResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes as BodyInit, {
    status,
    headers: { 'Content-Type': 'font/woff2' },
  });
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('M1 Adversarial: HostAdapter.sampleHostGeometry()', () => {
  let restoreNav: (() => void) | null = null;

  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
  });

  afterEach(() => {
    restoreNav?.();
    restoreNav = null;
    document.body.replaceChildren();
  });

  it('returns calibrated non-empty fallbacks on empty DOM without throwing (Win & macOS)', () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const adapter = new HostAdapter(document);
    const winGeom = adapter.sampleHostGeometry();

    expect(winGeom.radiusPanel).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.radiusCard).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.radiusControl).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.radiusComposer).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.fontSizeBase).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.lineHeightBase).toMatch(/^\d+(\.\d+)?$/);
    expect(winGeom.controlHeight).toMatch(/^\d+(\.\d+)?px$/);
    expect(winGeom.fontSans).toContain('Noto Sans SC');
    expect(winGeom.fontMono).toContain('Maple Mono');

    restoreNav();
    restoreNav = setNavigatorPlatform(
      'MacIntel',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
    );
    const macGeom = adapter.sampleHostGeometry();
    expect(macGeom.fontSans).toContain('PingFang SC');
    expect(macGeom.fontSans).not.toContain('Noto Sans SC');
  });

  it('ignores Apogee-owned [data-apogee-owned="1"] elements when sampling geometry', () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');

    const ownedHost = document.createElement('div');
    ownedHost.setAttribute('data-apogee-owned', '1');

    const fakeSidebar = document.createElement('aside');
    fakeSidebar.setAttribute('data-testid', 'sidebar-split');
    fakeSidebar.style.borderRadius = '29px';
    fakeSidebar.style.fontSize = '21px';
    fakeSidebar.style.lineHeight = '2.4';
    fakeSidebar.style.fontFamily = '"Comic Sans MS", cursive';

    const fakeBtn = document.createElement('button');
    fakeBtn.style.height = '44px';
    fakeBtn.style.borderRadius = '15px';
    fakeSidebar.appendChild(fakeBtn);

    const fakeComposer = document.createElement('div');
    fakeComposer.setAttribute('data-testid', 'agent-input-box');
    fakeComposer.style.borderRadius = '27px';

    const fakeCard = document.createElement('div');
    fakeCard.setAttribute('data-testid', 'message-card');
    fakeCard.style.borderRadius = '25px';

    const fakeCode = document.createElement('pre');
    fakeCode.setAttribute('data-testid', 'code-block');
    fakeCode.style.fontFamily = '"Courier Poison", monospace';

    ownedHost.append(fakeSidebar, fakeComposer, fakeCard, fakeCode);
    document.body.appendChild(ownedHost);

    const adapter = new HostAdapter(document);
    const geom = adapter.sampleHostGeometry();

    expect(geom.radiusPanel).not.toBe('29px');
    expect(geom.radiusComposer).not.toBe('27px');
    expect(geom.radiusCard).not.toBe('25px');
    expect(geom.radiusControl).not.toBe('15px');
    expect(geom.controlHeight).not.toBe('44px');
    expect(geom.fontSizeBase).not.toBe('21px');
    expect(geom.lineHeightBase).not.toBe('2.4');
    expect(geom.fontSans).not.toContain('Comic Sans');
    expect(geom.fontMono).not.toContain('Courier Poison');
  });

  it('samples valid computed radii, font metrics, and control height from matched host slots', () => {
    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    sidebar.style.borderRadius = '14px';
    sidebar.style.fontSize = '14px';
    sidebar.style.lineHeight = '21px';
    sidebar.style.fontFamily = '"Google Sans", sans-serif';

    const composer = document.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    composer.style.borderRadius = '16px';

    const ownedBtn = document.createElement('button');
    ownedBtn.setAttribute('data-apogee-owned', '1');
    ownedBtn.style.height = '46px';
    ownedBtn.style.borderRadius = '15px';

    const iconBtn = document.createElement('button');
    iconBtn.style.height = '28px';
    iconBtn.style.borderRadius = '14px';

    const actionBtn = document.createElement('button');
    actionBtn.style.height = '32px';
    actionBtn.style.borderRadius = '8px';
    composer.append(ownedBtn, iconBtn, actionBtn);

    const card = document.createElement('div');
    card.setAttribute('data-testid', 'message-card');
    card.style.borderRadius = '11px';

    const code = document.createElement('pre');
    code.setAttribute('data-testid', 'code-block');
    code.style.fontFamily = '"Maple Mono", monospace';

    document.body.append(sidebar, composer, card, code);

    const adapter = new HostAdapter(document);
    const geom = adapter.sampleHostGeometry();

    expect(geom.radiusPanel).toBe('14px');
    expect(geom.radiusComposer).toBe('16px');
    expect(geom.radiusCard).toBe('11px');
    expect(geom.radiusControl).toBe('8px');
    expect(geom.controlHeight).toBe('28px');
    expect(geom.fontSizeBase).toBe('14px');
    expect(geom.lineHeightBase).toBe('1.5');
    expect(geom.fontSans).toContain('Google Sans');
    expect(geom.fontMono).toContain('Maple Mono');
  });
});

describe('Schema v3 Soft Glass: HostAdapter SSOT Collectors & Owned Isolation', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1911, 1002);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('measureRegionAFrame() measures exact L-panel dimensions (including 1px sash) and collapses sidebarWidth to 0 when closed', () => {
    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    insetShell.style.setProperty('--card-radius', '12px');

    const sidebarNav = document.createElement('div');
    sidebarNav.setAttribute('role', 'navigation');
    sidebarNav.className = 'bg-sidebar';
    mockRect(sidebarNav, { top: 0, left: 0, width: 315, height: 1002 });

    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    mockRect(sheet, { top: 0, left: 316, width: 1595, height: 1002 });

    const header = document.createElement('div');
    header.setAttribute('data-main-content-header', 'true');
    mockRect(header, { top: 0, left: 316, width: 1595, height: 46 });

    const body = document.createElement('div');
    body.setAttribute('data-main-content-body', 'true');
    mockRect(body, { top: 46, left: 316, width: 1595, height: 956 });

    sheet.append(header, body);
    insetShell.append(sidebarNav, sheet);
    document.body.appendChild(insetShell);

    const adapter = new HostAdapter(document);
    const openFrame = adapter.measureRegionAFrame();
    expect(openFrame).toEqual({
      viewportWidth: 1911,
      viewportHeight: 1002,
      sidebarWidth: 316,
      titlebarHeight: 46,
      innerCornerRadius: 12,
    });

    // Close sidebar via data-sidebar-closed -> sidebarWidth collapses to 0 while titlebar stays 46px
    sheet.setAttribute('data-sidebar-closed', '');
    mockRect(sheet, { top: 0, left: 0, width: 1911, height: 1002 });
    mockRect(header, { top: 0, left: 0, width: 1911, height: 46 });

    const closedFrame = adapter.measureRegionAFrame();
    expect(closedFrame).toEqual({
      viewportWidth: 1911,
      viewportHeight: 1002,
      sidebarWidth: 0,
      titlebarHeight: 46,
      innerCornerRadius: 12,
    });
  });

  it('collectCanvasBackdropClearTargets(), collectRegionBBorderTargets(), and collectBackdropUnlockScrollers() target exact chrome/scrollers without touching window buttons or owned nodes', () => {
    const rootApp = document.createElement('div');
    rootApp.id = 'root';

    const shell = document.createElement('div');
    shell.className = 'agy-shell';

    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';

    const sidebarNav = document.createElement('div');
    sidebarNav.setAttribute('role', 'navigation');
    sidebarNav.className = 'bg-sidebar';

    const stickyHeader = document.createElement('div');
    stickyHeader.setAttribute('data-testid', 'project-header');
    stickyHeader.className = 'bg-sidebar';
    sidebarNav.appendChild(stickyHeader);

    const rightCornerWrap = document.createElement('div');
    const auxToggle = document.createElement('button');
    auxToggle.setAttribute('data-testid', 'toggle-aux-sidebar');
    rightCornerWrap.appendChild(auxToggle);

    const winReserve = document.createElement('div');
    winReserve.setAttribute('data-testid', 'window-controls-reserve');
    const customWinControls = document.createElement('div');
    customWinControls.setAttribute('data-testid', 'custom-window-controls');
    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('data-testid', 'window-control-close');
    customWinControls.appendChild(closeBtn);

    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    const sideBody = document.createElement('div');
    sideBody.setAttribute('data-side-panel-body', 'true');
    const convView = document.createElement('div');
    convView.setAttribute('data-testid', 'conversation-view');
    const autoScroll = document.createElement('div');
    autoScroll.setAttribute('data-testid', 'autoscroll-viewport');
    convView.appendChild(autoScroll);
    mainBody.appendChild(convView);
    sheet.append(mainBody, sideBody);

    insetShell.append(sidebarNav, rightCornerWrap, winReserve, customWinControls, sheet);
    shell.appendChild(insetShell);
    rootApp.appendChild(shell);

    // Owned trap mimicking real elements
    const ownedTrap = document.createElement('div');
    ownedTrap.id = 'apogee-region-a-glass';
    const ownedBody = document.createElement('div');
    ownedBody.setAttribute('data-main-content-body', 'true');
    ownedTrap.appendChild(ownedBody);

    document.body.append(rootApp, ownedTrap);

    const adapter = new HostAdapter(document);
    const clears = adapter.collectCanvasBackdropClearTargets('primary');
    expect(clears).toContain(rootApp);
    expect(clears).toContain(shell);
    expect(clears).toContain(insetShell);
    expect(clears).toContain(sheet);
    expect(clears).toContain(mainBody);
    expect(clears).toContain(sideBody);
    expect(clears).toContain(sidebarNav);
    expect(clears).toContain(stickyHeader);
    expect(clears).toContain(rightCornerWrap);
    expect(clears).toContain(winReserve);
    expect(clears).toContain(customWinControls);
    expect(clears).toContain(convView);
    expect(clears).toContain(autoScroll);
    expect(clears).not.toContain(closeBtn);
    expect(clears).not.toContain(auxToggle);
    expect(clears).not.toContain(ownedTrap);
    expect(clears).not.toContain(ownedBody);

    const regionB = adapter.collectRegionBBorderTargets();
    expect(regionB.insetShells).toContain(insetShell);
    expect(regionB.insetShells).toContain(sheet);
    expect(regionB.bodies).toEqual([mainBody, sideBody]);
    expect(regionB.bodies).not.toContain(ownedBody);

    const unlockers = adapter.collectBackdropUnlockScrollers();
    expect(unlockers).toEqual([convView, autoScroll]);
  });

  it('collectSoftGlassTargets() handles Composer, visible vs collapsed Context Pill, User Bubbles, Overview single/cards mutual exclusion, and leaf-plate Menus + DOM-child Submenus + Popovers', () => {
    // 1. Prompt Composer + Device/Project bar (<A3>) + snow + frost
    const outer = document.createElement('div');
    outer.className = 'surface-composer';
    const snow = document.createElement('div');
    snow.setAttribute('data-testid', 'holiday-snow-overlay');
    const a3Wrapper = document.createElement('div');
    a3Wrapper.style.gridTemplateRows = '1fr';
    const a3Inner = document.createElement('div');
    const contextBar = document.createElement('div');
    contextBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
    mockRect(a3Wrapper, { top: 700, left: 400, width: 260, height: 32 });
    mockRect(contextBar, { top: 700, left: 400, width: 260, height: 32 });
    a3Inner.appendChild(contextBar);
    a3Wrapper.appendChild(a3Inner);

    const card = document.createElement('div');
    card.className = 'surface-composer-card';
    card.style.borderRadius = '20px';
    mockRect(card, { top: 742, left: 400, width: 960, height: 80 });
    const frost = document.createElement('div');
    frost.setAttribute('data-testid', 'holiday-frost-overlay');
    card.appendChild(frost);
    outer.append(snow, a3Wrapper, card);

    // 2. User Message Bubble
    const bubble = document.createElement('div');
    bubble.setAttribute('data-testid', 'user-message-bubble');
    bubble.style.borderRadius = '20px';
    mockRect(bubble, { top: 200, left: 500, width: 720, height: 64 });

    // 3. Overview Panel (single mode first)
    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewHost.style.borderRadius = '12px';
    mockRect(overviewHost, { top: 58, left: 1571, width: 320, height: 391 });
    const overviewPanel = document.createElement('div');
    overviewPanel.setAttribute('data-testid', 'overview-panel');
    overviewPanel.setAttribute('data-layout', 'single');
    const overviewCard = document.createElement('div');
    overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
    overviewCard.style.borderRadius = '16px';
    mockRect(overviewCard, { top: 70, left: 1580, width: 300, height: 120 });
    overviewPanel.appendChild(overviewCard);
    overviewHost.appendChild(overviewPanel);

    // 4. Model Picker + DOM-child Thinking effort submenu + Context Viewer popover
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    const modelMenu = document.createElement('div');
    modelMenu.setAttribute('role', 'menu');
    modelMenu.className = 'agy-overlay surface-glass';
    modelMenu.style.borderRadius = '10px';
    mockRect(modelMenu, { top: 420, left: 450, width: 320, height: 280 });
    const subMenu = document.createElement('div');
    subMenu.setAttribute('role', 'menu');
    subMenu.className = 'agy-overlay surface-glass';
    subMenu.style.borderRadius = '10px';
    mockRect(subMenu, { top: 440, left: 774, width: 180, height: 140 });
    modelMenu.appendChild(subMenu);
    portal.appendChild(modelMenu);

    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.className = 'agy-overlay surface-glass';
    popover.style.borderRadius = '8px';
    mockRect(popover, { top: 500, left: 1000, width: 320, height: 200 });

    // 5. Owned glass plate trap inside menu
    const fakePlate = document.createElement('div');
    fakePlate.setAttribute('data-apogee-glass-plate', '1');
    fakePlate.setAttribute('role', 'menu');
    fakePlate.className = 'agy-overlay surface-glass';
    modelMenu.prepend(fakePlate);

    document.body.append(outer, bubble, overviewHost, portal, popover);

    const adapter = new HostAdapter(document);
    const parts = adapter.getComposerParts();
    expect(parts.outer).toBe(outer);
    expect(parts.card).toBe(card);
    expect(parts.deviceProjectWrapper).toBe(a3Wrapper);
    expect(parts.deviceProjectBar).toBe(contextBar);
    expect(parts.deviceProjectBarVisible).toBe(true);
    expect(parts.snowOverlay).toBe(snow);
    expect(parts.frostOverlay).toBe(frost);

    const targetsSingle = adapter.collectSoftGlassTargets();
    const byEl = new Map(targetsSingle.map((t) => [t.element, t]));

    expect(byEl.get(card)).toMatchObject({ role: 'composer', mountMode: 'leaf-plate', radiusPx: 20 });
    expect(byEl.get(contextBar)).toMatchObject({ role: 'composer-context-bar', mountMode: 'leaf-plate', radiusPx: 16 });
    expect(byEl.get(bubble)).toMatchObject({ role: 'user-bubble', mountMode: 'leaf-plate', radiusPx: 20 });
    expect(byEl.get(overviewHost)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate', radiusPx: 12 });
    expect(byEl.has(overviewCard)).toBe(false); // Mutually exclusive!
    expect(byEl.get(modelMenu)).toMatchObject({ role: 'menu', mountMode: 'leaf-plate', radiusPx: 10 });
    expect(byEl.get(subMenu)).toMatchObject({ role: 'menu', mountMode: 'leaf-plate', radiusPx: 10 });
    expect(byEl.get(popover)).toMatchObject({ role: 'popover', mountMode: 'leaf-plate', radiusPx: 8 });
    expect(byEl.has(fakePlate)).toBe(false);

    // Switch Overview to `cards` layout -> outer host EXCLUDED, inner card INCLUDED
    overviewPanel.setAttribute('data-layout', 'cards');
    // Collapse <A3> context bar -> excluded from targets
    a3Wrapper.style.gridTemplateRows = '0fr';
    mockRect(a3Wrapper, { top: 700, left: 400, width: 260, height: 0 });
    // Simulate SvgGlassFilterEngine temporarily setting inline border-radius: 0px on bubble
    bubble.style.borderRadius = '0px';

    const targetsCards = adapter.collectSoftGlassTargets();
    const byElCards = new Map(targetsCards.map((t) => [t.element, t]));
    expect(byElCards.has(overviewHost)).toBe(false);
    expect(byElCards.get(overviewCard)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate', radiusPx: 16 });
    expect(byElCards.has(contextBar)).toBe(false);
    // Native bubble radius MUST remain cached at 20px, not drop to 0px
    expect(byElCards.get(bubble)?.radiusPx).toBe(20);
  });

  it('collectSidebarAccentHighlights(), collectNonGlassModalOccluders(), and collectStageScrimOverlays() exclude owned and glass elements cleanly', () => {
    const selRow = document.createElement('div');
    selRow.setAttribute('data-testid', 'conversation-row-sidebar');
    selRow.setAttribute('data-selected', 'true');
    const rowActions = document.createElement('div');
    rowActions.className = 'agy-row-actions';
    const shortcutBadge = document.createElement('div');
    shortcutBadge.className = 'agy-row-shortcut-badge';
    selRow.append(rowActions, shortcutBadge);

    const newConvBtn = document.createElement('a');
    newConvBtn.setAttribute('data-testid', 'new-conversation-button');

    const opaqueDialog = document.createElement('div');
    opaqueDialog.setAttribute('role', 'dialog');
    mockRect(opaqueDialog, { top: 200, left: 500, width: 480, height: 320 });

    const glassDialog = document.createElement('div');
    glassDialog.setAttribute('role', 'dialog');
    glassDialog.setAttribute('data-apogee-glass-attached', '1');
    mockRect(glassDialog, { top: 100, left: 100, width: 300, height: 300 });

    const ownedDialog = document.createElement('div');
    ownedDialog.setAttribute('data-apogee-owned', '1');
    ownedDialog.setAttribute('role', 'alertdialog');
    mockRect(ownedDialog, { top: 50, left: 50, width: 300, height: 200 });

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 46, left: 316, width: 900, height: 900 });
    const scrim = document.createElement('div');
    scrim.style.pointerEvents = 'none';
    scrim.style.position = 'absolute';
    scrim.style.backgroundImage = 'linear-gradient(transparent, #070708)';
    mockRect(scrim, { top: 820, left: 316, width: 900, height: 48 });
    viewport.appendChild(scrim);

    document.body.append(selRow, newConvBtn, opaqueDialog, glassDialog, ownedDialog, viewport);

    const adapter = new HostAdapter(document);
    const sidebar = adapter.collectSidebarAccentHighlights();
    expect(sidebar.accents).toContain(selRow);
    expect(sidebar.accents).toContain(newConvBtn);
    expect(sidebar.rowMasks).toContain(rowActions);
    expect(sidebar.rowMasks).toContain(shortcutBadge);

    const occluders = adapter.collectNonGlassModalOccluders();
    expect(occluders).toEqual([{ top: 200, left: 500, width: 480, height: 320 }]);

    const scrims = adapter.collectStageScrimOverlays();
    expect(scrims).toEqual([scrim]);
  });
});

describe('M1 Adversarial: LocalFontLoader', () => {
  let restoreNav: (() => void) | null = null;
  let mockFonts: ReturnType<typeof installMockFontSystem> | null = null;

  afterEach(() => {
    mockFonts?.restore();
    mockFonts = null;
    restoreNav?.();
    restoreNav = null;
  });

  it('sends X-Apogee-Token on manifest & font fetches, loads both CJK and Mono on Windows/Linux', async () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    mockFonts = installMockFontSystem();

    const seenRequests: Array<{ url: string; token: string | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenRequests.push({ url, token: headers.get('X-Apogee-Token') });

      if (url === 'http://127.0.0.1:43210/fonts') {
        return makeJsonResponse({
          fonts: [
            { name: 'NotoSansSC-VF.woff2', url: '/fonts/NotoSansSC-VF.woff2', family: 'Noto Sans SC', variable: true },
            { name: 'MapleMono-VF.woff2', url: '/fonts/MapleMono-VF.woff2', family: 'Maple Mono', variable: true },
          ],
        });
      }
      if (url.startsWith('http://127.0.0.1:43210/fonts/')) {
        return makeBinaryResponse(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]));
      }
      return new Response('not found', { status: 404 });
    });

    const loader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210/', token: 'secret-token-256' },
      { doc: document, fetch: fetchMock as unknown as typeof fetch }
    );

    const loaded = await loader.loadAll();
    expect(loaded.map((r) => r.family).sort()).toEqual(['Maple Mono', 'Noto Sans SC']);
    expect(mockFonts.fontSet.size).toBe(2);
    expect(seenRequests).toHaveLength(3);
    for (const req of seenRequests) {
      expect(req.token).toBe('secret-token-256');
      expect(req.url).not.toContain('token=');
    }

    loader.dispose();
    expect(mockFonts.fontSet.size).toBe(0);
    expect(loader.getLoadedFonts()).toEqual([]);
  });

  it('on macOS (mocked navigator.platform/userAgent), skips Noto Sans SC / CJK Noto while still loading Maple Mono', async () => {
    restoreNav = setNavigatorPlatform(
      'MacIntel',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
    );
    expect(isMacPlatform()).toBe(true);
    mockFonts = installMockFontSystem();

    const fetchedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/fonts')) {
        return makeJsonResponse({
          fonts: [
            { name: 'NotoSansSC-VF.woff2', family: 'Noto Sans SC', variable: true },
            { name: 'NotoSansCJKsc-Regular.otf' },
            { name: 'custom-hans.woff2', family: 'Noto Sans CJK SC' },
            { name: 'MapleMono-VF.woff2', family: 'Maple Mono', variable: true },
          ],
        });
      }
      return makeBinaryResponse(new Uint8Array([1, 2, 3, 4]));
    });

    const loader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'mac-tok' },
      { doc: document, fetch: fetchMock as unknown as typeof fetch }
    );

    const loaded = await loader.loadAll();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].family).toBe('Maple Mono');
    expect(mockFonts.fontSet.size).toBe(1);
    expect(fetchedUrls).toEqual([
      'http://127.0.0.1:43210/fonts',
      'http://127.0.0.1:43210/fonts/MapleMono-VF.woff2',
    ]);

    loader.dispose();
    expect(mockFonts.fontSet.size).toBe(0);
  });

  it('silently no-ops on 404, 500, network failure, and invalid JSON', async () => {
    restoreNav = setNavigatorPlatform('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)');
    mockFonts = installMockFontSystem();

    const failureModes: Array<() => Promise<Response>> = [
      async () => new Response('not found', { status: 404 }),
      async () => new Response('server error', { status: 500 }),
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () => new Response('{corrupt json', { status: 200 }),
      async () => makeJsonResponse({ unexpected: true }, 200),
    ];

    for (const responder of failureModes) {
      const loader = new LocalFontLoader(
        { origin: 'http://127.0.0.1:43210', token: 'tok' },
        { doc: document, fetch: responder as unknown as typeof fetch }
      );
      const loaded = await loader.loadAll();
      expect(loaded).toEqual([]);
      expect(mockFonts.fontSet.size).toBe(0);
      loader.dispose();
    }
  });

  it('rejects path-traversal, external URLs, and disallowed extensions in manifest', async () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    mockFonts = installMockFontSystem();

    const fetchedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/fonts')) {
        return makeJsonResponse({
          fonts: [
            { name: '../evil.woff2', url: '../evil.woff2', family: 'Evil' },
            { name: '..\\evil.woff2', family: 'Evil' },
            { name: 'sub/../../evil.woff2', family: 'Evil' },
            { name: 'https://evil.com/x.woff2', url: 'https://evil.com/x.woff2', family: 'Evil' },
            { name: 'http://evil.com/x.woff2', family: 'Evil' },
            { name: '//evil.com/x.woff2', family: 'Evil' },
            { name: '/etc/passwd.woff2', family: 'Evil' },
            { name: './MapleMono.woff2', family: 'Maple Mono' },
            { name: 'sub//MapleMono.woff2', family: 'Maple Mono' },
            { name: 'MapleMono.woff2?leak=1', family: 'Maple Mono' },
            { name: 'MapleMono.woff2#frag', family: 'Maple Mono' },
            { name: 'MapleMono\x00.woff2', family: 'Maple Mono' },
            { name: 'malware.js', family: 'Evil' },
            { url: 'https://evil.com/only-url.woff2', family: 'Evil' },
          ],
        });
      }
      return makeBinaryResponse(new Uint8Array([1, 2, 3, 4]));
    });

    const loader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'tok' },
      { doc: document, fetch: fetchMock as unknown as typeof fetch }
    );

    const loaded = await loader.loadAll();
    expect(loaded).toEqual([]);
    expect(mockFonts.fontSet.size).toBe(0);
    expect(fetchedUrls).toEqual(['http://127.0.0.1:43210/fonts']);
    loader.dispose();
  });

  it('never follows a malicious manifest url off-origin and deduplicates concurrent loadAll() calls', async () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    mockFonts = installMockFontSystem();

    const fetchedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/fonts')) {
        return makeJsonResponse({
          fonts: [
            {
              name: 'MapleMono-VF.woff2',
              url: 'https://evil.com/steal-token.woff2',
              family: 'Maple Mono',
              variable: true,
            },
          ],
        });
      }
      return makeBinaryResponse(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2]));
    });

    const loader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'secret-tok' },
      { doc: document, fetch: fetchMock as unknown as typeof fetch }
    );

    const [a, b] = await Promise.all([loader.loadAll(), loader.loadAll()]);
    expect(a).toHaveLength(1);
    expect(b).toEqual(a);
    expect(mockFonts.fontSet.size).toBe(1);
    expect(fetchedUrls).toEqual([
      'http://127.0.0.1:43210/fonts',
      'http://127.0.0.1:43210/fonts/MapleMono-VF.woff2',
    ]);
    for (const u of fetchedUrls) {
      expect(u.startsWith('http://127.0.0.1:43210/fonts')).toBe(true);
      expect(u).not.toContain('evil.com');
    }

    loader.dispose();
    expect(mockFonts.fontSet.size).toBe(0);
  });

  it('never leaks FontFace registrations when dispose() races an in-flight font fetch or face.load()', async () => {
    restoreNav = setNavigatorPlatform('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');

    const slowFaceGate = createDeferred<MockFontFaceInstance>();
    let faceCount = 0;
    mockFonts = installMockFontSystem((face) => {
      faceCount += 1;
      if (faceCount === 1) return Promise.resolve(face);
      return slowFaceGate.promise.then(() => face);
    });

    const slowFontFetch = createDeferred<Response>();
    let thirdFetchStarted!: () => void;
    const thirdFetchPromise = new Promise<void>((r) => {
      thirdFetchStarted = r;
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/fonts')) {
        return makeJsonResponse({
          fonts: [
            { name: 'MapleMono-VF.woff2', family: 'Maple Mono', variable: true },
            { name: 'NotoSansSC-VF.woff2', family: 'Noto Sans SC', variable: true },
            { name: 'CrimsonPro-VF.woff2', family: 'Crimson Pro', variable: true },
          ],
        });
      }
      if (url.endsWith('/CrimsonPro-VF.woff2')) {
        thirdFetchStarted();
        return slowFontFetch.promise;
      }
      return makeBinaryResponse(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 9, 9]));
    });

    const loader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:43210', token: 'race-tok' },
      { doc: document, fetch: fetchMock as unknown as typeof fetch }
    );

    const loadPromise = loader.loadAll();
    await thirdFetchPromise;
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    loader.dispose();
    expect(mockFonts.fontSet.size).toBe(0);

    slowFaceGate.resolve(mockFonts.constructed[1]);
    slowFontFetch.resolve(makeBinaryResponse(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 7, 7])));

    const result = await loadPromise;
    expect(result).toEqual([]);
    expect(mockFonts.fontSet.size).toBe(0);
    expect(loader.getLoadedFonts()).toEqual([]);

    expect(await loader.loadAll()).toEqual([]);
    expect(mockFonts.fontSet.size).toBe(0);
  });
});

describe('M1 Adversarial: applyHostGeometry()', () => {
  it('stamps --ap-radius-*, --ap-font-size, --ap-line-height, and --ap-ctrl-height cleanly onto host element', () => {
    const host = document.createElement('div');
    applyHostGeometry(host, {
      radiusPanel: ' 14px ',
      radiusCard: '10px',
      radiusControl: '6px',
      radiusComposer: '16px',
      fontSizeBase: '13.5px',
      lineHeightBase: '1.48',
      controlHeight: '30px',
      fontSans: '"Google Sans", sans-serif',
      fontMono: '"Maple Mono", monospace',
    });

    expect(host.style.getPropertyValue('--ap-radius-panel')).toBe('14px');
    expect(host.style.getPropertyValue('--ap-radius-card')).toBe('10px');
    expect(host.style.getPropertyValue('--ap-radius-ctrl')).toBe('6px');
    expect(host.style.getPropertyValue('--ap-radius-composer')).toBe('16px');
    expect(host.style.getPropertyValue('--ap-font-size')).toBe('13.5px');
    expect(host.style.getPropertyValue('--ap-line-height')).toBe('1.48');
    expect(host.style.getPropertyValue('--ap-ctrl-height')).toBe('30px');
    expect(host.style.getPropertyValue('--ap-font-sans')).toBe('');
    expect(host.style.getPropertyValue('--ap-font-mono')).toBe('');
  });

  it('safely handles null/undefined inputs, blank strings, and partial updates without throwing', () => {
    expect(() => applyHostGeometry(null, { radiusPanel: '12px' })).not.toThrow();
    expect(() => applyHostGeometry(undefined, { radiusPanel: '12px' })).not.toThrow();

    const host = document.createElement('div');
    expect(() => applyHostGeometry(host, null)).not.toThrow();
    expect(() => applyHostGeometry(host, undefined)).not.toThrow();

    applyHostGeometry(host, { radiusPanel: '12px', controlHeight: '28px' });
    applyHostGeometry(host, { radiusPanel: '   ', fontSizeBase: '14px' });

    expect(host.style.getPropertyValue('--ap-radius-panel')).toBe('12px');
    expect(host.style.getPropertyValue('--ap-ctrl-height')).toBe('28px');
    expect(host.style.getPropertyValue('--ap-font-size')).toBe('14px');
  });
});

describe('Schema v3 Adversarial: HostAdapter Edge Cases & GatewayModuleLoader Cross-Origin / Cycle / Dispose', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1600, 900);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('measureRegionAFrame() rejects zero/malformed viewports, honors data-sidebar-closed="false", and ignores hidden/oversized sidebars', () => {
    const adapter = new HostAdapter(document);

    // Zero viewport -> null
    setViewportSize(0, 900);
    expect(adapter.measureRegionAFrame()).toBeNull();
    setViewportSize(1600, 0);
    expect(adapter.measureRegionAFrame()).toBeNull();

    setViewportSize(1600, 900);
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    sheet.setAttribute('data-sidebar-closed', 'false');
    mockRect(sheet, { top: 0, left: 300, width: 1300, height: 900 });

    const nav = document.createElement('div');
    nav.setAttribute('role', 'navigation');
    nav.className = 'bg-sidebar';
    mockRect(nav, { top: 0, left: 0, width: 299, height: 900 });

    const header = document.createElement('div');
    header.setAttribute('data-main-content-header', 'true');
    mockRect(header, { top: 0, left: 300, width: 1300, height: 44 });
    sheet.appendChild(header);
    document.body.append(nav, sheet);

    // data-sidebar-closed="false" means OPEN
    expect(adapter.measureRegionAFrame()).toEqual({
      viewportWidth: 1600,
      viewportHeight: 900,
      sidebarWidth: 300,
      titlebarHeight: 44,
      innerCornerRadius: 12,
    });

    // Oversized / zero-rect / display:none navs are ignored cleanly -> falls back to sheet.left or 0
    mockRect(nav, { top: 0, left: 0, width: 1200, height: 900 }); // >= 0.65 * 1600
    mockRect(sheet, { top: 0, left: 0, width: 1600, height: 900 });
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    // Hidden header -> titlebarHeight falls back to 0 cleanly
    header.style.display = 'none';
    expect(adapter.measureRegionAFrame()?.titlebarHeight).toBe(0);
  });

  it('collectCanvasBackdropClearTargets() includes <button data-testid="project-header"> while protecting generic <button>, OWNED, dialogs/menus, and sidebar accents', () => {
    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    sidebar.className = 'bg-sidebar';

    const projectHeaderBtn = document.createElement('button');
    projectHeaderBtn.setAttribute('data-testid', 'project-header');
    projectHeaderBtn.textContent = 'Apogee Repo';

    const genericBgButton = document.createElement('button');
    genericBgButton.className = 'bg-sidebar';
    genericBgButton.textContent = 'Generic Button';

    const newConvBtn = document.createElement('button');
    newConvBtn.setAttribute('data-testid', 'new-conversation-button');
    newConvBtn.className = 'bg-sidebar';

    const activeRow = document.createElement('div');
    activeRow.setAttribute('data-testid', 'conversation-row-sidebar');
    activeRow.setAttribute('data-selected', 'true');
    const nestedProjectHeaderInAccent = document.createElement('button');
    nestedProjectHeaderInAccent.setAttribute('data-testid', 'project-header');
    activeRow.appendChild(nestedProjectHeaderInAccent);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const headerInsideDialog = document.createElement('button');
    headerInsideDialog.setAttribute('data-testid', 'project-header');
    dialog.appendChild(headerInsideDialog);

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const bgInsideMenu = document.createElement('div');
    bgInsideMenu.className = 'bg-sidebar';
    menu.appendChild(bgInsideMenu);

    const owned = document.createElement('div');
    owned.setAttribute('data-apogee-owned', '1');
    const ownedProjectHeader = document.createElement('button');
    ownedProjectHeader.setAttribute('data-testid', 'project-header');
    owned.appendChild(ownedProjectHeader);

    sidebar.append(projectHeaderBtn, genericBgButton, newConvBtn, activeRow);
    document.body.append(sidebar, dialog, menu, owned);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectCanvasBackdropClearTargets('primary');

    expect(targets).toContain(projectHeaderBtn);
    expect(targets).not.toContain(genericBgButton);
    expect(targets).not.toContain(newConvBtn);
    expect(targets).not.toContain(activeRow);
    expect(targets).not.toContain(nestedProjectHeaderInAccent);
    expect(targets).not.toContain(headerInsideDialog);
    expect(targets).not.toContain(bgInsideMenu);
    expect(targets).not.toContain(ownedProjectHeader);
  });

  it('getLayoutResizeTargets() returns deduplicated non-owned animated split panes, sheet, titleBar, and shell while excluding OWNED elements', () => {
    const shell = document.createElement('div');
    shell.className = 'agy-shell';

    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('aside');
    const sash = document.createElement('div');
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    sidebarSplit.append(leftPane, sash, sheet);

    const header = document.createElement('div');
    header.setAttribute('data-main-content-header', 'true');

    // aux-pane-split shares `sheet` as firstElementChild and has an owned trap as lastElementChild
    const auxSplit = document.createElement('div');
    auxSplit.setAttribute('data-testid', 'aux-pane-split');
    const auxPane = document.createElement('aside');
    const ownedAuxTrap = document.createElement('div');
    ownedAuxTrap.setAttribute('data-apogee-owned', '1');
    // Put auxPane as a real split with 2 children first, plus test owned exclusion separately
    auxSplit.append(sheet, auxPane);

    const ownedSplitTrap = document.createElement('div');
    ownedSplitTrap.id = 'apogee-stage-root';
    const fakeSplit = document.createElement('div');
    fakeSplit.setAttribute('data-testid', 'sidebar-split');
    const fakeChildA = document.createElement('div');
    const fakeChildB = document.createElement('div');
    fakeSplit.append(fakeChildA, fakeChildB);
    const ownedAuxSplit = document.createElement('div');
    ownedAuxSplit.setAttribute('data-testid', 'aux-pane-split');
    const ownedAuxChild = document.createElement('div');
    ownedAuxSplit.appendChild(ownedAuxChild);
    ownedSplitTrap.append(fakeSplit, ownedAuxSplit);

    // Also place an owned direct child inside a non-owned aux-pane-split
    const secondAuxSplit = document.createElement('div');
    secondAuxSplit.setAttribute('data-testid', 'aux-pane-split');
    const realSecondPane = document.createElement('div');
    secondAuxSplit.append(realSecondPane, ownedAuxTrap);

    shell.append(sidebarSplit, header, auxSplit, secondAuxSplit);
    document.body.append(shell, ownedSplitTrap);

    const adapter = new HostAdapter(document);
    const targets = adapter.getLayoutResizeTargets();

    // Must contain leftPane, sheet (deduplicated!), auxPane, realSecondPane, header, shell
    expect(targets).toContain(leftPane);
    expect(targets).toContain(sheet);
    expect(targets).toContain(auxPane);
    expect(targets).toContain(realSecondPane);
    expect(targets).toContain(header);
    expect(targets).toContain(shell);
    expect(new Set(targets).size).toBe(targets.length);
    expect(targets.filter((el) => el === sheet)).toHaveLength(1);

    // Strictly excludes every Apogee-owned node
    expect(targets).not.toContain(ownedAuxTrap);
    expect(targets).not.toContain(ownedSplitTrap);
    expect(targets).not.toContain(fakeChildA);
    expect(targets).not.toContain(fakeChildB);
    expect(targets).not.toContain(ownedAuxChild);

    // When no non-owned sidebar-split exists, falls back to non-owned sidebar slot while still ignoring owned split
    sidebarSplit.remove();
    const fallbackSidebar = document.createElement('aside');
    fallbackSidebar.className = 'part sidebar';
    shell.appendChild(fallbackSidebar);
    adapter.invalidateCache();

    const fallbackTargets = adapter.getLayoutResizeTargets();
    expect(fallbackTargets).toContain(fallbackSidebar);
    expect(fallbackTargets).not.toContain(fakeChildA);
    expect(fallbackTargets).not.toContain(fakeChildB);
  });

  it('measureRegionAFrame() under data-sidebar-closed collapses to 0 when settled or un-animated and tracks live animated width during active CSS transition', () => {
    setViewportSize(1600, 900);

    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    insetShell.style.setProperty('--card-radius', '12px');

    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('div');
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    sheet.setAttribute('data-sidebar-closed', '');

    const header = document.createElement('div');
    header.setAttribute('data-main-content-header', 'true');
    mockRect(header, { top: 0, left: 200, width: 1400, height: 46 });
    sheet.appendChild(header);

    sidebarSplit.append(leftPane, sheet);
    insetShell.appendChild(sidebarSplit);
    document.body.appendChild(insetShell);

    const adapter = new HostAdapter(document);

    // 1. Active CSS transition matching sheetRect.left >= 2 -> tracks live Math.round(sheetRect.left)
    leftPane.style.transitionProperty = 'width';
    leftPane.style.transitionDuration = '0.5s';
    mockRect(leftPane, { top: 0, left: 0, width: 184, height: 900 });
    mockRect(sheet, { top: 0, left: 185.6, width: 1414.4, height: 900 });
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(186);

    // Also supports millisecond duration (e.g. 500ms)
    leftPane.style.transitionDuration = '500ms';
    mockRect(leftPane, { top: 0, left: 0, width: 140, height: 900 });
    mockRect(sheet, { top: 0, left: 141.2, width: 1458.8, height: 900 });
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(141);

    // 2. Settled closed (sheetRect.left < 2) even with positive transitionDuration -> 0
    mockRect(leftPane, { top: 0, left: 0, width: 0.5, height: 900 });
    mockRect(sheet, { top: 0, left: 1.5, width: 1598.5, height: 900 });
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    // 3. No CSS transition configured (0s, empty, or transitionProperty: none) -> 0 even if sheetRect.left >= 2
    mockRect(leftPane, { top: 0, left: 0, width: 200, height: 900 });
    mockRect(sheet, { top: 0, left: 200, width: 1400, height: 900 });

    leftPane.style.transitionDuration = '0s';
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    leftPane.style.transitionDuration = '';
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    leftPane.style.transitionDuration = '0.5s';
    leftPane.style.transitionProperty = 'none';
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    // 4. Left pane width mismatch > 4px or hidden left pane -> 0
    leftPane.style.transitionProperty = 'width';
    mockRect(leftPane, { top: 0, left: 0, width: 10, height: 900 });
    mockRect(sheet, { top: 0, left: 200, width: 1400, height: 900 });
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);

    mockRect(leftPane, { top: 0, left: 0, width: 200, height: 900 });
    leftPane.style.display = 'none';
    expect(adapter.measureRegionAFrame()?.sidebarWidth).toBe(0);
  });

  it('GatewayModuleLoader falls back to ?token= simple GET when X-Apogee-Token CORS preflight fails, handles self-cycles, and cleans in-flight blobs after dispose()', async () => {
    const calls: Array<{ url: string; hasTokenHeader: boolean }> = [];
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const RealBlob = globalThis.Blob;
    const blobSourceMap = new WeakMap<Blob, string>();

    vi.stubGlobal(
      'Blob',
      class extends RealBlob {
        constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          blobSourceMap.set(this, (parts ?? []).map(String).join(''));
        }
      }
    );

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const code = blobSourceMap.get(obj as Blob) ?? '';
      const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
      createdUrls.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => {
      revokedUrls.push(u);
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const hasTokenHeader = headers.has('X-Apogee-Token');
        calls.push({ url, hasTokenHeader });
        if (hasTokenHeader) {
          throw new TypeError('CORS preflight blocked X-Apogee-Token');
        }
        const path = new URL(url).pathname.replace(/^\/assets\//, '');
        if (path === 'plugins/main.js') {
          return new Response(
            `import { val } from './dep.js'; export const result = val + 1;`,
            { status: 200 }
          );
        }
        if (path === 'plugins/dep.js') {
          return new Response(`export const val = 41;`, { status: 200 });
        }
        if (path === 'plugins/self-cycle.js') {
          return new Response(`import './self-cycle.js'; export const ok = true;`, { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const loader = new GatewayModuleLoader({
      origin: 'http://127.0.0.1:41234',
      token: 'cors-tok-99',
      epoch: 3,
      role: 'primary',
    });

    const mod = await loader.load<{ result: number }>('plugins/main.js');
    expect(mod.result).toBe(42);
    // First call failed with X-Apogee-Token, then retried via ?token= simple GET, and dep.js skipped header!
    expect(calls[0].hasTokenHeader).toBe(true);
    expect(calls[1].hasTokenHeader).toBe(false);
    expect(calls[1].url).toContain('token=cors-tok-99');
    expect(calls[2].hasTokenHeader).toBe(false);

    // Direct self-cycle terminates without hanging
    const selfCycle = await Promise.race([
      loader.load('plugins/self-cycle.js').then(() => 'settled', () => 'settled'),
      new Promise<string>((r) => setTimeout(() => r('deadlock'), 300)),
    ]);
    expect(selfCycle).toBe('settled');

    loader.dispose();
    expect(revokedUrls.sort()).toEqual(createdUrls.sort());

    // Post-dispose load rejects immediately without fetching
    const callsBefore = calls.length;
    await expect(loader.load('plugins/main.js')).rejects.toThrow(/disposed/i);
    expect(calls.length).toBe(callsBefore);
  });

  it('sampleHostGeometry() prefers native --card-radius / [data-main-content-body] panel radius (12px) over composer radius (20px) and ignores earlier OWNED traps', () => {
    // Case A: --card-radius on .agy-inset-shell wins over modal/viewport/composer (20px), even with sidebar 0px and earlier OWNED trap
    const ownedTrap = document.createElement('div');
    ownedTrap.setAttribute('data-apogee-owned', '1');
    const ownedInset = document.createElement('div');
    ownedInset.className = 'agy-inset-shell';
    ownedInset.style.setProperty('--card-radius', '31px');
    const ownedMainBody = document.createElement('div');
    ownedMainBody.setAttribute('data-main-content-body', 'true');
    ownedMainBody.style.borderRadius = '29px';
    ownedTrap.append(ownedInset, ownedMainBody);

    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    sidebar.style.borderRadius = '0px';

    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    insetShell.style.setProperty('--card-radius', '12px');

    const modal = document.createElement('div');
    modal.setAttribute('data-testid', 'modal-root');
    modal.style.borderRadius = '18px';

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    viewport.style.borderRadius = '16px';

    const composer = document.createElement('div');
    composer.className = 'surface-composer-card';
    composer.style.borderRadius = '20px';

    insetShell.append(sidebar, viewport, composer);
    document.body.append(ownedTrap, insetShell, modal);

    const adapter = new HostAdapter(document);
    const geomA = adapter.sampleHostGeometry();
    expect(geomA.radiusPanel).toBe('12px');
    expect(geomA.radiusComposer).toBe('20px');

    // Case B: No valid --card-radius on inset-shell -> [data-main-content-body] (12px) still wins over modal/viewport/composer (20px)
    insetShell.style.setProperty('--card-radius', '0px');
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    mainBody.style.borderRadius = '12px';
    insetShell.appendChild(mainBody);

    const geomB = adapter.sampleHostGeometry();
    expect(geomB.radiusPanel).toBe('12px');
    expect(geomB.radiusComposer).toBe('20px');
  });

  it('collectSoftGlassTargets() includes opening Base UI menus/popovers (data-open + data-starting-style even at opacity:0) while strictly excluding data-closed, hidden, display:none, visibility:hidden, zero-sized, and OWNED traps', () => {
    // Activate layout-engine size gating
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 900 });

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    // Valid open Level-1 menu + opening Level-2 & Level-3 DOM-child submenus (opacity: 0 on frame 0!)
    const level1Menu = document.createElement('div');
    level1Menu.setAttribute('role', 'menu');
    level1Menu.setAttribute('data-open', '');
    level1Menu.className = 'agy-overlay';
    level1Menu.style.borderRadius = '10px';
    mockRect(level1Menu, { top: 320, left: 400, width: 280, height: 260 });

    const level2OpeningSubmenu = document.createElement('div');
    level2OpeningSubmenu.setAttribute('role', 'menu');
    level2OpeningSubmenu.setAttribute('data-open', '');
    level2OpeningSubmenu.setAttribute('data-starting-style', '');
    level2OpeningSubmenu.style.opacity = '0';
    level2OpeningSubmenu.style.borderRadius = '10px';
    mockRect(level2OpeningSubmenu, { top: 340, left: 684, width: 180, height: 140 });

    const level2OpenSubmenu = document.createElement('div');
    level2OpenSubmenu.setAttribute('role', 'menu');
    level2OpenSubmenu.setAttribute('data-open', '');
    level2OpenSubmenu.style.opacity = '1';
    level2OpenSubmenu.style.borderRadius = '10px';
    mockRect(level2OpenSubmenu, { top: 490, left: 684, width: 180, height: 140 });

    const level3Submenu = document.createElement('div');
    level3Submenu.setAttribute('role', 'menu');
    level3Submenu.setAttribute('data-open', '');
    level3Submenu.setAttribute('data-starting-style', '');
    level3Submenu.style.opacity = '0';
    level3Submenu.style.borderRadius = '10px';
    mockRect(level3Submenu, { top: 490, left: 868, width: 160, height: 110 });

    // Valid opening Base UI popover at opacity: 0
    const openingPopover = document.createElement('div');
    openingPopover.setAttribute('data-popover-popup', '');
    openingPopover.setAttribute('data-open', '');
    openingPopover.setAttribute('data-starting-style', '');
    openingPopover.style.opacity = '0';
    openingPopover.style.borderRadius = '8px';
    mockRect(openingPopover, { top: 480, left: 960, width: 280, height: 180 });

    // Valid Radix-style opening menu at opacity: 0
    const radixOpeningMenu = document.createElement('div');
    radixOpeningMenu.setAttribute('role', 'menu');
    radixOpeningMenu.setAttribute('data-state', 'open');
    radixOpeningMenu.style.opacity = '0';
    mockRect(radixOpeningMenu, { top: 120, left: 400, width: 200, height: 120 });

    // --- Adversarial EXCLUSIONS ---
    // 1. data-closed with opacity: 1 (exit started before fade completes) & with opacity: 0
    const closedOpaqueMenu = document.createElement('div');
    closedOpaqueMenu.setAttribute('role', 'menu');
    closedOpaqueMenu.setAttribute('data-closed', '');
    closedOpaqueMenu.className = 'agy-overlay';
    closedOpaqueMenu.style.opacity = '1';
    mockRect(closedOpaqueMenu, { top: 100, left: 100, width: 200, height: 140 });

    const closedChildSubmenu = document.createElement('div');
    closedChildSubmenu.setAttribute('role', 'menu');
    closedChildSubmenu.className = 'agy-overlay';
    mockRect(closedChildSubmenu, { top: 110, left: 310, width: 160, height: 100 });
    closedOpaqueMenu.appendChild(closedChildSubmenu);

    const closedTransparentMenu = document.createElement('div');
    closedTransparentMenu.setAttribute('role', 'menu');
    closedTransparentMenu.setAttribute('data-closed', '');
    closedTransparentMenu.style.opacity = '0';
    mockRect(closedTransparentMenu, { top: 100, left: 100, width: 200, height: 140 });

    const closedPopover = document.createElement('div');
    closedPopover.setAttribute('data-popover-popup', '');
    closedPopover.setAttribute('data-closed', '');
    closedPopover.style.opacity = '1';
    mockRect(closedPopover, { top: 100, left: 100, width: 200, height: 140 });

    const endingStyleMenu = document.createElement('div');
    endingStyleMenu.setAttribute('role', 'menu');
    endingStyleMenu.setAttribute('data-ending-style', '');
    endingStyleMenu.className = 'agy-overlay';
    mockRect(endingStyleMenu, { top: 100, left: 100, width: 200, height: 140 });

    const radixClosedMenu = document.createElement('div');
    radixClosedMenu.setAttribute('role', 'menu');
    radixClosedMenu.setAttribute('data-state', 'closed');
    mockRect(radixClosedMenu, { top: 100, left: 100, width: 200, height: 140 });

    // 2. hidden / display: none / visibility: hidden / ancestor opacity: 0 even if data-open + data-starting-style present
    const hiddenOpeningMenu = document.createElement('div');
    hiddenOpeningMenu.setAttribute('role', 'menu');
    hiddenOpeningMenu.setAttribute('data-open', '');
    hiddenOpeningMenu.setAttribute('data-starting-style', '');
    hiddenOpeningMenu.hidden = true;
    hiddenOpeningMenu.style.opacity = '0';
    mockRect(hiddenOpeningMenu, { top: 100, left: 100, width: 200, height: 140 });

    const displayNoneMenu = document.createElement('div');
    displayNoneMenu.setAttribute('role', 'menu');
    displayNoneMenu.setAttribute('data-open', '');
    displayNoneMenu.setAttribute('data-starting-style', '');
    displayNoneMenu.style.display = 'none';
    displayNoneMenu.style.opacity = '0';
    mockRect(displayNoneMenu, { top: 100, left: 100, width: 200, height: 140 });

    const visHiddenPopover = document.createElement('div');
    visHiddenPopover.setAttribute('data-popover-popup', '');
    visHiddenPopover.setAttribute('data-open', '');
    visHiddenPopover.setAttribute('data-starting-style', '');
    visHiddenPopover.style.visibility = 'hidden';
    visHiddenPopover.style.opacity = '0';
    mockRect(visHiddenPopover, { top: 100, left: 100, width: 200, height: 140 });

    const zeroOpacityParent = document.createElement('div');
    zeroOpacityParent.style.opacity = '0';
    const childUnderZeroParent = document.createElement('div');
    childUnderZeroParent.setAttribute('role', 'menu');
    childUnderZeroParent.setAttribute('data-open', '');
    childUnderZeroParent.setAttribute('data-starting-style', '');
    mockRect(childUnderZeroParent, { top: 100, left: 100, width: 200, height: 140 });
    zeroOpacityParent.appendChild(childUnderZeroParent);

    // 3. Plain opacity: 0 without data-open / data-state="open"
    const idleTransparentMenu = document.createElement('div');
    idleTransparentMenu.setAttribute('role', 'menu');
    idleTransparentMenu.className = 'agy-overlay';
    idleTransparentMenu.style.opacity = '0';
    mockRect(idleTransparentMenu, { top: 100, left: 100, width: 200, height: 140 });

    // 4. Zero-sized & sub-8px opening menus
    const zeroSizedMenu = document.createElement('div');
    zeroSizedMenu.setAttribute('role', 'menu');
    zeroSizedMenu.setAttribute('data-open', '');
    zeroSizedMenu.setAttribute('data-starting-style', '');
    mockRect(zeroSizedMenu, { top: 100, left: 100, width: 0, height: 0 });

    const tinySizedPopover = document.createElement('div');
    tinySizedPopover.setAttribute('data-popover-popup', '');
    tinySizedPopover.setAttribute('data-open', '');
    tinySizedPopover.setAttribute('data-starting-style', '');
    mockRect(tinySizedPopover, { top: 100, left: 100, width: 4, height: 4 });

    // 5. OWNED elements
    const ownedHost = document.createElement('div');
    ownedHost.id = 'apogee-console-host';
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('role', 'menu');
    ownedMenu.setAttribute('data-open', '');
    mockRect(ownedMenu, { top: 100, left: 100, width: 200, height: 140 });
    ownedHost.appendChild(ownedMenu);

    level2OpenSubmenu.appendChild(level3Submenu);
    level1Menu.append(level2OpeningSubmenu, level2OpenSubmenu);
    portal.append(
      level1Menu,
      openingPopover,
      radixOpeningMenu,
      closedOpaqueMenu,
      closedTransparentMenu,
      closedPopover,
      endingStyleMenu,
      radixClosedMenu,
      hiddenOpeningMenu,
      displayNoneMenu,
      visHiddenPopover,
      zeroOpacityParent,
      idleTransparentMenu,
      zeroSizedMenu,
      tinySizedPopover
    );
    document.body.append(portal, ownedHost);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectSoftGlassTargets();
    const els = new Set(targets.map((t) => t.element));

    // Included opening / open targets
    expect(els.has(level1Menu)).toBe(true);
    expect(els.has(level2OpeningSubmenu)).toBe(true);
    expect(els.has(level2OpenSubmenu)).toBe(true);
    expect(els.has(level3Submenu)).toBe(true);
    expect(els.has(openingPopover)).toBe(true);
    expect(els.has(radixOpeningMenu)).toBe(true);
    expect(targets).toHaveLength(6);

    // Strictly excluded traps
    for (const excluded of [
      closedOpaqueMenu,
      closedChildSubmenu,
      closedTransparentMenu,
      closedPopover,
      endingStyleMenu,
      radixClosedMenu,
      hiddenOpeningMenu,
      displayNoneMenu,
      visHiddenPopover,
      childUnderZeroParent,
      idleTransparentMenu,
      zeroSizedMenu,
      tinySizedPopover,
      ownedMenu,
    ]) {
      expect(els.has(excluded)).toBe(false);
    }
  });
});
