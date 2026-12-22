import type { ColorThemePreset } from '@apogee/protocol';
import {
  COLOR_THEME_PRESETS,
  isColorThemePreset,
  type ResolvedStagePalette,
} from '@apogee/soft-glass';
import type { ResolvedAuroraColors, Rgb01, Rgb01Spectrum } from './types';

function hexToRgb01(hex: string): Rgb01 {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    return [r / 255, g / 255, b / 255];
  }
  if (clean.length >= 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [0.22, 0.52, 1.0];
}

export function parseCssColorToRgb01(cssColor: string | null | undefined, fallback: Rgb01): Rgb01 {
  const raw = (cssColor ?? '').trim();
  if (!raw) return fallback;
  if (raw.startsWith('#')) {
    return hexToRgb01(raw);
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(raw);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [
        Math.max(0, Math.min(255, r)) / 255,
        Math.max(0, Math.min(255, g)) / 255,
        Math.max(0, Math.min(255, b)) / 255,
      ];
    }
  }
  return fallback;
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
  const spectrumStops = stage.spectrumStops.map((hex) => hexToRgb01(hex)) as unknown as Rgb01Spectrum;

  return {
    isLight,
    fontFamily,
    bgTop: hexToRgb01(stage.bgTop),
    bgBottom: hexToRgb01(stage.bgBottom),
    auroraPrimary: spectrumStops[4],
    auroraSecondary: spectrumStops[1],
    auroraCore: hexToRgb01(stage.auroraCore),
    dotShadow: hexToRgb01(stage.dotShadow),
    dotCrest: hexToRgb01(stage.dotCrest),
    glyphInk: hexToRgb01(stage.glyphInk),
    glyphWave: hexToRgb01(stage.glyphWave),
    spectrumStops,
    spectrumFlow: stage.spectrumFlow,
  };
}
