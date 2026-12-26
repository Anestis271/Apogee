import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DomEventHub } from '../dom-hub';
import { el, flushMicrotasks } from './_harness';

interface TrackedObserver {
  readonly observeCalls: Array<{ target: Node; options?: MutationObserverInit }>;
  disconnectCount: number;
  takeRecordsCount: number;
}

function instrumentMutationObserver(): {
  readonly instances: TrackedObserver[];
  restore(): void;
} {
  const RealMO = globalThis.MutationObserver;
  const instances: TrackedObserver[] = [];

  class InstrumentedMutationObserver extends RealMO {
    private readonly tracker: TrackedObserver;

    constructor(callback: MutationCallback) {
      super(callback);
      this.tracker = {
        observeCalls: [],
        disconnectCount: 0,
        takeRecordsCount: 0,
      };
      instances.push(this.tracker);
    }

    override observe(target: Node, options?: MutationObserverInit): void {
      this.tracker.observeCalls.push({ target, options: options ? { ...options } : undefined });
      super.observe(target, options);
    }

    override disconnect(): void {
      this.tracker.disconnectCount += 1;
      super.disconnect();
    }

    override takeRecords(): MutationRecord[] {
      this.tracker.takeRecordsCount += 1;
      return super.takeRecords();
    }
  }

  globalThis.MutationObserver =
    InstrumentedMutationObserver as unknown as typeof MutationObserver;

  return {
    instances,
    restore() {
      globalThis.MutationObserver = RealMO;
    },
  };
}

function resetDom(): void {
  document.head.replaceChildren();
  document.body.replaceChildren();
}

describe('DomEventHub.observeMutations() per-subscriber isolation (adversarial black-box)', () => {
  let hub: DomEventHub;
  let restoreMO: (() => void) | null = null;

  beforeEach(() => {
    resetDom();
    hub = new DomEventHub();
  });

  afterEach(() => {
    hub.dispose();
    restoreMO?.();
    restoreMO = null;
    vi.restoreAllMocks();
    resetDom();
  });

  describe('1. Per-subscriber attributeFilter isolation', () => {
    it('isolates attributeFilter subscribers from sibling filtered and unfiltered subscribers on the same node', async () => {
      const root = el('div');
      document.body.appendChild(root);

      const ac = new AbortController();
      const seenA: string[] = [];
      const seenB: string[] = [];
      const seenUnfiltered: string[] = [];

      const cbA = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) seenA.push(`${r.type}:${r.attributeName}`);
      });
      const cbB = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) seenB.push(`${r.type}:${r.attributeName}`);
      });
      const cbUnfiltered = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) seenUnfiltered.push(`${r.type}:${r.attributeName}`);
      });

      hub.observeMutations(root, { attributes: true, attributeFilter: ['data-a'] }, cbA, ac.signal);
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['class', 'style'] },
        cbB,
        ac.signal
      );
      hub.observeMutations(root, { attributes: true }, cbUnfiltered, ac.signal);

      // Same-tick mixed attribute mutations
      root.setAttribute('data-a', '1');
      root.setAttribute('data-b', '2');
      root.classList.add('active');
      root.style.opacity = '0.5';
      await flushMicrotasks();

      expect(seenA).toEqual(['attributes:data-a']);
      expect(seenB).toEqual(['attributes:class', 'attributes:style']);
      expect(seenUnfiltered).toEqual([
        'attributes:data-a',
        'attributes:data-b',
        'attributes:class',
        'attributes:style',
      ]);

      // Non-matching attribute mutation: A and B must NOT be called at all (never called with [])
      cbA.mockClear();
      cbB.mockClear();
      cbUnfiltered.mockClear();
      seenUnfiltered.length = 0;

      root.setAttribute('data-b', '3');
      root.setAttribute('data-other', '4');
      await flushMicrotasks();

      expect(cbA).not.toHaveBeenCalled();
      expect(cbB).not.toHaveBeenCalled();
      expect(cbUnfiltered).toHaveBeenCalledTimes(1);
      expect(seenUnfiltered).toEqual(['attributes:data-b', 'attributes:data-other']);

      ac.abort();
    });

    it('isolates attributeFilter on subtree mutations and handles empty attributeFilter: [] without leaking records', async () => {
      const root = el('div');
      const child = el('span');
      root.appendChild(child);
      document.body.appendChild(root);

      const ac = new AbortController();
      const cbA = vi.fn();
      const cbEmpty = vi.fn();
      const cbBroad = vi.fn();

      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-a'], subtree: true },
        cbA,
        ac.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: [], subtree: true },
        cbEmpty,
        ac.signal
      );
      hub.observeMutations(root, { attributes: true, subtree: true }, cbBroad, ac.signal);

      child.setAttribute('class', 'c1');
      child.setAttribute('style', 'color: red');
      child.setAttribute('data-b', 'nope');
      await flushMicrotasks();

      expect(cbA).not.toHaveBeenCalled();
      expect(cbEmpty).not.toHaveBeenCalled();
      expect(cbBroad).toHaveBeenCalledTimes(1);

      cbA.mockClear();
      cbEmpty.mockClear();
      cbBroad.mockClear();

      child.setAttribute('data-a', 'yes');
      await flushMicrotasks();

      expect(cbA).toHaveBeenCalledTimes(1);
      expect((cbA.mock.calls[0][0] as MutationRecord[]).map((r) => r.attributeName)).toEqual([
        'data-a',
      ]);
      expect(cbEmpty).not.toHaveBeenCalled();
      expect(cbBroad).toHaveBeenCalledTimes(1);

      ac.abort();
    });

    it('rejects cross-product leakage (descendant data-a must match neither {data-a, subtree:false} nor {data-b, subtree:true}) and defensively snapshots caller attributeFilter arrays', async () => {
      const root = el('div');
      const child = el('span');
      root.appendChild(child);
      document.body.appendChild(root);

      const ac = new AbortController();
      const callerFilter = ['data-a'];
      const cbSubA = vi.fn();
      const cbSubB = vi.fn();

      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: callerFilter, subtree: false },
        cbSubA,
        ac.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-b'], subtree: true },
        cbSubB,
        ac.signal
      );

      // Mutate caller's array after registration — must NOT silently widen Sub A's filter
      callerFilter.push('data-b');

      // Cross-product attack: data-a on child matches A's attributeFilter and B's subtree,
      // but matches NEITHER subscriber completely!
      child.setAttribute('data-a', 'cross-product');
      // And data-b on root matches B only (not A even after caller mutated callerFilter)
      root.setAttribute('data-b', 'only-b');
      await flushMicrotasks();

      expect(cbSubA).not.toHaveBeenCalled();
      expect(cbSubB).toHaveBeenCalledTimes(1);
      const recsB = cbSubB.mock.calls[0][0] as MutationRecord[];
      expect(recsB).toHaveLength(1);
      expect(recsB[0].target).toBe(root);
      expect(recsB[0].attributeName).toBe('data-b');

      ac.abort();
    });

    it('honors DOM spec implicit attributes/characterData when attributeFilter, attributeOldValue, or characterDataOldValue is set without explicit boolean flags', async () => {
      const root = el('div');
      const text = document.createTextNode('v0');
      root.appendChild(text);
      document.body.appendChild(root);

      const ac = new AbortController();
      const cbImplicitFilter = vi.fn();
      const cbImplicitAttrOld = vi.fn();
      const cbImplicitCharOld = vi.fn();

      hub.observeMutations(root, { attributeFilter: ['data-a'] }, cbImplicitFilter, ac.signal);
      hub.observeMutations(root, { attributeOldValue: true }, cbImplicitAttrOld, ac.signal);
      hub.observeMutations(
        root,
        { characterDataOldValue: true, subtree: true },
        cbImplicitCharOld,
        ac.signal
      );

      root.setAttribute('data-a', '1');
      root.setAttribute('data-b', '2');
      text.data = 'v1';
      await flushMicrotasks();

      expect(cbImplicitFilter).toHaveBeenCalledTimes(1);
      expect(
        (cbImplicitFilter.mock.calls[0][0] as MutationRecord[]).map((r) => r.attributeName)
      ).toEqual(['data-a']);

      expect(cbImplicitAttrOld).toHaveBeenCalledTimes(1);
      expect(
        (cbImplicitAttrOld.mock.calls[0][0] as MutationRecord[]).map((r) => r.attributeName)
      ).toEqual(['data-a', 'data-b']);

      expect(cbImplicitCharOld).toHaveBeenCalledTimes(1);
      expect((cbImplicitCharOld.mock.calls[0][0] as MutationRecord[])[0].oldValue).toBe('v0');

      ac.abort();
    });
  });

  describe('2. Per-subscriber subtree isolation', () => {
    it('prevents descendant childList and attribute records from leaking to subtree: false subscribers when a subtree: true sibling is active', async () => {
      const root = el('div');
      const child = el('div');
      const grandchild = el('span');
      const text = document.createTextNode('init');
      grandchild.appendChild(text);
      child.appendChild(grandchild);
      root.appendChild(child);
      document.body.appendChild(root);

      const ac = new AbortController();
      const cbDirectChildList = vi.fn();
      const cbImplicitNoSubtree = vi.fn();
      const cbDirectAttr = vi.fn();
      const cbSubtreeAll = vi.fn();

      hub.observeMutations(
        root,
        { childList: true, subtree: false },
        cbDirectChildList,
        ac.signal
      );
      hub.observeMutations(root, { childList: true }, cbImplicitNoSubtree, ac.signal);
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['class'], subtree: false },
        cbDirectAttr,
        ac.signal
      );
      hub.observeMutations(
        root,
        { childList: true, attributes: true, characterData: true, subtree: true },
        cbSubtreeAll,
        ac.signal
      );

      // Descendant-only mutations: direct-only subscribers MUST receive 0 invocations
      child.appendChild(el('em'));
      grandchild.classList.add('nested');
      child.classList.add('child-cls');
      text.data = 'updated';
      await flushMicrotasks();

      expect(cbDirectChildList).not.toHaveBeenCalled();
      expect(cbImplicitNoSubtree).not.toHaveBeenCalled();
      expect(cbDirectAttr).not.toHaveBeenCalled();
      expect(cbSubtreeAll).toHaveBeenCalledTimes(1);
      expect((cbSubtreeAll.mock.calls[0][0] as MutationRecord[]).length).toBeGreaterThanOrEqual(4);

      // Mixed root + descendant mutations in the exact same turn
      cbDirectChildList.mockClear();
      cbImplicitNoSubtree.mockClear();
      cbDirectAttr.mockClear();
      cbSubtreeAll.mockClear();

      const directNode = el('p');
      root.appendChild(directNode);
      root.classList.add('root-cls');
      child.appendChild(el('b'));
      child.classList.add('child-cls-2');
      await flushMicrotasks();

      expect(cbDirectChildList).toHaveBeenCalledTimes(1);
      const directChildRecs = cbDirectChildList.mock.calls[0][0] as MutationRecord[];
      expect(directChildRecs).toHaveLength(1);
      expect(directChildRecs[0].target).toBe(root);
      expect(directChildRecs[0].type).toBe('childList');

      expect(cbImplicitNoSubtree).toHaveBeenCalledTimes(1);
      const implicitRecs = cbImplicitNoSubtree.mock.calls[0][0] as MutationRecord[];
      expect(implicitRecs).toHaveLength(1);
      expect(implicitRecs[0].target).toBe(root);

      expect(cbDirectAttr).toHaveBeenCalledTimes(1);
      const directAttrRecs = cbDirectAttr.mock.calls[0][0] as MutationRecord[];
      expect(directAttrRecs).toHaveLength(1);
      expect(directAttrRecs[0].target).toBe(root);
      expect(directAttrRecs[0].attributeName).toBe('class');

      expect(cbSubtreeAll).toHaveBeenCalledTimes(1);
      expect((cbSubtreeAll.mock.calls[0][0] as MutationRecord[]).length).toBe(4);

      ac.abort();
    });
  });

  describe('3. Per-subscriber record-type isolation', () => {
    it('strictly isolates childList, attributes, and characterData across concurrent subscribers on the same node', async () => {
      const root = el('div');
      const text = document.createTextNode('hello');
      root.appendChild(text);
      document.body.appendChild(root);

      const ac = new AbortController();
      const cbChild = vi.fn();
      const cbAttr = vi.fn();
      const cbChar = vi.fn();

      hub.observeMutations(root, { childList: true, subtree: true }, cbChild, ac.signal);
      hub.observeMutations(
        root,
        { attributes: true, attributeOldValue: true, subtree: true },
        cbAttr,
        ac.signal
      );
      hub.observeMutations(
        root,
        { characterData: true, characterDataOldValue: true, subtree: true },
        cbChar,
        ac.signal
      );

      // Tick 1: childList only
      root.appendChild(el('span'));
      await flushMicrotasks();
      expect(cbChild).toHaveBeenCalledTimes(1);
      expect(cbAttr).not.toHaveBeenCalled();
      expect(cbChar).not.toHaveBeenCalled();

      // Tick 2: attributes only
      cbChild.mockClear();
      root.setAttribute('data-state', 'open');
      await flushMicrotasks();
      expect(cbChild).not.toHaveBeenCalled();
      expect(cbAttr).toHaveBeenCalledTimes(1);
      expect(cbChar).not.toHaveBeenCalled();

      // Tick 3: characterData only
      cbAttr.mockClear();
      text.data = 'world';
      await flushMicrotasks();
      expect(cbChild).not.toHaveBeenCalled();
      expect(cbAttr).not.toHaveBeenCalled();
      expect(cbChar).toHaveBeenCalledTimes(1);
      expect((cbChar.mock.calls[0][0] as MutationRecord[])[0].oldValue).toBe('hello');

      // Tick 4: all 3 types in one synchronous batch
      cbChild.mockClear();
      cbAttr.mockClear();
      cbChar.mockClear();

      root.appendChild(el('div'));
      root.setAttribute('data-state', 'closed');
      text.data = 'done';
      await flushMicrotasks();

      expect(cbChild).toHaveBeenCalledTimes(1);
      expect(
        (cbChild.mock.calls[0][0] as MutationRecord[]).every((r) => r.type === 'childList')
      ).toBe(true);

      expect(cbAttr).toHaveBeenCalledTimes(1);
      const attrRecs = cbAttr.mock.calls[0][0] as MutationRecord[];
      expect(attrRecs.every((r) => r.type === 'attributes')).toBe(true);
      expect(attrRecs[0].oldValue).toBe('open');

      expect(cbChar).toHaveBeenCalledTimes(1);
      const charRecs = cbChar.mock.calls[0][0] as MutationRecord[];
      expect(charRecs.every((r) => r.type === 'characterData')).toBe(true);
      expect(charRecs[0].oldValue).toBe('world');

      ac.abort();
    });
  });

  describe('4. Widening & narrowing transition safety (takeRecords flush)', () => {
    it('filters pending records flushed via takeRecords() during option widening so narrow subscribers never receive sibling records', async () => {
      const root = el('div');
      const child = el('span');
      root.appendChild(child);
      document.body.appendChild(root);

      const acA = new AbortController();
      const acB = new AbortController();
      const acC = new AbortController();

      const seenA: string[] = [];
      const seenB: string[] = [];
      const seenC: string[] = [];

      const cbA = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) {
          seenA.push(`${r.type}:${r.attributeName ?? ''}:${r.target === root ? 'root' : 'child'}`);
        }
      });
      const cbB = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) {
          seenB.push(`${r.type}:${r.attributeName ?? ''}:${r.target === root ? 'root' : 'child'}`);
        }
      });
      const cbC = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) {
          seenC.push(`${r.type}:${r.attributeName ?? ''}:${r.target === root ? 'root' : 'child'}`);
        }
      });

      // Start with two distinct narrow subscribers
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-a'], subtree: false },
        cbA,
        acA.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-b'], subtree: true },
        cbB,
        acB.signal
      );

      // Queue records matching ONLY B (not A) — still pending in MutationObserver queue!
      root.setAttribute('data-b', 'pending-root');
      child.setAttribute('data-b', 'pending-child');

      // Now widen the shared observer synchronously by adding C (forces takeRecords() flush!)
      hub.observeMutations(
        root,
        { childList: true, characterData: true, subtree: true },
        cbC,
        acC.signal
      );

      // Immediately perform post-widening mutations
      root.setAttribute('data-a', 'after-widen');
      child.setAttribute('data-a', 'after-widen-child');
      child.appendChild(el('b'));

      await flushMicrotasks();

      // A must ONLY ever see data-a on root (never data-b, never child, never childList)
      expect(seenA).toEqual(['attributes:data-a:root']);
      // B must receive both pre-widening data-b records (not dropped by takeRecords) and nothing else
      expect(seenB).toEqual(['attributes:data-b:root', 'attributes:data-b:child']);
      // C must ONLY receive post-widening childList on child (never pre-widening data-b or data-a)
      expect(seenC).toEqual(['childList::child']);

      acA.abort();
      acB.abort();
      acC.abort();
    });

    it('filters pending broad records flushed during microtask option narrowing so remaining narrow subscriber never receives leaked records', async () => {
      const root = el('div');
      const child = el('span');
      const text = document.createTextNode('t0');
      child.appendChild(text);
      root.appendChild(child);
      document.body.appendChild(root);

      const narrowAc = new AbortController();
      const broadAc = new AbortController();

      const cbNarrow = vi.fn();
      const cbBroad = vi.fn();

      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-a'], subtree: false },
        cbNarrow,
        narrowAc.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, childList: true, characterData: true, subtree: true },
        cbBroad,
        broadAc.signal
      );

      // Queue broad-only mutations (none match cbNarrow)
      root.setAttribute('data-b', 'leak-attr');
      child.setAttribute('data-a', 'leak-subtree-attr');
      child.appendChild(el('i'));
      text.data = 'leak-char';

      // Abort broad subscriber BEFORE microtask flush (triggers microtask narrowing + takeRecords())
      broadAc.abort();
      await flushMicrotasks();

      expect(cbBroad).not.toHaveBeenCalled();
      expect(cbNarrow).not.toHaveBeenCalled();

      // Post-narrowing: non-matching mutations stay silent, matching mutation still delivered
      root.setAttribute('data-b', 'after-narrow');
      child.setAttribute('data-a', 'after-narrow-child');
      await flushMicrotasks();
      expect(cbNarrow).not.toHaveBeenCalled();

      root.setAttribute('data-a', 'valid-after-narrow');
      await flushMicrotasks();
      expect(cbNarrow).toHaveBeenCalledTimes(1);
      const recs = cbNarrow.mock.calls[0][0] as MutationRecord[];
      expect(recs).toHaveLength(1);
      expect(recs[0].target).toBe(root);
      expect(recs[0].attributeName).toBe('data-a');

      narrowAc.abort();
    });

    it('delivers only matching records and drops non-matching broad records when both are pending during narrowing', async () => {
      const root = el('div');
      const child = el('span');
      root.appendChild(child);
      document.body.appendChild(root);

      const narrowAc = new AbortController();
      const broadAc = new AbortController();

      const seenNarrow: Array<{ type: string; attr: string | null; isRoot: boolean }> = [];
      const cbNarrow = vi.fn((recs: MutationRecord[]) => {
        for (const r of recs) {
          seenNarrow.push({
            type: r.type,
            attr: r.attributeName,
            isRoot: r.target === root,
          });
        }
      });
      const cbBroad = vi.fn();

      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-a'], subtree: false },
        cbNarrow,
        narrowAc.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, childList: true, subtree: true },
        cbBroad,
        broadAc.signal
      );

      // Mix of 1 matching record + 3 non-matching broad records pending simultaneously
      root.setAttribute('data-b', 'ignore-me');
      root.setAttribute('data-a', 'keep-me');
      child.setAttribute('data-a', 'ignore-descendant');
      child.appendChild(el('span'));

      broadAc.abort();
      await flushMicrotasks();

      expect(cbBroad).not.toHaveBeenCalled();
      expect(cbNarrow).toHaveBeenCalledTimes(1);
      expect(seenNarrow).toEqual([{ type: 'attributes', attr: 'data-a', isRoot: true }]);

      narrowAc.abort();
    });

    it('handles re-entrant abort of a broad subscriber during callback without leaking records to remaining narrow subscribers', async () => {
      const root = el('div');
      const child = el('span');
      root.appendChild(child);
      document.body.appendChild(root);

      const narrowAc = new AbortController();
      const broadAc = new AbortController();

      const cbNarrow = vi.fn();
      const cbBroad = vi.fn(() => {
        broadAc.abort();
        // Mutate broad-only properties immediately during re-entrant abort
        root.setAttribute('data-b', 'reentrant');
        child.setAttribute('data-a', 'reentrant-sub');
      });

      hub.observeMutations(
        root,
        { attributes: true, attributeFilter: ['data-a'], subtree: false },
        cbNarrow,
        narrowAc.signal
      );
      hub.observeMutations(
        root,
        { attributes: true, subtree: true },
        cbBroad,
        broadAc.signal
      );

      root.setAttribute('data-b', 'trigger');
      await flushMicrotasks();
      await flushMicrotasks();

      expect(cbBroad).toHaveBeenCalledTimes(1);
      expect(cbNarrow).not.toHaveBeenCalled();

      narrowAc.abort();
    });
  });

  describe('5. Shared single MutationObserver, zero empty invocations, and clean disconnect', () => {
    it('multiplexes multiple subscribers on the same node onto exactly one MutationObserver and disconnects cleanly when all abort', async () => {
      const tracked = instrumentMutationObserver();
      restoreMO = tracked.restore;

      const root = el('div');
      const otherRoot = el('div');
      document.body.append(root, otherRoot);

      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const ac3 = new AbortController();
      const ac4 = new AbortController();
      const acOther = new AbortController();

      const cb1 = vi.fn();
      const cb2 = vi.fn();
      const cb3 = vi.fn();
      const cb4 = vi.fn();
      const cbOther = vi.fn();

      // 4 subscribers on the SAME node -> MUST create exactly 1 MutationObserver
      hub.observeMutations(root, { attributes: true, attributeFilter: ['data-a'] }, cb1, ac1.signal);
      hub.observeMutations(root, { attributes: true, attributeFilter: ['class'] }, cb2, ac2.signal);
      hub.observeMutations(root, { childList: true, subtree: false }, cb3, ac3.signal);
      hub.observeMutations(
        root,
        { attributes: true, childList: true, subtree: true },
        cb4,
        ac4.signal
      );

      expect(tracked.instances).toHaveLength(1);
      const rootMO = tracked.instances[0];

      // Distinct target creates a 2nd MutationObserver
      hub.observeMutations(otherRoot, { childList: true }, cbOther, acOther.signal);
      expect(tracked.instances).toHaveLength(2);
      const otherMO = tracked.instances[1];

      // Pre-aborted signal must create 0 observers and fire 0 callbacks
      const preAborted = new AbortController();
      preAborted.abort();
      const thirdRoot = el('div');
      document.body.appendChild(thirdRoot);
      const cbPre = vi.fn();
      hub.observeMutations(thirdRoot, { childList: true }, cbPre, preAborted.signal);
      expect(tracked.instances).toHaveLength(2);
      thirdRoot.appendChild(el('span'));
      await flushMicrotasks();
      expect(cbPre).not.toHaveBeenCalled();

      // Non-matching mutation on root triggers 0 calls on non-matching subscribers
      root.setAttribute('data-unmatched', '1');
      await flushMicrotasks();
      expect(cb1).not.toHaveBeenCalled();
      expect(cb2).not.toHaveBeenCalled();
      expect(cb3).not.toHaveBeenCalled();
      expect(cb4).toHaveBeenCalledTimes(1);

      // Abort 3 of 4 subscribers -> shared observer stays active for remaining subscriber (cb1)
      ac2.abort();
      ac3.abort();
      ac4.abort();
      await flushMicrotasks();

      cb1.mockClear();
      root.setAttribute('data-a', 'still-alive');
      await flushMicrotasks();
      expect(cb1).toHaveBeenCalledTimes(1);

      // Abort the final subscriber on root -> observer disconnects cleanly
      const disconnectsBeforeFinal = rootMO.disconnectCount;
      ac1.abort();
      await flushMicrotasks();
      expect(rootMO.disconnectCount).toBeGreaterThan(disconnectsBeforeFinal);

      cb1.mockClear();
      cb2.mockClear();
      cb3.mockClear();
      cb4.mockClear();
      root.setAttribute('data-a', 'after-disconnect');
      root.appendChild(el('span'));
      await flushMicrotasks();
      expect(cb1).not.toHaveBeenCalled();
      expect(cb2).not.toHaveBeenCalled();
      expect(cb3).not.toHaveBeenCalled();
      expect(cb4).not.toHaveBeenCalled();

      // Re-subscribing on root after full disconnect works cleanly with a new observer
      const acRe = new AbortController();
      const cbRe = vi.fn();
      hub.observeMutations(root, { attributes: true, attributeFilter: ['data-a'] }, cbRe, acRe.signal);
      expect(tracked.instances).toHaveLength(3);
      root.setAttribute('data-a', 're-attached');
      await flushMicrotasks();
      expect(cbRe).toHaveBeenCalledTimes(1);

      // hub.dispose() cleanly disconnects all remaining observers
      const otherDisconnectsBefore = otherMO.disconnectCount;
      const reMO = tracked.instances[2];
      const reDisconnectsBefore = reMO.disconnectCount;
      hub.dispose();
      expect(otherMO.disconnectCount).toBeGreaterThan(otherDisconnectsBefore);
      expect(reMO.disconnectCount).toBeGreaterThan(reDisconnectsBefore);

      cbOther.mockClear();
      cbRe.mockClear();
      otherRoot.appendChild(el('span'));
      root.setAttribute('data-a', 'after-dispose');
      await flushMicrotasks();
      expect(cbOther).not.toHaveBeenCalled();
      expect(cbRe).not.toHaveBeenCalled();
    });
  });
});
