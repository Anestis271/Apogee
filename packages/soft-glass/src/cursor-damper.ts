/**
 * Shared exponentially damped 3D point-light cursor & asymmetric attack/release envelope
 * controller used by BOTH `GlassPointLightEngine` (Tier-2 SVG / Plane 3) and
 * `GpuGlassCompositor` (Tier-1 WebGL2) so adjacent surfaces exhibit identical point-light
 * motion feel and strict 0-FPS idle convergence.
 */

export const CURSOR_DAMPER_CONSTANTS = Object.freeze({
  /** Exponential attack rate (s^-1) when pointer enters viewport (`0 -> 1`). */
  envelopeAttackRate: 14,
  /** Exponential release rate (s^-1) when pointer leaves viewport (`1 -> 0`). */
  envelopeReleaseRate: 9,
  /** Euclidean position convergence snap threshold in CSS px. */
  positionSnapEpsPx: 0.08,
  /** Intensity envelope convergence snap threshold. */
  envelopeSnapEps: 0.002,
  /** Minimum clamped position damping rate (s^-1). */
  minDamping: 1,
  /** Maximum clamped position damping rate (s^-1). */
  maxDamping: 80,
  /** Minimum step delta-time in seconds (guards zero/negative timestamp jitter). */
  minDtSec: 0.0005,
  /** Maximum step delta-time in seconds (guards tab-suspension jumps). */
  maxDtSec: 0.1,
  /** Fallback frame duration in milliseconds when timestamps span epochs. */
  defaultFrameMs: 16,
});

export interface DampedCursorStepResult {
  /** True while position or envelope has not yet converged to target. */
  readonly animating: boolean;
  /** True when `targetEnvelope === 0` and the damped envelope has settled to `0`. */
  readonly fadedOut: boolean;
  /** True when the state changed during this step (including final exact-target snap). */
  readonly changed: boolean;
  /** True when this step snapped current values onto exact targets. */
  readonly snapped: boolean;
  /** Current damped cursor X in CSS px. */
  readonly x: number;
  /** Current damped cursor Y in CSS px. */
  readonly y: number;
  /** Current damped intensity envelope in `[0, 1]`. */
  readonly envelope: number;
}

export interface DampedCursorSetResult {
  /** True if the call was accepted (valid finite coordinates or valid outside signal). */
  readonly accepted: boolean;
  /** True if target coordinates or inside/outside state changed from prior target. */
  readonly targetChanged: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export class DampedCursorController {
  private _hasCursor = false;
  private _targetX = 0;
  private _targetY = 0;
  private _currentX = 0;
  private _currentY = 0;
  private _targetEnvelope = 0;
  private _envelope = 0;
  private _lastFrameTs = 0;
  private _hasPrevFrameTs = false;

  public get hasCursor(): boolean {
    return this._hasCursor;
  }

  public get targetX(): number {
    return this._targetX;
  }

  public get targetY(): number {
    return this._targetY;
  }

  public get x(): number {
    return this._currentX;
  }

  public get y(): number {
    return this._currentY;
  }

  public get targetEnvelope(): number {
    return this._targetEnvelope;
  }

  public get envelope(): number {
    return this._envelope;
  }

  public get isInside(): boolean {
    return this._targetEnvelope > 0;
  }

  /** True when both position and intensity envelope have converged within snap thresholds. */
  public get isSettled(): boolean {
    if (!this._hasCursor && this._targetEnvelope === 0 && this._envelope === 0) {
      return true;
    }
    const envSettled =
      Math.abs(this._targetEnvelope - this._envelope) <
      CURSOR_DAMPER_CONSTANTS.envelopeSnapEps;
    if (!envSettled) {
      return false;
    }
    if (this._targetEnvelope === 0 && this._envelope <= CURSOR_DAMPER_CONSTANTS.envelopeSnapEps) {
      return true;
    }
    return (
      Math.hypot(this._targetX - this._currentX, this._targetY - this._currentY) <
      CURSOR_DAMPER_CONSTANTS.positionSnapEpsPx
    );
  }

  /**
   * Marks the start of a rAF animation burst so the first frame uses elapsed time since start
   * (or `16ms` if the rAF clock uses a different epoch than `performance.now()`).
   */
  public markLoopStart(nowMs: number): void {
    this._lastFrameTs = Number.isFinite(nowMs) ? nowMs : 0;
    this._hasPrevFrameTs = false;
  }

  /**
   * Advances the internal frame clock and returns `{ rawDtSec, dtSec, frameElapsedMs }`.
   */
  public advanceClock(nowMs: number): {
    frameElapsedMs: number;
    rawDtSec: number;
    dtSec: number;
  } {
    const safeNow = Number.isFinite(nowMs) ? nowMs : this._lastFrameTs + CURSOR_DAMPER_CONSTANTS.defaultFrameMs;
    let frameElapsedMs: number;
    if (!this._hasPrevFrameTs) {
      this._hasPrevFrameTs = true;
      const diff = safeNow - this._lastFrameTs;
      frameElapsedMs = diff >= 0 && diff <= 1000 ? diff : CURSOR_DAMPER_CONSTANTS.defaultFrameMs;
    } else {
      frameElapsedMs = Math.max(0, safeNow - this._lastFrameTs);
    }
    this._lastFrameTs = safeNow;
    const rawDtSec = Math.max(CURSOR_DAMPER_CONSTANTS.minDtSec, frameElapsedMs / 1000);
    const dtSec = Math.min(rawDtSec, CURSOR_DAMPER_CONSTANTS.maxDtSec);
    return { frameElapsedMs, rawDtSec, dtSec };
  }

  /**
   * Updates the target cursor coordinates and viewport presence state.
   *
   * - Finite `(x, y)` updates target coordinates; when the cursor was not yet initialized,
   *   `immediate === true`, or the light is currently invisible (`insideViewport && envelope <= 0.001`,
   *   covering both full fade-out re-entry and post-suspend `forceZeroEnvelope()` resume),
   *   `currentX/Y` snaps immediately to `(x, y)` so the light fades in cleanly under the cursor
   *   rather than streaking from a stale invisible spot.
   * - Non-finite `(x, y)` with `insideViewport === false` gracefully begins fade-out without
   *   poisoning stored coordinates; non-finite `(x, y)` with `insideViewport === true` is rejected.
   */
  public setCursor(
    x: number,
    y: number,
    insideViewport: boolean,
    immediate = false,
    allowImmediateEnvelope = true
  ): DampedCursorSetResult {
    const coordsValid = Number.isFinite(x) && Number.isFinite(y);
    if (!coordsValid) {
      if (!insideViewport) {
        const targetChanged = this._targetEnvelope !== 0;
        this._targetEnvelope = 0;
        if (immediate) {
          this._envelope = 0;
        }
        return { accepted: true, targetChanged };
      }
      return { accepted: false, targetChanged: false };
    }

    const nextTargetEnv = insideViewport ? 1 : 0;
    const targetChanged =
      !this._hasCursor ||
      this._targetEnvelope !== nextTargetEnv ||
      x !== this._targetX ||
      y !== this._targetY;

    this._targetX = x;
    this._targetY = y;
    this._targetEnvelope = nextTargetEnv;

    if (
      !this._hasCursor ||
      immediate ||
      (insideViewport && this._envelope <= 0.001)
    ) {
      this._hasCursor = true;
      this._currentX = x;
      this._currentY = y;
    }

    if (immediate) {
      this._envelope = insideViewport && allowImmediateEnvelope ? 1 : 0;
    }

    return { accepted: true, targetChanged };
  }

  /** Marks pointer as outside viewport without modifying target coordinates. */
  public setOutside(immediate = false): boolean {
    const changed = this._targetEnvelope !== 0 || (immediate && this._envelope !== 0);
    this._targetEnvelope = 0;
    if (immediate) {
      this._envelope = 0;
    }
    return changed;
  }

  /** Immediately zeroes the damped envelope (e.g. when suspended or disabled). */
  public forceZeroEnvelope(): boolean {
    const changed = this._envelope > 0;
    this._envelope = 0;
    this._hasPrevFrameTs = false;
    return changed;
  }

  /**
   * Advances position and asymmetric attack/release envelope by `dtSec` seconds.
   * Snaps cleanly onto exact targets once Euclidean error `< 0.08px` and envelope error `< 0.002`
   * (or fades immediately to `0` once `targetEnvelope === 0 && envelope <= 0.002`).
   */
  public step(dtSec: number, damping: number): DampedCursorStepResult {
    const prevX = this._currentX;
    const prevY = this._currentY;
    const prevEnv = this._envelope;

    const dt = clamp(
      Number.isFinite(dtSec) ? dtSec : CURSOR_DAMPER_CONSTANTS.defaultFrameMs / 1000,
      CURSOR_DAMPER_CONSTANTS.minDtSec,
      CURSOR_DAMPER_CONSTANTS.maxDtSec
    );
    const safeDamping = clamp(
      Number.isFinite(damping) ? damping : 18,
      CURSOR_DAMPER_CONSTANTS.minDamping,
      CURSOR_DAMPER_CONSTANTS.maxDamping
    );

    const alpha = 1 - Math.exp(-safeDamping * dt);
    this._currentX += (this._targetX - this._currentX) * alpha;
    this._currentY += (this._targetY - this._currentY) * alpha;

    const envRate =
      this._targetEnvelope > this._envelope
        ? CURSOR_DAMPER_CONSTANTS.envelopeAttackRate
        : CURSOR_DAMPER_CONSTANTS.envelopeReleaseRate;
    const envAlpha = 1 - Math.exp(-envRate * dt);
    this._envelope += (this._targetEnvelope - this._envelope) * envAlpha;

    if (this._targetEnvelope === 0 && this._envelope <= CURSOR_DAMPER_CONSTANTS.envelopeSnapEps) {
      const snapped =
        this._envelope !== 0 ||
        this._currentX !== this._targetX ||
        this._currentY !== this._targetY;
      this._envelope = 0;
      this._currentX = this._targetX;
      this._currentY = this._targetY;
      return {
        animating: false,
        fadedOut: true,
        changed:
          prevX !== this._currentX || prevY !== this._currentY || prevEnv !== this._envelope,
        snapped,
        x: this._currentX,
        y: this._currentY,
        envelope: 0,
      };
    }

    const posConverged =
      Math.hypot(this._targetX - this._currentX, this._targetY - this._currentY) <
      CURSOR_DAMPER_CONSTANTS.positionSnapEpsPx;
    const envConverged =
      Math.abs(this._targetEnvelope - this._envelope) < CURSOR_DAMPER_CONSTANTS.envelopeSnapEps;

    if (posConverged && envConverged) {
      const snapped =
        this._currentX !== this._targetX ||
        this._currentY !== this._targetY ||
        this._envelope !== this._targetEnvelope;
      this._currentX = this._targetX;
      this._currentY = this._targetY;
      this._envelope = this._targetEnvelope;
      return {
        animating: false,
        fadedOut: this._envelope <= 0.001 && this._targetEnvelope === 0,
        changed:
          prevX !== this._currentX || prevY !== this._currentY || prevEnv !== this._envelope,
        snapped,
        x: this._currentX,
        y: this._currentY,
        envelope: this._envelope,
      };
    }

    return {
      animating: true,
      fadedOut: false,
      changed:
        prevX !== this._currentX || prevY !== this._currentY || prevEnv !== this._envelope,
      snapped: false,
      x: this._currentX,
      y: this._currentY,
      envelope: this._envelope,
    };
  }
}
