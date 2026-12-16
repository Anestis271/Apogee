import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter } from '../host-adapter';
import { LocalFontLoader, isMacPlatform } from '../font-loader';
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

    // Pill/circular icon button should be skipped for control radius, next standard button sampled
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

describe('M1 Adversarial: HostAdapter.measureZoneABounds()', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('returns null when neither conversationViewport nor auxiliaryBar exists', () => {
    const adapter = new HostAdapter(document);
    expect(adapter.measureZoneABounds()).toBeNull();
  });

  it('returns 1 rect for viewport-only and 2 rects (L-shape union) when both viewport and auxiliaryBar exist', () => {
    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    viewport.style.borderRadius = '14px';
    mockRect(viewport, { top: 40, left: 240, width: 640, height: 820 });
    document.body.appendChild(viewport);

    const adapter = new HostAdapter(document);
    const single = adapter.measureZoneABounds();
    expect(single).not.toBeNull();
    expect(single!.rects).toHaveLength(1);
    expect(single!.rects[0]).toEqual({ top: 40, left: 240, width: 640, height: 820 });
    expect(single!.insetRadiusPx).toBe(14);
    expect(single!.composerFloatsOverWell).toBe(false);
    expect(single!.wellElements).toEqual([viewport]);

    // Add auxiliaryBar forming an L-shaped non-contained multi-rect union
    const aux = document.createElement('div');
    aux.setAttribute('data-testid', 'auxiliary-bar');
    mockRect(aux, { top: 40, left: 880, width: 380, height: 600 });
    document.body.appendChild(aux);

    adapter.invalidateCache();
    const union = adapter.measureZoneABounds();
    expect(union).not.toBeNull();
    expect(union!.rects).toHaveLength(2);
    expect(union!.rects).toEqual([
      { top: 40, left: 240, width: 640, height: 820 },
      { top: 40, left: 880, width: 380, height: 600 },
    ]);
    expect(union!.wellElements).toEqual([viewport, aux]);
  });

  it('skips zero-area, hidden, opacity-0, and Apogee-owned Zone A elements', () => {
    // 1. Only Apogee-owned viewport -> null
    const ownedWrap = document.createElement('div');
    ownedWrap.setAttribute('data-apogee-owned', '1');
    const ownedVp = document.createElement('div');
    ownedVp.setAttribute('data-testid', 'conversation-view');
    mockRect(ownedVp, { top: 0, left: 0, width: 800, height: 600 });
    ownedWrap.appendChild(ownedVp);
    document.body.appendChild(ownedWrap);

    const adapter = new HostAdapter(document);
    expect(adapter.measureZoneABounds()).toBeNull();

    // 2. Host viewport with zero-area -> null
    const zeroVp = document.createElement('div');
    zeroVp.setAttribute('data-testid', 'conversation-view');
    mockRect(zeroVp, { top: 40, left: 240, width: 0, height: 600 });
    document.body.appendChild(zeroVp);
    adapter.invalidateCache();
    expect(adapter.measureZoneABounds()).toBeNull();

    // 3. Host viewport display:none + visible auxiliaryBar -> only auxiliaryBar included
    zeroVp.style.display = 'none';
    mockRect(zeroVp, { top: 40, left: 240, width: 600, height: 600 });
    const aux = document.createElement('div');
    aux.setAttribute('data-testid', 'auxiliary-bar');
    mockRect(aux, { top: 40, left: 840, width: 360, height: 500 });
    document.body.appendChild(aux);
    adapter.invalidateCache();

    const auxOnly = adapter.measureZoneABounds();
    expect(auxOnly).not.toBeNull();
    expect(auxOnly!.rects).toEqual([{ top: 40, left: 840, width: 360, height: 500 }]);

    // 4. Hidden via visibility:hidden or opacity:0 -> null
    aux.style.visibility = 'hidden';
    expect(adapter.measureZoneABounds()).toBeNull();

    aux.style.visibility = 'visible';
    aux.style.opacity = '0';
    expect(adapter.measureZoneABounds()).toBeNull();
  });

  it('distinguishes floating composer (overlapping Zone A) vs docked composer (below Zone A)', () => {
    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 40, left: 240, width: 700, height: 700 }); // bottom = 740

    const composer = document.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    document.body.append(viewport, composer);

    const adapter = new HostAdapter(document);

    // Floating over lower portion of Zone A
    mockRect(composer, { top: 640, left: 280, width: 620, height: 90 });
    expect(adapter.measureZoneABounds()!.composerFloatsOverWell).toBe(true);

    // Docked cleanly below Zone A (flush at y = 740)
    mockRect(composer, { top: 740, left: 240, width: 700, height: 110 });
    expect(adapter.measureZoneABounds()!.composerFloatsOverWell).toBe(false);

    // Sub-pixel fractional DPI seam (0.5px overlap) still counts as docked, not floating
    mockRect(composer, { top: 739.5, left: 240, width: 700, height: 110 });
    expect(adapter.measureZoneABounds()!.composerFloatsOverWell).toBe(false);

    // Docked with gap below Zone A
    mockRect(composer, { top: 756, left: 240, width: 700, height: 110 });
    expect(adapter.measureZoneABounds()!.composerFloatsOverWell).toBe(false);

    // Hidden composer with overlapping coords MUST NOT report floating
    mockRect(composer, { top: 640, left: 280, width: 620, height: 90 });
    composer.style.display = 'none';
    expect(adapter.measureZoneABounds()!.composerFloatsOverWell).toBe(false);
  });

  it('collapses nested auxiliaryBar rect contained within viewport and preserves explicit 0px inset radius', () => {
    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    viewport.style.borderRadius = '0px';
    mockRect(viewport, { top: 40, left: 240, width: 900, height: 700 });

    const nestedAux = document.createElement('div');
    nestedAux.setAttribute('data-testid', 'auxiliary-bar');
    mockRect(nestedAux, { top: 60, left: 740, width: 380, height: 660 });

    document.body.append(viewport, nestedAux);
    const adapter = new HostAdapter(document);
    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.rects).toEqual([{ top: 40, left: 240, width: 900, height: 700 }]);
    expect(bounds!.insetRadiusPx).toBe(0);
  });

  it('includes live right-side plugin iframe host container in Zone A while ignoring left sidebar and owned iframes', () => {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });

    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    mockRect(sidebar, { top: 38, left: 0, width: 240, height: 862 });

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 38, left: 240, width: 640, height: 850 });

    const rightPaneWrap = document.createElement('div');
    mockRect(rightPaneWrap, { top: 38, left: 888, width: 540, height: 850 });
    const swarmIframe = document.createElement('iframe');
    mockRect(swarmIframe, { top: 72, left: 888, width: 540, height: 816 });
    rightPaneWrap.appendChild(swarmIframe);

    const ownedWrap = document.createElement('div');
    ownedWrap.setAttribute('data-apogee-owned', '1');
    const ownedIframe = document.createElement('iframe');
    mockRect(ownedIframe, { top: 38, left: 900, width: 400, height: 700 });
    ownedWrap.appendChild(ownedIframe);

    shell.append(sidebar, viewport, rightPaneWrap);
    document.body.append(shell, ownedWrap);

    const adapter = new HostAdapter(document);
    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.rects).toEqual([
      { top: 38, left: 240, width: 640, height: 850 },
      { top: 38, left: 888, width: 540, height: 850 },
    ]);
    expect(bounds!.wellElements).toEqual([viewport, rightPaneWrap]);
  });

  it('collectOpaqueBackdropContainers() includes slots, ancestors, and opaque layout wrappers while protecting composer/controls/cards/owned', () => {
    const rootApp = document.createElement('div');
    rootApp.id = 'root';
    rootApp.style.backgroundColor = 'rgb(12, 13, 18)';
    mockRect(rootApp, { top: 0, left: 0, width: 1440, height: 900 });

    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });

    const opaquePane = document.createElement('div');
    opaquePane.style.backgroundColor = 'rgba(18, 20, 26, 0.95)';
    mockRect(opaquePane, { top: 40, left: 240, width: 600, height: 700 });

    const composer = document.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    composer.style.backgroundColor = 'rgb(24, 27, 36)';
    mockRect(composer, { top: 750, left: 260, width: 560, height: 110 });

    const btn = document.createElement('button');
    btn.style.backgroundColor = 'rgb(91, 140, 255)';
    mockRect(btn, { top: 760, left: 700, width: 200, height: 44 });

    const card = document.createElement('div');
    card.setAttribute('data-testid', 'message-card');
    card.style.backgroundColor = 'rgb(24, 27, 36)';
    mockRect(card, { top: 100, left: 260, width: 500, height: 120 });

    const owned = document.createElement('div');
    owned.setAttribute('data-apogee-owned', '1');
    owned.style.backgroundColor = 'rgb(0, 0, 0)';
    mockRect(owned, { top: 0, left: 0, width: 1440, height: 900 });

    shell.append(opaquePane, composer, btn, card);
    rootApp.appendChild(shell);
    document.body.append(rootApp, owned);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectOpaqueBackdropContainers();
    expect(targets).toContain(rootApp);
    expect(targets).toContain(shell);
    expect(targets).toContain(opaquePane);
    expect(targets).not.toContain(composer);
    expect(targets).not.toContain(btn);
    expect(targets).not.toContain(card);
    expect(targets).not.toContain(owned);
  });

  it('never returns Apogee-owned DOM nodes (#apogee-stage-root, #apogee-plane-well, #apogee-plane-shell, #apogee-console-root, [data-apogee-owned="1"]) as slots, scrim overlays, or backdrop containers', () => {
    const root = document.createElement('div');
    root.id = 'root';

    const apogeeOwnedIds = [
      'apogee-stage-root',
      'apogee-bg-stage',
      'apogee-plane-well',
      'apogee-plane-shell',
      'apogee-console-root',
    ];

    const ownedNodes: HTMLElement[] = [];
    for (const id of apogeeOwnedIds) {
      // Intentionally omit data-apogee-owned="1" on the first variant to ensure ID-level protection too
      const node = document.createElement('div');
      node.id = id;
      node.setAttribute('data-testid', 'conversation-view');
      node.style.backgroundColor = 'rgb(12, 13, 18)';
      node.style.pointerEvents = 'none';
      node.style.position = 'absolute';
      node.style.backgroundImage = 'linear-gradient(to bottom, transparent, #000)';
      mockRect(node, { top: 0, left: 0, width: 1200, height: 80 });
      root.appendChild(node);
      ownedNodes.push(node);
    }

    const attrOwned = document.createElement('div');
    attrOwned.setAttribute('data-apogee-owned', '1');
    attrOwned.setAttribute('data-testid', 'workbench-shell');
    attrOwned.style.backgroundColor = 'rgb(12, 13, 18)';
    mockRect(attrOwned, { top: 0, left: 0, width: 1440, height: 900 });
    root.appendChild(attrOwned);
    ownedNodes.push(attrOwned);

    // Real host viewport + real shell after the owned nodes
    const realShell = document.createElement('div');
    realShell.setAttribute('data-testid', 'workbench-shell');
    mockRect(realShell, { top: 0, left: 0, width: 1440, height: 900 });

    const realVp = document.createElement('div');
    realVp.setAttribute('data-testid', 'conversation-view');
    mockRect(realVp, { top: 40, left: 240, width: 800, height: 800 });

    // Place owned scrim lookalike inside realVp too
    const ownedScrim = document.createElement('div');
    ownedScrim.id = 'apogee-plane-well';
    ownedScrim.style.pointerEvents = 'none';
    ownedScrim.style.position = 'absolute';
    ownedScrim.style.backgroundImage = 'linear-gradient(transparent, #000)';
    mockRect(ownedScrim, { top: 700, left: 240, width: 800, height: 60 });
    realVp.appendChild(ownedScrim);

    realShell.appendChild(realVp);
    root.appendChild(realShell);
    document.body.appendChild(root);

    const adapter = new HostAdapter(document);
    expect(adapter.getSlot('shell')).toBe(realShell);
    expect(adapter.getSlot('conversationViewport')).toBe(realVp);
    expect(ownedNodes).not.toContain(adapter.getSlot('shell'));
    expect(ownedNodes).not.toContain(adapter.getSlot('conversationViewport'));

    const backdrops = adapter.collectOpaqueBackdropContainers();
    for (const node of [...ownedNodes, ownedScrim]) {
      expect(backdrops).not.toContain(node);
    }

    const scrims = adapter.collectStageScrimOverlays();
    expect(scrims).not.toContain(ownedScrim);
    for (const node of ownedNodes) {
      expect(scrims).not.toContain(node);
    }

    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.wellElements).toEqual([realVp]);
  });

  it('collectStageScrimOverlays() collects only empty pointer-events:none gradient scrims and never misclassifies text, interactive elements, or chat cards', () => {
    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 40, left: 240, width: 700, height: 800 });

    const composer = document.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    mockRect(composer, { top: 720, left: 260, width: 660, height: 100 });

    // 1. Valid decorative gradient scrim above composer (empty, pointer-events: none, position: absolute)
    const validScrim = document.createElement('div');
    validScrim.style.pointerEvents = 'none';
    validScrim.style.position = 'absolute';
    validScrim.style.backgroundImage = 'linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.9))';
    mockRect(validScrim, { top: 680, left: 240, width: 700, height: 48 });

    // 2. Interactive gradient overlay (pointer-events: auto) -> MUST NOT collect
    const interactiveOverlay = document.createElement('div');
    interactiveOverlay.style.pointerEvents = 'auto';
    interactiveOverlay.style.position = 'absolute';
    interactiveOverlay.style.backgroundImage = 'linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.9))';
    mockRect(interactiveOverlay, { top: 680, left: 240, width: 700, height: 48 });

    // 3. Visible text node -> MUST NOT collect
    const textOverlay = document.createElement('div');
    textOverlay.style.pointerEvents = 'none';
    textOverlay.style.position = 'absolute';
    textOverlay.style.backgroundImage = 'linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.9))';
    textOverlay.textContent = 'Streaming response...';
    mockRect(textOverlay, { top: 640, left: 240, width: 700, height: 48 });

    // 4. Non-empty element with child element -> MUST NOT collect
    const childOverlay = document.createElement('div');
    childOverlay.style.pointerEvents = 'none';
    childOverlay.style.position = 'absolute';
    childOverlay.style.backgroundImage = 'linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.9))';
    childOverlay.appendChild(document.createElement('span'));
    mockRect(childOverlay, { top: 600, left: 240, width: 700, height: 48 });

    // 5. Regular chat card (even if styled with gradient & pointer-events:none) -> MUST NOT collect
    const chatCard = document.createElement('div');
    chatCard.setAttribute('data-testid', 'message-card');
    chatCard.style.pointerEvents = 'none';
    chatCard.style.position = 'absolute';
    chatCard.style.backgroundImage = 'linear-gradient(to bottom, #111, #222)';
    mockRect(chatCard, { top: 100, left: 260, width: 620, height: 80 });

    // 6. Decorative gradient fade nested INSIDE a chat card -> MUST NOT collect
    const nestedCardFade = document.createElement('div');
    nestedCardFade.style.pointerEvents = 'none';
    nestedCardFade.style.position = 'absolute';
    nestedCardFade.style.backgroundImage = 'linear-gradient(transparent, #111)';
    mockRect(nestedCardFade, { top: 150, left: 260, width: 620, height: 32 });
    const hostCard = document.createElement('div');
    hostCard.setAttribute('data-testid', 'message-card');
    hostCard.appendChild(nestedCardFade);

    // 7. Scrim nested inside composer -> MUST NOT collect
    const composerScrim = document.createElement('div');
    composerScrim.style.pointerEvents = 'none';
    composerScrim.style.position = 'absolute';
    composerScrim.style.backgroundImage = 'linear-gradient(transparent, #111)';
    mockRect(composerScrim, { top: 720, left: 260, width: 660, height: 24 });
    composer.appendChild(composerScrim);

    // 8. Non-positioned static divider with gradient -> MUST NOT collect
    const staticBar = document.createElement('div');
    staticBar.style.pointerEvents = 'none';
    staticBar.style.position = 'static';
    staticBar.style.backgroundImage = 'linear-gradient(to right, #333, #444)';
    mockRect(staticBar, { top: 200, left: 240, width: 700, height: 20 });

    viewport.append(
      validScrim,
      interactiveOverlay,
      textOverlay,
      childOverlay,
      chatCard,
      hostCard,
      composer,
      staticBar
    );
    document.body.appendChild(viewport);

    const adapter = new HostAdapter(document);
    const scrims = adapter.collectStageScrimOverlays();
    expect(scrims).toEqual([validScrim]);
  });

  it('measureZoneABounds() spans full central column including composer region + right sidecar and handles malformed/overlapping DOM rects safely', () => {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });

    // Full central conversation column extends all the way down behind docked/floating composer
    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 38, left: 240, width: 660, height: 850 }); // bottom = 888

    const composer = document.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    mockRect(composer, { top: 740, left: 260, width: 620, height: 120 });
    viewport.appendChild(composer);

    // Right sidecar pane overlapping slightly (by 12px) with viewport
    const sidecar = document.createElement('div');
    sidecar.setAttribute('data-testid', 'sidecar-iframe-slot');
    mockRect(sidecar, { top: 38, left: 888, width: 540, height: 850 });

    shell.append(viewport, sidecar);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.rects).toEqual([
      { top: 38, left: 240, width: 660, height: 850 },
      { top: 38, left: 888, width: 540, height: 850 },
    ]);
    expect(bounds!.composerFloatsOverWell).toBe(true);
    for (const r of bounds!.rects) {
      expect(Number.isFinite(r.top)).toBe(true);
      expect(Number.isFinite(r.left)).toBe(true);
      expect(r.width).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
    }

    // Malformed / throwing / NaN / negative / detached rect on auxiliaryBar must never throw
    Object.defineProperty(sidecar, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: NaN, left: Infinity, width: -10, height: 0, right: 0, bottom: 0, x: 0, y: 0 }),
    });
    const boundsAfterNan = adapter.measureZoneABounds();
    expect(boundsAfterNan).not.toBeNull();
    expect(boundsAfterNan!.rects).toEqual([{ top: 38, left: 240, width: 660, height: 850 }]);

    Object.defineProperty(viewport, 'getBoundingClientRect', {
      configurable: true,
      value: () => {
        throw new Error('Layout crashed');
      },
    });
    sidecar.remove();
    expect(() => adapter.measureZoneABounds()).not.toThrow();
    expect(adapter.measureZoneABounds()).toBeNull();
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

    // dispose() removes ALL registered FontFace instances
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
    // Only the initial /fonts manifest fetch should have occurred; ZERO font file fetches!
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
      // First font resolves immediately, second font hangs until AFTER dispose()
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
        // Deliberately ignore AbortSignal to test worst-case late resolution after dispose()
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
    // Wait a few microtasks so font #1 is already registered and font #2 is blocked in face.load()
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Dispose while font #2 is in-flight in face.load() and font #3 is in-flight in fetch()
    loader.dispose();
    expect(mockFonts.fontSet.size).toBe(0);

    // Now unblock both in-flight promises AFTER dispose()
    slowFaceGate.resolve(mockFonts.constructed[1]);
    slowFontFetch.resolve(makeBinaryResponse(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 7, 7])));

    const result = await loadPromise;
    expect(result).toEqual([]);
    expect(mockFonts.fontSet.size).toBe(0);
    expect(loader.getLoadedFonts()).toEqual([]);

    // Post-dispose loadAll() must be a no-op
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
    // Must not clobber Apogee VF font stacks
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
    // Blank values should not overwrite previously stamped valid values
    applyHostGeometry(host, { radiusPanel: '   ', fontSizeBase: '14px' });

    expect(host.style.getPropertyValue('--ap-radius-panel')).toBe('12px');
    expect(host.style.getPropertyValue('--ap-ctrl-height')).toBe('28px');
    expect(host.style.getPropertyValue('--ap-font-size')).toBe('14px');
  });
});

describe('M1 Adversarial: HostAdapter Zone A CornerRadii, Welcome Fallback, Native Sidecars & Owned Exclusion', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('samples per-corner CornerRadii accurately without bleeding 0px 12px 12px 0px onto left corners, clamped [0, 32] and finite on malformed styles', () => {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'workbench-shell');
    mockRect(shell, { top: 0, left: 0, width: 1920, height: 1080 });

    const vp = document.createElement('div');
    vp.setAttribute('data-testid', 'conversation-view');
    vp.style.borderRadius = '0px';
    mockRect(vp, { top: 46, left: 257, width: 902, height: 1001 });

    const sidecar = document.createElement('div');
    sidecar.setAttribute('data-testid', 'auxiliary-bar');
    sidecar.style.borderRadius = '0px 12px 12px 0px';
    mockRect(sidecar, { top: 46, left: 1159, width: 628, height: 1001 });

    shell.append(vp, sidecar);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.rects).toHaveLength(2);
    expect(bounds!.rectRadii).toEqual([
      { tl: 0, tr: 0, br: 0, bl: 0 },
      { tl: 0, tr: 12, br: 12, bl: 0 },
    ]);

    // Test shorthand fallback (empty individual corner strings) + clamping + malformed tokens
    const origGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      if (el === sidecar) {
        return {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          borderTopLeftRadius: '',
          borderTopRightRadius: '',
          borderBottomRightRadius: '',
          borderBottomLeftRadius: '',
          borderRadius: '0px 48px 18px 0px',
        } as unknown as CSSStyleDeclaration;
      }
      if (el === vp) {
        return {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          borderTopLeftRadius: 'NaNpx',
          borderTopRightRadius: 'Infinitypx',
          borderBottomRightRadius: '-10px',
          borderBottomLeftRadius: '50%',
          borderRadius: '',
        } as unknown as CSSStyleDeclaration;
      }
      return origGetComputedStyle(el);
    });

    const clampedBounds = adapter.measureZoneABounds();
    expect(clampedBounds).not.toBeNull();
    expect(clampedBounds!.rectRadii).toBeDefined();
    for (const r of clampedBounds!.rectRadii!) {
      for (const v of [r.tl, r.tr, r.br, r.bl]) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(32);
      }
    }
    // Sidecar shorthand '0px 48px 18px 0px' clamps 48 -> 32 while keeping tl/bl at 0
    expect(clampedBounds!.rectRadii![1]).toEqual({ tl: 0, tr: 32, br: 18, bl: 0 });
  });

  it('resolves visible .agy-sheet main body below titlebar as Zone A on Welcome / New Conversation when conversation-view is absent', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    mockRect(sheet, { top: 0, left: 257, width: 1530, height: 1047 });

    const header = document.createElement('header');
    mockRect(header, { top: 0, left: 257, width: 1530, height: 46 });

    const welcomeBody = document.createElement('div');
    welcomeBody.style.borderRadius = '12px';
    mockRect(welcomeBody, { top: 46, left: 257, width: 1530, height: 1001 });

    const welcomeHero = document.createElement('div');
    mockRect(welcomeHero, { top: 180, left: 500, width: 800, height: 400 });
    welcomeBody.appendChild(welcomeHero);

    sheet.append(header, welcomeBody);
    document.body.appendChild(sheet);

    const adapter = new HostAdapter(document);
    expect(adapter.getSlot('conversationViewport')).toBeNull();

    const bounds = adapter.measureZoneABounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.rects).toEqual([{ top: 46, left: 257, width: 1530, height: 1001 }]);
    expect(bounds!.rectRadii).toEqual([{ tl: 12, tr: 12, br: 12, bl: 12 }]);
    expect(bounds!.wellElements).toEqual([welcomeBody]);

    // Hidden or undersized .agy-sheet must fall back cleanly to null
    sheet.style.display = 'none';
    expect(adapter.measureZoneABounds()).toBeNull();

    sheet.style.display = '';
    mockRect(sheet, { top: 0, left: 257, width: 180, height: 1047 });
    expect(adapter.measureZoneABounds()).toBeNull();
  });

  it('includes visible native React right-sidecar panes in aux-pane-split and excludes offscreen/clipped/zero-sized sidecars', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    mockRect(sheet, { top: 0, left: 257, width: 1530, height: 1047 }); // right edge = 1787

    const split = document.createElement('div');
    split.setAttribute('data-testid', 'aux-pane-split');
    mockRect(split, { top: 0, left: 257, width: 1530, height: 1047 });

    // Column 0: Welcome main pane (no conversation-view)
    const leftCol = document.createElement('div');
    mockRect(leftCol, { top: 0, left: 257, width: 902, height: 1047 });
    const leftBody = document.createElement('div');
    leftBody.style.borderRadius = '0px';
    mockRect(leftBody, { top: 46, left: 257, width: 902, height: 1001 });
    leftCol.appendChild(leftBody);

    // Column 1: Native React right-sidecar tab (e.g., Review / Terminal / File Viewer, NO iframe)
    const rightCol = document.createElement('div');
    mockRect(rightCol, { top: 0, left: 1159, width: 628, height: 1047 });
    const rightHeader = document.createElement('header');
    mockRect(rightHeader, { top: 0, left: 1159, width: 628, height: 46 });
    const rightBody = document.createElement('div');
    rightBody.style.borderRadius = '0px 12px 12px 0px';
    mockRect(rightBody, { top: 46, left: 1159, width: 628, height: 1001 });
    rightCol.append(rightHeader, rightBody);

    // Stale closed/offscreen iframe slot that should ONLY count when rightCol is visible onscreen
    const staleIframeSlot = document.createElement('div');
    staleIframeSlot.setAttribute('data-testid', 'sidecar-iframe-slot');
    mockRect(staleIframeSlot, { top: 46, left: 1159, width: 628, height: 1001 });

    split.append(leftCol, rightCol);
    sheet.append(split, staleIframeSlot);
    document.body.appendChild(sheet);

    const adapter = new HostAdapter(document);
    const activeBounds = adapter.measureZoneABounds();
    expect(activeBounds).not.toBeNull();
    expect(activeBounds!.rects).toEqual([
      { top: 46, left: 257, width: 902, height: 1001 },
      { top: 46, left: 1159, width: 628, height: 1001 },
    ]);
    expect(activeBounds!.rectRadii).toEqual([
      { tl: 0, tr: 0, br: 0, bl: 0 },
      { tl: 0, tr: 12, br: 12, bl: 0 },
    ]);

    // 1. Slid offscreen beyond .agy-sheet right edge (left >= 1787 - 4) -> excluded (along with stale slot)
    mockRect(rightCol, { top: 0, left: 1790, width: 628, height: 1047 });
    mockRect(rightBody, { top: 46, left: 1790, width: 628, height: 1001 });
    const offscreenBounds = adapter.measureZoneABounds();
    expect(offscreenBounds).not.toBeNull();
    expect(offscreenBounds!.rects).toEqual([{ top: 46, left: 257, width: 902, height: 1001 }]);

    // 2. Clipped past left viewport boundary (left + width <= 4) -> excluded
    mockRect(rightCol, { top: 0, left: -700, width: 628, height: 1047 });
    const leftClipped = adapter.measureZoneABounds();
    expect(leftClipped!.rects).toEqual([{ top: 46, left: 257, width: 902, height: 1001 }]);

    // 3. Zero-sized -> excluded
    mockRect(rightCol, { top: 0, left: 1159, width: 0, height: 1047 });
    const zeroSized = adapter.measureZoneABounds();
    expect(zeroSized!.rects).toEqual([{ top: 46, left: 257, width: 902, height: 1001 }]);

    // 4. Hidden -> excluded
    mockRect(rightCol, { top: 0, left: 1159, width: 628, height: 1047 });
    rightCol.style.display = 'none';
    const hiddenRight = adapter.measureZoneABounds();
    expect(hiddenRight!.rects).toEqual([{ top: 46, left: 257, width: 902, height: 1001 }]);
  });

  it('never returns Apogee-owned elements from ANY slot, anchor, backdrop, chrome-patch, scrim, or surface-card collector', () => {
    const ownedSpecs: Array<{ id?: string; attr?: boolean }> = [
      { attr: true },
      { id: 'apogee-stage-root' },
      { id: 'apogee-bg-stage' },
      { id: 'apogee-plane-well' },
      { id: 'apogee-plane-shell' },
      { id: 'apogee-console-root' },
    ];

    const ownedNodes: HTMLElement[] = [];
    const sidebar = document.createElement('aside');
    sidebar.setAttribute('data-testid', 'sidebar-split');
    mockRect(sidebar, { top: 46, left: 0, width: 257, height: 900 });

    const viewport = document.createElement('div');
    viewport.setAttribute('data-testid', 'conversation-view');
    mockRect(viewport, { top: 46, left: 257, width: 900, height: 900 });

    for (const spec of ownedSpecs) {
      const wrap = document.createElement('div');
      if (spec.id) wrap.id = spec.id;
      if (spec.attr) wrap.setAttribute('data-apogee-owned', '1');
      wrap.setAttribute('data-testid', 'workbench-shell');
      wrap.style.backgroundColor = 'rgb(12, 13, 18)';
      mockRect(wrap, { top: 0, left: 0, width: 1440, height: 900 });

      const fakeToolbar = document.createElement('div');
      fakeToolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
      const fakeMore = document.createElement('button');
      fakeMore.setAttribute('data-testid', 'titlebar-more-actions');
      fakeToolbar.appendChild(fakeMore);

      const fakeChromePatch = document.createElement('div');
      fakeChromePatch.className = 'bg-sidebar';
      fakeChromePatch.setAttribute('data-testid', 'project-header');
      fakeChromePatch.style.backgroundColor = 'rgb(20, 22, 28)';

      const fakeMaxBtn = document.createElement('button');
      fakeMaxBtn.setAttribute('data-testid', 'toggle-maximize-pane');
      const fakeMaxWrap = document.createElement('div');
      fakeMaxWrap.style.backgroundColor = 'rgb(20, 22, 28)';
      fakeMaxWrap.appendChild(fakeMaxBtn);

      const fakeCard = document.createElement('div');
      fakeCard.className = 'surface-composer-card o2-card';
      fakeCard.setAttribute('data-testid', 'message-card');

      const fakeScrim = document.createElement('div');
      fakeScrim.style.pointerEvents = 'none';
      fakeScrim.style.position = 'absolute';
      fakeScrim.style.backgroundImage = 'linear-gradient(transparent, #000)';
      mockRect(fakeScrim, { top: 800, left: 257, width: 900, height: 48 });

      wrap.append(fakeToolbar, fakeChromePatch, fakeMaxWrap, fakeCard, fakeScrim);
      document.body.appendChild(wrap);
      ownedNodes.push(wrap, fakeToolbar, fakeMore, fakeChromePatch, fakeMaxWrap, fakeMaxBtn, fakeCard, fakeScrim);
    }

    // Real host elements placed AFTER owned traps
    const realToolbar = document.createElement('div');
    realToolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const realMore = document.createElement('button');
    realMore.setAttribute('data-testid', 'titlebar-more-actions');
    realToolbar.appendChild(realMore);

    document.body.append(sidebar, viewport, realToolbar);

    const adapter = new HostAdapter(document);
    expect(adapter.getTitleBarActionAnchor()).toBe(realToolbar);
    expect(ownedNodes).not.toContain(adapter.getSlot('shell'));

    const backdrops = adapter.collectOpaqueBackdropContainers();
    const chromePatches = adapter.collectOpaqueChromePatches();
    const scrims = adapter.collectStageScrimOverlays();
    const cardsPrimary = adapter.collectElevatedSurfaceCards('primary');
    const cardsSub = adapter.collectElevatedSurfaceCards('sub-panel');
    const zoneA = adapter.measureZoneABounds();

    for (const owned of ownedNodes) {
      expect(backdrops).not.toContain(owned);
      expect(chromePatches).not.toContain(owned);
      expect(scrims).not.toContain(owned);
      expect(cardsPrimary).not.toContain(owned);
      expect(cardsSub).not.toContain(owned);
      expect(zoneA?.wellElements ?? []).not.toContain(owned);
    }
  });
});

describe('M1 Adversarial: HostAdapter Collectors, Portals, Window Controls & Owned Isolation', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  const OWNED_MARKERS: ReadonlyArray<{ id?: string; attr?: boolean }> = [
    { attr: true },
    { id: 'apogee-stage-root' },
    { id: 'apogee-bg-stage' },
    { id: 'apogee-plane-well' },
    { id: 'apogee-plane-shell' },
    { id: 'apogee-console-root' },
  ];

  it('collectBackdropRootBlockers() & collectRowMaskOverlays() collect valid host targets and exclude unmasked, hidden, and Apogee-owned nodes', () => {
    const maskedList = document.createElement('div');
    maskedList.setAttribute('data-testid', 'conversation-list-sidebar');
    maskedList.style.maskImage = 'linear-gradient(black 80%, transparent)';

    const unmaskedList = document.createElement('div');
    unmaskedList.setAttribute('data-testid', 'conversation-list-sidebar');
    unmaskedList.style.maskImage = 'none';

    const hiddenMaskedList = document.createElement('div');
    hiddenMaskedList.setAttribute('data-testid', 'conversation-list-sidebar');
    hiddenMaskedList.style.maskImage = 'linear-gradient(black, transparent)';
    hiddenMaskedList.style.display = 'none';

    const alreadyUnblockedList = document.createElement('div');
    alreadyUnblockedList.setAttribute('data-testid', 'conversation-list-sidebar');
    alreadyUnblockedList.setAttribute('data-apogee-backdrop-unblock', '1');

    const sidebarRow = document.createElement('div');
    sidebarRow.setAttribute('data-testid', 'conversation-row-sidebar');
    const rowActions = document.createElement('div');
    rowActions.className = 'agy-row-actions';
    const rowShortcutClass = document.createElement('div');
    rowShortcutClass.className = 'agy-row-shortcut-badge';
    const rowShortcutTid = document.createElement('div');
    rowShortcutTid.setAttribute('data-testid', 'sidebar-row-shortcut-badge');
    sidebarRow.append(rowActions, rowShortcutClass, rowShortcutTid);

    const historyRow = document.createElement('div');
    historyRow.setAttribute('data-testid', 'conversation-row-history');
    const historyActions = document.createElement('div');
    historyActions.className = 'agy-row-actions';
    historyRow.appendChild(historyActions);

    const strayActions = document.createElement('div');
    strayActions.className = 'agy-row-actions';

    const ownedTraps: HTMLElement[] = [];
    for (const marker of OWNED_MARKERS) {
      const container = document.createElement('div');
      if (marker.attr) container.setAttribute('data-apogee-owned', '1');
      if (marker.id) container.id = marker.id;

      const ownedList = document.createElement('div');
      ownedList.setAttribute('data-testid', 'conversation-list-sidebar');
      ownedList.style.maskImage = 'linear-gradient(black, transparent)';
      ownedList.setAttribute('data-apogee-backdrop-unblock', '1');

      const ownedRow = document.createElement('div');
      ownedRow.setAttribute('data-testid', 'conversation-row-sidebar');
      const ownedAct = document.createElement('div');
      ownedAct.className = 'agy-row-actions';
      const ownedBadge = document.createElement('div');
      ownedBadge.className = 'agy-row-shortcut-badge';
      ownedRow.append(ownedAct, ownedBadge);

      container.append(ownedList, ownedRow);
      document.body.appendChild(container);
      ownedTraps.push(container, ownedList, ownedRow, ownedAct, ownedBadge);
    }

    document.body.append(
      maskedList,
      unmaskedList,
      hiddenMaskedList,
      alreadyUnblockedList,
      sidebarRow,
      historyRow,
      strayActions
    );

    const adapter = new HostAdapter(document);
    const blockers = adapter.collectBackdropRootBlockers();
    expect(blockers).toContain(maskedList);
    expect(blockers).toContain(alreadyUnblockedList);
    expect(blockers).not.toContain(unmaskedList);
    expect(blockers).not.toContain(hiddenMaskedList);

    const rowMasks = adapter.collectRowMaskOverlays();
    expect(rowMasks).toContain(rowActions);
    expect(rowMasks).toContain(rowShortcutClass);
    expect(rowMasks).toContain(rowShortcutTid);
    expect(rowMasks).toContain(historyActions);
    expect(rowMasks).not.toContain(strayActions);

    for (const trap of ownedTraps) {
      expect(blockers).not.toContain(trap);
      expect(rowMasks).not.toContain(trap);
    }
  });

  it('collectOpaqueChromePatches() clears opaque window-controls-reserve & custom-window-controls containers without touching window-control buttons', () => {
    const reserve = document.createElement('div');
    reserve.setAttribute('data-testid', 'window-controls-reserve');
    reserve.style.backgroundColor = 'rgb(18, 20, 26)';

    const reserveInnerWrap = document.createElement('div');
    reserveInnerWrap.style.backgroundColor = 'rgb(22, 24, 30)';
    reserve.appendChild(reserveInnerWrap);

    const customControls = document.createElement('div');
    customControls.setAttribute('data-testid', 'custom-window-controls');
    customControls.style.backgroundColor = 'rgba(18, 20, 26, 0.95)';

    const minBtn = document.createElement('button');
    minBtn.setAttribute('data-testid', 'window-control-minimize');
    minBtn.style.backgroundColor = 'rgb(40, 44, 52)';

    const maxBtn = document.createElement('button');
    maxBtn.setAttribute('data-testid', 'window-control-maximize');
    maxBtn.style.backgroundColor = 'rgb(40, 44, 52)';

    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('data-testid', 'window-control-close');
    closeBtn.style.backgroundColor = 'rgb(232, 17, 35)';

    const btnWrapper = document.createElement('div');
    btnWrapper.style.backgroundColor = 'rgb(18, 20, 26)';
    btnWrapper.append(minBtn, maxBtn, closeBtn);
    customControls.appendChild(btnWrapper);

    // Direct child buttons inside custom-window-controls too
    const directCloseBtn = document.createElement('button');
    directCloseBtn.setAttribute('data-testid', 'window-control-close');
    directCloseBtn.style.backgroundColor = 'rgb(232, 17, 35)';
    customControls.appendChild(directCloseBtn);

    // Transparent reserve without data-apogee-chrome-clear should NOT be included
    const transparentReserve = document.createElement('div');
    transparentReserve.setAttribute('data-testid', 'window-controls-reserve');
    transparentReserve.style.backgroundColor = 'transparent';

    // Owned window controls trap
    const ownedShell = document.createElement('div');
    ownedShell.id = 'apogee-console-root';
    const ownedReserve = document.createElement('div');
    ownedReserve.setAttribute('data-testid', 'window-controls-reserve');
    ownedReserve.style.backgroundColor = 'rgb(0, 0, 0)';
    ownedShell.appendChild(ownedReserve);

    document.body.append(reserve, customControls, transparentReserve, ownedShell);

    const adapter = new HostAdapter(document);
    const patches = adapter.collectOpaqueChromePatches();

    expect(patches).toContain(reserve);
    expect(patches).toContain(reserveInnerWrap);
    expect(patches).toContain(customControls);
    expect(patches).toContain(btnWrapper);

    expect(patches).not.toContain(minBtn);
    expect(patches).not.toContain(maxBtn);
    expect(patches).not.toContain(closeBtn);
    expect(patches).not.toContain(directCloseBtn);
    expect(patches).not.toContain(transparentReserve);
    expect(patches).not.toContain(ownedShell);
    expect(patches).not.toContain(ownedReserve);
  });

  it('collectElevatedSurfacePopovers() & getPortalObservationRoots() return nested menus and portal roots while excluding hidden & Apogee-owned nodes', () => {
    const basePortal = document.createElement('div');
    basePortal.setAttribute('data-base-ui-portal', '');

    const outerMenu = document.createElement('div');
    outerMenu.setAttribute('role', 'menu');
    // Simulate static menu already stamped in a prior pass whose CSS flipped position to relative
    outerMenu.setAttribute('data-apogee-popover-static', '1');
    outerMenu.style.position = 'relative';

    const childSubmenu = document.createElement('div');
    childSubmenu.setAttribute('role', 'menu');
    // Static positioning by default

    const hiddenSubmenu = document.createElement('div');
    hiddenSubmenu.setAttribute('role', 'menu');
    hiddenSubmenu.style.display = 'none';

    outerMenu.append(childSubmenu, hiddenSubmenu);
    basePortal.appendChild(outerMenu);

    const radixPortal = document.createElement('div');
    radixPortal.setAttribute('data-radix-portal', '');
    const listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    listbox.style.position = 'fixed';
    radixPortal.appendChild(listbox);

    const floatingPortal = document.createElement('div');
    floatingPortal.setAttribute('data-floating-ui-portal', '');

    const modalRoot = document.createElement('div');
    modalRoot.setAttribute('data-testid', 'modal-root');

    const ownedNodes: HTMLElement[] = [];
    for (const marker of OWNED_MARKERS) {
      const ownedPortal = document.createElement('div');
      if (marker.attr) ownedPortal.setAttribute('data-apogee-owned', '1');
      if (marker.id) ownedPortal.id = marker.id;
      ownedPortal.setAttribute('data-base-ui-portal', '');

      const ownedMenu = document.createElement('div');
      ownedMenu.setAttribute('role', 'menu');
      const ownedModal = document.createElement('div');
      ownedModal.setAttribute('data-testid', 'modal-root');
      ownedPortal.append(ownedMenu, ownedModal);
      document.body.appendChild(ownedPortal);
      ownedNodes.push(ownedPortal, ownedMenu, ownedModal);
    }

    document.body.append(basePortal, radixPortal, floatingPortal, modalRoot);

    const adapter = new HostAdapter(document);
    const popovers = adapter.collectElevatedSurfacePopovers();
    const popoverEls = popovers.map((p) => p.el);

    expect(popoverEls).toContain(outerMenu);
    expect(popoverEls).toContain(childSubmenu);
    expect(popoverEls).toContain(listbox);
    expect(popoverEls).not.toContain(hiddenSubmenu);

    expect(popovers.find((p) => p.el === outerMenu)?.isStatic).toBe(true);
    expect(popovers.find((p) => p.el === childSubmenu)?.isStatic).toBe(true);
    expect(popovers.find((p) => p.el === listbox)?.isStatic).toBe(false);

    const portalRoots = adapter.getPortalObservationRoots();
    expect(portalRoots).toContain(basePortal);
    expect(portalRoots).toContain(radixPortal);
    expect(portalRoots).toContain(floatingPortal);
    expect(portalRoots).toContain(modalRoot);

    for (const owned of ownedNodes) {
      expect(popoverEls).not.toContain(owned);
      expect(portalRoots).not.toContain(owned);
    }
  });

  it('collectElevatedSurfaceCards() includes .o2-th.done in sub-panel mode, handles primary card exclusions, and rejects Apogee-owned cards', () => {
    // Sub-panel Swarm cards including completed .o2-th.done
    const thDone = document.createElement('section');
    thDone.className = 'o2-th done';
    const thRunning = document.createElement('section');
    thRunning.className = 'o2-th running';
    const goal = document.createElement('section');
    goal.className = 'o2-goal';
    const thDoneHidden = document.createElement('section');
    thDoneHidden.className = 'o2-th done';
    thDoneHidden.style.opacity = '0';

    const ownedDoneWrap = document.createElement('div');
    ownedDoneWrap.id = 'apogee-stage-root';
    const ownedDone = document.createElement('section');
    ownedDone.className = 'o2-th done';
    ownedDoneWrap.appendChild(ownedDone);

    document.body.append(thDone, thRunning, goal, thDoneHidden, ownedDoneWrap);

    const adapter = new HostAdapter(document);
    const subCards = adapter.collectElevatedSurfaceCards('sub-panel');
    expect(subCards).toContain(thDone);
    expect(subCards).toContain(thRunning);
    expect(subCards).toContain(goal);
    expect(subCards).not.toContain(thDoneHidden);
    expect(subCards).not.toContain(ownedDone);

    // Primary cards: unselected rows excluded, outer user-message with inner bubble excluded
    document.body.replaceChildren();
    const selectedRow = document.createElement('div');
    selectedRow.setAttribute('data-testid', 'conversation-row-sidebar');
    selectedRow.setAttribute('data-selected', 'true');
    const unselectedRow = document.createElement('div');
    unselectedRow.setAttribute('data-testid', 'conversation-row-sidebar');

    const outerUserMsg = document.createElement('div');
    outerUserMsg.setAttribute('data-testid', 'user-message');
    const innerBubble = document.createElement('div');
    innerBubble.setAttribute('data-testid', 'user-message-bubble');
    outerUserMsg.appendChild(innerBubble);

    const plainUserMsg = document.createElement('div');
    plainUserMsg.setAttribute('data-testid', 'user-message');

    document.body.append(selectedRow, unselectedRow, outerUserMsg, plainUserMsg);
    const primaryCards = adapter.collectElevatedSurfaceCards('primary');
    expect(primaryCards).toContain(selectedRow);
    expect(primaryCards).toContain(innerBubble);
    expect(primaryCards).toContain(plainUserMsg);
    expect(primaryCards).not.toContain(unselectedRow);
    expect(primaryCards).not.toContain(outerUserMsg);
  });
});
