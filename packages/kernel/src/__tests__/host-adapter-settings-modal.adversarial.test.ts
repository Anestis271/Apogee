import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter } from '../host-adapter';
import type { SoftGlassTargetDescriptor } from '../host-adapter/types';
import { el, makeMutationRecord, mockRect, setViewportSize, type RectLike } from './_harness';

function box(node: HTMLElement, rect: RectLike): void {
  mockRect(node, rect, { setOffsetSize: true });
}

function findGlassTarget(
  targets: readonly SoftGlassTargetDescriptor[],
  node: HTMLElement
): SoftGlassTargetDescriptor | undefined {
  return targets.find((t) => t.element === node);
}

interface BuildSettingsModalOptions {
  shellMode?: 'dialog' | 'alertdialog' | 'modal-shell' | 'none';
  withAgyDialog?: boolean;
  extraDialogClasses?: string;
  radius?: string | null;
  topLeftRadius?: string | null;
  borderLeftWidth?: string;
  rect?: RectLike;
  withPortal?: boolean;
  withCenterWrapper?: boolean;
  withEnclosingDialog?: boolean;
  enclosingDialogRect?: RectLike;
  withBody?: boolean;
  withSidebar?: boolean;
  stickyMode?: 'class' | 'inline-style' | 'none';
  withToggleGroup?: boolean;
  dialogAttrs?: Record<string, string>;
}

function buildSettingsModal(options?: BuildSettingsModalOptions) {
  const shellMode = options?.shellMode ?? 'dialog';
  const withAgyDialog = options?.withAgyDialog !== false;

  const dialog = document.createElement('div');
  if (shellMode === 'dialog') {
    dialog.setAttribute('role', 'dialog');
  } else if (shellMode === 'alertdialog') {
    dialog.setAttribute('role', 'alertdialog');
  } else if (shellMode === 'modal-shell') {
    dialog.setAttribute('data-modal-shell', '');
  }

  const classList = [
    ...(withAgyDialog ? ['agy-dialog'] : []),
    'settings-modal-container',
    ...(options?.extraDialogClasses !== undefined ? [options.extraDialogClasses] : ['rounded-2xl']),
  ]
    .join(' ')
    .trim();
  dialog.className = classList;

  if (options?.radius !== undefined && options.radius !== null) {
    dialog.style.borderRadius = options.radius;
  } else if (options?.topLeftRadius !== undefined && options.topLeftRadius !== null) {
    dialog.style.borderTopLeftRadius = options.topLeftRadius;
  } else if (options?.radius === undefined && options?.topLeftRadius === undefined) {
    dialog.style.borderRadius = '24px';
  }

  if (options?.borderLeftWidth !== undefined) {
    dialog.style.borderLeftWidth = options.borderLeftWidth;
    dialog.style.borderLeftStyle = 'solid';
  }

  if (options?.dialogAttrs) {
    for (const [k, v] of Object.entries(options.dialogAttrs)) {
      dialog.setAttribute(k, v);
    }
  }

  const dialogRect = options?.rect ?? { top: 80, left: 260, width: 1024, height: 780 };
  box(dialog, dialogRect);

  let body: HTMLDivElement | null = null;
  let sidebar: HTMLDivElement | null = null;
  let sidebarSticky: HTMLDivElement | null = null;
  let contentPane: HTMLDivElement | null = null;
  let toggleGroup: HTMLDivElement | null = null;

  if (options?.withBody !== false) {
    body = document.createElement('div');
    body.className = 'flex h-full w-full bg-background';
    box(body, {
      top: dialogRect.top + 1,
      left: dialogRect.left + 1,
      width: dialogRect.width - 2,
      height: dialogRect.height - 2,
    });

    if (options?.withSidebar !== false) {
      sidebar = document.createElement('div');
      sidebar.setAttribute('data-testid', 'settings-sidebar');
      sidebar.className = 'w-60 shrink-0 overflow-y-auto bg-sidebar';
      box(sidebar, {
        top: dialogRect.top + 1,
        left: dialogRect.left + 1,
        width: 240,
        height: dialogRect.height - 2,
      });

      const stickyMode = options?.stickyMode ?? 'class';
      if (stickyMode === 'class') {
        sidebarSticky = document.createElement('div');
        sidebarSticky.className = 'sticky top-0 z-10 bg-sidebar px-3 py-2';
        sidebarSticky.appendChild(el('input', { type: 'search', placeholder: 'Search settings' }));
        box(sidebarSticky, { top: dialogRect.top + 1, left: dialogRect.left + 1, width: 240, height: 48 });
        sidebar.appendChild(sidebarSticky);
      } else if (stickyMode === 'inline-style') {
        sidebarSticky = document.createElement('div');
        sidebarSticky.className = 'top-0 z-10 bg-sidebar px-3 py-2';
        sidebarSticky.style.position = 'sticky';
        sidebarSticky.appendChild(el('input', { type: 'search', placeholder: 'Search settings' }));
        box(sidebarSticky, { top: dialogRect.top + 1, left: dialogRect.left + 1, width: 240, height: 48 });
        sidebar.appendChild(sidebarSticky);
      }

      const navItem = el('button', { type: 'button', class: 'w-full px-3 py-1.5 text-left' }, 'Appearance');
      sidebar.appendChild(navItem);
      body.appendChild(sidebar);
    }

    contentPane = document.createElement('div');
    contentPane.className = 'flex-1 overflow-y-auto p-6';
    box(contentPane, {
      top: dialogRect.top + 1,
      left: dialogRect.left + 241,
      width: dialogRect.width - 242,
      height: dialogRect.height - 2,
    });

    if (options?.withToggleGroup !== false) {
      toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-slot', 'toggle-group');
      toggleGroup.setAttribute('role', 'group');
      toggleGroup.className = 'inline-flex items-center rounded-lg p-0.5';
      const opt1 = el('button', { type: 'button', 'aria-pressed': 'true' }, 'System');
      const opt2 = el('button', { type: 'button', 'aria-pressed': 'false' }, 'Dark');
      toggleGroup.append(opt1, opt2);
      box(toggleGroup, { top: dialogRect.top + 80, left: dialogRect.left + 280, width: 200, height: 32 });
      contentPane.appendChild(toggleGroup);
    }

    body.appendChild(contentPane);
    dialog.appendChild(body);
  }

  let root: HTMLElement = dialog;
  let enclosingDialog: HTMLDivElement | null = null;
  if (options?.withEnclosingDialog) {
    enclosingDialog = document.createElement('div');
    enclosingDialog.setAttribute('role', 'dialog');
    enclosingDialog.setAttribute('data-open', '');
    enclosingDialog.className = 'fixed inset-0 flex items-center justify-center';
    box(enclosingDialog, options.enclosingDialogRect ?? { top: 0, left: 0, width: 1600, height: 960 });
    enclosingDialog.appendChild(root);
    root = enclosingDialog;
  }

  let centerWrapper: HTMLDivElement | null = null;
  if (options?.withCenterWrapper) {
    centerWrapper = document.createElement('div');
    centerWrapper.className = 'fixed inset-0 flex items-center justify-center animate-modalFadeIn';
    centerWrapper.style.opacity = '0';
    box(centerWrapper, { top: 0, left: 0, width: 1600, height: 960 });
    centerWrapper.appendChild(root);
    root = centerWrapper;
  }

  let portal: HTMLDivElement | null = null;
  if (options?.withPortal) {
    portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    portal.appendChild(root);
    root = portal;
  }

  return {
    root,
    portal,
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

describe('HostAdapter — Single-Shell Floating Settings Modal Soft Glass (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    setViewportSize(1600, 960);
    box(document.body, { top: 0, left: 0, width: 1600, height: 960 });
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ==========================================================================
  // 1. Eligible floating rounded Settings modal & sub-element discovery
  // ==========================================================================

  describe('1. collectSoftGlassTargets("primary") — floating rounded Settings modal & sub-elements', () => {
    it('collects [role="dialog"], [role="alertdialog"], and [data-modal-shell] floating rounded Settings shells as leaf-plate dialogs with disableSmoothHeight: true and native/fallback radiusPx', () => {
      const dialogVariant = buildSettingsModal({
        shellMode: 'dialog',
        radius: '20px',
        withCenterWrapper: true,
        rect: { top: 60, left: 100, width: 960, height: 740 },
      });

      const alertVariant = buildSettingsModal({
        shellMode: 'alertdialog',
        radius: null,
        topLeftRadius: '18px',
        rect: { top: 80, left: 200, width: 960, height: 740 },
      });

      const modalShellVariant = buildSettingsModal({
        shellMode: 'modal-shell',
        radius: null,
        topLeftRadius: null,
        rect: { top: 100, left: 300, width: 960, height: 740 },
      });

      document.body.append(dialogVariant.root, alertVariant.root, modalShellVariant.root);

      const targets = host.collectSoftGlassTargets('primary');

      const d1 = findGlassTarget(targets, dialogVariant.dialog);
      expect(d1).toBeDefined();
      expect(d1?.role).toBe('dialog');
      expect(d1?.mountMode).toBe('leaf-plate');
      expect(d1?.disableSmoothHeight).toBe(true);
      expect(d1?.gpuGlassEligible).toBeFalsy();
      expect(d1?.radiusPx).toBe(20);
      expect(d1?.modalWrapper).toBe(dialogVariant.centerWrapper);
      expect(d1?.settingsBodyElement).toBe(dialogVariant.body);
      expect(d1?.settingsSidebarElement).toBe(dialogVariant.sidebar);
      expect(d1?.settingsSidebarStickyElement).toBe(dialogVariant.sidebarSticky);

      const d2 = findGlassTarget(targets, alertVariant.dialog);
      expect(d2).toBeDefined();
      expect(d2?.role).toBe('dialog');
      expect(d2?.mountMode).toBe('leaf-plate');
      expect(d2?.disableSmoothHeight).toBe(true);
      expect(d2?.radiusPx).toBe(18);
      expect(d2?.settingsBodyElement).toBe(alertVariant.body);
      expect(d2?.settingsSidebarElement).toBe(alertVariant.sidebar);
      expect(d2?.settingsSidebarStickyElement).toBe(alertVariant.sidebarSticky);

      const d3 = findGlassTarget(targets, modalShellVariant.dialog);
      expect(d3).toBeDefined();
      expect(d3?.role).toBe('dialog');
      expect(d3?.mountMode).toBe('leaf-plate');
      expect(d3?.disableSmoothHeight).toBe(true);
      expect(d3?.radiusPx).toBe(24);
      expect(d3?.settingsBodyElement).toBe(modalShellVariant.body);
      expect(d3?.settingsSidebarElement).toBe(modalShellVariant.sidebar);
      expect(d3?.settingsSidebarStickyElement).toBe(modalShellVariant.sidebarSticky);
    });

    it('resolves settingsBodyElement wrapping [data-testid="settings-sidebar"] over sibling/inner .bg-background decoys, supports inline position:sticky sidebar header, and falls back to inner div.bg-background when sidebar is absent', () => {
      // Case A: Decoy sibling .bg-background before real body wrapping sidebar, plus inner .bg-background card,
      // inline position:sticky .bg-sidebar header, and decoy .sticky.bg-sidebar inside content pane
      const withInlineSticky = buildSettingsModal({
        stickyMode: 'inline-style',
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const decoyTopStrip = el('div', { class: 'bg-background h-8' });
      box(decoyTopStrip, { top: 81, left: 261, width: 1022, height: 32 });
      withInlineSticky.dialog.insertBefore(decoyTopStrip, withInlineSticky.body);

      const decoyInnerCard = el('div', { class: 'bg-background rounded-lg p-3' });
      const decoyContentSticky = el('div', { class: 'sticky top-0 bg-sidebar' });
      withInlineSticky.contentPane!.append(decoyInnerCard, decoyContentSticky);

      // Non-sticky .bg-sidebar and .sticky-without-bg-sidebar inside sidebar before real inline sticky
      const nonStickyBgSidebar = el('div', { class: 'bg-sidebar px-2' });
      const stickyNoBg = el('div', { class: 'sticky top-0 px-2' });
      withInlineSticky.sidebar!.insertBefore(nonStickyBgSidebar, withInlineSticky.sidebarSticky);
      withInlineSticky.sidebar!.insertBefore(stickyNoBg, withInlineSticky.sidebarSticky);

      // Case B: No [data-testid="settings-sidebar"] -> falls back to inner div.bg-background
      const fallbackNoSidebar = buildSettingsModal({
        withSidebar: false,
        rect: { top: 100, left: 280, width: 880, height: 680 },
      });
      // Non-div span.bg-background before div.bg-background must not steal fallback
      const spanDecoy = el('span', { class: 'bg-background' });
      fallbackNoSidebar.dialog.insertBefore(spanDecoy, fallbackNoSidebar.body);

      // Case C: No inner .bg-background at all -> settingsBodyElement is nullish
      const bareDialog = buildSettingsModal({
        withBody: false,
        rect: { top: 120, left: 300, width: 720, height: 540 },
      });

      document.body.append(withInlineSticky.root, fallbackNoSidebar.root, bareDialog.root);

      const targets = host.collectSoftGlassTargets('primary');

      const descA = findGlassTarget(targets, withInlineSticky.dialog);
      expect(descA?.settingsBodyElement).toBe(withInlineSticky.body);
      expect(descA?.settingsSidebarElement).toBe(withInlineSticky.sidebar);
      expect(descA?.settingsSidebarStickyElement).toBe(withInlineSticky.sidebarSticky);

      const descB = findGlassTarget(targets, fallbackNoSidebar.dialog);
      expect(descB?.settingsBodyElement).toBe(fallbackNoSidebar.body);
      expect(descB?.settingsSidebarElement ?? null).toBeNull();
      expect(descB?.settingsSidebarStickyElement ?? null).toBeNull();

      const descC = findGlassTarget(targets, bareDialog.dialog);
      expect(descC).toBeDefined();
      expect(descC?.settingsBodyElement ?? null).toBeNull();
      expect(descC?.settingsSidebarElement ?? null).toBeNull();
      expect(descC?.settingsSidebarStickyElement ?? null).toBeNull();
    });

    for (const [attrName, attrVal] of [
      ['data-apogee-owned', '1'],
      ['data-browser-hole', 'true'],
      ['data-has-browser-hole', 'true'],
    ] as const) {
      it(`strictly ignores [${attrName}="${attrVal}"] subtrees for Settings modal and all Settings sub-elements`, () => {
        // 1. Real Settings modal with a decoy subtree placed BEFORE the real body/sidebar/sticky
        const real = buildSettingsModal({ rect: { top: 80, left: 260, width: 1024, height: 760 } });
        const decoyWrap = el('div', { [attrName]: attrVal, 'data-decoy-kind': attrName });
        const decoyBody = el('div', { class: 'bg-background', 'data-decoy-kind': `${attrName}-body` });
        const decoySidebar = el('div', {
          'data-testid': 'settings-sidebar',
          class: 'bg-sidebar',
          'data-decoy-kind': `${attrName}-sidebar`,
        });
        const decoySticky = el('div', {
          class: 'sticky bg-sidebar',
          'data-decoy-kind': `${attrName}-sticky`,
        });
        decoySidebar.appendChild(decoySticky);
        decoyBody.appendChild(decoySidebar);
        decoyWrap.appendChild(decoyBody);
        real.dialog.insertBefore(decoyWrap, real.body);

        const innerStickyWrap = el('div', { [attrName]: attrVal });
        innerStickyWrap.appendChild(
          el('div', { class: 'sticky bg-sidebar', 'data-decoy-kind': `${attrName}-inner-sticky` })
        );
        real.sidebar!.insertBefore(innerStickyWrap, real.sidebarSticky);

        // 2. Settings modal whose ONLY body/sidebar/sticky live inside the forbidden subtree
        const onlyDecoys = buildSettingsModal({
          withBody: false,
          rect: { top: 100, left: 280, width: 900, height: 700 },
        });
        const onlyWrap = el('div', { [attrName]: attrVal });
        const onlyBody = el('div', { class: 'bg-background' });
        const onlySidebar = el('div', { 'data-testid': 'settings-sidebar' });
        onlySidebar.appendChild(el('div', { class: 'sticky bg-sidebar' }));
        onlyBody.appendChild(onlySidebar);
        onlyWrap.appendChild(onlyBody);
        onlyDecoys.dialog.appendChild(onlyWrap);

        // 3. Entire Settings modal mounted inside the forbidden subtree -> MUST NOT be collected
        const modalWrap = el('div', { [attrName]: attrVal });
        const wrappedModal = buildSettingsModal({ rect: { top: 120, left: 300, width: 800, height: 600 } });
        modalWrap.appendChild(wrappedModal.root);

        document.body.append(real.root, onlyDecoys.root, modalWrap);

        const targets = host.collectSoftGlassTargets('primary');

        const realDesc = findGlassTarget(targets, real.dialog);
        expect(realDesc, `${attrName}: real modal collected`).toBeDefined();
        expect(realDesc?.settingsBodyElement, `${attrName}: real body selected over decoy`).toBe(real.body);
        expect(realDesc?.settingsSidebarElement, `${attrName}: real sidebar selected over decoy`).toBe(real.sidebar);
        expect(realDesc?.settingsSidebarStickyElement, `${attrName}: real sticky selected over decoy`).toBe(
          real.sidebarSticky
        );

        const onlyDecoysDesc = findGlassTarget(targets, onlyDecoys.dialog);
        expect(onlyDecoysDesc, `${attrName}: only-decoys modal collected`).toBeDefined();
        expect(onlyDecoysDesc?.settingsBodyElement ?? null, `${attrName}: decoy body ignored`).toBeNull();
        expect(onlyDecoysDesc?.settingsSidebarElement ?? null, `${attrName}: decoy sidebar ignored`).toBeNull();
        expect(onlyDecoysDesc?.settingsSidebarStickyElement ?? null, `${attrName}: decoy sticky ignored`).toBeNull();

        expect(
          findGlassTarget(targets, wrappedModal.dialog),
          `${attrName}: Settings modal inside subtree must NOT be collected`
        ).toBeUndefined();
      });
    }
  });

  // ==========================================================================
  // 2. Hard exclusions, FastPick/QuickInput spoofing, closed states & sub-panel
  // ==========================================================================

  describe('2. Hard exclusions, spoofing resistance, closed/hidden states & sub-panel role', () => {
    it('excludes fullscreen/sharp Settings (rounded-none / sm:rounded-none / max-md:rounded-none) and plain .settings-modal-container without .agy-dialog', () => {
      const sharpDialog = buildSettingsModal({
        shellMode: 'dialog',
        extraDialogClasses: 'rounded-none',
        radius: '0px',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const smSharpDialog = buildSettingsModal({
        shellMode: 'dialog',
        extraDialogClasses: 'rounded-2xl sm:rounded-none',
        radius: '24px',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const alertSharpDialog = buildSettingsModal({
        shellMode: 'alertdialog',
        extraDialogClasses: 'max-md:rounded-none',
        radius: '24px',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const shellSharpDialog = buildSettingsModal({
        shellMode: 'modal-shell',
        extraDialogClasses: 'rounded-none',
        radius: '0px',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const plainWithRole = buildSettingsModal({
        shellMode: 'dialog',
        withAgyDialog: false,
        extraDialogClasses: 'rounded-2xl',
        radius: '24px',
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const plainWithModalShell = buildSettingsModal({
        shellMode: 'modal-shell',
        withAgyDialog: false,
        extraDialogClasses: 'rounded-2xl',
        radius: '24px',
        rect: { top: 90, left: 270, width: 1024, height: 760 },
      });

      const plainNoRole = buildSettingsModal({
        shellMode: 'none',
        withAgyDialog: false,
        extraDialogClasses: 'rounded-2xl',
        radius: '24px',
        rect: { top: 100, left: 280, width: 1024, height: 760 },
      });

      document.body.append(
        sharpDialog.root,
        smSharpDialog.root,
        alertSharpDialog.root,
        shellSharpDialog.root,
        plainWithRole.root,
        plainWithModalShell.root,
        plainNoRole.root
      );

      const targets = host.collectSoftGlassTargets('primary');
      for (const excluded of [
        sharpDialog.dialog,
        smSharpDialog.dialog,
        alertSharpDialog.dialog,
        shellSharpDialog.dialog,
        plainWithRole.dialog,
        plainWithModalShell.dialog,
        plainNoRole.dialog,
      ]) {
        expect(findGlassTarget(targets, excluded), excluded.className).toBeUndefined();
      }
    });

    it('rejects FastPick ([data-testid="fastpick"], .agy-fastpick) and Quick Input (.quick-input-widget) bearing .settings-modal-container', () => {
      const fastPickTestId = buildSettingsModal({
        shellMode: 'dialog',
        extraDialogClasses: 'rounded-2xl',
        dialogAttrs: { 'data-testid': 'fastpick' },
        rect: { top: 80, left: 400, width: 620, height: 420 },
      });

      const fastPickClass = buildSettingsModal({
        shellMode: 'dialog',
        extraDialogClasses: 'agy-fastpick rounded-2xl',
        rect: { top: 100, left: 420, width: 620, height: 420 },
      });

      const quickInput = buildSettingsModal({
        shellMode: 'dialog',
        extraDialogClasses: 'quick-input-widget rounded-2xl',
        rect: { top: 120, left: 440, width: 620, height: 420 },
      });

      const fastPickNoAgyDialog = buildSettingsModal({
        shellMode: 'none',
        withAgyDialog: false,
        extraDialogClasses: 'agy-fastpick rounded-2xl',
        dialogAttrs: { 'data-testid': 'fastpick' },
        rect: { top: 140, left: 460, width: 620, height: 420 },
      });

      const quickInputNoAgyDialog = buildSettingsModal({
        shellMode: 'none',
        withAgyDialog: false,
        extraDialogClasses: 'quick-input-widget rounded-2xl',
        rect: { top: 160, left: 480, width: 620, height: 420 },
      });

      document.body.append(
        fastPickTestId.root,
        fastPickClass.root,
        quickInput.root,
        fastPickNoAgyDialog.root,
        quickInputNoAgyDialog.root
      );

      const targets = host.collectSoftGlassTargets('primary');
      for (const spoof of [
        fastPickTestId.dialog,
        fastPickClass.dialog,
        quickInput.dialog,
        fastPickNoAgyDialog.dialog,
        quickInputNoAgyDialog.dialog,
      ]) {
        expect(findGlassTarget(targets, spoof), `${spoof.className} ${spoof.getAttribute('data-testid') ?? ''}`).toBeUndefined();
      }
    });

    it('never collects closed/hidden Settings modals (hidden, data-closed, data-state="closed", display:none) and never collects Settings modal under sub-panel surfaceRole', () => {
      const openModal = buildSettingsModal({
        dialogAttrs: { 'data-state': 'open' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const hiddenModal = buildSettingsModal({
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      hiddenModal.dialog.hidden = true;

      const dataClosedEmpty = buildSettingsModal({
        dialogAttrs: { 'data-closed': '' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const dataClosedTrue = buildSettingsModal({
        dialogAttrs: { 'data-closed': 'true' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const enclosingClosed = buildSettingsModal({
        withEnclosingDialog: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      enclosingClosed.enclosingDialog!.setAttribute('data-closed', '');

      const stateClosed = buildSettingsModal({
        dialogAttrs: { 'data-state': 'closed' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const displayNoneSelf = buildSettingsModal({
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      displayNoneSelf.dialog.style.display = 'none';

      const displayNoneAncestor = buildSettingsModal({
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      displayNoneAncestor.centerWrapper!.style.display = 'none';

      document.body.append(
        openModal.root,
        hiddenModal.root,
        dataClosedEmpty.root,
        dataClosedTrue.root,
        enclosingClosed.root,
        stateClosed.root,
        displayNoneSelf.root,
        displayNoneAncestor.root
      );

      const primaryTargets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(primaryTargets, openModal.dialog)).toBeDefined();

      for (const closed of [
        hiddenModal.dialog,
        dataClosedEmpty.dialog,
        dataClosedTrue.dialog,
        enclosingClosed.dialog,
        stateClosed.dialog,
        displayNoneSelf.dialog,
        displayNoneAncestor.dialog,
      ]) {
        expect(findGlassTarget(primaryTargets, closed)).toBeUndefined();
      }

      // sub-panel surfaceRole MUST NOT collect Settings modal even when open
      const subPanelTargets = host.collectSoftGlassTargets('sub-panel');
      expect(findGlassTarget(subPanelTargets, openModal.dialog)).toBeUndefined();
    });
  });

  // ==========================================================================
  // 3. Strict non-nesting invariant vs sibling portaled popups
  // ==========================================================================

  describe('3. Strict non-nesting inside .settings-modal-container vs eligible sibling portals', () => {
    function mountForbiddenNestedCandidates(container: HTMLElement): HTMLElement[] {
      const forbidden: HTMLElement[] = [];

      // 1. Nested dialogs (dialog, alertdialog, modal-shell)
      const nestedDialog = el('div', { role: 'dialog', class: 'agy-dialog rounded-xl' });
      nestedDialog.style.borderRadius = '14px';
      box(nestedDialog, { top: 160, left: 540, width: 420, height: 220 });

      const nestedAlert = el('div', { role: 'alertdialog', class: 'agy-dialog rounded-xl' });
      nestedAlert.style.borderRadius = '14px';
      box(nestedAlert, { top: 180, left: 560, width: 380, height: 180 });

      const nestedShell = el('div', { 'data-modal-shell': '', class: 'agy-dialog rounded-xl' });
      nestedShell.style.borderRadius = '14px';
      box(nestedShell, { top: 200, left: 580, width: 380, height: 180 });

      // 2. Nested FastPick & Quick Input
      const nestedFastPickTestId = el('div', { 'data-testid': 'fastpick', class: 'rounded-xl' });
      nestedFastPickTestId.style.borderRadius = '14px';
      box(nestedFastPickTestId, { top: 220, left: 540, width: 480, height: 260 });

      const nestedFastPickClass = el('div', { class: 'agy-fastpick rounded-xl' });
      nestedFastPickClass.style.borderRadius = '14px';
      box(nestedFastPickClass, { top: 230, left: 540, width: 480, height: 260 });

      const nestedQuickInput = el('div', { class: 'quick-input-widget rounded-xl' });
      nestedQuickInput.style.borderRadius = '12px';
      box(nestedQuickInput, { top: 240, left: 540, width: 480, height: 200 });

      // 3. Nested .md-code-surface & .mermaid-wrapper (even inside a spoofed autoscroll-viewport!)
      const spoofViewport = el('div', { 'data-testid': 'autoscroll-viewport' });
      box(spoofViewport, { top: 250, left: 520, width: 640, height: 320 });

      const nestedCode = el('div', { class: 'md-code-surface rounded-lg' });
      nestedCode.style.borderRadius = '10px';
      nestedCode.appendChild(el('pre', {}, 'const x = 1;'));
      box(nestedCode, { top: 260, left: 530, width: 580, height: 100 });

      const nestedMermaid = el('div', { class: 'mermaid-wrapper rounded-lg' });
      nestedMermaid.style.borderRadius = '10px';
      box(nestedMermaid, { top: 370, left: 530, width: 580, height: 100 });

      // 4. Nested user bubbles (both data-testid="user-message-bubble" and .agy-user-bubble)
      const nestedUserBubble = el('div', { 'data-testid': 'user-message-bubble' }, 'Nested prompt');
      nestedUserBubble.style.borderRadius = '18px';
      box(nestedUserBubble, { top: 480, left: 530, width: 320, height: 48 });

      const nestedAgyBubbleFrame = el('div', { class: 'agy-user-bubble-frame' });
      const nestedAgyBubble = el('div', { class: 'agy-user-bubble' }, 'Proceeded');
      nestedAgyBubble.style.borderRadius = '18px';
      box(nestedAgyBubble, { top: 540, left: 530, width: 140, height: 36 });
      nestedAgyBubbleFrame.appendChild(nestedAgyBubble);

      spoofViewport.append(nestedCode, nestedMermaid, nestedUserBubble, nestedAgyBubbleFrame);

      // 5. Nested Automation & Plugins page controls/cards
      const nestedSidecars = el('div', { 'data-testid': 'sidecars-view' });
      const nestedPromptBtn = el(
        'button',
        { 'data-testid': 'sidecar-create-with-prompt', class: 'rounded-lg' },
        'Create with prompt'
      );
      nestedPromptBtn.style.borderRadius = '8px';
      box(nestedPromptBtn, { top: 590, left: 530, width: 160, height: 34 });

      const nestedNewBtn = el('button', { 'data-testid': 'sidecar-new-button', class: 'rounded-lg' }, 'New');
      nestedNewBtn.style.borderRadius = '8px';
      box(nestedNewBtn, { top: 590, left: 700, width: 120, height: 34 });

      const nestedRemoteCard = el('div', { 'data-testid': 'remote-automation-chat-card', class: 'rounded-xl' });
      nestedRemoteCard.style.borderRadius = '12px';
      box(nestedRemoteCard, { top: 630, left: 530, width: 500, height: 80 });

      nestedSidecars.append(nestedPromptBtn, nestedNewBtn, nestedRemoteCard);

      const nestedPluginsRoot = el('div', { class: 'bg-background overflow-y-auto' });
      const nestedPluginsTabs = el('div', { 'data-testid': 'plugins-tabs', class: 'rounded-lg' });
      nestedPluginsTabs.style.borderRadius = '8px';
      box(nestedPluginsTabs, { top: 720, left: 530, width: 200, height: 34 });

      const nestedSpotlight = el('div', { class: 'agy-spotlight-card rounded-3xl' });
      nestedSpotlight.style.borderRadius = '24px';
      box(nestedSpotlight, { top: 760, left: 530, width: 500, height: 140 });

      const nestedDetail = el('div', { 'data-testid': 'plugin-detail' });
      const nestedSuggestedList = el('div', {
        'data-testid': 'plugin-suggested-prompt-list',
        class: 'rounded-xl',
      });
      nestedSuggestedList.style.borderRadius = '12px';
      box(nestedSuggestedList, { top: 910, left: 530, width: 500, height: 80 });
      nestedDetail.appendChild(nestedSuggestedList);

      nestedPluginsRoot.append(nestedPluginsTabs, nestedSpotlight, nestedDetail);

      container.append(
        nestedDialog,
        nestedAlert,
        nestedShell,
        nestedFastPickTestId,
        nestedFastPickClass,
        nestedQuickInput,
        spoofViewport,
        nestedSidecars,
        nestedPluginsRoot
      );

      forbidden.push(
        nestedDialog,
        nestedAlert,
        nestedShell,
        nestedFastPickTestId,
        nestedFastPickClass,
        nestedQuickInput,
        nestedCode,
        nestedMermaid,
        nestedUserBubble,
        nestedAgyBubble,
        nestedPromptBtn,
        nestedNewBtn,
        nestedRemoteCard,
        nestedPluginsTabs,
        nestedSpotlight,
        nestedSuggestedList
      );
      return forbidden;
    }

    it('strictly refuses ANY nested dialog, FastPick, Quick Input, .md-code-surface, Automation/Plugins control/card, or user bubble inside floating rounded .settings-modal-container', () => {
      const floatingSettings = buildSettingsModal({
        rect: { top: 60, left: 240, width: 1024, height: 800 },
      });
      const forbiddenInFloating = mountForbiddenNestedCandidates(floatingSettings.contentPane!);
      document.body.appendChild(floatingSettings.root);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, floatingSettings.dialog)).toBeDefined();

      const leakedFloating = forbiddenInFloating
        .filter((n) => findGlassTarget(targets, n) !== undefined)
        .map((n) => `${n.getAttribute('data-testid') ?? n.className} (role=${findGlassTarget(targets, n)?.role})`);
      expect(leakedFloating, 'leaked inside floating rounded .settings-modal-container').toEqual([]);
    });

    it('strictly refuses ANY nested dialog, FastPick, Quick Input, .md-code-surface, Automation/Plugins control/card, or user bubble inside sharp rounded-none .settings-modal-container', () => {
      const sharpSettings = buildSettingsModal({
        extraDialogClasses: 'rounded-none',
        radius: '0px',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });
      const forbiddenInSharp = mountForbiddenNestedCandidates(sharpSettings.contentPane!);
      document.body.appendChild(sharpSettings.root);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, sharpSettings.dialog)).toBeUndefined();

      const leakedSharp = forbiddenInSharp
        .filter((n) => findGlassTarget(targets, n) !== undefined)
        .map((n) => `${n.getAttribute('data-testid') ?? n.className} (role=${findGlassTarget(targets, n)?.role})`);
      expect(leakedSharp, 'leaked inside sharp rounded-none .settings-modal-container').toEqual([]);
    });

    it('keeps sibling portaled popups ([data-select-popup], confirmation .agy-dialog) mounted outside .settings-modal-container in document.body eligible', () => {
      const settings = buildSettingsModal({
        withPortal: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const selectPortal = el('div', { 'data-base-ui-portal': '' });
      const selectPopup = el('div', {
        'data-select-popup': '',
        'data-open': '',
        class: 'agy-overlay surface-glass rounded-xl',
      });
      selectPopup.style.borderRadius = '12px';
      box(selectPopup, { top: 240, left: 680, width: 220, height: 180 });
      selectPortal.appendChild(selectPopup);

      const confirmPortal = el('div', { 'data-base-ui-portal': '' });
      const confirmDialog = el('div', {
        role: 'alertdialog',
        class: 'agy-dialog rounded-2xl',
      });
      confirmDialog.style.borderRadius = '16px';
      box(confirmDialog, { top: 320, left: 560, width: 420, height: 200 });
      confirmPortal.appendChild(confirmDialog);

      document.body.append(settings.root, selectPortal, confirmPortal);

      const targets = host.collectSoftGlassTargets('primary');

      const settingsDesc = findGlassTarget(targets, settings.dialog);
      const selectDesc = findGlassTarget(targets, selectPopup);
      const confirmDesc = findGlassTarget(targets, confirmDialog);

      expect(settingsDesc).toBeDefined();
      expect(settingsDesc?.role).toBe('dialog');
      expect(settingsDesc?.mountMode).toBe('leaf-plate');

      expect(selectDesc).toBeDefined();
      expect(selectDesc?.mountMode).toBe('leaf-plate');
      expect(settings.dialog.contains(selectPopup)).toBe(false);

      expect(confirmDesc).toBeDefined();
      expect(confirmDesc?.role).toBe('dialog');
      expect(confirmDesc?.mountMode).toBe('leaf-plate');
      expect(settings.dialog.contains(confirmDialog)).toBe(false);
    });
  });

  // ==========================================================================
  // 4. collectNonGlassModalOccluders()
  // ==========================================================================

  describe('4. collectNonGlassModalOccluders()', () => {
    it('excludes floating rounded Settings modal on Frame 0 (before attachment) and when wrapped in an enclosing [role="dialog"], while retaining rounded-none / sm:rounded-none / plain .settings-modal-container', () => {
      // Frame-0 floating Settings modal inside .animate-modalFadeIn (opacity: 0) & enclosing [role="dialog"]
      const frame0Wrapped = buildSettingsModal({
        withCenterWrapper: true,
        withEnclosingDialog: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
        enclosingDialogRect: { top: 70, left: 250, width: 1044, height: 780 },
      });
      frame0Wrapped.dialog.style.opacity = '0';

      // Direct floating rounded Settings modal (Frame 0, no wrapper)
      const frame0Direct = buildSettingsModal({
        shellMode: 'alertdialog',
        rect: { top: 90, left: 270, width: 980, height: 720 },
      });

      // Excluded sharp Settings (rounded-none) -> MUST remain occluder
      const sharpSettings = buildSettingsModal({
        extraDialogClasses: 'rounded-none',
        radius: '0px',
        rect: { top: 10, left: 20, width: 1400, height: 900 },
      });

      // Excluded responsive sharp Settings (sm:rounded-none) -> MUST remain occluder
      const smSharpSettings = buildSettingsModal({
        extraDialogClasses: 'rounded-2xl sm:rounded-none',
        radius: '24px',
        rect: { top: 30, left: 40, width: 1300, height: 860 },
      });

      // Excluded plain .settings-modal-container without .agy-dialog -> MUST remain occluder
      const plainSettings = buildSettingsModal({
        shellMode: 'dialog',
        withAgyDialog: false,
        extraDialogClasses: 'rounded-2xl',
        rect: { top: 120, left: 160, width: 900, height: 680 },
      });

      // Closed sharp Settings MUST NOT occlude
      const closedSharp = buildSettingsModal({
        extraDialogClasses: 'rounded-none',
        dialogAttrs: { 'data-closed': '' },
        rect: { top: 50, left: 60, width: 1200, height: 800 },
      });

      document.body.append(
        frame0Wrapped.root,
        frame0Direct.root,
        sharpSettings.root,
        smSharpSettings.root,
        plainSettings.root,
        closedSharp.root
      );

      const occluders = host.collectNonGlassModalOccluders();

      // Floating rounded Settings & its enclosing [role="dialog"] MUST be excluded
      expect(occluders).not.toContainEqual({ top: 80, left: 260, width: 1024, height: 760 });
      expect(occluders).not.toContainEqual({ top: 70, left: 250, width: 1044, height: 780 });
      expect(occluders).not.toContainEqual({ top: 90, left: 270, width: 980, height: 720 });

      // Non-glass Settings shells MUST remain occluders
      expect(occluders).toContainEqual({ top: 10, left: 20, width: 1400, height: 900 });
      expect(occluders).toContainEqual({ top: 30, left: 40, width: 1300, height: 860 });
      expect(occluders).toContainEqual({ top: 120, left: 160, width: 900, height: 680 });

      // Closed sharp modal MUST NOT occlude
      expect(occluders).not.toContainEqual({ top: 50, left: 60, width: 1200, height: 800 });
    });
  });

  // ==========================================================================
  // 5. collectCanvasBackdropClearTargets('primary') & fast-path stageClear
  // ==========================================================================

  describe('5. collectCanvasBackdropClearTargets("primary") exclusion', () => {
    it('NEVER collects Settings modal .bg-background nodes (floating or sharp), while still clearing normal workbench/page .bg-background controls', () => {
      // Positive control: Automation view .bg-background outside Settings
      const sidecarsView = el('div', {
        'data-testid': 'sidecars-view',
        class: 'flex flex-col h-full bg-background',
      });
      const sidecarsPanel = el('div', { class: 'bg-background p-4' });
      sidecarsView.appendChild(sidecarsPanel);

      // Floating rounded Settings modal (including nested .bg-background & spoofed sidecars-view inside it)
      const floating = buildSettingsModal({ rect: { top: 80, left: 260, width: 1024, height: 760 } });
      const innerSectionBg = el('div', { class: 'bg-background p-4' });
      const spoofSidecarsInsideSettings = el('div', {
        'data-testid': 'sidecars-view',
        class: 'bg-background',
      });
      floating.contentPane!.append(innerSectionBg, spoofSidecarsInsideSettings);

      // Sharp rounded-none Settings modal
      const sharp = buildSettingsModal({
        extraDialogClasses: 'rounded-none',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      document.body.append(sidecarsView, floating.root, sharp.root);

      const clearTargets = host.collectCanvasBackdropClearTargets('primary');
      expect(clearTargets).toContain(sidecarsView);
      expect(clearTargets).toContain(sidecarsPanel);

      const forbiddenNodes = [
        floating.dialog,
        floating.body!,
        floating.sidebar!,
        floating.sidebarSticky!,
        innerSectionBg,
        spoofSidecarsInsideSettings,
        sharp.dialog,
        sharp.body!,
        sharp.sidebar!,
        sharp.sidebarSticky!,
      ];
      for (const node of forbiddenNodes) {
        expect(clearTargets, `must never stage-clear ${node.className}`).not.toContain(node);
      }

      // Fast-path stageClear on portal mount & dynamic tab switch MUST ALSO exclude Settings .bg-background
      const fastMount = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [floating.root] }),
      ]);
      const fastTabSwitch = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: floating.contentPane!,
          addedNodes: [innerSectionBg, spoofSidecarsInsideSettings],
        }),
      ]);
      for (const node of forbiddenNodes) {
        expect(fastMount.stageClear).not.toContain(node);
        expect(fastTabSwitch.stageClear).not.toContain(node);
      }
    });
  });

  // ==========================================================================
  // 6. Toggle group collection (full scan & zero-reflow fast path)
  // ==========================================================================

  describe('6. collectCodeBlockChrome().toggleGroups & collectImmediateStageFastTargets().toggleGroups', () => {
    it('collects [data-slot="toggle-group"] inside eligible floating rounded Settings modals on both full scan and zero-reflow portal/tab-switch mutations', () => {
      const dialogSettings = buildSettingsModal({
        shellMode: 'dialog',
        withPortal: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const alertSettings = buildSettingsModal({
        shellMode: 'alertdialog',
        rect: { top: 100, left: 280, width: 1000, height: 720 },
      });

      const modalShellSettings = buildSettingsModal({
        shellMode: 'modal-shell',
        rect: { top: 120, left: 300, width: 1000, height: 720 },
      });

      document.body.append(dialogSettings.root, alertSettings.root, modalShellSettings.root);

      // 1. Full scan via collectCodeBlockChrome()
      const chrome = host.collectCodeBlockChrome();
      expect(chrome.toggleGroups).toContain(dialogSettings.toggleGroup);
      expect(chrome.toggleGroups).toContain(alertSettings.toggleGroup);
      expect(chrome.toggleGroups).toContain(modalShellSettings.toggleGroup);
      // No duplicates
      expect(chrome.toggleGroups.filter((g) => g === dialogSettings.toggleGroup)).toHaveLength(1);

      // 2. Zero-reflow fast path: initial portal mount
      const fastPortal = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [dialogSettings.root],
        }),
      ]);
      expect(fastPortal.toggleGroups ?? []).toContain(dialogSettings.toggleGroup);

      // 3. Zero-reflow fast path: dynamic tab switch adding a new panel containing toggle-group
      const newTabPanel = el('div', { class: 'space-y-4' });
      const tabToggle = el('div', { 'data-slot': 'toggle-group', role: 'group' });
      newTabPanel.appendChild(tabToggle);
      dialogSettings.contentPane!.appendChild(newTabPanel);

      const fastTab = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: dialogSettings.contentPane!,
          addedNodes: [newTabPanel],
        }),
      ]);
      expect(fastTab.toggleGroups ?? []).toContain(tabToggle);

      // 4. Zero-reflow fast path: direct insertion of [data-slot="toggle-group"] itself
      const directToggle = el('div', { 'data-slot': 'toggle-group', role: 'group' });
      dialogSettings.contentPane!.appendChild(directToggle);

      const fastDirect = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: dialogSettings.contentPane!,
          addedNodes: [directToggle],
        }),
      ]);
      expect(fastDirect.toggleGroups ?? []).toContain(directToggle);
    });

    function mountExcludedToggleGroupFixtures() {
      const sharp = buildSettingsModal({
        extraDialogClasses: 'rounded-none',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const smSharp = buildSettingsModal({
        extraDialogClasses: 'rounded-2xl sm:rounded-none',
        rect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      const plain = buildSettingsModal({
        withAgyDialog: false,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const fastPickSpoof = buildSettingsModal({
        dialogAttrs: { 'data-testid': 'fastpick' },
        rect: { top: 80, left: 400, width: 600, height: 400 },
      });

      const quickInputSpoof = buildSettingsModal({
        extraDialogClasses: 'quick-input-widget rounded-2xl',
        rect: { top: 80, left: 400, width: 600, height: 400 },
      });

      const closedDataClosed = buildSettingsModal({
        dialogAttrs: { 'data-closed': '' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const closedHidden = buildSettingsModal({
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      closedHidden.dialog.hidden = true;

      const closedState = buildSettingsModal({
        dialogAttrs: { 'data-state': 'closed' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });

      const closedDisplayNone = buildSettingsModal({
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      closedDisplayNone.dialog.style.display = 'none';

      // Eligible Settings modal containing owned & browser-hole decoy toggle-groups
      const eligible = buildSettingsModal({
        withToggleGroup: false,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      const ownedWrap = el('div', { 'data-apogee-owned': '1' });
      const ownedToggle = el('div', { 'data-slot': 'toggle-group' });
      ownedWrap.appendChild(ownedToggle);

      const holeWrap = el('div', { 'data-browser-hole': 'true' });
      const holeToggle = el('div', { 'data-slot': 'toggle-group' });
      holeWrap.appendChild(holeToggle);

      const hasHoleWrap = el('div', { 'data-has-browser-hole': 'true' });
      const hasHoleToggle = el('div', { 'data-slot': 'toggle-group' });
      hasHoleWrap.appendChild(hasHoleToggle);

      eligible.contentPane!.append(ownedWrap, holeWrap, hasHoleWrap);

      document.body.append(
        sharp.root,
        smSharp.root,
        plain.root,
        fastPickSpoof.root,
        quickInputSpoof.root,
        closedDataClosed.root,
        closedHidden.root,
        closedState.root,
        closedDisplayNone.root,
        eligible.root
      );

      const forbiddenToggles: Array<[string, HTMLElement]> = [
        ['sharp:rounded-none', sharp.toggleGroup!],
        ['sharp:sm:rounded-none', smSharp.toggleGroup!],
        ['plain:no-agy-dialog', plain.toggleGroup!],
        ['spoof:fastpick', fastPickSpoof.toggleGroup!],
        ['spoof:quick-input-widget', quickInputSpoof.toggleGroup!],
        ['closed:data-closed', closedDataClosed.toggleGroup!],
        ['closed:hidden', closedHidden.toggleGroup!],
        ['closed:data-state=closed', closedState.toggleGroup!],
        ['closed:display=none', closedDisplayNone.toggleGroup!],
        ['owned:data-apogee-owned', ownedToggle],
        ['browser-hole:data-browser-hole', holeToggle],
        ['browser-hole:data-has-browser-hole', hasHoleToggle],
      ];

      return {
        sharp,
        smSharp,
        plain,
        fastPickSpoof,
        quickInputSpoof,
        closedDataClosed,
        closedHidden,
        closedState,
        closedDisplayNone,
        eligible,
        ownedWrap,
        holeWrap,
        hasHoleWrap,
        forbiddenToggles,
      };
    }

    it('collectCodeBlockChrome().toggleGroups refuses toggle-groups inside sharp/rounded-none Settings, plain .settings-modal-container, FastPick/QuickInput spoofs, closed/hidden Settings, owned, and browser-hole subtrees', () => {
      const fx = mountExcludedToggleGroupFixtures();
      const chrome = host.collectCodeBlockChrome();
      const leakedFullScan = fx.forbiddenToggles
        .filter(([, tg]) => chrome.toggleGroups.includes(tg))
        .map(([label]) => label);
      expect(leakedFullScan, 'collectCodeBlockChrome().toggleGroups leaks').toEqual([]);
    });

    it('collectImmediateStageFastTargets().toggleGroups refuses toggle-groups inside sharp/rounded-none Settings, plain .settings-modal-container, FastPick/QuickInput spoofs, closed/hidden Settings, owned, and browser-hole subtrees', () => {
      const fx = mountExcludedToggleGroupFixtures();
      const records: MutationRecord[] = [
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [
            fx.sharp.root,
            fx.smSharp.root,
            fx.plain.root,
            fx.fastPickSpoof.root,
            fx.quickInputSpoof.root,
            fx.closedDataClosed.root,
            fx.closedHidden.root,
            fx.closedState.root,
            fx.closedDisplayNone.root,
            document.createTextNode('harmless text node'),
          ],
        }),
        makeMutationRecord({
          type: 'childList',
          target: fx.eligible.contentPane!,
          addedNodes: [fx.ownedWrap, fx.holeWrap, fx.hasHoleWrap],
        }),
        makeMutationRecord({
          type: 'childList',
          target: fx.sharp.contentPane!,
          addedNodes: [fx.sharp.toggleGroup!],
        }),
        makeMutationRecord({
          type: 'childList',
          target: fx.plain.contentPane!,
          addedNodes: [fx.plain.toggleGroup!],
        }),
      ];

      const fast = host.collectImmediateStageFastTargets(records);
      const fastList = fast.toggleGroups ?? [];
      const leakedFastPath = fx.forbiddenToggles
        .filter(([, tg]) => fastList.includes(tg))
        .map(([label]) => label);
      expect(leakedFastPath, 'collectImmediateStageFastTargets().toggleGroups leaks').toEqual([]);
    });
  });

  // ==========================================================================
  // 7. hasPopupMutation(records)
  // ==========================================================================

  describe('7. hasPopupMutation(records)', () => {
    it('detects Settings modal mount, removal, and open/close/class attribute mutations while ignoring unrelated and Apogee-owned mutations', () => {
      const settings = buildSettingsModal({
        withPortal: true,
        withCenterWrapper: true,
        rect: { top: 80, left: 260, width: 1024, height: 760 },
      });
      document.body.appendChild(settings.root);

      // 1. Adding portal / wrapper containing Settings modal -> true
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: document.body,
            addedNodes: [settings.root],
          }),
        ])
      ).toBe(true);

      // 2. Removing Settings modal -> true
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: settings.centerWrapper!,
            removedNodes: [settings.dialog],
          }),
        ])
      ).toBe(true);

      // 3. Attribute mutations on Settings modal (data-closed, hidden, data-state) -> true
      for (const attributeName of ['data-closed', 'hidden', 'data-state'] as const) {
        expect(
          host.hasPopupMutation([
            makeMutationRecord({
              type: 'attributes',
              target: settings.dialog,
              attributeName,
            }),
          ]),
          `attributeName=${attributeName}`
        ).toBe(true);
      }

      // 4. Unrelated DOM mutation outside any popup/dialog -> false
      const unrelatedHost = el('div', { class: 'p-2' });
      const unrelatedSpan = el('span', {}, 'hello');
      document.body.appendChild(unrelatedHost);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: unrelatedHost,
            addedNodes: [unrelatedSpan],
          }),
        ])
      ).toBe(false);

      // 5. Apogee-owned node mutation -> false (no self-trigger feedback loop)
      const owned = el('div', { 'data-apogee-owned': '1', class: 'agy-dialog settings-modal-container' });
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: document.body,
            addedNodes: [owned],
          }),
        ])
      ).toBe(false);
    });
  });
});
