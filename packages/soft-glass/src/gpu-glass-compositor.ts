/**
 * Unified Tier-1 WebGL2 Soft Glass + 3D Point-Light Compositor.
 *
 * Replaces N redundant per-surface Chromium `backdrop-filter: url(#...)` SVG filter readbacks
 * over identical Plane-0 stage backdrops (Region A L-panel, New Conversation Context Pill,
 * Swarm Overview cards, Swarm Graph Honeycomb Hive hexagons) with:
 * - Pass 0: Zero-copy GPU `texImage2D` Stage capture + exact `object-fit: cover` UV & opacity
 *           compositing over `--apogee-zone-b` (zero CPU pixel readbacks).
 * - Pass 1: Shared 5-level Dual-Kawase blur pyramid computed ONCE per Plane-0 frame
 *           (`L1` s≈6.5, `L2` s≈15, `L3` s≈32, `L4` s≈140 in exact `linearRGB`),
 *           strictly skipped (`0.00 ms`) whenever Plane-0 is static/paused.
 * - Pass 2: Fused single-pass analytical Soft Glass (all 37 locked `SOFT_GLASS_BASE_OPTICS`
 *           defaults, continuous per-pixel Snell bevel refraction + 3-channel RGB dispersion,
 *           wide `linearRGB` multiplicative transmittance, grazing caustic rim lensing,
 *           analytical 4x RGSS supersampled SDF edges) + unified Plane-3 3D Cursor Point-Light
 *           rendered strictly behind `#root` at `z-index: -1` with premultiplied hardware-additive
 *           blending and strict `0 FPS` idle sleep.
 */

import { buildColorLutBytes } from './point-light';
import {
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeMaxSafeRefractionScale,
  computeSquircleCornerSpan,
  evaluateShapeSdf,
  resolveHexagonGeometry,
  resolveHollowGeometry,
  resolveLPanelGeometry,
  resolveOpenEdges,
} from './sdf-maps';
import {
  POINT_LIGHT_PRESETS,
  SOFT_GLASS_PRESETS,
  mergePointLightConfig,
  mergeSoftGlassParams,
  type GpuGlassClipRect,
  type GpuGlassEdgeAccent,
  type GpuGlassStats,
  type GpuGlassSurfaceDescriptor,
  type PointLightOccluderRect,
  type SoftGlassParams,
  type SoftGlassPointLightConfig,
} from './types';

export const GPU_GLASS_CANVAS_ID = 'apogee-gpu-glass-canvas';
export const STAGE_ELEMENT_ID = 'apogee-bg-stage';
export const STAGE_FRAME_EVENT = 'apogee:stage-frame';

const QUAD_PAD_PX = 6;
const MAX_COMPOSITOR_DPR = 2;
const MAX_PYRAMID_AXIS = 2048;
const LUT_WIDTH = 256;
const LUT_HEIGHT = 16;
const MAX_BROWSER_HOLES = 4;

export interface CoverUvTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Computes exact CSS `object-fit: cover` UV transform mapping `[0, 1]^2` destination coordinates
 * into cropped `[0, 1]^2` source media coordinates.
 */
export function computeCoverUvTransform(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): CoverUvTransform {
  if (
    !Number.isFinite(srcW) ||
    !Number.isFinite(srcH) ||
    !Number.isFinite(dstW) ||
    !Number.isFinite(dstH) ||
    srcW <= 0 ||
    srcH <= 0 ||
    dstW <= 0 ||
    dstH <= 0
  ) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  }
  const srcAspect = srcW / srcH;
  const dstAspect = dstW / dstH;
  if (
    !Number.isFinite(srcAspect) ||
    !Number.isFinite(dstAspect) ||
    srcAspect <= 0 ||
    dstAspect <= 0
  ) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  }
  if (Math.abs(srcAspect - dstAspect) <= 1e-4) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  }
  if (srcAspect > dstAspect) {
    // Source is wider than viewport: crop left/right horizontally
    const scaleX = dstAspect / srcAspect;
    return { scaleX, scaleY: 1, offsetX: (1 - scaleX) * 0.5, offsetY: 0 };
  }
  // Source is taller than viewport: crop top/bottom vertically
  const scaleY = srcAspect / dstAspect;
  return { scaleX: 1, scaleY, offsetX: 0, offsetY: (1 - scaleY) * 0.5 };
}

/**
 * Parses common CSS hex/rgb/rgba strings into normalized `[0..1]` RGB without DOM or canvas readbacks.
 */
export function parseCssColorToRgb01(
  raw: string | null | undefined,
  fallback: readonly [number, number, number] = [0.071, 0.078, 0.102]
): [number, number, number] {
  if (!raw || typeof raw !== 'string') {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const s = raw.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(s)) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    }
  }
  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*(?:,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*\d+(?:\.\d+)?%?)?|\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*\d+(?:\.\d+)?%?)?)\s*\)$/.exec(
      s
    );
  if (rgbMatch) {
    const r = Number.parseFloat(rgbMatch[1]);
    const g = Number.parseFloat(rgbMatch[2] ?? rgbMatch[4]);
    const b = Number.parseFloat(rgbMatch[3] ?? rgbMatch[5]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [
        Math.max(0, Math.min(1, r / 255)),
        Math.max(0, Math.min(1, g / 255)),
        Math.max(0, Math.min(1, b / 255)),
      ];
    }
  }
  return [fallback[0], fallback[1], fallback[2]];
}

/**
 * Sanitizes and clamps a Tier-1 GPU Glass surface descriptor strictly inside `boundsRect`
 * (used to prevent cross-frame / sub-panel `postMessage` payloads from spoofing coordinates
 * outside their authenticated iframe bounds). Returns `null` if invalid or fully clipped away.
 */
export function clampGpuGlassSurfaceToBounds(
  surface: GpuGlassSurfaceDescriptor,
  boundsRect: GpuGlassClipRect
): GpuGlassSurfaceDescriptor | null {
  if (
    !surface ||
    typeof surface.id !== 'string' ||
    surface.id.length === 0 ||
    !Number.isFinite(surface.left) ||
    !Number.isFinite(surface.top) ||
    !Number.isFinite(surface.width) ||
    !Number.isFinite(surface.height) ||
    surface.width < 2 ||
    surface.height < 2
  ) {
    return null;
  }
  if (
    !Number.isFinite(boundsRect.left) ||
    !Number.isFinite(boundsRect.top) ||
    !Number.isFinite(boundsRect.right) ||
    !Number.isFinite(boundsRect.bottom) ||
    boundsRect.right <= boundsRect.left ||
    boundsRect.bottom <= boundsRect.top
  ) {
    return null;
  }

  let clipLeft = boundsRect.left;
  let clipTop = boundsRect.top;
  let clipRight = boundsRect.right;
  let clipBottom = boundsRect.bottom;

  if (surface.clipRect) {
    const c = surface.clipRect;
    if (
      !Number.isFinite(c.left) ||
      !Number.isFinite(c.top) ||
      !Number.isFinite(c.right) ||
      !Number.isFinite(c.bottom)
    ) {
      return null;
    }
    clipLeft = Math.max(clipLeft, c.left);
    clipTop = Math.max(clipTop, c.top);
    clipRight = Math.min(clipRight, c.right);
    clipBottom = Math.min(clipBottom, c.bottom);
  }

  if (clipRight <= clipLeft || clipBottom <= clipTop) {
    return null;
  }

  // Reject completely off-bounds surfaces (allowing QUAD_PAD_PX margin for outward micro-bloom)
  const sRight = surface.left + surface.width;
  const sBottom = surface.top + surface.height;
  if (
    sRight + QUAD_PAD_PX <= clipLeft ||
    surface.left - QUAD_PAD_PX >= clipRight ||
    sBottom + QUAD_PAD_PX <= clipTop ||
    surface.top - QUAD_PAD_PX >= clipBottom
  ) {
    return null;
  }

  const opacity =
    typeof surface.opacity === 'number' && Number.isFinite(surface.opacity)
      ? Math.max(0, Math.min(1, surface.opacity))
      : 1;
  if (opacity <= 0.002) {
    return null;
  }

  let cleanEdgeAccent: GpuGlassEdgeAccent | null | undefined = surface.edgeAccent;
  if (cleanEdgeAccent && typeof cleanEdgeAccent === 'object') {
    const rawColor =
      typeof cleanEdgeAccent.color === 'string' ? cleanEdgeAccent.color.trim().slice(0, 64) : '';
    const rawProg =
      typeof cleanEdgeAccent.progress === 'number' && Number.isFinite(cleanEdgeAccent.progress)
        ? clamp(cleanEdgeAccent.progress, 0, 1)
        : 0;
    const rawStart =
      typeof cleanEdgeAccent.startAngleDeg === 'number' &&
      Number.isFinite(cleanEdgeAccent.startAngleDeg)
        ? cleanEdgeAccent.startAngleDeg
        : -120;
    const rawInt =
      typeof cleanEdgeAccent.intensity === 'number' && Number.isFinite(cleanEdgeAccent.intensity)
        ? clamp(cleanEdgeAccent.intensity, 0, 1.5)
        : 1;
    const rawWash =
      typeof cleanEdgeAccent.washOpacity === 'number' &&
      Number.isFinite(cleanEdgeAccent.washOpacity)
        ? clamp(cleanEdgeAccent.washOpacity, 0, 0.25)
        : 0;
    const rawHalo =
      typeof cleanEdgeAccent.outerHaloOpacity === 'number' &&
      Number.isFinite(cleanEdgeAccent.outerHaloOpacity)
        ? clamp(cleanEdgeAccent.outerHaloOpacity, 0, 1)
        : 0;
    cleanEdgeAccent =
      rawColor.length > 0 && ((rawProg > 0.001 && rawInt > 0.001) || rawWash > 0.001)
        ? {
            color: rawColor,
            progress: rawProg,
            startAngleDeg: rawStart,
            intensity: rawInt,
            washOpacity: rawWash,
            outerHaloOpacity: rawHalo,
          }
        : null;
  } else {
    cleanEdgeAccent = null;
  }

  return {
    ...surface,
    opacity,
    rawStagePassthrough: undefined,
    edgeAccent: cleanEdgeAccent,
    clipRect: {
      left: clipLeft,
      top: clipTop,
      right: clipRight,
      bottom: clipBottom,
    },
  };
}

function sameNum(a: number | undefined, b: number | undefined, eps = 0.05): boolean {
  if (a === b) return true;
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  return Math.abs(a - b) <= eps;
}

function sameShape(a: GpuGlassSurfaceDescriptor['shape'], b: GpuGlassSurfaceDescriptor['shape']): boolean {
  const ka = a?.kind ?? 'rect';
  const kb = b?.kind ?? 'rect';
  if (ka !== kb) return false;
  if (ka === 'rect') {
    const oa = a && a.kind === 'rect' ? a.openEdges : undefined;
    const ob = b && b.kind === 'rect' ? b.openEdges : undefined;
    return (
      Boolean(oa?.top) === Boolean(ob?.top) &&
      Boolean(oa?.right) === Boolean(ob?.right) &&
      Boolean(oa?.bottom) === Boolean(ob?.bottom) &&
      Boolean(oa?.left) === Boolean(ob?.left)
    );
  }
  if (ka === 'hexagon') {
    const ha = a as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'hexagon' }>;
    const hb = b as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'hexagon' }>;
    return (ha.orientation ?? 'flat-top') === (hb.orientation ?? 'flat-top');
  }
  if (ka === 'l-panel') {
    const la = a as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'l-panel' }>;
    const lb = b as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'l-panel' }>;
    return (
      la.orientation === lb.orientation &&
      sameNum(la.armWidth, lb.armWidth, 0.05) &&
      sameNum(la.armWidthPx, lb.armWidthPx, 0.05) &&
      sameNum(la.armHeight, lb.armHeight, 0.05) &&
      sameNum(la.innerCornerRadius, lb.innerCornerRadius, 0.05) &&
      Boolean(la.openEdges?.top) === Boolean(lb.openEdges?.top) &&
      Boolean(la.openEdges?.right) === Boolean(lb.openEdges?.right) &&
      Boolean(la.openEdges?.bottom) === Boolean(lb.openEdges?.bottom) &&
      Boolean(la.openEdges?.left) === Boolean(lb.openEdges?.left)
    );
  }
  if (ka === 'hollow-rect') {
    const ha = a as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'hollow-rect' }>;
    const hb = b as Extract<NonNullable<GpuGlassSurfaceDescriptor['shape']>, { kind: 'hollow-rect' }>;
    if (!sameNum(ha.innerCornerRadius, hb.innerCornerRadius, 0.05)) return false;
    const ia =
      typeof ha.inset === 'number'
        ? { top: ha.inset, right: ha.inset, bottom: ha.inset, left: ha.inset }
        : ha.inset;
    const ib =
      typeof hb.inset === 'number'
        ? { top: hb.inset, right: hb.inset, bottom: hb.inset, left: hb.inset }
        : hb.inset;
    return (
      sameNum(ia.top, ib.top, 0.05) &&
      sameNum(ia.right, ib.right, 0.05) &&
      sameNum(ia.bottom, ib.bottom, 0.05) &&
      sameNum(ia.left, ib.left, 0.05)
    );
  }
  return false;
}

/**
 * Structural equality check for Tier-1 GPU Glass surface descriptors (`<= 0.05px` geometry
 * tolerance) so no-op rescans (e.g. streaming text growth below settled cards) skip redundant
 * WebGL2 renders and ANGLE D3D11 2D-canvas blit flushes completely (`0.00ms`).
 */
export function sameGpuSurfaceDescriptor(
  a: GpuGlassSurfaceDescriptor,
  b: GpuGlassSurfaceDescriptor
): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.owner !== b.owner ||
    !sameNum(a.left, b.left, 0.05) ||
    !sameNum(a.top, b.top, 0.05) ||
    !sameNum(a.width, b.width, 0.05) ||
    !sameNum(a.height, b.height, 0.05) ||
    !sameNum(a.cornerRadius, b.cornerRadius, 0.05) ||
    !sameNum(a.squircleExponent, b.squircleExponent, 0.005) ||
    !sameNum(a.opacity ?? 1, b.opacity ?? 1, 0.001) ||
    (a.zOrder ?? 0) !== (b.zOrder ?? 0) ||
    (a.scrollGroupId ?? undefined) !== (b.scrollGroupId ?? undefined) ||
    (a.blitCanvas ?? null) !== (b.blitCanvas ?? null) ||
    (a.pointLight !== false) !== (b.pointLight !== false) ||
    Boolean(a.rawStagePassthrough) !== Boolean(b.rawStagePassthrough) ||
    !sameNum(a.edgeFadeTopPx ?? 0, b.edgeFadeTopPx ?? 0, 0.05) ||
    !sameNum(a.edgeFadeBottomPx ?? 0, b.edgeFadeBottomPx ?? 0, 0.05) ||
    !sameShape(a.shape, b.shape)
  ) {
    return false;
  }
  const ca = a.clipRect ?? null;
  const cb = b.clipRect ?? null;
  if ((ca === null) !== (cb === null)) return false;
  if (
    ca &&
    cb &&
    (!sameNum(ca.left, cb.left, 0.05) ||
      !sameNum(ca.top, cb.top, 0.05) ||
      !sameNum(ca.right, cb.right, 0.05) ||
      !sameNum(ca.bottom, cb.bottom, 0.05))
  ) {
    return false;
  }
  const ea = a.edgeAccent ?? null;
  const eb = b.edgeAccent ?? null;
  if ((ea === null) !== (eb === null)) return false;
  if (
    ea &&
    eb &&
    (ea.color !== eb.color ||
      !sameNum(ea.progress, eb.progress, 0.001) ||
      !sameNum(ea.startAngleDeg ?? -120, eb.startAngleDeg ?? -120, 0.05) ||
      !sameNum(ea.intensity ?? 1, eb.intensity ?? 1, 0.002) ||
      !sameNum(ea.washOpacity ?? 0, eb.washOpacity ?? 0, 0.002) ||
      !sameNum(ea.outerHaloOpacity ?? 0, eb.outerHaloOpacity ?? 0, 0.002))
  ) {
    return false;
  }
  const exa = a.excludeRects ?? null;
  const exb = b.excludeRects ?? null;
  const lenA = exa ? exa.length : 0;
  const lenB = exb ? exb.length : 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i += 1) {
    const ra = exa![i];
    const rb = exb![i];
    if (
      !sameNum(ra.x, rb.x, 0.05) ||
      !sameNum(ra.y, rb.y, 0.05) ||
      !sameNum(ra.width, rb.width, 0.05) ||
      !sameNum(ra.height, rb.height, 0.05) ||
      !sameNum(ra.radius ?? 0, rb.radius ?? 0, 0.05)
    ) {
      return false;
    }
  }
  return true;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) {
    return x >= edge1 ? 1 : 0;
  }
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function srgbToLinearScalar(c: number): number {
  const x = clamp(c, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function computeLightInsideForDescriptor(
  lx: number,
  ly: number,
  s: GpuGlassSurfaceDescriptor,
  params: SoftGlassParams,
  drawTop = s.top
): number {
  const w = Math.max(1, s.width);
  const h = Math.max(1, s.height);
  const localX = lx - s.left;
  const localY = ly - drawTop;
  if (localX < -8 || localX > w + 8 || localY < -8 || localY > h + 8) {
    return 0;
  }
  const cornerR = s.cornerRadius ?? params.cornerRadius;
  const squircle = s.squircleExponent ?? params.squircleExponent;
  const sdf = evaluateShapeSdf(localX, localY, w, h, cornerR, squircle, s.shape);
  const depth = -sdf.distance;
  return smoothstep(-2.0, 2.0, depth);
}

// ============================================================================
// GLSL SHADERS (WebGL2 GLSL ES 3.00)
// ============================================================================

const FULLSCREEN_VERT_SRC = `#version 300 es
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aUv * 2.0 - 1.0, 0.0, 1.0);
}
`;

const STAGE_NORMALIZE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSourceTex;
uniform float uHasSource;
uniform vec2 uCoverScale;
uniform vec2 uCoverOffset;
uniform float uStageOpacity;
uniform vec3 uZoneBColor;

void main() {
  if (uHasSource < 0.5) {
    outColor = vec4(uZoneBColor, 1.0);
    return;
  }
  vec2 cssUv = vec2(vUv.x, 1.0 - vUv.y);
  vec2 srcUv = clamp(cssUv * uCoverScale + uCoverOffset, vec2(0.0), vec2(1.0));
  vec4 sampled = texture(uSourceTex, srcUv);
  float a = clamp(sampled.a * uStageOpacity, 0.0, 1.0);
  vec3 rgb = mix(uZoneBColor, sampled.rgb, a);
  outColor = vec4(rgb, 1.0);
}
`;

const RAW_STAGE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vCssUv;
in vec2 vWorldPos;
out vec4 outColor;

uniform sampler2D uSourceTex;
uniform float uHasSource;
uniform vec2 uCoverScale;
uniform vec2 uCoverOffset;
uniform float uStageOpacity;
uniform vec3 uZoneBColor;
uniform vec2 uViewportSize;
uniform float uSurfaceOpacity;
uniform int uBrowserHoleCount;
uniform vec4 uBrowserHoles[4];

void main() {
  for (int h = 0; h < 4; h++) {
    if (h >= uBrowserHoleCount) break;
    vec4 hr = uBrowserHoles[h];
    if (
      vWorldPos.x >= hr.x &&
      vWorldPos.x <= hr.z &&
      vWorldPos.y >= hr.y &&
      vWorldPos.y <= hr.w
    ) {
      outColor = vec4(0.0);
      return;
    }
  }
  vec3 rgb = uZoneBColor;
  if (uHasSource > 0.5) {
    vec2 cssUv = clamp(vWorldPos / max(vec2(1.0), uViewportSize), vec2(0.0), vec2(1.0));
    vec2 srcUv = clamp(cssUv * uCoverScale + uCoverOffset, vec2(0.0), vec2(1.0));
    vec4 sampled = texture(uSourceTex, srcUv);
    float a = clamp(sampled.a * uStageOpacity, 0.0, 1.0);
    rgb = mix(uZoneBColor, sampled.rgb, a);
  }
  float alpha = clamp(uSurfaceOpacity, 0.0, 1.0);
  outColor = vec4(rgb * alpha, alpha);
}
`;

const KAWASE_DOWN_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTex;
uniform vec2 uHalfPixel;
uniform float uOffset;
uniform int uConvertMode; // 0 = none, 1 = sRGB -> linearRGB

vec3 srgbToLin(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 lo = x / 12.92;
  vec3 hi = pow((x + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, lessThanEqual(x, vec3(0.04045)));
}

vec3 fetchTap(vec2 uv) {
  vec3 c = texture(uTex, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
  return uConvertMode == 1 ? srgbToLin(c) : c;
}

void main() {
  vec2 d = uHalfPixel * uOffset;
  vec3 sum = fetchTap(vUv) * 4.0;
  sum += fetchTap(vUv - d);
  sum += fetchTap(vUv + d);
  sum += fetchTap(vUv + vec2(d.x, -d.y));
  sum += fetchTap(vUv + vec2(-d.x, d.y));
  outColor = vec4(sum * 0.125, 1.0);
}
`;

const KAWASE_UP_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTex;
uniform vec2 uHalfPixel;
uniform float uOffset;
uniform int uConvertMode; // 0 = none, 2 = linearRGB -> sRGB

vec3 linToSrgb(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 lo = x * 12.92;
  vec3 hi = 1.055 * pow(max(x, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(x, vec3(0.0031308)));
}

void main() {
  vec2 d = uHalfPixel * uOffset;
  vec3 sum = texture(uTex, clamp(vUv + vec2(-d.x * 2.0, 0.0), vec2(0.0), vec2(1.0))).rgb;
  sum += texture(uTex, clamp(vUv + vec2(-d.x, d.y), vec2(0.0), vec2(1.0))).rgb * 2.0;
  sum += texture(uTex, clamp(vUv + vec2(0.0, d.y * 2.0), vec2(0.0), vec2(1.0))).rgb;
  sum += texture(uTex, clamp(vUv + vec2(d.x, d.y), vec2(0.0), vec2(1.0))).rgb * 2.0;
  sum += texture(uTex, clamp(vUv + vec2(d.x * 2.0, 0.0), vec2(0.0), vec2(1.0))).rgb;
  sum += texture(uTex, clamp(vUv + vec2(d.x, -d.y), vec2(0.0), vec2(1.0))).rgb * 2.0;
  sum += texture(uTex, clamp(vUv + vec2(0.0, -d.y * 2.0), vec2(0.0), vec2(1.0))).rgb;
  sum += texture(uTex, clamp(vUv + vec2(-d.x, -d.y), vec2(0.0), vec2(1.0))).rgb * 2.0;
  vec3 rgb = sum * (1.0 / 12.0);
  if (uConvertMode == 2) {
    rgb = linToSrgb(rgb);
  }
  outColor = vec4(rgb, 1.0);
}
`;

const GLASS_VERT_SRC = `#version 300 es
in vec2 aUv;
out vec2 vCssUv;
out vec2 vWorldPos;

uniform vec4 uQuadRect;
uniform vec2 uViewportSize;
uniform float uQuadPad;
uniform vec2 uDrawOffset;

void main() {
  vec2 pad = vec2(uQuadPad);
  vec2 drawOrigin = uQuadRect.xy - pad;
  vec2 drawSize = uQuadRect.zw + pad * 2.0;
  vec2 worldPos = drawOrigin + aUv * drawSize;
  vec2 screenPos = worldPos + uDrawOffset;
  vec2 ndc = vec2(
    (screenPos.x / max(1.0, uViewportSize.x)) * 2.0 - 1.0,
    1.0 - (screenPos.y / max(1.0, uViewportSize.y)) * 2.0
  );
  vCssUv = (worldPos - uQuadRect.xy) / max(vec2(1.0), uQuadRect.zw);
  vWorldPos = worldPos;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const GLASS_FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vCssUv;
in vec2 vWorldPos;
out vec4 outColor;

// Shared Multi-Scale Dual-Kawase Pyramid Textures (top-down UV via stageUv())
uniform sampler2D uTexRimLocal; // L1 (s ≈ 6.5)
uniform sampler2D uTexInterior; // L2 (s ≈ 15)
uniform sampler2D uTexRimLens;  // L3 (s ≈ 32)
uniform sampler2D uTexWide;     // L4 (s ≈ 140, computed in linearRGB -> sRGB)
uniform sampler2D uLutTex;      // 256x16 angular-convolved sectoral point-light LUT

uniform vec4 uQuadRect;
uniform vec2 uViewportSize;
uniform float uSurfaceOpacity;
uniform vec4 uClipRect;
uniform vec2 uEdgeFade;

// Browser Hole Cutouts (discard entire fragment inside built-in browser pane)
uniform int uBrowserHoleCount;
uniform vec4 uBrowserHoles[4];

// Shape Analytical SDF Uniforms (identical layout to GlassPointLightEngine)
uniform int uShapeKind; // 1=hollow-rect, 2=l-panel, 3=rect, 4=hexagon
uniform vec4 uShapeParams0;
uniform vec4 uShapeParams1;
uniform vec2 uShapeFlip;
uniform vec4 uOpenEdges;
uniform int uExcludeCount;
uniform vec4 uExcludeRects[4];
uniform float uExcludeRadii[4];

// Soft Glass Branch A Optics Uniforms (exact 37-param parity)
uniform float uBevelWidth;
uniform float uRefractMaxShift;
uniform float uChromaticDispersion;
uniform float uPreFrostLift;
uniform float uFrostGamma;
uniform float uSaturation;
uniform float uAmbientActive;
uniform float uTransK1;
uniform float uTransK2;
uniform float uTransK3;
uniform float uTransK4;
uniform float uTransDirectT;
uniform float uBloomStrength;
uniform float uBloomThreshold;
uniform float uBloomKnee;
uniform vec3 uTintColor;
uniform float uTintOpacity;
uniform float uBlueNoiseStrength;

// Soft Glass Branch B Rim & Specular Uniforms
uniform float uRimActive;
uniform float uRimInwardShift;
uniform float uRimWeightLoc;
uniform float uRimWeightIn;
uniform float uRimWeightWide;
uniform float uRimSaturation;
uniform float uRimBrightness;
uniform float uRimLift;
uniform float uRimIntensity;
uniform float uRimWidth;
uniform float uRimInnerHaloWidth;
uniform vec2 uRimDirVec;
uniform float uRimDirBias;
uniform float uRimSpecularBoost;

// Fused Plane-3 3D Virtual Point-Light Uniforms
uniform float uPointLightEnabled;
uniform vec2 uLightPos;
uniform float uLightZ;
uniform float uLightRadius;
uniform float uIntensity;
uniform float uBevelSpecular;
uniform float uRoughness;
uniform float uFrostedScatter;
uniform float uPlRimWidth;
uniform float uCollimation;
uniform float uLightInside;
uniform float uOrthogonalDim;
uniform float uVolumetricDodge;
uniform float uSectorRotRad;

// Optical Edge-Lit Prism Rim Uniforms (semantic progress arc + subsurface scatter + selection bloom)
uniform vec4 uEdgeAccentColor;  // rgb = optical accent color, a = rim intensity [0..1.5]
uniform vec4 uEdgeAccentParams; // x = progress [0..1], y = startAngleRad, z = washOpacity [0..0.25], w = outerHaloOpacity [0..1]

struct SdfRes {
  float dist;
  vec2 n;
};

float safePow(float x, float e) {
  return x <= 1e-7 ? 0.0 : pow(x, e);
}

vec2 stageUv(vec2 worldPos) {
  return clamp(
    vec2(
      worldPos.x / max(1.0, uViewportSize.x),
      1.0 - worldPos.y / max(1.0, uViewportSize.y)
    ),
    vec2(0.0005),
    vec2(0.9995)
  );
}

vec3 applySaturation(vec3 rgb, float s) {
  float lum = dot(rgb, vec3(0.213, 0.715, 0.072));
  return mix(vec3(lum), rgb, s);
}

float evalSoftBloomChannel(float x, float s, float thr, float knee) {
  float hi = 0.0;
  if (thr <= 0.001) {
    hi = x;
  } else if (x <= thr - knee) {
    hi = 0.0;
  } else if (x >= thr + knee) {
    hi = (x - thr) / max(0.05, 1.0 - thr);
  } else {
    float soft = x - (thr - knee);
    hi = ((soft * soft) / max(1e-4, 4.0 * knee)) / max(0.05, 1.0 - thr);
  }
  hi = clamp(hi, 0.0, 1.0);
  return clamp(x + s * hi - 0.35 * s * x * hi, 0.0, 1.0);
}

SdfRes evalSquircleSdf(vec2 p, vec2 size, float cornerSpan, float nExp) {
  vec2 h = size * 0.5;
  vec2 d = p - h;
  vec2 a = abs(d);
  vec2 s = vec2(d.x < 0.0 ? -1.0 : 1.0, d.y < 0.0 ? -1.0 : 1.0);

  if (cornerSpan <= 0.25) {
    vec2 e = a - h;
    if (e.x > 0.0 && e.y > 0.0) {
      float len = length(e);
      return SdfRes(len, s * (e / max(1e-6, len)));
    }
    if (e.x > e.y) {
      return SdfRes(e.x, vec2(s.x, 0.0));
    }
    return SdfRes(e.y, vec2(0.0, s.y));
  }

  vec2 b = max(vec2(0.0), h - vec2(cornerSpan));
  vec2 q = a - b;

  if (q.x > 0.0 && q.y > 0.0) {
    float n = clamp(nExp, 2.0, 8.0);
    if (n <= 2.001) {
      float len = length(q);
      float invLen = len > 1e-6 ? 1.0 / len : 0.0;
      return SdfRes(len - cornerSpan, s * q * invLen);
    }
    float qMax = max(q.x, q.y);
    if (qMax <= 1e-6) {
      return SdfRes(-cornerSpan, s * vec2(0.70710678));
    }
    vec2 qn = q / qMax;
    float sum = safePow(qn.x, n) + safePow(qn.y, n);
    float lp = qMax * pow(max(1e-12, sum), 1.0 / n);
    vec2 g = vec2(safePow(q.x / lp, n - 1.0), safePow(q.y / lp, n - 1.0));
    float gradLen = length(g);
    float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
    return SdfRes((lp - cornerSpan) * invGrad, s * g * invGrad);
  }

  if (q.x > 0.0) {
    return SdfRes(q.x - cornerSpan, vec2(s.x, 0.0));
  }
  if (q.y > 0.0) {
    return SdfRes(q.y - cornerSpan, vec2(0.0, s.y));
  }
  if (q.x > q.y) {
    return SdfRes(q.x - cornerSpan, vec2(s.x, 0.0));
  }
  return SdfRes(q.y - cornerSpan, vec2(0.0, s.y));
}

SdfRes evalOpenRectSdf(vec2 p, vec2 size, float cornerSpan, float nExp, vec4 openEdges) {
  SdfRes outRes = SdfRes(0.0, vec2(0.0));
  if (openEdges.x + openEdges.y + openEdges.z + openEdges.w < 0.5) {
    outRes = evalSquircleSdf(p, size, cornerSpan, nExp);
  } else {
    float OPEN_DIST = -1e6;
    float dLeft = openEdges.w > 0.5 ? OPEN_DIST : -p.x;
    float dRight = openEdges.y > 0.5 ? OPEN_DIST : (p.x - size.x);
    float dTop = openEdges.x > 0.5 ? OPEN_DIST : -p.y;
    float dBottom = openEdges.z > 0.5 ? OPEN_DIST : (p.y - size.y);

    float dx = dRight >= dLeft ? dRight : dLeft;
    float sx = dRight >= dLeft ? 1.0 : -1.0;
    float dy = dBottom >= dTop ? dBottom : dTop;
    float sy = dBottom >= dTop ? 1.0 : -1.0;

    if (dx > dy) {
      outRes = SdfRes(dx, vec2(sx, 0.0));
    } else {
      outRes = SdfRes(dy, vec2(0.0, sy));
    }

    if (cornerSpan <= 0.25) {
      if (dx > 0.0 && dy > 0.0) {
        float len = length(vec2(dx, dy));
        outRes = SdfRes(len, vec2(sx * dx, sy * dy) / max(1e-6, len));
      }
    } else {
      float qx = dx + cornerSpan;
      float qy = dy + cornerSpan;
      if (qx > 0.0 && qy > 0.0) {
        float n = clamp(nExp, 2.0, 8.0);
        if (n <= 2.001) {
          float len = length(vec2(qx, qy));
          float invLen = len > 1e-6 ? 1.0 / len : 0.0;
          outRes = SdfRes(len - cornerSpan, vec2(sx * qx, sy * qy) * invLen);
        } else {
          float qMax = max(qx, qy);
          if (qMax <= 1e-6) {
            outRes = SdfRes(-cornerSpan, vec2(sx, sy) * 0.70710678);
          } else {
            vec2 qn = vec2(qx, qy) / qMax;
            float sum = safePow(qn.x, n) + safePow(qn.y, n);
            float lp = qMax * pow(max(1e-12, sum), 1.0 / n);
            vec2 g = vec2(safePow(qx / lp, n - 1.0), safePow(qy / lp, n - 1.0));
            float gradLen = length(g);
            float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
            outRes = SdfRes((lp - cornerSpan) * invGrad, vec2(sx, sy) * g * invGrad);
          }
        }
      }
    }
  }
  return outRes;
}

SdfRes blendInteriorIntersection(SdfRes a, SdfRes b) {
  float dist = max(a.dist, b.dist);
  if (a.dist < -1.0 && b.dist < -1.0 && abs(a.dist - b.dist) < 2.5) {
    float t = clamp(0.5 + 0.5 * ((b.dist - a.dist) / 2.5), 0.0, 1.0);
    float sm = t * t * (3.0 - 2.0 * t);
    vec2 m = mix(a.n, b.n, sm);
    float len = length(m);
    if (len > 1e-4) {
      return SdfRes(dist, m / len);
    }
  }
  if (b.dist >= a.dist) {
    return b;
  }
  return a;
}

SdfRes evalHollowRectSdf(vec2 p, vec2 size) {
  float outSpan = uShapeParams1.x;
  float inSpan = uShapeParams1.y;
  float nExp = uShapeParams1.z;
  vec2 holeOrigin = uShapeParams0.xy;
  vec2 holeSize = uShapeParams0.zw;

  SdfRes dOut = evalSquircleSdf(p, size, outSpan, nExp);
  SdfRes dHoleRaw = evalSquircleSdf(p - holeOrigin, holeSize, inSpan, nExp);
  SdfRes dInner = SdfRes(-dHoleRaw.dist, -dHoleRaw.n);
  return blendInteriorIntersection(dOut, dInner);
}

SdfRes evalLPanelSdf(vec2 p, vec2 size) {
  float armW = uShapeParams0.x;
  float armH = uShapeParams0.y;
  float notchH = uShapeParams0.z;
  float rIn = uShapeParams0.w;
  float armCornerSpan = uShapeParams1.x;
  float n = clamp(uShapeParams1.z, 2.0, 8.0);

  float u = uShapeFlip.x > 0.5 ? (size.x - p.x) : p.x;
  float v = uShapeFlip.y > 0.5 ? (size.y - p.y) : p.y;
  float cu = armW + rIn;
  float cv = notchH - rIn;

  SdfRes canonical;
  bool anyOpen = (uOpenEdges.x + uOpenEdges.y + uOpenEdges.z + uOpenEdges.w) > 0.5;
  bool allOpen = (uOpenEdges.x > 0.5 && uOpenEdges.y > 0.5 && uOpenEdges.z > 0.5 && uOpenEdges.w > 0.5);

  if (anyOpen) {
    SdfRes dInner;
    if (rIn > 0.25 && u <= cu && v >= cv) {
      float du = max(0.0, cu - u);
      float dv = max(0.0, v - cv);
      if (n <= 2.001) {
        float len = length(vec2(du, dv));
        if (len <= 1e-6) {
          dInner = SdfRes(rIn, vec2(0.70710678, -0.70710678));
        } else {
          dInner = SdfRes(rIn - len, vec2(du / len, -dv / len));
        }
      } else {
        float dMax = max(du, dv);
        if (dMax <= 1e-6) {
          dInner = SdfRes(rIn, vec2(0.70710678, -0.70710678));
        } else {
          float sum = safePow(du / dMax, n) + safePow(dv / dMax, n);
          float lp = dMax * pow(max(1e-12, sum), 1.0 / n);
          float gx = safePow(du / lp, n - 1.0);
          float gy = -safePow(dv / lp, n - 1.0);
          float gradLen = length(vec2(gx, gy));
          float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
          dInner = SdfRes((rIn - lp) * invGrad, vec2(gx * invGrad, gy * invGrad));
        }
      }
    } else if (u > cu && v >= cv) {
      dInner = SdfRes(notchH - v, vec2(0.0, -1.0));
    } else if (u <= cu && v < cv) {
      dInner = SdfRes(u - armW, vec2(1.0, 0.0));
    } else {
      float duWall = u - armW;
      float dvWall = notchH - v;
      if (duWall <= dvWall) {
        dInner = SdfRes(duWall, vec2(1.0, 0.0));
      } else {
        dInner = SdfRes(dvWall, vec2(0.0, -1.0));
      }
    }

    if (allOpen) {
      canonical = dInner;
    } else {
      vec4 cOe = vec4(
        uShapeFlip.y > 0.5 ? uOpenEdges.z : uOpenEdges.x,
        uShapeFlip.x > 0.5 ? uOpenEdges.w : uOpenEdges.y,
        uShapeFlip.y > 0.5 ? uOpenEdges.x : uOpenEdges.z,
        uShapeFlip.x > 0.5 ? uOpenEdges.y : uOpenEdges.w
      );
      SdfRes dOuter = evalOpenRectSdf(vec2(u, v), size, armCornerSpan, n, cOe);
      canonical = blendInteriorIntersection(dOuter, dInner);
    }
  } else if (rIn > 0.25 && u <= cu && v >= cv) {
    SdfRes dOuterLB = evalSquircleSdf(vec2(u, v + size.y), size * 2.0, armCornerSpan, n);
    float du = max(0.0, cu - u);
    float dv = max(0.0, v - cv);
    SdfRes dFillet;
    if (n <= 2.001) {
      float len = length(vec2(du, dv));
      if (len <= 1e-6) {
        dFillet = SdfRes(rIn, vec2(0.70710678, -0.70710678));
      } else {
        dFillet = SdfRes(rIn - len, vec2(du / len, -dv / len));
      }
    } else {
      float dMax = max(du, dv);
      if (dMax <= 1e-6) {
        dFillet = SdfRes(rIn, vec2(0.70710678, -0.70710678));
      } else {
        float sum = safePow(du / dMax, n) + safePow(dv / dMax, n);
        float lp = dMax * pow(max(1e-12, sum), 1.0 / n);
        float gx = safePow(du / lp, n - 1.0);
        float gy = -safePow(dv / lp, n - 1.0);
        float gradLen = length(vec2(gx, gy));
        float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
        dFillet = SdfRes((rIn - lp) * invGrad, vec2(gx * invGrad, gy * invGrad));
      }
    }
    canonical = blendInteriorIntersection(dOuterLB, dFillet);
  } else {
    SdfRes dVert = evalSquircleSdf(vec2(u, v), vec2(max(1.0, armW), size.y), armCornerSpan, n);
    SdfRes dHoriz = evalSquircleSdf(vec2(u, v - notchH), vec2(size.x, max(1.0, armH)), armCornerSpan, n);
    if (dVert.dist <= dHoriz.dist) {
      canonical = dVert;
    } else {
      canonical = dHoriz;
    }
  }

  vec2 outN = vec2(
    uShapeFlip.x > 0.5 ? -canonical.n.x : canonical.n.x,
    uShapeFlip.y > 0.5 ? -canonical.n.y : canonical.n.y
  );
  return SdfRes(canonical.dist, outN);
}

SdfRes evalHexagonSdf(vec2 p) {
  vec2 center = uShapeParams0.xy;
  float inradius = uShapeParams0.z;
  float r = uShapeParams0.w;
  bool swapXY = uShapeParams1.x > 0.5;

  vec2 rawD = p - center;
  vec2 d = swapXY ? rawD.yx : rawD;
  vec2 s = vec2(d.x < 0.0 ? -1.0 : 1.0, d.y < 0.0 ? -1.0 : 1.0);
  vec2 q = abs(d);

  const vec2 k = vec2(-0.866025404, 0.5);
  const float invSqrt3 = 0.577350269;
  float dotK = dot(k, q);
  bool reflected = dotK < 0.0;
  if (reflected) {
    q -= 2.0 * dotK * k;
  }

  float rEff = max(0.5, inradius - r);
  float halfEdge = rEff * invSqrt3;
  vec2 seg = vec2(q.x - clamp(q.x, -halfEdge, halfEdge), q.y - rEff);

  float dist;
  vec2 fn = vec2(0.0, 1.0);
  if (seg.y <= 0.0 && abs(seg.x) <= 1e-5) {
    dist = seg.y - r;
  } else {
    float len = length(seg);
    if (len > 1e-5) {
      float signFlip = seg.y < 0.0 ? -1.0 : 1.0;
      dist = len * signFlip - r;
      fn = (seg / len) * signFlip;
    } else {
      dist = -r;
    }
  }

  if (reflected) {
    fn -= 2.0 * dot(k, fn) * k;
  }
  vec2 u = s * fn;
  return SdfRes(dist, swapXY ? u.yx : u);
}

SdfRes evalCurrentShapeSdf(vec2 localPos, vec2 localSize) {
  SdfRes outRes = SdfRes(0.0, vec2(0.0, 1.0));
  if (uShapeKind == 1) {
    outRes = evalHollowRectSdf(localPos, localSize);
  } else if (uShapeKind == 2) {
    outRes = evalLPanelSdf(localPos, localSize);
  } else if (uShapeKind == 4) {
    outRes = evalHexagonSdf(localPos);
  } else {
    outRes = evalOpenRectSdf(
      localPos,
      localSize,
      uShapeParams1.x,
      uShapeParams1.z,
      uOpenEdges
    );
  }
  return outRes;
}

float evalSignedDepth(vec2 localPos, vec2 localSize) {
  SdfRes res = evalCurrentShapeSdf(localPos, localSize);
  float d = -res.dist;
  if (uExcludeCount > 0 && d > -6.0) {
    for (int i = 0; i < 4; i++) {
      if (i >= uExcludeCount) break;
      vec4 ex = uExcludeRects[i];
      vec2 exSize = max(vec2(1.0), ex.zw);
      float exSpan = min(max(0.0, uExcludeRadii[i]), min(exSize.x, exSize.y) * 0.5);
      SdfRes dEx = evalSquircleSdf(localPos - ex.xy, exSize, exSpan, 2.0);
      if (dEx.dist < d) {
        d = dEx.dist;
      }
    }
  }
  return d;
}

float evalRimHairlineAt(float d, float peakD, float sigOut, float sigIn) {
  float rimSig = d < peakD ? sigOut : sigIn;
  float ratio = (d - peakD) / rimSig;
  return exp(-0.5 * ratio * ratio);
}

float evalOuterMicroHaloAt(float d, float cov) {
  if (d >= 1.5 || d <= -5.6) {
    return 0.0;
  }
  float outDist = max(0.0, -d);
  float fadeEnd = smoothstep(-5.5, -2.4, d);
  return (1.0 - cov) * exp(-outDist / 1.95) * fadeEnd * 0.34;
}

vec3 applyBeerLambertGlassTint(
  vec3 bg,
  vec3 tintCol,
  float opacity,
  float depthScale,
  float scatterFloor
) {
  float tau = clamp(opacity, 0.0, 1.0) * clamp(depthScale, 0.0, 2.0);
  if (tau <= 1e-5) {
    return bg;
  }
  vec3 safeTint = clamp(tintCol, vec3(0.04), vec3(1.0));
  vec3 sigma = -log(safeTint);
  vec3 atten = exp(-sigma * (tau * 1.65));
  vec3 transmitted = bg * atten;
  float scatterEnv = (1.0 - exp(-tau * 0.85)) * clamp(scatterFloor, 0.0, 1.0);
  vec3 beerCol = clamp(transmitted + tintCol * scatterEnv, 0.0, 1.0);
  float cMax = max(tintCol.r, max(tintCol.g, tintCol.b));
  float cMin = min(tintCol.r, min(tintCol.g, tintCol.b));
  float chroma = cMax - cMin;
  float lum = dot(tintCol, vec3(0.299, 0.587, 0.114));
  float whiteLift = (1.0 - clamp(chroma * 2.5, 0.0, 1.0)) * smoothstep(0.55, 0.95, lum);
  vec3 linearCol = mix(bg, tintCol, clamp(tau, 0.0, 1.0));
  return clamp(mix(beerCol, linearCol, whiteLift * 0.75), 0.0, 1.0);
}

void main() {
  // 0. Built-in Browser Hole cutout (never paint glass or glow over transparent WebContentsView holes)
  if (uBrowserHoleCount > 0) {
    for (int i = 0; i < 4; i++) {
      if (i >= uBrowserHoleCount) break;
      vec4 h = uBrowserHoles[i];
      if (vWorldPos.x >= h.x && vWorldPos.x <= h.z && vWorldPos.y >= h.y && vWorldPos.y <= h.w) {
        discard;
      }
    }
  }

  vec2 localSize = max(vec2(1.0), uQuadRect.zw);
  vec2 localPos = vCssUv * localSize;

  SdfRes res = evalCurrentShapeSdf(localPos, localSize);
  float glassDepth = -res.dist;
  float depth = glassDepth;
  bool nearExclude = false;

  if (uExcludeCount > 0 && glassDepth > -6.0) {
    for (int i = 0; i < 4; i++) {
      if (i >= uExcludeCount) break;
      vec4 ex = uExcludeRects[i];
      vec2 exSize = max(vec2(1.0), ex.zw);
      float exSpan = min(max(0.0, uExcludeRadii[i]), min(exSize.x, exSize.y) * 0.5);
      SdfRes dEx = evalSquircleSdf(localPos - ex.xy, exSize, exSpan, 2.0);
      if (dEx.dist < depth) {
        depth = dEx.dist;
      }
      if (dEx.dist < 2.0) {
        nearExclude = true;
      }
    }
  }

  float nLen = length(res.n);
  vec2 Nout = (!nearExclude && nLen > 1e-4) ? (res.n / nLen) : vec2(0.0);
  float edgeMask = (!nearExclude && nLen > 1e-4) ? 1.0 : 0.0;

  // Compute screen-space derivatives in uniform control flow BEFORE any early return
  vec2 dpx = dFdx(localPos);
  vec2 dpy = dFdy(localPos);
  float fw = fwidth(depth);
  float aaHalf = clamp(max(0.55, fw * 0.55), 0.55, 1.30);

  float plPeakD = 0.85;
  float plSigOut = max(0.65, uPlRimWidth * 0.42);
  float plSigIn = max(0.85, uPlRimWidth * 0.62);

  float cleanMask;
  float plRimHairline;
  float plOuterHalo = 0.0;

  if (abs(depth) < 3.0) {
    // 4x Rotated Grid Analytic Supersampling (RGSS4) for razor-sharp 1x-DPR curves & hex edges
    float aaSub = clamp(max(0.45, fw * 0.42), 0.45, 0.95);
    float d0 = evalSignedDepth(localPos + dpx * 0.125 + dpy * 0.375, localSize);
    float d1 = evalSignedDepth(localPos - dpx * 0.125 - dpy * 0.375, localSize);
    float d2 = evalSignedDepth(localPos + dpx * 0.375 - dpy * 0.125, localSize);
    float d3 = evalSignedDepth(localPos - dpx * 0.375 + dpy * 0.125, localSize);

    float c0 = smoothstep(-aaSub, aaSub, d0);
    float c1 = smoothstep(-aaSub, aaSub, d1);
    float c2 = smoothstep(-aaSub, aaSub, d2);
    float c3 = smoothstep(-aaSub, aaSub, d3);
    cleanMask = 0.25 * (c0 + c1 + c2 + c3);

    float h0 = evalRimHairlineAt(d0, plPeakD, plSigOut, plSigIn) * c0;
    float h1 = evalRimHairlineAt(d1, plPeakD, plSigOut, plSigIn) * c1;
    float h2 = evalRimHairlineAt(d2, plPeakD, plSigOut, plSigIn) * c2;
    float h3 = evalRimHairlineAt(d3, plPeakD, plSigOut, plSigIn) * c3;
    plRimHairline = 0.25 * (h0 + h1 + h2 + h3) * edgeMask;

    float o0 = evalOuterMicroHaloAt(d0, c0);
    float o1 = evalOuterMicroHaloAt(d1, c1);
    float o2 = evalOuterMicroHaloAt(d2, c2);
    float o3 = evalOuterMicroHaloAt(d3, c3);
    plOuterHalo = 0.25 * (o0 + o1 + o2 + o3) * edgeMask;
  } else {
    cleanMask = smoothstep(-aaHalf, aaHalf, depth);
    plRimHairline = evalRimHairlineAt(depth, plPeakD, plSigOut, plSigIn) * cleanMask * edgeMask;
    if (depth < 0.0) {
      plOuterHalo = evalOuterMicroHaloAt(depth, cleanMask) * edgeMask;
    }
  }

  if (cleanMask <= 0.001 && plOuterHalo <= 0.001) {
    outColor = vec4(0.0);
    return;
  }

  // Static spatial TPDF Interleaved Gradient Noise (zero inter-frame flicker, zero 8-bit banding)
  float ign1 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float ign2 = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  float tpdfUnit = ign1 + ign2 - 1.0;

  // =========================================================================
  // PART 1: SOFT GLASS (Branch A + Branch B, strictly inside cleanMask)
  // =========================================================================
  vec3 glassRgb = vec3(0.0);
  if (cleanMask > 0.001) {
    vec2 baseUv = stageUv(vWorldPos);
    vec3 interiorRgb = texture(uTexInterior, baseUv).rgb;

    // A1. Continuous analytical Snell convex-lens bevel refraction + 3-channel RGB chromatic dispersion
    //     paired with depth-varying bevel cone-spread pyramid lookup (L1 crisp chamfer -> L2 silky interior)
    if (uBevelWidth > 0.1 && uRefractMaxShift > 0.05 && depth < uBevelWidth && edgeMask > 0.5) {
      float u = depth <= 0.0 ? 0.0 : clamp(depth / uBevelWidth, 0.0, 1.0);
      float uEff = u <= 0.135 ? 0.0 : (u - 0.135) / 0.865;
      float wRefract = exp(-5.3 * uEff) * (1.0 - uEff * uEff);
      float bevelMask = u > 0.75 ? (1.0 - smoothstep(0.75, 1.0, u)) : 1.0;
      float coneClarity = (1.0 - smoothstep(0.0, 0.72, u)) * wRefract * 0.62;

      float shiftPx = wRefract * uRefractMaxShift;
      float dispPx = wRefract * uChromaticDispersion * 0.65;

      vec3 refracted;
      if (dispPx > 0.05) {
        vec2 uvR = stageUv(vWorldPos - Nout * (shiftPx + dispPx));
        vec2 uvG = stageUv(vWorldPos - Nout * shiftPx);
        vec2 uvB = stageUv(vWorldPos - Nout * max(0.0, shiftPx - dispPx));
        vec3 refrL2 = vec3(
          texture(uTexInterior, uvR).r,
          texture(uTexInterior, uvG).g,
          texture(uTexInterior, uvB).b
        );
        if (coneClarity > 0.01) {
          vec3 refrL1 = vec3(
            texture(uTexRimLocal, uvR).r,
            texture(uTexRimLocal, uvG).g,
            texture(uTexRimLocal, uvB).b
          );
          refracted = mix(refrL2, refrL1, coneClarity);
        } else {
          refracted = refrL2;
        }
      } else {
        vec2 uvC = stageUv(vWorldPos - Nout * shiftPx);
        vec3 refrL2 = texture(uTexInterior, uvC).rgb;
        refracted = coneClarity > 0.01
          ? mix(refrL2, texture(uTexRimLocal, uvC).rgb, coneClarity)
          : refrL2;
      }
      interiorRgb = mix(interiorRgb, refracted, bevelMask);
    }

    // A2.8. Pre-saturation nonlinear shadow frost lift: x + preLift * (1 - x)^frostGamma
    if (uPreFrostLift > 0.001) {
      vec3 inv = max(vec3(0.0), vec3(1.0) - interiorRgb);
      interiorRgb = clamp(interiorRgb + uPreFrostLift * pow(inv, vec3(uFrostGamma)), 0.0, 1.0);
    }

    // A3/A4. Soft-floored multiplicative wide-irradiance transmittance (exact svg-glass-filter.ts parity)
    vec3 wideSrgb = texture(uTexWide, baseUv).rgb;
    vec3 satRgb = applySaturation(interiorRgb, uSaturation);
    vec3 branchA;
    if (uAmbientActive > 0.5) {
      vec3 packed = clamp(satRgb * 0.68, 0.0, 1.0);
      branchA = clamp(
        uTransK1 * packed * wideSrgb + uTransK2 * packed + uTransK3 * wideSrgb + vec3(uTransK4),
        0.0,
        1.0
      );
    } else {
      branchA = clamp(satRgb * uTransDirectT + vec3(uTransK4), 0.0, 1.0);
    }

    // A5. Soft Highlight Bloom
    if (uBloomStrength > 0.01) {
      branchA = vec3(
        evalSoftBloomChannel(branchA.r, uBloomStrength, uBloomThreshold, uBloomKnee),
        evalSoftBloomChannel(branchA.g, uBloomStrength, uBloomThreshold, uBloomKnee),
        evalSoftBloomChannel(branchA.b, uBloomStrength, uBloomThreshold, uBloomKnee)
      );
    }

    // A6. Interior Tint via Beer-Lambert physical optical-path absorption (thinner at chamfer, deeper in slab)
    float slabThickness = (uBevelWidth > 0.1 && edgeMask > 0.5)
      ? (0.55 + 0.45 * smoothstep(0.0, 1.0, clamp(max(0.0, depth) / uBevelWidth, 0.0, 1.0)))
      : 1.0;
    if (uTintOpacity > 0.001) {
      branchA = applyBeerLambertGlassTint(branchA, uTintColor, uTintOpacity, slabThickness, 0.42);
    }

    // A6.5. Optional restrained interior semantic subsurface wash via Beer-Lambert absorption
    if (uEdgeAccentParams.z > 0.001) {
      branchA = applyBeerLambertGlassTint(
        branchA,
        uEdgeAccentColor.rgb,
        clamp(uEdgeAccentParams.z, 0.0, 0.25),
        slabThickness,
        0.38
      );
    }

    glassRgb = branchA;

    // BRANCH B: Background-adaptive grazing-angle caustic lensed luminous rim + directional specular
    if (uRimActive > 0.5 && edgeMask > 0.5) {
      float maxRimD = uRimWidth + uRimInnerHaloWidth * 2.6 + 2.0;
      if (depth <= maxRimD) {
        vec3 localRim = texture(uTexRimLocal, baseUv).rgb;
        vec3 rimFeed = localRim;
        if (uRimWeightIn > 0.005 && uRimInwardShift > 0.5) {
          vec2 lensUv = stageUv(vWorldPos - Nout * uRimInwardShift);
          vec3 lensedRim = texture(uTexRimLens, lensUv).rgb;
          vec3 caustic = max(localRim, lensedRim);
          rimFeed = localRim * uRimWeightLoc + caustic * uRimWeightIn + wideSrgb * uRimWeightWide;
        } else if (uRimWeightWide > 0.002) {
          float sumLW = max(1e-4, uRimWeightLoc + uRimWeightWide);
          rimFeed = (localRim * uRimWeightLoc + wideSrgb * uRimWeightWide) / sumLW;
        }

        float rimExtraGain = uRimIntensity > 1.0 ? uRimIntensity : 1.0;
        vec3 rimCol = clamp(
          applySaturation(rimFeed, uRimSaturation) * (uRimBrightness * rimExtraGain) +
            vec3(uRimLift * rimExtraGain),
          0.0,
          1.0
        );

        // Analytical Rim Mask (exact sdf-maps.ts:3973-4025 with outer edge plateau dilation)
        float peakD = uRimWidth > 0.02 ? min(1.12, max(0.85, uRimWidth * 0.51)) : 0.6;
        float crispEdge = 0.0;
        if (uRimWidth > 0.02) {
          if (depth <= peakD) {
            float t = clamp(depth / max(0.4, peakD), 0.0, 1.0);
            float sm = t * t * (3.0 - 2.0 * t);
            crispEdge = 0.62 + 0.33 * sm;
          } else {
            float sigIn = max(0.42, uRimWidth * 0.41);
            float r = (depth - peakD) / sigIn;
            crispEdge = exp(-0.5 * r * r) * 0.95;
          }
        }

        float innerHalo = 0.0;
        float haloCutoff = uRimWidth + uRimInnerHaloWidth * 2.6;
        if (uRimInnerHaloWidth > 0.05 && depth < haloCutoff) {
          float haloDecay = max(0.5, uRimInnerHaloWidth * 0.44);
          float haloRamp = 0.5 + 0.5 * clamp(depth / max(0.5, peakD), 0.0, 1.0);
          float haloOff = max(0.0, depth - peakD);
          float winU = clamp(max(0.0, depth) / max(1.0, haloCutoff), 0.0, 1.0);
          innerHalo = haloRamp * exp(-haloOff / haloDecay) * (1.0 - winU * winU) * 0.22;
        }

        float radialAlpha = clamp(crispEdge + innerHalo - crispEdge * innerHalo * 0.45, 0.0, 1.0);
        float dDot = dot(Nout, uRimDirVec);
        float dPos = max(0.0, dDot);
        float dNeg = max(0.0, -dDot);
        float dirProfile = clamp(
          0.25 + 0.75 * (safePow(dPos, 1.75) + 0.78 * safePow(dNeg, 1.65)),
          0.0,
          1.0
        );
        float dirWeight = 1.0 - uRimDirBias + uRimDirBias * dirProfile;
        float rimAlpha = clamp(radialAlpha * dirWeight * min(1.0, uRimIntensity), 0.0, 1.0);
        glassRgb = mix(glassRgb, rimCol, rimAlpha);

        // Analytical Directional Specular Sheen (exact sdf-maps.ts:4061-4196)
        if (uRimSpecularBoost > 0.005 && uRimWidth > 0.02) {
          float specPeak = min(1.16, max(0.85, uRimWidth * 0.51));
          float specSigIn = max(0.42, uRimWidth * 0.43);
          float specMaxD = specPeak + specSigIn * 3.6 + 1.5;
          if (depth <= specMaxD) {
            float sRadial;
            if (depth <= specPeak) {
              float t = clamp(depth / max(0.4, specPeak), 0.0, 1.0);
              float sm = t * t * (3.0 - 2.0 * t);
              sRadial = 0.46 + 0.54 * sm;
            } else {
              float sr = (depth - specPeak) / specSigIn;
              sRadial = exp(-0.5 * sr * sr);
            }
            float sharpDir = clamp(safePow(dPos, 1.7) + 0.12 * safePow(dNeg, 2.0), 0.0, 1.0);
            float specDir = (1.0 - uRimDirBias) * 0.55 + uRimDirBias * sharpDir;
            float specAlpha = clamp(sRadial * specDir * min(1.0, uRimSpecularBoost), 0.0, 1.0);
            float specBoost = uRimSpecularBoost > 1.0 ? uRimSpecularBoost : 1.0;
            glassRgb = mix(glassRgb, vec3(min(1.0, specBoost)), specAlpha);
          }
        }
      }
    }

    // Optical Edge-Lit Prism Rim Infusion (integrates semantic progress directly into the glass bevel
    // and subsurface scattering band — zero separate SVG wire border clash)
    if (uEdgeAccentColor.a > 0.001 && uEdgeAccentParams.x > 0.001 && edgeMask > 0.5) {
      vec2 relC = localPos - localSize * 0.5;
      float radC = max(1.0, length(relC));
      float ang = atan(relC.y, relC.x);
      float rawFrac = fract((ang - uEdgeAccentParams.y) * 0.15915494309);
      float prog = clamp(uEdgeAccentParams.x, 0.0, 1.0);
      float fullWrap = smoothstep(0.985, 0.999, prog);
      float angFeather = clamp(6.0 / max(32.0, 6.283185 * radC), 0.008, 0.04);
      float startMask = mix(smoothstep(0.0, angFeather * 0.65, rawFrac), 1.0, fullWrap);
      float endMask = mix(
        smoothstep(-angFeather * 0.65, angFeather * 0.65, prog - rawFrac),
        1.0,
        fullWrap
      );
      float arcMask = clamp(startMask * endMask, 0.0, 1.0);
      // Isotropic frosted subsurface diffusion widens angular feather smoothly with inward depth,
      // avoiding any hard radial cut-line inside the frosted glass body at partial progress tips.
      float sssFeather = clamp(angFeather * (1.25 + max(0.0, depth) * 0.28), 0.012, 0.14);
      float sssStartMask = mix(smoothstep(-sssFeather * 0.35, sssFeather * 0.9, rawFrac), 1.0, fullWrap);
      float sssEndMask = mix(
        smoothstep(-sssFeather, sssFeather, prog - rawFrac),
        1.0,
        fullWrap
      );
      float sssArcMask = clamp(sssStartMask * sssEndMask, 0.0, 1.0);
      if (arcMask > 0.001 || sssArcMask > 0.001) {
        float dHead = (rawFrac - prog) / max(0.022, angFeather * 2.5);
        float headGlow =
          exp(-0.5 * dHead * dHead) * smoothstep(0.015, 0.06, prog) * (1.0 - fullWrap);
        float eaInt = uEdgeAccentColor.a;
        float glassIsLight = smoothstep(
          0.45,
          0.72,
          dot(uTintColor, vec3(0.299, 0.587, 0.114))
        );
        vec3 accentCol = uEdgeAccentColor.rgb;
        vec3 rimHighlightCol = mix(
          mix(accentCol, vec3(0.92, 1.0, 0.96), 0.30),
          accentCol * 0.88,
          glassIsLight
        );

        float rimMix = clamp(plRimHairline * arcMask * (0.48 + 0.30 * headGlow) * eaInt, 0.0, 0.88);
        float sssDecay = max(6.0, uBevelWidth * 0.68);
        float sssEnv = exp(-max(0.0, depth) / sssDecay) * cleanMask * edgeMask * sssArcMask;
        float sssMix = clamp(sssEnv * (0.15 + 0.10 * headGlow) * eaInt, 0.0, 0.42);

        glassRgb = applyBeerLambertGlassTint(
          glassRgb,
          accentCol,
          sssMix * mix(0.65, 0.85, glassIsLight),
          1.0,
          mix(0.45, 0.72, glassIsLight)
        );
        glassRgb = mix(glassRgb, rimHighlightCol, rimMix);
        glassRgb = clamp(
          glassRgb +
            (rimHighlightCol * (plRimHairline * (0.24 + 0.24 * headGlow) * arcMask * eaInt) +
              accentCol * (sssEnv * (0.11 + 0.10 * headGlow) * eaInt)) *
              (1.0 - glassIsLight * 0.82),
          0.0,
          1.0
        );
      }
    }

    // Blue-noise / TPDF micro-dither matching SOFT_GLASS_BASE_OPTICS.blueNoiseStrength
    if (uBlueNoiseStrength > 0.0005) {
      glassRgb = clamp(glassRgb + vec3(tpdfUnit * uBlueNoiseStrength), 0.0, 1.0);
    }
  }

  // =========================================================================
  // PART 2: FUSED PLANE-3 3D VIRTUAL CURSOR POINT-LIGHT (exact point-light.ts Role 3 parity)
  // =========================================================================
  vec3 addRgb = vec3(0.0);
  float rimDim = 0.0;

  if (uPointLightEnabled > 0.5 && uIntensity > 0.0005) {
    vec2 toLight2D = uLightPos - vWorldPos;
    float dist2D = length(toLight2D);
    float maxRange = uLightRadius * 1.45;
    if (dist2D < maxRange) {
      float chamferDecay = max(4.0, uBevelWidth * 0.42);
      float chamferSheen = (!nearExclude && glassDepth >= -1.5 && uBevelWidth > 0.1)
        ? exp(-max(0.0, glassDepth) / chamferDecay)
        : 0.0;

      float dist3D = sqrt(dist2D * dist2D + uLightZ * uLightZ);
      float rEff = max(0.0, dist3D - uLightZ * 0.55);

      float uInt = clamp(1.0 - rEff / max(1.0, uLightRadius * 0.78), 0.0, 1.0);
      float intEnv = pow(uInt, 2.65) * uFrostedScatter;

      float dn = dot(toLight2D, Nout);
      float dt = length(toLight2D - dn * Nout);
      float colLever = uCollimation * uLightZ * 0.85;
      float outRamp = dn > 0.0 ? (dn / (dn + 8.0)) : 0.0;
      float effDnOut = dn + colLever * outRamp;
      float effLenOut = length(vec2(effDnOut, dt));
      float ndotl = effLenOut > 1e-4 ? (effDnOut / effLenOut) : 0.0;

      float rimProfileIn =
        plRimHairline +
        chamferSheen * cleanMask * edgeMask * 0.075 * clamp(uPlRimWidth / 2.2, 0.35, 1.35);

      float ndotlLocal = dist2D > 1e-4 ? (dn / dist2D) : 0.0;
      float inDist = max(0.0, -dn);
      float effDnIn = inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * exp(-inDist / 38.0);
      float effLenIn = length(vec2(effDnIn, dt));
      float ndotlIn = effLenIn > 1e-4 ? (effDnIn / effLenIn) : 0.0;

      float rClamp = clamp(uRoughness, 0.04, 0.85);
      float wrap = mix(0.02, 0.30, rClamp);
      float wrapExp = mix(2.15, 1.05, rClamp);
      float rimFacingOut = pow(clamp((ndotl + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
      float rimFacingIn = pow(clamp((ndotlIn + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
      float rimInTerm = rimFacingIn * 0.52 * uLightInside;

      float sigN = dn < 0.0 ? mix(8.0, max(10.0, uLightZ * 0.20), uLightInside) : max(12.0, uLightZ * 0.16);
      float sigT = max(16.0, mix(uLightZ * 0.22, uLightZ * 0.55, clamp(uCollimation / 0.8, 0.0, 1.0)));
      float rn = dn / sigN;
      float rt = dt / sigT;
      float rimCrest = exp(-0.5 * (rn * rn + rt * rt)) * mix(0.92, 0.52, uLightInside);
      float rimFacing = max(max(rimFacingOut, rimInTerm), rimCrest);

      float uRim = clamp(1.0 - rEff / max(1.0, uLightRadius * 1.28), 0.0, 1.0);
      float rimDist = pow(uRim, 1.20);
      float rimOpp =
        pow(max(0.0, -ndotlLocal), 2.5) *
        0.025 *
        (1.0 - uLightInside) *
        clamp(1.0 - dist2D / max(1.0, uLightRadius * 1.45), 0.0, 1.0);

      float rimDrive =
        (rimFacing * rimDist * 0.56 * uBevelSpecular + rimOpp * min(1.0, uBevelSpecular)) *
        uIntensity;
      float rimEnergyIn = rimProfileIn * rimDrive;
      float rimEnergyOut = plOuterHalo * rimDrive;

      float angle = atan(-toLight2D.y, -toLight2D.x) - uSectorRotRad;
      float lutU = fract(angle * 0.15915494309);
      float zCore = max(16.0, uLightZ * 1.15);
      float sinElev = dist2D / sqrt(dist2D * dist2D + zCore * zCore);
      float lutV = mix(0.5 / 16.0, 15.5 / 16.0, pow(sinElev, 0.92));
      vec3 lightColor = texture(uLutTex, vec2(lutU, lutV)).rgb;

      vec3 rimTint = mix(lightColor, vec3(1.0, 0.996, 0.985), 0.24);
      float interiorScale = mix(0.30, 0.26, uVolumetricDodge);
      vec3 addRaw =
        rimTint * (rimEnergyIn * 0.88) +
        lightColor * (rimEnergyOut * 0.85) +
        lightColor * (intEnv * interiorScale * uIntensity * cleanMask);
      float addPeak = max(addRaw.r, max(addRaw.g, addRaw.b));
      float addCap = 0.98;
      float addScale = addPeak > 1e-4 ? (1.0 / sqrt(1.0 + (addPeak * addPeak) / (addCap * addCap))) : 1.0;
      float addGate = step(0.001, addPeak);
      addRgb = clamp(addRaw * addScale + vec3(tpdfUnit * (0.65 / 255.0) * addGate), 0.0, 1.0);

      float orthRatio = ndotl / 0.34;
      float orthBell =
        exp(-0.5 * (orthRatio * orthRatio)) *
        (1.0 - clamp(rimFacing * 2.2, 0.0, 1.0)) *
        (1.0 - smoothstep(0.0, 12.0, dn)) *
        (1.0 - uLightInside * 0.75);
      float uOrth = clamp(1.0 - dist2D / max(1.0, uLightRadius * 1.45), 0.0, 1.0);
      rimDim = clamp(
        plRimHairline * orthBell * pow(uOrth, 0.85) * uOrthogonalDim * clamp(uIntensity, 0.0, 1.4),
        0.0,
        0.35
      );
    }
  }

  // Optional outward optical micro-bloom from Edge-Lit Prism Rim (strictly additive outside cleanMask)
  if (uEdgeAccentColor.a > 0.001 && uEdgeAccentParams.x > 0.001 && plOuterHalo > 0.001) {
    vec2 relCOut = localPos - localSize * 0.5;
    float radCOut = max(1.0, length(relCOut));
    float angOut = atan(relCOut.y, relCOut.x);
    float rawFracOut = fract((angOut - uEdgeAccentParams.y) * 0.15915494309);
    float progOut = clamp(uEdgeAccentParams.x, 0.0, 1.0);
    float fullWrapOut = smoothstep(0.985, 0.999, progOut);
    float angFeatherOut = clamp(6.0 / max(32.0, 6.283185 * radCOut), 0.008, 0.04);
    float startMaskOut = mix(smoothstep(0.0, angFeatherOut * 0.65, rawFracOut), 1.0, fullWrapOut);
    float endMaskOut = mix(
      smoothstep(-angFeatherOut * 0.65, angFeatherOut * 0.65, progOut - rawFracOut),
      1.0,
      fullWrapOut
    );
    float arcMaskOut = clamp(startMaskOut * endMaskOut, 0.0, 1.0);
    if (arcMaskOut > 0.001) {
      float dHeadOut = (rawFracOut - progOut) / max(0.02, angFeatherOut * 2.2);
      float headGlowOut =
        exp(-0.5 * dHeadOut * dHeadOut) * smoothstep(0.015, 0.06, progOut) * (1.0 - fullWrapOut);
      float glassIsLightOut = smoothstep(
        0.45,
        0.72,
        dot(uTintColor, vec3(0.299, 0.587, 0.114))
      );
      float baseOut = mix(0.09, 0.02, glassIsLightOut) * uEdgeAccentColor.a;
      float selOut = uEdgeAccentParams.w * mix(0.46, 0.22, glassIsLightOut);
      float outEnergy =
        plOuterHalo * arcMaskOut * (baseOut + selOut + 0.14 * headGlowOut * uEdgeAccentColor.a);
      addRgb = clamp(addRgb + uEdgeAccentColor.rgb * clamp(outEnergy, 0.0, 0.65), 0.0, 1.0);
    }
  }

  // Analytical linear edge fade matching CSS mask-image top/bottom conversation fade bands.
  // Uses strictly monotonic clamp ratios (never descending smoothstep edges).
  float edgeFadeAlpha = 1.0;
  if (uEdgeFade.x > 0.5) {
    edgeFadeAlpha *= clamp((vWorldPos.y - uClipRect.y) / uEdgeFade.x, 0.0, 1.0);
  }
  if (uEdgeFade.y > 0.5) {
    edgeFadeAlpha *= clamp((uClipRect.w - vWorldPos.y) / uEdgeFade.y, 0.0, 1.0);
  }

  // Premultiplied hardware-additive composite:
  // - Inside glass (cleanMask=1): paints glassRgb*(1-rimDim) + addRgb cleanly over Plane 0
  // - Outside glass (cleanMask=0): emits pure-chroma 6px outward micro-bloom (A=0 -> additive over Plane 0)
  vec3 basePremul = glassRgb * (1.0 - rimDim) * cleanMask;
  outColor = vec4(basePremul + addRgb, cleanMask) * (uSurfaceOpacity * edgeFadeAlpha);
}
`;

// ============================================================================
// GPU RESOURCE HELPERS
// ============================================================================

interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

interface PyramidFboSet {
  pyrW: number;
  pyrH: number;
  useHalfFloat: boolean;
  l0: RenderTarget;
  l1a: RenderTarget;
  l1: RenderTarget;
  l2a: RenderTarget;
  l2: RenderTarget;
  l3a: RenderTarget;
  l3: RenderTarget;
  lin2: RenderTarget;
  lin3: RenderTarget;
  lin4: RenderTarget;
  lin5: RenderTarget;
  lin4Up: RenderTarget;
  l4: RenderTarget;
}

interface StageNormalizeUniforms {
  uSourceTex: WebGLUniformLocation | null;
  uHasSource: WebGLUniformLocation | null;
  uCoverScale: WebGLUniformLocation | null;
  uCoverOffset: WebGLUniformLocation | null;
  uStageOpacity: WebGLUniformLocation | null;
  uZoneBColor: WebGLUniformLocation | null;
}

interface RawStageUniforms {
  uSourceTex: WebGLUniformLocation | null;
  uHasSource: WebGLUniformLocation | null;
  uCoverScale: WebGLUniformLocation | null;
  uCoverOffset: WebGLUniformLocation | null;
  uStageOpacity: WebGLUniformLocation | null;
  uZoneBColor: WebGLUniformLocation | null;
  uQuadRect: WebGLUniformLocation | null;
  uViewportSize: WebGLUniformLocation | null;
  uQuadPad: WebGLUniformLocation | null;
  uDrawOffset: WebGLUniformLocation | null;
  uSurfaceOpacity: WebGLUniformLocation | null;
  uBrowserHoleCount: WebGLUniformLocation | null;
  uBrowserHoles: WebGLUniformLocation | null;
}

interface KawaseUniforms {
  uTex: WebGLUniformLocation | null;
  uHalfPixel: WebGLUniformLocation | null;
  uOffset: WebGLUniformLocation | null;
  uConvertMode: WebGLUniformLocation | null;
}

interface GlassUniforms {
  uTexRimLocal: WebGLUniformLocation | null;
  uTexInterior: WebGLUniformLocation | null;
  uTexRimLens: WebGLUniformLocation | null;
  uTexWide: WebGLUniformLocation | null;
  uLutTex: WebGLUniformLocation | null;
  uQuadRect: WebGLUniformLocation | null;
  uViewportSize: WebGLUniformLocation | null;
  uQuadPad: WebGLUniformLocation | null;
  uSurfaceOpacity: WebGLUniformLocation | null;
  uClipRect: WebGLUniformLocation | null;
  uEdgeFade: WebGLUniformLocation | null;
  uDrawOffset: WebGLUniformLocation | null;
  uBrowserHoleCount: WebGLUniformLocation | null;
  uBrowserHoles: WebGLUniformLocation | null;
  uShapeKind: WebGLUniformLocation | null;
  uShapeParams0: WebGLUniformLocation | null;
  uShapeParams1: WebGLUniformLocation | null;
  uShapeFlip: WebGLUniformLocation | null;
  uOpenEdges: WebGLUniformLocation | null;
  uExcludeCount: WebGLUniformLocation | null;
  uExcludeRects: WebGLUniformLocation | null;
  uExcludeRadii: WebGLUniformLocation | null;
  uBevelWidth: WebGLUniformLocation | null;
  uRefractMaxShift: WebGLUniformLocation | null;
  uChromaticDispersion: WebGLUniformLocation | null;
  uPreFrostLift: WebGLUniformLocation | null;
  uFrostGamma: WebGLUniformLocation | null;
  uSaturation: WebGLUniformLocation | null;
  uAmbientActive: WebGLUniformLocation | null;
  uTransK1: WebGLUniformLocation | null;
  uTransK2: WebGLUniformLocation | null;
  uTransK3: WebGLUniformLocation | null;
  uTransK4: WebGLUniformLocation | null;
  uTransDirectT: WebGLUniformLocation | null;
  uBloomStrength: WebGLUniformLocation | null;
  uBloomThreshold: WebGLUniformLocation | null;
  uBloomKnee: WebGLUniformLocation | null;
  uTintColor: WebGLUniformLocation | null;
  uTintOpacity: WebGLUniformLocation | null;
  uBlueNoiseStrength: WebGLUniformLocation | null;
  uRimActive: WebGLUniformLocation | null;
  uRimInwardShift: WebGLUniformLocation | null;
  uRimWeightLoc: WebGLUniformLocation | null;
  uRimWeightIn: WebGLUniformLocation | null;
  uRimWeightWide: WebGLUniformLocation | null;
  uRimSaturation: WebGLUniformLocation | null;
  uRimBrightness: WebGLUniformLocation | null;
  uRimLift: WebGLUniformLocation | null;
  uRimIntensity: WebGLUniformLocation | null;
  uRimWidth: WebGLUniformLocation | null;
  uRimInnerHaloWidth: WebGLUniformLocation | null;
  uRimDirVec: WebGLUniformLocation | null;
  uRimDirBias: WebGLUniformLocation | null;
  uRimSpecularBoost: WebGLUniformLocation | null;
  uPointLightEnabled: WebGLUniformLocation | null;
  uLightPos: WebGLUniformLocation | null;
  uLightZ: WebGLUniformLocation | null;
  uLightRadius: WebGLUniformLocation | null;
  uIntensity: WebGLUniformLocation | null;
  uBevelSpecular: WebGLUniformLocation | null;
  uRoughness: WebGLUniformLocation | null;
  uFrostedScatter: WebGLUniformLocation | null;
  uPlRimWidth: WebGLUniformLocation | null;
  uCollimation: WebGLUniformLocation | null;
  uLightInside: WebGLUniformLocation | null;
  uOrthogonalDim: WebGLUniformLocation | null;
  uVolumetricDodge: WebGLUniformLocation | null;
  uSectorRotRad: WebGLUniformLocation | null;
  uEdgeAccentColor: WebGLUniformLocation | null;
  uEdgeAccentParams: WebGLUniformLocation | null;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  src: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, 'aUv');
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

function createRenderTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  useHalfFloat: boolean
): RenderTarget | null {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) {
    if (tex) gl.deleteTexture(tex);
    if (fbo) gl.deleteFramebuffer(fbo);
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (useHalfFloat) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    return null;
  }
  return { fbo, tex, width: w, height: h };
}

function destroyRenderTarget(gl: WebGL2RenderingContext, rt: RenderTarget): void {
  gl.deleteFramebuffer(rt.fbo);
  gl.deleteTexture(rt.tex);
}

function destroyPyramid(gl: WebGL2RenderingContext, pyr: PyramidFboSet): void {
  destroyRenderTarget(gl, pyr.l0);
  destroyRenderTarget(gl, pyr.l1a);
  destroyRenderTarget(gl, pyr.l1);
  destroyRenderTarget(gl, pyr.l2a);
  destroyRenderTarget(gl, pyr.l2);
  destroyRenderTarget(gl, pyr.l3a);
  destroyRenderTarget(gl, pyr.l3);
  destroyRenderTarget(gl, pyr.lin2);
  destroyRenderTarget(gl, pyr.lin3);
  destroyRenderTarget(gl, pyr.lin4);
  destroyRenderTarget(gl, pyr.lin5);
  destroyRenderTarget(gl, pyr.lin4Up);
  destroyRenderTarget(gl, pyr.l4);
}

function buildPyramid(
  gl: WebGL2RenderingContext,
  pyrW: number,
  pyrH: number,
  allowHalfFloat: boolean
): PyramidFboSet | null {
  const w1 = Math.max(1, pyrW >> 1);
  const h1 = Math.max(1, pyrH >> 1);
  const w2 = Math.max(1, pyrW >> 2);
  const h2 = Math.max(1, pyrH >> 2);
  const w3 = Math.max(1, pyrW >> 3);
  const h3 = Math.max(1, pyrH >> 3);
  const w4 = Math.max(1, pyrW >> 4);
  const h4 = Math.max(1, pyrH >> 4);
  const w5 = Math.max(1, pyrW >> 5);
  const h5 = Math.max(1, pyrH >> 5);

  // Try half-float for linearRGB branch first; seamlessly fall back to RGBA8 if unsupported
  let useHalfFloat = allowHalfFloat;
  let lin2 = createRenderTarget(gl, w2, h2, useHalfFloat);
  if (!lin2 && useHalfFloat) {
    useHalfFloat = false;
    lin2 = createRenderTarget(gl, w2, h2, false);
  }
  if (!lin2) return null;

  const l0 = createRenderTarget(gl, pyrW, pyrH, false);
  const l1a = createRenderTarget(gl, w1, h1, false);
  const l1 = createRenderTarget(gl, w1, h1, false);
  const l2a = createRenderTarget(gl, w2, h2, false);
  const l2 = createRenderTarget(gl, w2, h2, false);
  const l3a = createRenderTarget(gl, w3, h3, false);
  const l3 = createRenderTarget(gl, w3, h3, false);
  const lin3 = createRenderTarget(gl, w3, h3, useHalfFloat);
  const lin4 = createRenderTarget(gl, w4, h4, useHalfFloat);
  const lin5 = createRenderTarget(gl, w5, h5, useHalfFloat);
  const lin4Up = createRenderTarget(gl, w4, h4, useHalfFloat);
  const l4 = createRenderTarget(gl, w3, h3, false);

  if (!l0 || !l1a || !l1 || !l2a || !l2 || !l3a || !l3 || !lin3 || !lin4 || !lin5 || !lin4Up || !l4) {
    for (const rt of [l0, l1a, l1, l2a, l2, l3a, l3, lin2, lin3, lin4, lin5, lin4Up, l4]) {
      if (rt) destroyRenderTarget(gl, rt);
    }
    return null;
  }

  return {
    pyrW,
    pyrH,
    useHalfFloat,
    l0,
    l1a,
    l1,
    l2a,
    l2,
    l3a,
    l3,
    lin2,
    lin3,
    lin4,
    lin5,
    lin4Up,
    l4,
  };
}

export interface GpuGlassCompositorOptions {
  params?: Partial<SoftGlassParams>;
  pointLight?: Partial<SoftGlassPointLightConfig>;
  onAvailabilityChange?: (active: boolean) => void;
}

export interface GpuScrollGroupUpdateOptions {
  /**
   * When `true` and every affected surface in `groupId` is an in-flow blitted `<canvas>` (zero
   * viewport-fixed surfaces affected), coalesce into the same-frame `rAF` via `scheduleRender()`
   * instead of blocking the `scroll` event synchronously on the main thread.
   */
  deferBlitOnly?: boolean;
}

const MAX_BLIT_CANVAS_DIM = 4096;
const BLIT_OVERSCAN_PX = 240;

/**
 * Single-context WebGL2 Tier-1 Unified Soft Glass & 3D Point-Light Compositor.
 */
export class GpuGlassCompositor {
  private readonly doc: Document;
  private readonly onAvailabilityChange?: (active: boolean) => void;

  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private canHalfFloat = false;
  private quadVao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;
  private sourceTex: WebGLTexture | null = null;
  private lutTex: WebGLTexture | null = null;
  private pyramid: PyramidFboSet | null = null;

  private stageProg: WebGLProgram | null = null;
  private stageUniforms: StageNormalizeUniforms | null = null;
  private rawStageProg: WebGLProgram | null = null;
  private rawStageUniforms: RawStageUniforms | null = null;
  private downProg: WebGLProgram | null = null;
  private downUniforms: KawaseUniforms | null = null;
  private upProg: WebGLProgram | null = null;
  private upUniforms: KawaseUniforms | null = null;
  private glassProg: WebGLProgram | null = null;
  private glassUniforms: GlassUniforms | null = null;

  private params: SoftGlassParams;
  private plConfig: SoftGlassPointLightConfig;
  private lutDirty = true;
  private stageDirty = true;
  private glassDirty = true;
  private contextLost = false;
  private disposed = false;
  private suspended = false;
  private gpuAvailable = false;

  private readonly surfaces = new Map<string, GpuGlassSurfaceDescriptor>();
  private readonly scrollGroups = new Map<
    string,
    { offsetY: number; edgeFadeTopPx?: number; edgeFadeBottomPx?: number }
  >();
  private readonly blitCtxCache = new WeakMap<
    HTMLCanvasElement,
    CanvasRenderingContext2D | null
  >();
  private readonly rawBlitSigCache = new WeakMap<HTMLCanvasElement, string>();
  private readonly visibleBlitIds = new Set<string>();
  private browserHoles: PointLightOccluderRect[] = [];
  private browserHoleClipPath = '';
  private zoneBRgb: [number, number, number] = [0.071, 0.078, 0.102];
  private stageRenderGen = 0;
  private lastStageUploaded = false;
  private lastCoverScaleX = 1;
  private lastCoverScaleY = 1;
  private lastCoverOffsetX = 0;
  private lastCoverOffsetY = 0;
  private lastStageOpacity = 1;

  // Cursor state (damped at identical damping=18 physics as GlassPointLightEngine)
  private targetCursorX = -9999;
  private targetCursorY = -9999;
  private curCursorX = -9999;
  private curCursorY = -9999;
  private targetInside = false;
  private curIntensityScale = 0;
  private lastTickTs = 0;
  private rafId: number | null = null;

  // Diagnostics counters
  private pyramidBuilds = 0;
  private frameRenders = 0;
  private lastRenderedSurfaces = 0;
  private lastStageKind = 'none';
  private lastStageSourceReady = false;
  private lastCanvasW = 0;
  private lastCanvasH = 0;
  private lastViewportW = 0;
  private lastViewportH = 0;

  private readonly ac = new AbortController();

  constructor(doc: Document, options: GpuGlassCompositorOptions = {}) {
    this.doc = doc;
    this.onAvailabilityChange = options.onAvailabilityChange;
    this.params = mergeSoftGlassParams(SOFT_GLASS_PRESETS['soft-glass-default'], options.params);
    this.plConfig = mergePointLightConfig(POINT_LIGHT_PRESETS['prism-sectoral'], options.pointLight);

    this.initGpu();
    this.bindListeners();
  }

  public isActive(): boolean {
    return !this.disposed && this.gpuAvailable && !this.contextLost && this.gl !== null;
  }

  public getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  public updateParams(patch: Partial<SoftGlassParams>): void {
    if (this.disposed) return;
    this.params = mergeSoftGlassParams(this.params, patch);
    this.glassDirty = true;
    this.scheduleRender();
  }

  public updatePointLight(patch: Partial<SoftGlassPointLightConfig>): void {
    if (this.disposed) return;
    const prevColorKey = `${this.plConfig.colorMode}|${this.plConfig.solidColor}|${JSON.stringify(this.plConfig.sectorStops)}`;
    this.plConfig = mergePointLightConfig(this.plConfig, patch);
    const nextColorKey = `${this.plConfig.colorMode}|${this.plConfig.solidColor}|${JSON.stringify(this.plConfig.sectorStops)}`;
    if (nextColorKey !== prevColorKey) {
      this.lutDirty = true;
    }
    this.glassDirty = true;
    this.scheduleRender();
  }

  public setCursor(x: number, y: number, insideViewport: boolean, immediate = false): void {
    if (this.disposed) return;
    const wasInside = this.targetInside;
    this.targetInside = Boolean(insideViewport && Number.isFinite(x) && Number.isFinite(y));
    if (this.targetInside) {
      this.targetCursorX = x;
      this.targetCursorY = y;
      if (immediate || !wasInside || this.curCursorX < -5000) {
        this.curCursorX = x;
        this.curCursorY = y;
      }
      if (immediate) {
        this.curIntensityScale = 1;
      }
    } else if (immediate) {
      this.curIntensityScale = 0;
    }
    if (this.surfaces.size > 0 && this.plConfig.enabled && this.plConfig.intensity > 0.0005) {
      this.glassDirty = true;
      this.scheduleRender();
    }
  }

  public setSuspended(suspended: boolean): void {
    if (this.disposed) return;
    const next = Boolean(suspended);
    if (this.suspended === next) return;
    this.suspended = next;
    if (this.suspended) {
      this.cancelRaf();
      this.curIntensityScale = 0;
    } else {
      this.glassDirty = true;
      this.scheduleRender();
    }
  }

  public setStageBackdropColor(cssColor: string): void {
    if (this.disposed) return;
    const next = parseCssColorToRgb01(cssColor, this.zoneBRgb);
    if (
      Math.abs(next[0] - this.zoneBRgb[0]) > 0.001 ||
      Math.abs(next[1] - this.zoneBRgb[1]) > 0.001 ||
      Math.abs(next[2] - this.zoneBRgb[2]) > 0.001
    ) {
      this.zoneBRgb = next;
      this.stageDirty = true;
      this.glassDirty = true;
      this.scheduleRender();
    }
  }

  public setBrowserHoleRects(
    rects: readonly PointLightOccluderRect[],
    clipPathCss = ''
  ): void {
    if (this.disposed) return;
    const next: PointLightOccluderRect[] = [];
    for (let i = 0; i < rects.length && next.length < MAX_BROWSER_HOLES; i += 1) {
      const r = rects[i];
      if (
        Number.isFinite(r.left) &&
        Number.isFinite(r.top) &&
        Number.isFinite(r.width) &&
        Number.isFinite(r.height) &&
        r.width > 0 &&
        r.height > 0
      ) {
        next.push({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
    }
    this.browserHoles = next;
    this.browserHoleClipPath = clipPathCss;
    if (this.canvas) {
      if (clipPathCss) {
        if (this.canvas.style.clipPath !== clipPathCss) {
          this.canvas.style.clipPath = clipPathCss;
        }
      } else if (this.canvas.style.clipPath) {
        this.canvas.style.clipPath = '';
      }
    }
    this.glassDirty = true;
    this.scheduleRender();
  }

  public upsertSurface(descriptor: GpuGlassSurfaceDescriptor): void {
    if (this.disposed || !descriptor || !descriptor.id) return;
    if (
      !Number.isFinite(descriptor.left) ||
      !Number.isFinite(descriptor.top) ||
      !Number.isFinite(descriptor.width) ||
      !Number.isFinite(descriptor.height) ||
      descriptor.width < 1 ||
      descriptor.height < 1
    ) {
      this.removeSurface(descriptor.id);
      return;
    }
    const nextDesc: GpuGlassSurfaceDescriptor = {
      ...descriptor,
      clipRect: descriptor.clipRect ? { ...descriptor.clipRect } : null,
      excludeRects: descriptor.excludeRects
        ? descriptor.excludeRects.map((e) => ({ ...e }))
        : undefined,
    };
    const prev = this.surfaces.get(descriptor.id);
    if (prev && sameGpuSurfaceDescriptor(prev, nextDesc)) {
      return;
    }
    this.surfaces.set(descriptor.id, nextDesc);
    this.ensureCanvasMounted();
    this.glassDirty = true;
    this.scheduleRender();
  }

  public removeSurface(id: string): void {
    if (this.disposed) return;
    if (this.surfaces.delete(id)) {
      this.visibleBlitIds.delete(id);
      this.glassDirty = true;
      this.scheduleRender();
    }
  }

  /**
   * Atomically replaces all surfaces belonging to `owner` (e.g. a Swarm OOPIF iframe)
   * with `nextSurfaces`, clamping every surface to `boundsRect` when provided.
   */
  public replaceOwnerSurfaces(
    owner: string,
    nextSurfaces: readonly GpuGlassSurfaceDescriptor[],
    boundsRect?: GpuGlassClipRect,
    immediate = false
  ): void {
    if (this.disposed) return;
    let changed = false;
    const keepIds = new Set<string>();

    for (let i = 0; i < nextSurfaces.length; i += 1) {
      const raw = nextSurfaces[i];
      let validated: GpuGlassSurfaceDescriptor | null;
      if (boundsRect) {
        validated = clampGpuGlassSurfaceToBounds(raw, boundsRect);
      } else if (
        raw &&
        typeof raw.id === 'string' &&
        raw.id.length > 0 &&
        Number.isFinite(raw.left) &&
        Number.isFinite(raw.top) &&
        Number.isFinite(raw.width) &&
        Number.isFinite(raw.height) &&
        raw.width >= 1 &&
        raw.height >= 1
      ) {
        const op =
          typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
            ? clamp(raw.opacity, 0, 1)
            : 1;
        validated = op > 0.002 ? { ...raw, opacity: op } : null;
      } else {
        validated = null;
      }
      if (!validated) continue;
      // Prevent cross-owner ID hijacking: never allow one owner to overwrite another owner's surface.
      const occupant = this.surfaces.get(validated.id);
      if (occupant && occupant.owner !== undefined && occupant.owner !== owner) {
        continue;
      }
      const stamped: GpuGlassSurfaceDescriptor = {
        ...validated,
        owner,
        blitCanvas: boundsRect ? undefined : validated.blitCanvas ?? null,
        rawStagePassthrough: boundsRect ? undefined : validated.rawStagePassthrough,
        clipRect: validated.clipRect ? { ...validated.clipRect } : null,
        excludeRects: validated.excludeRects
          ? validated.excludeRects.map((e) => ({ ...e }))
          : undefined,
      };
      keepIds.add(stamped.id);
      if (!occupant || !sameGpuSurfaceDescriptor(occupant, stamped)) {
        this.surfaces.set(stamped.id, stamped);
        changed = true;
      }
    }

    for (const [id, existing] of Array.from(this.surfaces.entries())) {
      if (existing.owner === owner && !keepIds.has(id)) {
        this.surfaces.delete(id);
        this.visibleBlitIds.delete(id);
        changed = true;
      }
    }

    if (changed) {
      if (this.surfaces.size > 0) {
        this.ensureCanvasMounted();
      }
      this.glassDirty = true;
      if (immediate && this.isActive() && !this.suspended && this.surfaces.size > 0) {
        this.renderFrame(this.nowMs(), false);
      } else {
        this.scheduleRender();
      }
    } else if (immediate && this.isActive() && !this.suspended && this.surfaces.size > 0) {
      this.glassDirty = true;
      this.renderFrame(this.nowMs(), false);
    }
  }

  public clearOwnerSurfaces(owner: string): void {
    this.replaceOwnerSurfaces(owner, []);
  }

  private getBlitContext(target: HTMLCanvasElement): CanvasRenderingContext2D | null {
    if (this.blitCtxCache.has(target)) {
      return this.blitCtxCache.get(target) ?? null;
    }
    let ctx2d: CanvasRenderingContext2D | null = null;
    try {
      ctx2d = target.getContext('2d');
    } catch {
      ctx2d = null;
    }
    this.blitCtxCache.set(target, ctx2d);
    return ctx2d;
  }

  private isFixedSurfaceVisibleAt(
    s: GpuGlassSurfaceDescriptor,
    drawTop: number,
    vpW: number,
    vpH: number
  ): boolean {
    if (
      s.left + s.width + QUAD_PAD_PX <= 0 ||
      s.left - QUAD_PAD_PX >= vpW ||
      drawTop + s.height + QUAD_PAD_PX <= 0 ||
      drawTop - QUAD_PAD_PX >= vpH
    ) {
      return false;
    }
    if (s.clipRect) {
      if (
        s.left + s.width + QUAD_PAD_PX <= s.clipRect.left ||
        s.left - QUAD_PAD_PX >= s.clipRect.right ||
        drawTop + s.height + QUAD_PAD_PX <= s.clipRect.top ||
        drawTop - QUAD_PAD_PX >= s.clipRect.bottom
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * O(1) scroll-container offset & boundary fade update for GPU Glass surfaces tagging
   * `scrollGroupId` (e.g. Primary `autoscroll-viewport` in-flow conversation cards).
   * Zero DOM reads, zero surface Map rebuilds, skips WebGL2 completely when every surface in
   * `groupId` lies outside the `±240px` blit overscan / viewport bounds, and optionally coalesces
   * blitted-only updates into same-frame `rAF` (`options.deferBlitOnly`).
   */
  public setScrollGroupState(
    groupId: string,
    offsetY: number,
    edgeFadeTopPx?: number,
    edgeFadeBottomPx?: number,
    options?: GpuScrollGroupUpdateOptions
  ): void {
    if (this.disposed || typeof groupId !== 'string' || groupId.length === 0) return;
    if (!Number.isFinite(offsetY)) return;
    const cleanTop =
      typeof edgeFadeTopPx === 'number' && Number.isFinite(edgeFadeTopPx)
        ? Math.max(0, Math.min(256, edgeFadeTopPx))
        : undefined;
    const cleanBottom =
      typeof edgeFadeBottomPx === 'number' && Number.isFinite(edgeFadeBottomPx)
        ? Math.max(0, Math.min(256, edgeFadeBottomPx))
        : undefined;
    const prev = this.scrollGroups.get(groupId);
    if (
      prev &&
      Math.abs(prev.offsetY - offsetY) < 0.05 &&
      prev.edgeFadeTopPx === cleanTop &&
      prev.edgeFadeBottomPx === cleanBottom
    ) {
      return;
    }
    this.scrollGroups.set(groupId, {
      offsetY,
      edgeFadeTopPx: cleanTop,
      edgeFadeBottomPx: cleanBottom,
    });

    const win = this.doc.defaultView;
    const vpW = Math.max(1, win?.innerWidth || this.doc.documentElement?.clientWidth || 1);
    const vpH = Math.max(1, win?.innerHeight || this.doc.documentElement?.clientHeight || 1);
    const dpr = clamp(win?.devicePixelRatio || 1, 1, MAX_COMPOSITOR_DPR);
    const physW = Math.max(1, Math.round(vpW * dpr));
    const physH = Math.max(1, Math.round(vpH * dpr));
    const scaleX = physW / Math.max(1, vpW);
    const scaleY = physH / Math.max(1, vpH);
    const prevOffsetY = prev ? prev.offsetY : 0;
    const active = this.isActive();

    let hasVisibleBlitted = false;
    let hasVisibleFixed = false;
    let newlyHiddenBlits = 0;

    for (const s of this.surfaces.values()) {
      if (s.scrollGroupId !== groupId) continue;
      const opacity = s.opacity ?? 1;
      const isRawStage = Boolean(s.rawStagePassthrough);
      const padPx = isRawStage ? 0 : QUAD_PAD_PX;
      if (opacity <= 0.002 || s.width < 1 || s.height < 1) {
        if (active && s.blitCanvas) {
          this.rawBlitSigCache.delete(s.blitCanvas);
          if (!isRawStage && s.blitCanvas.style.display !== 'none') {
            s.blitCanvas.style.display = 'none';
          }
        }
        if (this.visibleBlitIds.delete(s.id)) {
          newlyHiddenBlits += 1;
        }
        continue;
      }

      const target = s.blitCanvas;
      let isBlitted = false;
      if (target && target.isConnected) {
        const boxW = s.width + padPx * 2;
        const boxH = s.height + padPx * 2;
        const dstW = Math.max(1, Math.round(boxW * scaleX));
        const dstH = Math.max(1, Math.round(boxH * scaleY));
        if (
          dstW <= MAX_BLIT_CANVAS_DIM &&
          dstH <= MAX_BLIT_CANVAS_DIM &&
          this.getBlitContext(target) !== null
        ) {
          isBlitted = true;
        }
      }

      const drawTop = s.top - offsetY;
      if (isBlitted) {
        const visLeft = s.clipRect ? Math.max(0, s.clipRect.left) : 0;
        const visTop = s.clipRect ? Math.max(0, s.clipRect.top) : 0;
        const visRight = s.clipRect ? Math.min(vpW, s.clipRect.right) : vpW;
        const visBottom = s.clipRect ? Math.min(vpH, s.clipRect.bottom) : vpH;
        const outsideOverscan =
          s.left + s.width + padPx <= visLeft - BLIT_OVERSCAN_PX ||
          s.left - padPx >= visRight + BLIT_OVERSCAN_PX ||
          drawTop + s.height + padPx <= visTop - BLIT_OVERSCAN_PX ||
          drawTop - padPx >= visBottom + BLIT_OVERSCAN_PX;
        if (outsideOverscan) {
          if (active && !isRawStage && target!.style.display !== 'none') {
            target!.style.display = 'none';
          }
          if (this.visibleBlitIds.delete(s.id)) {
            newlyHiddenBlits += 1;
          }
        } else {
          hasVisibleBlitted = true;
        }
      } else {
        const prevDrawTop = s.top - prevOffsetY;
        if (
          this.isFixedSurfaceVisibleAt(s, drawTop, vpW, vpH) ||
          this.isFixedSurfaceVisibleAt(s, prevDrawTop, vpW, vpH)
        ) {
          hasVisibleFixed = true;
        }
      }
    }

    if (newlyHiddenBlits > 0) {
      this.lastRenderedSurfaces = Math.max(0, this.lastRenderedSurfaces - newlyHiddenBlits);
    }

    if (!hasVisibleBlitted && !hasVisibleFixed) {
      return;
    }

    this.glassDirty = true;
    const deferToRaf = Boolean(options?.deferBlitOnly && !hasVisibleFixed);
    if (!deferToRaf && active && !this.suspended && this.surfaces.size > 0) {
      this.renderFrame(this.nowMs(), false);
    } else {
      this.scheduleRender();
    }
  }

  public clearScrollGroup(groupId: string): void {
    if (this.disposed) return;
    if (this.scrollGroups.delete(groupId)) {
      this.glassDirty = true;
      this.scheduleRender();
    }
  }

  public notifyStageDirty(): void {
    if (this.disposed) return;
    this.stageDirty = true;
    this.glassDirty = true;
    this.scheduleRender();
  }

  public renderNow(): void {
    if (this.disposed || !this.isActive()) return;
    this.renderFrame(this.nowMs(), true);
  }

  public getStats(): GpuGlassStats {
    return {
      active: this.isActive(),
      contextLost: this.contextLost,
      surfaceCount: this.surfaces.size,
      renderedSurfaces: this.lastRenderedSurfaces,
      pyramidBuilds: this.pyramidBuilds,
      frameRenders: this.frameRenders,
      running: this.rafId !== null,
      stageKind: this.lastStageKind,
      stageSourceReady: this.lastStageSourceReady,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelRaf();
    this.ac.abort();
    this.surfaces.clear();
    this.scrollGroups.clear();
    this.visibleBlitIds.clear();
    this.browserHoles = [];
    this.releaseGpuResources();
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas.remove();
      this.canvas = null;
    }
    this.gl = null;
    this.gpuAvailable = false;
  }

  // --------------------------------------------------------------------------
  // Initialization & Event Binding
  // --------------------------------------------------------------------------

  private nowMs(): number {
    const win = this.doc.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  }

  private ensureCanvasMounted(): void {
    if (!this.isActive() || !this.canvas || !this.doc.body) return;
    const stage = this.doc.getElementById(STAGE_ELEMENT_ID);
    if (stage && stage.parentNode === this.doc.body) {
      if (this.canvas.previousSibling !== stage) {
        stage.after(this.canvas);
      }
    } else if (this.canvas.parentNode !== this.doc.body) {
      this.doc.body.prepend(this.canvas);
    }
  }

  private initGpu(): void {
    if (this.disposed) return;
    const canvas = this.canvas ?? this.doc.createElement('canvas');
    canvas.id = GPU_GLASS_CANVAS_ID;
    canvas.setAttribute('data-apogee-owned', '1');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText =
      'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1;mix-blend-mode:normal;';
    if (this.browserHoleClipPath) {
      canvas.style.clipPath = this.browserHoleClipPath;
    }
    this.canvas = canvas;

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
    } catch {
      gl = null;
    }

    if (
      !gl ||
      typeof gl.createProgram !== 'function' ||
      typeof gl.createFramebuffer !== 'function' ||
      typeof gl.createVertexArray !== 'function' ||
      typeof gl.texImage2D !== 'function'
    ) {
      if (gl && typeof gl.getExtension === 'function') {
        try {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
          // Ignore extension errors.
        }
      }
      this.gl = null;
      this.canvas = null;
      this.gpuAvailable = false;
      return;
    }

    this.gl = gl;
    this.canHalfFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));

    const stageProg = createProgram(gl, FULLSCREEN_VERT_SRC, STAGE_NORMALIZE_FRAG_SRC);
    const downProg = createProgram(gl, FULLSCREEN_VERT_SRC, KAWASE_DOWN_FRAG_SRC);
    const upProg = createProgram(gl, FULLSCREEN_VERT_SRC, KAWASE_UP_FRAG_SRC);
    const glassProg = createProgram(gl, GLASS_VERT_SRC, GLASS_FRAG_SRC);
    const rawStageProg = createProgram(gl, GLASS_VERT_SRC, RAW_STAGE_FRAG_SRC);

    const abortGpuProbe = (ctx: WebGL2RenderingContext) => {
      if (typeof ctx.getExtension === 'function') {
        try {
          ctx.getExtension('WEBGL_lose_context')?.loseContext();
        } catch {
          // Ignore extension errors.
        }
      }
      this.gl = null;
      if (this.canvas && !this.canvas.isConnected) {
        this.canvas = null;
      }
      this.gpuAvailable = false;
    };

    if (!stageProg || !rawStageProg || !downProg || !upProg || !glassProg) {
      if (stageProg) gl.deleteProgram(stageProg);
      if (rawStageProg) gl.deleteProgram(rawStageProg);
      if (downProg) gl.deleteProgram(downProg);
      if (upProg) gl.deleteProgram(upProg);
      if (glassProg) gl.deleteProgram(glassProg);
      abortGpuProbe(gl);
      return;
    }

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const sourceTex = gl.createTexture();
    const lutTex = gl.createTexture();
    if (!vao || !vbo || !sourceTex || !lutTex) {
      gl.deleteProgram(stageProg);
      gl.deleteProgram(rawStageProg);
      gl.deleteProgram(downProg);
      gl.deleteProgram(upProg);
      gl.deleteProgram(glassProg);
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (sourceTex) gl.deleteTexture(sourceTex);
      if (lutTex) gl.deleteTexture(lutTex);
      abortGpuProbe(gl);
      return;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.stageProg = stageProg;
    this.rawStageProg = rawStageProg;
    this.downProg = downProg;
    this.upProg = upProg;
    this.glassProg = glassProg;
    this.quadVao = vao;
    this.quadVbo = vbo;
    this.sourceTex = sourceTex;
    this.lutTex = lutTex;

    this.stageUniforms = {
      uSourceTex: gl.getUniformLocation(stageProg, 'uSourceTex'),
      uHasSource: gl.getUniformLocation(stageProg, 'uHasSource'),
      uCoverScale: gl.getUniformLocation(stageProg, 'uCoverScale'),
      uCoverOffset: gl.getUniformLocation(stageProg, 'uCoverOffset'),
      uStageOpacity: gl.getUniformLocation(stageProg, 'uStageOpacity'),
      uZoneBColor: gl.getUniformLocation(stageProg, 'uZoneBColor'),
    };
    this.rawStageUniforms = {
      uSourceTex: gl.getUniformLocation(rawStageProg, 'uSourceTex'),
      uHasSource: gl.getUniformLocation(rawStageProg, 'uHasSource'),
      uCoverScale: gl.getUniformLocation(rawStageProg, 'uCoverScale'),
      uCoverOffset: gl.getUniformLocation(rawStageProg, 'uCoverOffset'),
      uStageOpacity: gl.getUniformLocation(rawStageProg, 'uStageOpacity'),
      uZoneBColor: gl.getUniformLocation(rawStageProg, 'uZoneBColor'),
      uQuadRect: gl.getUniformLocation(rawStageProg, 'uQuadRect'),
      uViewportSize: gl.getUniformLocation(rawStageProg, 'uViewportSize'),
      uQuadPad: gl.getUniformLocation(rawStageProg, 'uQuadPad'),
      uDrawOffset: gl.getUniformLocation(rawStageProg, 'uDrawOffset'),
      uSurfaceOpacity: gl.getUniformLocation(rawStageProg, 'uSurfaceOpacity'),
      uBrowserHoleCount: gl.getUniformLocation(rawStageProg, 'uBrowserHoleCount'),
      uBrowserHoles: gl.getUniformLocation(rawStageProg, 'uBrowserHoles[0]'),
    };
    this.downUniforms = {
      uTex: gl.getUniformLocation(downProg, 'uTex'),
      uHalfPixel: gl.getUniformLocation(downProg, 'uHalfPixel'),
      uOffset: gl.getUniformLocation(downProg, 'uOffset'),
      uConvertMode: gl.getUniformLocation(downProg, 'uConvertMode'),
    };
    this.upUniforms = {
      uTex: gl.getUniformLocation(upProg, 'uTex'),
      uHalfPixel: gl.getUniformLocation(upProg, 'uHalfPixel'),
      uOffset: gl.getUniformLocation(upProg, 'uOffset'),
      uConvertMode: gl.getUniformLocation(upProg, 'uConvertMode'),
    };
    this.glassUniforms = {
      uTexRimLocal: gl.getUniformLocation(glassProg, 'uTexRimLocal'),
      uTexInterior: gl.getUniformLocation(glassProg, 'uTexInterior'),
      uTexRimLens: gl.getUniformLocation(glassProg, 'uTexRimLens'),
      uTexWide: gl.getUniformLocation(glassProg, 'uTexWide'),
      uLutTex: gl.getUniformLocation(glassProg, 'uLutTex'),
      uQuadRect: gl.getUniformLocation(glassProg, 'uQuadRect'),
      uViewportSize: gl.getUniformLocation(glassProg, 'uViewportSize'),
      uQuadPad: gl.getUniformLocation(glassProg, 'uQuadPad'),
      uDrawOffset: gl.getUniformLocation(glassProg, 'uDrawOffset'),
      uSurfaceOpacity: gl.getUniformLocation(glassProg, 'uSurfaceOpacity'),
      uClipRect: gl.getUniformLocation(glassProg, 'uClipRect'),
      uEdgeFade: gl.getUniformLocation(glassProg, 'uEdgeFade'),
      uBrowserHoleCount: gl.getUniformLocation(glassProg, 'uBrowserHoleCount'),
      uBrowserHoles: gl.getUniformLocation(glassProg, 'uBrowserHoles[0]'),
      uShapeKind: gl.getUniformLocation(glassProg, 'uShapeKind'),
      uShapeParams0: gl.getUniformLocation(glassProg, 'uShapeParams0'),
      uShapeParams1: gl.getUniformLocation(glassProg, 'uShapeParams1'),
      uShapeFlip: gl.getUniformLocation(glassProg, 'uShapeFlip'),
      uOpenEdges: gl.getUniformLocation(glassProg, 'uOpenEdges'),
      uExcludeCount: gl.getUniformLocation(glassProg, 'uExcludeCount'),
      uExcludeRects: gl.getUniformLocation(glassProg, 'uExcludeRects[0]'),
      uExcludeRadii: gl.getUniformLocation(glassProg, 'uExcludeRadii[0]'),
      uBevelWidth: gl.getUniformLocation(glassProg, 'uBevelWidth'),
      uRefractMaxShift: gl.getUniformLocation(glassProg, 'uRefractMaxShift'),
      uChromaticDispersion: gl.getUniformLocation(glassProg, 'uChromaticDispersion'),
      uPreFrostLift: gl.getUniformLocation(glassProg, 'uPreFrostLift'),
      uFrostGamma: gl.getUniformLocation(glassProg, 'uFrostGamma'),
      uSaturation: gl.getUniformLocation(glassProg, 'uSaturation'),
      uAmbientActive: gl.getUniformLocation(glassProg, 'uAmbientActive'),
      uTransK1: gl.getUniformLocation(glassProg, 'uTransK1'),
      uTransK2: gl.getUniformLocation(glassProg, 'uTransK2'),
      uTransK3: gl.getUniformLocation(glassProg, 'uTransK3'),
      uTransK4: gl.getUniformLocation(glassProg, 'uTransK4'),
      uTransDirectT: gl.getUniformLocation(glassProg, 'uTransDirectT'),
      uBloomStrength: gl.getUniformLocation(glassProg, 'uBloomStrength'),
      uBloomThreshold: gl.getUniformLocation(glassProg, 'uBloomThreshold'),
      uBloomKnee: gl.getUniformLocation(glassProg, 'uBloomKnee'),
      uTintColor: gl.getUniformLocation(glassProg, 'uTintColor'),
      uTintOpacity: gl.getUniformLocation(glassProg, 'uTintOpacity'),
      uBlueNoiseStrength: gl.getUniformLocation(glassProg, 'uBlueNoiseStrength'),
      uRimActive: gl.getUniformLocation(glassProg, 'uRimActive'),
      uRimInwardShift: gl.getUniformLocation(glassProg, 'uRimInwardShift'),
      uRimWeightLoc: gl.getUniformLocation(glassProg, 'uRimWeightLoc'),
      uRimWeightIn: gl.getUniformLocation(glassProg, 'uRimWeightIn'),
      uRimWeightWide: gl.getUniformLocation(glassProg, 'uRimWeightWide'),
      uRimSaturation: gl.getUniformLocation(glassProg, 'uRimSaturation'),
      uRimBrightness: gl.getUniformLocation(glassProg, 'uRimBrightness'),
      uRimLift: gl.getUniformLocation(glassProg, 'uRimLift'),
      uRimIntensity: gl.getUniformLocation(glassProg, 'uRimIntensity'),
      uRimWidth: gl.getUniformLocation(glassProg, 'uRimWidth'),
      uRimInnerHaloWidth: gl.getUniformLocation(glassProg, 'uRimInnerHaloWidth'),
      uRimDirVec: gl.getUniformLocation(glassProg, 'uRimDirVec'),
      uRimDirBias: gl.getUniformLocation(glassProg, 'uRimDirBias'),
      uRimSpecularBoost: gl.getUniformLocation(glassProg, 'uRimSpecularBoost'),
      uPointLightEnabled: gl.getUniformLocation(glassProg, 'uPointLightEnabled'),
      uLightPos: gl.getUniformLocation(glassProg, 'uLightPos'),
      uLightZ: gl.getUniformLocation(glassProg, 'uLightZ'),
      uLightRadius: gl.getUniformLocation(glassProg, 'uLightRadius'),
      uIntensity: gl.getUniformLocation(glassProg, 'uIntensity'),
      uBevelSpecular: gl.getUniformLocation(glassProg, 'uBevelSpecular'),
      uRoughness: gl.getUniformLocation(glassProg, 'uRoughness'),
      uFrostedScatter: gl.getUniformLocation(glassProg, 'uFrostedScatter'),
      uPlRimWidth: gl.getUniformLocation(glassProg, 'uPlRimWidth'),
      uCollimation: gl.getUniformLocation(glassProg, 'uCollimation'),
      uLightInside: gl.getUniformLocation(glassProg, 'uLightInside'),
      uOrthogonalDim: gl.getUniformLocation(glassProg, 'uOrthogonalDim'),
      uVolumetricDodge: gl.getUniformLocation(glassProg, 'uVolumetricDodge'),
      uSectorRotRad: gl.getUniformLocation(glassProg, 'uSectorRotRad'),
      uEdgeAccentColor: gl.getUniformLocation(glassProg, 'uEdgeAccentColor'),
      uEdgeAccentParams: gl.getUniformLocation(glassProg, 'uEdgeAccentParams'),
    };

    this.lutDirty = true;
    this.stageDirty = true;
    this.glassDirty = true;
    this.gpuAvailable = true;
  }

  private releaseGpuResources(): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.pyramid) {
      destroyPyramid(gl, this.pyramid);
      this.pyramid = null;
    }
    if (this.sourceTex) {
      gl.deleteTexture(this.sourceTex);
      this.sourceTex = null;
    }
    if (this.lutTex) {
      gl.deleteTexture(this.lutTex);
      this.lutTex = null;
    }
    if (this.quadVbo) {
      gl.deleteBuffer(this.quadVbo);
      this.quadVbo = null;
    }
    if (this.quadVao) {
      gl.deleteVertexArray(this.quadVao);
      this.quadVao = null;
    }
    if (this.stageProg) {
      gl.deleteProgram(this.stageProg);
      this.stageProg = null;
    }
    if (this.rawStageProg) {
      gl.deleteProgram(this.rawStageProg);
      this.rawStageProg = null;
    }
    if (this.downProg) {
      gl.deleteProgram(this.downProg);
      this.downProg = null;
    }
    if (this.upProg) {
      gl.deleteProgram(this.upProg);
      this.upProg = null;
    }
    if (this.glassProg) {
      gl.deleteProgram(this.glassProg);
      this.glassProg = null;
    }
    this.stageUniforms = null;
    this.rawStageUniforms = null;
    this.downUniforms = null;
    this.upUniforms = null;
    this.glassUniforms = null;
  }

  private bindListeners(): void {
    const win = this.doc.defaultView ?? globalThis;
    const signal = this.ac.signal;

    // Listen for zero-copy Plane-0 frame broadcasts bubbling from `#apogee-bg-stage`
    this.doc.addEventListener(
      STAGE_FRAME_EVENT,
      () => {
        if (this.disposed) return;
        this.stageDirty = true;
        this.glassDirty = true;
        // Synchronous same-frame render when Aurora Ripple paints so Tier-1 Glass locks
        // 1:1 with Plane 0 on the exact same VSync with zero 1-frame phase lag!
        if (this.isActive() && this.surfaces.size > 0) {
          this.renderFrame(this.nowMs(), false);
        } else {
          this.scheduleRender();
        }
      },
      { passive: true, signal }
    );

    if (typeof win.addEventListener === 'function') {
      win.addEventListener(
        'resize',
        () => {
          if (this.disposed) return;
          this.stageDirty = true;
          this.glassDirty = true;
          this.scheduleRender();
        },
        { passive: true, signal }
      );
    }

    if (this.canvas) {
      this.canvas.addEventListener(
        'webglcontextlost',
        (ev) => {
          ev.preventDefault();
          if (this.disposed) return;
          this.contextLost = true;
          this.cancelRaf();
          this.onAvailabilityChange?.(false);
        },
        { signal }
      );
      this.canvas.addEventListener(
        'webglcontextrestored',
        () => {
          if (this.disposed) return;
          this.contextLost = false;
          this.releaseGpuResources();
          this.initGpu();
          this.onAvailabilityChange?.(this.isActive());
          if (this.isActive()) {
            this.stageDirty = true;
            this.glassDirty = true;
            this.scheduleRender();
          }
        },
        { signal }
      );
    }
  }

  // --------------------------------------------------------------------------
  // Scheduling & Damping Loop (strict 0 FPS idle sleep)
  // --------------------------------------------------------------------------

  private cancelRaf(): void {
    if (this.rafId !== null) {
      const win = this.doc.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, this.rafId);
      }
      this.rafId = null;
    }
  }

  private scheduleRender(): void {
    if (this.disposed || !this.isActive() || this.rafId !== null) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      return;
    }
    this.rafId = raf.call(win, (ts: number) => {
      this.rafId = null;
      this.renderFrame(ts, false);
    });
  }

  private advanceCursorDamping(nowMs: number): boolean {
    if (this.suspended || !this.plConfig.enabled || this.plConfig.intensity <= 0.0005) {
      const changed = this.curIntensityScale > 0.0005;
      this.curIntensityScale = 0;
      this.lastTickTs = nowMs;
      return changed;
    }
    const dt =
      this.lastTickTs > 0 ? clamp((nowMs - this.lastTickTs) / 1000, 0.001, 0.05) : 1 / 60;
    this.lastTickTs = nowMs;

    const damping = clamp(this.plConfig.damping, 1, 60);
    const alpha = 1 - Math.exp(-damping * dt);
    const targetScale = this.targetInside ? 1 : 0;

    let moving = false;
    if (this.targetInside) {
      const dx = this.targetCursorX - this.curCursorX;
      const dy = this.targetCursorY - this.curCursorY;
      if (Math.hypot(dx, dy) > 0.35) {
        this.curCursorX += dx * alpha;
        this.curCursorY += dy * alpha;
        moving = true;
      } else {
        this.curCursorX = this.targetCursorX;
        this.curCursorY = this.targetCursorY;
      }
    }

    const dScale = targetScale - this.curIntensityScale;
    if (Math.abs(dScale) > 0.003) {
      this.curIntensityScale += dScale * Math.min(1, alpha * 1.15);
      moving = true;
    } else {
      this.curIntensityScale = targetScale;
    }

    return moving;
  }

  // --------------------------------------------------------------------------
  // Stage Capture & Dual-Kawase Pyramid
  // --------------------------------------------------------------------------

  private findStageSource(): {
    el: HTMLCanvasElement | HTMLImageElement | HTMLVideoElement | null;
    srcW: number;
    srcH: number;
    isMedia: boolean;
    opacity: number;
    pixelated: boolean;
    kind: string;
  } {
    const stage = this.doc.getElementById(STAGE_ELEMENT_ID);
    if (!stage) {
      return {
        el: null,
        srcW: 0,
        srcH: 0,
        isMedia: false,
        opacity: 1,
        pixelated: false,
        kind: 'none',
      };
    }
    const kind = stage.getAttribute('data-apogee-stage-kind') ?? 'unknown';
    const rawOp = stage.getAttribute('data-apogee-stage-opacity') ?? stage.style.opacity;
    const parsedOp = rawOp ? Number.parseFloat(rawOp) : 1;
    const opacity = Number.isFinite(parsedOp) ? clamp(parsedOp, 0, 1) : 1;
    const pixelated = stage.getAttribute('data-apogee-stage-pixelated') === '1';

    const children = stage.children;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const tag = child.tagName;
      if (tag === 'CANVAS') {
        const c = child as HTMLCanvasElement;
        if (c.width > 0 && c.height > 0) {
          return {
            el: c,
            srcW: c.width,
            srcH: c.height,
            isMedia: false,
            opacity,
            pixelated: false,
            kind,
          };
        }
      } else if (tag === 'IMG') {
        const img = child as HTMLImageElement;
        if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
          return {
            el: img,
            srcW: img.naturalWidth,
            srcH: img.naturalHeight,
            isMedia: true,
            opacity,
            pixelated,
            kind,
          };
        }
      } else if (tag === 'VIDEO') {
        const vid = child as HTMLVideoElement;
        if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
          return {
            el: vid,
            srcW: vid.videoWidth,
            srcH: vid.videoHeight,
            isMedia: true,
            opacity,
            pixelated,
            kind,
          };
        }
      }
    }
    return {
      el: null,
      srcW: 0,
      srcH: 0,
      isMedia: false,
      opacity,
      pixelated: false,
      kind,
    };
  }

  private runKawasePass(
    gl: WebGL2RenderingContext,
    prog: WebGLProgram,
    u: KawaseUniforms,
    src: RenderTarget,
    dst: RenderTarget,
    offset: number,
    convertMode: number
  ): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.width, dst.height);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uHalfPixel, 0.5 / Math.max(1, src.width), 0.5 / Math.max(1, src.height));
    gl.uniform1f(u.uOffset, offset);
    gl.uniform1i(u.uConvertMode, convertMode);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private rebuildBlurPyramid(
    gl: WebGL2RenderingContext,
    vpW: number,
    vpH: number
  ): boolean {
    const scale = Math.min(1, MAX_PYRAMID_AXIS / Math.max(vpW, vpH, 1));
    const pyrW = Math.max(16, Math.round(vpW * scale));
    const pyrH = Math.max(16, Math.round(vpH * scale));

    if (!this.pyramid || this.pyramid.pyrW !== pyrW || this.pyramid.pyrH !== pyrH) {
      if (this.pyramid) {
        destroyPyramid(gl, this.pyramid);
      }
      this.pyramid = buildPyramid(gl, pyrW, pyrH, this.canHalfFloat);
      if (!this.pyramid) {
        return false;
      }
    }

    const pyr = this.pyramid;
    const src = this.findStageSource();
    this.lastStageKind = src.kind;
    let uploaded = false;
    if (src.el && this.sourceTex) {
      try {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
        const filterMode = src.pixelated && src.isMedia ? gl.NEAREST : gl.LINEAR;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filterMode);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filterMode);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src.el);
        uploaded = true;
      } catch {
        uploaded = false;
      }
    }
    this.lastStageSourceReady = uploaded;

    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.quadVao);

    // Pass 0: Normalize Stage -> L0 (exact object-fit: cover UV + opacity over --apogee-zone-b)
    const cover =
      uploaded && src.isMedia
        ? computeCoverUvTransform(src.srcW, src.srcH, vpW, vpH)
        : { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
    this.lastStageUploaded = uploaded;
    this.lastCoverScaleX = cover.scaleX;
    this.lastCoverScaleY = cover.scaleY;
    this.lastCoverOffsetX = cover.offsetX;
    this.lastCoverOffsetY = cover.offsetY;
    this.lastStageOpacity = src.opacity;
    this.stageRenderGen += 1;

    if (this.stageProg && this.stageUniforms) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, pyr.l0.fbo);
      gl.viewport(0, 0, pyr.l0.width, pyr.l0.height);
      gl.useProgram(this.stageProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
      gl.uniform1i(this.stageUniforms.uSourceTex, 0);
      gl.uniform1f(this.stageUniforms.uHasSource, uploaded ? 1 : 0);
      gl.uniform2f(this.stageUniforms.uCoverScale, cover.scaleX, cover.scaleY);
      gl.uniform2f(this.stageUniforms.uCoverOffset, cover.offsetX, cover.offsetY);
      gl.uniform1f(this.stageUniforms.uStageOpacity, src.opacity);
      gl.uniform3f(
        this.stageUniforms.uZoneBColor,
        this.zoneBRgb[0],
        this.zoneBRgb[1],
        this.zoneBRgb[2]
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // Pass 1: Shared 5-Level Dual-Kawase Pyramid (ONCE per Stage frame!)
    if (this.downProg && this.downUniforms && this.upProg && this.upUniforms) {
      // L1 (1/2x, s ≈ 6.5 -> b_rim_blur)
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.l0, pyr.l1a, 1.5, 0);
      this.runKawasePass(gl, this.upProg, this.upUniforms, pyr.l1a, pyr.l1, 1.1, 0);

      // L2 (1/4x, s ≈ 15 -> a_blur_int & bevel refraction)
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.l1, pyr.l2a, 1.8, 0);
      this.runKawasePass(gl, this.upProg, this.upUniforms, pyr.l2a, pyr.l2, 1.6, 0);

      // L3 (1/8x, s ≈ 32 -> b_rim_lensed caustic)
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.l2, pyr.l3a, 2.0, 0);
      this.runKawasePass(gl, this.upProg, this.upUniforms, pyr.l3a, pyr.l3, 1.8, 0);

      // L4 (wide linearRGB irradiance s ≈ 140 -> a_wide_lin, converted cleanly back to sRGB)
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.l1, pyr.lin2, 1.5, 1);
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.lin2, pyr.lin3, 2.0, 0);
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.lin3, pyr.lin4, 2.2, 0);
      this.runKawasePass(gl, this.downProg, this.downUniforms, pyr.lin4, pyr.lin5, 2.4, 0);
      this.runKawasePass(gl, this.upProg, this.upUniforms, pyr.lin5, pyr.lin4Up, 2.0, 0);
      this.runKawasePass(gl, this.upProg, this.upUniforms, pyr.lin4Up, pyr.l4, 1.8, 2);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.stageDirty = false;
    this.pyramidBuilds += 1;
    return true;
  }

  private uploadLutIfDirty(gl: WebGL2RenderingContext): void {
    if (!this.lutDirty || !this.lutTex) return;
    const bytes = buildColorLutBytes(
      this.plConfig.colorMode,
      this.plConfig.solidColor,
      this.plConfig.sectorStops
    );
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      LUT_WIDTH,
      LUT_HEIGHT,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      bytes
    );
    this.lutDirty = false;
  }

  // --------------------------------------------------------------------------
  // Main Frame Render (Pass 0/1 when Stage dirty + Pass 2 Fused Glass/Light)
  // --------------------------------------------------------------------------

  private renderFrame(nowMs: number, force: boolean): void {
    if (this.disposed || !this.isActive() || !this.gl || !this.canvas) {
      return;
    }
    const gl = this.gl;
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      this.contextLost = true;
      return;
    }

    const win = this.doc.defaultView;
    const vpW = Math.max(1, win?.innerWidth || this.doc.documentElement?.clientWidth || 1);
    const vpH = Math.max(1, win?.innerHeight || this.doc.documentElement?.clientHeight || 1);
    const dpr = clamp(win?.devicePixelRatio || 1, 1, MAX_COMPOSITOR_DPR);
    const physW = Math.max(1, Math.round(vpW * dpr));
    const physH = Math.max(1, Math.round(vpH * dpr));

    if (physW !== this.lastCanvasW || physH !== this.lastCanvasH) {
      this.canvas.width = physW;
      this.canvas.height = physH;
      this.lastCanvasW = physW;
      this.lastCanvasH = physH;
      this.stageDirty = true;
      this.glassDirty = true;
    }
    if (vpW !== this.lastViewportW || vpH !== this.lastViewportH) {
      this.lastViewportW = vpW;
      this.lastViewportH = vpH;
      this.stageDirty = true;
      this.glassDirty = true;
    }

    const cursorMoving = this.advanceCursorDamping(nowMs);
    if (!force && !this.stageDirty && !this.glassDirty && !cursorMoving) {
      return;
    }

    // Empty surface set: clear canvas once and sleep at 0 FPS
    if (this.surfaces.size === 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, physW, physH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.lastRenderedSurfaces = 0;
      this.visibleBlitIds.clear();
      this.glassDirty = false;
      return;
    }

    this.ensureCanvasMounted();

    if (this.stageDirty || !this.pyramid) {
      if (!this.rebuildBlurPyramid(gl, vpW, vpH)) {
        return;
      }
    }

    this.uploadLutIfDirty(gl);

    const pyr = this.pyramid;
    const u = this.glassUniforms;
    if (!pyr || !this.glassProg || !u) return;

    // Bind default framebuffer and clear to transparent
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, physW, physH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.glassProg);
    gl.bindVertexArray(this.quadVao);

    // Bind shared pyramid & LUT textures
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, pyr.l1.tex);
    gl.uniform1i(u.uTexRimLocal, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, pyr.l2.tex);
    gl.uniform1i(u.uTexInterior, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, pyr.l3.tex);
    gl.uniform1i(u.uTexRimLens, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, pyr.l4.tex);
    gl.uniform1i(u.uTexWide, 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(u.uLutTex, 4);

    // Global viewport & Browser Hole uniforms
    gl.uniform2f(u.uViewportSize, vpW, vpH);
    gl.uniform1f(u.uQuadPad, QUAD_PAD_PX);

    const holeCount = Math.min(MAX_BROWSER_HOLES, this.browserHoles.length);
    const holeBuf = new Float32Array(MAX_BROWSER_HOLES * 4);
    const holeSigParts: string[] = [];
    for (let i = 0; i < holeCount; i += 1) {
      const h = this.browserHoles[i];
      holeBuf[i * 4] = h.left;
      holeBuf[i * 4 + 1] = h.top;
      holeBuf[i * 4 + 2] = h.left + h.width;
      holeBuf[i * 4 + 3] = h.top + h.height;
      holeSigParts.push(
        `${h.left.toFixed(1)},${h.top.toFixed(1)},${h.width.toFixed(1)},${h.height.toFixed(1)}`
      );
    }
    const holeSig = holeSigParts.join(';');
    gl.uniform1i(u.uBrowserHoleCount, holeCount);
    if (holeCount > 0 && u.uBrowserHoles) {
      gl.uniform4fv(u.uBrowserHoles, holeBuf);
    }

    // Shared Soft Glass Branch A/B Optics Uniforms (exact 37-param locked equations)
    const p = this.params;
    const ambientActive = p.ambientScatterMix > 0.005 && p.ambientScatterRadius > 0.5;
    const m = ambientActive ? clamp(p.ambientScatterMix, 0, 0.92) : 0;
    const wDepth = 0.77;
    const mMul = m * wDepth;
    const T = 0.7677 * p.brightness * p.contrast;
    const c0 = p.frostLift * 0.52 * p.brightness + 0.125 * (1 - p.contrast);
    const packScale = 0.68;

    gl.uniform1f(u.uChromaticDispersion, p.chromaticDispersion);
    gl.uniform1f(u.uPreFrostLift, clamp(p.frostLift * 0.44, 0, 0.25));
    gl.uniform1f(u.uFrostGamma, clamp(p.frostGamma, 0.5, 6));
    gl.uniform1f(u.uSaturation, p.saturation);
    gl.uniform1f(u.uAmbientActive, ambientActive ? 1 : 0);
    gl.uniform1f(u.uTransK1, (T * mMul) / packScale);
    gl.uniform1f(u.uTransK2, (T * (1 - mMul)) / packScale);
    gl.uniform1f(u.uTransK3, 0.165 * m * p.brightness);
    gl.uniform1f(u.uTransK4, c0);
    gl.uniform1f(u.uTransDirectT, T);

    const rawThr = clamp(p.bloomThreshold, 0, 0.99);
    const thr = p.linearLight ? srgbToLinearScalar(rawThr) : rawThr;
    const knee = Math.min(thr, p.linearLight ? 0.08 : 0.12);
    gl.uniform1f(u.uBloomStrength, clamp(p.bloomStrength, 0, 1.5));
    gl.uniform1f(u.uBloomThreshold, thr);
    gl.uniform1f(u.uBloomKnee, knee);

    const tintRgb = parseCssColorToRgb01(p.tintColor, [1, 1, 1]);
    gl.uniform3f(u.uTintColor, tintRgb[0], tintRgb[1], tintRgb[2]);
    gl.uniform1f(u.uTintOpacity, clamp(p.tintOpacity, 0, 1));
    gl.uniform1f(u.uBlueNoiseStrength, clamp(p.blueNoiseStrength, 0, 0.06));

    const rimActive = p.rimIntensity > 0.005 && (p.rimWidth > 0.02 || p.rimInnerHaloWidth > 0.05);
    // Exact CSS angle convention matching sdf-maps.ts computeLightSourceVector (145deg = top-left)
    const angleRad = ((p.rimDirectionalAngle % 360) * Math.PI) / 180;
    gl.uniform1f(u.uRimActive, rimActive ? 1 : 0);
    gl.uniform1f(u.uRimSaturation, p.rimSaturation);
    gl.uniform1f(u.uRimBrightness, p.rimBrightness);
    gl.uniform1f(u.uRimLift, p.rimLift);
    gl.uniform1f(u.uRimIntensity, p.rimIntensity);
    gl.uniform1f(u.uRimWidth, p.rimWidth);
    gl.uniform1f(u.uRimInnerHaloWidth, p.rimInnerHaloWidth);
    gl.uniform2f(u.uRimDirVec, -Math.sin(angleRad), Math.cos(angleRad));
    gl.uniform1f(u.uRimDirBias, clamp(p.rimDirectionalBias, 0, 1));
    gl.uniform1f(u.uRimSpecularBoost, p.rimSpecularBoost);

    // Shared Plane-3 3D Point-Light Uniforms
    const pl = this.plConfig;
    const effPlIntensity = this.suspended || !pl.enabled ? 0 : pl.intensity * this.curIntensityScale;
    gl.uniform2f(u.uLightPos, this.curCursorX, this.curCursorY);
    gl.uniform1f(u.uLightZ, pl.zHeight);
    gl.uniform1f(u.uLightRadius, pl.radius);
    gl.uniform1f(u.uIntensity, effPlIntensity);
    gl.uniform1f(u.uBevelSpecular, pl.bevelSpecular);
    gl.uniform1f(u.uRoughness, pl.bevelRoughness);
    gl.uniform1f(u.uFrostedScatter, pl.frostedScatter);
    gl.uniform1f(u.uPlRimWidth, pl.rimWidth);
    gl.uniform1f(u.uCollimation, pl.collimation);
    gl.uniform1f(u.uOrthogonalDim, pl.orthogonalDim);
    gl.uniform1f(u.uVolumetricDodge, pl.volumetricDodge);
    gl.uniform1f(u.uSectorRotRad, (pl.sectorRotationDeg * Math.PI) / 180);

    // Sort surfaces by ascending zOrder (back-to-front)
    const ordered = Array.from(this.surfaces.values());
    if (ordered.length > 1) {
      ordered.sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
    }

    const scaleX = physW / Math.max(1, vpW);
    const scaleY = physH / Math.max(1, vpH);

    const exRectBuf = new Float32Array(16);
    const exRadBuf = new Float32Array(4);

    const uploadSurfaceUniforms = (
      s: GpuGlassSurfaceDescriptor,
      drawTop: number,
      opacity: number,
      clipLeft: number,
      clipTop: number,
      clipRight: number,
      clipBottom: number,
      fadeTop: number,
      fadeBottom: number
    ): void => {
      const w = s.width;
      const h = s.height;
      const cornerR = s.cornerRadius ?? p.cornerRadius;
      const squircle = s.squircleExponent ?? p.squircleExponent;
      const shape = s.shape;
      const oe = resolveOpenEdges(shape);

      const bevel = computeEffectiveBevelWidth(w, h, p.bevelWidth, shape);
      const effScale = computeMaxSafeRefractionScale(
        w,
        h,
        p.refractionStrength,
        p.chromaticDispersion,
        shape
      );
      const isSimpleRect = (!shape || shape.kind === 'rect') && !oe.any;
      const rawBaseShift =
        Math.max(0, effScale * 0.5) + Math.max(0, p.chromaticDispersion) * 0.75;
      const maxShift = isSimpleRect
        ? Math.min(Math.min(w, h) * 0.47, rawBaseShift * 1.24)
        : rawBaseShift * 1.24;

      const rimLensGeom = computeEffectiveRimLensing(
        w,
        h,
        p.rimInwardShift,
        p.rimLensingBlur,
        shape
      );
      let wIn =
        rimActive && p.rimLensingMix > 0.005 && rimLensGeom.effectiveShift > 0.5
          ? clamp(p.rimLensingMix, 0, 1)
          : 0;
      let wWide =
        ambientActive || (rimActive && p.rimAmbientMix > 0.005)
          ? clamp(p.rimAmbientMix, 0, 1)
          : 0;
      if (wIn + wWide > 1) {
        const inv = 1 / (wIn + wWide);
        wIn *= inv;
        wWide *= inv;
      }
      const wLoc = Math.max(0, 1 - wIn - wWide);

      gl.uniform4f(u.uQuadRect, s.left, drawTop, w, h);
      gl.uniform1f(u.uSurfaceOpacity, opacity);
      gl.uniform4f(u.uClipRect, clipLeft, clipTop, clipRight, clipBottom);
      gl.uniform2f(u.uEdgeFade, fadeTop, fadeBottom);
      gl.uniform1f(u.uBevelWidth, bevel);
      gl.uniform1f(u.uRefractMaxShift, maxShift);
      gl.uniform1f(u.uRimInwardShift, rimLensGeom.effectiveShift);
      gl.uniform1f(u.uRimWeightLoc, wLoc);
      gl.uniform1f(u.uRimWeightIn, wIn);
      gl.uniform1f(u.uRimWeightWide, wWide);

      gl.uniform4f(
        u.uOpenEdges,
        oe.top ? 1 : 0,
        oe.right ? 1 : 0,
        oe.bottom ? 1 : 0,
        oe.left ? 1 : 0
      );

      if (shape?.kind === 'hollow-rect') {
        const g = resolveHollowGeometry(w, h, cornerR, shape.inset, shape.innerCornerRadius);
        const outSpan = computeSquircleCornerSpan(w, h, cornerR, squircle);
        const inSpan = computeSquircleCornerSpan(g.holeW, g.holeH, g.innerCornerRadius, squircle);
        gl.uniform1i(u.uShapeKind, 1);
        gl.uniform4f(u.uShapeParams0, g.holeX, g.holeY, g.holeW, g.holeH);
        gl.uniform4f(u.uShapeParams1, outSpan, inSpan, squircle, bevel);
        gl.uniform2f(u.uShapeFlip, 0, 0);
      } else if (shape?.kind === 'l-panel') {
        const g = resolveLPanelGeometry(
          w,
          h,
          cornerR,
          squircle,
          shape.orientation,
          shape.armWidth,
          shape.armHeight,
          shape.innerCornerRadius,
          shape.openEdges,
          shape.armWidthPx
        );
        gl.uniform1i(u.uShapeKind, 2);
        gl.uniform4f(u.uShapeParams0, g.armW, g.armH, g.notchH, g.innerFilletSpan);
        gl.uniform4f(u.uShapeParams1, g.armCornerSpan, 0, squircle, bevel);
        gl.uniform2f(u.uShapeFlip, g.flipX ? 1 : 0, g.flipY ? 1 : 0);
      } else if (shape?.kind === 'hexagon') {
        const g = resolveHexagonGeometry(w, h, cornerR, shape.orientation);
        gl.uniform1i(u.uShapeKind, 4);
        gl.uniform4f(u.uShapeParams0, g.cx, g.cy, g.inradius, g.cornerRadius);
        gl.uniform4f(u.uShapeParams1, g.orientation === 'pointy-top' ? 1 : 0, 0, 2, bevel);
        gl.uniform2f(u.uShapeFlip, 0, 0);
      } else {
        const outSpan = computeSquircleCornerSpan(w, h, cornerR, squircle);
        gl.uniform1i(u.uShapeKind, 3);
        gl.uniform4f(u.uShapeParams0, 0, 0, 0, 0);
        gl.uniform4f(u.uShapeParams1, outSpan, 0, squircle, bevel);
        gl.uniform2f(u.uShapeFlip, 0, 0);
      }

      const exList = s.excludeRects;
      const exCount = exList ? Math.min(4, exList.length) : 0;
      gl.uniform1i(u.uExcludeCount, exCount);
      if (exCount > 0 && exList && u.uExcludeRects && u.uExcludeRadii) {
        for (let k = 0; k < exCount; k += 1) {
          const ex = exList[k];
          exRectBuf[k * 4] = ex.x;
          exRectBuf[k * 4 + 1] = ex.y;
          exRectBuf[k * 4 + 2] = ex.width;
          exRectBuf[k * 4 + 3] = ex.height;
          exRadBuf[k] = ex.radius ?? 0;
        }
        gl.uniform4fv(u.uExcludeRects, exRectBuf);
        gl.uniform1fv(u.uExcludeRadii, exRadBuf);
      }

      const surfacePlOn = s.pointLight !== false && effPlIntensity > 0.0005;
      gl.uniform1f(u.uPointLightEnabled, surfacePlOn ? 1 : 0);
      if (surfacePlOn) {
        const inside = computeLightInsideForDescriptor(
          this.curCursorX,
          this.curCursorY,
          s,
          p,
          drawTop
        );
        gl.uniform1f(u.uLightInside, inside);
      } else {
        gl.uniform1f(u.uLightInside, 0);
      }

      const ea = s.edgeAccent;
      if (ea && typeof ea.color === 'string' && ea.color.trim().length > 0) {
        const eaRgb = parseCssColorToRgb01(ea.color, [0.24, 0.84, 0.6]);
        const eaProg =
          typeof ea.progress === 'number' && Number.isFinite(ea.progress)
            ? clamp(ea.progress, 0, 1)
            : 0;
        const eaInt =
          typeof ea.intensity === 'number' && Number.isFinite(ea.intensity)
            ? clamp(ea.intensity, 0, 1.5)
            : 1;
        const eaStartRad =
          ((typeof ea.startAngleDeg === 'number' && Number.isFinite(ea.startAngleDeg)
            ? ea.startAngleDeg
            : -120) *
            Math.PI) /
          180;
        const eaWash =
          typeof ea.washOpacity === 'number' && Number.isFinite(ea.washOpacity)
            ? clamp(ea.washOpacity, 0, 0.25)
            : 0;
        const eaHalo =
          typeof ea.outerHaloOpacity === 'number' && Number.isFinite(ea.outerHaloOpacity)
            ? clamp(ea.outerHaloOpacity, 0, 1)
            : 0;
        gl.uniform4f(u.uEdgeAccentColor, eaRgb[0], eaRgb[1], eaRgb[2], eaInt);
        gl.uniform4f(u.uEdgeAccentParams, eaProg, eaStartRad, eaWash, eaHalo);
      } else {
        gl.uniform4f(u.uEdgeAccentColor, 0, 0, 0, 0);
        gl.uniform4f(u.uEdgeAccentParams, 0, 0, 0, 0);
      }
    };

    // Partition into Pass 1 (in-flow blitted canvases locked to Compositor scroll) and Pass 2 (viewport-fixed)
    const blittedEntries: Array<{
      s: GpuGlassSurfaceDescriptor;
      target: HTMLCanvasElement;
      ctx2d: CanvasRenderingContext2D;
      isRawStage: boolean;
      padPx: number;
      boxW: number;
      boxH: number;
      dstW: number;
      dstH: number;
    }> = [];
    const fixedEntries: GpuGlassSurfaceDescriptor[] = [];

    for (let i = 0; i < ordered.length; i += 1) {
      const s = ordered[i];
      const opacity = s.opacity ?? 1;
      const isRawStage = Boolean(s.rawStagePassthrough);
      const padPx = isRawStage ? 0 : QUAD_PAD_PX;
      if (opacity <= 0.002 || s.width < 1 || s.height < 1) {
        if (s.blitCanvas) {
          this.rawBlitSigCache.delete(s.blitCanvas);
          if (!isRawStage && s.blitCanvas.style.display !== 'none') {
            s.blitCanvas.style.display = 'none';
          }
        }
        continue;
      }
      const target = s.blitCanvas;
      if (target && target.isConnected) {
        const boxW = s.width + padPx * 2;
        const boxH = s.height + padPx * 2;
        const dstW = Math.max(1, Math.round(boxW * scaleX));
        const dstH = Math.max(1, Math.round(boxH * scaleY));
        const ctx2d =
          dstW <= MAX_BLIT_CANVAS_DIM && dstH <= MAX_BLIT_CANVAS_DIM
            ? this.getBlitContext(target)
            : null;
        if (ctx2d) {
          blittedEntries.push({ s, target, ctx2d, isRawStage, padPx, boxW, boxH, dstW, dstH });
          continue;
        }
        if (!isRawStage && target.style.display !== 'none') {
          target.style.display = 'none';
        }
      }
      fixedEntries.push(s);
    }

    let rendered = 0;
    this.visibleBlitIds.clear();

    let activeProgIsRaw = false;
    let rawGlobalsUploaded = false;
    const rawU = this.rawStageUniforms;

    const useRawStageProgram = (): boolean => {
      if (!this.rawStageProg || !rawU) return false;
      if (!activeProgIsRaw) {
        gl.useProgram(this.rawStageProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
        if (!rawGlobalsUploaded) {
          gl.uniform1i(rawU.uSourceTex, 0);
          gl.uniform1f(rawU.uHasSource, this.lastStageUploaded ? 1 : 0);
          gl.uniform2f(rawU.uCoverScale, this.lastCoverScaleX, this.lastCoverScaleY);
          gl.uniform2f(rawU.uCoverOffset, this.lastCoverOffsetX, this.lastCoverOffsetY);
          gl.uniform1f(rawU.uStageOpacity, this.lastStageOpacity);
          gl.uniform3f(
            rawU.uZoneBColor,
            this.zoneBRgb[0],
            this.zoneBRgb[1],
            this.zoneBRgb[2]
          );
          gl.uniform2f(rawU.uViewportSize, vpW, vpH);
          gl.uniform1f(rawU.uQuadPad, 0);
          gl.uniform1i(rawU.uBrowserHoleCount, holeCount);
          if (holeCount > 0 && rawU.uBrowserHoles) {
            gl.uniform4fv(rawU.uBrowserHoles, holeBuf);
          }
          rawGlobalsUploaded = true;
        }
        activeProgIsRaw = true;
      }
      return true;
    };

    const useGlassProgram = (): void => {
      if (!activeProgIsRaw) return;
      gl.useProgram(this.glassProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, pyr.l1.tex);
      gl.uniform1i(u.uTexRimLocal, 0);
      activeProgIsRaw = false;
    };

    // Pass 1: Single-batch 2D shelf atlas render + GPU-to-GPU blit into each visible card's `<canvas>`.
    //         Packing all visible blitted cards into ONE contiguous WebGL2 draw burst before invoking
    //         `ctx2d.drawImage` collapses N interleaved ANGLE D3D11 mailbox syncs into a single flush.
    interface PendingBlitJob {
      ctx2d: CanvasRenderingContext2D;
      clearFirst: boolean;
      dstW: number;
      dstH: number;
      srcX: number;
      srcY: number;
      srcW: number;
      srcH: number;
      dstX: number;
      dstY: number;
    }

    const pendingBlits: PendingBlitJob[] = [];
    let atlasDirty = false;
    let shelfX = 0;
    let shelfY = 0;
    let shelfRowH = 0;
    let didBlitPass = false;

    const flushPendingBlits = (): void => {
      if (pendingBlits.length === 0) return;
      for (let j = 0; j < pendingBlits.length; j += 1) {
        const job = pendingBlits[j];
        if (job.clearFirst) {
          job.ctx2d.clearRect(0, 0, job.dstW, job.dstH);
        }
        job.ctx2d.drawImage(
          this.canvas!,
          job.srcX,
          job.srcY,
          job.srcW,
          job.srcH,
          job.dstX,
          job.dstY,
          job.srcW,
          job.srcH
        );
      }
      pendingBlits.length = 0;
      shelfX = 0;
      shelfY = 0;
      shelfRowH = 0;
    };

    for (let i = 0; i < blittedEntries.length; i += 1) {
      const entry = blittedEntries[i];
      const { s, target, ctx2d, isRawStage, padPx, boxW, boxH, dstW, dstH } = entry;
      const opacity = s.opacity ?? 1;
      const scrollGroup = s.scrollGroupId ? this.scrollGroups.get(s.scrollGroupId) : undefined;
      const drawTop = scrollGroup ? s.top - scrollGroup.offsetY : s.top;

      const visLeft = s.clipRect ? Math.max(0, s.clipRect.left) : 0;
      const visTop = s.clipRect ? Math.max(0, s.clipRect.top) : 0;
      const visRight = s.clipRect ? Math.min(vpW, s.clipRect.right) : vpW;
      const visBottom = s.clipRect ? Math.min(vpH, s.clipRect.bottom) : vpH;

      // Overscanned culling (+/-240px) ensures incoming cards are already pre-blitted before entering
      // view on fast wheel flings while skipping far-offscreen cards at O(1).
      if (
        s.left + s.width + padPx <= visLeft - BLIT_OVERSCAN_PX ||
        s.left - padPx >= visRight + BLIT_OVERSCAN_PX ||
        drawTop + s.height + padPx <= visTop - BLIT_OVERSCAN_PX ||
        drawTop - padPx >= visBottom + BLIT_OVERSCAN_PX
      ) {
        if (!isRawStage && target.style.display !== 'none') {
          target.style.display = 'none';
        }
        continue;
      }

      if (isRawStage) {
        // Raw Plane-0 stage passthrough depends strictly on (stageGen, viewport, rect, opacity, holes),
        // never on cursor point-light motion: skip 100% of WebGL2 + D3D11 blit work when unchanged.
        const rawSig = `${this.stageRenderGen}|${vpW}|${vpH}|${physW}|${physH}|${s.left.toFixed(2)}|${drawTop.toFixed(2)}|${s.width.toFixed(2)}|${s.height.toFixed(2)}|${opacity.toFixed(3)}|${holeSig}`;
        if (target.width === dstW && target.height === dstH && this.rawBlitSigCache.get(target) === rawSig) {
          rendered += 1;
          this.visibleBlitIds.add(s.id);
          continue;
        }
        if (!useRawStageProgram()) continue;
        if (target.width !== dstW || target.height !== dstH) {
          target.width = dstW;
          target.height = dstH;
        }
        gl.uniform4f(rawU!.uQuadRect, s.left, drawTop, s.width, s.height);
        gl.uniform1f(rawU!.uSurfaceOpacity, opacity);
        this.rawBlitSigCache.set(target, rawSig);
      } else {
        useGlassProgram();
        if (target.style.display === 'none') {
          target.style.display = '';
        }
        if (target.width !== dstW || target.height !== dstH) {
          target.width = dstW;
          target.height = dstH;
        }
        const bL = Number.parseFloat(target.getAttribute('data-apogee-border-l') || '0') || 0;
        const bT = Number.parseFloat(target.getAttribute('data-apogee-border-t') || '0') || 0;
        const cssLeft = `${-(QUAD_PAD_PX + bL)}px`;
        const cssTop = `${-(QUAD_PAD_PX + bT)}px`;
        const cssW = `${dstW / scaleX}px`;
        const cssH = `${dstH / scaleY}px`;
        if (target.style.left !== cssLeft) target.style.left = cssLeft;
        if (target.style.top !== cssTop) target.style.top = cssTop;
        if (target.style.width !== cssW) target.style.width = cssW;
        if (target.style.height !== cssH) target.style.height = cssH;

        // In-flow blitted canvases inherit native CSS mask-image & overflow clipping from the scroll
        // container itself — render full unclipped glass with fade=(0, 0) to prevent double-fading.
        uploadSurfaceUniforms(s, drawTop, opacity, 0, 0, vpW, vpH, 0, 0);
      }

      let firstTileOfCard = true;
      for (let tileY = 0; tileY < boxH; tileY += vpH) {
        const chunkCssH = Math.min(vpH, boxH - tileY);
        const srcH = Math.min(physH, Math.max(1, Math.round(chunkCssH * scaleY)));
        const dstY = Math.round(tileY * scaleY);
        for (let tileX = 0; tileX < boxW; tileX += vpW) {
          const chunkCssW = Math.min(vpW, boxW - tileX);
          const srcW = Math.min(physW, Math.max(1, Math.round(chunkCssW * scaleX)));
          const dstX = Math.round(tileX * scaleX);

          // Wrap shelf or flush full atlas batch before drawing next tile
          if (shelfX > 0 && shelfX + srcW > physW) {
            shelfX = 0;
            shelfY += shelfRowH;
            shelfRowH = 0;
          }
          if (shelfY > 0 && shelfY + srcH > physH) {
            flushPendingBlits();
            atlasDirty = true;
          }
          if (atlasDirty) {
            gl.disable(gl.SCISSOR_TEST);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            atlasDirty = false;
          }

          const slotPhysX = shelfX;
          const slotPhysY = shelfY;
          const slotCssX = slotPhysX / scaleX;
          const slotCssY = slotPhysY / scaleY;

          gl.uniform2f(
            isRawStage ? rawU!.uDrawOffset : u.uDrawOffset,
            padPx - s.left - tileX + slotCssX,
            padPx - drawTop - tileY + slotCssY
          );
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(slotPhysX, Math.max(0, physH - slotPhysY - srcH), srcW, srcH);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          pendingBlits.push({
            ctx2d,
            clearFirst: firstTileOfCard,
            dstW,
            dstH,
            srcX: slotPhysX,
            srcY: slotPhysY,
            srcW,
            srcH,
            dstX,
            dstY,
          });
          firstTileOfCard = false;
          shelfX += srcW;
          if (srcH > shelfRowH) {
            shelfRowH = srcH;
          }
          didBlitPass = true;
        }
      }
      rendered += 1;
      this.visibleBlitIds.add(s.id);
    }
    flushPendingBlits();

    // Pass 2: Clear scratch default framebuffer (if Pass 1 drew into it) and render viewport-fixed surfaces
    if (didBlitPass) {
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    useGlassProgram();
    gl.uniform2f(u.uDrawOffset, 0, 0);

    for (let i = 0; i < fixedEntries.length; i += 1) {
      const s = fixedEntries[i];
      const opacity = s.opacity ?? 1;
      const isRawStage = Boolean(s.rawStagePassthrough);
      const padPx = isRawStage ? 0 : QUAD_PAD_PX;
      const w = s.width;
      const h = s.height;
      const scrollGroup = s.scrollGroupId ? this.scrollGroups.get(s.scrollGroupId) : undefined;
      const drawTop = scrollGroup ? s.top - scrollGroup.offsetY : s.top;

      // Early viewport & clip-rect culling (skips off-screen conversation bubbles in O(1))
      if (
        s.left + w + padPx <= 0 ||
        s.left - padPx >= vpW ||
        drawTop + h + padPx <= 0 ||
        drawTop - padPx >= vpH
      ) {
        continue;
      }

      // Apply optional per-surface scissor clip (e.g. Swarm iframe bounds + sticky header top, or conversation viewport)
      let clipLeft = 0;
      let clipTop = 0;
      let clipRight = vpW;
      let clipBottom = vpH;
      if (s.clipRect) {
        clipLeft = s.clipRect.left;
        clipTop = s.clipRect.top;
        clipRight = s.clipRect.right;
        clipBottom = s.clipRect.bottom;
        if (
          s.left + w + padPx <= clipLeft ||
          s.left - padPx >= clipRight ||
          drawTop + h + padPx <= clipTop ||
          drawTop - padPx >= clipBottom
        ) {
          continue;
        }
        const sx0 = Math.max(0, Math.floor(clipLeft * dpr));
        const sx1 = Math.min(physW, Math.ceil(clipRight * dpr));
        const sy0 = Math.max(0, Math.floor((vpH - clipBottom) * dpr));
        const sy1 = Math.min(physH, Math.ceil((vpH - clipTop) * dpr));
        if (sx1 <= sx0 || sy1 <= sy0) continue;
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(sx0, sy0, sx1 - sx0, sy1 - sy0);
      } else {
        gl.disable(gl.SCISSOR_TEST);
      }

      if (isRawStage) {
        if (!useRawStageProgram()) continue;
        gl.uniform2f(rawU!.uDrawOffset, 0, 0);
        gl.uniform4f(rawU!.uQuadRect, s.left, drawTop, w, h);
        gl.uniform1f(rawU!.uSurfaceOpacity, opacity);
      } else {
        useGlassProgram();
        gl.uniform2f(u.uDrawOffset, 0, 0);
        const rawFadeTop =
          scrollGroup?.edgeFadeTopPx !== undefined ? scrollGroup.edgeFadeTopPx : (s.edgeFadeTopPx ?? 0);
        const rawFadeBottom =
          scrollGroup?.edgeFadeBottomPx !== undefined
            ? scrollGroup.edgeFadeBottomPx
            : (s.edgeFadeBottomPx ?? 0);
        const fadeTop = Number.isFinite(rawFadeTop) ? Math.max(0, Math.min(256, rawFadeTop)) : 0;
        const fadeBottom = Number.isFinite(rawFadeBottom)
          ? Math.max(0, Math.min(256, rawFadeBottom))
          : 0;

        uploadSurfaceUniforms(
          s,
          drawTop,
          opacity,
          clipLeft,
          clipTop,
          clipRight,
          clipBottom,
          fadeTop,
          fadeBottom
        );
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      rendered += 1;
    }

    gl.disable(gl.SCISSOR_TEST);
    this.lastRenderedSurfaces = rendered;
    this.frameRenders += 1;
    this.glassDirty = false;

    // Keep animating ONLY while cursor damping is still converging; otherwise hard-sleep at 0 FPS
    if (cursorMoving) {
      this.scheduleRender();
    }
  }
}
