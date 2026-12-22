import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostAdapter,
  type HostTerminalProcess,
  type HostXtermTerminal,
} from '../host-adapter';

function mockRect(
  el: Element,
  rect: { left: number; top: number; width: number; height: number }
): void {
  const domRect: DOMRect = {
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON() {
      return this;
    },
  };
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(domRect);
}

function makeFakeXterm(
  element: HTMLElement | null,
  overrides: Record<string, unknown> = {}
): HostXtermTerminal {
  const base: Record<string, unknown> = {
    element,
    cols: 80,
    rows: 24,
    options: { fontFamily: 'monospace', fontSize: 13 },
    _core: {
      _charSizeService: {
        measure: vi.fn(),
      },
      _renderService: {
        dimensions: {
          css: {
            cell: { width: 8, height: 18 },
          },
        },
        clear: vi.fn(),
        handleCharSizeChanged: vi.fn(),
      },
    },
    open: vi.fn(),
    resize: vi.fn(),
    refresh: vi.fn(),
    dispose: vi.fn(),
  };
  return { ...base, ...overrides } as unknown as HostXtermTerminal;
}

function buildStateChain(
  depth: number,
  leafValue: unknown
): { memoizedState: unknown; next: unknown } {
  let node: { memoizedState: unknown; next: unknown } = {
    memoizedState: leafValue,
    next: null,
  };
  for (let i = 0; i < depth; i++) {
    node = {
      memoizedState: { dummy: i },
      next: node,
    };
  }
  return node;
}

function buildReturnChain(
  hops: number,
  targetFiber: Record<string, unknown>
): Record<string, unknown> {
  let fiber: Record<string, unknown> = targetFiber;
  for (let i = 0; i < hops; i++) {
    fiber = {
      memoizedProps: { hop: i },
      memoizedState: null,
      return: fiber,
    };
  }
  return fiber;
}

function attachReactFiber(
  el: HTMLElement,
  fiber: unknown,
  suffix = 'adv9f2k1'
): void {
  (el as unknown as Record<string, unknown>)[`__reactFiber$${suffix}`] = fiber;
}

function makeChildListMutation(
  target: Node,
  addedNodes: Node[] = [],
  removedNodes: Node[] = []
): MutationRecord {
  return {
    type: 'childList',
    target,
    addedNodes: addedNodes as unknown as NodeList,
    removedNodes: removedNodes as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: null,
    attributeNamespace: null,
    oldValue: null,
  };
}

describe('HostAdapter adversarial suite: composer-tray-card & terminal handles', () => {
  let adapter: HostAdapter;

  beforeEach(() => {
    document.body.textContent = '';
    adapter = new HostAdapter(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.textContent = '';
  });

  describe('Queued Messages & Composer Tray Cards (composer-tray-card)', () => {
    const EXPLICIT_TRAY_TESTIDS = [
      'queued-messages-card',
      'input-box-notification-card',
      'dictation-native-audio-prompt',
      'remote-agents-admin-disabled-banner',
      'local-agents-admin-disabled-banner',
      'workflow-deprecation-banner',
      'location-composer-banner',
      'feature-banner',
    ] as const;

    it.each(EXPLICIT_TRAY_TESTIDS)(
      'collects explicit tray card testid "%s" as leaf-plate composer-tray-card with 16px radius and no GPU glass or SmoothHeight',
      (testId) => {
        const inputBox = document.createElement('div');
        inputBox.setAttribute('data-testid', 'agent-input-box');
        const traySlot = document.createElement('div');
        traySlot.className = 'hidden-if-empty';
        const card = document.createElement('div');
        card.setAttribute('data-testid', testId);
        card.textContent = `Tray card ${testId}`;
        mockRect(card, { left: 120, top: 520, width: 480, height: 56 });

        traySlot.appendChild(card);
        inputBox.appendChild(traySlot);
        document.body.appendChild(inputBox);

        const targets = adapter.collectSoftGlassTargets('primary');
        const desc = targets.find((t) => t.element === card);

        expect(desc).toBeDefined();
        expect(desc?.role).toBe('composer-tray-card');
        expect(desc?.mountMode).toBe('leaf-plate');
        expect(desc?.gpuGlassEligible).toBeFalsy();
        expect(desc?.disableSmoothHeight).toBe(true);
        expect(desc?.radiusPx).toBe(16);
      }
    );

    it('collects scoped [data-testid="agent-input-box"] > .hidden-if-empty > .rounded-2xl.bg-card and deduplicates explicit testid overlap', () => {
      const inputBox = document.createElement('div');
      inputBox.setAttribute('data-testid', 'agent-input-box');
      const traySlot = document.createElement('div');
      traySlot.className = 'hidden-if-empty';

      const genericTray = document.createElement('div');
      genericTray.className = 'rounded-2xl bg-card';
      mockRect(genericTray, { left: 120, top: 440, width: 480, height: 48 });

      const dualMatched = document.createElement('div');
      dualMatched.setAttribute('data-testid', 'queued-messages-card');
      dualMatched.className = 'rounded-2xl bg-card';
      mockRect(dualMatched, { left: 120, top: 500, width: 480, height: 64 });

      traySlot.appendChild(genericTray);
      traySlot.appendChild(dualMatched);
      inputBox.appendChild(traySlot);
      document.body.appendChild(inputBox);

      const targets = adapter.collectSoftGlassTargets('primary');
      const genericMatches = targets.filter((t) => t.element === genericTray);
      const dualMatches = targets.filter((t) => t.element === dualMatched);

      expect(genericMatches).toHaveLength(1);
      expect(genericMatches[0]).toMatchObject({
        role: 'composer-tray-card',
        mountMode: 'leaf-plate',
        disableSmoothHeight: true,
        radiusPx: 16,
      });
      expect(genericMatches[0]?.gpuGlassEligible).toBeFalsy();

      expect(dualMatches).toHaveLength(1);
      expect(dualMatches[0]?.role).toBe('composer-tray-card');
    });

    it('enforces non-nesting & exclusion: rejects tray cards inside .surface-composer-card, [data-apogee-owned="1"], unrelated containers, or active browser holes', () => {
      const inputBox = document.createElement('div');
      inputBox.setAttribute('data-testid', 'agent-input-box');
      mockRect(inputBox, { left: 100, top: 400, width: 520, height: 220 });

      const composerCard = document.createElement('div');
      composerCard.className = 'surface-composer-card';
      mockRect(composerCard, { left: 100, top: 480, width: 520, height: 120 });

      // 1. Fake .rounded-2xl.bg-card nested inside .surface-composer-card
      const nestedTrayWrapper = document.createElement('div');
      nestedTrayWrapper.className = 'hidden-if-empty';
      const nestedGeneric = document.createElement('div');
      nestedGeneric.className = 'rounded-2xl bg-card';
      mockRect(nestedGeneric, { left: 110, top: 490, width: 480, height: 44 });
      nestedTrayWrapper.appendChild(nestedGeneric);

      // 2. Explicit tray testid nested inside .surface-composer-card
      const nestedExplicit = document.createElement('div');
      nestedExplicit.setAttribute('data-testid', 'feature-banner');
      nestedExplicit.className = 'rounded-2xl bg-card';
      mockRect(nestedExplicit, { left: 110, top: 540, width: 480, height: 44 });

      composerCard.appendChild(nestedTrayWrapper);
      composerCard.appendChild(nestedExplicit);
      inputBox.appendChild(composerCard);

      // 3. Fake card inside [data-apogee-owned="1"]
      const ownedRoot = document.createElement('div');
      ownedRoot.setAttribute('data-apogee-owned', '1');
      const ownedInputBox = document.createElement('div');
      ownedInputBox.setAttribute('data-testid', 'agent-input-box');
      const ownedSlot = document.createElement('div');
      ownedSlot.className = 'hidden-if-empty';
      const ownedGeneric = document.createElement('div');
      ownedGeneric.className = 'rounded-2xl bg-card';
      mockRect(ownedGeneric, { left: 120, top: 200, width: 320, height: 50 });
      const ownedExplicit = document.createElement('div');
      ownedExplicit.setAttribute('data-testid', 'queued-messages-card');
      mockRect(ownedExplicit, { left: 120, top: 260, width: 320, height: 50 });
      ownedSlot.appendChild(ownedGeneric);
      ownedSlot.appendChild(ownedExplicit);
      ownedInputBox.appendChild(ownedSlot);
      ownedRoot.appendChild(ownedInputBox);

      // 4. Unscoped .rounded-2xl.bg-card outside agent-input-box > .hidden-if-empty
      const strayCard = document.createElement('div');
      strayCard.className = 'rounded-2xl bg-card';
      mockRect(strayCard, { left: 40, top: 40, width: 300, height: 60 });

      // 5. Deeply nested .rounded-2xl.bg-card under .hidden-if-empty > div (not direct child)
      const deepSlot = document.createElement('div');
      deepSlot.className = 'hidden-if-empty';
      const deepMid = document.createElement('div');
      const deepCard = document.createElement('div');
      deepCard.className = 'rounded-2xl bg-card';
      mockRect(deepCard, { left: 120, top: 340, width: 480, height: 48 });
      deepMid.appendChild(deepCard);
      deepSlot.appendChild(deepMid);
      inputBox.appendChild(deepSlot);

      // 6. Tray card inside an active browser hole
      const browserHole = document.createElement('div');
      browserHole.className = 'browser-hole browser-hole-ancestor';
      browserHole.setAttribute('data-testid', 'browser-hole');
      browserHole.setAttribute('data-browser-hole', 'true');
      Object.defineProperty(browserHole, 'offsetParent', {
        configurable: true,
        get: () => document.body,
      });
      mockRect(browserHole, { left: 650, top: 80, width: 500, height: 600 });
      const holeInputBox = document.createElement('div');
      holeInputBox.setAttribute('data-testid', 'agent-input-box');
      const holeSlot = document.createElement('div');
      holeSlot.className = 'hidden-if-empty';
      const holeGeneric = document.createElement('div');
      holeGeneric.className = 'rounded-2xl bg-card';
      mockRect(holeGeneric, { left: 660, top: 500, width: 460, height: 56 });
      const holeExplicit = document.createElement('div');
      holeExplicit.setAttribute('data-testid', 'queued-messages-card');
      mockRect(holeExplicit, { left: 660, top: 420, width: 460, height: 56 });
      holeSlot.appendChild(holeGeneric);
      holeSlot.appendChild(holeExplicit);
      holeInputBox.appendChild(holeSlot);
      browserHole.appendChild(holeInputBox);

      // 7. Valid sibling tray card OUTSIDE the browser hole MUST still be collected
      const validOutsideSlot = document.createElement('div');
      validOutsideSlot.className = 'hidden-if-empty';
      const validOutsideCard = document.createElement('div');
      validOutsideCard.setAttribute('data-testid', 'queued-messages-card');
      mockRect(validOutsideCard, { left: 120, top: 410, width: 460, height: 56 });
      validOutsideSlot.appendChild(validOutsideCard);
      inputBox.appendChild(validOutsideSlot);

      document.body.appendChild(inputBox);
      document.body.appendChild(ownedRoot);
      document.body.appendChild(strayCard);
      document.body.appendChild(browserHole);

      // Verify our fixture actually registers as an active browser hole in HostAdapter.
      expect(adapter.hasActiveBrowserHole()).toBe(true);

      const targets = adapter.collectSoftGlassTargets('primary');
      const collectedEls = new Set(targets.map((t) => t.element));

      expect(collectedEls.has(validOutsideCard)).toBe(true);
      expect(collectedEls.has(nestedGeneric)).toBe(false);
      expect(collectedEls.has(nestedExplicit)).toBe(false);
      expect(collectedEls.has(ownedGeneric)).toBe(false);
      expect(collectedEls.has(ownedExplicit)).toBe(false);
      expect(collectedEls.has(strayCard)).toBe(false);
      expect(collectedEls.has(deepCard)).toBe(false);
      expect(collectedEls.has(holeGeneric)).toBe(false);
      expect(collectedEls.has(holeExplicit)).toBe(false);
    });

    it('exposes direct .text-foreground child as scrollBodyElement ONLY on scrollable tray cards', () => {
      const inputBox = document.createElement('div');
      inputBox.setAttribute('data-testid', 'agent-input-box');
      const traySlot = document.createElement('div');
      traySlot.className = 'hidden-if-empty';

      // Scrollable (overflowY: auto) with direct .text-foreground child
      const scrollableAuto = document.createElement('div');
      scrollableAuto.setAttribute('data-testid', 'queued-messages-card');
      scrollableAuto.style.overflowY = 'auto';
      const autoBody = document.createElement('div');
      autoBody.className = 'text-foreground';
      scrollableAuto.appendChild(autoBody);
      mockRect(scrollableAuto, { left: 100, top: 400, width: 460, height: 120 });

      // Scrollable (overflowY: scroll) with direct .text-foreground child
      const scrollableScroll = document.createElement('div');
      scrollableScroll.setAttribute('data-testid', 'input-box-notification-card');
      scrollableScroll.style.overflowY = 'scroll';
      const scrollBody = document.createElement('div');
      scrollBody.className = 'text-foreground';
      scrollableScroll.appendChild(scrollBody);
      mockRect(scrollableScroll, { left: 100, top: 260, width: 460, height: 120 });

      // Non-scrollable tray card with direct .text-foreground child
      const nonScrollable = document.createElement('div');
      nonScrollable.setAttribute('data-testid', 'feature-banner');
      nonScrollable.style.overflowY = 'visible';
      const nonScrollBody = document.createElement('div');
      nonScrollBody.className = 'text-foreground';
      nonScrollable.appendChild(nonScrollBody);
      mockRect(nonScrollable, { left: 100, top: 140, width: 460, height: 64 });

      // Scrollable tray card where .text-foreground is NOT a direct child
      const nestedBodyCard = document.createElement('div');
      nestedBodyCard.setAttribute('data-testid', 'workflow-deprecation-banner');
      nestedBodyCard.style.overflowY = 'auto';
      const wrapper = document.createElement('div');
      const nestedTextFg = document.createElement('div');
      nestedTextFg.className = 'text-foreground';
      wrapper.appendChild(nestedTextFg);
      nestedBodyCard.appendChild(wrapper);
      mockRect(nestedBodyCard, { left: 100, top: 60, width: 460, height: 64 });

      traySlot.appendChild(scrollableAuto);
      traySlot.appendChild(scrollableScroll);
      traySlot.appendChild(nonScrollable);
      traySlot.appendChild(nestedBodyCard);
      inputBox.appendChild(traySlot);
      document.body.appendChild(inputBox);

      const targets = adapter.collectSoftGlassTargets('primary');
      const autoDesc = targets.find((t) => t.element === scrollableAuto);
      const scrollDesc = targets.find((t) => t.element === scrollableScroll);
      const nonScrollDesc = targets.find((t) => t.element === nonScrollable);
      const nestedDesc = targets.find((t) => t.element === nestedBodyCard);

      expect(autoDesc?.scrollBodyElement).toBe(autoBody);
      expect(scrollDesc?.scrollBodyElement).toBe(scrollBody);
      expect(nonScrollDesc?.scrollBodyElement).toBeUndefined();
      expect(nestedDesc?.scrollBodyElement).toBeUndefined();
    });

    it('isIgnorableStreamingMutationRecord() returns false when queued-messages-card, terminal-active, or .xterm is added or removed (even inside agent-response)', () => {
      const response = document.createElement('div');
      response.setAttribute('data-testid', 'agent-response');
      document.body.appendChild(response);

      // Control: mundane paragraph inside agent-response IS ignorable
      const mundane = document.createElement('p');
      mundane.textContent = 'streaming chunk';
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeChildListMutation(response, [mundane], [])
        )
      ).toBe(true);

      const queuedCard = document.createElement('div');
      queuedCard.setAttribute('data-testid', 'queued-messages-card');

      const termActive = document.createElement('div');
      termActive.setAttribute('data-testid', 'terminal-active');

      const xtermEl = document.createElement('div');
      xtermEl.className = 'xterm';

      // Direct added/removed nodes
      for (const node of [queuedCard, termActive, xtermEl]) {
        expect(
          adapter.isIgnorableStreamingMutationRecord(
            makeChildListMutation(response, [node], [])
          )
        ).toBe(false);
        expect(
          adapter.isIgnorableStreamingMutationRecord(
            makeChildListMutation(response, [], [node])
          )
        ).toBe(false);
      }

      // Wrapped inside a newly mounted/unmounted container subtree
      for (const node of [queuedCard, termActive, xtermEl]) {
        const container = document.createElement('div');
        container.appendChild(node.cloneNode(true));
        expect(
          adapter.isIgnorableStreamingMutationRecord(
            makeChildListMutation(response, [container], [])
          )
        ).toBe(false);
        expect(
          adapter.isIgnorableStreamingMutationRecord(
            makeChildListMutation(response, [], [container])
          )
        ).toBe(false);
      }
    });
  });

  describe('HostAdapter.collectTerminalHandles() & hasTerminalMutation()', () => {
    it('discovers live xterm via dynamic __reactFiber$<suffix> across return hops (<= 6) and memoizedState (direct & .current, <= 40 hops)', () => {
      // Case 1: direct memoizedState at hop 0, return hop 6 (exact upper bound)
      const termEl1 = document.createElement('div');
      termEl1.setAttribute('data-testid', 'terminal-active');
      const xtermDom1 = document.createElement('div');
      xtermDom1.className = 'xterm';
      termEl1.appendChild(xtermDom1);
      const xterm1 = makeFakeXterm(xtermDom1);
      const process1: HostTerminalProcess = { terminalId: 'p1', resize: vi.fn() };
      const targetFiber1 = {
        memoizedProps: { process: process1 },
        memoizedState: buildStateChain(0, xterm1),
        return: null,
      };
      attachReactFiber(termEl1, buildReturnChain(6, targetFiber1), 'dynA1');

      // Case 2: ref-style memoizedState.current at state hop 38, return hop 3
      const termEl2 = document.createElement('div');
      termEl2.setAttribute('data-testid', 'terminal-active');
      const xtermDom2 = document.createElement('div');
      xtermDom2.className = 'xterm';
      termEl2.appendChild(xtermDom2);
      const xterm2 = makeFakeXterm(xtermDom2);
      const process2: HostTerminalProcess = { terminalId: 'p2', resize: vi.fn() };
      const targetFiber2 = {
        memoizedProps: { process: process2 },
        memoizedState: buildStateChain(38, { current: xterm2 }),
        return: null,
      };
      attachReactFiber(termEl2, buildReturnChain(3, targetFiber2), 'dynB2_zz');

      document.body.appendChild(termEl1);
      document.body.appendChild(termEl2);

      const handles = adapter.collectTerminalHandles();
      expect(handles).toHaveLength(2);
      expect(handles[0]).toEqual({
        containerEl: termEl1,
        terminal: xterm1,
        process: process1,
      });
      expect(handles[1]).toEqual({
        containerEl: termEl2,
        terminal: xterm2,
        process: process2,
      });
    });

    it('enforces return hop cap (<= 6) and memoizedState hop cap (<= 40)', () => {
      // Exceeds return hop limit (7 hops)
      const tooFarReturn = document.createElement('div');
      tooFarReturn.setAttribute('data-testid', 'terminal-active');
      const xtermDomA = document.createElement('div');
      tooFarReturn.appendChild(xtermDomA);
      const xtermA = makeFakeXterm(xtermDomA);
      attachReactFiber(
        tooFarReturn,
        buildReturnChain(7, {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: buildStateChain(0, xtermA),
          return: null,
        }),
        'farReturn'
      );

      // Exceeds memoizedState hop limit (41 hops)
      const tooFarState = document.createElement('div');
      tooFarState.setAttribute('data-testid', 'terminal-active');
      const xtermDomB = document.createElement('div');
      tooFarState.appendChild(xtermDomB);
      const xtermB = makeFakeXterm(xtermDomB);
      attachReactFiber(
        tooFarState,
        {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: buildStateChain(41, { current: xtermB }),
          return: null,
        },
        'farState'
      );

      document.body.appendChild(tooFarReturn);
      document.body.appendChild(tooFarState);

      expect(adapter.collectTerminalHandles()).toEqual([]);
    });

    it('handles multiple split terminals under [data-testid="terminal-split-container"] without duplicates', () => {
      const splitContainer = document.createElement('div');
      splitContainer.setAttribute('data-testid', 'terminal-split-container');

      const expected: Array<{
        containerEl: HTMLElement;
        terminal: HostXtermTerminal;
        process: HostTerminalProcess;
      }> = [];

      for (let i = 0; i < 3; i++) {
        const pane = document.createElement('div');
        const active = document.createElement('div');
        active.setAttribute('data-testid', 'terminal-active');
        const xtermDom = document.createElement('div');
        xtermDom.className = 'xterm';
        active.appendChild(xtermDom);

        const terminal = makeFakeXterm(xtermDom);
        const process: HostTerminalProcess = {
          terminalId: `split-${i}`,
          resize: vi.fn(),
        };
        // Duplicate terminal reference across two memoizedState nodes to verify dedup
        const stateHead = {
          memoizedState: { current: terminal },
          next: { memoizedState: terminal, next: null },
        };
        attachReactFiber(
          active,
          buildReturnChain(i, {
            memoizedProps: { process },
            memoizedState: stateHead,
            return: null,
          }),
          `split${i}`
        );

        pane.appendChild(active);
        splitContainer.appendChild(pane);
        expected.push({ containerEl: active, terminal, process });
      }

      document.body.appendChild(splitContainer);

      const handles = adapter.collectTerminalHandles();
      expect(handles).toHaveLength(3);
      for (let i = 0; i < 3; i++) {
        expect(handles[i]).toEqual(expected[i]);
      }
    });

    it('gracefully ignores missing, null, primitive, throwing, and cyclic fibers without hanging or throwing', () => {
      // 1. Missing fiber
      const missing = document.createElement('div');
      missing.setAttribute('data-testid', 'terminal-active');

      // 2. Primitive / null fiber
      const prim = document.createElement('div');
      prim.setAttribute('data-testid', 'terminal-active');
      attachReactFiber(prim, null, 'nullCase');
      attachReactFiber(prim, 42, 'numCase');

      // 3. Throwing getters
      const throwing = document.createElement('div');
      throwing.setAttribute('data-testid', 'terminal-active');
      const toxicFiber: Record<string, unknown> = {};
      Object.defineProperty(toxicFiber, 'memoizedProps', {
        get() {
          throw new Error('corrupt fiber props');
        },
      });
      Object.defineProperty(toxicFiber, 'memoizedState', {
        get() {
          throw new Error('corrupt fiber state');
        },
      });
      attachReactFiber(throwing, toxicFiber, 'toxic');

      // 4. Cyclic return & cyclic memoizedState chains
      const cyclic = document.createElement('div');
      cyclic.setAttribute('data-testid', 'terminal-active');
      const s1: Record<string, unknown> = { memoizedState: { nope: true }, next: null };
      const s2: Record<string, unknown> = { memoizedState: { nope: 2 }, next: s1 };
      s1.next = s2;
      const f1: Record<string, unknown> = {
        memoizedProps: { process: { resize: vi.fn() } },
        memoizedState: s1,
        return: null,
      };
      const f2: Record<string, unknown> = {
        memoizedProps: null,
        memoizedState: null,
        return: f1,
      };
      f1.return = f2;
      attachReactFiber(cyclic, f1, 'cycle');

      // 5. Invalid process.resize (non-function)
      const badProcess = document.createElement('div');
      badProcess.setAttribute('data-testid', 'terminal-active');
      const xtermDom = document.createElement('div');
      badProcess.appendChild(xtermDom);
      attachReactFiber(
        badProcess,
        {
          memoizedProps: { process: { resize: 'not-a-function' } },
          memoizedState: { memoizedState: makeFakeXterm(xtermDom), next: null },
          return: null,
        },
        'badProc'
      );

      document.body.append(missing, prim, throwing, cyclic, badProcess);

      expect(() => adapter.collectTerminalHandles()).not.toThrow();
      expect(adapter.collectTerminalHandles()).toEqual([]);
    });

    it('rejects spoofed xterm objects whose element is outside terminal-active or missing required xterm methods/options', () => {
      const outsideEl = document.createElement('div');
      outsideEl.className = 'xterm';
      document.body.appendChild(outsideEl);

      // 1. Spoofed element outside [data-testid="terminal-active"]
      const outsideContainer = document.createElement('div');
      outsideContainer.setAttribute('data-testid', 'terminal-active');
      attachReactFiber(
        outsideContainer,
        {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: { memoizedState: makeFakeXterm(outsideEl), next: null },
          return: null,
        },
        'spoofOutside'
      );

      // 2. Null terminal.element
      const nullElContainer = document.createElement('div');
      nullElContainer.setAttribute('data-testid', 'terminal-active');
      attachReactFiber(
        nullElContainer,
        {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: { memoizedState: makeFakeXterm(null), next: null },
          return: null,
        },
        'spoofNullEl'
      );

      // 3. Missing resize() method
      const noResizeContainer = document.createElement('div');
      noResizeContainer.setAttribute('data-testid', 'terminal-active');
      const noResizeDom = document.createElement('div');
      noResizeContainer.appendChild(noResizeDom);
      attachReactFiber(
        noResizeContainer,
        {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: {
            memoizedState: makeFakeXterm(noResizeDom, { resize: undefined }),
            next: null,
          },
          return: null,
        },
        'spoofNoResize'
      );

      // 4. Missing refresh() / dispose() / options
      const noOptionsContainer = document.createElement('div');
      noOptionsContainer.setAttribute('data-testid', 'terminal-active');
      const noOptionsDom = document.createElement('div');
      noOptionsContainer.appendChild(noOptionsDom);
      attachReactFiber(
        noOptionsContainer,
        {
          memoizedProps: { process: { resize: vi.fn() } },
          memoizedState: {
            memoizedState: makeFakeXterm(noOptionsDom, { options: null }),
            next: null,
          },
          return: null,
        },
        'spoofNoOptions'
      );

      document.body.append(
        outsideContainer,
        nullElContainer,
        noResizeContainer,
        noOptionsContainer
      );

      expect(adapter.collectTerminalHandles()).toEqual([]);
    });

    it('hasTerminalMutation() detects [data-testid="terminal-active"] and .xterm additions/removals and ignores unrelated nodes', () => {
      const host = document.createElement('div');
      const termActive = document.createElement('div');
      termActive.setAttribute('data-testid', 'terminal-active');
      const xtermEl = document.createElement('div');
      xtermEl.className = 'xterm';
      const unrelated = document.createElement('span');

      expect(adapter.hasTerminalMutation([makeChildListMutation(host, [termActive])])).toBe(true);
      expect(adapter.hasTerminalMutation([makeChildListMutation(host, [xtermEl])])).toBe(true);
      expect(adapter.hasTerminalMutation([makeChildListMutation(host, [unrelated])])).toBe(false);
    });
  });
});
