import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter, parseCssColorAlpha } from '../host-adapter';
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

/**
 * Stamps a dialog node as ALREADY attached to Soft Glass (simulating live runtime state).
 */
function markDialogAttached(
  dialog: HTMLElement,
  mode: 'leaf-plate' | 'direct' = 'leaf-plate'
): HTMLElement | null {
  dialog.setAttribute('data-apogee-glass-role', 'dialog');
  if (mode === 'leaf-plate') {
    dialog.setAttribute('data-apogee-glass-host', 'leaf-plate');
    const plate = document.createElement('div');
    plate.setAttribute('data-apogee-owned', '1');
    plate.setAttribute('data-apogee-glass-plate', '1');
    plate.setAttribute('data-apogee-glass-attached', '1');
    dialog.prepend(plate);
    return plate;
  }
  dialog.setAttribute('data-apogee-glass-attached', '1');
  return null;
}

interface BuildDialogTreeOptions {
  kind?: 'standard' | 'settings' | 'fastpick';
  enclosingShell?: 'none' | 'dialog' | 'alertdialog' | 'modal-shell';
  rect?: RectLike;
  shellRect?: RectLike;
  attached?: false | 'leaf-plate' | 'direct';
  dialogAttrs?: Record<string, string>;
  shellAttrs?: Record<string, string>;
  modalWrapperMode?: 'none' | 'dimmed' | 'transparent';
  backdropSiblingMode?:
    | 'none'
    | 'data-backdrop'
    | 'fixed-empty-dimmed'
    | 'fixed-empty-transparent'
    | 'fixed-with-text'
    | 'fixed-with-child-text'
    | 'relative-empty-dimmed'
    | 'owned-backdrop';
  backdropPlacement?: 'before-dialog' | 'before-shell';
}

function buildDialogTree(options?: BuildDialogTreeOptions) {
  const kind = options?.kind ?? 'standard';
  const enclosingShellKind = options?.enclosingShell ?? 'none';
  const rect = options?.rect ?? { top: 120, left: 420, width: 620, height: 380 };

  const dialog = document.createElement('div');
  if (kind === 'settings') {
    if (enclosingShellKind === 'none') {
      dialog.setAttribute('role', 'dialog');
    } else {
      dialog.setAttribute('role', 'dialog');
    }
    dialog.className = 'agy-dialog settings-modal-container rounded-2xl';
    dialog.style.borderRadius = '24px';
    const body = el('div', { class: 'flex h-full w-full bg-background' });
    const sidebar = el('div', { 'data-testid': 'settings-sidebar', class: 'w-60 bg-sidebar' });
    body.appendChild(sidebar);
    dialog.appendChild(body);
  } else if (kind === 'fastpick') {
    dialog.setAttribute('data-testid', 'fastpick');
    dialog.className = 'agy-fastpick rounded-xl';
    dialog.style.borderRadius = '12px';
    dialog.appendChild(el('input', { type: 'text' }));
  } else {
    if (enclosingShellKind === 'none') {
      dialog.setAttribute('role', 'dialog');
    } else {
      dialog.setAttribute('role', 'dialog');
    }
    dialog.className = 'agy-dialog rounded-2xl';
    dialog.style.borderRadius = '16px';
    dialog.textContent = 'Confirm action';
  }

  if (options?.dialogAttrs) {
    for (const [k, v] of Object.entries(options.dialogAttrs)) {
      dialog.setAttribute(k, v);
    }
  }
  box(dialog, rect);

  if (options?.attached) {
    markDialogAttached(dialog, options.attached);
  }

  let enclosingShell: HTMLDivElement | null = null;
  let coreNode: HTMLElement = dialog;
  if (enclosingShellKind !== 'none') {
    enclosingShell = document.createElement('div');
    if (enclosingShellKind === 'dialog') {
      enclosingShell.setAttribute('role', 'dialog');
    } else if (enclosingShellKind === 'alertdialog') {
      enclosingShell.setAttribute('role', 'alertdialog');
    } else {
      enclosingShell.setAttribute('data-modal-shell', '');
    }
    if (options?.shellAttrs) {
      for (const [k, v] of Object.entries(options.shellAttrs)) {
        enclosingShell.setAttribute(k, v);
      }
    }
    box(enclosingShell, options?.shellRect ?? rect);
    enclosingShell.appendChild(dialog);
    coreNode = enclosingShell;
  }

  let backdropSibling: HTMLDivElement | null = null;
  const siblingMode = options?.backdropSiblingMode ?? 'none';
  if (siblingMode !== 'none') {
    backdropSibling = document.createElement('div');
    if (siblingMode === 'data-backdrop') {
      backdropSibling.setAttribute('data-backdrop', '');
      backdropSibling.className = 'fixed inset-0 bg-black/50';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    } else if (siblingMode === 'fixed-empty-dimmed') {
      backdropSibling.className = 'fixed inset-0 bg-black/40';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
    } else if (siblingMode === 'fixed-empty-transparent') {
      backdropSibling.className = 'fixed inset-0';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0)';
    } else if (siblingMode === 'fixed-with-text') {
      backdropSibling.className = 'fixed inset-0 bg-black/50';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      backdropSibling.textContent = 'Persistent HUD banner';
    } else if (siblingMode === 'fixed-with-child-text') {
      backdropSibling.className = 'fixed inset-0 bg-black/50';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      backdropSibling.appendChild(el('span', {}, 'Navigation overlay'));
    } else if (siblingMode === 'relative-empty-dimmed') {
      backdropSibling.className = 'relative bg-black/50';
      backdropSibling.style.position = 'relative';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    } else if (siblingMode === 'owned-backdrop') {
      backdropSibling.setAttribute('data-apogee-owned', '1');
      backdropSibling.setAttribute('data-backdrop', '');
      backdropSibling.className = 'fixed inset-0 bg-black/50';
      backdropSibling.style.position = 'fixed';
      backdropSibling.style.inset = '0px';
      backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    }
    box(backdropSibling, { top: 0, left: 0, width: 1600, height: 960 });
  }

  let modalWrapper: HTMLDivElement | null = null;
  let root: HTMLElement = coreNode;

  const wrapperMode = options?.modalWrapperMode ?? 'none';
  if (wrapperMode !== 'none') {
    modalWrapper = document.createElement('div');
    modalWrapper.className =
      wrapperMode === 'dimmed'
        ? 'fixed inset-0 flex items-center justify-center animate-modalFadeIn bg-black/50'
        : 'fixed inset-0 flex items-center justify-center animate-modalFadeIn';
    modalWrapper.style.position = 'fixed';
    modalWrapper.style.inset = '0px';
    modalWrapper.style.backgroundColor =
      wrapperMode === 'dimmed' ? 'rgba(0, 0, 0, 0.5)' : 'transparent';
    box(modalWrapper, { top: 0, left: 0, width: 1600, height: 960 });
    if (backdropSibling && (options?.backdropPlacement ?? 'before-shell') === 'before-dialog' && enclosingShell) {
      enclosingShell.insertBefore(backdropSibling, dialog);
      modalWrapper.appendChild(coreNode);
    } else if (backdropSibling) {
      modalWrapper.append(backdropSibling, coreNode);
    } else {
      modalWrapper.appendChild(coreNode);
    }
    root = modalWrapper;
  } else if (backdropSibling) {
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    if ((options?.backdropPlacement ?? 'before-shell') === 'before-dialog' && enclosingShell) {
      enclosingShell.insertBefore(backdropSibling, dialog);
      portal.appendChild(coreNode);
    } else {
      portal.append(backdropSibling, coreNode);
    }
    root = portal;
  }

  return { root, modalWrapper, enclosingShell, backdropSibling, dialog };
}

describe('HostAdapter — Dialog Exit SSOT (adversarial black-box)', () => {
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
  // 1. isDialogClosed() — retention vs fail-closed gating
  // ==========================================================================

  describe('1. isDialogClosed() — already-attached [data-ending-style] retention vs fail-closed rejection', () => {
    it('keeps ALREADY-attached glass dialogs (leaf-plate AND direct attached="1") alive ONLY while actively ending via [data-ending-style] on self', () => {
      for (const attachMode of ['leaf-plate', 'direct'] as const) {
        for (const endingVal of ['', 'true', '1'] as const) {
          const fx = buildDialogTree({
            kind: 'standard',
            attached: attachMode,
            dialogAttrs: {
              'data-closed': '',
              'data-ending-style': endingVal,
            },
          });
          document.body.appendChild(fx.root);
          expect(
            host.isDialogClosed(fx.dialog),
            `${attachMode} + data-ending-style="${endingVal}" should stay alive`
          ).toBe(false);
          fx.root.remove();
        }

        // Also works with data-state="closed" + data-ending-style, data-open="false", and data-instant="false"
        const withStateClosed = buildDialogTree({
          kind: 'settings',
          attached: attachMode,
          dialogAttrs: {
            'data-state': 'closed',
            'data-open': 'false',
            'data-ending-style': '',
            'data-instant': 'false',
          },
        });
        document.body.appendChild(withStateClosed.root);
        expect(
          host.isDialogClosed(withStateClosed.dialog),
          `${attachMode} + data-state="closed" + data-open="false" + data-ending-style + data-instant="false"`
        ).toBe(false);
        withStateClosed.root.remove();
      }
    });

    it('keeps ALREADY-attached glass dialogs alive when [data-ending-style] is on an enclosing [role="dialog"], [role="alertdialog"], or [data-modal-shell]', () => {
      for (const shellKind of ['dialog', 'alertdialog', 'modal-shell'] as const) {
        for (const attachMode of ['leaf-plate', 'direct'] as const) {
          const fx = buildDialogTree({
            kind: shellKind === 'modal-shell' ? 'fastpick' : 'standard',
            enclosingShell: shellKind,
            attached: attachMode,
            shellAttrs: {
              'data-closed': '',
              'data-ending-style': '',
              'data-instant': 'false',
            },
          });
          document.body.appendChild(fx.root);
          expect(
            host.isDialogClosed(fx.dialog),
            `enclosing ${shellKind} (${attachMode}) actively ending must stay alive`
          ).toBe(false);
          fx.root.remove();
        }
      }
    });

    it('fails closed (returns true) on unattached dialogs with [data-closed][data-ending-style] and dialogs with incomplete/wrong glass markings', () => {
      // 1. Completely unattached dialog with [data-closed][data-ending-style] on self
      const unattachedSelf = buildDialogTree({
        kind: 'standard',
        attached: false,
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
      });

      // 2. Unattached dialog inside enclosing [role="dialog"][data-closed][data-ending-style]
      const unattachedEnclosing = buildDialogTree({
        kind: 'fastpick',
        enclosingShell: 'dialog',
        attached: false,
        shellAttrs: { 'data-closed': '', 'data-ending-style': '' },
      });

      // 3. Only data-apogee-glass-role="dialog" WITHOUT leaf-plate or attached="1"
      const roleOnly = buildDialogTree({
        kind: 'standard',
        attached: false,
        dialogAttrs: {
          'data-apogee-glass-role': 'dialog',
          'data-closed': '',
          'data-ending-style': '',
        },
      });

      // 4. leaf-plate host with non-dialog role ("popover")
      const wrongRole = buildDialogTree({
        kind: 'standard',
        attached: false,
        dialogAttrs: {
          'data-apogee-glass-role': 'popover',
          'data-apogee-glass-host': 'leaf-plate',
          'data-apogee-glass-attached': '1',
          'data-closed': '',
          'data-ending-style': '',
        },
      });

      // 5. No role at all, only leaf-plate
      const missingRole = buildDialogTree({
        kind: 'standard',
        attached: false,
        dialogAttrs: {
          'data-apogee-glass-host': 'leaf-plate',
          'data-closed': '',
          'data-ending-style': '',
        },
      });

      document.body.append(
        unattachedSelf.root,
        unattachedEnclosing.root,
        roleOnly.root,
        wrongRole.root,
        missingRole.root
      );

      expect(host.isDialogClosed(unattachedSelf.dialog), 'unattached self').toBe(true);
      expect(host.isDialogClosed(unattachedEnclosing.dialog), 'unattached enclosing').toBe(true);
      expect(host.isDialogClosed(roleOnly.dialog), 'role-only without attachment').toBe(true);
      expect(host.isDialogClosed(wrongRole.dialog), 'non-dialog role').toBe(true);
      expect(host.isDialogClosed(missingRole.dialog), 'missing role').toBe(true);
    });

    it('fails closed (returns true) on bare [data-closed], [data-ending-style="false"], [data-ending-style][data-instant], hidden, data-state="closed" without ending, and reopening conflicts', () => {
      const bareClosedSelf = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '' },
      });

      const bareClosedShell = buildDialogTree({
        kind: 'fastpick',
        enclosingShell: 'modal-shell',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': 'true' },
      });

      const endingFalseSelf = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': 'false' },
      });

      const endingFalseShell = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': 'false' },
      });

      const instantEmptySelf = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '', 'data-instant': '' },
      });

      const instantEscapeShell = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '', 'data-instant': 'escape' },
      });

      // Cross-node instant: ending on enclosing shell, instant on self (and vice-versa)
      const crossInstantOnSelf = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '' },
        dialogAttrs: { 'data-instant': 'true' },
      });
      const crossInstantOnShell = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-instant': '' },
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
      });

      const hiddenSelf = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
      });
      hiddenSelf.dialog.hidden = true;

      const hiddenShell = buildDialogTree({
        enclosingShell: 'alertdialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '' },
      });
      hiddenShell.enclosingShell!.hidden = true;

      const stateClosedNoEnding = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-state': 'closed' },
      });

      const stateClosedShellNoEnding = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-state': 'closed' },
      });

      // Reopening [data-open][data-ending-style] without [data-closed] does NOT count as active ending:
      // when paired with [data-state="closed"] (or bare [data-closed] on inner dialog), must fail closed!
      const reopeningWithStateClosed = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: {
          'data-open': '',
          'data-ending-style': '',
          'data-state': 'closed',
        },
      });
      const reopeningShellInnerBareClosed = buildDialogTree({
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-open': '', 'data-ending-style': '' },
        dialogAttrs: { 'data-closed': '' },
      });

      // Positive contrast: [data-closed="false"] and genuinely reopening [data-open][data-ending-style] (no closed state) stay open (false)
      const closedFalse = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': 'false' },
      });
      const genuinelyReopening = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: { 'data-open': '', 'data-ending-style': '' },
      });

      document.body.append(
        bareClosedSelf.root,
        bareClosedShell.root,
        endingFalseSelf.root,
        endingFalseShell.root,
        instantEmptySelf.root,
        instantEscapeShell.root,
        crossInstantOnSelf.root,
        crossInstantOnShell.root,
        hiddenSelf.root,
        hiddenShell.root,
        stateClosedNoEnding.root,
        stateClosedShellNoEnding.root,
        reopeningWithStateClosed.root,
        reopeningShellInnerBareClosed.root,
        closedFalse.root,
        genuinelyReopening.root
      );

      expect(host.isDialogClosed(bareClosedSelf.dialog), 'bare data-closed on self').toBe(true);
      expect(host.isDialogClosed(bareClosedShell.dialog), 'bare data-closed on shell').toBe(true);
      expect(host.isDialogClosed(endingFalseSelf.dialog), 'data-ending-style="false" on self').toBe(true);
      expect(host.isDialogClosed(endingFalseShell.dialog), 'data-ending-style="false" on shell').toBe(true);
      expect(host.isDialogClosed(instantEmptySelf.dialog), 'data-instant="" on self').toBe(true);
      expect(host.isDialogClosed(instantEscapeShell.dialog), 'data-instant="escape" on shell').toBe(true);
      expect(host.isDialogClosed(crossInstantOnSelf.dialog), 'cross-node instant on self').toBe(true);
      expect(host.isDialogClosed(crossInstantOnShell.dialog), 'cross-node instant on shell').toBe(true);
      expect(host.isDialogClosed(hiddenSelf.dialog), 'hidden on self with ending-style').toBe(true);
      expect(host.isDialogClosed(hiddenShell.dialog), 'hidden on shell with ending-style').toBe(true);
      expect(host.isDialogClosed(stateClosedNoEnding.dialog), 'data-state="closed" without ending').toBe(true);
      expect(host.isDialogClosed(stateClosedShellNoEnding.dialog), 'shell data-state="closed" without ending').toBe(
        true
      );
      expect(
        host.isDialogClosed(reopeningShellInnerBareClosed.dialog),
        'reopening shell cannot rescue inner bare [data-closed]'
      ).toBe(true);

      // Contrast: still open
      expect(host.isDialogClosed(closedFalse.dialog), 'data-closed="false" is open').toBe(false);
      expect(host.isDialogClosed(genuinelyReopening.dialog), 'reopening without closed is open').toBe(false);
    });

    it('fails closed when reopening [data-open][data-ending-style] without [data-closed] coexists with [data-state="closed"]', () => {
      const reopeningWithStateClosed = buildDialogTree({
        attached: 'leaf-plate',
        dialogAttrs: {
          'data-open': '',
          'data-ending-style': '',
          'data-state': 'closed',
        },
      });
      document.body.appendChild(reopeningWithStateClosed.root);
      expect(
        host.isDialogClosed(reopeningWithStateClosed.dialog),
        'reopening [data-open][data-ending-style] without [data-closed] cannot rescue data-state="closed"'
      ).toBe(true);
    });

    it('fails closed (returns true without throwing) on null, undefined, and poisoned DOM nodes (self and ancestors)', () => {
      expect(host.isDialogClosed(null)).toBe(true);
      expect(host.isDialogClosed(undefined)).toBe(true);

      const poisonedGetAttr = document.createElement('div');
      Object.defineProperty(poisonedGetAttr, 'getAttribute', {
        configurable: true,
        value: () => {
          throw new Error('poisoned getAttribute');
        },
      });
      expect(() => host.isDialogClosed(poisonedGetAttr)).not.toThrow();
      expect(host.isDialogClosed(poisonedGetAttr)).toBe(true);

      const poisonedHasAttr = document.createElement('div');
      Object.defineProperty(poisonedHasAttr, 'hasAttribute', {
        configurable: true,
        value: () => {
          throw new Error('poisoned hasAttribute');
        },
      });
      expect(() => host.isDialogClosed(poisonedHasAttr)).not.toThrow();
      expect(host.isDialogClosed(poisonedHasAttr)).toBe(true);

      const poisonedHidden = document.createElement('div');
      Object.defineProperty(poisonedHidden, 'hidden', {
        configurable: true,
        get: () => {
          throw new Error('poisoned hidden');
        },
      });
      expect(() => host.isDialogClosed(poisonedHidden)).not.toThrow();
      expect(host.isDialogClosed(poisonedHidden)).toBe(true);

      // Poisoned enclosing [role="dialog"] ancestor
      const poisonedShell = document.createElement('div');
      poisonedShell.setAttribute('role', 'dialog');
      const innerDialog = document.createElement('div');
      innerDialog.className = 'agy-dialog';
      markDialogAttached(innerDialog, 'leaf-plate');
      poisonedShell.appendChild(innerDialog);
      document.body.appendChild(poisonedShell);
      Object.defineProperty(poisonedShell, 'getAttribute', {
        configurable: true,
        value: () => {
          throw new Error('poisoned shell getAttribute');
        },
      });
      try {
        expect(() => host.isDialogClosed(innerDialog)).not.toThrow();
        expect(host.isDialogClosed(innerDialog)).toBe(true);
      } finally {
        Reflect.deleteProperty(poisonedShell, 'getAttribute');
        poisonedShell.remove();
      }

      // Node whose parentElement getter throws
      const poisonedParentGetter = document.createElement('div');
      Object.defineProperty(poisonedParentGetter, 'parentElement', {
        configurable: true,
        get: () => {
          throw new Error('poisoned parentElement');
        },
      });
      expect(() => host.isDialogClosed(poisonedParentGetter)).not.toThrow();
      expect(host.isDialogClosed(poisonedParentGetter)).toBe(true);

      // Mounted child whose parentElement.matches() throws must fail closed (true) in isDialogClosed(),
      // and parentElement.closest() throwing must fail closed (excluded) in collectSoftGlassTargets()!
      const poisonedParent = document.createElement('div');
      const childOfPoisonedParent = document.createElement('div');
      childOfPoisonedParent.setAttribute('role', 'dialog');
      childOfPoisonedParent.className = 'agy-dialog';
      box(childOfPoisonedParent, { top: 200, left: 400, width: 480, height: 220 });
      markDialogAttached(childOfPoisonedParent, 'leaf-plate');
      poisonedParent.appendChild(childOfPoisonedParent);
      document.body.appendChild(poisonedParent);
      Object.defineProperty(poisonedParent, 'closest', {
        configurable: true,
        value: () => {
          throw new Error('poisoned parent closest');
        },
      });
      expect(() => host.collectSoftGlassTargets('primary')).not.toThrow();
      expect(findGlassTarget(host.collectSoftGlassTargets('primary'), childOfPoisonedParent)).toBeUndefined();
      Object.defineProperty(poisonedParent, 'matches', {
        configurable: true,
        value: () => {
          throw new Error('poisoned parent matches');
        },
      });
      expect(() => host.isDialogClosed(childOfPoisonedParent)).not.toThrow();
      expect(
        host.isDialogClosed(childOfPoisonedParent),
        'poisoned parentElement.matches() must fail closed (true), never fail open'
      ).toBe(true);
    });
  });

  // ==========================================================================
  // 2. collectSoftGlassTargets('primary') — dialogEnding, dialogShellElement & dialogBackdropElement
  // ==========================================================================

  describe('2. collectSoftGlassTargets("primary") — dialogEnding, dialogShellElement & dialogBackdropElement', () => {
    it('emits dialogShellElement from mount (distinct from element) and dialogEnding: true ONLY when actively ending (never when open or reopening)', () => {
      // 1. Open dialog with NO separate enclosing shell -> dialogShellElement is nullish, dialogEnding is falsy
      const selfOnlyOpen = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'none',
        attached: 'leaf-plate',
        rect: { top: 60, left: 100, width: 420, height: 200 },
      });

      // 2. Open Settings modal inside enclosing [role="dialog"] -> dialogShellElement stamped from mount BEFORE ending!
      const settingsOpenWithShell = buildDialogTree({
        kind: 'settings',
        enclosingShell: 'dialog',
        attached: false,
        shellAttrs: { 'data-open': '' },
        rect: { top: 80, left: 260, width: 960, height: 700 },
        shellRect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      // 3. Attached FastPick inside enclosing [data-modal-shell] actively ending -> dialogEnding: true & dialogShellElement
      const fastPickEnding = buildDialogTree({
        kind: 'fastpick',
        enclosingShell: 'modal-shell',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '', 'data-instant': 'false' },
        rect: { top: 100, left: 480, width: 600, height: 360 },
        shellRect: { top: 100, left: 480, width: 600, height: 360 },
      });

      // 4. Attached standard dialog ending directly on self -> dialogEnding: true, dialogShellElement nullish
      const selfEnding = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'none',
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 300, left: 100, width: 420, height: 200 },
      });

      // 5. Attached dialog inside enclosing [role="alertdialog"] reopening ([data-open][data-ending-style] without [data-closed])
      //    -> collected, dialogShellElement set, dialogEnding MUST be falsy!
      const reopeningWithShell = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'alertdialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-open': '', 'data-ending-style': '' },
        rect: { top: 540, left: 100, width: 420, height: 180 },
      });

      // 6. Unattached dialog with [data-closed][data-ending-style] -> NOT collected at all
      const unattachedEnding = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'none',
        attached: false,
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 540, left: 600, width: 420, height: 180 },
      });

      // 7. Attached dialog with [data-ending-style][data-instant] -> NOT collected at all
      const instantDismiss = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '', 'data-instant': '' },
        rect: { top: 540, left: 1080, width: 420, height: 180 },
      });

      document.body.append(
        selfOnlyOpen.root,
        settingsOpenWithShell.root,
        fastPickEnding.root,
        selfEnding.root,
        reopeningWithShell.root,
        unattachedEnding.root,
        instantDismiss.root
      );

      const targets = host.collectSoftGlassTargets('primary');

      const tSelfOpen = findGlassTarget(targets, selfOnlyOpen.dialog);
      expect(tSelfOpen).toBeDefined();
      expect(tSelfOpen?.dialogShellElement ?? null).toBeNull();
      expect(tSelfOpen?.dialogEnding).toBeFalsy();

      const tSettingsOpen = findGlassTarget(targets, settingsOpenWithShell.dialog);
      expect(tSettingsOpen).toBeDefined();
      expect(tSettingsOpen?.dialogShellElement).toBe(settingsOpenWithShell.enclosingShell);
      expect(tSettingsOpen?.dialogShellElement).not.toBe(settingsOpenWithShell.dialog);
      expect(tSettingsOpen?.dialogEnding).toBeFalsy();

      const tFastPickEnding = findGlassTarget(targets, fastPickEnding.dialog);
      expect(tFastPickEnding).toBeDefined();
      expect(tFastPickEnding?.dialogShellElement).toBe(fastPickEnding.enclosingShell);
      expect(tFastPickEnding?.dialogShellElement).not.toBe(fastPickEnding.dialog);
      expect(tFastPickEnding?.dialogEnding).toBe(true);

      const tSelfEnding = findGlassTarget(targets, selfEnding.dialog);
      expect(tSelfEnding).toBeDefined();
      expect(tSelfEnding?.dialogShellElement ?? null).toBeNull();
      expect(tSelfEnding?.dialogEnding).toBe(true);

      const tReopening = findGlassTarget(targets, reopeningWithShell.dialog);
      expect(tReopening).toBeDefined();
      expect(tReopening?.dialogShellElement).toBe(reopeningWithShell.enclosingShell);
      expect(tReopening?.dialogEnding).toBeFalsy();

      expect(findGlassTarget(targets, unattachedEnding.dialog)).toBeUndefined();
      expect(findGlassTarget(targets, instantDismiss.dialog)).toBeUndefined();
    });

    it('detects dialogBackdropElement for dimming modalWrapper, [data-backdrop] sibling, and fixed empty dimming sibling — while ignoring transparent wrappers, text siblings, non-fixed siblings, and owned nodes', () => {
      const dimmedWrapper = buildDialogTree({
        kind: 'settings',
        modalWrapperMode: 'dimmed',
        rect: { top: 80, left: 260, width: 960, height: 700 },
      });

      const transparentWrapper = buildDialogTree({
        kind: 'standard',
        modalWrapperMode: 'transparent',
        rect: { top: 100, left: 100, width: 420, height: 220 },
      });

      const dataBackdropSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'data-backdrop',
        backdropPlacement: 'before-shell',
        rect: { top: 140, left: 600, width: 460, height: 240 },
      });

      const fixedEmptySibling = buildDialogTree({
        kind: 'fastpick',
        enclosingShell: 'modal-shell',
        backdropSiblingMode: 'fixed-empty-dimmed',
        backdropPlacement: 'before-shell',
        rect: { top: 160, left: 500, width: 580, height: 340 },
      });

      const fixedEmptyTransparentSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'fixed-empty-transparent',
        backdropPlacement: 'before-shell',
        rect: { top: 200, left: 200, width: 420, height: 200 },
      });

      const fixedWithTextSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'fixed-with-text',
        backdropPlacement: 'before-shell',
        rect: { top: 240, left: 220, width: 420, height: 200 },
      });

      const fixedWithChildTextSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'fixed-with-child-text',
        backdropPlacement: 'before-shell',
        rect: { top: 280, left: 240, width: 420, height: 200 },
      });

      const relativeDimmedSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'relative-empty-dimmed',
        backdropPlacement: 'before-shell',
        rect: { top: 320, left: 260, width: 420, height: 200 },
      });

      const ownedBackdropSibling = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'dialog',
        backdropSiblingMode: 'owned-backdrop',
        backdropPlacement: 'before-shell',
        rect: { top: 360, left: 280, width: 420, height: 200 },
      });

      // Mount each case inside its own isolated portal container so sibling modals do not cross-talk
      const wrapPortal = (node: HTMLElement) => {
        const p = el('div', { 'data-base-ui-portal': '' });
        p.appendChild(node);
        return p;
      };

      document.body.append(
        wrapPortal(dimmedWrapper.root),
        wrapPortal(transparentWrapper.root),
        dataBackdropSibling.root,
        fixedEmptySibling.root,
        fixedEmptyTransparentSibling.root,
        fixedWithTextSibling.root,
        fixedWithChildTextSibling.root,
        relativeDimmedSibling.root,
        ownedBackdropSibling.root
      );

      const targets = host.collectSoftGlassTargets('primary');

      // Positive detections
      const tDimmed = findGlassTarget(targets, dimmedWrapper.dialog);
      expect(tDimmed?.modalWrapper).toBe(dimmedWrapper.modalWrapper);
      expect(tDimmed?.dialogBackdropElement).toBe(dimmedWrapper.modalWrapper);

      const tDataBackdrop = findGlassTarget(targets, dataBackdropSibling.dialog);
      expect(tDataBackdrop?.dialogBackdropElement).toBe(dataBackdropSibling.backdropSibling);

      const tFixedEmpty = findGlassTarget(targets, fixedEmptySibling.dialog);
      expect(tFixedEmpty?.dialogBackdropElement).toBe(fixedEmptySibling.backdropSibling);

      // Negative controls — MUST ignore non-dimming / non-backdrop / text / owned siblings
      const tTransparent = findGlassTarget(targets, transparentWrapper.dialog);
      expect(tTransparent?.modalWrapper).toBe(transparentWrapper.modalWrapper);
      expect(
        tTransparent?.dialogBackdropElement ?? null,
        'transparent modalWrapper must NOT be treated as dimming backdrop'
      ).toBeNull();

      expect(
        findGlassTarget(targets, fixedEmptyTransparentSibling.dialog)?.dialogBackdropElement ?? null,
        'transparent fixed empty sibling must be ignored'
      ).toBeNull();

      expect(
        findGlassTarget(targets, fixedWithTextSibling.dialog)?.dialogBackdropElement ?? null,
        'fixed previous sibling with text must be ignored'
      ).toBeNull();

      expect(
        findGlassTarget(targets, fixedWithChildTextSibling.dialog)?.dialogBackdropElement ?? null,
        'fixed previous sibling with child text must be ignored'
      ).toBeNull();

      expect(
        findGlassTarget(targets, relativeDimmedSibling.dialog)?.dialogBackdropElement ?? null,
        'non-fixed previous sibling without [data-backdrop] must be ignored'
      ).toBeNull();

      expect(
        findGlassTarget(targets, ownedBackdropSibling.dialog)?.dialogBackdropElement ?? null,
        'Apogee-owned sibling must be ignored'
      ).toBeNull();
    });

    it('never mistakes a non-empty previous sibling modal wrapper (even with empty textContent) for a fixed empty backdrop', () => {
      // Two adjacent fixed modal wrappers directly under document.body:
      // Modal 1 has dimming bg + child elements (a dialog tree with no text nodes yet);
      // Modal 2 has a transparent wrapper -> MUST NOT hijack Modal 1's wrapper as its backdrop!
      const modal1 = buildDialogTree({
        kind: 'settings',
        modalWrapperMode: 'dimmed',
        rect: { top: 80, left: 260, width: 960, height: 700 },
      });
      const modal2 = buildDialogTree({
        kind: 'standard',
        modalWrapperMode: 'transparent',
        rect: { top: 180, left: 480, width: 420, height: 220 },
      });
      document.body.append(modal1.root, modal2.root);

      const targets = host.collectSoftGlassTargets('primary');
      const t2 = findGlassTarget(targets, modal2.dialog);
      expect(t2).toBeDefined();
      expect(
        t2?.dialogBackdropElement ?? null,
        'non-empty previous sibling modal wrapper must never be hijacked as a fixed empty backdrop'
      ).toBeNull();
    });
  });

  // ==========================================================================
  // 3. collectNonGlassModalOccluders() — ending glass dialog shell exclusion
  // ==========================================================================

  describe('3. collectNonGlassModalOccluders() — excludes enclosing shells around ending glass dialogs', () => {
    it('keeps enclosing [role="dialog"], [role="alertdialog"], and [data-modal-shell] shells excluded while inner attached glass dialogs are actively ending', () => {
      // 1. Enclosing [role="dialog"] around ending floating Settings modal (ending on enclosing shell)
      const endingSettings = buildDialogTree({
        kind: 'settings',
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 80, left: 260, width: 1024, height: 760 },
        shellRect: { top: 0, left: 0, width: 1600, height: 960 },
      });

      // 2. Enclosing [role="dialog"] around ending FastPick (ending on enclosing shell)
      const endingFastPick = buildDialogTree({
        kind: 'fastpick',
        enclosingShell: 'dialog',
        attached: 'leaf-plate',
        shellAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 96, left: 500, width: 600, height: 380 },
        shellRect: { top: 96, left: 500, width: 600, height: 380 },
      });

      // 3. Enclosing [role="alertdialog"] around attached .agy-dialog ending on self
      const endingWrappedSelf = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'alertdialog',
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 240, left: 520, width: 460, height: 220 },
        shellRect: { top: 220, left: 500, width: 500, height: 260 },
      });

      // 4. Standalone ending glass [role="dialog"].agy-dialog
      const endingStandalone = buildDialogTree({
        kind: 'standard',
        enclosingShell: 'none',
        attached: 'leaf-plate',
        dialogAttrs: { 'data-closed': '', 'data-ending-style': '' },
        rect: { top: 320, left: 100, width: 400, height: 180 },
      });

      // 5. Positive control: open opaque non-glass [role="dialog"] MUST still occlude
      const opaqueNonGlass = el('div', { role: 'dialog', class: 'opaque-custom-modal' });
      box(opaqueNonGlass, { top: 50, left: 50, width: 340, height: 200 });

      // 6. Positive control: sharp rounded-none Settings MUST still occlude
      const sharpSettings = el('div', {
        role: 'dialog',
        class: 'agy-dialog settings-modal-container rounded-none',
      });
      box(sharpSettings, { top: 10, left: 10, width: 1400, height: 880 });

      // 7. Closed non-glass modal (bare [data-closed]) MUST NOT occlude
      const closedOpaque = el('div', { role: 'dialog', 'data-closed': '' });
      box(closedOpaque, { top: 500, left: 50, width: 300, height: 150 });

      // 8. Owned exit ghost layer MUST NOT occlude
      const ownedLayer = el('div', {
        'data-apogee-owned': '1',
        'data-apogee-dialog-exit-layer': '1',
        role: 'dialog',
      });
      box(ownedLayer, { top: 120, left: 120, width: 500, height: 300 });

      document.body.append(
        endingSettings.root,
        endingFastPick.root,
        endingWrappedSelf.root,
        endingStandalone.root,
        opaqueNonGlass,
        sharpSettings,
        closedOpaque,
        ownedLayer
      );

      const occluders = host.collectNonGlassModalOccluders();

      // Positive controls included
      expect(occluders).toContainEqual({ top: 50, left: 50, width: 340, height: 200 });
      expect(occluders).toContainEqual({ top: 10, left: 10, width: 1400, height: 880 });

      // Ending glass dialogs & their enclosing shells MUST stay excluded
      expect(occluders).not.toContainEqual({ top: 0, left: 0, width: 1600, height: 960 });
      expect(occluders).not.toContainEqual({ top: 80, left: 260, width: 1024, height: 760 });
      expect(occluders).not.toContainEqual({ top: 96, left: 500, width: 600, height: 380 });
      expect(occluders).not.toContainEqual({ top: 220, left: 500, width: 500, height: 260 });
      expect(occluders).not.toContainEqual({ top: 240, left: 520, width: 460, height: 220 });
      expect(occluders).not.toContainEqual({ top: 320, left: 100, width: 400, height: 180 });

      // Closed & owned excluded
      expect(occluders).not.toContainEqual({ top: 500, left: 50, width: 300, height: 150 });
      expect(occluders).not.toContainEqual({ top: 120, left: 120, width: 500, height: 300 });
    });
  });

  // ==========================================================================
  // 4. Unified Modal Dimming-Backdrop Discovery & Safety Boundaries
  // ==========================================================================

  describe('4. Unified Modal Dimming-Backdrop Discovery & Safety Boundaries', () => {
    /**
     * Stubs computed styles on specific elements (falling back to native getComputedStyle for all
     * others) so CSS Color 4 (`rgb(0 0 0 / 0.5)`, `oklab(...)`, `oklch(...)`), `background-image`,
     * and `backdrop-filter` values can be tested faithfully regardless of happy-dom's CSSOM parser.
     */
    function stubComputedStyles(
      overrides: Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>
    ): () => void {
      const orig = window.getComputedStyle.bind(window);
      const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
        const base = orig(target, pseudo);
        const patch = overrides.get(target);
        if (!patch) return base;
        return new Proxy(base, {
          get(obj, prop, receiver) {
            if (typeof prop === 'string' && prop in patch) {
              return patch[prop as keyof CSSStyleDeclaration];
            }
            if (prop === 'getPropertyValue') {
              return (name: string) => {
                const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
                if (camel in patch) return patch[camel as keyof CSSStyleDeclaration] ?? '';
                return obj.getPropertyValue(name);
              };
            }
            const val = Reflect.get(obj, prop, receiver);
            return typeof val === 'function' ? val.bind(obj) : val;
          },
        });
      });
      return () => spy.mockRestore();
    }

    function makeBackdrop(
      opts: {
        attrs?: Record<string, string>;
        className?: string;
        position?: 'fixed' | 'absolute' | 'relative';
        backgroundColor?: string;
        backgroundImage?: string;
        backdropFilter?: string;
        opacity?: string;
        rect?: RectLike;
      } = {}
    ): HTMLDivElement {
      const node = document.createElement('div');
      if (opts.className) node.className = opts.className;
      if (opts.attrs) {
        for (const [k, v] of Object.entries(opts.attrs)) {
          node.setAttribute(k, v);
        }
      }
      const pos = opts.position ?? 'fixed';
      node.style.position = pos;
      if (pos === 'fixed' || pos === 'absolute') {
        node.style.inset = '0px';
      }
      if (opts.backgroundColor !== undefined) {
        node.style.backgroundColor = opts.backgroundColor;
      }
      if (opts.backgroundImage !== undefined) {
        node.style.backgroundImage = opts.backgroundImage;
      }
      if (opts.backdropFilter !== undefined) {
        node.style.backdropFilter = opts.backdropFilter;
      }
      if (opts.opacity !== undefined) {
        node.style.opacity = opts.opacity;
      }
      box(node, opts.rect ?? { top: 0, left: 0, width: 1600, height: 960 });
      return node;
    }

    function makeDialog(rect: RectLike = { top: 140, left: 460, width: 620, height: 380 }): HTMLElement {
      const dialog = el('div', { role: 'dialog', class: 'agy-dialog rounded-2xl' }, 'Modal content');
      dialog.style.borderRadius = '16px';
      box(dialog, rect);
      return dialog;
    }

    it('walks past Base UI / Radix focus-guard siblings ([data-base-ui-focus-guard], [data-focus-guard], empty inert span[tabindex="0"][aria-hidden="true"]) to discover sibling backdrops', () => {
      // 1. Direct sibling separated by <span data-base-ui-focus-guard>
      const portal1 = el('div', { 'data-base-ui-portal': '' });
      const bd1 = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const guard1 = el('span', { 'data-base-ui-focus-guard': '', tabindex: '0', 'aria-hidden': 'true' });
      const dlg1 = makeDialog({ top: 100, left: 100, width: 420, height: 220 });
      portal1.append(bd1, guard1, dlg1);

      // 2. Direct sibling separated by <span data-focus-guard> + [data-radix-dialog-overlay]
      const portal2 = el('div', { 'data-radix-portal': '' });
      const bd2 = makeBackdrop({
        attrs: { 'data-radix-dialog-overlay': '' },
        className: 'fixed inset-0 bg-black/45',
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
      });
      const guard2 = el('span', { 'data-focus-guard': '', tabindex: '0' });
      const dlg2 = makeDialog({ top: 100, left: 600, width: 420, height: 220 });
      portal2.append(bd2, guard2, dlg2);

      // 3. Multiple stacked inert focus guards (empty <span> with tabindex="0" aria-hidden="true")
      const portal3 = el('div', { 'data-base-ui-portal': '' });
      const bd3 = makeBackdrop({
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const inertGuardA = el('span', { tabindex: '0', 'aria-hidden': 'true' });
      const inertGuardB = el('span', { 'data-base-ui-focus-guard': '' });
      const dlg3 = makeDialog({ top: 380, left: 100, width: 420, height: 220 });
      portal3.append(bd3, inertGuardA, inertGuardB, dlg3);

      // 4. Focus guard between backdrop and intermediate viewport wrapper (no .animate-modalFadeIn, no role="dialog")
      const portal4 = el('div', { 'data-base-ui-portal': '' });
      const bd4 = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const guard4 = el('span', { 'data-base-ui-focus-guard': '', 'aria-hidden': 'true' });
      const viewportWrap = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
      viewportWrap.style.position = 'fixed';
      viewportWrap.style.inset = '0px';
      viewportWrap.style.backgroundColor = 'transparent';
      box(viewportWrap, { top: 0, left: 0, width: 1600, height: 960 });
      const dlg4 = makeDialog({ top: 380, left: 600, width: 480, height: 240 });
      viewportWrap.appendChild(dlg4);
      portal4.append(bd4, guard4, viewportWrap);

      // 5. Realistic 3-layer Base UI tree: [data-base-ui-portal] > [data-base-ui-backdrop] + focus-guard + viewport wrapper > [role="dialog"] shell > .agy-dialog
      const portal5 = el('div', { 'data-base-ui-portal': '' });
      const bd5 = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const guard5 = el('span', { 'data-base-ui-focus-guard': '', tabindex: '0', 'aria-hidden': 'true' });
      const viewport5 = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
      viewport5.style.position = 'fixed';
      viewport5.style.inset = '0px';
      viewport5.style.backgroundColor = 'transparent';
      box(viewport5, { top: 0, left: 0, width: 1600, height: 960 });
      const shell5 = el('div', { role: 'dialog', 'aria-modal': 'true' });
      box(shell5, { top: 660, left: 460, width: 520, height: 220 });
      const dlg5 = makeDialog({ top: 660, left: 460, width: 520, height: 220 });
      shell5.appendChild(dlg5);
      viewport5.appendChild(shell5);
      portal5.append(bd5, guard5, viewport5);

      document.body.append(portal1, portal2, portal3, portal4, portal5);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, dlg1)?.dialogBackdropElement, 'past data-base-ui-focus-guard').toBe(bd1);
      expect(findGlassTarget(targets, dlg2)?.dialogBackdropElement, 'past data-focus-guard to radix overlay').toBe(
        bd2
      );
      expect(findGlassTarget(targets, dlg3)?.dialogBackdropElement, 'past chained inert span guards').toBe(bd3);
      expect(
        findGlassTarget(targets, dlg4)?.dialogBackdropElement,
        'past focus guard + intermediate viewport wrapper'
      ).toBe(bd4);
      const t5 = findGlassTarget(targets, dlg5);
      expect(t5?.dialogShellElement, '3-layer Base UI tree preserves dialogShellElement').toBe(shell5);
      expect(
        t5?.dialogBackdropElement,
        '3-layer Base UI tree walks past shell + viewport + focus-guard to backdrop'
      ).toBe(bd5);
    });

    it('discovers sibling backdrops across intermediate centering/viewport wrappers and inside transparent modalWrapper (.animate-modalFadeIn) for both fixed and absolute inset-0 scrims', () => {
      // 1. Intermediate viewport wrapper without .animate-modalFadeIn or role="dialog" inside [data-base-ui-portal]
      const portal = el('div', { 'data-base-ui-portal': '' });
      const portalBackdrop = makeBackdrop({
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const viewport = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
      viewport.style.position = 'fixed';
      viewport.style.inset = '0px';
      viewport.style.backgroundColor = 'transparent';
      box(viewport, { top: 0, left: 0, width: 1600, height: 960 });
      const dlgViewport = makeDialog({ top: 120, left: 120, width: 460, height: 240 });
      viewport.appendChild(dlgViewport);
      portal.append(portalBackdrop, viewport);

      // 2. Transparent .animate-modalFadeIn wrapping child sibling scrim (position: fixed; inset: 0)
      const wrapFixed = el('div', {
        class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
      });
      wrapFixed.style.position = 'fixed';
      wrapFixed.style.inset = '0px';
      wrapFixed.style.backgroundColor = 'transparent';
      box(wrapFixed, { top: 0, left: 0, width: 1600, height: 960 });
      const childFixedScrim = makeBackdrop({
        position: 'fixed',
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgInFixedWrap = makeDialog({ top: 120, left: 640, width: 460, height: 240 });
      wrapFixed.append(childFixedScrim, dlgInFixedWrap);

      // 3. Transparent .animate-modalFadeIn wrapping child sibling scrim (position: absolute; inset: 0) + focus guard
      const wrapAbsolute = el('div', {
        class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
      });
      wrapAbsolute.style.position = 'fixed';
      wrapAbsolute.style.inset = '0px';
      wrapAbsolute.style.backgroundColor = 'transparent';
      box(wrapAbsolute, { top: 0, left: 0, width: 1600, height: 960 });
      const childAbsScrim = makeBackdrop({
        position: 'absolute',
        className: 'absolute inset-0 bg-black/45',
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
      });
      const innerGuard = el('span', { tabindex: '0', 'aria-hidden': 'true' });
      const dlgInAbsWrap = makeDialog({ top: 440, left: 320, width: 460, height: 240 });
      wrapAbsolute.append(childAbsScrim, innerGuard, dlgInAbsWrap);

      // Isolate wrappers inside separate portals so sibling modals do not cross-talk
      const hostP2 = el('div', { 'data-base-ui-portal': '' });
      hostP2.appendChild(wrapFixed);
      const hostP3 = el('div', { 'data-base-ui-portal': '' });
      hostP3.appendChild(wrapAbsolute);

      document.body.append(portal, hostP2, hostP3);

      const targets = host.collectSoftGlassTargets('primary');

      const tViewport = findGlassTarget(targets, dlgViewport);
      expect(tViewport?.dialogBackdropElement, 'intermediate viewport wrapper sibling backdrop').toBe(
        portalBackdrop
      );
      expect(tViewport?.modalWrapper ?? null).toBeNull();

      const tFixed = findGlassTarget(targets, dlgInFixedWrap);
      expect(tFixed?.modalWrapper).toBe(wrapFixed);
      expect(tFixed?.dialogBackdropElement, 'fixed child scrim inside transparent modalWrapper').toBe(
        childFixedScrim
      );

      const tAbs = findGlassTarget(targets, dlgInAbsWrap);
      expect(tAbs?.modalWrapper).toBe(wrapAbsolute);
      expect(tAbs?.dialogBackdropElement, 'absolute child scrim inside transparent modalWrapper').toBe(
        childAbsScrim
      );
    });

    it('discovers explicit [data-base-ui-backdrop] and [data-radix-dialog-overlay] including enter-start opacity:0 scrims', () => {
      const pBase = el('div', { 'data-base-ui-portal': '' });
      const baseBackdrop = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgb(0, 0, 0)',
        opacity: '0', // Enter Frame-0 fade-in start!
      });
      const dlgBase = makeDialog({ top: 100, left: 120, width: 460, height: 220 });
      pBase.append(baseBackdrop, dlgBase);

      const pRadix = el('div', { 'data-radix-portal': '' });
      const radixOverlay = makeBackdrop({
        attrs: { 'data-radix-dialog-overlay': '' },
        position: 'absolute',
        className: 'absolute inset-0 bg-black/60',
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
      });
      const dlgRadix = makeDialog({ top: 400, left: 120, width: 460, height: 220 });
      pRadix.append(radixOverlay, dlgRadix);

      document.body.append(pBase, pRadix);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, dlgBase)?.dialogBackdropElement).toBe(baseBackdrop);
      expect(findGlassTarget(targets, dlgRadix)?.dialogBackdropElement).toBe(radixOverlay);
    });

    it('supports rare [dialog, -z-10 backdrop] next-sibling order strictly inside an enclosing wrapper while NEVER stealing a next-sibling backdrop directly on document.body', () => {
      // 1. Inside an enclosing wrapper: [dialog, -z-10 backdrop] -> MUST discover!
      const enclosedWrap = el('div', { 'data-base-ui-portal': '' });
      const dlgEnclosed = makeDialog({ top: 100, left: 100, width: 440, height: 220 });
      const behindBackdrop = makeBackdrop({
        className: 'fixed inset-0 -z-10 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      enclosedWrap.append(dlgEnclosed, behindBackdrop);

      // 2. Inside transparent modalWrapper with focus guard: [dialog, focus-guard, absolute -z-10 backdrop] -> MUST discover!
      const enclosedWrap2 = el('div', {
        class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
      });
      enclosedWrap2.style.position = 'fixed';
      enclosedWrap2.style.inset = '0px';
      enclosedWrap2.style.backgroundColor = 'transparent';
      box(enclosedWrap2, { top: 0, left: 0, width: 1600, height: 960 });
      const dlgEnclosed2 = makeDialog({ top: 380, left: 100, width: 440, height: 220 });
      const trailingGuard = el('span', { 'data-base-ui-focus-guard': '' });
      const behindAbsBackdrop = makeBackdrop({
        position: 'absolute',
        className: 'absolute inset-0 -z-10 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      enclosedWrap2.append(dlgEnclosed2, trailingGuard, behindAbsBackdrop);
      const wrap2Portal = el('div', { 'data-base-ui-portal': '' });
      wrap2Portal.appendChild(enclosedWrap2);

      // 3. Directly on document.body: [bodyDlg1, bodyBackdropForDlg2, bodyDlg2]
      //    bodyDlg1 MUST NEVER steal bodyBackdropForDlg2!
      //    bodyDlg2 MUST still discover bodyBackdropForDlg2 as its previous sibling!
      const bodyDlg1 = makeDialog({ top: 100, left: 700, width: 420, height: 200 });
      const bodyBackdropForDlg2 = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const bodyDlg2 = makeDialog({ top: 380, left: 700, width: 420, height: 200 });

      // 4. Directly on document.body: [bodyDlg3, trailingBodyScrim] (no dialog after scrim)
      //    Still MUST NEVER claim a next-sibling directly on document.body!
      const bodyDlg3 = makeDialog({ top: 640, left: 700, width: 420, height: 180 });
      const trailingBodyScrim = makeBackdrop({
        className: 'fixed inset-0 -z-10 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });

      document.body.append(
        enclosedWrap,
        wrap2Portal,
        bodyDlg1,
        bodyBackdropForDlg2,
        bodyDlg2,
        bodyDlg3,
        trailingBodyScrim
      );

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, dlgEnclosed)?.dialogBackdropElement, 'enclosed next-sibling -z-10').toBe(
        behindBackdrop
      );
      expect(
        findGlassTarget(targets, dlgEnclosed2)?.dialogBackdropElement,
        'enclosed next-sibling past guard'
      ).toBe(behindAbsBackdrop);
      expect(
        findGlassTarget(targets, bodyDlg1)?.dialogBackdropElement ?? null,
        'MUST NEVER steal next-sibling backdrop directly on document.body belonging to another modal'
      ).toBeNull();
      expect(
        findGlassTarget(targets, bodyDlg2)?.dialogBackdropElement,
        'modal 2 owns its preceding sibling backdrop on document.body'
      ).toBe(bodyBackdropForDlg2);
      expect(
        findGlassTarget(targets, bodyDlg3)?.dialogBackdropElement ?? null,
        'MUST NEVER claim trailing next-sibling directly on document.body'
      ).toBeNull();
    });

    it('detects full-viewport fixed dimming ancestor WITHOUT .animate-modalFadeIn while rejecting tight-fitted non-full-viewport [role="dialog"] and non-full-viewport fixed ancestors', () => {
      // 1. Full-viewport fixed dimming ancestor WITHOUT .animate-modalFadeIn -> MUST be detected!
      const portal1 = el('div', { 'data-base-ui-portal': '' });
      const fullViewportAncestor = el('div', {
        class: 'fixed inset-0 flex items-center justify-center bg-black/50',
      });
      fullViewportAncestor.style.position = 'fixed';
      fullViewportAncestor.style.inset = '0px';
      fullViewportAncestor.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      box(fullViewportAncestor, { top: 0, left: 0, width: 1600, height: 960 });
      const dlg1 = makeDialog({ top: 120, left: 460, width: 620, height: 380 });
      fullViewportAncestor.appendChild(dlg1);
      portal1.appendChild(fullViewportAncestor);

      // 2. Tight-fitted non-full-viewport [role="dialog"] ancestor with dimmed bg -> MUST NOT be claimed!
      const portal2 = el('div', { 'data-base-ui-portal': '' });
      const tightRoleDialog = el('div', { role: 'dialog', class: 'fixed bg-black/50 rounded-2xl' });
      tightRoleDialog.style.position = 'fixed';
      tightRoleDialog.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      box(tightRoleDialog, { top: 140, left: 480, width: 620, height: 380 });
      const dlg2 = makeDialog({ top: 140, left: 480, width: 620, height: 380 });
      tightRoleDialog.appendChild(dlg2);
      portal2.appendChild(tightRoleDialog);

      // 3. Non-full-viewport plain fixed wrapper (e.g. half-screen panel) -> MUST NOT be claimed!
      const portal3 = el('div', { 'data-base-ui-portal': '' });
      const halfScreenFixed = el('div', { class: 'fixed bg-black/50' });
      halfScreenFixed.style.position = 'fixed';
      halfScreenFixed.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      box(halfScreenFixed, { top: 80, left: 300, width: 700, height: 500 });
      const dlg3 = makeDialog({ top: 120, left: 340, width: 620, height: 380 });
      halfScreenFixed.appendChild(dlg3);
      portal3.appendChild(halfScreenFixed);

      document.body.append(portal1, portal2, portal3);

      const targets = host.collectSoftGlassTargets('primary');

      const t1 = findGlassTarget(targets, dlg1);
      expect(t1?.modalWrapper ?? null).toBeNull();
      expect(
        t1?.dialogBackdropElement,
        'full-viewport dimming ancestor without .animate-modalFadeIn must be detected'
      ).toBe(fullViewportAncestor);

      const t2 = findGlassTarget(targets, dlg2);
      expect(t2?.dialogShellElement).toBe(tightRoleDialog);
      expect(
        t2?.dialogBackdropElement ?? null,
        'tight-fitted non-full-viewport [role="dialog"] ancestor must NOT be falsely claimed as dimming backdrop'
      ).toBeNull();

      const t3 = findGlassTarget(targets, dlg3);
      expect(
        t3?.dialogBackdropElement ?? null,
        'non-full-viewport fixed ancestor must NOT be falsely claimed as dimming backdrop'
      ).toBeNull();

      // 4. Full-viewport fixed dimming [role="dialog"] ancestor enclosing .agy-dialog ->
      //    both dialogShellElement AND dialogBackdropElement resolve to the enclosing full-viewport shell
      const portal4 = el('div', { 'data-base-ui-portal': '' });
      const fullViewportRoleDialog = el('div', {
        role: 'dialog',
        class: 'fixed inset-0 flex items-center justify-center bg-black/50',
      });
      fullViewportRoleDialog.style.position = 'fixed';
      fullViewportRoleDialog.style.inset = '0px';
      fullViewportRoleDialog.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      box(fullViewportRoleDialog, { top: 0, left: 0, width: 1600, height: 960 });
      const dlg4 = makeDialog({ top: 140, left: 480, width: 620, height: 380 });
      fullViewportRoleDialog.appendChild(dlg4);
      portal4.appendChild(fullViewportRoleDialog);
      document.body.appendChild(portal4);

      const t4 = findGlassTarget(host.collectSoftGlassTargets('primary'), dlg4);
      expect(t4?.dialogShellElement).toBe(fullViewportRoleDialog);
      expect(
        t4?.dialogBackdropElement,
        'full-viewport fixed dimming [role="dialog"] ancestor must be detected as dimming backdrop'
      ).toBe(fullViewportRoleDialog);
    });

    it('stops sibling walk at real content siblings (non-empty span, button, or sibling dialog) instead of treating them as inert focus guards', () => {
      // 1. Visible <span> with text between dimmed div and dialog -> NOT an inert focus guard!
      const p1 = el('div', { 'data-base-ui-portal': '' });
      const bd1 = makeBackdrop({ className: 'fixed inset-0 bg-black/50', backgroundColor: 'rgba(0, 0, 0, 0.5)' });
      const textSpan = el('span', { tabindex: '0', 'aria-hidden': 'true' }, 'Not inert');
      const dlg1 = makeDialog({ top: 100, left: 100, width: 400, height: 180 });
      p1.append(bd1, textSpan, dlg1);

      // 2. Interactive <button> with tabindex="0" aria-hidden="true" -> NOT a focus-guard <span>!
      const p2 = el('div', { 'data-base-ui-portal': '' });
      const bd2 = makeBackdrop({ className: 'fixed inset-0 bg-black/50', backgroundColor: 'rgba(0, 0, 0, 0.5)' });
      const btn = el('button', { tabindex: '0', 'aria-hidden': 'true' });
      const dlg2 = makeDialog({ top: 100, left: 560, width: 400, height: 180 });
      p2.append(bd2, btn, dlg2);

      // 3. Another dimmed dialog sibling directly before dlg3 -> MUST NOT claim sibling dialog as backdrop!
      const p3 = el('div', { 'data-base-ui-portal': '' });
      const dlgSibling = makeDialog({ top: 340, left: 100, width: 400, height: 180 });
      dlgSibling.style.position = 'fixed';
      dlgSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      const dlg3 = makeDialog({ top: 340, left: 560, width: 400, height: 180 });
      p3.append(dlgSibling, dlg3);

      document.body.append(p1, p2, p3);

      const targets = host.collectSoftGlassTargets('primary');
      expect(
        findGlassTarget(targets, dlg1)?.dialogBackdropElement ?? null,
        'must stop at non-empty <span>'
      ).toBeNull();
      expect(
        findGlassTarget(targets, dlg2)?.dialogBackdropElement ?? null,
        'must stop at <button> even with empty text'
      ).toBeNull();
      expect(
        findGlassTarget(targets, dlg3)?.dialogBackdropElement ?? null,
        'must never claim a sibling dialog as a backdrop'
      ).toBeNull();
    });

    it('detects CSS Color 4 dimming fills (rgb/oklab/oklch with alpha, radial-gradient, backdrop-filter blur) and rejects transparent CSS Color 4 fills on both sibling scrims and full-viewport ancestors', () => {
      // Direct sanity check on exported parseCssColorAlpha for CSS Color 4 space/slash syntax
      expect(parseCssColorAlpha('rgb(0 0 0 / 0.5)')).toBeCloseTo(0.5, 5);
      expect(parseCssColorAlpha('rgb(0 0 0 / 50%)')).toBeCloseTo(0.5, 5);
      expect(parseCssColorAlpha('oklab(0 0 0 / 0.5)')).toBeCloseTo(0.5, 5);
      expect(parseCssColorAlpha('oklch(0 0 0 / 0.45)')).toBeCloseTo(0.45, 5);
      expect(parseCssColorAlpha('oklch(0 0 0 / 45%)')).toBeCloseTo(0.45, 5);
      expect(parseCssColorAlpha('rgb(0 0 0 / 0)')).toBe(0);
      expect(parseCssColorAlpha('rgb(0 0 0 / 0%)')).toBe(0);
      expect(parseCssColorAlpha('oklab(0 0 0 / 0)')).toBe(0);
      expect(parseCssColorAlpha('oklch(0 0 0 / 0)')).toBe(0);
      expect(parseCssColorAlpha('oklch(0 0 0 / 0%)')).toBe(0);

      const styleOverrides = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const positiveCases: Array<{
        label: string;
        patch: Partial<Record<keyof CSSStyleDeclaration, string>>;
      }> = [
        { label: 'rgb(0 0 0 / 0.5)', patch: { backgroundColor: 'rgb(0 0 0 / 0.5)' } },
        { label: 'oklab(0 0 0 / 0.5)', patch: { backgroundColor: 'oklab(0 0 0 / 0.5)' } },
        { label: 'oklch(0 0 0 / 0.45)', patch: { backgroundColor: 'oklch(0 0 0 / 0.45)' } },
        {
          label: 'radial-gradient backgroundImage',
          patch: {
            backgroundColor: 'rgba(0, 0, 0, 0)',
            backgroundImage: 'radial-gradient(circle, rgba(0, 0, 0, 0.55), rgba(0, 0, 0, 0.2))',
          },
        },
        {
          label: 'backdrop-filter: blur(4px)',
          patch: {
            backgroundColor: 'rgba(0, 0, 0, 0)',
            backdropFilter: 'blur(4px)',
          },
        },
      ];

      const negativeCases: Array<{
        label: string;
        patch: Partial<Record<keyof CSSStyleDeclaration, string>>;
      }> = [
        { label: 'rgb(0 0 0 / 0)', patch: { backgroundColor: 'rgb(0 0 0 / 0)' } },
        { label: 'oklab(0 0 0 / 0)', patch: { backgroundColor: 'oklab(0 0 0 / 0)' } },
        { label: 'oklch(0 0 0 / 0)', patch: { backgroundColor: 'oklch(0 0 0 / 0)' } },
        { label: 'oklch(0 0 0 / 0%)', patch: { backgroundColor: 'oklch(0 0 0 / 0%)' } },
        {
          label: 'explicit none backgroundImage + none backdropFilter + transparent bg',
          patch: { backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', backdropFilter: 'none' },
        },
      ];

      const siblingChecks: Array<{ label: string; dlg: HTMLElement; expected: HTMLElement | null }> = [];
      const ancestorChecks: Array<{ label: string; dlg: HTMLElement; expected: HTMLElement | null }> = [];

      let idx = 0;
      for (const tc of [...positiveCases, ...negativeCases]) {
        const isPos = positiveCases.includes(tc);

        // Sibling scrim case
        const pSib = el('div', { 'data-base-ui-portal': '' });
        const scrim = makeBackdrop({ position: 'fixed', className: 'fixed inset-0' });
        styleOverrides.set(scrim, { position: 'fixed', ...tc.patch });
        const dlgSib = makeDialog({ top: 40 + idx * 10, left: 100, width: 400, height: 180 });
        pSib.append(scrim, dlgSib);
        document.body.appendChild(pSib);
        siblingChecks.push({ label: `sibling ${tc.label}`, dlg: dlgSib, expected: isPos ? scrim : null });

        // Full-viewport ancestor case
        const pAnc = el('div', { 'data-base-ui-portal': '' });
        const anc = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
        anc.style.position = 'fixed';
        anc.style.inset = '0px';
        box(anc, { top: 0, left: 0, width: 1600, height: 960 });
        styleOverrides.set(anc, { position: 'fixed', ...tc.patch });
        const dlgAnc = makeDialog({ top: 40 + idx * 10, left: 600, width: 400, height: 180 });
        anc.appendChild(dlgAnc);
        pAnc.appendChild(anc);
        document.body.appendChild(pAnc);
        ancestorChecks.push({ label: `ancestor ${tc.label}`, dlg: dlgAnc, expected: isPos ? anc : null });

        idx += 1;
      }

      const restoreStyles = stubComputedStyles(styleOverrides);
      try {
        const targets = host.collectSoftGlassTargets('primary');
        for (const check of [...siblingChecks, ...ancestorChecks]) {
          expect(
            findGlassTarget(targets, check.dlg)?.dialogBackdropElement ?? null,
            check.label
          ).toBe(check.expected);
        }
      } finally {
        restoreStyles();
      }
    });

    it('NEVER claims protected app shells (#root, .agy-shell, .agy-inset-shell, [data-main-content-body], [data-side-panel-body], .agy-sheet), [data-apogee-owned="1"], small non-scrim fixed elements, cross-portal siblings, or non-empty HUD overlays', () => {
      // A. Protected workbench containers as full-viewport fixed dimming ancestors MUST NEVER be claimed
      const protectedSpecs: Array<{ label: string; makeContainer: () => HTMLElement }> = [
        { label: '#root', makeContainer: () => el('div', { id: 'root' }) },
        { label: '.agy-shell', makeContainer: () => el('div', { class: 'agy-shell' }) },
        { label: '.agy-inset-shell', makeContainer: () => el('div', { class: 'agy-inset-shell' }) },
        {
          label: '[data-main-content-body]',
          makeContainer: () => el('div', { 'data-main-content-body': 'true' }),
        },
        {
          label: '[data-side-panel-body]',
          makeContainer: () => el('div', { 'data-side-panel-body': 'true' }),
        },
        { label: '.agy-sheet', makeContainer: () => el('div', { class: 'agy-sheet' }) },
        {
          label: '[data-apogee-owned="1"] ancestor',
          makeContainer: () => el('div', { 'data-apogee-owned': '1', class: 'fixed inset-0' }),
        },
      ];

      for (const spec of protectedSpecs) {
        document.body.replaceChildren();
        const container = spec.makeContainer();
        container.style.position = 'fixed';
        container.style.inset = '0px';
        container.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        box(container, { top: 0, left: 0, width: 1600, height: 960 });
        const dlg = makeDialog();
        container.appendChild(dlg);
        document.body.appendChild(container);

        const targets = host.collectSoftGlassTargets('primary');
        const hit = findGlassTarget(targets, dlg);
        expect(
          hit?.dialogBackdropElement ?? null,
          `protected ancestor ${spec.label} MUST NEVER be claimed as dialogBackdropElement`
        ).toBeNull();
      }

      document.body.replaceChildren();

      // B. Owned sibling with explicit [data-base-ui-backdrop] / [data-radix-dialog-overlay]
      const pOwnedBase = el('div', { 'data-base-ui-portal': '' });
      const ownedBaseBackdrop = makeBackdrop({
        attrs: { 'data-apogee-owned': '1', 'data-base-ui-backdrop': '' },
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgOwnedBase = makeDialog({ top: 60, left: 60, width: 400, height: 180 });
      pOwnedBase.append(ownedBaseBackdrop, dlgOwnedBase);

      const pOwnedRadix = el('div', { 'data-radix-portal': '' });
      const ownedRadixOverlay = makeBackdrop({
        attrs: { 'data-apogee-owned': '1', 'data-radix-dialog-overlay': '' },
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgOwnedRadix = makeDialog({ top: 60, left: 520, width: 400, height: 180 });
      pOwnedRadix.append(ownedRadixOverlay, dlgOwnedRadix);

      // C. Small non-scrim fixed elements (1x1 dot, 24x24 badge, 180x40 pill)
      const pSmall1 = el('div', { 'data-base-ui-portal': '' });
      const dot1x1 = makeBackdrop({
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        rect: { top: 0, left: 0, width: 1, height: 1 },
      });
      const dlgSmall1 = makeDialog({ top: 280, left: 60, width: 400, height: 180 });
      pSmall1.append(dot1x1, dlgSmall1);

      const pSmall24 = el('div', { 'data-base-ui-portal': '' });
      const badge24 = makeBackdrop({
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        rect: { top: 12, left: 12, width: 24, height: 24 },
      });
      const dlgSmall24 = makeDialog({ top: 280, left: 520, width: 400, height: 180 });
      pSmall24.append(badge24, dlgSmall24);

      const pSmallPill = el('div', { 'data-base-ui-portal': '' });
      const pill180 = makeBackdrop({
        backgroundColor: 'rgba(0, 0, 0, 0.6)',
        rect: { top: 24, left: 700, width: 180, height: 40 },
      });
      const dlgSmallPill = makeDialog({ top: 280, left: 980, width: 400, height: 180 });
      pSmallPill.append(pill180, dlgSmallPill);

      // D. Cross-portal isolation: Portal A has [backdropA, dlgA]; Portal B has [dlgB] only
      const portalA = el('div', { 'data-base-ui-portal': '' });
      const backdropA = makeBackdrop({
        attrs: { 'data-base-ui-backdrop': '' },
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgA = makeDialog({ top: 500, left: 60, width: 400, height: 180 });
      portalA.append(backdropA, dlgA);

      const portalB = el('div', { 'data-base-ui-portal': '' });
      const dlgB = makeDialog({ top: 500, left: 520, width: 400, height: 180 });
      portalB.append(dlgB);

      // E. Non-empty HUD overlay (empty child element structure without text AND interactive child)
      const pHudEmptyChild = el('div', { 'data-base-ui-portal': '' });
      const hudEmptyChild = makeBackdrop({
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      hudEmptyChild.appendChild(el('div', { class: 'hud-canvas-container' }));
      const dlgHud1 = makeDialog({ top: 720, left: 60, width: 400, height: 180 });
      pHudEmptyChild.append(hudEmptyChild, dlgHud1);

      const pHudButton = el('div', { 'data-base-ui-portal': '' });
      const hudButton = makeBackdrop({
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      hudButton.appendChild(el('button', { type: 'button' }, 'Dismiss HUD'));
      const dlgHud2 = makeDialog({ top: 720, left: 520, width: 400, height: 180 });
      pHudButton.append(hudButton, dlgHud2);

      document.body.append(
        pOwnedBase,
        pOwnedRadix,
        pSmall1,
        pSmall24,
        pSmallPill,
        portalA,
        portalB,
        pHudEmptyChild,
        pHudButton
      );

      const targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, dlgOwnedBase)?.dialogBackdropElement ?? null, 'owned base-ui backdrop').toBeNull();
      expect(findGlassTarget(targets, dlgOwnedRadix)?.dialogBackdropElement ?? null, 'owned radix overlay').toBeNull();
      expect(findGlassTarget(targets, dlgSmall1)?.dialogBackdropElement ?? null, '1x1 fixed dot').toBeNull();
      expect(findGlassTarget(targets, dlgSmall24)?.dialogBackdropElement ?? null, '24x24 fixed badge').toBeNull();
      expect(findGlassTarget(targets, dlgSmallPill)?.dialogBackdropElement ?? null, '180x40 fixed pill').toBeNull();
      expect(findGlassTarget(targets, dlgA)?.dialogBackdropElement, 'Portal A owns backdropA').toBe(backdropA);
      expect(
        findGlassTarget(targets, dlgB)?.dialogBackdropElement ?? null,
        'Portal B MUST NOT steal backdrop across portal boundary'
      ).toBeNull();
      expect(
        findGlassTarget(targets, dlgHud1)?.dialogBackdropElement ?? null,
        'non-empty HUD overlay with child element'
      ).toBeNull();
      expect(
        findGlassTarget(targets, dlgHud2)?.dialogBackdropElement ?? null,
        'non-empty HUD overlay with interactive button'
      ).toBeNull();
    });

    it('hasPopupMutation() detects removal and data-ending-style / data-instant / data-closed attribute mutations on [data-apogee-dialog-backdrop] while ignoring unrelated mutations', () => {
      const siblingBackdrop = el('div', { 'data-apogee-dialog-backdrop': 'sibling' });
      const ancestorBackdrop = el('div', { 'data-apogee-dialog-backdrop': 'ancestor' });
      const wrappedContainer = el('div');
      wrappedContainer.appendChild(el('div', { 'data-apogee-dialog-backdrop': 'sibling' }));
      const unrelatedDiv = el('div', { class: 'plain-card' });
      const ownedNode = el('div', { 'data-apogee-owned': '1', 'data-apogee-dialog-backdrop': 'sibling' });

      // 1. Removal of [data-apogee-dialog-backdrop] (direct sibling, direct ancestor, and wrapped descendant)
      expect(
        host.hasPopupMutation([makeMutationRecord({ type: 'childList', removedNodes: [siblingBackdrop] })]),
        'direct removal of sibling backdrop'
      ).toBe(true);
      expect(
        host.hasPopupMutation([makeMutationRecord({ type: 'childList', removedNodes: [ancestorBackdrop] })]),
        'direct removal of ancestor backdrop'
      ).toBe(true);
      expect(
        host.hasPopupMutation([makeMutationRecord({ type: 'childList', removedNodes: [wrappedContainer] })]),
        'removal of container holding [data-apogee-dialog-backdrop]'
      ).toBe(true);

      // 2. Attribute mutations on [data-apogee-dialog-backdrop]: data-ending-style, data-instant, data-closed
      for (const attr of ['data-ending-style', 'data-instant', 'data-closed'] as const) {
        expect(
          host.hasPopupMutation([
            makeMutationRecord({ type: 'attributes', target: siblingBackdrop, attributeName: attr }),
          ]),
          `sibling backdrop attribute ${attr}`
        ).toBe(true);
        expect(
          host.hasPopupMutation([
            makeMutationRecord({ type: 'attributes', target: ancestorBackdrop, attributeName: attr }),
          ]),
          `ancestor backdrop attribute ${attr}`
        ).toBe(true);
      }

      // 3. Negative controls
      expect(
        host.hasPopupMutation([makeMutationRecord({ type: 'childList', removedNodes: [unrelatedDiv] })]),
        'removal of unrelated div'
      ).toBe(false);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: siblingBackdrop, attributeName: 'data-unrelated' }),
        ]),
        'unrelated attribute on backdrop'
      ).toBe(false);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: ownedNode, attributeName: 'data-ending-style' }),
        ]),
        'owned node attribute mutation must be ignored'
      ).toBe(false);
    });

    it('recognizes [data-testid="modal-backdrop"][role="presentation"][data-modal-shell] and empty fixed dimming [role="presentation"][data-modal-shell] siblings while rejecting non-presentation [data-modal-shell], dialog-bearing/wrapping [data-testid="modal-backdrop"], and owned backdrops', () => {
      const styleOverrides = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();

      const makeSettingsDialog = (rect: RectLike): HTMLElement => {
        const dialog = el('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'data-open': '',
          class: 'agy-dialog settings-modal-container rounded-2xl',
        });
        dialog.style.borderRadius = '24px';
        const body = el('div', { class: 'flex h-full w-full bg-background' });
        body.appendChild(el('div', { 'data-testid': 'settings-sidebar', class: 'w-60 bg-sidebar' }));
        dialog.appendChild(body);
        box(dialog, rect);
        return dialog;
      };

      const makeTransparentCenterWrapper = (child: HTMLElement): HTMLElement => {
        const wrapper = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
        wrapper.style.position = 'fixed';
        wrapper.style.inset = '0px';
        wrapper.style.backgroundColor = 'transparent';
        box(wrapper, { top: 0, left: 0, width: 1600, height: 960 });
        wrapper.appendChild(child);
        return wrapper;
      };

      // 1. Positive A: Full Base UI Settings portal with [data-testid="modal-backdrop"][role="presentation"][data-modal-shell][data-open][data-base-ui-inert]
      //    as sibling of intermediate centering wrapper around .agy-dialog.settings-modal-container
      const portalSettings = el('div', { 'data-base-ui-portal': '' });
      const settingsBackdrop = makeBackdrop({
        attrs: {
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
          'data-open': '',
          'data-base-ui-inert': '',
        },
        className: 'fixed inset-0',
      });
      styleOverrides.set(settingsBackdrop, {
        position: 'fixed',
        backgroundColor: 'oklab(0.14 -1.49e-8 0.002 / 0.3)',
        opacity: '1',
      });
      const settingsDialog = makeSettingsDialog({ top: 80, left: 260, width: 1024, height: 740 });
      portalSettings.append(settingsBackdrop, makeTransparentCenterWrapper(settingsDialog));

      // 2. Positive A2: Same presentation modal-backdrop separated by focus guard and starting at enter opacity: 0
      const portalSettingsGuard = el('div', { 'data-base-ui-portal': '' });
      const settingsBackdropZero = makeBackdrop({
        attrs: {
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
          'data-open': '',
          'data-base-ui-inert': '',
        },
        className: 'fixed inset-0',
        backgroundColor: 'rgba(0, 0, 0, 0.3)',
        opacity: '0',
      });
      const guardSettings = el('span', { 'data-base-ui-focus-guard': '', tabindex: '0', 'aria-hidden': 'true' });
      const settingsDialogGuard = makeSettingsDialog({ top: 90, left: 280, width: 980, height: 700 });
      portalSettingsGuard.append(
        settingsBackdropZero,
        guardSettings,
        makeTransparentCenterWrapper(settingsDialogGuard)
      );

      // 3. Positive B: Empty fixed dimming sibling with [role="presentation"][data-modal-shell] WITHOUT data-testid="modal-backdrop" or data-backdrop
      const portalBarePres = el('div', { 'data-base-ui-portal': '' });
      const barePresBackdrop = makeBackdrop({
        attrs: { role: 'presentation', 'data-modal-shell': '', 'data-open': '' },
        className: 'fixed inset-0 bg-black/40',
        backgroundColor: 'rgba(0, 0, 0, 0.4)',
      });
      const dlgBarePres = makeDialog({ top: 140, left: 460, width: 520, height: 260 });
      portalBarePres.append(barePresBackdrop, makeTransparentCenterWrapper(dlgBarePres));

      // 4. Positive B2: Empty absolute dimming sibling with [role="presentation"][data-modal-shell] inside transparent modalWrapper
      const portalAbsPres = el('div', { 'data-base-ui-portal': '' });
      const transModalWrap = el('div', {
        class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
      });
      transModalWrap.style.position = 'fixed';
      transModalWrap.style.inset = '0px';
      transModalWrap.style.backgroundColor = 'transparent';
      box(transModalWrap, { top: 0, left: 0, width: 1600, height: 960 });
      const absPresBackdrop = makeBackdrop({
        attrs: { role: 'presentation', 'data-modal-shell': '' },
        position: 'absolute',
        className: 'absolute inset-0 bg-black/45',
        backgroundColor: 'rgba(0, 0, 0, 0.45)',
      });
      const dlgAbsPres = makeDialog({ top: 180, left: 480, width: 500, height: 240 });
      transModalWrap.append(absPresBackdrop, dlgAbsPres);
      portalAbsPres.appendChild(transModalWrap);

      // ---- Adversarial Rejections (ALL MUST return dialogBackdropElement = null) ----

      // R1: Non-presentation [data-modal-shell] sibling (no role="presentation", no explicit backdrop attr)
      const portalNonPresShell = el('div', { 'data-base-ui-portal': '' });
      const nonPresShell = makeBackdrop({
        attrs: { 'data-modal-shell': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgNonPresShell = makeDialog({ top: 220, left: 100, width: 420, height: 200 });
      portalNonPresShell.append(nonPresShell, dlgNonPresShell);

      // R2: Non-presentation role="region" + [data-modal-shell] sibling
      const portalRegionShell = el('div', { 'data-base-ui-portal': '' });
      const regionShell = makeBackdrop({
        attrs: { role: 'region', 'data-modal-shell': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgRegionShell = makeDialog({ top: 220, left: 560, width: 420, height: 200 });
      portalRegionShell.append(regionShell, dlgRegionShell);

      // R3: [data-testid="modal-backdrop"] carrying role="dialog"
      const portalBackdropRoleDialog = el('div', { 'data-base-ui-portal': '' });
      const bdRoleDialog = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'dialog' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgBdRoleDialog = makeDialog({ top: 440, left: 100, width: 420, height: 200 });
      portalBackdropRoleDialog.append(bdRoleDialog, dlgBdRoleDialog);

      // R4: [data-testid="modal-backdrop"] carrying role="alertdialog"
      const portalBackdropRoleAlert = el('div', { 'data-base-ui-portal': '' });
      const bdRoleAlert = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'alertdialog' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgBdRoleAlert = makeDialog({ top: 440, left: 560, width: 420, height: 200 });
      portalBackdropRoleAlert.append(bdRoleAlert, dlgBdRoleAlert);

      // R5a: [data-testid="modal-backdrop"] carrying .agy-dialog (without role="presentation")
      const portalBackdropAgyPlain = el('div', { 'data-base-ui-portal': '' });
      const bdAgyPlain = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop' },
        className: 'fixed inset-0 bg-black/50 agy-dialog',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgBdAgyPlain = makeDialog({ top: 440, left: 1020, width: 420, height: 200 });
      portalBackdropAgyPlain.append(bdAgyPlain, dlgBdAgyPlain);

      // R5b: [data-testid="modal-backdrop"] carrying .agy-dialog WITH role="presentation"
      const portalBackdropAgyDialog = el('div', { 'data-base-ui-portal': '' });
      const bdAgyDialog = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'presentation' },
        className: 'fixed inset-0 bg-black/50 agy-dialog',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgBdAgyDialog = makeDialog({ top: 460, left: 1040, width: 420, height: 200 });
      portalBackdropAgyDialog.append(bdAgyDialog, dlgBdAgyDialog);

      // R6: [data-testid="modal-backdrop"] wrapping/containing a [role="dialog"]
      const portalBackdropWrapsRoleDialog = el('div', { 'data-base-ui-portal': '' });
      const bdWrapsRoleDialog = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'presentation', 'data-modal-shell': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      bdWrapsRoleDialog.appendChild(el('div', { role: 'dialog' }));
      const dlgBdWrapsRoleDialog = makeDialog({ top: 660, left: 100, width: 420, height: 180 });
      portalBackdropWrapsRoleDialog.append(bdWrapsRoleDialog, dlgBdWrapsRoleDialog);

      // R7: [data-testid="modal-backdrop"] wrapping/containing a [role="alertdialog"]
      const portalBackdropWrapsAlert = el('div', { 'data-base-ui-portal': '' });
      const bdWrapsAlert = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'presentation' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      bdWrapsAlert.appendChild(el('div', { role: 'alertdialog' }));
      const dlgBdWrapsAlert = makeDialog({ top: 660, left: 560, width: 420, height: 180 });
      portalBackdropWrapsAlert.append(bdWrapsAlert, dlgBdWrapsAlert);

      // R8a: [data-testid="modal-backdrop"] wrapping/containing an .agy-dialog (without role="presentation")
      const portalBackdropWrapsAgyPlain = el('div', { 'data-base-ui-portal': '' });
      const bdWrapsAgyPlain = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      bdWrapsAgyPlain.appendChild(el('div', { class: 'agy-dialog' }));
      const dlgBdWrapsAgyPlain = makeDialog({ top: 660, left: 1020, width: 420, height: 180 });
      portalBackdropWrapsAgyPlain.append(bdWrapsAgyPlain, dlgBdWrapsAgyPlain);

      // R8b: [data-testid="modal-backdrop"][role="presentation"] wrapping/containing an .agy-dialog
      const portalBackdropWrapsAgy = el('div', { 'data-base-ui-portal': '' });
      const bdWrapsAgy = makeBackdrop({
        attrs: { 'data-testid': 'modal-backdrop', role: 'presentation' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      bdWrapsAgy.appendChild(el('div', { class: 'agy-dialog' }));
      const dlgBdWrapsAgy = makeDialog({ top: 680, left: 1040, width: 420, height: 180 });
      portalBackdropWrapsAgy.append(bdWrapsAgy, dlgBdWrapsAgy);

      // R9: [data-apogee-owned="1"][data-testid="modal-backdrop"] (plain AND with presentation+modal-shell)
      const portalOwnedModalBackdrop = el('div', { 'data-base-ui-portal': '' });
      const ownedModalBackdrop = makeBackdrop({
        attrs: {
          'data-apogee-owned': '1',
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
        },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      const dlgOwnedModalBackdrop = makeDialog({ top: 100, left: 1020, width: 420, height: 180 });
      portalOwnedModalBackdrop.append(ownedModalBackdrop, dlgOwnedModalBackdrop);

      // R10: [role="presentation"][data-modal-shell] WITHOUT explicit backdrop attr that is transparent or non-empty
      const portalPresTransparent = el('div', { 'data-base-ui-portal': '' });
      const presTransparent = makeBackdrop({
        attrs: { role: 'presentation', 'data-modal-shell': '' },
        className: 'fixed inset-0',
        backgroundColor: 'rgba(0, 0, 0, 0)',
      });
      const dlgPresTransparent = makeDialog({ top: 280, left: 1020, width: 420, height: 140 });
      portalPresTransparent.append(presTransparent, dlgPresTransparent);

      const portalPresNonEmpty = el('div', { 'data-base-ui-portal': '' });
      const presNonEmpty = makeBackdrop({
        attrs: { role: 'presentation', 'data-modal-shell': '' },
        className: 'fixed inset-0 bg-black/50',
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
      });
      presNonEmpty.appendChild(el('div', { class: 'nested-content' }, 'HUD'));
      const dlgPresNonEmpty = makeDialog({ top: 300, left: 1040, width: 420, height: 140 });
      portalPresNonEmpty.append(presNonEmpty, dlgPresNonEmpty);

      document.body.append(
        portalSettings,
        portalSettingsGuard,
        portalBarePres,
        portalAbsPres,
        portalNonPresShell,
        portalRegionShell,
        portalBackdropRoleDialog,
        portalBackdropRoleAlert,
        portalBackdropAgyPlain,
        portalBackdropAgyDialog,
        portalBackdropWrapsRoleDialog,
        portalBackdropWrapsAlert,
        portalBackdropWrapsAgyPlain,
        portalBackdropWrapsAgy,
        portalOwnedModalBackdrop,
        portalPresTransparent,
        portalPresNonEmpty
      );

      const restoreStyles = stubComputedStyles(styleOverrides);
      try {
        const targets = host.collectSoftGlassTargets('primary');

        // Positives
        const tSettings = findGlassTarget(targets, settingsDialog);
        expect(tSettings?.role).toBe('dialog');
        expect(tSettings?.dialogShellElement ?? null, 'sibling [data-modal-shell] is not enclosing dialogShellElement').toBeNull();
        expect(
          tSettings?.dialogBackdropElement,
          'Base UI Settings [data-testid="modal-backdrop"][role="presentation"][data-modal-shell][data-open][data-base-ui-inert]'
        ).toBe(settingsBackdrop);

        expect(
          findGlassTarget(targets, settingsDialogGuard)?.dialogBackdropElement,
          'presentation modal-backdrop past focus guard at enter opacity:0'
        ).toBe(settingsBackdropZero);

        expect(
          findGlassTarget(targets, dlgBarePres)?.dialogBackdropElement,
          'empty fixed dimming [role="presentation"][data-modal-shell] without data-testid/data-backdrop'
        ).toBe(barePresBackdrop);

        expect(
          findGlassTarget(targets, dlgAbsPres)?.dialogBackdropElement,
          'empty absolute dimming [role="presentation"][data-modal-shell] inside transparent modalWrapper'
        ).toBe(absPresBackdrop);

        // Adversarial rejections — collect all violations so every failing vector is reported together
        const rejections: Array<[string, HTMLElement]> = [
          ['non-presentation [data-modal-shell] sibling MUST be rejected', dlgNonPresShell],
          ['role="region" [data-modal-shell] sibling MUST be rejected', dlgRegionShell],
          ['[data-testid="modal-backdrop"][role="dialog"] MUST be rejected', dlgBdRoleDialog],
          ['[data-testid="modal-backdrop"][role="alertdialog"] MUST be rejected', dlgBdRoleAlert],
          ['[data-testid="modal-backdrop"].agy-dialog (no presentation) MUST be rejected', dlgBdAgyPlain],
          ['[data-testid="modal-backdrop"][role="presentation"].agy-dialog MUST be rejected', dlgBdAgyDialog],
          ['[data-testid="modal-backdrop"] wrapping [role="dialog"] MUST be rejected', dlgBdWrapsRoleDialog],
          ['[data-testid="modal-backdrop"] wrapping [role="alertdialog"] MUST be rejected', dlgBdWrapsAlert],
          ['[data-testid="modal-backdrop"] wrapping .agy-dialog (no presentation) MUST be rejected', dlgBdWrapsAgyPlain],
          ['[data-testid="modal-backdrop"][role="presentation"] wrapping .agy-dialog MUST be rejected', dlgBdWrapsAgy],
          ['[data-apogee-owned="1"][data-testid="modal-backdrop"] MUST be rejected', dlgOwnedModalBackdrop],
          [
            'transparent [role="presentation"][data-modal-shell] without explicit backdrop attr MUST be rejected',
            dlgPresTransparent,
          ],
          [
            'non-empty [role="presentation"][data-modal-shell] without explicit backdrop attr MUST be rejected',
            dlgPresNonEmpty,
          ],
        ];
        const leakedRejections: string[] = [];
        for (const [desc, dlg] of rejections) {
          const got = findGlassTarget(targets, dlg)?.dialogBackdropElement ?? null;
          if (got !== null) {
            leakedRejections.push(`${desc} (got <${got.tagName.toLowerCase()} class="${got.className}">)`);
          }
        }
        expect(leakedRejections).toEqual([]);
      } finally {
        restoreStyles();
      }
    });

    it('parses scientific-notation CSS Color 4 channels and alphas in parseCssColorAlpha() and collectSoftGlassTargets() while rejecting zero/sub-threshold alphas and malformed exponents', () => {
      // 1. Direct parseCssColorAlpha() positive scientific-notation boundary matrix
      const validCases: Array<[string, number]> = [
        ['oklab(0.14 -1.49e-8 0.002 / 0.3)', 0.3],
        ['oklch(0.2 1.2e-7 240 / 50%)', 0.5],
        ['color(srgb 0 1e-6 0 / 0.4)', 0.4],
        ['rgb(0 0 0 / 3e-1)', 0.3],
        ['oklab(0.14 -1.49E-8 0.002 / 0.35)', 0.35],
        ['rgb(0 0 0 / 5e+1%)', 0.5],
        ['oklab(0.14 +1.5e+0 -2.3E-5 / 2.5E-1)', 0.25],
        ['color(display-p3 1e-3 2e-3 3e-3 / 4E1%)', 0.4],
        ['oklab(0.14 -1.49e-8 0.002 / 2e-2)', 0.02],
        ['oklab(0.14 -1.49e-8 0.002 / 1e+2%)', 1],
        ['oklab(0.14 -1.49e-8 0.002)', 1],
        ['color(srgb 0 1e-6 0)', 1],
      ];
      for (const [color, expected] of validCases) {
        expect(parseCssColorAlpha(color), `parseCssColorAlpha("${color}")`).toBeCloseTo(expected, 5);
      }

      // 2. Direct parseCssColorAlpha() zero / sub-threshold / malformed scientific-notation rejections
      const zeroOrMalformed: Array<[string, number]> = [
        ['oklab(0.14 -1.49e-8 0.002 / 0)', 0],
        ['oklab(0.14 -1.49e-8 0.002 / 0e0)', 0],
        ['oklab(0.14 -1.49e-8 0.002 / 0E-4)', 0],
        ['oklab(0.14 -1.49e-8 0.002 / 0e+2%)', 0],
        ['oklab(0.14 -1.49e-8 0.002 / -1e-1)', 0],
        ['rgb(0 0 0 / 0e0)', 0],
        ['oklab(0.14 -1.49e-8 0.002 / 1e-5)', 1e-5],
        ['oklab(0.14 1e / 0.5)', 0],
        ['oklab(0.14 1e+ / 0.5)', 0],
        ['oklab(0.14 1e- / 0.5)', 0],
        ['oklab(0.14 1E / 0.5)', 0],
        ['oklab(0.14 0 0 / 1e)', 0],
        ['oklab(0.14 0 0 / 1e+)', 0],
        ['oklab(0.14 0 0 / 1e-)', 0],
        ['oklab(0.14 0 0 / e5)', 0],
        ['color(srgb 0 1e+ 0 / 0.4)', 0],
        ['rgb(0 0 0 / 1e2e3)', 0],
      ];
      for (const [color, expected] of zeroOrMalformed) {
        expect(parseCssColorAlpha(color), `parseCssColorAlpha("${color}")`).toBeCloseTo(expected, 7);
      }

      // 3. End-to-end collectSoftGlassTargets('primary') across BOTH bare fixed sibling scrims and full-viewport ancestors
      const styleOverrides = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const acceptedFills = [
        'oklab(0.14 -1.49e-8 0.002 / 0.3)',
        'oklch(0.2 1.2e-7 240 / 50%)',
        'color(srgb 0 1e-6 0 / 0.4)',
        'rgb(0 0 0 / 3e-1)',
        'oklab(0.14 -1.49E-8 0.002 / 0.35)',
        'oklab(0.14 -1.49e-8 0.002 / 2e-2)',
      ];
      const rejectedFills = [
        'oklab(0.14 -1.49e-8 0.002 / 0)',
        'oklab(0.14 -1.49e-8 0.002 / 0e0)',
        'oklab(0.14 -1.49e-8 0.002 / 1e-5)',
        'oklab(0.14 -1.49e-8 0.002 / 1e-2)',
        'oklab(0.14 1e / 0.5)',
        'oklab(0.14 1e+ / 0.5)',
        'oklab(0.14 0 0 / 1e)',
        'color(srgb 0 1e+ 0 / 0.4)',
      ];

      const checks: Array<{ label: string; dlg: HTMLElement; expected: HTMLElement | null }> = [];
      let idx = 0;

      for (const [isAccepted, fills] of [
        [true, acceptedFills],
        [false, rejectedFills],
      ] as const) {
        for (const fill of fills) {
          // Bare fixed empty sibling scrim (no explicit backdrop attr — fill alpha decides!)
          const pSib = el('div', { 'data-base-ui-portal': '' });
          const scrim = makeBackdrop({ position: 'fixed', className: 'fixed inset-0' });
          styleOverrides.set(scrim, { position: 'fixed', backgroundColor: fill, backgroundImage: 'none', backdropFilter: 'none' });
          const dlgSib = makeDialog({ top: 40 + idx * 8, left: 100, width: 400, height: 180 });
          pSib.append(scrim, dlgSib);
          document.body.appendChild(pSib);
          checks.push({ label: `sibling ${fill}`, dlg: dlgSib, expected: isAccepted ? scrim : null });

          // Full-viewport fixed ancestor
          const pAnc = el('div', { 'data-base-ui-portal': '' });
          const anc = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
          anc.style.position = 'fixed';
          anc.style.inset = '0px';
          box(anc, { top: 0, left: 0, width: 1600, height: 960 });
          styleOverrides.set(anc, { position: 'fixed', backgroundColor: fill, backgroundImage: 'none', backdropFilter: 'none' });
          const dlgAnc = makeDialog({ top: 40 + idx * 8, left: 600, width: 400, height: 180 });
          anc.appendChild(dlgAnc);
          pAnc.appendChild(anc);
          document.body.appendChild(pAnc);
          checks.push({ label: `ancestor ${fill}`, dlg: dlgAnc, expected: isAccepted ? anc : null });

          idx += 1;
        }
      }

      const restoreStyles = stubComputedStyles(styleOverrides);
      try {
        const targets = host.collectSoftGlassTargets('primary');
        for (const check of checks) {
          expect(
            findGlassTarget(targets, check.dlg)?.dialogBackdropElement ?? null,
            check.label
          ).toBe(check.expected);
        }
      } finally {
        restoreStyles();
      }
    });

    it('getObservedHostAttributes().dialogCloneStrip includes data-base-ui-backdrop, data-radix-dialog-overlay, and data-base-ui-inert', () => {
      const attrs = host.getObservedHostAttributes();
      expect(attrs.dialogCloneStrip).toBeDefined();
      expect(attrs.dialogCloneStrip).toContain('data-base-ui-backdrop');
      expect(attrs.dialogCloneStrip).toContain('data-radix-dialog-overlay');
      expect(attrs.dialogCloneStrip).toContain('data-base-ui-inert');
    });

    it('fails safely without throwing when a sibling backdrop candidate has a poisoned getBoundingClientRect()', () => {
      const portal = el('div', { 'data-base-ui-portal': '' });
      const poisonedSibling = el('div', { class: 'fixed inset-0 bg-black/50' });
      poisonedSibling.style.position = 'fixed';
      poisonedSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      Object.defineProperty(poisonedSibling, 'getBoundingClientRect', {
        configurable: true,
        value: () => {
          throw new Error('poisoned rect');
        },
      });
      const dlg = makeDialog();
      portal.append(poisonedSibling, dlg);
      document.body.appendChild(portal);

      expect(() => host.collectSoftGlassTargets('primary')).not.toThrow();
      const hit = findGlassTarget(host.collectSoftGlassTargets('primary'), dlg);
      expect(hit).toBeDefined();
      expect(hit?.dialogBackdropElement ?? null).toBeNull();
    });
  });
});
