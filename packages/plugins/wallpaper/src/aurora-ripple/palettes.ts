import type { AuroraPalettePreset } from '@apogee/protocol';
import type { ResolvedAuroraColors, Rgb01 } from './types';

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

function mixRgb(a: Rgb01, b: Rgb01, t: number): Rgb01 {
  const k = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

function boostLuminance(c: Rgb01, lift: number): Rgb01 {
  return [
    Math.min(1, c[0] + (1 - c[0]) * lift),
    Math.min(1, c[1] + (1 - c[1]) * lift),
    Math.min(1, c[2] + (1 - c[2]) * lift),
  ];
}

interface FixedMoodRecipe {
  readonly dark: Omit<ResolvedAuroraColors, 'isLight' | 'fontFamily'>;
  readonly light: Omit<ResolvedAuroraColors, 'isLight' | 'fontFamily'>;
}

const FIXED_MOODS: Readonly<Record<Exclude<AuroraPalettePreset, 'follow-theme'>, FixedMoodRecipe>> = {
  // Deep Antigravity onboarding electric cobalt & cyan-azure horizon (matches reference image)
  cobalt: {
    dark: {
      bgTop: hexToRgb01('#07090e'),
      bgBottom: hexToRgb01('#0a1224'),
      auroraPrimary: hexToRgb01('#1760ff'),
      auroraSecondary: hexToRgb01('#1b49c4'),
      auroraCore: hexToRgb01('#7dd8ff'),
      dotShadow: hexToRgb01('#1c4db8'),
      dotCrest: hexToRgb01('#70c6ff'),
      glyphInk: hexToRgb01('#8c98ad'),
      glyphWave: hexToRgb01('#6cb6ff'),
    },
    light: {
      bgTop: hexToRgb01('#f6f9fe'),
      bgBottom: hexToRgb01('#e7f0fd'),
      auroraPrimary: hexToRgb01('#3b7aff'),
      auroraSecondary: hexToRgb01('#62a6ff'),
      auroraCore: hexToRgb01('#2463eb'),
      dotShadow: hexToRgb01('#5c8ef0'),
      dotCrest: hexToRgb01('#2563eb'),
      glyphInk: hexToRgb01('#66758f'),
      glyphWave: hexToRgb01('#2563eb'),
    },
  },
  // Polar teal / cyan / violet curtain (inspired by MIT hippone/dsh-aurora-background)
  aurora: {
    dark: {
      bgTop: hexToRgb01('#06090f'),
      bgBottom: hexToRgb01('#071a24'),
      auroraPrimary: hexToRgb01('#1ad6b8'),
      auroraSecondary: hexToRgb01('#5c52f2'),
      auroraCore: hexToRgb01('#8ff7e8'),
      dotShadow: hexToRgb01('#1f7d8a'),
      dotCrest: hexToRgb01('#6ee7dc'),
      glyphInk: hexToRgb01('#8499a8'),
      glyphWave: hexToRgb01('#5eead4'),
    },
    light: {
      bgTop: hexToRgb01('#f5faf9'),
      bgBottom: hexToRgb01('#e4f3f2'),
      auroraPrimary: hexToRgb01('#14b8a6'),
      auroraSecondary: hexToRgb01('#7c5cff'),
      auroraCore: hexToRgb01('#0d9488'),
      dotShadow: hexToRgb01('#4fb8b0'),
      dotCrest: hexToRgb01('#0f766e'),
      glyphInk: hexToRgb01('#5d747a'),
      glyphWave: hexToRgb01('#0d9488'),
    },
  },
  // Deep indigo / magenta / warm horizon shimmer
  nebula: {
    dark: {
      bgTop: hexToRgb01('#07060f'),
      bgBottom: hexToRgb01('#180d29'),
      auroraPrimary: hexToRgb01('#8b5cf6'),
      auroraSecondary: hexToRgb01('#d946ef'),
      auroraCore: hexToRgb01('#e4b4ff'),
      dotShadow: hexToRgb01('#5b38a8'),
      dotCrest: hexToRgb01('#c796ff'),
      glyphInk: hexToRgb01('#928aa8'),
      glyphWave: hexToRgb01('#c084fc'),
    },
    light: {
      bgTop: hexToRgb01('#f9f7fc'),
      bgBottom: hexToRgb01('#efe8fb'),
      auroraPrimary: hexToRgb01('#7c3aed'),
      auroraSecondary: hexToRgb01('#c026d3'),
      auroraCore: hexToRgb01('#6d28d9'),
      dotShadow: hexToRgb01('#8d6be0'),
      dotCrest: hexToRgb01('#6d28d9'),
      glyphInk: hexToRgb01('#6f6885'),
      glyphWave: hexToRgb01('#7c3aed'),
    },
  },
  // Restrained warm solar amber horizon (pairs with Graphite Warm & Alabaster Light)
  amber: {
    dark: {
      bgTop: hexToRgb01('#0b0a09'),
      bgBottom: hexToRgb01('#1c150c'),
      auroraPrimary: hexToRgb01('#d98636'),
      auroraSecondary: hexToRgb01('#a35a24'),
      auroraCore: hexToRgb01('#ffd89c'),
      dotShadow: hexToRgb01('#8a5220'),
      dotCrest: hexToRgb01('#f2bc74'),
      glyphInk: hexToRgb01('#9e958a'),
      glyphWave: hexToRgb01('#eab062'),
    },
    light: {
      bgTop: hexToRgb01('#faf8f3'),
      bgBottom: hexToRgb01('#f4eadb'),
      auroraPrimary: hexToRgb01('#d97706'),
      auroraSecondary: hexToRgb01('#ea580c'),
      auroraCore: hexToRgb01('#b45309'),
      dotShadow: hexToRgb01('#cc8b42'),
      dotCrest: hexToRgb01('#b45309'),
      glyphInk: hexToRgb01('#7a7065'),
      glyphWave: hexToRgb01('#c26810'),
    },
  },
  // Ultra-quiet titanium silver monochrome for deep focus
  monochrome: {
    dark: {
      bgTop: hexToRgb01('#07080a'),
      bgBottom: hexToRgb01('#11141a'),
      auroraPrimary: hexToRgb01('#7a8799'),
      auroraSecondary: hexToRgb01('#4b5563'),
      auroraCore: hexToRgb01('#d8e0eb'),
      dotShadow: hexToRgb01('#4e5866'),
      dotCrest: hexToRgb01('#b8c4d4'),
      glyphInk: hexToRgb01('#858e9b'),
      glyphWave: hexToRgb01('#d1d9e6'),
    },
    light: {
      bgTop: hexToRgb01('#f8f9fb'),
      bgBottom: hexToRgb01('#eaedf2'),
      auroraPrimary: hexToRgb01('#64748b'),
      auroraSecondary: hexToRgb01('#94a3b8'),
      auroraCore: hexToRgb01('#334155'),
      dotShadow: hexToRgb01('#7b8799'),
      dotCrest: hexToRgb01('#334155'),
      glyphInk: hexToRgb01('#6b7280'),
      glyphWave: hexToRgb01('#334155'),
    },
  },
};

export function buildMonoFontStack(primaryRaw: string): string {
  const clean = primaryRaw.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono';
  const quoted = /^[a-z0-9-]+$/i.test(clean) ? clean : `'${clean.replace(/'/g, "\\'")}'`;
  return `${quoted}, 'Maple Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, Consolas, monospace`;
}

/**
 * Resolves the active `AuroraPalettePreset` + live document theme tokens into GPU-ready colors.
 * For `follow-theme`, reads `--apogee-*` tokens directly from `:root` so `Zenith Dark` yields
 * deep cobalt horizon aurora, `Graphite Warm` yields warm amber, and light schemes stay legible.
 */
export function resolveAuroraColors(
  preset: AuroraPalettePreset,
  monoFamily: string,
  root: HTMLElement = document.documentElement
): ResolvedAuroraColors {
  let cs: CSSStyleDeclaration | null = null;
  try {
    cs = getComputedStyle(root);
  } catch {
    cs = null;
  }

  const isLight = root.getAttribute('data-apogee-scheme') === 'light';
  const fontFamily = buildMonoFontStack(monoFamily);

  if (preset !== 'follow-theme') {
    const fixed = FIXED_MOODS[preset] ?? FIXED_MOODS.cobalt;
    const recipe = isLight ? fixed.light : fixed.dark;
    return {
      isLight,
      fontFamily,
      ...recipe,
    };
  }

  const activePaletteId = root.getAttribute('data-apogee-palette') ?? 'zenith-dark';

  // For curated built-in palettes, pair directly with their calibrated horizon harmony.
  if (activePaletteId === 'zenith-dark') {
    const r = isLight ? FIXED_MOODS.cobalt.light : FIXED_MOODS.cobalt.dark;
    return { isLight, fontFamily, ...r };
  }
  if (activePaletteId === 'graphite-warm') {
    const r = isLight ? FIXED_MOODS.amber.light : FIXED_MOODS.amber.dark;
    return { isLight, fontFamily, ...r };
  }
  if (activePaletteId === 'porcelain-cool') {
    const r = isLight ? FIXED_MOODS.cobalt.light : FIXED_MOODS.cobalt.dark;
    return { isLight, fontFamily, ...r };
  }
  if (activePaletteId === 'alabaster-light') {
    const r = isLight ? FIXED_MOODS.amber.light : FIXED_MOODS.amber.dark;
    return { isLight, fontFamily, ...r };
  }

  // Adaptive or custom `:root` tokens: synthesize clean horizon colors from CSS variables.
  const baseDefault: Rgb01 = isLight ? [0.97, 0.98, 0.99] : [0.035, 0.045, 0.065];
  const accentDefault: Rgb01 = isLight ? [0.18, 0.36, 1.0] : [0.22, 0.52, 1.0];
  const mutedDefault: Rgb01 = isLight ? [0.4, 0.45, 0.54] : [0.55, 0.59, 0.67];

  const zoneA = parseCssColorToRgb01(cs?.getPropertyValue('--apogee-zone-a'), baseDefault);
  const accent = parseCssColorToRgb01(cs?.getPropertyValue('--apogee-accent'), accentDefault);
  const gradStart = parseCssColorToRgb01(cs?.getPropertyValue('--apogee-gradient-start'), accent);
  const gradEnd = parseCssColorToRgb01(
    cs?.getPropertyValue('--apogee-gradient-end'),
    boostLuminance(accent, 0.25)
  );
  const inkMuted = parseCssColorToRgb01(cs?.getPropertyValue('--apogee-ink-muted'), mutedDefault);

  if (isLight) {
    return {
      isLight: true,
      fontFamily,
      bgTop: zoneA,
      bgBottom: mixRgb(zoneA, gradStart, 0.14),
      auroraPrimary: gradStart,
      auroraSecondary: gradEnd,
      auroraCore: accent,
      dotShadow: mixRgb(gradStart, zoneA, 0.28),
      dotCrest: accent,
      glyphInk: inkMuted,
      glyphWave: accent,
    };
  }

  return {
    isLight: false,
    fontFamily,
    bgTop: mixRgb(zoneA, [0.02, 0.03, 0.05], 0.45),
    bgBottom: mixRgb(zoneA, gradStart, 0.16),
    auroraPrimary: gradStart,
    auroraSecondary: mixRgb(gradEnd, [0.08, 0.22, 0.62], 0.35),
    auroraCore: boostLuminance(gradEnd, 0.45),
    dotShadow: mixRgb(gradStart, [0.05, 0.08, 0.16], 0.45),
    dotCrest: boostLuminance(gradEnd, 0.28),
    glyphInk: inkMuted,
    glyphWave: boostLuminance(accent, 0.22),
  };
}
