/**
 * DomEventHub — Centralized DOM observation & two-phase read/write frame batcher.
 *
 * Eliminates the multi-observer storm and `getBoundingClientRect()` layout thrashing
 * common in monolithic UI injectors:
 * - Owns a SINGLE `ResizeObserver` caching geometry for all subscribers.
 * - Attaches scoped `MutationObserver`s per explicit container (never per-plugin body observers).
 * - Batches DOM `read()` and `write()` jobs into separate phases within one animation frame.
 */

export interface BoxRect {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly left: number;
}

type MutationCallbackFn = (records: MutationRecord[]) => void;
type ResizeCallbackFn = (rect: BoxRect) => void;

interface MutationSubscription {
  readonly cb: MutationCallbackFn;
  readonly options: MutationObserverInit;
  readonly attributeFilterSet: ReadonlySet<string> | null;
  readonly signal: AbortSignal;
}

function recordMatchesSubscription(
  target: Node,
  sub: MutationSubscription,
  rec: MutationRecord
): boolean {
  if (!sub.options.subtree && rec.target !== target) return false;
  if (rec.type === 'childList') return Boolean(sub.options.childList);
  if (rec.type === 'characterData') return Boolean(sub.options.characterData);
  if (rec.type === 'attributes') {
    if (!sub.options.attributes) return false;
    if (sub.attributeFilterSet) {
      return rec.attributeName !== null && sub.attributeFilterSet.has(rec.attributeName);
    }
    return true;
  }
  return true;
}

interface CachedBoxRect {
  readonly box: BoxRect;
  readonly flushSeq: number;
}

function normalizeObserverOptions(raw: MutationObserverInit): MutationObserverInit {
  const childList = Boolean(raw.childList);
  const subtree = Boolean(raw.subtree);
  const attributeOldValue = Boolean(raw.attributeOldValue);
  const characterDataOldValue = Boolean(raw.characterDataOldValue);
  const hasFilter = Array.isArray(raw.attributeFilter);
  const attributes = Boolean(raw.attributes || attributeOldValue || hasFilter);
  const characterData = Boolean(raw.characterData || characterDataOldValue);
  const attributeFilter = hasFilter
    ? Array.from(new Set(raw.attributeFilter)).sort()
    : undefined;

  return {
    ...(childList ? { childList: true } : {}),
    ...(subtree ? { subtree: true } : {}),
    ...(attributes ? { attributes: true } : {}),
    ...(characterData ? { characterData: true } : {}),
    ...(attributeOldValue ? { attributeOldValue: true } : {}),
    ...(characterDataOldValue ? { characterDataOldValue: true } : {}),
    ...(attributeFilter ? { attributeFilter } : {}),
  };
}

function mergeTwoObserverOptions(
  current: MutationObserverInit,
  incoming: MutationObserverInit
): MutationObserverInit {
  const childList = Boolean(current.childList || incoming.childList);
  const subtree = Boolean(current.subtree || incoming.subtree);
  const attributeOldValue = Boolean(current.attributeOldValue || incoming.attributeOldValue);
  const characterDataOldValue = Boolean(
    current.characterDataOldValue || incoming.characterDataOldValue
  );
  const curHasAttr = Boolean(
    current.attributes || current.attributeOldValue || current.attributeFilter
  );
  const incHasAttr = Boolean(
    incoming.attributes || incoming.attributeOldValue || incoming.attributeFilter
  );
  const attributes = curHasAttr || incHasAttr;
  const characterData = Boolean(
    current.characterData || incoming.characterData || characterDataOldValue
  );

  // If either attribute-observing subscriber has no filter, the union observes all attributes.
  let attributeFilter: string[] | undefined;
  if (curHasAttr && incHasAttr) {
    if (current.attributeFilter && incoming.attributeFilter) {
      attributeFilter = Array.from(
        new Set([...current.attributeFilter, ...incoming.attributeFilter])
      ).sort();
    }
  } else if (curHasAttr) {
    attributeFilter = current.attributeFilter ? [...current.attributeFilter] : undefined;
  } else if (incHasAttr) {
    attributeFilter = incoming.attributeFilter ? [...incoming.attributeFilter] : undefined;
  }

  return {
    ...(childList ? { childList: true } : {}),
    ...(subtree ? { subtree: true } : {}),
    ...(attributes ? { attributes: true } : {}),
    ...(characterData ? { characterData: true } : {}),
    ...(attributeOldValue ? { attributeOldValue: true } : {}),
    ...(characterDataOldValue ? { characterDataOldValue: true } : {}),
    ...(attributeFilter ? { attributeFilter } : {}),
  };
}

function computeUnionObserverOptions(
  entries: Iterable<MutationSubscription>
): MutationObserverInit {
  let acc: MutationObserverInit | null = null;
  for (const entry of entries) {
    acc = acc === null ? entry.options : mergeTwoObserverOptions(acc, entry.options);
  }
  return acc ?? {};
}

function areObserverOptionsEqual(a: MutationObserverInit, b: MutationObserverInit): boolean {
  if (
    Boolean(a.childList) !== Boolean(b.childList) ||
    Boolean(a.subtree) !== Boolean(b.subtree) ||
    Boolean(a.attributes) !== Boolean(b.attributes) ||
    Boolean(a.characterData) !== Boolean(b.characterData) ||
    Boolean(a.attributeOldValue) !== Boolean(b.attributeOldValue) ||
    Boolean(a.characterDataOldValue) !== Boolean(b.characterDataOldValue)
  ) {
    return false;
  }
  const fa = a.attributeFilter;
  const fb = b.attributeFilter;
  if (fa === undefined && fb === undefined) return true;
  if (fa === undefined || fb === undefined || fa.length !== fb.length) return false;
  for (let i = 0; i < fa.length; i += 1) {
    if (fa[i] !== fb[i]) return false;
  }
  return true;
}

function hasAnyObservationType(opts: MutationObserverInit): boolean {
  return Boolean(opts.childList || opts.attributes || opts.characterData);
}

interface ResizeSubscription {
  readonly cb: ResizeCallbackFn;
  readonly signal: AbortSignal;
  lastFlushSeq: number;
}

export class DomEventHub {
  private readonly rectCache = new WeakMap<Element, CachedBoxRect>();
  private readonly resizeListeners = new Map<Element, Set<ResizeSubscription>>();
  private readonly mutationSlots = new Map<
    Node,
    {
      observer: MutationObserver;
      options: MutationObserverInit;
      entries: Set<MutationSubscription>;
      narrowScheduled: boolean;
    }
  >();
  private readonly readQueue: Array<() => void> = [];
  private readonly writeQueue: Array<() => void> = [];
  private readonly resizeObserver: ResizeObserver | null;
  private readonly onWindowResize: () => void;
  private rafId = 0;
  private flushSeq = 0;
  private flushPhase: 'idle' | 'read' | 'write' = 'idle';

  constructor() {
    this.resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver((entries) => {
            const targets = new Set<Element>();
            for (const entry of entries) {
              if (this.resizeListeners.has(entry.target)) {
                targets.add(entry.target);
              }
            }
            if (targets.size > 0) {
              this.scheduleRectRefresh(targets);
            }
          })
        : null;

    this.onWindowResize = () => {
      if (this.resizeListeners.size > 0) {
        this.scheduleRectRefresh(Array.from(this.resizeListeners.keys()));
      }
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.onWindowResize, { passive: true });
    }
  }

  private measureBoxInFrame(el: Element): BoxRect {
    const hit = this.rectCache.get(el);
    if (hit && hit.flushSeq === this.flushSeq) {
      return hit.box;
    }
    const r = el.getBoundingClientRect();
    const box: BoxRect = { width: r.width, height: r.height, top: r.top, left: r.left };
    this.rectCache.set(el, { box, flushSeq: this.flushSeq });
    return box;
  }

  private scheduleRectRefresh(targets: Iterable<Element>): void {
    const batch = Array.from(targets);
    this.scheduleRead(() => {
      for (const el of batch) {
        if (!el.isConnected) continue;
        const subs = this.resizeListeners.get(el);
        if (!subs || subs.size === 0) continue;
        const box = this.measureBoxInFrame(el);
        for (const sub of Array.from(subs)) {
          if (!subs.has(sub) || sub.signal.aborted || sub.lastFlushSeq === this.flushSeq) continue;
          sub.lastFlushSeq = this.flushSeq;
          try {
            sub.cb(box);
          } catch (err) {
            console.error('[Apogee/DomHub] resize listener error:', err);
          }
        }
      }
    });
  }

  /**
   * Subscribe to an element's dimensions without calling `getBoundingClientRect()` in hot loops.
   * Initial delivery is uniformly batched into the next animation frame read phase (sharing one
   * measurement across subscribers registered in the same frame, never firing synchronously, and
   * coalescing with any same-frame `ResizeObserver` initial notification).
   */
  observeResize(el: Element, cb: ResizeCallbackFn, signal: AbortSignal): void {
    if (signal.aborted) return;
    let subs = this.resizeListeners.get(el);
    const isNewElement = !subs;
    if (!subs) {
      subs = new Set();
      this.resizeListeners.set(el, subs);
    }
    const sub: ResizeSubscription = { cb, signal, lastFlushSeq: 0 };
    subs.add(sub);
    if (isNewElement) {
      this.resizeObserver?.observe(el);
    }

    this.scheduleRead(() => {
      if (signal.aborted || !el.isConnected) return;
      const curSubs = this.resizeListeners.get(el);
      if (!curSubs || !curSubs.has(sub) || sub.lastFlushSeq === this.flushSeq) return;
      const box = this.measureBoxInFrame(el);
      sub.lastFlushSeq = this.flushSeq;
      try {
        sub.cb(box);
      } catch (err) {
        console.error('[Apogee/DomHub] resize listener error:', err);
      }
    });

    signal.addEventListener(
      'abort',
      () => {
        const s = this.resizeListeners.get(el);
        if (!s || !s.delete(sub)) return;
        if (s.size === 0) {
          this.resizeListeners.delete(el);
          this.rectCache.delete(el);
          this.resizeObserver?.unobserve(el);
        }
      },
      { once: true }
    );
  }

  private deliverMutationRecords(
    target: Node,
    entries: Set<MutationSubscription>,
    records: MutationRecord[],
    recipients: Iterable<MutationSubscription> = Array.from(entries)
  ): void {
    if (records.length === 0) return;
    for (const sub of recipients) {
      if (!sub.signal.aborted && entries.has(sub)) {
        const matched = records.filter((rec) => recordMatchesSubscription(target, sub, rec));
        if (matched.length === 0) continue;
        try {
          sub.cb(matched);
        } catch (err) {
          console.error('[Apogee/DomHub] mutation listener error:', err);
        }
      }
    }
  }

  /** Subscribe to scoped DOM mutations on a specific container (never duplicate observers). */
  observeMutations(
    target: Node,
    options: MutationObserverInit,
    cb: MutationCallbackFn,
    signal: AbortSignal
  ): void {
    if (signal.aborted) return;
    const normalized = normalizeObserverOptions(options);
    const sub: MutationSubscription = {
      cb,
      options: normalized,
      attributeFilterSet: normalized.attributeFilter ? new Set(normalized.attributeFilter) : null,
      signal,
    };
    let pendingToDeliver: MutationRecord[] = [];
    let pendingRecipients: MutationSubscription[] = [];
    let slot = this.mutationSlots.get(target);
    if (!slot) {
      const entries = new Set<MutationSubscription>([sub]);
      const observer = new MutationObserver((records) => {
        this.deliverMutationRecords(target, entries, records);
      });
      observer.observe(target, sub.options);
      slot = { observer, options: sub.options, entries, narrowScheduled: false };
      this.mutationSlots.set(target, slot);
    } else {
      // Union observer flags on the shared MutationObserver and re-attach cleanly
      // so newly widened options (e.g., subtree: true or attributeOldValue) take effect everywhere.
      const merged = mergeTwoObserverOptions(slot.options, sub.options);
      if (!areObserverOptionsEqual(slot.options, merged)) {
        pendingToDeliver = slot.observer.takeRecords();
        pendingRecipients = Array.from(slot.entries);
        slot.observer.disconnect();
        slot.options = merged;
        slot.observer.observe(target, merged);
      }
      // Register `sub` BEFORE delivering pending records so a previous subscriber aborting
      // itself inside its callback cannot disconnect/delete the slot out from under `sub`.
      slot.entries.add(sub);
    }

    signal.addEventListener(
      'abort',
      () => {
        const cur = this.mutationSlots.get(target);
        if (!cur || !cur.entries.has(sub)) return;
        cur.entries.delete(sub);
        if (cur.entries.size === 0) {
          cur.observer.disconnect();
          this.mutationSlots.delete(target);
          return;
        }
        // Coalesce option narrowing on the microtask boundary so synchronous multi-subscriber
        // teardowns or detach/rebind pairs avoid redundant disconnect/re-observe churn while
        // still strictly narrowing the MutationObserver to the minimal remaining union.
        if (cur.narrowScheduled) return;
        cur.narrowScheduled = true;
        const slotRef = cur;
        queueMicrotask(() => {
          slotRef.narrowScheduled = false;
          if (this.mutationSlots.get(target) !== slotRef || slotRef.entries.size === 0) {
            return;
          }
          const narrowed = computeUnionObserverOptions(slotRef.entries);
          if (hasAnyObservationType(narrowed) && !areObserverOptionsEqual(slotRef.options, narrowed)) {
            const pending = slotRef.observer.takeRecords();
            slotRef.observer.disconnect();
            slotRef.options = narrowed;
            slotRef.observer.observe(target, narrowed);
            if (pending.length > 0) {
              this.deliverMutationRecords(target, slotRef.entries, pending);
            }
          }
        });
      },
      { once: true }
    );

    if (pendingToDeliver.length > 0) {
      this.deliverMutationRecords(target, slot.entries, pendingToDeliver, pendingRecipients);
    }
  }

  scheduleRead(fn: () => void): void {
    this.readQueue.push(fn);
    if (this.flushPhase !== 'read') {
      this.ensureFlush();
    }
  }

  scheduleWrite(fn: () => void): void {
    this.writeQueue.push(fn);
    if (this.flushPhase === 'idle') {
      this.ensureFlush();
    }
  }

  private ensureFlush(): void {
    if (this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.flushSeq += 1;
      this.flushPhase = 'read';
      try {
        // Phase 1: execute all DOM reads before any writes to guarantee zero forced reflows.
        while (this.readQueue.length > 0) {
          const job = this.readQueue.shift();
          try {
            job?.();
          } catch (err) {
            console.error('[Apogee/DomHub] read job error:', err);
          }
        }
        // Phase 2: apply batched DOM mutations.
        this.flushPhase = 'write';
        while (this.writeQueue.length > 0) {
          const job = this.writeQueue.shift();
          try {
            job?.();
          } catch (err) {
            console.error('[Apogee/DomHub] write job error:', err);
          }
        }
      } finally {
        this.flushPhase = 'idle';
      }
    });
  }

  dispose(): void {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.onWindowResize);
    }
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver?.disconnect();
    for (const el of this.resizeListeners.keys()) {
      this.rectCache.delete(el);
    }
    this.resizeListeners.clear();
    for (const slot of this.mutationSlots.values()) {
      slot.observer.disconnect();
      slot.entries.clear();
    }
    this.mutationSlots.clear();
    this.readQueue.length = 0;
    this.writeQueue.length = 0;
  }
}
