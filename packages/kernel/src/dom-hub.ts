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
  private rafId = 0;

  constructor() {
    this.resizeObserver =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              const target = entry.target;
              const cr = entry.contentRect;
              const rect: BoxRect = {
                width: cr.width,
                height: cr.height,
                top: cr.top,
                left: cr.left,
              };
              this.rectCache.set(target, rect);
              const subs = this.resizeListeners.get(target);
              if (subs) {
                for (const fn of subs) fn(rect);
              }
            }
          })
        : null;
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
      // Union observer flags on the shared MutationObserver so a broader subscriber
      // (e.g., subtree: true) is never silently dropped by an earlier narrower one.
      const merged: MutationObserverInit = {
        childList: Boolean(slot.options.childList || options.childList),
        subtree: Boolean(slot.options.subtree || options.subtree),
        attributes: Boolean(slot.options.attributes || options.attributes),
        characterData: Boolean(slot.options.characterData || options.characterData),
      };
      if (
        merged.childList !== slot.options.childList ||
        merged.subtree !== slot.options.subtree ||
        merged.attributes !== slot.options.attributes ||
        merged.characterData !== slot.options.characterData
      ) {
        slot.options = merged;
        slot.observer.observe(target, merged);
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
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver?.disconnect();
    this.resizeListeners.clear();
    for (const slot of this.mutationSlots.values()) {
      slot.observer.disconnect();
    }
    this.mutationSlots.clear();
    this.readQueue.length = 0;
    this.writeQueue.length = 0;
  }
}
