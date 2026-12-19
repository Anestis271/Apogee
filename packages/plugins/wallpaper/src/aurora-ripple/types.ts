import type {
  AuroraFrameRate,
  AuroraPalettePreset,
  AuroraRippleConfig,
  MotionTier,
} from '@apogee/protocol';

/** Normalized RGB tuple in `[0, 1]` sRGB space for GPU uniforms and 2D fallback. */
export type Rgb01 = readonly [number, number, number];

/** 8-bit RGB tuple in `[0, 255]` space. */
export type Rgb255 = readonly [number, number, number];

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
  /** 3D perspective dot-wave trough color. */
  readonly dotShadow: Rgb01;
  /** 3D perspective dot-wave crest color. */
  readonly dotCrest: Rgb01;
  /** Muted alphanumeric matrix base ink (`[0, 1]`). */
  readonly glyphInk: Rgb01;
  /** Active click-wave / aurora-coupled glyph highlight ink (`[0, 1]`). */
  readonly glyphWave: Rgb01;
  /** Active monospace font family CSS stack for glyph atlas rendering. */
  readonly fontFamily: string;
}

/** One active click-wave ring impulse shared by the 3D dot wave and horizon aurora shimmer. */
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
  readonly palette: AuroraPalettePreset;
  readonly frameRate: AuroraFrameRate;
  readonly auroraIntensity: number;
  readonly dotWaveIntensity: number;
  readonly matrixOpacity: number;
  readonly motionSpeed: number;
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
  maxFps: number,
  motionTier: MotionTier,
  monoFamily: string
): ResolvedAuroraConfig {
  const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  };
  const palette: AuroraPalettePreset =
    raw?.palette === 'cobalt' ||
    raw?.palette === 'aurora' ||
    raw?.palette === 'nebula' ||
    raw?.palette === 'amber' ||
    raw?.palette === 'monochrome' ||
    raw?.palette === 'follow-theme'
      ? raw.palette
      : 'follow-theme';

  const frameRate: AuroraFrameRate =
    raw?.frameRate === 'native' || raw?.frameRate === '60' || raw?.frameRate === '30'
      ? raw.frameRate
      : 'native';

  return {
    palette,
    frameRate,
    auroraIntensity: clamp(raw?.auroraIntensity, 0, 1.5, 1.0),
    dotWaveIntensity: clamp(raw?.dotWaveIntensity, 0, 1.5, 0.9),
    matrixOpacity: clamp(raw?.matrixOpacity, 0, 1, 0.38),
    motionSpeed: clamp(raw?.motionSpeed, 0, 2, 1.0),
    clickRipple: raw?.clickRipple !== false,
    interactiveHover: raw?.interactiveHover !== false,
    maxFps: clamp(maxFps, 1, 60, 30),
    motionTier,
    monoFamily: monoFamily.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono',
  };
}
