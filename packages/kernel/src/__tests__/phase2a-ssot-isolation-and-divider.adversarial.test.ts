import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter } from '../host-adapter';
import { makeMutationRecord, mockRect } from './_harness';

function poisonElement(el: HTMLElement, method: 'matches' | 'closest' | 'getAttribute' = 'closest'): void {
  Object.defineProperty(el, method, {
    configurable: true,
    value: () => {
      throw new TypeError(`Poisoned DOM node threw in ${method}()`);
    },
  });
}

describe('Phase 2A Adversarial: HostAdapter SSOT (A-3), Shared Fast/Full Predicates & Granular Isolation (A-2), and Split Divider Lifecycle (Q1)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.body.replaceChildren();
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 960 });
    host = new HostAdapter(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  // =========================================================================
  // A-3: Canonical Popup-Phase, Dialog-Closed, Faded-Out & Observed Attrs SSOT
  // =========================================================================

  describe('A-3: Canonical evaluatePopupPhase, isDialogClosed, isElementFadedOut & getObservedHostAttributes', () => {
    it('evaluatePopupPhase handles null/undefined, starting/ending/steady, instant flags, rapid reopen with data-ending-style, and Floating UI pre-positioner opacity<=0.005', () => {
      expect(host.evaluatePopupPhase(null)).toEqual({
        phase: 'steady',
        instant: false,
        reopening: false,
        prePosition: false,
      });
      expect(host.evaluatePopupPhase(undefined)).toEqual({
        phase: 'steady',
        instant: false,
        reopening: false,
        prePosition: false,
      });

      const popup = document.createElement('div');
      popup.setAttribute('role', 'menu');
      document.body.appendChild(popup);

      // Default steady
      expect(host.evaluatePopupPhase(popup)).toEqual({
        phase: 'steady',
        instant: false,
        reopening: false,
        prePosition: false,
      });

      // data-starting-style="" and ="true" -> starting; ="false" -> steady
      popup.setAttribute('data-starting-style', '');
      expect(host.evaluatePopupPhase(popup).phase).toBe('starting');
      popup.setAttribute('data-starting-style', 'false');
      expect(host.evaluatePopupPhase(popup).phase).toBe('steady');
      popup.removeAttribute('data-starting-style');

      // data-ending-style="" -> ending; ="false" -> steady
      popup.setAttribute('data-ending-style', '');
      expect(host.evaluatePopupPhase(popup).phase).toBe('ending');
      popup.setAttribute('data-ending-style', 'false');
      expect(host.evaluatePopupPhase(popup).phase).toBe('steady');

      // Rapid reopen: data-open="" + data-ending-style="" (no data-closed, not data-state="closed") -> starting + reopening=true
      popup.setAttribute('data-open', '');
      popup.setAttribute('data-ending-style', '');
      expect(host.evaluatePopupPhase(popup)).toEqual({
        phase: 'starting',
        instant: false,
        reopening: true,
        prePosition: false,
      });

      // Adding data-closed="" or data-state="closed" flips reopening off -> ending
      popup.setAttribute('data-closed', '');
      expect(host.evaluatePopupPhase(popup)).toEqual({
        phase: 'ending',
        instant: false,
        reopening: false,
        prePosition: false,
      });
      popup.removeAttribute('data-closed');
      popup.setAttribute('data-state', 'closed');
      expect(host.evaluatePopupPhase(popup)).toEqual({
        phase: 'ending',
        instant: false,
        reopening: false,
        prePosition: false,
      });

      // data-instant="" -> instant=true; ="false" -> instant=false
      popup.removeAttribute('data-state');
      popup.removeAttribute('data-ending-style');
      popup.setAttribute('data-instant', '');
      expect(host.evaluatePopupPhase(popup).instant).toBe(true);
      popup.setAttribute('data-instant', 'false');
      expect(host.evaluatePopupPhase(popup).instant).toBe(false);
      popup.removeAttribute('data-instant');

      // Floating UI <Positioner role="presentation" data-open style="opacity: 0"> holds starting
      const positioner = document.createElement('div');
      positioner.setAttribute('role', 'presentation');
      positioner.setAttribute('data-open', '');
      positioner.style.opacity = '0';
      const innerMenu = document.createElement('div');
      innerMenu.setAttribute('role', 'menu');
      positioner.appendChild(innerMenu);
      document.body.appendChild(positioner);

      expect(host.evaluatePopupPhase(innerMenu)).toEqual({
        phase: 'starting',
        instant: false,
        reopening: false,
        prePosition: true,
      });

      // Opacity > 0.005 -> steady
      positioner.style.opacity = '0.2';
      expect(host.evaluatePopupPhase(innerMenu)).toEqual({
        phase: 'steady',
        instant: false,
        reopening: false,
        prePosition: false,
      });

      // Positioner with opacity 0.004 but inner data-open="false" -> NOT prePosition
      positioner.style.opacity = '0.004';
      innerMenu.setAttribute('data-open', 'false');
      expect(host.evaluatePopupPhase(innerMenu).prePosition).toBe(false);
      expect(host.evaluatePopupPhase(innerMenu).phase).toBe('steady');
    });

    it('isDialogClosed checks self and enclosing dialog/alertdialog/modal-shell ancestors while ignoring unrelated non-dialog wrappers', () => {
      expect(host.isDialogClosed(null)).toBe(true);
      expect(host.isDialogClosed(undefined)).toBe(true);

      const nonDialogWrapper = document.createElement('div');
      nonDialogWrapper.setAttribute('data-closed', 'true');
      const modalShell = document.createElement('div');
      modalShell.setAttribute('data-modal-shell', '');
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.className = 'agy-dialog';
      modalShell.appendChild(dialog);
      nonDialogWrapper.appendChild(modalShell);
      document.body.appendChild(nonDialogWrapper);

      // Unrelated wrapper's data-closed MUST NOT mark dialog closed
      expect(host.isDialogClosed(dialog)).toBe(false);

      // Self closed variants
      dialog.hidden = true;
      expect(host.isDialogClosed(dialog)).toBe(true);
      dialog.hidden = false;

      dialog.setAttribute('data-closed', '');
      expect(host.isDialogClosed(dialog)).toBe(true);
      dialog.setAttribute('data-closed', 'false');
      expect(host.isDialogClosed(dialog)).toBe(false);

      dialog.setAttribute('data-state', 'closed');
      expect(host.isDialogClosed(dialog)).toBe(true);
      dialog.setAttribute('data-state', 'open');
      expect(host.isDialogClosed(dialog)).toBe(false);

      // Enclosing [data-modal-shell] closed -> true
      modalShell.setAttribute('data-closed', 'true');
      expect(host.isDialogClosed(dialog)).toBe(true);
      modalShell.setAttribute('data-closed', 'false');
      expect(host.isDialogClosed(dialog)).toBe(false);
      modalShell.setAttribute('data-state', 'closed');
      expect(host.isDialogClosed(dialog)).toBe(true);
    });

    it('isElementFadedOut mirrors faded-out detection cleanly and avoids self-lock on managed floating-button hosts', () => {
      expect(host.isElementFadedOut(null)).toBe(true);
      expect(host.isElementFadedOut(undefined)).toBe(true);

      const detached = document.createElement('button');
      expect(host.isElementFadedOut(detached)).toBe(true);

      const btn = document.createElement('button');
      document.body.appendChild(btn);
      expect(host.isElementFadedOut(btn)).toBe(false);

      btn.classList.add('opacity-0');
      expect(host.isElementFadedOut(btn)).toBe(true);
      btn.classList.remove('opacity-0');

      btn.classList.add('pointer-events-none');
      expect(host.isElementFadedOut(btn)).toBe(true);
      btn.classList.remove('pointer-events-none');

      btn.style.opacity = '0.02';
      expect(host.isElementFadedOut(btn)).toBe(true);
      btn.style.opacity = '1';
      expect(host.isElementFadedOut(btn)).toBe(false);

      // Managed floating-button skips computed-opacity self-lock while still honoring class/inline
      btn.setAttribute('data-apogee-glass-role', 'floating-button');
      vi.spyOn(window, 'getComputedStyle').mockReturnValue({ opacity: '0' } as CSSStyleDeclaration);
      expect(host.isElementFadedOut(btn)).toBe(false);
      btn.classList.add('opacity-0');
      expect(host.isElementFadedOut(btn)).toBe(true);
    });

    it('getObservedHostAttributes exposes all canonical observation attribute groups without gaps', () => {
      const attrs = host.getObservedHostAttributes();
      expect(attrs.layout).toEqual(
        expect.arrayContaining([
          'data-sidebar-closed',
          'data-side-panel-docked',
          'data-side-panel-maximized',
          'data-split-transition',
          'data-split-overlaid',
          'data-has-browser-hole',
          'data-browser-hole',
          'data-starting-style',
          'data-ending-style',
          'data-instant',
          'data-open',
          'data-closed',
          'data-state',
        ])
      );
      expect(attrs.portal).toEqual(
        expect.arrayContaining(['data-open', 'data-closed', 'data-starting-style', 'data-ending-style', 'data-instant', 'style'])
      );
      expect(attrs.browserHole).toEqual(['data-has-browser-hole', 'data-browser-hole']);
      expect(attrs.splitTransition).toEqual(['data-split-transition', 'data-split-overlaid']);
      expect(attrs.sidePanelState).toEqual(['data-side-panel-maximized', 'data-side-panel-docked']);
      expect(attrs.floatingButton).toEqual(['class', 'style', 'hidden']);
      expect(attrs.theme).toEqual(['class', 'data-theme']);
    });
  });

  // =========================================================================
  // A-2: Shared Fast/Full Predicates (0 getComputedStyle in Fast-Path) & Error Isolation
  // =========================================================================

  describe('A-2: Fast-Path / Full-Path Predicate Parity & Granular Error Isolation', () => {
    it('keeps collectImmediateStageFastTargets strictly zero-getComputedStyle while matching full collectors across shared categories', () => {
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', 'true');
      const stickyWrap = document.createElement('div');
      stickyWrap.className = 'sticky top-0';
      const stickyHeader = document.createElement('div');
      stickyHeader.className = 'bg-background sticky top-0';
      const stickyInner = document.createElement('div');
      stickyInner.className = 'bg-background';
      stickyHeader.appendChild(stickyInner);
      stickyWrap.appendChild(stickyHeader);

      const diffBg = document.createElement('div');
      diffBg.className = 'bg-background';

      const holeWrap = document.createElement('div');
      holeWrap.className = 'browser-hole-ancestor';
      holeWrap.setAttribute('data-has-browser-hole', 'true');
      const normalToolbar = document.createElement('div');
      const inlineAbsOverlay = document.createElement('div');
      inlineAbsOverlay.style.position = 'absolute';
      const computedAbsOverlay = document.createElement('div');
      computedAbsOverlay.className = 'computed-abs-only';
      holeWrap.append(normalToolbar, inlineAbsOverlay, computedAbsOverlay);

      const toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-slot', 'toggle-group');
      const settingsModal = document.createElement('div');
      settingsModal.className = 'settings-modal-container';
      const settingsToggle = document.createElement('div');
      settingsToggle.setAttribute('data-slot', 'toggle-group');
      settingsModal.appendChild(settingsToggle);

      sidePanelBody.append(stickyWrap, diffBg, holeWrap, toggleGroup, settingsModal);
      document.body.appendChild(sidePanelBody);

      const csSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
        if ((el as HTMLElement).classList.contains('computed-abs-only')) {
          return { position: 'absolute', display: 'block', visibility: 'visible', opacity: '1' } as CSSStyleDeclaration;
        }
        return { position: 'static', display: 'block', visibility: 'visible', opacity: '1' } as CSSStyleDeclaration;
      });

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [sidePanelBody] as unknown as NodeList }),
      ]);

      // STRICT INVARIANT: Fast-path MUST make 0 getComputedStyle calls!
      expect(csSpy).toHaveBeenCalledTimes(0);

      expect(fast.reviewStickyWraps).toEqual([stickyWrap]);
      expect(fast.reviewStickyHeaders).toEqual([stickyHeader]);
      expect(fast.reviewStickyInners).toEqual([stickyInner]);
      expect(fast.stageClear).toContain(diffBg);
      expect(fast.stageClear).not.toContain(stickyHeader);
      expect(fast.stageClear).not.toContain(stickyInner);
      expect(fast.stageClear).toContain(normalToolbar);
      expect(fast.stageClear).not.toContain(inlineAbsOverlay);
      expect(fast.toggleGroups).toEqual([toggleGroup]);
      expect(fast.toggleGroups).not.toContain(settingsToggle);

      // Full collectors share identical classification AND additionally honor computed position: absolute
      const fullSticky = host.collectSidePanelStickyHeaders();
      expect(fullSticky).toEqual({
        wraps: [stickyWrap],
        headers: [stickyHeader],
        inners: [stickyInner],
      });

      const fullClear = host.collectCanvasBackdropClearTargets('primary');
      expect(fullClear).toContain(normalToolbar);
      expect(fullClear).not.toContain(inlineAbsOverlay);
      expect(fullClear).not.toContain(computedAbsOverlay);
      expect(fullClear).toContain(diffBg);
      expect(fullClear).not.toContain(stickyHeader);

      const fullCodeChrome = host.collectCodeBlockChrome();
      expect(fullCodeChrome.toggleGroups).toEqual([toggleGroup]);
    });

    it('isolates throwing DOM nodes per category and per element in collectSoftGlassTargets (primary + sub-panel), collectPopupFadeHosts, and collectImmediateStageFastTargets without dropping remaining valid targets', () => {
      // 1. Primary collectSoftGlassTargets: poison composer #1 & bubble #1 -> valid composer #2, bubble #2, menu, dialog, floating-button MUST ALL still collect!
      const badComposer = document.createElement('div');
      badComposer.className = 'surface-composer-card';
      mockRect(badComposer, { top: 700, left: 300, width: 500, height: 80 });
      poisonElement(badComposer, 'closest');

      const goodComposer = document.createElement('div');
      goodComposer.className = 'surface-composer-card';
      mockRect(goodComposer, { top: 800, left: 300, width: 500, height: 80 });

      const badBubble = document.createElement('div');
      badBubble.setAttribute('data-testid', 'user-message-bubble');
      badBubble.textContent = 'bad';
      mockRect(badBubble, { top: 200, left: 400, width: 300, height: 48 });
      poisonElement(badBubble, 'closest');

      const goodBubble = document.createElement('div');
      goodBubble.setAttribute('data-testid', 'user-message-bubble');
      goodBubble.textContent = 'good';
      mockRect(goodBubble, { top: 260, left: 400, width: 300, height: 48 });

      const goodMenu = document.createElement('div');
      goodMenu.setAttribute('role', 'menu');
      goodMenu.className = 'agy-overlay';
      goodMenu.setAttribute('data-open', '');
      mockRect(goodMenu, { top: 100, left: 100, width: 200, height: 180 });

      const goodDialog = document.createElement('div');
      goodDialog.setAttribute('role', 'dialog');
      goodDialog.className = 'agy-dialog';
      mockRect(goodDialog, { top: 150, left: 450, width: 420, height: 280 });

      const goodFloatBtn = document.createElement('button');
      goodFloatBtn.className = 'agy-scroll-bottom';
      mockRect(goodFloatBtn, { top: 720, left: 820, width: 36, height: 36 });

      document.body.append(
        badComposer,
        goodComposer,
        badBubble,
        goodBubble,
        goodMenu,
        goodDialog,
        goodFloatBtn
      );

      expect(host.getCollectorErrorCount()).toBe(0);
      const primaryTargets = host.collectSoftGlassTargets('primary');
      const primaryEls = primaryTargets.map((t) => t.element);
      expect(primaryEls).toContain(goodComposer);
      expect(primaryEls).toContain(goodBubble);
      expect(primaryEls).toContain(goodMenu);
      expect(primaryEls).toContain(goodDialog);
      expect(primaryEls).toContain(goodFloatBtn);
      expect(primaryEls).not.toContain(badComposer);
      expect(primaryEls).not.toContain(badBubble);
      expect(host.getCollectorErrorCount()).toBeGreaterThanOrEqual(2);
      expect(host.inspectDiagnostics('primary').collectorErrorCount).toBe(
        host.getCollectorErrorCount()
      );

      // 2. collectPopupFadeHosts: poison overview host -> menu MUST still be collected!
      const badOverview = document.createElement('div');
      badOverview.setAttribute('data-testid', 'overview-panel-host-overlay');
      badOverview.setAttribute('data-open', '');
      mockRect(badOverview, { top: 46, left: 900, width: 340, height: 400 });
      poisonElement(badOverview, 'closest');
      document.body.appendChild(badOverview);

      const errBeforeFade = host.getCollectorErrorCount();
      const fadeHosts = host.collectPopupFadeHosts();
      expect(fadeHosts.map((d) => d.element)).toContain(goodMenu);
      expect(fadeHosts.map((d) => d.element)).not.toContain(badOverview);
      expect(host.getCollectorErrorCount()).toBeGreaterThan(errBeforeFade);

      // 3. sub-panel collectSoftGlassTargets: poison card #1 -> card #2 and #jump-latest survive!
      document.body.replaceChildren();
      const board = document.createElement('div');
      board.id = 'board';
      const badSwarmCard = document.createElement('div');
      badSwarmCard.className = 'o2-goal';
      mockRect(badSwarmCard, { top: 60, left: 20, width: 300, height: 100 });
      poisonElement(badSwarmCard, 'closest');

      const goodSwarmCard = document.createElement('div');
      goodSwarmCard.className = 'o2-card';
      mockRect(goodSwarmCard, { top: 180, left: 20, width: 300, height: 100 });

      const jumpBtn = document.createElement('button');
      jumpBtn.id = 'jump-latest';
      mockRect(jumpBtn, { top: 500, left: 120, width: 100, height: 32 });

      board.append(badSwarmCard, goodSwarmCard, jumpBtn);
      document.body.appendChild(board);

      const errBeforeSub = host.getCollectorErrorCount();
      const subTargets = host.collectSoftGlassTargets('sub-panel');
      expect(subTargets.map((t) => t.element)).toEqual([goodSwarmCard, jumpBtn]);
      expect(host.getCollectorErrorCount()).toBeGreaterThan(errBeforeSub);

      // 4. collectImmediateStageFastTargets: poison record[0] node -> record[1] valid targets STILL collected!
      document.body.replaceChildren();
      const badRoot = document.createElement('div');
      document.body.appendChild(badRoot);
      poisonElement(badRoot, 'closest');

      const goodViewport = document.createElement('div');
      goodViewport.setAttribute('data-testid', 'autoscroll-viewport');
      const goodToggle = document.createElement('div');
      goodToggle.setAttribute('data-slot', 'toggle-group');
      goodViewport.appendChild(goodToggle);
      document.body.appendChild(goodViewport);

      const errBeforeFast = host.getCollectorErrorCount();
      const fastTargets = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [badRoot] as unknown as NodeList }),
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [goodViewport] as unknown as NodeList }),
      ]);
      expect(fastTargets.convViewports).toEqual([goodViewport]);
      expect(fastTargets.backdropUnlock).toEqual([goodViewport]);
      expect(fastTargets.toggleGroups).toEqual([goodToggle]);
      expect(host.getCollectorErrorCount()).toBeGreaterThan(errBeforeFast);
    });

    it('fails closed on poisoned root inside owned/detached subtrees in collectImmediateStageFastTargets, isolates poisoned siblings inside addedNodes, isolates hasPopupMutation per record, and enforces fast/full parity on noBgTransition & backdropUnlock', () => {
      // 1. Fail-closed root guard: detached root with poisoned .closest() wrapping a valid child MUST NOT leak child or cascade errors!
      const detachedPoisonRoot = document.createElement('div');
      const leakedChild = document.createElement('div');
      leakedChild.setAttribute('data-testid', 'autoscroll-viewport');
      detachedPoisonRoot.appendChild(leakedChild);
      poisonElement(detachedPoisonRoot, 'closest');

      // Also poison an owned subtree root's child (connected inside [data-apogee-owned="1"])
      const ownedContainer = document.createElement('div');
      ownedContainer.setAttribute('data-apogee-owned', '1');
      const ownedPoisonRoot = document.createElement('div');
      const ownedInnerViewport = document.createElement('div');
      ownedInnerViewport.setAttribute('data-testid', 'autoscroll-viewport');
      ownedPoisonRoot.appendChild(ownedInnerViewport);
      ownedContainer.appendChild(ownedPoisonRoot);
      document.body.appendChild(ownedContainer);
      poisonElement(ownedPoisonRoot, 'closest');

      // Sibling valid node inside the SAME MutationRecord.addedNodes array
      const validSiblingViewport = document.createElement('div');
      validSiblingViewport.setAttribute('data-testid', 'autoscroll-viewport');
      document.body.appendChild(validSiblingViewport);

      const errBeforeFailClosed = host.getCollectorErrorCount();
      const fastRes = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [
            detachedPoisonRoot,
            ownedPoisonRoot,
            validSiblingViewport,
          ] as unknown as NodeList,
        }),
      ]);
      expect(fastRes.convViewports).toEqual([validSiblingViewport]);
      expect(fastRes.backdropUnlock).toEqual([validSiblingViewport]);
      expect(fastRes.convViewports).not.toContain(leakedChild);
      expect(fastRes.convViewports).not.toContain(ownedInnerViewport);
      // Exactly 1 error recorded for ownedPoisonRoot (detachedPoisonRoot fails on !isConnected cleanly) — no 18x cascade!
      expect(host.getCollectorErrorCount() - errBeforeFailClosed).toBe(1);

      // 2. Fast-path / Full-path parity for noBgTransition (excludes sticky descendants & sidebar accents)
      //    and backdropUnlock (excludes active browser-hole subtrees)
      document.body.replaceChildren();
      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', 'true');
      const stickySection = document.createElement('div');
      stickySection.className = 'sticky top-0';
      const stickyBgSidebar = document.createElement('div');
      stickyBgSidebar.className = 'bg-sidebar';
      stickySection.appendChild(stickyBgSidebar);
      sidePanel.appendChild(stickySection);

      const convView = document.createElement('div');
      convView.setAttribute('data-testid', 'conversation-view');
      const selectedRow = document.createElement('div');
      selectedRow.setAttribute('data-testid', 'conversation-row-sidebar');
      selectedRow.setAttribute('data-selected', 'true');
      selectedRow.className = 'bg-background';
      convView.appendChild(selectedRow);

      const holeContainer = document.createElement('div');
      holeContainer.setAttribute('data-browser-hole', 'true');
      const holeScroller = document.createElement('div');
      holeScroller.setAttribute('data-testid', 'conversation-view');
      holeContainer.appendChild(holeScroller);

      const wrapper = document.createElement('div');
      wrapper.append(sidePanel, convView, holeContainer);
      document.body.appendChild(wrapper);

      const fastParity = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [wrapper] as unknown as NodeList,
        }),
      ]);
      const fullNoBg = host.collectStageNoBgTransitionTargets();
      const fullUnlock = host.collectBackdropUnlockScrollers();

      expect(fullNoBg).not.toContain(stickyBgSidebar);
      expect(fastParity.noBgTransition).not.toContain(stickyBgSidebar);
      expect(fullNoBg).not.toContain(selectedRow);
      expect(fastParity.noBgTransition).not.toContain(selectedRow);
      expect(fullUnlock).toEqual([convView]);
      expect(fastParity.backdropUnlock).toEqual([convView]);
      expect(fullUnlock).not.toContain(holeScroller);

      // 3. hasPopupMutation isolates poisoned records[0] so valid popup mount in records[1] is STILL detected!
      const poisonedTarget = document.createElement('div');
      poisonElement(poisonedTarget, 'closest');
      const validMenu = document.createElement('div');
      validMenu.setAttribute('role', 'menu');
      validMenu.className = 'agy-overlay';

      const errBeforePopupMut = host.getCollectorErrorCount();
      const detected = host.hasPopupMutation([
        makeMutationRecord({ type: 'childList', target: poisonedTarget, addedNodes: [poisonedTarget] as unknown as NodeList }),
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [validMenu] as unknown as NodeList }),
      ]);
      expect(detected).toBe(true);
      expect(host.getCollectorErrorCount()).toBeGreaterThan(errBeforePopupMut);

      // 4. collectStageScrimOverlays per-root isolation: poison root #1 -> root #2's scrim MUST still collect!
      document.body.replaceChildren();
      const badPane = document.createElement('div');
      badPane.setAttribute('data-main-content-body', 'true');
      const badChild = document.createElement('div');
      poisonElement(badChild, 'matches');
      badPane.appendChild(badChild);

      const goodPane = document.createElement('div');
      goodPane.setAttribute('data-side-panel-body', 'true');
      mockRect(goodPane, { top: 46, left: 900, width: 600, height: 800 });
      const goodScrim = document.createElement('div');
      goodScrim.style.position = 'absolute';
      goodScrim.style.pointerEvents = 'none';
      goodScrim.style.backgroundImage = 'linear-gradient(to bottom, #000, transparent)';
      mockRect(goodScrim, { top: 46, left: 900, width: 600, height: 32 });
      goodPane.appendChild(goodScrim);
      document.body.append(badPane, goodPane);

      const errBeforeScrim = host.getCollectorErrorCount();
      const scrims = host.collectStageScrimOverlays();
      expect(scrims).toEqual([goodScrim]);
      expect(host.getCollectorErrorCount()).toBeGreaterThan(errBeforeScrim);
    });
  });

  // =========================================================================
  // Q1: Split-Pane Divider Stays Visible During Maximize/Restore Transitions
  // =========================================================================

  describe('Q1: collectSidePanelDividers & collectRegionBBorderTargets match native Antigravity split divider lifecycle', () => {
    function buildSplitSheet(options?: {
      threeLayer?: boolean;
      docked?: string | null;
      maximized?: string | null;
      transition?: string | null;
      overlaid?: string | null;
      mainWidth?: number;
    }) {
      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';
      if (options?.docked !== undefined && options.docked !== null) {
        sheet.setAttribute('data-side-panel-docked', options.docked);
      }
      if (options?.maximized !== undefined && options.maximized !== null) {
        sheet.setAttribute('data-side-panel-maximized', options.maximized);
      }
      mockRect(sheet, { top: 0, left: 280, width: 1320, height: 960 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      if (options?.threeLayer !== false) {
        auxSplit.setAttribute('data-split-three-layer-slide', 'true');
      }
      if (options?.transition) {
        auxSplit.setAttribute('data-split-transition', options.transition);
      }

      const overlaidPane = document.createElement('div');
      overlaidPane.setAttribute('data-split-fill-edge', 'right');
      if (options?.overlaid !== undefined && options.overlaid !== null) {
        overlaidPane.setAttribute('data-split-overlaid', options.overlaid);
      }
      const mainWidth = options?.mainWidth ?? 700;
      mockRect(overlaidPane, { top: 0, left: 280, width: mainWidth, height: 960 });

      const mainBody = document.createElement('div');
      mainBody.setAttribute('data-main-content-body', 'true');
      mockRect(mainBody, { top: 46, left: 280, width: mainWidth, height: 914 });
      overlaidPane.appendChild(mainBody);

      const sash = document.createElement('div');
      sash.setAttribute('data-split-sash', 'true');

      const slidingPane = document.createElement('div');
      slidingPane.setAttribute('data-split-sized', 'true');
      mockRect(slidingPane, { top: 0, left: 980, width: 620, height: 960 });

      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', 'true');
      mockRect(sidePanelBody, { top: 46, left: 980, width: 620, height: 914 });
      slidingPane.appendChild(sidePanelBody);

      auxSplit.append(overlaidPane, sash, slidingPane);
      sheet.appendChild(auxSplit);
      document.body.appendChild(sheet);

      return { sheet, auxSplit, overlaidPane, mainBody, slidingPane, sidePanelBody };
    }

    it('keeps divider visible during maximizing & restoring (even with data-side-panel-maximized="true", data-split-overlaid="true", or 0px Frame-0 mainBody), and hides it ONLY when settled maximized', () => {
      const dom = buildSplitSheet({ docked: 'true', maximized: null, transition: null, overlaid: 'false' });

      // 1. Docked at rest -> divider visible
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);
      expect(host.collectRegionBBorderTargets().sidePanelDividers).toEqual([dom.sidePanelBody]);

      // 2. Maximizing begins: .agy-sheet ALREADY sets data-side-panel-maximized="true" while auxSplit has data-split-transition="maximizing"
      dom.sheet.setAttribute('data-side-panel-maximized', 'true');
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // 2b. Even if 1-tick gap before data-split-transition arrives on three-layer split while overlaid="false": still visible!
      dom.auxSplit.removeAttribute('data-split-transition');
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // 2c. Re-enter maximizing even with data-split-overlaid="true" already flipped -> still visible mid-slide!
      dom.overlaidPane.setAttribute('data-split-overlaid', 'true');
      dom.auxSplit.setAttribute('data-split-transition', 'maximizing');
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // 3. Settled maximized (no data-split-transition + data-split-overlaid="true" / data-side-panel-maximized="true") -> HIDDEN!
      dom.auxSplit.removeAttribute('data-split-transition');
      expect(host.collectSidePanelDividers()).toEqual([]);
      expect(host.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

      // 3b. Settled maximized via three-layer data-split-overlaid="true" even if data-side-panel-maximized is absent -> HIDDEN!
      dom.sheet.removeAttribute('data-side-panel-maximized');
      expect(host.collectSidePanelDividers()).toEqual([]);

      // 4. Restoring Frame 0: data-split-transition="restoring" while overlaid="true", maximized="true",
      //    NO data-side-panel-docked attr, AND overlaidPane/mainBody transiently at 0px width -> VISIBLE IMMEDIATELY!
      dom.sheet.removeAttribute('data-side-panel-docked');
      dom.sheet.setAttribute('data-side-panel-maximized', 'true');
      mockRect(dom.overlaidPane, { top: 0, left: 280, width: 0, height: 960 });
      mockRect(dom.mainBody, { top: 46, left: 280, width: 0, height: 914 });
      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // 5. Settled restored -> VISIBLE
      mockRect(dom.overlaidPane, { top: 0, left: 280, width: 700, height: 960 });
      mockRect(dom.mainBody, { top: 46, left: 280, width: 700, height: 914 });
      dom.sheet.setAttribute('data-side-panel-maximized', 'false');
      dom.overlaidPane.setAttribute('data-split-overlaid', 'false');
      dom.auxSplit.removeAttribute('data-split-transition');
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);
    });

    it('also preserves divider during maximizing/restoring on non-three-layer splits while strictly excluding explicitly undocked or solo side panels', () => {
      const dom = buildSplitSheet({
        threeLayer: false,
        docked: 'true',
        maximized: 'true',
        transition: 'maximizing',
      });
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // Settle maximized on non-three-layer split -> hidden
      dom.auxSplit.removeAttribute('data-split-transition');
      expect(host.collectSidePanelDividers()).toEqual([]);

      // Explicitly undocked (`data-side-panel-docked="false"`) -> NEVER gets divider even during transition!
      dom.sheet.setAttribute('data-side-panel-docked', 'false');
      dom.auxSplit.setAttribute('data-split-transition', 'restoring');
      expect(host.collectSidePanelDividers()).toEqual([]);

      // Solo side panel (no docked attr, no mainBody at all) -> NEVER gets divider even during transition!
      dom.sheet.removeAttribute('data-side-panel-docked');
      dom.mainBody.remove();
      expect(host.collectSidePanelDividers()).toEqual([]);
    });

    it('preserves divider on Frame 0 of opening slide (0px width x full height) and for hoisted side panels sibling to aux-pane-split inside .agy-sheet, while rejecting 0x0 or non-transitioning 0-width panels', () => {
      // 1. Frame 0 of `opening`: sidePanelBody starts at width=0, height=914 -> divider MUST appear on Frame 0!
      const dom = buildSplitSheet({ docked: 'true', maximized: null, transition: 'opening', overlaid: 'false' });
      mockRect(dom.sidePanelBody, { top: 46, left: 1600, width: 0, height: 914 });
      expect(host.collectSidePanelDividers()).toEqual([dom.sidePanelBody]);

      // Truly collapsed 0x0 during transition -> still rejected
      mockRect(dom.sidePanelBody, { top: 46, left: 1600, width: 0, height: 0 });
      expect(host.collectSidePanelDividers()).toEqual([]);

      // Non-transitioning 0x914 -> still rejected
      dom.auxSplit.removeAttribute('data-split-transition');
      mockRect(dom.sidePanelBody, { top: 46, left: 1600, width: 0, height: 914 });
      expect(host.collectSidePanelDividers()).toEqual([]);

      // 2. Hoisted [data-side-panel-body] sibling to [data-testid="aux-pane-split"] under .agy-sheet
      document.body.replaceChildren();
      const sheet = document.createElement('div');
      sheet.className = 'agy-sheet';
      sheet.setAttribute('data-side-panel-docked', 'true');
      sheet.setAttribute('data-side-panel-maximized', 'true');
      mockRect(sheet, { top: 0, left: 280, width: 1320, height: 960 });

      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      auxSplit.setAttribute('data-split-transition', 'maximizing');
      const hoistedSide = document.createElement('div');
      hoistedSide.setAttribute('data-side-panel-body', 'true');
      mockRect(hoistedSide, { top: 46, left: 980, width: 620, height: 914 });
      sheet.append(auxSplit, hoistedSide);
      document.body.appendChild(sheet);

      expect(host.collectSidePanelDividers()).toEqual([hoistedSide]);
      expect(host.getAuxSplitTransitionKey()).toBe('maximizing');

      // Once settled (transition removed) -> hidden!
      auxSplit.removeAttribute('data-split-transition');
      expect(host.collectSidePanelDividers()).toEqual([]);
      expect(host.getAuxSplitTransitionKey()).toBe('');
    });
  });
});
