/**
 * Clean-room deterministic integer hash & 2D multi-octave fractal value noise.
 * Conceptually inspired by MIT `Nwflower/dsh-claude-style` & `0DNANCY/agy-claude-style`.
 */

export const MATRIX_CONSTANTS = Object.freeze({
  fontSize: 10,
  cellWidth: 7,
  cellHeight: 15,
  changeRate: 2.0,
  digitRatio: 0.3,
  cloudScale: 104,
  cloudCoverage: 0.96,
  cloudSoftness: 0.14,
  cloudDrift: 8.5,
  patchScale: 60,
  patchFloor: 0.3,
  glowDecay: 1.2,
  glowAlpha: 0.32,
  waveAlpha: 0.85,
  waveGain: 3.5,
  invisibleAlpha: 0.01,
});

export const DIGITS = '0123456789';
export const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const MATRIX_GLYPHS = DIGITS + LETTERS;

const COVERAGE_TO_THRESHOLD = 0.39;

/** Deterministic 2D integer hash returning a uniform float in `[0, 1)`. */
export function hash2i(a: number, b: number): number {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function smoothstep01(value: number): number {
  const t = value < 0 ? 0 : value > 1 ? 1 : value;
  return t * t * (3 - 2 * t);
}

/** Bilinear Hermite-interpolated value noise in `[0, 1)`. */
export function valueNoise2d(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2i(x0, y0);
  const n10 = hash2i(x0 + 1, y0);
  const n01 = hash2i(x0, y0 + 1);
  const n11 = hash2i(x0 + 1, y0 + 1);
  const top = n00 + (n10 - n00) * sx;
  const bot = n01 + (n11 - n01) * sx;
  return top + (bot - top) * sy;
}

/** 3-octave fractal Brownian motion noise in `[0, 1)`. */
export function fractalNoise2d(x: number, y: number): number {
  return (
    (valueNoise2d(x, y) * 4 +
      valueNoise2d(x * 2.1 + 7.0, y * 2.1 + 3.0) * 2 +
      valueNoise2d(x * 4.3 + 13.0, y * 4.3 + 11.0)) /
    7
  );
}

/** Selects a deterministic glyph index in `[0, MATRIX_GLYPHS.length)` for cell `(col, row)` at `tick`. */
export function sampleGlyphIndex(col: number, row: number, tick: number): number {
  const isDigit = hash2i(col * 7 + tick * 13, row * 11 + tick * 3) < MATRIX_CONSTANTS.digitRatio;
  const pick = hash2i(col * 131 + tick, row * 197 + tick * 7);
  return isDigit
    ? Math.floor(pick * DIGITS.length)
    : DIGITS.length + Math.floor(pick * LETTERS.length);
}

/**
 * Computes subtle per-cell micro-glint weight (`1.0` normal, up to `1.55` on sparse bright cells)
 * so the character sea exhibits crisp organic bright flecks like the reference image.
 */
export function sampleCellGlint(col: number, row: number, tick: number): number {
  const r = hash2i(col * 53 + tick * 19, row * 97 + tick * 5);
  return r > 0.935 ? 1.0 + ((r - 0.935) / 0.065) * 0.65 : 1.0;
}

/** Atmospheric drifting cloud transmittance with dark-valley floor (`0.22..1.0`). */
export function sampleCloudMask(xCss: number, yCss: number): number {
  const n = fractalNoise2d(xCss / MATRIX_CONSTANTS.cloudScale, yCss / MATRIX_CONSTANTS.cloudScale);
  const threshold = 0.5 + (MATRIX_CONSTANTS.cloudCoverage - 0.5) * COVERAGE_TO_THRESHOLD;
  const cloud = smoothstep01(
    (n - threshold + MATRIX_CONSTANTS.cloudSoftness) / (2 * MATRIX_CONSTANTS.cloudSoftness)
  );
  return 0.22 + 0.78 * cloud;
}

/** Organic wake patchiness factor (`0.3..1.0`) breaking expanding click rings naturally. */
export function samplePatchMask(xCss: number, yCss: number): number {
  const n = fractalNoise2d(
    xCss / MATRIX_CONSTANTS.patchScale + 31,
    yCss / MATRIX_CONSTANTS.patchScale + 17
  );
  return (
    MATRIX_CONSTANTS.patchFloor +
    (1 - MATRIX_CONSTANTS.patchFloor) * smoothstep01((n - 0.35) / 0.3)
  );
}
