/**
 * Pure-TS analytical reference equations for Apogee Soft Glass optical transport upgrades
 * (1:1 parity with `gpu-glass-compositor.ts` WebGL2 GLSL shader):
 *
 * 1. Depth-varying bevel cone-spread pyramid lookup (`L1` crisp chamfer <-> `L2` silky interior)
 * 2. Beer-Lambert exponential optical-path absorption (`exp(-sigma * depth)`) + physical internal scatter
 */

export type Rgb01 = readonly [number, number, number];

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes the `L1` (sigma ~6.5) vs `L2` (sigma ~15) pyramid cone-spread blend weight across
 * a convex glass bevel (`depth < bevelWidth`). Peaks at `0.62` on the polished outer chamfer
 * (`depth <= 0`) and tapers smoothly to `0.0` by `depth >= 0.72 * bevelWidth` so interior text
 * remains strictly on silky `L2` blur.
 */
export function computeBevelConeClarity(depthPx: number, bevelWidthPx: number): number {
  if (
    !Number.isFinite(depthPx) ||
    !Number.isFinite(bevelWidthPx) ||
    bevelWidthPx <= 0.1 ||
    depthPx >= bevelWidthPx
  ) {
    return 0;
  }
  const u = depthPx <= 0 ? 0 : clamp(depthPx / bevelWidthPx, 0, 1);
  const uEff = u <= 0.135 ? 0 : (u - 0.135) / 0.865;
  const wRefract = Math.exp(-5.3 * uEff) * (1 - uEff * uEff);
  const coneTaper = 1 - smoothstep(0.0, 0.72, u);
  return clamp(coneTaper * wRefract * 0.62, 0, 0.62);
}

/**
 * Computes normalized optical slab thickness across a beveled glass edge (`0.55` at thin chamfer
 * transitioning smoothly to `1.0` across the flat glass body).
 */
export function computeBevelOpticalThickness(
  depthPx: number,
  bevelWidthPx: number,
  edgeMask = 1
): number {
  if (
    !Number.isFinite(depthPx) ||
    !Number.isFinite(bevelWidthPx) ||
    !Number.isFinite(edgeMask) ||
    bevelWidthPx <= 0.1 ||
    edgeMask <= 0.5
  ) {
    return 1.0;
  }
  const u = clamp(Math.max(0, depthPx) / bevelWidthPx, 0, 1);
  return 0.55 + 0.45 * smoothstep(0.0, 1.0, u);
}

/**
 * Applies physical Beer-Lambert exponential optical-path absorption (`exp(-sigma * tau * 1.65)`)
 * paired with a calibrated internal scatter term so colored glass & semantic subsurface washes
 * stay jewel-like and non-milky over bright backdrops while remaining legible over deep darks,
 * and smoothly preserve luminance lift for bright achromatic frosted white tints.
 */
export function evaluateBeerLambertGlassTint(
  bgRgb: Rgb01,
  tintRgb: Rgb01,
  opacity: number,
  opticalDepthScale = 1.0,
  scatterFloor = 0.42
): [number, number, number] {
  const bg0 = clamp(bgRgb[0], 0, 1);
  const bg1 = clamp(bgRgb[1], 0, 1);
  const bg2 = clamp(bgRgb[2], 0, 1);
  const tau = clamp(opacity, 0, 1) * clamp(opticalDepthScale, 0, 2);
  if (tau <= 1e-5) {
    return [bg0, bg1, bg2];
  }

  const t0 = clamp(tintRgb[0], 0, 1);
  const t1 = clamp(tintRgb[1], 0, 1);
  const t2 = clamp(tintRgb[2], 0, 1);

  const s0 = -Math.log(Math.max(0.04, t0));
  const s1 = -Math.log(Math.max(0.04, t1));
  const s2 = -Math.log(Math.max(0.04, t2));

  const atten0 = Math.exp(-s0 * (tau * 1.65));
  const atten1 = Math.exp(-s1 * (tau * 1.65));
  const atten2 = Math.exp(-s2 * (tau * 1.65));

  const scatterEnv = (1 - Math.exp(-tau * 0.85)) * clamp(scatterFloor, 0, 1);
  const beer0 = clamp(bg0 * atten0 + t0 * scatterEnv, 0, 1);
  const beer1 = clamp(bg1 * atten1 + t1 * scatterEnv, 0, 1);
  const beer2 = clamp(bg2 * atten2 + t2 * scatterEnv, 0, 1);

  const cMax = Math.max(t0, t1, t2);
  const cMin = Math.min(t0, t1, t2);
  const chroma = cMax - cMin;
  const lum = t0 * 0.299 + t1 * 0.587 + t2 * 0.114;
  const whiteLift = (1 - clamp(chroma * 2.5, 0, 1)) * smoothstep(0.55, 0.95, lum);
  const liftMix = whiteLift * 0.75;
  const linTau = clamp(tau, 0, 1);

  const lin0 = bg0 + (t0 - bg0) * linTau;
  const lin1 = bg1 + (t1 - bg1) * linTau;
  const lin2 = bg2 + (t2 - bg2) * linTau;

  return [
    clamp(beer0 + (lin0 - beer0) * liftMix, 0, 1),
    clamp(beer1 + (lin1 - beer1) * liftMix, 0, 1),
    clamp(beer2 + (lin2 - beer2) * liftMix, 0, 1),
  ];
}
