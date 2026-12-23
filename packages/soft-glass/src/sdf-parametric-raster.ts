/**
 * Size-invariant parametric 9-slice / bipartite / open-L-panel tile rasterizers
 * for zero-PNG in-place resizing at full Soft Glass optics.
 */

import type { SoftGlassShape } from './types';
import {
  OCTANT_COS,
  OCTANT_SIN,
  clamp,
  clampPerAxisMapDims,
  computeSquircleCornerSpan,
  createOffscreenCanvas,
  evaluateShapeSdf,
  evaluateSquircleSdf,
  fillAlphaDirectCanvas,
  resolveLPanelGeometry,
  resolveSingleClosedRectEdge,
  sanitizeNonNeg,
  writeSequentialOctantPair,
  type ParametricAxisAnchor,
  type ParametricRectSpec,
} from './sdf-geometry';
export interface BuiltParametricMaskTile {
  canvas: HTMLCanvasElement;
  spec: ParametricRectSpec;
}

export interface BuiltParametricOctantTap {
  octant: number;
  dirX: number;
  dirY: number;
  bboxSpec: ParametricRectSpec;
  maskTiles: BuiltParametricMaskTile[];
}

export interface BuiltParametricGpuShell {
  shiftRatio: number;
  taps: BuiltParametricOctantTap[];
  postMaskTiles: BuiltParametricMaskTile[];
}

export function extractAlphaSubCanvas(
  doc: Document,
  alphas: Uint8Array,
  bufW: number,
  x0: number,
  y0: number,
  w: number,
  h: number
): HTMLCanvasElement | null {
  if (w <= 0 || h <= 0) {
    return null;
  }
  let anyNonZero = false;
  for (let sy = 0; sy < h && !anyNonZero; sy++) {
    const row = (y0 + sy) * bufW + x0;
    for (let sx = 0; sx < w; sx++) {
      if (alphas[row + sx] > 0) {
        anyNonZero = true;
        break;
      }
    }
  }
  if (!anyNonZero) {
    return null;
  }
  const canvas = createOffscreenCanvas(doc, w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let sy = 0; sy < h; sy++) {
    const srcRow = (y0 + sy) * bufW + x0;
    const dstRow = sy * w * 4;
    for (let sx = 0; sx < w; sx++) {
      const a = alphas[srcRow + sx];
      if (a > 0) {
        const p = dstRow + sx * 4;
        d[p] = 255;
        d[p + 1] = 255;
        d[p + 2] = 255;
        d[p + 3] = a;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function evalRimMaskAlphaByte(
  depth: number,
  nx: number,
  ny: number,
  rimW: number,
  haloW: number,
  haloDecay: number,
  haloCutoff: number,
  maxDepth: number,
  lx: number,
  ly: number,
  bias: number,
  dilateOuter: boolean,
  dilateMargin: number
): number {
  const minDepth = dilateOuter ? -dilateMargin : -1.35;
  if (depth < minDepth || depth > maxDepth) {
    return 0;
  }
  const outerFade = dilateOuter
    ? clamp(depth + dilateMargin, 0, 1)
    : clamp(depth + 1.3, 0, 1);
  if (outerFade <= 0.001) {
    return 0;
  }
  const peakD = rimW > 0.02 ? Math.min(1.12, Math.max(0.85, rimW * 0.51)) : 0.6;
  let crispEdge = 0;
  if (rimW > 0.02) {
    if (dilateOuter && depth <= peakD) {
      const t = clamp(depth / Math.max(0.4, peakD), 0, 1);
      const s = t * t * (3 - 2 * t);
      crispEdge = 0.62 + 0.33 * s;
    } else {
      const sigmaOut = Math.max(0.45, peakD * 0.63);
      const sigmaIn = Math.max(0.42, rimW * 0.41);
      const delta = depth - peakD;
      const sigma = delta < 0 ? sigmaOut : sigmaIn;
      const ratio = delta / sigma;
      crispEdge = Math.exp(-0.5 * ratio * ratio) * 0.95;
    }
  }
  let innerHalo = 0;
  if (haloW > 0.05 && depth < haloCutoff) {
    const haloRamp = dilateOuter
      ? 0.5 + 0.5 * clamp(depth / Math.max(0.5, peakD), 0, 1)
      : clamp((depth + 0.2) / Math.max(0.6, peakD), 0, 1);
    const haloOffset = Math.max(0, depth - peakD);
    const expFalloff = Math.exp(-haloOffset / haloDecay);
    const windowU = clamp(
      (dilateOuter ? Math.max(0, depth) : depth) / Math.max(1, haloCutoff),
      0,
      1
    );
    const smoothWindow = 1 - windowU * windowU;
    innerHalo = haloRamp * expFalloff * smoothWindow * 0.22;
  }
  const radialAlpha = clamp(
    crispEdge + innerHalo - crispEdge * innerHalo * 0.45,
    0,
    1
  );
  if (radialAlpha <= 0.001) {
    return 0;
  }
  const dot = nx * lx + ny * ly;
  const pos = dot > 0 ? dot : 0;
  const neg = dot < 0 ? -dot : 0;
  const directionalProfile = clamp(
    0.25 + 0.75 * (Math.pow(pos, 1.75) + 0.78 * Math.pow(neg, 1.65)),
    0,
    1
  );
  const dirWeight = 1 - bias + bias * directionalProfile;
  return Math.round(clamp(outerFade * radialAlpha * dirWeight, 0, 1) * 255);
}

export function evalSpecMaskAlphaByte(
  depth: number,
  nx: number,
  ny: number,
  specPeak: number,
  sigmaOut: number,
  sigmaIn: number,
  maxDepth: number,
  lx: number,
  ly: number,
  bias: number,
  dilateOuter: boolean,
  dilateMargin: number
): number {
  const minDepth = dilateOuter ? -dilateMargin : -0.8;
  if (depth < minDepth || depth > maxDepth) {
    return 0;
  }
  const outerFade = dilateOuter
    ? clamp(depth + dilateMargin, 0, 1)
    : clamp(depth + 0.75, 0, 1);
  if (outerFade <= 0.001) {
    return 0;
  }
  let radial = 1;
  if (dilateOuter && depth <= specPeak) {
    const t = clamp(depth / Math.max(0.4, specPeak), 0, 1);
    const s = t * t * (3 - 2 * t);
    radial = 0.46 + 0.54 * s;
  } else {
    const delta = depth - specPeak;
    const sigma = delta < 0 ? sigmaOut : sigmaIn;
    const ratio = delta / sigma;
    radial = Math.exp(-0.5 * ratio * ratio);
  }
  const dot = nx * lx + ny * ly;
  const pos = dot > 0 ? dot : 0;
  const neg = dot < 0 ? -dot : 0;
  const sharpDir = clamp(
    Math.pow(pos, 1.7) + 0.12 * Math.pow(neg, 2.0),
    0,
    1
  );
  const dirWeight = (1 - bias) * 0.55 + bias * sharpDir;
  return Math.round(clamp(outerFade * radial * dirWeight, 0, 1) * 255);
}

export function sliceRectAlphasToParametricTiles(
  doc: Document,
  alphas: Uint8Array,
  mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y',
  refW: number,
  refH: number,
  cap: number
): BuiltParametricMaskTile[] {
  const tiles: BuiltParametricMaskTile[] = [];
  const push = (
    x0: number,
    y0: number,
    w: number,
    h: number,
    spec: ParametricRectSpec
  ): void => {
    const canvas = extractAlphaSubCanvas(doc, alphas, refW, x0, y0, w, h);
    if (canvas) {
      tiles.push({ canvas, spec });
    }
  };

  if (mode === 'rect-2d') {
    const rightX = refW - cap;
    const botY = refH - cap;
    push(0, 0, cap, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(rightX, 0, cap, cap, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(0, botY, cap, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(rightX, botY, cap, cap, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(cap, 0, 2, cap, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(cap, botY, 2, cap, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(0, cap, cap, 2, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
    push(rightX, cap, cap, 2, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
  } else if (mode === 'rect-1d-x') {
    const rightX = refW - cap;
    push(0, 0, cap, refH, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
    push(cap, 0, 2, refH, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
    push(rightX, 0, cap, refH, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
  } else {
    const botY = refH - cap;
    push(0, 0, refW, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(0, cap, refW, 2, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
    push(0, botY, refW, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
  }
  return tiles;
}

export function extractRgbaSubCanvas(
  doc: Document,
  rgba: Uint8ClampedArray,
  fullW: number,
  x0: number,
  y0: number,
  w: number,
  h: number
): HTMLCanvasElement | null {
  if (w <= 0 || h <= 0) {
    return null;
  }
  let anyActive = false;
  for (let py = 0; py < h && !anyActive; py++) {
    const srcRow = (y0 + py) * fullW * 4;
    for (let px = 0; px < w; px++) {
      const idx = srcRow + (x0 + px) * 4;
      if (rgba[idx] !== 128 || rgba[idx + 1] !== 128 || rgba[idx + 2] !== 0) {
        anyActive = true;
        break;
      }
    }
  }
  if (!anyActive) {
    return null;
  }
  const canvas = createOffscreenCanvas(doc, w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }
  const img = ctx.createImageData(w, h);
  const dst = img.data;
  for (let py = 0; py < h; py++) {
    const srcRow = (y0 + py) * fullW * 4;
    const dstRow = py * w * 4;
    for (let px = 0; px < w; px++) {
      const si = srcRow + (x0 + px) * 4;
      const di = dstRow + px * 4;
      dst[di] = rgba[si];
      dst[di + 1] = rgba[si + 1];
      dst[di + 2] = rgba[si + 2];
      dst[di + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function sliceRectRgbaToParametricTiles(
  doc: Document,
  rgba: Uint8ClampedArray,
  mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y',
  refW: number,
  refH: number,
  cap: number
): BuiltParametricMaskTile[] {
  const tiles: BuiltParametricMaskTile[] = [];
  const push = (
    x0: number,
    y0: number,
    w: number,
    h: number,
    spec: ParametricRectSpec
  ): void => {
    const canvas = extractRgbaSubCanvas(doc, rgba, refW, x0, y0, w, h);
    if (canvas) {
      tiles.push({ canvas, spec });
    }
  };

  if (mode === 'rect-2d') {
    const rightX = refW - cap;
    const botY = refH - cap;
    push(0, 0, cap, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(rightX, 0, cap, cap, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(0, botY, cap, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(rightX, botY, cap, cap, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(cap, 0, 2, cap, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(cap, botY, 2, cap, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
    push(0, cap, cap, 2, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
    push(rightX, cap, cap, 2, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
  } else if (mode === 'rect-1d-x') {
    const rightX = refW - cap;
    push(0, 0, cap, refH, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
    push(cap, 0, 2, refH, {
      xAnchor: 'start', xOffset: cap, x2Anchor: 'end', x2Offset: -cap,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
    push(rightX, 0, cap, refH, {
      xAnchor: 'end', xOffset: -cap, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
    });
  } else {
    const botY = refH - cap;
    push(0, 0, refW, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: cap,
    });
    push(0, cap, refW, 2, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'start', yOffset: cap, y2Anchor: 'end', y2Offset: -cap,
    });
    push(0, botY, refW, cap, {
      xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
      yAnchor: 'end', yOffset: -cap, y2Anchor: 'end', y2Offset: 0,
    });
  }
  return tiles;
}

export function renderParametricOpenRgbaTiles(
  doc: Document,
  mode: 'l-panel-open' | 'rect-single-edge',
  shape: SoftGlassShape,
  squircleExponent: number,
  inSpan: number,
  evalPixel: (depth: number, nx: number, ny: number) => [number, number, number],
  safeInnerRadius = 0
): BuiltParametricMaskTile[] {
  const tiles: BuiltParametricMaskTile[] = [];
  if (mode === 'rect-single-edge') {
    const edge = resolveSingleClosedRectEdge(shape);
    if (!edge) {
      return tiles;
    }
    const span = Math.max(2, Math.ceil(inSpan));
    const horizontal = edge === 'top' || edge === 'bottom';
    const nx = edge === 'right' ? 1 : edge === 'left' ? -1 : 0;
    const ny = edge === 'bottom' ? 1 : edge === 'top' ? -1 : 0;
    const mapW = horizontal ? 2 : span;
    const mapH = horizontal ? span : 2;
    const rgba = new Uint8ClampedArray(mapW * mapH * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 128;
      rgba[i + 1] = 128;
      rgba[i + 2] = 0;
      rgba[i + 3] = 255;
    }
    for (let i = 0; i < span; i++) {
      const depth = edge === 'top' || edge === 'left' ? i + 0.5 : span - (i + 0.5);
      const [r, g, b] = evalPixel(depth, nx, ny);
      if (horizontal) {
        const i0 = i * 2 * 4;
        rgba[i0] = r; rgba[i0 + 1] = g; rgba[i0 + 2] = b; rgba[i0 + 3] = 255;
        rgba[i0 + 4] = r; rgba[i0 + 5] = g; rgba[i0 + 6] = b; rgba[i0 + 7] = 255;
      } else {
        const i0 = i * 4;
        const i1 = (span + i) * 4;
        rgba[i0] = r; rgba[i0 + 1] = g; rgba[i0 + 2] = b; rgba[i0 + 3] = 255;
        rgba[i1] = r; rgba[i1 + 1] = g; rgba[i1 + 2] = b; rgba[i1 + 3] = 255;
      }
    }
    const canvas = extractRgbaSubCanvas(doc, rgba, mapW, 0, 0, mapW, mapH);
    if (canvas) {
      const spec: ParametricRectSpec =
        edge === 'bottom'
          ? { xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0, yAnchor: 'end', yOffset: -span, y2Anchor: 'end', y2Offset: 0 }
          : edge === 'top'
            ? { xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0, yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: span }
            : edge === 'right'
              ? { xAnchor: 'end', xOffset: -span, x2Anchor: 'end', x2Offset: 0, yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0 }
              : { xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: span, yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0 };
      tiles.push({ canvas, spec });
    }
    return tiles;
  }

  if (shape.kind !== 'l-panel') {
    return tiles;
  }
  const flipX = shape.orientation === 'bottom-right' || shape.orientation === 'top-right';
  const flipY = shape.orientation === 'top-left' || shape.orientation === 'top-right';
  const dirX = flipX ? -1 : 1;
  const dirY = flipY ? 1 : -1;
  const rawInnerR = Math.min(256, sanitizeNonNeg(safeInnerRadius, 0));
  const rIn = computeSquircleCornerSpan(
    Math.max(256, rawInnerR * 8),
    Math.max(256, rawInnerR * 8),
    rawInnerR,
    squircleExponent
  );
  const inS = Math.max(2, Math.ceil(inSpan));
  const notchSpan = Math.max(Math.ceil(rIn), 1);
  const filletDim = inS + notchSpan;
  const refArm = filletDim + 16;
  const refSize = refArm * 2;
  const refShape: SoftGlassShape = {
    kind: 'l-panel',
    orientation: shape.orientation,
    armWidth: refArm,
    armHeight: refArm,
    innerCornerRadius: rawInnerR,
    openEdges: { top: true, right: true, bottom: true, left: true },
  };
  const refArmX = flipX ? refSize - refArm : refArm;
  const refArmY = flipY ? refArm : refSize - refArm;

  // 1. Fillet corner tile anchored to ('arm', 'arm')
  const fOffX = dirX > 0 ? -inS : -notchSpan;
  const fOffY = dirY > 0 ? -inS : -notchSpan;
  const fRgba = new Uint8ClampedArray(filletDim * filletDim * 4);
  for (let i = 0; i < fRgba.length; i += 4) {
    fRgba[i] = 128; fRgba[i + 1] = 128; fRgba[i + 2] = 0; fRgba[i + 3] = 255;
  }
  for (let py = 0; py < filletDim; py++) {
    const y = refArmY + fOffY + py + 0.5;
    const row = py * filletDim * 4;
    for (let px = 0; px < filletDim; px++) {
      const x = refArmX + fOffX + px + 0.5;
      const sdf = evaluateShapeSdf(x, y, refSize, refSize, 0, squircleExponent, refShape);
      const [r, g, b] = evalPixel(-sdf.distance, sdf.nx, sdf.ny);
      const idx = row + px * 4;
      fRgba[idx] = r; fRgba[idx + 1] = g; fRgba[idx + 2] = b; fRgba[idx + 3] = 255;
    }
  }
  const fCanvas = extractRgbaSubCanvas(doc, fRgba, filletDim, 0, 0, filletDim, filletDim);
  if (fCanvas) {
    tiles.push({
      canvas: fCanvas,
      spec: {
        xAnchor: 'arm', xOffset: fOffX, x2Anchor: 'arm', x2Offset: fOffX + filletDim,
        yAnchor: 'arm', yOffset: fOffY, y2Anchor: 'arm', y2Offset: fOffY + filletDim,
      },
    });
  }

  // 2. Horizontal straight strip (2 x inS)
  const hOffY = dirY > 0 ? -inS : 0;
  const hRgba = new Uint8ClampedArray(2 * inS * 4);
  for (let py = 0; py < inS; py++) {
    const yRel = hOffY + py + 0.5;
    const depth = -yRel * dirY;
    const [r, g, b] = evalPixel(depth, 0, dirY);
    const i0 = py * 2 * 4;
    hRgba[i0] = r; hRgba[i0 + 1] = g; hRgba[i0 + 2] = b; hRgba[i0 + 3] = 255;
    hRgba[i0 + 4] = r; hRgba[i0 + 5] = g; hRgba[i0 + 6] = b; hRgba[i0 + 7] = 255;
  }
  const hCanvas = extractRgbaSubCanvas(doc, hRgba, 2, 0, 0, 2, inS);
  if (hCanvas) {
    tiles.push({
      canvas: hCanvas,
      spec: {
        xAnchor: dirX > 0 ? 'arm' : 'start',
        xOffset: dirX > 0 ? notchSpan : 0,
        x2Anchor: dirX > 0 ? 'end' : 'arm',
        x2Offset: dirX > 0 ? 0 : -notchSpan,
        yAnchor: 'arm', yOffset: hOffY, y2Anchor: 'arm', y2Offset: hOffY + inS,
      },
    });
  }

  // 3. Vertical straight strip (inS x 2)
  const vOffX = dirX > 0 ? -inS : 0;
  const vRgba = new Uint8ClampedArray(inS * 2 * 4);
  for (let px = 0; px < inS; px++) {
    const xRel = vOffX + px + 0.5;
    const depth = -xRel * dirX;
    const [r, g, b] = evalPixel(depth, dirX, 0);
    const i0 = px * 4;
    const i1 = (inS + px) * 4;
    vRgba[i0] = r; vRgba[i0 + 1] = g; vRgba[i0 + 2] = b; vRgba[i0 + 3] = 255;
    vRgba[i1] = r; vRgba[i1 + 1] = g; vRgba[i1 + 2] = b; vRgba[i1 + 3] = 255;
  }
  const vCanvas = extractRgbaSubCanvas(doc, vRgba, inS, 0, 0, inS, 2);
  if (vCanvas) {
    tiles.push({
      canvas: vCanvas,
      spec: {
        xAnchor: 'arm', xOffset: vOffX, x2Anchor: 'arm', x2Offset: vOffX + inS,
        yAnchor: dirY > 0 ? 'arm' : 'start',
        yOffset: dirY > 0 ? notchSpan : 0,
        y2Anchor: dirY > 0 ? 'end' : 'arm',
        y2Offset: dirY > 0 ? 0 : -notchSpan,
      },
    });
  }
  return tiles;
}

export function resolveSafeOpenLPanelInnerRadius(
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape | undefined
): number {
  if (!shape || shape.kind !== 'l-panel') {
    return 0;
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
  const rawR =
    shape.innerCornerRadius !== undefined
      ? sanitizeNonNeg(shape.innerCornerRadius, 0)
      : 0;
  const maxAllowed = Math.min(256, Math.max(0, Math.min(g.notchW, g.notchH) * 0.96));
  return Math.min(maxAllowed, rawR);
}

export function renderParametricOpenMaskTiles(
  doc: Document,
  mode: 'l-panel-open' | 'rect-single-edge',
  shape: SoftGlassShape,
  squircleExponent: number,
  inSpan: number,
  outSpan: number,
  evalByte: (depth: number, nx: number, ny: number) => number,
  safeInnerRadius = 0
): BuiltParametricMaskTile[] {
  const tiles: BuiltParametricMaskTile[] = [];
  if (mode === 'rect-single-edge') {
    const edge = resolveSingleClosedRectEdge(shape);
    if (!edge) {
      return tiles;
    }
    const span = Math.max(2, Math.ceil(inSpan));
    const horizontal = edge === 'top' || edge === 'bottom';
    const nx = edge === 'right' ? 1 : edge === 'left' ? -1 : 0;
    const ny = edge === 'bottom' ? 1 : edge === 'top' ? -1 : 0;
    const mapW = horizontal ? 2 : span;
    const mapH = horizontal ? span : 2;
    const alphas = new Uint8Array(mapW * mapH);
    let any = false;
    for (let i = 0; i < span; i++) {
      const depth =
        edge === 'top' || edge === 'left' ? i + 0.5 : span - (i + 0.5);
      const a = evalByte(depth, nx, ny);
      if (a > 0) {
        any = true;
        if (horizontal) {
          alphas[i * 2] = a;
          alphas[i * 2 + 1] = a;
        } else {
          alphas[i] = a;
          alphas[span + i] = a;
        }
      }
    }
    if (any) {
      const spec: ParametricRectSpec =
        edge === 'bottom'
          ? {
              xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
              yAnchor: 'end', yOffset: -span, y2Anchor: 'end', y2Offset: 0,
            }
          : edge === 'top'
            ? {
                xAnchor: 'start', xOffset: 0, x2Anchor: 'end', x2Offset: 0,
                yAnchor: 'start', yOffset: 0, y2Anchor: 'start', y2Offset: span,
              }
            : edge === 'right'
              ? {
                  xAnchor: 'end', xOffset: -span, x2Anchor: 'end', x2Offset: 0,
                  yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
                }
              : {
                  xAnchor: 'start', xOffset: 0, x2Anchor: 'start', x2Offset: span,
                  yAnchor: 'start', yOffset: 0, y2Anchor: 'end', y2Offset: 0,
                };
      tiles.push({ canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas), spec });
    }
    return tiles;
  }

  if (shape.kind !== 'l-panel') {
    return tiles;
  }
  const flipX = shape.orientation === 'bottom-right' || shape.orientation === 'top-right';
  const flipY = shape.orientation === 'top-left' || shape.orientation === 'top-right';
  const dirX = flipX ? -1 : 1;
  const dirY = flipY ? 1 : -1;
  const rawInnerR = Math.min(256, sanitizeNonNeg(safeInnerRadius, 0));
  const rIn = computeSquircleCornerSpan(
    Math.max(256, rawInnerR * 8),
    Math.max(256, rawInnerR * 8),
    rawInnerR,
    squircleExponent
  );
  const inS = Math.max(2, Math.ceil(inSpan));
  const outS = Math.max(0, Math.ceil(outSpan));
  const notchSpan = Math.max(Math.ceil(rIn), outS);
  const filletDim = inS + notchSpan;
  const refArm = filletDim + 16;
  const refSize = refArm * 2;
  const refShape: SoftGlassShape = {
    kind: 'l-panel',
    orientation: shape.orientation,
    armWidth: refArm,
    armHeight: refArm,
    innerCornerRadius: rawInnerR,
    openEdges: { top: true, right: true, bottom: true, left: true },
  };
  const refArmX = flipX ? refSize - refArm : refArm;
  const refArmY = flipY ? refArm : refSize - refArm;

  // 1. Fillet corner tile anchored strictly to ('arm', 'arm')
  const fOffX = dirX > 0 ? -inS : -notchSpan;
  const fOffY = dirY > 0 ? -inS : -notchSpan;
  const fAlphas = new Uint8Array(filletDim * filletDim);
  let fAny = false;
  for (let py = 0; py < filletDim; py++) {
    const y = refArmY + fOffY + py + 0.5;
    const row = py * filletDim;
    for (let px = 0; px < filletDim; px++) {
      const x = refArmX + fOffX + px + 0.5;
      const sdf = evaluateShapeSdf(x, y, refSize, refSize, 0, squircleExponent, refShape);
      const a = evalByte(-sdf.distance, sdf.nx, sdf.ny);
      if (a > 0) {
        fAlphas[row + px] = a;
        fAny = true;
      }
    }
  }
  if (fAny) {
    tiles.push({
      canvas: fillAlphaDirectCanvas(doc, filletDim, filletDim, fAlphas),
      spec: {
        xAnchor: 'arm',
        xOffset: fOffX,
        x2Anchor: 'arm',
        x2Offset: fOffX + filletDim,
        yAnchor: 'arm',
        yOffset: fOffY,
        y2Anchor: 'arm',
        y2Offset: fOffY + filletDim,
      },
    });
  }

  // 2. Horizontal straight strip (2 x (inS + outS))
  const stripCross = inS + outS;
  if (stripCross >= 1) {
    const hOffY = dirY > 0 ? -inS : -outS;
    const hAlphas = new Uint8Array(2 * stripCross);
    let hAny = false;
    for (let py = 0; py < stripCross; py++) {
      const yRel = hOffY + py + 0.5;
      const depth = -yRel * dirY;
      const a = evalByte(depth, 0, dirY);
      if (a > 0) {
        hAlphas[py * 2] = a;
        hAlphas[py * 2 + 1] = a;
        hAny = true;
      }
    }
    if (hAny) {
      tiles.push({
        canvas: fillAlphaDirectCanvas(doc, 2, stripCross, hAlphas),
        spec: {
          xAnchor: dirX > 0 ? 'arm' : 'start',
          xOffset: dirX > 0 ? notchSpan : 0,
          x2Anchor: dirX > 0 ? 'end' : 'arm',
          x2Offset: dirX > 0 ? 0 : -notchSpan,
          yAnchor: 'arm',
          yOffset: hOffY,
          y2Anchor: 'arm',
          y2Offset: hOffY + stripCross,
        },
      });
    }

    // 3. Vertical straight strip ((inS + outS) x 2)
    const vOffX = dirX > 0 ? -inS : -outS;
    const vAlphas = new Uint8Array(stripCross * 2);
    let vAny = false;
    for (let px = 0; px < stripCross; px++) {
      const xRel = vOffX + px + 0.5;
      const depth = -xRel * dirX;
      const a = evalByte(depth, dirX, 0);
      if (a > 0) {
        vAlphas[px] = a;
        vAlphas[stripCross + px] = a;
        vAny = true;
      }
    }
    if (vAny) {
      tiles.push({
        canvas: fillAlphaDirectCanvas(doc, stripCross, 2, vAlphas),
        spec: {
          xAnchor: 'arm',
          xOffset: vOffX,
          x2Anchor: 'arm',
          x2Offset: vOffX + stripCross,
          yAnchor: dirY > 0 ? 'arm' : 'start',
          yOffset: dirY > 0 ? notchSpan : 0,
          y2Anchor: dirY > 0 ? 'end' : 'arm',
          y2Offset: dirY > 0 ? 0 : -notchSpan,
        },
      });
    }
  }

  return tiles;
}

export function buildParametricStraightTap(
  doc: Document,
  horizontal: boolean,
  nx: number,
  ny: number,
  inwardLim: number,
  innerFadeSpan: number,
  guardPad: number,
  outerFadeSpan: number,
  maxDim: number,
  alongSpec: {
    anchor0: ParametricAxisAnchor;
    off0: number;
    anchor1: ParametricAxisAnchor;
    off1: number;
  },
  crossAnchor: ParametricAxisAnchor,
  crossEdgeDir: number
): BuiltParametricOctantTap | null {
  const crossSpan = inwardLim + guardPad;
  if (crossSpan < 0.5) {
    return null;
  }
  const crossSteps = Math.max(4, Math.min(maxDim, Math.ceil(crossSpan) + 2));
  const mapW = horizontal ? 2 : crossSteps;
  const mapH = horizontal ? crossSteps : 2;
  const invCross = crossSpan / Math.max(1, crossSteps - 2);
  const crossStart = crossEdgeDir > 0 ? -inwardLim : -guardPad;
  const alphas = new Uint8Array(mapW * mapH);
  let anyNonZero = false;

  for (let i = 1; i < crossSteps - 1; i++) {
    const rel = crossStart + (i - 0.5) * invCross;
    const depth = -rel * crossEdgeDir;
    if (depth >= inwardLim || depth <= -guardPad) {
      continue;
    }
    const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
    const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
    const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
    if (a > 0) {
      anyNonZero = true;
      if (horizontal) {
        alphas[i * 2] = a;
        alphas[i * 2 + 1] = a;
      } else {
        alphas[i] = a;
        alphas[mapW + i] = a;
      }
    }
  }
  if (!anyNonZero) {
    return null;
  }
  const padCoord = invCross;
  const c0 = crossStart - padCoord;
  const c1 = crossStart + crossSpan + padCoord;
  const spec: ParametricRectSpec = horizontal
    ? {
        xAnchor: alongSpec.anchor0,
        xOffset: alongSpec.off0,
        x2Anchor: alongSpec.anchor1,
        x2Offset: alongSpec.off1,
        yAnchor: crossAnchor,
        yOffset: c0,
        y2Anchor: crossAnchor,
        y2Offset: c1,
      }
    : {
        xAnchor: crossAnchor,
        xOffset: c0,
        x2Anchor: crossAnchor,
        x2Offset: c1,
        yAnchor: alongSpec.anchor0,
        yOffset: alongSpec.off0,
        y2Anchor: alongSpec.anchor1,
        y2Offset: alongSpec.off1,
      };
  const ang = Math.atan2(-ny, -nx);
  const octant = Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7;
  return {
    octant,
    dirX: nx,
    dirY: ny,
    bboxSpec: spec,
    maskTiles: [{ canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas), spec }],
  };
}

export function renderParametricOpenOctantTaps(
  doc: Document,
  mode: 'l-panel-open' | 'rect-single-edge',
  shape: SoftGlassShape,
  squircleExponent: number,
  guardPad: number,
  inwardLim: number,
  innerFadeSpan: number,
  outerFadeSpan: number,
  maxDim: number,
  safeInnerRadius = 0
): BuiltParametricOctantTap[] {
  const taps: BuiltParametricOctantTap[] = [];
  if (inwardLim <= 0.5) {
    return taps;
  }
  if (mode === 'rect-single-edge') {
    const edge = resolveSingleClosedRectEdge(shape);
    if (!edge) {
      return taps;
    }
    const tap =
      edge === 'bottom'
        ? buildParametricStraightTap(
            doc, true, 0, 1, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, maxDim,
            { anchor0: 'start', off0: -guardPad, anchor1: 'end', off1: guardPad }, 'end', 1
          )
        : edge === 'top'
          ? buildParametricStraightTap(
              doc, true, 0, -1, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, maxDim,
              { anchor0: 'start', off0: -guardPad, anchor1: 'end', off1: guardPad }, 'start', -1
            )
          : edge === 'right'
            ? buildParametricStraightTap(
                doc, false, 1, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, maxDim,
                { anchor0: 'start', off0: -guardPad, anchor1: 'end', off1: guardPad }, 'end', 1
              )
            : buildParametricStraightTap(
                doc, false, -1, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, maxDim,
                { anchor0: 'start', off0: -guardPad, anchor1: 'end', off1: guardPad }, 'start', -1
              );
    if (tap) {
      taps.push(tap);
    }
    return taps;
  }

  if (shape.kind !== 'l-panel') {
    return taps;
  }
  const flipX = shape.orientation === 'bottom-right' || shape.orientation === 'top-right';
  const flipY = shape.orientation === 'top-left' || shape.orientation === 'top-right';
  const dirX = flipX ? -1 : 1;
  const dirY = flipY ? 1 : -1;
  const rawInnerR = Math.min(256, sanitizeNonNeg(safeInnerRadius, 0));
  const rIn = computeSquircleCornerSpan(
    Math.max(256, rawInnerR * 8),
    Math.max(256, rawInnerR * 8),
    rawInnerR,
    squircleExponent
  );
  const inS = Math.ceil(inwardLim);
  const rInCeil = Math.ceil(rIn);
  const fOffX = dirX > 0 ? -inS : -rInCeil;
  const fOffY = dirY > 0 ? -inS : -rInCeil;
  const fw = inS + rInCeil;
  const fh = inS + rInCeil;
  const refArm = fw + guardPad + 16;
  const refSize = refArm * 2;
  const refShape: SoftGlassShape = {
    kind: 'l-panel',
    orientation: shape.orientation,
    armWidth: refArm,
    armHeight: refArm,
    innerCornerRadius: rawInnerR,
    openEdges: { top: true, right: true, bottom: true, left: true },
  };
  const refArmX = flipX ? refSize - refArm : refArm;
  const refArmY = flipY ? refArm : refSize - refArm;

  if (fw >= 1 && fh >= 1) {
    const { mapW, mapH } = clampPerAxisMapDims(fw, fh, maxDim);
    const invScaleX = fw / mapW;
    const invScaleY = fh / mapH;
    const alphas = new Uint8Array(mapW * mapH);
    let anyNonZero = false;
    for (let py = 0; py < mapH; py++) {
      const y = refArmY + fOffY + (py + 0.5) * invScaleY;
      const row = py * mapW;
      for (let px = 0; px < mapW; px++) {
        const x = refArmX + fOffX + (px + 0.5) * invScaleX;
        const sdf = evaluateShapeSdf(x, y, refSize, refSize, 0, squircleExponent, refShape);
        const depth = -sdf.distance;
        if (depth >= inwardLim || depth <= -guardPad) {
          continue;
        }
        const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
        const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
        const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
        if (a > 0) {
          alphas[row + px] = a;
          anyNonZero = true;
        }
      }
    }
    if (anyNonZero) {
      const nxDiag = dirX * Math.SQRT1_2;
      const nyDiag = dirY * Math.SQRT1_2;
      const ang = Math.atan2(-nyDiag, -nxDiag);
      const octant = Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7;
      const spec: ParametricRectSpec = {
        xAnchor: 'arm',
        xOffset: fOffX,
        x2Anchor: 'arm',
        x2Offset: fOffX + fw,
        yAnchor: 'arm',
        yOffset: fOffY,
        y2Anchor: 'arm',
        y2Offset: fOffY + fh,
      };
      taps.push({
        octant,
        dirX: nxDiag,
        dirY: nyDiag,
        bboxSpec: spec,
        maskTiles: [{ canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas), spec }],
      });
    }
  }

  const hTap = buildParametricStraightTap(
    doc,
    true,
    0,
    dirY,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    maxDim,
    dirX > 0
      ? { anchor0: 'arm', off0: rInCeil, anchor1: 'end', off1: guardPad }
      : { anchor0: 'start', off0: -guardPad, anchor1: 'arm', off1: -rInCeil },
    'arm',
    dirY
  );
  if (hTap) {
    taps.push(hTap);
  }

  const vTap = buildParametricStraightTap(
    doc,
    false,
    dirX,
    0,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    maxDim,
    dirY > 0
      ? { anchor0: 'arm', off0: rInCeil, anchor1: 'end', off1: guardPad }
      : { anchor0: 'start', off0: -guardPad, anchor1: 'arm', off1: -rInCeil },
    'arm',
    dirX
  );
  if (vTap) {
    taps.push(vTap);
  }

  return taps;
}

export function renderParametricRectOctantShells(
  doc: Document,
  mode: 'rect-2d' | 'rect-1d-x' | 'rect-1d-y',
  fixedShortDim: number,
  cornerRadius: number,
  squircleExponent: number,
  guardPad: number,
  inwardLimits: readonly number[],
  innerFadeSpans: readonly number[],
  outerFadeSpan: number
): BuiltParametricOctantTap[][] {
  const shellCount = inwardLimits.length;
  if (shellCount === 0) {
    return [];
  }
  let maxInward = 0;
  for (let s = 0; s < shellCount; s++) {
    if (inwardLimits[s] > maxInward) {
      maxInward = inwardLimits[s];
    }
  }
  if (maxInward <= 0.5) {
    return inwardLimits.map(() => []);
  }

  const cornerSpan = computeSquircleCornerSpan(
    mode === 'rect-1d-y' ? fixedShortDim : Math.max(256, cornerRadius * 4),
    mode === 'rect-1d-x' ? fixedShortDim : Math.max(256, cornerRadius * 4),
    cornerRadius,
    squircleExponent
  );
  const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, maxInward) + 2) / 2) * 2);
  const padEven = Math.max(2, Math.ceil(guardPad / 2) * 2);
  const midSpan = 4;
  const refLong = octCap * 2 + midSpan;
  const refW = mode === 'rect-1d-y' ? Math.max(2, Math.round(fixedShortDim)) : refLong;
  const refH = mode === 'rect-1d-x' ? Math.max(2, Math.round(fixedShortDim)) : refLong;
  const paddedW = refW + padEven * 2;
  const paddedH = refH + padEven * 2;
  const step = Math.max(paddedW, paddedH) > 140 ? 2 : 1;

  const stretchX = mode === 'rect-2d' || mode === 'rect-1d-x';
  const stretchY = mode === 'rect-2d' || mode === 'rect-1d-y';

  const bandLTexX = stretchX ? (padEven + octCap) / step : 0;
  const bandMTexX = stretchX ? midSpan / step : 0;
  const gridW = stretchX
    ? bandLTexX * 2 + bandMTexX
    : Math.max(4, Math.ceil(paddedW / step));
  const invStepX = stretchX ? step : paddedW / gridW;

  const bandLTexY = stretchY ? (padEven + octCap) / step : 0;
  const bandMTexY = stretchY ? midSpan / step : 0;
  const gridH = stretchY
    ? bandLTexY * 2 + bandMTexY
    : Math.max(4, Math.ceil(paddedH / step));
  const invStepY = stretchY ? step : paddedH / gridH;

  const texelCount = gridW * gridH;
  const octAlphasPerShell: Uint8Array[][] = [];
  const dummyMin = new Int32Array(8).fill(gridW);
  const dummyMax = new Int32Array(8).fill(-1);
  for (let s = 0; s < shellCount; s++) {
    const arr: Uint8Array[] = [];
    for (let k = 0; k < 8; k++) {
      arr.push(new Uint8Array(texelCount));
    }
    octAlphasPerShell.push(arr);
  }

  const invOctStep = 4 / Math.PI;
  const refCornerSpan = computeSquircleCornerSpan(
    refW,
    refH,
    cornerRadius,
    squircleExponent
  );

  for (let py = 0; py < gridH; py++) {
    const y = -padEven + (py + 0.5) * invStepY;
    const rowIdx = py * gridW;
    for (let px = 0; px < gridW; px++) {
      const x = -padEven + (px + 0.5) * invStepX;
      const sdf = evaluateSquircleSdf(
        x,
        y,
        refW,
        refH,
        refCornerSpan,
        squircleExponent
      );
      const depth = -sdf.distance;
      if (depth >= maxInward || depth <= -guardPad) {
        continue;
      }
      const nLen = Math.hypot(sdf.nx, sdf.ny);
      if (nLen < 1e-5) {
        continue;
      }
      const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
      if (wOuter <= 0.002) {
        continue;
      }
      const ang = Math.atan2(-sdf.ny, -sdf.nx);
      const oct = (((ang * invOctStep) % 8) + 8) % 8;
      const octFloor = Math.floor(oct);
      const k0 = octFloor & 7;
      const k1 = (k0 + 1) & 7;
      const f = oct - octFloor;
      const ti = rowIdx + px;

      for (let s = 0; s < shellCount; s++) {
        const inwardLim = inwardLimits[s];
        if (depth >= inwardLim) {
          continue;
        }
        const wInner = clamp((inwardLim - depth) / innerFadeSpans[s], 0, 1);
        const w = wInner * wOuter;
        if (w <= 0.002) {
          continue;
        }
        writeSequentialOctantPair(
          octAlphasPerShell[s],
          dummyMin,
          dummyMax,
          dummyMin,
          dummyMax,
          px,
          py,
          gridW * 0.5,
          gridH * 0.5,
          false,
          ti,
          k0,
          k1,
          f,
          w
        );
      }
    }
  }

  const findTightBounds = (
    buf: Uint8Array,
    rx0: number,
    ry0: number,
    rx1: number,
    ry1: number
  ): { x0: number; y0: number; x1: number; y1: number } | null => {
    let minX = rx1;
    let maxX = rx0 - 1;
    let minY = ry1;
    let maxY = ry0 - 1;
    for (let py = ry0; py < ry1; py++) {
      const row = py * gridW;
      for (let px = rx0; px < rx1; px++) {
        if (buf[row + px] > 0) {
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }
    if (maxX < minX || maxY < minY) {
      return null;
    }
    return { x0: minX, y0: minY, x1: maxX, y1: maxY };
  };

  const toAxisSpec = (
    p0: number,
    p1Excl: number,
    stretch: boolean,
    bandL: number,
    bandM: number,
    invStep: number
  ): { a0: ParametricAxisAnchor; o0: number; a1: ParametricAxisAnchor; o1: number } => {
    if (!stretch) {
      return {
        a0: 'start',
        o0: -padEven + p0 * invStep,
        a1: 'start',
        o1: -padEven + p1Excl * invStep,
      };
    }
    if (p1Excl <= bandL) {
      return {
        a0: 'start',
        o0: -padEven + p0 * step,
        a1: 'start',
        o1: -padEven + p1Excl * step,
      };
    }
    const bandRStart = bandL + bandM;
    if (p0 >= bandRStart) {
      return {
        a0: 'end',
        o0: -octCap + (p0 - bandRStart) * step,
        a1: 'end',
        o1: -octCap + (p1Excl - bandRStart) * step,
      };
    }
    if (p0 === bandL && p1Excl === bandRStart) {
      return {
        a0: 'start',
        o0: octCap,
        a1: 'end',
        o1: -octCap,
      };
    }
    // Spans from Band L through Band R (used for cardinal bboxSpec)
    return {
      a0: 'start',
      o0: -padEven + p0 * step,
      a1: 'end',
      o1: -octCap + (p1Excl - bandRStart) * step,
    };
  };

  const makeSpec = (
    px0: number,
    px1Excl: number,
    py0: number,
    py1Excl: number
  ): ParametricRectSpec => {
    const xs = toAxisSpec(px0, px1Excl, stretchX, bandLTexX, bandMTexX, invStepX);
    const ys = toAxisSpec(py0, py1Excl, stretchY, bandLTexY, bandMTexY, invStepY);
    return {
      xAnchor: xs.a0,
      xOffset: xs.o0,
      x2Anchor: xs.a1,
      x2Offset: xs.o1,
      yAnchor: ys.a0,
      yOffset: ys.o0,
      y2Anchor: ys.a1,
      y2Offset: ys.o1,
    };
  };

  const bandRStartX = bandLTexX + bandMTexX;
  const bandRStartY = bandLTexY + bandMTexY;
  const resultPerShell: BuiltParametricOctantTap[][] = [];

  for (let s = 0; s < shellCount; s++) {
    const taps: BuiltParametricOctantTap[] = [];
    for (let k = 0; k < 8; k++) {
      const buf = octAlphasPerShell[s][k];
      const dirX = -OCTANT_COS[k];
      const dirY = -OCTANT_SIN[k];
      const isHorizCardinal = k === 2 || k === 6; // bottom or top -> stretches along X
      const isVertCardinal = k === 0 || k === 4; // right or left -> stretches along Y

      if (isHorizCardinal && stretchX) {
        const yBand0 = stretchY && dirY > 0 ? bandRStartY : 0;
        const yBand1 = stretchY && dirY < 0 ? bandLTexY : gridH;
        const fullB = findTightBounds(buf, 0, yBand0, gridW, yBand1);
        if (!fullB) continue;
        const py0 = Math.max(yBand0, fullB.y0 - 1);
        const py1Excl = Math.min(yBand1, fullB.y1 + 2);
        const lx0 = Math.max(0, fullB.x0 - 1);
        const rx1Excl = Math.min(gridW, fullB.x1 + 2);
        const maskTiles: BuiltParametricMaskTile[] = [];
        const addTile = (tx0: number, tx1Excl: number): void => {
          const c = extractAlphaSubCanvas(doc, buf, gridW, tx0, py0, tx1Excl - tx0, py1Excl - py0);
          if (c) {
            maskTiles.push({ canvas: c, spec: makeSpec(tx0, tx1Excl, py0, py1Excl) });
          }
        };
        if (lx0 < bandLTexX) addTile(lx0, bandLTexX);
        addTile(bandLTexX, bandRStartX);
        if (rx1Excl > bandRStartX) addTile(bandRStartX, rx1Excl);
        if (maskTiles.length > 0) {
          taps.push({
            octant: k,
            dirX,
            dirY,
            bboxSpec: makeSpec(lx0, rx1Excl, py0, py1Excl),
            maskTiles,
          });
        }
      } else if (isVertCardinal && stretchY) {
        const xBand0 = stretchX && dirX > 0 ? bandRStartX : 0;
        const xBand1 = stretchX && dirX < 0 ? bandLTexX : gridW;
        const fullB = findTightBounds(buf, xBand0, 0, xBand1, gridH);
        if (!fullB) continue;
        const px0 = Math.max(xBand0, fullB.x0 - 1);
        const px1Excl = Math.min(xBand1, fullB.x1 + 2);
        const ty0 = Math.max(0, fullB.y0 - 1);
        const by1Excl = Math.min(gridH, fullB.y1 + 2);
        const maskTiles: BuiltParametricMaskTile[] = [];
        const addTile = (tyA: number, tyBExcl: number): void => {
          const c = extractAlphaSubCanvas(doc, buf, gridW, px0, tyA, px1Excl - px0, tyBExcl - tyA);
          if (c) {
            maskTiles.push({ canvas: c, spec: makeSpec(px0, px1Excl, tyA, tyBExcl) });
          }
        };
        if (ty0 < bandLTexY) addTile(ty0, bandLTexY);
        addTile(bandLTexY, bandRStartY);
        if (by1Excl > bandRStartY) addTile(bandRStartY, by1Excl);
        if (maskTiles.length > 0) {
          taps.push({
            octant: k,
            dirX,
            dirY,
            bboxSpec: makeSpec(px0, px1Excl, ty0, by1Excl),
            maskTiles,
          });
        }
      } else {
        // Single-corner diagonal octant (1,3,5,7) or non-stretched short-axis cardinal octant
        let xBand0 = 0;
        let xBand1 = gridW;
        let yBand0 = 0;
        let yBand1 = gridH;
        if (stretchX) {
          if (dirX > 0) xBand0 = bandRStartX;
          else if (dirX < 0) xBand1 = bandLTexX;
        }
        if (stretchY) {
          if (dirY > 0) yBand0 = bandRStartY;
          else if (dirY < 0) yBand1 = bandLTexY;
        }
        const b = findTightBounds(buf, xBand0, yBand0, xBand1, yBand1);
        if (!b) continue;
        const px0 = Math.max(xBand0, b.x0 - 1);
        const px1Excl = Math.min(xBand1, b.x1 + 2);
        const py0 = Math.max(yBand0, b.y0 - 1);
        const py1Excl = Math.min(yBand1, b.y1 + 2);
        const c = extractAlphaSubCanvas(doc, buf, gridW, px0, py0, px1Excl - px0, py1Excl - py0);
        if (c) {
          const spec = makeSpec(px0, px1Excl, py0, py1Excl);
          taps.push({
            octant: k,
            dirX,
            dirY,
            bboxSpec: spec,
            maskTiles: [{ canvas: c, spec }],
          });
        }
      }
    }
    resultPerShell.push(taps);
  }

  return resultPerShell;
}
