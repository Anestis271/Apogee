/**
 * Pure-TS analytical reference equations for Apogee Soft Glass optical transport upgrades
 * (1:1 parity with `gpu-glass-compositor.ts` & `point-light.ts` WebGL2 GLSL shaders):
 *
 * 1. Depth-varying bevel cone-spread pyramid lookup (`L1` crisp chamfer <-> `L2` silky interior)
 * 2. Beer-Lambert exponential optical-path absorption (`exp(-sigma * depth)`) + physical internal scatter
 * 3. Cursor-driven back-lit 3-channel prismatic refracted caustic streak on exterior backdrop wall
 */

export type Rgb01 = readonly [number, number, number];

export interface BackLitCausticInput {
  /** Signed SDF depth in CSS px (`depth < 0` outside glass, `depth > 0` inside glass). */
  readonly depth: number;
  /** Anti-aliased silhouette coverage in `[0, 1]`. */
  readonly cleanMask: number;
  /** Outward-normal validity gate in `[0, 1]` (`0` on exclude cutouts / degenerate normals). */
  readonly edgeMask: number;
  /** Projection of `toLight2D` onto outward unit normal `Nout` (negative when back-lit). */
  readonly dn: number;
  /** Tangential distance along the edge (`>= 0`). */
  readonly dt: number;
  /** 2D Euclidean distance from fragment to cursor light (`>= 0`). */
  readonly dist2D: number;
  /** Virtual 3D light Z elevation in CSS px (default `96`). */
  readonly lightZ: number;
  /** Light falloff radius in CSS px (default `460`). */
  readonly lightRadius: number;
  /** Surface bevel roughness in `[0.04, 0.85]` (default `0.22`). */
  readonly roughness: number;
  /** Bevel specular intensity multiplier (default `1.25`). */
  readonly bevelSpecular: number;
  /** Effective cursor light intensity (`0` when suspended / `masterIntensity === 0`). */
  readonly intensity: number;
  /** `1` when cursor is inside the glass surface, `0` when outside. */
  readonly lightInside: number;
  /** Normalized `[r, g, b]` cursor light color in `[0, 1]`. */
  readonly lightColor: Rgb01;
}

export interface BackLitCausticResult {
  readonly rgb: [number, number, number];
  /** Projected caustic focus distance outside the silhouette in CSS px (`0` when inactive). */
  readonly focusDistPx: number;
  /** Chromatic dispersion half-split in CSS px (`0` when inactive). */
  readonly dispersionPx: number;
  /** Peak scalar energy across RGB channels (`0` when inactive). */
  readonly peakEnergy: number;
}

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

/**
 * Evaluates the 3-channel prismatic refracted caustic streak projected onto the virtual backdrop
 * wall strictly outside a back-lit glass silhouette (`-5.5 < depth < 0.0`, inside `uQuadPad = 6`).
 * Returns strict `[0, 0, 0]` inside the glass (`depth >= 0` or `cleanMask >= 0.999`), at or beyond
 * `depth <= -5.5`, when front-lit (`dn >= -0.5`), or when `intensity <= 0`.
 */
export function evaluateBackLitRefractedCaustic(
  input: BackLitCausticInput
): BackLitCausticResult {
  const {
    depth,
    cleanMask,
    edgeMask,
    dn,
    dt,
    dist2D,
    lightZ,
    lightRadius,
    roughness,
    bevelSpecular,
    intensity,
    lightInside,
    lightColor,
  } = input;

  if (
    !Number.isFinite(depth) ||
    !Number.isFinite(cleanMask) ||
    !Number.isFinite(edgeMask) ||
    !Number.isFinite(dn) ||
    !Number.isFinite(dt) ||
    !Number.isFinite(dist2D) ||
    !Number.isFinite(lightZ) ||
    !Number.isFinite(lightRadius) ||
    !Number.isFinite(roughness) ||
    !Number.isFinite(bevelSpecular) ||
    !Number.isFinite(intensity) ||
    !Number.isFinite(lightInside) ||
    depth >= 0 ||
    depth <= -5.5 ||
    edgeMask <= 0.5 ||
    cleanMask >= 0.999 ||
    dn >= -0.5 ||
    intensity <= 0 ||
    bevelSpecular <= 0
  ) {
    return { rgb: [0, 0, 0], focusDistPx: 0, dispersionPx: 0, peakEnergy: 0 };
  }

  const outDist = -depth;
  const inDist = -dn;
  const safeDt = Math.max(0, dt);
  const safeZ = Math.max(1, lightZ);
  const safeDist2D = Math.max(1, dist2D);
  const sinTheta = inDist / Math.sqrt(inDist * inDist + safeDt * safeDt + safeZ * safeZ);
  const dFocus = clamp(0.75 + 3.6 * sinTheta, 0.75, 3.15);
  const disp = 0.38 * smoothstep(0.05, 0.55, sinTheta);
  const sigC = 0.78 + (1.32 - 0.78) * clamp(roughness, 0.04, 0.85);
  const fadeEnd = smoothstep(-5.5, -2.5, depth);
  const maskTerm = (1 - clamp(cleanMask, 0, 1)) * fadeEnd * clamp(edgeMask, 0, 1);

  const dR = (outDist - (dFocus + disp)) / sigC;
  const dG = (outDist - dFocus) / sigC;
  const dB = (outDist - Math.max(0.35, dFocus - disp)) / sigC;

  const pR = Math.exp(-0.5 * dR * dR) * maskTerm;
  const pG = Math.exp(-0.5 * dG * dG) * maskTerm;
  const pB = Math.exp(-0.5 * dB * dB) * maskTerm;

  const backAlign = Math.pow(clamp(inDist / safeDist2D, 0, 1), 1.65);
  const rDist = clamp(1 - Math.max(0, dist2D) / Math.max(1, lightRadius * 1.15), 0, 1);
  const distFalloff = Math.pow(rDist, 1.55);
  const insideGate = 0.42 + (1.0 - 0.42) * clamp(lightInside, 0, 1);
  const pathFocus = (1 - Math.exp(-inDist / 14.0)) * Math.exp(-inDist / 185.0);
  const gain =
    backAlign *
    distFalloff *
    pathFocus *
    insideGate *
    0.46 *
    Math.min(1.6, Math.max(0, bevelSpecular)) *
    Math.max(0, intensity);

  const lcR = clamp(lightColor[0], 0, 1);
  const lcG = clamp(lightColor[1], 0, 1);
  const lcB = clamp(lightColor[2], 0, 1);

  const tintR = lcR + (1.0 - lcR) * 0.18;
  const tintG = lcG + (0.995 - lcG) * 0.18;
  const tintB = lcB + (0.985 - lcB) * 0.18;

  const r = tintR * pR * gain;
  const g = tintG * pG * gain;
  const b = tintB * pB * gain;

  return {
    rgb: [r, g, b],
    focusDistPx: dFocus,
    dispersionPx: disp,
    peakEnergy: Math.max(r, g, b),
  };
}
