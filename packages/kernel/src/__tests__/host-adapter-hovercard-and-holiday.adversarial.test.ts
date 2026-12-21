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

function buildRunningItemsHoverCard(options?: {
  radius?: string;
  side?: string;
  withPortal?: boolean;
  open?: boolean;
  overflowClass?: string;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const portal = options?.withPortal === false ? null : document.createElement('div');
  if (portal) portal.setAttribute('data-base-ui-portal', '');

  const positioner = document.createElement('div');
  positioner.setAttribute('role', 'presentation');
  if (options?.open !== false) positioner.setAttribute('data-open', '');
  const side = options?.side ?? 'top';
  positioner.setAttribute('data-side', side);
  positioner.style.position = 'fixed';
  positioner.style.transform = 'translate3d(100px, 200px, 0px)';

  const popup = document.createElement('div');
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('data-hover-card-popup', '');
  if (options?.open !== false) popup.setAttribute('data-open', '');
  popup.setAttribute('data-side', side);
  popup.className = [
    'agy-overlay surface-glass bg-card text-foreground border flex flex-col gap-1.5 w-72 outline-none',
    'animate-slideIn p-2.5 rounded-xl !p-0 !gap-0 !w-80 max-w-[90vw]',
    'max-h-[min(15rem,calc(var(--available-height,15rem)-8px))] no-focus-ring',
    options?.overflowClass ?? 'overflow-y-auto',
  ]
    .filter(Boolean)
    .join(' ');
  if (options?.radius !== undefined) {
    popup.style.borderRadius = options.radius;
  }
  mockRect(popup, options?.rect ?? { top: 200, left: 100, width: 320, height: 220 });

  const runningCard = document.createElement('div');
  runningCard.setAttribute('data-testid', 'running-items-card');
  const divider = document.createElement('div');
  divider.className = 'divide-y divide-border';
  const subagents = document.createElement('div');
  subagents.setAttribute('data-testid', 'running-items-subagents');
  subagents.className = 'p-1';
  subagents.textContent = '2 subagents running';
  const tasks = document.createElement('div');
  tasks.setAttribute('data-testid', 'running-items-tasks');
  tasks.className = 'p-1';
  tasks.textContent = '1 task running';
  divider.append(subagents, tasks);
  runningCard.appendChild(divider);
  popup.appendChild(runningCard);

  positioner.appendChild(popup);
  if (portal) {
    portal.appendChild(positioner);
  }

  return {
    root: portal ?? positioner,
    portal,
    positioner,
    popup,
    runningCard,
    subagents,
    tasks,
  };
}

function buildComposerWithHolidayOverlay(options?: {
  id?: string;
  withCard?: boolean;
  withDismissButton?: boolean;
  dismissOpacity?: string;
  rect?: { top: number; left: number; width: number; height: number };
}) {
  const outer = document.createElement('div');
  if (options?.id) outer.id = options.id;
  outer.className = 'surface-composer relative flex flex-col p-px rounded-2xl bg-card-border';
  mockRect(outer, options?.rect ?? { top: 760, left: 380, width: 760, height: 110 });

  const snowOverlay = document.createElement('div');
  snowOverlay.setAttribute('data-testid', 'holiday-snow-overlay');
  snowOverlay.className = 'pointer-events-none absolute inset-0 z-[2]';
  const snowCanvas = document.createElement('canvas');
  snowCanvas.setAttribute('aria-hidden', 'true');
  const ridgeHit = document.createElement('div');
  ridgeHit.setAttribute('data-testid', 'holiday-snow-ridge-hit');
  snowOverlay.append(snowCanvas, ridgeHit);

  let dismissButton: HTMLButtonElement | null = null;
  if (options?.withDismissButton !== false) {
    dismissButton = document.createElement('button');
    dismissButton.type = 'button';
    dismissButton.setAttribute('data-testid', 'holiday-frost-dismiss-button');
    dismissButton.setAttribute('aria-label', '隐藏季节性点缀');
    dismissButton.className = 'absolute z-[3] can-hover:pointer-events-none can-hover:opacity-0';
    dismissButton.style.opacity = options?.dismissOpacity ?? '0';
    dismissButton.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    snowOverlay.appendChild(dismissButton);
  }
  outer.appendChild(snowOverlay);

  let card: HTMLDivElement | null = null;
  let frostOverlay: HTMLDivElement | null = null;
  let sendButton: HTMLButtonElement | null = null;
  if (options?.withCard !== false) {
    card = document.createElement('div');
    card.className = 'surface-composer-card rounded-2xl';
    card.style.borderRadius = '16px';
    mockRect(card, options?.rect ?? { top: 761, left: 381, width: 758, height: 108 });

    frostOverlay = document.createElement('div');
    frostOverlay.setAttribute('data-testid', 'holiday-frost-overlay');

    sendButton = document.createElement('button');
    sendButton.type = 'button';
    sendButton.setAttribute('aria-label', 'Send');
    sendButton.textContent = 'Send';

    card.append(frostOverlay, sendButton);
    outer.appendChild(card);
  }

  return { outer, card, snowOverlay, snowCanvas, ridgeHit, dismissButton, frostOverlay, sendButton };
}

describe('HostAdapter hover-card popovers & holiday dismiss button (adversarial black-box)', () => {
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

  describe('Feature A: [data-hover-card-popup] discovery, native radius & fallback calibration', () => {
    it('collects dialog-mode running-items hover cards and plain preview-card hover cards with sampled native radii and 12px fallback (preserving 8px fallback on [data-popover-popup])', () => {
      // 1. Dialog-mode running subagents/tasks popover with explicit 18px radius
      const customDialogCard = buildRunningItemsHoverCard({
        radius: '18px',
        rect: { top: 180, left: 100, width: 320, height: 220 },
      });

      // 2. Dialog-mode hover card with uncomputed/layoutless radius -> fallback 12px
      const fallbackDialogCard = buildRunningItemsHoverCard({
        rect: { top: 180, left: 440, width: 320, height: 200 },
      });

      // 3. Plain preview-card mode (no role="dialog", no overflow-y-auto) with explicit 14px radius
      const previewPortal = document.createElement('div');
      previewPortal.setAttribute('data-base-ui-portal', '');
      const previewCustom = document.createElement('div');
      previewCustom.setAttribute('data-hover-card-popup', '');
      previewCustom.setAttribute('data-open', '');
      previewCustom.setAttribute('data-side', 'bottom');
      previewCustom.className = 'agy-overlay surface-glass bg-card rounded-xl p-2.5';
      previewCustom.style.borderRadius = '14px';
      previewCustom.textContent = 'Link preview';
      mockRect(previewCustom, { top: 420, left: 100, width: 280, height: 110 });

      // 4. Plain preview-card mode with uncomputed radius -> fallback 12px
      const previewFallback = document.createElement('div');
      previewFallback.setAttribute('data-hover-card-popup', '');
      previewFallback.setAttribute('data-open', '');
      previewFallback.setAttribute('data-side', 'right');
      previewFallback.textContent = 'Layoutless preview';
      mockRect(previewFallback, { top: 420, left: 420, width: 260, height: 96 });

      // 5. Classic [data-popover-popup] with uncomputed radius -> MUST preserve 8px fallback!
      const classicPopover = document.createElement('div');
      classicPopover.setAttribute('data-popover-popup', '');
      classicPopover.setAttribute('data-open', '');
      classicPopover.textContent = 'Classic popover';
      mockRect(classicPopover, { top: 420, left: 720, width: 240, height: 120 });

      // 6. Dual-attribute element carrying BOTH data-popover-popup and data-hover-card-popup -> deduplicated
      const dualPopup = document.createElement('div');
      dualPopup.setAttribute('role', 'dialog');
      dualPopup.setAttribute('data-popover-popup', '');
      dualPopup.setAttribute('data-hover-card-popup', '');
      dualPopup.setAttribute('data-open', '');
      dualPopup.style.borderRadius = '16px';
      mockRect(dualPopup, { top: 560, left: 100, width: 260, height: 120 });

      previewPortal.append(previewCustom, previewFallback, classicPopover, dualPopup);
      document.body.append(customDialogCard.root, fallbackDialogCard.root, previewPortal);

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, customDialogCard.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 18,
      });
      expect(findTarget(targets, fallbackDialogCard.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, previewCustom)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 14,
      });
      expect(findTarget(targets, previewFallback)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 12,
      });
      expect(findTarget(targets, classicPopover)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 8,
      });
      expect(targets.filter((t) => t.element === dualPopup)).toHaveLength(1);
      expect(findTarget(targets, dualPopup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
        radiusPx: 16,
      });
    });

    it('resolves scrollBodyElement for scrollable hover cards (including after owned plate/canvas siblings mount) and refuses non-scrollable, ambiguous multi-DIV, non-DIV, or owned-only children', () => {
      // 1. overflow-y-auto + direct [data-testid="running-items-card"]
      const runningCardAutoY = buildRunningItemsHoverCard({
        overflowClass: 'overflow-y-auto',
        rect: { top: 60, left: 60, width: 320, height: 220 },
      });

      // 2. overflow-auto + direct [data-testid="running-items-card"] WITH pre-mounted Apogee owned plate & canvas siblings
      const runningCardWithOwned = buildRunningItemsHoverCard({
        overflowClass: 'overflow-auto',
        rect: { top: 60, left: 400, width: 320, height: 220 },
      });
      const ownedPlateA = document.createElement('div');
      ownedPlateA.setAttribute('data-apogee-owned', '1');
      ownedPlateA.setAttribute('data-apogee-glass-plate', '1');
      const ownedCanvasA = document.createElement('canvas');
      ownedCanvasA.setAttribute('data-apogee-owned', '1');
      ownedCanvasA.className = 'sg-point-light-local';
      runningCardWithOwned.popup.prepend(ownedPlateA, ownedCanvasA);

      // 3. Computed overflowY: 'auto' (no Tailwind class) + single direct non-owned DIV + owned plate/canvas siblings
      const computedAutoPopup = document.createElement('div');
      computedAutoPopup.setAttribute('data-hover-card-popup', '');
      computedAutoPopup.setAttribute('data-open', '');
      computedAutoPopup.style.overflowY = 'auto';
      mockRect(computedAutoPopup, { top: 60, left: 740, width: 300, height: 200 });
      const ownedPlateB = document.createElement('div');
      ownedPlateB.setAttribute('data-apogee-owned', '1');
      ownedPlateB.setAttribute('data-apogee-glass-plate', '1');
      const ownedCanvasB = document.createElement('canvas');
      ownedCanvasB.setAttribute('data-apogee-owned', '1');
      ownedCanvasB.className = 'sg-point-light-local';
      const singleDivBody = document.createElement('div');
      singleDivBody.textContent = 'Single scrollable div body';
      computedAutoPopup.append(ownedPlateB, ownedCanvasB, singleDivBody);

      // 4. Computed overflowY: 'scroll' + single direct non-owned DIV
      const computedScrollPopup = document.createElement('div');
      computedScrollPopup.setAttribute('data-hover-card-popup', '');
      computedScrollPopup.setAttribute('data-open', '');
      computedScrollPopup.style.overflowY = 'scroll';
      mockRect(computedScrollPopup, { top: 60, left: 1060, width: 300, height: 200 });
      const singleScrollDiv = document.createElement('div');
      singleScrollDiv.textContent = 'Scroll style body';
      computedScrollPopup.appendChild(singleScrollDiv);

      // 5. NEGATIVE: Non-scrollable hover card even with direct [data-testid="running-items-card"]
      const nonScrollableWithCard = buildRunningItemsHoverCard({
        overflowClass: '',
        rect: { top: 320, left: 60, width: 320, height: 140 },
      });

      // 6. NEGATIVE: Scrollable hover card with MULTIPLE non-owned direct DIV children and NO direct running-items-card
      const multiDivPopup = document.createElement('div');
      multiDivPopup.setAttribute('data-hover-card-popup', '');
      multiDivPopup.setAttribute('data-open', '');
      multiDivPopup.className = 'overflow-y-auto';
      mockRect(multiDivPopup, { top: 320, left: 400, width: 320, height: 200 });
      const div1 = document.createElement('div');
      div1.textContent = 'Section 1';
      const div2 = document.createElement('div');
      div2.textContent = 'Section 2';
      // Even if a deeply nested running-items-card sits inside div2, it's NOT a direct child!
      const buriedRunningCard = document.createElement('div');
      buriedRunningCard.setAttribute('data-testid', 'running-items-card');
      div2.appendChild(buriedRunningCard);
      multiDivPopup.append(div1, div2);

      // 7. NEGATIVE: Scrollable hover card containing ONLY owned nodes (including an owned running-items-card decoy!)
      const ownedOnlyPopup = document.createElement('div');
      ownedOnlyPopup.setAttribute('data-hover-card-popup', '');
      ownedOnlyPopup.setAttribute('data-open', '');
      ownedOnlyPopup.className = 'overflow-y-auto';
      mockRect(ownedOnlyPopup, { top: 320, left: 740, width: 320, height: 180 });
      const ownedDecoyCard = document.createElement('div');
      ownedDecoyCard.setAttribute('data-apogee-owned', '1');
      ownedDecoyCard.setAttribute('data-testid', 'running-items-card');
      const ownedPlateOnly = document.createElement('div');
      ownedPlateOnly.setAttribute('data-apogee-owned', '1');
      ownedPlateOnly.setAttribute('data-apogee-glass-plate', '1');
      ownedOnlyPopup.append(ownedPlateOnly, ownedDecoyCard);

      // 8. NEGATIVE: Scrollable hover card with only a single non-DIV child (<p>)
      const nonDivChildPopup = document.createElement('div');
      nonDivChildPopup.setAttribute('data-hover-card-popup', '');
      nonDivChildPopup.setAttribute('data-open', '');
      nonDivChildPopup.className = 'overflow-y-auto';
      mockRect(nonDivChildPopup, { top: 320, left: 1060, width: 300, height: 140 });
      const pChild = document.createElement('p');
      pChild.textContent = 'Paragraph child';
      nonDivChildPopup.appendChild(pChild);

      // 9. DOM-order shadowing vector: owned decoy [data-testid="running-items-card"] BEFORE real [data-testid="running-items-card"]
      const shadowedRunningCard = buildRunningItemsHoverCard({
        overflowClass: 'overflow-y-auto',
        rect: { top: 520, left: 60, width: 320, height: 220 },
      });
      const ownedShadowCard = document.createElement('div');
      ownedShadowCard.setAttribute('data-apogee-owned', '1');
      ownedShadowCard.setAttribute('data-testid', 'running-items-card');
      shadowedRunningCard.popup.prepend(ownedShadowCard);

      document.body.append(
        runningCardAutoY.root,
        runningCardWithOwned.root,
        computedAutoPopup,
        computedScrollPopup,
        nonScrollableWithCard.root,
        multiDivPopup,
        ownedOnlyPopup,
        nonDivChildPopup,
        shadowedRunningCard.root
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, runningCardAutoY.popup)?.scrollBodyElement).toBe(
        runningCardAutoY.runningCard
      );
      expect(findTarget(targets, runningCardWithOwned.popup)?.scrollBodyElement).toBe(
        runningCardWithOwned.runningCard
      );
      expect(findTarget(targets, computedAutoPopup)?.scrollBodyElement).toBe(singleDivBody);
      expect(findTarget(targets, computedScrollPopup)?.scrollBodyElement).toBe(singleScrollDiv);
      expect(findTarget(targets, shadowedRunningCard.popup)?.scrollBodyElement).toBe(
        shadowedRunningCard.runningCard
      );

      expect(findTarget(targets, nonScrollableWithCard.popup)?.scrollBodyElement ?? null).toBeNull();
      expect(findTarget(targets, multiDivPopup)?.scrollBodyElement ?? null).toBeNull();
      expect(findTarget(targets, ownedOnlyPopup)?.scrollBodyElement ?? null).toBeNull();
      expect(findTarget(targets, nonDivChildPopup)?.scrollBodyElement ?? null).toBeNull();
    });
  });

  describe('Feature A: Popup fade hosts, portal observation roots & mutation detection', () => {
    it('collects popup fade hosts for both dialog and preview-card [data-hover-card-popup] across sides and Base UI transition phases', () => {
      const topCard = buildRunningItemsHoverCard({
        side: 'top',
        rect: { top: 100, left: 100, width: 320, height: 200 },
      });

      const startingCard = buildRunningItemsHoverCard({
        side: 'bottom',
        rect: { top: 100, left: 450, width: 320, height: 200 },
      });
      startingCard.popup.setAttribute('data-starting-style', '');

      const endingAttachedCard = buildRunningItemsHoverCard({
        side: 'left',
        open: false,
        rect: { top: 100, left: 800, width: 320, height: 200 },
      });
      endingAttachedCard.popup.setAttribute('data-ending-style', '');
      endingAttachedCard.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');

      // Rapid reopen: data-open + data-ending-style (no data-closed) -> active, NOT closed/ending
      const rapidReopenCard = buildRunningItemsHoverCard({
        side: 'right',
        open: true,
        rect: { top: 340, left: 100, width: 320, height: 200 },
      });
      rapidReopenCard.popup.setAttribute('data-ending-style', '');

      // Plain preview-card (no role="dialog")
      const previewCard = document.createElement('div');
      previewCard.setAttribute('data-hover-card-popup', '');
      previewCard.setAttribute('data-open', '');
      previewCard.setAttribute('data-side', 'top');
      mockRect(previewCard, { top: 340, left: 450, width: 260, height: 120 });

      document.body.append(
        topCard.root,
        startingCard.root,
        endingAttachedCard.root,
        rapidReopenCard.root,
        previewCard
      );

      const fadeHosts = host.collectPopupFadeHosts();

      expect(findFadeHost(fadeHosts, topCard.popup)).toMatchObject({
        mode: 'self',
        timing: 'overlay',
        side: 'top',
        phase: 'steady',
      });
      expect(findFadeHost(fadeHosts, startingCard.popup)).toMatchObject({
        mode: 'self',
        timing: 'overlay',
        side: 'bottom',
        phase: 'starting',
      });
      expect(findFadeHost(fadeHosts, endingAttachedCard.popup)).toMatchObject({
        mode: 'self',
        timing: 'overlay',
        side: 'left',
        phase: 'ending',
      });
      const rapidFade = findFadeHost(fadeHosts, rapidReopenCard.popup);
      expect(rapidFade).toMatchObject({
        mode: 'self',
        timing: 'overlay',
        side: 'right',
      });
      expect(rapidFade?.phase).not.toBe('ending');

      expect(findFadeHost(fadeHosts, previewCard)).toMatchObject({
        mode: 'self',
        timing: 'overlay',
        side: 'top',
        phase: 'steady',
      });
    });

    it('detects [data-hover-card-popup] mounts, removals, and lifecycle attribute toggles via hasPopupMutation and includes non-portal body roots in getPortalObservationRoots()', () => {
      const portal = document.createElement('div');
      portal.setAttribute('data-base-ui-portal', '');

      // Non-portal-wrapped direct document.body container housing a hover card
      const floatingRoot = document.createElement('div');
      floatingRoot.id = 'custom-floating-root';
      const innerWrap = document.createElement('div');
      const nonPortalCard = buildRunningItemsHoverCard({
        withPortal: false,
        rect: { top: 200, left: 200, width: 320, height: 180 },
      });
      innerWrap.appendChild(nonPortalCard.root);
      floatingRoot.appendChild(innerWrap);

      // Unrelated body container & Apogee-owned container
      const unrelatedBodyChild = document.createElement('div');
      unrelatedBodyChild.id = 'unrelated-root';
      const ownedRoot = document.createElement('div');
      ownedRoot.setAttribute('data-apogee-owned', '1');
      const ownedDecoyHover = document.createElement('div');
      ownedDecoyHover.setAttribute('data-hover-card-popup', '');
      ownedRoot.appendChild(ownedDecoyHover);

      document.body.append(portal, floatingRoot, unrelatedBodyChild, ownedRoot);

      const roots = host.getPortalObservationRoots();
      expect(roots).toContain(portal);
      expect(roots).toContain(floatingRoot);
      expect(roots).not.toContain(unrelatedBodyChild);
      expect(roots).not.toContain(ownedRoot);

      // Mutation detection for added hover card wrapper inside portal
      const portalCard = buildRunningItemsHoverCard({ withPortal: false });
      portal.appendChild(portalCard.root);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: portal, addedNodes: [portalCard.root] }),
        ])
      ).toBe(true);

      // Direct plain [data-hover-card-popup] added to document.body
      const directPreview = document.createElement('div');
      directPreview.setAttribute('data-hover-card-popup', '');
      document.body.appendChild(directPreview);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: document.body,
            addedNodes: [directPreview],
          }),
        ])
      ).toBe(true);

      // Lifecycle attribute mutations on [data-hover-card-popup]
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
              target: portalCard.popup,
              attributeName: attr,
            }),
          ]),
          `expected hasPopupMutation=true for attribute ${attr}`
        ).toBe(true);
      }

      // Removal of hover card
      portalCard.popup.remove();
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: portalCard.positioner,
            removedNodes: [portalCard.popup],
          }),
        ])
      ).toBe(true);

      // Unrelated mutation -> false
      const chatText = document.createElement('span');
      unrelatedBodyChild.appendChild(chatText);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'childList',
            target: unrelatedBodyChild,
            addedNodes: [chatText],
          }),
        ])
      ).toBe(false);

      // Apogee-owned mutation inside portal -> false
      const ownedPlate = document.createElement('div');
      ownedPlate.setAttribute('data-apogee-owned', '1');
      ownedPlate.setAttribute('data-apogee-glass-plate', '1');
      portal.appendChild(ownedPlate);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: portal, addedNodes: [ownedPlate] }),
        ])
      ).toBe(false);
    });
  });

  describe('Feature A: Occlusion, backdrop/scrim protection, lifecycle states & isolation', () => {
    it('excludes [role="dialog"][data-hover-card-popup] from collectNonGlassModalOccluders() even on Frame 0 while preserving unrelated opaque [role="dialog"] occluders', () => {
      // Frame 0 running-items hover card (ZERO data-apogee-* attributes stamped yet!)
      const frame0HoverDialog = buildRunningItemsHoverCard({
        rect: { top: 200, left: 100, width: 320, height: 220 },
      });

      // Already-attached hover card
      const attachedHoverDialog = buildRunningItemsHoverCard({
        rect: { top: 200, left: 450, width: 320, height: 200 },
      });
      attachedHoverDialog.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');

      // Closed hover card
      const closedHoverDialog = buildRunningItemsHoverCard({
        open: false,
        rect: { top: 200, left: 800, width: 320, height: 200 },
      });
      closedHoverDialog.popup.setAttribute('data-closed', '');

      // Unrelated opaque [role="dialog"] (not .agy-dialog, not [data-popover-popup], not [data-hover-card-popup])
      const opaqueDialog = document.createElement('div');
      opaqueDialog.setAttribute('role', 'dialog');
      opaqueDialog.className = 'opaque-custom-modal';
      mockRect(opaqueDialog, { top: 140, left: 320, width: 480, height: 280 });

      document.body.append(
        frame0HoverDialog.root,
        attachedHoverDialog.root,
        closedHoverDialog.root,
        opaqueDialog
      );

      const occluders = host.collectNonGlassModalOccluders();
      expect(occluders).toContainEqual({ top: 140, left: 320, width: 480, height: 280 });
      expect(occluders).not.toContainEqual({ top: 200, left: 100, width: 320, height: 220 });
      expect(occluders).not.toContainEqual({ top: 200, left: 450, width: 320, height: 200 });
      expect(occluders).not.toContainEqual({ top: 200, left: 800, width: 320, height: 200 });
      expect(occluders).toHaveLength(1);
    });

    it('protects [data-hover-card-popup] and all descendants from collectCanvasBackdropClearTargets() and collectStageScrimOverlays()', () => {
      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      mockRect(convView, { top: 46, left: 280, width: 1160, height: 854 });

      // Positive controls outside hover card
      const outsideBg = document.createElement('div');
      outsideBg.className = 'bg-background transition-colors';
      mockRect(outsideBg, { top: 60, left: 300, width: 900, height: 40 });

      const outsideScrim = document.createElement('div');
      outsideScrim.className = 'absolute inset-x-0 bottom-0 pointer-events-none';
      outsideScrim.style.position = 'absolute';
      outsideScrim.style.pointerEvents = 'none';
      outsideScrim.style.backgroundImage =
        'linear-gradient(to top, rgb(18, 20, 26), transparent)';
      mockRect(outsideScrim, { top: 800, left: 300, width: 900, height: 90 });

      const card = buildRunningItemsHoverCard({
        rect: { top: 200, left: 360, width: 320, height: 220 },
      });
      card.popup.classList.add('bg-background', 'transition-colors');

      const innerBg = document.createElement('div');
      innerBg.className = 'bg-background transition-colors';
      mockRect(innerBg, { top: 210, left: 365, width: 300, height: 32 });

      const innerSidebarBg = document.createElement('div');
      innerSidebarBg.className = 'bg-sidebar transition-colors';
      mockRect(innerSidebarBg, { top: 242, left: 365, width: 300, height: 32 });

      const innerScrim = document.createElement('div');
      innerScrim.className = 'absolute inset-0 pointer-events-none';
      innerScrim.style.position = 'absolute';
      innerScrim.style.pointerEvents = 'none';
      innerScrim.style.backgroundImage =
        'linear-gradient(to top, rgb(18, 20, 26), transparent)';
      mockRect(innerScrim, { top: 200, left: 360, width: 320, height: 80 });

      card.runningCard.append(innerBg, innerSidebarBg, innerScrim);

      convView.append(outsideBg, outsideScrim, card.root);
      document.body.appendChild(convView);

      const protectedEls = [card.popup, card.runningCard, innerBg, innerSidebarBg, innerScrim];

      const backdropClears = host.collectCanvasBackdropClearTargets('primary');
      expect(backdropClears).toContain(outsideBg);
      for (const el of protectedEls) {
        expect(backdropClears).not.toContain(el);
      }

      const scrims = host.collectStageScrimOverlays();
      for (const el of protectedEls) {
        expect(scrims).not.toContain(el);
      }

      const noBgTransitions = host.collectStageNoBgTransitionTargets();
      expect(noBgTransitions).toContain(outsideBg);
      for (const el of protectedEls) {
        expect(noBgTransitions).not.toContain(el);
      }

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: convView, addedNodes: [outsideBg, card.root] }),
        makeMutationRecord({
          type: 'childList',
          target: card.runningCard,
          addedNodes: [innerBg, innerSidebarBg, innerScrim],
        }),
      ]);
      expect(fast.stageClear).toContain(outsideBg);
      expect(fast.noBgTransition).toContain(outsideBg);
      for (const el of protectedEls) {
        expect(fast.stageClear).not.toContain(el);
        expect(fast.noBgTransition).not.toContain(el);
      }
    });

    it('handles Base UI closed/hidden/ending-style/rapid-reopen states and strictly excludes [data-apogee-owned="1"], [data-browser-hole="true"], and [data-browser-hole=""]', () => {
      // Never-attached closed / ending / hidden / display:none -> ALL SKIPPED
      const closedAttr = buildRunningItemsHoverCard({ open: false });
      closedAttr.popup.setAttribute('data-closed', '');

      const stateClosed = buildRunningItemsHoverCard({ open: false });
      stateClosed.popup.setAttribute('data-state', 'closed');

      const neverAttachedEnding = buildRunningItemsHoverCard({ open: false });
      neverAttachedEnding.popup.setAttribute('data-ending-style', '');

      const hiddenCard = buildRunningItemsHoverCard({ open: true });
      hiddenCard.popup.hidden = true;

      const displayNoneCard = buildRunningItemsHoverCard({ open: true });
      displayNoneCard.popup.style.display = 'none';

      // Open hover card nested inside a CLOSED [data-hover-card-popup] ancestor -> SKIPPED
      const closedOuter = buildRunningItemsHoverCard({ open: false });
      closedOuter.popup.setAttribute('data-closed', '');
      const nestedOpenInsideClosed = document.createElement('div');
      nestedOpenInsideClosed.setAttribute('data-hover-card-popup', '');
      nestedOpenInsideClosed.setAttribute('data-open', '');
      mockRect(nestedOpenInsideClosed, { top: 220, left: 120, width: 240, height: 120 });
      closedOuter.popup.appendChild(nestedOpenInsideClosed);

      // Already-attached hover card entering Base UI exit fade (data-ending-style + data-closed) -> KEPT during exit!
      const attachedExiting = buildRunningItemsHoverCard({ open: false });
      attachedExiting.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedExiting.popup.setAttribute('data-ending-style', '');
      attachedExiting.popup.setAttribute('data-closed', '');

      // Already-attached hover card whose exit finished (data-closed alone, data-ending-style="false" + data-closed, or data-state="closed") -> SKIPPED
      const attachedClosedOnly = buildRunningItemsHoverCard({ open: false });
      attachedClosedOnly.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedClosedOnly.popup.setAttribute('data-closed', '');

      const attachedClosedEndingFalse = buildRunningItemsHoverCard({ open: false });
      attachedClosedEndingFalse.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedClosedEndingFalse.popup.setAttribute('data-ending-style', 'false');
      attachedClosedEndingFalse.popup.setAttribute('data-closed', '');

      const attachedStateClosedOnly = buildRunningItemsHoverCard({ open: false });
      attachedStateClosedOnly.popup.setAttribute('data-apogee-glass-host', 'leaf-plate');
      attachedStateClosedOnly.popup.setAttribute('data-state', 'closed');

      // Rapid reopen: data-open + data-ending-style (no data-closed), never attached yet -> KEPT
      const rapidReopen = buildRunningItemsHoverCard({ open: true });
      rapidReopen.popup.setAttribute('data-ending-style', '');

      // Isolation traps: [data-apogee-owned="1"], [data-browser-hole="true"], [data-browser-hole=""]
      const ownedDirect = buildRunningItemsHoverCard({ open: true });
      ownedDirect.popup.setAttribute('data-apogee-owned', '1');

      const ownedAncestor = document.createElement('div');
      ownedAncestor.setAttribute('data-apogee-owned', '1');
      const ownedChild = buildRunningItemsHoverCard({ open: true });
      ownedAncestor.appendChild(ownedChild.root);

      const holeTrue = document.createElement('div');
      holeTrue.setAttribute('data-browser-hole', 'true');
      const inHoleTrue = buildRunningItemsHoverCard({ open: true });
      holeTrue.appendChild(inHoleTrue.root);

      const holeEmpty = document.createElement('div');
      holeEmpty.setAttribute('data-browser-hole', '');
      const inHoleEmpty = buildRunningItemsHoverCard({ open: true });
      holeEmpty.appendChild(inHoleEmpty.root);

      document.body.append(
        closedAttr.root,
        stateClosed.root,
        neverAttachedEnding.root,
        hiddenCard.root,
        displayNoneCard.root,
        closedOuter.root,
        attachedExiting.root,
        attachedClosedOnly.root,
        attachedClosedEndingFalse.root,
        attachedStateClosedOnly.root,
        rapidReopen.root,
        ownedDirect.root,
        ownedAncestor,
        holeTrue,
        holeEmpty
      );

      const targets = host.collectSoftGlassTargets('primary');
      const fadeHosts = host.collectPopupFadeHosts();

      const skippedCases: Array<[string, HTMLElement]> = [
        ['closedAttr', closedAttr.popup],
        ['stateClosed', stateClosed.popup],
        ['neverAttachedEnding', neverAttachedEnding.popup],
        ['hiddenCard', hiddenCard.popup],
        ['displayNoneCard', displayNoneCard.popup],
        ['closedOuter', closedOuter.popup],
        ['nestedOpenInsideClosed', nestedOpenInsideClosed],
        ['attachedClosedOnly', attachedClosedOnly.popup],
        ['attachedClosedEndingFalse', attachedClosedEndingFalse.popup],
        ['attachedStateClosedOnly', attachedStateClosedOnly.popup],
        ['ownedDirect', ownedDirect.popup],
        ['ownedChild', ownedChild.popup],
        ['inHoleTrue', inHoleTrue.popup],
        ['inHoleEmpty', inHoleEmpty.popup],
      ];
      const leakedTargets = skippedCases
        .filter(([, el]) => findTarget(targets, el) !== undefined)
        .map(([label]) => label);
      expect(leakedTargets, 'unexpected collectSoftGlassTargets leaks').toEqual([]);

      const isolatedFadeCases: Array<[string, HTMLElement]> = [
        ['ownedDirect', ownedDirect.popup],
        ['ownedChild', ownedChild.popup],
        ['inHoleTrue', inHoleTrue.popup],
        ['inHoleEmpty', inHoleEmpty.popup],
      ];
      const leakedFadeHosts = isolatedFadeCases
        .filter(([, el]) => findFadeHost(fadeHosts, el) !== undefined)
        .map(([label]) => label);
      expect(leakedFadeHosts, 'unexpected collectPopupFadeHosts isolation leaks').toEqual([]);

      expect(findTarget(targets, attachedExiting.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
      });
      expect(findTarget(targets, rapidReopen.popup)).toMatchObject({
        role: 'popover',
        mountMode: 'leaf-plate',
      });
    });
  });

  describe('Feature B: Composer holiday-frost-dismiss-button discovery & isolation', () => {
    it('returns snowDismissButton even when opacity: 0 / can-hover:opacity-0 while preserving snowOverlay and frostOverlay and ignoring normal buttons', () => {
      const comp = buildComposerWithHolidayOverlay({
        id: 'antigravity.agentSidePanelInputBox',
        dismissOpacity: '0',
      });
      document.body.appendChild(comp.outer);

      const single = host.getComposerParts();
      expect(single.outer).toBe(comp.outer);
      expect(single.card).toBe(comp.card);
      expect(single.snowOverlay).toBe(comp.snowOverlay);
      expect(single.frostOverlay).toBe(comp.frostOverlay);
      expect(single.snowDismissButton).toBe(comp.dismissButton);

      const all = host.collectComposerParts();
      expect(all).toHaveLength(1);
      expect(all[0].snowDismissButton).toBe(comp.dismissButton);
      expect(all[0].snowDismissButton).not.toBe(comp.sendButton);
    });

    it('returns snowDismissButton = null when no holiday-frost-dismiss-button exists (never misidentifying ridge-hit, canvas, or normal buttons)', () => {
      const comp = buildComposerWithHolidayOverlay({
        id: 'antigravity.agentSidePanelInputBox',
        withDismissButton: false,
      });
      // Add an unrelated button inside holiday-snow-overlay to try to trick loose queries
      const decoyBtn = document.createElement('button');
      decoyBtn.type = 'button';
      decoyBtn.setAttribute('aria-label', 'Unrelated button');
      comp.snowOverlay.appendChild(decoyBtn);
      document.body.appendChild(comp.outer);

      const parts = host.getComposerParts();
      expect(parts.snowOverlay).toBe(comp.snowOverlay);
      expect(parts.frostOverlay).toBe(comp.frostOverlay);
      expect(parts.snowDismissButton ?? null).toBeNull();
    });

    it('pairs snowDismissButton independently across multiple composers and supports outer-only fallback without .surface-composer-card', () => {
      // 1. Primary composer WITH dismiss button
      const primaryComp = buildComposerWithHolidayOverlay({
        id: 'antigravity.agentSidePanelInputBox',
        rect: { top: 760, left: 320, width: 640, height: 110 },
      });

      // 2. Side-panel subagent composer WITH its own dismiss button
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      const subagentComp = buildComposerWithHolidayOverlay({
        rect: { top: 760, left: 980, width: 420, height: 110 },
      });
      auxSplit.appendChild(subagentComp.outer);

      // 3. Third composer WITHOUT dismiss button (ensures zero cross-composer bleed)
      const thirdComp = buildComposerWithHolidayOverlay({
        withDismissButton: false,
        rect: { top: 620, left: 980, width: 420, height: 100 },
      });
      auxSplit.appendChild(thirdComp.outer);

      // 4. Outer-only fallback composer (no .surface-composer-card)
      const outerOnlyComp = buildComposerWithHolidayOverlay({
        withCard: false,
        rect: { top: 480, left: 980, width: 420, height: 96 },
      });

      document.body.append(primaryComp.outer, auxSplit, outerOnlyComp.outer);

      const list = host.collectComposerParts();
      expect(list).toHaveLength(4);

      const pPrimary = list.find((p) => p.outer === primaryComp.outer);
      const pSubagent = list.find((p) => p.outer === subagentComp.outer);
      const pThird = list.find((p) => p.outer === thirdComp.outer);
      const pOuterOnly = list.find((p) => p.outer === outerOnlyComp.outer);

      expect(pPrimary?.snowDismissButton).toBe(primaryComp.dismissButton);
      expect(pPrimary?.snowOverlay).toBe(primaryComp.snowOverlay);
      expect(pPrimary?.frostOverlay).toBe(primaryComp.frostOverlay);

      expect(pSubagent?.snowDismissButton).toBe(subagentComp.dismissButton);
      expect(pSubagent?.snowDismissButton).not.toBe(primaryComp.dismissButton);

      expect(pThird?.snowDismissButton ?? null).toBeNull();

      expect(pOuterOnly?.card).toBeNull();
      expect(pOuterOnly?.snowOverlay).toBe(outerOnlyComp.snowOverlay);
      expect(pOuterOnly?.snowDismissButton).toBe(outerOnlyComp.dismissButton);
    });

    it('returns snowDismissButton from getComposerParts() in outer-only fallback mode when no .surface-composer-card exists', () => {
      const outerOnly = buildComposerWithHolidayOverlay({
        id: 'antigravity.agentSidePanelInputBox',
        withCard: false,
      });
      document.body.appendChild(outerOnly.outer);

      const parts = host.getComposerParts();
      expect(parts.outer).toBe(outerOnly.outer);
      expect(parts.card).toBeNull();
      expect(parts.snowOverlay).toBe(outerOnly.snowOverlay);
      expect(parts.snowDismissButton).toBe(outerOnly.dismissButton);
    });

    it('strictly excludes [data-apogee-owned="1"] decoy dismiss buttons and composers/buttons inside [data-browser-hole="true"] or [data-browser-hole=""]', () => {
      // 1. Real composer with an Apogee-owned decoy dismiss button
      const realWithOwnedDecoy = buildComposerWithHolidayOverlay({
        id: 'antigravity.agentSidePanelInputBox',
        withDismissButton: false,
      });
      const ownedBtn = document.createElement('button');
      ownedBtn.type = 'button';
      ownedBtn.setAttribute('data-apogee-owned', '1');
      ownedBtn.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      realWithOwnedDecoy.snowOverlay.appendChild(ownedBtn);

      // 2. Real composer with dismiss button wrapped inside [data-apogee-owned="1"]
      const realWithOwnedWrap = buildComposerWithHolidayOverlay({
        withDismissButton: false,
        rect: { top: 620, left: 380, width: 760, height: 100 },
      });
      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const wrappedBtn = document.createElement('button');
      wrappedBtn.type = 'button';
      wrappedBtn.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      ownedWrap.appendChild(wrappedBtn);
      realWithOwnedWrap.snowOverlay.appendChild(ownedWrap);

      // 3. Real composer with dismiss button inside nested [data-browser-hole="true"] & [data-browser-hole=""]
      const realWithHoleBtn = buildComposerWithHolidayOverlay({
        withDismissButton: false,
        rect: { top: 480, left: 380, width: 760, height: 100 },
      });
      const nestedHole = document.createElement('div');
      nestedHole.setAttribute('data-browser-hole', '');
      const holeNestedBtn = document.createElement('button');
      holeNestedBtn.type = 'button';
      holeNestedBtn.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      nestedHole.appendChild(holeNestedBtn);
      realWithHoleBtn.snowOverlay.appendChild(nestedHole);

      // 4. DOM-order shadowing vector: owned decoy button BEFORE real dismiss button inside same composer
      const shadowedRealComp = buildComposerWithHolidayOverlay({
        withDismissButton: true,
        rect: { top: 340, left: 380, width: 760, height: 100 },
      });
      const leadingOwnedDecoy = document.createElement('button');
      leadingOwnedDecoy.type = 'button';
      leadingOwnedDecoy.setAttribute('data-apogee-owned', '1');
      leadingOwnedDecoy.setAttribute('data-testid', 'holiday-frost-dismiss-button');
      shadowedRealComp.snowOverlay.prepend(leadingOwnedDecoy);

      // 5. Entire composers inside [data-browser-hole="true"] and [data-browser-hole=""]
      const holeTrue = document.createElement('div');
      holeTrue.setAttribute('data-browser-hole', 'true');
      const holeTrueComp = buildComposerWithHolidayOverlay();
      holeTrue.appendChild(holeTrueComp.outer);

      const holeEmpty = document.createElement('div');
      holeEmpty.setAttribute('data-browser-hole', '');
      const holeEmptyComp = buildComposerWithHolidayOverlay();
      holeEmpty.appendChild(holeEmptyComp.outer);

      document.body.append(
        realWithOwnedDecoy.outer,
        realWithOwnedWrap.outer,
        realWithHoleBtn.outer,
        shadowedRealComp.outer,
        holeTrue,
        holeEmpty
      );

      const all = host.collectComposerParts();
      // First verify snowDismissButton is NEVER returned for any owned or browser-hole decoy/composer
      expect(all.find((p) => p.outer === realWithOwnedDecoy.outer)?.snowDismissButton ?? null).toBeNull();
      expect(all.find((p) => p.outer === realWithOwnedWrap.outer)?.snowDismissButton ?? null).toBeNull();
      expect(all.find((p) => p.outer === realWithHoleBtn.outer)?.snowDismissButton ?? null).toBeNull();
      expect(all.find((p) => p.outer === holeTrueComp.outer)?.snowDismissButton ?? null).toBeNull();
      expect(all.find((p) => p.outer === holeEmptyComp.outer)?.snowDismissButton ?? null).toBeNull();

      // Leading owned decoy MUST NOT shadow the real dismiss button after it!
      expect(all.find((p) => p.outer === shadowedRealComp.outer)?.snowDismissButton).toBe(
        shadowedRealComp.dismissButton
      );

      // And browser-hole composers themselves must not leak into collectComposerParts()
      const leakedHoleComposers = [
        ['holeTrue', holeTrueComp.outer],
        ['holeEmpty', holeEmptyComp.outer],
      ]
        .filter(([, el]) => all.some((p) => p.outer === el))
        .map(([label]) => label);
      expect(leakedHoleComposers, 'browser-hole composers leaked into collectComposerParts()').toEqual([]);
    });
  });
});
