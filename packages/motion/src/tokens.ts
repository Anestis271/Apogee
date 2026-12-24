import type { MotionTier } from '@apogee/protocol';
import {
  CUBIC_PRESETS,
  REDUCED_FADE_MS,
  SPRING_PRESETS,
  STAGGER_CAP_MS,
  STAGGER_STEP_MS,
} from './spring';

/**
 * Semantic Apogee Motion Token Catalog & Tier Resolution.
 *
 * Static CSS custom properties — NEVER mutated on high-frequency timers or animated via `@property`.
 * Shared identically between Light DOM (`theme-optics`) and Shadow DOM (`@apogee/ui-kit` / `console`).
 */

export const MOTION_TOKENS = Object.freeze({
  durMicro: `${CUBIC_PRESETS.micro.durationMs}ms`,
  easeMicro: CUBIC_PRESETS.micro.easing,
  durPress: `${SPRING_PRESETS.press.durationMs}ms`,
  easePress: SPRING_PRESETS.press.easing,
  durSnappy: `${SPRING_PRESETS.snappy.durationMs}ms`,
  easeSnappy: SPRING_PRESETS.snappy.easing,
  durMorph: `${SPRING_PRESETS.morph.durationMs}ms`,
  easeMorph: SPRING_PRESETS.morph.easing,
  durSmooth: `${SPRING_PRESETS.smooth.durationMs}ms`,
  easeSmooth: SPRING_PRESETS.smooth.easing,
  durExitFast: `${CUBIC_PRESETS.exitFast.durationMs}ms`,
  durExitPanel: `${CUBIC_PRESETS.exitPanel.durationMs}ms`,
  easeExit: CUBIC_PRESETS.exitFast.easing,
  durReducedFade: `${REDUCED_FADE_MS}ms`,
  easeReducedFade: 'cubic-bezier(0.2, 0, 0, 1)',
  staggerStep: `${STAGGER_STEP_MS}ms`,
  staggerCap: `${STAGGER_CAP_MS}ms`,
});

function buildTokenDeclarations(): string {
  return [
    `  --ap-dur-micro: ${MOTION_TOKENS.durMicro};`,
    `  --ap-ease-micro: ${MOTION_TOKENS.easeMicro};`,
    `  --ap-dur-press: ${MOTION_TOKENS.durPress};`,
    `  --ap-ease-press: ${MOTION_TOKENS.easePress};`,
    `  --ap-dur-snappy: ${MOTION_TOKENS.durSnappy};`,
    `  --ap-ease-snappy: ${MOTION_TOKENS.easeSnappy};`,
    `  --ap-dur-morph: ${MOTION_TOKENS.durMorph};`,
    `  --ap-ease-morph: ${MOTION_TOKENS.easeMorph};`,
    `  --ap-dur-smooth: ${MOTION_TOKENS.durSmooth};`,
    `  --ap-ease-smooth: ${MOTION_TOKENS.easeSmooth};`,
    `  --ap-dur-exit-fast: ${MOTION_TOKENS.durExitFast};`,
    `  --ap-dur-exit-panel: ${MOTION_TOKENS.durExitPanel};`,
    `  --ap-ease-exit: ${MOTION_TOKENS.easeExit};`,
    `  --ap-dur-reduced-fade: ${MOTION_TOKENS.durReducedFade};`,
    `  --ap-ease-reduced-fade: ${MOTION_TOKENS.easeReducedFade};`,
    `  --ap-stagger-step: ${MOTION_TOKENS.staggerStep};`,
    `  --ap-stagger-cap: ${MOTION_TOKENS.staggerCap};`,
  ].join('\n');
}

function buildReducedDeclarations(): string {
  return [
    `  --ap-dur-press: 0ms;`,
    `  --ap-dur-snappy: ${MOTION_TOKENS.durReducedFade};`,
    `  --ap-ease-snappy: ${MOTION_TOKENS.easeReducedFade};`,
    `  --ap-dur-morph: 0ms;`,
    `  --ap-dur-smooth: ${MOTION_TOKENS.durReducedFade};`,
    `  --ap-ease-smooth: ${MOTION_TOKENS.easeReducedFade};`,
    `  --ap-dur-exit-fast: ${MOTION_TOKENS.durReducedFade};`,
    `  --ap-dur-exit-panel: ${MOTION_TOKENS.durReducedFade};`,
    `  --ap-ease-exit: ${MOTION_TOKENS.easeReducedFade};`,
    `  --ap-stagger-step: 0ms;`,
    `  --ap-stagger-cap: 0ms;`,
  ].join('\n');
}

function buildOffDeclarations(): string {
  return [
    `  --ap-dur-micro: 0.001ms;`,
    `  --ap-dur-press: 0.001ms;`,
    `  --ap-dur-snappy: 0.001ms;`,
    `  --ap-dur-morph: 0.001ms;`,
    `  --ap-dur-smooth: 0.001ms;`,
    `  --ap-dur-exit-fast: 0.001ms;`,
    `  --ap-dur-exit-panel: 0.001ms;`,
    `  --ap-dur-reduced-fade: 0.001ms;`,
    `  --ap-stagger-step: 0ms;`,
    `  --ap-stagger-cap: 0ms;`,
  ].join('\n');
}

/**
 * Builds the Light DOM motion token stylesheet scoped to `:root[data-apogee-active='1']`.
 */
export function buildLightDomMotionCss(): string {
  return [
    `/* Apogee Zero-Overshoot Motion Tokens (Light DOM) */`,
    `:root[data-apogee-active='1'] {\n${buildTokenDeclarations()}\n}`,
    `:root[data-apogee-active='1'][data-apogee-motion='reduced'] {\n${buildReducedDeclarations()}\n}`,
    `:root[data-apogee-active='1'][data-apogee-motion='off'] {\n${buildOffDeclarations()}\n}`,
    `@media (prefers-reduced-motion: reduce) {`,
    `  :root[data-apogee-active='1']:not([data-apogee-motion='off']) {\n${buildReducedDeclarations()}\n  }`,
    `}`,
    `/* Zero-DOM-injection pseudo-element gliding indicator geometry (WAAPI-compatible: no !important on animated props) */`,
    `:root[data-apogee-active='1']:not([data-apogee-motion='off']) [data-apogee-seg-glide='1'][data-apogee-seg-ready='1']::before {\n  content: '' !important;\n  position: absolute !important;\n  top: 0 !important;\n  left: 0 !important;\n  z-index: 0 !important;\n  pointer-events: none !important;\n  box-sizing: border-box !important;\n  border-radius: var(--ap-glide-r, 9999px);\n  width: var(--ap-glide-w, 0px);\n  height: var(--ap-glide-h, 0px);\n  transform: translate3d(var(--ap-glide-x, 0px), var(--ap-glide-y, 0px), 0);\n  opacity: var(--ap-glide-op, 0);\n}`,
  ].join('\n\n');
}

/**
 * Builds the Shadow DOM motion token stylesheet scoped to `:host`.
 */
export function buildShadowDomMotionCss(): string {
  return [
    `/* Apogee Zero-Overshoot Motion Tokens (Shadow DOM) */`,
    `:host {\n${buildTokenDeclarations()}\n}`,
    `:host([data-apogee-motion='reduced']) {\n${buildReducedDeclarations()}\n}`,
    `:host([data-apogee-motion='off']) {\n${buildOffDeclarations()}\n}`,
    `:host([data-apogee-motion='off']) *,`,
    `:host([data-apogee-motion='off']) *::before,`,
    `:host([data-apogee-motion='off']) *::after {`,
    `  transition-duration: 0.001ms !important;`,
    `  animation-duration: 0.001ms !important;`,
    `}`,
    `@media (prefers-reduced-motion: reduce) {`,
    `  :host(:not([data-apogee-motion='off'])) {\n${buildReducedDeclarations()}\n  }`,
    `}`,
  ].join('\n\n');
}

export const LIGHT_DOM_MOTION_CSS = buildLightDomMotionCss();
export const SHADOW_DOM_MOTION_CSS = buildShadowDomMotionCss();

/**
 * Checks whether the host OS / browser currently requests reduced motion.
 */
export function prefersSystemReducedMotion(win?: Window | null): boolean {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : null);
  if (!targetWin || typeof targetWin.matchMedia !== 'function') {
    return false;
  }
  try {
    return targetWin.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Resolves the effective `MotionTier` from Apogee's configured tier and the OS reduced-motion media query.
 * - `'off'` always wins (`0ms`).
 * - `'reduced'` stays `'reduced'`.
 * - `'precision'` downgrades to `'reduced'` when OS `prefers-reduced-motion: reduce` is enabled.
 */
export function resolveEffectiveMotionTier(
  configured: MotionTier | null | undefined,
  win?: Window | null
): MotionTier {
  if (configured === 'off') return 'off';
  if (configured === 'reduced') return 'reduced';
  return prefersSystemReducedMotion(win) ? 'reduced' : 'precision';
}

/**
 * Observes changes to `(prefers-reduced-motion: reduce)` with idempotent cleanup.
 */
export function observeReducedMotion(
  onChange: (reduced: boolean) => void,
  win?: Window | null
): () => void {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : null);
  if (!targetWin || typeof targetWin.matchMedia !== 'function') {
    return () => {};
  }
  let mql: MediaQueryList;
  try {
    mql = targetWin.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return () => {};
  }
  const handler = (ev: MediaQueryListEvent) => {
    onChange(Boolean(ev.matches));
  };
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', handler);
    return () => {
      mql.removeEventListener('change', handler);
    };
  }
  return () => {};
}
