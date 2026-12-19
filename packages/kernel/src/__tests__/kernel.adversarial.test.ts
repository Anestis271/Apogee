import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BoxRect, DomEventHub } from '../dom-hub';
import { HostAdapter, type HostSlotId } from '../host-adapter';
import { GatewayModuleLoader } from '../module-loader';
import { RpcClient } from '../rpc-client';

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('HostAdapter (adversarial)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    document.body.className = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('ignores Apogee-owned elements even when they contain matching data-testid or roles', () => {
    const ownedShell = el('div', { 'data-apogee-owned': '1' });
    ownedShell.appendChild(el('header', { 'data-testid': 'title-menu-bar' }, 'Fake Title'));
    ownedShell.appendChild(el('div', { 'data-testid': 'sidebar-split' }, 'Fake Sidebar'));
    ownedShell.appendChild(el('div', { 'data-testid': 'message-card' }, 'Fake Card'));
    ownedShell.appendChild(el('div', { 'data-testid': 'code-block' }, 'Fake Code'));
    ownedShell.appendChild(el('div', { 'data-testid': 'chat-message' }, 'Fake Msg'));
    document.body.appendChild(ownedShell);

    // Also test direct attribute on the matching element itself
    document.body.appendChild(
      el('div', { 'data-apogee-owned': '1', 'data-testid': 'agent-input-box' })
    );

    const adapter = new HostAdapter(document);
    expect(adapter.getSlot('titleBar')).toBeNull();
    expect(adapter.getSlot('sidebar')).toBeNull();
    expect(adapter.getSlot('composer')).toBeNull();
    expect(adapter.queryAllRole('cardSurface')).toEqual([]);
    expect(adapter.queryAllRole('codeBlock')).toEqual([]);
    expect(adapter.queryAllRole('messageBubble')).toEqual([]);
  });

  it('does not let an earlier Apogee-owned element shadow a real host slot with the same data-testid', () => {
    // Adversarial DOM ordering: Apogee overlay mounted BEFORE the real host title bar
    const ownedOverlay = el('div', { 'data-apogee-owned': '1' });
    ownedOverlay.appendChild(el('div', { 'data-testid': 'title-menu-bar' }, 'Owned Mirror'));
    const realTitleBar = el('header', { 'data-testid': 'title-menu-bar' }, 'Real Host Title');

    document.body.append(ownedOverlay, realTitleBar);

    const adapter = new HostAdapter(document);
    expect(adapter.getSlot('titleBar')).toBe(realTitleBar);
  });

  it('ignores Apogee-owned streaming indicators in isStreamingActive()', () => {
    const owned = el('div', { 'data-apogee-owned': '1' });
    owned.appendChild(el('span', { 'data-testid': 'status-loading-spinner' }));
    owned.appendChild(el('button', { 'data-testid': 'stop-generation-button' }));
    document.body.appendChild(owned);

    const adapter = new HostAdapter(document);
    expect(adapter.isStreamingActive()).toBe(false);

    const realSpinner = el('span', { 'data-testid': 'status-loading-spinner' });
    document.body.appendChild(realSpinner);
    expect(adapter.isStreamingActive()).toBe(true);
  });

  it('protects all code, editor, input, markdown, detached, and Apogee-owned nodes', () => {
    const adapter = new HostAdapter(document);

    const protectedFactories: Array<() => HTMLElement> = [
      () => el('pre', {}, 'const x = 1;'),
      () => el('code', {}, 'inlineCode()'),
      () => el('textarea', {}, 'draft'),
      () => el('input', { type: 'text', value: 'hello' }),
      () => el('div', { contenteditable: 'true' }, 'rich editor'),
      () => el('div', { class: 'monaco-editor' }, 'editor'),
      () => el('div', { class: 'rendered-markdown' }, 'markdown'),
      () => el('article', { class: 'prose' }, 'prose body'),
      () => el('div', { 'data-apogee-owned': '1' }, 'apogee panel'),
    ];

    for (const make of protectedFactories) {
      const container = make();
      const nestedSpan = el('span');
      const nestedText = document.createTextNode('leaf');
      nestedSpan.appendChild(nestedText);
      container.appendChild(nestedSpan);
      document.body.appendChild(container);

      expect(adapter.isProtectedContentNode(container)).toBe(true);
      expect(adapter.isProtectedContentNode(nestedSpan)).toBe(true);
      expect(adapter.isProtectedContentNode(nestedText)).toBe(true);
    }

    // Detached text node with no parentElement must be treated as protected (fail-safe)
    const detachedText = document.createTextNode('orphan');
    expect(adapter.isProtectedContentNode(detachedText)).toBe(true);

    // Normal host chrome button label must NOT be protected
    const sidebar = el('aside', { 'data-testid': 'sidebar-split' });
    const btn = el('button');
    const labelText = document.createTextNode('Settings');
    btn.appendChild(labelText);
    sidebar.appendChild(btn);
    document.body.appendChild(sidebar);

    expect(adapter.isProtectedContentNode(btn)).toBe(false);
    expect(adapter.isProtectedContentNode(labelText)).toBe(false);
  });

  it('protects HTML boolean contenteditable elements (contenteditable="")', () => {
    const adapter = new HostAdapter(document);
    const editable = el('div', { contenteditable: '' });
    const text = document.createTextNode('editable text');
    editable.appendChild(text);
    document.body.appendChild(editable);

    expect(adapter.isProtectedContentNode(editable)).toBe(true);
    expect(adapter.isProtectedContentNode(text)).toBe(true);
  });

  it('recovers cleanly when a cached slot node is removed from the DOM and replaced', () => {
    const adapter = new HostAdapter(document);
    const sidebarA = el('aside', { 'data-testid': 'sidebar-split' }, 'Sidebar A');
    document.body.appendChild(sidebarA);

    expect(adapter.getSlot('sidebar')).toBe(sidebarA);

    // Remove the cached node -> must not return stale disconnected element
    sidebarA.remove();
    expect(adapter.getSlot('sidebar')).toBeNull();

    // Mount replacement -> must discover and cache the new node
    const sidebarB = el('aside', { 'data-testid': 'sidebar-split' }, 'Sidebar B');
    document.body.appendChild(sidebarB);
    expect(adapter.getSlot('sidebar')).toBe(sidebarB);

    // Higher-priority slot added later is picked up after invalidateCache()
    const fallbackTitle = el('header', { role: 'banner' }, 'Fallback');
    document.body.appendChild(fallbackTitle);
    expect(adapter.getSlot('titleBar')).toBe(fallbackTitle);

    const primaryTitle = el('div', { 'data-testid': 'title-menu-bar' }, 'Primary');
    document.body.prepend(primaryTitle);
    adapter.invalidateCache();
    expect(adapter.getSlot('titleBar')).toBe(primaryTitle);
  });

  it('handles getChromeContainers primary vs sub-panel fallback and swarm deduplication', () => {
    const adapter = new HostAdapter(document);

    // Empty DOM: primary returns [], sub-panel falls back to [document.body]
    expect(adapter.getChromeContainers(false, 'primary')).toEqual([]);
    expect(adapter.getChromeContainers(true, 'primary')).toEqual([]);
    expect(adapter.getChromeContainers(false, 'sub-panel')).toEqual([document.body]);
    expect(adapter.getChromeContainers(true, 'sub-panel')).toEqual([document.body]);

    // When chrome or swarm slots exist, return matched slots without duplicating or adding body
    const titleBar = el('div', { 'data-testid': 'title-menu-bar' });
    const swarmShared = el('section', {
      'data-testid': 'swarm-root',
      id: 'swarm-root',
    });
    const swarmSidebar = el('aside', { 'data-testid': 'swarm-roster' });
    document.body.append(titleBar, swarmShared, swarmSidebar);

    const withoutSwarm = adapter.getChromeContainers(false, 'primary');
    expect(withoutSwarm).toEqual([titleBar]);

    const withSwarm = adapter.getChromeContainers(true, 'primary');
    expect(withSwarm).toContain(titleBar);
    expect(withSwarm).toContain(swarmShared);
    expect(withSwarm).toContain(swarmSidebar);
    expect(withSwarm).toHaveLength(3);

    // Sub-panel with matched slots should NOT add document.body
    const subPanelMatched = adapter.getChromeContainers(true, 'sub-panel');
    expect(subPanelMatched).not.toContain(document.body);
    expect(subPanelMatched).toHaveLength(3);
  });

  it('inspectDiagnostics accurately partitions slots, filters frames, and detects host tokens', () => {
    const adapter = new HostAdapter(document);
    document.documentElement.dataset.theme = 'light';

    const titleBar = el('div', { 'data-testid': 'title-menu-bar' });
    const sidebar = el('div', { 'data-testid': 'sidebar-split' });
    const swarmBoard = el('div', { 'data-testid': 'swarm-board' });
    document.body.append(titleBar, sidebar, swarmBoard);

    // 1. Same-origin iframe (happy-dom disables iframe page loading, so attach a real HTMLDocument)
    const sameOriginDoc = document.implementation.createHTMLDocument('same-origin-subpanel');
    const sameOriginFrame = document.createElement('iframe');
    Object.defineProperty(sameOriginFrame, 'contentDocument', {
      configurable: true,
      get: () => sameOriginDoc,
    });
    document.body.appendChild(sameOriginFrame);

    // 2. Simulated cross-origin iframe whose contentDocument getter throws SecurityError
    const crossOriginFrame = document.createElement('iframe');
    Object.defineProperty(crossOriginFrame, 'contentDocument', {
      configurable: true,
      get() {
        throw new DOMException('Blocked cross-origin frame access', 'SecurityError');
      },
    });
    document.body.appendChild(crossOriginFrame);

    // 3. Apogee-owned iframe (MUST be excluded from both counts & discovery)
    const ownedContainer = el('div', { 'data-apogee-owned': '1' });
    const ownedFrame = document.createElement('iframe');
    const ownedDoc = document.implementation.createHTMLDocument('owned-frame');
    Object.defineProperty(ownedFrame, 'contentDocument', {
      configurable: true,
      get: () => ownedDoc,
    });
    ownedContainer.appendChild(ownedFrame);
    document.body.appendChild(ownedContainer);

    const diag = adapter.inspectDiagnostics('sub-panel');
    const allSlots: HostSlotId[] = [
      'shell',
      'titleBar',
      'activityBar',
      'sidebar',
      'auxiliaryBar',
      'panel',
      'statusBar',
      'tabBar',
      'conversationViewport',
      'composer',
      'composerFooter',
      'modelMenuAnchor',
      'modalLayer',
      'swarmRoot',
      'swarmBoard',
      'swarmSidebar',
    ];

    expect(diag.surfaceRole).toBe('sub-panel');
    expect(diag.colorScheme).toBe('light');
    expect(diag.foundSlots).toEqual(expect.arrayContaining(['titleBar', 'sidebar', 'swarmBoard']));
    expect(diag.foundSlots.length + diag.missingSlots.length).toBe(allSlots.length);
    for (const found of diag.foundSlots) {
      expect(diag.missingSlots).not.toContain(found);
    }
    expect(diag.sameOriginFrames).toBe(1);
    expect(diag.crossOriginFrames).toBe(1);

    const discovered = adapter.discoverSameOriginFrames();
    expect(discovered).toHaveLength(1);
    expect(discovered[0]).toBe(sameOriginDoc);
  });
});

describe('DomEventHub (adversarial)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('merges observer options across subscribers on the same Node and handles independent abort/disconnect', async () => {
    const NativeMutationObserver = globalThis.MutationObserver;
    let observerInstances = 0;
    let disconnectCount = 0;

    class TrackedMutationObserver extends NativeMutationObserver {
      constructor(cb: MutationCallback) {
        super(cb);
        observerInstances += 1;
      }
      override disconnect(): void {
        disconnectCount += 1;
        super.disconnect();
      }
    }

    vi.stubGlobal('MutationObserver', TrackedMutationObserver);

    const hub = new DomEventHub();
    const root = el('div');
    const nested = el('div');
    const deepText = document.createTextNode('initial');
    nested.appendChild(deepText);
    root.appendChild(nested);
    document.body.appendChild(root);

    const acA = new AbortController();
    const acB = new AbortController();
    const callsA: MutationRecord[][] = [];
    const callsB: MutationRecord[][] = [];

    // Narrow subscriber A first
    hub.observeMutations(
      root,
      { childList: true, subtree: false },
      (records) => callsA.push(records),
      acA.signal
    );
    // Broader subscriber B second on the SAME Node
    hub.observeMutations(
      root,
      { childList: true, subtree: true, characterData: true },
      (records) => callsB.push(records),
      acB.signal
    );

    // Must reuse ONE MutationObserver per container
    expect(observerInstances).toBe(1);

    // Trigger deep nested characterData AND deep childList mutations
    deepText.data = 'mutated-deep-text';
    nested.appendChild(el('span', {}, 'deep-child'));
    await flushMicrotasks();

    const flatB = callsB.flat();
    expect(flatB.some((r) => r.type === 'characterData' && r.target === deepText)).toBe(true);
    expect(flatB.some((r) => r.type === 'childList' && r.target === nested)).toBe(true);

    // Aborting subscriber A MUST NOT disconnect observer or kill subscriber B
    const countABeforeAbort = callsA.length;
    const countBBeforeAbort = callsB.length;
    const disconnectsBeforeAbortA = disconnectCount;
    acA.abort();
    expect(disconnectCount).toBe(disconnectsBeforeAbortA);

    deepText.data = 'after-abort-A';
    await flushMicrotasks();

    expect(callsA.length).toBe(countABeforeAbort);
    expect(callsB.length).toBeGreaterThan(countBBeforeAbort);
    expect(callsB.flat().some((r) => r.type === 'characterData')).toBe(true);

    // Aborting subscriber B (last subscriber) MUST disconnect observer
    const countBBeforeSecondAbort = callsB.length;
    const disconnectsBeforeAbortB = disconnectCount;
    acB.abort();
    expect(disconnectCount).toBe(disconnectsBeforeAbortB + 1);

    deepText.data = 'after-abort-both';
    nested.appendChild(el('em', {}, 'ignored'));
    await flushMicrotasks();

    expect(callsA.length).toBe(countABeforeAbort);
    expect(callsB.length).toBe(countBBeforeSecondAbort);

    // Pre-aborted signal must not create any new observer
    hub.observeMutations(root, { childList: true }, () => {}, AbortSignal.abort());
    expect(observerInstances).toBe(1);

    hub.dispose();
  });

  it('preserves attributeOldValue when a second subscriber widens options on the same Node', async () => {
    const probeTarget = el('div', { 'data-state': 'before' });
    document.body.appendChild(probeTarget);

    // Sanity check that happy-dom itself supports attributeOldValue on a standalone observer
    let nativeOldValue: string | null = null;
    const probeObs = new MutationObserver((records) => {
      nativeOldValue = records[0]?.oldValue ?? null;
    });
    probeObs.observe(probeTarget, { attributes: true, attributeOldValue: true });
    probeTarget.setAttribute('data-state', 'after');
    await flushMicrotasks();
    probeObs.disconnect();
    expect(nativeOldValue).toBe('before');

    // Now exercise DomEventHub option union and inspect the merged options passed to observe()
    const observedOptions: MutationObserverInit[] = [];
    const NativeMO = globalThis.MutationObserver;
    class SpyMO extends NativeMO {
      override observe(t: Node, opts?: MutationObserverInit): void {
        if (opts) observedOptions.push({ ...opts });
        super.observe(t, opts);
      }
    }
    vi.stubGlobal('MutationObserver', SpyMO);

    const hub = new DomEventHub();
    const target = el('div', { 'data-state': 'v1' });
    document.body.appendChild(target);
    const acA = new AbortController();
    const acB = new AbortController();
    const receivedOldValues: Array<string | null> = [];

    hub.observeMutations(
      target,
      { attributes: true, attributeOldValue: true },
      (records) => {
        for (const r of records) {
          if (r.type === 'attributes') receivedOldValues.push(r.oldValue);
        }
      },
      acA.signal
    );
    // Second subscriber adds childList: true -> triggers merged re-observe
    hub.observeMutations(target, { childList: true }, () => {}, acB.signal);

    target.setAttribute('data-state', 'v2');
    await flushMicrotasks();

    acA.abort();
    acB.abort();
    hub.dispose();

    // The latest merged options passed to MutationObserver.observe MUST preserve attributeOldValue!
    expect(observedOptions.length).toBeGreaterThanOrEqual(2);
    expect(observedOptions.at(-1)?.attributeOldValue).toBe(true);
    expect(receivedOldValues).toContain('v1');
  });

  it('executes all scheduled reads before writes and cancels pending jobs on dispose()', () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const cancelledIds: number[] = [];

    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
      cancelledIds.push(id);
      rafCallbacks.delete(id);
    });

    const hub = new DomEventHub();
    const order: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Interleave writes before reads; reads MUST still execute first
    hub.scheduleWrite(() => order.push('write-1'));
    hub.scheduleRead(() => order.push('read-1'));
    hub.scheduleRead(() => {
      order.push('read-throw');
      throw new Error('simulated read error');
    });
    hub.scheduleWrite(() => order.push('write-2'));
    hub.scheduleRead(() => order.push('read-2'));

    expect(rafCallbacks.size).toBe(1);
    const firstFrame = Array.from(rafCallbacks.values())[0];
    rafCallbacks.clear();
    firstFrame(16);

    expect(order).toEqual(['read-1', 'read-throw', 'read-2', 'write-1', 'write-2']);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    // Schedule new reads & writes, then dispose() BEFORE the frame fires
    const postDisposeCalls: string[] = [];
    hub.scheduleRead(() => postDisposeCalls.push('read-cancelled'));
    hub.scheduleWrite(() => postDisposeCalls.push('write-cancelled'));
    expect(rafCallbacks.size).toBe(1);
    const pendingId = Array.from(rafCallbacks.keys())[0];

    hub.dispose();

    expect(cancelledIds).toContain(pendingId);
    expect(rafCallbacks.size).toBe(0);
    expect(postDisposeCalls).toEqual([]);
  });

  function setupManualRafAndResizeObserver() {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const cancelledIds: number[] = [];

    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
      cancelledIds.push(id);
      rafCallbacks.delete(id);
    });

    let roCallback: ResizeObserverCallback | null = null;
    const observed: Element[] = [];
    const unobserved: Element[] = [];
    let disconnectCalls = 0;

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe(target: Element): void {
        observed.push(target);
      }
      unobserve(target: Element): void {
        unobserved.push(target);
      }
      disconnect(): void {
        disconnectCalls += 1;
      }
    }

    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    const flushRaf = (): number => {
      const batch = Array.from(rafCallbacks.values());
      rafCallbacks.clear();
      for (const fn of batch) fn(16);
      return batch.length;
    };

    const triggerResizeObserver = (
      entries: Array<{ target: Element; contentRect: { top: number; left: number; width: number; height: number } }>
    ): void => {
      expect(roCallback).not.toBeNull();
      roCallback!(entries as unknown as ResizeObserverEntry[], {} as ResizeObserver);
    };

    return {
      rafCallbacks,
      cancelledIds,
      observed,
      unobserved,
      getDisconnectCalls: () => disconnectCalls,
      flushRaf,
      triggerResizeObserver,
    };
  }

  function mockElementRect(node: Element, rect: BoxRect): void {
    vi.spyOn(node, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          x: rect.left,
          y: rect.top,
          toJSON: () => ({}),
        }) as DOMRect
    );
  }

  it('observeResize delivers true getBoundingClientRect() viewport coords (not contentRect 0,0) batched in rAF read phase', () => {
    const env = setupManualRafAndResizeObserver();
    const hub = new DomEventHub();
    const target = el('div');
    document.body.appendChild(target);

    let currentRect: BoxRect = { top: 140, left: 280, width: 300, height: 200 };
    vi.spyOn(target, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          ...currentRect,
          right: currentRect.left + currentRect.width,
          bottom: currentRect.top + currentRect.height,
          x: currentRect.left,
          y: currentRect.top,
          toJSON: () => ({}),
        }) as DOMRect
    );

    const ac = new AbortController();
    const delivered: BoxRect[] = [];
    const order: string[] = [];

    hub.observeResize(
      target,
      (rect) => {
        order.push('resize-read');
        delivered.push(rect);
      },
      ac.signal
    );

    // Initial measurement is batched into rAF, NOT synchronous
    expect(delivered).toHaveLength(0);
    expect(env.flushRaf()).toBe(1);
    expect(delivered).toEqual([{ top: 140, left: 280, width: 300, height: 200 }]);

    // Now simulate ResizeObserver firing with local contentRect { top: 0, left: 0, width: 300, height: 200 }
    // while true viewport getBoundingClientRect() has real non-zero offsets.
    order.length = 0;
    delivered.length = 0;
    currentRect = { top: 140, left: 280, width: 300, height: 200 };

    // Queue a write BEFORE ResizeObserver fires to verify observeResize executes in the rAF READ phase!
    hub.scheduleWrite(() => order.push('write'));
    env.triggerResizeObserver([
      {
        target,
        contentRect: { top: 0, left: 0, width: 300, height: 200 },
      },
    ]);

    // Must NOT invoke callback synchronously inside ResizeObserver callback
    expect(delivered).toHaveLength(0);

    env.flushRaf();
    expect(order).toEqual(['resize-read', 'write']);
    expect(delivered).toEqual([{ top: 140, left: 280, width: 300, height: 200 }]);
    expect(delivered[0].top).not.toBe(0);
    expect(delivered[0].left).not.toBe(0);

    ac.abort();
    hub.dispose();
  });

  it('observeResize refreshes viewport coordinates on window resize even when element dimensions stay constant', () => {
    const env = setupManualRafAndResizeObserver();
    const hub = new DomEventHub();
    const target = el('div');
    document.body.appendChild(target);

    let currentRect: BoxRect = { top: 140, left: 280, width: 300, height: 200 };
    vi.spyOn(target, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          ...currentRect,
          right: currentRect.left + currentRect.width,
          bottom: currentRect.top + currentRect.height,
          x: currentRect.left,
          y: currentRect.top,
          toJSON: () => ({}),
        }) as DOMRect
    );

    const ac = new AbortController();
    const delivered: BoxRect[] = [];
    hub.observeResize(target, (rect) => delivered.push(rect), ac.signal);

    env.flushRaf();
    expect(delivered).toEqual([{ top: 140, left: 280, width: 300, height: 200 }]);

    // Viewport shift WITHOUT changing element width/height (ResizeObserver does not fire)
    currentRect = { top: 225, left: 415, width: 300, height: 200 };
    window.dispatchEvent(new Event('resize'));

    // Refresh must be batched via rAF, not synchronous
    expect(delivered).toHaveLength(1);
    expect(env.flushRaf()).toBe(1);
    expect(delivered).toEqual([
      { top: 140, left: 280, width: 300, height: 200 },
      { top: 225, left: 415, width: 300, height: 200 },
    ]);

    ac.abort();
    hub.dispose();
  });

  it('observeResize aborts subscribers cleanly, unobserves on last listener, and removes window resize + disconnects RO on dispose()', () => {
    const env = setupManualRafAndResizeObserver();
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const hub = new DomEventHub();
    const target = el('div');
    document.body.appendChild(target);
    mockElementRect(target, { top: 80, left: 120, width: 400, height: 250 });

    const resizeAddCall = addSpy.mock.calls.find(([type]) => type === 'resize');
    expect(resizeAddCall).toBeDefined();
    const registeredWindowListener = resizeAddCall![1];

    // Pre-aborted signal MUST NOT observe or schedule callbacks
    const abortedCalls: BoxRect[] = [];
    hub.observeResize(target, (r) => abortedCalls.push(r), AbortSignal.abort());
    expect(env.observed).toHaveLength(0);
    expect(abortedCalls).toHaveLength(0);

    const acA = new AbortController();
    const acB = new AbortController();
    const callsA: BoxRect[] = [];
    const callsB: BoxRect[] = [];

    hub.observeResize(target, (r) => callsA.push(r), acA.signal);
    hub.observeResize(target, (r) => callsB.push(r), acB.signal);

    // Single ResizeObserver.observe() call per element even with multiple subscribers
    expect(env.observed).toEqual([target]);

    env.flushRaf();
    expect(callsA).toEqual([{ top: 80, left: 120, width: 400, height: 250 }]);
    expect(callsB).toEqual([{ top: 80, left: 120, width: 400, height: 250 }]);

    // Aborting first subscriber stops its notifications WITHOUT calling unobserve()
    acA.abort();
    expect(env.unobserved).toHaveLength(0);

    mockElementRect(target, { top: 96, left: 144, width: 400, height: 250 });
    env.triggerResizeObserver([
      { target, contentRect: { top: 0, left: 0, width: 400, height: 250 } },
    ]);
    env.flushRaf();

    expect(callsA).toHaveLength(1);
    expect(callsB).toHaveLength(2);
    expect(callsB[1]).toEqual({ top: 96, left: 144, width: 400, height: 250 });

    // Aborting last subscriber on target MUST call unobserve(target) and stop all notifications
    acB.abort();
    expect(env.unobserved).toEqual([target]);

    window.dispatchEvent(new Event('resize'));
    expect(env.rafCallbacks.size).toBe(0);
    expect(callsA).toHaveLength(1);
    expect(callsB).toHaveLength(2);

    // Subscribe to a second element and then dispose() before frame fires
    const target2 = el('div');
    document.body.appendChild(target2);
    mockElementRect(target2, { top: 10, left: 20, width: 50, height: 60 });
    const ac2 = new AbortController();
    const calls2: BoxRect[] = [];
    hub.observeResize(target2, (r) => calls2.push(r), ac2.signal);
    expect(env.rafCallbacks.size).toBe(1);
    const pendingRafId = Array.from(env.rafCallbacks.keys())[0];

    hub.dispose();

    expect(env.getDisconnectCalls()).toBe(1);
    expect(env.cancelledIds).toContain(pendingRafId);
    expect(env.rafCallbacks.size).toBe(0);
    expect(
      removeSpy.mock.calls.some(
        ([type, listener]) => type === 'resize' && listener === registeredWindowListener
      )
    ).toBe(true);

    // Post-dispose window resize MUST NOT schedule rAF or invoke callbacks
    window.dispatchEvent(new Event('resize'));
    expect(env.rafCallbacks.size).toBe(0);
    expect(calls2).toHaveLength(0);

    // Idempotent second dispose()
    expect(() => hub.dispose()).not.toThrow();
  });

  it('observeResize invalidates cached rect after last subscriber aborts so re-subscribing after layout shift does not deliver stale coords', () => {
    const env = setupManualRafAndResizeObserver();
    const hub = new DomEventHub();
    const target = el('div');
    document.body.appendChild(target);

    mockElementRect(target, { top: 100, left: 50, width: 300, height: 200 });
    const ac1 = new AbortController();
    const calls1: BoxRect[] = [];
    hub.observeResize(target, (r) => calls1.push(r), ac1.signal);
    env.flushRaf();
    expect(calls1).toEqual([{ top: 100, left: 50, width: 300, height: 200 }]);

    // Last subscriber leaves -> target is unobserved and no longer tracked
    ac1.abort();
    expect(env.unobserved).toEqual([target]);

    // Target moves while unobserved
    mockElementRect(target, { top: 320, left: 480, width: 300, height: 200 });

    // New subscriber attaches later -> MUST receive fresh viewport coordinates, never stale cached ones
    const ac2 = new AbortController();
    const calls2: BoxRect[] = [];
    hub.observeResize(target, (r) => calls2.push(r), ac2.signal);
    env.flushRaf();

    expect(calls2).toEqual([{ top: 320, left: 480, width: 300, height: 200 }]);

    ac2.abort();
    hub.dispose();
  });
});

describe('GatewayModuleLoader (adversarial)', () => {
  const RealBlob = globalThis.Blob;
  const CFG = {
    origin: 'http://127.0.0.1:45678',
    token: 'tok+en/with=special&chars#1',
    epoch: 7,
    role: 'primary' as const,
  };

  let blobSourceMap: WeakMap<Blob, string>;

  beforeEach(() => {
    blobSourceMap = new WeakMap<Blob, string>();

    class InspectableBlob extends RealBlob {
      constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options);
        const joined = (parts ?? []).map((p) => String(p)).join('');
        blobSourceMap.set(this, joined);
      }
    }

    vi.stubGlobal('Blob', InspectableBlob);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mockAssetFetch(files: Record<string, string | { status: number; body?: string }>) {
    const requests: Array<{ url: string; tokenHeader: string | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({ url, tokenHeader: headers.get('X-Apogee-Token') });

      const parsed = new URL(url);
      const assetPath = parsed.pathname.replace(/^\/assets\//, '');
      const entry = files[assetPath];
      if (!entry) {
        return new Response('Not Found', { status: 404 });
      }
      if (typeof entry === 'string') {
        return new Response(entry, {
          status: 200,
          headers: { 'content-type': 'text/javascript' },
        });
      }
      return new Response(entry.body ?? 'Error', { status: entry.status });
    });

    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, requests };
  }

  it('falls back to authenticated fetch with X-Apogee-Token and recursively rewrites ./ and ../ imports to executable modules', async () => {
    const created: Array<{ url: string; code: string }> = [];
    const revoked: string[] = [];

    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const code = blobSourceMap.get(obj as Blob) ?? '';
      // Encode as base64 data: ESM URL so Node's native import() executes the full rewritten graph
      const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
      created.push({ url, code });
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });

    const { requests } = mockAssetFetch({
      'plugins/feature/index.js': `
        import { add } from '../shared/math.js';
        import { double } from './sub/helper.js';
        export { LABEL } from '../shared/constants.js';
        export async function compute(v) {
          const lazy = await import('./lazy.js');
          return add(double(v), lazy.OFFSET);
        }
      `,
      'plugins/shared/math.js': `export const add = (a, b) => a + b;`,
      'plugins/feature/sub/helper.js': `
        import { FACTOR } from '../../shared/constants.js';
        export const double = (x) => x * FACTOR;
      `,
      'plugins/shared/constants.js': `
        import { BASE_NAME } from './base.js';
        export const FACTOR = 2;
        export const LABEL = BASE_NAME + '-ready';
      `,
      'plugins/shared/base.js': `export const BASE_NAME = 'apogee';`,
      'plugins/feature/lazy.js': `export const OFFSET = 10;`,
    });

    const loader = new GatewayModuleLoader(CFG);
    const mod = await loader.load<{
      LABEL: string;
      compute: (v: number) => Promise<number>;
    }>('/plugins/feature/index.js');

    expect(mod.LABEL).toBe('apogee-ready');
    expect(await mod.compute(16)).toBe(42);

    // Every fetched asset MUST include X-Apogee-Token header and properly encoded query param
    expect(requests.length).toBe(6);
    for (const req of requests) {
      expect(req.tokenHeader).toBe(CFG.token);
      expect(req.url).toContain(`token=${encodeURIComponent(CFG.token)}`);
      expect(req.url).toContain(`v=${CFG.epoch}`);
    }

    // All 6 rewritten modules created URLs and are revoked on dispose()
    expect(created.length).toBe(6);
    loader.dispose();
    expect(revoked).toHaveLength(6);
    for (const item of created) {
      expect(revoked).toContain(item.url);
    }

    // Idempotent second dispose() must not double-revoke
    loader.dispose();
    expect(revoked).toHaveLength(6);
  });

  it('rewrites relative ./ and ../ imports into blob: URLs and revokes them on dispose()', async () => {
    let seq = 0;
    const blobs = new Map<string, string>();
    const revoked: string[] = [];

    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:null/apogee-test-${++seq}`;
      blobs.set(url, blobSourceMap.get(obj as Blob) ?? '');
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });

    const { requests } = mockAssetFetch({
      'plugins/a/entry.js': `
        import { x } from './dep.js';
        import { y } from '../shared/util.js';
        export const sum = x + y;
      `,
      'plugins/a/dep.js': `export const x = 1;`,
      'plugins/shared/util.js': `export const y = 2;`,
    });

    const loader = new GatewayModuleLoader(CFG);
    // In Node, import('blob:...') rejects after blobFor() finishes constructing all blob: URLs.
    await expect(loader.load('plugins/a/entry.js')).rejects.toThrow();

    expect(requests).toHaveLength(3);
    expect(blobs.size).toBe(3);

    // Entry blob must have rewritten BOTH './dep.js' and '../shared/util.js' to blob: URLs
    const entryBlobCode = Array.from(blobs.values()).find((src) => src.includes('export const sum'));
    expect(entryBlobCode).toBeDefined();
    expect(entryBlobCode).not.toContain('./dep.js');
    expect(entryBlobCode).not.toContain('../shared/util.js');
    expect(entryBlobCode).toContain('blob:null/apogee-test-1');
    expect(entryBlobCode).toContain('blob:null/apogee-test-2');

    loader.dispose();
    expect(revoked.sort()).toEqual(Array.from(blobs.keys()).sort());
  });

  it('handles cyclic relative imports without hanging or infinite recursion', async () => {
    let seq = 0;
    const created: string[] = [];
    const revoked: string[] = [];

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:null/cycle-${++seq}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });

    const { requests } = mockAssetFetch({
      'plugins/cycle-a.js': `import { b } from './cycle-b.js'; export const a = () => b;`,
      'plugins/cycle-b.js': `import { a } from './cycle-a.js'; export const b = () => a;`,
    });

    const loader = new GatewayModuleLoader(CFG);

    // Must terminate quickly (no stack overflow / infinite recursion)
    const outcome = await Promise.race([
      loader.load('plugins/cycle-a.js').then(
        () => 'resolved',
        () => 'settled-after-blob'
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 500)),
    ]);

    expect(outcome).not.toBe('timeout');
    expect(requests).toHaveLength(2);
    expect(created).toHaveLength(2);

    loader.dispose();
    expect(revoked.sort()).toEqual(created.sort());
  });

  it('handles concurrent cyclic load() calls without deadlocking', async () => {
    let seq = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:null/conc-${++seq}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    // Delay fetch by a micro-turn so both inflight entries exist concurrently
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        await new Promise((r) => setTimeout(r, 15));
        const path = new URL(String(input)).pathname.replace(/^\/assets\//, '');
        if (path === 'plugins/ca.js') {
          return new Response(`import { b } from './cb.js'; export const a = 1;`, { status: 200 });
        }
        if (path === 'plugins/cb.js') {
          return new Response(`import { a } from './ca.js'; export const b = 2;`, { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      })
    );

    const loader = new GatewayModuleLoader(CFG);
    const race = await Promise.race([
      Promise.allSettled([loader.load('plugins/ca.js'), loader.load('plugins/cb.js')]).then(
        () => 'settled'
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('deadlock'), 500)),
    ]);

    loader.dispose();
    expect(race).toBe('settled');
  });

  it('propagates HTTP error responses cleanly and allows subsequent retries', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const code = blobSourceMap.get(obj as Blob) ?? '';
      const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });

    // 1. Entry returns HTTP 401
    mockAssetFetch({ 'plugins/unauth.js': { status: 401 } });
    const loader = new GatewayModuleLoader(CFG);
    await expect(loader.load('plugins/unauth.js')).rejects.toThrow(/HTTP 401/);
    expect(created).toHaveLength(0);

    // 2. Nested dependency returns HTTP 404
    mockAssetFetch({
      'plugins/broken.js': `import './ok.js'; import './missing.js';`,
      'plugins/ok.js': `export const ok = true;`,
    });
    await expect(loader.load('plugins/broken.js')).rejects.toThrow(/plugins\/missing\.js.*HTTP 404/);

    // 3. Recovery after transient 500: cache was NOT poisoned
    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) return new Response('Server Error', { status: 500 });
        return new Response(`export const recovered = true;`, { status: 200 });
      })
    );

    await expect(loader.load('plugins/flaky.js')).rejects.toThrow(/HTTP 500/);
    const recovered = await loader.load<{ recovered: boolean }>('plugins/flaky.js');
    expect(recovered.recovered).toBe(true);

    loader.dispose();
    expect(revoked).toHaveLength(created.length);
  });

  it('does not leak blob URLs created by an in-flight load() that resolves after dispose()', async () => {
    const created: string[] = [];
    const revoked: string[] = [];

    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:null/inflight-${created.length + 1}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
      revoked.push(url);
    });

    let releaseFetch!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            releaseFetch = resolve;
          })
      )
    );

    const loader = new GatewayModuleLoader(CFG);
    const pendingLoad = loader.load('plugins/slow.js').catch(() => {});

    // Wait until fetch is actually in flight
    await flushMicrotasks(10);
    await new Promise((r) => setTimeout(r, 10));

    // Dispose while fetch is still pending
    loader.dispose();

    // Now resolve the delayed fetch
    releaseFetch(new Response(`export const late = 1;`, { status: 200 }));
    await pendingLoad;

    // Zero leaked blob URLs: every created blob URL must have been revoked (or none created)
    expect(revoked.sort()).toEqual(created.sort());
  });
});

describe('RpcClient (adversarial)', () => {
  let origWindowName = '';

  class MockWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    static instances: MockWebSocket[] = [];

    readonly url: string;
    readyState = MockWebSocket.CONNECTING;
    readonly sent: string[] = [];
    closed = false;
    private readonly listeners = new Map<string, Set<(evt: unknown) => void>>();

    constructor(url: string) {
      this.url = url;
      MockWebSocket.instances.push(this);
    }

    addEventListener(type: string, fn: (evt: unknown) => void): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    send(data: string): void {
      this.sent.push(data);
    }

    close(): void {
      this.closed = true;
      this.readyState = MockWebSocket.CLOSED;
    }

    emitOpen(): void {
      this.readyState = MockWebSocket.OPEN;
      for (const fn of this.listeners.get('open') ?? []) fn({});
    }

    emitClose(): void {
      this.readyState = MockWebSocket.CLOSED;
      for (const fn of this.listeners.get('close') ?? []) fn({});
    }
  }

  beforeEach(() => {
    origWindowName = window.name;
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    window.name = origWindowName;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('emits distinct window_ids for two RpcClient instances sharing the same role and epoch when window.name is empty, and keeps each instance stable across reconnects', () => {
    vi.useFakeTimers();
    window.name = '';

    for (const role of ['sub-panel', 'primary'] as const) {
      MockWebSocket.instances = [];
      const clientA = new RpcClient({
        origin: 'http://127.0.0.1:45678',
        token: 'tok-abc',
        epoch: 42,
        role,
      });
      const clientB = new RpcClient({
        origin: 'http://127.0.0.1:45678',
        token: 'tok-abc',
        epoch: 42,
        role,
      });

      clientA.connect();
      clientB.connect();
      expect(MockWebSocket.instances).toHaveLength(2);

      const wsA = MockWebSocket.instances[0];
      const wsB = MockWebSocket.instances[1];
      wsA.emitOpen();
      wsB.emitOpen();

      expect(wsA.sent).toHaveLength(1);
      expect(wsB.sent).toHaveLength(1);

      const helloA = JSON.parse(wsA.sent[0]) as {
        type: string;
        window_id: string;
        surface_role: string;
      };
      const helloB = JSON.parse(wsB.sent[0]) as {
        type: string;
        window_id: string;
        surface_role: string;
      };

      expect(helloA.type).toBe('hello');
      expect(helloB.type).toBe('hello');
      expect(helloA.surface_role).toBe(role);
      expect(helloB.surface_role).toBe(role);
      expect(helloA.window_id).toMatch(new RegExp(`^${role}-42-[a-z0-9]+$`));
      expect(helloB.window_id).toMatch(new RegExp(`^${role}-42-[a-z0-9]+$`));
      expect(helloA.window_id).not.toBe(helloB.window_id);

      // Reconnecting clientA must retain its own fallback window_id
      wsA.emitClose();
      vi.advanceTimersByTime(1000);
      expect(MockWebSocket.instances).toHaveLength(3);
      const wsAReconnect = MockWebSocket.instances[2];
      wsAReconnect.emitOpen();
      const helloAReconnect = JSON.parse(wsAReconnect.sent[0]) as { window_id: string };
      expect(helloAReconnect.window_id).toBe(helloA.window_id);

      clientA.dispose();
      clientB.dispose();
    }
  });

  it('preserves non-empty window.name verbatim in hello and defaults omitted role to primary', () => {
    window.name = 'antigravity-window-main-7';

    const client = new RpcClient({
      origin: 'http://127.0.0.1:45678',
      token: 'secret-tok',
      epoch: 9,
    });

    client.connect();
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toBe('ws://127.0.0.1:45678/ws?token=secret-tok');

    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    const hello = JSON.parse(ws.sent[0]) as {
      type: string;
      window_id: string;
      surface_role: string;
    };
    expect(hello).toMatchObject({
      type: 'hello',
      window_id: 'antigravity-window-main-7',
      surface_role: 'primary',
    });

    client.dispose();
    expect(ws.closed).toBe(true);
  });
});
