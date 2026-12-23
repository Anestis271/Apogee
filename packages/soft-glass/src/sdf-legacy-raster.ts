/**
 * Legacy exact-box SDF PNG rasterizers for Soft Glass filters (displacement, GPU
 * octant shells, rim lensing, disjoint rim/specular tiles, and Valve-SDF clip masks).
 */

import type { SoftGlassShape } from './types';
import {
  BLUE_NOISE_SIZE,
  CLIP_SDF_ZERO_LEVEL,
  MAX_CLIP_SDF_DIM,
  MAX_DISP_MAP_DIM,
  MAX_GPU_REFRACT_DIM,
  MAX_POST_MASK_DIM,
  MAX_RIM_LENS_DIM,
  MAX_RIM_MAP_DIM,
  MAX_SPEC_MAP_DIM,
  OCTANT_COS,
  OCTANT_SIN,
  clamp,
  clampPerAxisMapDims,
  clampRefractionWeightToGlass,
  computeCornerInset,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeLightSourceVector,
  computeMinBarThickness,
  computeSquircleCornerSpan,
  createOffscreenCanvas,
  evaluateShapeSdf,
  evaluateSquircleSdf,
  fillAlphaDirectCanvas,
  resolveLPanelGeometry,
  resolveOpenEdges,
  resolveSingleClosedRectEdge,
  sanitizeDim,
  sanitizeNonNeg,
  writeSequentialOctantPair,
  type BuiltOctantTapCanvas,
  type ClipSdfMapParams,
  type DisplacementMapParams,
  type GpuRefractionMapParams,
  type RimLensingDisplacementMapParams,
  type RimLensingMapParams,
  type RimMapParams,
  type SpecularMapParams,
} from './sdf-geometry';

/**
 * Generates an unbiased 127.5-centered SDF inward-normal bevel displacement PNG map
 * with spatial blue-noise quantization across active bevel pixels.
 * - Neutral interior/hole = (128, 128, 0, 255) with B=0 so non-bevel mask is strictly 0.000
 * - R, G encode inward normal (-nx, -ny) around 127.5 with decorrelated blue-noise dither
 * - B encodes smooth bevel blend mask (0 outside glass / inside hole / deep interior)
 */
export function renderDisplacementCanvas(
  doc: Document,
  rawParams: DisplacementMapParams,
  blueNoise: Float32Array
): HTMLCanvasElement {
  const params: DisplacementMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
  };
  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_DISP_MAP_DIM
  );

  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }

  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;

  // Fill neutral interior: R=128, G=128 (zero displacement), B=0 (0% bevel mask), A=255
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128;
    data[i + 1] = 128;
    data[i + 2] = 0;
    data[i + 3] = 255;
  }

  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );
  if (bevel <= 0.1) {
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );

  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  // Fast interior skip box ONLY for simple convex rect (hollow-rect & l-panel have inner edges!)
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = bevel + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;
  const noiseMask = BLUE_NOISE_SIZE - 1;
  const effScale = params.effectiveScale ?? 60;
  const cdMargin = Math.max(0, params.chromaticDispersion ?? 0) * 0.75;
  const maxTestShiftPx = effScale * 0.5 + cdMargin + 1.5;

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowOffset = py * mapW * 4;
    const noiseRowR = (py & noiseMask) * BLUE_NOISE_SIZE;
    const noiseRowG = ((py + 17) & noiseMask) * BLUE_NOISE_SIZE;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        px = skipMaxX - 1;
        continue;
      }

      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      // Skip deep interior AND pixels well outside glass / inside hollow-rect hole (>1.5px outside)
      if (depth >= bevel || (!isSimpleRect && depth < -1.5)) {
        continue;
      }

      const u = depth <= 0 ? 0 : depth / bevel;

      // Soft Glass measured 4-edge inward convex-lens bevel decay (matches d=3..14px within +/-1.5px)
      const uEff = u <= 0.135 ? 0 : (u - 0.135) / 0.865;
      let weight = Math.exp(-5.3 * uEff) * (1 - uEff * uEff);

      if (!isSimpleRect && params.shape) {
        weight = clampRefractionWeightToGlass(
          x,
          y,
          sdf.nx,
          sdf.ny,
          weight,
          maxTestShiftPx,
          params.width,
          params.height,
          params.cornerRadius,
          params.squircleExponent,
          params.shape
        );
      }

      let bevelMask = 1;
      if (!isSimpleRect && depth < 0) {
        bevelMask = clamp(depth + 1.0, 0, 1);
      } else if (u > 0.75) {
        const t = clamp((u - 0.75) / 0.25, 0, 1);
        bevelMask = 1 - t * t * (3 - 2 * t);
      }

      const exactR = 127.5 + -sdf.nx * weight * 127.5;
      const exactG = 127.5 + -sdf.ny * weight * 127.5;
      const ditherR = blueNoise[noiseRowR + (px & noiseMask)];
      const ditherG = blueNoise[noiseRowG + ((px + 32) & noiseMask)];
      const rVal = clamp(Math.floor(exactR + ditherR), 0, 255);
      const gVal = clamp(Math.floor(exactG + ditherG), 0, 255);
      const bVal = clamp(Math.round(bevelMask * 255), 0, 255);

      const idx = rowOffset + px * 4;
      data[idx] = rVal;
      data[idx + 1] = gVal;
      data[idx + 2] = bVal;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Generates a continuous 360-degree inward normal displacement map for Branch B grazing-angle
 * caustic rim lensing (`feDisplacementMap(in="b_rim_lens_blur", in2="b_rim_lens_disp")`),
 * replacing 8-octant `feOffset+feMerge` cascades with 2 SVG primitives and zero angular seams.
 */
export function renderRimLensingDisplacementCanvas(
  doc: Document,
  rawParams: RimLensingDisplacementMapParams
): HTMLCanvasElement {
  const params: RimLensingDisplacementMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    rimInwardShift: sanitizeNonNeg(rawParams.rimInwardShift),
    rimLensingBlur: sanitizeNonNeg(rawParams.rimLensingBlur),
  };
  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_DISP_MAP_DIM
  );

  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return canvas;
  }

  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 128;
    data[i + 1] = 128;
    data[i + 2] = 0;
    data[i + 3] = 255;
  }

  const lensGeom = computeEffectiveRimLensing(
    params.width,
    params.height,
    params.rimInwardShift,
    params.rimLensingBlur,
    params.shape
  );
  if (lensGeom.effectiveShift <= 0.5) {
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  const rimW = sanitizeNonNeg(params.rimWidth ?? 2.02, 2.02);
  const haloW = sanitizeNonNeg(params.rimInnerHaloWidth ?? 3.0, 3.0);
  const rimBandSpan = Math.max(12, rimW + haloW * 2.6 + 4);
  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );

  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = rimBandSpan + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;
  const maxTestShiftPx = lensGeom.effectiveShift + 1.5;

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowOffset = py * mapW * 4;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        px = skipMaxX - 1;
        continue;
      }

      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      if (depth >= rimBandSpan || (!isSimpleRect && depth < -1.5)) {
        continue;
      }

      let weight = 1;
      if (depth > rimBandSpan * 0.72) {
        const t = clamp((depth - rimBandSpan * 0.72) / (rimBandSpan * 0.28), 0, 1);
        weight = 1 - t * t * (3 - 2 * t);
      }

      if (!isSimpleRect && params.shape) {
        weight = clampRefractionWeightToGlass(
          x,
          y,
          sdf.nx,
          sdf.ny,
          weight,
          maxTestShiftPx,
          params.width,
          params.height,
          params.cornerRadius,
          params.squircleExponent,
          params.shape
        );
      }

      const rVal = clamp(Math.round(127.5 + -sdf.nx * weight * 127.5), 0, 255);
      const gVal = clamp(Math.round(127.5 + -sdf.ny * weight * 127.5), 0, 255);
      const idx = rowOffset + px * 4;
      data[idx] = rVal;
      data[idx + 1] = gVal;
      data[idx + 2] = 255;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function buildCroppedOctantTapCanvases(
  doc: Document,
  mapW: number,
  mapH: number,
  originX: number,
  originY: number,
  invScaleX: number,
  invScaleY: number,
  shellPx: number,
  splitHalfPlanes: boolean,
  octAlphas: ReadonlyArray<Uint8Array>,
  minPxArr: Int32Array,
  maxPxArr: Int32Array,
  minPyArr: Int32Array,
  maxPyArr: Int32Array
): BuiltOctantTapCanvas[] {
  const taps: BuiltOctantTapCanvas[] = [];
  if (shellPx <= 0.05) {
    return taps;
  }

  const bucketCount = octAlphas.length;
  for (let slot = 0; slot < bucketCount; slot++) {
    if (maxPxArr[slot] < minPxArr[slot] || maxPyArr[slot] < minPyArr[slot]) {
      continue;
    }
    const k = splitHalfPlanes ? slot >> 1 : slot;
    // Pad by 1 zero-alpha border texel so Skia bilinear clamp at sub-image edges is bit-exact
    const cPx0 = Math.max(0, minPxArr[slot] - 1);
    const cPy0 = Math.max(0, minPyArr[slot] - 1);
    const cPx1 = Math.min(mapW - 1, maxPxArr[slot] + 1);
    const cPy1 = Math.min(mapH - 1, maxPyArr[slot] + 1);
    const subW = cPx1 - cPx0 + 1;
    const subH = cPy1 - cPy0 + 1;

    const canvas = createOffscreenCanvas(doc, subW, subH);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(subW, subH);
      const data = img.data;
      const src = octAlphas[slot];
      for (let sy = 0; sy < subH; sy++) {
        const srcRow = (cPy0 + sy) * mapW + cPx0;
        const dstRow = sy * subW * 4;
        for (let sx = 0; sx < subW; sx++) {
          const a = src[srcRow + sx];
          if (a > 0) {
            const p = dstRow + sx * 4;
            data[p] = 255;
            data[p + 1] = 255;
            data[p + 2] = 255;
            data[p + 3] = a;
          }
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    taps.push({
      octant: k,
      canvas,
      dx: -OCTANT_COS[k] * shellPx,
      dy: -OCTANT_SIN[k] * shellPx,
      qx: originX + cPx0 * invScaleX,
      qy: originY + cPy0 * invScaleY,
      qw: subW * invScaleX,
      qh: subH * invScaleY,
    });
  }

  return taps;
}

export interface BuiltMaskTile {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlannedMaskTile {
  x: number;
  y: number;
  width: number;
  height: number;
  mapW: number;
  mapH: number;
}

function planDisjointMaskTiles(
  width: number,
  height: number,
  cornerSpan: number,
  activeDepth: number,
  outPad: number,
  maxDim: number,
  shape: SoftGlassShape | undefined,
  squircleExponent: number
): PlannedMaskTile[] {
  const oe = resolveOpenEdges(shape);

  // 1. Open-outer-edge L-panel (e.g. Region A): 3 strictly disjoint 1:1 tiles along the interior boundary
  if (shape && shape.kind === 'l-panel' && oe.allOuter) {
    const g = resolveLPanelGeometry(
      width,
      height,
      0,
      squircleExponent,
      shape.orientation,
      shape.armWidth,
      shape.armHeight,
      shape.innerCornerRadius,
      shape.openEdges,
      shape.armWidthPx
    );
    const armX = g.flipX ? width - g.armW : g.armW;
    // Canonical l-panel is 'bottom-left' (horizontal arm at bottom y=height-armH..height).
    // flipY=true ('top-left' / 'top-right') places horizontal arm at top y=0..armH (inner edge at y=armH).
    const armY = g.flipY ? g.armH : height - g.armH;
    const rIn = g.innerFilletSpan;
    const inSpan = Math.ceil(Math.max(2, activeDepth) + 2);
    const oPad = Math.ceil(Math.max(1, outPad) + 1);

    const filletX0 = g.flipX
      ? Math.max(0, Math.floor(armX - Math.max(rIn, oPad)))
      : Math.max(0, Math.floor(armX - inSpan));
    const filletX1 = g.flipX
      ? Math.min(width, Math.ceil(armX + inSpan))
      : Math.min(width, Math.ceil(armX + Math.max(rIn, oPad)));
    const vertX0 = g.flipX
      ? Math.max(0, Math.floor(armX - oPad))
      : filletX0;
    const vertX1 = g.flipX
      ? filletX1
      : Math.min(width, Math.ceil(armX + oPad));

    const filletY0 = g.flipY
      ? Math.max(0, Math.floor(armY - inSpan))
      : Math.max(0, Math.floor(armY - Math.max(rIn, oPad)));
    const filletY1 = g.flipY
      ? Math.min(height, Math.ceil(armY + Math.max(rIn, oPad)))
      : Math.min(height, Math.ceil(armY + inSpan));
    const horizY0 = g.flipY
      ? filletY0
      : Math.max(0, Math.floor(armY - oPad));
    const horizY1 = g.flipY
      ? Math.min(height, Math.ceil(armY + oPad))
      : filletY1;

    const tiles: PlannedMaskTile[] = [];
    const fw = filletX1 - filletX0;
    const fh = filletY1 - filletY0;
    if (fw >= 0.5 && fh >= 0.5) {
      const dims = clampPerAxisMapDims(fw, fh, maxDim);
      tiles.push({ x: filletX0, y: filletY0, width: fw, height: fh, mapW: dims.mapW, mapH: dims.mapH });
    }

    const hx0 = g.flipX ? 0 : filletX1;
    const hx1 = g.flipX ? filletX0 : width;
    const hw = hx1 - hx0;
    const hh = horizY1 - horizY0;
    if (hw >= 0.5 && hh >= 0.5) {
      tiles.push({
        x: hx0,
        y: horizY0,
        width: hw,
        height: hh,
        mapW: 2,
        mapH: Math.max(2, Math.min(maxDim, Math.ceil(hh))),
      });
    }

    const vy0 = g.flipY ? filletY1 : 0;
    const vy1 = g.flipY ? height : filletY0;
    const vw = vertX1 - vertX0;
    const vh = vy1 - vy0;
    if (vw >= 0.5 && vh >= 0.5) {
      tiles.push({
        x: vertX0,
        y: vy0,
        width: vw,
        height: vh,
        mapW: Math.max(2, Math.min(maxDim, Math.ceil(vw))),
        mapH: 2,
      });
    }

    if (tiles.length > 0) {
      return tiles;
    }
  }

  // 2. Rect: 1:1 constant-axis strip when open on both ends, 3-tile cap+strip+cap when wide/tall,
  //    or 8-tile 1:1 perimeter ring when both axes exceed maxDim (e.g. 340x800 Console / Overview)
  if (!shape || shape.kind === 'rect') {
    if (oe.left && oe.right && height <= maxDim) {
      return [
        {
          x: 0,
          y: 0,
          width,
          height,
          mapW: 2,
          mapH: Math.max(2, Math.min(maxDim, Math.ceil(height))),
        },
      ];
    }
    if (oe.top && oe.bottom && width <= maxDim) {
      return [
        {
          x: 0,
          y: 0,
          width,
          height,
          mapW: Math.max(2, Math.min(maxDim, Math.ceil(width))),
          mapH: 2,
        },
      ];
    }

    const capSpan = Math.max(4, Math.ceil(cornerSpan + Math.max(2, activeDepth) + 2));
    if (width > maxDim && height <= maxDim) {
      const leftCapW = oe.left ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const rightCapW = oe.right ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const midW = width - leftCapW - rightCapW;
      if (midW >= 2) {
        const mapH = Math.max(2, Math.min(maxDim, Math.ceil(height)));
        const tiles: PlannedMaskTile[] = [];
        if (leftCapW >= 2) {
          tiles.push({ x: 0, y: 0, width: leftCapW, height, mapW: leftCapW, mapH });
        }
        tiles.push({ x: leftCapW, y: 0, width: midW, height, mapW: 2, mapH });
        if (rightCapW >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: 0,
            width: rightCapW,
            height,
            mapW: rightCapW,
            mapH,
          });
        }
        return tiles;
      }
    }

    if (height > maxDim && width <= maxDim) {
      const topCapH = oe.top ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const botCapH = oe.bottom ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const midH = height - topCapH - botCapH;
      if (midH >= 2) {
        const mapW = Math.max(2, Math.min(maxDim, Math.ceil(width)));
        const tiles: PlannedMaskTile[] = [];
        if (topCapH >= 2) {
          tiles.push({ x: 0, y: 0, width, height: topCapH, mapW, mapH: topCapH });
        }
        tiles.push({ x: 0, y: topCapH, width, height: midH, mapW, mapH: 2 });
        if (botCapH >= 2) {
          tiles.push({
            x: 0,
            y: height - botCapH,
            width,
            height: botCapH,
            mapW,
            mapH: botCapH,
          });
        }
        return tiles;
      }
    }

    if (width > maxDim && height > maxDim) {
      const leftCapW = oe.left ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const rightCapW = oe.right ? 0 : Math.min(maxDim, Math.floor(width * 0.5), capSpan);
      const topCapH = oe.top ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const botCapH = oe.bottom ? 0 : Math.min(maxDim, Math.floor(height * 0.5), capSpan);
      const midW = width - leftCapW - rightCapW;
      const midH = height - topCapH - botCapH;
      const bandDepth = Math.max(4, Math.min(maxDim, Math.ceil(Math.max(2, activeDepth) + 2)));
      if (midW >= 2 && midH >= 2) {
        const tiles: PlannedMaskTile[] = [];
        // Top row: strictly disjoint [0, leftCapW), [leftCapW, width - rightCapW), [width - rightCapW, width)
        if (leftCapW >= 2 && topCapH >= 2) {
          tiles.push({ x: 0, y: 0, width: leftCapW, height: topCapH, mapW: leftCapW, mapH: topCapH });
        }
        if (topCapH >= 2) {
          const stripH = Math.min(topCapH, bandDepth);
          tiles.push({ x: leftCapW, y: 0, width: midW, height: stripH, mapW: 2, mapH: stripH });
        }
        if (rightCapW >= 2 && topCapH >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: 0,
            width: rightCapW,
            height: topCapH,
            mapW: rightCapW,
            mapH: topCapH,
          });
        }
        // Middle row: vertical side strips strictly inside [topCapH, height - botCapH)
        if (leftCapW >= 2) {
          const stripW = Math.min(leftCapW, bandDepth);
          tiles.push({ x: 0, y: topCapH, width: stripW, height: midH, mapW: stripW, mapH: 2 });
        }
        if (rightCapW >= 2) {
          const stripW = Math.min(rightCapW, bandDepth);
          tiles.push({
            x: width - stripW,
            y: topCapH,
            width: stripW,
            height: midH,
            mapW: stripW,
            mapH: 2,
          });
        }
        // Bottom row: strictly disjoint along [height - botCapH, height)
        if (leftCapW >= 2 && botCapH >= 2) {
          tiles.push({
            x: 0,
            y: height - botCapH,
            width: leftCapW,
            height: botCapH,
            mapW: leftCapW,
            mapH: botCapH,
          });
        }
        if (botCapH >= 2) {
          const stripH = Math.min(botCapH, bandDepth);
          tiles.push({
            x: leftCapW,
            y: height - stripH,
            width: midW,
            height: stripH,
            mapW: 2,
            mapH: stripH,
          });
        }
        if (rightCapW >= 2 && botCapH >= 2) {
          tiles.push({
            x: width - rightCapW,
            y: height - botCapH,
            width: rightCapW,
            height: botCapH,
            mapW: rightCapW,
            mapH: botCapH,
          });
        }
        if (tiles.length > 0) {
          return tiles;
        }
      }
    }
  }

  // 3. Default single full-box bitmap (small rects, closed l-panel, hollow-rect)
  const { mapW, mapH } = clampPerAxisMapDims(width, height, maxDim);
  return [{ x: 0, y: 0, width, height, mapW, mapH }];
}

function buildStraightEdgeStripTap(
  doc: Document,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  horizontalStrip: boolean,
  nx: number,
  ny: number,
  edgeCoord: number,
  inwardLim: number,
  innerFadeSpan: number,
  guardPad: number,
  outerFadeSpan: number,
  shiftPx: number,
  maxDim: number
): BuiltOctantTapCanvas | null {
  if (boxW < 0.5 || boxH < 0.5 || shiftPx <= 0.05) {
    return null;
  }
  const crossSpan = horizontalStrip ? boxH : boxW;
  const crossSteps = Math.max(4, Math.min(maxDim, Math.ceil(crossSpan) + 2));
  const mapW = horizontalStrip ? 2 : crossSteps;
  const mapH = horizontalStrip ? crossSteps : 2;
  const invCross = crossSpan / Math.max(1, crossSteps - 2);
  const alphas = new Uint8Array(mapW * mapH);
  let anyNonZero = false;

  for (let i = 1; i < crossSteps - 1; i++) {
    const coord = (horizontalStrip ? boxY : boxX) + (i - 0.5) * invCross;
    const signedDist = (coord - edgeCoord) * (horizontalStrip ? ny : nx);
    const depth = -signedDist;
    if (depth >= inwardLim || depth <= -guardPad) {
      continue;
    }
    const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
    const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
    const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
    if (a > 0) {
      anyNonZero = true;
      if (horizontalStrip) {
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

  const ang = Math.atan2(-ny, -nx);
  const octant = (Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7);
  const padCoord = invCross;
  return {
    octant,
    canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas),
    dx: nx * shiftPx,
    dy: ny * shiftPx,
    qx: horizontalStrip ? boxX : boxX - padCoord,
    qy: horizontalStrip ? boxY - padCoord : boxY,
    qw: horizontalStrip ? boxW : boxW + padCoord * 2,
    qh: horizontalStrip ? boxH + padCoord * 2 : boxH,
  };
}

function buildLocalizedOpenEdgeTaps(
  doc: Document,
  width: number,
  height: number,
  cornerRadius: number,
  squircleExponent: number,
  shape: SoftGlassShape | undefined,
  guardPad: number,
  inwardLim: number,
  innerFadeSpan: number,
  outerFadeSpan: number,
  shiftPx: number,
  maxDim: number
): BuiltOctantTapCanvas[] | null {
  const singleEdge = resolveSingleClosedRectEdge(shape);
  if (singleEdge) {
    let tap: BuiltOctantTapCanvas | null = null;
    if (singleEdge === 'bottom') {
      const y0 = Math.max(-guardPad, height - inwardLim);
      const y1 = height + guardPad;
      tap = buildStraightEdgeStripTap(
        doc, -guardPad, y0, width + guardPad * 2, y1 - y0,
        true, 0, 1, height, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else if (singleEdge === 'top') {
      const y0 = -guardPad;
      const y1 = Math.min(height + guardPad, inwardLim);
      tap = buildStraightEdgeStripTap(
        doc, -guardPad, y0, width + guardPad * 2, y1 - y0,
        true, 0, -1, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else if (singleEdge === 'right') {
      const x0 = Math.max(-guardPad, width - inwardLim);
      const x1 = width + guardPad;
      tap = buildStraightEdgeStripTap(
        doc, x0, -guardPad, x1 - x0, height + guardPad * 2,
        false, 1, 0, width, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    } else {
      const x0 = -guardPad;
      const x1 = Math.min(width + guardPad, inwardLim);
      tap = buildStraightEdgeStripTap(
        doc, x0, -guardPad, x1 - x0, height + guardPad * 2,
        false, -1, 0, 0, inwardLim, innerFadeSpan, guardPad, outerFadeSpan, shiftPx, maxDim
      );
    }
    return tap ? [tap] : [];
  }

  const oe = resolveOpenEdges(shape);
  if (!shape || shape.kind !== 'l-panel' || !oe.allOuter) {
    return null;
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
  const armX = g.flipX ? width - g.armW : g.armW;
  // Canonical l-panel is 'bottom-left' (horizontal arm at bottom, inner edge y = height - armH, normal -Y).
  // flipY=true ('top-left' / 'top-right') places horizontal arm at top (inner edge y = armH, normal +Y).
  const armY = g.flipY ? g.armH : height - g.armH;
  const rIn = g.innerFilletSpan;
  const dirX = g.flipX ? -1 : 1;
  const dirY = g.flipY ? 1 : -1;

  // Fillet square spans [armX - inwardLim, armX + rIn] x [armY - inwardLim, armY + rIn] (reflected per orientation),
  // meeting the straight horizontal strip at x = armX + dirX * rIn and the straight vertical strip at y = armY + dirY * rIn.
  const fx0 = g.flipX
    ? Math.max(-guardPad, Math.floor(armX - rIn))
    : Math.max(-guardPad, Math.floor(armX - inwardLim));
  const fx1 = g.flipX
    ? Math.min(width + guardPad, Math.ceil(armX + inwardLim))
    : Math.min(width + guardPad, Math.ceil(armX + rIn));
  const fy0 = g.flipY
    ? Math.max(-guardPad, Math.floor(armY - inwardLim))
    : Math.max(-guardPad, Math.floor(armY - rIn));
  const fy1 = g.flipY
    ? Math.min(height + guardPad, Math.ceil(armY + rIn))
    : Math.min(height + guardPad, Math.ceil(armY + inwardLim));

  const taps: BuiltOctantTapCanvas[] = [];

  // 1. Localized 1:1 diagonal concave fillet tap (single diagonal octant pointing into notch: 5/7/3/1)
  const fw = fx1 - fx0;
  const fh = fy1 - fy0;
  if (fw >= 1 && fh >= 1 && shiftPx > 0.05) {
    const { mapW, mapH } = clampPerAxisMapDims(fw, fh, maxDim);
    const invScaleX = fw / mapW;
    const invScaleY = fh / mapH;
    const alphas = new Uint8Array(mapW * mapH);
    let anyNonZero = false;
    for (let py = 0; py < mapH; py++) {
      const y = fy0 + (py + 0.5) * invScaleY;
      const rowIdx = py * mapW;
      for (let px = 0; px < mapW; px++) {
        const x = fx0 + (px + 0.5) * invScaleX;
        const sdf = evaluateShapeSdf(
          x,
          y,
          width,
          height,
          cornerRadius,
          squircleExponent,
          shape
        );
        const depth = -sdf.distance;
        if (depth >= inwardLim || depth <= -guardPad) {
          continue;
        }
        const wInner = clamp((inwardLim - depth) / innerFadeSpan, 0, 1);
        const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
        const a = clamp(Math.round(wInner * wOuter * 255), 0, 255);
        if (a > 0) {
          alphas[rowIdx + px] = a;
          anyNonZero = true;
        }
      }
    }
    if (anyNonZero) {
      const nxDiag = dirX * Math.SQRT1_2;
      const nyDiag = dirY * Math.SQRT1_2;
      const ang = Math.atan2(-nyDiag, -nxDiag);
      const octant = Math.round((((ang * (4 / Math.PI)) % 8) + 8) % 8) & 7;
      taps.push({
        octant,
        canvas: fillAlphaDirectCanvas(doc, mapW, mapH, alphas),
        dx: nxDiag * shiftPx,
        dy: nyDiag * shiftPx,
        qx: fx0,
        qy: fy0,
        qw: fw,
        qh: fh,
      });
    }
  }

  // 2. Horizontal inner edge straight strip (strictly beyond fillet X, with full guardPad across depth=0)
  const hx0 = g.flipX ? -guardPad : fx1;
  const hx1 = g.flipX ? fx0 : width + guardPad;
  const hy0 = g.flipY
    ? Math.max(-guardPad, armY - inwardLim)
    : Math.max(-guardPad, armY - guardPad);
  const hy1 = g.flipY
    ? Math.min(height + guardPad, armY + guardPad)
    : Math.min(height + guardPad, armY + inwardLim);
  const hTap = buildStraightEdgeStripTap(
    doc,
    hx0,
    hy0,
    hx1 - hx0,
    hy1 - hy0,
    true,
    0,
    dirY,
    armY,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    shiftPx,
    maxDim
  );
  if (hTap) {
    taps.push(hTap);
  }

  // 3. Vertical inner edge straight strip (strictly beyond fillet Y, with full guardPad across depth=0)
  const vx0 = g.flipX
    ? Math.max(-guardPad, armX - guardPad)
    : Math.max(-guardPad, armX - inwardLim);
  const vx1 = g.flipX
    ? Math.min(width + guardPad, armX + inwardLim)
    : Math.min(width + guardPad, armX + guardPad);
  const vy0 = g.flipY ? fy1 : -guardPad;
  const vy1 = g.flipY ? height + guardPad : fy0;
  const vTap = buildStraightEdgeStripTap(
    doc,
    vx0,
    vy0,
    vx1 - vx0,
    vy1 - vy0,
    false,
    dirX,
    0,
    armX,
    inwardLim,
    innerFadeSpan,
    guardPad,
    outerFadeSpan,
    shiftPx,
    maxDim
  );
  if (vTap) {
    taps.push(vTap);
  }

  return taps;
}

export interface BuiltGpuRefractionShell {
  shiftPx: number;
  taps: BuiltOctantTapCanvas[];
  postMaskTiles: BuiltMaskTile[];
}

/**
 * Generates undiluted multi-shell (1..4 shells) tight-bbox-cropped alpha-direct
 * (RGB=255, weight in Alpha) 8-octant leaf `<feMerge>` refraction tap canvases +
 * isolated post-blur bevel masks (`gpm_s*`).
 *
 * Key physics:
 * - Pre-blur octant wedges extend inward past each shell's post-blur active zone
 *   by the blur support margin (`blurMargin`), preventing `feGaussianBlur` from
 *   diluting the refracted bevel with unshifted interior `SourceGraphic`.
 * - Up to 4 logarithmically spaced shells (`0.20 / 0.45 / 0.74 / 1.00 * maxShift`)
 *   reproduce Soft Glass's steep continuous inward bevel refraction curve with
 *   0 CPU `feDisplacementMap`s and 0 post-blur `feOffset`s.
 */
export function renderGpuRefractionCanvases(
  doc: Document,
  rawParams: GpuRefractionMapParams
): {
  shells: BuiltGpuRefractionShell[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
} {
  const params: GpuRefractionMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    guardPad: sanitizeNonNeg(rawParams.guardPad),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
    effectiveScale: sanitizeNonNeg(rawParams.effectiveScale),
    chromaticDispersion: sanitizeNonNeg(rawParams.chromaticDispersion),
  };
  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const guardPad = Math.max(0, Math.round(params.guardPad));
  const paddedWidth = params.width + guardPad * 2;
  const paddedHeight = params.height + guardPad * 2;

  const rawBaseShift =
    Math.max(0, params.effectiveScale * 0.5) +
    Math.max(0, params.chromaticDispersion) * 0.75;
  const maxAllowedRectShift = Math.min(params.width, params.height) * 0.47;
  const maxShift = isSimpleRect
    ? Math.min(maxAllowedRectShift, rawBaseShift * 1.24)
    : rawBaseShift * 1.24;

  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );

  if (bevel <= 0.1 || maxShift <= 0.05) {
    return {
      shells: [],
      paddedWidth,
      paddedHeight,
      guardPad,
    };
  }

  let candidateShifts: number[];
  if (maxShift <= 28) {
    candidateShifts = [maxShift];
  } else if (maxShift <= 54) {
    candidateShifts = [maxShift * 0.42, maxShift];
  } else if (maxShift <= 84) {
    candidateShifts = [maxShift * 0.26, maxShift * 0.6, maxShift];
  } else {
    // 4-shell exact Soft Glass bevel stops (~24 / 54 / 88 / 119px at default 119px shift):
    // lands directly on inner slope, d=5..6 bright ridge, d=4 concave valley, and d=2..3 outer bevel
    candidateShifts = [
      maxShift * 0.2,
      maxShift * 0.45,
      maxShift * 0.74,
      maxShift,
    ];
  }

  const shellCount = candidateShifts.length;
  const minDim = Math.max(1, Math.min(params.width, params.height));
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const maxSafeWedge = Math.min(
    76,
    isSimpleRect
      ? 0.46 * minDim
      : oe.any
        ? 0.44 * minBar
        : Math.min(0.46 * minDim, 0.44 * minBar)
  );
  const blurMargin = Math.min(44, Math.max(14, guardPad - 4));

  const preInwardLimits: number[] = [];
  const innerFadeSpans: number[] = [];
  let maxPreWedge = bevel;
  for (let s = 0; s < shellCount; s++) {
    let postMaxDepth = bevel;
    if (s > 0) {
      const prevRatio = clamp(candidateShifts[s - 1] / Math.max(0.1, maxShift), 0.01, 0.99);
      const uEffMax = clamp(-Math.log(prevRatio) / 5.3, 0, 1);
      postMaxDepth = bevel * (0.135 + 0.865 * uEffMax) + 2.0;
    }
    const inwardLim = Math.max(
      Math.min(bevel, maxSafeWedge),
      Math.min(maxSafeWedge, postMaxDepth + blurMargin)
    );
    preInwardLimits.push(inwardLim);
    innerFadeSpans.push(Math.min(12, Math.max(2.5, inwardLim * 0.28)));
    if (inwardLim > maxPreWedge) {
      maxPreWedge = inwardLim;
    }
  }

  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));

  const activeShellCandidates: Array<{
    shiftPx: number;
    taps: BuiltOctantTapCanvas[];
  }> = [];

  // Fast localized 1:1 tap builder for open-outer L-panel (Region A) and single-closed-edge rect (collapsed topbar)
  const useLocalizedOpenTaps =
    (params.shape?.kind === 'l-panel' && oe.allOuter) ||
    resolveSingleClosedRectEdge(params.shape) !== null;

  if (useLocalizedOpenTaps) {
    for (let s = 0; s < shellCount; s++) {
      const locTaps = buildLocalizedOpenEdgeTaps(
        doc,
        params.width,
        params.height,
        params.cornerRadius,
        params.squircleExponent,
        params.shape,
        guardPad,
        preInwardLimits[s],
        innerFadeSpans[s],
        outerFadeSpan,
        candidateShifts[s],
        MAX_GPU_REFRACT_DIM
      );
      if (locTaps && locTaps.length > 0) {
        activeShellCandidates.push({
          shiftPx: candidateShifts[s],
          taps: locTaps,
        });
      }
    }
  } else {
    const { mapW, mapH } = clampPerAxisMapDims(
      paddedWidth,
      paddedHeight,
      MAX_GPU_REFRACT_DIM
    );
    const texelCount = mapW * mapH;
    const invScaleX = paddedWidth / mapW;
    const invScaleY = paddedHeight / mapH;

    // Split !isSimpleRect octants into 2 disjoint half-planes (16 buckets) so opposite outer vs
    // inner hole/arm walls get tight separate strip bboxes instead of bridging across the hole!
    const splitHalfPlanes = !isSimpleRect;
    const bucketCount = splitHalfPlanes ? 16 : 8;
    const halfMapW = mapW * 0.5;
    const halfMapH = mapH * 0.5;

    const octAlphasPerShell: Uint8Array[][] = [];
    const minPxPerShell: Int32Array[] = [];
    const maxPxPerShell: Int32Array[] = [];
    const minPyPerShell: Int32Array[] = [];
    const maxPyPerShell: Int32Array[] = [];

    for (let s = 0; s < shellCount; s++) {
      const octAlphas: Uint8Array[] = [];
      for (let slot = 0; slot < bucketCount; slot++) {
        octAlphas.push(new Uint8Array(texelCount));
      }
      octAlphasPerShell.push(octAlphas);
      minPxPerShell.push(new Int32Array(bucketCount).fill(mapW));
      maxPxPerShell.push(new Int32Array(bucketCount).fill(-1));
      minPyPerShell.push(new Int32Array(bucketCount).fill(mapH));
      maxPyPerShell.push(new Int32Array(bucketCount).fill(-1));
    }

    const activeSpan = guardPad + maxPreWedge + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = mapH - activeMarginY;
    const canSkipInterior =
      isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    const invOctStep = 4 / Math.PI;

    for (let py = 0; py < mapH; py++) {
      const y = -guardPad + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowIdx = py * mapW;

      for (let px = 0; px < mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = -guardPad + (px + 0.5) * invScaleX;
        const outerSdf = evaluateSquircleSdf(
          x,
          y,
          params.width,
          params.height,
          cornerSpan,
          params.squircleExponent
        );
        const sdf = isSimpleRect
          ? outerSdf
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        if (depth >= maxPreWedge || depth <= -guardPad) {
          continue;
        }

        // For hollow-rect / closed l-panel, do NOT shift inside internal holes/notches
        const isInternalCutout =
          !isSimpleRect && outerSdf.distance < -2.0 && depth < -1.5;
        if (isInternalCutout) {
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

        const checkX =
          !isSimpleRect && depth < 0
            ? clamp(x - sdf.nx * sdf.distance, 2, params.width - 2)
            : x;
        const checkY =
          !isSimpleRect && depth < 0
            ? clamp(y - sdf.ny * sdf.distance, 2, params.height - 2)
            : y;
        const holeEdgeFade =
          !isSimpleRect && depth < -1.0 && outerSdf.distance <= 0
            ? clamp((depth + 3.0) * 0.5, 0, 1)
            : 1;

        for (let s = 0; s < shellCount; s++) {
          const inwardLim = preInwardLimits[s];
          if (depth >= inwardLim) {
            continue;
          }
          const wInner = clamp((inwardLim - depth) / innerFadeSpans[s], 0, 1);
          let w = wInner * wOuter * holeEdgeFade;
          if (!isSimpleRect && params.shape && w > 0.002) {
            w = clampRefractionWeightToGlass(
              checkX,
              checkY,
              sdf.nx,
              sdf.ny,
              w,
              candidateShifts[s] + 1.5,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
          }
          if (w <= 0.002) {
            continue;
          }

          writeSequentialOctantPair(
            octAlphasPerShell[s],
            minPxPerShell[s],
            maxPxPerShell[s],
            minPyPerShell[s],
            maxPyPerShell[s],
            px,
            py,
            halfMapW,
            halfMapH,
            splitHalfPlanes,
            ti,
            k0,
            k1,
            f,
            w
          );
        }
      }
    }

    for (let s = 0; s < shellCount; s++) {
      const taps = buildCroppedOctantTapCanvases(
        doc,
        mapW,
        mapH,
        -guardPad,
        -guardPad,
        invScaleX,
        invScaleY,
        candidateShifts[s],
        splitHalfPlanes,
        octAlphasPerShell[s],
        minPxPerShell[s],
        maxPxPerShell[s],
        minPyPerShell[s],
        maxPyPerShell[s]
      );
      if (taps.length > 0) {
        activeShellCandidates.push({
          shiftPx: candidateShifts[s],
          taps,
        });
      }
    }
  }

  if (activeShellCandidates.length === 0) {
    return {
      shells: [],
      paddedWidth,
      paddedHeight,
      guardPad,
    };
  }

  // Post-blur bevel isolation masks over [0, 0, width, height] using exact 1:1 disjoint edge tiles
  // when wide/tall or open-outer L-panel (all tiles <= MAX_POST_MASK_DIM = 256)
  const activeCount = activeShellCandidates.length;
  const plannedTiles = planDisjointMaskTiles(
    params.width,
    params.height,
    cornerSpan,
    bevel,
    2,
    MAX_POST_MASK_DIM,
    params.shape,
    params.squircleExponent
  );
  const prevShifts: number[] = [];
  const invShiftSpans: number[] = [];
  const shellTiles: BuiltMaskTile[][] = [];
  const postMaskAny: boolean[] = [];

  for (let s = 0; s < activeCount; s++) {
    const prevS = s === 0 ? 0 : activeShellCandidates[s - 1].shiftPx;
    prevShifts.push(prevS);
    invShiftSpans.push(
      1 / Math.max(0.1, activeShellCandidates[s].shiftPx - prevS)
    );
    shellTiles.push([]);
    postMaskAny.push(false);
  }

  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const tileAlphas: Uint8Array[] = [];
    const tileHasData: boolean[] = [];
    for (let s = 0; s < activeCount; s++) {
      tileAlphas.push(new Uint8Array(tile.mapW * tile.mapH));
      tileHasData.push(false);
    }

    const invMaskX = tile.width / tile.mapW;
    const invMaskY = tile.height / tile.mapH;
    const maskActiveSpan = bevel + cornerInset + 3;
    const maskActiveMarginX = Math.ceil(maskActiveSpan / invMaskX);
    const maskActiveMarginY = Math.ceil(maskActiveSpan / invMaskY);
    const sMinX = maskActiveMarginX;
    const sMaxX = tile.mapW - maskActiveMarginX;
    const sMinY = maskActiveMarginY;
    const sMaxY = tile.mapH - maskActiveMarginY;
    const canSkipMask =
      singleFullBox && isSimpleRect && sMaxX > sMinX && sMaxY > sMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invMaskY;
      const rowSkip = canSkipMask && py >= sMinY && py < sMaxY;
      const rowIdx = py * tile.mapW;
      for (let px = 0; px < tile.mapW; px++) {
        if (rowSkip && px === sMinX) {
          px = sMaxX - 1;
          continue;
        }
        const x = tile.x + (px + 0.5) * invMaskX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
        const depth = -sdf.distance;
        if (depth >= bevel || (!isSimpleRect && depth < -1.2)) {
          continue;
        }
        const u0 = depth <= 0 ? 0 : depth / bevel;
        const uEff0 = u0 <= 0.135 ? 0 : (u0 - 0.135) / 0.865;
        const wTotal = Math.exp(-5.3 * uEff0) * (1 - uEff0 * uEff0);
        const desiredShift = wTotal * maxShift;
        const edgeFade = !isSimpleRect && depth < 0 ? clamp(depth + 1.1, 0, 1) : 1;

        for (let s = 0; s < activeCount; s++) {
          const rawPm =
            clamp((desiredShift - prevShifts[s]) * invShiftSpans[s], 0, 1) *
            edgeFade;
          if (rawPm <= 0.002) {
            continue;
          }
          let pm = rawPm;
          if (!isSimpleRect && params.shape && !useLocalizedOpenTaps) {
            pm = clampRefractionWeightToGlass(
              x,
              y,
              sdf.nx,
              sdf.ny,
              pm,
              activeShellCandidates[s].shiftPx + 1.5,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );
          }
          const byteVal = clamp(Math.round(pm * 255), 0, 255);
          if (byteVal > 0) {
            tileAlphas[s][rowIdx + px] = byteVal;
            tileHasData[s] = true;
            postMaskAny[s] = true;
          }
        }
      }
    }

    for (let s = 0; s < activeCount; s++) {
      if (tileHasData[s] || singleFullBox) {
        shellTiles[s].push({
          canvas: fillAlphaDirectCanvas(doc, tile.mapW, tile.mapH, tileAlphas[s]),
          x: tile.x,
          y: tile.y,
          width: tile.width,
          height: tile.height,
        });
      }
    }
  }

  const builtShells: BuiltGpuRefractionShell[] = [];
  for (let s = 0; s < activeCount; s++) {
    if (!postMaskAny[s] || shellTiles[s].length === 0) {
      continue;
    }
    builtShells.push({
      shiftPx: activeShellCandidates[s].shiftPx,
      taps: activeShellCandidates[s].taps,
      postMaskTiles: shellTiles[s],
    });
  }

  return {
    shells: builtShells,
    paddedWidth,
    paddedHeight,
    guardPad,
  };
}

/**
 * Generates wide pre-blur grazing-angle inward rim lensing octant tap canvases
 * (`p - effectiveShift * n`) over `depth in [-padRimLens, wedgeInwardLimit]` capped at
 * `MAX_RIM_LENS_DIM = 84` so `feGaussianBlur(effectiveLensBlur)` runs AFTER leaf `<feMerge>`
 * with 0 post-blur `feOffset`s and >95% undiluted lensed texel coverage!
 */
export function renderRimLensingCanvases(
  doc: Document,
  rawParams: RimLensingMapParams
): {
  taps: BuiltOctantTapCanvas[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  effectiveShift: number;
  effectiveLensBlur: number;
} {
  const params: RimLensingMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    rimInwardShift: sanitizeNonNeg(rawParams.rimInwardShift),
    rimLensingBlur: sanitizeNonNeg(rawParams.rimLensingBlur, 2),
  };
  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const geom = computeEffectiveRimLensing(
    params.width,
    params.height,
    params.rimInwardShift,
    params.rimLensingBlur,
    params.shape
  );
  const guardPad = geom.padRimLens;
  const paddedWidth = params.width + guardPad * 2;
  const paddedHeight = params.height + guardPad * 2;

  if (geom.effectiveShift <= 0.5 || geom.wedgeInwardLimit <= 0.5) {
    return {
      taps: [],
      paddedWidth,
      paddedHeight,
      guardPad,
      effectiveShift: geom.effectiveShift,
      effectiveLensBlur: geom.effectiveLensBlur,
    };
  }

  const innerFadeSpan = Math.min(
    12,
    Math.max(2, geom.wedgeInwardLimit * 0.35)
  );
  const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));

  const localizedTaps = buildLocalizedOpenEdgeTaps(
    doc,
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent,
    params.shape,
    guardPad,
    geom.wedgeInwardLimit,
    innerFadeSpan,
    outerFadeSpan,
    geom.effectiveShift,
    MAX_RIM_LENS_DIM
  );
  if (localizedTaps !== null) {
    return {
      taps: localizedTaps,
      paddedWidth,
      paddedHeight,
      guardPad,
      effectiveShift: geom.effectiveShift,
      effectiveLensBlur: geom.effectiveLensBlur,
    };
  }

  const { mapW, mapH } = clampPerAxisMapDims(
    paddedWidth,
    paddedHeight,
    MAX_RIM_LENS_DIM
  );
  const texelCount = mapW * mapH;
  const invScaleX = paddedWidth / mapW;
  const invScaleY = paddedHeight / mapH;

  const splitHalfPlanes = !isSimpleRect;
  const bucketCount = splitHalfPlanes ? 16 : 8;
  const halfMapW = mapW * 0.5;
  const halfMapH = mapH * 0.5;

  const octAlphas: Uint8Array[] = [];
  const minPx = new Int32Array(bucketCount).fill(mapW);
  const maxPx = new Int32Array(bucketCount).fill(-1);
  const minPy = new Int32Array(bucketCount).fill(mapH);
  const maxPy = new Int32Array(bucketCount).fill(-1);

  for (let slot = 0; slot < bucketCount; slot++) {
    octAlphas.push(new Uint8Array(texelCount));
  }

  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = guardPad + geom.wedgeInwardLimit + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

  const invOctStep = 4 / Math.PI;

  for (let py = 0; py < mapH; py++) {
    const y = -guardPad + (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowIdx = py * mapW;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        px = skipMaxX - 1;
        continue;
      }

      const x = -guardPad + (px + 0.5) * invScaleX;
      const outerSdf = evaluateSquircleSdf(
        x,
        y,
        params.width,
        params.height,
        cornerSpan,
        params.squircleExponent
      );
      const sdf = isSimpleRect
        ? outerSdf
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      if (depth >= geom.wedgeInwardLimit || depth <= -guardPad) {
        continue;
      }

      // Skip internal holes / notches on hollow-rect & l-panel
      const isInternalCutout =
        !isSimpleRect && outerSdf.distance < -2.0 && depth < -1.5;
      if (isInternalCutout) {
        continue;
      }

      const nLen = Math.hypot(sdf.nx, sdf.ny);
      if (nLen < 1e-5) {
        continue;
      }

      const wInner = clamp(
        (geom.wedgeInwardLimit - depth) / innerFadeSpan,
        0,
        1
      );
      const wOuter = clamp((depth + guardPad) / outerFadeSpan, 0, 1);
      let w = wInner * wOuter;

      if (!isSimpleRect && params.shape && w > 0.002) {
        const checkX =
          depth < 0 ? clamp(x - sdf.nx * sdf.distance, 2, params.width - 2) : x;
        const checkY =
          depth < 0 ? clamp(y - sdf.ny * sdf.distance, 2, params.height - 2) : y;
        w = clampRefractionWeightToGlass(
          checkX,
          checkY,
          sdf.nx,
          sdf.ny,
          w,
          geom.effectiveShift + 1.5,
          params.width,
          params.height,
          params.cornerRadius,
          params.squircleExponent,
          params.shape
        );
        if (outerSdf.distance < -2.0 && depth < 0) {
          w *= clamp((depth + 1.5) / 1.5, 0, 1);
        }
      }

      if (w <= 0.002) {
        continue;
      }

      const ang = Math.atan2(-sdf.ny, -sdf.nx);
      const oct = (((ang * invOctStep) % 8) + 8) % 8;
      const octFloor = Math.floor(oct);
      const k0 = octFloor & 7;
      const k1 = (k0 + 1) & 7;
      const f = oct - octFloor;

      writeSequentialOctantPair(
        octAlphas,
        minPx,
        maxPx,
        minPy,
        maxPy,
        px,
        py,
        halfMapW,
        halfMapH,
        splitHalfPlanes,
        rowIdx + px,
        k0,
        k1,
        f,
        w
      );
    }
  }

  const taps = buildCroppedOctantTapCanvases(
    doc,
    mapW,
    mapH,
    -guardPad,
    -guardPad,
    invScaleX,
    invScaleY,
    geom.effectiveShift,
    splitHalfPlanes,
    octAlphas,
    minPx,
    maxPx,
    minPy,
    maxPy
  );

  return {
    taps,
    paddedWidth,
    paddedHeight,
    guardPad,
    effectiveShift: geom.effectiveShift,
    effectiveLensBlur: geom.effectiveLensBlur,
  };
}

/**
 * Generates disjoint 1:1 SDF Rim Mask PNG tiles (white RGB, optical rim intensity in Alpha)
 * for `rect`, `hollow-rect`, and `l-panel` (including open-outer-edge Region A).
 */
export function renderRimMaskTiles(doc: Document, rawParams: RimMapParams): BuiltMaskTile[] {
  const params: RimMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };

  const rimW = Math.max(0, params.rimWidth);
  const haloW = Math.max(0, params.rimInnerHaloWidth);
  const maxDepth = rimW + haloW * 2.6 + 2.0;

  if (rimW <= 0.02 && haloW <= 0.05) {
    const emptyCanvas = createOffscreenCanvas(doc, 2, 2);
    const ctx = emptyCanvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(ctx.createImageData(2, 2), 0, 0);
    }
    return [{ canvas: emptyCanvas, x: 0, y: 0, width: params.width, height: params.height }];
  }

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const { lx, ly } = computeLightSourceVector(params.rimDirectionalAngle);
  const bias = clamp(params.rimDirectionalBias, 0, 1);
  const dilateOuter = params.dilateOuterEdge !== false;
  const haloDecay = Math.max(0.5, haloW * 0.44);
  const haloCutoff = rimW + haloW * 2.6;
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);

  const plannedTiles =
    params.singleTexture && params.width <= 1400 && params.height <= 1400
      ? [
          {
            x: 0,
            y: 0,
            width: params.width,
            height: params.height,
            mapW: Math.max(2, Math.round(params.width)),
            mapH: Math.max(2, Math.round(params.height)),
          },
        ]
      : planDisjointMaskTiles(
          params.width,
          params.height,
          cornerSpan,
          maxDepth,
          dilateOuter ? 4 : 2,
          MAX_RIM_MAP_DIM,
          params.shape,
          params.squircleExponent
        );
  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  const built: BuiltMaskTile[] = [];

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const canvas = createOffscreenCanvas(doc, tile.mapW, tile.mapH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
      continue;
    }

    const img = ctx.createImageData(tile.mapW, tile.mapH);
    const data = img.data;
    const invScaleX = tile.width / tile.mapW;
    const invScaleY = tile.height / tile.mapH;
    const effEdgeInvScale =
      tile.mapW === 2 && tile.width > 4
        ? invScaleY
        : tile.mapH === 2 && tile.height > 4
          ? invScaleX
          : Math.max(invScaleX, invScaleY);
    const dilateMargin = Math.max(3.5, 2.5 * effEdgeInvScale);

    const activeSpan =
      Math.max(maxDepth, dilateOuter ? dilateMargin : 1.5) + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = tile.mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = tile.mapH - activeMarginY;
    const canSkipInterior =
      singleFullBox && isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowOffset = py * tile.mapW * 4;

      for (let px = 0; px < tile.mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = tile.x + (px + 0.5) * invScaleX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        const minDepth = dilateOuter ? -dilateMargin : -1.35;
        if (depth < minDepth || depth > maxDepth) {
          continue;
        }

        const outerFade = dilateOuter
          ? clamp(depth + dilateMargin, 0, 1)
          : clamp(depth + 1.3, 0, 1);
        if (outerFade <= 0.001) {
          continue;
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
          continue;
        }

        const dot = sdf.nx * lx + sdf.ny * ly;
        const pos = dot > 0 ? dot : 0;
        const neg = dot < 0 ? -dot : 0;
        const directionalProfile = clamp(
          0.25 + 0.75 * (Math.pow(pos, 1.75) + 0.78 * Math.pow(neg, 1.65)),
          0,
          1
        );
        const dirWeight = 1 - bias + bias * directionalProfile;

        const finalAlpha = clamp(outerFade * radialAlpha * dirWeight, 0, 1);
        const aByte = Math.round(finalAlpha * 255);
        if (aByte === 0) {
          continue;
        }

        const idx = rowOffset + px * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = aByte;
      }
    }

    ctx.putImageData(img, 0, 0);
    built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
  }

  return built;
}

/**
 * Generates disjoint 1:1 directional specular sheen mask PNG tiles concentrated on the
 * outermost chamfer along the primary light axis across all supported shapes.
 */
export function renderSpecularMaskTiles(
  doc: Document,
  rawParams: SpecularMapParams
): BuiltMaskTile[] {
  const params: SpecularMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };

  const specPeak = Math.min(1.16, Math.max(0.85, params.rimWidth * 0.51));
  const sigmaOut = 0.55;
  const sigmaIn = Math.max(0.42, params.rimWidth * 0.43);
  const maxDepth = specPeak + sigmaIn * 3.6 + 1.5;

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const { lx, ly } = computeLightSourceVector(params.rimDirectionalAngle);
  const bias = clamp(params.rimDirectionalBias, 0, 1);
  const dilateOuter = params.dilateOuterEdge !== false;
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);

  const plannedTiles =
    params.singleTexture && params.width <= 1400 && params.height <= 1400
      ? [
          {
            x: 0,
            y: 0,
            width: params.width,
            height: params.height,
            mapW: Math.max(2, Math.round(params.width)),
            mapH: Math.max(2, Math.round(params.height)),
          },
        ]
      : planDisjointMaskTiles(
          params.width,
          params.height,
          cornerSpan,
          maxDepth,
          dilateOuter ? 4 : 1,
          MAX_SPEC_MAP_DIM,
          params.shape,
          params.squircleExponent
        );
  const singleFullBox =
    plannedTiles.length === 1 &&
    plannedTiles[0].x === 0 &&
    plannedTiles[0].y === 0 &&
    plannedTiles[0].width === params.width &&
    plannedTiles[0].height === params.height;

  const built: BuiltMaskTile[] = [];

  for (let tIdx = 0; tIdx < plannedTiles.length; tIdx++) {
    const tile = plannedTiles[tIdx];
    const canvas = createOffscreenCanvas(doc, tile.mapW, tile.mapH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
      continue;
    }

    const img = ctx.createImageData(tile.mapW, tile.mapH);
    const data = img.data;
    const invScaleX = tile.width / tile.mapW;
    const invScaleY = tile.height / tile.mapH;
    const effEdgeInvScale =
      tile.mapW === 2 && tile.width > 4
        ? invScaleY
        : tile.mapH === 2 && tile.height > 4
          ? invScaleX
          : Math.max(invScaleX, invScaleY);
    const dilateMargin = Math.max(3.5, 2.5 * effEdgeInvScale);

    const activeSpan =
      Math.max(maxDepth, dilateOuter ? dilateMargin : 1.0) + cornerInset + 3;
    const activeMarginX = Math.ceil(activeSpan / invScaleX);
    const activeMarginY = Math.ceil(activeSpan / invScaleY);
    const skipMinX = activeMarginX;
    const skipMaxX = tile.mapW - activeMarginX;
    const skipMinY = activeMarginY;
    const skipMaxY = tile.mapH - activeMarginY;
    const canSkipInterior =
      singleFullBox && isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

    for (let py = 0; py < tile.mapH; py++) {
      const y = tile.y + (py + 0.5) * invScaleY;
      const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
      const rowOffset = py * tile.mapW * 4;

      for (let px = 0; px < tile.mapW; px++) {
        if (rowInSkipBand && px === skipMinX) {
          px = skipMaxX - 1;
          continue;
        }

        const x = tile.x + (px + 0.5) * invScaleX;
        const sdf = isSimpleRect
          ? evaluateSquircleSdf(
              x,
              y,
              params.width,
              params.height,
              cornerSpan,
              params.squircleExponent
            )
          : evaluateShapeSdf(
              x,
              y,
              params.width,
              params.height,
              params.cornerRadius,
              params.squircleExponent,
              params.shape
            );

        const depth = -sdf.distance;
        const minDepth = dilateOuter ? -dilateMargin : -0.8;
        if (depth < minDepth || depth > maxDepth) {
          continue;
        }

        const outerFade = dilateOuter
          ? clamp(depth + dilateMargin, 0, 1)
          : clamp(depth + 0.75, 0, 1);
        if (outerFade <= 0.001) {
          continue;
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

        const dot = sdf.nx * lx + sdf.ny * ly;
        const pos = dot > 0 ? dot : 0;
        const neg = dot < 0 ? -dot : 0;
        const sharpDir = clamp(
          Math.pow(pos, 1.7) + 0.12 * Math.pow(neg, 2.0),
          0,
          1
        );
        const dirWeight = (1 - bias) * 0.55 + bias * sharpDir;

        const aByte = Math.round(clamp(outerFade * radial * dirWeight, 0, 1) * 255);
        if (aByte === 0) {
          continue;
        }

        const idx = rowOffset + px * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = aByte;
      }
    }

    ctx.putImageData(img, 0, 0);
    built.push({ canvas, x: tile.x, y: tile.y, width: tile.width, height: tile.height });
  }

  return built;
}

/**
 * Generates a <=256px Valve-style linear Signed Distance Field (SDF) alpha PNG
 * centered exactly on byte 128 (`CLIP_SDF_ZERO_LEVEL = 128/255` -> `depth === 0`)
 * for resolution-independent physical-pixel anti-aliased clipping inside `<filter>`
 * via `<feComponentTransfer><feFuncA type="linear" .../></feComponentTransfer>`.
 */
export function renderClipSdfCanvas(
  doc: Document,
  rawParams: ClipSdfMapParams
): { canvas: HTMLCanvasElement; sdfRangePx: number; zeroLevel: number } {
  const params: ClipSdfMapParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
  };
  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_CLIP_SDF_DIM
  );
  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  const maxInvScale = Math.max(invScaleX, invScaleY);
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const sdfRangePx = Math.min(
    Math.max(4.0, maxInvScale * 1.5),
    Math.max(2.0, minBar * 0.45)
  );

  const canvas = createOffscreenCanvas(doc, mapW, mapH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { canvas, sdfRangePx, zeroLevel: CLIP_SDF_ZERO_LEVEL };
  }

  const img = ctx.createImageData(mapW, mapH);
  const data = img.data;

  const isSimpleRect = !params.shape || params.shape.kind === 'rect';
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const cornerInset = computeCornerInset(cornerSpan, params.squircleExponent);
  const activeSpan = sdfRangePx + cornerInset + 3;
  const activeMarginX = Math.ceil(activeSpan / invScaleX);
  const activeMarginY = Math.ceil(activeSpan / invScaleY);
  const skipMinX = activeMarginX;
  const skipMaxX = mapW - activeMarginX;
  const skipMinY = activeMarginY;
  const skipMaxY = mapH - activeMarginY;
  const canSkipInterior =
    isSimpleRect && skipMaxX > skipMinX && skipMaxY > skipMinY;

  const invSpan = 1 / (2 * sdfRangePx);

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowInSkipBand = canSkipInterior && py >= skipMinY && py < skipMaxY;
    const rowOffset = py * mapW * 4;

    for (let px = 0; px < mapW; px++) {
      if (rowInSkipBand && px === skipMinX) {
        const fillStart = rowOffset + skipMinX * 4;
        const fillEnd = rowOffset + skipMaxX * 4;
        data.fill(255, fillStart, fillEnd);
        px = skipMaxX - 1;
        continue;
      }

      const x = (px + 0.5) * invScaleX;
      const sdf = isSimpleRect
        ? evaluateSquircleSdf(
            x,
            y,
            params.width,
            params.height,
            cornerSpan,
            params.squircleExponent
          )
        : evaluateShapeSdf(
            x,
            y,
            params.width,
            params.height,
            params.cornerRadius,
            params.squircleExponent,
            params.shape
          );

      const depth = -sdf.distance;
      const norm = clamp(CLIP_SDF_ZERO_LEVEL + depth * invSpan, 0, 1);
      const aByte = Math.round(norm * 255);
      if (aByte === 0) {
        continue;
      }

      const idx = rowOffset + px * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = aByte;
    }
  }

  ctx.putImageData(img, 0, 0);
  return { canvas, sdfRangePx, zeroLevel: CLIP_SDF_ZERO_LEVEL };
}
