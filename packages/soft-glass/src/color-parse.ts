/**
 * Canonical CSS/hex RGB color parser for `@apogee/soft-glass` and downstream plugins
 * (zero DOM or canvas pixel readbacks).
 */

export type RgbTriple = [number, number, number];
export type ReadonlyRgbTriple = readonly [number, number, number];

const HEX_RGB_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const CSS_RGB_RE =
  /^rgba?\(\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(?:\d+(?:\.\d+)?|\.\d+)%?)?|\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*(?:\d+(?:\.\d+)?|\.\d+)%?)?)\s*\)$/;

export const DEFAULT_RGB01_FALLBACK: ReadonlyRgbTriple = Object.freeze([0.071, 0.078, 0.102]);

/**
 * Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, or `rgba(...)` (both
 * legacy comma syntax and CSS Color 4 space/slash syntax) into clamped `[r, g, b]` in
 * `[0..255]` (preserving fractional channel precision). Returns `null` on invalid,
 * malformed, or smuggled inputs.
 */
export function parseCssColorToRgbChannels(raw: unknown): RgbTriple | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;

  if (HEX_RGB_RE.test(s)) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b];
      }
      return null;
    }
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
    return null;
  }

  const m = CSS_RGB_RE.exec(s);
  if (m) {
    const r = Number.parseFloat(m[1]);
    const g = Number.parseFloat(m[2] ?? m[4]);
    const b = Number.parseFloat(m[3] ?? m[5]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [
        Math.max(0, Math.min(255, r)),
        Math.max(0, Math.min(255, g)),
        Math.max(0, Math.min(255, b)),
      ];
    }
  }
  return null;
}

/**
 * Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, or `rgb(...)` / `rgba(...)` into integer
 * `[r, g, b]` in `0..255`. Returns `null` on invalid input.
 */
export function parseCssColorToRgb255(raw: unknown): RgbTriple | null {
  const channels = parseCssColorToRgbChannels(raw);
  if (!channels) return null;
  return [Math.round(channels[0]), Math.round(channels[1]), Math.round(channels[2])];
}

/**
 * Parses common CSS hex/rgb/rgba strings into normalized `[0..1]` RGB without DOM or canvas
 * readbacks. Always returns a fresh mutable tuple (never aliases `fallback`).
 */
export function parseCssColorToRgb01(
  raw: string | null | undefined,
  fallback: ReadonlyRgbTriple = DEFAULT_RGB01_FALLBACK
): RgbTriple {
  const channels = parseCssColorToRgbChannels(raw);
  if (!channels) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  return [channels[0] / 255, channels[1] / 255, channels[2] / 255];
}
