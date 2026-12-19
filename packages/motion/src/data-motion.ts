import type { MotionTier } from '@apogee/protocol';
import { SpringGroup, SpringValue } from './driver';
import { SPRING_PRESETS, STAGGER_CAP_MS, STAGGER_STEP_MS, type SpringPresetName } from './spring';

/**
 * Precision Data & Text Motion Helpers:
 * - `computeStaggerDelayMs`: Capped micro-stagger (18ms step, 90ms hard cap; 0ms in reduced/off).
 * - `createAnimatedNumber`: Tabular-nums zero-overshoot spring numeric interpolator (0 FPS idle).
 * - `createSmoothCaretFollower`: 2D critically-damped `(x, y)` caret follower for M3 Smooth Caret.
 */

export interface StaggerOptions {
  /** Per-item stagger step in ms (default `18`). */
  stepMs?: number;
  /** Maximum total stagger delay cap in ms (default `90`). */
  capMs?: number;
  /** Effective motion tier (`reduced` and `off` always return `0`). */
  motionTier?: MotionTier;
}

/**
 * Deterministic capped stagger delay (ms) for newly mounted finite lists/rows.
 * Never exceeds `capMs` (default `90ms`) regardless of list length.
 */
export function computeStaggerDelayMs(index: number, options: StaggerOptions = {}): number {
  if (options.motionTier && options.motionTier !== 'precision') {
    return 0;
  }
  if (!Number.isFinite(index) || index <= 0) {
    return 0;
  }
  const stepMs =
    typeof options.stepMs === 'number' && Number.isFinite(options.stepMs)
      ? Math.max(0, options.stepMs)
      : STAGGER_STEP_MS;
  const capMs =
    typeof options.capMs === 'number' && Number.isFinite(options.capMs)
      ? Math.max(0, options.capMs)
      : STAGGER_CAP_MS;
  return Math.min(capMs, Math.floor(index) * stepMs);
}

export interface AnimatedNumberOptions {
  initial?: number;
  decimals?: number;
  preset?: SpringPresetName;
  motionTier?: MotionTier;
  format?: (value: number) => string;
  window?: Window;
  onUpdate: (formatted: string, raw: number, settled: boolean) => void;
}

export interface AnimatedNumberHandle {
  getValue(): number;
  setTarget(next: number): void;
  snap(next: number): void;
  setMotionTier(tier: MotionTier): void;
  dispose(): void;
}

export function createAnimatedNumber(options: AnimatedNumberOptions): AnimatedNumberHandle {
  const decimals =
    typeof options.decimals === 'number' && Number.isFinite(options.decimals)
      ? Math.min(6, Math.max(0, Math.round(options.decimals)))
      : 0;
  const precision = Math.pow(10, -(decimals + 1)) * 0.5;
  const preset = SPRING_PRESETS[options.preset ?? 'snappy'];
  const formatter =
    options.format ?? ((v: number) => (decimals > 0 ? v.toFixed(decimals) : String(Math.round(v))));

  let lastEmittedText: string | null = null;

  const spring = new SpringValue({
    initial: options.initial ?? 0,
    perceptualMs: preset.perceptualMs,
    precision,
    velocityPrecision: precision * 10,
    motionTier: options.motionTier ?? 'precision',
    window: options.window,
    onUpdate: (raw, _vel, settled) => {
      const displayVal = settled ? spring.getTarget() : raw;
      const text = formatter(displayVal);
      if (text !== lastEmittedText || settled) {
        lastEmittedText = text;
        options.onUpdate(text, displayVal, settled);
      }
    },
  });

  return {
    getValue: () => spring.get(),
    setTarget: (next: number) => spring.setTarget(next),
    snap: (next: number) => spring.snap(next),
    setMotionTier: (tier: MotionTier) => spring.setMotionTier(tier),
    dispose: () => spring.dispose(),
  };
}

export interface SmoothCaretFollowerOptions {
  initialX?: number;
  initialY?: number;
  /** Jumps larger than this vertical distance snap immediately (e.g. route/conversation change). Default `140`. */
  snapJumpPx?: number;
  motionTier?: MotionTier;
  window?: Window;
  onUpdate: (x: number, y: number, settled: boolean) => void;
}

export interface SmoothCaretFollowerHandle {
  moveTo(x: number, y: number, instant?: boolean): void;
  setMotionTier(tier: MotionTier): void;
  dispose(): void;
}

export function createSmoothCaretFollower(
  options: SmoothCaretFollowerOptions
): SmoothCaretFollowerHandle {
  const snapJumpPx =
    typeof options.snapJumpPx === 'number' && Number.isFinite(options.snapJumpPx)
      ? Math.max(16, options.snapJumpPx)
      : 140;

  let seeded =
    typeof options.initialX === 'number' &&
    Number.isFinite(options.initialX) &&
    typeof options.initialY === 'number' &&
    Number.isFinite(options.initialY);

  const group = new SpringGroup(
    { x: options.initialX ?? 0, y: options.initialY ?? 0 },
    {
      perceptualMs: SPRING_PRESETS.press.perceptualMs,
      precision: 0.25,
      velocityPrecision: 2.0,
      motionTier: options.motionTier ?? 'precision',
      window: options.window,
      onUpdate: (vals, settled) => {
        options.onUpdate(vals.x, vals.y, settled);
      },
    }
  );

  return {
    moveTo: (x: number, y: number, instant = false) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const cur = group.getValues();
      const shouldSnap = instant || !seeded || Math.abs(y - cur.y) > snapJumpPx;
      seeded = true;
      if (shouldSnap) {
        group.snap({ x, y });
      } else {
        group.setTargets({ x, y });
      }
    },
    setMotionTier: (tier: MotionTier) => group.setMotionTier(tier),
    dispose: () => group.dispose(),
  };
}
