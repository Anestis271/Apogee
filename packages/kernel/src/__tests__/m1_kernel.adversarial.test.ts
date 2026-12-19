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
