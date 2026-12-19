import type { MotionTier } from '@apogee/protocol';
import {
  clampZeroOvershootVelocity,
  evaluateCriticallyDamped,
  perceptualMsToOmega,
  sanitizeDampingRatio,
  sanitizePerceptualMs,
} from './spring';

/**
 * Shared 0-FPS Auto-Sleeping Spring Driver (`SpringValue`, `SpringGroup`, `SharedSpringClock`).
 *
 * Design invariants:
 * - Zero background polling: `requestAnimationFrame` runs ONLY while at least one spring is
 *   unsettled, and halts cleanly (`cancelAnimationFrame`) on the exact frame all springs settle.
 * - Frame `dt` is clamped to `<= 32ms` so tab backgrounding or GC pauses never destabilize physics.
 * - Automatically suspends when `document.hidden === true` or when externally suspended via
 *   `PerfGovernor` integration (`setSuspended(true)`).
 * - Strictly enforces zero-overshoot critically-damped (`zeta >= 1.0`) integration on every step.
 */

const MAX_DT_SEC = 0.032;
const MIN_DT_SEC = 0.0005;

export interface SpringValueOptions {
  /** Initial value (default `0`). */
  initial?: number;
  /** Apple perceptual duration in ms (default `170` = `snappy`). */
  perceptualMs?: number;
  /** Damping ratio (clamped `>= 1.0`, default `1.0`). */
  dampingRatio?: number;
  /** Settling position precision threshold (default `0.05`). */
  precision?: number;
  /** Settling velocity threshold in units/sec (default `0.5`). */
  velocityPrecision?: number;
  /** Initial motion tier (`'reduced'` and `'off'` snap immediately; default `'precision'`). */
  motionTier?: MotionTier;
  /** Optional target window for shared `rAF` scheduling. */
  window?: Window;
  /** Optional subscriber invoked on each value update. */
  onUpdate?: (value: number, velocity: number, settled: boolean) => void;
}

interface ActiveSpringDriver {
  step(dtSec: number): boolean;
  onPause(): void;
}

class SharedSpringClock {
  private readonly win: Window;
  private readonly active = new Set<ActiveSpringDriver>();
  private rafId: number | null = null;
  private lastTs: number | null = null;
  private suspended = false;
  private visibilityBound = false;

  private readonly onVisibilityChange = (): void => {
    const doc = this.win.document;
    if (doc?.hidden) {
      this.stopLoop();
      for (const item of this.active) {
        item.onPause();
      }
    } else if (!this.suspended && this.active.size > 0) {
      this.startLoop();
    }
  };

  private readonly tick = (ts: number): void => {
    this.rafId = null;
    if (this.suspended || this.win.document?.hidden || this.active.size === 0) {
      this.lastTs = null;
      return;
    }

    const dtSec =
      this.lastTs === null
        ? 1 / 60
        : Math.min(MAX_DT_SEC, Math.max(MIN_DT_SEC, (ts - this.lastTs) / 1000));
    this.lastTs = ts;

    // Snapshot to tolerate unsubscribe/add mutations inside onUpdate callbacks.
    const batch = Array.from(this.active);
    for (let i = 0; i < batch.length; i += 1) {
      const driver = batch[i];
      if (!this.active.has(driver)) continue;
      const keepRunning = driver.step(dtSec);
      if (!keepRunning) {
        this.active.delete(driver);
      }
    }

    if (this.active.size > 0 && !this.suspended && !this.win.document?.hidden) {
      this.startLoop();
    } else {
      this.lastTs = null;
      this.maybeUnbindVisibility();
    }
  };

  public constructor(win: Window) {
    this.win = win;
  }

  public register(driver: ActiveSpringDriver): void {
    this.active.add(driver);
    this.bindVisibility();
    if (!this.suspended && !this.win.document?.hidden) {
      this.startLoop();
    }
  }

  public unregister(driver: ActiveSpringDriver): void {
    this.active.delete(driver);
    if (this.active.size === 0) {
      this.stopLoop();
      this.maybeUnbindVisibility();
    }
  }

  public setSuspended(suspended: boolean): void {
    const next = Boolean(suspended);
    if (this.suspended === next) return;
    this.suspended = next;
    if (next) {
      this.stopLoop();
      for (const item of this.active) {
        item.onPause();
      }
    } else if (this.active.size > 0 && !this.win.document?.hidden) {
      this.startLoop();
    }
  }

  public isRunning(): boolean {
    return this.rafId !== null;
  }

  public getActiveCount(): number {
    return this.active.size;
  }

  private bindVisibility(): void {
    if (this.visibilityBound) return;
    const doc = this.win.document;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', this.onVisibilityChange, { passive: true });
      this.visibilityBound = true;
    }
  }

  private maybeUnbindVisibility(): void {
    if (!this.visibilityBound || this.active.size > 0) return;
    const doc = this.win.document;
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    this.visibilityBound = false;
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    const raf = this.win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') return;
    this.lastTs = null;
    this.rafId = raf.call(this.win, this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      const caf = this.win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(this.win, this.rafId);
      }
      this.rafId = null;
    }
    this.lastTs = null;
  }
}

const clocksByWindow = new WeakMap<Window, SharedSpringClock>();

function getClock(win?: Window): SharedSpringClock | null {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!targetWin) return null;
  let clock = clocksByWindow.get(targetWin);
  if (!clock) {
    clock = new SharedSpringClock(targetWin);
    clocksByWindow.set(targetWin, clock);
  }
  return clock;
}

/**
 * Suspends or resumes all active continuous springs bound to `win` (for `PerfGovernor` integration).
 */
export function setGlobalSpringClockSuspended(suspended: boolean, win?: Window): void {
  const clock = getClock(win);
  clock?.setSuspended(suspended);
}

/**
 * Returns live diagnostic stats for the shared spring `rAF` clock (0 active & not running at rest).
 */
export function getSpringClockStats(win?: Window): { activeSprings: number; rafRunning: boolean } {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!targetWin) {
    return { activeSprings: 0, rafRunning: false };
  }
  const clock = clocksByWindow.get(targetWin);
  return {
    activeSprings: clock?.getActiveCount() ?? 0,
    rafRunning: clock?.isRunning() ?? false,
  };
}

/**
 * Continuous 1D zero-overshoot critically-damped spring value with automatic `0 FPS` sleep.
 */
export class SpringValue {
  private value: number;
  private target: number;
  private velocity = 0;
  private perceptualMs: number;
  private dampingRatio: number;
  private readonly precision: number;
  private readonly velocityPrecision: number;
  private motionTier: MotionTier;
  private readonly clock: SharedSpringClock | null;
  private readonly subscribers = new Set<(value: number, velocity: number, settled: boolean) => void>();
  private disposed = false;

  private readonly driver: ActiveSpringDriver = {
    step: (dtSec) => this.step(dtSec),
    onPause: () => {
      // Snap cleanly on hidden/suspend if very close to rest; otherwise hold state cleanly.
      if (this.isSettled()) {
        this.value = this.target;
        this.velocity = 0;
      }
    },
  };

  public constructor(options: SpringValueOptions = {}) {
    const initial =
      typeof options.initial === 'number' && Number.isFinite(options.initial) ? options.initial : 0;
    this.value = initial;
    this.target = initial;
    this.perceptualMs = sanitizePerceptualMs(options.perceptualMs ?? 170);
    this.dampingRatio = sanitizeDampingRatio(options.dampingRatio);
    this.precision =
      typeof options.precision === 'number' && Number.isFinite(options.precision) && options.precision > 0
        ? options.precision
        : 0.05;
    this.velocityPrecision =
      typeof options.velocityPrecision === 'number' &&
      Number.isFinite(options.velocityPrecision) &&
      options.velocityPrecision > 0
        ? options.velocityPrecision
        : 0.5;
    this.motionTier = options.motionTier ?? 'precision';
    this.clock = getClock(options.window);
    if (options.onUpdate) {
      this.subscribers.add(options.onUpdate);
    }
  }

  public get(): number {
    return this.value;
  }

  public getTarget(): number {
    return this.target;
  }

  public getVelocity(): number {
    return this.velocity;
  }

  public isSettled(): boolean {
    return (
      Math.abs(this.value - this.target) <= this.precision &&
      Math.abs(this.velocity) <= this.velocityPrecision
    );
  }

  public setMotionTier(tier: MotionTier): void {
    if (this.disposed) return;
    this.motionTier = tier;
    if (tier !== 'precision' && !this.isSettled()) {
      this.snap(this.target);
    }
  }

  public configure(options: { perceptualMs?: number; dampingRatio?: number }): void {
    if (this.disposed) return;
    if (options.perceptualMs !== undefined) {
      this.perceptualMs = sanitizePerceptualMs(options.perceptualMs);
    }
    if (options.dampingRatio !== undefined) {
      this.dampingRatio = sanitizeDampingRatio(options.dampingRatio);
    }
  }

  /**
   * Immediately snaps value & target with zero velocity and stops any active `rAF`.
   */
  public snap(next: number): void {
    if (this.disposed || !Number.isFinite(next)) return;
    this.value = next;
    this.target = next;
    this.velocity = 0;
    this.clock?.unregister(this.driver);
    this.emit(true);
  }

  /**
   * Sets a new target, preserving current velocity (clamped to strict zero-overshoot bounds).
   */
  public setTarget(next: number, options?: { initialVelocity?: number }): void {
    if (this.disposed || !Number.isFinite(next)) return;
    this.target = next;

    if (this.motionTier !== 'precision' || !this.clock) {
      this.snap(next);
      return;
    }

    const e0 = this.value - this.target;
    const rawV0 =
      typeof options?.initialVelocity === 'number' && Number.isFinite(options.initialVelocity)
        ? options.initialVelocity
        : this.velocity;
    const omega0 = perceptualMsToOmega(this.perceptualMs);
    this.velocity = clampZeroOvershootVelocity(e0, rawV0, omega0, this.dampingRatio);

    if (this.isSettled()) {
      this.value = this.target;
      this.velocity = 0;
      this.clock.unregister(this.driver);
      this.emit(true);
      return;
    }

    this.clock.register(this.driver);
  }

  /**
   * Advances the spring analytically by `dtSec` (clamped to `<= 32ms` by default unless `rawStep` is true).
   * Returns `true` if still active, `false` once settled.
   */
  public step(dtSec: number): boolean {
    if (this.disposed) return false;
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return !this.isSettled();
    }
    const clampedDt = Math.min(MAX_DT_SEC, Math.max(MIN_DT_SEC, dtSec));
    const e0 = this.value - this.target;
    const nextState = evaluateCriticallyDamped(
      clampedDt,
      e0,
      this.velocity,
      this.perceptualMs,
      this.dampingRatio
    );
    this.value = this.target + nextState.error;
    this.velocity = nextState.velocity;

    if (this.isSettled()) {
      this.value = this.target;
      this.velocity = 0;
      this.emit(true);
      return false;
    }

    this.emit(false);
    return true;
  }

  public subscribe(fn: (value: number, velocity: number, settled: boolean) => void): () => void {
    if (this.disposed) return () => {};
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clock?.unregister(this.driver);
    this.subscribers.clear();
  }

  private emit(settled: boolean): void {
    for (const fn of Array.from(this.subscribers)) {
      fn(this.value, this.velocity, settled);
    }
  }
}

/**
 * Synchronized multi-channel spring group (e.g., 2D smooth caret `(x, y)` or `(x, width)`).
 */
export class SpringGroup<K extends string> {
  private readonly channels: Record<K, SpringValue>;
  private readonly keys: readonly K[];
  private disposed = false;

  public constructor(
    initial: Record<K, number>,
    options: Omit<SpringValueOptions, 'initial' | 'onUpdate'> & {
      onUpdate?: (values: Record<K, number>, allSettled: boolean) => void;
    } = {}
  ) {
    this.keys = Object.keys(initial) as K[];
    const map = {} as Record<K, SpringValue>;
    let notifyQueued = false;

    const flush = () => {
      notifyQueued = false;
      if (this.disposed || !options.onUpdate) return;
      options.onUpdate(this.getValues(), this.isSettled());
    };

    for (const key of this.keys) {
      map[key] = new SpringValue({
        ...options,
        initial: initial[key],
        onUpdate: () => {
          if (this.disposed || !options.onUpdate) return;
          // Emit synchronously when all channels just settled or on first channel update per frame.
          if (!notifyQueued) {
            notifyQueued = true;
            flush();
          }
        },
      });
    }
    this.channels = map;
  }

  public getValues(): Record<K, number> {
    const out = {} as Record<K, number>;
    for (const key of this.keys) {
      out[key] = this.channels[key].get();
    }
    return out;
  }

  public isSettled(): boolean {
    for (const key of this.keys) {
      if (!this.channels[key].isSettled()) return false;
    }
    return true;
  }

  public setMotionTier(tier: MotionTier): void {
    for (const key of this.keys) {
      this.channels[key].setMotionTier(tier);
    }
  }

  public setTargets(next: Partial<Record<K, number>>): void {
    if (this.disposed) return;
    for (const key of this.keys) {
      const val = next[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        this.channels[key].setTarget(val);
      }
    }
  }

  public snap(next: Partial<Record<K, number>>): void {
    if (this.disposed) return;
    for (const key of this.keys) {
      const val = next[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        this.channels[key].snap(val);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const key of this.keys) {
      this.channels[key].dispose();
    }
  }
}
