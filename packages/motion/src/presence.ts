import type { MotionTier } from '@apogee/protocol';
import { CUBIC_PRESETS, REDUCED_FADE_MS, SPRING_PRESETS } from './spring';

/**
 * Soft-Glass-Safe Presence State Machine (`unmounted | starting | entering | steady | exiting`).
 *
 * Designed specifically for Chromium Soft Glass surfaces (Apogee Console drawer,
 * popovers, dialogs, Omni Viewer sheets):
 * - Host animates compositor `transform` ONLY (`opacity: 1; will-change: auto`) so it NEVER
 *   establishes a Chromium Backdrop Root that blinds child `leaf-plate` `backdrop-filter`.
 * - Synchronized `opacity` transition is forwarded strictly to direct non-nested children.
 * - Asymmetric durations: smooth zero-overshoot spring enter, crisper faster exit.
 * - Interruptible mid-flight reopen: calling `setOpen(true)` while `exiting` cleanly reverses
 *   into `entering` without unmounting DOM or rebuilding SVG `<filter>` graphs.
 * - `pointer-events` releases immediately when entering `exiting` so clicks pass through at once.
 */

export type PresencePhase = 'unmounted' | 'starting' | 'entering' | 'steady' | 'exiting';
export type PresenceTimingKind = 'panel' | 'overlay';

export interface PresenceControllerOptions {
  /** Initial open state (default `false`). */
  initialOpen?: boolean;
  /** Surface scale preset (`'panel'` = 320ms/165ms, `'overlay'` = 230ms/115ms). Default `'panel'`. */
  timing?: PresenceTimingKind;
  /** Current effective motion tier (default `'precision'`). */
  motionTier?: MotionTier;
  /** Optional custom enter settle timeout override in ms. */
  enterDurationMs?: number;
  /** Optional custom exit settle timeout override in ms. */
  exitDurationMs?: number;
  /** Invoked whenever `phase` or `mounted` changes. */
  onPhaseChange?: (phase: PresencePhase, mounted: boolean) => void;
  /** Optional callback triggered when geometry/transform starts or finishes (e.g. point-light sync). */
  onGeometrySync?: () => void;
}

export interface PresenceController {
  getPhase(): PresencePhase;
  isOpen(): boolean;
  isMounted(): boolean;
  setOpen(open: boolean): void;
  setMotionTier(tier: MotionTier): void;
  /** Binds the mounted host element so `data-apogee-presence` and `transitionend` stay synced. */
  bindElement(el: HTMLElement | null): void;
  dispose(): void;
}

function defaultEnterMs(timing: PresenceTimingKind, tier: MotionTier): number {
  if (tier === 'off') return 0;
  if (tier === 'reduced') return REDUCED_FADE_MS;
  return timing === 'panel' ? SPRING_PRESETS.smooth.durationMs : SPRING_PRESETS.snappy.durationMs;
}

function defaultExitMs(timing: PresenceTimingKind, tier: MotionTier): number {
  if (tier === 'off') return 0;
  if (tier === 'reduced') return REDUCED_FADE_MS;
  return timing === 'panel' ? CUBIC_PRESETS.exitPanel.durationMs : CUBIC_PRESETS.exitFast.durationMs;
}

export function createPresenceController(
  options: PresenceControllerOptions = {}
): PresenceController {
  const timing: PresenceTimingKind = options.timing ?? 'panel';
  let motionTier: MotionTier = options.motionTier ?? 'precision';
  let open = Boolean(options.initialOpen);
  let phase: PresencePhase = open ? 'steady' : 'unmounted';
  let element: HTMLElement | null = null;
  let disposed = false;

  let startRafId: number | null = null;
  let settleTimerId: ReturnType<typeof setTimeout> | null = null;
  let settleAc: AbortController | null = null;

  const getEnterMs = (): number => {
    if (motionTier === 'off') return 0;
    if (motionTier === 'reduced') return REDUCED_FADE_MS;
    if (typeof options.enterDurationMs === 'number' && Number.isFinite(options.enterDurationMs)) {
      return Math.max(0, Math.round(options.enterDurationMs));
    }
    return defaultEnterMs(timing, motionTier);
  };

  const getExitMs = (): number => {
    if (motionTier === 'off') return 0;
    if (motionTier === 'reduced') return REDUCED_FADE_MS;
    if (typeof options.exitDurationMs === 'number' && Number.isFinite(options.exitDurationMs)) {
      return Math.max(0, Math.round(options.exitDurationMs));
    }
    return defaultExitMs(timing, motionTier);
  };

  const clearPendingTimers = (): void => {
    if (startRafId !== null) {
      const win = element?.ownerDocument?.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, startRafId);
      }
      startRafId = null;
    }
    if (settleTimerId !== null) {
      clearTimeout(settleTimerId);
      settleTimerId = null;
    }
    if (settleAc) {
      settleAc.abort();
      settleAc = null;
    }
  };

  const syncDomAttrs = (): void => {
    if (!element) return;
    if (phase === 'unmounted') {
      element.removeAttribute('data-apogee-presence');
      element.removeAttribute('data-apogee-presence-timing');
      return;
    }
    element.setAttribute('data-apogee-presence-timing', timing);
    element.setAttribute('data-apogee-presence', phase);
  };

  const transitionTo = (next: PresencePhase): void => {
    if (phase === next) {
      syncDomAttrs();
      return;
    }
    phase = next;
    syncDomAttrs();
    options.onPhaseChange?.(phase, phase !== 'unmounted');
  };

  const waitForSettle = (expectedPhase: 'entering' | 'exiting', durationMs: number, onSettled: () => void): void => {
    clearPendingTimers();
    if (durationMs <= 0 || motionTier === 'off') {
      onSettled();
      return;
    }
    if (element && typeof element.addEventListener === 'function') {
      const ac = new AbortController();
      settleAc = ac;
      element.addEventListener(
        'transitionend',
        (ev: Event) => {
          if (disposed || phase !== expectedPhase) return;
          const prop = (ev as TransitionEvent).propertyName;
          const isHostTransform = ev.target === element && (!prop || prop === 'transform');
          const isDirectChildOpacity =
            ev.target instanceof Element &&
            ev.target.parentElement === element &&
            (!prop || prop === 'opacity');
          if (motionTier === 'reduced' ? isDirectChildOpacity : isHostTransform || isDirectChildOpacity) {
            // Wait for transform on precision if it is the longer track; settle cleanly on host transform
            // or fallback timer so fast opacity fade never cuts off the longer spring transform.
            if (motionTier === 'precision' && !isHostTransform) {
              return;
            }
            clearPendingTimers();
            onSettled();
          }
        },
        { passive: true, signal: ac.signal }
      );
    }
    settleTimerId = setTimeout(() => {
      if (disposed || phase !== expectedPhase) return;
      clearPendingTimers();
      onSettled();
    }, durationMs + 36);
  };

  const beginEnteringFromMounted = (): void => {
    if (disposed || !open) return;
    if (motionTier === 'off') {
      clearPendingTimers();
      transitionTo('steady');
      options.onGeometrySync?.();
      return;
    }
    // Commit starting styles synchronously before promoting to `entering` so CSS transitions fire reliably.
    if (element) {
      void element.offsetWidth;
    }
    transitionTo('entering');
    options.onGeometrySync?.();
    waitForSettle('entering', getEnterMs(), () => {
      if (disposed || !open) return;
      transitionTo('steady');
      options.onGeometrySync?.();
    });
  };

  const scheduleEnterFrame = (): void => {
    clearPendingTimers();
    if (motionTier === 'off') {
      transitionTo('steady');
      options.onGeometrySync?.();
      return;
    }
    const win = element?.ownerDocument?.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf === 'function') {
      startRafId = raf.call(win, () => {
        startRafId = null;
        if (disposed || !open || phase !== 'starting') return;
        beginEnteringFromMounted();
      });
    } else {
      beginEnteringFromMounted();
    }
  };

  const setOpen = (nextOpen: boolean): void => {
    if (disposed) return;
    const targetOpen = Boolean(nextOpen);
    if (open === targetOpen) {
      return;
    }
    open = targetOpen;

    if (open) {
      if (phase === 'exiting') {
        // Interruptible mid-flight reopen: stay mounted, reverse straight into `entering`.
        clearPendingTimers();
        beginEnteringFromMounted();
        return;
      }
      if (phase === 'unmounted') {
        if (motionTier === 'off') {
          transitionTo('steady');
          options.onGeometrySync?.();
          return;
        }
        transitionTo('starting');
        if (element) {
          scheduleEnterFrame();
        }
        return;
      }
      if (phase === 'starting' && element) {
        scheduleEnterFrame();
      }
      return;
    }

    // Closing
    clearPendingTimers();
    if (phase === 'unmounted') return;
    if (motionTier === 'off' || phase === 'starting') {
      // Never painted yet or motion disabled: unmount immediately.
      transitionTo('unmounted');
      options.onGeometrySync?.();
      return;
    }

    transitionTo('exiting');
    options.onGeometrySync?.();
    waitForSettle('exiting', getExitMs(), () => {
      if (disposed || open) return;
      transitionTo('unmounted');
      options.onGeometrySync?.();
    });
  };

  const setMotionTier = (tier: MotionTier): void => {
    if (disposed || motionTier === tier) return;
    motionTier = tier;
    if (tier === 'off') {
      clearPendingTimers();
      transitionTo(open ? 'steady' : 'unmounted');
      options.onGeometrySync?.();
    }
  };

  const bindElement = (el: HTMLElement | null): void => {
    if (disposed) return;
    if (element === el) {
      syncDomAttrs();
      return;
    }
    if (element) {
      element.removeAttribute('data-apogee-presence');
      element.removeAttribute('data-apogee-presence-timing');
    }
    element = el;
    syncDomAttrs();
    if (element && open && phase === 'starting') {
      scheduleEnterFrame();
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearPendingTimers();
    if (element) {
      element.removeAttribute('data-apogee-presence');
      element.removeAttribute('data-apogee-presence-timing');
      element = null;
    }
  };

  return {
    getPhase: () => phase,
    isOpen: () => open,
    isMounted: () => phase !== 'unmounted',
    setOpen,
    setMotionTier,
    bindElement,
    dispose,
  };
}
