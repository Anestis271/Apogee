import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter } from '../host-adapter';
import { el, makeMutationRecord } from './_harness';

function appendStyle(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

function buildDockedShell(): {
  root: HTMLElement;
  insetShell: HTMLElement;
  sidebarSplit: HTMLElement;
  sidebarPane: HTMLElement;
  mainPane: HTMLElement;
  sheet: HTMLElement;
} {
  const root = el('div', { id: 'root' });
  const insetShell = el('div', { class: 'agy-inset-shell' });
  const sidebarSplit = el('div', { 'data-testid': 'sidebar-split' });
  const sidebarPane = el('div', { class: 'bg-sidebar' });
  const mainPane = el('div', { class: 'main-pane' });
  const sheet = el('div', { class: 'agy-sheet' });
  mainPane.appendChild(sheet);
  sidebarSplit.append(sidebarPane, mainPane);
  insetShell.appendChild(sidebarSplit);
  root.appendChild(insetShell);
  document.body.appendChild(root);
  return { root, insetShell, sidebarSplit, sidebarPane, mainPane, sheet };
}

function resetDom(): void {
  document.head.replaceChildren();
  document.body.replaceChildren();
  for (const attr of Array.from(document.documentElement.attributes)) {
    document.documentElement.removeAttribute(attr.name);
  }
}

describe('HostAdapter sidebar sticky discovery & fast-path (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    resetDom();
    host = new HostAdapter(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetDom();
  });

  describe('collectSidebarStickyHeaders() — container discovery & deduplication', () => {
    it('discovers sticky headers across docked sidebar and all peek/explicit sidebar containers outside sidebar-split', () => {
      const { insetShell, sidebarPane } = buildDockedShell();

      const dockedHeader = el('div', { class: 'bg-sidebar sticky' }, 'Docked');
      sidebarPane.appendChild(dockedHeader);

      // Peek sidebar 1: div[role="navigation"].bg-sidebar sibling inside .agy-inset-shell
      const peekDiv = el('div', { role: 'navigation', class: 'bg-sidebar' });
      const peekDivHeader = el('div', { class: 'sticky bg-sidebar/95' }, 'Peek Div');
      peekDiv.appendChild(peekDivHeader);
      insetShell.appendChild(peekDiv);

      // Peek sidebar 2: nav.bg-sidebar direct child of document.body
      const peekNav = el('nav', { class: 'bg-sidebar' });
      const peekNavHeader = el('div', { style: 'position: sticky' }, 'Peek Nav');
      peekNav.appendChild(peekNavHeader);
      document.body.appendChild(peekNav);

      // Peek sidebar 3: [role="navigation"].bg-sidebar inside a portal
      const portal = el('div', { 'data-base-ui-portal': '' });
      const peekSection = el('section', { role: 'navigation', class: 'bg-sidebar' });
      const peekSectionHeader = el('div', { class: 'sticky' }, 'Peek Portal');
      peekSection.appendChild(peekSectionHeader);
      portal.appendChild(peekSection);
      document.body.appendChild(portal);

      // Explicit sidebar 4: aside[data-testid*="sidebar"]
      const explicitAside = el('aside', { 'data-testid': 'floating-peek-sidebar' });
      const explicitAsideHeader = el('div', { class: 'sticky bg-[var(--sidebar)]' }, 'Aside');
      explicitAside.appendChild(explicitAsideHeader);
      document.body.appendChild(explicitAside);

      // Explicit sidebar 5: .part.sidebar
      const partSidebar = el('div', { class: 'part sidebar' });
      const partHeader = el('button', { 'data-testid': 'project-header', class: 'sticky' }, 'Part');
      partSidebar.appendChild(partHeader);
      document.body.appendChild(partSidebar);

      // Explicit sidebar 6: nav[aria-label*="sidebar" i] (mixed/upper case)
      const ariaSidebar = el('nav', { 'aria-label': 'Workspace SIDEBAR Navigation' });
      const ariaHeader = el('div', { class: 'sticky' }, 'Aria');
      ariaSidebar.appendChild(ariaHeader);
      document.body.appendChild(ariaSidebar);

      const found = host.collectSidebarStickyHeaders();
      expect(found).toContain(dockedHeader);
      expect(found).toContain(peekDivHeader);
      expect(found).toContain(peekNavHeader);
      expect(found).toContain(peekSectionHeader);
      expect(found).toContain(explicitAsideHeader);
      expect(found).toContain(partHeader);
      expect(found).toContain(ariaHeader);
      expect(new Set(found).size).toBe(found.length);
    });

    it('deduplicates sticky headers when sidebar containers nest or match multiple sidebar selectors', () => {
      const { sidebarPane } = buildDockedShell();
      const nestedNav = el('nav', {
        role: 'navigation',
        class: 'bg-sidebar part sidebar sticky',
        'data-testid': 'nested-sidebar-nav',
        'aria-label': 'Primary Sidebar',
      });
      const innerHeader = el('div', { class: 'sticky bg-sidebar' }, 'Inner');
      nestedNav.appendChild(innerHeader);
      sidebarPane.appendChild(nestedNav);

      const found = host.collectSidebarStickyHeaders();
      expect(found).toEqual([innerHeader]);
      expect(found).not.toContain(sidebarPane);
      expect(found).not.toContain(nestedNav);
    });

    it('does not treat the second child of sidebar-split as a docked sidebar', () => {
      const { mainPane } = buildDockedShell();
      const nonSidebarSticky = el('div', { class: 'sticky bg-sidebar' }, 'Main pane non-sheet');
      mainPane.insertBefore(nonSidebarSticky, mainPane.firstChild);

      expect(host.collectSidebarStickyHeaders()).not.toContain(nonSidebarSticky);
    });
  });

  describe('collectSidebarStickyHeaders() — sticky header variants', () => {
    it('collects computed sticky, inline sticky/-webkit-sticky, Tailwind .sticky variants, transparent sticky wrapper, and sticky project-header', () => {
      appendStyle(`
        .css-sticky { position: sticky; top: 0; }
        .project-css-sticky { position: sticky; top: 0; }
      `);
      const { sidebarPane } = buildDockedShell();

      // 1. .bg-sidebar with computed position: sticky (no .sticky, no inline style)
      const computedBgSticky = el('div', { class: 'bg-sidebar css-sticky' });

      // 2. .bg-sidebar with inline position: sticky and -webkit-sticky
      const inlineBgSticky = el('div', { class: 'bg-sidebar', style: 'position: sticky; top: 0;' });
      const inlineBgWebkit = el('div', {
        class: 'bg-sidebar',
        style: 'position: -webkit-sticky; top: 0;',
      });

      // 3. Tailwind .sticky WITHOUT literal .bg-sidebar (opacity modifier, arbitrary var, unloaded stylesheet)
      const twAlphaSticky = el('div', { class: 'sticky bg-sidebar/95' });
      const twArbitrarySticky = el('div', { class: 'sticky bg-[var(--sidebar)]' });
      const twUnloadedSticky = el('div', { class: 'sticky top-0 z-10' });

      // 4. Transparent .sticky wrapper around a static .bg-sidebar child
      const transparentWrapper = el('div', { class: 'sticky' });
      const staticBgChild = el('div', { class: 'bg-sidebar' }, 'Inner fill');
      transparentWrapper.appendChild(staticBgChild);

      // 5. Inline position: sticky / -webkit-sticky WITHOUT .bg-sidebar or .sticky
      const pureInlineSticky = el('div', { style: 'position: sticky' });
      const pureInlineImportant = el('div', { style: 'top: 0; position: sticky !important;' });
      const pureInlineWebkit = el('div', { style: 'position: -webkit-sticky' });

      // 6. Sticky [data-testid="project-header"] via .sticky, inline, and computed CSS
      const projectTw = el('button', { 'data-testid': 'project-header', class: 'sticky' });
      const projectInline = el('button', {
        'data-testid': 'project-header',
        style: 'position: sticky',
      });
      const projectComputed = el('button', {
        'data-testid': 'project-header',
        class: 'project-css-sticky',
      });

      sidebarPane.append(
        computedBgSticky,
        inlineBgSticky,
        inlineBgWebkit,
        twAlphaSticky,
        twArbitrarySticky,
        twUnloadedSticky,
        transparentWrapper,
        pureInlineSticky,
        pureInlineImportant,
        pureInlineWebkit,
        projectTw,
        projectInline,
        projectComputed
      );

      const found = host.collectSidebarStickyHeaders();
      expect(found).toContain(computedBgSticky);
      expect(found).toContain(inlineBgSticky);
      expect(found).toContain(inlineBgWebkit);
      expect(found).toContain(twAlphaSticky);
      expect(found).toContain(twArbitrarySticky);
      expect(found).toContain(twUnloadedSticky);
      expect(found).toContain(transparentWrapper);
      expect(found).not.toContain(staticBgChild);
      expect(found).toContain(pureInlineSticky);
      expect(found).toContain(pureInlineImportant);
      expect(found).toContain(pureInlineWebkit);
      expect(found).toContain(projectTw);
      expect(found).toContain(projectInline);
      expect(found).toContain(projectComputed);
    });

    it('collects .bg-sidebar with computed -webkit-sticky position', () => {
      const { sidebarPane } = buildDockedShell();
      const webkitComputed = el('div', { class: 'bg-sidebar' });
      sidebarPane.appendChild(webkitComputed);

      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
        if (target === webkitComputed) {
          return { position: '-webkit-sticky' } as CSSStyleDeclaration;
        }
        return origGetComputedStyle(target, pseudo);
      });

      expect(host.collectSidebarStickyHeaders()).toContain(webkitComputed);
    });
  });

  describe('collectSidebarStickyHeaders() — strict exclusions & boundary attacks', () => {
    it('excludes outer sidebar root containers themselves even when marked sticky', () => {
      const { insetShell, sidebarPane } = buildDockedShell();
      sidebarPane.classList.add('sticky');
      sidebarPane.setAttribute('style', 'position: sticky');

      const navRoot = el('nav', { class: 'bg-sidebar sticky', style: 'position: sticky' });
      const roleNavRoot = el('div', {
        role: 'navigation',
        class: 'bg-sidebar sticky',
        style: 'position: sticky',
      });
      const asideRoot = el('aside', {
        'data-testid': 'left-sidebar',
        class: 'sticky',
        style: 'position: sticky',
      });
      const partRoot = el('div', { class: 'part sidebar sticky', style: 'position: sticky' });
      const ariaRoot = el('nav', {
        'aria-label': 'Sidebar',
        class: 'sticky',
        style: 'position: sticky',
      });

      insetShell.append(navRoot, roleNavRoot, asideRoot, partRoot, ariaRoot);

      const found = host.collectSidebarStickyHeaders();
      expect(found).toEqual([]);
    });

    it('excludes non-sticky elements, overridden .sticky classes, and substring/CSS-variable spoofs', () => {
      appendStyle(`
        .override-rel { position: relative; }
        .override-abs { position: absolute; }
        .override-fix { position: fixed; }
      `);
      const { sidebarPane } = buildDockedShell();

      const staticBg = el('div', { class: 'bg-sidebar' });
      const staticProject = el('button', { 'data-testid': 'project-header' });
      const relBg = el('div', { class: 'bg-sidebar override-rel' });
      const absBg = el('div', { class: 'bg-sidebar override-abs' });
      const fixBg = el('div', { class: 'bg-sidebar override-fix' });

      const inlineStaticTw = el('div', { class: 'sticky bg-sidebar', style: 'position: static' });
      const inlineRelTw = el('div', { class: 'sticky', style: 'position: relative' });
      const inlineAbsTw = el('div', { class: 'sticky', style: 'position: absolute' });
      const inlineFixTw = el('div', { class: 'sticky', style: 'position: fixed' });

      const computedRelTw = el('div', { class: 'sticky override-rel' });
      const computedAbsTw = el('div', { class: 'sticky override-abs' });
      const computedFixTw = el('div', { class: 'sticky override-fix' });

      const classSpoof = el('div', { class: 'not-sticky sticky-ish sticky_header' });
      const varSpoof = el('div', {
        class: 'bg-sidebar',
        style: '--my-position: sticky; color: red;',
      });

      sidebarPane.append(
        staticBg,
        staticProject,
        relBg,
        absBg,
        fixBg,
        inlineStaticTw,
        inlineRelTw,
        inlineAbsTw,
        inlineFixTw,
        computedRelTw,
        computedAbsTw,
        computedFixTw,
        classSpoof,
        varSpoof
      );

      expect(host.collectSidebarStickyHeaders()).toEqual([]);
    });

    it('excludes sidebar accent elements and all their descendants even if sticky', () => {
      const { sidebarPane } = buildDockedShell();

      const newConvBtn = el('button', {
        'data-testid': 'new-conversation-button',
        class: 'sticky bg-sidebar',
        style: 'position: sticky',
      });
      const newConvChild = el('span', { class: 'sticky bg-sidebar', style: 'position: sticky' });
      newConvBtn.appendChild(newConvChild);

      const activeConvRow = el('div', {
        'data-testid': 'conversation-row-sidebar',
        'aria-current': 'page',
        'data-active': 'true',
        class: 'bg-sidebar-secondary sticky',
        style: 'position: sticky',
      });
      const activeConvChild = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
      activeConvRow.appendChild(activeConvChild);

      const activeAutomations = el('button', {
        'data-testid': 'automations-button',
        class: 'bg-sidebar-secondary sticky',
        style: 'position: sticky',
      });
      const activeAutomationsChild = el('span', { class: 'sticky', style: 'position: sticky' });
      activeAutomations.appendChild(activeAutomationsChild);

      const activePlugins = el('button', {
        'data-testid': 'plugins-button',
        class: 'bg-sidebar-secondary sticky',
        style: 'position: sticky',
      });
      const activePluginsChild = el('span', { class: 'sticky', style: 'position: sticky' });
      activePlugins.appendChild(activePluginsChild);

      sidebarPane.append(newConvBtn, activeConvRow, activeAutomations, activePlugins);

      expect(host.collectSidebarStickyHeaders()).toEqual([]);
    });

    it('excludes sticky headers inside Region B (.agy-sheet), dialogs, Settings modals, owned subtrees, and active browser holes while allowing data-browser-hole="false"', () => {
      const { sidebarPane, sheet } = buildDockedShell();

      const mountFakeSidebarSticky = (parent: HTMLElement, label: string): HTMLElement => {
        const nav = el('nav', { class: 'bg-sidebar' });
        const header = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' }, label);
        nav.appendChild(header);
        parent.appendChild(nav);
        return header;
      };

      // Region B
      const inSheet = mountFakeSidebarSticky(sheet, 'sheet');

      // Modal dialogs
      const dialog = el('div', { role: 'dialog' });
      const inDialog = mountFakeSidebarSticky(dialog, 'dialog');
      document.body.appendChild(dialog);

      const alertDialog = el('div', { role: 'alertdialog' });
      const inAlertDialog = mountFakeSidebarSticky(alertDialog, 'alertdialog');
      document.body.appendChild(alertDialog);

      const modalShell = el('div', { 'data-modal-shell': '' });
      const inModalShell = mountFakeSidebarSticky(modalShell, 'modal-shell');
      document.body.appendChild(modalShell);

      // Settings modal with [data-testid="settings-sidebar"]
      const settingsModal = el('div', { class: 'agy-dialog settings-modal-container' });
      const settingsSidebar = el('aside', {
        'data-testid': 'settings-sidebar',
        class: 'bg-sidebar',
      });
      const settingsSticky = el(
        'div',
        { class: 'sticky bg-sidebar', style: 'position: sticky' },
        'Settings Search'
      );
      settingsSidebar.appendChild(settingsSticky);
      settingsModal.appendChild(settingsSidebar);
      document.body.appendChild(settingsModal);

      // Owned subtrees (both container inside sidebar and direct owned attribute)
      const ownedHost = el('div', { 'data-apogee-owned': '1' });
      const inOwnedContainer = mountFakeSidebarSticky(ownedHost, 'owned-container');
      sidebarPane.appendChild(ownedHost);

      const directOwnedHeader = el('div', {
        'data-apogee-owned': '1',
        class: 'sticky bg-sidebar',
        style: 'position: sticky',
      });
      sidebarPane.appendChild(directOwnedHeader);

      // Active browser holes ("", "1", "true")
      const holeEmpty = el('div', { 'data-browser-hole': '' });
      const inHoleEmpty = mountFakeSidebarSticky(holeEmpty, 'hole-empty');
      sidebarPane.appendChild(holeEmpty);

      const holeOne = el('div', { 'data-browser-hole': '1' });
      const inHoleOne = mountFakeSidebarSticky(holeOne, 'hole-1');
      sidebarPane.appendChild(holeOne);

      const holeTrue = el('div', { 'data-browser-hole': 'true' });
      const inHoleTrue = mountFakeSidebarSticky(holeTrue, 'hole-true');
      sidebarPane.appendChild(holeTrue);

      // Inactive browser hole ("false") — MUST be allowed!
      const holeFalse = el('div', { 'data-browser-hole': 'false' });
      const inHoleFalse = el('div', { class: 'sticky bg-sidebar' }, 'hole-false-valid');
      holeFalse.appendChild(inHoleFalse);
      sidebarPane.appendChild(holeFalse);

      const found = host.collectSidebarStickyHeaders();
      expect(found).toEqual([inHoleFalse]);
      for (const excluded of [
        inSheet,
        inDialog,
        inAlertDialog,
        inModalShell,
        settingsSticky,
        inOwnedContainer,
        directOwnedHeader,
        inHoleEmpty,
        inHoleOne,
        inHoleTrue,
      ]) {
        expect(found).not.toContain(excluded);
      }
    });
  });

  describe('collectSidebarStickyHeaders() — anti-oscillation invariant', () => {
    it('continues returning a stamped element forced to static by CSS, and drops it cleanly once the stamp is removed while static', () => {
      appendStyle(`
        .custom-sticky-header { position: sticky; top: 0; }
        [data-apogee-sidebar-sticky-clear="1"] { position: static !important; }
      `);
      const { sidebarPane } = buildDockedShell();
      const header = el('div', { class: 'bg-sidebar custom-sticky-header' }, 'Projects');
      sidebarPane.appendChild(header);

      // 1. Initially sticky via CSS
      expect(host.collectSidebarStickyHeaders()).toContain(header);

      // 2. Stamped -> CSS forces position: static !important
      header.setAttribute('data-apogee-sidebar-sticky-clear', '1');
      expect(window.getComputedStyle(header).position).toBe('static');
      expect(host.collectSidebarStickyHeaders()).toContain(header);
      expect(host.collectSidebarStickyHeaders()).toContain(header);
      expect(host.collectSidebarStickyHeaders()).toContain(header);

      // 3. Remove sticky CSS class AND remove stamp -> must drop cleanly
      header.classList.remove('custom-sticky-header');
      header.removeAttribute('data-apogee-sidebar-sticky-clear');
      // happy-dom reports '' for unset default position (static)
      expect(['', 'static']).toContain(window.getComputedStyle(header).position);
      expect(host.collectSidebarStickyHeaders()).not.toContain(header);
    });

    it('still excludes an already-stamped element when it resides inside forbidden regions or on an outer sidebar root', () => {
      const { sidebarPane, sheet } = buildDockedShell();
      sidebarPane.setAttribute('data-apogee-sidebar-sticky-clear', '1');

      const stampedInSheet = el('div', {
        class: 'bg-sidebar',
        'data-apogee-sidebar-sticky-clear': '1',
      });
      sheet.appendChild(stampedInSheet);

      const dialog = el('div', { role: 'dialog' });
      const dialogNav = el('nav', { class: 'bg-sidebar' });
      const stampedInDialog = el('div', {
        class: 'bg-sidebar',
        'data-apogee-sidebar-sticky-clear': '1',
      });
      dialogNav.appendChild(stampedInDialog);
      dialog.appendChild(dialogNav);
      document.body.appendChild(dialog);

      const stampedOwned = el('div', {
        class: 'bg-sidebar',
        'data-apogee-owned': '1',
        'data-apogee-sidebar-sticky-clear': '1',
      });
      sidebarPane.appendChild(stampedOwned);

      const stampedAccent = el('button', {
        'data-testid': 'new-conversation-button',
        'data-apogee-sidebar-sticky-clear': '1',
      });
      sidebarPane.appendChild(stampedAccent);

      expect(host.collectSidebarStickyHeaders()).toEqual([]);
    });
  });

  describe('collectImmediateStageFastTargets() — zero-reflow Frame-0 fast path', () => {
    it('discovers sticky headers mounting into existing docked/peek sidebars and whole dynamically mounted sidebar containers with zero getComputedStyle calls', () => {
      const { insetShell, sidebarPane } = buildDockedShell();
      const existingPeek = el('nav', { class: 'bg-sidebar' });
      insetShell.appendChild(existingPeek);

      const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

      // Mount directly into existing docked sidebar
      const dockedTw = el('div', { class: 'sticky bg-sidebar/95' });
      const dockedInline = el('div', { style: 'position: sticky' });
      const dockedWebkit = el('div', { style: 'position: -webkit-sticky' });
      const dockedProject = el('button', { 'data-testid': 'project-header', class: 'sticky' });
      const dockedWrap = el('div', { class: 'group-wrap' });
      const dockedTransparentWrap = el('div', { class: 'sticky' });
      const dockedStaticChild = el('div', { class: 'bg-sidebar' });
      dockedTransparentWrap.appendChild(dockedStaticChild);
      dockedWrap.appendChild(dockedTransparentWrap);
      sidebarPane.append(dockedTw, dockedInline, dockedWebkit, dockedProject, dockedWrap);

      // Mount directly into existing peek sidebar
      const peekHeader = el('div', { class: 'sticky bg-[var(--sidebar)]' });
      existingPeek.appendChild(peekHeader);

      // Mount a whole peek sidebar container dynamically inside a portal
      const portal = el('div', { 'data-base-ui-portal': '' });
      const newPeekAside = el('aside', {
        'data-testid': 'peek-sidebar-drawer',
        class: 'sticky',
      });
      const newPeekHeader = el('div', { class: 'sticky bg-sidebar' });
      newPeekAside.appendChild(newPeekHeader);
      portal.appendChild(newPeekAside);
      document.body.appendChild(portal);

      // Mount a whole docked sidebar-split dynamically into a second shell
      const dynamicSplit = el('div', { 'data-testid': 'sidebar-split' });
      const dynamicPane = el('div', { class: 'bg-sidebar sticky' });
      const dynamicPaneHeader = el('div', { class: 'sticky' });
      dynamicPane.appendChild(dynamicPaneHeader);
      const dynamicMain = el('div', { class: 'agy-sheet' });
      const dynamicSheetSticky = el('div', { class: 'sticky bg-sidebar' });
      dynamicMain.appendChild(dynamicSheetSticky);
      dynamicSplit.append(dynamicPane, dynamicMain);
      insetShell.appendChild(dynamicSplit);

      const records: MutationRecord[] = [
        makeMutationRecord({
          target: sidebarPane,
          addedNodes: [dockedTw, dockedInline, dockedWebkit, dockedProject, dockedWrap],
        }),
        makeMutationRecord({
          target: existingPeek,
          addedNodes: [peekHeader],
        }),
        makeMutationRecord({
          target: document.body,
          addedNodes: [portal],
        }),
        makeMutationRecord({
          target: insetShell,
          addedNodes: [dynamicSplit],
        }),
        // Duplicate record + non-element nodes + attribute record
        makeMutationRecord({
          target: sidebarPane,
          addedNodes: [dockedTw, document.createTextNode('txt'), document.createComment('c')],
        }),
        makeMutationRecord({
          type: 'attributes',
          target: dockedTw,
          attributeName: 'class',
        }),
      ];

      const fast = host.collectImmediateStageFastTargets(records);
      expect(computedStyleSpy).not.toHaveBeenCalled();

      const clears = fast.sidebarStickyClears ?? [];
      expect(clears).toContain(dockedTw);
      expect(clears).toContain(dockedInline);
      expect(clears).toContain(dockedWebkit);
      expect(clears).toContain(dockedProject);
      expect(clears).toContain(dockedTransparentWrap);
      expect(clears).toContain(peekHeader);
      expect(clears).toContain(newPeekHeader);
      expect(clears).toContain(dynamicPaneHeader);

      expect(clears).not.toContain(dockedStaticChild);
      expect(clears).not.toContain(newPeekAside);
      expect(clears).not.toContain(dynamicPane);
      expect(clears).not.toContain(dynamicSheetSticky);
      expect(new Set(clears).size).toBe(clears.length);
    });

    it('enforces all exclusion boundaries on the Frame-0 fast path with zero getComputedStyle calls', () => {
      const { sidebarPane, sheet } = buildDockedShell();
      const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

      const inSheet = el('div', { class: 'sticky bg-sidebar', style: 'position: sticky' });
      sheet.appendChild(inSheet);

      const dialog = el('div', { role: 'dialog' });
      const dialogNav = el('nav', { class: 'bg-sidebar' });
      const inDialog = el('div', { class: 'sticky bg-sidebar' });
      dialogNav.appendChild(inDialog);
      dialog.appendChild(dialogNav);
      document.body.appendChild(dialog);

      const settingsModal = el('div', { class: 'settings-modal-container' });
      const settingsSidebar = el('aside', { 'data-testid': 'settings-sidebar', class: 'bg-sidebar' });
      const inSettings = el('div', { class: 'sticky bg-sidebar' });
      settingsSidebar.appendChild(inSettings);
      settingsModal.appendChild(settingsSidebar);
      document.body.appendChild(settingsModal);

      const ownedWrap = el('div', { 'data-apogee-owned': '1' });
      const inOwned = el('div', { class: 'sticky bg-sidebar' });
      ownedWrap.appendChild(inOwned);
      sidebarPane.appendChild(ownedWrap);

      const holeActive = el('div', { 'data-browser-hole': '1' });
      const inHoleActive = el('div', { class: 'sticky bg-sidebar' });
      holeActive.appendChild(inHoleActive);
      sidebarPane.appendChild(holeActive);

      const holeInactive = el('div', { 'data-browser-hole': 'false' });
      const inHoleInactive = el('div', { class: 'sticky bg-sidebar' });
      holeInactive.appendChild(inHoleInactive);
      sidebarPane.appendChild(holeInactive);

      const accentNew = el('button', {
        'data-testid': 'new-conversation-button',
        class: 'sticky',
      });
      const accentNewChild = el('span', { class: 'sticky' });
      accentNew.appendChild(accentNewChild);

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

      const inlineStatic = el('div', { class: 'sticky bg-sidebar', style: 'position: static' });
      const inlineRel = el('div', { class: 'sticky', style: 'position: relative' });
      const inlineAbs = el('div', { class: 'sticky', style: 'position: absolute' });
      const inlineFix = el('div', { class: 'sticky', style: 'position: fixed' });
      const spoof = el('div', { class: 'sticky-banner', style: '--position: sticky' });

      sidebarPane.append(
        accentNew,
        accentRow,
        accentAuto,
        accentPlug,
        inlineStatic,
        inlineRel,
        inlineAbs,
        inlineFix,
        spoof
      );

      const records: MutationRecord[] = [
        makeMutationRecord({ target: sheet, addedNodes: [inSheet] }),
        makeMutationRecord({ target: document.body, addedNodes: [dialog, settingsModal] }),
        makeMutationRecord({
          target: sidebarPane,
          addedNodes: [
            ownedWrap,
            holeActive,
            holeInactive,
            accentNew,
            accentRow,
            accentAuto,
            accentPlug,
            inlineStatic,
            inlineRel,
            inlineAbs,
            inlineFix,
            spoof,
          ],
        }),
      ];

      const fast = host.collectImmediateStageFastTargets(records);
      expect(computedStyleSpy).not.toHaveBeenCalled();

      const clears = fast.sidebarStickyClears ?? [];
      expect(clears).toEqual([inHoleInactive]);
    });
  });

  describe('Observation roots — isolation & non-overlap', () => {
    it('getSidebarStickyObservationRoots() covers docked & peek scopes, deduplicates, and NEVER returns sidebar-split or any ancestor of .agy-sheet', () => {
      const { root, insetShell, sidebarSplit, sidebarPane, sheet } = buildDockedShell();

      const peekSibling = el('div', { role: 'navigation', class: 'bg-sidebar' });
      insetShell.appendChild(peekSibling);

      const peekBody = el('nav', { class: 'bg-sidebar' });
      document.body.appendChild(peekBody);

      const ownedNav = el('nav', { class: 'bg-sidebar', 'data-apogee-owned': '1' });
      document.body.appendChild(ownedNav);

      const settingsModal = el('div', { class: 'settings-modal-container' });
      const settingsSidebar = el('aside', { 'data-testid': 'settings-sidebar', class: 'bg-sidebar' });
      settingsModal.appendChild(settingsSidebar);
      document.body.appendChild(settingsModal);

      const dialog = el('div', { role: 'dialog' });
      const dialogNav = el('nav', { class: 'bg-sidebar' });
      dialog.appendChild(dialogNav);
      document.body.appendChild(dialog);

      const hole = el('div', { 'data-browser-hole': '1' });
      const holeNav = el('nav', { class: 'bg-sidebar' });
      hole.appendChild(holeNav);
      document.body.appendChild(hole);

      const roots = host.getSidebarStickyObservationRoots();
      expect(new Set(roots).size).toBe(roots.length);
      expect(roots).toContain(sidebarPane);
      expect(roots).toContain(peekSibling);
      expect(roots).toContain(peekBody);

      // Must NEVER include sidebar-split or any ancestor of .agy-sheet
      expect(roots).not.toContain(sidebarSplit);
      expect(roots).not.toContain(insetShell);
      expect(roots).not.toContain(root);
      expect(roots).not.toContain(document.body);
      for (const r of roots) {
        expect(r.contains(sheet)).toBe(false);
        expect(r).not.toBe(ownedNav);
        expect(r).not.toBe(settingsSidebar);
        expect(r).not.toBe(dialogNav);
        expect(r).not.toBe(holeNav);
      }
    });

    it('getSidebarStickyObservationRoots() refuses even a pathological sidebar container that encloses .agy-sheet', () => {
      const malformedNav = el('nav', { class: 'bg-sidebar' });
      const sheet = el('div', { class: 'agy-sheet' });
      malformedNav.appendChild(sheet);
      document.body.appendChild(malformedNav);

      const roots = host.getSidebarStickyObservationRoots();
      expect(roots).not.toContain(malformedNav);
      for (const r of roots) {
        expect(r.contains(sheet)).toBe(false);
      }
    });

    it('getLayoutObservationRoots() has zero ancestor/descendant overlap and covers independent peek sidebars outside sidebar-split', () => {
      const { insetShell, sidebarPane } = buildDockedShell();
      const nestedSidebarNav = el('nav', { class: 'bg-sidebar' });
      sidebarPane.appendChild(nestedSidebarNav);

      const peekInShell = el('div', { role: 'navigation', class: 'bg-sidebar' });
      insetShell.appendChild(peekInShell);

      const portal = el('div', { 'data-base-ui-portal': '' });
      const peekInPortal = el('aside', { 'data-testid': 'peek-sidebar' });
      portal.appendChild(peekInPortal);
      document.body.appendChild(portal);

      const peekBody = el('nav', { class: 'bg-sidebar' });
      document.body.appendChild(peekBody);

      const ownedNav = el('nav', { class: 'bg-sidebar', 'data-apogee-owned': '1' });
      document.body.appendChild(ownedNav);

      const roots = host.getLayoutObservationRoots();
      expect(new Set(roots).size).toBe(roots.length);

      // Strict zero ancestor/descendant overlap across every pair
      for (let i = 0; i < roots.length; i += 1) {
        for (let j = i + 1; j < roots.length; j += 1) {
          expect(roots[i].contains(roots[j])).toBe(false);
          expect(roots[j].contains(roots[i])).toBe(false);
        }
      }

      // Independent peek sidebars outside sidebar-split are covered
      expect(roots.some((r) => r === peekInShell || r.contains(peekInShell))).toBe(true);
      expect(roots.some((r) => r === peekInPortal || r.contains(peekInPortal))).toBe(true);
      expect(roots.some((r) => r === peekBody || r.contains(peekBody))).toBe(true);
      expect(roots).not.toContain(ownedNav);
    });

    it('getShellObservationRoots() returns deduplicated non-owned shell / .agy-inset-shell roots', () => {
      const { insetShell } = buildDockedShell();
      const ownedInsetShell = el('div', {
        class: 'agy-inset-shell',
        'data-apogee-owned': '1',
      });
      document.body.appendChild(ownedInsetShell);

      const roots = host.getShellObservationRoots();
      expect(new Set(roots).size).toBe(roots.length);
      expect(roots.length).toBeGreaterThan(0);
      expect(roots).toContain(insetShell);
      expect(roots).not.toContain(ownedInsetShell);
      for (const r of roots) {
        expect(r.closest('[data-apogee-owned="1"]')).toBeNull();
      }
    });
  });

  describe('classifySidebarStickyMutationTarget() & hasSidebarContainerMutation()', () => {
    it('classifies unstamped eligible sticky and candidate targets with zero getComputedStyle calls', () => {
      const { insetShell, sidebarPane } = buildDockedShell();
      const peekNav = el('nav', { class: 'bg-sidebar' });
      insetShell.appendChild(peekNav);

      const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

      // 'sticky' cases
      const twSticky = el('div', { class: 'sticky' });
      const twBgSticky = el('div', { class: 'sticky bg-sidebar' });
      const inlineSticky = el('div', { style: 'position: sticky' });
      const inlineWebkit = el('div', { style: 'position: -webkit-sticky' });
      const projectSticky = el('button', { 'data-testid': 'project-header', class: 'sticky' });
      const peekSticky = el('div', { class: 'sticky bg-sidebar/90' });
      const holeInactive = el('div', { 'data-browser-hole': 'false' });
      const inHoleInactive = el('div', { class: 'sticky' });
      holeInactive.appendChild(inHoleInactive);
      sidebarPane.append(
        twSticky,
        twBgSticky,
        inlineSticky,
        inlineWebkit,
        projectSticky,
        holeInactive
      );
      peekNav.appendChild(peekSticky);

      expect(host.classifySidebarStickyMutationTarget(twSticky)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(twBgSticky)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(inlineSticky)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(inlineWebkit)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(projectSticky)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(peekSticky)).toBe('sticky');
      expect(host.classifySidebarStickyMutationTarget(inHoleInactive)).toBe('sticky');

      // 'candidate' cases
      const bgCandidate = el('div', { class: 'bg-sidebar' });
      const projectCandidate = el('button', { 'data-testid': 'project-header' });
      const peekCandidate = el('div', { class: 'bg-sidebar' });
      sidebarPane.append(bgCandidate, projectCandidate);
      peekNav.appendChild(peekCandidate);

      expect(host.classifySidebarStickyMutationTarget(bgCandidate)).toBe('candidate');
      expect(host.classifySidebarStickyMutationTarget(projectCandidate)).toBe('candidate');
      expect(host.classifySidebarStickyMutationTarget(peekCandidate)).toBe('candidate');

      expect(computedStyleSpy).not.toHaveBeenCalled();
    });

    it('returns ignore for already-stamped elements, regular controls, inline non-sticky, spoofs, accents, owned nodes, and anything outside sidebar scopes with zero getComputedStyle calls', () => {
      const { sidebarPane, sheet } = buildDockedShell();
      const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

      // Already-stamped
      const stampedSticky = el('div', {
        class: 'sticky bg-sidebar',
        'data-apogee-sidebar-sticky-clear': '1',
      });
      const stampedCandidate = el('div', {
        class: 'bg-sidebar',
        'data-apogee-sidebar-sticky-clear': '1',
      });

      // Regular buttons/rows/spinners, inline non-sticky, spoofs
      const plainBtn = el('button', { class: 'hover:bg-muted' });
      const spinner = el('span', { class: 'animate-spin' });
      const inlineStaticTw = el('div', { class: 'sticky', style: 'position: static' });
      const inlineRelTw = el('div', { class: 'sticky', style: 'position: relative' });
      const spoof = el('div', { class: 'sticky-ish', style: '--position: sticky' });

      // Accents & descendants
      const newConv = el('button', {
        'data-testid': 'new-conversation-button',
        class: 'sticky bg-sidebar',
      });
      const newConvSpan = el('span', { class: 'sticky' });
      newConv.appendChild(newConvSpan);
      const activeRow = el('div', {
        'data-testid': 'conversation-row-sidebar',
        'aria-current': 'page',
        'data-active': 'true',
        class: 'bg-sidebar-secondary sticky',
      });
      const activeAuto = el('button', {
        'data-testid': 'automations-button',
        class: 'bg-sidebar-secondary sticky',
      });
      const activePlug = el('button', {
        'data-testid': 'plugins-button',
        class: 'bg-sidebar-secondary sticky',
      });

      // Owned, active browser hole
      const ownedInSidebar = el('div', { class: 'sticky bg-sidebar', 'data-apogee-owned': '1' });
      const holeActive = el('div', { 'data-browser-hole': '1' });
      const inHoleActive = el('div', { class: 'sticky bg-sidebar' });
      holeActive.appendChild(inHoleActive);

      sidebarPane.append(
        stampedSticky,
        stampedCandidate,
        plainBtn,
        spinner,
        inlineStaticTw,
        inlineRelTw,
        spoof,
        newConv,
        activeRow,
        activeAuto,
        activePlug,
        ownedInSidebar,
        holeActive
      );

      // Outside sidebar scopes (.agy-sheet, dialog, settings, body, detached)
      const inSheet = el('div', { class: 'sticky bg-sidebar' });
      sheet.appendChild(inSheet);

      const dialog = el('div', { role: 'dialog' });
      const dialogNav = el('nav', { class: 'bg-sidebar' });
      const inDialog = el('div', { class: 'sticky bg-sidebar' });
      dialogNav.appendChild(inDialog);
      dialog.appendChild(dialogNav);
      document.body.appendChild(dialog);

      const settingsModal = el('div', { class: 'settings-modal-container' });
      const settingsSidebar = el('aside', {
        'data-testid': 'settings-sidebar',
        class: 'bg-sidebar',
      });
      const inSettings = el('div', { class: 'sticky bg-sidebar' });
      settingsSidebar.appendChild(inSettings);
      settingsModal.appendChild(settingsSidebar);
      document.body.appendChild(settingsModal);

      const bodyDirect = el('div', { class: 'sticky bg-sidebar' });
      document.body.appendChild(bodyDirect);

      const detached = el('div', { class: 'sticky bg-sidebar' });

      expect({
        stampedSticky: host.classifySidebarStickyMutationTarget(stampedSticky),
        stampedCandidate: host.classifySidebarStickyMutationTarget(stampedCandidate),
        plainBtn: host.classifySidebarStickyMutationTarget(plainBtn),
        spinner: host.classifySidebarStickyMutationTarget(spinner),
        inlineStaticTw: host.classifySidebarStickyMutationTarget(inlineStaticTw),
        inlineRelTw: host.classifySidebarStickyMutationTarget(inlineRelTw),
        spoof: host.classifySidebarStickyMutationTarget(spoof),
        newConv: host.classifySidebarStickyMutationTarget(newConv),
        newConvSpan: host.classifySidebarStickyMutationTarget(newConvSpan),
        activeRow: host.classifySidebarStickyMutationTarget(activeRow),
        activeAuto: host.classifySidebarStickyMutationTarget(activeAuto),
        activePlug: host.classifySidebarStickyMutationTarget(activePlug),
        ownedInSidebar: host.classifySidebarStickyMutationTarget(ownedInSidebar),
        inHoleActive: host.classifySidebarStickyMutationTarget(inHoleActive),
        inSheet: host.classifySidebarStickyMutationTarget(inSheet),
        inDialog: host.classifySidebarStickyMutationTarget(inDialog),
        inSettings: host.classifySidebarStickyMutationTarget(inSettings),
        bodyDirect: host.classifySidebarStickyMutationTarget(bodyDirect),
        detached: host.classifySidebarStickyMutationTarget(detached),
      }).toEqual({
        stampedSticky: 'ignore',
        stampedCandidate: 'ignore',
        plainBtn: 'ignore',
        spinner: 'ignore',
        inlineStaticTw: 'ignore',
        inlineRelTw: 'ignore',
        spoof: 'ignore',
        newConv: 'ignore',
        newConvSpan: 'ignore',
        activeRow: 'ignore',
        activeAuto: 'ignore',
        activePlug: 'ignore',
        ownedInSidebar: 'ignore',
        inHoleActive: 'ignore',
        inSheet: 'ignore',
        inDialog: 'ignore',
        inSettings: 'ignore',
        bodyDirect: 'ignore',
        detached: 'ignore',
      });

      expect(computedStyleSpy).not.toHaveBeenCalled();
    });

    it('returns ignore for outer sidebar root containers themselves even with .bg-sidebar or .sticky', () => {
      const { insetShell, sidebarPane } = buildDockedShell();
      const peekNav = el('nav', { class: 'bg-sidebar' });
      const peekNavSticky = el('nav', { class: 'bg-sidebar sticky' });
      const asideSidebar = el('aside', {
        'data-testid': 'peek-sidebar',
        class: 'bg-sidebar sticky',
      });
      const partSidebar = el('div', { class: 'part sidebar bg-sidebar sticky' });
      const ariaSidebar = el('nav', { 'aria-label': 'Sidebar', class: 'bg-sidebar sticky' });
      insetShell.append(peekNav, peekNavSticky, asideSidebar, partSidebar, ariaSidebar);

      const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');

      const dockedBgResult = host.classifySidebarStickyMutationTarget(sidebarPane);
      sidebarPane.classList.add('sticky');
      const dockedStickyResult = host.classifySidebarStickyMutationTarget(sidebarPane);

      expect({
        dockedBgResult,
        dockedStickyResult,
        peekNav: host.classifySidebarStickyMutationTarget(peekNav),
        peekNavSticky: host.classifySidebarStickyMutationTarget(peekNavSticky),
        asideSidebar: host.classifySidebarStickyMutationTarget(asideSidebar),
        partSidebar: host.classifySidebarStickyMutationTarget(partSidebar),
        ariaSidebar: host.classifySidebarStickyMutationTarget(ariaSidebar),
      }).toEqual({
        dockedBgResult: 'ignore',
        dockedStickyResult: 'ignore',
        peekNav: 'ignore',
        peekNavSticky: 'ignore',
        asideSidebar: 'ignore',
        partSidebar: 'ignore',
        ariaSidebar: 'ignore',
      });

      expect(computedStyleSpy).not.toHaveBeenCalled();
    });

    it('hasSidebarContainerMutation() detects newly added non-owned sidebar containers while ignoring owned nodes, unrelated portals, and non-childList records', () => {
      const { insetShell } = buildDockedShell();

      // Positive cases
      const addedNav = el('nav', { class: 'bg-sidebar' });
      insetShell.appendChild(addedNav);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: insetShell, addedNodes: [addedNav] }),
        ])
      ).toBe(true);

      const portalWithAside = el('div', { 'data-base-ui-portal': '' });
      const peekAside = el('aside', { 'data-testid': 'peek-sidebar' });
      portalWithAside.appendChild(peekAside);
      document.body.appendChild(portalWithAside);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [portalWithAside] }),
        ])
      ).toBe(true);

      const newSplit = el('div', { 'data-testid': 'sidebar-split' });
      newSplit.append(el('div', { class: 'bg-sidebar' }), el('div', { class: 'agy-sheet' }));
      insetShell.appendChild(newSplit);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: insetShell, addedNodes: [newSplit] }),
        ])
      ).toBe(true);

      const ariaNav = el('nav', { 'aria-label': 'Collapsible Sidebar' });
      document.body.appendChild(ariaNav);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [ariaNav] }),
        ])
      ).toBe(true);

      // Negative cases
      expect(host.hasSidebarContainerMutation([])).toBe(false);

      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ type: 'attributes', target: addedNav, attributeName: 'class' }),
          makeMutationRecord({ type: 'characterData', target: document.createTextNode('x') }),
        ])
      ).toBe(false);

      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: insetShell, removedNodes: [addedNav] }),
          makeMutationRecord({
            target: insetShell,
            addedNodes: [document.createTextNode('text'), document.createComment('comment')],
          }),
        ])
      ).toBe(false);

      // Owned sidebar container
      const ownedNav = el('nav', { class: 'bg-sidebar', 'data-apogee-owned': '1' });
      document.body.appendChild(ownedNav);
      const ownedWrap = el('div', { 'data-apogee-owned': '1' });
      ownedWrap.appendChild(el('nav', { class: 'bg-sidebar' }));
      document.body.appendChild(ownedWrap);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [ownedNav, ownedWrap] }),
        ])
      ).toBe(false);

      // Unrelated portal (tooltip / menu)
      const unrelatedPortal = el('div', { 'data-base-ui-portal': '' });
      unrelatedPortal.appendChild(el('div', { role: 'tooltip' }, 'Hint'));
      document.body.appendChild(unrelatedPortal);
      expect(
        host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [unrelatedPortal] }),
        ])
      ).toBe(false);
    });

    it('hasSidebarContainerMutation() ignores sidebar-like elements added inside forbidden subtrees (.agy-sheet, dialogs, Settings modal, active browser holes)', () => {
      const { sheet } = buildDockedShell();

      const navInSheet = el('nav', { class: 'bg-sidebar' });
      sheet.appendChild(navInSheet);

      const settingsModal = el('div', { class: 'settings-modal-container' });
      settingsModal.appendChild(
        el('aside', { 'data-testid': 'settings-sidebar', class: 'bg-sidebar' })
      );
      document.body.appendChild(settingsModal);

      const dialog = el('div', { role: 'dialog' });
      dialog.appendChild(el('nav', { class: 'bg-sidebar' }));
      document.body.appendChild(dialog);

      const alertDialog = el('div', { role: 'alertdialog' });
      alertDialog.appendChild(el('nav', { class: 'bg-sidebar' }));
      document.body.appendChild(alertDialog);

      const modalShell = el('div', { 'data-modal-shell': '' });
      modalShell.appendChild(el('nav', { class: 'bg-sidebar' }));
      document.body.appendChild(modalShell);

      const hole = el('div', { 'data-browser-hole': '1' });
      hole.appendChild(el('nav', { class: 'bg-sidebar' }));
      document.body.appendChild(hole);

      expect({
        sheet: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: sheet, addedNodes: [navInSheet] }),
        ]),
        settingsModal: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [settingsModal] }),
        ]),
        dialog: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [dialog] }),
        ]),
        alertDialog: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [alertDialog] }),
        ]),
        modalShell: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [modalShell] }),
        ]),
        browserHole: host.hasSidebarContainerMutation([
          makeMutationRecord({ target: document.body, addedNodes: [hole] }),
        ]),
      }).toEqual({
        sheet: false,
        settingsModal: false,
        dialog: false,
        alertDialog: false,
        modalShell: false,
        browserHole: false,
      });
    });
  });
});
