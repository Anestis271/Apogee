/**
 * Zero-Overshoot Critically-Damped Spring Physics & CSS `linear()` Compiler
 *
 * Clean-room MIT analytical solver parameterized by Apple perceptual duration
 * (`omega0 = 2 * pi / perceptualDurationSec`, damping ratio `zeta >= 1.0`, bounce = 0).
 *
 * Mathematical guarantees:
 * - Strictly zero overshoot (`zeta >= 1.0`): from rest (`v0 = 0`), normalized response
 *   `p(t) = 1 - (1 + omega0 * t) * exp(-omega0 * t)` is strictly monotonic in `[0, 1]`.
 * - Velocity-preserving mid-flight interruption: incoming velocity pointing toward the
 *   target is clamped to `<= 0.95 * omega0 * |e0|`, mathematically preventing target
 *   crossing even under rapid input spam or high-speed drag release.
 * - Compiles to compact, RDP-simplified native CSS `linear(...)` timing strings for
 *   zero-rAF compositor & WAAPI playback.
 */

export interface SpringState {
  /** Signed displacement `x(t) - target`. */
  readonly error: number;
  /** Instantaneous velocity `dx/dt` in units per second. */
  readonly velocity: number;
}

export interface SpringSamplePoint {
  /** Normalized time in `[0, 1]`. */
  readonly t: number;
  /** Normalized output progress (`0` at `t=0`, `1` at `t=1`, never `> 1`). */
  readonly y: number;
}

export interface CompileSpringLinearOptions {
  /** Apple perceptual duration in ms (time to reach ~98.6% at zeta=1). */
  perceptualMs: number;
  /** Damping ratio (clamped strictly to `>= 1.0`; default `1.0` = critically damped). */
  dampingRatio?: number;
  /**
   * Optional normalized initial velocity (progress units / sec) when retargeting mid-flight.
   * Positive moves toward target (`1`), negative moves away from target (reversal).
   * Default `0`.
   */
  initialVelocityNorm?: number;
  /**
   * Maximum allowed turnaround dip below `0` during a mid-flight reversal (`initialVelocityNorm < 0`).
   * Default `0.035` (at most 3.5% braking arc before gliding cleanly to `1` with zero target overshoot).
   * Set to `0` to clamp reversal velocity to `0` (strictly `[0, 1]` bounds).
   */
  maxReversalDip?: number;
  /** Optional explicit settling duration in ms (overrides auto-computed settling time). */
  durationMs?: number;
  /** Convergence residual threshold for auto-computed settling duration (default `0.002`). */
  settlingThreshold?: number;
  /** Ramer-Douglas-Peucker simplification tolerance (default `0.0012`). */
  rdpTolerance?: number;
}

export interface CompiledLinearSpring {
  readonly easing: string;
  readonly durationMs: number;
  readonly perceptualMs: number;
  readonly dampingRatio: number;
  readonly points: readonly SpringSamplePoint[];
}

export type SpringPresetName = 'press' | 'snappy' | 'morph' | 'smooth';
export type CubicPresetName = 'micro' | 'exitFast' | 'exitPanel';

const TWO_PI = Math.PI * 2;
const MIN_PERCEPTUAL_MS = 20;
const MAX_PERCEPTUAL_MS = 2000;
const MAX_DAMPING_RATIO = 4.0;
const INWARD_VELOCITY_SAFETY = 0.95;

function sanitizeFinite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function sanitizePerceptualMs(perceptualMs: number): number {
  const clean = sanitizeFinite(perceptualMs, 170);
  return Math.min(MAX_PERCEPTUAL_MS, Math.max(MIN_PERCEPTUAL_MS, clean));
}

export function sanitizeDampingRatio(dampingRatio?: number): number {
  const clean = sanitizeFinite(dampingRatio, 1.0);
  return Math.min(MAX_DAMPING_RATIO, Math.max(1.0, clean));
}

export function perceptualMsToOmega(perceptualMs: number): number {
  return TWO_PI / (sanitizePerceptualMs(perceptualMs) / 1000);
}

/**
 * Clamps initial velocity `v0` (units/sec) for displacement error `e0 = x0 - target`
 * so the subsequent `zeta >= 1.0` trajectory can NEVER cross `e(t) = 0` (strict zero overshoot).
 */
export function clampZeroOvershootVelocity(
  e0: number,
  v0: number,
  omega0: number,
  dampingRatio = 1.0
): number {
  if (!Number.isFinite(e0) || !Number.isFinite(v0) || !Number.isFinite(omega0) || omega0 <= 0) {
    return 0;
  }
  const absE = Math.abs(e0);
  if (absE <= 1e-9) {
    return 0;
  }
  const zeta = sanitizeDampingRatio(dampingRatio);
  // Moving toward target (`e0` and `v0` have opposite signs):
  // Exact zero-crossing bound for zeta = 1 is |v0| <= omega0 * |e0|;
  // for zeta > 1 it is |v0| <= omega0 * (zeta + sqrt(zeta^2 - 1)) * |e0|.
  if (e0 * v0 < 0) {
    const maxInward = INWARD_VELOCITY_SAFETY * omega0 * absE;
    if (Math.abs(v0) > maxInward) {
      return Math.sign(v0) * maxInward;
    }
    return v0;
  }
  // Moving away from target (reversal): cannot ever cross target (`e = 0`).
  // Bound runaway velocities to prevent excessive travel away from target.
  const maxReversal = 3.5 * omega0 * zeta * absE;
  if (Math.abs(v0) > maxReversal) {
    return Math.sign(v0) * maxReversal;
  }
  return v0;
}

/**
 * Closed-form analytical evaluation of a zero-overshoot (`zeta >= 1.0`) spring at time `tSec >= 0`.
 * Automatically applies zero-overshoot velocity clamping so caller inputs can never induce overshoot.
 */
export function evaluateCriticallyDamped(
  tSec: number,
  e0: number,
  v0: number,
  perceptualMs: number,
  dampingRatio = 1.0
): SpringState {
  if (!Number.isFinite(e0)) {
    return { error: 0, velocity: 0 };
  }
  const safeV0 = Number.isFinite(v0) ? v0 : 0;
  const omega0 = perceptualMsToOmega(perceptualMs);
  const zeta = sanitizeDampingRatio(dampingRatio);
  const clampedV0 = clampZeroOvershootVelocity(e0, safeV0, omega0, zeta);

  if (!Number.isFinite(tSec) || tSec <= 0) {
    return { error: e0, velocity: clampedV0 };
  }

  if (zeta <= 1.0001) {
    const b = clampedV0 + omega0 * e0;
    const decay = Math.exp(-omega0 * tSec);
    if (decay <= 1e-12) {
      return { error: 0, velocity: 0 };
    }
    const err = (e0 + b * tSec) * decay;
    const vel = (clampedV0 - omega0 * b * tSec) * decay;
    return {
      error: err === 0 ? 0 : err,
      velocity: vel === 0 ? 0 : vel,
    };
  }

  // Overdamped closed-form (`zeta > 1`): two real negative roots r1 > r2
  const rootDisc = Math.sqrt(zeta * zeta - 1);
  const r1 = -omega0 * (zeta - rootDisc);
  const r2 = -omega0 * (zeta + rootDisc);
  const c1 = (clampedV0 - r2 * e0) / (r1 - r2);
  const c2 = e0 - c1;
  const exp1 = Math.exp(r1 * tSec);
  const exp2 = Math.exp(r2 * tSec);
  const err = c1 * exp1 + c2 * exp2;
  const vel = c1 * r1 * exp1 + c2 * r2 * exp2;
  return {
    error: err === 0 ? 0 : err,
    velocity: vel === 0 ? 0 : vel,
  };
}

/**
 * Computes the physical settling duration (ms) at which a normalized spring (`e0 = -1`)
 * settles within `threshold` of rest (`1.0`).
 */
export function computeSettlingDurationMs(
  perceptualMs: number,
  options: {
    dampingRatio?: number;
    initialVelocityNorm?: number;
    threshold?: number;
  } = {}
): number {
  const safePerceptual = sanitizePerceptualMs(perceptualMs);
  const zeta = sanitizeDampingRatio(options.dampingRatio);
  const omega0 = perceptualMsToOmega(safePerceptual);
  const threshold = Math.min(0.05, Math.max(0.0005, sanitizeFinite(options.threshold, 0.002)));
  const rawV0 = sanitizeFinite(options.initialVelocityNorm, 0);

  // Fast canonical path for rest start at critical damping (`zeta = 1`, `v0 = 0`, `threshold = 0.002`)
  if (zeta <= 1.0001 && Math.abs(rawV0) <= 1e-6 && Math.abs(threshold - 0.002) <= 1e-6) {
    return Math.round(safePerceptual * 1.35);
  }

  const minMs = Math.max(40, Math.round(safePerceptual * 0.9));
  const maxMs = Math.min(4000, Math.round(safePerceptual * (2.4 * zeta)));
  const stepMs = 4;
  for (let ms = minMs; ms <= maxMs; ms += stepMs) {
    const state = evaluateCriticallyDamped(ms / 1000, -1, rawV0, safePerceptual, zeta);
    if (Math.abs(state.error) <= threshold && Math.abs(state.velocity) / omega0 <= threshold * 1.6) {
      return ms;
    }
  }
  return maxMs;
}

/**
 * Computes maximum negative reversal velocity (in normalized units/sec) whose turnaround dip
 * below `y = 0` never exceeds `maxDip` (`>= 0`).
 *
 * At `zeta = 1`, for `e0 = -1` and `v0 = -u` (`u > 0`), peak dip occurs at `t* = u / (omega0 * (u + omega0))`
 * with magnitude `dip(u) = (u / omega0) * exp(-u / (u + omega0))`.
 */
function capReversalVelocityForDip(v0Neg: number, omega0: number, maxDip: number): number {
  if (v0Neg >= 0) return v0Neg;
  if (maxDip <= 1e-6) return 0;
  const target = maxDip;
  // Binary search u = |v0| / omega0 such that u * exp(-u / (u + 1)) <= target
  const currentRatio = -v0Neg / omega0;
  const evalDip = (u: number): number => u * Math.exp(-u / (u + 1));
  if (evalDip(currentRatio) <= target) {
    return v0Neg;
  }
  let lo = 0;
  let hi = Math.max(0.01, currentRatio);
  for (let i = 0; i < 24; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (evalDip(mid) <= target) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return -(lo * omega0);
}

function perpendicularDistance(
  p: SpringSamplePoint,
  a: SpringSamplePoint,
  b: SpringSamplePoint
): number {
  const dx = b.t - a.t;
  const dy = b.y - a.y;
  const denom = Math.hypot(dx, dy);
  if (denom <= 1e-12) {
    return Math.hypot(p.t - a.t, p.y - a.y);
  }
  return Math.abs(dy * p.t - dx * p.y + b.t * a.y - b.y * a.t) / denom;
}

function simplifyRdp(
  points: readonly SpringSamplePoint[],
  tolerance: number
): SpringSamplePoint[] {
  if (points.length <= 2) {
    return [...points];
  }
  let maxDist = -1;
  let splitIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];
  for (let i = 1; i < points.length - 1; i += 1) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > tolerance) {
    const left = simplifyRdp(points.slice(0, splitIdx + 1), tolerance);
    const right = simplifyRdp(points.slice(splitIdx), tolerance);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function formatNum(value: number, decimals = 4): string {
  if (Math.abs(value) < 0.00005) return '0';
  if (Math.abs(value - 1) < 0.00005) return '1';
  return Number(value.toFixed(decimals)).toString();
}

function formatPct(t: number): string {
  return `${Number((t * 100).toFixed(2))}%`;
}

/**
 * Compiles a zero-overshoot (`zeta >= 1.0`) analytical spring into a compact native CSS
 * `linear(...)` timing function with exact `0` start, exact `1` end, and guaranteed `y <= 1.0`.
 */
export function compileSpringLinear(options: CompileSpringLinearOptions): CompiledLinearSpring {
  const perceptualMs = sanitizePerceptualMs(options.perceptualMs);
  const dampingRatio = sanitizeDampingRatio(options.dampingRatio);
  const omega0 = perceptualMsToOmega(perceptualMs);
  const maxReversalDip = Math.min(0.1, Math.max(0, sanitizeFinite(options.maxReversalDip, 0.035)));

  let v0 = sanitizeFinite(options.initialVelocityNorm, 0);
  v0 = clampZeroOvershootVelocity(-1, v0, omega0, dampingRatio);
  if (v0 < 0) {
    v0 = capReversalVelocityForDip(v0, omega0, maxReversalDip);
  }

  const durationMs =
    typeof options.durationMs === 'number' && Number.isFinite(options.durationMs)
      ? Math.max(40, Math.min(4000, Math.round(options.durationMs)))
      : computeSettlingDurationMs(perceptualMs, {
          dampingRatio,
          initialVelocityNorm: v0,
          threshold: options.settlingThreshold,
        });

  const durationSec = durationMs / 1000;
  const endState = evaluateCriticallyDamped(durationSec, -1, v0, perceptualMs, dampingRatio);
  const endProgress = 1 + endState.error;
  const normScale = endProgress > 0.1 ? 1 / endProgress : 1;
  const monotonic = v0 >= 0;

  const sampleCount = 144;
  const dense: SpringSamplePoint[] = new Array(sampleCount + 1);
  let prevY = 0;

  for (let i = 0; i <= sampleCount; i += 1) {
    const t = i / sampleCount;
    if (i === 0) {
      dense[i] = { t: 0, y: 0 };
      prevY = 0;
      continue;
    }
    if (i === sampleCount) {
      dense[i] = { t: 1, y: 1 };
      prevY = 1;
      continue;
    }
    const s = evaluateCriticallyDamped(t * durationSec, -1, v0, perceptualMs, dampingRatio);
    let y = (1 + s.error) * normScale;
    // Enforce hard zero-overshoot ceiling (and strict monotonicity when v0 >= 0).
    if (y > 1) y = 1;
    if (monotonic) {
      if (y < prevY) y = prevY;
    } else if (y < -maxReversalDip) {
      y = -maxReversalDip;
    }
    dense[i] = { t, y };
    prevY = y;
  }

  const rdpTol = Math.min(0.01, Math.max(0.0004, sanitizeFinite(options.rdpTolerance, 0.0012)));
  const simplified = simplifyRdp(dense, rdpTol);

  const stops: string[] = [];
  for (let i = 0; i < simplified.length; i += 1) {
    const pt = simplified[i];
    if (i === 0) {
      stops.push('0');
    } else if (i === simplified.length - 1) {
      stops.push('1');
    } else {
      stops.push(`${formatNum(pt.y)} ${formatPct(pt.t)}`);
    }
  }

  return {
    easing: `linear(${stops.join(', ')})`,
    durationMs,
    perceptualMs,
    dampingRatio,
    points: simplified,
  };
}

/**
 * Canonical Apogee zero-overshoot critically-damped (`zeta = 1.0`) spring presets.
 * All presets are deterministically pre-compiled at module evaluation with zero external deps.
 */
export const SPRING_PRESETS: Readonly<Record<SpringPresetName, CompiledLinearSpring>> = Object.freeze({
  press: compileSpringLinear({ perceptualMs: 140, durationMs: 190 }),
  snappy: compileSpringLinear({ perceptualMs: 170, durationMs: 230 }),
  morph: compileSpringLinear({ perceptualMs: 210, durationMs: 280 }),
  smooth: compileSpringLinear({ perceptualMs: 240, durationMs: 320 }),
});

export interface CubicPreset {
  readonly easing: string;
  readonly durationMs: number;
}

/**
 * Non-spring monotonic deceleration & micro-feedback curves (strictly zero overshoot).
 */
export const CUBIC_PRESETS: Readonly<Record<CubicPresetName, CubicPreset>> = Object.freeze({
  micro: { easing: 'cubic-bezier(0.2, 0, 0, 1)', durationMs: 110 },
  exitFast: { easing: 'cubic-bezier(0.32, 0, 0.24, 1)', durationMs: 115 },
  exitPanel: { easing: 'cubic-bezier(0.32, 0, 0.24, 1)', durationMs: 165 },
});

export const REDUCED_FADE_MS = 120;
export const STAGGER_STEP_MS = 18;
export const STAGGER_CAP_MS = 90;
