import type { ApogeeConfig } from '@apogee/protocol';
import { LIGHT_DOM_MOTION_CSS, resolveEffectiveMotionTier } from '@apogee/motion';
import { buildLinearGradientCss, type ResolvedColorTheme } from '@apogee/soft-glass';
import { ATTR_SURFACE } from './attr-registry';
import {
  MOTION_STYLE_ID,
  STYLE_ID,
  SURFACE_BINDINGS,
  type ThemeOpticsRuntime,
} from './runtime-context';
import themeCss from './theme.css?inline';

export const THEME_CSS_PROPS: readonly string[] = [
  '--apogee-zone-a',
  '--apogee-zone-b',
  '--apogee-bg-elevated',
  '--apogee-ink',
  '--apogee-ink-muted',
  '--apogee-accent',
  '--apogee-on-accent',
  '--apogee-accent-soft',
  '--apogee-hairline',
  '--apogee-hairline-strong',
  '--apogee-top-sheen',
  '--apogee-gradient-start',
  '--apogee-gradient-end',
  '--apogee-gradient',
  '--apogee-gradient-stop-0',
  '--apogee-gradient-stop-1',
  '--apogee-gradient-stop-2',
  '--apogee-gradient-stop-3',
  '--apogee-gradient-stop-4',
  '--apogee-gradient-stop-5',
  '--apogee-light-stop-0',
  '--apogee-light-stop-1',
  '--apogee-light-stop-2',
  '--apogee-light-stop-3',
  '--apogee-light-stop-4',
  '--apogee-light-stop-5',
  '--apogee-success',
  '--apogee-warning',
  '--apogee-error',
  '--apogee-link',
  '--apogee-code-fg',
];

const GENERIC_FONT_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
]);

const DEFAULT_MONO_FALLBACKS = [
  'Maple Mono',
  'Maple Mono NF CN',
  'JetBrains Mono',
  'Cascadia Code',
  'ui-monospace',
  'SFMono-Regular',
  'monospace',
] as const;

const TERMINAL_REJECTED_GENERIC_FAMILIES = new Set([
  'monospace',
  'sans-serif',
  'serif',
  'ui-monospace',
  'ui-sans-serif',
  'ui-serif',
  'ui-rounded',
  'system-ui',
  '-apple-system',
  'blinkmacsystemfont',
  'cursive',
  'fantasy',
  'emoji',
  'math',
  'fangsong',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'none',
  'normal',
  'default',
  'auto',
]);

const SAFE_TERMINAL_FONT_RE = /^[\p{L}\p{N} _.\-+]+$/u;
const MAX_TERMINAL_FONT_LEN = 128;
const MAX_TERMINAL_FONT_FAMILIES = 8;

const TERMINAL_FALLBACKS_WINDOWS = [
  'Maple Mono NF CN',
  'Maple Mono',
  'JetBrains Mono',
  'Cascadia Code',
  'Cascadia Mono',
  'Consolas',
  'Noto Sans SC',
  'Source Han Sans SC',
  'ui-monospace',
  'monospace',
] as const;

const TERMINAL_FALLBACKS_MACOS = [
  'Maple Mono NF CN',
  'Maple Mono',
  'SF Mono',
  'Menlo',
  'JetBrains Mono',
  'Cascadia Code',
  '-apple-system',
  'PingFang SC',
  'ui-monospace',
  'monospace',
] as const;

const TERMINAL_FALLBACKS_LINUX = [
  'Maple Mono NF CN',
  'Maple Mono',
  'JetBrains Mono',
  'Cascadia Code',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Noto Sans CJK SC',
  'Source Han Sans SC',
  'ui-monospace',
  'monospace',
] as const;

export function quoteFontToken(raw: string): string {
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '');
  if (!trimmed) return '';
  if (GENERIC_FONT_FAMILIES.has(trimmed.toLowerCase()) || /^[a-z0-9-]+$/i.test(trimmed)) {
    return trimmed;
  }
  return `'${trimmed.replace(/'/g, "\\'")}'`;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  return /mac/i.test(platform) || /\b(?:macintosh|mac\s?os\s?x|macos)\b/i.test(ua);
}

export function buildFontSansStack(preferVfCjk: boolean, mac: boolean): string {
  if (mac) {
    return "'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif";
  }
  if (preferVfCjk) {
    return "'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif";
  }
  return "'Google Sans', 'Google Sans Text', system-ui, sans-serif";
}

export function buildFontMonoStack(primaryRaw: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (name: string) => {
    const clean = name.trim().replace(/^["']+|["']+$/g, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(quoteFontToken(clean));
  };

  for (const part of primaryRaw.split(',')) {
    push(part);
  }
  for (const fb of DEFAULT_MONO_FALLBACKS) {
    push(fb);
  }
  return out.join(', ');
}

function sanitizeTerminalFontTokens(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  const bounded = raw.slice(0, 1024);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of bounded.split(',')) {
    if (out.length >= MAX_TERMINAL_FONT_FAMILIES) break;
    let token = part.trim();
    while (
      token.length >= 2 &&
      ((token.startsWith('"') && token.endsWith('"')) ||
        (token.startsWith("'") && token.endsWith("'")))
    ) {
      token = token.slice(1, -1).trim();
    }
    if (!token || token.length > MAX_TERMINAL_FONT_LEN) continue;
    if (!SAFE_TERMINAL_FONT_RE.test(token)) continue;
    const key = token.toLowerCase();
    if (TERMINAL_REJECTED_GENERIC_FAMILIES.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

function resolveTerminalPlatform(platform?: string | null): 'macos' | 'linux' | 'windows' {
  if (typeof platform === 'string' && platform.trim().length > 0) {
    const p = platform.trim().toLowerCase();
    if (p.includes('mac') || p.includes('darwin')) return 'macos';
    if (p.includes('linux') || p.includes('bsd') || p.includes('unix')) return 'linux';
    if (p.includes('win')) return 'windows';
  }
  if (isMacPlatform()) return 'macos';
  if (typeof navigator !== 'undefined') {
    const p = typeof navigator.platform === 'string' ? navigator.platform : '';
    const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    if (/linux/i.test(p) || /\blinux\b/i.test(ua)) return 'linux';
  }
  return 'windows';
}

/**
 * Builds a concrete, Canvas2D/OffscreenCanvas-safe xterm.js `fontFamily` stack (NEVER emitting
 * CSS custom properties like `var(...)`).
 */
export function buildTerminalFontStack(
  overrideFont?: string | null,
  systemTerminalFont?: string | null,
  platform?: string | null
): string {
  const overrideTokens = sanitizeTerminalFontTokens(overrideFont);
  const primaryTokens =
    overrideTokens.length > 0 ? overrideTokens : sanitizeTerminalFontTokens(systemTerminalFont);
  const resolvedPlatform = resolveTerminalPlatform(platform);
  const fallbacks =
    resolvedPlatform === 'macos'
      ? TERMINAL_FALLBACKS_MACOS
      : resolvedPlatform === 'linux'
        ? TERMINAL_FALLBACKS_LINUX
        : TERMINAL_FALLBACKS_WINDOWS;

  const seen = new Set<string>();
  const out: string[] = [];
  const push = (token: string) => {
    const key = token.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(quoteFontToken(token));
  };

  for (const token of primaryTokens) {
    push(token);
  }
  for (const fb of fallbacks) {
    push(fb);
  }
  return out.join(', ');
}

export function ensureMotionStyleElement(doc: Document): HTMLStyleElement {
  let styleEl = doc.getElementById(MOTION_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = MOTION_STYLE_ID;
    styleEl.setAttribute('data-apogee-owned', '1');
    styleEl.textContent = LIGHT_DOM_MOTION_CSS;
    (doc.head ?? doc.documentElement).appendChild(styleEl);
  }
  return styleEl;
}

export function ensureStyleElement(doc: Document): HTMLStyleElement {
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.setAttribute('data-apogee-owned', '1');
    styleEl.textContent = themeCss;
    (doc.head ?? doc.documentElement).appendChild(styleEl);
  }
  return styleEl;
}

export function syncSurfaceBindings(rt: ThemeOpticsRuntime): void {
  const stampedSurfaces = rt.stamps.bucket(ATTR_SURFACE);
  const nextSurfaces = new Map<HTMLElement, string>();
  for (const [slotId, surfaceTag] of SURFACE_BINDINGS) {
    for (const el of rt.ctx.host.getAllSlots(slotId)) {
      if (!nextSurfaces.has(el)) {
        nextSurfaces.set(el, surfaceTag);
      }
    }
  }
  for (const prev of Array.from(stampedSurfaces)) {
    if (!nextSurfaces.has(prev)) {
      prev.removeAttribute(ATTR_SURFACE);
      stampedSurfaces.delete(prev);
    }
  }
  for (const [el, surfaceTag] of nextSurfaces) {
    if (el.getAttribute(ATTR_SURFACE) !== surfaceTag) {
      el.setAttribute(ATTR_SURFACE, surfaceTag);
    }
    stampedSurfaces.add(el);
  }
}

export function applyRootTokens(
  rt: ThemeOpticsRuntime,
  targetDoc: Document,
  cfg: ApogeeConfig,
  resolved: ResolvedColorTheme,
  surfaceRole: string,
  stageActive: boolean
): void {
  const root = targetDoc.documentElement;
  if (!root) return;

  const setAttrIfChanged = (name: string, value: string) => {
    if (root.getAttribute(name) !== value) {
      root.setAttribute(name, value);
    }
  };
  const removeAttrIfPresent = (name: string) => {
    if (root.hasAttribute(name)) {
      root.removeAttribute(name);
    }
  };
  const setPropIfChanged = (prop: string, value: string) => {
    if (root.style.getPropertyValue(prop) !== value) {
      root.style.setProperty(prop, value);
    }
  };

  setAttrIfChanged('data-apogee-active', '1');
  setAttrIfChanged(
    'data-apogee-color-theme',
    resolved.source === 'follow-background'
      ? 'follow-background'
      : resolved.source === 'follow-host'
        ? 'follow-host'
        : resolved.preset
  );
  setAttrIfChanged('data-apogee-scheme', resolved.scheme);
  setAttrIfChanged('data-apogee-surface-role', surfaceRole);
  setAttrIfChanged(
    'data-apogee-motion',
    resolveEffectiveMotionTier(cfg.theme.motion, targetDoc.defaultView)
  );

  if (rt.stageEnabled(cfg) && resolved.source !== 'follow-host') {
    setAttrIfChanged('data-apogee-override-accent', '1');
  } else {
    removeAttrIfPresent('data-apogee-override-accent');
  }

  if (stageActive) {
    setAttrIfChanged('data-apogee-stage-active', '1');
  } else {
    removeAttrIfPresent('data-apogee-stage-active');
  }

  if (surfaceRole === 'sub-panel' && rt.stageEnabled(cfg)) {
    setAttrIfChanged('data-apogee-stage-passthrough', '1');
  } else {
    removeAttrIfPresent('data-apogee-stage-passthrough');
  }

  // Apply discrete unified theme tokens (never animated via @property).
  setPropIfChanged('--apogee-zone-a', resolved.zoneA);
  setPropIfChanged('--apogee-zone-b', resolved.zoneB);
  if (targetDoc === rt.doc && surfaceRole === 'primary') {
    rt.softGlassEngine?.setGpuStageBackdropColor(resolved.zoneB);
  }
  setPropIfChanged('--apogee-bg-elevated', resolved.elevated);
  setPropIfChanged('--apogee-ink', resolved.ink);
  setPropIfChanged('--apogee-ink-muted', resolved.inkMuted);
  setPropIfChanged('--apogee-accent', resolved.accent);
  setPropIfChanged('--apogee-on-accent', resolved.onAccent);
  setPropIfChanged('--apogee-accent-soft', resolved.accentSoft);
  setPropIfChanged('--apogee-hairline', resolved.hairline);
  setPropIfChanged('--apogee-hairline-strong', resolved.hairlineStrong);
  setPropIfChanged('--apogee-top-sheen', resolved.topSheen);
  setPropIfChanged('--apogee-gradient-start', resolved.gradientStart);
  setPropIfChanged('--apogee-gradient-end', resolved.gradientEnd);
  setPropIfChanged('--apogee-gradient', buildLinearGradientCss(resolved.uiGradientStops));
  for (let i = 0; i < 6; i += 1) {
    setPropIfChanged(`--apogee-gradient-stop-${i}`, resolved.uiGradientStops[i]);
    setPropIfChanged(`--apogee-light-stop-${i}`, resolved.lightStops[i]);
  }
  setPropIfChanged('--apogee-success', resolved.success);
  setPropIfChanged('--apogee-warning', resolved.warning);
  setPropIfChanged('--apogee-error', resolved.error);
  setPropIfChanged('--apogee-link', resolved.link);
  setPropIfChanged('--apogee-code-fg', resolved.codeForeground);

  // Platform-aware VF typography custom properties
  setPropIfChanged(
    '--apogee-font-sans',
    buildFontSansStack(cfg.typography.preferVfCjk, isMacPlatform())
  );
  setPropIfChanged('--apogee-font-mono', buildFontMonoStack(cfg.typography.monoFamily));
}

export function clearRootTokens(rt: ThemeOpticsRuntime, targetDoc: Document): void {
  const root = targetDoc.documentElement;
  if (!root) return;
  root.removeAttribute('data-apogee-active');
  root.removeAttribute('data-apogee-color-theme');
  root.removeAttribute('data-apogee-scheme');
  root.removeAttribute('data-apogee-surface-role');
  root.removeAttribute('data-apogee-motion');
  root.removeAttribute('data-apogee-override-accent');
  root.removeAttribute('data-apogee-stage-active');
  root.removeAttribute('data-apogee-stage-passthrough');
  if (rt.ctx.surfaceRole === 'primary') {
    root.removeAttribute('data-apogee-browser-hole-active');
    root.removeAttribute('data-apogee-gpu-glass-active');
  }
  for (const prop of THEME_CSS_PROPS) {
    root.style.removeProperty(prop);
  }
  root.style.removeProperty('--apogee-font-sans');
  root.style.removeProperty('--apogee-font-mono');
}
