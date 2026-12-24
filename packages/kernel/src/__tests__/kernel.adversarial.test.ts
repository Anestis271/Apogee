import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdaptivePalette, ApogeeConfig, PluginId } from '@apogee/protocol';
import { type BoxRect, DomEventHub } from '../dom-hub';
import {
  HostAdapter,
  type HostSlotId,
  type SoftGlassTargetDescriptor,
  type SubPanelIframeTarget,
  type SwarmHiveStageDescriptor,
} from '../host-adapter';
import { GatewayModuleLoader } from '../module-loader';
import {
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  PluginRegistry,
  bootApogee,
  matchesHostWindowTitle,
  type ApogeePlugin,
  type PluginContext,
} from '../index';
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
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            releaseFetch = resolve;
            markFetchStarted();
          })
      )
    );

    const loader = new GatewayModuleLoader(CFG);
    const pendingLoad = loader.load('plugins/slow.js').catch(() => {});

    // Wait deterministically until fallback fetch is actually in flight
    await fetchStarted;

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

describe('matchesHostWindowTitle (adversarial)', () => {
  it('accepts exact matches ignoring leading and trailing whitespace', () => {
    expect(matchesHostWindowTitle('Apogee - Antigravity', 'Apogee - Antigravity')).toBe(true);
    expect(matchesHostWindowTitle('  Apogee - Antigravity  ', 'Apogee - Antigravity')).toBe(true);
    expect(matchesHostWindowTitle('Apogee - Antigravity', '\tApogee - Antigravity\n')).toBe(true);
    // Identical short titles (including literal ellipsis strings) are exact matches
    expect(matchesHostWindowTitle('A', 'A')).toBe(true);
    expect(matchesHostWindowTitle('App', 'App')).toBe(true);
    expect(matchesHostWindowTitle('...', '...')).toBe(true);
    expect(matchesHostWindowTitle('A...', 'A...')).toBe(true);
  });

  it('matches ASCII "..." and Unicode "\\u2026" ellipsis-truncated prefixes symmetrically at length >= 4', () => {
    const full = 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity';
    const truncAscii = 'WebGL2 vs WebGPU Comparis...';
    const truncUnicode = 'WebGL2 vs WebGPU Comparis\u2026';

    expect(matchesHostWindowTitle(truncAscii, full)).toBe(true);
    expect(matchesHostWindowTitle(full, truncAscii)).toBe(true);
    expect(matchesHostWindowTitle(truncUnicode, full)).toBe(true);
    expect(matchesHostWindowTitle(full, truncUnicode)).toBe(true);

    // Exact 4-character prefix boundary
    expect(matchesHostWindowTitle('Apog...', 'Apogee - Antigravity')).toBe(true);
    expect(matchesHostWindowTitle('Apogee - Antigravity', 'Apog...')).toBe(true);
    expect(matchesHostWindowTitle('Apog\u2026', 'Apogee - Antigravity')).toBe(true);
    expect(matchesHostWindowTitle('Apogee - Antigravity', 'Apog\u2026')).toBe(true);

    // Leading/trailing whitespace around truncated title
    expect(matchesHostWindowTitle('  Apogee...  ', '  Apogee - Antigravity  ')).toBe(true);
    // Prefix equals full non-truncated counterpart
    expect(matchesHostWindowTitle('Apogee...', 'Apogee')).toBe(true);
    expect(matchesHostWindowTitle('Apogee', 'Apogee\u2026')).toBe(true);
    // CJK 4-char truncated prefix
    expect(matchesHostWindowTitle('测试项目\u2026', '测试项目空间 - Antigravity')).toBe(true);
  });

  it('blocks short-prefix spoofing (< 4 chars before ellipsis) symmetrically against non-identical titles', () => {
    const target = 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity';
    const shortSpoofs = [
      'W...',
      'We...',
      'Web...',
      'W\u2026',
      'We\u2026',
      'Web\u2026',
      '...',
      '\u2026',
      '   ...',
      '   \u2026',
      '\t...\n',
      '......',
    ];

    for (const spoof of shortSpoofs) {
      expect(matchesHostWindowTitle(spoof, target), `spoof=${JSON.stringify(spoof)} (arg 1)`).toBe(
        false
      );
      expect(matchesHostWindowTitle(target, spoof), `spoof=${JSON.stringify(spoof)} (arg 2)`).toBe(
        false
      );
    }

    expect(matchesHostWindowTitle('A...', 'Apogee - Antigravity')).toBe(false);
    expect(matchesHostWindowTitle('Apogee - Antigravity', 'A...')).toBe(false);
  });

  it('rejects distinct window titles, non-ellipsis prefixes, malformed dots, and mid-string substrings', () => {
    expect(matchesHostWindowTitle('Project A - Antigravity', 'Project B - Antigravity')).toBe(
      false
    );
    expect(
      matchesHostWindowTitle(
        'DevTools - http://127.0.0.1:58075/...',
        'WebGL2 vs WebGPU Comparison - Apogee - Antigravity'
      )
    ).toBe(false);
    // Non-ellipsis prefix must NOT match
    expect(matchesHostWindowTitle('Apogee', 'Apogee - Antigravity')).toBe(false);
    expect(matchesHostWindowTitle('Apogee - Antigravity', 'Apogee')).toBe(false);
    expect(
      matchesHostWindowTitle(
        'WebGL2 vs WebGPU Comparis',
        'WebGL2 vs WebGPU Comparison - Apogee - Antigravity'
      )
    ).toBe(false);
    // Two dots is not an ellipsis
    expect(matchesHostWindowTitle('Apogee..', 'Apogee - Antigravity')).toBe(false);
    // Mid-string ellipsis is not a trailing truncation
    expect(matchesHostWindowTitle('Apogee...Antigravity', 'Apogee - Antigravity')).toBe(false);
    // Substring match not at start
    expect(matchesHostWindowTitle('Antigravity...', 'Apogee - Antigravity')).toBe(false);
    // Mismatching prefix with ellipsis
    expect(matchesHostWindowTitle('Project A - Anti...', 'Project B - Antigravity')).toBe(false);
  });

  it('falls back to true when either title is empty, whitespace-only, null, or undefined', () => {
    const emptyish: Array<string | null | undefined> = [null, undefined, '', '   ', '\t\r\n'];
    for (const val of emptyish) {
      expect(matchesHostWindowTitle(val, 'Apogee - Antigravity')).toBe(true);
      expect(matchesHostWindowTitle('Apogee - Antigravity', val)).toBe(true);
    }
    expect(matchesHostWindowTitle(null, null)).toBe(true);
    expect(matchesHostWindowTitle(undefined, undefined)).toBe(true);
    expect(matchesHostWindowTitle('', '')).toBe(true);
  });
});

describe('PerfGovernor (adversarial)', () => {
  const governors: PerfGovernor[] = [];
  let origTitle = '';
  let origOwnHiddenDesc: PropertyDescriptor | undefined;
  let origOwnHasFocusDesc: PropertyDescriptor | undefined;
  let docHidden = false;
  let docHasFocus = true;

  function installDocState(initial: { hidden?: boolean; hasFocus?: boolean } = {}): void {
    docHidden = initial.hidden ?? false;
    docHasFocus = initial.hasFocus ?? true;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => docHidden,
    });
    Object.defineProperty(document, 'hasFocus', {
      configurable: true,
      writable: true,
      value: () => docHasFocus,
    });
  }

  function createGovernor(host = new HostAdapter(document)): {
    gov: PerfGovernor;
    host: HostAdapter;
    transitions: string[];
    ac: AbortController;
  } {
    const gov = new PerfGovernor(host);
    governors.push(gov);
    const transitions: string[] = [];
    const ac = new AbortController();
    gov.subscribe((state) => {
      transitions.push(state);
    }, ac.signal);
    // subscribe() synchronously emits the initial state; clear so assertions track subsequent transitions
    expect(transitions).toEqual([gov.state]);
    transitions.length = 0;
    return { gov, host, transitions, ac };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    origTitle = document.title;
    origOwnHiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden');
    origOwnHasFocusDesc = Object.getOwnPropertyDescriptor(document, 'hasFocus');
    document.body.replaceChildren();
    document.title = 'Apogee - Antigravity';
    installDocState({ hidden: false, hasFocus: true });
  });

  afterEach(() => {
    while (governors.length > 0) {
      governors.pop()!.dispose();
    }
    document.body.replaceChildren();
    document.title = origTitle;
    if (origOwnHiddenDesc) {
      Object.defineProperty(document, 'hidden', origOwnHiddenDesc);
    } else {
      Reflect.deleteProperty(document, 'hidden');
    }
    if (origOwnHasFocusDesc) {
      Object.defineProperty(document, 'hasFocus', origOwnHasFocusDesc);
    } else {
      Reflect.deleteProperty(document, 'hasFocus');
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('stays active on window.blur when focus moves into an embedded Swarm/iframe (document.hasFocus() remains true)', () => {
    const { gov, transitions } = createGovernor();
    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    // Focus moves into a nested iframe: window fires blur, but document.hasFocus() remains true
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    // Flush setTimeout(0) and repeated iframe blur events + poll ticks
    vi.advanceTimersByTime(0);
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(50);
    vi.advanceTimersByTime(400);

    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);
    expect(transitions).not.toContain('blurred');
    expect(transitions).toEqual([]);
  });

  it('transitions to blurred within one poll cycle (<= 400ms) on delayed OS blur out of an embedded iframe', () => {
    const { gov, transitions } = createGovernor();

    // First enter embedded iframe focus
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(gov.state).toBe('active');

    // User Alt-Tabs away while focused inside the iframe: no second window.blur fires,
    // only document.hasFocus() flips to false
    docHasFocus = false;
    vi.advanceTimersByTime(400);

    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);
  });

  it('resumes cleanly to active (not idle) within one poll cycle on direct OS return into an embedded iframe', () => {
    const { gov, transitions } = createGovernor();

    // Enter iframe focus, then OS blur
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    docHasFocus = false;
    vi.advanceTimersByTime(400);
    expect(gov.state).toBe('blurred');

    // Stay blurred longer than the 5s idle threshold
    vi.advanceTimersByTime(10_000);
    expect(gov.state).toBe('blurred');

    // Direct OS click back into the iframe: no window.focus fires, document.hasFocus() flips true
    docHasFocus = true;
    vi.advanceTimersByTime(400);

    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);
    expect(transitions).toEqual(['blurred', 'active']);

    // Idle timer must have been reset on return: still active after 2s, enters idle only after >5s
    vi.advanceTimersByTime(2_000);
    expect(gov.state).toBe('active');
    vi.advanceTimersByTime(4_000);
    expect(gov.state).toBe('idle');
  });

  it('immediately transitions to blurred (0ms latency) on true OS blur from primary window even if setHostFocus(true) was previously called', () => {
    const { gov, host, transitions } = createGovernor();
    expect(host.hasActiveBrowserHole()).toBe(false);

    // Host focus was previously reported true, but no browser hole is active
    gov.setHostFocus(true, 'Apogee - Antigravity');

    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));

    // Strictly 0ms latency — BEFORE advancing any timers
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);

    // Remains blurred across subsequent timer & poll flushes
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(400);
    vi.advanceTimersByTime(1_000);
    expect(gov.state).toBe('blurred');
    expect(transitions).toEqual(['blurred']);
  });

  it('keeps active during Built-in Browser (WebContentsView) focus with active browser hole and matching/ellipsis-truncated title', () => {
    document.title = 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity';
    const hole = el('div', { 'data-browser-hole': 'true' });
    document.body.appendChild(hole);

    const { gov, host, transitions } = createGovernor();
    expect(host.hasActiveBrowserHole()).toBe(true);

    // Ellipsis-truncated Win32 title (ASCII ...)
    gov.setHostFocus(true, 'WebGL2 vs WebGPU Comparis...');

    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(400);
    vi.advanceTimersByTime(1_000);

    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);
    expect(transitions).not.toContain('blurred');

    // Unicode ellipsis truncated title also stays active
    gov.setHostFocus(true, 'WebGL2 vs WebGPU Comparis\u2026');
    vi.advanceTimersByTime(400);
    expect(gov.state).toBe('active');
    expect(transitions).not.toContain('blurred');
  });

  it('handles Built-in Browser OS Alt-Tab blur and direct Alt-Tab return immediately via setHostFocus', () => {
    document.title = 'WebGL2 vs WebGPU Comparison - Apogee - Antigravity';
    document.body.appendChild(el('div', { 'data-browser-hole': 'true' }));

    const { gov, transitions } = createGovernor();
    gov.setHostFocus(true, 'WebGL2 vs WebGPU Comparis...');

    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(gov.state).toBe('active');

    // Alt-Tab to another OS application -> immediate blur
    gov.setHostFocus(false, null);
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);

    // Stay away longer than 5s idle threshold
    vi.advanceTimersByTime(8_000);
    expect(gov.state).toBe('blurred');

    // Direct Alt-Tab back into Antigravity's Built-in Browser pane -> immediate resume to active
    gov.setHostFocus(true, 'WebGL2 vs WebGPU Comparis...');
    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);
    expect(transitions).toEqual(['blurred', 'active']);
  });

  it('disambiguates multiple Antigravity windows and pauses unfocused secondary windows with active browser holes', () => {
    document.title = 'Apogee - Antigravity';
    document.body.appendChild(el('div', { 'data-browser-hole': 'true' }));

    const { gov, transitions } = createGovernor();

    // Another Antigravity window is in the foreground
    gov.setHostFocus(true, 'Other Project - Antigravity');
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);

    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);

    // Switching foreground to THIS window immediately resumes
    gov.setHostFocus(true, 'Apogee - Antigravity');
    expect(gov.state).toBe('active');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    // Switching directly to another Antigravity window (without focused=false) immediately pauses
    gov.setHostFocus(true, 'Other Project - Antigravity');
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);

    // Short-prefix spoofing title MUST NOT match this window
    gov.setHostFocus(true, 'A...');
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
  });

  it('transitions to blurred when browser hole closes, toggles false, or setHostFocus(null) arrives while blurred', () => {
    document.title = 'Apogee - Antigravity';

    // Case 1: DOM removal of [data-browser-hole="true"]
    const holeA = el('div', { 'data-browser-hole': 'true' });
    document.body.appendChild(holeA);
    const case1 = createGovernor();
    case1.gov.setHostFocus(true, 'Apogee - Antigravity');
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(case1.gov.state).toBe('active');

    holeA.remove();
    expect(case1.host.hasActiveBrowserHole()).toBe(false);
    vi.advanceTimersByTime(400);
    expect(case1.gov.state).toBe('blurred');
    expect(case1.gov.shouldSuspendAmbient()).toBe(true);
    case1.gov.dispose();

    // Case 2: Attribute toggled to data-browser-hole="false"
    docHasFocus = true;
    const holeB = el('div', { 'data-browser-hole': 'true' });
    document.body.appendChild(holeB);
    const case2 = createGovernor();
    case2.gov.setHostFocus(true, 'Apogee - Antigravity');
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(case2.gov.state).toBe('active');

    holeB.setAttribute('data-browser-hole', 'false');
    expect(case2.host.hasActiveBrowserHole()).toBe(false);
    vi.advanceTimersByTime(400);
    expect(case2.gov.state).toBe('blurred');
    case2.gov.dispose();
    holeB.remove();

    // Case 3: macOS/Linux fallback or WS disconnect -> setHostFocus(null)
    docHasFocus = true;
    const holeC = el('div', { 'data-browser-hole': 'true' });
    document.body.appendChild(holeC);
    const case3 = createGovernor();
    case3.gov.setHostFocus(true, 'Apogee - Antigravity');
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(0);
    expect(case3.gov.state).toBe('active');

    case3.gov.setHostFocus(null);
    expect(case3.gov.state).toBe('blurred');
    expect(case3.gov.shouldSuspendAmbient()).toBe(true);
    case3.gov.dispose();
    holeC.remove();
  });

  it('ignores Apogee-owned elements claiming data-browser-hole="true"', () => {
    const owned = el('div', { 'data-apogee-owned': '1' });
    owned.appendChild(el('div', { 'data-browser-hole': 'true' }));
    document.body.appendChild(owned);
    document.body.appendChild(el('div', { 'data-apogee-owned': '1', 'data-browser-hole': 'true' }));

    const { gov, host } = createGovernor();
    expect(host.hasActiveBrowserHole()).toBe(false);

    gov.setHostFocus(true, 'Apogee - Antigravity');
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('blurred');
  });

  it('gives document.hidden absolute priority over document.hasFocus() and setHostFocus(true)', () => {
    document.body.appendChild(el('div', { 'data-browser-hole': 'true' }));
    const { gov, transitions } = createGovernor();
    gov.setHostFocus(true, 'Apogee - Antigravity');
    expect(gov.state).toBe('active');

    // Hide document while both document.hasFocus() and setHostFocus(true) are true
    docHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gov.state).toBe('hidden');
    expect(gov.shouldSuspendAmbient()).toBe(true);

    // Must remain hidden across focus/hostFocus/pointer/poll stimuli
    window.dispatchEvent(new Event('focus'));
    gov.setHostFocus(true, 'Apogee - Antigravity');
    window.dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(1_000);
    expect(gov.state).toBe('hidden');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['hidden']);

    // Unhiding while focused returns to active
    docHidden = false;
    docHasFocus = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gov.state).toBe('active');

    // Constructing while already hidden starts in hidden
    docHidden = true;
    const hiddenGov = new PerfGovernor(new HostAdapter(document));
    governors.push(hiddenGov);
    expect(hiddenGov.state).toBe('hidden');
    expect(hiddenGov.shouldSuspendAmbient()).toBe(true);
  });

  it('safely falls back on window.blur and window.focus when document.hasFocus throws or is undefined', () => {
    // Case A: document.hasFocus throws
    Object.defineProperty(document, 'hasFocus', {
      configurable: true,
      writable: true,
      value: () => {
        throw new DOMException('hasFocus blocked', 'SecurityError');
      },
    });

    const caseA = createGovernor();
    expect(caseA.gov.state).toBe('active');

    expect(() => window.dispatchEvent(new Event('blur'))).not.toThrow();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(caseA.gov.state).toBe('blurred');
    expect(caseA.gov.shouldSuspendAmbient()).toBe(true);

    expect(() => window.dispatchEvent(new Event('focus'))).not.toThrow();
    expect(caseA.gov.state).toBe('active');
    expect(caseA.gov.shouldSuspendAmbient()).toBe(false);
    caseA.gov.dispose();

    // Case B: document.hasFocus is undefined
    Object.defineProperty(document, 'hasFocus', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const caseB = createGovernor();
    expect(caseB.gov.state).toBe('active');

    expect(() => window.dispatchEvent(new Event('blur'))).not.toThrow();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(caseB.gov.state).toBe('blurred');

    expect(() => window.dispatchEvent(new Event('focus'))).not.toThrow();
    expect(caseB.gov.state).toBe('active');
    caseB.gov.dispose();
  });

  it('does not wake out of blurred when pointermove hovers over an unfocused window', () => {
    const { gov, transitions } = createGovernor();

    // Verify pointermove works when focused+idle (proves listener is wired)
    vi.advanceTimersByTime(6_000);
    expect(gov.state).toBe('idle');
    window.dispatchEvent(new Event('pointermove'));
    expect(gov.state).toBe('active');

    // Now truly blur the window
    transitions.length = 0;
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('blurred');
    expect(transitions).toEqual(['blurred']);

    // Hovering pointer over the unfocused window must NEVER wake it
    window.dispatchEvent(new Event('pointermove'));
    document.body.dispatchEvent(new Event('pointermove', { bubbles: true }));
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(400);

    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);
  });

  it('leaves zero post-dispose residue across events, timers, setHostFocus, and aborted subscribers', () => {
    const { gov, transitions } = createGovernor();

    // Mid-flight aborted subscriber receives only initial state and zero updates after abort
    const midAc = new AbortController();
    const midCalls: string[] = [];
    gov.subscribe((s) => midCalls.push(s), midAc.signal);
    expect(midCalls).toEqual(['active']);
    midAc.abort();

    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(transitions).toEqual(['blurred']);
    expect(midCalls).toEqual(['active']);

    const countBeforeDispose = transitions.length;
    gov.dispose();
    // Idempotent second dispose()
    expect(() => gov.dispose()).not.toThrow();

    // Zero pending timers left behind after dispose()
    expect(vi.getTimerCount()).toBe(0);

    // Exhaustive post-dispose stimuli must not throw or invoke listeners
    expect(() => {
      docHasFocus = true;
      window.dispatchEvent(new Event('focus'));
      docHasFocus = false;
      window.dispatchEvent(new Event('blur'));
      docHidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
      docHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pointermove'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      gov.setHostFocus(true, 'Apogee - Antigravity');
      gov.setHostFocus(false, null);
      gov.setHostFocus(null);
      vi.advanceTimersByTime(20_000);
    }).not.toThrow();

    expect(transitions).toHaveLength(countBeforeDispose);
    expect(midCalls).toEqual(['active']);
  });

  it('ignores pre-aborted AbortSignal passed to subscribe() without invoking or leaking the listener', () => {
    const { gov } = createGovernor();
    const preAbortedCalls: string[] = [];

    gov.subscribe((s) => preAbortedCalls.push(s), AbortSignal.abort());
    expect(preAbortedCalls).toEqual([]);

    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    docHasFocus = true;
    window.dispatchEvent(new Event('focus'));

    expect(preAbortedCalls).toEqual([]);
  });

  it('catches async Chromium hasFocus() flip before setTimeout(0) flush on window.blur', () => {
    const { gov, transitions } = createGovernor();

    // During the synchronous blur event, document.hasFocus() is momentarily still true,
    // then flips false before the setTimeout(0) deferred check runs
    docHasFocus = true;
    window.dispatchEvent(new Event('blur'));
    docHasFocus = false;
    vi.advanceTimersByTime(0);

    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
    expect(transitions).toEqual(['blurred']);
  });

  it('handles setHostFocus race ordering, missing-title fallback, and deduplicates repeated calls', () => {
    document.title = 'Apogee - Antigravity';
    const hole = el('div', { 'data-browser-hole': 'true' });
    document.body.appendChild(hole);

    const { gov, transitions } = createGovernor();

    // Race: window.blur fires BEFORE daemon sends HostFocusChanged
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('blurred');

    // Late-arriving matching HostFocusChanged immediately recovers Built-in Browser focus
    gov.setHostFocus(true, 'Apogee - Antigravity');
    expect(gov.state).toBe('active');
    expect(transitions).toEqual(['blurred', 'active']);

    // Repeated identical setHostFocus calls must not emit duplicate notifications
    gov.setHostFocus(true, 'Apogee - Antigravity');
    gov.setHostFocus(true, 'Apogee - Antigravity');
    expect(transitions).toEqual(['blurred', 'active']);

    // Sustained work inside Built-in Browser (>5s without outer DOM input) never suspends ambient
    vi.advanceTimersByTime(10_000);
    expect(gov.state).not.toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    // Null/empty foreground title falls back to matching when browser hole is active
    gov.setHostFocus(true, null);
    expect(gov.state).not.toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(false);
    gov.setHostFocus(true, '   ');
    expect(gov.state).not.toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(false);

    // Without a browser hole, setHostFocus(true, matchingTitle) MUST NOT wake a blurred window
    hole.remove();
    gov.setHostFocus(false, null);
    expect(gov.state).toBe('blurred');
    gov.setHostFocus(true, 'Apogee - Antigravity');
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
  });

  it('does not wake to active when wheel-scrolling or keydown hits an unfocused window or on background unhide', () => {
    const { gov } = createGovernor();

    // Blur the window
    docHasFocus = false;
    window.dispatchEvent(new Event('blur'));
    expect(gov.state).toBe('blurred');

    // Inactive-window wheel scroll (default Windows/macOS hover-scroll) must not leave state active
    window.dispatchEvent(new Event('wheel'));
    expect(gov.shouldSuspendAmbient()).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);

    // Synthetic keydown on unfocused window must not wake blurred state
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    vi.advanceTimersByTime(1_000);
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);

    // Hide then unhide while still unfocused (restored behind another window)
    docHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gov.state).toBe('hidden');

    docHidden = false;
    docHasFocus = false;
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(400);
    expect(gov.state).toBe('blurred');
    expect(gov.shouldSuspendAmbient()).toBe(true);
  });
});

describe('HostAdapter.collectRegionBBorderTargets — side-panel divider (adversarial)', () => {
  function mockRect(
    node: Element,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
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
          toJSON: () => rect,
        }) as DOMRect
    );
  }

  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('collects ONLY [data-side-panel-body] in sidePanelDividers when docked alongside Region B peers (never main body, strip, tiling pane, or hoisted rim)', () => {
    const shell = el('div', { class: 'agy-shell' });
    const insetShell = el('div', { class: 'agy-inset-shell' });
    const sheet = el('div', { class: 'agy-sheet', 'data-side-panel-docked': 'true' });

    const mainBody = el('div', { 'data-main-content-body': 'true' });
    const sidePanelBody = el('div', { 'data-side-panel-body': 'true' });
    const sidePanelStrip = el('div', { 'data-side-panel-strip': '' });
    const tilingPane = el('div', { 'data-tiling-pane': '' });
    const hoistedSlotRim = el('div', { 'data-hoisted-slot-rim': 'side' });

    sheet.append(mainBody, sidePanelBody, sidePanelStrip, tilingPane, hoistedSlotRim);
    insetShell.appendChild(sheet);
    shell.appendChild(insetShell);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const result = adapter.collectRegionBBorderTargets();

    expect(result.insetShells).toContain(insetShell);
    expect(result.insetShells).toContain(sheet);
    expect(result.bodies).toEqual(
      expect.arrayContaining([
        mainBody,
        sidePanelBody,
        sidePanelStrip,
        tilingPane,
        hoistedSlotRim,
      ])
    );
    expect(result.sidePanelDividers).toEqual([sidePanelBody]);
    expect(result.sidePanelDividers).not.toContain(mainBody);
    expect(result.sidePanelDividers).not.toContain(sidePanelStrip);
    expect(result.sidePanelDividers).not.toContain(tilingPane);
    expect(result.sidePanelDividers).not.toContain(hoistedSlotRim);

    // Boolean empty attributes (data-side-panel-docked="" and data-side-panel-body="") are also truthy
    sheet.setAttribute('data-side-panel-docked', '');
    sidePanelBody.setAttribute('data-side-panel-body', '');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([sidePanelBody]);
  });

  it('suppresses sidePanelDividers whenever .agy-sheet is maximized ("true", boolean "", or non-"false") even when docked, and allows divider on maximized="false"', () => {
    const sheet = el('div', {
      class: 'agy-sheet',
      'data-side-panel-docked': 'true',
      'data-side-panel-maximized': 'true',
    });
    const mainBody = el('div', { 'data-main-content-body': 'true' });
    const sidePanelBody = el('div', { 'data-side-panel-body': 'true' });
    sheet.append(mainBody, sidePanelBody);
    document.body.appendChild(sheet);

    const adapter = new HostAdapter(document);

    // Maximized="true" + docked="true" -> suppressed, while Region B bodies stay collected
    const maxedTrue = adapter.collectRegionBBorderTargets();
    expect(maxedTrue.bodies).toEqual(expect.arrayContaining([mainBody, sidePanelBody]));
    expect(maxedTrue.sidePanelDividers).toEqual([]);

    // Boolean empty data-side-panel-maximized="" + docked="true" -> suppressed
    sheet.setAttribute('data-side-panel-maximized', '');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

    // Non-"false" truthy value -> suppressed
    sheet.setAttribute('data-side-panel-maximized', '1');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

    // Maximized="true" / "" without data-side-panel-docked (visible mainBody present) -> suppressed
    sheet.removeAttribute('data-side-panel-docked');
    sheet.setAttribute('data-side-panel-maximized', 'true');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);
    sheet.setAttribute('data-side-panel-maximized', '');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

    // Maximized="false" without data-side-panel-docked (sharing with visible mainBody) -> allowed
    sheet.setAttribute('data-side-panel-maximized', 'false');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([sidePanelBody]);

    // Maximized="false" with data-side-panel-docked="true" -> allowed
    sheet.setAttribute('data-side-panel-docked', 'true');
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([sidePanelBody]);
  });

  it('blocks explicitly undocked sheets, isolates sibling .agy-sheet instances, handles sheetless fallback, and rejects "false" string attributes', () => {
    const adapter = new HostAdapter(document);

    // 1. Explicitly undocked sheet MUST suppress divider even when a visible [data-main-content-body] exists
    const undockedSheet = el('div', {
      class: 'agy-sheet',
      'data-side-panel-docked': 'false',
    });
    const undockedMain = el('div', { 'data-main-content-body': 'true' });
    const undockedSide = el('div', { 'data-side-panel-body': 'true' });
    undockedSheet.append(undockedMain, undockedSide);

    // 2. Multi-sheet isolation:
    //    - sheetWithMainOnly has a visible [data-main-content-body]
    //    - soloSideSheet has NO data-side-panel-docked and NO [data-main-content-body] -> MUST NOT borrow main from sibling sheet!
    const sheetWithMainOnly = el('div', { class: 'agy-sheet' });
    sheetWithMainOnly.appendChild(el('div', { 'data-main-content-body': 'true' }));

    const soloSideSheet = el('div', { class: 'agy-sheet' });
    const soloSide = el('div', { 'data-side-panel-body': 'true' });
    soloSideSheet.appendChild(soloSide);

    // 3. Sheet with BOTH visible mainBody and sidePanelBody (no explicit docked attr) -> allowed ONLY for its own side panel
    const pairedSheet = el('div', { class: 'agy-sheet' });
    pairedSheet.appendChild(el('div', { 'data-main-content-body': 'true' }));
    const pairedSide = el('div', { 'data-side-panel-body': 'true' });
    pairedSheet.appendChild(pairedSide);

    // 4. False-string edge cases:
    //    - [data-side-panel-body="false"] inside docked sheet -> excluded
    const falseSideSheet = el('div', { class: 'agy-sheet', 'data-side-panel-docked': 'true' });
    const falseSide = el('div', { 'data-side-panel-body': 'false' });
    falseSideSheet.appendChild(falseSide);

    //    - [data-main-content-body="false"] in sheet without docked attr -> does NOT count as visible main body
    const falseMainSheet = el('div', { class: 'agy-sheet' });
    falseMainSheet.appendChild(el('div', { 'data-main-content-body': 'false' }));
    const sideWithFalseMain = el('div', { 'data-side-panel-body': 'true' });
    falseMainSheet.appendChild(sideWithFalseMain);

    document.body.append(
      undockedSheet,
      sheetWithMainOnly,
      soloSideSheet,
      pairedSheet,
      falseSideSheet,
      falseMainSheet
    );

    const targets = adapter.collectRegionBBorderTargets();
    expect(targets.sidePanelDividers).toEqual([pairedSide]);
    expect(targets.sidePanelDividers).not.toContain(undockedSide);
    expect(targets.sidePanelDividers).not.toContain(soloSide);
    expect(targets.sidePanelDividers).not.toContain(falseSide);
    expect(targets.sidePanelDividers).not.toContain(sideWithFalseMain);

    // 5. Sheetless fallback: [data-side-panel-body] outside any .agy-sheet requires a visible [data-main-content-body] in document
    document.body.replaceChildren();
    const orphanSide = el('div', { 'data-side-panel-body': 'true' });
    document.body.appendChild(orphanSide);
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

    const falseDocMain = el('div', { 'data-main-content-body': 'false' });
    document.body.appendChild(falseDocMain);
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([]);

    const visibleDocMain = el('div', { 'data-main-content-body': '' });
    document.body.appendChild(visibleDocMain);
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toEqual([orphanSide]);
  });

  it('excludes hidden, collapsed (< 8x8 under active layout engine), Apogee-owned, and browser-hole-enclosed panels while keeping a docked panel containing a child [data-browser-hole="true"]', () => {
    const shell = el('div', { class: 'agy-shell' });
    mockRect(shell, { top: 0, left: 0, width: 1911, height: 1002 });

    const sheet = el('div', { class: 'agy-sheet', 'data-side-panel-docked': 'true' });
    const mainBody = el('div', { 'data-main-content-body': 'true' });
    mockRect(mainBody, { top: 46, left: 316, width: 900, height: 956 });

    // Visibility exclusions (each given valid non-collapsed rect)
    const displayNone = el('div', { 'data-side-panel-body': 'true' });
    displayNone.style.display = 'none';
    mockRect(displayNone, { top: 46, left: 1216, width: 695, height: 956 });

    const visibilityHidden = el('div', { 'data-side-panel-body': 'true' });
    visibilityHidden.style.visibility = 'hidden';
    mockRect(visibilityHidden, { top: 46, left: 1216, width: 695, height: 956 });

    const visibilityCollapse = el('div', { 'data-side-panel-body': 'true' });
    visibilityCollapse.style.visibility = 'collapse';
    mockRect(visibilityCollapse, { top: 46, left: 1216, width: 695, height: 956 });

    const opacityZero = el('div', { 'data-side-panel-body': 'true' });
    opacityZero.style.opacity = '0';
    mockRect(opacityZero, { top: 46, left: 1216, width: 695, height: 956 });

    const hiddenAttr = el('div', { 'data-side-panel-body': 'true', hidden: '' });
    mockRect(hiddenAttr, { top: 46, left: 1216, width: 695, height: 956 });

    const hiddenParent = el('div');
    hiddenParent.style.display = 'none';
    const hiddenByAncestor = el('div', { 'data-side-panel-body': 'true' });
    mockRect(hiddenByAncestor, { top: 46, left: 1216, width: 695, height: 956 });
    hiddenParent.appendChild(hiddenByAncestor);

    // Collapsed (< 8x8) exclusions under active layout engine + exact 8x8 boundary acceptance
    const collapsedWidth = el('div', { 'data-side-panel-body': 'true' });
    mockRect(collapsedWidth, { top: 46, left: 1904, width: 7, height: 956 });

    const collapsedHeight = el('div', { 'data-side-panel-body': 'true' });
    mockRect(collapsedHeight, { top: 46, left: 1216, width: 600, height: 7 });

    const collapsedZero = el('div', { 'data-side-panel-body': 'true' });
    mockRect(collapsedZero, { top: 46, left: 1216, width: 0, height: 0 });

    const exactBoundary8x8 = el('div', { 'data-side-panel-body': 'true' });
    mockRect(exactBoundary8x8, { top: 46, left: 1216, width: 8, height: 8 });

    // Apogee-owned exclusions (self + ancestor)
    const ownedSelf = el('div', { 'data-side-panel-body': 'true', 'data-apogee-owned': '1' });
    mockRect(ownedSelf, { top: 46, left: 1216, width: 695, height: 956 });

    const ownedWrap = el('div', { 'data-apogee-owned': '1' });
    const ownedChild = el('div', { 'data-side-panel-body': 'true' });
    mockRect(ownedChild, { top: 46, left: 1216, width: 695, height: 956 });
    ownedWrap.appendChild(ownedChild);

    // Browser-hole-enclosed exclusions (data-browser-hole="true" and boolean "")
    const holeWrapTrue = el('div', { 'data-browser-hole': 'true' });
    const holeEnclosedTrue = el('div', { 'data-side-panel-body': 'true' });
    mockRect(holeEnclosedTrue, { top: 46, left: 1216, width: 695, height: 956 });
    holeWrapTrue.appendChild(holeEnclosedTrue);

    const holeSelfEmpty = el('div', { 'data-side-panel-body': 'true', 'data-browser-hole': '' });
    mockRect(holeSelfEmpty, { top: 46, left: 1216, width: 695, height: 956 });

    // Inactive browser-hole ("false") MUST NOT block a valid docked side panel
    const inactiveHoleWrap = el('div', { 'data-browser-hole': 'false' });
    const inactiveHoleSide = el('div', { 'data-side-panel-body': 'true' });
    mockRect(inactiveHoleSide, { top: 46, left: 1216, width: 695, height: 956 });
    inactiveHoleWrap.appendChild(inactiveHoleSide);

    // Positive browser-pane case: docked [data-side-panel-body] CONTAINS a child [data-browser-hole="true"]
    // (which itself wraps a poison [data-side-panel-body="true"]). Outer panel MUST get divider; inner poison MUST NOT!
    const browserHostSidePanel = el('div', { 'data-side-panel-body': 'true' });
    mockRect(browserHostSidePanel, { top: 46, left: 1216, width: 695, height: 956 });
    const childHole = el('div', { 'data-browser-hole': 'true' });
    mockRect(childHole, { top: 88, left: 1220, width: 685, height: 900 });
    const innerPoisonSidePanel = el('div', { 'data-side-panel-body': 'true' });
    mockRect(innerPoisonSidePanel, { top: 90, left: 1222, width: 680, height: 890 });
    childHole.appendChild(innerPoisonSidePanel);
    browserHostSidePanel.appendChild(childHole);

    sheet.append(
      mainBody,
      displayNone,
      visibilityHidden,
      visibilityCollapse,
      opacityZero,
      hiddenAttr,
      hiddenParent,
      collapsedWidth,
      collapsedHeight,
      collapsedZero,
      exactBoundary8x8,
      ownedSelf,
      ownedWrap,
      holeWrapTrue,
      holeSelfEmpty,
      inactiveHoleWrap,
      browserHostSidePanel
    );
    shell.appendChild(sheet);
    document.body.appendChild(shell);

    const adapter = new HostAdapter(document);
    const targets = adapter.collectRegionBBorderTargets();

    expect(targets.sidePanelDividers).toHaveLength(3);
    expect(targets.sidePanelDividers).toEqual(
      expect.arrayContaining([exactBoundary8x8, inactiveHoleSide, browserHostSidePanel])
    );

    // Owned & browser-hole-enclosed nodes MUST also stay excluded from Region B bodies
    for (const excluded of [
      ownedSelf,
      ownedChild,
      holeEnclosedTrue,
      holeSelfEmpty,
      innerPoisonSidePanel,
    ]) {
      expect(targets.bodies).not.toContain(excluded);
      expect(targets.sidePanelDividers).not.toContain(excluded);
    }

    // Collapsed [data-main-content-body] (< 8x8) under active layout engine MUST NOT satisfy
    // the visible-main-body check when data-side-panel-docked is absent
    const collapsedMainSheet = el('div', { class: 'agy-sheet' });
    const collapsedMain = el('div', { 'data-main-content-body': 'true' });
    mockRect(collapsedMain, { top: 46, left: 316, width: 4, height: 956 });
    const sideNextToCollapsedMain = el('div', { 'data-side-panel-body': 'true' });
    mockRect(sideNextToCollapsedMain, { top: 46, left: 320, width: 1591, height: 956 });
    collapsedMainSheet.append(collapsedMain, sideNextToCollapsedMain);
    shell.appendChild(collapsedMainSheet);

    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).not.toContain(
      sideNextToCollapsedMain
    );

    // Expanding main body to >= 8x8 restores divider eligibility
    mockRect(collapsedMain, { top: 46, left: 316, width: 8, height: 8 });
    expect(adapter.collectRegionBBorderTargets().sidePanelDividers).toContain(
      sideNextToCollapsedMain
    );
  });
});

describe('Schema v4: HostAdapter.detectHostColorScheme (adversarial)', () => {
  const origMatchMedia = window.matchMedia;

  function stubPrefersLight(isLight: boolean): void {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('prefers-color-scheme: light') ? isLight : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })) as unknown as typeof window.matchMedia;
  }

  function resetDomSchemeState(): void {
    document.documentElement.className = '';
    document.documentElement.removeAttribute('style');
    delete document.documentElement.dataset.theme;
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    document.body.className = '';
    document.body.removeAttribute('style');
    delete document.body.dataset.theme;
  }

  beforeEach(() => {
    resetDomSchemeState();
    stubPrefersLight(false);
  });

  afterEach(() => {
    resetDomSchemeState();
    window.matchMedia = origMatchMedia;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('detects document.body classes, data-theme, inline colorScheme, and matchMedia fallback', () => {
    const adapter = new HostAdapter(document);

    // 1. matchMedia fallback when DOM has no explicit scheme markers
    stubPrefersLight(false);
    expect(adapter.detectHostColorScheme()).toBe('dark');
    stubPrefersLight(true);
    expect(adapter.detectHostColorScheme()).toBe('light');

    // 2. document.body dark classes override matchMedia(light)
    for (const cls of ['dark', 'dark-theme', 'theme-dark', 'vscode-dark']) {
      resetDomSchemeState();
      stubPrefersLight(true);
      document.body.className = cls;
      expect(adapter.detectHostColorScheme(), `body.${cls}`).toBe('dark');
    }

    // 3. document.body light classes override matchMedia(dark)
    for (const cls of ['light', 'light-theme', 'theme-light', 'vscode-light']) {
      resetDomSchemeState();
      stubPrefersLight(false);
      document.body.className = cls;
      expect(adapter.detectHostColorScheme(), `body.${cls}`).toBe('light');
    }

    // 4. document.documentElement data-theme (canonical light/dark)
    for (const [val, expected] of [
      ['light', 'light'],
      ['dark', 'dark'],
    ] as const) {
      resetDomSchemeState();
      stubPrefersLight(expected === 'dark');
      document.documentElement.dataset.theme = val;
      expect(adapter.detectHostColorScheme(), `html[data-theme="${val}"]`).toBe(expected);
    }

    // 5. Inline document.documentElement.style.colorScheme
    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.style.colorScheme = 'light';
    expect(adapter.detectHostColorScheme()).toBe('light');

    resetDomSchemeState();
    stubPrefersLight(true);
    document.documentElement.style.colorScheme = 'dark';
    expect(adapter.detectHostColorScheme()).toBe('dark');
  });

  it('detects case-insensitive and prefixed data-theme values (LIGHT, vs-light, Light+, DARK)', () => {
    const adapter = new HostAdapter(document);
    for (const [val, expected] of [
      ['LIGHT', 'light'],
      ['Light+', 'light'],
      ['vs-light', 'light'],
      ['DARK', 'dark'],
      ['Dark Modern', 'dark'],
      ['vs-dark', 'dark'],
    ] as const) {
      resetDomSchemeState();
      stubPrefersLight(expected === 'dark');
      document.documentElement.dataset.theme = val;
      expect(adapter.detectHostColorScheme(), `html[data-theme="${val}"]`).toBe(expected);
    }
  });

  it('detects document.documentElement dark/light classes (including vscode-dark and vscode-light)', () => {
    const adapter = new HostAdapter(document);
    for (const cls of ['dark', 'dark-theme', 'theme-dark', 'vscode-dark']) {
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.className = cls;
      expect(adapter.detectHostColorScheme(), `html.${cls}`).toBe('dark');
    }
    for (const cls of ['light', 'light-theme', 'theme-light', 'vscode-light']) {
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.className = cls;
      expect(adapter.detectHostColorScheme(), `html.${cls}`).toBe('light');
    }
  });

  it('tracks real Antigravity DOM dark <-> light transitions and resists substring false-positives', () => {
    const adapter = new HostAdapter(document);

    // Real Antigravity dark DOM
    document.documentElement.className = 'overlay-scrollbars';
    document.documentElement.style.colorScheme = 'dark';
    document.body.className = 'theme-standalone dark dark-theme theme-dark';
    stubPrefersLight(true); // OS prefers light, host explicitly dark
    expect(adapter.detectHostColorScheme()).toBe('dark');

    // Host flips to light in real time
    document.body.className = 'theme-standalone light light-theme theme-light';
    document.documentElement.style.colorScheme = 'light';
    stubPrefersLight(false); // OS prefers dark, host explicitly light
    expect(adapter.detectHostColorScheme()).toBe('light');

    // Substring trap classes MUST NOT falsely trigger light/dark
    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.className = 'overlay-scrollbars spotlight highlight lightweight';
    document.body.className = 'flight-mode highlight-active';
    expect(adapter.detectHostColorScheme()).toBe('dark');

    resetDomSchemeState();
    stubPrefersLight(true);
    document.documentElement.className = 'darkroom-preview';
    document.body.className = 'theme-standalone';
    expect(adapter.detectHostColorScheme()).toBe('light');

    // Empty / whitespace attributes fall through to matchMedia
    resetDomSchemeState();
    document.documentElement.dataset.theme = '   ';
    document.documentElement.style.colorScheme = '';
    stubPrefersLight(true);
    expect(adapter.detectHostColorScheme()).toBe('light');
  });

  it('fails safe to dark without throwing if window.matchMedia throws', () => {
    const adapter = new HostAdapter(document);
    resetDomSchemeState();
    window.matchMedia = vi.fn(() => {
      throw new Error('matchMedia unavailable');
    }) as unknown as typeof window.matchMedia;
    expect(() => adapter.detectHostColorScheme()).not.toThrow();
    expect(adapter.detectHostColorScheme()).toBe('dark');
  });

  it('prefers live host inline surface tokens on html/body over stale data-theme (Swarm / plugin iframe scenario)', () => {
    const adapter = new HostAdapter(document);

    // 1. Stale <html data-theme="dark"> overridden by Light Mode inline surface tokens on html.style
    const lightHtmlTokenCases: Array<[string, string]> = [
      ['--background', '#FFFFFF'],
      ['--vscode-editor-background', '#FFFFFF'],
      ['--content', '#FAFAFA'],
      ['--foreground', '#0A0A0C'],
      ['--vscode-foreground', '#111111'],
    ];
    for (const [prop, value] of lightHtmlTokenCases) {
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty(prop, value);
      expect(
        adapter.detectHostColorScheme(),
        `stale html[data-theme="dark"] + html.style[${prop}=${value}]`
      ).toBe('light');
    }

    // Combined Swarm-like Light Mode host token bundle with stale data-theme="dark"
    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--background', '#FFFFFF');
    document.documentElement.style.setProperty('--foreground', '#0A0A0C');
    document.documentElement.style.setProperty('--vscode-editor-background', '#FFFFFF');
    document.documentElement.style.setProperty('--vscode-foreground', '#0A0A0C');
    expect(adapter.detectHostColorScheme()).toBe('light');

    // 2. Symmetric reverse: stale <html data-theme="light"> overridden by Dark Mode inline surface tokens
    const darkHtmlTokenCases: Array<[string, string]> = [
      ['--background', '#12141a'],
      ['--vscode-editor-background', '#0d1117'],
      ['--content', '#181a20'],
      ['--foreground', '#FAFAFA'],
      ['--vscode-foreground', '#F2F4F8'],
    ];
    for (const [prop, value] of darkHtmlTokenCases) {
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty(prop, value);
      expect(
        adapter.detectHostColorScheme(),
        `stale html[data-theme="light"] + html.style[${prop}=${value}]`
      ).toBe('dark');
    }

    // 3. Inline tokens injected on document.body.style (when html.style has none)
    for (const [prop, value] of lightHtmlTokenCases) {
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.body.style.setProperty(prop, value);
      expect(
        adapter.detectHostColorScheme(),
        `stale html[data-theme="dark"] + body.style[${prop}=${value}]`
      ).toBe('light');
    }

    for (const [prop, value] of darkHtmlTokenCases) {
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.body.style.setProperty(prop, value);
      expect(
        adapter.detectHostColorScheme(),
        `stale html[data-theme="light"] + body.style[${prop}=${value}]`
      ).toBe('dark');
    }
  });

  it('keeps explicit html/body scheme classes and explicit inline colorScheme above inline surface tokens, while falling through on ambiguous colorScheme', () => {
    const adapter = new HostAdapter(document);

    // Explicit html/body light classes beat dark inline tokens
    for (const cls of ['theme-light', 'vscode-light', 'light', 'light-theme']) {
      for (const target of ['html', 'body'] as const) {
        resetDomSchemeState();
        stubPrefersLight(false);
        document.documentElement.style.setProperty('--background', '#0A0A0C');
        document.documentElement.style.setProperty('--foreground', '#FFFFFF');
        if (target === 'html') document.documentElement.className = cls;
        else document.body.className = cls;
        expect(
          adapter.detectHostColorScheme(),
          `${target}.${cls} must override dark inline surface tokens`
        ).toBe('light');
      }
    }

    // Explicit html/body dark classes beat light inline tokens
    for (const cls of ['theme-dark', 'vscode-dark', 'dark', 'dark-theme']) {
      for (const target of ['html', 'body'] as const) {
        resetDomSchemeState();
        stubPrefersLight(true);
        document.documentElement.style.setProperty('--background', '#FFFFFF');
        document.documentElement.style.setProperty('--foreground', '#0A0A0C');
        if (target === 'html') document.documentElement.className = cls;
        else document.body.className = cls;
        expect(
          adapter.detectHostColorScheme(),
          `${target}.${cls} must override light inline surface tokens`
        ).toBe('dark');
      }
    }

    // Explicit inline html.style.colorScheme beats conflicting inline surface tokens
    for (const [cs, expected] of [
      ['light', 'light'],
      ['only light', 'light'],
      ['dark', 'dark'],
      ['only dark', 'dark'],
    ] as const) {
      resetDomSchemeState();
      stubPrefersLight(expected === 'dark');
      document.documentElement.style.setProperty('color-scheme', cs);
      document.documentElement.style.setProperty(
        '--background',
        expected === 'light' ? '#0A0A0C' : '#FFFFFF'
      );
      expect(
        document.documentElement.style.getPropertyValue('color-scheme').trim(),
        `fixture must preserve color-scheme="${cs}"`
      ).toBe(cs);
      expect(
        adapter.detectHostColorScheme(),
        `inline color-scheme="${cs}" must beat opposing --background`
      ).toBe(expected);
    }

    // Ambiguous inline color-scheme ('light dark', 'dark light', 'normal') MUST NOT short-circuit
    for (const ambiguous of ['light dark', 'dark light', 'normal']) {
      // Falls through to inline surface tokens over stale data-theme
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty('color-scheme', ambiguous);
      document.documentElement.style.setProperty('--background', '#FFFFFF');
      expect(
        adapter.detectHostColorScheme(),
        `color-scheme="${ambiguous}" must fall through to --background: #FFFFFF`
      ).toBe('light');

      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty('color-scheme', ambiguous);
      document.documentElement.style.setProperty('--background', '#12141a');
      expect(
        adapter.detectHostColorScheme(),
        `color-scheme="${ambiguous}" must fall through to --background: #12141a`
      ).toBe('dark');

      // Falls through to data-theme when no inline surface tokens exist
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty('color-scheme', ambiguous);
      expect(
        adapter.detectHostColorScheme(),
        `color-scheme="${ambiguous}" must fall through to data-theme="light"`
      ).toBe('light');

      // Falls through to matchMedia when neither tokens nor data-theme exist
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.style.setProperty('color-scheme', ambiguous);
      expect(
        adapter.detectHostColorScheme(),
        `color-scheme="${ambiguous}" must fall through to matchMedia(light)`
      ).toBe('light');

      stubPrefersLight(false);
      expect(
        adapter.detectHostColorScheme(),
        `color-scheme="${ambiguous}" must fall through to matchMedia(dark)`
      ).toBe('dark');
    }
  });

  it('parses full CSS Color 3/4 matrix accurately and rejects semi-transparent, mid-gray, and malformed values cleanly', () => {
    const adapter = new HostAdapter(document);

    const validLightColors = [
      '#fff',
      '#ffff',
      '#FFFFFF',
      '#FFFFFFCC',
      'white',
      'WHITE',
      'rgb(255, 255, 255)',
      '  RGB( 255 , 255 , 255 )  ',
      'rgba(250, 250, 252, 0.95)',
      'rgba(255, 255, 255, 0.5)',
      '#fff8',
      '#ffffff80',
      'rgb(255 255 255)',
      'rgb(255 255 255 / 0.8)',
      'rgb(255 255 255 / 50%)',
      'rgb(255 255 255 / 80%)',
      'rgb(100%, 100%, 100%)',
      'rgb(100% 100% 100% / 90%)',
      'hsl(0, 0%, 100%)',
      'hsl(-120deg 10% 95%)',
      'hsl(0.5turn 50% 90% / 0.9)',
      'hsl(200grad 10% 95%)',
    ];
    for (const color of validLightColors) {
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty('--background', color);
      expect(adapter.detectHostColorScheme(), `valid light --background: ${color}`).toBe('light');

      // Inverted polarity on --foreground: light ink => dark theme
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty('--foreground', color);
      expect(adapter.detectHostColorScheme(), `valid light --foreground: ${color}`).toBe('dark');
    }

    const validDarkColors = [
      '#000',
      '#000f',
      '#0A0A0C',
      '#0A0A0CEE',
      'black',
      'BLACK',
      'rgba(10, 10, 12, 0.95)',
      'rgb(10 10 12)',
      'rgb(10 10 12 / 0.85)',
      'rgb(10 10 12 / 85%)',
      'rgb(4%, 4%, 6%)',
      'rgb(4% 4% 6% / 90%)',
      'hsl(240 10% 4%)',
      '  HSL( 480deg  10%  10% )  ',
      'hsla(180deg, 20%, 10%, 0.85)',
      'hsl(3.14159rad 10% 10%)',
    ];
    for (const color of validDarkColors) {
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty('--background', color);
      expect(adapter.detectHostColorScheme(), `valid dark --background: ${color}`).toBe('dark');

      // Inverted polarity on --foreground: dark ink => light theme
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty('--foreground', color);
      expect(adapter.detectHostColorScheme(), `valid dark --foreground: ${color}`).toBe('light');
    }

    const rejectedColors = [
      // Semi-transparent / transparent (alpha < 0.5)
      'transparent',
      '#ffffff00',
      '#fff0',
      '#fff7',
      '#ffffff40',
      '#00000000',
      '#0000',
      '#0000007f',
      'rgba(255, 255, 255, 0.1)',
      'rgba(255, 255, 255, 0.49)',
      'rgb(255 255 255 / 10%)',
      'rgb(255 255 255 / 49%)',
      'hsla(0, 0%, 100%, 0.2)',
      'hsl(0 0% 100% / 49%)',
      'rgba(0, 0, 0, 0.25)',
      // Ambiguous perceptual mid-gray (luma strictly between 0.4 and 0.6)
      '#808080',
      'rgb(128, 128, 128)',
      'hsl(0, 0%, 50%)',
      // Dynamic CSS expressions & malformed syntax
      'var(--other)',
      'calc(100% - 10px)',
      'color-mix(in srgb, white 50%, black)',
      'env(safe)',
      '#12',
      '#12345',
      '#1234567',
      '#zzzzzz',
      'rgb(255, 255)',
      'rgb(255, 255, 255, 1, 1)',
      'rgb(255, 255, 255 / 0.8)',
      'rgb(255 255 255 0.8)',
      'hsl(0, 50, 50)',
      'hsl(0, 0%, 100% / 0.8)',
      'rgb(NaN, 0, 0)',
      'rgb(Infinity, 0, 0)',
      '',
    ];

    for (const bad of rejectedColors) {
      // Must NOT override data-theme="dark"
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty('--background', bad);
      expect(
        adapter.detectHostColorScheme(),
        `rejected --background="${bad}" must fall through to data-theme="dark"`
      ).toBe('dark');

      // Must NOT override data-theme="light"
      resetDomSchemeState();
      stubPrefersLight(true);
      document.documentElement.dataset.theme = 'light';
      document.documentElement.style.setProperty('--background', bad);
      expect(
        adapter.detectHostColorScheme(),
        `rejected --background="${bad}" must fall through to data-theme="light"`
      ).toBe('light');

      // Must NOT override data-theme via --foreground either
      resetDomSchemeState();
      stubPrefersLight(false);
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.style.setProperty('--foreground', bad);
      expect(
        adapter.detectHostColorScheme(),
        `rejected --foreground="${bad}" must fall through to data-theme="dark"`
      ).toBe('dark');
    }

    // Fallback chain: --background -> --vscode-editor-background -> --content -> inverted --foreground -> inverted --vscode-foreground -> data-theme
    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--background', 'transparent');
    document.documentElement.style.setProperty('--vscode-editor-background', '#FFFFFF');
    expect(adapter.detectHostColorScheme()).toBe('light');

    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--background', 'var(--x)');
    document.documentElement.style.setProperty('--vscode-editor-background', '#808080');
    document.documentElement.style.setProperty('--content', '#FAFAFA');
    expect(adapter.detectHostColorScheme()).toBe('light');

    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--background', 'transparent');
    document.documentElement.style.setProperty('--vscode-editor-background', 'var(--x)');
    document.documentElement.style.setProperty('--content', '#808080');
    document.documentElement.style.setProperty('--foreground', '#0A0A0C');
    expect(adapter.detectHostColorScheme()).toBe('light');

    resetDomSchemeState();
    stubPrefersLight(false);
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.setProperty('--background', 'transparent');
    document.documentElement.style.setProperty('--vscode-editor-background', 'var(--x)');
    document.documentElement.style.setProperty('--content', '#808080');
    document.documentElement.style.setProperty('--foreground', 'rgba(0, 0, 0, 0.2)');
    document.documentElement.style.setProperty('--vscode-foreground', '#111111');
    expect(adapter.detectHostColorScheme()).toBe('light');

    resetDomSchemeState();
    stubPrefersLight(true);
    document.documentElement.dataset.theme = 'light';
    document.documentElement.style.setProperty('--background', '#808080');
    document.documentElement.style.setProperty('--vscode-editor-background', 'var(--x)');
    document.documentElement.style.setProperty('--content', 'transparent');
    document.documentElement.style.setProperty('--foreground', '#808080');
    document.documentElement.style.setProperty('--vscode-foreground', 'rgb(255 255 255 / 95%)');
    expect(adapter.detectHostColorScheme()).toBe('dark');

    // All 5 tokens rejected + no data-theme -> falls cleanly through to matchMedia
    resetDomSchemeState();
    document.documentElement.style.setProperty('--background', 'transparent');
    document.documentElement.style.setProperty('--vscode-editor-background', 'var(--bg)');
    document.documentElement.style.setProperty('--content', '#808080');
    document.documentElement.style.setProperty('--foreground', 'rgba(0, 0, 0, 0.1)');
    document.documentElement.style.setProperty('--vscode-foreground', 'hsl(0, 0%, 50%)');
    stubPrefersLight(true);
    expect(adapter.detectHostColorScheme()).toBe('light');
    stubPrefersLight(false);
    expect(adapter.detectHostColorScheme()).toBe('dark');
  });

  it('prevents computed colorScheme self-echo latch on active managed sub-panels while preserving computed fallback elsewhere', () => {
    const adapter = new HostAdapter(document);
    const origGetComputedStyle = window.getComputedStyle.bind(window);
    let stubbedHtmlComputedScheme = 'light';

    vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
      const base = origGetComputedStyle(target, pseudo);
      if (target === document.documentElement) {
        return new Proxy(base, {
          get(obj, prop, receiver) {
            if (prop === 'colorScheme') return stubbedHtmlComputedScheme;
            const val = Reflect.get(obj, prop, receiver);
            return typeof val === 'function' ? val.bind(obj) : val;
          },
        });
      }
      return base;
    });

    // 1. Active managed sub-panel: MUST skip getComputedStyle(html).colorScheme and fall through to matchMedia
    resetDomSchemeState();
    document.documentElement.setAttribute('data-apogee-active', '1');
    document.documentElement.setAttribute('data-apogee-surface-role', 'sub-panel');
    stubbedHtmlComputedScheme = 'light';
    stubPrefersLight(false);
    expect(adapter.detectHostColorScheme()).toBe('dark');

    stubbedHtmlComputedScheme = 'dark';
    stubPrefersLight(true);
    expect(adapter.detectHostColorScheme()).toBe('light');

    // Explicit inline tokens and inline colorScheme still work on active managed sub-panel
    document.documentElement.style.setProperty('--background', '#FFFFFF');
    stubPrefersLight(false);
    expect(adapter.detectHostColorScheme()).toBe('light');

    // 2. Contrast: NOT an active sub-panel -> getComputedStyle(html).colorScheme IS honored when higher signals are absent
    for (const setup of [
      () => {
        /* plain unmanaged document */
      },
      () => {
        document.documentElement.setAttribute('data-apogee-active', '1');
        document.documentElement.setAttribute('data-apogee-surface-role', 'primary');
      },
      () => {
        document.documentElement.setAttribute('data-apogee-surface-role', 'sub-panel');
      },
    ]) {
      resetDomSchemeState();
      setup();
      stubbedHtmlComputedScheme = 'light';
      stubPrefersLight(false);
      expect(adapter.detectHostColorScheme()).toBe('light');

      stubbedHtmlComputedScheme = 'dark';
      stubPrefersLight(true);
      expect(adapter.detectHostColorScheme()).toBe('dark');

      // Ambiguous computed colorScheme ('light dark' / 'normal') MUST fall through to matchMedia
      for (const ambiguous of ['light dark', 'normal']) {
        stubbedHtmlComputedScheme = ambiguous;
        stubPrefersLight(true);
        expect(adapter.detectHostColorScheme()).toBe('light');
        stubPrefersLight(false);
        expect(adapter.detectHostColorScheme()).toBe('dark');
      }
    }
  });
});

describe('Schema v4: PluginRegistry & bootApogee wallpaper source.kind gating + adaptive_palette_cleared', () => {
  function makeV4Config(source: ApogeeConfig['wallpaper']['source']): ApogeeConfig {
    return {
      schemaVersion: 4,
      theme: {
        colorScheme: { mode: 'follow-background', preset: 'prism' },
        motion: 'precision',
        smoothCaret: true,
        streamingInkFade: true,
      },
      softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
      typography: { preferVfCjk: true, useLocalFonts: false, monoFamily: 'Maple Mono' },
      wallpaper: {
        source,
        readabilityVeil: 0,
        glassVeilRelief: 0,
        pixelated: false,
        maxFps: 30,
        pauseOnBlur: true,
        pauseOnStreaming: true,
        auroraRipple: {
          frameRate: 'native',
          auroraIntensity: 0.3,
          dotWaveIntensity: 0.35,
          matrixOpacity: 0.4,
          motionSpeed: 1.0,
          edgeAurora: true,
          clickRipple: true,
          interactiveHover: true,
        },
        rememberedSources: {
          staticImagePath: '',
          videoLoopPath: '',
          weWorkshopId: '',
          weBakedVideoPath: '',
          weSceneTitle: '',
        },
      },
      mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
      i18n: { enabled: false, locale: 'auto', localizeSwarm: true },
      telemetry: { enabled: false, showHomeDashboard: false, showQuotaBar: false },
      workbench: {
        effortSlider: false,
        inlineDiff: false,
        omniViewer: false,
        chatMode: false,
        codeFolding: false,
        railOutline: false,
        contextMenuBtw: false,
        composerDraftGuard: false,
        projectPartitions: false,
      },
    };
  }

  function makeAdaptive(): AdaptivePalette {
    return {
      dark: {
        zoneA: '#101218',
        zoneB: '#181c26',
        elevated: '#222836',
        ink: '#eef2f7',
        inkMuted: '#9aa4b6',
        accent: '#6fa8ff',
        onAccent: '#090b10',
        accentSoft: 'rgba(111, 168, 255, 0.16)',
        hairline: 'rgba(255, 255, 255, 0.08)',
        hairlineStrong: 'rgba(255, 255, 255, 0.16)',
        gradientStart: '#6fa8ff',
        gradientEnd: '#a07cff',
        success: '#42d98e',
        warning: '#f5b041',
        error: '#f87171',
        link: '#7aa7ff',
        codeForeground: '#cfd9f0',
        uiGradientStops: ['#ff7a90', '#ffc45d', '#6be088', '#3ddfd4', '#6fa8ff', '#cf7dff'],
      },
      light: {
        zoneA: '#f7f9fc',
        zoneB: '#ebeff6',
        elevated: '#ffffff',
        ink: '#141822',
        inkMuted: '#566072',
        accent: '#2350d8',
        onAccent: '#ffffff',
        accentSoft: 'rgba(35, 80, 216, 0.12)',
        hairline: 'rgba(15, 23, 42, 0.09)',
        hairlineStrong: 'rgba(15, 23, 42, 0.16)',
        gradientStart: '#2350d8',
        gradientEnd: '#6838d6',
        success: '#169c5b',
        warning: '#b45309',
        error: '#dc2626',
        link: '#2563eb',
        codeForeground: '#243b6b',
        uiGradientStops: ['#b8334e', '#996400', '#187c42', '#007378', '#2350d8', '#7d2db8'],
      },
      lightStops: ['#ff7799', '#ffd166', '#80f58c', '#4eeae2', '#709eff', '#de7eff'],
      isMonochrome: false,
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('PluginRegistry delivers onAdaptivePalette(null) with fault isolation and unmounts disabled plugins cleanly', async () => {
    const host = new HostAdapter(document);
    const domHub = new DomEventHub();
    const lifecycle = new HostLifecycleStream(host, domHub, document);
    const perf = new PerfGovernor(host);
    const fontLoader = new LocalFontLoader(
      { origin: 'http://127.0.0.1:45678', token: 'tok' },
      { doc: document, fetch: vi.fn() as unknown as typeof fetch }
    );
    let adaptive: AdaptivePalette | null = makeAdaptive();
    let cfg = makeV4Config({ kind: 'static-image', path: 'C:/bg.png' });

    const ctx: PluginContext = {
      host,
      domHub,
      lifecycle,
      fontLoader,
      perf,
      rpc: {} as RpcClient,
      surfaceRole: 'primary',
      getConfig: () => cfg,
      patchConfig: vi.fn(),
      getCapabilities: () => null,
      getWallpaperStatus: () => ({
        workerRunning: false,
        paused: true,
        activeFps: 0,
        mediaUrl: null,
        backend: 'off',
        lastError: null,
      }),
      getAdaptivePalette: () => adaptive,
      getTelemetry: () => null,
      getActivePlugins: () => [],
      getDiagnostics: () => host.inspectDiagnostics('primary'),
      onStateChange: () => {},
    };

    const registry = new PluginRegistry(ctx);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const receivedTheme: Array<AdaptivePalette | null> = [];
    const receivedConsole: Array<AdaptivePalette | null> = [];
    let wallpaperAborted = false;

    registry.register('theme-optics', async () => ({
      default: {
        id: 'theme-optics',
        tier: 'core',
        mount() {},
        onAdaptivePalette(p) {
          receivedTheme.push(p);
          if (p === null) throw new Error('simulated plugin throw on null palette');
        },
      },
    }));
    registry.register('console', async () => ({
      default: {
        id: 'console',
        tier: 'workbench',
        mount() {},
        onAdaptivePalette(p) {
          receivedConsole.push(p);
        },
      },
    }));
    registry.register('wallpaper', async () => ({
      default: {
        id: 'wallpaper',
        tier: 'ambient',
        mount(_c, signal) {
          signal.addEventListener('abort', () => {
            wallpaperAborted = true;
          });
        },
      },
    }));

    try {
      await registry.reconcile(new Set<PluginId>(['theme-optics', 'console', 'wallpaper']), cfg);
      expect(registry.activeIds().sort()).toEqual(['console', 'theme-optics', 'wallpaper']);
      // Replay initial non-null adaptive palette on mount
      expect(receivedTheme).toHaveLength(1);
      expect(receivedConsole).toHaveLength(1);

      // Clear adaptive palette -> BOTH plugins receive null despite theme-optics throwing
      adaptive = null;
      registry.broadcastAdaptivePalette(null);
      expect(receivedTheme).toEqual([expect.any(Object), null]);
      expect(receivedConsole).toEqual([expect.any(Object), null]);
      expect(errorSpy).toHaveBeenCalledTimes(1);

      // Reconcile without wallpaper -> aborts and unmounts wallpaper
      cfg = makeV4Config({ kind: 'none' });
      await registry.reconcile(new Set<PluginId>(['theme-optics', 'console']), cfg);
      expect(wallpaperAborted).toBe(true);
      expect(registry.activeIds().sort()).toEqual(['console', 'theme-optics']);
    } finally {
      registry.disposeAll();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    }
  });

  it('bootApogee mounts/unmounts wallpaper strictly by source.kind !== "none" and clears adaptive state on adaptive_palette_cleared', async () => {
    class BootMockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      static latest: BootMockWebSocket | null = null;
      readyState = BootMockWebSocket.CONNECTING;
      private readonly listeners = new Map<string, Set<(evt: unknown) => void>>();

      constructor(_url: string) {
        BootMockWebSocket.latest = this;
      }
      addEventListener(type: string, fn: (evt: unknown) => void): void {
        const set = this.listeners.get(type) ?? new Set();
        set.add(fn);
        this.listeners.set(type, set);
      }
      send(_data: string): void {}
      close(): void {
        this.readyState = BootMockWebSocket.CLOSED;
      }
      emitMessage(payload: unknown): void {
        this.readyState = BootMockWebSocket.OPEN;
        const evt = { data: JSON.stringify(payload) };
        for (const fn of this.listeners.get('message') ?? []) fn(evt);
      }
    }

    vi.stubGlobal('WebSocket', BootMockWebSocket);

    let capturedThemeCtx: PluginContext | null = null;
    const themeAdaptiveEvents: Array<AdaptivePalette | null> = [];
    let stateChanges = 0;
    let wallpaperMountCount = 0;
    let wallpaperAbortCount = 0;

    const fakeModules: Record<string, { default: ApogeePlugin }> = {
      'plugins/theme-optics.js': {
        default: {
          id: 'theme-optics',
          tier: 'core',
          mount(ctx, signal) {
            capturedThemeCtx = ctx;
            ctx.onStateChange(() => {
              stateChanges += 1;
            }, signal);
          },
          onAdaptivePalette(p) {
            themeAdaptiveEvents.push(p);
          },
        },
      },
      'plugins/console.js': {
        default: {
          id: 'console',
          tier: 'workbench',
          mount() {},
        },
      },
      'plugins/wallpaper.js': {
        default: {
          id: 'wallpaper',
          tier: 'ambient',
          mount(_ctx, signal) {
            wallpaperMountCount += 1;
            signal.addEventListener('abort', () => {
              wallpaperAbortCount += 1;
            });
          },
        },
      },
    };

    vi.spyOn(GatewayModuleLoader.prototype, 'load').mockImplementation(async (relPath: string) => {
      const mod = fakeModules[relPath];
      if (!mod) throw new Error(`unexpected plugin load: ${relPath}`);
      return mod;
    });

    bootApogee({
      origin: 'http://127.0.0.1:45678',
      token: 'v4-tok',
      epoch: 1,
      role: 'primary',
    });

    const ws = BootMockWebSocket.latest!;
    expect(ws).not.toBeNull();

    try {
      // 1. Welcome with source.kind === 'none' -> wallpaper MUST NOT mount
      ws.emitMessage({
        type: 'welcome',
        daemon_version: '0.1.0',
        boot_epoch: 1,
        config: makeV4Config({ kind: 'none' }),
        capabilities: {
          platform: 'windows',
          wallpaperWorkerAvailable: true,
          weWorkshopSupported: true,
          weLiveCaptureSupported: false,
          pureRustDiff: true,
          subpanelAttachSupported: true,
        },
        wallpaper: {
          workerRunning: false,
          paused: true,
          activeFps: 0,
          mediaUrl: null,
          backend: 'off',
          lastError: null,
        },
      });
      await flushMicrotasks(12);
      expect(capturedThemeCtx).not.toBeNull();
      expect(wallpaperMountCount).toBe(0);
      expect(capturedThemeCtx!.getActivePlugins()).not.toContain('wallpaper');

      // 2. Switch to non-none source -> wallpaper mounts cleanly
      ws.emitMessage({
        type: 'config_updated',
        revision: 2,
        config: makeV4Config({ kind: 'static-image', path: 'C:/bg.avif' }),
      });
      await flushMicrotasks(12);
      expect(wallpaperMountCount).toBe(1);
      expect(wallpaperAbortCount).toBe(0);
      expect(capturedThemeCtx!.getActivePlugins()).toContain('wallpaper');

      // 3. Deliver adaptive_palette_updated, then adaptive_palette_cleared
      const pal = makeAdaptive();
      ws.emitMessage({ type: 'adaptive_palette_updated', palette: pal });
      expect(capturedThemeCtx!.getAdaptivePalette()).toEqual(pal);
      expect(themeAdaptiveEvents).toEqual([pal]);

      const stateBeforeClear = stateChanges;
      ws.emitMessage({ type: 'adaptive_palette_cleared' });
      expect(capturedThemeCtx!.getAdaptivePalette()).toBeNull();
      expect(themeAdaptiveEvents).toEqual([pal, null]);
      expect(stateChanges).toBeGreaterThan(stateBeforeClear);

      // 4. Switch back to source.kind === 'none' -> wallpaper unmounts immediately
      ws.emitMessage({
        type: 'config_updated',
        revision: 3,
        config: makeV4Config({ kind: 'none' }),
      });
      await flushMicrotasks(12);
      expect(wallpaperAbortCount).toBe(1);
      expect(capturedThemeCtx!.getActivePlugins()).not.toContain('wallpaper');
    } finally {
      ws.emitMessage({ type: 'shutdown', reason: 'test-cleanup' });
      await flushMicrotasks(6);
    }
  });
});

describe('HostAdapter Issues #2, #3, #4, #5 (adversarial)', () => {
  function mockDomRect(
    node: Element,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
    Object.defineProperty(node, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        ({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          x: rect.left,
          y: rect.top,
          toJSON: () => rect,
        }) as DOMRect,
    });
  }

  function setViewport(width: number, height: number, dpr = 1): void {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  }

  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    setViewport(1911, 1002, 1);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setViewport(1911, 1002, 1);
  });

  it('Issue #2: collectSwarmStickyClipTargets() returns exact header/toolbar targets, headerEl, main paddingTop/paddingBottom (or defaults 12/32), and excludes #tab-feed, main, #jump-latest, orphans, and owned nodes', () => {
    const adapter = new HostAdapter(document);

    // Empty DOM fallback
    expect(adapter.collectSwarmStickyClipTargets()).toEqual({
      headerClipTargets: [],
      toolbarClipTargets: [],
      headerGapPx: 12,
      headerEl: null,
      mainPaddingBottomPx: 32,
      tabPanes: [],
    });

    const board = el('div', { id: 'board' });
    const main = el('main', { class: 'main' });
    main.style.paddingTop = '18px';
    main.style.paddingBottom = '44px';

    const tabOverview = el('section', { id: 'tab-overview' });
    const tabMembers = el('section', { id: 'tab-members' });
    const tabGraph = el('section', { id: 'tab-graph' });
    const tabRaw = el('section', { id: 'tab-raw' });
    const tabFeed = el('section', { id: 'tab-feed' });
    const feed = el('div', { id: 'feed' });
    const jumpLatest = el('button', { id: 'jump-latest' }, 'Jump to latest');
    tabFeed.append(feed, jumpLatest);

    // Apogee-owned decoy inside #board MUST be excluded
    const ownedDecoy = el('div', { 'data-apogee-owned': '1' });
    const ownedOverview = el('section', { id: 'tab-overview' });
    const ownedFeed = el('div', { id: 'feed' });
    ownedDecoy.append(ownedOverview, ownedFeed);

    main.append(tabOverview, tabMembers, tabGraph, tabRaw, tabFeed, ownedDecoy);
    board.appendChild(main);

    // Orphan nodes outside #board MUST be excluded
    const orphanOverview = el('section', { id: 'tab-overview' });
    const orphanFeed = el('div', { id: 'feed' });
    document.body.append(board, orphanOverview, orphanFeed);

    const targets = adapter.collectSwarmStickyClipTargets();
    expect(targets.headerClipTargets).toEqual([tabOverview, tabMembers, tabGraph, tabRaw]);
    expect(targets.toolbarClipTargets).toEqual([feed]);
    expect(targets.headerGapPx).toBe(18);
    expect(targets.headerEl).toBeNull();
    expect(targets.mainPaddingBottomPx).toBe(44);

    // Explicitly verify forbidden nodes are NEVER present
    const allTargets = [...targets.headerClipTargets, ...targets.toolbarClipTargets];
    expect(allTargets).not.toContain(tabFeed);
    expect(allTargets).not.toContain(main);
    expect(allTargets).not.toContain(jumpLatest);
    expect(allTargets).not.toContain(ownedOverview);
    expect(allTargets).not.toContain(ownedFeed);
    expect(allTargets).not.toContain(orphanOverview);
    expect(allTargets).not.toContain(orphanFeed);

    // Explicit 0px paddingTop and paddingBottom on main are honored (not overridden to 12/32)
    main.style.paddingTop = '0px';
    main.style.paddingBottom = '0px';
    const zeroPadTargets = adapter.collectSwarmStickyClipTargets();
    expect(zeroPadTargets.headerGapPx).toBe(0);
    expect(zeroPadTargets.mainPaddingBottomPx).toBe(0);

    // Missing main ancestor falls back to default 12px gap and 32px paddingBottom
    board.replaceChildren(tabOverview, feed);
    const noMainTargets = adapter.collectSwarmStickyClipTargets();
    expect(noMainTargets.headerClipTargets).toEqual([tabOverview]);
    expect(noMainTargets.toolbarClipTargets).toEqual([feed]);
    expect(noMainTargets.headerGapPx).toBe(12);
    expect(noMainTargets.headerEl).toBeNull();
    expect(noMainTargets.mainPaddingBottomPx).toBe(32);
  });

  it('Issue #2: collectSwarmStickyClipTargets() resolves #board > header / .header while rejecting header.msg-head decoys, owned headers, orphan headers, invalid padding, and keeps non-owned wrapped targets visible', () => {
    const adapter = new HostAdapter(document);

    const board = el('div', { id: 'board' });
    // Plain <main> without .main class MUST still match `main.main,main`
    const main = el('main');
    main.style.paddingTop = '16px';
    main.style.paddingBottom = '28px';

    const tabOverview = el('section', { id: 'tab-overview' });
    const nestedClassHeader = el('div', { class: 'header' }, 'Nested decoy header');
    tabOverview.appendChild(nestedClassHeader);

    const tabFeed = el('section', { id: 'tab-feed' });
    const feed = el('div', { id: 'feed' });
    const msgCard = el('article', { class: 'msg' });
    const msgHead = el('header', { class: 'msg-head' }, 'Worker message header decoy');
    msgCard.appendChild(msgHead);
    feed.appendChild(msgCard);
    tabFeed.appendChild(feed);

    main.append(tabOverview, tabFeed);
    board.appendChild(main);

    // Orphan headers outside #board MUST NEVER be selected
    const orphanHeader = el('header', {}, 'Orphan header');
    const orphanClassHeader = el('div', { class: 'header' }, 'Orphan .header');
    document.body.append(orphanHeader, orphanClassHeader, board);

    // 1. Only nested <header class="msg-head"> / nested .header / orphan headers exist -> headerEl MUST be null
    let targets = adapter.collectSwarmStickyClipTargets();
    expect(targets.headerEl).toBeNull();
    expect(targets.headerGapPx).toBe(16);
    expect(targets.mainPaddingBottomPx).toBe(28);

    // 2. Owned direct #board > header MUST be rejected (not returned and must not shadow a real .header)
    const ownedBoardHeader = el('header', { 'data-apogee-owned': '1' }, 'Owned header');
    board.insertBefore(ownedBoardHeader, main);
    expect(adapter.collectSwarmStickyClipTargets().headerEl).toBeNull();

    // 3. Direct #board > .header after an owned <header> IS returned
    const boardClassHeader = el('div', { class: 'header' }, 'Board .header');
    board.insertBefore(boardClassHeader, main);
    expect(adapter.collectSwarmStickyClipTargets().headerEl).toBe(boardClassHeader);

    // 4. Owned #board > .header MUST be rejected
    boardClassHeader.setAttribute('data-apogee-owned', '1');
    expect(adapter.collectSwarmStickyClipTargets().headerEl).toBeNull();
    boardClassHeader.removeAttribute('data-apogee-owned');

    // 5. Direct #board > header takes its rightful role alongside nested header.msg-head decoys
    const boardTagHeader = el('header', {}, 'Board sticky header');
    board.replaceChild(boardTagHeader, boardClassHeader);
    expect(adapter.collectSwarmStickyClipTargets().headerEl).toBe(boardTagHeader);
    expect(adapter.collectSwarmStickyClipTargets().headerEl).not.toBe(msgHead);

    // 6. Invalid / non-finite / negative computed paddingTop & paddingBottom fall back to defaults 12 & 32
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((node: Element, pseudo?: string | null) => {
      if (node === main) {
        return {
          paddingTop: 'auto',
          paddingBottom: '-10px',
        } as unknown as CSSStyleDeclaration;
      }
      return origGetComputedStyle.call(window, node, pseudo);
    });
    targets = adapter.collectSwarmStickyClipTargets();
    expect(targets.headerGapPx).toBe(12);
    expect(targets.mainPaddingBottomPx).toBe(32);
    vi.restoreAllMocks();

    // 7. Wrapping targets in non-owned Track/Viewport wrappers keeps them collected on subsequent scans
    const track = el('div', { 'data-apogee-swarm-clip-track': '1' });
    const viewport = el('div', { 'data-apogee-swarm-clip-viewport': '1' });
    main.insertBefore(track, tabOverview);
    track.appendChild(viewport);
    viewport.appendChild(tabOverview);
    expect(adapter.collectSwarmStickyClipTargets().headerClipTargets).toEqual([tabOverview]);

    // Contrast: marking the wrapper with data-apogee-owned="1" WOULD exclude it (proving non-owned invariant!)
    track.setAttribute('data-apogee-owned', '1');
    expect(adapter.collectSwarmStickyClipTargets().headerClipTargets).toEqual([]);
  });

  it('Issue #2: collectSidebarStickyHeaders() identifies sticky .bg-sidebar headers, excludes accents/owned/outside-sidebar, and avoids oscillation once stamped static', () => {
    const adapter = new HostAdapter(document);

    const sidebarSplit = el('div', { 'data-testid': 'sidebar-split' });
    const leftPane = el('div');
    const scroller = el('div');

    const stickyHeader = el('div', { class: 'bg-sidebar' }, 'Projects');
    stickyHeader.style.position = 'sticky';

    const staticStrip = el('div', { class: 'bg-sidebar' }, 'Non-sticky');
    staticStrip.style.position = 'static';

    const relStrip = el('div', { class: 'bg-sidebar' }, 'Relative');
    relStrip.style.position = 'relative';

    const ownedSticky = el('div', { 'data-apogee-owned': '1', class: 'bg-sidebar' }, 'Owned');
    ownedSticky.style.position = 'sticky';

    // Sidebar accents resting inside Region A must never be collected as sticky headers
    const newConvSticky = el('a', {
      'data-testid': 'new-conversation-button',
      class: 'bg-sidebar',
    });
    newConvSticky.style.position = 'sticky';

    const activeRow = el('div', {
      'data-testid': 'conversation-row-sidebar',
      'data-selected': 'true',
      class: 'bg-sidebar',
    });
    activeRow.style.position = 'sticky';

    scroller.append(stickyHeader, staticStrip, relStrip, ownedSticky, newConvSticky, activeRow);
    leftPane.appendChild(scroller);

    const rightPane = el('div', { class: 'agy-sheet' });
    const outsideSticky = el('div', { class: 'bg-sidebar' }, 'Outside sidebar');
    outsideSticky.style.position = 'sticky';
    rightPane.appendChild(outsideSticky);

    sidebarSplit.append(leftPane, rightPane);
    document.body.appendChild(sidebarSplit);

    expect(adapter.collectSidebarStickyHeaders()).toEqual([stickyHeader]);

    // Simulate theme-optics stamping data-apogee-sidebar-sticky-clear="1" -> CSS sets position: static!
    stickyHeader.setAttribute('data-apogee-sidebar-sticky-clear', '1');
    stickyHeader.style.position = 'static';

    // Repeated scans MUST keep returning stickyHeader (zero flip-flop / oscillation!)
    for (let i = 0; i < 5; i += 1) {
      expect(adapter.collectSidebarStickyHeaders()).toEqual([stickyHeader]);
    }

    // Removing the stamp while still static drops it cleanly
    stickyHeader.removeAttribute('data-apogee-sidebar-sticky-clear');
    expect(adapter.collectSidebarStickyHeaders()).toEqual([]);

    // Fallback to sidebar slot when sidebar-split is absent
    document.body.replaceChildren();
    const fallbackSidebar = el('aside', { 'data-testid': 'sidebar-panel' });
    const fallbackSticky = el('div', { class: 'bg-sidebar' }, 'Fallback Sticky');
    fallbackSticky.style.position = 'sticky';
    fallbackSidebar.appendChild(fallbackSticky);
    document.body.appendChild(fallbackSidebar);
    adapter.invalidateCache();
    expect(adapter.collectSidebarStickyHeaders()).toEqual([fallbackSticky]);
  });

  it('Issue #3: collectSidebarRowFades() handles sidebar + history rows, exact overlap math, zero-overlap, flow-actions exclusion, layoutless fallbacks, and modifier-held helpers', () => {
    const adapter = new HostAdapter(document);

    const sidebarScope = el('div', { 'data-sidebar-modifier-held': 'false' });

    // 1. Sidebar row with both non-flow actions AND shortcut badge (fractional rects -> exact ceil + 2)
    const sidebarRow = el('div', { 'data-testid': 'conversation-row-sidebar' });
    const sidebarTitle = el('div', { class: 'grow min-w-0' });
    sidebarTitle.appendChild(el('span', { class: 'truncate' }, 'Long conversation title'));
    const sidebarActions = el('div', { class: 'agy-row-actions' });
    const archiveBtn = el('button', {}, 'Archive');
    sidebarActions.appendChild(archiveBtn);
    const shortcutBadge = el('div', { class: 'agy-row-shortcut-badge' });
    const kbd = el('kbd', { class: 'font-sans' }, 'Ctrl+1');
    shortcutBadge.appendChild(kbd);
    sidebarRow.append(sidebarTitle, sidebarActions, shortcutBadge);

    mockDomRect(sidebarTitle, { top: 10, left: 20, width: 180.2, height: 24 }); // right = 200.2
    mockDomRect(archiveBtn, { top: 12, left: 174.6, width: 22, height: 20 }); // diff = 25.6 -> ceil 26 + 2 = 28
    mockDomRect(kbd, { top: 12, left: 189.7, width: 18, height: 18 }); // diff = 10.5 -> ceil 11 + 2 = 13

    // 2. History row with non-flow actions (no shortcut badge) using .truncate title fallback
    const historyRow = el('div', { 'data-testid': 'conversation-row-history' });
    const historyTitle = el('div', { class: 'truncate' }, 'Historical chat');
    const historyActions = el('div', { class: 'agy-row-actions' });
    const historyBtn = el('button', {}, 'Delete');
    historyActions.appendChild(historyBtn);
    historyRow.append(historyTitle, historyActions);

    mockDomRect(historyTitle, { top: 40, left: 20, width: 200, height: 24 }); // right = 220
    mockDomRect(historyBtn, { top: 42, left: 196, width: 20, height: 20 }); // diff = 24 -> 24 + 2 = 26

    // 3. Row with ONLY flow actions (data-flow-actions="true") MUST be skipped
    const flowOnlyRow = el('div', { 'data-testid': 'conversation-row-sidebar' });
    const flowTitle = el('div', { class: 'grow min-w-0' }, 'Flow row');
    const flowActions = el('div', {
      class: 'agy-row-actions',
      'data-flow-actions': 'true',
    });
    flowActions.appendChild(el('button', {}, 'FlowBtn'));
    flowOnlyRow.append(flowTitle, flowActions);
    mockDomRect(flowTitle, { top: 70, left: 20, width: 120, height: 24 });

    // 4. Row with wide status / compact macOS badge -> zero overlap (clamped to 0)
    const noOverlapRow = el('div', { 'data-testid': 'conversation-row-sidebar' });
    const shortTitle = el('div', { class: 'grow min-w-0' }, 'Short');
    const farActions = el('div', { class: 'agy-row-actions' });
    const farBtn = el('button', {}, 'Archive');
    farActions.appendChild(farBtn);
    const macBadge = el('div', { 'data-testid': 'sidebar-row-shortcut-badge' });
    const macKbd = el('kbd', { class: 'font-sans' }, '⌘2');
    macBadge.appendChild(macKbd);
    noOverlapRow.append(shortTitle, farActions, macBadge);

    mockDomRect(shortTitle, { top: 100, left: 20, width: 130, height: 24 }); // right = 150
    mockDomRect(farBtn, { top: 102, left: 165, width: 20, height: 20 }); // diff = -15 -> 0
    mockDomRect(macKbd, { top: 102, left: 152.5, width: 14, height: 18 }); // diff = -2.5 -> ceil -2 + 2 = 0

    // 5. Layoutless row (no mocked rects / 0x0) -> safe fallbacks (24 / 12)
    const layoutlessRow = el('div', { 'data-testid': 'conversation-row-sidebar' });
    const layoutlessTitle = el('div', { class: 'grow min-w-0' }, 'Layoutless');
    const layoutlessActions = el('div', { class: 'agy-row-actions' });
    layoutlessActions.appendChild(el('button', {}, 'Act'));
    const layoutlessBadge = el('div', { class: 'agy-row-shortcut-badge' });
    layoutlessBadge.appendChild(el('kbd', {}, 'Ctrl+3'));
    layoutlessRow.append(layoutlessTitle, layoutlessActions, layoutlessBadge);

    // 6. Apogee-owned decoy row MUST be excluded
    const ownedRow = el('div', {
      'data-apogee-owned': '1',
      'data-testid': 'conversation-row-sidebar',
    });
    ownedRow.append(
      el('div', { class: 'grow min-w-0' }, 'Owned'),
      el('div', { class: 'agy-row-actions' })
    );

    // 7. Row with flow actions + real shortcut badge -> hoverFadeEndPx === 0, shortcut measured
    const flowPlusBadgeRow = el('div', { 'data-testid': 'conversation-row-sidebar' });
    const fpbTitle = el('div', { class: 'grow min-w-0' }, 'Flow+Shortcut');
    const fpbFlowActions = el('div', {
      class: 'agy-row-actions',
      'data-flow-actions': 'true',
    });
    const fpbBadge = el('div', { class: 'agy-row-shortcut-badge' });
    const fpbKbd = el('kbd', {}, 'Ctrl+4');
    fpbBadge.appendChild(fpbKbd);
    flowPlusBadgeRow.append(fpbTitle, fpbFlowActions, fpbBadge);
    mockDomRect(fpbTitle, { top: 130, left: 20, width: 180, height: 24 }); // right = 200
    mockDomRect(fpbKbd, { top: 132, left: 185, width: 20, height: 18 }); // diff = 15 -> 17

    sidebarScope.append(
      sidebarRow,
      historyRow,
      flowOnlyRow,
      noOverlapRow,
      layoutlessRow,
      ownedRow,
      flowPlusBadgeRow
    );
    document.body.appendChild(sidebarScope);

    const fades = adapter.collectSidebarRowFades();
    const byRow = new Map(fades.map((d) => [d.row, d]));

    expect(byRow.has(flowOnlyRow)).toBe(false);
    expect(byRow.has(ownedRow)).toBe(false);
    expect(fades).toHaveLength(5);

    expect(byRow.get(sidebarRow)).toEqual({
      row: sidebarRow,
      titleEl: sidebarTitle,
      hoverFadeEndPx: 28,
      hasShortcut: true,
      shortcutFadeEndPx: 13,
    });
    expect(byRow.get(historyRow)).toEqual({
      row: historyRow,
      titleEl: historyTitle,
      hoverFadeEndPx: 26,
      hasShortcut: false,
      shortcutFadeEndPx: 0,
    });
    expect(byRow.get(noOverlapRow)).toEqual({
      row: noOverlapRow,
      titleEl: shortTitle,
      hoverFadeEndPx: 0,
      hasShortcut: true,
      shortcutFadeEndPx: 0,
    });
    expect(byRow.get(layoutlessRow)).toEqual({
      row: layoutlessRow,
      titleEl: layoutlessTitle,
      hoverFadeEndPx: 24,
      hasShortcut: true,
      shortcutFadeEndPx: 12,
    });
    expect(byRow.get(flowPlusBadgeRow)).toEqual({
      row: flowPlusBadgeRow,
      titleEl: fpbTitle,
      hoverFadeEndPx: 0,
      hasShortcut: true,
      shortcutFadeEndPx: 17,
    });

    // Modifier-held helpers
    expect(adapter.getSidebarModifierHeldAttribute()).toBe('data-sidebar-modifier-held');
    expect(adapter.isSidebarModifierHeld(sidebarScope)).toBe(false);
    expect(adapter.isSidebarModifierHeld(null)).toBe(false);
    expect(adapter.isSidebarModifierHeld(undefined)).toBe(false);

    const ownedScope = el('div', {
      'data-apogee-owned': '1',
      'data-sidebar-modifier-held': 'true',
    });
    document.body.appendChild(ownedScope);

    expect(adapter.collectSidebarModifierScopes()).toEqual([
      { element: sidebarScope, held: false },
    ]);

    sidebarScope.setAttribute('data-sidebar-modifier-held', 'true');
    expect(adapter.isSidebarModifierHeld(sidebarScope)).toBe(true);
    expect(adapter.collectSidebarModifierScopes()).toEqual([
      { element: sidebarScope, held: true },
    ]);

    // Non-'true' truthy-looking strings must return false
    sidebarScope.setAttribute('data-sidebar-modifier-held', '1');
    expect(adapter.isSidebarModifierHeld(sidebarScope)).toBe(false);
    sidebarScope.setAttribute('data-sidebar-modifier-held', '');
    expect(adapter.isSidebarModifierHeld(sidebarScope)).toBe(false);
  });

  it('Issue #4: collectRegionBBorderTargets() includes bottom-terminal-panel in bodies and reports it in terminalTopDividers strictly in split-panes inset mode', () => {
    const adapter = new HostAdapter(document);

    const splitPanes = el('div', { 'data-split-panes': '' });
    const insetSheet = el('div', { class: 'agy-sheet', 'data-sheet-inset': '' });
    const mainBody = el('div', { 'data-main-content-body': 'true' });
    const terminalSplit = el('div', { 'data-testid': 'bottom-terminal-panel' });
    mainBody.appendChild(terminalSplit);
    insetSheet.appendChild(mainBody);
    splitPanes.appendChild(insetSheet);

    // Non-split-panes terminal panel: still a Region B body, NOT a split-panes terminalTopDivider
    const nonSplitSheet = el('div', { class: 'agy-sheet', 'data-sheet-inset': '' });
    const nonSplitBody = el('div', { 'data-main-content-body': 'true' });
    const terminalPlain = el('div', { 'data-testid': 'bottom-terminal-panel' });
    nonSplitBody.appendChild(terminalPlain);
    nonSplitSheet.appendChild(nonSplitBody);

    // Owned and browser-hole decoys MUST be excluded from both bodies and terminalTopDividers
    const ownedWrap = el('div', { 'data-apogee-owned': '1', 'data-split-panes': '' });
    const ownedSheet = el('div', { class: 'agy-sheet', 'data-sheet-inset': '' });
    const ownedBody = el('div', { 'data-main-content-body': 'true' });
    const ownedTerminal = el('div', { 'data-testid': 'bottom-terminal-panel' });
    ownedBody.appendChild(ownedTerminal);
    ownedSheet.appendChild(ownedBody);
    ownedWrap.appendChild(ownedSheet);

    document.body.append(splitPanes, nonSplitSheet, ownedWrap);

    const res = adapter.collectRegionBBorderTargets();
    expect(res.bodies).toContain(terminalSplit);
    expect(res.bodies).toContain(terminalPlain);
    expect(res.bodies).not.toContain(ownedTerminal);
    expect(res.terminalTopDividers).toEqual([terminalSplit]);

    // Leaving split-panes mode drops terminalSplit from terminalTopDividers while keeping it in bodies
    splitPanes.removeAttribute('data-split-panes');
    const afterLeave = adapter.collectRegionBBorderTargets();
    expect(afterLeave.bodies).toContain(terminalSplit);
    expect(afterLeave.terminalTopDividers).toEqual([]);
  });

  it('Issue #5: measureRegionAFrame() preserves sub-2px device-pixel-rounded sidebarEdge during collapse and gates sidebarSettledClosed strictly on explicit close + zero edge + no running animations', () => {
    setViewport(1911, 1002, 2);
    const adapter = new HostAdapter(document);

    const insetShell = el('div', { class: 'agy-inset-shell' });
    insetShell.style.setProperty('--card-radius', '12px');

    const sidebarSplit = el('div', { 'data-testid': 'sidebar-split' });
    const leftPane = el('div');
    leftPane.style.transitionProperty = 'width';
    leftPane.style.transitionDuration = '500ms';

    let animations: Array<{ playState: AnimationPlayState }> = [];
    Object.defineProperty(leftPane, 'getAnimations', {
      configurable: true,
      value: () => animations as unknown as Animation[],
    });

    const sidebarNav = el('div', { role: 'navigation', class: 'bg-sidebar' });
    leftPane.appendChild(sidebarNav);

    const sheet = el('div', { class: 'agy-sheet' });
    const header = el('div', { 'data-main-content-header': 'true' });
    sheet.appendChild(header);

    sidebarSplit.append(leftPane, sheet);
    insetShell.appendChild(sidebarSplit);
    document.body.appendChild(insetShell);

    const setLeftWidth = (w: number) => {
      mockDomRect(leftPane, { top: 0, left: 0, width: w, height: 1002 });
      mockDomRect(sidebarNav, { top: 0, left: 0, width: w, height: 1002 });
      mockDomRect(sheet, { top: 0, left: w, width: 1911 - w, height: 1002 });
      mockDomRect(header, { top: 0, left: w, width: 1911 - w, height: 46 });
    };

    // 1. Open sidebar (257px)
    setLeftWidth(257);
    const openFrame = adapter.measureRegionAFrame()!;
    expect(openFrame.sidebarEdge).toBe(257);
    expect(openFrame.sidebarWidth).toBe(257);
    expect(openFrame.sidebarSettledClosed).toBe(false);
    expect(openFrame.titlebarHeight).toBe(46);
    expect(openFrame.innerCornerRadius).toBe(12);

    // 2. Collapse in flight: data-sidebar-closed="true" + running animation preserves sub-2px float edges!
    sheet.setAttribute('data-sidebar-closed', 'true');
    animations = [{ playState: 'running' }];

    // Test exact device-pixel rounding on sub-2px values at dpr=2 (0.5px grid) and dpr=1.25 (0.8px grid)
    setViewport(1911, 1002, 1.25);
    setLeftWidth(1.78); // Math.round(1.78 * 1.25) / 1.25 = Math.round(2.225) / 1.25 = 2 / 1.25 = 1.6
    const f178 = adapter.measureRegionAFrame()!;
    expect(f178.sidebarEdge).toBeCloseTo(1.6, 5);
    expect(f178.sidebarWidth).toBe(0); // Legacy integer compatibility (< 2px -> 0)
    expect(f178.sidebarSettledClosed).toBe(false);

    setViewport(1911, 1002, 2);
    for (const edge of [1.5, 1.0, 0.5]) {
      setLeftWidth(edge);
      const frame = adapter.measureRegionAFrame()!;
      expect(frame.sidebarEdge, `edge=${edge}`).toBe(edge);
      expect(frame.sidebarWidth, `legacy sidebarWidth for edge=${edge}`).toBe(0);
      expect(frame.sidebarSettledClosed, `settledClosed for edge=${edge}`).toBe(false);
    }

    // 3. Edge reaches 0 while leftPane STILL has a running animation -> sidebarSettledClosed MUST stay false!
    setLeftWidth(0);
    const fZeroRunning = adapter.measureRegionAFrame()!;
    expect(fZeroRunning.sidebarEdge).toBe(0);
    expect(fZeroRunning.sidebarWidth).toBe(0);
    expect(fZeroRunning.sidebarSettledClosed).toBe(false);

    // 4. Animation finishes while still closed & edge === 0 -> sidebarSettledClosed flips true!
    animations = [{ playState: 'finished' }];
    const fSettled = adapter.measureRegionAFrame()!;
    expect(fSettled.sidebarEdge).toBe(0);
    expect(fSettled.sidebarSettledClosed).toBe(true);

    // 5. Sub-2px sash residue when closed with NO running animation drops cleanly to 0 & settledClosed === true;
    //    wider edge (12px) stays un-settled even with empty getAnimations()
    animations = [];
    setLeftWidth(12);
    const fClosedWide = adapter.measureRegionAFrame()!;
    expect(fClosedWide.sidebarEdge).toBe(12);
    expect(fClosedWide.sidebarSettledClosed).toBe(false);

    setLeftWidth(1.0);
    const fSettledResidue = adapter.measureRegionAFrame()!;
    expect(fSettledResidue.sidebarEdge).toBe(0);
    expect(fSettledResidue.sidebarSettledClosed).toBe(true);

    // 5b. data-sidebar-closed="false" is NOT closed -> sidebarSettledClosed MUST stay false even at edge=0
    sheet.setAttribute('data-sidebar-closed', 'false');
    setLeftWidth(0);
    expect(adapter.measureRegionAFrame()!.sidebarSettledClosed).toBe(false);

    // 6. Removing data-sidebar-closed (expand start) IMMEDIATELY yields sidebarSettledClosed === false even at 0 or 1px!
    sheet.removeAttribute('data-sidebar-closed');
    setLeftWidth(0);
    const fExpandZero = adapter.measureRegionAFrame()!;
    expect(fExpandZero.sidebarEdge).toBe(0);
    expect(fExpandZero.sidebarSettledClosed).toBe(false);

    setLeftWidth(1.0);
    const fExpandOne = adapter.measureRegionAFrame()!;
    expect(fExpandOne.sidebarEdge).toBe(1);
    expect(fExpandOne.sidebarWidth).toBe(0);
    expect(fExpandOne.sidebarSettledClosed).toBe(false);
  });
});

describe('HostAdapter: Swarm sticky toolbars & conversation top-edge fade (adversarial)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('collectSwarmToolbars() reports exact stuck state for .toolbar inside #board and strictly excludes orphans, owned decoys, detached nodes, and .raw-toolbar', () => {
    const adapter = new HostAdapter(document);

    // 1. Empty DOM -> empty list
    expect(adapter.collectSwarmToolbars()).toEqual([]);

    // 2. Unattached #board (detached subtree) -> empty list
    const detachedBoard = el('div', { id: 'board' });
    const detachedToolbar = el('div', { class: 'toolbar stuck' });
    detachedBoard.appendChild(detachedToolbar);
    expect(adapter.collectSwarmToolbars()).toEqual([]);

    // 3. Orphan toolbars outside #board MUST be excluded (both stuck and unstuck)
    const orphanToolbar = el('div', { class: 'toolbar' });
    const orphanStuckToolbar = el('div', { class: 'toolbar stuck' });
    const otherContainer = el('section', { id: 'not-board' });
    const otherToolbar = el('div', { class: 'toolbar stuck' });
    otherContainer.appendChild(otherToolbar);

    // 4. Connected #board with valid toolbars + adversarial decoys
    const board = el('div', { id: 'board' });
    const main = el('main', { class: 'main' });
    const tabFeed = el('section', { id: 'tab-feed' });
    const feedToolbar = el('div', { class: 'toolbar' });
    const feed = el('div', { id: 'feed' });
    tabFeed.append(feedToolbar, feed);

    const tabOther = el('section', { id: 'tab-overview' });
    const stuckToolbar = el('div', { class: 'toolbar stuck' });
    // Class-token spoofing: substring 'stuck' in class name MUST NOT count as stuck!
    const spoofedStuckToolbar = el('div', { class: 'toolbar not-stuck stuck-ish unstuck' });
    tabOther.append(stuckToolbar, spoofedStuckToolbar);

    // .raw-toolbar and similar lookalike classes MUST be strictly excluded
    const rawToolbar = el('div', { class: 'raw-toolbar' });
    const rawStuckToolbar = el('div', { class: 'raw-toolbar stuck' });
    const wrapperToolbar = el('div', { class: 'toolbar-wrapper stuck' });

    // Apogee-owned decoys inside #board (direct & ancestor) MUST be strictly excluded
    const ownedDirectToolbar = el('div', { class: 'toolbar stuck', 'data-apogee-owned': '1' });
    const ownedShell = el('div', { 'data-apogee-owned': '1' });
    const ownedNestedToolbar = el('div', { class: 'toolbar stuck' });
    ownedShell.appendChild(ownedNestedToolbar);

    main.append(
      tabFeed,
      tabOther,
      rawToolbar,
      rawStuckToolbar,
      wrapperToolbar,
      ownedDirectToolbar,
      ownedShell
    );
    board.appendChild(main);
    document.body.append(orphanToolbar, orphanStuckToolbar, otherContainer, board);

    expect(adapter.collectSwarmToolbars()).toEqual([
      { element: feedToolbar, stuck: false },
      { element: stuckToolbar, stuck: true },
      { element: spoofedStuckToolbar, stuck: false },
    ]);

    // 5. Dynamic classList toggle reflects immediately (no stale cache)
    feedToolbar.classList.add('stuck');
    stuckToolbar.classList.remove('stuck');
    expect(adapter.collectSwarmToolbars()).toEqual([
      { element: feedToolbar, stuck: true },
      { element: stuckToolbar, stuck: false },
      { element: spoofedStuckToolbar, stuck: false },
    ]);

    // 6. Detaching a previously collected toolbar drops it immediately
    spoofedStuckToolbar.remove();
    expect(adapter.collectSwarmToolbars()).toEqual([
      { element: feedToolbar, stuck: true },
      { element: stuckToolbar, stuck: false },
    ]);

    // 7. Entire #board marked Apogee-owned -> returns []
    board.setAttribute('data-apogee-owned', '1');
    expect(adapter.collectSwarmToolbars()).toEqual([]);
  });

  it('collectConversationTopFadeViewports() returns multiple connected viewports and strictly excludes owned nodes, detached nodes, and active [data-browser-hole] subtrees while allowing [data-browser-hole="false"]', () => {
    const adapter = new HostAdapter(document);

    // 1. Empty DOM -> []
    expect(adapter.collectConversationTopFadeViewports()).toEqual([]);

    // 2. Detached viewport -> excluded
    const detachedVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    expect(adapter.collectConversationTopFadeViewports()).toEqual([]);
    expect(detachedVp.isConnected).toBe(false);

    // 3. Main + subagent viewports
    const mainVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    const subagentPane = el('section', { 'data-testid': 'subagent-pane' });
    const subagentVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    subagentPane.appendChild(subagentVp);

    // Non-matching testid lookalikes -> excluded
    const lookalikeVp = el('div', { 'data-testid': 'autoscroll-viewport-clone' });

    // 4. Apogee-owned exclusions (direct & ancestor)
    const ownedDirectVp = el('div', {
      'data-testid': 'autoscroll-viewport',
      'data-apogee-owned': '1',
    });
    const ownedAncestor = el('div', { 'data-apogee-owned': '1' });
    const ownedNestedVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    ownedAncestor.appendChild(ownedNestedVp);

    // 5. Active [data-browser-hole] subtrees MUST be excluded:
    //    - ancestor data-browser-hole="true"
    //    - ancestor data-browser-hole="" (boolean empty attr)
    //    - direct data-browser-hole="true"
    //    - direct data-browser-hole=""
    const holeTrueAncestor = el('div', { 'data-browser-hole': 'true' });
    const holeTrueVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    holeTrueAncestor.appendChild(holeTrueVp);

    const holeEmptyAncestor = el('div', { 'data-browser-hole': '' });
    const holeEmptyVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    holeEmptyAncestor.appendChild(holeEmptyVp);

    const holeDirectTrueVp = el('div', {
      'data-testid': 'autoscroll-viewport',
      'data-browser-hole': 'true',
    });
    const holeDirectEmptyVp = el('div', {
      'data-testid': 'autoscroll-viewport',
      'data-browser-hole': '',
    });

    // Nested active hole overriding inner "false" -> still inside an active [data-browser-hole] subtree!
    const holeOuterActive = el('div', { 'data-browser-hole': 'true' });
    const holeInnerFalse = el('div', { 'data-browser-hole': 'false' });
    const holeNestedInActiveVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    holeInnerFalse.appendChild(holeNestedInActiveVp);
    holeOuterActive.appendChild(holeInnerFalse);

    // 6. Inactive [data-browser-hole="false"] MUST BE ALLOWED (both ancestor and direct)
    const holeFalseAncestor = el('div', { 'data-browser-hole': 'false' });
    const holeFalseVp = el('div', { 'data-testid': 'autoscroll-viewport' });
    holeFalseAncestor.appendChild(holeFalseVp);

    const holeDirectFalseVp = el('div', {
      'data-testid': 'autoscroll-viewport',
      'data-browser-hole': 'false',
    });

    document.body.append(
      mainVp,
      subagentPane,
      lookalikeVp,
      ownedDirectVp,
      ownedAncestor,
      holeTrueAncestor,
      holeEmptyAncestor,
      holeDirectTrueVp,
      holeDirectEmptyVp,
      holeOuterActive,
      holeFalseAncestor,
      holeDirectFalseVp
    );

    const initial = adapter.collectConversationTopFadeViewports();
    expect(initial).toEqual([mainVp, subagentVp, holeFalseVp, holeDirectFalseVp]);

    // 7. Live toggling data-browser-hole and DOM detachment updates immediately
    holeFalseAncestor.setAttribute('data-browser-hole', 'true');
    holeTrueAncestor.setAttribute('data-browser-hole', 'false');
    subagentVp.remove();

    expect(adapter.collectConversationTopFadeViewports()).toEqual([
      mainVp,
      holeTrueVp,
      holeDirectFalseVp,
    ]);
  });
});

describe('HostAdapter: Floating Buttons, Swarm Sub-Panel Targets, Honeycomb Hive Stages & Sub-Panel Iframes (adversarial)', () => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SQRT3 = Math.sqrt(3);

  function mockDomRect(
    node: Element,
    rect: { top: number; left: number; width: number; height: number }
  ): void {
    Object.defineProperty(node, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        ({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          x: rect.left,
          y: rect.top,
          toJSON: () => rect,
        }) as DOMRect,
    });
  }

  function svgEl(tag: string, attrs: Record<string, string> = {}): SVGElement {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    return node;
  }

  function makeFlatTopHexPathD(cx: number, cy: number, radius: number): string {
    const pts: string[] = [];
    for (let k = 0; k < 6; k += 1) {
      const ang = ((k * 60) * Math.PI) / 180;
      const x = cx + radius * Math.cos(ang);
      const y = cy + radius * Math.sin(ang);
      pts.push(`${k === 0 ? 'M' : 'L'} ${x.toFixed(3)} ${y.toFixed(3)}`);
    }
    return `${pts.join(' ')} Z`;
  }

  function enableActiveLayoutEngine(): void {
    mockDomRect(document.documentElement, { top: 0, left: 0, width: 1440, height: 900 });
    mockDomRect(document.body, { top: 0, left: 0, width: 1440, height: 900 });
  }

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.className = '';
    delete document.documentElement.dataset.theme;
    enableActiveLayoutEngine();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. collectSoftGlassTargets("primary") collects visible & opacity-hidden .agy-scroll-bottom floating buttons and strictly excludes owned, [data-browser-hole], collapsed/display:none, and nested buttons', () => {
    const adapter = new HostAdapter(document);

    // Valid visible circular scroll buttons (main + subagent panes)
    const scrollDown = el('button', { class: 'agy-scroll-bottom' }, '↓');
    mockDomRect(scrollDown, { top: 760, left: 820, width: 32, height: 32 });

    const scrollUpHiddenByOpacity = el('button', {
      class: 'agy-scroll-bottom opacity-0 pointer-events-none',
    }, '↑');
    mockDomRect(scrollUpHiddenByOpacity, { top: 120, left: 820, width: 32, height: 32 });

    // Inactive [data-browser-hole="false"] MUST still be allowed
    const inactiveHole = el('div', { 'data-browser-hole': 'false' });
    const btnInInactiveHole = el('button', { class: 'agy-scroll-bottom' }, '↓');
    mockDomRect(btnInInactiveHole, { top: 700, left: 900, width: 28, height: 28 });
    inactiveHole.appendChild(btnInInactiveHole);

    // Excluded: direct & descendant Apogee-owned
    const ownedDirect = el('button', {
      class: 'agy-scroll-bottom',
      'data-apogee-owned': '1',
    });
    mockDomRect(ownedDirect, { top: 600, left: 820, width: 32, height: 32 });

    const ownedShell = el('div', { 'data-apogee-owned': '1' });
    const ownedNested = el('button', { class: 'agy-scroll-bottom' });
    mockDomRect(ownedNested, { top: 620, left: 820, width: 32, height: 32 });
    ownedShell.appendChild(ownedNested);

    // Excluded: active [data-browser-hole] (direct & ancestor, "true" & "")
    const activeHoleTrue = el('div', { 'data-browser-hole': 'true' });
    const btnInActiveHole = el('button', { class: 'agy-scroll-bottom' });
    mockDomRect(btnInActiveHole, { top: 500, left: 820, width: 32, height: 32 });
    activeHoleTrue.appendChild(btnInActiveHole);

    const directHoleEmpty = el('button', {
      class: 'agy-scroll-bottom',
      'data-browser-hole': '',
    });
    mockDomRect(directHoleEmpty, { top: 540, left: 820, width: 32, height: 32 });

    // Excluded: nested inside an accepted Soft Glass host (strict non-nesting invariant!)
    const composerCard = el('div', { class: 'surface-composer-card' });
    mockDomRect(composerCard, { top: 780, left: 320, width: 720, height: 96 });
    const nestedInComposer = el('button', { class: 'agy-scroll-bottom' });
    mockDomRect(nestedInComposer, { top: 800, left: 960, width: 32, height: 32 });
    composerCard.appendChild(nestedInComposer);

    const menuHost = el('div', { role: 'menu', class: 'agy-overlay' });
    mockDomRect(menuHost, { top: 200, left: 400, width: 240, height: 260 });
    const nestedInMenu = el('button', { class: 'agy-scroll-bottom' });
    mockDomRect(nestedInMenu, { top: 240, left: 560, width: 32, height: 32 });
    menuHost.appendChild(nestedInMenu);

    // Excluded: display:none or collapsed 0x0
    const displayNoneBtn = el('button', { class: 'agy-scroll-bottom' });
    displayNoneBtn.style.display = 'none';
    mockDomRect(displayNoneBtn, { top: 400, left: 820, width: 32, height: 32 });

    const collapsedBtn = el('button', { class: 'agy-scroll-bottom' });
    mockDomRect(collapsedBtn, { top: 440, left: 820, width: 0, height: 0 });

    document.body.append(
      scrollDown,
      scrollUpHiddenByOpacity,
      inactiveHole,
      ownedDirect,
      ownedShell,
      activeHoleTrue,
      directHoleEmpty,
      composerCard,
      menuHost,
      displayNoneBtn,
      collapsedBtn
    );

    const targets: SoftGlassTargetDescriptor[] = adapter.collectSoftGlassTargets('primary');
    const floatingButtons = targets.filter((t) => t.role === 'floating-button');

    expect(floatingButtons.map((t) => t.element)).toEqual([
      scrollDown,
      scrollUpHiddenByOpacity,
      btnInInactiveHole,
    ]);

    const downDesc = floatingButtons.find((t) => t.element === scrollDown)!;
    expect(downDesc.mountMode).toBe('leaf-plate');
    expect(downDesc.disableSmoothHeight).toBe(true);
    expect(downDesc.hiddenByOpacity).toBe(false);
    expect(downDesc.radiusPx).toBeCloseTo(16, 4);

    const hiddenDesc = floatingButtons.find((t) => t.element === scrollUpHiddenByOpacity)!;
    expect(hiddenDesc.mountMode).toBe('leaf-plate');
    expect(hiddenDesc.disableSmoothHeight).toBe(true);
    expect(hiddenDesc.hiddenByOpacity).toBe(true);

    const inactiveHoleDesc = floatingButtons.find((t) => t.element === btnInInactiveHole)!;
    expect(inactiveHoleDesc.hiddenByOpacity).toBe(false);
    expect(inactiveHoleDesc.radiusPx).toBeCloseTo(14, 4);

    // Verify NONE of the excluded elements leaked into targets under ANY role
    const collectedEls = new Set(targets.map((t) => t.element));
    expect(collectedEls.has(ownedDirect)).toBe(false);
    expect(collectedEls.has(ownedNested)).toBe(false);
    expect(collectedEls.has(btnInActiveHole)).toBe(false);
    expect(collectedEls.has(directHoleEmpty)).toBe(false);
    expect(collectedEls.has(nestedInComposer)).toBe(false);
    expect(collectedEls.has(nestedInMenu)).toBe(false);
    expect(collectedEls.has(displayNoneBtn)).toBe(false);
    expect(collectedEls.has(collapsedBtn)).toBe(false);
    // Outer accepted hosts ARE present
    expect(collectedEls.has(composerCard)).toBe(true);
    expect(collectedEls.has(menuHost)).toBe(true);
  });

  it('2. isFloatingButtonHidden(el) detects opacity-0, pointer-events-none, hidden, [hidden], inline opacity:0, detached/null, and avoids self-lock when data-apogee-glass-role="floating-button"', () => {
    const adapter = new HostAdapter(document);

    // Null / undefined / detached -> fail-safe hidden (true)
    expect(adapter.isFloatingButtonHidden(null)).toBe(true);
    expect(adapter.isFloatingButtonHidden(undefined)).toBe(true);
    const detached = el('button', { class: 'agy-scroll-bottom' });
    expect(adapter.isFloatingButtonHidden(detached)).toBe(true);

    // Visible connected button -> false
    const visible = el('button', { class: 'agy-scroll-bottom' });
    document.body.appendChild(visible);
    expect(adapter.isFloatingButtonHidden(visible)).toBe(false);

    // .opacity-0 -> true
    visible.classList.add('opacity-0');
    expect(adapter.isFloatingButtonHidden(visible)).toBe(true);
    visible.classList.remove('opacity-0');
    expect(adapter.isFloatingButtonHidden(visible)).toBe(false);

    // .pointer-events-none -> true
    visible.classList.add('pointer-events-none');
    expect(adapter.isFloatingButtonHidden(visible)).toBe(true);
    visible.classList.remove('pointer-events-none');

    // .hidden -> true
    visible.classList.add('hidden');
    expect(adapter.isFloatingButtonHidden(visible)).toBe(true);
    visible.classList.remove('hidden');

    // [hidden] boolean attribute -> true
    visible.hidden = true;
    expect(adapter.isFloatingButtonHidden(visible)).toBe(true);
    visible.hidden = false;
    expect(adapter.isFloatingButtonHidden(visible)).toBe(false);

    // Inline opacity: 0 -> true
    visible.style.opacity = '0';
    expect(adapter.isFloatingButtonHidden(visible)).toBe(true);
    visible.style.opacity = '';
    expect(adapter.isFloatingButtonHidden(visible)).toBe(false);

    // Self-lock avoidance when data-apogee-glass-role="floating-button":
    // Case A: Apogee's own CSS sets computed pointer-events: none / opacity: 0 via
    // data-apogee-floating-btn-hidden="1", then host reveals the button by removing .opacity-0.
    // isFloatingButtonHidden MUST NOT self-lock on its own computed style — it MUST return false!
    const managedBtn = el('button', {
      class: 'agy-scroll-bottom',
      'data-apogee-glass-role': 'floating-button',
      'data-apogee-floating-btn-hidden': '1',
    });
    document.body.appendChild(managedBtn);

    const origGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
      const real = origGetComputedStyle(target, pseudo);
      if (target === managedBtn) {
        return new Proxy(real, {
          get(obj, prop, receiver) {
            if (prop === 'opacity') return '0';
            if (prop === 'pointerEvents') return 'none';
            if (prop === 'display') return 'inline-flex';
            if (prop === 'visibility') return 'visible';
            const val = Reflect.get(obj, prop, receiver);
            return typeof val === 'function' ? val.bind(obj) : val;
          },
        });
      }
      return real;
    });

    // No native hiding class/attr/inline opacity -> MUST NOT self-lock!
    expect(adapter.isFloatingButtonHidden(managedBtn)).toBe(false);

    // Case B: While managed, native .opacity-0 or .pointer-events-none or inline opacity:0 STILL detects hidden!
    managedBtn.classList.add('opacity-0');
    expect(adapter.isFloatingButtonHidden(managedBtn)).toBe(true);
    managedBtn.classList.remove('opacity-0');

    managedBtn.classList.add('pointer-events-none');
    expect(adapter.isFloatingButtonHidden(managedBtn)).toBe(true);
    managedBtn.classList.remove('pointer-events-none');

    managedBtn.style.opacity = '0';
    expect(adapter.isFloatingButtonHidden(managedBtn)).toBe(true);
    managedBtn.style.opacity = '';
    expect(adapter.isFloatingButtonHidden(managedBtn)).toBe(false);
  });

  it('3. collectSoftGlassTargets("sub-panel") collects bounded Swarm cards with stable collapsible smoothHeightKeys + #jump-latest, and strictly excludes unbounded lists, hidden nodes, non-#board fakes, owned nodes, and nested children', () => {
    const adapter = new HostAdapter(document);

    const board = el('div', { id: 'board' });

    // All 9 bounded in-#board Swarm card types
    const o2Goal = el('section', { class: 'o2-goal' });
    const o2Prog = el('section', { class: 'o2-prog' });
    const o2Run = el('section', { class: 'o2-run' });
    const o2Stall = el('section', { class: 'o2-stall' });
    const o2Th = el('section', { class: 'o2-th', 'data-id': 'thread-alpha' });
    const o2Lead = el('section', { class: 'o2-lead' });
    const o2Card = el('section', { class: 'o2-card' });
    const o2Reel = el('section', { class: 'o2-reel' });
    const hvCard = el('aside', { class: 'hv-card' });

    // #jump-latest floating button (visible)
    const jumpLatest = el('button', { id: 'jump-latest' }, '↓ Latest');

    // Allowed outside #board: .gif-modal-card & visible .toast
    const gifModalCard = el('div', { class: 'gif-modal-card' });
    const visibleToast = el('div', { class: 'toast' });

    // STRICTLY EXCLUDED inside #board:
    // 1. Unbounded scrolling lists (.feed .msg, .o2-mrow)
    const feed = el('div', { class: 'feed' });
    const feedMsg1 = el('article', { class: 'msg' }, 'Message 1');
    const feedMsg2 = el('article', { class: 'msg' }, 'Message 2');
    feed.append(feedMsg1, feedMsg2);
    const o2Mrow1 = el('div', { class: 'o2-mrow' }, 'Row 1');
    const o2Mrow2 = el('div', { class: 'o2-mrow' }, 'Row 2');

    // 2. Hidden .hv-card[hidden], hidden .toast.hidden, hidden #jump-latest (tested separately below)
    const hiddenHvCard = el('aside', { class: 'hv-card', hidden: '' });
    const hiddenToast = el('div', { class: 'toast hidden' });

    // 3. Nested cards/buttons inside an already-accepted outer Swarm card (non-nesting invariant!)
    const nestedO2Card = el('div', { class: 'o2-card' });
    o2Goal.appendChild(nestedO2Card);
    const nestedHvCard = el('div', { class: 'hv-card' });
    o2Run.appendChild(nestedHvCard);

    // 4. Apogee-owned cards (direct & ancestor)
    const ownedCard = el('div', { class: 'o2-card', 'data-apogee-owned': '1' });
    const ownedWrapper = el('div', { 'data-apogee-owned': '1' });
    const ownedInnerCard = el('div', { class: 'o2-goal' });
    ownedWrapper.appendChild(ownedInnerCard);

    // 5. Non-#board fake Swarm elements outside #board (MUST be excluded, unlike .gif-modal-card & .toast!)
    const outsideFakeGoal = el('div', { class: 'o2-goal' });
    const outsideFakeProg = el('div', { class: 'o2-prog' });
    const outsideFakeCard = el('div', { class: 'o2-card' });
    const outsideFakeHvCard = el('div', { class: 'hv-card' });

    const allMeasured = [
      o2Goal,
      o2Prog,
      o2Run,
      o2Stall,
      o2Th,
      o2Lead,
      o2Card,
      o2Reel,
      hvCard,
      jumpLatest,
      gifModalCard,
      visibleToast,
      feed,
      feedMsg1,
      feedMsg2,
      o2Mrow1,
      o2Mrow2,
      hiddenHvCard,
      hiddenToast,
      nestedO2Card,
      nestedHvCard,
      ownedCard,
      ownedInnerCard,
      outsideFakeGoal,
      outsideFakeProg,
      outsideFakeCard,
      outsideFakeHvCard,
    ];
    allMeasured.forEach((node, i) => {
      mockDomRect(node, { top: 20 + i * 24, left: 20, width: 320, height: 80 });
    });

    board.append(
      o2Goal,
      o2Prog,
      o2Run,
      o2Stall,
      o2Th,
      o2Lead,
      o2Card,
      o2Reel,
      hvCard,
      jumpLatest,
      feed,
      o2Mrow1,
      o2Mrow2,
      hiddenHvCard,
      ownedCard,
      ownedWrapper
    );
    document.body.append(
      board,
      gifModalCard,
      visibleToast,
      hiddenToast,
      outsideFakeGoal,
      outsideFakeProg,
      outsideFakeCard,
      outsideFakeHvCard
    );

    const targets = adapter.collectSoftGlassTargets('sub-panel');
    const byEl = new Map(targets.map((t) => [t.element, t]));

    // All 11 bounded cards MUST be collected with role: 'swarm-card', mountMode: 'leaf-plate'
    const expectedCards = [
      o2Goal,
      o2Prog,
      o2Run,
      o2Stall,
      o2Th,
      o2Lead,
      o2Card,
      o2Reel,
      hvCard,
      gifModalCard,
      visibleToast,
    ];
    for (const card of expectedCards) {
      const desc = byEl.get(card);
      expect(desc, `expected bounded Swarm card ${card.className} to be collected`).toBeDefined();
      expect(desc!.role).toBe('swarm-card');
      expect(desc!.mountMode).toBe('leaf-plate');
    }

    // Collapsible cards (.o2-prog, .o2-th, .o2-run, .hv-card) MUST carry stable non-empty smoothHeightKey
    const collapsibleCards = [o2Prog, o2Th, o2Run, hvCard];
    const initialKeys = new Map<HTMLElement, string>();
    for (const c of collapsibleCards) {
      const key = byEl.get(c)!.smoothHeightKey;
      expect(typeof key === 'string' && key.length > 0, `${c.className} must have smoothHeightKey`).toBe(
        true
      );
      initialKeys.set(c, key!);
    }
    // Distinct collapsible card roles produce distinct keys
    expect(new Set(initialKeys.values()).size).toBe(collapsibleCards.length);

    // Replacing a collapsible card subtree with a fresh node preserves exact smoothHeightKey!
    const replacementProg = el('section', { class: 'o2-prog' });
    const replacementHv = el('aside', { class: 'hv-card' });
    mockDomRect(replacementProg, { top: 44, left: 20, width: 320, height: 150 });
    mockDomRect(replacementHv, { top: 212, left: 20, width: 320, height: 180 });
    o2Prog.replaceWith(replacementProg);
    hvCard.replaceWith(replacementHv);

    const afterReplace = new Map(
      adapter.collectSoftGlassTargets('sub-panel').map((t) => [t.element, t])
    );
    expect(afterReplace.get(replacementProg)?.smoothHeightKey).toBe(initialKeys.get(o2Prog));
    expect(afterReplace.get(replacementHv)?.smoothHeightKey).toBe(initialKeys.get(hvCard));

    // #jump-latest collected as floating-button
    const jumpDesc = byEl.get(jumpLatest);
    expect(jumpDesc).toBeDefined();
    expect(jumpDesc!.role).toBe('floating-button');
    expect(jumpDesc!.mountMode).toBe('leaf-plate');
    expect(jumpDesc!.disableSmoothHeight).toBe(true);

    // STRICTLY EXCLUDED nodes MUST NOT appear
    const excludedNodes = [
      feedMsg1,
      feedMsg2,
      o2Mrow1,
      o2Mrow2,
      hiddenHvCard,
      hiddenToast,
      nestedO2Card,
      nestedHvCard,
      ownedCard,
      ownedInnerCard,
      outsideFakeGoal,
      outsideFakeProg,
      outsideFakeCard,
      outsideFakeHvCard,
    ];
    for (const bad of excludedNodes) {
      expect(byEl.has(bad), `excluded node "${bad.className || bad.id}" must NOT be collected`).toBe(
        false
      );
    }

    // Adding .hidden to #jump-latest immediately excludes it; moving #jump-latest outside #board excludes it too
    jumpLatest.classList.add('hidden');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);

    jumpLatest.classList.remove('hidden');
    document.body.appendChild(jumpLatest); // outside #board
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
  });

  it('4. collectSwarmHiveStages() parses 6-vertex hex geometry, next-sibling .hv-prog clamping, status/selected/selRingEl, and enforces exact eligibility thresholds (tiny, 20-cell cap, R=35.9 vs R=36.0, malformed paths)', () => {
    const adapter = new HostAdapter(document);

    // Helper to build a Swarm Honeycomb Hive inside #board
    function mountHiveStage(opts: {
      sizeAttr?: string;
      cells: Array<{
        key: string;
        d: string;
        classes?: string;
        progDasharray?: string | null;
        progDetached?: boolean;
      }>;
      includeSelRing?: boolean;
      outsideBoard?: boolean;
      owned?: boolean;
    }): { board: HTMLElement; stageEl: HTMLElement; svgEl: SVGElement; selRingEl: SVGElement | null } {
      const board = el('div', { id: 'board' });
      const hiveRoot = el('div', {
        id: 'hive',
        class: 'hv',
        ...(opts.sizeAttr !== undefined ? { 'data-size': opts.sizeAttr } : {}),
        ...(opts.owned ? { 'data-apogee-owned': '1' } : {}),
      });
      const viewEl = el('div', { class: 'hv-view' });
      const stageEl = el('div', { class: 'hv-stage' });
      mockDomRect(stageEl, { top: 40, left: 40, width: 640, height: 480 });
      const svg = svgEl('svg', { class: 'hv-svg', viewBox: '0 0 640 480' });
      mockDomRect(svg, { top: 40, left: 40, width: 640, height: 480 });

      for (const c of opts.cells) {
        const cellPath = svgEl('path', {
          class: `hv-cell${c.classes ? ` ${c.classes}` : ''}`,
          'data-c': c.key,
          d: c.d,
        });
        svg.appendChild(cellPath);
        if (c.progDasharray !== undefined && c.progDasharray !== null) {
          if (c.progDetached) {
            // Insert an intervening element so .hv-prog is NOT nextElementSibling
            svg.appendChild(svgEl('g', { class: 'hv-spacer' }));
          }
          svg.appendChild(
            svgEl('path', {
              class: 'hv-prog',
              'stroke-dasharray': c.progDasharray,
            })
          );
        }
      }

      let selRingEl: SVGElement | null = null;
      if (opts.includeSelRing) {
        selRingEl = svgEl('path', { class: 'hv-selring' });
        svg.appendChild(selRingEl);
      }

      const beesEl = el('div', { class: 'hv-bees' });
      stageEl.append(svg, beesEl);
      viewEl.appendChild(stageEl);
      hiveRoot.appendChild(viewEl);

      if (opts.outsideBoard) {
        document.body.appendChild(hiveRoot);
      } else {
        board.appendChild(hiveRoot);
        document.body.appendChild(board);
      }
      return { board, stageEl, svgEl: svg, selRingEl };
    }

    // 4a. Valid eligible stage with all 5 statuses, selected flag, selRingEl, progress clamping, and malformed cells skipped
    const built = mountHiveStage({
      sizeAttr: 'full',
      includeSelRing: true,
      cells: [
        { key: 'c-default', d: makeFlatTopHexPathD(100, 100, 40), progDasharray: '0.42 1' },
        { key: 'c-full', d: makeFlatTopHexPathD(200, 100, 44), classes: 'full sel', progDasharray: '2.5 1' },
        { key: 'c-busy', d: makeFlatTopHexPathD(300, 100, 36.0), classes: 'busy', progDasharray: '-0.35 1' },
        { key: 'c-warn', d: makeFlatTopHexPathD(400, 100, 50), classes: 'warn', progDasharray: 'NaN 1' },
        { key: 'c-bad', d: makeFlatTopHexPathD(500, 100, 42), classes: 'bad', progDasharray: '0.8 1', progDetached: true },
        // Malformed cells that MUST be rejected safely without poisoning geometry or eligibility:
        { key: 'malformed-3pts', d: 'M 0 0 L 100 0 L 50 80 Z' },
        { key: 'malformed-nan', d: 'M NaN 10 L 20 20 L 30 30 L 40 40 L 50 50 L 60 60 Z' },
        { key: 'malformed-empty', d: '' },
        { key: 'malformed-tiny', d: makeFlatTopHexPathD(20, 20, 2) },
      ],
    });

    const stages: SwarmHiveStageDescriptor[] = adapter.collectSwarmHiveStages();
    expect(stages).toHaveLength(1);
    const stage = stages[0];
    expect(stage.stageEl).toBe(built.stageEl);
    expect(stage.svgEl).toBe(built.svgEl);
    expect(stage.selRingEl).toBe(built.selRingEl);
    expect(stage.sizeMode).toBe('full');
    expect(stage.eligible).toBe(true); // minRadius === 36.0, 5 valid cells <= 19, sizeMode !== 'tiny'
    expect(stage.cells).toHaveLength(5);

    const byKey = new Map(stage.cells.map((c) => [c.cellKey, c]));

    // Verify exact parsed hex geometry & progress
    const cDef = byKey.get('c-default')!;
    expect(cDef.cx).toBeCloseTo(100, 2);
    expect(cDef.cy).toBeCloseTo(100, 2);
    expect(cDef.circumradius).toBeCloseTo(40, 2);
    expect(cDef.width).toBeCloseTo(80, 2);
    expect(cDef.height).toBeCloseTo(40 * SQRT3, 2);
    expect(cDef.progress).toBeCloseTo(0.42, 6);
    expect(cDef.status).toBe('default');
    expect(cDef.selected).toBe(false);
    expect(cDef.progEl).not.toBeNull();

    const cFull = byKey.get('c-full')!;
    expect(cFull.status).toBe('full');
    expect(cFull.selected).toBe(true);
    expect(cFull.progress).toBe(1); // 2.5 clamped to 1

    const cBusy = byKey.get('c-busy')!;
    expect(cBusy.status).toBe('busy');
    expect(cBusy.circumradius).toBeCloseTo(36.0, 2);
    expect(cBusy.progress).toBe(0); // -0.35 clamped to 0

    const cWarn = byKey.get('c-warn')!;
    expect(cWarn.status).toBe('warn');
    expect(cWarn.progress).toBe(0); // NaN sanitized to 0

    const cBad = byKey.get('c-bad')!;
    expect(cBad.status).toBe('bad');
    expect(cBad.progEl).toBeNull(); // non-adjacent .hv-prog MUST NOT attach
    expect(cBad.progress).toBe(0);

    // 4b. Radius threshold: R = 35.9 -> ineligible; R = 36.0 -> eligible
    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'mid',
      cells: [
        { key: 'r-ok', d: makeFlatTopHexPathD(100, 100, 48) },
        { key: 'r-below', d: makeFlatTopHexPathD(220, 100, 35.9) },
      ],
    });
    const belowRes = adapter.collectSwarmHiveStages();
    expect(belowRes).toHaveLength(1);
    expect(belowRes[0].sizeMode).toBe('mid');
    expect(belowRes[0].eligible).toBe(false);

    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'mid',
      cells: [{ key: 'r-exact', d: makeFlatTopHexPathD(100, 100, 36.0) }],
    });
    expect(adapter.collectSwarmHiveStages()[0].eligible).toBe(true);

    // 4c. 19 cells -> eligible; 20 cells cap overflow -> ineligible
    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'full',
      cells: Array.from({ length: 19 }, (_, i) => ({
        key: `cell-${i}`,
        d: makeFlatTopHexPathD(60 + (i % 5) * 90, 60 + Math.floor(i / 5) * 80, 40),
      })),
    });
    const cap19 = adapter.collectSwarmHiveStages();
    expect(cap19[0].cells).toHaveLength(19);
    expect(cap19[0].eligible).toBe(true);

    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'full',
      cells: Array.from({ length: 20 }, (_, i) => ({
        key: `cell-${i}`,
        d: makeFlatTopHexPathD(60 + (i % 5) * 90, 60 + Math.floor(i / 5) * 80, 40),
      })),
    });
    const cap20 = adapter.collectSwarmHiveStages();
    expect(cap20[0].cells).toHaveLength(20);
    expect(cap20[0].eligible).toBe(false);

    // 4d. data-size="tiny" -> ALWAYS ineligible even with large radius & few cells
    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'tiny',
      cells: [{ key: 'big-in-tiny', d: makeFlatTopHexPathD(100, 100, 60) }],
    });
    const tinyRes = adapter.collectSwarmHiveStages();
    expect(tinyRes[0].sizeMode).toBe('tiny');
    expect(tinyRes[0].eligible).toBe(false);

    // 4e. 0 valid cells -> eligible MUST be false (or stage excluded)
    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'full',
      cells: [{ key: 'only-bad', d: 'M 0 0 L 10 10 Z' }],
    });
    const zeroCellsRes = adapter.collectSwarmHiveStages();
    if (zeroCellsRes.length > 0) {
      expect(zeroCellsRes[0].cells).toHaveLength(0);
      expect(zeroCellsRes[0].eligible).toBe(false);
    }

    // 4f. Owned & outside-#board stages MUST be excluded
    document.body.replaceChildren();
    mountHiveStage({
      sizeAttr: 'full',
      owned: true,
      cells: [{ key: 'owned-cell', d: makeFlatTopHexPathD(100, 100, 48) }],
    });
    mountHiveStage({
      sizeAttr: 'full',
      outsideBoard: true,
      cells: [{ key: 'orphan-cell', d: makeFlatTopHexPathD(100, 100, 48) }],
    });
    expect(adapter.collectSwarmHiveStages()).toEqual([]);
  });

  it('5. collectSubPanelIframes() accepts ONLY visible non-owned local-scheme iframes (plugin://, vscode-webview://, webview://) with resolved targetOrigin & rect, and rejects external/http/javascript/about/hidden/collapsed/owned iframes', () => {
    const adapter = new HostAdapter(document);

    function makeIframe(
      src: string | null,
      rect: { top: number; left: number; width: number; height: number },
      extra?: { attrs?: Record<string, string>; style?: Partial<CSSStyleDeclaration>; parentOwned?: boolean }
    ): HTMLIFrameElement {
      const iframe = document.createElement('iframe');
      if (src !== null) {
        iframe.setAttribute('src', src);
      }
      if (extra?.attrs) {
        for (const [k, v] of Object.entries(extra.attrs)) {
          iframe.setAttribute(k, v);
        }
      }
      if (extra?.style) {
        Object.assign(iframe.style, extra.style);
      }
      mockDomRect(iframe, rect);
      if (extra?.parentOwned) {
        const shell = el('div', { 'data-apogee-owned': '1' });
        shell.appendChild(iframe);
        document.body.appendChild(shell);
      } else {
        document.body.appendChild(iframe);
      }
      return iframe;
    }

    // Allowed visible local-scheme iframes
    const pluginFrame = makeIframe('plugin://swarm-ui/index.html?v=2', {
      top: 46,
      left: 800,
      width: 640,
      height: 854,
    });
    const vscodeWebviewFrame = makeIframe('vscode-webview://1a2b3c.vscode-cdn.net/panel.html', {
      top: 46,
      left: 200,
      width: 580,
      height: 800,
    });
    const webviewFrame = makeIframe('webview://local-artifact/view', {
      top: 100,
      left: 300,
      width: 400,
      height: 500,
    });

    // Strictly REJECTED schemes (security boundary!)
    const httpsFrame = makeIframe('https://evil.example.com/steal', { top: 0, left: 0, width: 600, height: 600 });
    const httpFrame = makeIframe('http://example.com/app', { top: 0, left: 0, width: 600, height: 600 });
    const localhostFrame = makeIframe('http://localhost:3000/dev', { top: 0, left: 0, width: 600, height: 600 });
    const loopbackFrame = makeIframe('http://127.0.0.1:8080/', { top: 0, left: 0, width: 600, height: 600 });
    const jsFrame = makeIframe('javascript:alert(1)', { top: 0, left: 0, width: 600, height: 600 });
    const aboutBlankFrame = makeIframe('about:blank', { top: 0, left: 0, width: 600, height: 600 });
    const dataFrame = makeIframe('data:text/html,<h1>spoof</h1>', { top: 0, left: 0, width: 600, height: 600 });
    const noSrcFrame = makeIframe(null, { top: 0, left: 0, width: 600, height: 600 });

    // Strictly REJECTED hidden, collapsed, and owned local-scheme iframes
    const displayNoneFrame = makeIframe(
      'plugin://swarm-ui/hidden.html',
      { top: 0, left: 0, width: 600, height: 600 },
      { style: { display: 'none' } }
    );
    const visHiddenFrame = makeIframe(
      'plugin://swarm-ui/vis-hidden.html',
      { top: 0, left: 0, width: 600, height: 600 },
      { style: { visibility: 'hidden' } }
    );
    const hiddenAttrFrame = makeIframe(
      'plugin://swarm-ui/attr-hidden.html',
      { top: 0, left: 0, width: 600, height: 600 },
      { attrs: { hidden: '' } }
    );
    const opacityZeroFrame = makeIframe(
      'plugin://swarm-ui/opacity-zero.html',
      { top: 0, left: 0, width: 600, height: 600 },
      { style: { opacity: '0' } }
    );
    const collapsedZeroFrame = makeIframe('plugin://swarm-ui/zero.html', {
      top: 0,
      left: 0,
      width: 0,
      height: 0,
    });
    const collapsedTinyFrame = makeIframe('plugin://swarm-ui/tiny.html', {
      top: 0,
      left: 0,
      width: 6,
      height: 6,
    });
    const ownedDirectFrame = makeIframe(
      'plugin://swarm-ui/owned.html',
      { top: 0, left: 0, width: 600, height: 600 },
      { attrs: { 'data-apogee-owned': '1' } }
    );
    const ownedAncestorFrame = makeIframe(
      'webview://local/owned-child',
      { top: 0, left: 0, width: 600, height: 600 },
      { parentOwned: true }
    );

    const targets: SubPanelIframeTarget[] = adapter.collectSubPanelIframes();
    expect(targets.map((t) => t.iframe)).toEqual([
      pluginFrame,
      vscodeWebviewFrame,
      webviewFrame,
    ]);

    const byIframe = new Map(targets.map((t) => [t.iframe, t]));

    const p = byIframe.get(pluginFrame)!;
    expect(p.rect).toEqual({ top: 46, left: 800, width: 640, height: 854 });
    expect(['plugin://swarm-ui', '*']).toContain(p.targetOrigin);
    expect(p.targetOrigin).not.toBe('null');

    const v = byIframe.get(vscodeWebviewFrame)!;
    expect(v.rect).toEqual({ top: 46, left: 200, width: 580, height: 800 });
    expect(['vscode-webview://1a2b3c.vscode-cdn.net', '*']).toContain(v.targetOrigin);
    expect(v.targetOrigin).not.toBe('null');

    const w = byIframe.get(webviewFrame)!;
    expect(w.rect).toEqual({ top: 100, left: 300, width: 400, height: 500 });
    expect(['webview://local-artifact', '*']).toContain(w.targetOrigin);
    expect(w.targetOrigin).not.toBe('null');

    // Explicitly verify NONE of the rejected iframes appear
    for (const rejected of [
      httpsFrame,
      httpFrame,
      localhostFrame,
      loopbackFrame,
      jsFrame,
      aboutBlankFrame,
      dataFrame,
      noSrcFrame,
      displayNoneFrame,
      visHiddenFrame,
      hiddenAttrFrame,
      opacityZeroFrame,
      collapsedZeroFrame,
      collapsedTinyFrame,
      ownedDirectFrame,
      ownedAncestorFrame,
    ]) {
      expect(byIframe.has(rejected), `rejected iframe src=${rejected.getAttribute('src')}`).toBe(
        false
      );
    }
  });

  it('6. active Swarm tab pane (section.tab-body.active) with computed opacity:0 still exposes Hive stages and bounded cards, while inactive section.tab-body and self-hidden/opacity:0 cards are strictly rejected', () => {
    const adapter = new HostAdapter(document);

    // Stylesheet mirroring Swarm native tab visibility + Frame-0 fade-in opacity: 0
    const styleEl = document.createElement('style');
    styleEl.textContent = `
      .tab-body { display: none; }
      .tab-body.active { display: block; opacity: 0; }
      .css-op0-card { opacity: 0; }
    `;
    document.head.appendChild(styleEl);

    function buildHiveInside(container: HTMLElement, keyPrefix: string, radius = 48): HTMLElement {
      const hv = el('div', { class: 'hv', 'data-size': 'full' });
      const view = el('div', { class: 'hv-view' });
      const stage = el('div', { class: 'hv-stage' });
      mockDomRect(stage, { top: 40, left: 40, width: 640, height: 420 });
      const svg = svgEl('svg', { class: 'hv-svg', viewBox: '0 0 640 420' });
      mockDomRect(svg, { top: 40, left: 40, width: 640, height: 420 });

      for (let i = 0; i < 3; i += 1) {
        const d = makeFlatTopHexPathD(120 + i * 120, 140, radius);
        svg.appendChild(
          svgEl('path', {
            class: i === 0 ? 'hv-cell busy sel' : 'hv-cell full',
            'data-c': `${keyPrefix}-${i}`,
            d,
          })
        );
        svg.appendChild(
          svgEl('path', {
            class: 'hv-prog',
            'stroke-dasharray': i === 0 ? '0.5 1' : '1 1',
          })
        );
      }
      svg.appendChild(svgEl('path', { class: 'hv-selring' }));
      stage.append(svg, el('div', { class: 'hv-bees' }));
      view.appendChild(stage);
      hv.appendChild(view);
      container.appendChild(hv);
      return stage;
    }

    // 6a. Active Swarm tab panes (section.tab-body.active) with stylesheet-driven computed opacity: 0
    const board = el('div', { id: 'board' });
    const main = el('main', { class: 'main' });

    const activeOverview = el('section', { id: 'tab-overview', class: 'tab-body active' });
    const nestedWrap = el('div', { class: 'tab-inner' });
    const goalActive = el('section', { class: 'o2-goal' });
    const progActive = el('section', { class: 'o2-prog' });
    const runActive = el('section', { class: 'o2-run' });
    mockDomRect(goalActive, { top: 60, left: 20, width: 480, height: 80 });
    mockDomRect(progActive, { top: 152, left: 20, width: 480, height: 64 });
    mockDomRect(runActive, { top: 228, left: 20, width: 480, height: 72 });
    nestedWrap.appendChild(runActive);
    activeOverview.append(goalActive, progActive, nestedWrap);

    const activeFeed = el('section', { id: 'tab-feed', class: 'tab-body active' });
    const jumpActive = el('button', { id: 'jump-latest' }, '↓ Latest');
    mockDomRect(jumpActive, { top: 640, left: 200, width: 100, height: 28 });
    activeFeed.appendChild(jumpActive);

    const activeGraph = el('section', { id: 'tab-graph', class: 'tab-body active' });
    const activeHiveStage = buildHiveInside(activeGraph, 'active-css');
    const activeHvCard = el('aside', { class: 'hv-card' });
    mockDomRect(activeHvCard, { top: 470, left: 40, width: 420, height: 110 });
    activeGraph.appendChild(activeHvCard);

    // Self-hidden / self-opacity:0 .hv-stage inside section.tab-body.active MUST STILL be rejected!
    const selfOp0HiveStage = buildHiveInside(activeGraph, 'self-op0-hive');
    selfOp0HiveStage.style.opacity = '0';
    const selfHiddenHiveStage = buildHiveInside(activeGraph, 'self-hidden-hive');
    selfHiddenHiveStage.setAttribute('hidden', '');

    // 6b. Adversarial self-hidden / opacity:0 cards INSIDE section.tab-body.active -> MUST STILL be rejected!
    const selfOp0ToastInTab = el('div', { class: 'toast' });
    selfOp0ToastInTab.style.opacity = '0';
    mockDomRect(selfOp0ToastInTab, { top: 320, left: 20, width: 260, height: 40 });

    const selfOp0CardInTab = el('section', { class: 'o2-card' });
    selfOp0CardInTab.style.opacity = '0';
    mockDomRect(selfOp0CardInTab, { top: 370, left: 20, width: 480, height: 64 });

    const selfCssOp0CardInTab = el('section', { class: 'o2-lead css-op0-card' });
    mockDomRect(selfCssOp0CardInTab, { top: 440, left: 20, width: 480, height: 64 });

    const selfHiddenCardInTab = el('aside', { class: 'hv-card', hidden: '' });
    mockDomRect(selfHiddenCardInTab, { top: 510, left: 20, width: 480, height: 64 });

    const selfHiddenGoalInTab = el('section', { class: 'o2-goal', hidden: '' });
    mockDomRect(selfHiddenGoalInTab, { top: 580, left: 20, width: 480, height: 64 });

    const selfDisplayNoneCard = el('section', { class: 'o2-stall' });
    selfDisplayNoneCard.style.display = 'none';
    mockDomRect(selfDisplayNoneCard, { top: 650, left: 20, width: 480, height: 64 });

    const selfVisHiddenCard = el('section', { class: 'o2-reel' });
    selfVisHiddenCard.style.visibility = 'hidden';
    mockDomRect(selfVisHiddenCard, { top: 720, left: 20, width: 480, height: 64 });

    activeOverview.append(
      selfOp0ToastInTab,
      selfOp0CardInTab,
      selfCssOp0CardInTab,
      selfHiddenCardInTab,
      selfHiddenGoalInTab,
      selfDisplayNoneCard,
      selfVisHiddenCard
    );

    // 6c. Adversarial INACTIVE tab panes (section.tab-body WITHOUT .active) & non-tab opacity:0 ancestors
    // (1) Inactive tab with display: none (via stylesheet)
    const inactiveDisplayNone = el('section', { id: 'tab-inactive-none', class: 'tab-body' });
    const inactiveNoneHive = buildHiveInside(inactiveDisplayNone, 'inactive-none');
    const inactiveNoneGoal = el('section', { class: 'o2-goal' });
    mockDomRect(inactiveNoneGoal, { top: 60, left: 20, width: 480, height: 80 });
    inactiveDisplayNone.appendChild(inactiveNoneGoal);

    // (2) Inactive tab WITHOUT .active forced to display: block + opacity: 0 (exact spoof of active Frame 0!)
    const inactiveOpacityZero = el('section', { id: 'tab-inactive-op0', class: 'tab-body' });
    inactiveOpacityZero.style.display = 'block';
    inactiveOpacityZero.style.opacity = '0';
    const inactiveOp0Hive = buildHiveInside(inactiveOpacityZero, 'inactive-op0');
    const inactiveOp0Goal = el('section', { class: 'o2-goal' });
    const inactiveOp0HvCard = el('aside', { class: 'hv-card' });
    mockDomRect(inactiveOp0Goal, { top: 60, left: 20, width: 480, height: 80 });
    mockDomRect(inactiveOp0HvCard, { top: 150, left: 20, width: 420, height: 90 });
    inactiveOpacityZero.append(inactiveOp0Goal, inactiveOp0HvCard);

    // (3) Active tab that IS hidden by [hidden] attribute, display:none, or visibility:hidden -> MUST be rejected!
    const activeButHiddenAttr = el('section', { class: 'tab-body active', hidden: '' });
    const activeHiddenAttrHive = buildHiveInside(activeButHiddenAttr, 'active-hidden-attr');
    const activeHiddenAttrGoal = el('section', { class: 'o2-goal' });
    mockDomRect(activeHiddenAttrGoal, { top: 60, left: 20, width: 480, height: 80 });
    activeButHiddenAttr.appendChild(activeHiddenAttrGoal);

    const activeButDisplayNone = el('section', { class: 'tab-body active' });
    activeButDisplayNone.style.display = 'none';
    const activeDisplayNoneHive = buildHiveInside(activeButDisplayNone, 'active-disp-none');
    const activeDisplayNoneGoal = el('section', { class: 'o2-goal' });
    mockDomRect(activeDisplayNoneGoal, { top: 60, left: 20, width: 480, height: 80 });
    activeButDisplayNone.appendChild(activeDisplayNoneGoal);

    const activeButVisHidden = el('section', { class: 'tab-body active' });
    activeButVisHidden.style.visibility = 'hidden';
    const activeVisHiddenHive = buildHiveInside(activeButVisHidden, 'active-vis-hidden');
    const activeVisHiddenGoal = el('section', { class: 'o2-goal' });
    mockDomRect(activeVisHiddenGoal, { top: 60, left: 20, width: 480, height: 80 });
    activeButVisHidden.appendChild(activeVisHiddenGoal);

    // (4) Non-tab opacity:0 wrapper inside #board (NOT section.tab-body.active) -> MUST be rejected!
    const genericOp0Wrap = el('div', { class: 'panel-fade-out' });
    genericOp0Wrap.style.display = 'block';
    genericOp0Wrap.style.opacity = '0';
    const genericOp0Hive = buildHiveInside(genericOp0Wrap, 'generic-op0');
    const genericOp0Goal = el('section', { class: 'o2-goal' });
    mockDomRect(genericOp0Goal, { top: 60, left: 20, width: 480, height: 80 });
    genericOp0Wrap.appendChild(genericOp0Goal);

    // Top-level opacity:0 .toast outside #board -> MUST STILL be rejected!
    const outerOp0Toast = el('div', { class: 'toast' });
    outerOp0Toast.style.opacity = '0';
    mockDomRect(outerOp0Toast, { top: 20, left: 20, width: 220, height: 40 });

    main.append(
      activeOverview,
      activeFeed,
      activeGraph,
      inactiveDisplayNone,
      inactiveOpacityZero,
      activeButHiddenAttr,
      activeButDisplayNone,
      activeButVisHidden,
      genericOp0Wrap
    );
    board.appendChild(main);
    document.body.append(board, outerOp0Toast);

    // Sanity check computed styles in happy-dom
    expect(window.getComputedStyle(activeOverview).display).toBe('block');
    expect(window.getComputedStyle(activeOverview).opacity).toBe('0');
    expect(window.getComputedStyle(activeFeed).display).toBe('block');
    expect(window.getComputedStyle(activeFeed).opacity).toBe('0');
    expect(window.getComputedStyle(activeGraph).display).toBe('block');
    expect(window.getComputedStyle(activeGraph).opacity).toBe('0');
    expect(window.getComputedStyle(inactiveDisplayNone).display).toBe('none');
    expect(window.getComputedStyle(inactiveOpacityZero).display).toBe('block');
    expect(window.getComputedStyle(inactiveOpacityZero).opacity).toBe('0');

    // Verify collectSwarmHiveStages(): discovers ONLY activeHiveStage (inside section.tab-body.active at opacity:0)
    const stages = adapter.collectSwarmHiveStages();
    expect(stages.map((s) => s.stageEl)).toEqual([activeHiveStage]);
    expect(stages[0].eligible).toBe(true);
    expect(stages[0].cells).toHaveLength(3);
    for (const rejectedStage of [
      selfOp0HiveStage,
      selfHiddenHiveStage,
      inactiveNoneHive,
      inactiveOp0Hive,
      activeHiddenAttrHive,
      activeDisplayNoneHive,
      activeVisHiddenHive,
      genericOp0Hive,
    ]) {
      expect(stages.some((s) => s.stageEl === rejectedStage)).toBe(false);
    }

    // Verify collectSoftGlassTargets('sub-panel'): discovers ONLY visible cards inside section.tab-body.active
    const targets = adapter.collectSoftGlassTargets('sub-panel');
    const targetEls = new Set(targets.map((t) => t.element));

    for (const expectedEl of [goalActive, progActive, runActive, activeHvCard, jumpActive]) {
      expect(
        targetEls.has(expectedEl),
        `expected active-tab opacity:0 target ${expectedEl.className || expectedEl.id} to be collected`
      ).toBe(true);
    }

    const rejectedCards = [
      selfOp0ToastInTab,
      selfOp0CardInTab,
      selfCssOp0CardInTab,
      selfHiddenCardInTab,
      selfHiddenGoalInTab,
      selfDisplayNoneCard,
      selfVisHiddenCard,
      inactiveNoneGoal,
      inactiveOp0Goal,
      inactiveOp0HvCard,
      activeHiddenAttrGoal,
      activeDisplayNoneGoal,
      activeVisHiddenGoal,
      genericOp0Goal,
      outerOp0Toast,
    ];
    for (const rejected of rejectedCards) {
      expect(
        targetEls.has(rejected),
        `rejected card ${rejected.className || rejected.id} must NOT be collected`
      ).toBe(false);
    }

    // Also verify with inline style opacity:0 on section.tab-body.active (no stylesheet rule)
    // AND when section.tab-body.active has opacity:1 (self-hidden/opacity:0 cards still rejected)
    styleEl.remove();
    activeOverview.style.display = 'block';
    activeOverview.style.opacity = '0';
    activeGraph.style.display = 'block';
    activeGraph.style.opacity = '0';
    inactiveDisplayNone.style.display = 'none';

    expect(adapter.collectSwarmHiveStages().map((s) => s.stageEl)).toEqual([activeHiveStage]);
    const inlineTargets = new Set(adapter.collectSoftGlassTargets('sub-panel').map((t) => t.element));
    expect(inlineTargets.has(goalActive)).toBe(true);
    expect(inlineTargets.has(activeHvCard)).toBe(true);
    expect(inlineTargets.has(selfOp0ToastInTab)).toBe(false);
    expect(inlineTargets.has(selfHiddenCardInTab)).toBe(false);
    expect(inlineTargets.has(inactiveOp0Goal)).toBe(false);

    // Settled opacity:1 on active tab: self opacity:0 & hidden cards STILL rejected!
    activeOverview.style.opacity = '1';
    const settledTargets = new Set(adapter.collectSoftGlassTargets('sub-panel').map((t) => t.element));
    expect(settledTargets.has(goalActive)).toBe(true);
    expect(settledTargets.has(selfOp0ToastInTab)).toBe(false);
    expect(settledTargets.has(selfOp0CardInTab)).toBe(false);
    expect(settledTargets.has(selfHiddenCardInTab)).toBe(false);
    expect(settledTargets.has(selfHiddenGoalInTab)).toBe(false);
  });

  it('7. #jump-latest:not(.hidden) inside #board > main > section#tab-feed.tab-body.active is collected even when BOTH #jump-latest itself (Frame-0 rise) AND #tab-feed have computed opacity: 0, while .hidden, [hidden], display:none, visibility:hidden, inactive tab panes, owned, outside-#board, and self-opacity:0 non-jump cards remain excluded', () => {
    const adapter = new HostAdapter(document);

    // Stylesheet matching Swarm tab visibility + Frame-0 tab opacity:0 + Frame-0 rise animation opacity:0 on #jump-latest
    const styleEl = document.createElement('style');
    styleEl.textContent = `
      .tab-body { display: none; }
      .tab-body.active { display: block; opacity: 0; }
      #jump-latest { opacity: 0; transform: translateY(8px); }
      #jump-latest.hidden { display: none; }
    `;
    document.head.appendChild(styleEl);

    const board = el('div', { id: 'board' });
    const main = el('main', { class: 'main' });
    const tabFeed = el('section', { id: 'tab-feed', class: 'tab-body active' });
    const jumpLatest = el('button', { id: 'jump-latest' }, '↓ Latest');
    mockDomRect(jumpLatest, { top: 640, left: 200, width: 112, height: 28 });

    // Regression guard: non-jump self-opacity:0 cards inside #tab-feed.tab-body.active MUST STILL be excluded
    const selfOp0Card = el('section', { class: 'o2-card' });
    selfOp0Card.style.opacity = '0';
    mockDomRect(selfOp0Card, { top: 100, left: 20, width: 420, height: 64 });
    const selfOp0Toast = el('div', { class: 'toast' });
    selfOp0Toast.style.opacity = '0';
    mockDomRect(selfOp0Toast, { top: 180, left: 20, width: 240, height: 40 });

    tabFeed.append(selfOp0Card, selfOp0Toast, jumpLatest);
    main.appendChild(tabFeed);
    board.appendChild(main);
    document.body.appendChild(board);

    // Sanity check computed styles: BOTH #tab-feed AND #jump-latest have computed opacity: 0
    expect(window.getComputedStyle(tabFeed).display).toBe('block');
    expect(window.getComputedStyle(tabFeed).opacity).toBe('0');
    expect(window.getComputedStyle(jumpLatest).display).not.toBe('none');
    expect(window.getComputedStyle(jumpLatest).opacity).toBe('0');

    // 7a. Stylesheet opacity:0 on BOTH #tab-feed and #jump-latest -> #jump-latest MUST be collected!
    let targets = adapter.collectSoftGlassTargets('sub-panel');
    let jumpDesc = targets.find((t) => t.element === jumpLatest);
    expect(jumpDesc).toBeDefined();
    expect(jumpDesc!.role).toBe('floating-button');
    expect(jumpDesc!.mountMode).toBe('leaf-plate');
    expect(jumpDesc!.disableSmoothHeight).toBe(true);
    expect(targets.some((t) => t.element === selfOp0Card)).toBe(false);
    expect(targets.some((t) => t.element === selfOp0Toast)).toBe(false);

    // 7b. Inline opacity:0 on BOTH #tab-feed and #jump-latest (no stylesheet opacity rules) -> STILL collected!
    styleEl.textContent = `
      .tab-body { display: none; }
      .tab-body.active { display: block; }
      #jump-latest.hidden { display: none; }
    `;
    tabFeed.style.opacity = '0';
    jumpLatest.style.opacity = '0';
    expect(window.getComputedStyle(tabFeed).opacity).toBe('0');
    expect(window.getComputedStyle(jumpLatest).opacity).toBe('0');

    targets = adapter.collectSoftGlassTargets('sub-panel');
    jumpDesc = targets.find((t) => t.element === jumpLatest);
    expect(jumpDesc).toBeDefined();
    expect(jumpDesc!.role).toBe('floating-button');
    expect(jumpDesc!.mountMode).toBe('leaf-plate');

    // 7c. Settled #tab-feed (opacity: 1) while #jump-latest itself is at Frame-0 inline opacity: 0 -> STILL collected!
    tabFeed.style.opacity = '1';
    jumpLatest.style.opacity = '0';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(true);

    // 7d. #jump-latest.hidden MUST be excluded (both via display:none stylesheet AND even if display:block is forced)
    jumpLatest.classList.add('hidden');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);

    jumpLatest.style.display = 'block';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    jumpLatest.style.display = '';
    jumpLatest.classList.remove('hidden');

    // 7e. #jump-latest[hidden] MUST be excluded
    jumpLatest.setAttribute('hidden', '');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    jumpLatest.removeAttribute('hidden');

    // 7f. #jump-latest with display:none or visibility:hidden MUST be excluded
    jumpLatest.style.display = 'none';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    jumpLatest.style.display = '';

    jumpLatest.style.visibility = 'hidden';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    jumpLatest.style.visibility = '';

    // 7g. #jump-latest inside INACTIVE section#tab-feed.tab-body (display: none) MUST be excluded
    tabFeed.classList.remove('active');
    expect(window.getComputedStyle(tabFeed).display).toBe('none');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);

    // 7h. Adversarial spoof: inactive section#tab-feed.tab-body forced to display:block + opacity:0 (no .active) -> MUST be excluded!
    tabFeed.style.display = 'block';
    tabFeed.style.opacity = '0';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    tabFeed.style.display = '';
    tabFeed.style.opacity = '';
    tabFeed.classList.add('active');

    // 7i. Active #tab-feed with [hidden], display:none, or visibility:hidden -> MUST exclude #jump-latest
    tabFeed.setAttribute('hidden', '');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    tabFeed.removeAttribute('hidden');

    tabFeed.style.display = 'none';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    tabFeed.style.display = '';

    tabFeed.style.visibility = 'hidden';
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    tabFeed.style.visibility = '';

    // 7j. Owned or outside-#board #jump-latest MUST be excluded
    jumpLatest.setAttribute('data-apogee-owned', '1');
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
    jumpLatest.removeAttribute('data-apogee-owned');

    document.body.appendChild(jumpLatest);
    expect(
      adapter.collectSoftGlassTargets('sub-panel').some((t) => t.element === jumpLatest)
    ).toBe(false);
  });

  it('8. collectSwarmStickyClipTargets().tabPanes includes all non-owned .tab-body panes inside #board (#tab-feed, #tab-overview, #tab-graph, etc.) and strictly excludes .tab-body outside #board or inside [data-apogee-owned="1"]', () => {
    const adapter = new HostAdapter(document);

    // Without #board: even with orphan .tab-body elements in document.body, tabPanes MUST be []
    const orphanTop = el('section', { id: 'tab-orphan-top', class: 'tab-body active' });
    const orphanContainer = el('div', { class: 'other-panel' });
    const orphanNested = el('section', { id: 'tab-orphan-nested', class: 'tab-body' });
    orphanContainer.appendChild(orphanNested);
    document.body.append(orphanTop, orphanContainer);

    expect(adapter.collectSwarmStickyClipTargets().tabPanes).toEqual([]);

    // Mount #board with all real Swarm .tab-body panes + owned decoys + non-tab elements
    const board = el('div', { id: 'board' });
    const header = el('header', { class: 'header' });
    const main = el('main', { class: 'main' });

    const tabOverview = el('section', { id: 'tab-overview', class: 'tab-body active' });
    const tabFeed = el('section', { id: 'tab-feed', class: 'tab-body' });
    const feedList = el('div', { id: 'feed', class: 'feed' });
    const jumpBtn = el('button', { id: 'jump-latest' }, '↓ Latest');
    tabFeed.append(feedList, jumpBtn);

    const tabGraph = el('section', { id: 'tab-graph', class: 'tab-body' });
    const tabMembers = el('section', { id: 'tab-members', class: 'tab-body' });
    const tabRaw = el('section', { id: 'tab-raw', class: 'tab-body' });

    // Owned .tab-body decoys inside #board (direct & nested under owned ancestor) MUST be excluded
    const ownedDirectTab = el('section', {
      id: 'tab-owned-direct',
      class: 'tab-body active',
      'data-apogee-owned': '1',
    });
    const ownedWrapper = el('div', { 'data-apogee-owned': '1' });
    const ownedNestedTab = el('section', { id: 'tab-owned-nested', class: 'tab-body' });
    ownedWrapper.appendChild(ownedNestedTab);

    main.append(
      tabOverview,
      tabFeed,
      tabGraph,
      tabMembers,
      tabRaw,
      ownedDirectTab,
      ownedWrapper
    );
    board.append(header, main);
    document.body.appendChild(board);

    const result = adapter.collectSwarmStickyClipTargets();
    const tabPanes = result.tabPanes ?? [];

    // Includes ALL non-owned .tab-body panes inside #board (including #tab-feed, #tab-overview, #tab-graph)
    expect(tabPanes).toEqual([tabOverview, tabFeed, tabGraph, tabMembers, tabRaw]);
    expect(new Set(tabPanes).size).toBe(tabPanes.length);

    // Key architectural contrast: #tab-feed IS in tabPanes (for Backdrop-Root animation neutralization)
    // while remaining excluded from headerClipTargets (its #feed list is in toolbarClipTargets)
    expect(tabPanes).toContain(tabFeed);
    expect(result.headerClipTargets).not.toContain(tabFeed);
    expect(result.headerClipTargets).toContain(tabOverview);
    expect(result.headerClipTargets).toContain(tabGraph);
    expect(result.toolbarClipTargets).toEqual([feedList]);

    // Strictly excludes outside-#board .tab-body, owned .tab-body, and non-.tab-body elements
    for (const excluded of [
      orphanTop,
      orphanNested,
      ownedDirectTab,
      ownedNestedTab,
      feedList,
      jumpBtn,
      header,
      main,
    ]) {
      expect(tabPanes).not.toContain(excluded);
    }

    // If #board itself is marked data-apogee-owned="1", tabPanes MUST be empty
    board.setAttribute('data-apogee-owned', '1');
    const ownedBoardResult = adapter.collectSwarmStickyClipTargets();
    expect(ownedBoardResult.tabPanes).toEqual([]);
    expect(ownedBoardResult.headerClipTargets).toEqual([]);
    expect(ownedBoardResult.toolbarClipTargets).toEqual([]);
  });
});
