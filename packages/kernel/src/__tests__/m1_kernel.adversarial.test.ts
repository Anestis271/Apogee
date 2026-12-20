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
      sidebarEdge: 316,
      sidebarSettledClosed: false,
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
      sidebarEdge: 0,
      sidebarSettledClosed: true,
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
      sidebarEdge: 300,
      sidebarSettledClosed: false,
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

describe('Zero-Flash Popup Soft Glass & Fade Host Invariants (HostAdapter)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.body.removeAttribute('style');
    document.body.removeAttribute('data-starting-style');
    document.body.removeAttribute('data-ending-style');
    document.documentElement.removeAttribute('data-starting-style');
    setViewportSize(1600, 900);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.removeAttribute('style');
    document.body.removeAttribute('data-starting-style');
    document.body.removeAttribute('data-ending-style');
    document.documentElement.removeAttribute('data-starting-style');
    document.body.replaceChildren();
  });

  function makeSyntheticRecord(opts: {
    type: 'childList' | 'attributes' | 'characterData';
    target: Node;
    attributeName?: string | null;
    addedNodes?: Node[];
    removedNodes?: Node[];
  }): MutationRecord {
    return {
      type: opts.type,
      target: opts.target,
      attributeName: opts.attributeName ?? null,
      attributeNamespace: null,
      oldValue: null,
      nextSibling: null,
      previousSibling: null,
      addedNodes: (opts.addedNodes ?? []) as unknown as NodeList,
      removedNodes: (opts.removedNodes ?? []) as unknown as NodeList,
    };
  }

  it('collectSoftGlassTargets() accepts mounting Overview single/cards with data-starting-style at opacity:0, retains already-attached exiting popups during data-ending-style (+ data-closed), and enforces all exclusion & ancestor opacity:0 guards', () => {
    // Activate layout-engine size gating
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 900 });

    // --- VALID INCLUSIONS ---
    // 1. Mounting Overview `single` with data-starting-style="" at opacity: 0
    const mountingSingleHost = document.createElement('div');
    mountingSingleHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    mountingSingleHost.setAttribute('data-starting-style', '');
    mountingSingleHost.style.opacity = '0';
    mountingSingleHost.style.borderRadius = '12px';
    mockRect(mountingSingleHost, { top: 58, left: 1200, width: 320, height: 390 });
    const mountingSinglePanel = document.createElement('div');
    mountingSinglePanel.setAttribute('data-testid', 'overview-panel');
    mountingSinglePanel.setAttribute('data-layout', 'single');
    const mountingSingleCard = document.createElement('div');
    mountingSingleCard.setAttribute('data-testid', 'overview-panel-overview-card');
    mockRect(mountingSingleCard, { top: 70, left: 1210, width: 300, height: 120 });
    mountingSinglePanel.appendChild(mountingSingleCard);
    mountingSingleHost.appendChild(mountingSinglePanel);

    // 2. Mounting Overview `cards` whose outer wrapper carries data-starting-style="" + opacity: 0
    const mountingCardsHost = document.createElement('div');
    mountingCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    mountingCardsHost.setAttribute('data-starting-style', '');
    mountingCardsHost.style.opacity = '0';
    mockRect(mountingCardsHost, { top: 58, left: 820, width: 340, height: 420 });
    const mountingCardsPanel = document.createElement('div');
    mountingCardsPanel.setAttribute('data-testid', 'overview-panel');
    mountingCardsPanel.setAttribute('data-layout', 'cards');
    const mountingCardA = document.createElement('div');
    mountingCardA.setAttribute('data-testid', 'overview-panel-overview-card');
    mountingCardA.style.borderRadius = '16px';
    mockRect(mountingCardA, { top: 70, left: 830, width: 300, height: 120 });
    const mountingCardB = document.createElement('div');
    mountingCardB.setAttribute('data-testid', 'overview-panel-overview-card');
    mountingCardB.style.borderRadius = '16px';
    mockRect(mountingCardB, { top: 200, left: 830, width: 300, height: 120 });
    mountingCardsPanel.append(mountingCardA, mountingCardB);
    mountingCardsHost.appendChild(mountingCardsPanel);

    // 3. Mounting Overview `cards` via [data-testid="overview-panel-host-overlay"][data-cards-overlay="true"] carrying data-starting-style="" + opacity: 0
    const overlayCardsHost = document.createElement('div');
    overlayCardsHost.setAttribute('data-testid', 'overview-panel-host-overlay');
    overlayCardsHost.setAttribute('data-cards-overlay', 'true');
    overlayCardsHost.setAttribute('data-starting-style', '');
    overlayCardsHost.style.opacity = '0';
    mockRect(overlayCardsHost, { top: 58, left: 440, width: 340, height: 220 });
    const overlayCard = document.createElement('div');
    overlayCard.setAttribute('data-testid', 'overview-panel-overview-card');
    overlayCard.style.borderRadius = '14px';
    mockRect(overlayCard, { top: 70, left: 450, width: 300, height: 110 });
    overlayCardsHost.appendChild(overlayCard);

    // 4. Already-attached popups transitioning into data-ending-style="" (even simultaneously with data-closed="" & opacity:0)
    const exitingOverviewSingle = document.createElement('div');
    exitingOverviewSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
    exitingOverviewSingle.setAttribute('data-apogee-glass-host', 'leaf-plate');
    exitingOverviewSingle.setAttribute('data-ending-style', '');
    exitingOverviewSingle.setAttribute('data-closed', '');
    exitingOverviewSingle.style.opacity = '0';
    mockRect(exitingOverviewSingle, { top: 58, left: 60, width: 320, height: 300 });
    const exitingSingleInner = document.createElement('div');
    exitingSingleInner.setAttribute('data-testid', 'overview-panel');
    exitingSingleInner.setAttribute('data-layout', 'single');
    exitingOverviewSingle.appendChild(exitingSingleInner);

    const exitingCardsHost = document.createElement('div');
    exitingCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    exitingCardsHost.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    exitingCardsHost.setAttribute('data-ending-style', '');
    exitingCardsHost.setAttribute('data-closed', '');
    exitingCardsHost.style.opacity = '0';
    mockRect(exitingCardsHost, { top: 400, left: 60, width: 320, height: 220 });
    const exitingCardsPanel = document.createElement('div');
    exitingCardsPanel.setAttribute('data-testid', 'overview-panel');
    exitingCardsPanel.setAttribute('data-layout', 'cards');
    const exitingCard = document.createElement('div');
    exitingCard.setAttribute('data-testid', 'overview-panel-overview-card');
    exitingCard.setAttribute('data-apogee-glass-host', 'leaf-plate');
    mockRect(exitingCard, { top: 412, left: 70, width: 300, height: 110 });
    exitingCardsPanel.appendChild(exitingCard);
    exitingCardsHost.appendChild(exitingCardsPanel);

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const exitingMenuLeaf = document.createElement('div');
    exitingMenuLeaf.setAttribute('role', 'menu');
    exitingMenuLeaf.setAttribute('data-apogee-glass-host', 'leaf-plate');
    exitingMenuLeaf.setAttribute('data-ending-style', '');
    exitingMenuLeaf.setAttribute('data-closed', '');
    exitingMenuLeaf.style.opacity = '0';
    mockRect(exitingMenuLeaf, { top: 100, left: 400, width: 220, height: 160 });

    const exitingPopoverAttached = document.createElement('div');
    exitingPopoverAttached.setAttribute('data-popover-popup', '');
    exitingPopoverAttached.setAttribute('data-apogee-glass-attached', '1');
    exitingPopoverAttached.setAttribute('data-ending-style', '');
    exitingPopoverAttached.setAttribute('data-closed', '');
    exitingPopoverAttached.style.opacity = '0';
    mockRect(exitingPopoverAttached, { top: 100, left: 650, width: 240, height: 160 });

    const exitingMenuFadeHost = document.createElement('div');
    exitingMenuFadeHost.setAttribute('role', 'menu');
    exitingMenuFadeHost.setAttribute('data-apogee-popup-fade-host', 'self');
    exitingMenuFadeHost.setAttribute('data-ending-style', '');
    exitingMenuFadeHost.setAttribute('data-closed', '');
    mockRect(exitingMenuFadeHost, { top: 100, left: 920, width: 200, height: 140 });

    // --- ADVERSARIAL EXCLUSIONS ---
    // E1. Plain opacity: 0 Overview without data-starting-style / data-ending-style
    const plainZeroOverview = document.createElement('div');
    plainZeroOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    plainZeroOverview.style.opacity = '0';
    mockRect(plainZeroOverview, { top: 58, left: 100, width: 300, height: 240 });
    const plainZeroPanel = document.createElement('div');
    plainZeroPanel.setAttribute('data-testid', 'overview-panel');
    plainZeroPanel.setAttribute('data-layout', 'single');
    plainZeroOverview.appendChild(plainZeroPanel);

    // E2. data-starting-style="false" with opacity: 0 on Overview & Menu
    const falseStartingOverview = document.createElement('div');
    falseStartingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    falseStartingOverview.setAttribute('data-starting-style', 'false');
    falseStartingOverview.style.opacity = '0';
    mockRect(falseStartingOverview, { top: 58, left: 100, width: 300, height: 240 });
    const falseStartingPanel = document.createElement('div');
    falseStartingPanel.setAttribute('data-testid', 'overview-panel');
    falseStartingPanel.setAttribute('data-layout', 'single');
    falseStartingOverview.appendChild(falseStartingPanel);

    const falseStartingMenu = document.createElement('div');
    falseStartingMenu.setAttribute('role', 'menu');
    falseStartingMenu.setAttribute('data-starting-style', 'false');
    falseStartingMenu.style.opacity = '0';
    mockRect(falseStartingMenu, { top: 100, left: 100, width: 200, height: 140 });

    // E3. Brand-new (never-attached) data-ending-style popups (Overview single, cards, menu, popover)
    const freshEndingOverview = document.createElement('div');
    freshEndingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    freshEndingOverview.setAttribute('data-ending-style', '');
    mockRect(freshEndingOverview, { top: 58, left: 100, width: 300, height: 240 });
    const freshEndingPanel = document.createElement('div');
    freshEndingPanel.setAttribute('data-testid', 'overview-panel');
    freshEndingPanel.setAttribute('data-layout', 'single');
    freshEndingOverview.appendChild(freshEndingPanel);

    const freshEndingCardsHost = document.createElement('div');
    freshEndingCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    freshEndingCardsHost.setAttribute('data-ending-style', '');
    freshEndingCardsHost.style.opacity = '0';
    mockRect(freshEndingCardsHost, { top: 58, left: 100, width: 300, height: 240 });
    const freshEndingCardsPanel = document.createElement('div');
    freshEndingCardsPanel.setAttribute('data-testid', 'overview-panel');
    freshEndingCardsPanel.setAttribute('data-layout', 'cards');
    const freshEndingCard = document.createElement('div');
    freshEndingCard.setAttribute('data-testid', 'overview-panel-overview-card');
    mockRect(freshEndingCard, { top: 70, left: 110, width: 280, height: 110 });
    freshEndingCardsPanel.appendChild(freshEndingCard);
    freshEndingCardsHost.appendChild(freshEndingCardsPanel);

    const freshEndingPopover = document.createElement('div');
    freshEndingPopover.setAttribute('data-popover-popup', '');
    freshEndingPopover.setAttribute('data-ending-style', '');
    mockRect(freshEndingPopover, { top: 100, left: 100, width: 220, height: 140 });

    // E4. Already-attached popups where data-ending-style is absent (or "false") and data-closed / data-state="closed" is set
    const attachedClosedNoEnding = document.createElement('div');
    attachedClosedNoEnding.setAttribute('role', 'menu');
    attachedClosedNoEnding.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedClosedNoEnding.setAttribute('data-closed', '');
    mockRect(attachedClosedNoEnding, { top: 100, left: 100, width: 220, height: 140 });

    const attachedClosedFalseEnding = document.createElement('div');
    attachedClosedFalseEnding.setAttribute('role', 'menu');
    attachedClosedFalseEnding.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedClosedFalseEnding.setAttribute('data-closed', '');
    attachedClosedFalseEnding.setAttribute('data-ending-style', 'false');
    mockRect(attachedClosedFalseEnding, { top: 100, left: 100, width: 220, height: 140 });

    const attachedStateClosed = document.createElement('div');
    attachedStateClosed.setAttribute('data-popover-popup', '');
    attachedStateClosed.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedStateClosed.setAttribute('data-state', 'closed');
    mockRect(attachedStateClosed, { top: 100, left: 100, width: 220, height: 140 });

    // E5. hidden / display:none / visibility:hidden / sub-8px rects (even when mounting OR already-attached exiting)
    const hiddenMountingOverview = document.createElement('div');
    hiddenMountingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    hiddenMountingOverview.setAttribute('data-starting-style', '');
    hiddenMountingOverview.hidden = true;
    mockRect(hiddenMountingOverview, { top: 58, left: 100, width: 300, height: 240 });
    const hiddenMountingPanel = document.createElement('div');
    hiddenMountingPanel.setAttribute('data-testid', 'overview-panel');
    hiddenMountingPanel.setAttribute('data-layout', 'single');
    hiddenMountingOverview.appendChild(hiddenMountingPanel);

    const displayNoneExitingMenu = document.createElement('div');
    displayNoneExitingMenu.setAttribute('role', 'menu');
    displayNoneExitingMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    displayNoneExitingMenu.setAttribute('data-ending-style', '');
    displayNoneExitingMenu.style.display = 'none';
    mockRect(displayNoneExitingMenu, { top: 100, left: 100, width: 220, height: 140 });

    const visHiddenOverview = document.createElement('div');
    visHiddenOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    visHiddenOverview.setAttribute('data-starting-style', '');
    visHiddenOverview.style.visibility = 'hidden';
    mockRect(visHiddenOverview, { top: 58, left: 100, width: 300, height: 240 });
    const visHiddenPanel = document.createElement('div');
    visHiddenPanel.setAttribute('data-testid', 'overview-panel');
    visHiddenPanel.setAttribute('data-layout', 'single');
    visHiddenOverview.appendChild(visHiddenPanel);

    const sub8pxOverview = document.createElement('div');
    sub8pxOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    sub8pxOverview.setAttribute('data-starting-style', '');
    mockRect(sub8pxOverview, { top: 58, left: 100, width: 7, height: 200 });
    const sub8pxPanel = document.createElement('div');
    sub8pxPanel.setAttribute('data-testid', 'overview-panel');
    sub8pxPanel.setAttribute('data-layout', 'single');
    sub8pxOverview.appendChild(sub8pxPanel);

    const sub8pxExitingMenu = document.createElement('div');
    sub8pxExitingMenu.setAttribute('role', 'menu');
    sub8pxExitingMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    sub8pxExitingMenu.setAttribute('data-ending-style', '');
    mockRect(sub8pxExitingMenu, { top: 100, left: 100, width: 200, height: 7 });

    // E6. OWNED Overview trap
    const ownedOverview = document.createElement('div');
    ownedOverview.setAttribute('data-apogee-owned', '1');
    ownedOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    ownedOverview.setAttribute('data-starting-style', '');
    mockRect(ownedOverview, { top: 58, left: 100, width: 300, height: 240 });
    const ownedPanel = document.createElement('div');
    ownedPanel.setAttribute('data-testid', 'overview-panel');
    ownedPanel.setAttribute('data-layout', 'single');
    ownedOverview.appendChild(ownedPanel);

    // E7. Ancestor opacity: 0 WITHOUT data-starting-style / data-ending-style MUST exclude ALL descendants
    const plainZeroAncestor = document.createElement('div');
    plainZeroAncestor.style.opacity = '0';

    const trappedOverviewInZeroAncestor = document.createElement('div');
    trappedOverviewInZeroAncestor.setAttribute('data-testid', 'overview-panel-host-sibling');
    trappedOverviewInZeroAncestor.setAttribute('data-starting-style', '');
    mockRect(trappedOverviewInZeroAncestor, { top: 58, left: 100, width: 300, height: 240 });
    const trappedOverviewPanel = document.createElement('div');
    trappedOverviewPanel.setAttribute('data-testid', 'overview-panel');
    trappedOverviewPanel.setAttribute('data-layout', 'single');
    trappedOverviewInZeroAncestor.appendChild(trappedOverviewPanel);

    const trappedMenuInZeroAncestor = document.createElement('div');
    trappedMenuInZeroAncestor.setAttribute('role', 'menu');
    trappedMenuInZeroAncestor.setAttribute('data-open', '');
    trappedMenuInZeroAncestor.setAttribute('data-starting-style', '');
    mockRect(trappedMenuInZeroAncestor, { top: 100, left: 100, width: 220, height: 140 });

    const trappedExitingPopoverInZeroAncestor = document.createElement('div');
    trappedExitingPopoverInZeroAncestor.setAttribute('data-popover-popup', '');
    trappedExitingPopoverInZeroAncestor.setAttribute('data-apogee-glass-host', 'leaf-plate');
    trappedExitingPopoverInZeroAncestor.setAttribute('data-ending-style', '');
    mockRect(trappedExitingPopoverInZeroAncestor, { top: 100, left: 100, width: 220, height: 140 });

    plainZeroAncestor.append(
      trappedOverviewInZeroAncestor,
      trappedMenuInZeroAncestor,
      trappedExitingPopoverInZeroAncestor
    );

    // E8. Ancestor opacity: 0 with data-starting-style="false" MUST still exclude descendants
    const falseStartingAncestor = document.createElement('div');
    falseStartingAncestor.setAttribute('data-starting-style', 'false');
    falseStartingAncestor.style.opacity = '0';
    const trappedMenuInFalseAncestor = document.createElement('div');
    trappedMenuInFalseAncestor.setAttribute('role', 'menu');
    trappedMenuInFalseAncestor.setAttribute('data-open', '');
    mockRect(trappedMenuInFalseAncestor, { top: 100, left: 100, width: 200, height: 140 });
    falseStartingAncestor.appendChild(trappedMenuInFalseAncestor);

    // E9. Disconnected already-attached exiting menu (not appended to document)
    const disconnectedExitingMenu = document.createElement('div');
    disconnectedExitingMenu.setAttribute('role', 'menu');
    disconnectedExitingMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    disconnectedExitingMenu.setAttribute('data-ending-style', '');
    mockRect(disconnectedExitingMenu, { top: 100, left: 100, width: 200, height: 140 });

    portal.append(
      exitingMenuLeaf,
      exitingPopoverAttached,
      exitingMenuFadeHost,
      falseStartingMenu,
      freshEndingPopover,
      attachedClosedNoEnding,
      attachedClosedFalseEnding,
      attachedStateClosed,
      displayNoneExitingMenu,
      sub8pxExitingMenu
    );

    document.body.append(
      mountingSingleHost,
      mountingCardsHost,
      overlayCardsHost,
      exitingOverviewSingle,
      exitingCardsHost,
      portal,
      plainZeroOverview,
      falseStartingOverview,
      freshEndingOverview,
      freshEndingCardsHost,
      hiddenMountingOverview,
      visHiddenOverview,
      sub8pxOverview,
      ownedOverview,
      plainZeroAncestor,
      falseStartingAncestor
    );

    const adapter = new HostAdapter(document);
    const targets = adapter.collectSoftGlassTargets();
    const els = new Set(targets.map((t) => t.element));

    // Expected inclusions (9 total)
    for (const included of [
      mountingSingleHost,
      mountingCardA,
      mountingCardB,
      overlayCard,
      exitingOverviewSingle,
      exitingCard,
      exitingMenuLeaf,
      exitingPopoverAttached,
      exitingMenuFadeHost,
    ]) {
      expect(els.has(included), `expected included: ${included.outerHTML.slice(0, 120)}`).toBe(true);
    }
    expect(targets).toHaveLength(9);

    // Strict exclusions
    for (const excluded of [
      mountingSingleCard,
      mountingCardsHost,
      overlayCardsHost,
      exitingCardsHost,
      plainZeroOverview,
      falseStartingOverview,
      falseStartingMenu,
      freshEndingOverview,
      freshEndingCardsHost,
      freshEndingCard,
      freshEndingPopover,
      attachedClosedNoEnding,
      attachedClosedFalseEnding,
      attachedStateClosed,
      hiddenMountingOverview,
      displayNoneExitingMenu,
      visHiddenOverview,
      sub8pxOverview,
      sub8pxExitingMenu,
      ownedOverview,
      trappedOverviewInZeroAncestor,
      trappedMenuInZeroAncestor,
      trappedExitingPopoverInZeroAncestor,
      trappedMenuInFalseAncestor,
      disconnectedExitingMenu,
    ]) {
      expect(els.has(excluded), `expected excluded: ${excluded.outerHTML.slice(0, 120)}`).toBe(false);
    }
  });

  it('collectSoftGlassTargets() & collectPopupFadeHosts() exclude closed Overview hosts (data-closed / data-state="closed" without data-ending-style) and DOM-child submenus inside closed parent menus', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 900 });

    // 1. Already-attached Overview `single` with data-closed="" and NO data-ending-style -> MUST be excluded!
    const closedOverviewSingle = document.createElement('div');
    closedOverviewSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
    closedOverviewSingle.setAttribute('data-apogee-glass-host', 'leaf-plate');
    closedOverviewSingle.setAttribute('data-apogee-popup-fade-host', 'self');
    closedOverviewSingle.setAttribute('data-closed', '');
    mockRect(closedOverviewSingle, { top: 58, left: 1200, width: 320, height: 300 });
    const closedSinglePanel = document.createElement('div');
    closedSinglePanel.setAttribute('data-testid', 'overview-panel');
    closedSinglePanel.setAttribute('data-layout', 'single');
    closedOverviewSingle.appendChild(closedSinglePanel);

    // 2. Already-attached Overview `single` with data-state="closed" and data-ending-style="false" -> MUST be excluded!
    const stateClosedOverview = document.createElement('div');
    stateClosedOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    stateClosedOverview.setAttribute('data-apogee-glass-host', 'leaf-plate');
    stateClosedOverview.setAttribute('data-state', 'closed');
    stateClosedOverview.setAttribute('data-ending-style', 'false');
    mockRect(stateClosedOverview, { top: 58, left: 820, width: 320, height: 300 });
    const stateClosedPanel = document.createElement('div');
    stateClosedPanel.setAttribute('data-testid', 'overview-panel');
    stateClosedPanel.setAttribute('data-layout', 'single');
    stateClosedOverview.appendChild(stateClosedPanel);

    // 3. Closed parent menu containing an open DOM-child submenu -> submenu MUST be excluded from BOTH collectors!
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    const closedParentMenu = document.createElement('div');
    closedParentMenu.setAttribute('role', 'menu');
    closedParentMenu.setAttribute('data-closed', '');
    mockRect(closedParentMenu, { top: 200, left: 200, width: 220, height: 140 });
    const childSubmenuOfClosedParent = document.createElement('div');
    childSubmenuOfClosedParent.setAttribute('role', 'menu');
    childSubmenuOfClosedParent.setAttribute('data-open', '');
    mockRect(childSubmenuOfClosedParent, { top: 220, left: 424, width: 160, height: 110 });
    closedParentMenu.appendChild(childSubmenuOfClosedParent);
    portal.appendChild(closedParentMenu);

    document.body.append(closedOverviewSingle, stateClosedOverview, portal);

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeEls = new Set(adapter.collectPopupFadeHosts().map((d) => d.element));

    expect(glassEls.has(closedOverviewSingle), 'data-closed Overview without data-ending-style must be excluded from collectSoftGlassTargets').toBe(false);
    expect(glassEls.has(stateClosedOverview), 'data-state="closed" Overview with data-ending-style="false" must be excluded from collectSoftGlassTargets').toBe(false);
    expect(glassEls.has(childSubmenuOfClosedParent), 'submenu inside closed parent must be excluded from collectSoftGlassTargets').toBe(false);

    expect(fadeEls.has(closedOverviewSingle), 'data-closed Overview without data-ending-style must be excluded from collectPopupFadeHosts').toBe(false);
    expect(fadeEls.has(stateClosedOverview), 'data-state="closed" Overview must be excluded from collectPopupFadeHosts').toBe(false);
    expect(fadeEls.has(childSubmenuOfClosedParent), 'submenu inside closed parent must be excluded from collectPopupFadeHosts').toBe(false);
  });

  it('collectPopupFadeHosts() returns accurate timing/mode/phase/instant for Overview single/cards, Menus, Popovers, and portal animation wrappers (up to 2 ancestors, never body/html/OWNED), respecting all exclusions', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 900 });

    // Adversarial trap: body/html carry data-starting-style -> MUST NEVER be collected as fade hosts!
    document.body.setAttribute('data-starting-style', '');
    document.documentElement.setAttribute('data-starting-style', '');

    // 1. Overview `single` starting (instant=false)
    const overviewSingleHost = document.createElement('div');
    overviewSingleHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewSingleHost.setAttribute('data-starting-style', '');
    overviewSingleHost.style.opacity = '0';
    mockRect(overviewSingleHost, { top: 58, left: 1200, width: 320, height: 390 });
    const overviewSinglePanel = document.createElement('div');
    overviewSinglePanel.setAttribute('data-testid', 'overview-panel');
    overviewSinglePanel.setAttribute('data-layout', 'single');
    overviewSingleHost.appendChild(overviewSinglePanel);

    // 2. Overview `cards` outer wrapper starting (mode: 'ancestor', instant: true)
    const overviewCardsHost = document.createElement('div');
    overviewCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewCardsHost.setAttribute('data-starting-style', '');
    overviewCardsHost.setAttribute('data-instant', '');
    overviewCardsHost.style.opacity = '0';
    mockRect(overviewCardsHost, { top: 58, left: 820, width: 340, height: 320 });
    const overviewCardsPanel = document.createElement('div');
    overviewCardsPanel.setAttribute('data-testid', 'overview-panel');
    overviewCardsPanel.setAttribute('data-layout', 'cards');
    const overviewCard = document.createElement('div');
    overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
    mockRect(overviewCard, { top: 70, left: 830, width: 300, height: 120 });
    overviewCardsPanel.appendChild(overviewCard);
    overviewCardsHost.appendChild(overviewCardsPanel);

    // 3. Portal with 3 wrapper ancestors around a Menu + DOM-child submenu
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const tooFarAncestor = document.createElement('div'); // 3 ancestors up -> MUST NOT be collected!
    tooFarAncestor.setAttribute('data-starting-style', '');
    mockRect(tooFarAncestor, { top: 100, left: 200, width: 300, height: 220 });

    const grandparentWrapper = document.createElement('div'); // 2 ancestors up -> MUST be 'ancestor'
    grandparentWrapper.setAttribute('data-starting-style', '');
    grandparentWrapper.style.opacity = '0';
    mockRect(grandparentWrapper, { top: 100, left: 200, width: 300, height: 220 });

    const parentWrapper = document.createElement('div'); // 1 ancestor up -> animation wrapper class -> MUST be 'ancestor'
    parentWrapper.className = 'animate-slideIn';
    mockRect(parentWrapper, { top: 100, left: 200, width: 300, height: 220 });

    const parentMenu = document.createElement('div');
    parentMenu.setAttribute('role', 'menu');
    parentMenu.setAttribute('data-open', '');
    parentMenu.setAttribute('data-starting-style', 'false'); // falsy -> steady!
    parentMenu.setAttribute('data-instant', 'false'); // falsy -> instant: false!
    mockRect(parentMenu, { top: 100, left: 200, width: 280, height: 200 });

    const childSubmenu = document.createElement('div');
    childSubmenu.setAttribute('role', 'menu');
    childSubmenu.setAttribute('data-open', '');
    childSubmenu.setAttribute('data-starting-style', '');
    childSubmenu.style.opacity = '0';
    mockRect(childSubmenu, { top: 120, left: 484, width: 180, height: 130 });

    parentMenu.appendChild(childSubmenu);
    parentWrapper.appendChild(parentMenu);
    grandparentWrapper.appendChild(parentWrapper);
    tooFarAncestor.appendChild(grandparentWrapper);

    // Plain non-animating wrapper carrying only data-open -> MUST NOT be collected as 'ancestor'
    const nonAnimPositioner = document.createElement('div');
    nonAnimPositioner.setAttribute('data-open', '');
    const menuUnderPlainWrapper = document.createElement('div');
    menuUnderPlainWrapper.setAttribute('role', 'menu');
    menuUnderPlainWrapper.setAttribute('data-open', '');
    mockRect(menuUnderPlainWrapper, { top: 420, left: 120, width: 200, height: 120 });
    nonAnimPositioner.appendChild(menuUnderPlainWrapper);

    // 4. Already-attached exiting Popover (phase: 'ending', data-instant="click" -> instant: true)
    const exitingPopover = document.createElement('div');
    exitingPopover.setAttribute('data-popover-popup', '');
    exitingPopover.setAttribute('data-apogee-glass-host', 'leaf-plate');
    exitingPopover.setAttribute('data-ending-style', '');
    exitingPopover.setAttribute('data-closed', '');
    exitingPopover.setAttribute('data-instant', 'click');
    exitingPopover.style.opacity = '0';
    mockRect(exitingPopover, { top: 400, left: 400, width: 260, height: 150 });

    // 5. Exclusions: OWNED wrapper, fresh never-attached ending menu, data-closed without ending,
    //    data-ending-style="false" with data-closed, hidden, display:none, visibility:hidden, sub-8px
    const ownedWrapper = document.createElement('div');
    ownedWrapper.setAttribute('data-apogee-owned', '1');
    ownedWrapper.setAttribute('data-starting-style', '');
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('role', 'menu');
    ownedMenu.setAttribute('data-open', '');
    mockRect(ownedMenu, { top: 200, left: 200, width: 200, height: 120 });
    ownedWrapper.appendChild(ownedMenu);

    const freshEndingMenu = document.createElement('div');
    freshEndingMenu.setAttribute('role', 'menu');
    freshEndingMenu.setAttribute('data-ending-style', '');
    mockRect(freshEndingMenu, { top: 200, left: 200, width: 200, height: 120 });

    const closedMenu = document.createElement('div');
    closedMenu.setAttribute('role', 'menu');
    closedMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    closedMenu.setAttribute('data-closed', '');
    mockRect(closedMenu, { top: 200, left: 200, width: 200, height: 120 });

    const closedFalseEndingMenu = document.createElement('div');
    closedFalseEndingMenu.setAttribute('role', 'menu');
    closedFalseEndingMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    closedFalseEndingMenu.setAttribute('data-closed', '');
    closedFalseEndingMenu.setAttribute('data-ending-style', 'false');
    mockRect(closedFalseEndingMenu, { top: 200, left: 200, width: 200, height: 120 });

    const hiddenMenu = document.createElement('div');
    hiddenMenu.setAttribute('role', 'menu');
    hiddenMenu.setAttribute('data-open', '');
    hiddenMenu.hidden = true;
    mockRect(hiddenMenu, { top: 200, left: 200, width: 200, height: 120 });

    const displayNonePopover = document.createElement('div');
    displayNonePopover.setAttribute('data-popover-popup', '');
    displayNonePopover.setAttribute('data-open', '');
    displayNonePopover.style.display = 'none';
    mockRect(displayNonePopover, { top: 200, left: 200, width: 200, height: 120 });

    const visHiddenPopover = document.createElement('div');
    visHiddenPopover.setAttribute('data-popover-popup', '');
    visHiddenPopover.setAttribute('data-open', '');
    visHiddenPopover.style.visibility = 'hidden';
    mockRect(visHiddenPopover, { top: 200, left: 200, width: 200, height: 120 });

    const tinyMenu = document.createElement('div');
    tinyMenu.setAttribute('role', 'menu');
    tinyMenu.setAttribute('data-open', '');
    mockRect(tinyMenu, { top: 200, left: 200, width: 6, height: 120 });

    portal.append(
      tooFarAncestor,
      nonAnimPositioner,
      exitingPopover,
      ownedWrapper,
      freshEndingMenu,
      closedMenu,
      closedFalseEndingMenu,
      hiddenMenu,
      displayNonePopover,
      visHiddenPopover,
      tinyMenu
    );

    document.body.append(overviewSingleHost, overviewCardsHost, portal);

    const adapter = new HostAdapter(document);
    const fadeHosts = adapter.collectPopupFadeHosts();

    // Must not contain duplicate elements
    const uniqueEls = new Set(fadeHosts.map((d) => d.element));
    expect(uniqueEls.size).toBe(fadeHosts.length);

    const byEl = new Map(fadeHosts.map((d) => [d.element, d]));

    expect(byEl.get(overviewSingleHost)).toEqual({
      element: overviewSingleHost,
      timing: 'overview',
      mode: 'self',
      phase: 'starting',
      instant: false,
      side: 'top-right',
      hasInlinePositionTransform: false,
    });
    expect(byEl.get(overviewCardsHost)).toEqual({
      element: overviewCardsHost,
      timing: 'overview',
      mode: 'ancestor',
      phase: 'starting',
      instant: true,
      side: 'top-right',
      hasInlinePositionTransform: false,
    });
    expect(byEl.has(overviewCard)).toBe(false);

    // Parent menu stays mode='self' (never downgraded to 'ancestor' by its DOM-child submenu!)
    expect(byEl.get(parentMenu)).toEqual({
      element: parentMenu,
      timing: 'overlay',
      mode: 'self',
      phase: 'steady',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });
    expect(byEl.get(childSubmenu)).toEqual({
      element: childSubmenu,
      timing: 'overlay',
      mode: 'self',
      phase: 'starting',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });
    expect(byEl.get(parentWrapper)).toEqual({
      element: parentWrapper,
      timing: 'overlay',
      mode: 'ancestor',
      phase: 'steady',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });
    expect(byEl.get(grandparentWrapper)).toEqual({
      element: grandparentWrapper,
      timing: 'overlay',
      mode: 'ancestor',
      phase: 'starting',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });
    expect(byEl.get(exitingPopover)).toEqual({
      element: exitingPopover,
      timing: 'overlay',
      mode: 'self',
      phase: 'ending',
      instant: true,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });

    // Strictly excluded traps (body, html, 3rd ancestor, plain non-animating positioner, OWNED, closed, fresh ending, hidden/tiny)
    for (const excluded of [
      document.body,
      document.documentElement,
      tooFarAncestor,
      nonAnimPositioner,
      ownedWrapper,
      ownedMenu,
      freshEndingMenu,
      closedMenu,
      closedFalseEndingMenu,
      hiddenMenu,
      displayNonePopover,
      visHiddenPopover,
      tinyMenu,
    ]) {
      expect(byEl.has(excluded), `expected excluded fade host: ${excluded.tagName}`).toBe(false);
    }
  });

  it('collectPopupFadeHosts() retains a stamped portal animation wrapper after data-starting-style is removed so starting -> entering fade forwarding does not drop the Backdrop-Root lock mid-transition', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 900 });

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const animWrapper = document.createElement('div');
    animWrapper.setAttribute('data-starting-style', '');
    animWrapper.style.opacity = '0';
    mockRect(animWrapper, { top: 200, left: 300, width: 260, height: 180 });

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-open', '');
    mockRect(menu, { top: 200, left: 300, width: 260, height: 180 });

    animWrapper.appendChild(menu);
    portal.appendChild(animWrapper);
    document.body.appendChild(portal);

    const adapter = new HostAdapter(document);

    // Frame 0: animWrapper is collected as mode='ancestor', phase='starting'
    const frame0 = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    expect(frame0.get(animWrapper)).toEqual({
      element: animWrapper,
      timing: 'overlay',
      mode: 'ancestor',
      phase: 'starting',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });

    // theme-optics stamps the fade-host attributes on Frame 0, then Base UI removes data-starting-style on Frame 1
    animWrapper.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    animWrapper.setAttribute('data-apogee-popup-timing', 'overlay');
    animWrapper.setAttribute('data-apogee-popup-phase', 'starting');
    animWrapper.removeAttribute('data-starting-style');

    // Frame 1: animWrapper MUST still be returned with phase='steady' so theme-optics transitions it to 'entering'
    // instead of dropping data-apogee-popup-fade-host and recreating a Backdrop Root mid-animation!
    const frame1 = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    expect(frame1.get(animWrapper)).toEqual({
      element: animWrapper,
      timing: 'overlay',
      mode: 'ancestor',
      phase: 'steady',
      instant: false,
      side: 'bottom',
      hasInlinePositionTransform: false,
    });
  });

  it('hasPopupMutation() is pure zero-reflow (0 gBCR / 0 getComputedStyle) and accurately classifies popup/portal mutations vs OWNED, unrelated DOM, characterData, and tooltip style spam', () => {
    const adapter = new HostAdapter(document);

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-glass-plate', '1');
    plate.setAttribute('data-apogee-owned', '1');
    const localCanvas = document.createElement('canvas');
    localCanvas.className = 'sg-point-light-local';
    localCanvas.setAttribute('data-apogee-owned', '1');
    const menuText = document.createTextNode('Model A');
    menu.append(plate, localCanvas, menuText);

    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');

    const tooltip = document.createElement('div');
    tooltip.setAttribute('role', 'tooltip');
    const tooltipDiv = document.createElement('div');
    tooltipDiv.setAttribute('data-tooltip-popup', '');

    portal.append(menu, popover, tooltip, tooltipDiv);

    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    const overviewPanel = document.createElement('div');
    overviewPanel.setAttribute('data-testid', 'overview-panel');
    const overviewCard = document.createElement('div');
    overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
    overviewPanel.appendChild(overviewCard);
    overviewHost.appendChild(overviewPanel);

    const fadeWrapper = document.createElement('div');
    fadeWrapper.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    const wrappedPopover = document.createElement('div');
    wrappedPopover.setAttribute('data-popover-popup', '');
    fadeWrapper.appendChild(wrappedPopover);

    const unrelatedDiv = document.createElement('div');
    const unrelatedSpan = document.createElement('span');
    const unrelatedText = document.createTextNode('streaming token');
    unrelatedDiv.append(unrelatedSpan, unrelatedText);

    const ownedContainer = document.createElement('div');
    ownedContainer.id = 'apogee-console-host';
    const ownedMenuTrap = document.createElement('div');
    ownedMenuTrap.setAttribute('role', 'menu');
    ownedContainer.appendChild(ownedMenuTrap);

    const wrapperWithNestedMenu = document.createElement('div');
    const nestedMenu = document.createElement('div');
    nestedMenu.setAttribute('role', 'menu');
    nestedMenu.className = 'agy-overlay';
    wrapperWithNestedMenu.appendChild(nestedMenu);

    document.body.append(portal, overviewHost, fadeWrapper, unrelatedDiv, ownedContainer);

    const gbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    const gcsSpy = vi.spyOn(window, 'getComputedStyle');

    // Empty batch -> false
    expect(adapter.hasPopupMutation([])).toBe(false);

    // 1. childList additions & removals of popup/portal/wrapper-with-popup -> true
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: document.body, addedNodes: [portal] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: document.body, removedNodes: [portal] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: portal, addedNodes: [menu] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: portal, removedNodes: [popover] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: document.body, addedNodes: [overviewHost] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: document.body, addedNodes: [wrapperWithNestedMenu] }),
      ])
    ).toBe(true);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: document.body, removedNodes: [fadeWrapper] }),
      ])
    ).toBe(true);

    // 2. Relevant attribute mutations touching Overview / Menu / Popover / fade-host -> true
    const relevantAttrs = [
      'data-starting-style',
      'data-ending-style',
      'data-open',
      'data-closed',
      'data-state',
      'data-layout',
      'data-cards-overlay',
      'hidden',
      'style',
    ] as const;
    for (const attr of relevantAttrs) {
      expect(
        adapter.hasPopupMutation([
          makeSyntheticRecord({ type: 'attributes', target: menu, attributeName: attr }),
        ]),
        `menu attr=${attr}`
      ).toBe(true);
      expect(
        adapter.hasPopupMutation([
          makeSyntheticRecord({ type: 'attributes', target: popover, attributeName: attr }),
        ]),
        `popover attr=${attr}`
      ).toBe(true);
      expect(
        adapter.hasPopupMutation([
          makeSyntheticRecord({ type: 'attributes', target: overviewPanel, attributeName: attr }),
        ]),
        `overviewPanel attr=${attr}`
      ).toBe(true);
      expect(
        adapter.hasPopupMutation([
          makeSyntheticRecord({ type: 'attributes', target: overviewHost, attributeName: attr }),
        ]),
        `overviewHost attr=${attr}`
      ).toBe(true);
      expect(
        adapter.hasPopupMutation([
          makeSyntheticRecord({ type: 'attributes', target: fadeWrapper, attributeName: attr }),
        ]),
        `fadeWrapper attr=${attr}`
      ).toBe(true);
    }

    // 3. OWNED nodes (even when inserted into a menu or mutating style/data-open) -> strictly false!
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: menu, addedNodes: [plate, localCanvas] }),
      ])
    ).toBe(false);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: menu, removedNodes: [plate] }),
      ])
    ).toBe(false);
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'attributes', target: plate, attributeName: 'style' }),
        makeSyntheticRecord({ type: 'attributes', target: localCanvas, attributeName: 'style' }),
        makeSyntheticRecord({ type: 'attributes', target: ownedMenuTrap, attributeName: 'data-open' }),
        makeSyntheticRecord({ type: 'childList', target: document.body, addedNodes: [ownedContainer] }),
      ])
    ).toBe(false);

    // 4. Unrelated DOM nodes, characterData, irrelevant popup attrs, and tooltip style spam -> false!
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'childList', target: unrelatedDiv, addedNodes: [unrelatedSpan, unrelatedText] }),
        makeSyntheticRecord({ type: 'childList', target: document.body, removedNodes: [unrelatedDiv] }),
        makeSyntheticRecord({ type: 'characterData', target: unrelatedText }),
        makeSyntheticRecord({ type: 'characterData', target: menuText }),
        makeSyntheticRecord({ type: 'attributes', target: menu, attributeName: 'aria-activedescendant' }),
        makeSyntheticRecord({ type: 'attributes', target: menu, attributeName: 'data-highlighted' }),
        makeSyntheticRecord({ type: 'attributes', target: unrelatedDiv, attributeName: 'style' }),
        makeSyntheticRecord({ type: 'attributes', target: tooltip, attributeName: 'style' }),
        makeSyntheticRecord({ type: 'attributes', target: tooltipDiv, attributeName: 'style' }),
      ])
    ).toBe(false);

    // 5. Mixed batch containing noise + 1 real popup mutation -> true
    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({ type: 'attributes', target: tooltip, attributeName: 'style' }),
        makeSyntheticRecord({ type: 'childList', target: menu, addedNodes: [plate] }),
        makeSyntheticRecord({ type: 'attributes', target: popover, attributeName: 'data-ending-style' }),
      ])
    ).toBe(true);

    // Zero layout reflow / zero computed-style readbacks!
    expect(gbcrSpy).not.toHaveBeenCalled();
    expect(gcsSpy).not.toHaveBeenCalled();
  });

  it('hasPopupMutation() returns true when a Base UI [role="menu"] (without .agy-overlay) is removed from [data-base-ui-portal] and arrives detached in removedNodes', () => {
    const adapter = new HostAdapter(document);
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    const detachedMenu = document.createElement('div');
    detachedMenu.setAttribute('role', 'menu');
    detachedMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    detachedMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    portal.appendChild(detachedMenu);
    document.body.appendChild(portal);

    // Detach menu from portal exactly as MutationObserver delivers removedNodes after DOM removal
    detachedMenu.remove();

    expect(
      adapter.hasPopupMutation([
        makeSyntheticRecord({
          type: 'childList',
          target: portal,
          removedNodes: [detachedMenu],
        }),
      ])
    ).toBe(true);
  });

  it('starting -> entering transient opacity:0 resilience: collectSoftGlassTargets() & collectPopupFadeHosts() keep already-attached Overview (single & cards), Menu, Popover, and wrapped portal popups after data-starting-style is removed while style.opacity remains "0"', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

    // 1. Overview `single` (NO data-open): already attached, data-starting-style removed while opacity is STILL '0'
    const overviewSingle = document.createElement('div');
    overviewSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewSingle.setAttribute('data-apogee-glass-host', 'leaf-plate');
    overviewSingle.setAttribute('data-apogee-popup-fade-host', 'self');
    overviewSingle.setAttribute('data-apogee-popup-timing', 'overview');
    overviewSingle.setAttribute('data-apogee-popup-phase', 'starting');
    overviewSingle.style.opacity = '0';
    mockRect(overviewSingle, { top: 58, left: 1520, width: 320, height: 390 });
    const overviewSinglePanel = document.createElement('div');
    overviewSinglePanel.setAttribute('data-testid', 'overview-panel');
    overviewSinglePanel.setAttribute('data-layout', 'single');
    overviewSingle.appendChild(overviewSinglePanel);

    // 2. Overview `cards` (data-layout="cards"): outer host stamped ancestor + cards stamped leaf-plate,
    //    data-starting-style removed while outer host AND inner card STILL have opacity: '0'
    const overviewCardsHost = document.createElement('div');
    overviewCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewCardsHost.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    overviewCardsHost.setAttribute('data-apogee-popup-timing', 'overview');
    overviewCardsHost.setAttribute('data-apogee-popup-phase', 'starting');
    overviewCardsHost.style.opacity = '0';
    mockRect(overviewCardsHost, { top: 58, left: 1160, width: 340, height: 320 });
    const overviewCardsPanel = document.createElement('div');
    overviewCardsPanel.setAttribute('data-testid', 'overview-panel');
    overviewCardsPanel.setAttribute('data-layout', 'cards');
    const overviewCardA = document.createElement('div');
    overviewCardA.setAttribute('data-testid', 'overview-panel-overview-card');
    overviewCardA.setAttribute('data-apogee-glass-host', 'leaf-plate');
    mockRect(overviewCardA, { top: 70, left: 1170, width: 300, height: 120 });
    const overviewCardB = document.createElement('div');
    overviewCardB.setAttribute('data-testid', 'overview-panel-overview-card');
    overviewCardB.setAttribute('data-apogee-glass-host', 'leaf-plate');
    overviewCardB.style.opacity = '0';
    mockRect(overviewCardB, { top: 200, left: 1170, width: 300, height: 120 });
    overviewCardsPanel.append(overviewCardA, overviewCardB);
    overviewCardsHost.appendChild(overviewCardsPanel);

    // 3. Overview `cards` via [data-cards-overlay="true"] without data-starting-style while opacity: '0'
    const overlayCardsHost = document.createElement('div');
    overlayCardsHost.setAttribute('data-testid', 'overview-panel-host-overlay');
    overlayCardsHost.setAttribute('data-cards-overlay', 'true');
    overlayCardsHost.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    overlayCardsHost.style.opacity = '0';
    mockRect(overlayCardsHost, { top: 58, left: 780, width: 340, height: 200 });
    const overlayCard = document.createElement('div');
    overlayCard.setAttribute('data-testid', 'overview-panel-overview-card');
    overlayCard.setAttribute('data-apogee-glass-host', 'leaf-plate');
    mockRect(overlayCard, { top: 70, left: 790, width: 300, height: 110 });
    overlayCardsHost.appendChild(overlayCard);

    // 4. Menus & Popovers (both WITH data-open and WITHOUT data-open!) already attached,
    //    data-starting-style removed while opacity is STILL '0'
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const menuWithOpen = document.createElement('div');
    menuWithOpen.setAttribute('role', 'menu');
    menuWithOpen.setAttribute('data-open', '');
    menuWithOpen.setAttribute('data-apogee-glass-host', 'leaf-plate');
    menuWithOpen.setAttribute('data-apogee-popup-fade-host', 'self');
    menuWithOpen.style.opacity = '0';
    mockRect(menuWithOpen, { top: 300, left: 100, width: 240, height: 180 });

    const menuWithoutOpen = document.createElement('div');
    menuWithoutOpen.setAttribute('role', 'menu');
    menuWithoutOpen.setAttribute('data-apogee-glass-host', 'leaf-plate');
    menuWithoutOpen.setAttribute('data-apogee-popup-fade-host', 'self');
    menuWithoutOpen.style.opacity = '0';
    mockRect(menuWithoutOpen, { top: 300, left: 360, width: 240, height: 180 });

    const popoverWithOpen = document.createElement('div');
    popoverWithOpen.setAttribute('data-popover-popup', '');
    popoverWithOpen.setAttribute('data-open', '');
    popoverWithOpen.setAttribute('data-apogee-glass-host', 'leaf-plate');
    popoverWithOpen.setAttribute('data-apogee-popup-fade-host', 'self');
    popoverWithOpen.style.opacity = '0';
    mockRect(popoverWithOpen, { top: 520, left: 100, width: 260, height: 160 });

    const popoverFadeHostOnly = document.createElement('div');
    popoverFadeHostOnly.setAttribute('data-popover-popup', '');
    popoverFadeHostOnly.setAttribute('data-apogee-popup-fade-host', 'self');
    popoverFadeHostOnly.style.opacity = '0';
    mockRect(popoverFadeHostOnly, { top: 520, left: 380, width: 260, height: 160 });

    // 5. Portal animation wrapper stamped ancestor whose data-starting-style was removed while opacity: '0'
    const animWrapper = document.createElement('div');
    animWrapper.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    animWrapper.style.opacity = '0';
    mockRect(animWrapper, { top: 520, left: 680, width: 240, height: 160 });
    const wrappedMenu = document.createElement('div');
    wrappedMenu.setAttribute('role', 'menu');
    wrappedMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    wrappedMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    wrappedMenu.style.opacity = '0';
    mockRect(wrappedMenu, { top: 520, left: 680, width: 240, height: 160 });
    animWrapper.appendChild(wrappedMenu);

    portal.append(menuWithOpen, menuWithoutOpen, popoverWithOpen, popoverFadeHostOnly, animWrapper);
    document.body.append(overviewSingle, overviewCardsHost, overlayCardsHost, portal);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectSoftGlassTargets();
    const targetByEl = new Map(targets.map((t) => [t.element, t]));
    const fadeHosts = adapter.collectPopupFadeHosts();
    const fadeByEl = new Map(fadeHosts.map((d) => [d.element, d]));

    // Soft glass targets must retain ALL attached popups without dropping or nesting Overview cards host
    expect(targetByEl.get(overviewSingle)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });
    expect(targetByEl.has(overviewCardsHost)).toBe(false);
    expect(targetByEl.get(overviewCardA)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });
    expect(targetByEl.get(overviewCardB)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });
    expect(targetByEl.has(overlayCardsHost)).toBe(false);
    expect(targetByEl.get(overlayCard)).toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });
    expect(targetByEl.get(menuWithOpen)).toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(menuWithoutOpen)).toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(popoverWithOpen)).toMatchObject({ role: 'popover', mountMode: 'leaf-plate' });
    expect(targetByEl.get(popoverFadeHostOnly)).toMatchObject({ role: 'popover', mountMode: 'leaf-plate' });
    expect(targetByEl.get(wrappedMenu)).toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });

    // Popup fade hosts must retain ALL hosts with phase='steady' (driving theme-optics starting -> entering!)
    expect(fadeByEl.get(overviewSingle)).toEqual({
      element: overviewSingle,
      timing: 'overview',
      mode: 'self',
      phase: 'steady',
      instant: false,
      side: 'top-right',
      hasInlinePositionTransform: false,
    });
    expect(fadeByEl.get(overviewCardsHost)).toEqual({
      element: overviewCardsHost,
      timing: 'overview',
      mode: 'ancestor',
      phase: 'steady',
      instant: false,
      side: 'top-right',
      hasInlinePositionTransform: false,
    });
    expect(fadeByEl.get(overlayCardsHost)).toEqual({
      element: overlayCardsHost,
      timing: 'overview',
      mode: 'ancestor',
      phase: 'steady',
      instant: false,
      side: 'top-right',
      hasInlinePositionTransform: false,
    });
    expect(fadeByEl.get(menuWithOpen)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(menuWithoutOpen)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(popoverWithOpen)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(popoverFadeHostOnly)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(wrappedMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(animWrapper)).toMatchObject({ timing: 'overlay', mode: 'ancestor', phase: 'steady' });
  });

  it('adversarial counter-cases: strictly excludes hidden, display:none, visibility:hidden, data-closed, data-state="closed", sub-8px rect (even when already attached), and un-attached plain opacity:0 popups', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const makeAttachedOverviewSingle = () => {
      const host = document.createElement('div');
      host.setAttribute('data-testid', 'overview-panel-host-sibling');
      host.setAttribute('data-apogee-glass-host', 'leaf-plate');
      host.setAttribute('data-apogee-popup-fade-host', 'self');
      host.style.opacity = '0';
      mockRect(host, { top: 58, left: 100, width: 320, height: 300 });
      const panel = document.createElement('div');
      panel.setAttribute('data-testid', 'overview-panel');
      panel.setAttribute('data-layout', 'single');
      host.appendChild(panel);
      return host;
    };

    const makeAttachedOverviewCards = () => {
      const host = document.createElement('div');
      host.setAttribute('data-testid', 'overview-panel-host-sibling');
      host.setAttribute('data-apogee-popup-fade-host', 'ancestor');
      host.style.opacity = '0';
      mockRect(host, { top: 58, left: 100, width: 320, height: 300 });
      const panel = document.createElement('div');
      panel.setAttribute('data-testid', 'overview-panel');
      panel.setAttribute('data-layout', 'cards');
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'overview-panel-overview-card');
      card.setAttribute('data-apogee-glass-host', 'leaf-plate');
      mockRect(card, { top: 70, left: 110, width: 300, height: 120 });
      panel.appendChild(card);
      host.appendChild(panel);
      return { host, card };
    };

    const makeAttachedMenu = () => {
      const el = document.createElement('div');
      el.setAttribute('role', 'menu');
      el.setAttribute('data-apogee-glass-host', 'leaf-plate');
      el.setAttribute('data-apogee-popup-fade-host', 'self');
      el.style.opacity = '0';
      mockRect(el, { top: 100, left: 100, width: 220, height: 160 });
      return el;
    };

    const makeAttachedPopover = () => {
      const el = document.createElement('div');
      el.setAttribute('data-popover-popup', '');
      el.setAttribute('data-apogee-glass-host', 'leaf-plate');
      el.setAttribute('data-apogee-popup-fade-host', 'self');
      el.style.opacity = '0';
      mockRect(el, { top: 100, left: 100, width: 220, height: 160 });
      return el;
    };

    const excludedAll: Array<{ label: string; el: HTMLElement }> = [];
    const registerDisqualifiers = (
      kind: string,
      apply: (host: HTMLElement, card?: HTMLElement) => void
    ) => {
      const ovSingle = makeAttachedOverviewSingle();
      apply(ovSingle);
      document.body.appendChild(ovSingle);
      excludedAll.push({ label: `${kind}:overview-single`, el: ovSingle });

      const ovCards = makeAttachedOverviewCards();
      apply(ovCards.host, ovCards.card);
      document.body.appendChild(ovCards.host);
      excludedAll.push({ label: `${kind}:overview-cards-host`, el: ovCards.host });
      excludedAll.push({ label: `${kind}:overview-cards-card`, el: ovCards.card });

      const menu = makeAttachedMenu();
      apply(menu);
      portal.appendChild(menu);
      excludedAll.push({ label: `${kind}:menu`, el: menu });

      const pop = makeAttachedPopover();
      apply(pop);
      portal.appendChild(pop);
      excludedAll.push({ label: `${kind}:popover`, el: pop });
    };

    registerDisqualifiers('hidden', (el) => {
      el.hidden = true;
    });
    registerDisqualifiers('display-none', (el) => {
      el.style.display = 'none';
    });
    registerDisqualifiers('visibility-hidden', (el) => {
      el.style.visibility = 'hidden';
    });
    registerDisqualifiers('data-closed', (el) => {
      el.setAttribute('data-closed', '');
    });
    registerDisqualifiers('data-state-closed', (el) => {
      el.setAttribute('data-state', 'closed');
    });
    registerDisqualifiers('sub-8px', (el, card) => {
      mockRect(el, { top: 100, left: 100, width: 7, height: 160 });
      if (card) mockRect(card, { top: 100, left: 100, width: 200, height: 7 });
    });

    // Un-attached (never-glass) plain opacity: 0 Overview (single & cards), Menu, Popover without data-starting-style / data-open
    const plainSingle = document.createElement('div');
    plainSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
    plainSingle.style.opacity = '0';
    mockRect(plainSingle, { top: 58, left: 100, width: 320, height: 300 });
    const plainSinglePanel = document.createElement('div');
    plainSinglePanel.setAttribute('data-testid', 'overview-panel');
    plainSinglePanel.setAttribute('data-layout', 'single');
    plainSingle.appendChild(plainSinglePanel);

    const plainCardsHost = document.createElement('div');
    plainCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    plainCardsHost.style.opacity = '0';
    mockRect(plainCardsHost, { top: 58, left: 100, width: 320, height: 300 });
    const plainCardsPanel = document.createElement('div');
    plainCardsPanel.setAttribute('data-testid', 'overview-panel');
    plainCardsPanel.setAttribute('data-layout', 'cards');
    const plainCard = document.createElement('div');
    plainCard.setAttribute('data-testid', 'overview-panel-overview-card');
    mockRect(plainCard, { top: 70, left: 110, width: 300, height: 120 });
    plainCardsPanel.appendChild(plainCard);
    plainCardsHost.appendChild(plainCardsPanel);

    const plainMenu = document.createElement('div');
    plainMenu.setAttribute('role', 'menu');
    plainMenu.style.opacity = '0';
    mockRect(plainMenu, { top: 100, left: 100, width: 220, height: 160 });

    const plainPopover = document.createElement('div');
    plainPopover.setAttribute('data-popover-popup', '');
    plainPopover.style.opacity = '0';
    mockRect(plainPopover, { top: 100, left: 100, width: 220, height: 160 });

    portal.append(plainMenu, plainPopover);
    document.body.append(plainSingle, plainCardsHost, portal);

    excludedAll.push(
      { label: 'unattached-opacity-0:overview-single', el: plainSingle },
      { label: 'unattached-opacity-0:overview-cards-host', el: plainCardsHost },
      { label: 'unattached-opacity-0:overview-cards-card', el: plainCard },
      { label: 'unattached-opacity-0:menu', el: plainMenu },
      { label: 'unattached-opacity-0:popover', el: plainPopover }
    );

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeEls = new Set(adapter.collectPopupFadeHosts().map((d) => d.element));

    for (const { label, el } of excludedAll) {
      expect(glassEls.has(el), `collectSoftGlassTargets must exclude ${label}`).toBe(false);
      expect(fadeEls.has(el), `collectPopupFadeHosts must exclude ${label}`).toBe(false);
    }
  });

  it('starting -> entering transient opacity:0 on an already-attached parent Menu MUST NOT drop its already-attached DOM-child Submenu', () => {
    mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const parentMenu = document.createElement('div');
    parentMenu.setAttribute('role', 'menu');
    parentMenu.setAttribute('data-open', '');
    parentMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    parentMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    parentMenu.setAttribute('data-apogee-popup-timing', 'overlay');
    parentMenu.setAttribute('data-apogee-popup-phase', 'starting');
    parentMenu.style.opacity = '0';
    mockRect(parentMenu, { top: 300, left: 400, width: 280, height: 220 });

    const childSubmenu = document.createElement('div');
    childSubmenu.setAttribute('role', 'menu');
    childSubmenu.setAttribute('data-open', '');
    childSubmenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    childSubmenu.setAttribute('data-apogee-popup-fade-host', 'self');
    childSubmenu.setAttribute('data-apogee-popup-timing', 'overlay');
    childSubmenu.setAttribute('data-apogee-popup-phase', 'starting');
    childSubmenu.style.opacity = '0';
    mockRect(childSubmenu, { top: 320, left: 684, width: 180, height: 120 });

    parentMenu.appendChild(childSubmenu);
    portal.appendChild(parentMenu);
    document.body.appendChild(portal);

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));

    expect(glassEls.has(parentMenu)).toBe(true);
    expect(glassEls.has(childSubmenu)).toBe(true);
    expect(fadeByEl.get(parentMenu)).toMatchObject({ mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(childSubmenu)).toMatchObject({ mode: 'self', phase: 'steady' });

    // Counter-case: if parentMenu closes (data-closed without data-ending-style), submenu MUST be excluded
    parentMenu.setAttribute('data-closed', '');
    const closedGlassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const closedFadeEls = new Set(adapter.collectPopupFadeHosts().map((d) => d.element));
    expect(closedGlassEls.has(childSubmenu)).toBe(false);
    expect(closedFadeEls.has(childSubmenu)).toBe(false);
  });
});

describe('Decoupled Split Resize Targets (HostAdapter)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1911, 1002);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('getRegionAResizeTargets() includes sidebar-split/.agy-sheet/titlebar/shell targets and STRICTLY EXCLUDES aux-pane-split children and Apogee-owned nodes', () => {
    const shell = document.createElement('div');
    shell.className = 'agy-shell';

    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';

    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');

    const leftPane = document.createElement('div');
    const sidebarNav = document.createElement('nav');
    sidebarNav.setAttribute('role', 'navigation');
    sidebarNav.className = 'bg-sidebar';
    leftPane.appendChild(sidebarNav);

    const sidebarSash = document.createElement('div');
    sidebarSash.className = 'sash-vertical';

    const ownedInSidebarSplit = document.createElement('div');
    ownedInSidebarSplit.setAttribute('data-apogee-owned', '1');

    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';

    const titlebar = document.createElement('div');
    titlebar.setAttribute('data-main-content-header', 'true');

    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');

    const auxSplit = document.createElement('div');
    auxSplit.setAttribute('data-testid', 'aux-pane-split');
    const auxMain = document.createElement('div');
    const auxSash = document.createElement('div');
    const auxRight = document.createElement('aside');
    const ownedInAux = document.createElement('div');
    ownedInAux.setAttribute('data-apogee-owned', '1');
    auxSplit.append(auxMain, auxSash, auxRight, ownedInAux);

    mainBody.appendChild(auxSplit);
    sheet.append(titlebar, mainBody);
    sidebarSplit.append(leftPane, sidebarSash, sheet);
    insetShell.append(sidebarSplit, ownedInSidebarSplit);
    shell.appendChild(insetShell);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const regionATargets = adapter.getRegionAResizeTargets();

    // Must be deduplicated
    expect(regionATargets.length).toBe(new Set(regionATargets).size);

    // Must include sidebar-split panes, .agy-sheet, titlebar, and shell targets
    expect(regionATargets).toContain(leftPane);
    expect(regionATargets).toContain(sheet);
    expect(regionATargets).toContain(titlebar);
    expect(regionATargets.some((el) => el === shell || el === insetShell)).toBe(true);

    // Must STRICTLY EXCLUDE aux-pane-split and ALL of its children
    expect(regionATargets).not.toContain(auxSplit);
    expect(regionATargets).not.toContain(auxMain);
    expect(regionATargets).not.toContain(auxSash);
    expect(regionATargets).not.toContain(auxRight);

    // Must STRICTLY EXCLUDE Apogee-owned elements
    expect(regionATargets).not.toContain(ownedInSidebarSplit);
    expect(regionATargets).not.toContain(ownedInAux);
  });

  it('getAuxSplitResizeTargets() returns ONLY deduplicated aux-pane-split pane children (excluding owned/SVG traps) and returns [] when absent or owned', () => {
    const adapter = new HostAdapter(document);

    // Empty DOM -> []
    expect(adapter.getAuxSplitResizeTargets()).toEqual([]);

    // Sidebar-split present WITHOUT aux-pane-split -> still []
    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('div');
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    sidebarSplit.append(leftPane, sheet);
    document.body.appendChild(sidebarSplit);
    expect(adapter.getAuxSplitResizeTargets()).toEqual([]);

    // Add real aux-pane-split with [auxLeft, auxSash, auxRight]
    const auxSplit = document.createElement('div');
    auxSplit.setAttribute('data-testid', 'aux-pane-split');
    const auxLeft = document.createElement('div');
    const auxSash = document.createElement('div');
    const auxRight = document.createElement('aside');
    auxSplit.append(auxLeft, auxSash, auxRight);
    sheet.appendChild(auxSplit);

    // Secondary aux-pane-split with owned trap + SVG trap as boundary children -> both excluded!
    const trapAuxSplit = document.createElement('div');
    trapAuxSplit.setAttribute('data-testid', 'aux-pane-split');
    const ownedChild = document.createElement('div');
    ownedChild.setAttribute('data-apogee-owned', '1');
    const svgChild = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    trapAuxSplit.append(ownedChild, svgChild);
    sheet.appendChild(trapAuxSplit);

    // Owned aux-pane-split container trap -> its children MUST be ignored
    const ownedContainer = document.createElement('div');
    ownedContainer.setAttribute('data-apogee-owned', '1');
    const ownedAuxSplit = document.createElement('div');
    ownedAuxSplit.setAttribute('data-testid', 'aux-pane-split');
    const ownedAuxChild = document.createElement('div');
    ownedAuxSplit.appendChild(ownedAuxChild);
    ownedContainer.appendChild(ownedAuxSplit);
    document.body.appendChild(ownedContainer);

    const auxTargets = adapter.getAuxSplitResizeTargets();
    expect(auxTargets).toEqual([auxLeft, auxRight]);
    expect(auxTargets.length).toBe(new Set(auxTargets).size);
    expect(auxTargets).not.toContain(leftPane);
    expect(auxTargets).not.toContain(sheet);
    expect(auxTargets).not.toContain(ownedChild);
    expect(auxTargets).not.toContain(ownedAuxChild);
    expect(auxTargets).not.toContain(svgChild as unknown as HTMLElement);

    // Remove real aux-pane-split (leaving only trap splits) -> returns [] cleanly
    auxSplit.remove();
    expect(adapter.getAuxSplitResizeTargets()).toEqual([]);
  });

  it('getLayoutResizeTargets() returns the exact deduplicated union of getRegionAResizeTargets() and getAuxSplitResizeTargets()', () => {
    const shell = document.createElement('div');
    shell.className = 'agy-shell';
    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    const sidebarSplit = document.createElement('div');
    sidebarSplit.setAttribute('data-testid', 'sidebar-split');
    const leftPane = document.createElement('div');
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    const titlebar = document.createElement('div');
    titlebar.setAttribute('data-main-content-header', 'true');
    const auxSplit = document.createElement('div');
    auxSplit.setAttribute('data-testid', 'aux-pane-split');
    const auxMain = document.createElement('div');
    const auxSide = document.createElement('aside');
    auxSplit.append(auxMain, auxSide);
    sheet.append(titlebar, auxSplit);
    sidebarSplit.append(leftPane, sheet);
    insetShell.appendChild(sidebarSplit);
    shell.appendChild(insetShell);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const regionA = adapter.getRegionAResizeTargets();
    const aux = adapter.getAuxSplitResizeTargets();
    const union = adapter.getLayoutResizeTargets();

    // Disjointness between Region A targets and Aux split targets
    const regionASet = new Set(regionA);
    for (const el of aux) {
      expect(regionASet.has(el)).toBe(false);
    }

    // Exact deduplicated union
    const expectedUnion = new Set([...regionA, ...aux]);
    expect(union.length).toBe(expectedUnion.size);
    expect(new Set(union)).toEqual(expectedUnion);
  });
});

describe('Adversarial: Base UI Rapid Submenu Re-Open, Genuine Closing Retention & data-instant Detection (HostAdapter)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1911, 1002);
    mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function makeSyntheticAttrRecord(target: Node, attributeName: string): MutationRecord {
    return {
      type: 'attributes',
      target,
      attributeName,
      attributeNamespace: null,
      oldValue: null,
      nextSibling: null,
      previousSibling: null,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    };
  }

  it('1. rapid re-open (data-open="" + data-ending-style="", no data-closed) across Menu, DOM-child Submenu, Popover, Overview single/cards, and portal wrapper (both brand-new at opacity:0 and already-attached) receives Soft Glass and reports phase="starting", then transitions to phase="steady" when data-ending-style is removed', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    // 1a. Brand-new (never attached) Menu + DOM-child Submenu + Popover with data-open="" + data-ending-style="" + opacity:0
    const newMenu = document.createElement('div');
    newMenu.setAttribute('role', 'menu');
    newMenu.setAttribute('data-open', '');
    newMenu.setAttribute('data-ending-style', '');
    newMenu.style.opacity = '0';
    mockRect(newMenu, { top: 200, left: 100, width: 260, height: 200 });

    const newSubmenu = document.createElement('div');
    newSubmenu.setAttribute('role', 'menu');
    newSubmenu.setAttribute('data-open', '');
    newSubmenu.setAttribute('data-ending-style', '');
    newSubmenu.style.opacity = '0';
    mockRect(newSubmenu, { top: 220, left: 364, width: 180, height: 120 });
    newMenu.appendChild(newSubmenu);

    const newPopover = document.createElement('div');
    newPopover.setAttribute('data-popover-popup', '');
    newPopover.setAttribute('data-open', '');
    newPopover.setAttribute('data-ending-style', '');
    newPopover.style.opacity = '0';
    mockRect(newPopover, { top: 440, left: 100, width: 280, height: 160 });

    // 1b. Already-attached Menu + DOM-child Submenu rapidly re-opening mid-exit (data-open="" + data-ending-style="")
    const attachedMenu = document.createElement('div');
    attachedMenu.setAttribute('role', 'menu');
    attachedMenu.setAttribute('data-open', '');
    attachedMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    mockRect(attachedMenu, { top: 200, left: 600, width: 260, height: 200 });

    const reopenedSubmenu = document.createElement('div');
    reopenedSubmenu.setAttribute('role', 'menu');
    reopenedSubmenu.setAttribute('data-open', '');
    reopenedSubmenu.setAttribute('data-ending-style', '');
    reopenedSubmenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    reopenedSubmenu.setAttribute('data-apogee-popup-fade-host', 'self');
    reopenedSubmenu.style.opacity = '0';
    mockRect(reopenedSubmenu, { top: 220, left: 864, width: 180, height: 120 });
    attachedMenu.appendChild(reopenedSubmenu);

    // 1c. Portal wrapper carrying data-open="" + data-ending-style="" around menu
    const reopenWrap = document.createElement('div');
    reopenWrap.setAttribute('data-open', '');
    reopenWrap.setAttribute('data-ending-style', '');
    reopenWrap.style.opacity = '0';
    mockRect(reopenWrap, { top: 440, left: 600, width: 240, height: 160 });
    const wrappedPopover = document.createElement('div');
    wrappedPopover.setAttribute('data-popover-popup', '');
    wrappedPopover.setAttribute('data-open', '');
    mockRect(wrappedPopover, { top: 440, left: 600, width: 240, height: 160 });
    reopenWrap.appendChild(wrappedPopover);

    portal.append(newMenu, newPopover, attachedMenu, reopenWrap);

    // 1d. Brand-new Overview single + cards carrying data-open="" + data-ending-style="" + opacity:0
    const overviewSingle = document.createElement('div');
    overviewSingle.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewSingle.setAttribute('data-open', '');
    overviewSingle.setAttribute('data-ending-style', '');
    overviewSingle.style.opacity = '0';
    mockRect(overviewSingle, { top: 58, left: 1520, width: 320, height: 340 });
    const overviewSinglePanel = document.createElement('div');
    overviewSinglePanel.setAttribute('data-testid', 'overview-panel');
    overviewSinglePanel.setAttribute('data-layout', 'single');
    overviewSingle.appendChild(overviewSinglePanel);

    const overviewCardsHost = document.createElement('div');
    overviewCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    overviewCardsHost.setAttribute('data-open', '');
    overviewCardsHost.setAttribute('data-ending-style', '');
    overviewCardsHost.style.opacity = '0';
    mockRect(overviewCardsHost, { top: 440, left: 1520, width: 320, height: 320 });
    const overviewCardsPanel = document.createElement('div');
    overviewCardsPanel.setAttribute('data-testid', 'overview-panel');
    overviewCardsPanel.setAttribute('data-layout', 'cards');
    const overviewCard = document.createElement('div');
    overviewCard.setAttribute('data-testid', 'overview-panel-overview-card');
    mockRect(overviewCard, { top: 452, left: 1530, width: 300, height: 120 });
    overviewCardsPanel.appendChild(overviewCard);
    overviewCardsHost.appendChild(overviewCardsPanel);

    document.body.append(portal, overviewSingle, overviewCardsHost);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectSoftGlassTargets();
    const targetByEl = new Map(targets.map((t) => [t.element, t]));
    const fadeHosts = adapter.collectPopupFadeHosts();
    const fadeByEl = new Map(fadeHosts.map((d) => [d.element, d]));

    // Every rapid-reopen target MUST receive Soft Glass immediately (zero false closed exclusion, zero cards nesting!)
    expect(targetByEl.get(newMenu), 'newMenu re-open gets glass').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(newSubmenu), 'newSubmenu re-open gets glass').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(newPopover), 'newPopover re-open gets glass').toMatchObject({ role: 'popover', mountMode: 'leaf-plate' });
    expect(targetByEl.get(attachedMenu), 'attachedMenu stays glass').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(reopenedSubmenu), 'reopenedSubmenu stays glass').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(wrappedPopover), 'wrappedPopover re-open gets glass').toMatchObject({ role: 'popover', mountMode: 'leaf-plate' });
    expect(targetByEl.get(overviewSingle), 'overviewSingle re-open gets glass').toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });
    expect(targetByEl.has(overviewCardsHost), 'overviewCardsHost stays non-nested').toBe(false);
    expect(targetByEl.get(overviewCard), 'overviewCard re-open gets glass').toMatchObject({ role: 'overview', mountMode: 'leaf-plate' });

    // Every rapid-reopen fade host MUST report phase="starting" (NEVER "ending"!), while steady parentMenu stays "steady"
    expect(fadeByEl.get(newMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting' });
    expect(fadeByEl.get(newSubmenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting' });
    expect(fadeByEl.get(newPopover)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting' });
    expect(fadeByEl.get(attachedMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady' });
    expect(fadeByEl.get(reopenedSubmenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting' });
    expect(fadeByEl.get(reopenWrap)).toMatchObject({ timing: 'overlay', mode: 'ancestor', phase: 'starting' });
    expect(fadeByEl.get(overviewSingle)).toMatchObject({ timing: 'overview', mode: 'self', phase: 'starting' });
    expect(fadeByEl.get(overviewCardsHost)).toMatchObject({ timing: 'overview', mode: 'ancestor', phase: 'starting' });

    // Next frame: theme-optics stamps fade-host on portal animation wrapper, then Base UI removes data-ending-style while keeping data-open=""
    reopenWrap.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    const reopenEls: ReadonlyArray<[string, HTMLElement]> = [
      ['newMenu', newMenu],
      ['newSubmenu', newSubmenu],
      ['newPopover', newPopover],
      ['reopenedSubmenu', reopenedSubmenu],
      ['reopenWrap', reopenWrap],
      ['overviewSingle', overviewSingle],
      ['overviewCardsHost', overviewCardsHost],
    ];
    for (const [, el] of reopenEls) {
      el.removeAttribute('data-ending-style');
      el.style.opacity = '1';
    }
    const nextFadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    for (const [label, el] of reopenEls) {
      expect(nextFadeByEl.get(el)?.phase, `${label}: removing data-ending-style transitions to steady`).toBe('steady');
    }

    // Counter-case: data-open="" + data-ending-style="false" is NOT ending-style -> reports "steady", NOT "starting"
    newMenu.setAttribute('data-ending-style', 'false');
    const falseEndByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    expect(falseEndByEl.get(newMenu)?.phase).toBe('steady');
  });

  it('2. genuine closing popups (data-closed="" + data-ending-style="", no data-open) report phase="ending" when already attached and are strictly ignored when never attached (plus data-open="false" / conflicting data-closed counter-cases)', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    // --- A. Already-attached closing popups -> MUST remain in both collectors with phase="ending" ---
    const attachedClosingMenu = document.createElement('div');
    attachedClosingMenu.setAttribute('role', 'menu');
    attachedClosingMenu.setAttribute('data-closed', '');
    attachedClosingMenu.setAttribute('data-ending-style', '');
    attachedClosingMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedClosingMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    attachedClosingMenu.style.opacity = '0';
    mockRect(attachedClosingMenu, { top: 100, left: 100, width: 240, height: 180 });

    const attachedClosingPopover = document.createElement('div');
    attachedClosingPopover.setAttribute('data-popover-popup', '');
    attachedClosingPopover.setAttribute('data-closed', '');
    attachedClosingPopover.setAttribute('data-ending-style', '');
    attachedClosingPopover.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedClosingPopover.setAttribute('data-apogee-popup-fade-host', 'self');
    attachedClosingPopover.style.opacity = '0';
    mockRect(attachedClosingPopover, { top: 320, left: 100, width: 240, height: 160 });

    const attachedClosingOverview = document.createElement('div');
    attachedClosingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    attachedClosingOverview.setAttribute('data-closed', '');
    attachedClosingOverview.setAttribute('data-ending-style', '');
    attachedClosingOverview.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedClosingOverview.setAttribute('data-apogee-popup-fade-host', 'self');
    attachedClosingOverview.style.opacity = '0';
    mockRect(attachedClosingOverview, { top: 58, left: 1500, width: 320, height: 300 });
    const attachedClosingOverviewPanel = document.createElement('div');
    attachedClosingOverviewPanel.setAttribute('data-testid', 'overview-panel');
    attachedClosingOverviewPanel.setAttribute('data-layout', 'single');
    attachedClosingOverview.appendChild(attachedClosingOverviewPanel);

    const attachedClosingCardsHost = document.createElement('div');
    attachedClosingCardsHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    attachedClosingCardsHost.setAttribute('data-closed', '');
    attachedClosingCardsHost.setAttribute('data-ending-style', '');
    attachedClosingCardsHost.setAttribute('data-apogee-popup-fade-host', 'ancestor');
    attachedClosingCardsHost.style.opacity = '0';
    mockRect(attachedClosingCardsHost, { top: 400, left: 1500, width: 320, height: 260 });
    const attachedClosingCardsPanel = document.createElement('div');
    attachedClosingCardsPanel.setAttribute('data-testid', 'overview-panel');
    attachedClosingCardsPanel.setAttribute('data-layout', 'cards');
    const attachedClosingCard = document.createElement('div');
    attachedClosingCard.setAttribute('data-testid', 'overview-panel-overview-card');
    attachedClosingCard.setAttribute('data-apogee-glass-host', 'leaf-plate');
    mockRect(attachedClosingCard, { top: 412, left: 1510, width: 300, height: 120 });
    attachedClosingCardsPanel.appendChild(attachedClosingCard);
    attachedClosingCardsHost.appendChild(attachedClosingCardsPanel);

    // data-open="false" + data-closed="" + data-ending-style="" on attached menu -> genuine closing ("ending", NOT "starting"!)
    const attachedFalseOpenMenu = document.createElement('div');
    attachedFalseOpenMenu.setAttribute('role', 'menu');
    attachedFalseOpenMenu.setAttribute('data-open', 'false');
    attachedFalseOpenMenu.setAttribute('data-closed', '');
    attachedFalseOpenMenu.setAttribute('data-ending-style', '');
    attachedFalseOpenMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    attachedFalseOpenMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    mockRect(attachedFalseOpenMenu, { top: 520, left: 100, width: 220, height: 140 });

    // --- B. Never-attached closing popups (both opacity:1 and opacity:0) -> MUST be strictly ignored! ---
    const freshClosingMenu = document.createElement('div');
    freshClosingMenu.setAttribute('role', 'menu');
    freshClosingMenu.setAttribute('data-closed', '');
    freshClosingMenu.setAttribute('data-ending-style', '');
    mockRect(freshClosingMenu, { top: 100, left: 400, width: 240, height: 180 });

    const freshClosingPopover = document.createElement('div');
    freshClosingPopover.setAttribute('data-popover-popup', '');
    freshClosingPopover.setAttribute('data-closed', '');
    freshClosingPopover.setAttribute('data-ending-style', '');
    freshClosingPopover.style.opacity = '0';
    mockRect(freshClosingPopover, { top: 320, left: 400, width: 240, height: 160 });

    const freshClosingOverview = document.createElement('div');
    freshClosingOverview.setAttribute('data-testid', 'overview-panel-host-sibling');
    freshClosingOverview.setAttribute('data-closed', '');
    freshClosingOverview.setAttribute('data-ending-style', '');
    mockRect(freshClosingOverview, { top: 58, left: 1120, width: 320, height: 300 });
    const freshClosingOverviewPanel = document.createElement('div');
    freshClosingOverviewPanel.setAttribute('data-testid', 'overview-panel');
    freshClosingOverviewPanel.setAttribute('data-layout', 'single');
    freshClosingOverview.appendChild(freshClosingOverviewPanel);

    const freshFalseOpenMenu = document.createElement('div');
    freshFalseOpenMenu.setAttribute('role', 'menu');
    freshFalseOpenMenu.setAttribute('data-open', 'false');
    freshFalseOpenMenu.setAttribute('data-closed', '');
    freshFalseOpenMenu.setAttribute('data-ending-style', '');
    mockRect(freshFalseOpenMenu, { top: 520, left: 400, width: 220, height: 140 });

    // Conflicting data-open="" + data-closed="" + data-ending-style="" on never-attached menu -> data-closed disqualifies!
    const freshConflictMenu = document.createElement('div');
    freshConflictMenu.setAttribute('role', 'menu');
    freshConflictMenu.setAttribute('data-open', '');
    freshConflictMenu.setAttribute('data-closed', '');
    freshConflictMenu.setAttribute('data-ending-style', '');
    mockRect(freshConflictMenu, { top: 700, left: 400, width: 220, height: 140 });

    portal.append(
      attachedClosingMenu,
      attachedClosingPopover,
      attachedFalseOpenMenu,
      freshClosingMenu,
      freshClosingPopover,
      freshFalseOpenMenu,
      freshConflictMenu
    );
    document.body.append(portal, attachedClosingOverview, attachedClosingCardsHost, freshClosingOverview);

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));

    // Attached closing popups retained with phase="ending"
    expect(glassEls.has(attachedClosingMenu)).toBe(true);
    expect(glassEls.has(attachedClosingPopover)).toBe(true);
    expect(glassEls.has(attachedClosingOverview)).toBe(true);
    expect(glassEls.has(attachedClosingCard)).toBe(true);
    expect(glassEls.has(attachedFalseOpenMenu)).toBe(true);

    expect(fadeByEl.get(attachedClosingMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'ending' });
    expect(fadeByEl.get(attachedClosingPopover)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'ending' });
    expect(fadeByEl.get(attachedClosingOverview)).toMatchObject({ timing: 'overview', mode: 'self', phase: 'ending' });
    expect(fadeByEl.get(attachedClosingCardsHost)).toMatchObject({ timing: 'overview', mode: 'ancestor', phase: 'ending' });
    expect(fadeByEl.get(attachedFalseOpenMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'ending' });

    // Never-attached closing popups strictly ignored by BOTH collectors!
    for (const [label, el] of [
      ['freshClosingMenu', freshClosingMenu],
      ['freshClosingPopover', freshClosingPopover],
      ['freshClosingOverview', freshClosingOverview],
      ['freshFalseOpenMenu', freshFalseOpenMenu],
      ['freshConflictMenu', freshConflictMenu],
    ] as const) {
      expect(glassEls.has(el), `collectSoftGlassTargets must ignore ${label}`).toBe(false);
      expect(fadeByEl.has(el), `collectPopupFadeHosts must ignore ${label}`).toBe(false);
    }
  });

  it('3. detects data-instant (excluding data-instant="false") in collectPopupFadeHosts() and classifies data-instant mutations in hasPopupMutation() with 0 reflows', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const instantEmpty = document.createElement('div');
    instantEmpty.setAttribute('role', 'menu');
    instantEmpty.setAttribute('data-open', '');
    instantEmpty.setAttribute('data-instant', '');
    mockRect(instantEmpty, { top: 100, left: 100, width: 220, height: 140 });

    const instantClick = document.createElement('div');
    instantClick.setAttribute('data-popover-popup', '');
    instantClick.setAttribute('data-open', '');
    instantClick.setAttribute('data-ending-style', '');
    instantClick.setAttribute('data-instant', 'click');
    mockRect(instantClick, { top: 280, left: 100, width: 220, height: 140 });

    const instantFalse = document.createElement('div');
    instantFalse.setAttribute('role', 'menu');
    instantFalse.setAttribute('data-open', '');
    instantFalse.setAttribute('data-instant', 'false');
    mockRect(instantFalse, { top: 460, left: 100, width: 220, height: 140 });

    const tooltip = document.createElement('div');
    tooltip.setAttribute('role', 'tooltip');
    const unrelated = document.createElement('div');
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('data-apogee-owned', '1');
    ownedMenu.setAttribute('role', 'menu');

    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    const overviewPanel = document.createElement('div');
    overviewPanel.setAttribute('data-testid', 'overview-panel');
    overviewPanel.setAttribute('data-layout', 'single');
    overviewHost.appendChild(overviewPanel);
    mockRect(overviewHost, { top: 58, left: 1500, width: 320, height: 300 });

    const fadeWrapper = document.createElement('div');
    fadeWrapper.setAttribute('data-apogee-popup-fade-host', 'ancestor');

    portal.append(instantEmpty, instantClick, instantFalse, tooltip);
    document.body.append(portal, overviewHost, fadeWrapper, unrelated, ownedMenu);

    const adapter = new HostAdapter(document);
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    expect(fadeByEl.get(instantEmpty)?.instant).toBe(true);
    expect(fadeByEl.get(instantClick)).toMatchObject({ instant: true, phase: 'starting' });
    expect(fadeByEl.get(instantFalse)?.instant).toBe(false);

    // hasPopupMutation() zero-reflow check for data-instant mutations
    const gbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    const gcsSpy = vi.spyOn(window, 'getComputedStyle');

    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(instantEmpty, 'data-instant')])).toBe(true);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(instantClick, 'data-instant')])).toBe(true);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(overviewHost, 'data-instant')])).toBe(true);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(overviewPanel, 'data-instant')])).toBe(true);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(fadeWrapper, 'data-instant')])).toBe(true);

    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(unrelated, 'data-instant')])).toBe(false);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(tooltip, 'data-instant')])).toBe(false);
    expect(adapter.hasPopupMutation([makeSyntheticAttrRecord(ownedMenu, 'data-instant')])).toBe(false);

    expect(gbcrSpy).not.toHaveBeenCalled();
    expect(gcsSpy).not.toHaveBeenCalled();
  });
});

describe('Adversarial: Floating UI / Base UI <Positioner role="presentation"> Pre-Position Frame Handling (HostAdapter)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setViewportSize(1911, 1002);
    mockRect(document.body, { top: 0, left: 0, width: 1911, height: 1002 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function makeSyntheticAttrRecord(target: Node, attributeName: string): MutationRecord {
    return {
      type: 'attributes',
      target,
      attributeName,
      attributeNamespace: null,
      oldValue: null,
      nextSibling: null,
      previousSibling: null,
      addedNodes: [] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    };
  }

  function createPrePositionWrapper(options?: {
    role?: string | null;
    dataOpen?: string | null;
    dataClosed?: string | null;
    dataState?: string | null;
    opacity?: string | null;
    transform?: string;
  }): HTMLDivElement {
    const pos = document.createElement('div');
    const role = options && 'role' in options ? options.role : 'presentation';
    if (role !== null && role !== undefined) {
      pos.setAttribute('role', role);
    }
    const dataOpen = options && 'dataOpen' in options ? options.dataOpen : '';
    if (dataOpen !== null && dataOpen !== undefined) {
      pos.setAttribute('data-open', dataOpen);
    }
    if (options?.dataClosed !== undefined && options.dataClosed !== null) {
      pos.setAttribute('data-closed', options.dataClosed);
    }
    if (options?.dataState !== undefined && options.dataState !== null) {
      pos.setAttribute('data-state', options.dataState);
    }
    const opacity = options && 'opacity' in options ? options.opacity : '0';
    const transform = options?.transform ?? 'translate(0px, 0px)';
    const parts = [
      'position: fixed',
      'left: 0px',
      'top: 0px',
      ...(opacity !== null && opacity !== undefined ? [`opacity: ${opacity}`] : []),
      `transform: ${transform}`,
    ];
    pos.setAttribute('style', `${parts.join('; ')};`);
    return pos;
  }

  it('1a. accepts [role="menu"], DOM-child [role="menu"][data-nested], and [data-popover-popup] (with data-open="") inside pre-position <div role="presentation" data-open="" style="...opacity: 0..."> (NO starting/ending attrs), reports phase="starting" for inline opacity <= 0.005, and transitions to "steady" when opacity is removed or > 0.005', () => {
    const basePortal = document.createElement('div');
    basePortal.setAttribute('data-base-ui-portal', '');

    // Top-level [role="menu"] in Base UI pre-position frame (inline opacity: 0, no starting/ending attrs)
    const menuPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(menuPos, { top: 0, left: 0, width: 260, height: 220 });
    const topMenu = document.createElement('div');
    topMenu.setAttribute('role', 'menu');
    topMenu.setAttribute('data-open', '');
    topMenu.setAttribute('data-side', 'bottom');
    mockRect(topMenu, { top: 0, left: 0, width: 260, height: 220 });
    menuPos.appendChild(topMenu);

    // Steady parent [role="menu"] containing DOM-child [role="menu"][data-nested] inside its own pre-position wrapper
    const parentPos = createPrePositionWrapper({
      opacity: null,
      transform: 'translate(302px, 25px)',
    });
    mockRect(parentPos, { top: 25, left: 302, width: 280, height: 240 });
    const parentMenu = document.createElement('div');
    parentMenu.setAttribute('role', 'menu');
    parentMenu.setAttribute('data-open', '');
    mockRect(parentMenu, { top: 25, left: 302, width: 280, height: 240 });

    const nestedPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(nestedPos, { top: 0, left: 0, width: 180, height: 140 });
    const nestedSubmenu = document.createElement('div');
    nestedSubmenu.setAttribute('role', 'menu');
    nestedSubmenu.setAttribute('data-nested', '');
    nestedSubmenu.setAttribute('data-open', '');
    nestedSubmenu.setAttribute('data-side', 'right');
    mockRect(nestedSubmenu, { top: 0, left: 0, width: 180, height: 140 });
    nestedPos.appendChild(nestedSubmenu);
    parentMenu.appendChild(nestedPos);
    parentPos.appendChild(parentMenu);

    // [data-popover-popup] with data-open="" in Floating UI pre-position frame
    const floatingPortal = document.createElement('div');
    floatingPortal.setAttribute('data-floating-ui-portal', '');

    const popoverPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(popoverPos, { top: 0, left: 0, width: 240, height: 160 });
    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.setAttribute('data-open', '');
    popover.setAttribute('data-side', 'top');
    mockRect(popover, { top: 0, left: 0, width: 240, height: 160 });
    popoverPos.appendChild(popover);

    // Boundary check: exact threshold inline opacity = 0.005 -> MUST still be accepted with phase="starting"
    const boundaryPos = createPrePositionWrapper({ opacity: '0.005' });
    mockRect(boundaryPos, { top: 0, left: 0, width: 200, height: 120 });
    const boundaryMenu = document.createElement('div');
    boundaryMenu.setAttribute('role', 'menu');
    boundaryMenu.setAttribute('data-open', '');
    mockRect(boundaryMenu, { top: 0, left: 0, width: 200, height: 120 });
    boundaryPos.appendChild(boundaryMenu);

    // Above-threshold inline opacity = 0.006 -> accepted, MUST report phase="steady" (NOT "starting")
    const abovePos = createPrePositionWrapper({ opacity: '0.006', transform: 'translate(120px, 80px)' });
    mockRect(abovePos, { top: 80, left: 120, width: 200, height: 120 });
    const aboveMenu = document.createElement('div');
    aboveMenu.setAttribute('role', 'menu');
    aboveMenu.setAttribute('data-open', '');
    mockRect(aboveMenu, { top: 80, left: 120, width: 200, height: 120 });
    abovePos.appendChild(aboveMenu);

    basePortal.append(menuPos, parentPos, boundaryPos, abovePos);
    floatingPortal.append(popoverPos);
    document.body.append(basePortal, floatingPortal);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectSoftGlassTargets();
    const targetByEl = new Map(targets.map((t) => [t.element, t]));
    const fadeHosts = adapter.collectPopupFadeHosts();
    const fadeByEl = new Map(fadeHosts.map((d) => [d.element, d]));

    // Soft Glass targets accepted on inner popups (NEVER on the role="presentation" positioner!)
    expect(targetByEl.get(topMenu), 'topMenu accepted').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(parentMenu), 'parentMenu accepted').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(nestedSubmenu), 'nestedSubmenu accepted').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(popover), 'popover accepted').toMatchObject({ role: 'popover', mountMode: 'leaf-plate' });
    expect(targetByEl.get(boundaryMenu), 'opacity=0.005 boundaryMenu accepted').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });
    expect(targetByEl.get(aboveMenu), 'opacity=0.006 aboveMenu accepted').toMatchObject({ role: 'menu', mountMode: 'leaf-plate' });

    for (const [label, pos] of [
      ['menuPos', menuPos],
      ['nestedPos', nestedPos],
      ['popoverPos', popoverPos],
      ['boundaryPos', boundaryPos],
    ] as const) {
      expect(targetByEl.has(pos), `${label} positioner must NOT become glass target`).toBe(false);
      expect(fadeByEl.has(pos), `${label} positioner must NOT become fade host`).toBe(false);
    }

    // Popup fade hosts report phase="starting" while inline opacity <= 0.005, and "steady" above 0.005
    expect(fadeByEl.get(topMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting', instant: false });
    expect(fadeByEl.get(parentMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady', instant: false });
    expect(fadeByEl.get(nestedSubmenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting', instant: false });
    expect(fadeByEl.get(popover)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting', instant: false });
    expect(fadeByEl.get(boundaryMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'starting', instant: false });
    expect(fadeByEl.get(aboveMenu)).toMatchObject({ timing: 'overlay', mode: 'self', phase: 'steady', instant: false });

    // Frame 1: positioners remove opacity: 0 and apply final translate(...) -> all transition to phase="steady"
    menuPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(302px, 25px);');
    nestedPos.style.removeProperty('opacity');
    nestedPos.style.transform = 'translate(586px, 45px)';
    popoverPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(420px, 180px);');
    boundaryPos.style.opacity = '1';

    const nextFadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    expect(nextFadeByEl.get(topMenu)?.phase).toBe('steady');
    expect(nextFadeByEl.get(nestedSubmenu)?.phase).toBe('steady');
    expect(nextFadeByEl.get(popover)?.phase).toBe('steady');
    expect(nextFadeByEl.get(boundaryMenu)?.phase).toBe('steady');
  });

  it('1b. accepts inner [role="menu"], DOM-child [role="menu"][data-nested], and [data-popover-popup] WITHOUT data-open on the inner popup when only the <div role="presentation" data-open="" style="...opacity: 0..."> positioner carries data-open=""', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const menuPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(menuPos, { top: 0, left: 0, width: 240, height: 180 });
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    mockRect(menu, { top: 0, left: 0, width: 240, height: 180 });
    menuPos.appendChild(menu);

    const nestedPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(nestedPos, { top: 0, left: 0, width: 180, height: 120 });
    const nested = document.createElement('div');
    nested.setAttribute('role', 'menu');
    nested.setAttribute('data-nested', '');
    mockRect(nested, { top: 0, left: 0, width: 180, height: 120 });
    nestedPos.appendChild(nested);
    menu.appendChild(nestedPos);

    const popoverPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(popoverPos, { top: 0, left: 0, width: 240, height: 160 });
    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    mockRect(popover, { top: 0, left: 0, width: 240, height: 160 });
    popoverPos.appendChild(popover);

    portal.append(menuPos, popoverPos);
    document.body.appendChild(portal);

    const adapter = new HostAdapter(document);
    const targetByEl = new Map(adapter.collectSoftGlassTargets().map((t) => [t.element, t]));
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));

    const missing: string[] = [];
    for (const [label, el, role] of [
      ['menu', menu, 'menu'],
      ['nested', nested, 'menu'],
      ['popover', popover, 'popover'],
    ] as const) {
      const target = targetByEl.get(el);
      if (!target || target.role !== role || target.mountMode !== 'leaf-plate') {
        missing.push(`collectSoftGlassTargets(${label})=${JSON.stringify(target ?? null)}`);
      }
      const fade = fadeByEl.get(el);
      if (!fade || fade.phase !== 'starting') {
        missing.push(`collectPopupFadeHosts(${label})=${JSON.stringify(fade ?? null)}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('2. hasPopupMutation() classifies style mutations on <div role="presentation"> positioners wrapping menus/submenus/popovers as popup mutations with 0 reflows, while rejecting non-popup/owned presentation divs', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const menuPos = createPrePositionWrapper({ opacity: '0' });
    const topMenu = document.createElement('div');
    topMenu.setAttribute('role', 'menu');
    topMenu.setAttribute('data-open', '');
    menuPos.appendChild(topMenu);

    const nestedPos = createPrePositionWrapper({ opacity: '0' });
    const nestedSubmenu = document.createElement('div');
    nestedSubmenu.setAttribute('role', 'menu');
    nestedSubmenu.setAttribute('data-nested', '');
    nestedSubmenu.setAttribute('data-open', '');
    nestedPos.appendChild(nestedSubmenu);
    topMenu.appendChild(nestedPos);

    const popoverPos = createPrePositionWrapper({ opacity: null, transform: 'translate(302px, 25px)' });
    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.setAttribute('data-open', '');
    popoverPos.appendChild(popover);

    // Already-tracked (stamped) starting popup inside pre-position wrapper after removing opacity: 0
    const trackedPos = createPrePositionWrapper({ opacity: null, transform: 'translate(302px, 25px)' });
    const trackedMenu = document.createElement('div');
    trackedMenu.setAttribute('role', 'menu');
    trackedMenu.setAttribute('data-open', '');
    trackedMenu.setAttribute('data-apogee-glass-host', 'leaf-plate');
    trackedMenu.setAttribute('data-apogee-popup-fade-host', 'self');
    trackedMenu.setAttribute('data-apogee-popup-phase', 'starting');
    trackedPos.appendChild(trackedMenu);

    // Negative controls: presentation wrapper with NO popup child, tooltip-only presentation wrapper, plain div, owned wrapper
    const emptyPres = createPrePositionWrapper({ opacity: '0' });
    const plainSpan = document.createElement('span');
    emptyPres.appendChild(plainSpan);

    const tooltipPres = createPrePositionWrapper({ opacity: '0' });
    const tooltip = document.createElement('div');
    tooltip.setAttribute('role', 'tooltip');
    tooltipPres.appendChild(tooltip);

    const unrelatedDiv = document.createElement('div');
    unrelatedDiv.style.transform = 'translate(10px, 20px)';

    const ownedPres = createPrePositionWrapper({ opacity: '0' });
    ownedPres.setAttribute('data-apogee-owned', '1');
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('role', 'menu');
    ownedPres.appendChild(ownedMenu);

    portal.append(menuPos, popoverPos, trackedPos, emptyPres, tooltipPres);
    document.body.append(portal, unrelatedDiv, ownedPres);

    const adapter = new HostAdapter(document);
    const gbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    const gcsSpy = vi.spyOn(window, 'getComputedStyle');

    const results: string[] = [];
    const check = (label: string, target: HTMLElement, expected: boolean) => {
      const actual = adapter.hasPopupMutation([makeSyntheticAttrRecord(target, 'style')]);
      if (actual !== expected) {
        results.push(`${label}: expected ${expected}, got ${actual}`);
      }
    };

    // Positive: style mutations on pre-position AND newly-positioned role="presentation" wrappers
    check('menuPos(opacity:0, unstamped)', menuPos, true);
    check('nestedPos(opacity:0, unstamped)', nestedPos, true);
    check('popoverPos(positioned, unstamped)', popoverPos, true);
    check('trackedPos(positioned, stamped starting)', trackedPos, true);

    // After removing opacity: 0 and setting final coordinates on menuPos
    menuPos.setAttribute('style', 'position: fixed; left: 0px; top: 0px; transform: translate(302px, 25px);');
    check('menuPos(opacity removed, unstamped)', menuPos, true);

    // Negative: non-popup / tooltip-only / unrelated / owned style mutations MUST return false
    check('emptyPres', emptyPres, false);
    check('tooltipPres', tooltipPres, false);
    check('unrelatedDiv', unrelatedDiv, false);
    check('ownedPres', ownedPres, false);

    // Zero-reflow guarantee
    expect(gbcrSpy).not.toHaveBeenCalled();
    expect(gcsSpy).not.toHaveBeenCalled();
    expect(results).toEqual([]);
  });

  it('3a. adversarial counter-cases: strictly rejects closed/un-open <div role="presentation" style="opacity: 0"> (missing data-open, data-open="false", data-closed="", data-state="closed") in BOTH collectors', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const rejectedPopups: Array<{ label: string; el: HTMLElement }> = [];

    const addRejectedCase = (
      label: string,
      wrapperOpts: Parameters<typeof createPrePositionWrapper>[0],
      kind: 'menu' | 'nested-menu' | 'popover',
      innerHasDataOpen = false
    ) => {
      const wrap = createPrePositionWrapper(wrapperOpts);
      mockRect(wrap, { top: 0, left: 0, width: 240, height: 160 });

      const popup = document.createElement('div');
      if (kind === 'popover') {
        popup.setAttribute('data-popover-popup', '');
      } else {
        popup.setAttribute('role', 'menu');
        if (kind === 'nested-menu') {
          popup.setAttribute('data-nested', '');
        }
      }
      if (innerHasDataOpen) {
        popup.setAttribute('data-open', '');
      }
      mockRect(popup, { top: 0, left: 0, width: 240, height: 160 });
      wrap.appendChild(popup);
      portal.appendChild(wrap);
      rejectedPopups.push({ label, el: popup });
    };

    // Counter-case A: <div role="presentation" style="opacity: 0"> missing data-open
    addRejectedCase('presentation-missing-data-open:menu', { role: 'presentation', dataOpen: null, opacity: '0' }, 'menu', false);
    addRejectedCase('presentation-missing-data-open:menu-inner-open', { role: 'presentation', dataOpen: null, opacity: '0' }, 'menu', true);
    addRejectedCase('presentation-missing-data-open:popover', { role: 'presentation', dataOpen: null, opacity: '0' }, 'popover', false);

    // Counter-case B: <div role="presentation" data-open="false" style="opacity: 0">
    addRejectedCase('presentation-data-open-false:menu', { role: 'presentation', dataOpen: 'false', opacity: '0' }, 'menu', false);
    addRejectedCase('presentation-data-open-false:nested', { role: 'presentation', dataOpen: 'false', opacity: '0' }, 'nested-menu', true);
    addRejectedCase('presentation-data-open-false:popover', { role: 'presentation', dataOpen: 'false', opacity: '0' }, 'popover', true);

    // Counter-case C: <div role="presentation" data-closed="" style="opacity: 0"> (with and without conflicting data-open)
    addRejectedCase('presentation-data-closed:menu', { role: 'presentation', dataOpen: null, dataClosed: '', opacity: '0' }, 'menu', false);
    addRejectedCase('presentation-open-and-closed:menu', { role: 'presentation', dataOpen: '', dataClosed: '', opacity: '0' }, 'menu', true);
    addRejectedCase('presentation-open-and-closed:popover', { role: 'presentation', dataOpen: '', dataClosed: '', opacity: '0' }, 'popover', true);

    // Counter-case D: <div role="presentation" data-open="" data-state="closed" style="opacity: 0">
    addRejectedCase('presentation-data-state-closed:menu', { role: 'presentation', dataOpen: '', dataState: 'closed', opacity: '0' }, 'menu', true);
    addRejectedCase('presentation-data-state-closed:popover', { role: 'presentation', dataOpen: '', dataState: 'closed', opacity: '0' }, 'popover', false);

    // Counter-case E: Pre-position wrapper where inner popup itself is closed (data-closed="" or data-state="closed")
    const innerClosedPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(innerClosedPos, { top: 0, left: 0, width: 220, height: 140 });
    const innerClosedMenu = document.createElement('div');
    innerClosedMenu.setAttribute('role', 'menu');
    innerClosedMenu.setAttribute('data-closed', '');
    mockRect(innerClosedMenu, { top: 0, left: 0, width: 220, height: 140 });
    innerClosedPos.appendChild(innerClosedMenu);
    portal.appendChild(innerClosedPos);
    rejectedPopups.push({ label: 'inner-popup-data-closed', el: innerClosedMenu });

    document.body.appendChild(portal);

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));

    const failures: string[] = [];
    for (const { label, el } of rejectedPopups) {
      if (glassEls.has(el)) failures.push(`collectSoftGlassTargets falsely accepted ${label}`);
      if (fadeByEl.has(el)) failures.push(`collectPopupFadeHosts falsely accepted ${label}`);
    }
    expect(failures).toEqual([]);
  });

  it('3b. adversarial counter-cases: strictly rejects non-presentation plain <div style="opacity: 0"> & owned wrappers, and detects data-instant="" inside pre-position wrappers', () => {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');

    const rejectedPopups: Array<{ label: string; el: HTMLElement }> = [];
    const addRejectedCase = (
      label: string,
      wrapperOpts: Parameters<typeof createPrePositionWrapper>[0],
      kind: 'menu' | 'nested-menu' | 'popover',
      innerHasDataOpen = false
    ) => {
      const wrap = createPrePositionWrapper(wrapperOpts);
      mockRect(wrap, { top: 0, left: 0, width: 240, height: 160 });
      const popup = document.createElement('div');
      if (kind === 'popover') {
        popup.setAttribute('data-popover-popup', '');
      } else {
        popup.setAttribute('role', 'menu');
        if (kind === 'nested-menu') popup.setAttribute('data-nested', '');
      }
      if (innerHasDataOpen) popup.setAttribute('data-open', '');
      mockRect(popup, { top: 0, left: 0, width: 240, height: 160 });
      wrap.appendChild(popup);
      portal.appendChild(wrap);
      rejectedPopups.push({ label, el: popup });
    };

    // Non-presentation plain <div style="opacity: 0"> (with and without data-open, plus wrong role="group")
    addRejectedCase('plain-div-no-role:menu', { role: null, dataOpen: null, opacity: '0' }, 'menu', false);
    addRejectedCase('plain-div-no-role-with-open:menu', { role: null, dataOpen: '', opacity: '0' }, 'menu', true);
    addRejectedCase('plain-div-no-role-with-open:popover', { role: null, dataOpen: '', opacity: '0' }, 'popover', true);
    addRejectedCase('wrong-role-group-with-open:nested', { role: 'group', dataOpen: '', opacity: '0' }, 'nested-menu', true);

    // Owned presentation wrapper
    const ownedPos = createPrePositionWrapper({ opacity: '0' });
    ownedPos.setAttribute('data-apogee-owned', '1');
    mockRect(ownedPos, { top: 0, left: 0, width: 220, height: 140 });
    const ownedMenu = document.createElement('div');
    ownedMenu.setAttribute('role', 'menu');
    ownedMenu.setAttribute('data-open', '');
    mockRect(ownedMenu, { top: 0, left: 0, width: 220, height: 140 });
    ownedPos.appendChild(ownedMenu);
    portal.appendChild(ownedPos);
    rejectedPopups.push({ label: 'owned-presentation-wrapper', el: ownedMenu });

    // Instant popup inside valid pre-position wrapper -> glass accepted, instant: true detected
    const instantPos = createPrePositionWrapper({ opacity: '0' });
    mockRect(instantPos, { top: 0, left: 0, width: 220, height: 140 });
    const instantMenu = document.createElement('div');
    instantMenu.setAttribute('role', 'menu');
    instantMenu.setAttribute('data-open', '');
    instantMenu.setAttribute('data-instant', '');
    mockRect(instantMenu, { top: 0, left: 0, width: 220, height: 140 });
    instantPos.appendChild(instantMenu);
    portal.appendChild(instantPos);

    document.body.appendChild(portal);

    const adapter = new HostAdapter(document);
    const glassEls = new Set(adapter.collectSoftGlassTargets().map((t) => t.element));
    const fadeByEl = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));

    const failures: string[] = [];
    for (const { label, el } of rejectedPopups) {
      if (glassEls.has(el)) failures.push(`collectSoftGlassTargets falsely accepted ${label}`);
      if (fadeByEl.has(el)) failures.push(`collectPopupFadeHosts falsely accepted ${label}`);
    }
    expect(failures).toEqual([]);

    expect(glassEls.has(instantMenu), 'instantMenu inside pre-positioner still receives glass').toBe(true);
    expect(fadeByEl.get(instantMenu)?.instant, 'instantMenu reports instant=true').toBe(true);
  });
});

describe('Adversarial: Multi-Instance HostAdapter, Stage Scrims, Region B & Zero-Reflow Immediate Fast Targets', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    setViewportSize(1911, 1002);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function makeChildListRecord(target: Node, addedNodes: Node[], removedNodes: Node[] = []): MutationRecord {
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
    } as MutationRecord;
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
    } as MutationRecord;
  }

  it('1. getAllSlots() returns deduplicated multi-instance host slots and strictly excludes Apogee-owned elements and descendants', () => {
    // auxiliaryBar: 3 sidecar-iframe-slot + .part.auxiliarybar + overlap element matching BOTH selectors
    const slot1 = document.createElement('div');
    slot1.setAttribute('data-testid', 'sidecar-iframe-slot');
    const slot2 = document.createElement('div');
    slot2.setAttribute('data-testid', 'sidecar-iframe-slot');
    const slot3 = document.createElement('div');
    slot3.setAttribute('data-testid', 'sidecar-iframe-slot');
    slot3.className = 'part auxiliarybar'; // matches BOTH sidecar-iframe-slot and .part.auxiliarybar
    const auxClassic = document.createElement('div');
    auxClassic.className = 'part auxiliarybar';

    // composer: main + subagent + overlap matching .surface-composer-card AND agent-input-box
    const compMain = document.createElement('div');
    compMain.className = 'surface-composer-card';
    const compSub = document.createElement('div');
    compSub.className = 'surface-composer-card';
    compSub.setAttribute('data-testid', 'agent-input-box');
    const compAlt = document.createElement('div');
    compAlt.setAttribute('data-testid', 'chat-composer');

    // conversationViewport: 2 conversation-view + 2 autoscroll-viewport
    const conv1 = document.createElement('div');
    conv1.setAttribute('data-testid', 'conversation-view');
    const scroll1 = document.createElement('div');
    scroll1.setAttribute('data-testid', 'autoscroll-viewport');
    conv1.appendChild(scroll1);
    const conv2 = document.createElement('div');
    conv2.setAttribute('data-testid', 'conversation-view');
    const scroll2 = document.createElement('div');
    scroll2.setAttribute('data-testid', 'autoscroll-viewport');
    conv2.appendChild(scroll2);

    // titleBar: 2 headers where [data-main-content-header="true"] matches TWO selector entries -> must deduplicate
    const title1 = document.createElement('div');
    title1.setAttribute('data-main-content-header', 'true');
    const title2 = document.createElement('header');
    title2.setAttribute('role', 'banner');
    title2.setAttribute('data-testid', 'title-menu-bar');

    // Owned traps (direct + descendants inside owned containers)
    const ownedDirect = document.createElement('div');
    ownedDirect.setAttribute('data-apogee-owned', '1');
    ownedDirect.setAttribute('data-testid', 'sidecar-iframe-slot');

    const ownedShell = document.createElement('div');
    ownedShell.setAttribute('data-apogee-owned', '1');
    const ownedDescSlot = document.createElement('div');
    ownedDescSlot.setAttribute('data-testid', 'sidecar-iframe-slot');
    const ownedDescComp = document.createElement('div');
    ownedDescComp.className = 'surface-composer-card';
    const ownedDescConv = document.createElement('div');
    ownedDescConv.setAttribute('data-testid', 'conversation-view');
    const ownedDescTitle = document.createElement('div');
    ownedDescTitle.setAttribute('data-main-content-header', 'true');
    ownedShell.append(ownedDescSlot, ownedDescComp, ownedDescConv, ownedDescTitle);

    const consoleHost = document.createElement('div');
    consoleHost.id = 'apogee-console-host';
    const consoleFakeComp = document.createElement('div');
    consoleFakeComp.className = 'surface-composer-card';
    consoleHost.appendChild(consoleFakeComp);

    document.body.append(
      ownedDirect,
      ownedShell,
      consoleHost,
      slot1,
      slot2,
      slot3,
      auxClassic,
      compMain,
      compSub,
      compAlt,
      conv1,
      conv2,
      title1,
      title2
    );

    const adapter = new HostAdapter(document);

    const auxSlots = adapter.getAllSlots('auxiliaryBar');
    expect(auxSlots).toHaveLength(4);
    expect(new Set(auxSlots)).toEqual(new Set([slot1, slot2, slot3, auxClassic]));
    expect(auxSlots).not.toContain(ownedDirect);
    expect(auxSlots).not.toContain(ownedDescSlot);

    const composerSlots = adapter.getAllSlots('composer');
    expect(composerSlots).toHaveLength(3);
    expect(new Set(composerSlots)).toEqual(new Set([compMain, compSub, compAlt]));
    expect(composerSlots).not.toContain(ownedDescComp);
    expect(composerSlots).not.toContain(consoleFakeComp);

    const viewports = adapter.getAllSlots('conversationViewport');
    expect(viewports).toHaveLength(4);
    expect(new Set(viewports)).toEqual(new Set([conv1, scroll1, conv2, scroll2]));
    expect(viewports).not.toContain(ownedDescConv);

    const titleBars = adapter.getAllSlots('titleBar');
    expect(titleBars).toHaveLength(2);
    expect(new Set(titleBars)).toEqual(new Set([title1, title2]));
    expect(titleBars).not.toContain(ownedDescTitle);
  });

  it('2. collectComposerParts() discovers ALL visible non-owned composers (main + subagent + floating pill), isolates subtrees with zero cross-leakage, and excludes hidden/owned composers', () => {
    const adapter = new HostAdapter(document);

    // Empty DOM baseline
    expect(adapter.collectComposerParts()).toEqual([]);
    expect(adapter.getComposerParts()).toEqual({
      outer: null,
      card: null,
      deviceProjectWrapper: null,
      deviceProjectBar: null,
      deviceProjectBarVisible: false,
      snowOverlay: null,
      frostOverlay: null,
      isFloatingPill: false,
    });

    // Stray document-level overlays OUTSIDE any composer -> MUST NEVER leak into any composer!
    const straySnow = document.createElement('div');
    straySnow.setAttribute('data-testid', 'holiday-snow-overlay');
    const strayFrost = document.createElement('div');
    strayFrost.setAttribute('data-testid', 'holiday-frost-overlay');
    const strayBar = document.createElement('div');
    strayBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
    mockRect(strayBar, { top: 10, left: 10, width: 200, height: 30 });

    // Composer 1: Main conversation composer (with owned decoy overlays BEFORE real overlays!)
    const mainOuter = document.createElement('div');
    mainOuter.className = 'surface-composer';
    const ownedDecoy = document.createElement('div');
    ownedDecoy.setAttribute('data-apogee-owned', '1');
    const fakeSnow = document.createElement('div');
    fakeSnow.setAttribute('data-testid', 'holiday-snow-overlay');
    const fakeBar = document.createElement('div');
    fakeBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
    ownedDecoy.append(fakeSnow, fakeBar);

    const mainSnow = document.createElement('div');
    mainSnow.setAttribute('data-testid', 'holiday-snow-overlay');
    const mainWrapper = document.createElement('div');
    mainWrapper.style.gridTemplateRows = '1fr';
    const mainWrapperInner = document.createElement('div');
    const mainBar = document.createElement('div');
    mainBar.setAttribute('data-testid', 'input-box-bottom-toolbar');
    mockRect(mainWrapper, { top: 760, left: 400, width: 240, height: 32 });
    mockRect(mainBar, { top: 760, left: 400, width: 240, height: 32 });
    mainWrapperInner.appendChild(mainBar);
    mainWrapper.appendChild(mainWrapperInner);

    const mainCard = document.createElement('div');
    mainCard.className = 'surface-composer-card';
    mainCard.style.borderRadius = '20px';
    mockRect(mainCard, { top: 800, left: 400, width: 700, height: 84 });
    const ownedFakeFrost = document.createElement('div');
    ownedFakeFrost.setAttribute('data-apogee-owned', '1');
    ownedFakeFrost.setAttribute('data-testid', 'holiday-frost-overlay');
    const mainFrost = document.createElement('div');
    mainFrost.setAttribute('data-testid', 'holiday-frost-overlay');
    mainCard.append(ownedFakeFrost, mainFrost);
    mainOuter.append(ownedDecoy, mainSnow, mainWrapper, mainCard);

    // Composer 2: Right side-panel subagent composer (own snow + frost, NO deviceProjectBar)
    const subOuter = document.createElement('div');
    subOuter.className = 'surface-composer';
    const subSnow = document.createElement('div');
    subSnow.setAttribute('data-testid', 'holiday-snow-overlay');
    const subCard = document.createElement('div');
    subCard.className = 'surface-composer-card';
    subCard.style.borderRadius = '16px';
    mockRect(subCard, { top: 820, left: 1200, width: 420, height: 72 });
    const subFrost = document.createElement('div');
    subFrost.setAttribute('data-testid', 'holiday-frost-overlay');
    subCard.appendChild(subFrost);
    subOuter.append(subSnow, subCard);

    // Composer 3: Maximized-pane collapsed floating pill (.agy-floating-composer-pill)
    const pillOuter = document.createElement('div');
    pillOuter.className = 'surface-composer agy-floating-composer-pill';
    const pillCard = document.createElement('div');
    pillCard.className = 'surface-composer-card';
    pillCard.style.borderRadius = '24px';
    mockRect(pillCard, { top: 920, left: 720, width: 240, height: 48 });
    pillOuter.appendChild(pillCard);

    // Composer 4: Collapsed floating pill identified by data-mode="collapsed"
    const collapsedOuter = document.createElement('div');
    collapsedOuter.className = 'surface-composer';
    collapsedOuter.setAttribute('data-mode', 'collapsed');
    const collapsedCard = document.createElement('div');
    collapsedCard.className = 'surface-composer-card';
    mockRect(collapsedCard, { top: 920, left: 1000, width: 220, height: 44 });
    collapsedOuter.appendChild(collapsedCard);

    // Hidden & owned composers that MUST be excluded
    const displayNoneOuter = document.createElement('div');
    displayNoneOuter.className = 'surface-composer';
    displayNoneOuter.style.display = 'none';
    const displayNoneCard = document.createElement('div');
    displayNoneCard.className = 'surface-composer-card';
    displayNoneOuter.appendChild(displayNoneCard);

    const visHiddenWrap = document.createElement('div');
    visHiddenWrap.style.visibility = 'hidden';
    const visHiddenOuter = document.createElement('div');
    visHiddenOuter.className = 'surface-composer';
    const visHiddenCard = document.createElement('div');
    visHiddenCard.className = 'surface-composer-card';
    visHiddenOuter.appendChild(visHiddenCard);
    visHiddenWrap.appendChild(visHiddenOuter);

    const hiddenAttrOuter = document.createElement('div');
    hiddenAttrOuter.className = 'surface-composer';
    hiddenAttrOuter.hidden = true;
    const hiddenAttrCard = document.createElement('div');
    hiddenAttrCard.className = 'surface-composer-card';
    hiddenAttrOuter.appendChild(hiddenAttrCard);

    const hiddenCardDirect = document.createElement('div');
    hiddenCardDirect.className = 'surface-composer-card';
    hiddenCardDirect.style.display = 'none';

    const ownedComposerWrap = document.createElement('div');
    ownedComposerWrap.setAttribute('data-apogee-owned', '1');
    const ownedOuter = document.createElement('div');
    ownedOuter.className = 'surface-composer';
    const ownedCard = document.createElement('div');
    ownedCard.className = 'surface-composer-card';
    ownedOuter.appendChild(ownedCard);
    ownedComposerWrap.appendChild(ownedOuter);

    document.body.append(
      straySnow,
      strayFrost,
      strayBar,
      displayNoneOuter,
      visHiddenWrap,
      hiddenAttrOuter,
      hiddenCardDirect,
      ownedComposerWrap,
      mainOuter,
      subOuter,
      pillOuter,
      collapsedOuter
    );

    const allParts = adapter.collectComposerParts();
    expect(allParts).toHaveLength(4);
    expect(allParts.map((p) => p.card)).toEqual([mainCard, subCard, pillCard, collapsedCard]);

    // Strict per-composer subtree scoping (zero cross-composer leakage!)
    expect(allParts[0]).toEqual({
      outer: mainOuter,
      card: mainCard,
      deviceProjectWrapper: mainWrapper,
      deviceProjectBar: mainBar,
      deviceProjectBarVisible: true,
      snowOverlay: mainSnow,
      frostOverlay: mainFrost,
      isFloatingPill: false,
    });
    expect(allParts[1]).toEqual({
      outer: subOuter,
      card: subCard,
      deviceProjectWrapper: null,
      deviceProjectBar: null,
      deviceProjectBarVisible: false,
      snowOverlay: subSnow,
      frostOverlay: subFrost,
      isFloatingPill: false,
    });
    expect(allParts[2]).toEqual({
      outer: pillOuter,
      card: pillCard,
      deviceProjectWrapper: null,
      deviceProjectBar: null,
      deviceProjectBarVisible: false,
      snowOverlay: null,
      frostOverlay: null,
      isFloatingPill: true,
    });
    expect(allParts[3]).toMatchObject({
      outer: collapsedOuter,
      card: collapsedCard,
      isFloatingPill: true,
    });

    // getComposerParts() compatibility shim returns the first visible composer
    expect(adapter.getComposerParts()).toEqual(allParts[0]);

    // collectSoftGlassTargets() reflects disableSmoothHeight strictly on floating pills
    const glassByEl = new Map(adapter.collectSoftGlassTargets().map((d) => [d.element, d]));
    expect(glassByEl.get(mainCard)).toMatchObject({ role: 'composer', mountMode: 'leaf-plate', disableSmoothHeight: false });
    expect(glassByEl.get(subCard)).toMatchObject({ role: 'composer', mountMode: 'leaf-plate', disableSmoothHeight: false });
    expect(glassByEl.get(pillCard)).toMatchObject({ role: 'composer', mountMode: 'leaf-plate', disableSmoothHeight: true });
    expect(glassByEl.get(collapsedCard)).toMatchObject({ role: 'composer', mountMode: 'leaf-plate', disableSmoothHeight: true });
    expect(glassByEl.has(displayNoneCard)).toBe(false);
    expect(glassByEl.has(visHiddenCard)).toBe(false);
    expect(glassByEl.has(hiddenAttrCard)).toBe(false);
    expect(glassByEl.has(ownedCard)).toBe(false);
  });

  it('3. collectStageScrimOverlays() clears scrims across mainBody, sidePanelBody, tilingPane, and ALL conversationViewports while protecting ALL composers and modals', () => {
    const makeScrim = (width: number, height = 40): HTMLDivElement => {
      const s = document.createElement('div');
      s.style.pointerEvents = 'none';
      s.style.position = 'absolute';
      s.style.backgroundImage = 'linear-gradient(transparent, #090a0d)';
      mockRect(s, { top: 800, left: 0, width, height });
      return s;
    };

    // 1. Main body + conversation-view #1 + main composer (composer #1)
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    mockRect(mainBody, { top: 46, left: 300, width: 800, height: 900 });

    const conv1 = document.createElement('div');
    conv1.setAttribute('data-testid', 'conversation-view');
    mockRect(conv1, { top: 46, left: 300, width: 800, height: 780 });
    const mainBodyScrim = makeScrim(780, 44);
    const conv1Scrim = makeScrim(760, 36);
    conv1.appendChild(conv1Scrim);

    const mainComposer = document.createElement('div');
    mainComposer.className = 'surface-composer';
    const scrimInsideMainComposer = makeScrim(700, 30);
    mainComposer.appendChild(scrimInsideMainComposer);
    mainBody.append(mainBodyScrim, conv1, mainComposer);

    // 2. Side panel body + conversation-view #2 + subagent composer (composer #2)
    const sideBody = document.createElement('div');
    sideBody.setAttribute('data-side-panel-body', 'true');
    mockRect(sideBody, { top: 46, left: 1100, width: 500, height: 900 });
    const sideScrim = makeScrim(480, 32);

    const conv2 = document.createElement('div');
    conv2.setAttribute('data-testid', 'conversation-view');
    mockRect(conv2, { top: 46, left: 1100, width: 500, height: 780 });
    const conv2Scrim = makeScrim(460, 28);
    conv2.appendChild(conv2Scrim);

    const subComposer = document.createElement('div');
    subComposer.className = 'surface-composer';
    const scrimInsideSubComposer = makeScrim(420, 24);
    subComposer.appendChild(scrimInsideSubComposer);
    sideBody.append(sideScrim, conv2, subComposer);

    // 3. Tiling pane + sticky scrim
    const tilingPane = document.createElement('div');
    tilingPane.setAttribute('data-tiling-pane', '');
    mockRect(tilingPane, { top: 46, left: 1600, width: 300, height: 900 });
    const tilingScrim = makeScrim(280, 32);
    tilingScrim.style.position = 'sticky';
    tilingPane.appendChild(tilingScrim);

    // 4. Protected negative controls inside mainBody & sideBody
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const scrimInsideDialog = makeScrim(600, 36);
    dialog.appendChild(scrimInsideDialog);

    const modalRoot = document.createElement('div');
    modalRoot.setAttribute('data-testid', 'modal-root');
    const scrimInsideModalRoot = makeScrim(600, 36);
    modalRoot.appendChild(scrimInsideModalRoot);

    const nonEmptyTextScrim = makeScrim(600, 36);
    nonEmptyTextScrim.textContent = 'Label';

    const interactiveScrim = makeScrim(600, 36);
    interactiveScrim.style.pointerEvents = 'auto';

    const ownedScrimWrap = document.createElement('div');
    ownedScrimWrap.setAttribute('data-apogee-owned', '1');
    const scrimInsideOwned = makeScrim(600, 36);
    ownedScrimWrap.appendChild(scrimInsideOwned);

    mainBody.append(dialog, modalRoot, nonEmptyTextScrim, interactiveScrim, ownedScrimWrap);
    document.body.append(mainBody, sideBody, tilingPane);

    const adapter = new HostAdapter(document);
    const scrims = adapter.collectStageScrimOverlays();

    // Must collect all 5 valid scrims (deduplicated) across every root
    expect(scrims).toHaveLength(5);
    expect(new Set(scrims)).toEqual(
      new Set([mainBodyScrim, conv1Scrim, sideScrim, conv2Scrim, tilingScrim])
    );

    // Must protect ALL composers (1st AND 2nd!) and all modal/owned/non-empty controls
    expect(scrims).not.toContain(scrimInsideMainComposer);
    expect(scrims).not.toContain(scrimInsideSubComposer);
    expect(scrims).not.toContain(scrimInsideDialog);
    expect(scrims).not.toContain(scrimInsideModalRoot);
    expect(scrims).not.toContain(nonEmptyTextScrim);
    expect(scrims).not.toContain(interactiveScrim);
    expect(scrims).not.toContain(scrimInsideOwned);
  });

  it('4. collectCanvasBackdropClearTargets("primary") & collectRegionBBorderTargets() clear multi-sidecar/side-panel/fork/tiling/hoisted-rim targets while strictly protecting overlays, controls, composers, bubbles, and overview', () => {
    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';

    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    const convView = document.createElement('div');
    convView.setAttribute('data-testid', 'conversation-view');
    const forkBanner = document.createElement('div');
    forkBanner.className = 'w-full bg-background transition-colors';
    const deletedParentBanner = document.createElement('div');
    deletedParentBanner.setAttribute('data-testid', 'fork-banner-deleted-parent');
    convView.append(forkBanner, deletedParentBanner);
    mainBody.appendChild(convView);

    const sideBody = document.createElement('div');
    sideBody.setAttribute('data-side-panel-body', 'true');
    const sideBg = document.createElement('div');
    sideBg.className = 'bg-background';
    sideBody.appendChild(sideBg);

    const tilingPane = document.createElement('div');
    tilingPane.setAttribute('data-tiling-pane', '');

    const hoistedRim1 = document.createElement('div');
    hoistedRim1.setAttribute('data-hoisted-slot-rim', 'side');
    const hoistedRim2 = document.createElement('div');
    hoistedRim2.setAttribute('data-hoisted-slot-rim', 'side');

    // Multiple sidecar-iframe-slot instances (conversations 1, 2, 3)
    const sidecar1 = document.createElement('div');
    sidecar1.setAttribute('data-testid', 'sidecar-iframe-slot');
    const sidecar2 = document.createElement('div');
    sidecar2.setAttribute('data-testid', 'sidecar-iframe-slot');
    const sidecar3 = document.createElement('div');
    sidecar3.setAttribute('data-testid', 'sidecar-iframe-slot');

    // Protected nodes placed INSIDE conversation-view & side-panel-body with .bg-background to test strict protection!
    const opaqueSurface = document.createElement('div');
    opaqueSurface.className = 'surface-opaque bg-background';
    const opaqueChildBg = document.createElement('div');
    opaqueChildBg.className = 'bg-background';
    opaqueSurface.appendChild(opaqueChildBg);

    const tooltip = document.createElement('div');
    tooltip.setAttribute('role', 'tooltip');
    tooltip.className = 'bg-background';
    const tooltipChild = document.createElement('div');
    tooltipChild.className = 'bg-background';
    tooltip.appendChild(tooltipChild);

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.className = 'bg-background';

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.className = 'bg-background';

    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.className = 'bg-background';

    const btnBg = document.createElement('button');
    btnBg.className = 'bg-background';
    const inputBg = document.createElement('input');
    inputBg.className = 'bg-background';
    const preBg = document.createElement('pre');
    preBg.className = 'bg-background';
    const codeBg = document.createElement('code');
    codeBg.className = 'bg-background';

    const composerOuter = document.createElement('div');
    composerOuter.className = 'surface-composer';
    const composerBg = document.createElement('div');
    composerBg.className = 'bg-background';
    composerOuter.appendChild(composerBg);

    const bubble = document.createElement('div');
    bubble.setAttribute('data-testid', 'user-message-bubble');
    const bubbleBg = document.createElement('div');
    bubbleBg.className = 'bg-background';
    bubble.appendChild(bubbleBg);

    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-sibling');
    const overviewBg = document.createElement('div');
    overviewBg.className = 'bg-background';
    overviewHost.appendChild(overviewBg);

    convView.append(
      opaqueSurface,
      tooltip,
      dialog,
      menu,
      popover,
      btnBg,
      inputBg,
      preBg,
      codeBg,
      composerOuter,
      bubble,
      overviewHost
    );

    const ownedRim = document.createElement('div');
    ownedRim.setAttribute('data-apogee-owned', '1');
    ownedRim.setAttribute('data-hoisted-slot-rim', 'side');
    const ownedSidecar = document.createElement('div');
    ownedSidecar.setAttribute('data-apogee-owned', '1');
    ownedSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');

    sheet.append(mainBody, sideBody, tilingPane, hoistedRim1, hoistedRim2, sidecar1, sidecar2, sidecar3);
    insetShell.appendChild(sheet);
    document.body.append(insetShell, ownedRim, ownedSidecar);

    const adapter = new HostAdapter(document);
    const clears = adapter.collectCanvasBackdropClearTargets('primary');

    // Positive targets ALL cleared
    for (const expected of [
      mainBody,
      sideBody,
      tilingPane,
      convView,
      forkBanner,
      deletedParentBanner,
      sideBg,
      sidecar1,
      sidecar2,
      sidecar3,
    ]) {
      expect(clears).toContain(expected);
    }

    // Protected targets MUST NEVER be cleared
    for (const forbidden of [
      opaqueSurface,
      opaqueChildBg,
      tooltip,
      tooltipChild,
      dialog,
      menu,
      popover,
      btnBg,
      inputBg,
      preBg,
      codeBg,
      composerOuter,
      composerBg,
      bubble,
      bubbleBg,
      overviewHost,
      overviewBg,
      ownedSidecar,
    ]) {
      expect(clears).not.toContain(forbidden);
    }

    const regionB = adapter.collectRegionBBorderTargets();
    expect(new Set(regionB.insetShells)).toEqual(new Set([insetShell, sheet]));
    expect(new Set(regionB.bodies)).toEqual(
      new Set([mainBody, sideBody, tilingPane, hoistedRim1, hoistedRim2])
    );
    expect(regionB.bodies).not.toContain(ownedRim);
  });

  it('5. collectImmediateStageFastTargets() is strictly zero-reflow (0 getComputedStyle / 0 getBoundingClientRect), classifies childList & attribute mutations, and excludes protected/streaming/owned/detached nodes', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    const existingConv = document.createElement('div');
    existingConv.setAttribute('data-testid', 'conversation-view');
    const existingSideBody = document.createElement('div');
    existingSideBody.setAttribute('data-side-panel-body', 'true');
    mainBody.appendChild(existingConv);
    sheet.append(mainBody, existingSideBody);
    document.body.appendChild(sheet);

    // Prepare positive newly mounted nodes
    const forkBanner = document.createElement('div');
    forkBanner.className = 'w-full bg-background transition-colors';
    existingConv.appendChild(forkBanner);

    const deletedParentBanner = document.createElement('div');
    deletedParentBanner.setAttribute('data-testid', 'fork-banner-deleted-parent');
    existingConv.appendChild(deletedParentBanner);

    const sidePanelBg = document.createElement('div');
    sidePanelBg.className = 'bg-background';
    existingSideBody.appendChild(sidePanelBg);

    const sidecarSlot = document.createElement('div');
    sidecarSlot.setAttribute('data-testid', 'sidecar-iframe-slot');
    sheet.appendChild(sidecarSlot);

    const hoistedRim = document.createElement('div');
    hoistedRim.setAttribute('data-hoisted-slot-rim', 'side');
    sheet.appendChild(hoistedRim);

    const tilingPane = document.createElement('div');
    tilingPane.setAttribute('data-tiling-pane', '');
    sheet.appendChild(tilingPane);

    // Wrapper simulating a full switched conversation subtree containing conversation-view + composer
    const switchedPane = document.createElement('div');
    const newConvView = document.createElement('div');
    newConvView.setAttribute('data-testid', 'conversation-view');
    const newAutoScroll = document.createElement('div');
    newAutoScroll.setAttribute('data-testid', 'autoscroll-viewport');
    newConvView.appendChild(newAutoScroll);
    const newComposerOuter = document.createElement('div');
    newComposerOuter.className = 'surface-composer';
    const composerInnerBg = document.createElement('div');
    composerInnerBg.className = 'bg-background';
    newComposerOuter.appendChild(composerInnerBg);
    switchedPane.append(newConvView, newComposerOuter);
    sheet.appendChild(switchedPane);

    // Attribute-mutated positive nodes
    const attrBanner = document.createElement('div');
    attrBanner.className = 'bg-background';
    existingConv.appendChild(attrBanner);

    const attrHoistedRim = document.createElement('div');
    attrHoistedRim.setAttribute('data-hoisted-slot-rim', 'side');
    sheet.appendChild(attrHoistedRim);

    // Negative controls (MUST ALL BE EXCLUDED)
    const opaque = document.createElement('div');
    opaque.className = 'surface-opaque bg-background';
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const dialogBg = document.createElement('div');
    dialogBg.className = 'bg-background';
    dialog.appendChild(dialogBg);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.className = 'bg-background';
    const popover = document.createElement('div');
    popover.setAttribute('data-popover-popup', '');
    popover.className = 'bg-background';
    const tooltip = document.createElement('div');
    tooltip.setAttribute('role', 'tooltip');
    tooltip.className = 'bg-background';
    const btnBg = document.createElement('button');
    btnBg.className = 'bg-background';
    const inputBg = document.createElement('input');
    inputBg.className = 'bg-background';
    const codeBg = document.createElement('code');
    codeBg.className = 'bg-background';
    const preBg = document.createElement('pre');
    preBg.className = 'bg-background';

    // Streaming text targets (.rendered-markdown & [data-testid="planner-response-text"])
    const renderedMd = document.createElement('div');
    renderedMd.className = 'rendered-markdown bg-background';
    const mdChildBg = document.createElement('div');
    mdChildBg.className = 'bg-background';
    renderedMd.appendChild(mdChildBg);

    const plannerText = document.createElement('div');
    plannerText.setAttribute('data-testid', 'planner-response-text');
    plannerText.className = 'bg-background';
    const plannerChildBg = document.createElement('div');
    plannerChildBg.className = 'bg-background';
    plannerText.appendChild(plannerChildBg);

    // Owned trap containing every target type
    const ownedTrap = document.createElement('div');
    ownedTrap.setAttribute('data-apogee-owned', '1');
    const ownedConv = document.createElement('div');
    ownedConv.setAttribute('data-testid', 'conversation-view');
    const ownedSidecar = document.createElement('div');
    ownedSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');
    const ownedRim = document.createElement('div');
    ownedRim.setAttribute('data-hoisted-slot-rim', 'side');
    const ownedComposer = document.createElement('div');
    ownedComposer.className = 'surface-composer';
    ownedTrap.append(ownedConv, ownedSidecar, ownedRim, ownedComposer);

    // Detached node (not connected to document)
    const detachedSidecar = document.createElement('div');
    detachedSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');

    existingConv.append(
      opaque,
      dialog,
      menu,
      popover,
      tooltip,
      btnBg,
      inputBg,
      codeBg,
      preBg,
      renderedMd,
      plannerText,
      ownedTrap
    );

    const adapter = new HostAdapter(document);
    const gcsSpy = vi.spyOn(window, 'getComputedStyle');
    const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');

    const records: MutationRecord[] = [
      makeChildListRecord(existingConv, [
        forkBanner,
        deletedParentBanner,
        opaque,
        dialog,
        menu,
        popover,
        tooltip,
        btnBg,
        inputBg,
        codeBg,
        preBg,
        renderedMd,
        plannerText,
        ownedTrap,
      ]),
      makeChildListRecord(renderedMd, [mdChildBg]),
      makeChildListRecord(plannerText, [plannerChildBg]),
      makeChildListRecord(existingSideBody, [sidePanelBg]),
      makeChildListRecord(sheet, [sidecarSlot, hoistedRim, tilingPane, switchedPane, detachedSidecar]),
      makeAttrRecord(attrBanner, 'class'),
      makeAttrRecord(attrHoistedRim, 'data-hoisted-slot-rim'),
      makeAttrRecord(renderedMd, 'class'),
      makeAttrRecord(plannerText, 'class'),
      makeAttrRecord(ownedSidecar, 'data-testid'),
    ];

    const fast = adapter.collectImmediateStageFastTargets(records);

    // STRICT ZERO-REFLOW INVARIANT
    expect(gcsSpy).not.toHaveBeenCalled();
    expect(htmlGbcrSpy).not.toHaveBeenCalled();
    expect(elGbcrSpy).not.toHaveBeenCalled();

    // Positive buckets
    expect(fast.stageClear).toEqual(
      expect.arrayContaining([
        forkBanner,
        deletedParentBanner,
        sidePanelBg,
        sidecarSlot,
        tilingPane,
        newConvView,
        newAutoScroll,
        attrBanner,
      ])
    );
    expect(new Set(fast.backdropUnlock)).toEqual(new Set([newConvView, newAutoScroll]));
    expect(new Set(fast.regionBBodies)).toEqual(new Set([hoistedRim, tilingPane, attrHoistedRim]));
    expect(fast.composerOuters).toEqual([newComposerOuter]);

    // Strictly excluded across all buckets
    const allReturned = new Set([
      ...fast.stageClear,
      ...fast.backdropUnlock,
      ...fast.regionBBodies,
      ...fast.composerOuters,
    ]);
    for (const forbidden of [
      opaque,
      dialog,
      dialogBg,
      menu,
      popover,
      tooltip,
      btnBg,
      inputBg,
      codeBg,
      preBg,
      renderedMd,
      mdChildBg,
      plannerText,
      plannerChildBg,
      composerInnerBg,
      ownedTrap,
      ownedConv,
      ownedSidecar,
      ownedRim,
      ownedComposer,
      detachedSidecar,
    ]) {
      expect(allReturned.has(forbidden)).toBe(false);
    }
    expect(fast.stageClear).not.toContain(newComposerOuter);
    expect(fast.stageClear).not.toContain(hoistedRim);
  });
});

describe('Adversarial: Browser-Hole HostAdapter Collectors, Protection & Zero-Reflow Fast Path', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.body.removeAttribute('style');
    document.body.removeAttribute('data-has-browser-hole');
    document.documentElement.removeAttribute('data-has-browser-hole');
    setViewportSize(1911, 1002);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.removeAttribute('data-has-browser-hole');
    document.documentElement.removeAttribute('data-has-browser-hole');
    document.body.replaceChildren();
  });

  function makeChildListRecord(
    target: Node,
    addedNodes: Node[],
    removedNodes: Node[] = []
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
    } as MutationRecord;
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
    } as MutationRecord;
  }

  function makeScrim(width = 500, height = 36): HTMLDivElement {
    const s = document.createElement('div');
    s.style.pointerEvents = 'none';
    s.style.position = 'absolute';
    s.style.backgroundImage = 'linear-gradient(transparent, #090a0d)';
    mockRect(s, { top: 700, left: 200, width, height });
    return s;
  }

  it('1. collectCanvasBackdropClearTargets("primary"), collectRegionBBorderTargets(), and collectSidebarAccentHighlights() cover browser-hole/split/workbench chrome & row masks while protecting overlays/controls/owned nodes', () => {
    document.body.setAttribute('data-has-browser-hole', 'true');

    const insetShell = document.createElement('div');
    insetShell.className = 'agy-inset-shell';
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';

    // Active .browser-hole-ancestor[data-has-browser-hole="true"]
    const holeAncestor = document.createElement('div');
    holeAncestor.className = 'browser-hole-ancestor';
    holeAncestor.setAttribute('data-has-browser-hole', 'true');

    const browserToolbarStatic = document.createElement('div');
    const browserToolbarRelative = document.createElement('div');
    browserToolbarRelative.style.position = 'relative';
    const browserOpaque = document.createElement('div');
    browserOpaque.className = 'browser-hole-opaque';

    // Non-matching direct children of active .browser-hole-ancestor:
    // absolute/fixed positioned, or having data-has-browser-hole="true"
    const absFloatingChild = document.createElement('div');
    absFloatingChild.style.position = 'absolute';
    const fixedFloatingChild = document.createElement('div');
    fixedFloatingChild.style.position = 'fixed';
    const holeWrapperChild = document.createElement('div');
    holeWrapperChild.setAttribute('data-has-browser-hole', 'true');
    const liveHole = document.createElement('div');
    liveHole.setAttribute('data-browser-hole', 'true');
    holeWrapperChild.appendChild(liveHole);

    // Direct protected children inside active .browser-hole-ancestor[data-has-browser-hole="true"]
    const surfaceOpaque = document.createElement('div');
    surfaceOpaque.className = 'surface-opaque';
    const opaqueNestedChrome = document.createElement('div');
    opaqueNestedChrome.className = 'browser-hole-opaque bg-background';
    surfaceOpaque.appendChild(opaqueNestedChrome);

    const dialogEl = document.createElement('div');
    dialogEl.setAttribute('role', 'dialog');
    const alertDialogEl = document.createElement('div');
    alertDialogEl.setAttribute('role', 'alertdialog');
    const menuEl = document.createElement('div');
    menuEl.setAttribute('role', 'menu');
    const listboxEl = document.createElement('div');
    listboxEl.setAttribute('role', 'listbox');
    const popoverEl = document.createElement('div');
    popoverEl.setAttribute('data-popover-popup', '');
    const tooltipEl = document.createElement('div');
    tooltipEl.setAttribute('role', 'tooltip');
    const buttonEl = document.createElement('button');
    const inputEl = document.createElement('input');
    const iframeEl = document.createElement('iframe');
    const ownedEl = document.createElement('div');
    ownedEl.setAttribute('data-apogee-owned', '1');
    const ownedNestedOpaque = document.createElement('div');
    ownedNestedOpaque.className = 'browser-hole-opaque';
    const ownedNestedStrip = document.createElement('div');
    ownedNestedStrip.setAttribute('data-side-panel-strip', '');
    ownedEl.append(ownedNestedOpaque, ownedNestedStrip);
    const composerEl = document.createElement('div');
    composerEl.className = 'surface-composer';
    const composerCardEl = document.createElement('div');
    composerCardEl.className = 'surface-composer-card';
    composerEl.appendChild(composerCardEl);
    const userBubbleEl = document.createElement('div');
    userBubbleEl.setAttribute('data-testid', 'user-message-bubble');
    const overviewHostEl = document.createElement('div');
    overviewHostEl.setAttribute('data-testid', 'overview-panel-host-sibling');

    holeAncestor.append(
      browserToolbarStatic,
      browserToolbarRelative,
      browserOpaque,
      absFloatingChild,
      fixedFloatingChild,
      holeWrapperChild,
      surfaceOpaque,
      dialogEl,
      alertDialogEl,
      menuEl,
      listboxEl,
      popoverEl,
      tooltipEl,
      buttonEl,
      inputEl,
      iframeEl,
      ownedEl,
      composerEl,
      userBubbleEl,
      overviewHostEl
    );

    // Inactive .browser-hole-ancestor (missing or ="false") -> plain direct children MUST NOT be cleared
    const inactiveAncestorMissing = document.createElement('div');
    inactiveAncestorMissing.className = 'browser-hole-ancestor';
    const inactivePlainChild1 = document.createElement('div');
    inactiveAncestorMissing.appendChild(inactivePlainChild1);

    const inactiveAncestorFalse = document.createElement('div');
    inactiveAncestorFalse.className = 'browser-hole-ancestor';
    inactiveAncestorFalse.setAttribute('data-has-browser-hole', 'false');
    const inactivePlainChild2 = document.createElement('div');
    inactiveAncestorFalse.appendChild(inactivePlainChild2);

    // Split / workbench / tiling / status / terminal structural chrome
    const paneEl = document.createElement('div');
    paneEl.setAttribute('data-pane-id', 'pane-main');
    const sidePanelStrip = document.createElement('div');
    sidePanelStrip.setAttribute('data-side-panel-strip', '');
    const splitSash = document.createElement('div');
    splitSash.setAttribute('data-split-sash', '');

    const tilingPane = document.createElement('div');
    tilingPane.setAttribute('data-tiling-pane', '');
    const tiledPaneId = document.createElement('div');
    tiledPaneId.setAttribute('data-pane-id', 'pane-tiled-1');
    const tiledFirstChild = document.createElement('div');
    const tiledSecondChild = document.createElement('div');
    tiledPaneId.append(tiledFirstChild, tiledSecondChild);
    tilingPane.appendChild(tiledPaneId);

    const tilingSplitter = document.createElement('div');
    tilingSplitter.setAttribute('data-testid', 'tiling-splitter');
    const splitterBand = document.createElement('div');
    splitterBand.setAttribute('data-splitter-band', '');
    tilingSplitter.appendChild(splitterBand);

    const statusBar = document.createElement('div');
    statusBar.setAttribute('data-testid', 'layout-status-bar');
    const bottomTerminal = document.createElement('div');
    bottomTerminal.setAttribute('data-testid', 'bottom-terminal-panel');
    const bottomTerminalSidebar = document.createElement('div');
    bottomTerminalSidebar.setAttribute('data-testid', 'bottom-terminal-panel-sidebar');

    const ownedDirectStrip = document.createElement('div');
    ownedDirectStrip.setAttribute('data-apogee-owned', '1');
    ownedDirectStrip.setAttribute('data-side-panel-strip', '');

    // Sidebar status overflow row masks
    const sidebarRow = document.createElement('div');
    sidebarRow.className = 'agy-sidebar-row';
    const sidebarOverflow = document.createElement('span');
    sidebarOverflow.className = 'agy-status-overflow';
    sidebarRow.appendChild(sidebarOverflow);

    const historyRow = document.createElement('div');
    historyRow.setAttribute('data-testid', 'conversation-row-history');
    const historyOverflow = document.createElement('span');
    historyOverflow.className = 'agy-status-overflow';
    historyRow.appendChild(historyOverflow);

    const dualRow = document.createElement('div');
    dualRow.className = 'agy-sidebar-row';
    dualRow.setAttribute('data-testid', 'conversation-row-history');
    const dualOverflow = document.createElement('span');
    dualOverflow.className = 'agy-status-overflow';
    dualRow.appendChild(dualOverflow);

    const ownedSidebarWrap = document.createElement('div');
    ownedSidebarWrap.setAttribute('data-apogee-owned', '1');
    const ownedSidebarRow = document.createElement('div');
    ownedSidebarRow.className = 'agy-sidebar-row';
    const ownedOverflow = document.createElement('span');
    ownedOverflow.className = 'agy-status-overflow';
    ownedSidebarRow.appendChild(ownedOverflow);
    ownedSidebarWrap.appendChild(ownedSidebarRow);

    sheet.append(
      holeAncestor,
      inactiveAncestorMissing,
      inactiveAncestorFalse,
      paneEl,
      sidePanelStrip,
      splitSash,
      tilingPane,
      tilingSplitter,
      statusBar,
      bottomTerminal,
      bottomTerminalSidebar
    );
    insetShell.appendChild(sheet);
    document.body.append(
      insetShell,
      ownedDirectStrip,
      sidebarRow,
      historyRow,
      dualRow,
      ownedSidebarWrap
    );

    const adapter = new HostAdapter(document);
    const clears = adapter.collectCanvasBackdropClearTargets('primary');

    for (const expected of [
      browserToolbarStatic,
      browserToolbarRelative,
      browserOpaque,
      paneEl,
      sidePanelStrip,
      splitSash,
      tilingPane,
      tiledPaneId,
      tiledFirstChild,
      splitterBand,
      statusBar,
      bottomTerminal,
      bottomTerminalSidebar,
    ]) {
      expect(clears, `expected clear target ${expected.tagName}.${expected.className}`).toContain(expected);
    }

    const forbiddenPairs: Array<[string, HTMLElement]> = [
      ['absFloatingChild', absFloatingChild],
      ['fixedFloatingChild', fixedFloatingChild],
      ['holeWrapperChild', holeWrapperChild],
      ['liveHole', liveHole],
      ['surfaceOpaque', surfaceOpaque],
      ['opaqueNestedChrome', opaqueNestedChrome],
      ['dialogEl', dialogEl],
      ['alertDialogEl', alertDialogEl],
      ['menuEl', menuEl],
      ['listboxEl', listboxEl],
      ['popoverEl', popoverEl],
      ['tooltipEl', tooltipEl],
      ['buttonEl', buttonEl],
      ['inputEl', inputEl],
      ['iframeEl', iframeEl],
      ['ownedEl', ownedEl],
      ['ownedNestedOpaque', ownedNestedOpaque],
      ['ownedNestedStrip', ownedNestedStrip],
      ['ownedDirectStrip', ownedDirectStrip],
      ['composerEl', composerEl],
      ['composerCardEl', composerCardEl],
      ['userBubbleEl', userBubbleEl],
      ['overviewHostEl', overviewHostEl],
      ['inactivePlainChild1', inactivePlainChild1],
      ['inactivePlainChild2', inactivePlainChild2],
      ['tiledSecondChild', tiledSecondChild],
    ];
    const leakedClears = forbiddenPairs
      .filter(([, el]) => clears.includes(el))
      .map(([name]) => name);
    expect(leakedClears, 'forbidden elements leaked into collectCanvasBackdropClearTargets').toEqual([]);

    const regionB = adapter.collectRegionBBorderTargets();
    expect(regionB.bodies).toContain(sidePanelStrip);
    expect(regionB.bodies).toContain(tilingPane);
    expect(regionB.bodies).not.toContain(ownedDirectStrip);
    expect(regionB.bodies).not.toContain(ownedNestedStrip);
    expect(regionB.bodies).not.toContain(liveHole);

    const sidebarHighlights = adapter.collectSidebarAccentHighlights();
    expect(sidebarHighlights.rowMasks).toContain(sidebarOverflow);
    expect(sidebarHighlights.rowMasks).toContain(historyOverflow);
    expect(sidebarHighlights.rowMasks).toContain(dualOverflow);
    expect(sidebarHighlights.rowMasks.filter((el) => el === dualOverflow)).toHaveLength(1);
    expect(sidebarHighlights.rowMasks).not.toContain(ownedOverflow);
  });

  it('2. strictly protects active [data-browser-hole]:not([data-browser-hole="false"]) (both ="true" and bare ="") and ALL descendants across every collector, while treating [data-browser-hole="false"] as inactive', () => {
    const makeHoleSubtree = (attrVal: string) => {
      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', attrVal);
      // Poison the hole itself with matching chrome attributes/classes
      hole.className = 'browser-hole-opaque bg-background';
      hole.setAttribute('data-pane-id', `hole-self-${attrVal}`);
      hole.setAttribute('data-side-panel-strip', '');
      mockRect(hole, { top: 50, left: 400, width: 900, height: 800 });

      const innerInset = document.createElement('div');
      innerInset.className = 'agy-inset-shell';
      const innerSheet = document.createElement('div');
      innerSheet.className = 'agy-sheet';

      const innerOpaque = document.createElement('div');
      innerOpaque.className = 'browser-hole-opaque';
      const innerPane = document.createElement('div');
      innerPane.setAttribute('data-pane-id', `inner-pane-${attrVal}`);
      const innerStrip = document.createElement('div');
      innerStrip.setAttribute('data-side-panel-strip', '');
      const innerRim = document.createElement('div');
      innerRim.setAttribute('data-hoisted-slot-rim', 'side');
      const innerSidecar = document.createElement('div');
      innerSidecar.setAttribute('data-testid', 'sidecar-iframe-slot');

      const innerMain = document.createElement('div');
      innerMain.setAttribute('data-main-content-body', 'true');
      mockRect(innerMain, { top: 50, left: 400, width: 900, height: 800 });
      const innerConv = document.createElement('div');
      innerConv.setAttribute('data-testid', 'conversation-view');
      mockRect(innerConv, { top: 50, left: 400, width: 900, height: 700 });
      const innerScroll = document.createElement('div');
      innerScroll.setAttribute('data-testid', 'autoscroll-viewport');
      const innerBg = document.createElement('div');
      innerBg.className = 'w-full bg-background transition-colors';
      const innerDeletedBanner = document.createElement('div');
      innerDeletedBanner.setAttribute('data-testid', 'fork-banner-deleted-parent');
      const innerConvScrim = makeScrim(700, 40);
      innerConv.append(innerScroll, innerBg, innerDeletedBanner, innerConvScrim);
      const innerComposer = document.createElement('div');
      innerComposer.className = 'surface-composer';
      innerMain.append(innerConv, innerComposer);

      const innerSideBody = document.createElement('div');
      innerSideBody.setAttribute('data-side-panel-body', 'true');
      mockRect(innerSideBody, { top: 50, left: 1000, width: 300, height: 800 });
      const innerSideBg = document.createElement('div');
      innerSideBg.className = 'bg-background transition-colors';
      const innerSideScrim = makeScrim(280, 32);
      innerSideBody.append(innerSideBg, innerSideScrim);

      const innerTiling = document.createElement('div');
      innerTiling.setAttribute('data-tiling-pane', '');
      mockRect(innerTiling, { top: 50, left: 400, width: 400, height: 800 });
      const innerTilingPaneId = document.createElement('div');
      innerTilingPaneId.setAttribute('data-pane-id', `inner-tiling-${attrVal}`);
      const innerTilingFirst = document.createElement('div');
      innerTilingPaneId.appendChild(innerTilingFirst);
      const innerTilingScrim = makeScrim(380, 30);
      innerTiling.append(innerTilingPaneId, innerTilingScrim);

      innerSheet.append(
        innerOpaque,
        innerPane,
        innerStrip,
        innerRim,
        innerSidecar,
        innerMain,
        innerSideBody,
        innerTiling
      );
      innerInset.appendChild(innerSheet);
      hole.appendChild(innerInset);

      const allNodes: HTMLElement[] = [
        hole,
        innerInset,
        innerSheet,
        innerOpaque,
        innerPane,
        innerStrip,
        innerRim,
        innerSidecar,
        innerMain,
        innerConv,
        innerScroll,
        innerBg,
        innerDeletedBanner,
        innerConvScrim,
        innerComposer,
        innerSideBody,
        innerSideBg,
        innerSideScrim,
        innerTiling,
        innerTilingPaneId,
        innerTilingFirst,
        innerTilingScrim,
      ];

      return {
        hole,
        innerOpaque,
        innerPane,
        innerStrip,
        innerSideBody,
        innerSideBg,
        innerSideScrim,
        innerConvScrim,
        innerBg,
        allNodes,
      };
    };

    const holeTrue = makeHoleSubtree('true');
    const holeBare = makeHoleSubtree('');
    const holeTruthy = makeHoleSubtree('1');
    const holeFalse = makeHoleSubtree('false');

    document.body.append(holeTrue.hole, holeBare.hole, holeTruthy.hole, holeFalse.hole);

    const adapter = new HostAdapter(document);
    const clears = new Set(adapter.collectCanvasBackdropClearTargets('primary'));
    const regionB = adapter.collectRegionBBorderTargets();
    const noBgTrans = new Set(adapter.collectStageNoBgTransitionTargets());
    const scrims = new Set(adapter.collectStageScrimOverlays());

    const records: MutationRecord[] = [
      makeChildListRecord(document.body, [
        holeTrue.hole,
        holeBare.hole,
        holeTruthy.hole,
        holeFalse.hole,
      ]),
      makeAttrRecord(holeTrue.hole, 'data-browser-hole'),
      makeAttrRecord(holeBare.hole, 'data-browser-hole'),
      makeAttrRecord(holeTruthy.hole, 'data-browser-hole'),
      makeAttrRecord(holeFalse.hole, 'data-browser-hole'),
      makeAttrRecord(holeTrue.innerBg, 'class'),
      makeAttrRecord(holeBare.innerSideBg, 'class'),
      makeAttrRecord(holeFalse.innerSideBg, 'class'),
    ];
    const fast = adapter.collectImmediateStageFastTargets(records);
    const fastAll = new Set([
      ...fast.stageClear,
      ...fast.backdropUnlock,
      ...fast.regionBBodies,
      ...fast.composerOuters,
    ]);

    // Active holes ("true", "", "1") and EVERY single descendant MUST NEVER appear in any collector
    const activeLeaks: string[] = [];
    for (const [holeLabel, active] of [
      ['holeTrue', holeTrue],
      ['holeBare', holeBare],
      ['holeTruthy', holeTruthy],
    ] as const) {
      for (const node of active.allNodes) {
        const desc = `${holeLabel}:${node.tagName}.${node.className || node.getAttribute('data-testid') || node.getAttribute('data-pane-id') || Array.from(node.attributes).map((a) => a.name).join(',')}`;
        if (clears.has(node)) activeLeaks.push(`clears:${desc}`);
        if (regionB.insetShells.includes(node)) activeLeaks.push(`regionB.insetShells:${desc}`);
        if (regionB.bodies.includes(node)) activeLeaks.push(`regionB.bodies:${desc}`);
        if (noBgTrans.has(node)) activeLeaks.push(`noBgTrans:${desc}`);
        if (scrims.has(node)) activeLeaks.push(`scrims:${desc}`);
        if (fastAll.has(node)) activeLeaks.push(`fast:${desc}`);
      }
    }
    expect(activeLeaks, 'active browser hole nodes leaked into collectors').toEqual([]);

    // Conversely, [data-browser-hole="false"] is NOT an active browser hole -> its chrome & scrims ARE collected
    expect(clears.has(holeFalse.innerOpaque)).toBe(true);
    expect(clears.has(holeFalse.innerPane)).toBe(true);
    expect(clears.has(holeFalse.innerStrip)).toBe(true);
    expect(clears.has(holeFalse.innerSideBody)).toBe(true);
    expect(clears.has(holeFalse.innerSideBg)).toBe(true);
    expect(regionB.bodies).toContain(holeFalse.innerStrip);
    expect(regionB.bodies).toContain(holeFalse.innerSideBody);
    expect(noBgTrans.has(holeFalse.innerBg)).toBe(true);
    expect(noBgTrans.has(holeFalse.innerSideBg)).toBe(true);
    expect(scrims.has(holeFalse.innerConvScrim)).toBe(true);
    expect(scrims.has(holeFalse.innerSideScrim)).toBe(true);
    expect(fast.stageClear).toContain(holeFalse.innerOpaque);
    expect(fast.stageClear).toContain(holeFalse.innerStrip);
    expect(fast.regionBBodies).toContain(holeFalse.innerStrip);
  });

  it('3. collectImmediateStageFastTargets() handles data-has-browser-hole (including document.body) and data-browser-hole attribute mutations strictly zero-reflow without leaking body/html/owned/protected/active holes', () => {
    document.body.setAttribute('data-has-browser-hole', 'true');

    const ancestor = document.createElement('div');
    ancestor.className = 'browser-hole-ancestor';
    ancestor.setAttribute('data-has-browser-hole', 'true');

    const toolbar = document.createElement('div');
    const opaqueSibling = document.createElement('div');
    opaqueSibling.className = 'browser-hole-opaque';
    const paneSibling = document.createElement('div');
    paneSibling.setAttribute('data-pane-id', 'browser-pane');
    const stripSibling = document.createElement('div');
    stripSibling.setAttribute('data-side-panel-strip', '');
    const sashSibling = document.createElement('div');
    sashSibling.setAttribute('data-split-sash', '');

    const holeWrapper = document.createElement('div');
    holeWrapper.setAttribute('data-has-browser-hole', 'true');
    const activeHole = document.createElement('div');
    activeHole.setAttribute('data-browser-hole', 'true');
    activeHole.className = 'browser-hole-opaque';
    const holeInnerBg = document.createElement('div');
    holeInnerBg.className = 'bg-background';
    const holeInnerStrip = document.createElement('div');
    holeInnerStrip.setAttribute('data-side-panel-strip', '');
    activeHole.append(holeInnerBg, holeInnerStrip);
    holeWrapper.appendChild(activeHole);

    const protectedBtn = document.createElement('button');
    const protectedDialog = document.createElement('div');
    protectedDialog.setAttribute('role', 'dialog');
    const protectedOpaque = document.createElement('div');
    protectedOpaque.className = 'surface-opaque';
    const protectedOwned = document.createElement('div');
    protectedOwned.setAttribute('data-apogee-owned', '1');
    const ownedInnerStrip = document.createElement('div');
    ownedInnerStrip.setAttribute('data-side-panel-strip', '');
    protectedOwned.appendChild(ownedInnerStrip);

    ancestor.append(
      toolbar,
      opaqueSibling,
      paneSibling,
      stripSibling,
      sashSibling,
      holeWrapper,
      protectedBtn,
      protectedDialog,
      protectedOpaque,
      protectedOwned
    );

    const detachedHole = document.createElement('div');
    detachedHole.setAttribute('data-browser-hole', 'false');
    detachedHole.className = 'browser-hole-opaque';

    document.body.appendChild(ancestor);

    const adapter = new HostAdapter(document);
    const gcsSpy = vi.spyOn(window, 'getComputedStyle');
    const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
    const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');

    const assertForbiddenAbsent = (
      caseName: string,
      fast: ReturnType<HostAdapter['collectImmediateStageFastTargets']>
    ) => {
      const all = new Set([
        ...fast.stageClear,
        ...fast.backdropUnlock,
        ...fast.regionBBodies,
        ...fast.composerOuters,
      ]);
      const forbiddenEntries: Array<[string, HTMLElement]> = [
        ['document.body', document.body],
        ['document.documentElement', document.documentElement],
        ['holeWrapper', holeWrapper],
        ['activeHole', activeHole],
        ['holeInnerBg', holeInnerBg],
        ['holeInnerStrip', holeInnerStrip],
        ['protectedBtn', protectedBtn],
        ['protectedDialog', protectedDialog],
        ['protectedOpaque', protectedOpaque],
        ['protectedOwned', protectedOwned],
        ['ownedInnerStrip', ownedInnerStrip],
        ['detachedHole', detachedHole],
      ];
      const leaked = forbiddenEntries.filter(([, el]) => all.has(el)).map(([name]) => name);
      expect(leaked, `${caseName}: forbidden nodes leaked into fast targets`).toEqual([]);
    };

    // Case A: data-has-browser-hole mutated on document.body
    const bodyFast = adapter.collectImmediateStageFastTargets([
      makeAttrRecord(document.body, 'data-has-browser-hole'),
    ]);
    expect(bodyFast.stageClear).toEqual(
      expect.arrayContaining([toolbar, opaqueSibling, paneSibling, stripSibling, sashSibling])
    );
    expect(bodyFast.regionBBodies).toContain(stripSibling);
    assertForbiddenAbsent('Case A (body data-has-browser-hole)', bodyFast);

    // Case B: data-has-browser-hole mutated on .browser-hole-ancestor directly
    const ancestorFast = adapter.collectImmediateStageFastTargets([
      makeAttrRecord(ancestor, 'data-has-browser-hole'),
    ]);
    expect(ancestorFast.stageClear).toEqual(
      expect.arrayContaining([toolbar, opaqueSibling, paneSibling, stripSibling, sashSibling])
    );
    expect(ancestorFast.regionBBodies).toContain(stripSibling);
    assertForbiddenAbsent('Case B (ancestor data-has-browser-hole)', ancestorFast);

    // Case C: data-browser-hole mutated on the active hole + documentElement attr + detached node
    const holeAttrFast = adapter.collectImmediateStageFastTargets([
      makeAttrRecord(activeHole, 'data-browser-hole'),
      makeAttrRecord(document.documentElement, 'data-has-browser-hole'),
      makeAttrRecord(detachedHole, 'data-browser-hole'),
    ]);
    assertForbiddenAbsent('Case C (activeHole/html/detached)', holeAttrFast);

    // STRICT ZERO-REFLOW INVARIANT across all fast-path invocations
    expect(gcsSpy).not.toHaveBeenCalled();
    expect(htmlGbcrSpy).not.toHaveBeenCalled();
    expect(elGbcrSpy).not.toHaveBeenCalled();
  });

  it('4. collectBrowserHoleElements(), collectBrowserHoleRects(), and hasActiveBrowserHole() filter visibility, owned, nested holes, degenerate/non-finite rects, and body attr states', () => {
    const adapter = new HostAdapter(document);

    // Clean baseline
    expect(adapter.collectBrowserHoleElements()).toEqual([]);
    expect(adapter.collectBrowserHoleRects()).toEqual([]);
    expect(adapter.hasActiveBrowserHole()).toBe(false);

    // Body attribute edge cases with zero hole elements
    document.body.setAttribute('data-has-browser-hole', 'false');
    expect(adapter.hasActiveBrowserHole()).toBe(false);
    document.body.setAttribute('data-has-browser-hole', '');
    expect(adapter.hasActiveBrowserHole()).toBe(false);
    document.body.setAttribute('data-has-browser-hole', 'true');
    expect(adapter.hasActiveBrowserHole()).toBe(true);
    document.body.removeAttribute('data-has-browser-hole');
    expect(adapter.hasActiveBrowserHole()).toBe(false);

    // Valid outermost active holes
    const holeTrue = document.createElement('div');
    holeTrue.setAttribute('data-browser-hole', 'true');
    mockRect(holeTrue, { top: 88, left: 1000, width: 900, height: 860 });

    // Nested active hole inside outer visible active hole -> MUST be excluded
    const nestedInTrue = document.createElement('div');
    nestedInTrue.setAttribute('data-browser-hole', 'true');
    mockRect(nestedInTrue, { top: 100, left: 1020, width: 400, height: 400 });
    holeTrue.appendChild(nestedInTrue);

    const holeBare = document.createElement('div');
    holeBare.setAttribute('data-browser-hole', '');
    mockRect(holeBare, { top: 88, left: 320, width: 640, height: 860 });

    const deepNestedWrapper = document.createElement('div');
    const deepNestedInBare = document.createElement('div');
    deepNestedInBare.setAttribute('data-browser-hole', '');
    mockRect(deepNestedInBare, { top: 120, left: 340, width: 200, height: 200 });
    deepNestedWrapper.appendChild(deepNestedInBare);
    holeBare.appendChild(deepNestedWrapper);

    // Exact minimum valid rect 8x8 -> included
    const holeExact8 = document.createElement('div');
    holeExact8.setAttribute('data-browser-hole', '1');
    mockRect(holeExact8, { top: 10, left: 10, width: 8, height: 8 });

    // Outer data-browser-hole="false" enclosing an inner active hole -> outer excluded, inner INCLUDED!
    const holeFalseOuter = document.createElement('div');
    holeFalseOuter.setAttribute('data-browser-hole', 'false');
    mockRect(holeFalseOuter, { top: 0, left: 0, width: 1200, height: 900 });
    const innerActiveOfFalse = document.createElement('div');
    innerActiveOfFalse.setAttribute('data-browser-hole', 'true');
    mockRect(innerActiveOfFalse, { top: 120, left: 600, width: 400, height: 300 });
    holeFalseOuter.appendChild(innerActiveOfFalse);

    // Excluded by attribute / visibility / display / hidden / owned / detached
    const hiddenHole = document.createElement('div');
    hiddenHole.setAttribute('data-browser-hole', 'true');
    hiddenHole.hidden = true;
    mockRect(hiddenHole, { top: 50, left: 50, width: 500, height: 500 });

    const displayNoneHole = document.createElement('div');
    displayNoneHole.setAttribute('data-browser-hole', 'true');
    displayNoneHole.style.display = 'none';
    mockRect(displayNoneHole, { top: 50, left: 50, width: 500, height: 500 });

    const displayNoneParent = document.createElement('div');
    displayNoneParent.style.display = 'none';
    const childOfDisplayNone = document.createElement('div');
    childOfDisplayNone.setAttribute('data-browser-hole', 'true');
    mockRect(childOfDisplayNone, { top: 50, left: 50, width: 500, height: 500 });
    displayNoneParent.appendChild(childOfDisplayNone);

    const visHiddenHole = document.createElement('div');
    visHiddenHole.setAttribute('data-browser-hole', 'true');
    visHiddenHole.style.visibility = 'hidden';
    mockRect(visHiddenHole, { top: 50, left: 50, width: 500, height: 500 });

    const visHiddenParent = document.createElement('div');
    visHiddenParent.style.visibility = 'hidden';
    const childOfVisHidden = document.createElement('div');
    childOfVisHidden.setAttribute('data-browser-hole', 'true');
    mockRect(childOfVisHidden, { top: 50, left: 50, width: 500, height: 500 });
    visHiddenParent.appendChild(childOfVisHidden);

    const ownedDirectHole = document.createElement('div');
    ownedDirectHole.setAttribute('data-apogee-owned', '1');
    ownedDirectHole.setAttribute('data-browser-hole', 'true');
    mockRect(ownedDirectHole, { top: 50, left: 50, width: 500, height: 500 });

    const ownedWrap = document.createElement('div');
    ownedWrap.setAttribute('data-apogee-owned', '1');
    const childOfOwned = document.createElement('div');
    childOfOwned.setAttribute('data-browser-hole', 'true');
    mockRect(childOfOwned, { top: 50, left: 50, width: 500, height: 500 });
    ownedWrap.appendChild(childOfOwned);

    const detachedHole = document.createElement('div');
    detachedHole.setAttribute('data-browser-hole', 'true');
    mockRect(detachedHole, { top: 50, left: 50, width: 500, height: 500 });

    // Degenerate (< 8x8) and non-finite bounding boxes (visible elements, filtered in collectBrowserHoleRects)
    const zeroHole = document.createElement('div');
    zeroHole.setAttribute('data-browser-hole', 'true');
    mockRect(zeroHole, { top: 0, left: 0, width: 0, height: 0 });

    const sub8WideHole = document.createElement('div');
    sub8WideHole.setAttribute('data-browser-hole', 'true');
    mockRect(sub8WideHole, { top: 20, left: 20, width: 7.9, height: 400 });

    const sub8TallHole = document.createElement('div');
    sub8TallHole.setAttribute('data-browser-hole', 'true');
    mockRect(sub8TallHole, { top: 20, left: 20, width: 400, height: 7.9 });

    const nanHole = document.createElement('div');
    nanHole.setAttribute('data-browser-hole', 'true');
    mockRect(nanHole, { top: Number.NaN, left: 100, width: 300, height: 300 });

    const infHole = document.createElement('div');
    infHole.setAttribute('data-browser-hole', 'true');
    mockRect(infHole, { top: 100, left: Number.POSITIVE_INFINITY, width: 300, height: 300 });

    const negDimHole = document.createElement('div');
    negDimHole.setAttribute('data-browser-hole', 'true');
    mockRect(negDimHole, { top: 100, left: 100, width: -50, height: 300 });

    document.body.append(
      holeTrue,
      holeBare,
      holeExact8,
      holeFalseOuter,
      hiddenHole,
      displayNoneHole,
      displayNoneParent,
      visHiddenHole,
      visHiddenParent,
      ownedDirectHole,
      ownedWrap,
      zeroHole,
      sub8WideHole,
      sub8TallHole,
      nanHole,
      infHole,
      negDimHole
    );

    const els = adapter.collectBrowserHoleElements();
    expect(els).toContain(holeTrue);
    expect(els).toContain(holeBare);
    expect(els).toContain(holeExact8);
    expect(els).toContain(innerActiveOfFalse);

    for (const excluded of [
      nestedInTrue,
      deepNestedInBare,
      holeFalseOuter,
      hiddenHole,
      displayNoneHole,
      childOfDisplayNone,
      visHiddenHole,
      childOfVisHidden,
      ownedDirectHole,
      childOfOwned,
      detachedHole,
    ]) {
      expect(els, `excluded hole leaked: ${excluded.tagName}.${excluded.className}`).not.toContain(excluded);
    }

    // Active holes present even without document.body[data-has-browser-hole="true"]
    expect(adapter.hasActiveBrowserHole()).toBe(true);

    // Rect filtering excludes 0x0, < 8x8, negative, NaN, Infinity
    const rects = adapter.collectBrowserHoleRects();
    expect(rects).toHaveLength(4);
    expect(rects).toEqual(
      expect.arrayContaining([
        { top: 88, left: 1000, width: 900, height: 860 },
        { top: 88, left: 320, width: 640, height: 860 },
        { top: 10, left: 10, width: 8, height: 8 },
        { top: 120, left: 600, width: 400, height: 300 },
      ])
    );

    // Remove all active visible holes (leaving only false/hidden/display:none/visibility:hidden/owned) -> inactive
    for (const el of [
      holeTrue,
      holeBare,
      holeExact8,
      innerActiveOfFalse,
      zeroHole,
      sub8WideHole,
      sub8TallHole,
      nanHole,
      infHole,
      negDimHole,
    ]) {
      el.remove();
    }
    expect(adapter.collectBrowserHoleElements()).toEqual([]);
    expect(adapter.collectBrowserHoleRects()).toEqual([]);
    expect(adapter.hasActiveBrowserHole()).toBe(false);
  });
});
