import type {
  AuroraFrameRate,
  AuroraRippleConfig,
  ColorThemePreset,
  MotionTier,
} from '@apogee/protocol';
import { isColorThemePreset, type ResolvedStagePalette } from '@apogee/soft-glass';

/** Normalized RGB tuple in `[0, 1]` sRGB space for GPU uniforms and 2D fallback. */
export type Rgb01 = readonly [number, number, number];

/** 8-bit RGB tuple in `[0, 255]` space. */
export type Rgb255 = readonly [number, number, number];

/** Six normalized RGB spectrum stops ordered across the horizontal horizon / wave field. */
export type Rgb01Spectrum = readonly [Rgb01, Rgb01, Rgb01, Rgb01, Rgb01, Rgb01];

/** Complete resolved color set for one frame of the unified Aurora Ripple stage. */
export interface ResolvedAuroraColors {
  readonly isLight: boolean;
  /** Atmospheric top backdrop color. */
  readonly bgTop: Rgb01;
  /** Atmospheric bottom backdrop color. */
  readonly bgBottom: Rgb01;
  /** Primary volumetric horizon aurora hue (lower-right / main swell). */
  readonly auroraPrimary: Rgb01;
  /** Secondary sweeping horizon aurora hue (lower-left / mid swell). */
  readonly auroraSecondary: Rgb01;
  /** Bright luminous caustic core hue at the horizon & wave crests. */
  readonly auroraCore: Rgb01;
  /** Conformal perspective halftone lattice outer-edge tint color. */
  readonly dotShadow: Rgb01;
  /** Conformal perspective halftone lattice highlight color. */
  readonly dotCrest: Rgb01;
  /** Muted alphanumeric matrix base ink (`[0, 1]`). */
  readonly glyphInk: Rgb01;
  /** Active click-wave / aurora-coupled glyph highlight ink (`[0, 1]`). */
  readonly glyphWave: Rgb01;
  /** Six horizontal spectrum stops synchronized with the unified color theme. */
  readonly spectrumStops: Rgb01Spectrum;
  /** Horizontal multi-stop spectrum flow intensity (`0..1`). */
  readonly spectrumFlow: number;
  /** Active monospace font family CSS stack for glyph atlas rendering. */
  readonly fontFamily: string;
}

/** One active click-wave refraction impulse shared by the aurora field and halftone lattice. */
export interface StageImpulse {
  /** Normalized horizontal position in `[0, 1]` (left = 0, right = 1). */
  x: number;
  /** Normalized vertical position in `[0, 1]` (bottom = 0, top = 1, matching WebGL UV). */
  y: number;
  /** Elapsed age in seconds since click trigger. */
  ageSec: number;
  /** Initial amplitude multiplier (`0` = inactive slot). */
  amplitude: number;
}

/** Sanitized runtime parameters passed into the Aurora Ripple engine. */
export interface ResolvedAuroraConfig {
  readonly colorPreset: ColorThemePreset;
  readonly stagePalette?: ResolvedStagePalette;
  readonly frameRate: AuroraFrameRate;
  readonly auroraIntensity: number;
  readonly dotWaveIntensity: number;
  readonly matrixOpacity: number;
  readonly motionSpeed: number;
  readonly edgeAurora: boolean;
  readonly clickRipple: boolean;
  readonly interactiveHover: boolean;
  readonly maxFps: number;
  readonly motionTier: MotionTier;
  readonly monoFamily: string;
}

/** Per-frame uniform state consumed by both WebGL2 and Canvas 2D renderers. */
export interface AuroraFrameInput {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dpr: number;
  readonly timeSec: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly pointerStrength: number;
  readonly colors: ResolvedAuroraColors;
  readonly auroraIntensity: number;
  readonly dotWaveIntensity: number;
  readonly matrixOpacity: number;
  readonly edgeAurora: boolean;
  readonly impulses: readonly StageImpulse[];
  readonly gridCols: number;
  readonly gridRows: number;
  readonly cellWidthCss: number;
  readonly cellHeightCss: number;
  readonly cellData: Uint8Array;
  readonly cellDataDirty: boolean;
}

/** Backend renderer interface implemented by WebGL2 and Canvas 2D fallback. */
export interface AuroraStageRenderer {
  readonly backend: 'webgl2' | 'canvas2d';
  resize(widthPx: number, heightPx: number, dpr: number, gridCols: number, gridRows: number): void;
  draw(frame: AuroraFrameInput): void;
  invalidateAtlas(): void;
  dispose(): void;
}

export function sanitizeAuroraConfig(
  raw: AuroraRippleConfig | null | undefined,
  rawColorPreset: ColorThemePreset | null | undefined,
  maxFps: number,
  motionTier: MotionTier,
  monoFamily: string,
  stagePalette?: ResolvedStagePalette
): ResolvedAuroraConfig {
  const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  };

  const colorPreset: ColorThemePreset = isColorThemePreset(rawColorPreset)
    ? rawColorPreset
    : 'prism';

  const frameRate: AuroraFrameRate =
    raw?.frameRate === 'native' || raw?.frameRate === '60' || raw?.frameRate === '30'
      ? raw.frameRate
      : 'native';

  return {
    colorPreset,
    ...(stagePalette ? { stagePalette } : {}),
    frameRate,
    auroraIntensity: clamp(raw?.auroraIntensity, 0, 1.5, 0.3),
    dotWaveIntensity: clamp(raw?.dotWaveIntensity, 0, 1.5, 0.35),
    matrixOpacity: clamp(raw?.matrixOpacity, 0, 1, 0.4),
    motionSpeed: clamp(raw?.motionSpeed, 0, 2, 1.0),
    edgeAurora: raw?.edgeAurora === true,
    clickRipple: raw?.clickRipple !== false,
    interactiveHover: raw?.interactiveHover !== false,
    maxFps: clamp(maxFps, 1, 60, 30),
    motionTier,
    monoFamily: monoFamily.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono',
  };
}
