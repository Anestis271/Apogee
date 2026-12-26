import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOptics from '../index';
import {
  createThemeOpticsHarness,
  flushMicrotasks,
  installManualRaf,
  installMockCanvasContexts,
  makeDefaultConfig,
  mockRect,
  setViewportSize,
  type RafController,
  type ThemeOpticsHarness,
} from './_harness';

const STAMP_ATTR = 'data-apogee-sidebar-sticky-clear';

function el(
  tag: string,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendStyle(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

function buildWorkbenchDom(): {
  root: HTMLElement;
  insetShell: HTMLElement;
  sidebarSplit: HTMLElement;
  sidebarPane: HTMLElement;
  mainPane: HTMLElement;
  sheet: HTMLElement;
  auxSplit: HTMLElement;
} {
  const root = el('div', { id: 'root' });
  const insetShell = el('div', { class: 'agy-inset-shell' });
  const sidebarSplit = el('div', { 'data-testid': 'sidebar-split' });
  const sidebarPane = el('div', { class: 'bg-sidebar' });
  const mainPane = el('div', { class: 'main-pane' });
  const sheet = el('div', { class: 'agy-sheet' });
  const auxSplit = el('div', { 'data-testid': 'aux-pane-split' });
  const auxPrimary = el('div', { class: 'aux-primary' });
  const auxSide = el('div', { class: 'aux-side' });
  auxSplit.append(auxPrimary, auxSide);
  sheet.appendChild(auxSplit);
  mainPane.appendChild(sheet);
  sidebarSplit.append(sidebarPane, mainPane);
  insetShell.appendChild(sidebarSplit);
  root.appendChild(insetShell);
  document.body.appendChild(root);

  mockRect(insetShell, { top: 0, left: 0, width: 1440, height: 900 });
  mockRect(sidebarSplit, { top: 40, left: 0, width: 1440, height: 860 });
  mockRect(sidebarPane, { top: 40, left: 0, width: 260, height: 860 });
  mockRect(sheet, { top: 40, left: 260, width: 1180, height: 860 });
  return { root, insetShell, sidebarSplit, sidebarPane, mainPane, sheet, auxSplit };
}

function resetDocument(): void {
  document.head.replaceChildren();
  document.body.replaceChildren();
  for (const attr of Array.from(document.documentElement.attributes)) {
    document.documentElement.removeAttribute(attr.name);
  }
  document.documentElement.removeAttribute('style');
}

describe('theme-optics sidebar sticky-clear integration (adversarial black-box)', () => {
  let restoreCanvas: (() => void) | null = null;
  let raf: RafController | null = null;
  let harness: ThemeOpticsHarness | null = null;
  let ac: AbortController | null = null;

  beforeEach(() => {
    resetDocument();
    clearSoftGlassModuleCaches();
    setViewportSize(1440, 900, 1);
    restoreCanvas = installMockCanvasContexts();
    raf = installManualRaf();
  });

  afterEach(() => {
    ac?.abort();
    ac = null;
    harness?.dispose();
    harness = null;
    raf?.restore();
    raf = null;
    restoreCanvas?.();
    restoreCanvas = null;
    clearSoftGlassModuleCaches();
    vi.restoreAllMocks();
    resetDocument();
  });

  async function mountPlugin(
    config = makeDefaultConfig()
  ): Promise<{ harness: ThemeOpticsHarness; ac: AbortController }> {
    harness = createThemeOpticsHarness({ config });
    ac = new AbortController();
    await themeOptics.mount(harness.ctx, ac.signal);
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();
    return { harness, ac };
  }

  it('stamps all docked sticky header variants atomically on Frame-0 BEFORE rAF flush and retains them without flip-flop after rAF reconciliation', async () => {
    const { sidebarPane } = buildWorkbenchDom();
    await mountPlugin();

    const bgSticky = el('div', { class: 'bg-sidebar sticky' }, 'Docked Sticky');
    const twOnlySticky = el('div', { class: 'sticky bg-sidebar/95' }, 'TW Alpha Sticky');
    const transparentWrap = el('div', { class: 'sticky' });
    const staticBgChild = el('div', { class: 'bg-sidebar' }, 'Static Child');
    transparentWrap.appendChild(staticBgChild);
    const inlineSticky = el('div', { style: 'position: sticky' }, 'Inline Sticky');
    const projectSticky = el('button', {
      'data-testid': 'project-header',
      class: 'sticky',
    });

    const stampHistory: Array<{ target: HTMLElement; val: string | null }> = [];
    const attrWatcher = new MutationObserver((records) => {
      for (const rec of records) {
        if (rec.type === 'attributes' && rec.attributeName === STAMP_ATTR) {
          const t = rec.target as HTMLElement;
          stampHistory.push({ target: t, val: t.getAttribute(STAMP_ATTR) });
        }
      }
    });
    for (const node of [bgSticky, twOnlySticky, transparentWrap, inlineSticky, projectSticky]) {
      attrWatcher.observe(node, { attributes: true, attributeFilter: [STAMP_ATTR] });
    }

    // Dynamic mount into docked sidebar
    sidebarPane.append(bgSticky, twOnlySticky, transparentWrap, inlineSticky, projectSticky);

    // Frame-0 check: strictly BEFORE any rAF fires
    await flushMicrotasks();
    expect(bgSticky.getAttribute(STAMP_ATTR)).toBe('1');
    expect(twOnlySticky.getAttribute(STAMP_ATTR)).toBe('1');
    expect(transparentWrap.getAttribute(STAMP_ATTR)).toBe('1');
    expect(inlineSticky.getAttribute(STAMP_ATTR)).toBe('1');
    expect(projectSticky.getAttribute(STAMP_ATTR)).toBe('1');
    expect(staticBgChild.hasAttribute(STAMP_ATTR)).toBe(false);

    // Flush rAF reconciliation & verify stability (zero flip-flop)
    raf!.flushAll();
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();
    attrWatcher.disconnect();

    for (const node of [bgSticky, twOnlySticky, transparentWrap, inlineSticky, projectSticky]) {
      expect(node.getAttribute(STAMP_ATTR)).toBe('1');
    }
    expect(staticBgChild.hasAttribute(STAMP_ATTR)).toBe(false);
    // Must never have been unstamped (null) during reconciliation
    expect(stampHistory.filter((entry) => entry.val === null)).toEqual([]);
  });

  it('stamps sticky headers on Frame-0 across collapsed peek/floating sidebars mounted in .agy-inset-shell, document.body, and an existing [data-base-ui-portal]', async () => {
    const { insetShell } = buildWorkbenchDom();
    const existingPortal = el('div', { 'data-base-ui-portal': '' });
    document.body.appendChild(existingPortal);

    await mountPlugin();

    // 1. Peek drawer as sibling under .agy-inset-shell
    const shellPeek = el('div', { role: 'navigation', class: 'bg-sidebar' });
    const shellPeekHeader = el('div', { class: 'sticky bg-sidebar/95' }, 'Shell Peek');
    const shellPeekProject = el('button', {
      'data-testid': 'project-header',
      style: 'position: sticky',
    });
    shellPeek.append(shellPeekHeader, shellPeekProject);

    // 2. Peek drawer as direct child of document.body
    const bodyPeek = el('nav', { class: 'bg-sidebar' });
    const bodyPeekWrap = el('div', { class: 'sticky' });
    const bodyPeekInner = el('div', { class: 'bg-sidebar' });
    bodyPeekWrap.appendChild(bodyPeekInner);
    bodyPeek.appendChild(bodyPeekWrap);

    // 3. Peek drawer inside an ALREADY-EXISTING [data-base-ui-portal]
    const portalPeek = el('aside', { 'data-testid': 'peek-sidebar-drawer' });
    const portalPeekHeader = el('div', { class: 'bg-sidebar sticky' }, 'Portal Peek');
    const portalPeekInline = el('div', { style: 'position: sticky' }, 'Portal Inline');
    portalPeek.append(portalPeekHeader, portalPeekInline);

    insetShell.appendChild(shellPeek);
    document.body.appendChild(bodyPeek);
    existingPortal.appendChild(portalPeek);

    // Frame-0 BEFORE rAF flush
    await flushMicrotasks();
    expect(shellPeekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(shellPeekProject.getAttribute(STAMP_ATTR)).toBe('1');
    expect(bodyPeekWrap.getAttribute(STAMP_ATTR)).toBe('1');
    expect(portalPeekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(portalPeekInline.getAttribute(STAMP_ATTR)).toBe('1');
    // Outer peek containers & static inner child stay unstamped
    expect(shellPeek.hasAttribute(STAMP_ATTR)).toBe(false);
    expect(bodyPeek.hasAttribute(STAMP_ATTR)).toBe(false);
    expect(bodyPeekInner.hasAttribute(STAMP_ATTR)).toBe(false);
    expect(portalPeek.hasAttribute(STAMP_ATTR)).toBe(false);

    // Survives rAF reconciliation
    raf!.flushAll();
    await flushMicrotasks();
    expect(shellPeekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(shellPeekProject.getAttribute(STAMP_ATTR)).toBe('1');
    expect(bodyPeekWrap.getAttribute(STAMP_ATTR)).toBe('1');
    expect(portalPeekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(portalPeekInline.getAttribute(STAMP_ATTR)).toBe('1');
  });

  it('still stamps newly mounted sticky headers on Frame-0 during active aux-pane-split maximizing and restoring transitions', async () => {
    const { insetShell, sidebarPane, auxSplit } = buildWorkbenchDom();
    await mountPlugin();

    for (const phase of ['maximizing', 'restoring'] as const) {
      auxSplit.setAttribute('data-split-transition', phase);
      await flushMicrotasks();

      const dockedHeader = el('div', { class: 'sticky bg-sidebar' }, `Docked-${phase}`);
      sidebarPane.appendChild(dockedHeader);

      const peekDrawer = el('nav', { class: 'bg-sidebar' });
      const peekHeader = el('div', { style: 'position: sticky' }, `Peek-${phase}`);
      peekDrawer.appendChild(peekHeader);
      insetShell.appendChild(peekDrawer);

      // Frame-0 BEFORE rAF flush while split transition is STILL active
      await flushMicrotasks();
      expect(dockedHeader.getAttribute(STAMP_ATTR)).toBe('1');
      expect(peekHeader.getAttribute(STAMP_ATTR)).toBe('1');

      // End transition and reconcile
      auxSplit.removeAttribute('data-split-transition');
      await flushMicrotasks();
      raf!.flushAll();
      await flushMicrotasks();

      expect(dockedHeader.getAttribute(STAMP_ATTR)).toBe('1');
      expect(peekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    }
  });

  it('handles dynamic class/style mutations on already-mounted docked and dynamically-mounted peek sidebar headers with zero childList churn and without full-document scans', async () => {
    appendStyle(`
      .late-computed-sticky { position: sticky; top: 0; }
    `);
    const { insetShell, sidebarPane } = buildWorkbenchDom();

    const dockedTwTarget = el('div', { class: 'header-a' }, 'Docked TW');
    const dockedInlineTarget = el('div', { class: 'header-b' }, 'Docked Inline');
    const dockedComputedBg = el('div', { class: 'bg-sidebar' }, 'Docked Computed BG');
    const dockedComputedProj = el('button', { 'data-testid': 'project-header' }, 'Docked Proj');
    sidebarPane.append(dockedTwTarget, dockedInlineTarget, dockedComputedBg, dockedComputedProj);

    const { harness: h } = await mountPlugin();

    // Also mount a peek sidebar dynamically AFTER plugin mount, with non-sticky headers inside
    const dynamicPeek = el('div', { role: 'navigation', class: 'bg-sidebar' });
    const peekTwTarget = el('div', { class: 'peek-header-a' }, 'Peek TW');
    const peekComputedBg = el('div', { class: 'bg-sidebar' }, 'Peek Computed BG');
    dynamicPeek.append(peekTwTarget, peekComputedBg);
    insetShell.appendChild(dynamicPeek);
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    // Confirm none are stamped before attribute mutations
    for (const node of [
      dockedTwTarget,
      dockedInlineTarget,
      dockedComputedBg,
      dockedComputedProj,
      peekTwTarget,
      peekComputedBg,
    ]) {
      expect(node.hasAttribute(STAMP_ATTR)).toBe(false);
    }

    const fullGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
    const fullScrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
    const fullCodeSpy = vi.spyOn(h.host, 'collectCodeBlockChrome');
    const fullViewerSpy = vi.spyOn(h.host, 'collectViewerChromeTargets');

    // 1. Direct .sticky / inline style="position: sticky" attribute mutations (ZERO childList)
    dockedTwTarget.classList.add('sticky');
    dockedInlineTarget.style.position = 'sticky';
    peekTwTarget.classList.add('sticky');

    await flushMicrotasks();
    expect(dockedTwTarget.getAttribute(STAMP_ATTR)).toBe('1');
    expect(dockedInlineTarget.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekTwTarget.getAttribute(STAMP_ATTR)).toBe('1');
    expect(fullGlassSpy).not.toHaveBeenCalled();

    // 2. Custom computed-sticky class toggled onto .bg-sidebar / project-header candidates (ZERO childList)
    dockedComputedBg.classList.add('late-computed-sticky');
    dockedComputedProj.classList.add('late-computed-sticky');
    peekComputedBg.classList.add('late-computed-sticky');

    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    expect(dockedComputedBg.getAttribute(STAMP_ATTR)).toBe('1');
    expect(dockedComputedProj.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekComputedBg.getAttribute(STAMP_ATTR)).toBe('1');

    // Lightweight rescan must NOT have triggered full schedulePrimarySync() collectors
    expect({
      collectSoftGlassTargets: fullGlassSpy.mock.calls.length,
      collectStageScrimOverlays: fullScrimSpy.mock.calls.length,
      collectCodeBlockChrome: fullCodeSpy.mock.calls.length,
      collectViewerChromeTargets: fullViewerSpy.mock.calls.length,
    }).toEqual({
      collectSoftGlassTargets: 0,
      collectStageScrimOverlays: 0,
      collectCodeBlockChrome: 0,
      collectViewerChromeTargets: 0,
    });
  });

  it('ignores unrelated hover/spinner class & style churn in sidebar and .agy-sheet without triggering full sync or sticky rescans', async () => {
    const { sidebarPane, sheet } = buildWorkbenchDom();

    const regularBtn = el('button', { class: 'sidebar-item' }, 'Item');
    const spinner = el('span', { class: 'icon' });
    const row = el('div', { 'data-testid': 'conversation-row-sidebar', class: 'row' }, 'Chat');
    const newConvBtn = el('button', { 'data-testid': 'new-conversation-button' }, 'New');
    sidebarPane.append(regularBtn, spinner, row, newConvBtn);

    const sheetStickyCandidate = el('div', { class: 'bg-sidebar conv-header' }, 'Conv');
    const sheetMsg = el('div', { class: 'msg-row' }, 'Message');
    sheet.append(sheetStickyCandidate, sheetMsg);

    const { harness: h } = await mountPlugin();

    const fullGlassSpy = vi.spyOn(h.host, 'collectSoftGlassTargets');
    const fullScrimSpy = vi.spyOn(h.host, 'collectStageScrimOverlays');
    const fullCodeSpy = vi.spyOn(h.host, 'collectCodeBlockChrome');
    const fullViewerSpy = vi.spyOn(h.host, 'collectViewerChromeTargets');
    const stickyCollectSpy = vi.spyOn(h.host, 'collectSidebarStickyHeaders');

    // Heavy unrelated class/style churn in sidebar + Region B (.agy-sheet)
    for (let i = 0; i < 15; i += 1) {
      regularBtn.classList.toggle('hovered');
      regularBtn.style.opacity = i % 2 === 0 ? '0.9' : '1';
      spinner.classList.toggle('animate-spin');
      spinner.style.transform = `rotate(${i * 24}deg)`;
      row.classList.toggle('bg-muted');
      newConvBtn.classList.toggle('sticky');
      sheetMsg.classList.toggle('highlighted');
      sheetMsg.style.opacity = i % 2 === 0 ? '0.8' : '1';
    }
    // Even toggling literal .sticky & inline sticky inside .agy-sheet must NEVER spill over
    sheetStickyCandidate.classList.add('sticky');
    sheetStickyCandidate.style.position = 'sticky';

    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    for (const untouched of [regularBtn, spinner, row, newConvBtn, sheetStickyCandidate, sheetMsg]) {
      expect(untouched.hasAttribute(STAMP_ATTR)).toBe(false);
    }
    expect(fullGlassSpy).not.toHaveBeenCalled();
    expect(fullScrimSpy).not.toHaveBeenCalled();
    expect(fullCodeSpy).not.toHaveBeenCalled();
    expect(fullViewerSpy).not.toHaveBeenCalled();
    expect(stickyCollectSpy).not.toHaveBeenCalled();
  });

  it('strictly isolates .agy-sheet, dialogs, Settings modal sidebar, owned elements, active browser holes, accents, and outer sidebar roots across initial, childList, and attribute paths', async () => {
    const { sidebarPane, sheet } = buildWorkbenchDom();

    // Pre-existing forbidden targets
    const sheetHeader = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
    sheet.appendChild(sheetHeader);

    const dialog = el('div', { role: 'dialog' });
    const dialogNav = el('nav', { class: 'bg-sidebar' });
    const dialogHeader = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
    dialogNav.appendChild(dialogHeader);
    dialog.appendChild(dialogNav);
    document.body.appendChild(dialog);

    const alertDialog = el('div', { role: 'alertdialog' });
    const alertNav = el('nav', { class: 'bg-sidebar' });
    const alertHeader = el('div', { class: 'sticky bg-sidebar' });
    alertNav.appendChild(alertHeader);
    alertDialog.appendChild(alertNav);
    document.body.appendChild(alertDialog);

    const modalShell = el('div', { 'data-modal-shell': '' });
    const modalNav = el('nav', { class: 'bg-sidebar' });
    const modalHeader = el('div', { class: 'sticky bg-sidebar' });
    modalNav.appendChild(modalHeader);
    modalShell.appendChild(modalNav);
    document.body.appendChild(modalShell);

    const settingsModal = el('div', { class: 'agy-dialog settings-modal-container' });
    const settingsSidebar = el('aside', { 'data-testid': 'settings-sidebar', class: 'bg-sidebar' });
    const settingsHeader = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
    settingsSidebar.appendChild(settingsHeader);
    settingsModal.appendChild(settingsSidebar);
    document.body.appendChild(settingsModal);

    const ownedContainer = el('div', { 'data-apogee-owned': '1' });
    const ownedHeader = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
    ownedContainer.appendChild(ownedHeader);
    sidebarPane.appendChild(ownedContainer);

    const browserHole = el('div', { 'data-browser-hole': '1' });
    const holeHeader = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
    browserHole.appendChild(holeHeader);
    sidebarPane.appendChild(browserHole);

    const accentNew = el('button', { 'data-testid': 'new-conversation-button', class: 'sticky' });
    const accentRow = el('div', {
      'data-testid': 'conversation-row-sidebar',
      'aria-current': 'page',
      'data-active': 'true',
      class: 'bg-sidebar-secondary sticky',
    });
    const accentAuto = el('button', {
      'data-testid': 'automations-button',
      class: 'bg-sidebar-secondary sticky',
    });
    const accentPlug = el('button', {
      'data-testid': 'plugins-button',
      class: 'bg-sidebar-secondary sticky',
    });
    sidebarPane.append(accentNew, accentRow, accentAuto, accentPlug);

    await mountPlugin();

    // Dynamic mounts & attribute toggles inside forbidden regions
    const dynamicSettingsHeader = el('div', { class: 'sticky bg-sidebar' });
    settingsSidebar.appendChild(dynamicSettingsHeader);

    const dynamicHoleHeader = el('div', { class: 'sticky' });
    browserHole.appendChild(dynamicHoleHeader);

    const dynamicOwnedHeader = el('div', { class: 'sticky', 'data-apogee-owned': '1' });
    sidebarPane.appendChild(dynamicOwnedHeader);

    sidebarPane.classList.add('sticky');
    accentNew.style.position = 'sticky';
    settingsHeader.classList.add('extra-trigger');
    holeHeader.style.position = 'sticky';

    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    const forbidden = [
      sidebarPane,
      sheetHeader,
      dialogHeader,
      alertHeader,
      modalHeader,
      settingsHeader,
      dynamicSettingsHeader,
      ownedHeader,
      dynamicOwnedHeader,
      holeHeader,
      dynamicHoleHeader,
      accentNew,
      accentRow,
      accentAuto,
      accentPlug,
    ];
    for (const node of forbidden) {
      expect(node.hasAttribute(STAMP_ATTR)).toBe(false);
    }
  });

  it('cleans up all stamps and detaches sidebar sticky observers when wallpaper.source.kind switches to none, and cleanly re-engages when re-enabled', async () => {
    const { insetShell, sidebarPane } = buildWorkbenchDom();
    const dockedHeader = el('div', { class: 'sticky bg-sidebar' }, 'Docked');
    const dockedLate = el('div', { class: 'bg-sidebar' }, 'Docked Late');
    sidebarPane.append(dockedHeader, dockedLate);

    const peekNav = el('nav', { class: 'bg-sidebar' });
    const peekHeader = el('div', { class: 'sticky bg-sidebar/95' }, 'Peek');
    const peekLate = el('div', { class: 'header' }, 'Peek Late');
    peekNav.append(peekHeader, peekLate);
    insetShell.appendChild(peekNav);

    const { harness: h } = await mountPlugin();
    expect(dockedHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekHeader.getAttribute(STAMP_ATTR)).toBe('1');

    // Switch stage to 'none'
    const noneCfg = makeDefaultConfig(undefined, { kind: 'none' });
    h.setConfig(noneCfg);
    themeOptics.onConfig?.(noneCfg);
    h.emitStateChange();
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    // All stamps must be gone
    expect(document.querySelectorAll(`[${STAMP_ATTR}]`).length).toBe(0);
    expect(dockedHeader.hasAttribute(STAMP_ATTR)).toBe(false);
    expect(peekHeader.hasAttribute(STAMP_ATTR)).toBe(false);

    // Spy to verify sidebar sticky observers are genuinely detached while stage is 'none'
    const classifySpy = vi.spyOn(h.host, 'classifySidebarStickyMutationTarget');
    const collectSpy = vi.spyOn(h.host, 'collectSidebarStickyHeaders');

    // Mutate class/style on existing sidebar headers & mount new sticky headers
    dockedLate.classList.add('sticky');
    dockedLate.style.position = 'sticky';
    peekLate.classList.add('sticky');
    const mountedWhileOff = el('div', { class: 'sticky bg-sidebar' }, 'Off Mount');
    sidebarPane.appendChild(mountedWhileOff);

    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    expect(document.querySelectorAll(`[${STAMP_ATTR}]`).length).toBe(0);
    expect(classifySpy).not.toHaveBeenCalled();
    expect(collectSpy).not.toHaveBeenCalled();

    // Re-enable stage -> stamps & attribute observers must cleanly resume
    const activeCfg = makeDefaultConfig(undefined, { kind: 'aurora-ripple' });
    h.setConfig(activeCfg);
    themeOptics.onConfig?.(activeCfg);
    h.emitStateChange();
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    expect(dockedHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(dockedLate.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekLate.getAttribute(STAMP_ATTR)).toBe('1');
    expect(mountedWhileOff.getAttribute(STAMP_ATTR)).toBe('1');

    // Subsequent attribute mutation works again after re-enable
    const afterReEnable = el('div', { class: 'later' });
    sidebarPane.appendChild(afterReEnable);
    await flushMicrotasks();
    raf!.flushAll();
    afterReEnable.classList.add('sticky');
    await flushMicrotasks();
    expect(afterReEnable.getAttribute(STAMP_ATTR)).toBe('1');
  });

  it('removes all stamps and detaches all sidebar sticky observers with zero errors when ac.abort() is called', async () => {
    const { insetShell, sidebarPane } = buildWorkbenchDom();
    const dockedHeader = el('div', { class: 'sticky bg-sidebar' }, 'Docked');
    const dockedMutable = el('div', { class: 'bg-sidebar' }, 'Mutable');
    sidebarPane.append(dockedHeader, dockedMutable);

    const peekNav = el('nav', { class: 'bg-sidebar' });
    const peekHeader = el('div', { style: 'position: sticky' }, 'Peek');
    const peekMutable = el('div', { class: 'mutable' }, 'Peek Mutable');
    peekNav.append(peekHeader, peekMutable);
    insetShell.appendChild(peekNav);

    const { harness: h, ac: controller } = await mountPlugin();
    expect(dockedHeader.getAttribute(STAMP_ATTR)).toBe('1');
    expect(peekHeader.getAttribute(STAMP_ATTR)).toBe('1');

    // Abort plugin lifecycle
    controller.abort();
    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    expect(document.querySelectorAll(`[${STAMP_ATTR}]`).length).toBe(0);
    expect(dockedHeader.hasAttribute(STAMP_ATTR)).toBe(false);
    expect(peekHeader.hasAttribute(STAMP_ATTR)).toBe(false);

    const classifySpy = vi.spyOn(h.host, 'classifySidebarStickyMutationTarget');
    const collectSpy = vi.spyOn(h.host, 'collectSidebarStickyHeaders');
    const fastSpy = vi.spyOn(h.host, 'collectImmediateStageFastTargets');

    // Post-abort attribute & childList mutations must produce zero stamps, zero calls, zero errors
    dockedMutable.classList.add('sticky');
    dockedMutable.style.position = 'sticky';
    peekMutable.classList.add('sticky');

    const postAbortHeader = el('div', { class: 'sticky bg-sidebar' });
    sidebarPane.appendChild(postAbortHeader);

    const postAbortPeek = el('nav', { class: 'bg-sidebar' });
    postAbortPeek.appendChild(el('div', { class: 'sticky bg-sidebar' }));
    document.body.appendChild(postAbortPeek);

    await flushMicrotasks();
    raf!.flushAll();
    await flushMicrotasks();

    expect(document.querySelectorAll(`[${STAMP_ATTR}]`).length).toBe(0);
    expect(classifySpy).not.toHaveBeenCalled();
    expect(collectSpy).not.toHaveBeenCalled();
    expect(fastSpy).not.toHaveBeenCalled();
  });
});
