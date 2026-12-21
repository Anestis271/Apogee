import type {
  AdaptivePalette,
  ApogeeConfig,
  ColorThemePreset,
  PaletteTokenSet,
  WallpaperSource,
} from '@apogee/protocol';
import {
  POINT_LIGHT_PRESETS,
  type PointLightColorStop,
  type SoftGlassPointLightConfig,
} from './types';

export type HostColorScheme = 'dark' | 'light';
export type SixColorStops = readonly [string, string, string, string, string, string];

export interface ResolvedStagePalette {
  readonly bgTop: string;
  readonly bgBottom: string;
  readonly auroraCore: string;
  readonly dotShadow: string;
  readonly dotCrest: string;
  readonly glyphInk: string;
  readonly glyphWave: string;
  readonly spectrumStops: SixColorStops;
  /** Weight in `[0, 1]` controlling horizontal 6-stop spectrum spread across the horizon. */
  readonly spectrumFlow: number;
}

export interface ColorThemeSchemeTokens {
  readonly zoneA: string;
  readonly zoneB: string;
  readonly elevated: string;
  readonly ink: string;
  readonly inkMuted: string;
  readonly hairline: string;
  readonly hairlineStrong: string;
  readonly topSheen: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly accentSoft: string;
  readonly gradientStart: string;
  readonly gradientEnd: string;
  readonly uiGradientStops: SixColorStops;
  readonly lightStops: SixColorStops;
  readonly stage: ResolvedStagePalette;
}

export interface ColorThemePresetDefinition {
  readonly id: ColorThemePreset;
  readonly dark: ColorThemeSchemeTokens;
  readonly light: ColorThemeSchemeTokens;
}

export interface ResolvedColorTheme extends ColorThemeSchemeTokens {
  readonly scheme: HostColorScheme;
  readonly source: 'preset' | 'follow-background';
  readonly preset: ColorThemePreset;
  readonly awaitingAdaptive: boolean;
  readonly isMonochromeAdaptive: boolean;
}

export const COLOR_THEME_PRESET_ORDER: readonly ColorThemePreset[] = Object.freeze([
  'prism',
  'aurora',
  'cobalt',
  'nebula',
  'amber',
  'mono',
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const DARK_NEUTRAL_BASE = Object.freeze({
  zoneA: '#090a0d',
  zoneB: '#12141a',
  elevated: '#181b24',
  ink: '#eceef2',
  inkMuted: '#8c95a6',
  hairline: 'rgba(255, 255, 255, 0.085)',
  hairlineStrong: 'rgba(255, 255, 255, 0.15)',
  topSheen: 'rgba(255, 255, 255, 0.06)',
});

const LIGHT_NEUTRAL_BASE = Object.freeze({
  zoneA: '#f7f9fc',
  zoneB: '#eceff5',
  elevated: '#ffffff',
  ink: '#141820',
  inkMuted: '#586171',
  hairline: 'rgba(15, 23, 42, 0.09)',
  hairlineStrong: 'rgba(15, 23, 42, 0.16)',
  topSheen: 'rgba(255, 255, 255, 0.55)',
});

function freezeStops(stops: SixColorStops): SixColorStops {
  return Object.freeze([...stops]) as unknown as SixColorStops;
}

function freezeSchemeTokens(tokens: ColorThemeSchemeTokens): ColorThemeSchemeTokens {
  return Object.freeze({
    ...tokens,
    uiGradientStops: freezeStops(tokens.uiGradientStops),
    lightStops: freezeStops(tokens.lightStops),
    stage: Object.freeze({
      ...tokens.stage,
      spectrumStops: freezeStops(tokens.stage.spectrumStops),
    }),
  });
}

function definePreset(
  id: ColorThemePreset,
  dark: ColorThemeSchemeTokens,
  light: ColorThemeSchemeTokens
): ColorThemePresetDefinition {
  return Object.freeze({
    id,
    dark: freezeSchemeTokens(dark),
    light: freezeSchemeTokens(light),
  });
}

const PRISM_LIGHT_STOPS: SixColorStops = [
  '#ff6b8b',
  '#ffca64',
  '#88f27a',
  '#4de8e0',
  '#6e9bff',
  '#d97bff',
];

const AURORA_LIGHT_STOPS: SixColorStops = [
  '#45e0c8',
  '#38bdf8',
  '#7898ff',
  '#a78bfa',
  '#e879c8',
  '#52d6e8',
];

const COBALT_LIGHT_STOPS: SixColorStops = [
  '#4f8dff',
  '#3bb4ff',
  '#6de4ff',
  '#7aa7ff',
  '#627eff',
  '#589cff',
];

const NEBULA_LIGHT_STOPS: SixColorStops = [
  '#7c83ff',
  '#b078ff',
  '#ec6fd0',
  '#f6a868',
  '#5cc8ff',
  '#8b74ff',
];

const AMBER_LIGHT_STOPS: SixColorStops = [
  '#f0b36a',
  '#f6cd84',
  '#e39660',
  '#c8a684',
  '#e9be7c',
  '#f2aa6c',
];

const MONO_LIGHT_STOPS: SixColorStops = [
  '#cfd8e3',
  '#e2e8f0',
  '#b8c4d4',
  '#d8e0ec',
  '#c2cddc',
  '#e6ecf5',
];

/**
 * Single Source of Truth (SSOT) for Apogee's unified built-in color themes.
 * Each theme supplies dual dark/light WCAG-AA-verified semantic accents, scheme-calibrated
 * 6-stop UI gradients, 6-stop luminous spectra, and matching Aurora Ripple stage recipes.
 */
export const COLOR_THEME_PRESETS: Readonly<Record<ColorThemePreset, ColorThemePresetDefinition>> =
  Object.freeze({
    prism: definePreset(
      'prism',
      {
        ...DARK_NEUTRAL_BASE,
        accent: '#5b8cff',
        onAccent: '#090a0d',
        accentSoft: 'rgba(91, 140, 255, 0.16)',
        gradientStart: '#ff7597',
        gradientEnd: '#cb7cff',
        uiGradientStops: ['#ff7597', '#f7c25b', '#7be37d', '#4fd9d5', '#6495ff', '#cb7cff'],
        lightStops: PRISM_LIGHT_STOPS,
        stage: {
          bgTop: '#07080d',
          bgBottom: '#0b1020',
          auroraCore: '#dff2ff',
          dotShadow: '#304372',
          dotCrest: '#8dc6ff',
          glyphInk: '#8b95aa',
          glyphWave: '#7ec8ff',
          spectrumStops: ['#ff5c8a', '#ffbe55', '#5ae68a', '#35dce0', '#548cff', '#c86cff'],
          spectrumFlow: 1.0,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        accent: '#2563eb',
        onAccent: '#ffffff',
        accentSoft: 'rgba(37, 99, 235, 0.11)',
        gradientStart: '#dc355d',
        gradientEnd: '#9333ea',
        uiGradientStops: ['#dc355d', '#c97b08', '#228b3a', '#0c8a8d', '#2563eb', '#9333ea'],
        lightStops: PRISM_LIGHT_STOPS,
        stage: {
          bgTop: '#f7f9fc',
          bgBottom: '#edf2fb',
          auroraCore: '#2563eb',
          dotShadow: '#6d83c7',
          dotCrest: '#2563eb',
          glyphInk: '#667389',
          glyphWave: '#2563eb',
          spectrumStops: ['#e84d78', '#e59a24', '#2eb864', '#14b0b8', '#3674f0', '#9f52e8'],
          spectrumFlow: 1.0,
        },
      }
    ),
    aurora: definePreset(
      'aurora',
      {
        ...DARK_NEUTRAL_BASE,
        accent: '#38d9c0',
        onAccent: '#071316',
        accentSoft: 'rgba(56, 217, 192, 0.16)',
        gradientStart: '#38d9c0',
        gradientEnd: '#a78bfa',
        uiGradientStops: ['#38d9c0', '#38bdf8', '#6e9bff', '#a78bfa', '#d87ae8', '#4fd6e8'],
        lightStops: AURORA_LIGHT_STOPS,
        stage: {
          bgTop: '#06090f',
          bgBottom: '#071a24',
          auroraCore: '#8ff7e8',
          dotShadow: '#1f7d8a',
          dotCrest: '#6ee7dc',
          glyphInk: '#8499a8',
          glyphWave: '#5eead4',
          spectrumStops: ['#1ad6b8', '#26b6e8', '#548cff', '#7c5cff', '#c46be8', '#2cd8d0'],
          spectrumFlow: 0.88,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        accent: '#0f766e',
        onAccent: '#ffffff',
        accentSoft: 'rgba(15, 118, 110, 0.11)',
        gradientStart: '#0d9488',
        gradientEnd: '#7c3aed',
        uiGradientStops: ['#0d9488', '#0284c7', '#2563eb', '#7c3aed', '#c026d3', '#0891b2'],
        lightStops: AURORA_LIGHT_STOPS,
        stage: {
          bgTop: '#f5faf9',
          bgBottom: '#e4f3f2',
          auroraCore: '#0d9488',
          dotShadow: '#4fb8b0',
          dotCrest: '#0f766e',
          glyphInk: '#5d747a',
          glyphWave: '#0d9488',
          spectrumStops: ['#14b8a6', '#0ea5e9', '#3b82f6', '#7c5cff', '#c04be0', '#06b6d4'],
          spectrumFlow: 0.88,
        },
      }
    ),
    cobalt: definePreset(
      'cobalt',
      {
        ...DARK_NEUTRAL_BASE,
        accent: '#5b8cff',
        onAccent: '#090a0d',
        accentSoft: 'rgba(91, 140, 255, 0.16)',
        gradientStart: '#4f8dff',
        gradientEnd: '#6de4ff',
        uiGradientStops: ['#4f8dff', '#3bb4ff', '#6de4ff', '#7aa7ff', '#627eff', '#589cff'],
        lightStops: COBALT_LIGHT_STOPS,
        stage: {
          bgTop: '#07090e',
          bgBottom: '#0a1224',
          auroraCore: '#7dd8ff',
          dotShadow: '#1c4db8',
          dotCrest: '#70c6ff',
          glyphInk: '#8c98ad',
          glyphWave: '#6cb6ff',
          spectrumStops: ['#1b49c4', '#1760ff', '#288cff', '#48b8ff', '#2b6eff', '#1d4ed8'],
          spectrumFlow: 0.55,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        accent: '#2463eb',
        onAccent: '#ffffff',
        accentSoft: 'rgba(36, 99, 235, 0.11)',
        gradientStart: '#1d4ed8',
        gradientEnd: '#0891b2',
        uiGradientStops: ['#1d4ed8', '#0284c7', '#0891b2', '#2563eb', '#4338ca', '#1e40af'],
        lightStops: COBALT_LIGHT_STOPS,
        stage: {
          bgTop: '#f6f9fe',
          bgBottom: '#e7f0fd',
          auroraCore: '#2463eb',
          dotShadow: '#5c8ef0',
          dotCrest: '#2563eb',
          glyphInk: '#66758f',
          glyphWave: '#2563eb',
          spectrumStops: ['#3b7aff', '#2563eb', '#0ea5e9', '#38bdf8', '#4f7cff', '#2463eb'],
          spectrumFlow: 0.55,
        },
      }
    ),
    nebula: definePreset(
      'nebula',
      {
        ...DARK_NEUTRAL_BASE,
        accent: '#a78bfa',
        onAccent: '#0d0a16',
        accentSoft: 'rgba(167, 139, 250, 0.16)',
        gradientStart: '#7c83ff',
        gradientEnd: '#e46fd0',
        uiGradientStops: ['#7c83ff', '#a78bfa', '#e46fd0', '#f0a068', '#60b8ff', '#8b74ff'],
        lightStops: NEBULA_LIGHT_STOPS,
        stage: {
          bgTop: '#07060f',
          bgBottom: '#180d29',
          auroraCore: '#e4b4ff',
          dotShadow: '#5b38a8',
          dotCrest: '#c796ff',
          glyphInk: '#928aa8',
          glyphWave: '#c084fc',
          spectrumStops: ['#5c68f5', '#8b5cf6', '#d946ef', '#f08468', '#4fa8f8', '#7c52f2'],
          spectrumFlow: 0.85,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        accent: '#7c3aed',
        onAccent: '#ffffff',
        accentSoft: 'rgba(124, 58, 237, 0.11)',
        gradientStart: '#4f46e5',
        gradientEnd: '#c026d3',
        uiGradientStops: ['#4f46e5', '#7c3aed', '#c026d3', '#d97706', '#0284c7', '#6d28d9'],
        lightStops: NEBULA_LIGHT_STOPS,
        stage: {
          bgTop: '#f9f7fc',
          bgBottom: '#efe8fb',
          auroraCore: '#6d28d9',
          dotShadow: '#8d6be0',
          dotCrest: '#6d28d9',
          glyphInk: '#6f6885',
          glyphWave: '#7c3aed',
          spectrumStops: ['#6366f1', '#7c3aed', '#c026d3', '#e07a52', '#3898e8', '#6d28d9'],
          spectrumFlow: 0.85,
        },
      }
    ),
    amber: definePreset(
      'amber',
      {
        ...DARK_NEUTRAL_BASE,
        zoneA: '#0c0c0b',
        zoneB: '#171614',
        elevated: '#201e1b',
        ink: '#f0eee9',
        inkMuted: '#9b968d',
        accent: '#e8a855',
        onAccent: '#120d07',
        accentSoft: 'rgba(232, 168, 85, 0.16)',
        gradientStart: '#f0b36a',
        gradientEnd: '#e39660',
        uiGradientStops: ['#f0b36a', '#f6cd84', '#e39660', '#d8a878', '#e9be7c', '#f2aa6c'],
        lightStops: AMBER_LIGHT_STOPS,
        stage: {
          bgTop: '#0b0a09',
          bgBottom: '#1c150c',
          auroraCore: '#ffd89c',
          dotShadow: '#8a5220',
          dotCrest: '#f2bc74',
          glyphInk: '#9e958a',
          glyphWave: '#eab062',
          spectrumStops: ['#b86424', '#d98636', '#f0b358', '#e38c46', '#c6742c', '#e6a04a'],
          spectrumFlow: 0.55,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        zoneA: '#faf9f5',
        zoneB: '#eeece6',
        elevated: '#ffffff',
        ink: '#17191d',
        inkMuted: '#5d6470',
        accent: '#b45309',
        onAccent: '#ffffff',
        accentSoft: 'rgba(180, 83, 9, 0.11)',
        gradientStart: '#b45309',
        gradientEnd: '#c2410c',
        uiGradientStops: ['#b45309', '#ca8a04', '#c2410c', '#9a6b3e', '#b87614', '#c2570e'],
        lightStops: AMBER_LIGHT_STOPS,
        stage: {
          bgTop: '#faf8f3',
          bgBottom: '#f4eadb',
          auroraCore: '#b45309',
          dotShadow: '#cc8b42',
          dotCrest: '#b45309',
          glyphInk: '#7a7065',
          glyphWave: '#c26810',
          spectrumStops: ['#d97706', '#ea580c', '#e6951d', '#c26810', '#d97706', '#b45309'],
          spectrumFlow: 0.55,
        },
      }
    ),
    mono: definePreset(
      'mono',
      {
        ...DARK_NEUTRAL_BASE,
        accent: '#cbd5e1',
        onAccent: '#0b0d11',
        accentSoft: 'rgba(203, 213, 225, 0.15)',
        gradientStart: '#b8c4d4',
        gradientEnd: '#e2e8f0',
        uiGradientStops: ['#b8c4d4', '#d8e0ec', '#94a3b8', '#cbd5e1', '#aebbc9', '#e2e8f0'],
        lightStops: MONO_LIGHT_STOPS,
        stage: {
          bgTop: '#07080a',
          bgBottom: '#11141a',
          auroraCore: '#d8e0eb',
          dotShadow: '#4e5866',
          dotCrest: '#b8c4d4',
          glyphInk: '#858e9b',
          glyphWave: '#d1d9e6',
          spectrumStops: ['#5d6776', '#7a8799', '#9aa6b8', '#707d8f', '#8996a8', '#646f80'],
          spectrumFlow: 0.35,
        },
      },
      {
        ...LIGHT_NEUTRAL_BASE,
        accent: '#334155',
        onAccent: '#ffffff',
        accentSoft: 'rgba(51, 65, 85, 0.11)',
        gradientStart: '#475569',
        gradientEnd: '#1e293b',
        uiGradientStops: ['#475569', '#334155', '#64748b', '#3f4d61', '#526074', '#1e293b'],
        lightStops: MONO_LIGHT_STOPS,
        stage: {
          bgTop: '#f8f9fb',
          bgBottom: '#eaedf2',
          auroraCore: '#334155',
          dotShadow: '#7b8799',
          dotCrest: '#334155',
          glyphInk: '#6b7280',
          glyphWave: '#334155',
          spectrumStops: ['#64748b', '#7b8799', '#94a3b8', '#64748b', '#475569', '#7b8799'],
          spectrumFlow: 0.35,
        },
      }
    ),
  });

export function isColorThemePreset(value: unknown): value is ColorThemePreset {
  return (
    value === 'prism' ||
    value === 'aurora' ||
    value === 'cobalt' ||
    value === 'nebula' ||
    value === 'amber' ||
    value === 'mono'
  );
}

/** True when any Plane-0 full-bleed stage (procedural or media) is active. */
export function isStageActive(source: WallpaperSource | null | undefined): boolean {
  return Boolean(source && source.kind !== 'none');
}

/**
 * True when the active stage is external media (`static-image`, `video-loop`,
 * `wallpaper-engine-baked`, `wallpaper-engine-live`) rather than solid (`none`)
 * or the color-scheme-driven `aurora-ripple` stage.
 */
export function isMediaBackedStage(source: WallpaperSource | null | undefined): boolean {
  if (!source) return false;
  return (
    source.kind === 'static-image' ||
    source.kind === 'video-loop' ||
    source.kind === 'wallpaper-engine-baked' ||
    source.kind === 'wallpaper-engine-live'
  );
}

/** True when `ColorThemeMode::follow-background` is eligible for this stage source. */
export function canFollowBackground(source: WallpaperSource | null | undefined): boolean {
  return isMediaBackedStage(source);
}

function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : null;
}

function normalizeSixStops(
  raw: readonly string[] | null | undefined,
  fallback: SixColorStops
): SixColorStops {
  if (!Array.isArray(raw) || raw.length !== 6) {
    return fallback;
  }
  const out: string[] = [];
  for (const item of raw) {
    const hex = normalizeHex(item);
    if (!hex) {
      return fallback;
    }
    out.push(hex);
  }
  return out as unknown as SixColorStops;
}

function synthesizeStageFromAdaptive(
  tokens: PaletteTokenSet,
  uiStops: SixColorStops,
  lightStops: SixColorStops,
  scheme: HostColorScheme
): ResolvedStagePalette {
  const baseStage = COLOR_THEME_PRESETS.cobalt[scheme].stage;
  return {
    bgTop: normalizeHex(tokens.zoneA) ?? baseStage.bgTop,
    bgBottom: normalizeHex(tokens.zoneB) ?? baseStage.bgBottom,
    auroraCore: scheme === 'light' ? normalizeHex(tokens.accent) ?? baseStage.auroraCore : lightStops[0],
    dotShadow: normalizeHex(tokens.gradientEnd) ?? baseStage.dotShadow,
    dotCrest: normalizeHex(tokens.accent) ?? baseStage.dotCrest,
    glyphInk: normalizeHex(tokens.inkMuted) ?? baseStage.glyphInk,
    glyphWave: normalizeHex(tokens.accent) ?? baseStage.glyphWave,
    spectrumStops: scheme === 'light' ? uiStops : lightStops,
    spectrumFlow: 0.9,
  };
}

/**
 * Resolves the active unified color theme from SSOT config, live host dark/light scheme,
 * and optional out-of-process OKLCH `AdaptivePalette`.
 *
 * Guarantees:
 * - Zero circular color dependencies: when stage is `none` or `aurora-ripple`,
 *   `follow-background` deterministically resolves to `colorScheme.preset`.
 * - When `follow-background` is eligible but `adaptive` is not yet ready, falls back to
 *   `colorScheme.preset` with `awaitingAdaptive: true`.
 */
export function resolveColorTheme(
  cfg: Pick<ApogeeConfig, 'theme' | 'wallpaper'> | null | undefined,
  hostScheme: HostColorScheme,
  adaptive: AdaptivePalette | null
): ResolvedColorTheme {
  const scheme: HostColorScheme = hostScheme === 'light' ? 'light' : 'dark';
  const rawPreset = cfg?.theme?.colorScheme?.preset;
  const preset: ColorThemePreset = isColorThemePreset(rawPreset) ? rawPreset : 'prism';
  const requestedMode = cfg?.theme?.colorScheme?.mode === 'follow-background'
    ? 'follow-background'
    : 'preset';
  const eligible = canFollowBackground(cfg?.wallpaper?.source);
  const presetTokens = COLOR_THEME_PRESETS[preset][scheme];

  if (requestedMode === 'follow-background' && eligible) {
    if (adaptive) {
      const tok = scheme === 'light' ? adaptive.light : adaptive.dark;
      const lightStops = normalizeSixStops(adaptive.lightStops, presetTokens.lightStops);
      const uiGradientStops = normalizeSixStops(
        tok?.uiGradientStops,
        presetTokens.uiGradientStops
      );
      const accent = normalizeHex(tok?.accent) ?? presetTokens.accent;
      const onAccent = normalizeHex(tok?.onAccent) ?? presetTokens.onAccent;
      const gradientStart = normalizeHex(tok?.gradientStart) ?? uiGradientStops[0];
      const gradientEnd = normalizeHex(tok?.gradientEnd) ?? uiGradientStops[5];
      return {
        scheme,
        source: 'follow-background',
        preset,
        awaitingAdaptive: false,
        isMonochromeAdaptive: Boolean(adaptive.isMonochrome),
        zoneA: normalizeHex(tok?.zoneA) ?? presetTokens.zoneA,
        zoneB: normalizeHex(tok?.zoneB) ?? presetTokens.zoneB,
        elevated: normalizeHex(tok?.elevated) ?? presetTokens.elevated,
        ink: normalizeHex(tok?.ink) ?? presetTokens.ink,
        inkMuted: normalizeHex(tok?.inkMuted) ?? presetTokens.inkMuted,
        hairline: tok?.hairline || presetTokens.hairline,
        hairlineStrong: tok?.hairlineStrong || presetTokens.hairlineStrong,
        topSheen: scheme === 'light' ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.06)',
        accent,
        onAccent,
        accentSoft: tok?.accentSoft || presetTokens.accentSoft,
        gradientStart,
        gradientEnd,
        uiGradientStops,
        lightStops,
        stage: synthesizeStageFromAdaptive(tok, uiGradientStops, lightStops, scheme),
      };
    }

    return {
      ...presetTokens,
      scheme,
      source: 'follow-background',
      preset,
      awaitingAdaptive: true,
      isMonochromeAdaptive: false,
    };
  }

  return {
    ...presetTokens,
    scheme,
    source: 'preset',
    preset,
    awaitingAdaptive: false,
    isMonochromeAdaptive: false,
  };
}

export function buildLinearGradientCss(stops: readonly string[], angleDeg = 90): string {
  if (!Array.isArray(stops) || stops.length === 0) return 'none';
  const safeAngle = typeof angleDeg === 'number' && Number.isFinite(angleDeg) ? angleDeg : 90;
  return `linear-gradient(${safeAngle}deg, ${stops.join(', ')})`;
}

/**
 * Single SSOT Plane-3 cursor point-light config patch builder shared by `theme-optics` and `console`.
 * Uses pure neutral soft white when `cfg.softGlass.pureWhiteLight` is enabled; otherwise drives the
 * 6-stop sectoral LUT directly from the resolved unified color theme's `lightStops`.
 */
export function buildUnifiedPointLightPatch(
  cfg: Pick<ApogeeConfig, 'theme' | 'softGlass' | 'wallpaper'> | null | undefined,
  hostScheme: HostColorScheme,
  adaptive: AdaptivePalette | null
): Partial<SoftGlassPointLightConfig> {
  const rawIntensity = cfg?.softGlass?.masterIntensity;
  const intensity =
    typeof rawIntensity === 'number' && Number.isFinite(rawIntensity)
      ? Math.max(0, Math.min(3, rawIntensity))
      : 1.65;
  const enabled = intensity > 0.001;
  const pureWhite = Boolean(cfg?.softGlass?.pureWhiteLight);

  const opticsBase = POINT_LIGHT_PRESETS['prism-sectoral'];
  if (pureWhite) {
    return {
      ...opticsBase,
      enabled,
      intensity,
      colorMode: 'solid',
      solidColor: '#fffdf7',
      sectorStops: opticsBase.sectorStops.map((s) => ({ ...s })),
    };
  }

  const resolved = resolveColorTheme(cfg, hostScheme, adaptive);
  const sectorStops: PointLightColorStop[] = resolved.lightStops.map((color, idx) => ({
    angleDeg: idx * 60,
    color,
  }));

  return {
    ...opticsBase,
    enabled,
    intensity,
    colorMode: 'sectoral',
    sectorStops,
  };
}
