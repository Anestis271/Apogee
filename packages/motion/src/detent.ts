import type { MotionTier } from '@apogee/protocol';
import { SpringValue } from './driver';
import { SPRING_PRESETS } from './spring';

/**
 * Magnetic Detent Field & Tactile Slider Snap Physics.
 *
 * Ready for Milestone 3 Reasoning Effort Detent Slider and future precision dials:
 * - Inside `magnetRadius` of any discrete stop, pulls the visual indicator smoothly toward
 *   the stop with a strictly monotonic, symmetric smoothstep/power potential well (zero
 *   reordering, zero discontinuity at boundary).
 * - On drag release or preset click, glides cleanly into the stop via a critically-damped
 *   zero-overshoot spring (`0 FPS` auto-sleep upon arrival).
 */

export interface MagneticDetentOptions {
  /** Radius around each stop in the same units as `rawPos` (default `0.08` for normalized `[0,1]`). */
  magnetRadius?: number;
  /**
   * Pull strength in `[0, 1]` (default `0.78`).
   * At `1`, position locks dead-flat inside a small inner core; `< 1` leaves subtle tactile yield.
   */
  strength?: number;
  /** Inner snap threshold ratio within `magnetRadius` where `snappedIndex` engages (default `0.55`). */
  snapThresholdRatio?: number;
}

export interface MagneticDetentResult {
  /** Magnetically sculpted position (always monotonic with `rawPos` when stops are separated). */
  readonly position: number;
  /** Index of the engaged stop (`null` when outside every stop's snap core). */
  readonly snappedIndex: number | null;
  /** Normalized attraction strength `[0, 1]` (1 at exact stop center, 0 outside `magnetRadius`). */
  readonly pullFactor: number;
}

export function evaluateMagneticDetent(
  rawPos: number,
  stops: readonly number[],
  options: MagneticDetentOptions = {}
): MagneticDetentResult {
  if (!Number.isFinite(rawPos)) {
    return { position: 0, snappedIndex: null, pullFactor: 0 };
  }
  if (!stops || stops.length === 0) {
    return { position: rawPos, snappedIndex: null, pullFactor: 0 };
  }

  const radius =
    typeof options.magnetRadius === 'number' && Number.isFinite(options.magnetRadius)
      ? Math.max(0, options.magnetRadius)
      : 0.08;
  const strength =
    typeof options.strength === 'number' && Number.isFinite(options.strength)
      ? Math.min(1, Math.max(0, options.strength))
      : 0.78;
  const snapRatio =
    typeof options.snapThresholdRatio === 'number' && Number.isFinite(options.snapThresholdRatio)
      ? Math.min(1, Math.max(0, options.snapThresholdRatio))
      : 0.55;

  let nearestIdx = -1;
  let nearestDist = Infinity;
  let nearestStop = rawPos;

  for (let i = 0; i < stops.length; i += 1) {
    const s = stops[i];
    if (!Number.isFinite(s)) continue;
    const d = Math.abs(rawPos - s);
    if (d < nearestDist) {
      nearestDist = d;
      nearestIdx = i;
      nearestStop = s;
    }
  }

  if (nearestIdx < 0 || radius <= 1e-9 || nearestDist >= radius) {
    return { position: rawPos, snappedIndex: null, pullFactor: 0 };
  }

  // Normalized radial distance u in [0, 1] from stop center to magnet edge
  const u = nearestDist / radius;
  // Smooth C1 boundary warp: f(u) = (1 - strength) * u + strength * u^3
  // Derivative f'(u) = (1 - strength) + 3 * strength * u^2 >= 0 everywhere -> strictly monotonic!
  // At u = 0 -> 0; at u = 1 -> 1 (continuous with outside field, zero edge jump!).
  const warpedU = (1 - strength) * u + strength * u * u * u;
  const signedDelta = rawPos - nearestStop;
  const position = nearestStop + Math.sign(signedDelta) * warpedU * radius;
  const pullFactor = 1 - u * u * (3 - 2 * u); // smoothstep falloff: 1 at center, 0 at edge
  const snappedIndex = u <= snapRatio ? nearestIdx : null;

  return { position, snappedIndex, pullFactor };
}

export interface DetentSpringOptions {
  stops: readonly number[];
  initialIndex?: number;
  motionTier?: MotionTier;
  window?: Window;
  onUpdate?: (position: number, settled: boolean) => void;
}

export interface DetentSpringHandle {
  getPosition(): number;
  getNearestStopIndex(): number;
  /** Tracks live pointer drag directly without lag (or through magnetic detent). */
  setImmediate(position: number): void;
  /** Springs smoothly to `stopIndex` with zero overshoot (inheriting optional release velocity). */
  snapToStop(stopIndex: number, releaseVelocity?: number): void;
  setMotionTier(tier: MotionTier): void;
  dispose(): void;
}

export function createDetentSpring(options: DetentSpringOptions): DetentSpringHandle {
  const stops = options.stops.filter((s) => Number.isFinite(s));
  const safeIdx = Math.min(Math.max(0, options.initialIndex ?? 0), Math.max(0, stops.length - 1));
  const initialPos = stops[safeIdx] ?? 0;

  const spring = new SpringValue({
    initial: initialPos,
    perceptualMs: SPRING_PRESETS.press.perceptualMs,
    precision: 0.001,
    velocityPrecision: 0.01,
    motionTier: options.motionTier ?? 'precision',
    window: options.window,
    onUpdate: (val, _vel, settled) => {
      options.onUpdate?.(val, settled);
    },
  });

  const getNearestStopIndex = (): number => {
    if (stops.length === 0) return -1;
    const cur = spring.get();
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < stops.length; i += 1) {
      const d = Math.abs(cur - stops[i]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  return {
    getPosition: () => spring.get(),
    getNearestStopIndex,
    setImmediate: (pos: number) => spring.snap(pos),
    snapToStop: (stopIndex: number, releaseVelocity?: number) => {
      if (stops.length === 0) return;
      const clampedIdx = Math.min(stops.length - 1, Math.max(0, Math.round(stopIndex)));
      spring.setTarget(stops[clampedIdx], { initialVelocity: releaseVelocity });
    },
    setMotionTier: (tier: MotionTier) => spring.setMotionTier(tier),
    dispose: () => spring.dispose(),
  };
}
