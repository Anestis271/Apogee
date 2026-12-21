import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter, type SoftGlassTargetDescriptor } from '../host-adapter';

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

describe('HostAdapter Soft Glass Plane-2 panel families (adversarial black-box)', () => {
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

  describe('1. Discovery, native radius inheritance & deduplication across all 5 panel families', () => {
    it('discovers collapsed and expanded [data-testid="changed-files-card"] inheriting header corner radius', () => {
      const conv = document.createElement('div');
      conv.setAttribute('data-testid', 'conversation-view');

      // Collapsed card: outer wrapper has 0px, inner header has 12px
      const collapsedCard = document.createElement('div');
      collapsedCard.setAttribute('data-testid', 'changed-files-card');
      collapsedCard.style.borderRadius = '0px';
      mockRect(collapsedCard, { top: 120, left: 360, width: 640, height: 44 });

      const collapsedHeader = document.createElement('button');
      collapsedHeader.setAttribute('data-testid', 'changed-files-card-header');
      collapsedHeader.style.borderRadius = '12px';
      collapsedHeader.textContent = '3 files changed';
      mockRect(collapsedHeader, { top: 120, left: 360, width: 640, height: 44 });
      collapsedCard.appendChild(collapsedHeader);

      // Collapsed card with non-default 16px header radius (verifies real sampling, not hardcoded 12)
      const customCollapsedCard = document.createElement('div');
      customCollapsedCard.setAttribute('data-testid', 'changed-files-card');
      customCollapsedCard.style.borderRadius = '0px';
      mockRect(customCollapsedCard, { top: 180, left: 360, width: 640, height: 44 });

      const customHeader = document.createElement('button');
      customHeader.setAttribute('data-testid', 'changed-files-card-header');
      customHeader.style.borderRadius = '16px';
      customHeader.textContent = '1 file changed';
      mockRect(customHeader, { top: 180, left: 360, width: 640, height: 44 });
      customCollapsedCard.appendChild(customHeader);

      // Expanded card: outer has 0px, header has top-only 14px 14px 0px 0px, file list below
      const expandedCard = document.createElement('div');
      expandedCard.setAttribute('data-testid', 'changed-files-card');
      expandedCard.style.borderRadius = '0px';
      mockRect(expandedCard, { top: 240, left: 360, width: 640, height: 220 });

      const expandedHeader = document.createElement('button');
      expandedHeader.setAttribute('data-testid', 'changed-files-card-header');
      expandedHeader.style.borderTopLeftRadius = '14px';
      expandedHeader.style.borderTopRightRadius = '14px';
      expandedHeader.style.borderBottomRightRadius = '0px';
      expandedHeader.style.borderBottomLeftRadius = '0px';
      expandedHeader.textContent = '5 files changed';
      mockRect(expandedHeader, { top: 240, left: 360, width: 640, height: 44 });

      const fileListWrap = document.createElement('div');
      const fileListInner = document.createElement('div');
      fileListInner.textContent = 'src/index.ts +12 -4';
      fileListWrap.appendChild(fileListInner);
      expandedCard.append(expandedHeader, fileListWrap);

      conv.append(collapsedCard, customCollapsedCard, expandedCard);
      document.body.appendChild(conv);

      const targets = host.collectSoftGlassTargets('primary');

      const tCollapsed = findTarget(targets, collapsedCard);
      expect(tCollapsed).toBeDefined();
      expect(tCollapsed!.role).toBe('changed-files-card');
      expect(tCollapsed!.mountMode).toBe('leaf-plate');
      expect(tCollapsed!.radiusPx).toBe(12);

      const tCustom = findTarget(targets, customCollapsedCard);
      expect(tCustom).toBeDefined();
      expect(tCustom!.role).toBe('changed-files-card');
      expect(tCustom!.mountMode).toBe('leaf-plate');
      expect(tCustom!.radiusPx).toBe(16);

      const tExpanded = findTarget(targets, expandedCard);
      expect(tExpanded).toBeDefined();
      expect(tExpanded!.role).toBe('changed-files-card');
      expect(tExpanded!.mountMode).toBe('leaf-plate');
      expect(tExpanded!.radiusPx).toBe(14);
    });

    it('discovers .agy-takeover-frame > .agy-takeover-card (inheriting inner card radius & innerClearElement) and [data-testid="archived-chat-banner"] without marking Restore button', () => {
      // Takeover frame + scrollable inner takeover card
      const frame = document.createElement('div');
      frame.className = 'agy-takeover-frame';
      frame.style.borderRadius = '0px';
      mockRect(frame, { top: 720, left: 380, width: 760, height: 112 });

      const innerCard = document.createElement('div');
      innerCard.className = 'agy-takeover-card';
      innerCard.style.borderRadius = '18px';
      innerCard.style.overflowY = 'auto';
      mockRect(innerCard, { top: 720, left: 380, width: 760, height: 112 });

      const resumeBtn = document.createElement('button');
      resumeBtn.type = 'button';
      resumeBtn.textContent = 'Resume';
      innerCard.appendChild(resumeBtn);
      frame.appendChild(innerCard);

      // Standalone archived chat banner with Restore button
      const archived = document.createElement('div');
      archived.setAttribute('data-testid', 'archived-chat-banner');
      archived.style.borderRadius = '14px';
      mockRect(archived, { top: 840, left: 380, width: 760, height: 48 });

      const label = document.createElement('span');
      label.textContent = 'This conversation is archived';
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.style.borderRadius = '8px';
      restoreBtn.textContent = 'Restore';
      archived.append(label, restoreBtn);

      document.body.append(frame, archived);

      const targets = host.collectSoftGlassTargets('primary');

      const tFrame = findTarget(targets, frame);
      expect(tFrame).toBeDefined();
      expect(tFrame!.role).toBe('takeover-card');
      expect(tFrame!.mountMode).toBe('leaf-plate');
      expect(tFrame!.radiusPx).toBe(18);
      expect(tFrame!.innerClearElement).toBe(innerCard);
      // Inner card itself must NOT be emitted as a duplicate separate target
      expect(findTarget(targets, innerCard)).toBeUndefined();

      const tArchived = findTarget(targets, archived);
      expect(tArchived).toBeDefined();
      expect(tArchived!.role).toBe('takeover-card');
      expect(tArchived!.mountMode).toBe('leaf-plate');
      expect(tArchived!.radiusPx).toBe(14);
      // Restore button or text child must NEVER be selected as innerClearElement
      expect(tArchived!.innerClearElement ?? null).toBeNull();
    });

    it('deduplicates takeover frame + archived-chat-banner combinations', () => {
      // Combined classes/attrs on a single element
      const combined = document.createElement('div');
      combined.className = 'agy-takeover-frame';
      combined.setAttribute('data-testid', 'archived-chat-banner');
      combined.style.borderRadius = '16px';
      mockRect(combined, { top: 680, left: 380, width: 700, height: 56 });

      // Nested archived-chat-banner acting as inner .agy-takeover-card inside .agy-takeover-frame
      const outerFrame = document.createElement('div');
      outerFrame.className = 'agy-takeover-frame';
      mockRect(outerFrame, { top: 750, left: 380, width: 700, height: 64 });

      const innerBanner = document.createElement('div');
      innerBanner.className = 'agy-takeover-card';
      innerBanner.setAttribute('data-testid', 'archived-chat-banner');
      innerBanner.style.borderRadius = '20px';
      mockRect(innerBanner, { top: 750, left: 380, width: 700, height: 64 });
      outerFrame.appendChild(innerBanner);

      document.body.append(combined, outerFrame);

      const targets = host.collectSoftGlassTargets('primary');
      expect(targets.filter((t) => t.element === combined)).toHaveLength(1);
      expect(targets.filter((t) => t.element === outerFrame)).toHaveLength(1);
      expect(findTarget(targets, innerBanner)).toBeUndefined();
      expect(findTarget(targets, outerFrame)?.innerClearElement).toBe(innerBanner);
      expect(findTarget(targets, outerFrame)?.radiusPx).toBe(20);
    });

    it('discovers floating .agy-dialog variants ([role="dialog"], [role="alertdialog"], [data-modal-shell]), inherits standard vs NUX radii, and deduplicates multi-attribute matches', () => {
      const stdDialog = document.createElement('div');
      stdDialog.setAttribute('role', 'dialog');
      stdDialog.className = 'agy-dialog';
      stdDialog.style.borderRadius = '12px';
      mockRect(stdDialog, { top: 200, left: 420, width: 480, height: 240 });

      const nuxDialog = document.createElement('div');
      nuxDialog.setAttribute('role', 'dialog');
      nuxDialog.setAttribute('data-modal-shell', '');
      nuxDialog.className = 'agy-dialog';
      nuxDialog.style.borderRadius = '24px';
      mockRect(nuxDialog, { top: 220, left: 440, width: 520, height: 320 });

      const alertDialog = document.createElement('div');
      alertDialog.setAttribute('role', 'alertdialog');
      alertDialog.className = 'agy-dialog';
      alertDialog.style.borderRadius = '16px';
      mockRect(alertDialog, { top: 260, left: 460, width: 420, height: 180 });

      const shellOnlyDialog = document.createElement('div');
      shellOnlyDialog.setAttribute('data-modal-shell', '');
      shellOnlyDialog.className = 'agy-dialog';
      shellOnlyDialog.style.borderRadius = '20px';
      mockRect(shellOnlyDialog, { top: 300, left: 480, width: 400, height: 200 });

      document.body.append(stdDialog, nuxDialog, alertDialog, shellOnlyDialog);

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, stdDialog)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      // Deduplicated despite matching both [role="dialog"].agy-dialog and [data-modal-shell].agy-dialog
      expect(targets.filter((t) => t.element === nuxDialog)).toHaveLength(1);
      expect(findTarget(targets, nuxDialog)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 24,
      });
      expect(findTarget(targets, alertDialog)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
      expect(findTarget(targets, shellOnlyDialog)).toMatchObject({
        role: 'dialog',
        mountMode: 'leaf-plate',
        radiusPx: 20,
      });
    });

    it('discovers [data-testid="artifact-card"] and [data-testid="bubble-artifact-card"] with distinct standard vs NUX radii', () => {
      const stdArtifact = document.createElement('div');
      stdArtifact.setAttribute('data-testid', 'artifact-card');
      stdArtifact.style.borderRadius = '12px';
      mockRect(stdArtifact, { top: 100, left: 380, width: 620, height: 160 });

      const nuxArtifact = document.createElement('div');
      nuxArtifact.setAttribute('data-testid', 'artifact-card');
      nuxArtifact.style.borderRadius = '20px';
      mockRect(nuxArtifact, { top: 280, left: 380, width: 620, height: 180 });

      const bubbleArtifact = document.createElement('div');
      bubbleArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      bubbleArtifact.style.borderRadius = '16px';
      mockRect(bubbleArtifact, { top: 480, left: 380, width: 620, height: 120 });

      document.body.append(stdArtifact, nuxArtifact, bubbleArtifact);

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, stdArtifact)).toMatchObject({
        role: 'artifact-card',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, nuxArtifact)).toMatchObject({
        role: 'artifact-card',
        mountMode: 'leaf-plate',
        radiusPx: 20,
      });
      expect(findTarget(targets, bubbleArtifact)).toMatchObject({
        role: 'artifact-card',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
    });

    it('discovers Proceeded / Auto-Proceeded / Rewind .agy-user-bubble pills and deduplicates [data-testid="user-message-bubble"].agy-user-bubble', () => {
      const proceededFrame = document.createElement('div');
      proceededFrame.className = 'agy-user-bubble-frame';
      const proceededBubble = document.createElement('div');
      proceededBubble.className = 'agy-user-bubble';
      proceededBubble.style.borderRadius = '18px';
      proceededBubble.textContent = '已继续处理';
      mockRect(proceededBubble, { top: 140, left: 920, width: 120, height: 36 });
      proceededFrame.appendChild(proceededBubble);

      const rewindFrame = document.createElement('div');
      rewindFrame.className = 'agy-user-bubble-frame';
      const rewindBubble = document.createElement('div');
      rewindBubble.className = 'agy-user-bubble';
      rewindBubble.style.borderRadius = '16px';
      const rewindSpan = document.createElement('span');
      rewindSpan.textContent = 'Rewind';
      rewindBubble.appendChild(rewindSpan);
      mockRect(rewindBubble, { top: 190, left: 920, width: 100, height: 34 });
      rewindFrame.appendChild(rewindBubble);

      // Dual-matched user bubble: both data-testid="user-message-bubble" AND .agy-user-bubble
      const dualFrame = document.createElement('div');
      dualFrame.className = 'agy-user-bubble-frame';
      const dualBubble = document.createElement('div');
      dualBubble.setAttribute('data-testid', 'user-message-bubble');
      dualBubble.className = 'agy-user-bubble';
      dualBubble.style.borderRadius = '20px';
      dualBubble.textContent = 'Regular user prompt';
      mockRect(dualBubble, { top: 240, left: 520, width: 500, height: 56 });
      dualFrame.appendChild(dualBubble);

      document.body.append(proceededFrame, rewindFrame, dualFrame);

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, proceededBubble)).toMatchObject({
        role: 'user-bubble',
        mountMode: 'leaf-plate',
        radiusPx: 18,
      });
      expect(findTarget(targets, rewindBubble)).toMatchObject({
        role: 'user-bubble',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
      expect(targets.filter((t) => t.element === dualBubble)).toHaveLength(1);
      expect(findTarget(targets, dualBubble)).toMatchObject({
        role: 'user-bubble',
        mountMode: 'leaf-plate',
        radiusPx: 20,
      });
    });
  });

  describe('2. Edge-case exclusions, empty-bubble guard, dialog visibility & modal occluders', () => {
    it('skips empty .agy-user-bubble placeholders (no children, comment-only, empty text, or owned-plate-only) to preserve CSS :empty hiding', () => {
      const frame = document.createElement('div');
      frame.className = 'agy-user-bubble-frame';

      // Strictly empty
      const emptyBubble = document.createElement('div');
      emptyBubble.className = 'agy-user-bubble';
      emptyBubble.style.borderRadius = '18px';
      mockRect(emptyBubble, { top: 100, left: 600, width: 200, height: 36 });

      // Comment-only (still matches CSS :empty!)
      const commentOnlyBubble = document.createElement('div');
      commentOnlyBubble.className = 'agy-user-bubble';
      commentOnlyBubble.appendChild(document.createComment('media-only placeholder'));
      mockRect(commentOnlyBubble, { top: 150, left: 600, width: 200, height: 36 });

      // Empty text node (still matches CSS :empty!)
      const emptyTextBubble = document.createElement('div');
      emptyTextBubble.className = 'agy-user-bubble';
      emptyTextBubble.appendChild(document.createTextNode(''));
      mockRect(emptyTextBubble, { top: 200, left: 600, width: 200, height: 36 });

      // Only an Apogee-owned leaf plate left behind after React cleared content
      const ownedOnlyBubble = document.createElement('div');
      ownedOnlyBubble.className = 'agy-user-bubble';
      const stalePlate = document.createElement('div');
      stalePlate.setAttribute('data-apogee-owned', '1');
      stalePlate.setAttribute('data-apogee-glass-plate', '1');
      ownedOnlyBubble.appendChild(stalePlate);
      mockRect(ownedOnlyBubble, { top: 250, left: 600, width: 200, height: 36 });

      // Positive control: non-empty pill in the same frame
      const validBubble = document.createElement('div');
      validBubble.className = 'agy-user-bubble';
      validBubble.style.borderRadius = '18px';
      validBubble.textContent = 'Auto-Proceeded';
      mockRect(validBubble, { top: 300, left: 600, width: 160, height: 36 });

      frame.append(emptyBubble, commentOnlyBubble, emptyTextBubble, ownedOnlyBubble, validBubble);
      document.body.appendChild(frame);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, emptyBubble)).toBeUndefined();
      expect(findTarget(targets, commentOnlyBubble)).toBeUndefined();
      expect(findTarget(targets, emptyTextBubble)).toBeUndefined();
      expect(findTarget(targets, ownedOnlyBubble)).toBeUndefined();
      expect(findTarget(targets, validBubble)).toMatchObject({
        role: 'user-bubble',
        mountMode: 'leaf-plate',
      });
    });

    it('excludes .settings-modal-container and rounded-none .agy-dialog from Soft Glass while keeping them and plain [role="dialog"] in collectNonGlassModalOccluders(), and excludes open glass .agy-dialog on Frame 0', () => {
      // 1. Settings modal (.settings-modal-container)
      const settingsDialog = document.createElement('div');
      settingsDialog.setAttribute('role', 'dialog');
      settingsDialog.className = 'agy-dialog settings-modal-container';
      settingsDialog.style.borderRadius = '12px';
      mockRect(settingsDialog, { top: 40, left: 80, width: 1280, height: 820 });

      // 2. Fullscreen / sharp-cornered rounded-none dialog
      const roundedNoneDialog = document.createElement('div');
      roundedNoneDialog.setAttribute('role', 'dialog');
      roundedNoneDialog.className = 'agy-dialog rounded-none';
      mockRect(roundedNoneDialog, { top: 0, left: 0, width: 1440, height: 900 });

      // 3. rounded-none alertdialog
      const roundedNoneAlert = document.createElement('div');
      roundedNoneAlert.setAttribute('role', 'alertdialog');
      roundedNoneAlert.className = 'agy-dialog sm:rounded-none';
      mockRect(roundedNoneAlert, { top: 100, left: 100, width: 500, height: 300 });

      // 4. Plain non-glass [role="dialog"] without .agy-dialog
      const plainDialog = document.createElement('div');
      plainDialog.setAttribute('role', 'dialog');
      plainDialog.className = 'custom-modal';
      mockRect(plainDialog, { top: 150, left: 250, width: 420, height: 260 });

      // 5. Open glass [role="dialog"].agy-dialog on Frame 0 (zero data-apogee-* attributes yet)
      const glassDialog = document.createElement('div');
      glassDialog.setAttribute('role', 'dialog');
      glassDialog.className = 'agy-dialog';
      glassDialog.style.borderRadius = '16px';
      mockRect(glassDialog, { top: 220, left: 480, width: 460, height: 220 });

      // 6. Open glass [role="alertdialog"].agy-dialog on Frame 0
      const glassAlert = document.createElement('div');
      glassAlert.setAttribute('role', 'alertdialog');
      glassAlert.className = 'agy-dialog';
      glassAlert.style.borderRadius = '14px';
      mockRect(glassAlert, { top: 260, left: 500, width: 400, height: 180 });

      document.body.append(
        settingsDialog,
        roundedNoneDialog,
        roundedNoneAlert,
        plainDialog,
        glassDialog,
        glassAlert
      );

      const glassTargets = host.collectSoftGlassTargets('primary');
      expect(findTarget(glassTargets, settingsDialog)).toBeUndefined();
      expect(findTarget(glassTargets, roundedNoneDialog)).toBeUndefined();
      expect(findTarget(glassTargets, roundedNoneAlert)).toBeUndefined();
      expect(findTarget(glassTargets, plainDialog)).toBeUndefined();
      expect(findTarget(glassTargets, glassDialog)?.role).toBe('dialog');
      expect(findTarget(glassTargets, glassAlert)?.role).toBe('dialog');

      const occluders = host.collectNonGlassModalOccluders();
      expect(occluders).toEqual(
        expect.arrayContaining([
          { top: 40, left: 80, width: 1280, height: 820 },
          { top: 0, left: 0, width: 1440, height: 900 },
          { top: 100, left: 100, width: 500, height: 300 },
          { top: 150, left: 250, width: 420, height: 260 },
        ])
      );
      // Open glass dialogs MUST be excluded from occluders even on Frame 0 before attachment
      expect(occluders).not.toContainEqual({ top: 220, left: 480, width: 460, height: 220 });
      expect(occluders).not.toContainEqual({ top: 260, left: 500, width: 400, height: 180 });
      expect(occluders).toHaveLength(4);
    });

    it('rejects closed/hidden dialogs (hidden, data-closed, data-state="closed", display:none) while accepting Frame-0 .animate-modalFadeIn (opacity: 0) open modals', () => {
      // Closed via hidden
      const hiddenDialog = document.createElement('div');
      hiddenDialog.setAttribute('role', 'dialog');
      hiddenDialog.className = 'agy-dialog';
      hiddenDialog.hidden = true;
      hiddenDialog.style.borderRadius = '14px';
      mockRect(hiddenDialog, { top: 200, left: 400, width: 440, height: 200 });

      // Closed via Base UI data-closed
      const dataClosedDialog = document.createElement('div');
      dataClosedDialog.setAttribute('role', 'dialog');
      dataClosedDialog.setAttribute('data-closed', '');
      dataClosedDialog.className = 'agy-dialog';
      dataClosedDialog.style.borderRadius = '14px';
      mockRect(dataClosedDialog, { top: 200, left: 400, width: 440, height: 200 });

      // Closed via data-state="closed"
      const stateClosedDialog = document.createElement('div');
      stateClosedDialog.setAttribute('role', 'dialog');
      stateClosedDialog.setAttribute('data-state', 'closed');
      stateClosedDialog.className = 'agy-dialog';
      stateClosedDialog.style.borderRadius = '14px';
      mockRect(stateClosedDialog, { top: 200, left: 400, width: 440, height: 200 });

      // Closed via display: none
      const displayNoneDialog = document.createElement('div');
      displayNoneDialog.setAttribute('role', 'dialog');
      displayNoneDialog.className = 'agy-dialog';
      displayNoneDialog.style.display = 'none';
      displayNoneDialog.style.borderRadius = '14px';
      mockRect(displayNoneDialog, { top: 200, left: 400, width: 440, height: 200 });

      // Closed dialog inside .animate-modalFadeIn MUST STILL be rejected
      const closedFadeWrapper = document.createElement('div');
      closedFadeWrapper.className = 'fixed inset-0 animate-modalFadeIn';
      closedFadeWrapper.style.opacity = '0';
      const closedInsideFade = document.createElement('div');
      closedInsideFade.setAttribute('role', 'dialog');
      closedInsideFade.setAttribute('data-closed', '');
      closedInsideFade.className = 'agy-dialog animate-modalScaleIn';
      closedInsideFade.style.opacity = '0';
      closedInsideFade.style.borderRadius = '16px';
      mockRect(closedInsideFade, { top: 200, left: 400, width: 440, height: 200 });
      closedFadeWrapper.appendChild(closedInsideFade);

      // Frame-0 OPEN dialog wrapped in .animate-modalFadeIn (opacity: 0) MUST be accepted!
      const openFadeWrapper = document.createElement('div');
      openFadeWrapper.className = 'fixed inset-0 flex items-center justify-center animate-modalFadeIn';
      openFadeWrapper.style.opacity = '0';
      mockRect(openFadeWrapper, { top: 0, left: 0, width: 1440, height: 900 });

      const frame0Dialog = document.createElement('div');
      frame0Dialog.setAttribute('role', 'dialog');
      frame0Dialog.className = 'agy-dialog animate-modalScaleIn';
      frame0Dialog.style.opacity = '0';
      frame0Dialog.style.borderRadius = '16px';
      mockRect(frame0Dialog, { top: 240, left: 460, width: 520, height: 240 });
      openFadeWrapper.appendChild(frame0Dialog);

      document.body.append(
        hiddenDialog,
        dataClosedDialog,
        stateClosedDialog,
        displayNoneDialog,
        closedFadeWrapper,
        openFadeWrapper
      );

      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, hiddenDialog)).toBeUndefined();
      expect(findTarget(targets, dataClosedDialog)).toBeUndefined();
      expect(findTarget(targets, stateClosedDialog)).toBeUndefined();
      expect(findTarget(targets, displayNoneDialog)).toBeUndefined();
      expect(findTarget(targets, closedInsideFade)).toBeUndefined();

      const tOpen = findTarget(targets, frame0Dialog);
      expect(tOpen).toBeDefined();
      expect(tOpen!.role).toBe('dialog');
      expect(tOpen!.mountMode).toBe('leaf-plate');
      expect(tOpen!.radiusPx).toBe(16);
      expect(tOpen!.modalWrapper).toBe(openFadeWrapper);
    });

    it('skips all 5 panel families when inside [data-browser-hole="true"] or [data-apogee-owned="1"]', () => {
      function makeAllFiveFamilies(container: HTMLElement) {
        const cf = document.createElement('div');
        cf.setAttribute('data-testid', 'changed-files-card');
        const cfHeader = document.createElement('div');
        cfHeader.setAttribute('data-testid', 'changed-files-card-header');
        cfHeader.style.borderRadius = '12px';
        cf.appendChild(cfHeader);
        mockRect(cf, { top: 100, left: 100, width: 400, height: 48 });

        const tf = document.createElement('div');
        tf.className = 'agy-takeover-frame';
        const tc = document.createElement('div');
        tc.className = 'agy-takeover-card';
        tc.style.borderRadius = '16px';
        tf.appendChild(tc);
        mockRect(tf, { top: 160, left: 100, width: 400, height: 80 });

        const ab = document.createElement('div');
        ab.setAttribute('data-testid', 'archived-chat-banner');
        ab.style.borderRadius = '12px';
        mockRect(ab, { top: 250, left: 100, width: 400, height: 48 });

        const dlg = document.createElement('div');
        dlg.setAttribute('role', 'dialog');
        dlg.className = 'agy-dialog';
        dlg.style.borderRadius = '16px';
        mockRect(dlg, { top: 310, left: 100, width: 400, height: 180 });

        const art = document.createElement('div');
        art.setAttribute('data-testid', 'artifact-card');
        art.style.borderRadius = '12px';
        mockRect(art, { top: 500, left: 100, width: 400, height: 100 });

        const bart = document.createElement('div');
        bart.setAttribute('data-testid', 'bubble-artifact-card');
        bart.style.borderRadius = '14px';
        mockRect(bart, { top: 610, left: 100, width: 400, height: 80 });

        const ubf = document.createElement('div');
        ubf.className = 'agy-user-bubble-frame';
        const ub = document.createElement('div');
        ub.className = 'agy-user-bubble';
        ub.style.borderRadius = '18px';
        ub.textContent = 'Proceeded';
        ubf.appendChild(ub);
        mockRect(ub, { top: 700, left: 100, width: 120, height: 36 });

        container.append(cf, tf, ab, dlg, art, bart, ubf);
        return [cf, tf, ab, dlg, art, bart, ub];
      }

      const browserHole = document.createElement('div');
      browserHole.setAttribute('data-browser-hole', 'true');
      const holeEls = makeAllFiveFamilies(browserHole);

      const apogeeOwned = document.createElement('div');
      apogeeOwned.setAttribute('data-apogee-owned', '1');
      const ownedEls = makeAllFiveFamilies(apogeeOwned);

      document.body.append(browserHole, apogeeOwned);

      const targets = host.collectSoftGlassTargets('primary');
      const leakedInHole = holeEls
        .map((el) => findTarget(targets, el))
        .filter((t): t is SoftGlassTargetDescriptor => t !== undefined)
        .map((t) => `${t.role}:${t.element.className || t.element.getAttribute('data-testid')}`);
      const leakedInOwned = ownedEls
        .map((el) => findTarget(targets, el))
        .filter((t): t is SoftGlassTargetDescriptor => t !== undefined)
        .map((t) => `${t.role}:${t.element.className || t.element.getAttribute('data-testid')}`);

      expect(leakedInHole).toEqual([]);
      expect(leakedInOwned).toEqual([]);
      expect(targets).toHaveLength(0);
    });
  });

  describe('3. Protection of inner content across stage backdrop/transition/fast/scrim collectors', () => {
    it('never exposes any of the 5 panel families or their inner .bg-background/.bg-sidebar/scrim descendants to backdrop-clear, no-bg-transition, immediate-fast, or scrim collectors', () => {
      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      mockRect(convView, { top: 46, left: 316, width: 1124, height: 854 });

      // Positive controls OUTSIDE all 5 panels (proves collectors actively match unprotected nodes)
      const unprotectedBg = document.createElement('div');
      unprotectedBg.className = 'bg-background transition-colors';
      mockRect(unprotectedBg, { top: 60, left: 320, width: 900, height: 40 });

      const unprotectedScrim = document.createElement('div');
      unprotectedScrim.className = 'absolute inset-x-0 bottom-0 pointer-events-none';
      unprotectedScrim.style.position = 'absolute';
      unprotectedScrim.style.pointerEvents = 'none';
      unprotectedScrim.style.backgroundImage = 'linear-gradient(to top, rgb(18, 20, 26), transparent)';
      mockRect(unprotectedScrim, { top: 820, left: 320, width: 900, height: 80 });

      function populateAdversarialInners(panel: HTMLElement) {
        const innerBg = document.createElement('div');
        innerBg.className = 'bg-background transition-colors';
        mockRect(innerBg, { top: 120, left: 360, width: 300, height: 32 });

        const innerSidebarBg = document.createElement('div');
        innerSidebarBg.className = 'bg-sidebar transition-colors';
        mockRect(innerSidebarBg, { top: 152, left: 360, width: 300, height: 32 });

        const innerScrim = document.createElement('div');
        innerScrim.className = 'absolute inset-0 pointer-events-none';
        innerScrim.style.position = 'absolute';
        innerScrim.style.pointerEvents = 'none';
        innerScrim.style.backgroundImage = 'linear-gradient(to top, rgb(18, 20, 26), transparent)';
        mockRect(innerScrim, { top: 120, left: 360, width: 300, height: 64 });

        panel.append(innerBg, innerSidebarBg, innerScrim);
        return [innerBg, innerSidebarBg, innerScrim];
      }

      // 1. changed-files-card
      const cfCard = document.createElement('div');
      cfCard.setAttribute('data-testid', 'changed-files-card');
      cfCard.className = 'bg-background transition-colors';
      mockRect(cfCard, { top: 120, left: 360, width: 500, height: 80 });
      const cfInners = populateAdversarialInners(cfCard);

      // 2a. takeover-frame > takeover-card
      const takeoverFrame = document.createElement('div');
      takeoverFrame.className = 'agy-takeover-frame';
      const takeoverCard = document.createElement('div');
      takeoverCard.className = 'agy-takeover-card bg-background transition-colors';
      takeoverFrame.appendChild(takeoverCard);
      mockRect(takeoverFrame, { top: 210, left: 360, width: 500, height: 80 });
      const takeoverInners = populateAdversarialInners(takeoverCard);

      // 2b. archived-chat-banner
      const archivedBanner = document.createElement('div');
      archivedBanner.setAttribute('data-testid', 'archived-chat-banner');
      archivedBanner.className = 'bg-background transition-colors';
      mockRect(archivedBanner, { top: 300, left: 360, width: 500, height: 50 });
      const archivedInners = populateAdversarialInners(archivedBanner);

      // 3. floating dialog
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog bg-background transition-colors';
      mockRect(dialog, { top: 200, left: 450, width: 460, height: 220 });
      const dialogInners = populateAdversarialInners(dialog);

      // 4a & 4b. artifact-card & bubble-artifact-card
      const artifactCard = document.createElement('div');
      artifactCard.setAttribute('data-testid', 'artifact-card');
      artifactCard.className = 'bg-background transition-colors';
      mockRect(artifactCard, { top: 360, left: 360, width: 500, height: 100 });
      const artifactInners = populateAdversarialInners(artifactCard);

      const bubbleArtifact = document.createElement('div');
      bubbleArtifact.setAttribute('data-testid', 'bubble-artifact-card');
      bubbleArtifact.className = 'bg-background transition-colors';
      mockRect(bubbleArtifact, { top: 470, left: 360, width: 500, height: 80 });
      const bubbleArtifactInners = populateAdversarialInners(bubbleArtifact);

      // 5. .agy-user-bubble-frame > .agy-user-bubble
      const bubbleFrame = document.createElement('div');
      bubbleFrame.className = 'agy-user-bubble-frame';
      const userBubble = document.createElement('div');
      userBubble.className = 'agy-user-bubble bg-background transition-colors';
      userBubble.textContent = 'Proceeded';
      bubbleFrame.appendChild(userBubble);
      mockRect(userBubble, { top: 560, left: 360, width: 200, height: 40 });
      const bubbleInners = populateAdversarialInners(userBubble);

      convView.append(
        unprotectedBg,
        unprotectedScrim,
        cfCard,
        takeoverFrame,
        archivedBanner,
        dialog,
        artifactCard,
        bubbleArtifact,
        bubbleFrame
      );
      document.body.appendChild(convView);

      const protectedEls = [
        cfCard,
        ...cfInners,
        takeoverFrame,
        takeoverCard,
        ...takeoverInners,
        archivedBanner,
        ...archivedInners,
        dialog,
        ...dialogInners,
        artifactCard,
        ...artifactInners,
        bubbleArtifact,
        ...bubbleArtifactInners,
        userBubble,
        ...bubbleInners,
      ];

      // 1. collectCanvasBackdropClearTargets
      const backdropClears = host.collectCanvasBackdropClearTargets('primary');
      expect(backdropClears).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(backdropClears).not.toContain(el);
      }

      // 2. collectStageNoBgTransitionTargets
      const noBgTransitions = host.collectStageNoBgTransitionTargets();
      expect(noBgTransitions).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(noBgTransitions).not.toContain(el);
      }

      // 3. collectStageScrimOverlays
      const scrims = host.collectStageScrimOverlays();
      for (const el of protectedEls) {
        expect(scrims).not.toContain(el);
      }

      // 4. collectImmediateStageFastTargets (both panel roots and newly added inner descendants)
      const records: MutationRecord[] = [
        makeMutationRecord({
          type: 'childList',
          target: convView,
          addedNodes: [
            unprotectedBg,
            cfCard,
            takeoverFrame,
            archivedBanner,
            dialog,
            artifactCard,
            bubbleArtifact,
            bubbleFrame,
          ],
        }),
        makeMutationRecord({ type: 'childList', target: cfCard, addedNodes: cfInners }),
        makeMutationRecord({ type: 'childList', target: takeoverCard, addedNodes: takeoverInners }),
        makeMutationRecord({ type: 'childList', target: archivedBanner, addedNodes: archivedInners }),
        makeMutationRecord({ type: 'childList', target: dialog, addedNodes: dialogInners }),
        makeMutationRecord({ type: 'childList', target: artifactCard, addedNodes: artifactInners }),
        makeMutationRecord({ type: 'childList', target: bubbleArtifact, addedNodes: bubbleArtifactInners }),
        makeMutationRecord({ type: 'childList', target: userBubble, addedNodes: bubbleInners }),
      ];

      const fast = host.collectImmediateStageFastTargets(records);
      expect(fast.stageClear).toContain(unprotectedBg);
      expect(fast.noBgTransition).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(fast.stageClear).not.toContain(el);
        expect(fast.noBgTransition).not.toContain(el);
      }
    });
  });

  describe('4. Portal mutation detection (hasPopupMutation) for floating dialogs', () => {
    it('detects .agy-dialog mount/unmount and data-closed/data-state/hidden toggles while ignoring unrelated nodes & Apogee-owned nodes', () => {
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');
      document.body.appendChild(portal);

      const wrapper = document.createElement('div');
      wrapper.className = 'animate-modalFadeIn';
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      wrapper.appendChild(dialog);
      portal.appendChild(wrapper);

      // Wrapper containing .agy-dialog added to portal
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: portal, addedNodes: [wrapper] }),
        ])
      ).toBe(true);

      // Direct .agy-dialog added to document.body (outside explicit portal wrapper)
      const bodyDialog = document.createElement('div');
      bodyDialog.setAttribute('role', 'alertdialog');
      bodyDialog.className = 'agy-dialog';
      document.body.appendChild(bodyDialog);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [bodyDialog] }),
        ])
      ).toBe(true);

      // Attribute mutations on .agy-dialog: data-closed, data-state, hidden
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: dialog, attributeName: 'data-closed' }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: dialog, attributeName: 'data-state' }),
        ])
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: dialog, attributeName: 'hidden' }),
        ])
      ).toBe(true);

      // Removal of .agy-dialog
      dialog.remove();
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: wrapper, removedNodes: [dialog] }),
        ])
      ).toBe(true);

      // Unrelated DOM addition outside portal -> false
      const unrelated = document.createElement('div');
      unrelated.className = 'chat-line';
      document.body.appendChild(unrelated);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [unrelated] }),
        ])
      ).toBe(false);

      // Apogee-owned element addition -> false
      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      owned.setAttribute('data-apogee-glass-plate', '1');
      portal.appendChild(owned);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: portal, addedNodes: [owned] }),
        ])
      ).toBe(false);
    });
  });

  describe('Inline Step Plan / Checklist Cards ([data-testid="step-plan"])', () => {
    function buildStepPlanCard(options?: {
      scrollable?: boolean;
      radius?: string;
      rect?: { top: number; left: number; width: number; height: number } | null;
      steps?: Array<{ status: 'done' | 'in_progress' | 'pending'; text: string }>;
    }) {
      const card = document.createElement('div');
      card.setAttribute('data-testid', 'step-plan');
      card.className = options?.scrollable
        ? 'rounded-xl border border-border overflow-hidden my-1.5'
        : 'rounded-xl border border-border px-3 py-2 my-1.5';
      if (options?.radius !== undefined) {
        card.style.borderRadius = options.radius;
      }
      if (options?.rect !== null) {
        mockRect(card, options?.rect ?? { top: 160, left: 380, width: 600, height: 128 });
      }

      const steps = options?.steps ?? [
        { status: 'done', text: 'Inspect specification' },
        { status: 'in_progress', text: 'Write adversarial tests' },
        { status: 'pending', text: 'Run verification gate' },
      ];
      const ol = document.createElement('ol');
      ol.setAttribute(
        'aria-label',
        `${steps.filter((s) => s.status === 'done').length} of ${steps.length} steps completed`
      );
      ol.className = 'm-0 flex list-none flex-col gap-2 p-0';

      const items: HTMLLIElement[] = [];
      for (const step of steps) {
        const li = document.createElement('li');
        li.setAttribute('data-testid', 'step-plan-item');
        li.setAttribute('data-status', step.status);
        li.textContent = step.text;
        ol.appendChild(li);
        items.push(li);
      }

      let scrollWrapper: HTMLDivElement | null = null;
      if (options?.scrollable) {
        scrollWrapper = document.createElement('div');
        scrollWrapper.className = 'px-3 py-2 outline-none max-h-48 overflow-y-auto';
        scrollWrapper.appendChild(ol);
        card.appendChild(scrollWrapper);
      } else {
        card.appendChild(ol);
      }

      return { card, scrollWrapper, ol, items };
    }

    it('collects live and scrollable [data-testid="step-plan"] cards with sampled native radius (12px fallback when layoutless/uncomputed) and never matches [data-testid="step-plan-chip"] or near-match decoys', () => {
      const conv = document.createElement('div');
      conv.setAttribute('data-testid', 'conversation-view');

      // 1. Live card with uncomputed borderRadius -> fallback 12px
      const fallbackCard = buildStepPlanCard({
        rect: { top: 120, left: 360, width: 620, height: 112 },
      });

      // 2. Live card with explicit custom computed native radius -> real sampled 16px
      const customRadiusCard = buildStepPlanCard({
        radius: '16px',
        rect: { top: 248, left: 360, width: 620, height: 120 },
      });

      // 3. Scrollable variant (inner max-h-48 overflow-y-auto) with explicit 14px radius
      const scrollableCustomCard = buildStepPlanCard({
        scrollable: true,
        radius: '14px',
        rect: { top: 384, left: 360, width: 620, height: 192 },
      });

      // 4. Scrollable variant with uncomputed borderRadius -> fallback 12px
      const scrollableFallbackCard = buildStepPlanCard({
        scrollable: true,
        rect: { top: 590, left: 360, width: 620, height: 192 },
      });

      // 5. Collapsed chip triggers (button and div) -> MUST NEVER match as step-plan or any glass target
      const chipBtn = document.createElement('button');
      chipBtn.type = 'button';
      chipBtn.setAttribute('data-testid', 'step-plan-chip');
      chipBtn.className = 'rounded-xl border border-border px-2.5 py-1';
      chipBtn.style.borderRadius = '12px';
      chipBtn.textContent = '1 of 5 steps completed';
      mockRect(chipBtn, { top: 80, left: 360, width: 180, height: 32 });

      const chipDiv = document.createElement('div');
      chipDiv.setAttribute('data-testid', 'step-plan-chip');
      chipDiv.style.borderRadius = '12px';
      chipDiv.textContent = 'Expand steps';
      mockRect(chipDiv, { top: 80, left: 560, width: 140, height: 32 });

      // 6. Near-match data-testid decoys -> MUST NEVER match
      const decoys: HTMLElement[] = [];
      for (const id of ['step-plan-header', 'step-plan-wrapper', 'my-step-plan', 'step-plans']) {
        const decoy = document.createElement('div');
        decoy.setAttribute('data-testid', id);
        decoy.style.borderRadius = '12px';
        mockRect(decoy, { top: 800, left: 360, width: 300, height: 48 });
        decoys.push(decoy);
      }

      conv.append(
        chipBtn,
        chipDiv,
        fallbackCard.card,
        customRadiusCard.card,
        scrollableCustomCard.card,
        scrollableFallbackCard.card,
        ...decoys
      );
      document.body.appendChild(conv);

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, fallbackCard.card)).toMatchObject({
        role: 'step-plan',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, customRadiusCard.card)).toMatchObject({
        role: 'step-plan',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
      expect(findTarget(targets, scrollableCustomCard.card)).toMatchObject({
        role: 'step-plan',
        mountMode: 'leaf-plate',
        radiusPx: 14,
      });
      expect(findTarget(targets, scrollableFallbackCard.card)).toMatchObject({
        role: 'step-plan',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });

      // Inner scroll wrapper, <ol>, and [data-testid="step-plan-item"] must never be emitted separately
      expect(findTarget(targets, scrollableCustomCard.scrollWrapper!)).toBeUndefined();
      expect(findTarget(targets, scrollableCustomCard.ol)).toBeUndefined();
      for (const li of [...fallbackCard.items, ...scrollableCustomCard.items]) {
        expect(findTarget(targets, li)).toBeUndefined();
      }

      // Collapsed chips and near-match decoys must NEVER be collected
      expect(findTarget(targets, chipBtn)).toBeUndefined();
      expect(findTarget(targets, chipDiv)).toBeUndefined();
      for (const decoy of decoys) {
        expect(findTarget(targets, decoy)).toBeUndefined();
      }

      // Strictly 4 step-plan targets emitted, no duplicates
      expect(targets.filter((t) => t.role === 'step-plan')).toHaveLength(4);
    });

    it('falls back to 12px radius when DOM is completely layoutless (unmocked 0x0 rects)', () => {
      const conv = document.createElement('div');
      conv.setAttribute('data-testid', 'conversation-view');
      const layoutless = buildStepPlanCard({ rect: null });
      conv.appendChild(layoutless.card);
      document.body.appendChild(conv);

      const targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, layoutless.card)).toMatchObject({
        role: 'step-plan',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
    });

    it('isolates sub-panel targets: collectSoftGlassTargets("sub-panel") never emits primary [data-testid="step-plan"]', () => {
      const conv = document.createElement('div');
      conv.setAttribute('data-testid', 'conversation-view');
      const liveCard = buildStepPlanCard({
        radius: '12px',
        rect: { top: 120, left: 360, width: 600, height: 120 },
      });
      const scrollableCard = buildStepPlanCard({
        scrollable: true,
        radius: '14px',
        rect: { top: 260, left: 360, width: 600, height: 180 },
      });
      conv.append(liveCard.card, scrollableCard.card);
      document.body.appendChild(conv);

      const primaryTargets = host.collectSoftGlassTargets('primary');
      expect(findTarget(primaryTargets, liveCard.card)?.role).toBe('step-plan');
      expect(findTarget(primaryTargets, scrollableCard.card)?.role).toBe('step-plan');

      const subPanelTargets = host.collectSoftGlassTargets('sub-panel');
      expect(findTarget(subPanelTargets, liveCard.card)).toBeUndefined();
      expect(findTarget(subPanelTargets, scrollableCard.card)).toBeUndefined();
      expect(subPanelTargets.filter((t) => t.role === 'step-plan')).toHaveLength(0);
    });

    it('excludes owned decoys, active browser-hole ancestors, hidden/display:none/visibility:hidden/opacity:0, and sub-8px rects when layout is active while accepting [data-browser-hole="false"] and body[data-has-browser-hole="true"]', () => {
      document.body.setAttribute('data-has-browser-hole', 'true');
      try {
        const shell = document.createElement('div');
        shell.className = 'agy-shell';
        mockRect(shell, { top: 0, left: 0, width: 1440, height: 900 });

        const conv = document.createElement('div');
        conv.setAttribute('data-testid', 'conversation-view');
        mockRect(conv, { top: 46, left: 300, width: 1140, height: 854 });

        // Positive controls (also guarantee active layout)
        const outsideHoleCard = buildStepPlanCard({
          radius: '14px',
          rect: { top: 80, left: 360, width: 600, height: 110 },
        });

        const holeFalseAncestor = document.createElement('div');
        holeFalseAncestor.setAttribute('data-browser-hole', 'false');
        const inHoleFalseCard = buildStepPlanCard({
          radius: '15px',
          rect: { top: 200, left: 360, width: 600, height: 110 },
        });
        holeFalseAncestor.appendChild(inHoleFalseCard.card);

        const exact8pxCard = buildStepPlanCard({
          radius: '12px',
          rect: { top: 320, left: 360, width: 8, height: 8 },
        });

        // Excluded: direct & ancestor [data-apogee-owned="1"]
        const ownedDirect = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        ownedDirect.card.setAttribute('data-apogee-owned', '1');

        const ownedAncestor = document.createElement('div');
        ownedAncestor.setAttribute('data-apogee-owned', '1');
        const inOwnedAncestor = buildStepPlanCard({
          rect: { top: 450, left: 360, width: 600, height: 100 },
        });
        ownedAncestor.appendChild(inOwnedAncestor.card);

        // Excluded: [data-browser-hole="true"] & [data-browser-hole=""] (ancestor and direct)
        const holeTrueAncestor = document.createElement('div');
        holeTrueAncestor.setAttribute('data-browser-hole', 'true');
        const inHoleTrue = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        holeTrueAncestor.appendChild(inHoleTrue.card);

        const holeEmptyAncestor = document.createElement('div');
        holeEmptyAncestor.setAttribute('data-browser-hole', '');
        const inHoleEmpty = buildStepPlanCard({
          rect: { top: 450, left: 360, width: 600, height: 100 },
        });
        holeEmptyAncestor.appendChild(inHoleEmpty.card);

        const directHoleTrue = buildStepPlanCard({
          rect: { top: 560, left: 360, width: 600, height: 100 },
        });
        directHoleTrue.card.setAttribute('data-browser-hole', 'true');

        const directHoleEmpty = buildStepPlanCard({
          rect: { top: 670, left: 360, width: 600, height: 100 },
        });
        directHoleEmpty.card.setAttribute('data-browser-hole', '');

        // Excluded: visibility/hidden/opacity states
        const hiddenSelf = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        hiddenSelf.card.hidden = true;

        const hiddenAncestor = document.createElement('div');
        hiddenAncestor.hidden = true;
        const inHiddenAncestor = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        hiddenAncestor.appendChild(inHiddenAncestor.card);

        const displayNone = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        displayNone.card.style.display = 'none';

        const visibilityHidden = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        visibilityHidden.card.style.visibility = 'hidden';

        const opacityZero = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 600, height: 100 },
        });
        opacityZero.card.style.opacity = '0';

        // Excluded: sub-8px rects when layout is active
        const sub8Width = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 7, height: 120 },
        });
        const sub8Height = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 480, height: 7 },
        });
        const zeroRect = buildStepPlanCard({
          rect: { top: 340, left: 360, width: 0, height: 0 },
        });

        conv.append(
          outsideHoleCard.card,
          holeFalseAncestor,
          exact8pxCard.card,
          ownedDirect.card,
          ownedAncestor,
          holeTrueAncestor,
          holeEmptyAncestor,
          directHoleTrue.card,
          directHoleEmpty.card,
          hiddenSelf.card,
          hiddenAncestor,
          displayNone.card,
          visibilityHidden.card,
          opacityZero.card,
          sub8Width.card,
          sub8Height.card,
          zeroRect.card
        );
        shell.appendChild(conv);
        document.body.appendChild(shell);

        const targets = host.collectSoftGlassTargets('primary');

        // Accepted positive controls
        expect(findTarget(targets, outsideHoleCard.card)).toMatchObject({
          role: 'step-plan',
          mountMode: 'leaf-plate',
          radiusPx: 14,
        });
        expect(findTarget(targets, inHoleFalseCard.card)).toMatchObject({
          role: 'step-plan',
          mountMode: 'leaf-plate',
          radiusPx: 15,
        });
        expect(findTarget(targets, exact8pxCard.card)).toMatchObject({
          role: 'step-plan',
          mountMode: 'leaf-plate',
          // 12px radius geometrically clamps to min(8, 8) / 2 = 4px
          radiusPx: 4,
        });

        // Excluded adversarial vectors
        const excludedCases: Array<[string, HTMLElement]> = [
          ['ownedDirect', ownedDirect.card],
          ['inOwnedAncestor', inOwnedAncestor.card],
          ['inHoleTrue', inHoleTrue.card],
          ['inHoleEmpty', inHoleEmpty.card],
          ['directHoleTrue', directHoleTrue.card],
          ['directHoleEmpty', directHoleEmpty.card],
          ['hiddenSelf', hiddenSelf.card],
          ['inHiddenAncestor', inHiddenAncestor.card],
          ['displayNone', displayNone.card],
          ['visibilityHidden', visibilityHidden.card],
          ['opacityZero', opacityZero.card],
          ['sub8Width', sub8Width.card],
          ['sub8Height', sub8Height.card],
          ['zeroRect', zeroRect.card],
        ];
        for (const [label, el] of excludedCases) {
          expect(findTarget(targets, el), `expected ${label} to be excluded`).toBeUndefined();
        }
        expect(targets.filter((t) => t.role === 'step-plan')).toHaveLength(3);
      } finally {
        document.body.removeAttribute('data-has-browser-hole');
      }
    });

    it('protects [data-testid="step-plan"] (standard and scrollable) and all descendants from backdrop-clear, no-bg-transition, scrim, and immediate-fast collectors', () => {
      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      mockRect(convView, { top: 46, left: 316, width: 1124, height: 854 });

      // Positive controls OUTSIDE step-plan proving collectors actively match unprotected nodes
      const unprotectedBg = document.createElement('div');
      unprotectedBg.className = 'bg-background transition-colors';
      mockRect(unprotectedBg, { top: 60, left: 320, width: 900, height: 40 });

      const unprotectedScrim = document.createElement('div');
      unprotectedScrim.className = 'absolute inset-x-0 bottom-0 pointer-events-none';
      unprotectedScrim.style.position = 'absolute';
      unprotectedScrim.style.pointerEvents = 'none';
      unprotectedScrim.style.backgroundImage =
        'linear-gradient(to top, rgb(18, 20, 26), transparent)';
      mockRect(unprotectedScrim, { top: 820, left: 320, width: 900, height: 80 });

      function populateAdversarialStepPlanInners(parent: HTMLElement) {
        const innerBg = document.createElement('div');
        innerBg.className = 'bg-background transition-colors';
        mockRect(innerBg, { top: 140, left: 360, width: 420, height: 28 });

        const innerSidebarBg = document.createElement('div');
        innerSidebarBg.className = 'bg-sidebar transition-colors';
        mockRect(innerSidebarBg, { top: 170, left: 360, width: 420, height: 28 });

        const innerScrim = document.createElement('div');
        innerScrim.className = 'absolute inset-0 pointer-events-none';
        innerScrim.style.position = 'absolute';
        innerScrim.style.pointerEvents = 'none';
        innerScrim.style.backgroundImage =
          'linear-gradient(to top, rgb(18, 20, 26), transparent)';
        mockRect(innerScrim, { top: 140, left: 360, width: 420, height: 64 });

        parent.append(innerBg, innerSidebarBg, innerScrim);
        return [innerBg, innerSidebarBg, innerScrim];
      }

      // 1. Standard inline step-plan with adversarial bg/transition classes on root, <li>, and inner nodes
      const stdPlan = buildStepPlanCard({
        rect: { top: 120, left: 360, width: 600, height: 140 },
      });
      stdPlan.card.classList.add('bg-background', 'transition-colors');
      stdPlan.items[0].className = 'bg-background transition-colors';
      stdPlan.items[1].className = 'bg-sidebar transition-colors';
      const stdInners = populateAdversarialStepPlanInners(stdPlan.items[2]);

      // 2. Scrollable step-plan with adversarial classes on root, scroll wrapper, <li>, and inner nodes
      const scrollPlan = buildStepPlanCard({
        scrollable: true,
        rect: { top: 280, left: 360, width: 600, height: 192 },
      });
      scrollPlan.card.classList.add('bg-background', 'transition-colors');
      scrollPlan.scrollWrapper!.classList.add('bg-background', 'transition-colors');
      scrollPlan.items[0].className = 'bg-background transition-colors';
      const scrollInners = populateAdversarialStepPlanInners(scrollPlan.scrollWrapper!);

      convView.append(unprotectedBg, unprotectedScrim, stdPlan.card, scrollPlan.card);
      document.body.appendChild(convView);

      const protectedEls: HTMLElement[] = [
        stdPlan.card,
        stdPlan.ol,
        ...stdPlan.items,
        ...stdInners,
        scrollPlan.card,
        scrollPlan.scrollWrapper!,
        scrollPlan.ol,
        ...scrollPlan.items,
        ...scrollInners,
      ];

      // 1. collectCanvasBackdropClearTargets
      const backdropClears = host.collectCanvasBackdropClearTargets('primary');
      expect(backdropClears).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(backdropClears).not.toContain(el);
      }

      // 2. collectStageNoBgTransitionTargets
      const noBgTransitions = host.collectStageNoBgTransitionTargets();
      expect(noBgTransitions).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(noBgTransitions).not.toContain(el);
      }

      // 3. collectStageScrimOverlays
      const scrims = host.collectStageScrimOverlays();
      for (const el of protectedEls) {
        expect(scrims).not.toContain(el);
      }

      // 4. collectImmediateStageFastTargets (both root additions and live descendant step insertions)
      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: convView,
          addedNodes: [unprotectedBg, stdPlan.card, scrollPlan.card],
        }),
        makeMutationRecord({
          type: 'childList',
          target: stdPlan.ol,
          addedNodes: stdPlan.items,
        }),
        makeMutationRecord({
          type: 'childList',
          target: stdPlan.items[2],
          addedNodes: stdInners,
        }),
        makeMutationRecord({
          type: 'childList',
          target: scrollPlan.scrollWrapper!,
          addedNodes: scrollInners,
        }),
      ]);
      expect(fast.stageClear).toContain(unprotectedBg);
      expect(fast.noBgTransition).toContain(unprotectedBg);
      for (const el of protectedEls) {
        expect(fast.stageClear).not.toContain(el);
        expect(fast.noBgTransition).not.toContain(el);
      }
    });
  });
});
