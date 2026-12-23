import type { ColorThemePreset } from '@apogee/protocol';
import {
  COLOR_THEME_PRESETS,
  isColorThemePreset,
  parseCssColorToRgb01 as parseSoftGlassCssColorToRgb01,
  type ResolvedStagePalette,
} from '@apogee/soft-glass';
import type { ResolvedAuroraColors, Rgb01, Rgb01Spectrum } from './types';

const AURORA_FALLBACK_RGB01: Rgb01 = [0.22, 0.52, 1.0];

export function parseCssColorToRgb01(
  cssColor: string | null | undefined,
  fallback: Rgb01 = AURORA_FALLBACK_RGB01
): Rgb01 {
  return parseSoftGlassCssColorToRgb01(cssColor, fallback);
}

export function buildMonoFontStack(primaryRaw: string): string {
  const clean = primaryRaw.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono';
  const quoted = /^[a-z0-9-]+$/i.test(clean) ? clean : `'${clean.replace(/'/g, "\\'")}'`;
  return `${quoted}, 'Maple Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, Consolas, monospace`;
}

/**
 * Resolves the active unified `ColorThemePreset` + live host dark/light scheme into GPU-ready
 * Aurora Ripple colors, including the full 6-stop horizontal spectrum (`spectrumStops`).
 */
export function resolveAuroraColors(
  preset: ColorThemePreset,
  monoFamily: string,
  root: HTMLElement = document.documentElement,
  schemeOverride?: 'dark' | 'light',
  stageOverride?: ResolvedStagePalette
): ResolvedAuroraColors {
  const isLight =
    schemeOverride !== undefined
      ? schemeOverride === 'light'
      : root.getAttribute('data-apogee-scheme') === 'light';
  const fontFamily = buildMonoFontStack(monoFamily);
  const safePreset: ColorThemePreset = isColorThemePreset(preset) ? preset : 'prism';
  const stage = stageOverride ?? COLOR_THEME_PRESETS[safePreset][isLight ? 'light' : 'dark'].stage;
  const spectrumStops = stage.spectrumStops.map((hex) =>
    parseCssColorToRgb01(hex, AURORA_FALLBACK_RGB01)
  ) as unknown as Rgb01Spectrum;

  return {
    isLight,
    fontFamily,
    bgTop: parseCssColorToRgb01(stage.bgTop, AURORA_FALLBACK_RGB01),
    bgBottom: parseCssColorToRgb01(stage.bgBottom, AURORA_FALLBACK_RGB01),
    auroraPrimary: spectrumStops[4],
    auroraSecondary: spectrumStops[1],
    auroraCore: parseCssColorToRgb01(stage.auroraCore, AURORA_FALLBACK_RGB01),
    dotShadow: parseCssColorToRgb01(stage.dotShadow, AURORA_FALLBACK_RGB01),
    dotCrest: parseCssColorToRgb01(stage.dotCrest, AURORA_FALLBACK_RGB01),
    glyphInk: parseCssColorToRgb01(stage.glyphInk, AURORA_FALLBACK_RGB01),
    glyphWave: parseCssColorToRgb01(stage.glyphWave, AURORA_FALLBACK_RGB01),
    spectrumStops,
    spectrumFlow: stage.spectrumFlow,
  };
}
