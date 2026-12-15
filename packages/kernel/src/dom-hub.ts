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

function mergeObserverOptions(
  current: MutationObserverInit,
  incoming: MutationObserverInit
): { merged: MutationObserverInit; changed: boolean } {
  const childList = Boolean(current.childList || incoming.childList);
  const subtree = Boolean(current.subtree || incoming.subtree);
  const attributeOldValue = Boolean(current.attributeOldValue || incoming.attributeOldValue);
  const characterDataOldValue = Boolean(current.characterDataOldValue || incoming.characterDataOldValue);
  const attributes = Boolean(
    current.attributes ||
      incoming.attributes ||
      attributeOldValue ||
      current.attributeFilter ||
      incoming.attributeFilter
  );
  const characterData = Boolean(
    current.characterData || incoming.characterData || characterDataOldValue
  );

  // If either subscriber observes all attributes (no filter), union is unfiltered.
  const curHasAttr = Boolean(current.attributes || current.attributeOldValue || current.attributeFilter);
  const incHasAttr = Boolean(incoming.attributes || incoming.attributeOldValue || incoming.attributeFilter);
  let attributeFilter: string[] | undefined;
  if (curHasAttr && incHasAttr) {
    if (current.attributeFilter && incoming.attributeFilter) {
      attributeFilter = Array.from(new Set([...current.attributeFilter, ...incoming.attributeFilter]));
    }
  } else if (curHasAttr) {
    attributeFilter = current.attributeFilter ? [...current.attributeFilter] : undefined;
  } else if (incHasAttr) {
    attributeFilter = incoming.attributeFilter ? [...incoming.attributeFilter] : undefined;
  }

  const merged: MutationObserverInit = {
    ...(childList ? { childList: true } : {}),
    ...(subtree ? { subtree: true } : {}),
    ...(attributes ? { attributes: true } : {}),
    ...(characterData ? { characterData: true } : {}),
    ...(attributeOldValue ? { attributeOldValue: true } : {}),
    ...(characterDataOldValue ? { characterDataOldValue: true } : {}),
    ...(attributeFilter ? { attributeFilter } : {}),
  };

  const prevFilter = current.attributeFilter?.join('\0') ?? '';
  const nextFilter = merged.attributeFilter?.join('\0') ?? '';
  const changed =
    Boolean(current.childList) !== Boolean(merged.childList) ||
    Boolean(current.subtree) !== Boolean(merged.subtree) ||
    Boolean(current.attributes) !== Boolean(merged.attributes) ||
    Boolean(current.characterData) !== Boolean(merged.characterData) ||
    Boolean(current.attributeOldValue) !== Boolean(merged.attributeOldValue) ||
    Boolean(current.characterDataOldValue) !== Boolean(merged.characterDataOldValue) ||
    prevFilter !== nextFilter;

  return { merged, changed };
}

export class DomEventHub {
  private readonly rectCache = new WeakMap<Element, BoxRect>();
  private readonly resizeListeners = new Map<Element, Set<ResizeCallbackFn>>();
  private readonly mutationSlots = new Map<
    Node,
    { observer: MutationObserver; options: MutationObserverInit; listeners: Set<MutationCallbackFn> }
  >();
  private readonly readQueue: Array<() => void> = [];
  private readonly writeQueue: Array<() => void> = [];
  private readonly resizeObserver: ResizeObserver | null;
  private readonly onWindowResize: () => void;
  private rafId = 0;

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

  private scheduleRectRefresh(targets: Iterable<Element>): void {
    const batch = Array.from(targets);
    this.scheduleRead(() => {
      for (const el of batch) {
        if (!el.isConnected) continue;
        const subs = this.resizeListeners.get(el);
        if (!subs || subs.size === 0) continue;
        const r = el.getBoundingClientRect();
        const box: BoxRect = { width: r.width, height: r.height, top: r.top, left: r.left };
        this.rectCache.set(el, box);
        for (const fn of subs) fn(box);
      }
    });
  }

  /** Subscribe to an element's dimensions without calling `getBoundingClientRect()` in hot loops. */
  observeResize(el: Element, cb: ResizeCallbackFn, signal: AbortSignal): void {
    if (signal.aborted) return;
    let set = this.resizeListeners.get(el);
    if (!set) {
      set = new Set();
      this.resizeListeners.set(el, set);
      this.resizeObserver?.observe(el);
    }
    set.add(cb);

    const cached = this.rectCache.get(el);
    if (cached) {
      cb(cached);
    } else {
      this.scheduleRead(() => {
        if (signal.aborted || !el.isConnected) return;
        const r = el.getBoundingClientRect();
        const box: BoxRect = { width: r.width, height: r.height, top: r.top, left: r.left };
        this.rectCache.set(el, box);
        cb(box);
      });
    }

    signal.addEventListener(
      'abort',
      () => {
        const s = this.resizeListeners.get(el);
        if (!s) return;
        s.delete(cb);
        if (s.size === 0) {
          this.resizeListeners.delete(el);
          this.rectCache.delete(el);
          this.resizeObserver?.unobserve(el);
        }
      },
      { once: true }
    );
  }

  /** Subscribe to scoped DOM mutations on a specific container (never duplicate observers). */
  observeMutations(
    target: Node,
    options: MutationObserverInit,
    cb: MutationCallbackFn,
    signal: AbortSignal
  ): void {
    if (signal.aborted) return;
    let slot = this.mutationSlots.get(target);
    if (!slot) {
      const listeners = new Set<MutationCallbackFn>();
      const observer = new MutationObserver((records) => {
        for (const fn of listeners) fn(records);
      });
      const initialOptions: MutationObserverInit = { ...options };
      observer.observe(target, initialOptions);
      slot = { observer, options: initialOptions, listeners };
      this.mutationSlots.set(target, slot);
    } else {
      // Union observer flags on the shared MutationObserver and re-attach cleanly
      // so newly widened options (e.g., subtree: true or attributeOldValue) take effect everywhere.
      const { merged, changed } = mergeObserverOptions(slot.options, options);
      if (changed) {
        const pending = slot.observer.takeRecords();
        slot.observer.disconnect();
        slot.options = merged;
        slot.observer.observe(target, merged);
        if (pending.length > 0) {
          for (const fn of slot.listeners) fn(pending);
        }
      }
    }
    slot.listeners.add(cb);

    signal.addEventListener(
      'abort',
      () => {
        const cur = this.mutationSlots.get(target);
        if (!cur) return;
        cur.listeners.delete(cb);
        if (cur.listeners.size === 0) {
          cur.observer.disconnect();
          this.mutationSlots.delete(target);
        }
      },
      { once: true }
    );
  }

  scheduleRead(fn: () => void): void {
    this.readQueue.push(fn);
    this.ensureFlush();
  }

  scheduleWrite(fn: () => void): void {
    this.writeQueue.push(fn);
    this.ensureFlush();
  }

  private ensureFlush(): void {
    if (this.rafId !== 0) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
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
      while (this.writeQueue.length > 0) {
        const job = this.writeQueue.shift();
        try {
          job?.();
        } catch (err) {
          console.error('[Apogee/DomHub] write job error:', err);
        }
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
    }
    this.mutationSlots.clear();
    this.readQueue.length = 0;
    this.writeQueue.length = 0;
  }
}
