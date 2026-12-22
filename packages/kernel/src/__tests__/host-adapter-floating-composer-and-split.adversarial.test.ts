import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostAdapter,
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

function buildCollapsedFloatingComposer(options?: {
  withPresence?: boolean;
  visible?: 'true' | 'false';
  hasStatus?: 'true' | 'false';
  radius?: string;
  presenceOpacity?: string;
  presenceVisibility?: string;
  shellRect?: { top: number; left: number; width: number; height: number };
}) {
  let presence: HTMLDivElement | null = null;
  if (options?.withPresence !== false) {
    presence = document.createElement('div');
    presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
    presence.className = 'agy-floating-composer-presence';
    presence.setAttribute('data-visible', options?.visible ?? 'true');
    if (options?.presenceOpacity !== undefined) {
      presence.style.opacity = options.presenceOpacity;
    }
    if (options?.presenceVisibility !== undefined) {
      presence.style.visibility = options.presenceVisibility;
    }
    mockRect(presence, options?.shellRect ?? { top: 820, left: 600, width: 236, height: 42 });
  }

  const shell = document.createElement('div');
  shell.setAttribute('data-testid', 'aux-pane-floating-composer');
  shell.setAttribute('data-mode', 'collapsed');
  shell.setAttribute('data-has-status', options?.hasStatus ?? 'false');
  shell.className = 'agy-floating-composer-pill surface-composer';
  shell.style.borderRadius = options?.radius ?? (options?.hasStatus === 'true' ? '18px' : '22px');
  const shellRect = options?.shellRect ?? { top: 820, left: 600, width: 236, height: 42 };
  mockRect(shell, shellRect);

  const shelf = document.createElement('div');
  shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
  shelf.setAttribute('data-open', options?.hasStatus === 'true' ? 'true' : 'false');
  mockRect(shelf, { top: shellRect.top, left: shellRect.left, width: shellRect.width, height: 24 });

  const card = document.createElement('div');
  card.className = 'surface-composer-card';
  card.style.borderRadius = '22px';
  mockRect(card, shellRect);

  shell.append(shelf, card);
  if (presence) presence.appendChild(shell);

  return {
    root: presence ?? shell,
    presence,
    wrapper: shell,
    shell,
    shelf,
    card,
  };
}

function buildExpandedFloatingComposer(options?: {
  withPresence?: boolean;
  visible?: 'true' | 'false';
  hasStatus?: 'true' | 'false';
  radius?: string;
  presenceOpacity?: string;
  presenceVisibility?: string;
  shellRect?: { top: number; left: number; width: number; height: number };
}) {
  const shellRect = options?.shellRect ?? { top: 740, left: 430, width: 568, height: 112 };

  let presence: HTMLDivElement | null = null;
  if (options?.withPresence !== false) {
    presence = document.createElement('div');
    presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
    presence.className = 'agy-floating-composer-presence';
    presence.setAttribute('data-visible', options?.visible ?? 'true');
    if (options?.presenceOpacity !== undefined) {
      presence.style.opacity = options.presenceOpacity;
    }
    if (options?.presenceVisibility !== undefined) {
      presence.style.visibility = options.presenceVisibility;
    }
    mockRect(presence, shellRect);
  }

  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-testid', 'aux-pane-floating-composer');
  wrapper.setAttribute('data-mode', 'expanded');
  wrapper.setAttribute('data-has-status', options?.hasStatus ?? 'true');
  wrapper.className = 'agy-floating-composer-expanded';
  mockRect(wrapper, shellRect);

  const shell = document.createElement('div');
  shell.className = 'surface-composer';
  shell.style.borderRadius = options?.radius ?? (options?.hasStatus === 'false' ? '22px' : '18px');
  mockRect(shell, shellRect);

  // Nested wrapper div inside .surface-composer holding BOTH shelf and card
  const innerWrap = document.createElement('div');
  innerWrap.className = 'floating-composer-inner-wrap';
  mockRect(innerWrap, shellRect);

  const shelf = document.createElement('div');
  shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
  shelf.setAttribute('data-open', options?.hasStatus === 'false' ? 'false' : 'true');
  mockRect(shelf, { top: shellRect.top, left: shellRect.left, width: shellRect.width, height: 28 });

  const card = document.createElement('div');
  card.className = 'surface-composer-card';
  card.style.borderRadius = '18px';
  mockRect(card, {
    top: shellRect.top + 28,
    left: shellRect.left,
    width: shellRect.width,
    height: shellRect.height - 28,
  });

  innerWrap.append(shelf, card);
  shell.appendChild(innerWrap);
  wrapper.appendChild(shell);
  if (presence) presence.appendChild(wrapper);

  return {
    root: presence ?? wrapper,
    presence,
    wrapper,
    shell,
    innerWrap,
    shelf,
    card,
  };
}

function makeScrim(width = 640, height = 36, position: 'absolute' | 'sticky' = 'absolute'): HTMLDivElement {
  const el = document.createElement('div');
  el.style.pointerEvents = 'none';
  el.style.position = position;
  el.style.backgroundImage = 'linear-gradient(to top, rgb(18, 20, 26), transparent)';
  mockRect(el, { top: 760, left: 300, width, height });
  return el;
}

describe('HostAdapter: Maximized-Pane Floating Composer, Presence Wrappers, Aux Split Transition, Root Deduplication & Subtree-Pruning Scrims (adversarial black-box)', () => {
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
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('1. Floating Composer collectComposerParts() & collectSoftGlassTargets()', () => {
    it('resolves collapsed AND expanded (nested-wrapper) floating composers with floatingShell: true, non-null floatingShelf, floatingPresence, single outer shell target (NEVER double-targeting card), and preserves legacy bare pill fallback', () => {
      const collapsed = buildCollapsedFloatingComposer({
        hasStatus: 'false',
        radius: '22px',
        shellRect: { top: 820, left: 200, width: 236, height: 44 },
      });

      const collapsedClamped = buildCollapsedFloatingComposer({
        hasStatus: 'false',
        radius: '22px',
        shellRect: { top: 820, left: 1120, width: 236, height: 42 },
      });

      const expanded = buildExpandedFloatingComposer({
        hasStatus: 'true',
        radius: '18px',
        shellRect: { top: 740, left: 520, width: 568, height: 112 },
      });

      // Legacy bare .agy-floating-composer-pill WITHOUT [data-testid="aux-pane-floating-composer"] and WITHOUT shelf
      const legacyOuter = document.createElement('div');
      legacyOuter.className = 'agy-floating-composer-pill surface-composer';
      mockRect(legacyOuter, { top: 680, left: 200, width: 240, height: 44 });
      const legacyCard = document.createElement('div');
      legacyCard.className = 'surface-composer-card';
      legacyCard.style.borderRadius = '20px';
      mockRect(legacyCard, { top: 680, left: 200, width: 240, height: 44 });
      legacyOuter.appendChild(legacyCard);

      document.body.append(collapsed.root, collapsedClamped.root, expanded.root, legacyOuter);

      // 1a. collectComposerParts()
      const parts = host.collectComposerParts();
      const collapsedPart = parts.find((p) => p.outer === collapsed.shell);
      const expandedPart = parts.find((p) => p.outer === expanded.shell);
      const legacyPart = parts.find((p) => p.card === legacyCard);

      expect(collapsedPart).toBeDefined();
      expect(collapsedPart).toMatchObject({
        outer: collapsed.shell,
        card: collapsed.card,
        floatingShell: true,
        floatingShelf: collapsed.shelf,
        floatingPresence: collapsed.presence,
      });

      expect(expandedPart).toBeDefined();
      expect(expandedPart).toMatchObject({
        outer: expanded.shell,
        card: expanded.card,
        floatingShell: true,
        floatingShelf: expanded.shelf,
        floatingPresence: expanded.presence,
      });

      expect(legacyPart).toBeDefined();
      expect(legacyPart!.isFloatingPill).toBe(true);
      expect(legacyPart!.floatingShell).toBeFalsy();
      expect(legacyPart!.floatingShelf ?? null).toBeNull();

      // 1b. collectSoftGlassTargets('primary')
      const targets = host.collectSoftGlassTargets('primary');

      const collapsedTarget = findTarget(targets, collapsed.shell);
      expect(collapsedTarget).toMatchObject({
        element: collapsed.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        disableSmoothHeight: true,
        isFloatingComposer: true,
        innerClearElement: collapsed.card,
        floatingShelfElement: collapsed.shelf,
        floatingPresenceElement: collapsed.presence,
        radiusPx: 22,
      });
      // NEVER double-target card!
      expect(findTarget(targets, collapsed.card)).toBeUndefined();

      // 42px-tall collapsed pill clamps 22px radius geometrically to height/2 = 21px
      expect(findTarget(targets, collapsedClamped.shell)).toMatchObject({
        element: collapsedClamped.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        disableSmoothHeight: true,
        isFloatingComposer: true,
        radiusPx: 21,
      });
      expect(findTarget(targets, collapsedClamped.card)).toBeUndefined();

      const expandedTarget = findTarget(targets, expanded.shell);
      expect(expandedTarget).toMatchObject({
        element: expanded.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        disableSmoothHeight: true,
        isFloatingComposer: true,
        innerClearElement: expanded.card,
        floatingShelfElement: expanded.shelf,
        floatingPresenceElement: expanded.presence,
        radiusPx: 18,
      });
      // NEVER double-target card or outer [data-testid="aux-pane-floating-composer"] wrapper!
      expect(findTarget(targets, expanded.card)).toBeUndefined();
      expect(findTarget(targets, expanded.wrapper)).toBeUndefined();

      // Legacy bare pill preserves card targeting with disableSmoothHeight: true
      const legacyTarget = findTarget(targets, legacyCard);
      expect(legacyTarget).toMatchObject({
        element: legacyCard,
        role: 'composer',
        mountMode: 'leaf-plate',
        disableSmoothHeight: true,
        radiusPx: 20,
      });
      expect(findTarget(targets, legacyOuter)).toBeUndefined();
    });

    it('dynamically re-samples radiusPx when data-has-status toggles between "true" (18px) and "false" (22px) with zero stale radius cache', () => {
      const floating = buildCollapsedFloatingComposer({
        hasStatus: 'true',
        radius: '18px',
        shellRect: { top: 800, left: 500, width: 280, height: 48 },
      });
      document.body.appendChild(floating.root);

      let targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, floating.shell)?.radiusPx).toBe(18);

      // Toggle data-has-status="false" and border-radius: 22px WITHOUT calling invalidateCache()
      floating.shell.setAttribute('data-has-status', 'false');
      floating.shell.style.borderRadius = '22px';
      targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, floating.shell)?.radiusPx).toBe(22);

      // Toggle back to data-has-status="true" and border-radius: 18px
      floating.shell.setAttribute('data-has-status', 'true');
      floating.shell.style.borderRadius = '18px';
      targets = host.collectSoftGlassTargets('primary');
      expect(findTarget(targets, floating.shell)?.radiusPx).toBe(18);
    });

    it('accepts Frame-0 floating composer inside .agy-floating-composer-presence[data-visible="true"] even at computed opacity: 0, rejects data-visible="false" + visibility: hidden, and strictly excludes owned & browser-hole traps', () => {
      // Frame-0 entering floating composer: data-visible="true" with opacity: 0!
      const frame0 = buildCollapsedFloatingComposer({
        visible: 'true',
        presenceOpacity: '0',
        radius: '22px',
        shellRect: { top: 820, left: 100, width: 236, height: 42 },
      });

      // Expanded Frame-0 entering: data-visible="true" with opacity: 0!
      const frame0Expanded = buildExpandedFloatingComposer({
        visible: 'true',
        presenceOpacity: '0',
        radius: '18px',
        shellRect: { top: 740, left: 400, width: 568, height: 112 },
      });

      // Hidden exiting floating composer: data-visible="false" + visibility: hidden -> REJECTED!
      const hiddenExit = buildCollapsedFloatingComposer({
        visible: 'false',
        presenceOpacity: '0',
        presenceVisibility: 'hidden',
        shellRect: { top: 820, left: 1020, width: 236, height: 42 },
      });

      // Owned trap
      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const ownedFloating = buildExpandedFloatingComposer({
        visible: 'true',
        shellRect: { top: 500, left: 100, width: 568, height: 112 },
      });
      ownedWrap.appendChild(ownedFloating.root);

      // Browser-hole trap
      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holeFloating = buildCollapsedFloatingComposer({
        visible: 'true',
        shellRect: { top: 500, left: 700, width: 236, height: 42 },
      });
      holeWrap.appendChild(holeFloating.root);

      document.body.append(
        frame0.root,
        frame0Expanded.root,
        hiddenExit.root,
        ownedWrap,
        holeWrap
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findTarget(targets, frame0.shell)).toMatchObject({
        role: 'composer',
        mountMode: 'leaf-plate',
        isFloatingComposer: true,
        floatingPresenceElement: frame0.presence,
      });
      expect(findTarget(targets, frame0Expanded.shell)).toMatchObject({
        role: 'composer',
        mountMode: 'leaf-plate',
        isFloatingComposer: true,
        floatingPresenceElement: frame0Expanded.presence,
      });

      expect(findTarget(targets, hiddenExit.shell)).toBeUndefined();
      expect(findTarget(targets, hiddenExit.card)).toBeUndefined();

      expect(findTarget(targets, ownedFloating.shell)).toBeUndefined();
      expect(findTarget(targets, ownedFloating.card)).toBeUndefined();
      expect(findTarget(targets, holeFloating.shell)).toBeUndefined();
      expect(findTarget(targets, holeFloating.card)).toBeUndefined();

      const parts = host.collectComposerParts();
      expect(parts.some((p) => p.outer === ownedFloating.shell || p.card === ownedFloating.card)).toBe(false);
      expect(parts.some((p) => p.outer === holeFloating.shell || p.card === holeFloating.card)).toBe(false);
    });
  });

  describe('2. collectFloatingComposerPresences(), collectImmediateStageFastTargets(), and hasPopupMutation()', () => {
    it('collectFloatingComposerPresences() collects valid presences (deduplicated) while strictly excluding owned & browser-hole traps', () => {
      const p1 = buildCollapsedFloatingComposer().presence!;
      const p2 = document.createElement('div');
      p2.className = 'agy-floating-composer-presence';

      const ownedP = document.createElement('div');
      ownedP.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
      ownedP.className = 'agy-floating-composer-presence';
      ownedP.setAttribute('data-apogee-owned', '1');

      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', 'true');
      const holeP = document.createElement('div');
      holeP.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
      holeP.className = 'agy-floating-composer-presence';
      hole.appendChild(holeP);

      document.body.append(p1, p2, ownedP, hole);

      const presences = host.collectFloatingComposerPresences();
      expect(presences).toHaveLength(2);
      expect(new Set(presences)).toEqual(new Set([p1, p2]));
      expect(presences).not.toContain(ownedP);
      expect(presences).not.toContain(holeP);
    });

    it('collectImmediateStageFastTargets() returns newly mounted presences in floatingPresences, excludes floating .surface-composer shells from composerOuters, includes docked composers, and stays strictly zero-reflow (0 getComputedStyle, 0 getBoundingClientRect)', () => {
      const container = document.createElement('div');
      const collapsed = buildCollapsedFloatingComposer();
      const expanded = buildExpandedFloatingComposer();

      const dockedComposer = document.createElement('div');
      dockedComposer.className = 'surface-composer';
      const dockedCard = document.createElement('div');
      dockedCard.className = 'surface-composer-card';
      dockedComposer.appendChild(dockedCard);

      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const ownedPresence = buildCollapsedFloatingComposer().root;
      ownedWrap.appendChild(ownedPresence);

      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holePresence = buildExpandedFloatingComposer().root;
      holeWrap.appendChild(holePresence);

      container.append(
        collapsed.root,
        expanded.root,
        dockedComposer,
        ownedWrap,
        holeWrap
      );
      document.body.appendChild(container);

      const gcsSpy = vi.spyOn(window, 'getComputedStyle');
      const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: container,
          addedNodes: [collapsed.root, expanded.root, dockedComposer, ownedWrap, holeWrap],
        }),
      ]);

      // Strictly ZERO reflows!
      expect(gcsSpy, '0 getComputedStyle calls in collectImmediateStageFastTargets').toHaveBeenCalledTimes(0);
      expect(elGbcrSpy, '0 Element.getBoundingClientRect calls').toHaveBeenCalledTimes(0);
      expect(htmlGbcrSpy, '0 HTMLElement.getBoundingClientRect calls').toHaveBeenCalledTimes(0);

      // Floating presences collected cleanly (excluding owned & browser-hole)
      expect(fast.floatingPresences).toBeDefined();
      expect(new Set(fast.floatingPresences)).toEqual(new Set([collapsed.presence, expanded.presence]));

      // Floating .surface-composer shells MUST be excluded from composerOuters; docked composer IS included!
      expect(fast.composerOuters).toContain(dockedComposer);
      expect(fast.composerOuters).not.toContain(collapsed.shell);
      expect(fast.composerOuters).not.toContain(expanded.shell);

      // Mode switch inside an ALREADY-mounted presence (adding expanded wrapper/shell directly)
      // MUST STILL exclude the floating .surface-composer from composerOuters with 0 reflows!
      const livePresence = document.createElement('div');
      livePresence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
      livePresence.className = 'agy-floating-composer-presence';
      const switchedExpanded = buildExpandedFloatingComposer({ withPresence: false });
      livePresence.appendChild(switchedExpanded.wrapper);
      document.body.appendChild(livePresence);

      const fastSwitch = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: livePresence,
          addedNodes: [switchedExpanded.wrapper],
        }),
      ]);
      expect(gcsSpy, '0 getComputedStyle on floating mode switch').toHaveBeenCalledTimes(0);
      expect(elGbcrSpy, '0 Element.getBoundingClientRect on floating mode switch').toHaveBeenCalledTimes(0);
      expect(htmlGbcrSpy, '0 HTMLElement.getBoundingClientRect on floating mode switch').toHaveBeenCalledTimes(0);
      expect(fastSwitch.composerOuters).not.toContain(switchedExpanded.shell);
    });

    it('hasPopupMutation() triggers on floating composer mount/unmount AND data-visible / data-mode / data-has-status attribute mutations on presence & floating wrapper while ignoring owned/unrelated mutations', () => {
      const hostWrap = document.createElement('div');
      const collapsed = buildCollapsedFloatingComposer();
      const expanded = buildExpandedFloatingComposer();
      hostWrap.append(collapsed.root, expanded.root);
      document.body.appendChild(hostWrap);

      // Mount / unmount of presence and floating wrapper (direct and nested inside a parent node)
      const fragmentWrap = document.createElement('div');
      const lazyFloating = buildCollapsedFloatingComposer();
      fragmentWrap.appendChild(lazyFloating.root);

      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: hostWrap, addedNodes: [collapsed.root] }),
        ]),
        'direct presence mount'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: hostWrap, addedNodes: [fragmentWrap] }),
        ]),
        'nested floating composer mount'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: hostWrap, removedNodes: [expanded.root] }),
        ]),
        'presence unmount'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'childList', target: expanded.presence!, removedNodes: [expanded.wrapper] }),
        ]),
        'floating wrapper unmount'
      ).toBe(true);

      // Attribute mutations on presence and floating wrapper
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: collapsed.presence!,
            attributeName: 'data-visible',
          }),
        ]),
        'presence data-visible mutation'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: expanded.wrapper,
            attributeName: 'data-mode',
          }),
        ]),
        'wrapper data-mode mutation'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: collapsed.shell,
            attributeName: 'data-has-status',
          }),
        ]),
        'collapsed shell data-has-status mutation'
      ).toBe(true);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: expanded.wrapper,
            attributeName: 'data-has-status',
          }),
        ]),
        'expanded wrapper data-has-status mutation'
      ).toBe(true);

      // Negative controls: owned floating wrapper & unrelated node/attr MUST NOT trigger
      const ownedFloating = buildCollapsedFloatingComposer();
      ownedFloating.presence!.setAttribute('data-apogee-owned', '1');
      document.body.appendChild(ownedFloating.root);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({
            type: 'attributes',
            target: ownedFloating.presence!,
            attributeName: 'data-visible',
          }),
        ]),
        'owned presence mutation ignored'
      ).toBe(false);

      const unrelated = document.createElement('div');
      document.body.appendChild(unrelated);
      expect(
        host.hasPopupMutation([
          makeMutationRecord({ type: 'attributes', target: unrelated, attributeName: 'data-visible' }),
        ]),
        'unrelated element data-visible ignored'
      ).toBe(false);
    });
  });

  describe('3. isAuxSplitTransitioning() contract, lazy mount, cache invalidation & traps', () => {
    it('returns true for maximizing/restoring/opening/closing on non-owned [data-testid="aux-pane-split"], false for absent/false/empty/owned/sidebar-split, and handles lazy mount + removal cleanly', () => {
      // 3a. Absent initially -> false
      expect(host.isAuxSplitTransitioning()).toBe(false);

      // 3b. [data-testid="sidebar-split"][data-split-transition] trap -> MUST be false!
      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');
      sidebarSplit.setAttribute('data-split-transition', 'opening');
      document.body.appendChild(sidebarSplit);
      expect(host.isAuxSplitTransitioning(), 'sidebar-split transition must return false').toBe(false);
      sidebarSplit.setAttribute('data-split-transition', 'maximizing');
      expect(host.isAuxSplitTransitioning(), 'sidebar-split maximizing must return false').toBe(false);

      // 3c. Owned [data-testid="aux-pane-split"] traps (both direct and ancestor-owned) -> MUST be false!
      const ownedAux = document.createElement('div');
      ownedAux.setAttribute('data-testid', 'aux-pane-split');
      ownedAux.setAttribute('data-apogee-owned', '1');
      ownedAux.setAttribute('data-split-transition', 'maximizing');
      const ownedAncestorWrap = document.createElement('div');
      ownedAncestorWrap.setAttribute('data-apogee-owned', '1');
      const ancestorOwnedAux = document.createElement('div');
      ancestorOwnedAux.setAttribute('data-testid', 'aux-pane-split');
      ancestorOwnedAux.setAttribute('data-split-transition', 'opening');
      ownedAncestorWrap.appendChild(ancestorOwnedAux);
      document.body.append(ownedAux, ownedAncestorWrap);
      expect(host.isAuxSplitTransitioning(), 'owned aux-pane-split traps must return false').toBe(false);

      // 3d. Lazily mount real [data-testid="aux-pane-split"] AFTER previous false calls (NO invalidateCache!)
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      document.body.appendChild(auxSplit);

      // Absent / empty / "false" -> false
      expect(host.isAuxSplitTransitioning(), 'absent data-split-transition -> false').toBe(false);
      auxSplit.setAttribute('data-split-transition', '');
      expect(host.isAuxSplitTransitioning(), 'empty data-split-transition -> false').toBe(false);
      auxSplit.setAttribute('data-split-transition', 'false');
      expect(host.isAuxSplitTransitioning(), 'data-split-transition="false" -> false').toBe(false);

      // All 4 active transition values -> true
      for (const state of ['maximizing', 'restoring', 'opening', 'closing'] as const) {
        auxSplit.setAttribute('data-split-transition', state);
        expect(host.isAuxSplitTransitioning(), `data-split-transition="${state}" -> true`).toBe(true);
      }

      // 3e. Detach auxSplit while attribute is STILL "closing" -> MUST immediately return false!
      auxSplit.remove();
      expect(host.isAuxSplitTransitioning(), 'removed aux-pane-split must not stay stuck true').toBe(false);

      // 3f. Re-mount a fresh auxSplit and verify invalidateCache() + live transitions work cleanly
      const auxSplit2 = document.createElement('div');
      auxSplit2.setAttribute('data-testid', 'aux-pane-split');
      auxSplit2.setAttribute('data-split-transition', 'maximizing');
      document.body.appendChild(auxSplit2);
      host.invalidateCache();
      expect(host.isAuxSplitTransitioning(), 'new aux-pane-split after invalidateCache -> true').toBe(true);
      auxSplit2.removeAttribute('data-split-transition');
      expect(host.isAuxSplitTransitioning(), 'removed attribute -> false').toBe(false);
    });
  });

  describe('4. getLayoutObservationRoots() deduplication & getRegionAResizeTargets() aux-pane-split isolation', () => {
    it('deduplicates ancestor/descendant overlap in getLayoutObservationRoots() when .agy-sheet contains [data-testid="aux-pane-split"] and strictly excludes nested [data-main-content-header] inside aux-pane-split from getRegionAResizeTargets()', () => {
      const insetShell = document.createElement('div');
      insetShell.className = 'agy-inset-shell';

      const sidebarSplit = document.createElement('div');
      sidebarSplit.setAttribute('data-testid', 'sidebar-split');

      const topTitlebar = document.createElement('div');
      topTitlebar.setAttribute('data-main-content-header', 'true');

      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');

      // Nested pane header INSIDE aux-pane-split!
      const nestedAuxHeader = document.createElement('div');
      nestedAuxHeader.setAttribute('data-main-content-header', 'true');
      const nestedAuxHeaderBare = document.createElement('div');
      nestedAuxHeaderBare.setAttribute('data-main-content-header', '');
      auxSplit.append(nestedAuxHeader, nestedAuxHeaderBare);

      // Owned decoy header & sheet
      const ownedHeader = document.createElement('div');
      ownedHeader.setAttribute('data-main-content-header', 'true');
      ownedHeader.setAttribute('data-apogee-owned', '1');

      sheet.appendChild(auxSplit);
      insetShell.append(sidebarSplit, topTitlebar, sheet, ownedHeader);
      document.body.appendChild(insetShell);

      // 4a. getLayoutObservationRoots() MUST have ZERO ancestor/descendant overlap!
      const roots = host.getLayoutObservationRoots();
      expect(roots.length).toBeGreaterThan(0);

      for (let i = 0; i < roots.length; i += 1) {
        for (let j = i + 1; j < roots.length; j += 1) {
          expect(
            roots[i].contains(roots[j]),
            `overlap: roots[${i}] (${roots[i].className || roots[i].getAttribute('data-testid')}) contains roots[${j}]`
          ).toBe(false);
          expect(
            roots[j].contains(roots[i]),
            `overlap: roots[${j}] (${roots[j].className || roots[j].getAttribute('data-testid')}) contains roots[${i}]`
          ).toBe(false);
        }
      }
      // Specifically: NEVER both sheet AND its descendant auxSplit!
      expect(roots.includes(sheet) && roots.includes(auxSplit)).toBe(false);
      // Every key layout container MUST be covered by at least one returned observation root
      expect(roots.some((r) => r === auxSplit || r.contains(auxSplit))).toBe(true);
      expect(roots.some((r) => r === sidebarSplit || r.contains(sidebarSplit))).toBe(true);
      expect(roots.some((r) => r === topTitlebar || r.contains(topTitlebar))).toBe(true);
      expect(roots).not.toContain(ownedHeader);

      // Also test nested reverse chain: sidebarSplit > sheet > auxSplit
      const deepRoot = document.createElement('div');
      deepRoot.setAttribute('data-testid', 'sidebar-split');
      const innerSheet = document.createElement('div');
      innerSheet.className = 'agy-sheet';
      const innerAux = document.createElement('div');
      innerAux.setAttribute('data-testid', 'aux-pane-split');
      innerSheet.appendChild(innerAux);
      deepRoot.appendChild(innerSheet);
      document.body.replaceChildren(deepRoot);
      host.invalidateCache();

      const nestedRoots = host.getLayoutObservationRoots();
      for (let i = 0; i < nestedRoots.length; i += 1) {
        for (let j = i + 1; j < nestedRoots.length; j += 1) {
          expect(nestedRoots[i].contains(nestedRoots[j])).toBe(false);
          expect(nestedRoots[j].contains(nestedRoots[i])).toBe(false);
        }
      }
      expect(nestedRoots.some((r) => r === innerAux || r.contains(innerAux))).toBe(true);

      // 4b. Restore first hierarchy and test getRegionAResizeTargets()
      document.body.replaceChildren(insetShell);
      host.invalidateCache();

      const regionATargets = host.getRegionAResizeTargets();
      expect(regionATargets, 'includes top-level titlebar outside aux-pane-split').toContain(topTitlebar);
      expect(regionATargets, 'excludes [data-main-content-header="true"] inside aux-pane-split').not.toContain(
        nestedAuxHeader
      );
      expect(regionATargets, 'excludes bare [data-main-content-header] inside aux-pane-split').not.toContain(
        nestedAuxHeaderBare
      );
      expect(regionATargets, 'excludes aux-pane-split itself').not.toContain(auxSplit);
      expect(regionATargets, 'excludes owned header').not.toContain(ownedHeader);
    });
  });

  describe('5. Subtree-pruning collectStageScrimOverlays() & isStreamingTextMutationTarget()', () => {
    it('collects valid absolute/sticky gradient scrims across main/side/tiling/viewport roots while pruning entire .monaco-editor (200 decoy spans -> 0 getComputedStyle calls), pre, code, .rendered-markdown, .surface-composer, modal, owned, and browser-hole subtrees', () => {
      const mainBody = document.createElement('div');
      mainBody.setAttribute('data-main-content-body', 'true');
      const mainScrim = makeScrim(700, 40, 'absolute');

      const convVp = document.createElement('div');
      convVp.setAttribute('data-testid', 'autoscroll-viewport');
      const vpScrim = makeScrim(680, 32, 'sticky');
      convVp.appendChild(vpScrim);

      const sideBody = document.createElement('div');
      sideBody.setAttribute('data-side-panel-body', '');
      const sideScrim = makeScrim(420, 32, 'absolute');
      // Also mount a .monaco-editor diff viewer inside side-panel-body (200 decoy spans!)
      const sideMonaco = document.createElement('div');
      sideMonaco.className = 'monaco-editor';
      const sideMonacoDescendants = new Set<Element>();
      for (let i = 0; i < 200; i += 1) {
        const s = document.createElement('span');
        sideMonaco.appendChild(s);
        sideMonacoDescendants.add(s);
      }
      sideBody.append(sideScrim, sideMonaco);

      const tilingPane = document.createElement('div');
      tilingPane.setAttribute('data-tiling-pane', '');
      const tilingScrim = makeScrim(320, 28, 'sticky');
      tilingPane.appendChild(tilingScrim);

      // Pruned subtree 1: .monaco-editor with 200 empty <span> decoys + empty gradient scrim decoy!
      const monaco = document.createElement('div');
      monaco.className = 'monaco-editor';
      const monacoLines = document.createElement('div');
      monacoLines.className = 'view-lines';
      const monacoDescendants = new Set<Element>([monacoLines]);
      for (let i = 0; i < 200; i += 1) {
        const span = document.createElement('span');
        monacoLines.appendChild(span);
        monacoDescendants.add(span);
      }
      const monacoGradientDecoy = makeScrim(500, 30, 'absolute');
      monaco.append(monacoLines, monacoGradientDecoy);
      monacoDescendants.add(monacoGradientDecoy);

      // Pruned subtrees 2..8: pre, code, .rendered-markdown, .surface-composer, modal, owned, browser-hole
      const pre = document.createElement('pre');
      const preDecoy = makeScrim(400, 24);
      pre.appendChild(preDecoy);

      const code = document.createElement('code');
      const codeDecoy = makeScrim(400, 24);
      code.appendChild(codeDecoy);

      const markdown = document.createElement('div');
      markdown.className = 'rendered-markdown';
      const mdDecoy = makeScrim(400, 24);
      markdown.appendChild(mdDecoy);

      const composer = document.createElement('div');
      composer.className = 'surface-composer';
      const composerDecoy = makeScrim(400, 24);
      composer.appendChild(composerDecoy);

      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      const modalDecoy = makeScrim(400, 24);
      modal.appendChild(modalDecoy);

      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      const ownedDecoy = makeScrim(400, 24);
      owned.appendChild(ownedDecoy);

      const browserHole = document.createElement('div');
      browserHole.setAttribute('data-browser-hole', 'true');
      const holeDecoy = makeScrim(400, 24);
      browserHole.appendChild(holeDecoy);

      mainBody.append(
        mainScrim,
        convVp,
        monaco,
        pre,
        code,
        markdown,
        composer,
        modal,
        owned,
        browserHole
      );
      document.body.append(mainBody, sideBody, tilingPane);

      // Spy on getComputedStyle and record EVERY element inspected
      const styledElements: Element[] = [];
      const origGcs = window.getComputedStyle.bind(window);
      const gcsSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
        styledElements.push(el);
        return origGcs(el, pseudo);
      });

      const scrims = host.collectStageScrimOverlays();

      // All 4 valid scrims collected (deduplicated)
      expect(scrims).toHaveLength(4);
      expect(new Set(scrims)).toEqual(new Set([mainScrim, vpScrim, sideScrim, tilingScrim]));

      // ZERO decoys from any pruned subtree collected
      for (const decoy of [
        monacoGradientDecoy,
        preDecoy,
        codeDecoy,
        mdDecoy,
        composerDecoy,
        modalDecoy,
        ownedDecoy,
        holeDecoy,
      ]) {
        expect(scrims).not.toContain(decoy);
      }

      // CRITICAL PERFORMANCE PROOF: getComputedStyle MUST be called 0 times on ALL 200+ .monaco-editor descendants
      // AND 0 times on decoys inside pre / code / .rendered-markdown / .surface-composer / modal / owned / browser-hole!
      const styledMonacoDescendants = styledElements.filter(
        (el) => monacoDescendants.has(el) || sideMonacoDescendants.has(el)
      );
      expect(
        styledMonacoDescendants,
        '0 getComputedStyle calls on any .monaco-editor descendant (400 decoy spans across main & side diff + gradient decoy)'
      ).toHaveLength(0);

      for (const [name, decoy] of [
        ['preDecoy', preDecoy],
        ['codeDecoy', codeDecoy],
        ['mdDecoy', mdDecoy],
        ['composerDecoy', composerDecoy],
        ['modalDecoy', modalDecoy],
        ['ownedDecoy', ownedDecoy],
        ['holeDecoy', holeDecoy],
      ] as const) {
        expect(
          styledElements.includes(decoy),
          `0 getComputedStyle calls on pruned ${name}`
        ).toBe(false);
      }

      gcsSpy.mockRestore();
    });

    it('isStreamingTextMutationTarget() returns true for elements and text nodes inside .monaco-editor, .rendered-markdown, pre, and code, and false for null or layout/chrome nodes', () => {
      const monaco = document.createElement('div');
      monaco.className = 'monaco-editor';
      const monacoLine = document.createElement('span');
      const monacoText = document.createTextNode('const x = 42;');
      monacoLine.appendChild(monacoText);
      monaco.appendChild(monacoLine);

      const md = document.createElement('div');
      md.className = 'rendered-markdown';
      const mdP = document.createElement('p');
      const mdText = document.createTextNode('Streaming reply...');
      mdP.appendChild(mdText);
      md.appendChild(mdP);

      const pre = document.createElement('pre');
      const preSpan = document.createElement('span');
      const preText = document.createTextNode('diff --git a/x b/x');
      preSpan.appendChild(preText);
      pre.appendChild(preSpan);

      const code = document.createElement('code');
      const codeText = document.createTextNode('inline_fn()');
      code.appendChild(codeText);

      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';
      const plainText = document.createTextNode('Regular chrome label');
      sheet.appendChild(plainText);

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');

      document.body.append(monaco, md, pre, code, sheet, auxSplit);

      // Positive checks (container itself, nested element, and nested Text node)
      expect(host.isStreamingTextMutationTarget(monaco)).toBe(true);
      expect(host.isStreamingTextMutationTarget(monacoLine)).toBe(true);
      expect(host.isStreamingTextMutationTarget(monacoText)).toBe(true);

      expect(host.isStreamingTextMutationTarget(md)).toBe(true);
      expect(host.isStreamingTextMutationTarget(mdP)).toBe(true);
      expect(host.isStreamingTextMutationTarget(mdText)).toBe(true);

      expect(host.isStreamingTextMutationTarget(pre)).toBe(true);
      expect(host.isStreamingTextMutationTarget(preSpan)).toBe(true);
      expect(host.isStreamingTextMutationTarget(preText)).toBe(true);

      expect(host.isStreamingTextMutationTarget(code)).toBe(true);
      expect(host.isStreamingTextMutationTarget(codeText)).toBe(true);

      // Negative checks
      expect(host.isStreamingTextMutationTarget(null)).toBe(false);
      expect(host.isStreamingTextMutationTarget(sheet)).toBe(false);
      expect(host.isStreamingTextMutationTarget(plainText)).toBe(false);
      expect(host.isStreamingTextMutationTarget(auxSplit)).toBe(false);
      expect(host.isStreamingTextMutationTarget(document.body)).toBe(false);
      expect(host.isStreamingTextMutationTarget(document.createTextNode('detached'))).toBe(false);
    });
  });
});
