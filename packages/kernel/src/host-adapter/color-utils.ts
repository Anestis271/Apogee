import type { BoxRect } from '../dom-hub';

const CSS_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const UA_DEFAULT_FONT_RE = /^(?:["']?times(?:\s+new\s+roman)?["']?|serif|default)$/i;
const PX_RE = /^(-?\d+(?:\.\d+)?)px$/i;
const UNITLESS_NUM_RE = /^(\d+(?:\.\d+)?)$/;

export function formatPx(value: number): string {
  return `${Number(value.toFixed(2))}px`;
}

export function parsePxValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '0') return 0;
  const m = PX_RE.exec(trimmed);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export function parseFirstCornerPx(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const first = raw.trim().split(/[\s/]+/)[0];
  const parsed = parsePxValue(first);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

export function parseRadiusValues(style: CSSStyleDeclaration | null): number[] {
  if (!style) return [];
  const out: number[] = [];
  const corners = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ];
  for (const raw of corners) {
    if (!raw) continue;
    const first = raw.trim().split(/[\s/]+/)[0];
    const parsed = parsePxValue(first);
    if (parsed !== null && parsed >= 0) out.push(parsed);
  }
  if (style.borderRadius) {
    const horiz = style.borderRadius.split('/')[0] ?? '';
    for (const token of horiz.trim().split(/\s+/)) {
      const parsed = parsePxValue(token);
      if (parsed !== null && parsed >= 0) out.push(parsed);
    }
  }
  return out;
}

export function samplePositiveRadius(
  style: CSSStyleDeclaration | null,
  minPx: number,
  maxPx: number,
  controlHeightPx?: number
): number | null {
  const vals = parseRadiusValues(style);
  let best = -1;
  for (const v of vals) {
    if (v < minPx || v > maxPx) continue;
    if (controlHeightPx && controlHeightPx > 0 && v >= controlHeightPx / 2 - 1) continue;
    if (v > best) best = v;
  }
  return best >= minPx ? best : null;
}

export function sampleLineHeight(
  style: CSSStyleDeclaration | null,
  fallbackFontSizePx: number
): string | null {
  if (!style?.lineHeight) return null;
  const raw = style.lineHeight.trim().toLowerCase();
  if (!raw || raw === 'normal' || CSS_KEYWORDS.has(raw)) return null;

  const unitless = UNITLESS_NUM_RE.exec(raw);
  if (unitless) {
    const ratio = Number(unitless[1]);
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
    return null;
  }

  const lhPx = parsePxValue(raw);
  if (lhPx !== null && lhPx > 0) {
    const selfFs = parsePxValue(style.fontSize);
    const baseFs = selfFs !== null && selfFs >= 10 && selfFs <= 22 ? selfFs : fallbackFontSizePx;
    const ratio = lhPx / baseFs;
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
  }
  return null;
}

export function isUaDefaultFont(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.trim();
  return !trimmed || UA_DEFAULT_FONT_RE.test(trimmed);
}

export function sampleFontFamily(style: CSSStyleDeclaration | null): string | null {
  if (!style?.fontFamily) return null;
  const raw = style.fontFamily.trim();
  if (!raw || CSS_KEYWORDS.has(raw.toLowerCase()) || UA_DEFAULT_FONT_RE.test(raw)) return null;
  return raw;
}

const INLINE_SURFACE_BG_PROPS = [
  '--background',
  '--vscode-editor-background',
  '--content',
] as const;
const INLINE_SURFACE_FG_PROPS = ['--foreground', '--vscode-foreground'] as const;
const LIGHT_LUMA_THRESHOLD = 0.6;
const DARK_LUMA_THRESHOLD = 0.4;
const MIN_SCHEME_COLOR_ALPHA = 0.5;
const CSS_NUM_OR_PCT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/;
const CSS_PCT_ONLY_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/;
const CSS_HUE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function parseAlphaToken(raw: string): number | null {
  const m = CSS_NUM_OR_PCT_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(m[2] === '%' ? n / 100 : n);
}

function parseRgbChannel(raw: string): number | null {
  const m = CSS_NUM_OR_PCT_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(m[2] === '%' ? n / 100 : n / 255);
}

function parseHueDegrees(raw: string): number | null {
  const m = CSS_HUE_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  let deg = n;
  if (m[2] === 'rad') deg = (n * 180) / Math.PI;
  else if (m[2] === 'grad') deg = n * 0.9;
  else if (m[2] === 'turn') deg = n * 360;
  return ((deg % 360) + 360) % 360;
}

function parsePercent01(raw: string): number | null {
  const m = CSS_PCT_ONLY_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(n / 100);
}

function splitCssColorArgs(inner: string): { channels: string[]; alpha: string | null } | null {
  const hasComma = inner.includes(',');
  const hasSlash = inner.includes('/');
  if (hasComma && hasSlash) return null;
  if (hasComma) {
    const parts = inner.split(',').map((p) => p.trim());
    if (parts.some((p) => !p)) return null;
    if (parts.length === 3) return { channels: parts, alpha: null };
    if (parts.length === 4) return { channels: parts.slice(0, 3), alpha: parts[3] };
    return null;
  }
  if (hasSlash) {
    const slashParts = inner.split('/');
    if (slashParts.length !== 2) return null;
    const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
    const alphaTokens = slashParts[1].trim().split(/\s+/).filter(Boolean);
    if (channels.length !== 3 || alphaTokens.length !== 1) return null;
    return { channels, alpha: alphaTokens[0] };
  }
  const channels = inner.trim().split(/\s+/).filter(Boolean);
  if (channels.length !== 3) return null;
  return { channels, alpha: null };
}

export interface ParsedCssRgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/**
 * Canonical kernel-internal CSS RGBA color parser supporting `transparent`, `white`, `black`,
 * `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()`, and `hsl()`/`hsla()` (both legacy
 * comma syntax and CSS Color 4 space/slash syntax). Feeds both `parseCssColorLuma` and
 * `parseCssColorAlpha` while keeping `@apogee/kernel` free of external package imports.
 */
export function parseCssColorRgba(raw: string | null | undefined): ParsedCssRgba | null {
  const s = raw?.trim().toLowerCase() ?? '';
  if (!s) return null;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s === 'white') return { r: 1, g: 1, b: 1, a: 1 };
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (
    s.includes('var(') ||
    s.includes('calc(') ||
    s.includes('color-mix(') ||
    s.includes('env(')
  ) {
    return null;
  }

  const hexMatch = /^#([0-9a-f]+)$/.exec(s);
  if (hexMatch) {
    const hex = hexMatch[1];
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0] + hex[0], 16) / 255;
      g = parseInt(hex[1] + hex[1], 16) / 255;
      b = parseInt(hex[2] + hex[2], 16) / 255;
      if (hex.length === 4) a = parseInt(hex[3] + hex[3], 16) / 255;
    } else if (hex.length === 6 || hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16) / 255;
      g = parseInt(hex.slice(2, 4), 16) / 255;
      b = parseInt(hex.slice(4, 6), 16) / 255;
      if (hex.length === 8) a = parseInt(hex.slice(6, 8), 16) / 255;
    } else {
      return null;
    }
    return { r, g, b, a };
  }

  const rgbMatch = /^rgba?\(\s*([^)]+?)\s*\)$/.exec(s);
  if (rgbMatch) {
    const parsed = splitCssColorArgs(rgbMatch[1]);
    if (!parsed) return null;
    const r = parseRgbChannel(parsed.channels[0]);
    const g = parseRgbChannel(parsed.channels[1]);
    const b = parseRgbChannel(parsed.channels[2]);
    if (r === null || g === null || b === null) return null;
    let a = 1;
    if (parsed.alpha !== null) {
      const parsedAlpha = parseAlphaToken(parsed.alpha);
      if (parsedAlpha === null) return null;
      a = parsedAlpha;
    }
    return { r, g, b, a };
  }

  const hslMatch = /^hsla?\(\s*([^)]+?)\s*\)$/.exec(s);
  if (hslMatch) {
    const parsed = splitCssColorArgs(hslMatch[1]);
    if (!parsed) return null;
    const hDeg = parseHueDegrees(parsed.channels[0]);
    const sat = parsePercent01(parsed.channels[1]);
    const lig = parsePercent01(parsed.channels[2]);
    if (hDeg === null || sat === null || lig === null) return null;
    let a = 1;
    if (parsed.alpha !== null) {
      const parsedAlpha = parseAlphaToken(parsed.alpha);
      if (parsedAlpha === null) return null;
      a = parsedAlpha;
    }
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((hDeg / 60) % 2) - 1));
    const m = lig - c / 2;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hDeg < 60) {
      r1 = c;
      g1 = x;
    } else if (hDeg < 120) {
      r1 = x;
      g1 = c;
    } else if (hDeg < 180) {
      g1 = c;
      b1 = x;
    } else if (hDeg < 240) {
      g1 = x;
      b1 = c;
    } else if (hDeg < 300) {
      r1 = x;
      b1 = c;
    } else {
      r1 = c;
      b1 = x;
    }
    return { r: r1 + m, g: g1 + m, b: b1 + m, a };
  }

  return null;
}

export function parseCssColorLuma(raw: string | null | undefined): number | null {
  const parsed = parseCssColorRgba(raw);
  if (!parsed || parsed.a < MIN_SCHEME_COLOR_ALPHA) return null;
  return 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;
}

export function detectSchemeFromInlineTokens(
  style: CSSStyleDeclaration | null | undefined
): 'dark' | 'light' | null {
  if (!style) return null;
  for (const prop of INLINE_SURFACE_BG_PROPS) {
    const luma = parseCssColorLuma(style.getPropertyValue(prop));
    if (luma === null) continue;
    if (luma >= LIGHT_LUMA_THRESHOLD) return 'light';
    if (luma <= DARK_LUMA_THRESHOLD) return 'dark';
  }
  for (const prop of INLINE_SURFACE_FG_PROPS) {
    const luma = parseCssColorLuma(style.getPropertyValue(prop));
    if (luma === null) continue;
    if (luma <= DARK_LUMA_THRESHOLD) return 'light';
    if (luma >= LIGHT_LUMA_THRESHOLD) return 'dark';
  }
  return null;
}

export function safeRect(el: HTMLElement): BoxRect | null {
  try {
    const r = el.getBoundingClientRect();
    if (
      !Number.isFinite(r.top) ||
      !Number.isFinite(r.left) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height) ||
      r.width <= 0 ||
      r.height <= 0
    ) {
      return null;
    }
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

export function isElementVisible(
  el: HTMLElement,
  style: CSSStyleDeclaration | null,
  allowZeroOpacity = false,
  allowHiddenVisibility = false
): boolean {
  if (!el.isConnected || el.hidden) return false;
  if (!style) return true;
  if (style.display === 'none') return false;
  if (!allowHiddenVisibility && (style.visibility === 'hidden' || style.visibility === 'collapse')) {
    return false;
  }
  if (!allowZeroOpacity && style.opacity === '0') return false;
  return true;
}

const CSS_COLOR_SPACE_RE = /^[a-z][a-z0-9-]*$/;
const CSS_NON_SRGB_CHANNEL_RE =
  /^(?:none|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|deg|rad|grad|turn)?)$/;

export function parseCssColorAlpha(raw: string | null | undefined): number {
  if (!raw) return 0;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none' || CSS_KEYWORDS.has(s)) return 0;

  const rgba = parseCssColorRgba(s);
  if (rgba !== null) return rgba.a;

  if (s.startsWith('#')) return 0;

  const parenOpen = s.indexOf('(');
  const parenClose = s.lastIndexOf(')');
  if (parenOpen > 0 && parenClose === s.length - 1 && parenClose > parenOpen) {
    const fn = s.slice(0, parenOpen).trim();
    const inner = s.slice(parenOpen + 1, parenClose).trim();
    if (!inner || inner.includes('(') || inner.includes(')')) return 0;
    if (
      fn === 'oklch' ||
      fn === 'oklab' ||
      fn === 'lab' ||
      fn === 'lch' ||
      fn === 'color'
    ) {
      const slashParts = inner.split('/');
      if (slashParts.length > 2) return 0;
      const channelTokens = slashParts[0].trim().split(/\s+/).filter(Boolean);
      if (fn === 'color') {
        if (channelTokens.length < 4 || !CSS_COLOR_SPACE_RE.test(channelTokens[0])) {
          return 0;
        }
        for (let i = 1; i < channelTokens.length; i += 1) {
          if (!CSS_NON_SRGB_CHANNEL_RE.test(channelTokens[i])) return 0;
        }
      } else {
        if (channelTokens.length !== 3) return 0;
        for (let i = 0; i < 3; i += 1) {
          if (!CSS_NON_SRGB_CHANNEL_RE.test(channelTokens[i])) return 0;
        }
      }
      if (slashParts.length === 2) {
        const alphaTokens = slashParts[1].trim().split(/\s+/).filter(Boolean);
        if (alphaTokens.length !== 1) return 0;
        return parseAlphaToken(alphaTokens[0]) ?? 0;
      }
      return 1;
    }
    return 0;
  }

  return /^[a-z]+$/.test(s) ? 1 : 0;
}

export function isOpaqueOrNearOpaque(style: CSSStyleDeclaration | null): boolean {
  if (!style) return false;
  return parseCssColorAlpha(style.backgroundColor) >= 0.7;
}

export function hasTruthyAttr(el: Element, attr: string): boolean {
  return el.hasAttribute(attr) && el.getAttribute(attr) !== 'false';
}

export interface ErrorRecorder {
  recordCollectorError(): void;
}

export function runIsolated(recorder: ErrorRecorder, fn: () => void): void {
  try {
    fn();
  } catch {
    recorder.recordCollectorError();
  }
}

export function queryAllIsolated(
  recorder: ErrorRecorder,
  root: ParentNode,
  selector: string,
  visit: (el: HTMLElement) => void
): void {
  let nodes: NodeListOf<HTMLElement>;
  try {
    nodes = root.querySelectorAll<HTMLElement>(selector);
  } catch {
    recorder.recordCollectorError();
    return;
  }
  for (let i = 0; i < nodes.length; i += 1) {
    try {
      visit(nodes[i]);
    } catch {
      recorder.recordCollectorError();
    }
  }
}

export function hasPositiveTransitionDuration(raw: string | null | undefined): boolean {
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const n = Number.parseFloat(part.trim());
    if (Number.isFinite(n) && n > 0) {
      return true;
    }
  }
  return false;
}
