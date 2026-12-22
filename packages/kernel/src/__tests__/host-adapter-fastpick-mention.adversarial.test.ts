import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HostAdapter,
  type PopupFadeHostDescriptor,
  type SoftGlassTargetDescriptor,
} from '../host-adapter';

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
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

function makeMutationRecord(init: {
  type: 'childList' | 'attributes';
  target: Node;
  addedNodes?: Node[];
  removedNodes?: Node[];
  attributeName?: string | null;
}): MutationRecord {
  const added = init.addedNodes ?? [];
  const removed = init.removedNodes ?? [];
  return {
    type: init.type,
    target: init.target,
    addedNodes: added as unknown as NodeList,
    removedNodes: removed as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: init.attributeName ?? null,
    attributeNamespace: null,
    oldValue: null,
  };
}

function findTarget(
  targets: readonly SoftGlassTargetDescriptor[],
  el: HTMLElement
): SoftGlassTargetDescriptor | undefined {
  return targets.find((t) => t.element === el);
}

function findFadeHost(
  hosts: readonly PopupFadeHostDescriptor[],
  el: HTMLElement
): PopupFadeHostDescriptor | undefined {
  return hosts.find((h) => h.element === el);
}

function buildFastPickModal(options?: {
  variant?: 'testid' | 'class' | 'both' | 'quick-input';
  radius?: string;
  extraClasses?: string;
  withPortal?: boolean;
  withCenterWrapper?: boolean;
  wrapperDepth?: 1 | 2 | 3 | 4;
  withModalShell?: boolean;
  shellRect?: { top: number; left: number; width: number; height: number };
  rect?: { top: number; left: number; width: number; height: number };
  withInnerListbox?: boolean;
}) {
  const variant = options?.variant ?? 'both';
  const portal = options?.withPortal === false ? null : document.createElement('div');
  if (portal) portal.setAttribute('data-base-ui-portal', '');

  let wrapper: HTMLDivElement | null = null;
  if (options?.withCenterWrapper !== false) {
    wrapper = document.createElement('div');
    wrapper.className = 'fixed inset-0 flex items-start justify-center animate-modalFadeIn';
    wrapper.style.opacity = '0';
    mockRect(wrapper, { top: 0, left: 0, width: 1440, height: 900 });
  }

  let modalShell: HTMLDivElement | null = null;
  if (options?.withModalShell !== false) {
    modalShell = document.createElement('div');
    modalShell.setAttribute('role', 'dialog');
    modalShell.setAttribute('data-modal-shell', '');
    modalShell.setAttribute('data-open', '');
    mockRect(modalShell, options?.shellRect ?? { top: 80, left: 420, width: 600, height: 420 });
  }

  const panel = document.createElement('div');
  const classes: string[] = [];
  if (variant === 'testid' || variant === 'both') {
    panel.setAttribute('data-testid', 'fastpick');
  }
  if (variant === 'class' || variant === 'both') {
    classes.push('agy-fastpick');
  }
  if (variant === 'quick-input') {
    classes.push('quick-input-widget');
  }
  if (options?.extraClasses) {
    classes.push(options.extraClasses);
  }
  if (classes.length > 0) {
    panel.className = classes.join(' ');
  }
  if (options?.radius !== undefined) {
    panel.style.borderRadius = options.radius;
  }
  mockRect(panel, options?.rect ?? { top: 80, left: 420, width: 600, height: 420 });

  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Search files or conversations...';
  panel.appendChild(input);

  let listbox: HTMLDivElement | null = null;
  if (options?.withInnerListbox !== false) {
    listbox = document.createElement('div');
    listbox.setAttribute('role', 'listbox');
    listbox.className = 'overflow-y-auto';
    mockRect(listbox, { top: 132, left: 424, width: 592, height: 360 });
    for (let i = 0; i < 3; i += 1) {
      const opt = document.createElement('div');
      opt.setAttribute('role', 'option');
      opt.textContent = `Result ${i + 1}`;
      listbox.appendChild(opt);
    }
    panel.appendChild(listbox);
  }

  // Assemble nesting chain according to wrapperDepth (distance from panel up to .animate-modalFadeIn)
  const depth = options?.wrapperDepth ?? (modalShell ? 2 : 1);
  let current: HTMLElement = panel;
  if (wrapper) {
    const intermediateCount = Math.max(0, depth - 1);
    let shellUsed = false;
    for (let step = 0; step < intermediateCount; step += 1) {
      if (modalShell && !shellUsed) {
        modalShell.appendChild(current);
        current = modalShell;
        shellUsed = true;
      } else {
        const spacer = document.createElement('div');
        spacer.className = `fastpick-spacer-${step}`;
        spacer.appendChild(current);
        current = spacer;
      }
    }
    wrapper.appendChild(current);
    current = wrapper;
    if (modalShell && !shellUsed) {
      // Depth=1 with modalShell requested: place shell outside wrapper
      modalShell.appendChild(current);
      current = modalShell;
    }
  } else if (modalShell) {
    modalShell.appendChild(current);
    current = modalShell;
  }

  if (portal) {
    portal.appendChild(current);
    current = portal;
  }

  return { root: current, portal, wrapper, modalShell, panel, input, listbox };
}

function buildSelectPopup(options?: {
  radius?: string;
  side?: string;
  open?: boolean;
  starting?: boolean;
  ending?: boolean;
  withPortal?: boolean;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const portal = options?.withPortal === false ? null : document.createElement('div');
  if (portal) portal.setAttribute('data-base-ui-portal', '');

  const positioner = document.createElement('div');
  positioner.setAttribute('role', 'presentation');
  const side = options?.side ?? 'bottom';
  positioner.setAttribute('data-side', side);
  if (options?.open !== false) positioner.setAttribute('data-open', '');
  positioner.style.position = 'fixed';
  positioner.style.transform = 'translate3d(440px, 140px, 0px)';

  const popup = document.createElement('div');
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('data-select-popup', '');
  popup.setAttribute('data-side', side);
  if (options?.open !== false) popup.setAttribute('data-open', '');
  if (options?.starting) popup.setAttribute('data-starting-style', '');
  if (options?.ending) popup.setAttribute('data-ending-style', '');
  popup.className = 'agy-overlay surface-glass bg-card rounded-lg animate-slideIn';
  if (options?.radius !== undefined) {
    popup.style.borderRadius = options.radius;
  }
  mockRect(popup, options?.rect ?? { top: 140, left: 440, width: 220, height: 156 });

  for (const label of ['All', 'Files', 'Conversations']) {
    const opt = document.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = label;
    popup.appendChild(opt);
  }

  positioner.appendChild(popup);
  if (portal) portal.appendChild(positioner);

  return { root: portal ?? positioner, portal, positioner, popup };
}

function buildComposerWithMentionMenu(options?: {
  menuKind?: 'mention' | 'chat-mention';
  radius?: string;
  placement?: string;
  side?: string;
  className?: string;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const composer = document.createElement('div');
  composer.className = 'surface-composer relative flex flex-col';
  mockRect(composer, { top: 760, left: 380, width: 760, height: 100 });

  const card = document.createElement('div');
  card.className = 'surface-composer-card rounded-2xl';
  card.style.borderRadius = '20px';
  mockRect(card, { top: 760, left: 380, width: 760, height: 100 });

  const menu = document.createElement('div');
  menu.setAttribute('role', 'listbox');
  const kind = options?.menuKind ?? 'mention';
  if (kind === 'chat-mention') {
    menu.setAttribute('data-chat-mention-menu', '');
    menu.className = options?.className ?? 'bottom-full overflow-y-auto rounded-xl bg-card';
    menu.style.overflowY = 'auto';
  } else {
    menu.setAttribute('data-mention-menu', '');
    menu.className = options?.className ?? 'bottom-full rounded-2xl bg-card';
  }
  if (options?.placement !== undefined) {
    menu.setAttribute('data-placement', options.placement);
  }
  if (options?.side !== undefined) {
    menu.setAttribute('data-side', options.side);
  }
  if (options?.radius !== undefined) {
    menu.style.borderRadius = options.radius;
  }
  mockRect(menu, options?.rect ?? { top: 520, left: 380, width: 340, height: 224 });

  const optionsEls: HTMLDivElement[] = [];
  for (const text of ['/plan', '/review', '@src/index.ts']) {
    const opt = document.createElement('div');
    opt.setAttribute('role', 'option');
    opt.textContent = text;
    optionsEls.push(opt);
    menu.appendChild(opt);
  }

  composer.append(menu, card);
  return { composer, card, menu, optionsEls };
}

describe('HostAdapter FastPick, Quick Input, Base UI Select & Composer Mention Popovers (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    setViewportSize(1440, 900);
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('1. FastPick & Quick Input discovery, native radii, fallbacks & exclusions', () => {
    it('collects [data-testid="fastpick"], .agy-fastpick, .quick-input-widget, and .agy-dialog as role="dialog" leaf-plate with sampled radii and distinct fallbacks (12px / 6px / 24px), deduplicating combined attributes', () => {
      // 1. [data-testid="fastpick"] with uncomputed radius -> 12px fallback
      const fpTestidFallback = buildFastPickModal({
        variant: 'testid',
        rect: { top: 60, left: 100, width: 520, height: 320 },
      });

      // 2. .agy-fastpick with explicit 18px radius
      const fpClassCustom = buildFastPickModal({
        variant: 'class',
        radius: '18px',
        rect: { top: 60, left: 660, width: 520, height: 320 },
      });

      // 3. Combined [data-testid="fastpick"].agy-fastpick.agy-dialog -> deduplicated to 1 entry, 12px fallback
      const fpCombined = buildFastPickModal({
        variant: 'both',
        extraClasses: 'agy-dialog',
        rect: { top: 420, left: 100, width: 520, height: 280 },
      });

      // 4. .quick-input-widget uncomputed -> 6px fallback
      const qiFallback = buildFastPickModal({
        variant: 'quick-input',
        rect: { top: 420, left: 660, width: 520, height: 260 },
      });

      // 5. .quick-input-widget with explicit 10px radius
      const qiCustom = buildFastPickModal({
        variant: 'quick-input',
        radius: '10px',
        rect: { top: 700, left: 660, width: 520, height: 180 },
      });

      // 6. Standard .agy-dialog with uncomputed radius -> 24px fallback
      const agyDialogFallback = document.createElement('div');
      agyDialogFallback.setAttribute('role', 'dialog');
      agyDialogFallback.className = 'agy-dialog';
      mockRect(agyDialogFallback, { top: 700, left: 100, width: 460, height: 180 });

      document.body.append(
        fpTestidFallback.root,
        fpClassCustom.root,
        fpCombined.root,
        qiFallback.root,
        qiCustom.root,
        agyDialogFallback
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, fpTestidFallback.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, fpClassCustom.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 18,
      });
      expect(targets.filter((t) => t.element === fpCombined.panel)).toHaveLength(1);
      expect(findTarget(targets, fpCombined.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, qiFallback.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 6,
      });
      expect(findTarget(targets, qiCustom.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 10,
      });
      expect(findTarget(targets, agyDialogFallback)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 24,
      });

      // Inner [role="listbox"] inside FastPick / Quick Input MUST NEVER be collected
      for (const modal of [fpTestidFallback, fpClassCustom, fpCombined, qiFallback, qiCustom]) {
        expect(findTarget(targets, modal.listbox!)).toBeUndefined();
      }
    });

    it('rejects fullscreen/settings/sharp variants (.settings-modal-container, rounded-none, sm:rounded-none) and inner [role="listbox"] even with mention/popover decoys inside FastPick', () => {
      const fpSettings = buildFastPickModal({
        variant: 'both',
        extraClasses: 'settings-modal-container',
        radius: '12px',
      });
      const fpRoundedNone = buildFastPickModal({
        variant: 'testid',
        extraClasses: 'rounded-none',
      });
      const fpResponsiveRoundedNone = buildFastPickModal({
        variant: 'class',
        extraClasses: 'sm:rounded-none',
      });
      const qiSettings = buildFastPickModal({
        variant: 'quick-input',
        extraClasses: 'settings-modal-container',
      });
      const qiRoundedNone = buildFastPickModal({
        variant: 'quick-input',
        extraClasses: 'rounded-none',
      });

      // FastPick wrapped inside a .settings-modal-container ancestor
      const settingsShell = document.createElement('div');
      settingsShell.setAttribute('role', 'dialog');
      settingsShell.className = 'settings-modal-container';
      mockRect(settingsShell, { top: 20, left: 40, width: 1360, height: 860 });
      const fpInsideSettings = buildFastPickModal({
        variant: 'both',
        withPortal: false,
        withCenterWrapper: false,
        withModalShell: false,
      });
      settingsShell.appendChild(fpInsideSettings.panel);

      // Valid FastPick with inner [role="listbox"] (including a decoy listbox with data-mention-menu)
      const validFp = buildFastPickModal({ variant: 'both', radius: '12px' });
      const innerPlainListbox = validFp.listbox!;
      const innerMentionDecoy = document.createElement('div');
      innerMentionDecoy.setAttribute('role', 'listbox');
      innerMentionDecoy.setAttribute('data-mention-menu', '');
      mockRect(innerMentionDecoy, { top: 200, left: 430, width: 560, height: 180 });
      validFp.panel.appendChild(innerMentionDecoy);

      document.body.append(
        fpSettings.root,
        fpRoundedNone.root,
        fpResponsiveRoundedNone.root,
        qiSettings.root,
        qiRoundedNone.root,
        settingsShell,
        validFp.root
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, fpSettings.panel)).toBeUndefined();
      expect(findTarget(targets, fpRoundedNone.panel)).toBeUndefined();
      expect(findTarget(targets, fpResponsiveRoundedNone.panel)).toBeUndefined();
      expect(findTarget(targets, qiSettings.panel)).toBeUndefined();
      expect(findTarget(targets, qiRoundedNone.panel)).toBeUndefined();
      expect(findTarget(targets, fpInsideSettings.panel)).toBeUndefined();

      expect(findTarget(targets, validFp.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, innerPlainListbox)).toBeUndefined();
      expect(findTarget(targets, innerMentionDecoy)).toBeUndefined();
    });

    it('excludes FastPick and Quick Input enclosing [role="dialog"][data-modal-shell] from collectNonGlassModalOccluders() even on Frame 0 while preserving opaque .settings-modal-container and unknown [role="dialog"] occluders', () => {
      // 1. Frame 0 FastPick (zero data-apogee-* attributes yet) inside [role="dialog"][data-modal-shell]
      const fpFrame0 = buildFastPickModal({
        variant: 'both',
        shellRect: { top: 80, left: 400, width: 620, height: 420 },
        rect: { top: 80, left: 400, width: 620, height: 420 },
      });

      // 2. Frame 0 .agy-fastpick (class-only) inside [role="dialog"][data-modal-shell]
      const fpClassFrame0 = buildFastPickModal({
        variant: 'class',
        shellRect: { top: 90, left: 410, width: 600, height: 380 },
        rect: { top: 90, left: 410, width: 600, height: 380 },
      });

      // 3. Frame 0 .quick-input-widget inside [role="dialog"][data-modal-shell]
      const qiFrame0 = buildFastPickModal({
        variant: 'quick-input',
        shellRect: { top: 40, left: 430, width: 580, height: 300 },
        rect: { top: 40, left: 430, width: 580, height: 300 },
      });

      // 4. Already-attached FastPick inside [role="dialog"][data-modal-shell]
      const fpAttached = buildFastPickModal({
        variant: 'testid',
        shellRect: { top: 100, left: 420, width: 600, height: 360 },
        rect: { top: 100, left: 420, width: 600, height: 360 },
      });
      fpAttached.panel.setAttribute('data-apogee-glass-host', 'leaf-plate');

      // 5. Opaque Settings modal (.settings-modal-container) -> MUST remain an occluder
      const settingsModal = document.createElement('div');
      settingsModal.setAttribute('role', 'dialog');
      settingsModal.className = 'agy-dialog settings-modal-container';
      mockRect(settingsModal, { top: 30, left: 60, width: 1320, height: 840 });

      // 6. Unknown opaque [role="dialog"] without glass descendants -> MUST remain an occluder
      const unknownDialog = document.createElement('div');
      unknownDialog.setAttribute('role', 'dialog');
      unknownDialog.setAttribute('data-modal-shell', '');
      unknownDialog.className = 'opaque-confirm-modal';
      const unknownBody = document.createElement('div');
      unknownBody.textContent = 'Confirm destructive action';
      unknownDialog.appendChild(unknownBody);
      mockRect(unknownDialog, { top: 240, left: 500, width: 440, height: 220 });

      // 7. Enclosing [role="dialog"][data-modal-shell] wrapping a REJECTED rounded-none FastPick -> opaque occluder!
      const rejectedShell = buildFastPickModal({
        variant: 'testid',
        extraClasses: 'rounded-none',
        shellRect: { top: 120, left: 120, width: 500, height: 300 },
        rect: { top: 120, left: 120, width: 500, height: 300 },
      });

      document.body.append(
        fpFrame0.root,
        fpClassFrame0.root,
        qiFrame0.root,
        fpAttached.root,
        settingsModal,
        unknownDialog,
        rejectedShell.root
      );

      const occluders = host.collectNonGlassModalOccluders();

      expect(occluders).toContainEqual({ top: 30, left: 60, width: 1320, height: 840 });
      expect(occluders).toContainEqual({ top: 240, left: 500, width: 440, height: 220 });
      expect(occluders).toContainEqual({ top: 120, left: 120, width: 500, height: 300 });

      expect(occluders).not.toContainEqual({ top: 80, left: 400, width: 620, height: 420 });
      expect(occluders).not.toContainEqual({ top: 90, left: 410, width: 600, height: 380 });
      expect(occluders).not.toContainEqual({ top: 40, left: 430, width: 580, height: 300 });
      expect(occluders).not.toContainEqual({ top: 100, left: 420, width: 600, height: 360 });
      expect(occluders).toHaveLength(3);
    });

    it('treats hidden / data-closed="" / data-closed="true" / data-state="closed" / display:none on EITHER FastPick OR its enclosing [role="dialog"][data-modal-shell] as closed, while NEVER treating data-closed="false" as closed', () => {
      // Closed directly on FastPick node
      const closedHiddenSelf = buildFastPickModal({ variant: 'both' });
      closedHiddenSelf.panel.hidden = true;

      const closedAttrSelf = buildFastPickModal({ variant: 'both' });
      closedAttrSelf.panel.setAttribute('data-closed', '');

      const closedTrueSelf = buildFastPickModal({ variant: 'both' });
      closedTrueSelf.panel.setAttribute('data-closed', 'true');

      const closedStateSelf = buildFastPickModal({ variant: 'both' });
      closedStateSelf.panel.setAttribute('data-state', 'closed');

      const closedDisplaySelf = buildFastPickModal({ variant: 'quick-input' });
      closedDisplaySelf.panel.style.display = 'none';

      // Closed ONLY on enclosing [role="dialog"][data-modal-shell] ancestor (inner panel appears open!)
      const closedHiddenShell = buildFastPickModal({ variant: 'both' });
      closedHiddenShell.modalShell!.hidden = true;

      const closedAttrShell = buildFastPickModal({ variant: 'both' });
      closedAttrShell.modalShell!.setAttribute('data-closed', '');
      closedAttrShell.modalShell!.removeAttribute('data-open');

      const closedStateShell = buildFastPickModal({ variant: 'class' });
      closedStateShell.modalShell!.setAttribute('data-state', 'closed');

      const closedDisplayShell = buildFastPickModal({ variant: 'quick-input' });
      closedDisplayShell.modalShell!.style.display = 'none';

      // Closed on enclosing .agy-dialog wrapper with data-closed=""
      const closedAgyDialogShell = document.createElement('div');
      closedAgyDialogShell.setAttribute('role', 'dialog');
      closedAgyDialogShell.setAttribute('data-modal-shell', '');
      closedAgyDialogShell.setAttribute('data-closed', '');
      const agyDialogInner = document.createElement('div');
      agyDialogInner.className = 'agy-dialog';
      agyDialogInner.setAttribute('data-modal-shell', '');
      mockRect(agyDialogInner, { top: 200, left: 400, width: 460, height: 220 });
      closedAgyDialogShell.appendChild(agyDialogInner);

      // ADVERSARIAL POSITIVE: data-closed="false" on FastPick itself MUST NOT be treated as closed!
      const openClosedFalseSelf = buildFastPickModal({ variant: 'both', radius: '12px' });
      openClosedFalseSelf.panel.setAttribute('data-closed', 'false');

      // ADVERSARIAL POSITIVE: data-closed="false" on enclosing [role="dialog"][data-modal-shell] MUST NOT be treated as closed!
      const openClosedFalseShell = buildFastPickModal({ variant: 'testid', radius: '14px' });
      openClosedFalseShell.modalShell!.setAttribute('data-closed', 'false');

      // ADVERSARIAL POSITIVE: data-closed="false" on .agy-dialog MUST NOT be treated as closed!
      const openAgyDialogFalse = document.createElement('div');
      openAgyDialogFalse.setAttribute('role', 'dialog');
      openAgyDialogFalse.className = 'agy-dialog';
      openAgyDialogFalse.setAttribute('data-closed', 'false');
      openAgyDialogFalse.style.borderRadius = '20px';
      mockRect(openAgyDialogFalse, { top: 300, left: 500, width: 440, height: 200 });

      document.body.append(
        closedHiddenSelf.root,
        closedAttrSelf.root,
        closedTrueSelf.root,
        closedStateSelf.root,
        closedDisplaySelf.root,
        closedHiddenShell.root,
        closedAttrShell.root,
        closedStateShell.root,
        closedDisplayShell.root,
        closedAgyDialogShell,
        openClosedFalseSelf.root,
        openClosedFalseShell.root,
        openAgyDialogFalse
      );

      const targets = host.collectSoftGlassTargets('primary');

      for (const closed of [
        closedHiddenSelf.panel,
        closedAttrSelf.panel,
        closedTrueSelf.panel,
        closedStateSelf.panel,
        closedDisplaySelf.panel,
        closedHiddenShell.panel,
        closedAttrShell.panel,
        closedStateShell.panel,
        closedDisplayShell.panel,
        agyDialogInner,
      ]) {
        expect(findTarget(targets, closed)).toBeUndefined();
      }

      expect(findTarget(targets, openClosedFalseSelf.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, openClosedFalseShell.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 14,
      });
      expect(findTarget(targets, openAgyDialogFalse)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 20,
      });
    });

    it('detects .animate-modalFadeIn centering wrapper at ancestor depths 1, 2, and 3 above FastPick/dialog, and ignores depth >= 4 or Apogee-owned wrappers', () => {
      const depth1 = buildFastPickModal({ variant: 'both', wrapperDepth: 1, withModalShell: false });
      const depth2 = buildFastPickModal({ variant: 'both', wrapperDepth: 2, withModalShell: true });
      const depth3 = buildFastPickModal({ variant: 'testid', wrapperDepth: 3, withModalShell: true });
      const depth4 = buildFastPickModal({ variant: 'class', wrapperDepth: 4, withModalShell: true });

      // Depth 2 wrapper marked data-apogee-owned="1" MUST NOT be claimed as modalWrapper
      const ownedWrapperFp = buildFastPickModal({ variant: 'both', wrapperDepth: 2, withModalShell: true });
      ownedWrapperFp.wrapper!.setAttribute('data-apogee-owned', '1');
      // Put panel outside owned ancestor? Wait: if wrapper is owned, panel inside it is owned & rejected!
      // Instead verify a valid FastPick with an owned wrapper is completely skipped by isolation rules.
      const normalDepth3DialogWrap = document.createElement('div');
      normalDepth3DialogWrap.className = 'fixed inset-0 animate-modalFadeIn';
      const l2 = document.createElement('div');
      const l1 = document.createElement('div');
      const deepDialog = document.createElement('div');
      deepDialog.setAttribute('role', 'dialog');
      deepDialog.className = 'agy-dialog';
      deepDialog.style.borderRadius = '16px';
      mockRect(deepDialog, { top: 220, left: 480, width: 440, height: 200 });
      l1.appendChild(deepDialog);
      l2.appendChild(l1);
      normalDepth3DialogWrap.appendChild(l2);

      document.body.append(
        depth1.root,
        depth2.root,
        depth3.root,
        depth4.root,
        ownedWrapperFp.root,
        normalDepth3DialogWrap
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, depth1.panel)?.modalWrapper).toBe(depth1.wrapper);
      expect(findTarget(targets, depth2.panel)?.modalWrapper).toBe(depth2.wrapper);
      expect(findTarget(targets, depth3.panel)?.modalWrapper).toBe(depth3.wrapper);
      expect(findTarget(targets, depth4.panel)?.modalWrapper ?? null).toBeNull();
      expect(findTarget(targets, deepDialog)?.modalWrapper).toBe(normalDepth3DialogWrap);
      expect(findTarget(targets, ownedWrapperFp.panel)).toBeUndefined();
    });

    it('detects FastPick / Quick Input mount, removal, and outer [role="dialog"] data-closed mutations via hasPopupMutation(), protects descendants from backdrop/scrim clearing, and enforces browser-hole isolation', () => {
      const fp = buildFastPickModal({ variant: 'both', withPortal: true });
      const qi = buildFastPickModal({ variant: 'quick-input', withPortal: false });
      const nonPortalHost = document.createElement('div');
      nonPortalHost.id = 'fastpick-floating-root';
      nonPortalHost.appendChild(qi.root);

      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      const outsideBg = document.createElement('div');
      outsideBg.className = 'bg-background';
      mockRect(outsideBg, { top: 60, left: 320, width: 900, height: 40 });

      // Adversarial inner .bg-background & scrim inside FastPick
      const fpInnerBg = document.createElement('div');
      fpInnerBg.className = 'bg-background';
      mockRect(fpInnerBg, { top: 90, left: 430, width: 580, height: 36 });
      const fpInnerScrim = document.createElement('div');
      fpInnerScrim.className = 'absolute inset-0 pointer-events-none';
      fpInnerScrim.style.position = 'absolute';
      fpInnerScrim.style.pointerEvents = 'none';
      fpInnerScrim.style.backgroundImage = 'linear-gradient(to top, rgb(18,20,26), transparent)';
      mockRect(fpInnerScrim, { top: 80, left: 420, width: 600, height: 60 });
      fp.panel.append(fpInnerBg, fpInnerScrim);

      // Browser hole isolation
      const browserHole = document.createElement('div');
      browserHole.setAttribute('data-browser-hole', 'true');
      const fpInHole = buildFastPickModal({ variant: 'both', withPortal: false });
      browserHole.appendChild(fpInHole.root);

      convView.append(outsideBg, fp.root);
      document.body.append(convView, nonPortalHost, browserHole);

      // getPortalObservationRoots includes portal and non-portal floating host
      const roots = host.getPortalObservationRoots();
      expect(roots).toContain(fp.portal);
      expect(roots).toContain(nonPortalHost);

      // Browser-hole FastPick rejected
      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, fpInHole.panel)).toBeUndefined();
      expect(findTarget(targets, fp.panel)).toBeDefined();
      expect(findTarget(targets, qi.panel)).toBeDefined();

      // Backdrop clear & scrim overlays must NOT touch FastPick or its descendants
      const clears = host.collectCanvasBackdropClearTargets('primary');
      expect(clears).toContain(outsideBg);
      expect(clears).not.toContain(fp.panel);
      expect(clears).not.toContain(fpInnerBg);
      const scrims = host.collectStageScrimOverlays();
      expect(scrims).not.toContain(fpInnerScrim);

      // hasPopupMutation: adding wrapped FastPick / Quick Input
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: fp.portal!, addedNodes: [fp.wrapper!] }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: nonPortalHost, addedNodes: [qi.root] }),
        ])
      ).toBe(true);

      // hasPopupMutation: direct removal of FastPick
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: fp.modalShell!,
            removedNodes: [fp.panel],
          }),
        ])
      ).toBe(true);

      // hasPopupMutation: data-closed / hidden / data-state attribute mutations on FastPick AND on outer [role="dialog"]
      for (const attr of ['data-closed', 'data-open', 'data-state', 'hidden']) {
        expect(
          host.hasPopupMutation([
            makeMutationRecord({ type: 'attributes', target: fp.panel, attributeName: attr }),
          ]),
          `FastPick panel attr=${attr}`
        ).toBe(true);
        expect(
          host.hasPopupMutation([
            makeMutationRecord({ type: 'attributes', target: fp.modalShell!, attributeName: attr }),
          ]),
          `Outer [role="dialog"] attr=${attr}`
        ).toBe(true);
      }

      // Unrelated span inside FastPick input must NOT trigger false positive if non-popup
      const unrelated = document.createElement('span');
      const unrelatedHost = document.createElement('div');
      document.body.appendChild(unrelatedHost);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: unrelatedHost,
            addedNodes: [unrelated],
          }),
        ])
      ).toBe(false);
    });
  });

  describe('2. Base UI Select Dropdowns ([data-select-popup])', () => {
    it('collects [data-select-popup] as role="popover" leaf-plate with 8px fallback (or sampled native radius), returns timing="overlay" mode="self" in collectPopupFadeHosts(), and coexists with open FastPick', () => {
      const fastPick = buildFastPickModal({ variant: 'both', withPortal: true });

      // Select dropdown in its own sibling [data-base-ui-portal] with uncomputed radius -> 8px fallback
      const selectFallback = buildSelectPopup({
        side: 'bottom',
        open: true,
        withPortal: true,
        rect: { top: 140, left: 820, width: 180, height: 140 },
      });

      // Select dropdown with explicit 14px radius & starting style
      const selectCustomStarting = buildSelectPopup({
        radius: '14px',
        side: 'top',
        open: true,
        starting: true,
        withPortal: true,
        rect: { top: 320, left: 820, width: 200, height: 150 },
      });

      // Dual-attribute [data-select-popup][data-popover-popup] -> deduplicated
      const dualSelect = document.createElement('div');
      dualSelect.setAttribute('data-select-popup', '');
      dualSelect.setAttribute('data-popover-popup', '');
      dualSelect.setAttribute('data-open', '');
      dualSelect.setAttribute('data-side', 'right');
      dualSelect.style.borderRadius = '10px';
      mockRect(dualSelect, { top: 500, left: 820, width: 190, height: 120 });

      document.body.append(fastPick.root, selectFallback.root, selectCustomStarting.root, dualSelect);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, fastPick.panel)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, selectFallback.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 8,
      });
      expect(findTarget(targets, selectCustomStarting.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 14,
      });
      expect(targets.filter((t) => t.element === dualSelect)).toHaveLength(1);
      expect(findTarget(targets, dualSelect)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 10,
      });

      const fadeHosts = host.collectPopupFadeHosts();
      expect(findFadeHost(fadeHosts, selectFallback.popup)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'bottom',
        phase: 'steady',
      });
      expect(findFadeHost(fadeHosts, selectCustomStarting.popup)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'top',
        phase: 'starting',
      });
      expect(findFadeHost(fadeHosts, dualSelect)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'right',
        phase: 'steady',
      });
    });

    it('respects [data-closed] / [data-ending-style] exit retention, rapid reopen, backdrop/scrim protection, mutation detection, and owned/browser-hole isolation for [data-select-popup]', () => {
      // Never-attached closed / ending / state=closed / hidden / display:none -> skipped
      const closedFresh = buildSelectPopup({ open: false });
      closedFresh.popup.setAttribute('data-closed', '');

      const endingFresh = buildSelectPopup({ open: false, ending: true });

      const stateClosedFresh = buildSelectPopup({ open: false });
      stateClosedFresh.popup.setAttribute('data-state', 'closed');

      const hiddenFresh = buildSelectPopup({ open: true });
      hiddenFresh.popup.hidden = true;

      const displayNoneFresh = buildSelectPopup({ open: true });
      displayNoneFresh.popup.style.display = 'none';

      // data-closed="false" -> NOT closed (kept!)
      const closedFalseSelect = buildSelectPopup({ open: true });
      closedFalseSelect.popup.setAttribute('data-closed', 'false');

      // Already-attached exiting (data-ending-style="" + data-closed="") -> KEPT during exit fade!
      const attachedExiting = buildSelectPopup({ open: false, ending: true });
      attachedExiting.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedExiting.popup.setAttribute('data-closed', '');

      // Already-attached closed after exit (data-closed="" alone, or data-ending-style="false") -> SKIPPED
      const attachedClosedDone = buildSelectPopup({ open: false });
      attachedClosedDone.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedClosedDone.popup.setAttribute('data-closed', '');

      const attachedEndingFalse = buildSelectPopup({ open: false });
      attachedEndingFalse.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedEndingFalse.popup.setAttribute('data-ending-style', 'false');
      attachedEndingFalse.popup.setAttribute('data-closed', '');

      // Rapid reopen (data-open + data-ending-style, no data-closed) -> KEPT and NOT ending!
      const rapidReopen = buildSelectPopup({ open: true, ending: true });

      // Isolation: owned & browser-hole
      const ownedSelect = buildSelectPopup({ open: true });
      ownedSelect.popup.setAttribute('data-apogee-owned', '1');

      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holeSelect = buildSelectPopup({ open: true, withPortal: false });
      holeWrap.appendChild(holeSelect.root);

      // Backdrop & scrim protection inside convView
      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      const protectedSelect = buildSelectPopup({ open: true, withPortal: true });
      protectedSelect.popup.classList.add('bg-background');
      const innerBg = document.createElement('div');
      innerBg.className = 'bg-background';
      mockRect(innerBg, { top: 150, left: 450, width: 200, height: 32 });
      const innerScrim = document.createElement('div');
      innerScrim.className = 'absolute inset-0 pointer-events-none';
      innerScrim.style.position = 'absolute';
      innerScrim.style.pointerEvents = 'none';
      innerScrim.style.backgroundImage = 'linear-gradient(to top, rgb(18,20,26), transparent)';
      mockRect(innerScrim, { top: 140, left: 440, width: 220, height: 60 });
      protectedSelect.popup.append(innerBg, innerScrim);
      convView.appendChild(protectedSelect.root);

      document.body.append(
        closedFresh.root,
        endingFresh.root,
        stateClosedFresh.root,
        hiddenFresh.root,
        displayNoneFresh.root,
        closedFalseSelect.root,
        attachedExiting.root,
        attachedClosedDone.root,
        attachedEndingFalse.root,
        rapidReopen.root,
        ownedSelect.root,
        holeWrap,
        convView
      );

      const targets = host.collectSoftGlassTargets('primary');
      for (const skipped of [
        closedFresh.popup,
        endingFresh.popup,
        stateClosedFresh.popup,
        hiddenFresh.popup,
        displayNoneFresh.popup,
        attachedClosedDone.popup,
        attachedEndingFalse.popup,
        ownedSelect.popup,
        holeSelect.popup,
      ]) {
        expect(findTarget(targets, skipped)).toBeUndefined();
      }

      expect(findTarget(targets, closedFalseSelect.popup)?.role).toBe('popover');
      expect(findTarget(targets, attachedExiting.popup)?.role).toBe('popover');
      expect(findTarget(targets, rapidReopen.popup)?.role).toBe('popover');

      const fadeHosts = host.collectPopupFadeHosts();
      expect(findFadeHost(fadeHosts, attachedExiting.popup)?.phase).toBe('ending');
      expect(findFadeHost(fadeHosts, rapidReopen.popup)?.phase).not.toBe('ending');
      expect(findFadeHost(fadeHosts, ownedSelect.popup)).toBeUndefined();
      expect(findFadeHost(fadeHosts, holeSelect.popup)).toBeUndefined();

      const clears = host.collectCanvasBackdropClearTargets('primary');
      expect(clears).not.toContain(protectedSelect.popup);
      expect(clears).not.toContain(innerBg);
      const scrims = host.collectStageScrimOverlays();
      expect(scrims).not.toContain(innerScrim);

      // Mutation detection
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: protectedSelect.portal!,
            addedNodes: [protectedSelect.positioner],
          }),
        ])
      ).toBe(true);
      for (const attr of [
        'data-open',
        'data-closed',
        'data-starting-style',
        'data-ending-style',
        'data-state',
        'hidden',
      ]) {
        expect(
          host.hasPopupMutation([
            makeMutationRecord({
              type: 'attributes',
              target: protectedSelect.popup,
              attributeName: attr,
            }),
          ]),
          `[data-select-popup] attr=${attr}`
        ).toBe(true);
      }
    });
  });

  describe('3. Prompt Composer / & @ Typeahead Mention Popovers & Critical Anti-False-Positive', () => {
    it('collects [role="listbox"][data-mention-menu] (leaf-plate, 16px fallback) as non-nested sibling of .surface-composer-card AND [role="listbox"][data-chat-mention-menu] (direct, 12px fallback, disableSmoothHeight: true)', () => {
      // 1. Slash / mention menu inside .surface-composer with uncomputed radius -> 16px fallback
      const mentionFallback = buildComposerWithMentionMenu({
        menuKind: 'mention',
        className: 'bottom-full rounded-2xl bg-card',
      });

      // 2. Mention menu with explicit 20px sampled radius
      const mentionCustom = buildComposerWithMentionMenu({
        menuKind: 'mention',
        radius: '20px',
        placement: 'top',
        rect: { top: 480, left: 400, width: 340, height: 200 },
      });

      // 3. Chat mention menu (overflow-y-auto directly on itself) with uncomputed radius -> direct, 12px fallback, disableSmoothHeight: true
      const chatMentionFallback = buildComposerWithMentionMenu({
        menuKind: 'chat-mention',
        className: 'bottom-full overflow-y-auto rounded-xl bg-card',
        rect: { top: 440, left: 820, width: 320, height: 240 },
      });

      // 4. Chat mention menu with explicit 14px sampled radius
      const chatMentionCustom = buildComposerWithMentionMenu({
        menuKind: 'chat-mention',
        radius: '14px',
        placement: 'bottom',
        className: 'overflow-y-auto rounded-xl bg-card',
        rect: { top: 680, left: 820, width: 320, height: 180 },
      });

      document.body.append(
        mentionFallback.composer,
        mentionCustom.composer,
        chatMentionFallback.composer,
        chatMentionCustom.composer
      );

      const targets = host.collectSoftGlassTargets('primary');

      // Composer card AND mention menu sibling BOTH collected simultaneously
      expect(findTarget(targets, mentionFallback.card)).toMatchObject({
        role: 'composer',
        mountMode: 'leaf-plate',
      });
      const tMentionFallback = findTarget(targets, mentionFallback.menu);
      expect(tMentionFallback).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
      expect(tMentionFallback?.disableSmoothHeight ?? false).toBe(false);

      expect(findTarget(targets, mentionCustom.menu)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 20,
      });

      // Chat mention menu uses scroll-preserving direct mode + 12px fallback + disableSmoothHeight: true
      expect(findTarget(targets, chatMentionFallback.menu)).toMatchObject({
        role: 'popover',
        mountMode: 'direct',
        radiusPx: 12,
        disableSmoothHeight: true,
      });
      expect(findTarget(targets, chatMentionCustom.menu)).toMatchObject({
        role: 'popover',
        mountMode: 'direct',
        radiusPx: 14,
        disableSmoothHeight: true,
      });
    });

    it('CRITICAL ANTI-FALSE-POSITIVE: bare <div data-mention-menu=""> (and bare data-chat-mention-menu) WITHOUT role="listbox" MUST NEVER be collected by collectSoftGlassTargets(), collectPopupFadeHosts(), or hasPopupMutation()', () => {
      // 1. Bare <div data-mention-menu=""> inside [data-hover-card-popup] (the real-world trap!)
      const hoverPortal = document.createElement('div');
      hoverPortal.setAttribute('data-base-ui-portal', '');
      const hoverPopup = document.createElement('div');
      hoverPopup.setAttribute('data-hover-card-popup', '');
      hoverPopup.setAttribute('data-open', '');
      hoverPopup.setAttribute('data-side', 'top');
      hoverPopup.className = 'agy-overlay surface-glass rounded-xl';
      mockRect(hoverPopup, { top: 200, left: 200, width: 300, height: 180 });

      const bareMentionInHover = document.createElement('div');
      bareMentionInHover.setAttribute('data-mention-menu', '');
      bareMentionInHover.className = 'bottom-full';
      bareMentionInHover.textContent = 'Mention preview inside hover card';
      mockRect(bareMentionInHover, { top: 210, left: 210, width: 280, height: 120 });
      hoverPopup.appendChild(bareMentionInHover);
      hoverPortal.appendChild(hoverPopup);

      // 2. Standalone bare <div data-mention-menu=""> inside .surface-composer (no role="listbox")
      const composer = document.createElement('div');
      composer.className = 'surface-composer';
      const bareMentionStandalone = document.createElement('div');
      bareMentionStandalone.setAttribute('data-mention-menu', '');
      bareMentionStandalone.className = 'bottom-full';
      mockRect(bareMentionStandalone, { top: 560, left: 380, width: 320, height: 160 });

      // 3. Non-listbox roles carrying data-mention-menu or data-chat-mention-menu
      const roleGroupMention = document.createElement('div');
      roleGroupMention.setAttribute('role', 'group');
      roleGroupMention.setAttribute('data-mention-menu', '');
      mockRect(roleGroupMention, { top: 560, left: 720, width: 320, height: 160 });

      const bareChatMention = document.createElement('div');
      bareChatMention.setAttribute('data-chat-mention-menu', '');
      bareChatMention.className = 'overflow-y-auto';
      mockRect(bareChatMention, { top: 360, left: 720, width: 320, height: 160 });

      const roleRegionChatMention = document.createElement('div');
      roleRegionChatMention.setAttribute('role', 'region');
      roleRegionChatMention.setAttribute('data-chat-mention-menu', '');
      mockRect(roleRegionChatMention, { top: 180, left: 720, width: 320, height: 160 });

      composer.append(bareMentionStandalone, roleGroupMention, bareChatMention, roleRegionChatMention);
      document.body.append(hoverPortal, composer);

      const decoys: Array<[string, HTMLElement]> = [
        ['bareMentionInHover', bareMentionInHover],
        ['bareMentionStandalone', bareMentionStandalone],
        ['roleGroupMention', roleGroupMention],
        ['bareChatMention', bareChatMention],
        ['roleRegionChatMention', roleRegionChatMention],
      ];

      // 1. collectSoftGlassTargets: hoverPopup IS collected, EVERY bare/non-listbox mention decoy MUST be absent!
      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, hoverPopup)?.role).toBe('popover');
      for (const [label, decoy] of decoys) {
        expect(findTarget(targets, decoy), `${label} must not be collected as SoftGlass target`).toBeUndefined();
      }

      // 2. collectPopupFadeHosts: hoverPopup IS collected, EVERY bare/non-listbox mention decoy MUST be absent!
      const fadeHosts = host.collectPopupFadeHosts();
      expect(findFadeHost(fadeHosts, hoverPopup)).toBeDefined();
      for (const [label, decoy] of decoys) {
        expect(findFadeHost(fadeHosts, decoy), `${label} must not be collected as popup fade host`).toBeUndefined();
      }

      // 3. hasPopupMutation: adding, removing, or mutating bare/non-listbox mention decoys MUST return false!
      const unexpectedMutations: string[] = [];
      for (const [label, decoy] of decoys) {
        const container = decoy.parentElement ?? composer;
        if (
          host.hasPopupMutation([
            makeMutationRecord({ type: 'childList', target: container, addedNodes: [decoy] }),
          ])
        ) {
          unexpectedMutations.push(`${label}:addedNodes`);
        }
        if (
          host.hasPopupMutation([
            makeMutationRecord({ type: 'childList', target: container, removedNodes: [decoy] }),
          ])
        ) {
          unexpectedMutations.push(`${label}:removedNodes`);
        }
        // Only check attribute mutations on decoys outside [data-hover-card-popup] so an enclosing
        // active hover-card ancestor does not confound bare [data-mention-menu] detection.
        if (decoy !== bareMentionInHover) {
          for (const attr of ['data-closed', 'data-open', 'data-state', 'hidden']) {
            if (
              host.hasPopupMutation([
                makeMutationRecord({
                  type: 'attributes',
                  target: decoy,
                  attributeName: attr,
                }),
              ])
            ) {
              unexpectedMutations.push(`${label}:attributes(${attr})`);
            }
          }
        }
      }
      expect(unexpectedMutations).toEqual([]);
    });

    it('returns enterOnMount: true and resolves side ("top" for bottom-full / data-placement="top", "bottom" for data-placement="bottom") in collectPopupFadeHosts() for BOTH mention menus', () => {
      const mentionBottomFull = buildComposerWithMentionMenu({
        menuKind: 'mention',
        className: 'absolute bottom-full mb-2 rounded-2xl',
      });
      const mentionPlacementTop = buildComposerWithMentionMenu({
        menuKind: 'mention',
        className: 'absolute rounded-2xl',
        placement: 'top',
      });
      const mentionPlacementBottom = buildComposerWithMentionMenu({
        menuKind: 'mention',
        className: 'absolute rounded-2xl',
        placement: 'bottom',
      });
      const chatBottomFull = buildComposerWithMentionMenu({
        menuKind: 'chat-mention',
        className: 'absolute bottom-full overflow-y-auto rounded-xl',
      });
      const chatPlacementTop = buildComposerWithMentionMenu({
        menuKind: 'chat-mention',
        className: 'absolute overflow-y-auto rounded-xl',
        placement: 'top',
      });
      const chatPlacementBottom = buildComposerWithMentionMenu({
        menuKind: 'chat-mention',
        className: 'absolute overflow-y-auto rounded-xl',
        placement: 'bottom',
      });

      document.body.append(
        mentionBottomFull.composer,
        mentionPlacementTop.composer,
        mentionPlacementBottom.composer,
        chatBottomFull.composer,
        chatPlacementTop.composer,
        chatPlacementBottom.composer
      );

      const fadeHosts = host.collectPopupFadeHosts();

      expect(findFadeHost(fadeHosts, mentionBottomFull.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'top',
        enterOnMount: true,
      });
      expect(findFadeHost(fadeHosts, mentionPlacementTop.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'top',
        enterOnMount: true,
      });
      expect(findFadeHost(fadeHosts, mentionPlacementBottom.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'bottom',
        enterOnMount: true,
      });

      expect(findFadeHost(fadeHosts, chatBottomFull.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'top',
        enterOnMount: true,
      });
      expect(findFadeHost(fadeHosts, chatPlacementTop.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'top',
        enterOnMount: true,
      });
      expect(findFadeHost(fadeHosts, chatPlacementBottom.menu)).toMatchObject({
        timing: 'overlay',
        mode: 'self',
        side: 'bottom',
        enterOnMount: true,
      });
    });

    it('detects [role="listbox"][data-mention-menu] and [data-chat-mention-menu] in hasPopupMutation(), protects them from backdrop/scrim clearing, and enforces closed/owned/browser-hole guards', () => {
      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');

      const activeMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      activeMention.menu.classList.add('bg-background');
      const mInnerBg = document.createElement('div');
      mInnerBg.className = 'bg-background';
      mockRect(mInnerBg, { top: 530, left: 390, width: 300, height: 32 });
      const mInnerScrim = document.createElement('div');
      mInnerScrim.className = 'absolute inset-0 pointer-events-none';
      mInnerScrim.style.position = 'absolute';
      mInnerScrim.style.pointerEvents = 'none';
      mInnerScrim.style.backgroundImage = 'linear-gradient(to top, rgb(18,20,26), transparent)';
      mockRect(mInnerScrim, { top: 520, left: 380, width: 340, height: 60 });
      activeMention.menu.append(mInnerBg, mInnerScrim);

      const activeChatMention = buildComposerWithMentionMenu({ menuKind: 'chat-mention' });
      activeChatMention.menu.classList.add('bg-background');
      const cmInnerBg = document.createElement('div');
      cmInnerBg.className = 'bg-background';
      mockRect(cmInnerBg, { top: 530, left: 740, width: 300, height: 32 });
      activeChatMention.menu.appendChild(cmInnerBg);

      // Closed mention menus -> skipped
      const hiddenMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      hiddenMention.menu.hidden = true;
      const closedMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      closedMention.menu.setAttribute('data-closed', '');
      const stateClosedChat = buildComposerWithMentionMenu({ menuKind: 'chat-mention' });
      stateClosedChat.menu.setAttribute('data-state', 'closed');

      // data-closed="false" -> NOT closed!
      const closedFalseMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      closedFalseMention.menu.setAttribute('data-closed', 'false');

      // Owned & browser-hole -> skipped
      const ownedMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      ownedMention.menu.setAttribute('data-apogee-owned', '1');
      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holeMention = buildComposerWithMentionMenu({ menuKind: 'mention' });
      holeWrap.appendChild(holeMention.composer);

      convView.append(
        activeMention.composer,
        activeChatMention.composer,
        hiddenMention.composer,
        closedMention.composer,
        stateClosedChat.composer,
        closedFalseMention.composer,
        ownedMention.composer,
        holeWrap
      );
      document.body.appendChild(convView);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, activeMention.menu)?.role).toBe('popover');
      expect(findTarget(targets, activeChatMention.menu)?.role).toBe('popover');
      expect(findTarget(targets, closedFalseMention.menu)?.role).toBe('popover');

      for (const skipped of [
        hiddenMention.menu,
        closedMention.menu,
        stateClosedChat.menu,
        ownedMention.menu,
        holeMention.menu,
      ]) {
        expect(findTarget(targets, skipped)).toBeUndefined();
      }

      const fadeHosts = host.collectPopupFadeHosts();
      expect(findFadeHost(fadeHosts, ownedMention.menu)).toBeUndefined();
      expect(findFadeHost(fadeHosts, holeMention.menu)).toBeUndefined();

      const clears = host.collectCanvasBackdropClearTargets('primary');
      expect(clears).not.toContain(activeMention.menu);
      expect(clears).not.toContain(mInnerBg);
      expect(clears).not.toContain(activeChatMention.menu);
      expect(clears).not.toContain(cmInnerBg);
      const scrims = host.collectStageScrimOverlays();
      expect(scrims).not.toContain(mInnerScrim);

      // hasPopupMutation positive checks for both valid role="listbox" mention menus
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: activeMention.composer,
            addedNodes: [activeMention.menu],
          }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: activeChatMention.composer,
            removedNodes: [activeChatMention.menu],
          }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: activeMention.menu,
            attributeName: 'hidden',
          }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: activeChatMention.menu,
            attributeName: 'data-closed',
          }),
        ])
      ).toBe(true);
    });
  });
});
