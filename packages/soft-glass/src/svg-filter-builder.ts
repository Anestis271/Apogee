import type {
  SoftGlassExcludeRect,
  SoftGlassParams,
  SoftGlassPointLightLayer,
  SoftGlassRefractionMode,
  SoftGlassShape,
} from './types';
import {
  type GpuOctantTapResult,
  type ParametricGpuRefractionPackResult,
  type ParametricMaskPackResult,
  type ParametricMaskTileResult,
  type ParametricOctantTapResult,
  type ParametricRectSpec,
  type ParametricRimLensingPackResult,
  type ResolvedParametricRect,
  SdfMapCache,
  type SdfMaskTileResult,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeGpuShellRatios,
  computeMaxSafeRefractionScale,
  computeMinBarThickness,
  computeParametricMaskCap,
  computeParametricWedgeBucket,
  computeSquircleCornerSpan,
  getBlueNoiseDataUrl,
  quantizeDimension,
  resolveLPanelGeometry,
  resolveOpenEdges,
  resolveParametricLayoutMode,
  resolveParametricRect,
  serializeShapeKey,
} from './sdf-maps';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BLOOM_LUT_STEPS = 32;

export interface ResolvedSurfaceOptions {
  shape: SoftGlassShape;
  refractionMode: SoftGlassRefractionMode;
  viewportCulling: boolean;
  pointLight: boolean;
  pointLightLayer: SoftGlassPointLightLayer;
  excludeRects: SoftGlassExcludeRect[];
  applySquircleClip: boolean;
  skipFilterSdfClip: boolean;
  applyOuterShadow: boolean;
  disableDisplacement: boolean;
  disableRim: boolean;
  sizeQuantization: number;
  quantizeFilterPool: boolean;
  allowParametric: boolean;
  isBackdropPlate?: boolean;
  label?: string;
}

export interface BuiltFilterMetadata {
  quantizedWidth: number;
  quantizedHeight: number;
  displacementActive: boolean;
  chromaticDispersionActive: boolean;
  rimActive: boolean;
  bloomActive: boolean;
  blueNoiseActive: boolean;
  usedSdfMaps: boolean;
  cacheHit: boolean;
  parametricActive: boolean;
}

export interface ParametricFilterController {
  readonly structuralKey: string;
  readonly mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y' | 'l-panel-open' | 'rect-single-edge';
  readonly minSafeW: number;
  readonly minSafeH: number;
  update(
    width: number,
    height: number,
    shape: SoftGlassShape,
    params: SoftGlassParams,
    allowTemporaryStretch?: boolean
  ): void;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function fmt(v: number, decimals = 4): string {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(v * factor) / factor;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function roundSubpixel(v: number): number {
  return Math.max(0, Math.round(v * 100) / 100);
}

export function srgbToLinear(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

export function createSvgElement(
  doc: Document,
  tag: string,
  attrs?: Record<string, string | number | undefined>
): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined) {
        el.setAttribute(key, String(value));
      }
    }
  }
  return el;
}

function buildFrostLiftTableValues(
  frostLift: number,
  frostGamma: number
): string {
  const lift = clamp(frostLift, 0, 0.6);
  const gamma = clamp(frostGamma, 0.5, 6);
  const values: string[] = [];
  let prev = 0;
  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    const raw = clamp(x + lift * Math.pow(1 - x, gamma), 0, 1);
    const out = raw < prev ? prev : raw;
    prev = out;
    values.push(fmt(out, 4));
  }
  return values.join(' ');
}

function buildBloomThresholdTableValues(
  bloomThreshold: number,
  linearLight: boolean
): string {
  const rawThr = clamp(bloomThreshold, 0, 0.99);
  const thr = linearLight ? srgbToLinear(rawThr) : rawThr;
  const values: string[] = [];

  if (thr <= 0.001) {
    for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
      values.push(fmt(i / BLOOM_LUT_STEPS, 4));
    }
    return values.join(' ');
  }

  const knee = Math.min(thr, linearLight ? 0.08 : 0.12);
  const invSpan = 1 / Math.max(0.05, 1 - thr);

  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    let out = 0;
    if (x <= thr - knee) {
      out = 0;
    } else if (x >= thr + knee) {
      out = (x - thr) * invSpan;
    } else {
      const soft = x - (thr - knee);
      out = ((soft * soft) / (4 * knee)) * invSpan;
    }
    values.push(fmt(clamp(out, 0, 1), 4));
  }

  return values.join(' ');
}

/**
 * Single-node zero-blur Soft Highlight Bloom LUT (`bloomRadius <= 0.5`):
 * Applies the exact soft-knee highlight glow (`x + s * hi - 0.35 * s * x * hi`)
 * directly on the already-frosted (`blurRadius` + `ambientScatterRadius`) transmittance field
 * in one `feComponentTransfer` (0 extra `feGaussianBlur` / RenderPass switches -> 180+ FPS on HiDPI).
 */
function buildSoftBloomLutTableValues(
  bloomStrength: number,
  bloomThreshold: number,
  linearLight: boolean
): string {
  const s = clamp(bloomStrength, 0, 1.5);
  const rawThr = clamp(bloomThreshold, 0, 0.99);
  const thr = linearLight ? srgbToLinear(rawThr) : rawThr;
  const knee = Math.min(thr, linearLight ? 0.08 : 0.12);
  const invSpan = 1 / Math.max(0.05, 1 - thr);
  const values: string[] = [];

  for (let i = 0; i <= BLOOM_LUT_STEPS; i++) {
    const x = i / BLOOM_LUT_STEPS;
    let hi = 0;
    if (thr <= 0.001) {
      hi = x;
    } else if (x <= thr - knee) {
      hi = 0;
    } else if (x >= thr + knee) {
      hi = (x - thr) * invSpan;
    } else {
      const soft = x - (thr - knee);
      hi = ((soft * soft) / (4 * knee)) * invSpan;
    }
    hi = clamp(hi, 0, 1);
    const out = clamp(x + s * hi - 0.35 * s * x * hi, 0, 1);
    values.push(fmt(out, 4));
  }

  return values.join(' ');
}

/**
 * Algebraically fuses `scale * sat(saturation) * RGB + offset` (with row 4 `0 0 0 1 0`)
 * into a single 4x5 `feColorMatrix` string (used for zero-offset highlight packing
 * `P_packed = 0.68 * sat * P` and `C^0`-continuous `ambientScatterMix -> 0` direct tonal evaluation).
 */
function buildScaledSaturateOffsetMatrixValues(
  saturation: number,
  scale: number,
  offset: number
): string {
  const s = saturation;
  const k = scale;
  const o = offset;

  const wr = 0.213;
  const wg = 0.715;
  const wb = 0.072;

  const r0 = (wr + (1 - wr) * s) * k;
  const r1 = (wg - wg * s) * k;
  const r2 = (wb - wb * s) * k;

  const g0 = (wr - wr * s) * k;
  const g1 = (wg + (1 - wg) * s) * k;
  const g2 = (wb - wb * s) * k;

  const b0 = (wr - wr * s) * k;
  const b1 = (wg - wg * s) * k;
  const b2 = (wb + (1 - wb) * s) * k;

  return (
    `${fmt(r0, 4)} ${fmt(r1, 4)} ${fmt(r2, 4)} 0 ${fmt(o, 4)}  ` +
    `${fmt(g0, 4)} ${fmt(g1, 4)} ${fmt(g2, 4)} 0 ${fmt(o, 4)}  ` +
    `${fmt(b0, 4)} ${fmt(b1, 4)} ${fmt(b2, 4)} 0 ${fmt(o, 4)}  ` +
    `0 0 0 1 0`
  );
}

/**
 * Algebraically fuses SVG `type="saturate"` (`rimSaturation`), linear
 * `slope=rimBrightness, intercept=rimLift`, and row-4 `rimIntensity` alpha scaling
 * into a single 4x5 `feColorMatrix` string (0 extra intensity node!).
 */
function buildFusedRimColorMatrixValues(
  saturation: number,
  brightness: number,
  lift: number,
  alphaScale = 1
): string {
  const s = saturation;
  const b = brightness;
  const l = lift;

  const wr = 0.213;
  const wg = 0.715;
  const wb = 0.072;

  const r0 = (wr + (1 - wr) * s) * b;
  const r1 = (wg - wg * s) * b;
  const r2 = (wb - wb * s) * b;

  const g0 = (wr - wr * s) * b;
  const g1 = (wg + (1 - wg) * s) * b;
  const g2 = (wb - wb * s) * b;

  const b0 = (wr - wr * s) * b;
  const b1 = (wg - wg * s) * b;
  const b2 = (wb + (1 - wb) * s) * b;

  return (
    `${fmt(r0, 4)} ${fmt(r1, 4)} ${fmt(r2, 4)} 0 ${fmt(l, 4)}  ` +
    `${fmt(g0, 4)} ${fmt(g1, 4)} ${fmt(g2, 4)} 0 ${fmt(l, 4)}  ` +
    `${fmt(b0, 4)} ${fmt(b1, 4)} ${fmt(b2, 4)} 0 ${fmt(l, 4)}  ` +
    `0 0 0 ${fmt(alphaScale, 4)} 0`
  );
}

export function buildFilterOpticsSignature(
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string {
  const branchFlags =
    (params.blurRadius > 0.01 ? 1 << 0 : 0) |
    (params.ambientScatterMix > 0.005 ? 1 << 1 : 0) |
    (params.ambientScatterRadius > 0.5 ? 1 << 2 : 0) |
    (clamp(params.frostLift * 0.44, 0, 0.25) > 0.001 ? 1 << 3 : 0) |
    (params.bloomStrength > 0.01 ? 1 << 4 : 0) |
    (params.bloomRadius > 0.5 ? 1 << 5 : 0) |
    (params.tintOpacity > 0.001 ? 1 << 6 : 0) |
    (params.rimIntensity > 0.005 ? 1 << 7 : 0) |
    (params.rimWidth > 0.02 ? 1 << 8 : 0) |
    (params.rimInnerHaloWidth > 0.05 ? 1 << 9 : 0) |
    (params.rimSampleBlur > 0.05 ? 1 << 10 : 0) |
    (params.rimLensingMix > 0.005 ? 1 << 11 : 0) |
    (params.rimAmbientMix > 0.005 ? 1 << 12 : 0) |
    (params.rimSpecularBoost > 0.005 ? 1 << 13 : 0) |
    (params.bevelWidth > 0.25 ? 1 << 14 : 0) |
    (params.chromaticDispersion > 0.05 ? 1 << 15 : 0) |
    (params.blueNoiseStrength > 0.0005 ? 1 << 16 : 0) |
    (params.squircleExponent > 2.05 ? 1 << 17 : 0) |
    (params.cornerRadius > 0.25 ? 1 << 18 : 0);
  return (
    `rm:${options.refractionMode}` +
    `|d${options.disableDisplacement ? 1 : 0}r${options.disableRim ? 1 : 0}sc${options.applySquircleClip ? 1 : 0}sfc${options.skipFilterSdfClip ? 1 : 0}` +
    `|bf${branchFlags.toString(36)}` +
    `|l${params.linearLight ? 1 : 0}` +
    `|br${fmt(params.blurRadius, 2)}|am${fmt(params.ambientScatterMix, 3)}|ar${fmt(params.ambientScatterRadius, 2)}` +
    `|sa${fmt(params.saturation, 3)}|bn${fmt(params.brightness, 3)}|ct${fmt(params.contrast, 3)}` +
    `|fl${fmt(params.frostLift, 3)}|fg${fmt(params.frostGamma, 2)}` +
    `|tc${params.tintColor}|to${fmt(params.tintOpacity, 3)}` +
    `|bs${fmt(params.bloomStrength, 3)}|bt${fmt(params.bloomThreshold, 3)}|bd${fmt(params.bloomRadius, 2)}` +
    `|rw${fmt(params.rimWidth, 2)}|rh${fmt(params.rimInnerHaloWidth, 2)}|rsb${fmt(params.rimSampleBlur, 2)}` +
    `|ris${fmt(params.rimInwardShift, 1)}|rlb${fmt(params.rimLensingBlur, 1)}|rlm${fmt(params.rimLensingMix, 3)}|ram${fmt(params.rimAmbientMix, 3)}` +
    `|rbr${fmt(params.rimBrightness, 3)}|rlf${fmt(params.rimLift, 3)}|rsa${fmt(params.rimSaturation, 3)}` +
    `|rin${fmt(params.rimIntensity, 3)}|rda${fmt(params.rimDirectionalAngle, 1)}|rdb${fmt(params.rimDirectionalBias, 2)}` +
    `|rsp${fmt(params.rimSpecularBoost, 3)}` +
    `|rf${fmt(params.refractionStrength, 2)}|bw${fmt(params.bevelWidth, 2)}|cd${fmt(params.chromaticDispersion, 2)}` +
    `|no${fmt(params.blueNoiseStrength, 4)}|cr${fmt(params.cornerRadius, 2)}|sq${fmt(params.squircleExponent, 2)}`
  );
}

export function buildFilterPoolKey(
  exactWStr: string,
  exactHStr: string,
  qW: number,
  qH: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string {
  const sizePrefix = options.quantizeFilterPool
    ? `q${qW}x${qH}|qfp1|sqz${options.sizeQuantization}`
    : `${exactWStr}x${exactHStr}|q${qW}x${qH}|qfp0`;
  const paramFlag = options.allowParametric ? 'ap1' : 'ap0';
  return `${sizePrefix}|${paramFlag}|${serializeShapeKey(options.shape)}|${buildFilterOpticsSignature(params, options)}`;
}

export interface ParametricStructuralInfo {
  readonly key: string;
  readonly mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y' | 'l-panel-open' | 'rect-single-edge';
  readonly maxCap: number;
}

export function computeParametricStructuralInfo(
  width: number,
  height: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): ParametricStructuralInfo | null {
  if (!options.allowParametric || width < 4 || height < 4) {
    return null;
  }
  const needsFilterSdfClip =
    options.applySquircleClip &&
    !options.skipFilterSdfClip &&
    (options.shape.kind !== 'rect' ||
      (params.squircleExponent > 2.05 && params.cornerRadius > 0.25));
  if (needsFilterSdfClip) {
    return null;
  }

  const oe = resolveOpenEdges(options.shape);
  const isClosedRect = options.shape.kind === 'rect' && !oe.any;
  const isOpenLPanel = options.shape.kind === 'l-panel' && oe.allOuter;
  const singleEdgeMode = resolveParametricLayoutMode(width, height, options.shape, 8);
  const isSingleEdgeRect = singleEdgeMode === 'rect-single-edge';
  if (!isClosedRect && !isOpenLPanel && !isSingleEdgeRect) {
    return null;
  }

  const effectiveScale = computeMaxSafeRefractionScale(
    width,
    height,
    params.refractionStrength,
    params.chromaticDispersion,
    options.shape
  );
  const displacementActive =
    !options.disableDisplacement &&
    effectiveScale > 0.05 &&
    params.bevelWidth > 0.25;
  const isDispMode = options.refractionMode === 'displacement';

  const rimActive =
    !options.disableRim &&
    params.rimIntensity > 0.005 &&
    (params.rimWidth > 0.02 || params.rimInnerHaloWidth > 0.05);
  const specActive =
    !options.disableRim &&
    params.rimSpecularBoost > 0.005 &&
    params.rimWidth > 0.02;
  const rimLensGeom = computeEffectiveRimLensing(
    width,
    height,
    params.rimInwardShift,
    params.rimLensingBlur,
    options.shape
  );
  const rimLensingActive =
    rimActive &&
    params.rimLensingMix > 0.005 &&
    rimLensGeom.effectiveShift > 0.5;

  const minDim = Math.max(1, Math.min(width, height));
  const minBar = computeMinBarThickness(width, height, options.shape);
  const cornerR = Math.max(0, params.cornerRadius);
  const n = clamp(params.squircleExponent, 2, 8);
  const cornerSpan = computeSquircleCornerSpan(
    Math.max(256, cornerR * 4),
    Math.max(256, cornerR * 4),
    cornerR,
    n
  );
  let maxCap = 8;

  let gpuSig = 'g0';
  if (displacementActive) {
    const bevel = computeEffectiveBevelWidth(width, height, params.bevelWidth, options.shape);
    if (bevel <= 0.1) {
      return null;
    }
    if (isDispMode) {
      const dispCap = computeParametricMaskCap(cornerSpan, bevel);
      maxCap = Math.max(maxCap, dispCap);
      gpuSig = `d1:b${fmt(bevel, 2)}:cd${params.chromaticDispersion > 0.05 ? 1 : 0}`;
    } else {
      const rawBaseShift =
        Math.max(0, effectiveScale * 0.5) + Math.max(0, params.chromaticDispersion) * 0.75;
      const maxShift = isClosedRect
        ? Math.min(minDim * 0.47, rawBaseShift * 1.24)
        : rawBaseShift * 1.24;
      const ratios = computeGpuShellRatios(maxShift);
      if (ratios.length === 0) {
        return null;
      }
      const maxSafeWedge = isClosedRect
        ? computeParametricWedgeBucket(minDim, 76)
        : Math.min(76, 0.44 * minBar);
      const padBlur = Math.max(
        16,
        params.blurRadius > 0.01 ? Math.min(360, Math.ceil(params.blurRadius * 2.5)) : 0
      );
      const blurMargin = Math.min(44, Math.max(14, padBlur));
      const maxInward = Math.max(Math.min(bevel, maxSafeWedge), Math.min(maxSafeWedge, bevel + blurMargin));
      const postCap = computeParametricMaskCap(cornerSpan, bevel);
      const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, maxInward) + 2) / 2) * 2);
      maxCap = Math.max(maxCap, postCap, octCap);
      gpuSig = `g1:b${fmt(bevel, 2)}:sc${ratios.length}:wb${fmt(maxSafeWedge, 1)}:pb${padBlur}`;
    }
  }

  let rlSig = 'rl0';
  if (rimLensingActive) {
    if (isDispMode) {
      const rimBandSpan = Math.max(12, params.rimWidth + params.rimInnerHaloWidth * 2.6 + 4);
      const rldCap = computeParametricMaskCap(cornerSpan, rimBandSpan);
      maxCap = Math.max(maxCap, rldCap);
      rlSig = 'rld1';
    } else {
      const wedgeLim = isClosedRect
        ? computeParametricWedgeBucket(minDim, 76)
        : rimLensGeom.wedgeInwardLimit;
      const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, wedgeLim) + 2) / 2) * 2);
      maxCap = Math.max(maxCap, octCap);
      rlSig = `rl1:gp${rimLensGeom.padRimLens}:wl${fmt(wedgeLim, 1)}`;
    }
  }

  if (rimActive) {
    const rimMaxD = Math.max(
      params.rimWidth * 2.1 + 2,
      params.rimWidth + params.rimInnerHaloWidth * 2.6 + 2
    );
    const rimCap = computeParametricMaskCap(cornerSpan, rimMaxD);
    maxCap = Math.max(maxCap, rimCap);
  }
  if (specActive) {
    const rw = Math.max(0.5, params.rimWidth);
    const specPeak = Math.min(1.12, Math.max(0.82, rw * 0.49));
    const specMaxD = specPeak + Math.max(0.42, rw * 0.42) * 3.8 + 1;
    const specCap = computeParametricMaskCap(cornerSpan, specMaxD);
    maxCap = Math.max(maxCap, specCap);
  }

  const mode = resolveParametricLayoutMode(width, height, options.shape, maxCap);
  if (!mode) {
    return null;
  }

  let geomSig = mode as string;
  if (mode === 'rect-1d-x') {
    geomSig = `rect-1d-x:h${Math.max(2, Math.round(height))}`;
  } else if (mode === 'rect-1d-y') {
    geomSig = `rect-1d-y:w${Math.max(2, Math.round(width))}`;
  } else if (mode === 'l-panel-open' && options.shape.kind === 'l-panel') {
    const g = resolveLPanelGeometry(
      width,
      height,
      cornerR,
      n,
      options.shape.orientation,
      options.shape.armWidth,
      options.shape.armHeight,
      options.shape.innerCornerRadius,
      options.shape.openEdges,
      options.shape.armWidthPx
    );
    geomSig = `lp:${options.shape.orientation}:if${fmt(Math.min(256, g.innerFilletSpan), 2)}`;
  } else if (mode === 'rect-single-edge') {
    geomSig = `se:t${oe.top ? 1 : 0}r${oe.right ? 1 : 0}b${oe.bottom ? 1 : 0}l${oe.left ? 1 : 0}`;
  }

  return {
    key: `pm|${geomSig}|${gpuSig}|${rlSig}|${buildFilterOpticsSignature(params, options)}`,
    mode,
    maxCap,
  };
}

export function computeParametricStructuralKey(
  width: number,
  height: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions
): string | null {
  return computeParametricStructuralInfo(width, height, params, options)?.key ?? null;
}

export function resolveParametricPackDims(
  width: number,
  height: number,
  qW: number,
  qH: number,
  sizeQuantization: number
): { packW: number; packH: number } {
  if (sizeQuantization > 1 && Math.min(width, height) < 76) {
    return {
      packW: qW >= 4 ? qW : width,
      packH: qH >= 4 ? qH : height,
    };
  }
  return { packW: width, packH: height };
}

export function isRectSpecDynamic(spec: ParametricRectSpec): boolean {
  return (
    spec.xAnchor !== 'start' ||
    spec.x2Anchor !== 'start' ||
    spec.yAnchor !== 'start' ||
    spec.y2Anchor !== 'start'
  );
}

export function resolveArmCoords(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape
): { armX: number; armY: number } {
  if (shape.kind !== 'l-panel') {
    return { armX: 0, armY: 0 };
  }
  const g = resolveLPanelGeometry(
    width,
    height,
    cornerRadius,
    squircleExponent,
    shape.orientation,
    shape.armWidth,
    shape.armHeight,
    shape.innerCornerRadius,
    shape.openEdges,
    shape.armWidthPx
  );
  return {
    armX: g.flipX ? width - g.armW : g.armW,
    armY: g.flipY ? g.armH : height - g.armH,
  };
}

export function resolveSafeParametricImageRect(
  spec: ParametricRectSpec,
  width: number,
  height: number,
  armX: number,
  armY: number,
  clipPad: number,
  filterPad: number
): ResolvedParametricRect {
  const r = resolveParametricRect(spec, width, height, armX, armY);
  const ceilW = Math.ceil(width);
  const ceilH = Math.ceil(height);
  const eps = 0.01;
  const minBoundX = -filterPad + eps;
  const maxBoundX = Math.max(minBoundX, ceilW + filterPad - eps);
  const minBoundY = -filterPad + eps;
  const maxBoundY = Math.max(minBoundY, ceilH + filterPad - eps);

  let x = r.x;
  let y = r.y;
  let w = r.width;
  let h = r.height;

  // Off-screen / degenerate tiles (e.g. open-back L-panel vertical arm sliding past x <= 0
  // or x >= width): clamp coordinate inside the filter margin and zero span so off-screen
  // tiles never drift outside filter bounds or trigger filter rebuilds / PNG encodes.
  if (w <= 0 || x + w <= -clipPad || x >= ceilW + clipPad) {
    x = clamp(x, minBoundX, maxBoundX);
    w = 0;
  }
  if (h <= 0 || y + h <= -clipPad || y >= ceilH + clipPad) {
    y = clamp(y, minBoundY, maxBoundY);
    h = 0;
  }

  return { x, y, width: w, height: h };
}

export interface BuiltFilterNodeResult {
  filterEl: SVGElement;
  meta: BuiltFilterMetadata;
  parametric: ParametricFilterController | null;
}

interface FilterBuildContext {
  readonly doc: Document;
  readonly cache: SdfMapCache;
  readonly filterEl: SVGElement;
  readonly width: number;
  readonly height: number;
  readonly qW: number;
  readonly qH: number;
  readonly ceilW: number;
  readonly ceilH: number;
  readonly ceilWStr: string;
  readonly ceilHStr: string;
  readonly exactWStr: string;
  readonly exactHStr: string;
  readonly maskScaleX: number;
  readonly maskScaleY: number;
  readonly params: SoftGlassParams;
  readonly options: ResolvedSurfaceOptions;
  readonly srgbChildSpace: string | undefined;
  readonly ambientActive: boolean;
  readonly bloomActive: boolean;
  readonly rimActive: boolean;
  readonly specActive: boolean;
  readonly rimLensingActive: boolean;
  readonly wideLinNeeded: boolean;
  readonly effectiveScale: number;
  readonly displacementActive: boolean;
  readonly isDispMode: boolean;
  readonly isGpuRefract: boolean;
  readonly isDispRefract: boolean;
  readonly pad: number;
  readonly padBlur: number;
  readonly padLocalRim: number;
  readonly wIn: number;
  readonly wWide: number;
  readonly wLoc: number;
  readonly parametricActive: boolean;
  readonly parametricGpuPack: ParametricGpuRefractionPackResult | null;
  readonly parametricDispPack: ParametricMaskPackResult | null;
  readonly parametricRimLensPack: ParametricRimLensingPackResult | null;
  readonly parametricRimLensDispPack: ParametricMaskPackResult | null;
  readonly parametricRimMaskPack: ParametricMaskPackResult | null;
  readonly parametricSpecMaskPack: ParametricMaskPackResult | null;
  readonly structuralInfo: ParametricStructuralInfo | null;
  readonly structuralKey: string | null;
  readonly rimLensGeom: ReturnType<typeof computeEffectiveRimLensing>;
  readonly rimLensGeomLive: ReturnType<typeof computeEffectiveRimLensing>;
  readonly boxCropEls: SVGElement[];
  readonly paddedCropEls: Array<{ el: SVGElement; pad: number }>;
  readonly rectImageBindings: Array<{
    el: SVGElement;
    spec: ParametricRectSpec;
    clipPad: number;
    dynamic: boolean;
  }>;
  readonly clampedBboxBindings: Array<{
    els: SVGElement[];
    spec: ParametricRectSpec;
    pad: number;
    dynamic: boolean;
  }>;
  readonly gpuOffsetBindings: Array<{
    el: SVGElement;
    dirX: number;
    dirY: number;
    shiftRatio: number;
  }>;
  readonly dispScaleBindings: Array<{
    el: SVGElement;
    delta: number;
  }>;
  readonly rimLensOffsetBindings: Array<{
    el: SVGElement;
    dirX: number;
    dirY: number;
  }>;
  readonly trackBox: (el: SVGElement) => SVGElement;
  readonly trackPadded: (el: SVGElement, padPx: number) => SVGElement;
  readonly recordLookup: (hit: boolean) => void;
  readonly appendParametricRgbaDispTiles: (
    targetFilter: SVGElement,
    resultId: string,
    tiles: ReadonlyArray<ParametricMaskTileResult>,
    colorInterp?: string
  ) => void;
  readonly appendParametricMaskTiles: (
    targetFilter: SVGElement,
    resultId: string,
    tiles: ReadonlyArray<ParametricMaskTileResult>,
    colorInterp?: string,
    clipPad?: number,
    preserveAspect?: string
  ) => void;
  readonly appendMaskImageOrTiles: (
    targetFilter: SVGElement,
    resultId: string,
    singleUrl: string,
    tiles: ReadonlyArray<SdfMaskTileResult> | undefined,
    colorInterp?: string
  ) => void;
  readonly appendParametricOctantMerge: (
    idPrefix: string,
    taps: ReadonlyArray<ParametricOctantTapResult>,
    shiftPx: number,
    shiftRatioForGpu: number | null,
    domainPad: number,
    mergeId: string,
    isRimLens?: boolean
  ) => string;

  // Mutable pipeline state shared across Branch A, Branch B, Final Stage & Parametric Controller
  currentRef: string;
  currentCroppedToBox: boolean;
  chromaticDispersionActive: boolean;
  initialGpuMaxShift: number;
  lastWideBlur: number;
  wideBlurEl: SVGElement | null;
  rimLensDispEl: SVGElement | null;
  rimLensBlurEl: SVGElement | null;
  blueNoiseActive: boolean;
}

export function buildFallbackFilter(
  doc: Document,
  filterId: string,
  params: SoftGlassParams,
  colorSpace: string
): BuiltFilterNodeResult {
    const fallbackFilter = createSvgElement(doc, 'filter', {
      id: filterId,
      filterUnits: 'objectBoundingBox',
      x: '0',
      y: '0',
      width: '1',
      height: '1',
      'color-interpolation-filters': colorSpace,
    });
    if (params.blurRadius > 0.01) {
      fallbackFilter.appendChild(
        createSvgElement(doc, 'feGaussianBlur', {
          in: 'SourceGraphic',
          stdDeviation: fmt(params.blurRadius, 3),
          edgeMode: 'duplicate',
        })
      );
    } else {
      fallbackFilter.appendChild(
        createSvgElement(doc, 'feOffset', {
          in: 'SourceGraphic',
          dx: '0',
          dy: '0',
        })
      );
    }
    return {
      filterEl: fallbackFilter,
      meta: {
        quantizedWidth: 0,
        quantizedHeight: 0,
        displacementActive: false,
        chromaticDispersionActive: false,
        rimActive: false,
        bloomActive: false,
        blueNoiseActive: false,
        usedSdfMaps: false,
        cacheHit: false,
        parametricActive: false,
      },
      parametric: null,
    };
}

export function buildBranchAFilter(ctx: FilterBuildContext): void {
  const {
    doc,
    cache,
    filterEl,
    width,
    height,
    qW,
    qH,
    ceilW,
    ceilH,
    ceilWStr,
    ceilHStr,
    exactWStr,
    exactHStr,
    params,
    options,
    srgbChildSpace,
    ambientActive,
    bloomActive,
    wideLinNeeded,
    effectiveScale,
    isGpuRefract,
    isDispRefract,
    padBlur,
    parametricActive,
    parametricGpuPack,
    parametricDispPack,
    dispScaleBindings,
    trackBox,
    trackPadded,
    recordLookup,
    appendParametricRgbaDispTiles,
    appendParametricMaskTiles,
    appendMaskImageOrTiles,
    appendParametricOctantMerge,
  } = ctx;

  if (isGpuRefract) {
    ctx.chromaticDispersionActive = params.chromaticDispersion > 0.05;

    // Interior unrefracted blur baseline (output cropped to card box; Skia reads kMirror surround)
    let intBlurRef = 'SourceGraphic';
    if (params.blurRadius > 0.01) {
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feGaussianBlur', {
            in: 'SourceGraphic',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            stdDeviation: fmt(params.blurRadius, 3),
            edgeMode: 'duplicate',
            result: 'a_blur_int',
          })
        )
      );
      intBlurRef = 'a_blur_int';
    }

    ctx.currentRef = intBlurRef;

    if (parametricActive && parametricGpuPack) {
      recordLookup(parametricGpuPack.cacheHit);
      const liveEffScale = computeMaxSafeRefractionScale(
        width,
        height,
        params.refractionStrength,
        params.chromaticDispersion,
        options.shape
      );
      const rawBaseShift =
        Math.max(0, liveEffScale * 0.5) +
        Math.max(0, params.chromaticDispersion) * 0.75;
      const oeLocal = resolveOpenEdges(options.shape);
      const isClosedRectLocal = options.shape.kind === 'rect' && !oeLocal.any;
      ctx.initialGpuMaxShift = isClosedRectLocal
        ? Math.min(Math.min(width, height) * 0.47, rawBaseShift * 1.24)
        : rawBaseShift * 1.24;

      for (let sIdx = 0; sIdx < parametricGpuPack.shells.length; sIdx++) {
        const shell = parametricGpuPack.shells[sIdx];
        const shellNum = sIdx + 1;
        if (shell.taps.length === 0) {
          continue;
        }
        const mergedRef = appendParametricOctantMerge(
          `g_s${shellNum}_`,
          shell.taps,
          shell.shiftRatio * ctx.initialGpuMaxShift,
          shell.shiftRatio,
          padBlur,
          `gmrg_s${shellNum}`
        );
        if (mergedRef === 'SourceGraphic') {
          continue;
        }
        let blurredRef = mergedRef;
        if (params.blurRadius > 0.01) {
          const blurId = `gbl_s${shellNum}`;
          filterEl.appendChild(
            trackBox(
              createSvgElement(doc, 'feGaussianBlur', {
                in: mergedRef,
                x: '0',
                y: '0',
                width: ceilWStr,
                height: ceilHStr,
                stdDeviation: fmt(params.blurRadius, 3),
                edgeMode: 'duplicate',
                result: blurId,
              })
            )
          );
          blurredRef = blurId;
        }
        const postMaskId = `gpm_${shellNum}`;
        const maskedId = `g_s${shellNum}_masked`;
        const afterId = `g_after_s${shellNum}`;
        appendParametricMaskTiles(filterEl, postMaskId, shell.postMaskTiles);
        filterEl.appendChild(
          trackBox(
            createSvgElement(doc, 'feComposite', {
              in: blurredRef,
              in2: postMaskId,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'in',
              result: maskedId,
            })
          )
        );
        filterEl.appendChild(
          trackBox(
            createSvgElement(doc, 'feComposite', {
              in: maskedId,
              in2: ctx.currentRef,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'over',
              result: afterId,
            })
          )
        );
        ctx.currentRef = afterId;
        ctx.currentCroppedToBox = true;
      }
    } else {
      const requestedGuardPad = padBlur + 4;
      const gpuLookup = cache.getGpuRefractionMaps({
        width: qW,
        height: qH,
        guardPad: requestedGuardPad,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        bevelWidth: params.bevelWidth,
        effectiveScale,
        chromaticDispersion: params.chromaticDispersion,
        shape: options.shape,
      });
      recordLookup(gpuLookup.cacheHit);

      const scaleToExactX = width / Math.max(1, qW);
      const scaleToExactY = height / Math.max(1, qH);
      const minDomX = -padBlur;
      const minDomY = -padBlur;
      const maxDomX = ceilW + padBlur;
      const maxDomY = ceilH + padBlur;
      const pX = String(minDomX);
      const pY = String(minDomY);
      const pW = String(ceilW + padBlur * 2);
      const pH = String(ceilH + padBlur * 2);

      const appendOctantShellMerge = (
        shellIdx: number,
        taps: ReadonlyArray<GpuOctantTapResult>
      ): string => {
        const activeResultIds: string[] = [];
        for (let i = 0; i < taps.length; i++) {
          const tap = taps[i];
          const fx = tap.qx * scaleToExactX;
          const fy = tap.qy * scaleToExactY;
          const fw = tap.qw * scaleToExactX;
          const fh = tap.qh * scaleToExactY;

          const bx0 = Math.max(minDomX, Math.floor(fx));
          const by0 = Math.max(minDomY, Math.floor(fy));
          const bx1 = Math.min(maxDomX, Math.ceil(fx + fw));
          const by1 = Math.min(maxDomY, Math.ceil(fy + fh));
          const bw = bx1 - bx0;
          const bh = by1 - by0;
          if (bw <= 0 || bh <= 0) {
            continue;
          }

          const maskId = `gm_s${shellIdx}_${i}`;
          const offId = `go_s${shellIdx}_${i}`;
          const tapId = `gt_s${shellIdx}_${i}`;
          const bxStr = String(bx0);
          const byStr = String(by0);
          const bwStr = String(bw);
          const bhStr = String(bh);

          filterEl.appendChild(
            createSvgElement(doc, 'feImage', {
              href: tap.url,
              x: fmt(fx, 2),
              y: fmt(fy, 2),
              width: fmt(fw, 2),
              height: fmt(fh, 2),
              preserveAspectRatio: 'none',
              result: maskId,
            })
          );
          filterEl.appendChild(
            createSvgElement(doc, 'feOffset', {
              in: 'SourceGraphic',
              x: bxStr,
              y: byStr,
              width: bwStr,
              height: bhStr,
              dx: fmt(tap.dx, 3),
              dy: fmt(tap.dy, 3),
              result: offId,
            })
          );
          filterEl.appendChild(
            createSvgElement(doc, 'feComposite', {
              in: offId,
              in2: maskId,
              x: bxStr,
              y: byStr,
              width: bwStr,
              height: bhStr,
              operator: 'in',
              result: tapId,
            })
          );
          activeResultIds.push(tapId);
        }

        if (activeResultIds.length === 0) {
          return 'SourceGraphic';
        }

        const mergeId = `gmrg_s${shellIdx}`;
        const mergeEl = createSvgElement(doc, 'feMerge', {
          x: pX,
          y: pY,
          width: pW,
          height: pH,
          result: mergeId,
        });
        mergeEl.appendChild(
          createSvgElement(doc, 'feMergeNode', {
            in: 'SourceGraphic',
          })
        );
        for (let i = 0; i < activeResultIds.length; i++) {
          mergeEl.appendChild(
            createSvgElement(doc, 'feMergeNode', {
              in: activeResultIds[i],
            })
          );
        }
        filterEl.appendChild(mergeEl);
        return mergeId;
      };

      for (let sIdx = 0; sIdx < gpuLookup.shells.length; sIdx++) {
        const shell = gpuLookup.shells[sIdx];
        const shellNum = sIdx + 1;
        if (shell.taps.length === 0) {
          continue;
        }
        const mergedRef = appendOctantShellMerge(shellNum, shell.taps);
        if (mergedRef === 'SourceGraphic') {
          continue;
        }
        let blurredRef = mergedRef;
        if (params.blurRadius > 0.01) {
          const blurId = `gbl_s${shellNum}`;
          filterEl.appendChild(
            createSvgElement(doc, 'feGaussianBlur', {
              in: mergedRef,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              stdDeviation: fmt(params.blurRadius, 3),
              edgeMode: 'duplicate',
              result: blurId,
            })
          );
          blurredRef = blurId;
        }
        const postMaskId = `gpm_${shellNum}`;
        const maskedId = `g_s${shellNum}_masked`;
        const afterId = `g_after_s${shellNum}`;
        appendMaskImageOrTiles(
          filterEl,
          postMaskId,
          shell.postMaskUrl,
          shell.postMaskTiles
        );
        filterEl.appendChild(
          createSvgElement(doc, 'feComposite', {
            in: blurredRef,
            in2: postMaskId,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'in',
            result: maskedId,
          })
        );
        filterEl.appendChild(
          createSvgElement(doc, 'feComposite', {
            in: maskedId,
            in2: ctx.currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'over',
            result: afterId,
          })
        );
        ctx.currentRef = afterId;
        ctx.currentCroppedToBox = true;
      }
    }
  } else if (params.blurRadius > 0.01) {
    filterEl.appendChild(
      trackPadded(
        createSvgElement(doc, 'feGaussianBlur', {
          in: ctx.currentRef,
          x: String(-padBlur),
          y: String(-padBlur),
          width: String(ceilW + padBlur * 2),
          height: String(ceilH + padBlur * 2),
          stdDeviation: fmt(params.blurRadius, 3),
          edgeMode: 'duplicate',
          result: 'a_blur',
        }),
        padBlur
      )
    );
    ctx.currentRef = 'a_blur';
  }

  // A2. Tight-Bounds Continuous 360-deg Snell & RGB-Dispersive `feDisplacementMap` ('displacement' mode)
  //     Runs strictly inside `(0, 0, ceilW, ceilH)` with 1 shared `a_blur` pass (0 extra blurs, 0 octant cascades).
  if (isDispRefract) {
    const liveEffScale = computeMaxSafeRefractionScale(
      width,
      height,
      params.refractionStrength,
      params.chromaticDispersion,
      options.shape
    );
    if (parametricActive && parametricDispPack) {
      recordLookup(parametricDispPack.cacheHit);
      appendParametricRgbaDispTiles(
        filterEl,
        'sdf_disp_map',
        parametricDispPack.tiles,
        srgbChildSpace
      );
    } else {
      const dispLookup = cache.getDisplacementMap({
        width: qW,
        height: qH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        bevelWidth: params.bevelWidth,
        effectiveScale: liveEffScale,
        chromaticDispersion: params.chromaticDispersion,
        shape: options.shape,
      });
      recordLookup(dispLookup.cacheHit);

      filterEl.appendChild(
        createSvgElement(doc, 'feImage', {
          href: dispLookup.url,
          x: '0',
          y: '0',
          width: exactWStr,
          height: exactHStr,
          preserveAspectRatio: 'none',
          'color-interpolation-filters': srgbChildSpace,
          result: 'sdf_disp_map',
        })
      );
    }

    const rawDispResult = 'a_refract_raw';
    if (params.chromaticDispersion > 0.05) {
      ctx.chromaticDispersionActive = true;
      const sG = liveEffScale;
      const delta = params.chromaticDispersion * 1.5;
      const sR = Math.max(0, sG + delta);
      const sB = Math.max(0, sG - delta);

      const dispR = trackBox(
        createSvgElement(doc, 'feDisplacementMap', {
          in: ctx.currentRef,
          in2: 'sdf_disp_map',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          scale: fmt(sR, 3),
          xChannelSelector: 'R',
          yChannelSelector: 'G',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_disp_r_raw',
        })
      );
      const dispG = trackBox(
        createSvgElement(doc, 'feDisplacementMap', {
          in: ctx.currentRef,
          in2: 'sdf_disp_map',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          scale: fmt(sG, 3),
          xChannelSelector: 'R',
          yChannelSelector: 'G',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_disp_g_raw',
        })
      );
      const dispB = trackBox(
        createSvgElement(doc, 'feDisplacementMap', {
          in: ctx.currentRef,
          in2: 'sdf_disp_map',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          scale: fmt(sB, 3),
          xChannelSelector: 'R',
          yChannelSelector: 'G',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_disp_b_raw',
        })
      );
      dispScaleBindings.push(
        { el: dispR, delta },
        { el: dispG, delta: 0 },
        { el: dispB, delta: -delta }
      );
      filterEl.appendChild(dispR);
      filterEl.appendChild(dispG);
      filterEl.appendChild(dispB);

      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feColorMatrix', {
            in: 'a_disp_r_raw',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_chan_r',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feColorMatrix', {
            in: 'a_disp_g_raw',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_chan_g',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feColorMatrix', {
            in: 'a_disp_b_raw',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_chan_b',
          })
        )
      );

      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: 'a_chan_r',
            in2: 'a_chan_g',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: '1',
            k4: '0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_chan_rg',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: 'a_chan_rg',
            in2: 'a_chan_b',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: '1',
            k4: '0',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_refract_raw',
          })
        )
      );
    } else {
      const dispSingle = trackBox(
        createSvgElement(doc, 'feDisplacementMap', {
          in: ctx.currentRef,
          in2: 'sdf_disp_map',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          scale: fmt(liveEffScale, 3),
          xChannelSelector: 'R',
          yChannelSelector: 'G',
          'color-interpolation-filters': srgbChildSpace,
          result: rawDispResult,
        })
      );
      dispScaleBindings.push({ el: dispSingle, delta: 0 });
      filterEl.appendChild(dispSingle);
    }

    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feColorMatrix', {
          in: 'sdf_disp_map',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          type: 'matrix',
          values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_bevel_mask',
        })
      )
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: rawDispResult,
          in2: 'a_bevel_mask',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'in',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_bevel_only',
        })
      )
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'a_bevel_only',
          in2: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'over',
          result: 'a_refract',
        })
      )
    );
    ctx.currentRef = 'a_refract';
    ctx.currentCroppedToBox = true;
  }

  // A2.5. Shared LinearRGB Wide Irradiance Field (`a_wide_lin`, reused by Branch A & Branch B!)
  //       Geometry-bounded sigma avoids allocating 588x588 Skia buffers for tiny 28px pills
  //       while keeping >= 165px surfaces at the exact locked 140px ambient scatter radius.
  if (wideLinNeeded) {
    const effectiveWideBlur = Math.min(
      params.ambientScatterRadius,
      Math.max(24, Math.max(width, height) * 0.85)
    );
    ctx.lastWideBlur = effectiveWideBlur;
    ctx.wideBlurEl = trackBox(
      createSvgElement(doc, 'feGaussianBlur', {
        in: 'SourceGraphic',
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        stdDeviation: fmt(effectiveWideBlur, 3),
        edgeMode: 'duplicate',
        'color-interpolation-filters': 'linearRGB',
        result: 'a_wide_lin',
      })
    );
    filterEl.appendChild(ctx.wideBlurEl);
  }

  // A2.8. Pre-Saturation Nonlinear Shadow Frost Lift LUT: x + preLift * (1 - x)^frostGamma
  //       Running the nonlinear dark-floor component BEFORE saturation keeps neutral deep
  //       shadows velvety while preserving pure chroma (zero milky blue wash on vivid greens/reds!).
  const preFrostLift = clamp(params.frostLift * 0.44, 0, 0.25);
  if (preFrostLift > 0.001) {
    const frostLut = buildFrostLiftTableValues(preFrostLift, params.frostGamma);
    const frostTransfer = trackBox(
      createSvgElement(doc, 'feComponentTransfer', {
        in: ctx.currentRef,
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        'color-interpolation-filters': srgbChildSpace,
        result: 'a_frost_pre',
      })
    );
    frostTransfer.appendChild(
      createSvgElement(doc, 'feFuncR', {
        type: 'table',
        tableValues: frostLut,
      })
    );
    frostTransfer.appendChild(
      createSvgElement(doc, 'feFuncG', {
        type: 'table',
        tableValues: frostLut,
      })
    );
    frostTransfer.appendChild(
      createSvgElement(doc, 'feFuncB', {
        type: 'table',
        tableValues: frostLut,
      })
    );
    frostTransfer.appendChild(
      createSvgElement(doc, 'feFuncA', { type: 'identity' })
    );
    filterEl.appendChild(frostTransfer);
    ctx.currentRef = 'a_frost_pre';
    ctx.currentCroppedToBox = true;
  }

  // A3/A4. Soft Glass Soft-Floored Multiplicative Wide-Irradiance Transmittance
  //        Uses W_eff = (1 - wDepth) + wDepth * W_lin (wDepth = 0.77) so bright/midtone
  //        glass stays luminous even under Chromium backdrop-filter kMirror or dark UI surrounds.
  //        Zero-offset highlight packing (0.68 * sat(x)) preserves super-unit saturated highs up to
  //        1.47x while clamping unphysical negative RGB chroma cleanly to 0 (zero blue crush).
  const m = ambientActive ? clamp(params.ambientScatterMix, 0, 0.92) : 0;
  const wDepth = 0.77;
  const mMul = m * wDepth;
  const T = 0.7677 * params.brightness * params.contrast;
  const c0 =
    params.frostLift * 0.52 * params.brightness + 0.125 * (1 - params.contrast);

  if (ambientActive) {
    const packScale = 0.68;
    const packedMatrix = buildScaledSaturateOffsetMatrixValues(
      params.saturation,
      packScale,
      0
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feColorMatrix', {
          in: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          type: 'matrix',
          values: packedMatrix,
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_packed',
        })
      )
    );

    const cPW = T * mMul;
    const cP = T * (1 - mMul);
    const cW = 0.165 * m * params.brightness;
    const k1 = cPW / packScale;
    const k2 = cP / packScale;
    const k3 = cW;
    const k4 = c0;

    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'a_packed',
          in2: 'a_wide_lin',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'arithmetic',
          k1: fmt(k1, 4),
          k2: fmt(k2, 4),
          k3: fmt(k3, 4),
          k4: fmt(k4, 4),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_transmittance',
        })
      )
    );
    ctx.currentRef = 'a_transmittance';
    ctx.currentCroppedToBox = true;

    if (k1 + k2 + k3 + k4 < 0.999) {
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feColorMatrix', {
            in: ctx.currentRef,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            type: 'matrix',
            values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1',
            'color-interpolation-filters': srgbChildSpace,
            result: 'a_transmittance_opaque',
          })
        )
      );
      ctx.currentRef = 'a_transmittance_opaque';
    }
  } else {
    const directMatrix = buildScaledSaturateOffsetMatrixValues(
      params.saturation,
      T,
      c0
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feColorMatrix', {
          in: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          type: 'matrix',
          values: directMatrix,
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_direct_tonal',
        })
      )
    );
    ctx.currentRef = 'a_direct_tonal';
    ctx.currentCroppedToBox = true;
  }

  // A5. Soft Highlight Bloom cropped strictly to (0, 0, ceilW, ceilH).
  //     When `bloomRadius <= 0.5`, runs as a 0-blur single-node `feComponentTransfer` LUT on the
  //     already-frosted (`blurRadius` + `ambientScatterRadius`) field (0 extra blur passes -> 180+ FPS).
  //     When `bloomRadius > 0.5`, runs the explicit spatial `feGaussianBlur` bloom branch.
  if (bloomActive) {
    if (params.bloomRadius <= 0.5) {
      const directBloomLut = buildSoftBloomLutTableValues(
        params.bloomStrength,
        params.bloomThreshold,
        params.linearLight
      );
      const directBloom = trackBox(
        createSvgElement(doc, 'feComponentTransfer', {
          in: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          result: 'a_bloom',
        })
      );
      directBloom.appendChild(
        createSvgElement(doc, 'feFuncR', {
          type: 'table',
          tableValues: directBloomLut,
        })
      );
      directBloom.appendChild(
        createSvgElement(doc, 'feFuncG', {
          type: 'table',
          tableValues: directBloomLut,
        })
      );
      directBloom.appendChild(
        createSvgElement(doc, 'feFuncB', {
          type: 'table',
          tableValues: directBloomLut,
        })
      );
      directBloom.appendChild(
        createSvgElement(doc, 'feFuncA', { type: 'identity' })
      );
      filterEl.appendChild(directBloom);
      ctx.currentRef = 'a_bloom';
      ctx.currentCroppedToBox = true;
    } else {
      const bloomLut = buildBloomThresholdTableValues(
        params.bloomThreshold,
        params.linearLight
      );
      const hiExtract = trackBox(
        createSvgElement(doc, 'feComponentTransfer', {
          in: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          result: 'a_bloom_hi',
        })
      );
      hiExtract.appendChild(
        createSvgElement(doc, 'feFuncR', {
          type: 'table',
          tableValues: bloomLut,
        })
      );
      hiExtract.appendChild(
        createSvgElement(doc, 'feFuncG', {
          type: 'table',
          tableValues: bloomLut,
        })
      );
      hiExtract.appendChild(
        createSvgElement(doc, 'feFuncB', {
          type: 'table',
          tableValues: bloomLut,
        })
      );
      hiExtract.appendChild(
        createSvgElement(doc, 'feFuncA', { type: 'identity' })
      );
      filterEl.appendChild(hiExtract);

      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feGaussianBlur', {
            in: 'a_bloom_hi',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            stdDeviation: fmt(params.bloomRadius, 3),
            edgeMode: 'duplicate',
            result: 'a_bloom_blur',
          })
        )
      );

      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: ctx.currentRef,
            in2: 'a_bloom_blur',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: fmt(-0.35 * params.bloomStrength, 4),
            k2: '1',
            k3: fmt(params.bloomStrength, 4),
            k4: '0',
            result: 'a_bloom',
          })
        )
      );
      ctx.currentRef = 'a_bloom';
      ctx.currentCroppedToBox = true;
    }
  }

  // A6. Subtle Interior Tint (perceptual sRGB source-over)
  if (params.tintOpacity > 0.001) {
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feFlood', {
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          'flood-color': params.tintColor,
          'flood-opacity': fmt(clamp(params.tintOpacity, 0, 1), 4),
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_tint_flood',
        })
      )
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'a_tint_flood',
          in2: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'over',
          'color-interpolation-filters': srgbChildSpace,
          result: 'a_tinted',
        })
      )
    );
    ctx.currentRef = 'a_tinted';
    ctx.currentCroppedToBox = true;
  }
}

export function buildBranchBFilter(ctx: FilterBuildContext): void {
  const {
    doc,
    cache,
    filterEl,
    width,
    height,
    qW,
    qH,
    ceilW,
    ceilH,
    ceilWStr,
    ceilHStr,
    exactWStr,
    exactHStr,
    params,
    options,
    srgbChildSpace,
    rimActive,
    specActive,
    wideLinNeeded,
    isDispMode,
    padLocalRim,
    wIn,
    wWide,
    wLoc,
    parametricActive,
    parametricRimLensPack,
    parametricRimLensDispPack,
    parametricRimMaskPack,
    parametricSpecMaskPack,
    rimLensGeom,
    rimLensGeomLive,
    trackBox,
    trackPadded,
    recordLookup,
    appendParametricRgbaDispTiles,
    appendParametricMaskTiles,
    appendMaskImageOrTiles,
    appendParametricOctantMerge,
  } = ctx;

  if (rimActive) {
    // B1. Localized lightly-blurred live backdrop sample cropped to (-padLocalRim..+padLocalRim)
    let localRimRef = 'SourceGraphic';
    if (params.rimSampleBlur > 0.05 && (wLoc > 0.002 || wIn > 0.005)) {
      filterEl.appendChild(
        trackPadded(
          createSvgElement(doc, 'feGaussianBlur', {
            in: 'SourceGraphic',
            x: String(-padLocalRim),
            y: String(-padLocalRim),
            width: String(ceilW + padLocalRim * 2),
            height: String(ceilH + padLocalRim * 2),
            stdDeviation: fmt(params.rimSampleBlur, 3),
            edgeMode: 'duplicate',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_blur',
          }),
          padLocalRim
        )
      );
      localRimRef = 'b_rim_blur';
    }

    // B1.5. Grazing-Angle Inward Lensing + One-Way Caustic `feBlend(lighten)`
    //       - 'displacement' mode (default): tight-bounds 360-deg continuous `feDisplacementMap`
    //         on `b_rim_lens_blur` (2 primitives, 0 octants, 180 FPS x3 giant panels).
    //       - 'gpu' mode (legacy opt-in): leaf-octant `feOffset` -> `feMerge` -> `feGaussianBlur`.
    let causticRef: string | null = null;
    if (wIn > 0.005) {
      if (isDispMode) {
        const lensBlurNode = trackBox(
          createSvgElement(doc, 'feGaussianBlur', {
            in: 'SourceGraphic',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            stdDeviation: fmt(
              parametricActive ? rimLensGeomLive.effectiveLensBlur : rimLensGeom.effectiveLensBlur,
              3
            ),
            edgeMode: 'duplicate',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_lens_blur',
          })
        );
        ctx.rimLensBlurEl = lensBlurNode;
        filterEl.appendChild(lensBlurNode);

        if (parametricActive && parametricRimLensDispPack) {
          recordLookup(parametricRimLensDispPack.cacheHit);
          appendParametricRgbaDispTiles(
            filterEl,
            'b_rim_lens_disp',
            parametricRimLensDispPack.tiles,
            srgbChildSpace
          );
        } else {
          const rlDispLookup = cache.getRimLensingDisplacementMap({
            width: qW,
            height: qH,
            cornerRadius: params.cornerRadius,
            squircleExponent: params.squircleExponent,
            rimInwardShift: params.rimInwardShift,
            rimLensingBlur: params.rimLensingBlur,
            rimWidth: params.rimWidth,
            rimInnerHaloWidth: params.rimInnerHaloWidth,
            shape: options.shape,
          });
          recordLookup(rlDispLookup.cacheHit);
          filterEl.appendChild(
            createSvgElement(doc, 'feImage', {
              href: rlDispLookup.url,
              x: '0',
              y: '0',
              width: exactWStr,
              height: exactHStr,
              preserveAspectRatio: 'none',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_lens_disp',
            })
          );
        }

        const liveLensShift = parametricActive
          ? rimLensGeomLive.effectiveShift
          : rimLensGeom.effectiveShift;
        ctx.rimLensDispEl = trackBox(
          createSvgElement(doc, 'feDisplacementMap', {
            in: 'b_rim_lens_blur',
            in2: 'b_rim_lens_disp',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            scale: fmt(liveLensShift * 2, 3),
            xChannelSelector: 'R',
            yChannelSelector: 'G',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_lensed',
          })
        );
        filterEl.appendChild(ctx.rimLensDispEl);
      } else {
        const pLens = rimLensGeom.padRimLens;
        const lX = String(-pLens);
        const lY = String(-pLens);
        const lW = String(ceilW + pLens * 2);
        const lH = String(ceilH + pLens * 2);
        let lensPreBlurRef = 'SourceGraphic';

        if (parametricActive && parametricRimLensPack) {
          recordLookup(parametricRimLensPack.cacheHit);
          lensPreBlurRef = appendParametricOctantMerge(
            'b_rl_',
            parametricRimLensPack.taps,
            rimLensGeomLive.effectiveShift,
            null,
            pLens,
            'bmrg_rl'
          );
        } else {
          const lensLookup = cache.getRimLensingMaps({
            width: qW,
            height: qH,
            cornerRadius: params.cornerRadius,
            squircleExponent: params.squircleExponent,
            rimInwardShift: params.rimInwardShift,
            rimLensingBlur: params.rimLensingBlur,
            shape: options.shape,
          });
          recordLookup(lensLookup.cacheHit);

          const scaleToExactX = width / Math.max(1, qW);
          const scaleToExactY = height / Math.max(1, qH);
          const minLensX = -pLens;
          const minLensY = -pLens;
          const maxLensX = ceilW + pLens;
          const maxLensY = ceilH + pLens;

          const activeLensTapIds: string[] = [];
          for (let i = 0; i < lensLookup.taps.length; i++) {
            const tap = lensLookup.taps[i];
            const fx = tap.qx * scaleToExactX;
            const fy = tap.qy * scaleToExactY;
            const fw = tap.qw * scaleToExactX;
            const fh = tap.qh * scaleToExactY;

            const bx0 = Math.max(minLensX, Math.floor(fx));
            const by0 = Math.max(minLensY, Math.floor(fy));
            const bx1 = Math.min(maxLensX, Math.ceil(fx + fw));
            const by1 = Math.min(maxLensY, Math.ceil(fy + fh));
            const bw = bx1 - bx0;
            const bh = by1 - by0;
            if (bw <= 0 || bh <= 0) {
              continue;
            }

            const maskId = `bm_rl_${i}`;
            const offId = `bo_rl_${i}`;
            const tapId = `bt_rl_${i}`;
            const bxStr = String(bx0);
            const byStr = String(by0);
            const bwStr = String(bw);
            const bhStr = String(bh);

            filterEl.appendChild(
              createSvgElement(doc, 'feImage', {
                href: tap.url,
                x: fmt(fx, 2),
                y: fmt(fy, 2),
                width: fmt(fw, 2),
                height: fmt(fh, 2),
                preserveAspectRatio: 'none',
                result: maskId,
              })
            );
            filterEl.appendChild(
              createSvgElement(doc, 'feOffset', {
                in: 'SourceGraphic',
                x: bxStr,
                y: byStr,
                width: bwStr,
                height: bhStr,
                dx: fmt(tap.dx, 3),
                dy: fmt(tap.dy, 3),
                result: offId,
              })
            );
            filterEl.appendChild(
              createSvgElement(doc, 'feComposite', {
                in: offId,
                in2: maskId,
                x: bxStr,
                y: byStr,
                width: bwStr,
                height: bhStr,
                operator: 'in',
                result: tapId,
              })
            );
            activeLensTapIds.push(tapId);
          }

          if (activeLensTapIds.length > 0) {
            const mergeEl = createSvgElement(doc, 'feMerge', {
              x: lX,
              y: lY,
              width: lW,
              height: lH,
              result: 'bmrg_rl',
            });
            mergeEl.appendChild(
              createSvgElement(doc, 'feMergeNode', {
                in: 'SourceGraphic',
              })
            );
            for (let i = 0; i < activeLensTapIds.length; i++) {
              mergeEl.appendChild(
                createSvgElement(doc, 'feMergeNode', {
                  in: activeLensTapIds[i],
                })
              );
            }
            filterEl.appendChild(mergeEl);
            lensPreBlurRef = 'bmrg_rl';
          }
        }

        const lensBlurNode = trackPadded(
          createSvgElement(doc, 'feGaussianBlur', {
            in: lensPreBlurRef,
            x: lX,
            y: lY,
            width: lW,
            height: lH,
            stdDeviation: fmt(
              parametricActive ? rimLensGeomLive.effectiveLensBlur : rimLensGeom.effectiveLensBlur,
              3
            ),
            edgeMode: 'duplicate',
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_lensed',
          }),
          pLens
        );
        ctx.rimLensBlurEl = lensBlurNode;
        filterEl.appendChild(lensBlurNode);
      }

      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feBlend', {
            in: localRimRef,
            in2: 'b_rim_lensed',
            mode: 'lighten',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'color-interpolation-filters': srgbChildSpace,
            result: 'b_rim_caustic',
          })
        )
      );
      causticRef = 'b_rim_caustic';
    }

    // B1.8. Opaque-Alpha 3-Way Feed Mix (`k2 + k3 = 1` at each step -> 8-bit `A === 1.000`,
    //       reusing `a_wide_lin` from Branch A in sRGB space for 0 extra wide blur!)
    let rimFeedRef = localRimRef;
    const sumLocIn = wLoc + (causticRef ? wIn : 0);

    if (causticRef && sumLocIn > 0.0001) {
      if (wLoc <= 0.002) {
        rimFeedRef = causticRef;
      } else {
        const kLoc = wLoc / sumLocIn;
        const kCaust = 1 - kLoc;
        filterEl.appendChild(
          trackBox(
            createSvgElement(doc, 'feComposite', {
              in: localRimRef,
              in2: causticRef,
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: fmt(kLoc, 4),
              k3: fmt(kCaust, 4),
              k4: '0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_loc_caust',
            })
          )
        );
        rimFeedRef = 'b_rim_loc_caust';
      }
    }

    if (wWide > 0.002 && wideLinNeeded) {
      if (sumLocIn <= 0.002) {
        rimFeedRef = 'a_wide_lin';
      } else {
        const totalFeed = sumLocIn + wWide;
        const kBase = sumLocIn / totalFeed;
        const kWide = 1 - kBase;
        filterEl.appendChild(
          trackBox(
            createSvgElement(doc, 'feComposite', {
              in: rimFeedRef,
              in2: 'a_wide_lin',
              x: '0',
              y: '0',
              width: ceilWStr,
              height: ceilHStr,
              operator: 'arithmetic',
              k1: '0',
              k2: fmt(kBase, 4),
              k3: fmt(kWide, 4),
              k4: '0',
              'color-interpolation-filters': srgbChildSpace,
              result: 'b_rim_feed',
            })
          )
        );
        rimFeedRef = 'b_rim_feed';
      }
    }

    // B2. Single fused 4x5 feColorMatrix combining rimSaturation + rimBrightness + rimLift
    //     + row-4 rimIntensity alpha scaling (0 extra intensity node!)
    const rimAlphaScale = clamp(params.rimIntensity, 0, 1);
    const rimExtraGain = params.rimIntensity > 1 ? params.rimIntensity : 1;
    const fusedRimMatrix = buildFusedRimColorMatrixValues(
      params.rimSaturation,
      params.rimBrightness * rimExtraGain,
      params.rimLift * rimExtraGain,
      rimAlphaScale
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feColorMatrix', {
          in: rimFeedRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          type: 'matrix',
          values: fusedRimMatrix,
          'color-interpolation-filters': srgbChildSpace,
          result: 'b_rim_color',
        })
      )
    );

    // B3. Load precomputed SDF Rim Mask PNG (parametric invariant tiles or exact static tiles)
    if (parametricActive && parametricRimMaskPack) {
      recordLookup(parametricRimMaskPack.cacheHit);
      appendParametricMaskTiles(
        filterEl,
        'b_rim_mask',
        parametricRimMaskPack.tiles,
        srgbChildSpace
      );
    } else {
      const rimLookup = cache.getRimMask({
        width: qW,
        height: qH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimWidth: params.rimWidth,
        rimInnerHaloWidth: params.rimInnerHaloWidth,
        rimDirectionalAngle: params.rimDirectionalAngle,
        rimDirectionalBias: params.rimDirectionalBias,
        shape: options.shape,
        dilateOuterEdge: options.applySquircleClip,
        singleTexture: isDispMode && options.allowParametric === false,
      });
      recordLookup(rimLookup.cacheHit);

      appendMaskImageOrTiles(
        filterEl,
        'b_rim_mask',
        rimLookup.url,
        rimLookup.tiles,
        srgbChildSpace
      );
    }

    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'b_rim_color',
          in2: 'b_rim_mask',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'in',
          'color-interpolation-filters': srgbChildSpace,
          result: 'b_rim_masked',
        })
      )
    );

    // B4. True physical source-over rim composite onto Branch A
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'b_rim_masked',
          in2: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'over',
          'color-interpolation-filters': srgbChildSpace,
          result: 'ab_rim_merged',
        })
      )
    );
    ctx.currentRef = 'ab_rim_merged';
    ctx.currentCroppedToBox = true;
  }

  // B5. Optional razor-thin directional specular sheen on the outermost chamfer
  if (specActive) {
    const floodOpacity = clamp(params.rimSpecularBoost, 0, 1);
    const specScale = params.rimSpecularBoost > 1 ? params.rimSpecularBoost : 1;

    if (parametricActive && parametricSpecMaskPack) {
      recordLookup(parametricSpecMaskPack.cacheHit);
      appendParametricMaskTiles(
        filterEl,
        'b_spec_mask',
        parametricSpecMaskPack.tiles,
        srgbChildSpace
      );
    } else {
      const specLookup = cache.getSpecularMask({
        width: qW,
        height: qH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimWidth: params.rimWidth,
        rimDirectionalAngle: params.rimDirectionalAngle,
        rimDirectionalBias: params.rimDirectionalBias,
        shape: options.shape,
        dilateOuterEdge: options.applySquircleClip,
        singleTexture: isDispMode && options.allowParametric === false,
      });
      recordLookup(specLookup.cacheHit);

      appendMaskImageOrTiles(
        filterEl,
        'b_spec_mask',
        specLookup.url,
        specLookup.tiles,
        srgbChildSpace
      );
    }
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feFlood', {
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          'flood-color': '#ffffff',
          'flood-opacity': fmt(floodOpacity, 4),
          'color-interpolation-filters': srgbChildSpace,
          result: 'b_spec_flood',
        })
      )
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: 'b_spec_flood',
          in2: 'b_spec_mask',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'in',
          'color-interpolation-filters': srgbChildSpace,
          result: 'b_spec_masked',
        })
      )
    );
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feComposite', {
          in: ctx.currentRef,
          in2: 'b_spec_masked',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          operator: 'arithmetic',
          k1: fmt(-0.65 * specScale, 4),
          k2: '1',
          k3: fmt(specScale, 4),
          k4: '0',
          'color-interpolation-filters': srgbChildSpace,
          result: 'ab_spec_merged',
        })
      )
    );
    ctx.currentRef = 'ab_spec_merged';
    ctx.currentCroppedToBox = true;
  }
}

export function appendFinalDitherAndClipStages(ctx: FilterBuildContext): void {
  const {
    doc,
    cache,
    filterEl,
    qW,
    qH,
    ceilWStr,
    ceilHStr,
    exactWStr,
    exactHStr,
    params,
    options,
    srgbChildSpace,
    pad,
    trackBox,
    recordLookup,
  } = ctx;

  if (params.blueNoiseStrength > 0.0005) {
    const noiseUrl = getBlueNoiseDataUrl(doc);
    if (noiseUrl) {
      ctx.blueNoiseActive = true;
      const s = params.blueNoiseStrength;
      filterEl.appendChild(
        createSvgElement(doc, 'feImage', {
          href: noiseUrl,
          x: '0',
          y: '0',
          width: '64',
          height: '64',
          preserveAspectRatio: 'none',
          'color-interpolation-filters': srgbChildSpace,
          result: 'd_noise_tile',
        })
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feTile', {
            in: 'd_noise_tile',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'color-interpolation-filters': srgbChildSpace,
            result: 'd_noise_tiled',
          })
        )
      );
      filterEl.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: ctx.currentRef,
            in2: 'd_noise_tiled',
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: fmt(s, 5),
            k4: fmt(-0.5 * s, 5),
            'color-interpolation-filters': srgbChildSpace,
            result: 'final_out',
          })
        )
      );
      ctx.currentRef = 'final_out';
      ctx.currentCroppedToBox = true;
    }
  }

  // -------------------------------------------------------------------------
  // FINAL SILHOUETTE STAGE: <=256px Valve-SDF Resolution-Independent AA Clip
  // Runs strictly after blue-noise dither so exterior/hole alpha stays 0.000
  // and Chromium backdrop-filter never falls back to circular border-radius.
  // -------------------------------------------------------------------------
  const needsFilterSdfClip =
    options.applySquircleClip &&
    !options.skipFilterSdfClip &&
    (options.shape.kind !== 'rect' ||
      (params.squircleExponent > 2.05 && params.cornerRadius > 0.25));
  if (needsFilterSdfClip) {
    const clipLookup = cache.getClipSdfMap({
      width: qW,
      height: qH,
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      shape: options.shape,
    });
    recordLookup(clipLookup.cacheHit);

    const aaWidthPx = 0.85;
    const slope = (2 * clipLookup.sdfRangePx) / aaWidthPx;
    const intercept = 0.5 - clipLookup.zeroLevel * slope;

    filterEl.appendChild(
      createSvgElement(doc, 'feImage', {
        href: clipLookup.url,
        x: '0',
        y: '0',
        width: exactWStr,
        height: exactHStr,
        preserveAspectRatio: 'none',
        'color-interpolation-filters': srgbChildSpace,
        result: 'c_clip_sdf',
      })
    );
    const clipTransfer = createSvgElement(doc, 'feComponentTransfer', {
      in: 'c_clip_sdf',
      x: '0',
      y: '0',
      width: ceilWStr,
      height: ceilHStr,
      'color-interpolation-filters': srgbChildSpace,
      result: 'c_clip_mask',
    });
    clipTransfer.appendChild(
      createSvgElement(doc, 'feFuncA', {
        type: 'linear',
        slope: fmt(slope, 4),
        intercept: fmt(intercept, 4),
      })
    );
    filterEl.appendChild(clipTransfer);
    filterEl.appendChild(
      createSvgElement(doc, 'feComposite', {
        in: ctx.currentRef,
        in2: 'c_clip_mask',
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        operator: 'in',
        'color-interpolation-filters': srgbChildSpace,
        result: 'final_clipped',
      })
    );
    ctx.currentRef = 'final_clipped';
    ctx.currentCroppedToBox = true;
  }

  if (filterEl.childNodes.length === 0) {
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feOffset', {
          in: 'SourceGraphic',
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          dx: '0',
          dy: '0',
        })
      )
    );
  } else if (!ctx.currentCroppedToBox && pad > 0) {
    filterEl.appendChild(
      trackBox(
        createSvgElement(doc, 'feColorMatrix', {
          in: ctx.currentRef,
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          type: 'saturate',
          values: '1',
          result: 'final_crop',
        })
      )
    );
  }
}

export function buildParametricFilterController(
  ctx: FilterBuildContext
): ParametricFilterController | null {
  const {
    width,
    height,
    ceilW,
    ceilH,
    params,
    options,
    pad,
    parametricActive,
    structuralKey,
    structuralInfo,
    rimLensGeomLive,
    boxCropEls,
    paddedCropEls,
    rectImageBindings,
    clampedBboxBindings,
    gpuOffsetBindings,
    dispScaleBindings,
    rimLensOffsetBindings,
  } = ctx;

  let parametricController: ParametricFilterController | null = null;
  if (parametricActive && structuralKey !== null && structuralInfo !== null) {
    const minSafeW =
      structuralInfo.mode === 'rect-2d' || structuralInfo.mode === 'rect-1d-x'
        ? structuralInfo.maxCap * 2
        : 0;
    const minSafeH =
      structuralInfo.mode === 'rect-2d' || structuralInfo.mode === 'rect-1d-y'
        ? structuralInfo.maxCap * 2
        : 0;
    let lastCeilW = ceilW;
    let lastCeilH = ceilH;
    let lastMaxShift = ctx.initialGpuMaxShift;
    let lastDispScale = computeMaxSafeRefractionScale(
      width,
      height,
      params.refractionStrength,
      params.chromaticDispersion,
      options.shape
    );
    let lastRimShift = rimLensGeomLive.effectiveShift;
    let lastRimBlur = rimLensGeomLive.effectiveLensBlur;
    let wasProportionallyScaled = false;

    parametricController = {
      structuralKey,
      mode: structuralInfo.mode,
      minSafeW,
      minSafeH,
      update: (
        nextW: number,
        nextH: number,
        nextShape: SoftGlassShape,
        nextParams: SoftGlassParams,
        allowTemporaryStretch = false
      ) => {
        const nextCeilW = Math.ceil(nextW);
        const nextCeilH = Math.ceil(nextH);
        const wChanged = nextCeilW !== lastCeilW;
        const hChanged = nextCeilH !== lastCeilH;
        if (wChanged || hChanged) {
          const nextCeilWStr = String(nextCeilW);
          const nextCeilHStr = String(nextCeilH);
          for (let i = 0; i < boxCropEls.length; i++) {
            const el = boxCropEls[i];
            if (wChanged) el.setAttribute('width', nextCeilWStr);
            if (hChanged) el.setAttribute('height', nextCeilHStr);
          }
          for (let i = 0; i < paddedCropEls.length; i++) {
            const item = paddedCropEls[i];
            if (wChanged) item.el.setAttribute('width', String(nextCeilW + item.pad * 2));
            if (hChanged) item.el.setAttribute('height', String(nextCeilH + item.pad * 2));
          }
          lastCeilW = nextCeilW;
          lastCeilH = nextCeilH;
        }

        // During rapid cross-bucket temporary stretch (e.g. rect-2d shrinking transiently below
        // 2*cap during a collapse morph), resolve tile rects at minSafe dims and scale
        // proportionally so additive arithmetic masks keep exact partition-of-unity (0 overlap).
        const resolveW =
          allowTemporaryStretch && minSafeW > 0 && nextW < minSafeW ? minSafeW : nextW;
        const resolveH =
          allowTemporaryStretch && minSafeH > 0 && nextH < minSafeH ? minSafeH : nextH;
        const scaleX = resolveW > nextW && resolveW > 0 ? nextW / resolveW : 1;
        const scaleY = resolveH > nextH && resolveH > 0 ? nextH / resolveH : 1;
        const isScaled = scaleX !== 1 || scaleY !== 1;
        const includeStaticTiles = isScaled || wasProportionallyScaled;

        const { armX, armY } = resolveArmCoords(
          resolveW,
          resolveH,
          nextParams.cornerRadius,
          nextParams.squircleExponent,
          nextShape
        );

        for (let i = 0; i < rectImageBindings.length; i++) {
          const b = rectImageBindings[i];
          if (!b.dynamic && !includeStaticTiles) continue;
          const r = resolveSafeParametricImageRect(
            b.spec,
            resolveW,
            resolveH,
            armX,
            armY,
            b.clipPad,
            pad
          );
          const rx = scaleX !== 1 ? r.x * scaleX : r.x;
          const ry = scaleY !== 1 ? r.y * scaleY : r.y;
          const rw = scaleX !== 1 ? r.width * scaleX : r.width;
          const rh = scaleY !== 1 ? r.height * scaleY : r.height;
          const xStr = fmt(rx, 2);
          const yStr = fmt(ry, 2);
          const wStr = fmt(rw, 2);
          const hStr = fmt(rh, 2);
          if (b.el.getAttribute('x') !== xStr) b.el.setAttribute('x', xStr);
          if (b.el.getAttribute('y') !== yStr) b.el.setAttribute('y', yStr);
          if (b.el.getAttribute('width') !== wStr) b.el.setAttribute('width', wStr);
          if (b.el.getAttribute('height') !== hStr) b.el.setAttribute('height', hStr);
        }

        for (let i = 0; i < clampedBboxBindings.length; i++) {
          const b = clampedBboxBindings[i];
          if (!b.dynamic && !includeStaticTiles) continue;
          const r = resolveParametricRect(b.spec, resolveW, resolveH, armX, armY);
          const rx = scaleX !== 1 ? r.x * scaleX : r.x;
          const ry = scaleY !== 1 ? r.y * scaleY : r.y;
          const rw = scaleX !== 1 ? r.width * scaleX : r.width;
          const rh = scaleY !== 1 ? r.height * scaleY : r.height;
          const minX = -b.pad;
          const maxX = nextCeilW + b.pad;
          const minY = -b.pad;
          const maxY = nextCeilH + b.pad;
          const bx0 = clamp(Math.floor(rx), minX, maxX);
          const by0 = clamp(Math.floor(ry), minY, maxY);
          const bx1 = clamp(Math.ceil(rx + rw), minX, maxX);
          const by1 = clamp(Math.ceil(ry + rh), minY, maxY);
          const bxStr = String(bx0);
          const byStr = String(by0);
          const bwStr = String(Math.max(0, bx1 - bx0));
          const bhStr = String(Math.max(0, by1 - by0));
          for (let j = 0; j < b.els.length; j++) {
            const el = b.els[j];
            if (el.getAttribute('x') !== bxStr) el.setAttribute('x', bxStr);
            if (el.getAttribute('y') !== byStr) el.setAttribute('y', byStr);
            if (el.getAttribute('width') !== bwStr) el.setAttribute('width', bwStr);
            if (el.getAttribute('height') !== bhStr) el.setAttribute('height', bhStr);
          }
        }
        wasProportionallyScaled = isScaled;

        if (gpuOffsetBindings.length > 0) {
          const nextEffScale = computeMaxSafeRefractionScale(
            nextW,
            nextH,
            nextParams.refractionStrength,
            nextParams.chromaticDispersion,
            nextShape
          );
          const nextRawBase =
            Math.max(0, nextEffScale * 0.5) +
            Math.max(0, nextParams.chromaticDispersion) * 0.75;
          const nextOe = resolveOpenEdges(nextShape);
          const nextIsClosedRect = nextShape.kind === 'rect' && !nextOe.any;
          const nextMaxShift = nextIsClosedRect
            ? Math.min(Math.min(nextW, nextH) * 0.47, nextRawBase * 1.24)
            : nextRawBase * 1.24;
          if (Math.abs(nextMaxShift - lastMaxShift) > 1e-4) {
            lastMaxShift = nextMaxShift;
            for (let i = 0; i < gpuOffsetBindings.length; i++) {
              const o = gpuOffsetBindings[i];
              const sPx = o.shiftRatio * nextMaxShift;
              o.el.setAttribute('dx', fmt(o.dirX * sPx, 3));
              o.el.setAttribute('dy', fmt(o.dirY * sPx, 3));
            }
          }
        }

        if (dispScaleBindings.length > 0) {
          const nextEffScale = computeMaxSafeRefractionScale(
            nextW,
            nextH,
            nextParams.refractionStrength,
            nextParams.chromaticDispersion,
            nextShape
          );
          if (Math.abs(nextEffScale - lastDispScale) > 1e-4) {
            lastDispScale = nextEffScale;
            for (let i = 0; i < dispScaleBindings.length; i++) {
              const b = dispScaleBindings[i];
              b.el.setAttribute('scale', fmt(Math.max(0, nextEffScale + b.delta), 3));
            }
          }
        }

        if (ctx.wideBlurEl) {
          const nextWideBlur = Math.min(
            nextParams.ambientScatterRadius,
            Math.max(24, Math.max(nextW, nextH) * 0.85)
          );
          if (Math.abs(nextWideBlur - ctx.lastWideBlur) > 0.05) {
            ctx.lastWideBlur = nextWideBlur;
            ctx.wideBlurEl.setAttribute('stdDeviation', fmt(nextWideBlur, 3));
          }
        }

        if (rimLensOffsetBindings.length > 0 || ctx.rimLensDispEl || ctx.rimLensBlurEl) {
          const nextLens = computeEffectiveRimLensing(
            nextW,
            nextH,
            nextParams.rimInwardShift,
            nextParams.rimLensingBlur,
            nextShape
          );
          if (Math.abs(nextLens.effectiveShift - lastRimShift) > 1e-4) {
            lastRimShift = nextLens.effectiveShift;
            for (let i = 0; i < rimLensOffsetBindings.length; i++) {
              const o = rimLensOffsetBindings[i];
              o.el.setAttribute('dx', fmt(o.dirX * nextLens.effectiveShift, 3));
              o.el.setAttribute('dy', fmt(o.dirY * nextLens.effectiveShift, 3));
            }
            if (ctx.rimLensDispEl) {
              ctx.rimLensDispEl.setAttribute('scale', fmt(nextLens.effectiveShift * 2, 3));
            }
          }
          if (ctx.rimLensBlurEl && Math.abs(nextLens.effectiveLensBlur - lastRimBlur) > 1e-4) {
            lastRimBlur = nextLens.effectiveLensBlur;
            ctx.rimLensBlurEl.setAttribute('stdDeviation', fmt(nextLens.effectiveLensBlur, 3));
          }
        }
      },
    };
  }
  return parametricController;
}

export function buildSvgGlassFilterNode(
  doc: Document,
  cache: SdfMapCache,
  filterId: string,
  width: number,
  height: number,
  params: SoftGlassParams,
  options: ResolvedSurfaceOptions,
  quantizedWidthOverride?: number,
  quantizedHeightOverride?: number
): BuiltFilterNodeResult {
  const colorSpace = params.linearLight ? 'linearRGB' : 'sRGB';
  // Only emit explicit sRGB override on child <fe*> nodes when parent <filter> is linearRGB
  // (omitting redundant child sRGB attributes avoids per-node Skia color-space checks for +16% FPS).
  const srgbChildSpace = params.linearLight ? 'sRGB' : undefined;

  if (width < 2 || height < 2) {
    return buildFallbackFilter(doc, filterId, params, colorSpace);
  }

  const qW =
    quantizedWidthOverride && quantizedWidthOverride >= 2
      ? quantizedWidthOverride
      : quantizeDimension(width, options.sizeQuantization);
  const qH =
    quantizedHeightOverride && quantizedHeightOverride >= 2
      ? quantizedHeightOverride
      : quantizeDimension(height, options.sizeQuantization);
  const ceilW = Math.ceil(width);
  const ceilH = Math.ceil(height);
  const ceilWStr = String(ceilW);
  const ceilHStr = String(ceilH);
  const exactWStr = fmt(width, 2);
  const exactHStr = fmt(height, 2);
  const maskScaleX = width / Math.max(1, qW);
  const maskScaleY = height / Math.max(1, qH);

  // Parametric live-binding accumulators (populated ONLY when parametricActive === true)
  const boxCropEls: SVGElement[] = [];
  const paddedCropEls: Array<{ el: SVGElement; pad: number }> = [];
  const rectImageBindings: Array<{
    el: SVGElement;
    spec: ParametricRectSpec;
    clipPad: number;
    dynamic: boolean;
  }> = [];
  const clampedBboxBindings: Array<{
    els: SVGElement[];
    spec: ParametricRectSpec;
    pad: number;
    dynamic: boolean;
  }> = [];
  const gpuOffsetBindings: Array<{
    el: SVGElement;
    dirX: number;
    dirY: number;
    shiftRatio: number;
  }> = [];
  const dispScaleBindings: Array<{
    el: SVGElement;
    delta: number;
  }> = [];
  const rimLensOffsetBindings: Array<{
    el: SVGElement;
    dirX: number;
    dirY: number;
  }> = [];

  const ambientActive =
    params.ambientScatterMix > 0.005 && params.ambientScatterRadius > 0.5;
  const bloomActive = params.bloomStrength > 0.01;
  const rimActive =
    !options.disableRim &&
    params.rimIntensity > 0.005 &&
    (params.rimWidth > 0.02 || params.rimInnerHaloWidth > 0.05);
  const specActive =
    !options.disableRim &&
    params.rimSpecularBoost > 0.005 &&
    params.rimWidth > 0.02;

  const { packW, packH } = resolveParametricPackDims(
    width,
    height,
    qW,
    qH,
    options.sizeQuantization
  );
  const structuralInfo = computeParametricStructuralInfo(packW, packH, params, options);
  const structuralKey = structuralInfo?.key ?? null;
  const dimWForPhysics = structuralKey !== null ? packW : qW;
  const dimHForPhysics = structuralKey !== null ? packH : qH;

  const rimLensGeom = computeEffectiveRimLensing(
    dimWForPhysics,
    dimHForPhysics,
    params.rimInwardShift,
    params.rimLensingBlur,
    options.shape
  );
  const rimLensGeomLive =
    structuralKey !== null
      ? computeEffectiveRimLensing(
          width,
          height,
          params.rimInwardShift,
          params.rimLensingBlur,
          options.shape
        )
      : rimLensGeom;
  const rimLensingActive =
    rimActive &&
    params.rimLensingMix > 0.005 &&
    rimLensGeom.effectiveShift > 0.5;
  const wideLinNeeded =
    ambientActive ||
    (rimActive &&
      params.rimAmbientMix > 0.005 &&
      params.ambientScatterRadius > 0.5);

  const effectiveScale = computeMaxSafeRefractionScale(
    dimWForPhysics,
    dimHForPhysics,
    params.refractionStrength,
    params.chromaticDispersion,
    options.shape
  );
  const displacementActive =
    !options.disableDisplacement &&
    effectiveScale > 0.05 &&
    params.bevelWidth > 0.25;
  const isDispMode = options.refractionMode === 'displacement';
  const isGpuRefract =
    displacementActive && options.refractionMode === 'gpu';
  const isDispRefract =
    displacementActive && isDispMode;

  // Tight-bounds optimization for 'displacement' mode:
  // Both Branch A bevel Snell refraction and Branch B rim lensing displace strictly INWARD
  // into `[0, 0, ceilW, ceilH]`, while Skia's `feGaussianBlur(edgeMode="duplicate")` expands
  // its upstream backdrop readback automatically. Cropping `<filter>` and every primitive to
  // `(0, 0, ceilW, ceilH)` cuts Skia RenderTarget pixel area by 40%-82% with 0px optical loss.
  const padRefract = 0;
  const rawPadBlur =
    !isDispMode && params.blurRadius > 0.01
      ? Math.min(360, Math.ceil(params.blurRadius * 2.5))
      : 0;
  const padBlur = isGpuRefract ? Math.max(16, rawPadBlur) : rawPadBlur;
  const padAmbient = 0;
  const padLocalRim =
    !isDispMode && rimActive && params.rimSampleBlur > 0.05
      ? Math.min(360, Math.ceil(params.rimSampleBlur * 2.5))
      : 0;
  const padRim = isDispMode
    ? 0
    : Math.max(padLocalRim, rimLensingActive ? rimLensGeom.padRimLens : 0);
  const openLPanelPad =
    isDispMode && options.shape.kind === 'l-panel'
      ? Math.ceil(
          Math.max(
            params.bevelWidth,
            params.rimWidth + params.rimInnerHaloWidth * 2.6 + 6,
            options.shape.innerCornerRadius ?? 12
          )
        ) + 16
      : 0;
  const pad = isDispMode ? openLPanelPad : Math.max(padBlur, padAmbient, padRim, padRefract);

  // Precompute Branch B weights so we know whether rim lensing pack is needed
  let wIn = rimLensingActive ? clamp(params.rimLensingMix, 0, 1) : 0;
  let wWide = wideLinNeeded ? clamp(params.rimAmbientMix, 0, 1) : 0;
  const sumInWide = wIn + wWide;
  if (sumInWide > 1) {
    const inv = 1 / sumInWide;
    wIn *= inv;
    wWide *= inv;
  }
  const wLoc = Math.max(0, 1 - wIn - wWide);

  // Resolve size-invariant parametric tile packs upfront; falls back cleanly to static build
  // if any active feature is ineligible (e.g. hollow-rect or tiny <2*cap box).
  let parametricGpuPack: ParametricGpuRefractionPackResult | null = null;
  let parametricDispPack: ParametricMaskPackResult | null = null;
  let parametricRimLensPack: ParametricRimLensingPackResult | null = null;
  let parametricRimLensDispPack: ParametricMaskPackResult | null = null;
  let parametricRimMaskPack: ParametricMaskPackResult | null = null;
  let parametricSpecMaskPack: ParametricMaskPackResult | null = null;
  let parametricActive = structuralKey !== null;

  if (parametricActive && isGpuRefract) {
    parametricGpuPack = cache.getParametricGpuRefractionPack({
      width: packW,
      height: packH,
      guardPad: padBlur + 4,
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      bevelWidth: params.bevelWidth,
      effectiveScale,
      chromaticDispersion: params.chromaticDispersion,
      shape: options.shape,
    });
    if (!parametricGpuPack) {
      parametricActive = false;
    }
  }
  if (parametricActive && isDispRefract) {
    parametricDispPack = cache.getParametricDisplacementPack({
      width: packW,
      height: packH,
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      bevelWidth: params.bevelWidth,
      effectiveScale,
      chromaticDispersion: params.chromaticDispersion,
      shape: options.shape,
    });
    if (!parametricDispPack) {
      parametricActive = false;
    }
  }
  if (parametricActive && rimActive && wIn > 0.005) {
    if (isDispMode) {
      parametricRimLensDispPack = cache.getParametricRimLensingDispPack({
        width: packW,
        height: packH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimInwardShift: params.rimInwardShift,
        rimLensingBlur: params.rimLensingBlur,
        rimWidth: params.rimWidth,
        rimInnerHaloWidth: params.rimInnerHaloWidth,
        shape: options.shape,
      });
      if (!parametricRimLensDispPack) {
        parametricActive = false;
      }
    } else {
      parametricRimLensPack = cache.getParametricRimLensingPack({
        width: packW,
        height: packH,
        cornerRadius: params.cornerRadius,
        squircleExponent: params.squircleExponent,
        rimInwardShift: params.rimInwardShift,
        rimLensingBlur: params.rimLensingBlur,
        shape: options.shape,
      });
      if (!parametricRimLensPack) {
        parametricActive = false;
      }
    }
  }
  if (parametricActive && rimActive) {
    parametricRimMaskPack = cache.getParametricRimMaskPack({
      width: packW,
      height: packH,
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      rimWidth: params.rimWidth,
      rimInnerHaloWidth: params.rimInnerHaloWidth,
      rimDirectionalAngle: params.rimDirectionalAngle,
      rimDirectionalBias: params.rimDirectionalBias,
      shape: options.shape,
      dilateOuterEdge: options.applySquircleClip,
    });
    if (!parametricRimMaskPack) {
      parametricActive = false;
    }
  }
  if (parametricActive && specActive) {
    parametricSpecMaskPack = cache.getParametricSpecularMaskPack({
      width: packW,
      height: packH,
      cornerRadius: params.cornerRadius,
      squircleExponent: params.squircleExponent,
      rimWidth: params.rimWidth,
      rimDirectionalAngle: params.rimDirectionalAngle,
      rimDirectionalBias: params.rimDirectionalBias,
      shape: options.shape,
      dilateOuterEdge: options.applySquircleClip,
    });
    if (!parametricSpecMaskPack) {
      parametricActive = false;
    }
  }

  const { armX: initArmX, armY: initArmY } = resolveArmCoords(
    width,
    height,
    params.cornerRadius,
    params.squircleExponent,
    options.shape
  );

  const trackBox = (el: SVGElement): SVGElement => {
    if (parametricActive) {
      boxCropEls.push(el);
    }
    return el;
  };
  const trackPadded = (el: SVGElement, padPx: number): SVGElement => {
    if (parametricActive) {
      paddedCropEls.push({ el, pad: padPx });
    }
    return el;
  };

  const appendParametricRgbaDispTiles = (
    targetFilter: SVGElement,
    resultId: string,
    tiles: ReadonlyArray<ParametricMaskTileResult>,
    colorInterp?: string
  ): void => {
    const bgId = `${resultId}_bg`;
    targetFilter.appendChild(
      trackBox(
        createSvgElement(doc, 'feFlood', {
          x: '0',
          y: '0',
          width: ceilWStr,
          height: ceilHStr,
          'flood-color': '#808000',
          'flood-opacity': '1',
          'color-interpolation-filters': colorInterp,
          result: tiles.length === 0 ? resultId : bgId,
        })
      )
    );
    if (tiles.length === 0) {
      return;
    }
    const tileIds: string[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const tileId = `${resultId}_t${i}`;
      const r = resolveSafeParametricImageRect(
        t.spec,
        width,
        height,
        initArmX,
        initArmY,
        0,
        pad
      );
      const imgEl = createSvgElement(doc, 'feImage', {
        href: t.url,
        x: fmt(r.x, 2),
        y: fmt(r.y, 2),
        width: fmt(r.width, 2),
        height: fmt(r.height, 2),
        preserveAspectRatio: 'none',
        'color-interpolation-filters': colorInterp,
        result: tileId,
      });
      rectImageBindings.push({
        el: imgEl,
        spec: t.spec,
        clipPad: 0,
        dynamic: isRectSpecDynamic(t.spec),
      });
      targetFilter.appendChild(imgEl);
      tileIds.push(tileId);
    }
    const mergeEl = trackBox(
      createSvgElement(doc, 'feMerge', {
        x: '0',
        y: '0',
        width: ceilWStr,
        height: ceilHStr,
        'color-interpolation-filters': colorInterp,
        result: resultId,
      })
    );
    mergeEl.appendChild(createSvgElement(doc, 'feMergeNode', { in: bgId }));
    for (let i = 0; i < tileIds.length; i++) {
      mergeEl.appendChild(createSvgElement(doc, 'feMergeNode', { in: tileIds[i] }));
    }
    targetFilter.appendChild(mergeEl);
  };

  const appendParametricMaskTiles = (
    targetFilter: SVGElement,
    resultId: string,
    tiles: ReadonlyArray<ParametricMaskTileResult>,
    colorInterp?: string
  ): void => {
    if (tiles.length === 0) {
      targetFilter.appendChild(
        trackBox(
          createSvgElement(doc, 'feFlood', {
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'flood-color': '#000000',
            'flood-opacity': '0',
            'color-interpolation-filters': colorInterp,
            result: resultId,
          })
        )
      );
      return;
    }
    if (tiles.length === 1) {
      const t = tiles[0];
      const r = resolveSafeParametricImageRect(
        t.spec,
        width,
        height,
        initArmX,
        initArmY,
        0,
        pad
      );
      const imgEl = createSvgElement(doc, 'feImage', {
        href: t.url,
        x: fmt(r.x, 2),
        y: fmt(r.y, 2),
        width: fmt(r.width, 2),
        height: fmt(r.height, 2),
        preserveAspectRatio: 'none',
        'color-interpolation-filters': colorInterp,
        result: resultId,
      });
      rectImageBindings.push({
        el: imgEl,
        spec: t.spec,
        clipPad: 0,
        dynamic: isRectSpecDynamic(t.spec),
      });
      targetFilter.appendChild(imgEl);
      return;
    }

    interface PlacedMaskTile {
      tileId: string;
      rect: { x: number; y: number; width: number; height: number };
      fixedBothAxes: boolean;
    }

    const placed: PlacedMaskTile[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const tileId = `${resultId}_t${i}`;
      const r = resolveSafeParametricImageRect(
        t.spec,
        width,
        height,
        initArmX,
        initArmY,
        0,
        pad
      );
      const imgEl = createSvgElement(doc, 'feImage', {
        href: t.url,
        x: fmt(r.x, 2),
        y: fmt(r.y, 2),
        width: fmt(r.width, 2),
        height: fmt(r.height, 2),
        preserveAspectRatio: 'none',
        'color-interpolation-filters': colorInterp,
        result: tileId,
      });
      rectImageBindings.push({
        el: imgEl,
        spec: t.spec,
        clipPad: 0,
        dynamic: isRectSpecDynamic(t.spec),
      });
      targetFilter.appendChild(imgEl);
      placed.push({
        tileId,
        rect: r,
        fixedBothAxes:
          t.spec.xAnchor === t.spec.x2Anchor && t.spec.yAnchor === t.spec.y2Anchor,
      });
    }

    // Bipartite 2-color disjoint tile merge:
    // Fixed corner/fillet tiles (Group A) never touch each other, and stretching edge
    // strips (Group B) never share a positive-length boundary edge with each other.
    // Merging each mutually-disjoint group in a single `feMerge` and joining Group A +
    // Group B via one exact additive `feComposite(arithmetic, k2=1, k3=1)` preserves
    // zero-seam partition-of-unity across every fractional DPR (1.0/1.25/1.5/2.0)
    // while cutting 8-tile mask compositing from 7 arithmetic passes to 2 feMerge + 1 arithmetic.
    const isGroupEdgeDisjoint = (group: ReadonlyArray<PlacedMaskTile>): boolean => {
      for (let i = 0; i < group.length; i++) {
        const a = group[i].rect;
        const ax1 = a.x + a.width;
        const ay1 = a.y + a.height;
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j].rect;
          const bx1 = b.x + b.width;
          const by1 = b.y + b.height;
          const overlapX = Math.min(ax1, bx1) - Math.max(a.x, b.x);
          const overlapY = Math.min(ay1, by1) - Math.max(a.y, b.y);
          // Reject if tiles overlap in area or touch within 1px along a positive-length edge.
          // (Corner-to-corner 0-length diagonal vertices have overlapX <= 0 && overlapY <= 0.)
          if ((overlapX > 0 && overlapY > -1) || (overlapY > 0 && overlapX > -1)) {
            return false;
          }
        }
      }
      return true;
    };

    const groupA = placed.filter((p) => p.fixedBothAxes);
    const groupB = placed.filter((p) => !p.fixedBothAxes);
    if (
      groupA.length > 0 &&
      groupB.length > 0 &&
      (groupA.length >= 2 || groupB.length >= 2) &&
      isGroupEdgeDisjoint(groupA) &&
      isGroupEdgeDisjoint(groupB)
    ) {
      const mergeDisjointGroup = (
        group: ReadonlyArray<PlacedMaskTile>,
        groupId: string
      ): string => {
        if (group.length === 1) {
          return group[0].tileId;
        }
        const mergeEl = trackBox(
          createSvgElement(doc, 'feMerge', {
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            'color-interpolation-filters': colorInterp,
            result: groupId,
          })
        );
        for (let i = 0; i < group.length; i++) {
          mergeEl.appendChild(
            createSvgElement(doc, 'feMergeNode', { in: group[i].tileId })
          );
        }
        targetFilter.appendChild(mergeEl);
        return groupId;
      };

      const refA = mergeDisjointGroup(groupA, `${resultId}_gA`);
      const refB = mergeDisjointGroup(groupB, `${resultId}_gB`);
      targetFilter.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: refA,
            in2: refB,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: '1',
            k4: '0',
            'color-interpolation-filters': colorInterp,
            result: resultId,
          })
        )
      );
      return;
    }

    let accRef = placed[0].tileId;
    for (let i = 1; i < placed.length; i++) {
      const isLast = i === placed.length - 1;
      const outId = isLast ? resultId : `${resultId}_m${i}`;
      targetFilter.appendChild(
        trackBox(
          createSvgElement(doc, 'feComposite', {
            in: accRef,
            in2: placed[i].tileId,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: '1',
            k4: '0',
            'color-interpolation-filters': colorInterp,
            result: outId,
          })
        )
      );
      accRef = outId;
    }
  };

  const appendMaskImageOrTiles = (
    targetFilter: SVGElement,
    resultId: string,
    singleUrl: string,
    tiles: ReadonlyArray<SdfMaskTileResult> | undefined,
    colorInterp?: string
  ): void => {
    if (!tiles || tiles.length === 0) {
      targetFilter.appendChild(
        createSvgElement(doc, 'feImage', {
          href: singleUrl,
          x: '0',
          y: '0',
          width: exactWStr,
          height: exactHStr,
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: resultId,
        })
      );
      return;
    }

    if (tiles.length === 1) {
      const t = tiles[0];
      const x0 = Math.round(t.x * maskScaleX * 100) / 100;
      const y0 = Math.round(t.y * maskScaleY * 100) / 100;
      const x1 = Math.round((t.x + t.width) * maskScaleX * 100) / 100;
      const y1 = Math.round((t.y + t.height) * maskScaleY * 100) / 100;
      targetFilter.appendChild(
        createSvgElement(doc, 'feImage', {
          href: t.url,
          x: fmt(x0, 2),
          y: fmt(y0, 2),
          width: fmt(Math.max(0.01, x1 - x0), 2),
          height: fmt(Math.max(0.01, y1 - y0), 2),
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: resultId,
        })
      );
      return;
    }

    let accRef = '';
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const tileId = `${resultId}_t${i}`;
      const x0 = Math.round(t.x * maskScaleX * 100) / 100;
      const y0 = Math.round(t.y * maskScaleY * 100) / 100;
      const x1 = Math.round((t.x + t.width) * maskScaleX * 100) / 100;
      const y1 = Math.round((t.y + t.height) * maskScaleY * 100) / 100;
      targetFilter.appendChild(
        createSvgElement(doc, 'feImage', {
          href: t.url,
          x: fmt(x0, 2),
          y: fmt(y0, 2),
          width: fmt(Math.max(0.01, x1 - x0), 2),
          height: fmt(Math.max(0.01, y1 - y0), 2),
          preserveAspectRatio: 'none',
          'color-interpolation-filters': colorInterp,
          result: tileId,
        })
      );
      if (i === 0) {
        accRef = tileId;
      } else {
        const isLast = i === tiles.length - 1;
        const outId = isLast ? resultId : `${resultId}_m${i}`;
        // Premultiplied additive partition-of-unity merge for strictly disjoint tiles:
        // t*a + (1-t)*a === a at any fractional DPR (1.0 / 1.25 / 1.5 / 2.0) with zero seam.
        targetFilter.appendChild(
          createSvgElement(doc, 'feComposite', {
            in: accRef,
            in2: tileId,
            x: '0',
            y: '0',
            width: ceilWStr,
            height: ceilHStr,
            operator: 'arithmetic',
            k1: '0',
            k2: '1',
            k3: '1',
            k4: '0',
            'color-interpolation-filters': colorInterp,
            result: outId,
          })
        );
        accRef = outId;
      }
    }
  };

  const filterEl = trackPadded(
    createSvgElement(doc, 'filter', {
      id: filterId,
      filterUnits: 'userSpaceOnUse',
      primitiveUnits: 'userSpaceOnUse',
      x: String(-pad),
      y: String(-pad),
      width: String(ceilW + pad * 2),
      height: String(ceilH + pad * 2),
      'color-interpolation-filters': colorSpace,
    }),
    pad
  );
  let usedSdfMaps = false;
  let allLookupsHit = true;
  let anyLookupDone = false;

  const recordLookup = (hit: boolean): void => {
    usedSdfMaps = true;
    anyLookupDone = true;
    if (!hit) {
      allLookupsHit = false;
    }
  };

  const appendParametricOctantMerge = (
    idPrefix: string,
    taps: ReadonlyArray<ParametricOctantTapResult>,
    shiftPx: number,
    shiftRatioForGpu: number | null,
    domainPad: number,
    mergeId: string
  ): string => {
    const minDomX = -domainPad;
    const minDomY = -domainPad;
    const maxDomX = ceilW + domainPad;
    const maxDomY = ceilH + domainPad;
    const activeResultIds: string[] = [];

    for (let i = 0; i < taps.length; i++) {
      const tap = taps[i];
      if (tap.maskTiles.length === 0) {
        continue;
      }
      const br = resolveParametricRect(tap.bboxSpec, width, height, initArmX, initArmY);
      const bx0 = clamp(Math.floor(br.x), minDomX, maxDomX);
      const by0 = clamp(Math.floor(br.y), minDomY, maxDomY);
      const bx1 = clamp(Math.ceil(br.x + br.width), minDomX, maxDomX);
      const by1 = clamp(Math.ceil(br.y + br.height), minDomY, maxDomY);
      const bw = Math.max(0, bx1 - bx0);
      const bh = Math.max(0, by1 - by0);
      const bxStr = String(bx0);
      const byStr = String(by0);
      const bwStr = String(bw);
      const bhStr = String(bh);

      const maskId = `${idPrefix}m_${i}`;
      const offId = `${idPrefix}o_${i}`;
      const tapId = `${idPrefix}t_${i}`;
      const bboxBoundEls: SVGElement[] = [];

      if (tap.maskTiles.length === 1) {
        const mt = tap.maskTiles[0];
        const mr = resolveSafeParametricImageRect(
          mt.spec,
          width,
          height,
          initArmX,
          initArmY,
          domainPad,
          pad
        );
        const imgEl = createSvgElement(doc, 'feImage', {
          href: mt.url,
          x: fmt(mr.x, 2),
          y: fmt(mr.y, 2),
          width: fmt(mr.width, 2),
          height: fmt(mr.height, 2),
          preserveAspectRatio: 'none',
          result: maskId,
        });
        rectImageBindings.push({
          el: imgEl,
          spec: mt.spec,
          clipPad: domainPad,
          dynamic: isRectSpecDynamic(mt.spec),
        });
        filterEl.appendChild(imgEl);
      } else {
        let accRef = '';
        for (let j = 0; j < tap.maskTiles.length; j++) {
          const mt = tap.maskTiles[j];
          const partId = `${maskId}_p${j}`;
          const mr = resolveSafeParametricImageRect(
            mt.spec,
            width,
            height,
            initArmX,
            initArmY,
            domainPad,
            pad
          );
          const imgEl = createSvgElement(doc, 'feImage', {
            href: mt.url,
            x: fmt(mr.x, 2),
            y: fmt(mr.y, 2),
            width: fmt(mr.width, 2),
            height: fmt(mr.height, 2),
            preserveAspectRatio: 'none',
            result: partId,
          });
          rectImageBindings.push({
            el: imgEl,
            spec: mt.spec,
            clipPad: domainPad,
            dynamic: isRectSpecDynamic(mt.spec),
          });
          filterEl.appendChild(imgEl);
          if (j === 0) {
            accRef = partId;
          } else {
            const outId = j === tap.maskTiles.length - 1 ? maskId : `${maskId}_c${j}`;
            const compEl = createSvgElement(doc, 'feComposite', {
              in: accRef,
              in2: partId,
              x: bxStr,
              y: byStr,
              width: bwStr,
              height: bhStr,
              operator: 'arithmetic',
              k1: '0',
              k2: '1',
              k3: '1',
              k4: '0',
              result: outId,
            });
            filterEl.appendChild(compEl);
            bboxBoundEls.push(compEl);
            accRef = outId;
          }
        }
      }

      const offEl = createSvgElement(doc, 'feOffset', {
        in: 'SourceGraphic',
        x: bxStr,
        y: byStr,
        width: bwStr,
        height: bhStr,
        dx: fmt(tap.dirX * shiftPx, 3),
        dy: fmt(tap.dirY * shiftPx, 3),
        result: offId,
      });
      filterEl.appendChild(offEl);
      bboxBoundEls.push(offEl);

      if (shiftRatioForGpu !== null) {
        gpuOffsetBindings.push({
          el: offEl,
          dirX: tap.dirX,
          dirY: tap.dirY,
          shiftRatio: shiftRatioForGpu,
        });
      } else {
        rimLensOffsetBindings.push({
          el: offEl,
          dirX: tap.dirX,
          dirY: tap.dirY,
        });
      }

      const inCompEl = createSvgElement(doc, 'feComposite', {
        in: offId,
        in2: maskId,
        x: bxStr,
        y: byStr,
        width: bwStr,
        height: bhStr,
        operator: 'in',
        result: tapId,
      });
      filterEl.appendChild(inCompEl);
      bboxBoundEls.push(inCompEl);

      clampedBboxBindings.push({
        els: bboxBoundEls,
        spec: tap.bboxSpec,
        pad: domainPad,
        dynamic: isRectSpecDynamic(tap.bboxSpec),
      });
      activeResultIds.push(tapId);
    }

    if (activeResultIds.length === 0) {
      return 'SourceGraphic';
    }

    const mergeEl = trackPadded(
      createSvgElement(doc, 'feMerge', {
        x: String(minDomX),
        y: String(minDomY),
        width: String(ceilW + domainPad * 2),
        height: String(ceilH + domainPad * 2),
        result: mergeId,
      }),
      domainPad
    );
    mergeEl.appendChild(createSvgElement(doc, 'feMergeNode', { in: 'SourceGraphic' }));
    for (let i = 0; i < activeResultIds.length; i++) {
      mergeEl.appendChild(createSvgElement(doc, 'feMergeNode', { in: activeResultIds[i] }));
    }
    filterEl.appendChild(mergeEl);
    return mergeId;
  };

  const ctx: FilterBuildContext = {
    doc,
    cache,
    filterEl,
    width,
    height,
    qW,
    qH,
    ceilW,
    ceilH,
    ceilWStr,
    ceilHStr,
    exactWStr,
    exactHStr,
    maskScaleX,
    maskScaleY,
    params,
    options,
    srgbChildSpace,
    ambientActive,
    bloomActive,
    rimActive,
    specActive,
    rimLensingActive,
    wideLinNeeded,
    effectiveScale,
    displacementActive,
    isDispMode,
    isGpuRefract,
    isDispRefract,
    pad,
    padBlur,
    padLocalRim,
    wIn,
    wWide,
    wLoc,
    parametricActive,
    parametricGpuPack,
    parametricDispPack,
    parametricRimLensPack,
    parametricRimLensDispPack,
    parametricRimMaskPack,
    parametricSpecMaskPack,
    structuralInfo,
    structuralKey,
    rimLensGeom,
    rimLensGeomLive,
    boxCropEls,
    paddedCropEls,
    rectImageBindings,
    clampedBboxBindings,
    gpuOffsetBindings,
    dispScaleBindings,
    rimLensOffsetBindings,
    trackBox,
    trackPadded,
    recordLookup,
    appendParametricRgbaDispTiles,
    appendParametricMaskTiles,
    appendMaskImageOrTiles,
    appendParametricOctantMerge,
    currentRef: 'SourceGraphic',
    currentCroppedToBox: false,
    chromaticDispersionActive: false,
    initialGpuMaxShift: 0,
    lastWideBlur: 0,
    wideBlurEl: null,
    rimLensDispEl: null,
    rimLensBlurEl: null,
    blueNoiseActive: false,
  };

  buildBranchAFilter(ctx);
  buildBranchBFilter(ctx);
  appendFinalDitherAndClipStages(ctx);
  const parametricController = buildParametricFilterController(ctx);

  return {
    filterEl,
    meta: {
      quantizedWidth: qW,
      quantizedHeight: qH,
      displacementActive,
      chromaticDispersionActive: ctx.chromaticDispersionActive,
      rimActive,
      bloomActive,
      blueNoiseActive: ctx.blueNoiseActive,
      usedSdfMaps,
      cacheHit: anyLookupDone && allLookupsHit,
      parametricActive,
    },
    parametric: parametricController,
  };
}
