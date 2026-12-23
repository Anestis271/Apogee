/**
 * Procedural SDF LRU caches (SdfMapCache), blue-noise LUT, and point-light
 * 3D bevel normal buffer cache.
 */

import {
  BLUE_NOISE_SIZE,
  CLIP_SDF_ZERO_LEVEL,
  MAX_GPU_REFRACT_DIM,
  MAX_NORMAL_BUF_DIM,
  MAX_RIM_LENS_DIM,
  clamp,
  clampPerAxisMapDims,
  computeEffectiveBevelWidth,
  computeEffectiveRimLensing,
  computeGpuShellRatios,
  computeLightSourceVector,
  computeMinBarThickness,
  computeParametricMaskCap,
  computeParametricWedgeBucket,
  computeSquircleCornerSpan,
  createOffscreenCanvas,
  encodeCanvasSync,
  evaluateShapeSdf,
  evaluateSquircleSdf,
  resolveOpenEdges,
  resolveParametricLayoutMode,
  resolveSingleClosedRectEdge,
  roundKey,
  sanitizeDim,
  sanitizeNonNeg,
  serializeExcludeRectsKey,
  serializeShapeKey,
  type BuiltOctantTapCanvas,
  type ClipSdfLookupResult,
  type ClipSdfMapParams,
  type DisplacementMapParams,
  type GpuOctantTapResult,
  type GpuRefractionLookupResult,
  type GpuRefractionMapParams,
  type GpuRefractionShellResult,
  type ParametricDisplacementPackParams,
  type ParametricGpuRefractionPackParams,
  type ParametricGpuRefractionPackResult,
  type ParametricLayoutMode,
  type ParametricMaskPackResult,
  type ParametricRectSpec,
  type ParametricRimLensingDispPackParams,
  type ParametricRimLensingPackParams,
  type ParametricRimLensingPackResult,
  type ParametricRimMaskPackParams,
  type ParametricSpecularMaskPackParams,
  type PointLightNormalBuffer,
  type PointLightNormalBufferParams,
  type RimLensingDisplacementMapParams,
  type RimLensingLookupResult,
  type RimLensingMapParams,
  type RimMapParams,
  type SdfCacheLookupResult,
  type SdfCacheStats,
  type SdfMapEncodingMode,
  type SdfMaskTileResult,
  type SpecularMapParams,
} from './sdf-geometry';
import {
  renderClipSdfCanvas,
  renderDisplacementCanvas,
  renderGpuRefractionCanvases,
  renderRimLensingCanvases,
  renderRimLensingDisplacementCanvas,
  renderRimMaskTiles,
  renderSpecularMaskTiles,
  type BuiltMaskTile,
} from './sdf-legacy-raster';
import {
  evalRimMaskAlphaByte,
  evalSpecMaskAlphaByte,
  renderParametricOpenMaskTiles,
  renderParametricOpenOctantTaps,
  renderParametricOpenRgbaTiles,
  renderParametricRectOctantShells,
  resolveSafeOpenLPanelInnerRadius,
  sliceRectAlphasToParametricTiles,
  sliceRectRgbaToParametricTiles,
  type BuiltParametricGpuShell,
  type BuiltParametricMaskTile,
  type BuiltParametricOctantTap,
} from './sdf-parametric-raster';

let cachedBlueNoiseField: Float32Array | null = null;
let cachedBlueNoiseDataUrl: string | null = null;
const normalBufferLru = new Map<string, PointLightNormalBuffer>();
const MAX_NORMAL_LRU_ENTRIES = 48;
const sharedDataUrlSdfCaches = new WeakMap<Document, { epoch: number; cache: SdfMapCache }>();
let sharedDataUrlCacheEpoch = 0;

/**
 * Returns a per-Document reusable `data-url` `SdfMapCache` (pure immutable PNG data-URL strings,
 * zero DOM nodes, zero ObjectURLs, zero WebGL2 contexts) so ephemeral sub-panel / overlay
 * `SoftGlassEngine` lifecycles (e.g. Swarm Overview <-> Board <-> Graph tab switches) avoid
 * synchronously re-encoding hundreds of SDF PNGs on every re-entry. Automatically GC'd with `doc`
 * and reset cleanly by `clearSoftGlassModuleCaches()`.
 */
export function getSharedDataUrlSdfCache(doc: Document, maxEntries = 256): SdfMapCache {
  const existing = sharedDataUrlSdfCaches.get(doc);
  if (existing && existing.epoch === sharedDataUrlCacheEpoch) {
    return existing.cache;
  }
  const cache = new SdfMapCache(doc, 'data-url', maxEntries);
  sharedDataUrlSdfCaches.set(doc, { epoch: sharedDataUrlCacheEpoch, cache });
  return cache;
}

/**
 * Clears module-level procedural caches (`normalBufferLru`, blue-noise field & data URL,
 * and shared per-Document `data-url` `SdfMapCache` instances) for deterministic test isolation.
 */
export function clearSoftGlassModuleCaches(): void {
  normalBufferLru.clear();
  cachedBlueNoiseField = null;
  cachedBlueNoiseDataUrl = null;
  sharedDataUrlCacheEpoch += 1;
}

/**
 * Generates (and LRU-caches) an RGBA8 Valve-SDF boundary normal & depth buffer for
 * the Soft Glass dual-layer WebGL2 / Canvas2D 3D Virtual Point Light shader:
 * - R, G: outward 2D unit normal (nx, ny) centered at 127.5 (held unit-length past depth=0 to -sdfRangePx
 *         so bilinear filtering across the outer hairline never shrinks or corrupts the normal)
 * - B: smooth inner chamfer sheen weight (bridging the crisp hairline into the volumetric interior glow)
 * - A: linear Valve-SDF depth centered at byte 128 (`128/255` -> `depth === 0`), intersected with
 *      `excludeRects` so fragment AA matches `<filter>` Valve-SDF clipping with 0.000 leak.
 */
export function getPointLightNormalBuffer(
  rawParams: PointLightNormalBufferParams
): PointLightNormalBuffer {
  const params: PointLightNormalBufferParams = {
    ...rawParams,
    width: sanitizeDim(rawParams.width),
    height: sanitizeDim(rawParams.height),
    cornerRadius: sanitizeNonNeg(rawParams.cornerRadius),
    bevelWidth: sanitizeNonNeg(rawParams.bevelWidth),
  };
  const shapeKey = serializeShapeKey(params.shape);
  const exclKey = serializeExcludeRectsKey(params.excludeRects);
  const key =
    `plnorm2:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
    `:r${roundKey(params.cornerRadius, 1)}:n${roundKey(params.squircleExponent, 2)}` +
    `:b${roundKey(params.bevelWidth, 1)}:${shapeKey}:${exclKey}`;

  const cached = normalBufferLru.get(key);
  if (cached) {
    normalBufferLru.delete(key);
    normalBufferLru.set(key, cached);
    return cached;
  }

  const { mapW, mapH } = clampPerAxisMapDims(
    params.width,
    params.height,
    MAX_NORMAL_BUF_DIM
  );

  const data = new Uint8Array(mapW * mapH * 4);
  const bevel = computeEffectiveBevelWidth(
    params.width,
    params.height,
    params.bevelWidth,
    params.shape
  );
  const invScaleX = params.width / mapW;
  const invScaleY = params.height / mapH;
  const maxInvScale = Math.max(invScaleX, invScaleY);
  const minBar = computeMinBarThickness(params.width, params.height, params.shape);
  const sdfRangePx = Math.min(
    Math.max(6.0, maxInvScale * 2.0),
    Math.max(2.5, minBar * 0.45)
  );
  const invSpan = 1 / (2 * sdfRangePx);

  const oe = resolveOpenEdges(params.shape);
  const isSimpleRect = (!params.shape || params.shape.kind === 'rect') && !oe.any;
  const cornerSpan = computeSquircleCornerSpan(
    params.width,
    params.height,
    params.cornerRadius,
    params.squircleExponent
  );
  const excludeList =
    params.excludeRects && params.excludeRects.length > 0
      ? params.excludeRects
      : null;

  const normalActiveDepth = Math.max(bevel + 2.5, sdfRangePx + 2.5);
  const chamferDecay = Math.max(4.0, bevel * 0.42);

  for (let py = 0; py < mapH; py++) {
    const y = (py + 0.5) * invScaleY;
    const rowOffset = py * mapW * 4;

    for (let px = 0; px < mapW; px++) {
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

      const glassDepth = -sdf.distance;
      let signedDepth = glassDepth;
      let nearExclude = false;

      if (excludeList && glassDepth > -sdfRangePx) {
        for (let i = 0; i < excludeList.length; i++) {
          const ex = excludeList[i];
          const exSpan = Math.min(
            Math.max(0, ex.radius ?? 0),
            Math.min(ex.width, ex.height) * 0.5
          );
          const dEx = evaluateSquircleSdf(
            x - ex.x,
            y - ex.y,
            Math.max(1, ex.width),
            Math.max(1, ex.height),
            exSpan,
            2
          );
          if (dEx.distance < signedDepth) {
            signedDepth = dEx.distance;
          }
          if (dEx.distance < 2.0) {
            nearExclude = true;
          }
        }
      }

      const idx = rowOffset + px * 4;
      const normA = clamp(CLIP_SDF_ZERO_LEVEL + signedDepth * invSpan, 0, 1);
      const aByte = Math.round(normA * 255);

      if (aByte === 0) {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
        continue;
      }

      // Preserve exact unit outward boundary normal across [-sdfRangePx, normalActiveDepth]
      // so bilinear interpolation right on depth === 0 never distorts hairline specular normals.
      if (!nearExclude && glassDepth <= normalActiveDepth) {
        data[idx] = clamp(Math.round(127.5 + sdf.nx * 127.5), 0, 255);
        data[idx + 1] = clamp(Math.round(127.5 + sdf.ny * 127.5), 0, 255);
        const sheen =
          glassDepth >= -1.5 && bevel > 0.1
            ? Math.exp(-Math.max(0, glassDepth) / chamferDecay)
            : 0;
        data[idx + 2] = clamp(Math.round(sheen * 255), 0, 255);
      } else {
        data[idx] = 128;
        data[idx + 1] = 128;
        data[idx + 2] = 0;
      }

      data[idx + 3] = aByte;
    }
  }

  const built: PointLightNormalBuffer = {
    width: mapW,
    height: mapH,
    sdfRangePx,
    zeroLevel: CLIP_SDF_ZERO_LEVEL,
    data,
  };
  normalBufferLru.set(key, built);
  if (normalBufferLru.size > MAX_NORMAL_LRU_ENTRIES) {
    const oldest = normalBufferLru.keys().next().value;
    if (oldest !== undefined) {
      normalBufferLru.delete(oldest);
    }
  }

  return built;
}

/**
 * Returns the cached deterministic, seamless 64x64 toroidal blue-noise float field
 * in [0, 1) with exact mean 0.500000 (shared by both displacement dithering and noise PNG).
 */
function getBlueNoiseField64(): Float32Array {
  if (cachedBlueNoiseField !== null) {
    return cachedBlueNoiseField;
  }

  const N = BLUE_NOISE_SIZE;
  const count = N * N;
  const mask = N - 1;

  let seed = 0x5f3759df;
  const nextRand = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const field = new Float32Array(count);
  const highPass = new Float32Array(count);
  const indices = new Uint16Array(count);

  for (let i = 0; i < count; i++) {
    field[i] = nextRand();
    indices[i] = i;
  }

  const kernel = [1, 4, 6, 4, 1];
  const temp = new Float32Array(count);

  for (let iter = 0; iter < 3; iter++) {
    for (let y = 0; y < N; y++) {
      const row = y * N;
      for (let x = 0; x < N; x++) {
        let sum = 0;
        for (let k = -2; k <= 2; k++) {
          sum += field[row + ((x + k) & mask)] * kernel[k + 2];
        }
        temp[row + x] = sum * (1 / 16);
      }
    }

    for (let y = 0; y < N; y++) {
      const row = y * N;
      for (let x = 0; x < N; x++) {
        let low = 0;
        for (let k = -2; k <= 2; k++) {
          low += temp[((y + k) & mask) * N + x] * kernel[k + 2];
        }
        low *= 1 / 16;
        highPass[row + x] = field[row + x] - low;
      }
    }

    indices.sort((a, b) => highPass[a] - highPass[b]);
    const invCount = 1 / count;
    for (let rank = 0; rank < count; rank++) {
      field[indices[rank]] = (rank + 0.5) * invCount;
    }
  }

  cachedBlueNoiseField = field;
  return cachedBlueNoiseField;
}

/**
 * Generates a deterministic, seamless 64x64 tileable blue-noise PNG data URL using
 * toroidal iterative high-pass filtering + exact rank histogram equalization.
 * Mean value is exactly 127.5/255 (zero brightness bias when centered around 0.5).
 */
export function getBlueNoiseDataUrl(doc: Document): string {
  if (cachedBlueNoiseDataUrl !== null) {
    return cachedBlueNoiseDataUrl;
  }

  const N = BLUE_NOISE_SIZE;
  const count = N * N;
  const field = getBlueNoiseField64();

  const canvas = createOffscreenCanvas(doc, N, N);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return '';
  }

  const img = ctx.createImageData(N, N);
  const data = img.data;
  for (let i = 0; i < count; i++) {
    const v = clamp(Math.floor(field[i] * 256), 0, 255);
    const p = i * 4;
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  try {
    const url =
      typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
    if (url) {
      cachedBlueNoiseDataUrl = url;
    }
    return url;
  } catch {
    return '';
  }
}

interface CacheEntry {
  url: string;
  isObjectUrl: boolean;
}

interface CachedOctantTap {
  octant: number;
  entry: CacheEntry;
  dx: number;
  dy: number;
  qx: number;
  qy: number;
  qw: number;
  qh: number;
}

interface CachedMaskTile {
  entry: CacheEntry;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CachedTiledMaskEntry {
  tiles: CachedMaskTile[];
  fullWidth: number;
  fullHeight: number;
}

interface CachedGpuRefractionShell {
  shiftPx: number;
  taps: CachedOctantTap[];
  postMaskTiles: CachedMaskTile[];
  fullWidth: number;
  fullHeight: number;
}

interface GpuRefractionCacheEntry {
  shells: CachedGpuRefractionShell[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
}

interface RimLensingCacheEntry {
  taps: CachedOctantTap[];
  paddedWidth: number;
  paddedHeight: number;
  guardPad: number;
  effectiveShift: number;
  effectiveLensBlur: number;
}

interface ClipSdfCacheEntry {
  entry: CacheEntry;
  sdfRangePx: number;
  zeroLevel: number;
}

interface CachedParametricMaskTile {
  readonly entry: CacheEntry;
  readonly spec: ParametricRectSpec;
}

interface CachedParametricMaskPack {
  readonly mode: ParametricLayoutMode;
  readonly tiles: CachedParametricMaskTile[];
}

interface CachedParametricOctantTap {
  readonly octant: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly bboxSpec: ParametricRectSpec;
  readonly maskTiles: CachedParametricMaskTile[];
}

interface CachedParametricGpuShell {
  readonly shiftRatio: number;
  readonly taps: CachedParametricOctantTap[];
  readonly postMaskTiles: CachedParametricMaskTile[];
}

interface CachedParametricGpuRefractPack {
  readonly mode: ParametricLayoutMode;
  readonly guardPad: number;
  readonly shells: CachedParametricGpuShell[];
}

interface CachedParametricRimLensPack {
  readonly mode: ParametricLayoutMode;
  readonly guardPad: number;
  readonly taps: CachedParametricOctantTap[];
}

/**
 * LRU cache for procedurally generated SDF PNG textures (displacement, GPU shell maps,
 * rim lensing maps, rim mask, specular mask, Valve-SDF clip mask, and size-invariant
 * parametric tile packs for zero-PNG live resizing at 100% full Soft Glass optics).
 */
export class SdfMapCache {
  private readonly doc: Document;
  private readonly mode: SdfMapEncodingMode;
  private readonly maxEntries: number;
  private readonly map = new Map<string, CacheEntry>();
  private readonly tiledMap = new Map<string, CachedTiledMaskEntry>();
  private readonly gpuRefractMap = new Map<string, GpuRefractionCacheEntry>();
  private readonly rimLensMap = new Map<string, RimLensingCacheEntry>();
  private readonly clipSdfMap = new Map<string, ClipSdfCacheEntry>();
  private readonly parametricMaskMap = new Map<string, CachedParametricMaskPack>();
  private readonly parametricGpuRefractMap = new Map<string, CachedParametricGpuRefractPack>();
  private readonly parametricRimLensMap = new Map<string, CachedParametricRimLensPack>();
  private activeObjectUrls = 0;

  constructor(doc: Document, mode: SdfMapEncodingMode = 'data-url', maxEntries = 64) {
    this.doc = doc;
    this.mode = mode;
    this.maxEntries = Math.max(8, maxEntries);
  }

  getMode(): SdfMapEncodingMode {
    return this.mode;
  }

  getDisplacementMap(params: DisplacementMapParams): SdfCacheLookupResult {
    const isRect = !params.shape || params.shape.kind === 'rect';
    const rayKey = isRect
      ? ''
      : `:es${roundKey(params.effectiveScale ?? 60, 1)}:cd${roundKey(params.chromaticDispersion ?? 0, 1)}`;
    const key =
      `disp:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:b${roundKey(params.bevelWidth, 1)}` +
      `:${serializeShapeKey(params.shape)}${rayKey}`;
    return this.getOrCreate(key, () => renderDisplacementCanvas(this.doc, params, getBlueNoiseField64()));
  }

  /**
   * Generates or retrieves a single-texture continuous 360-deg inward normal displacement map
   * for Branch B grazing-angle caustic rim lensing (2 SVG primitives total, zero octant cascades).
   */
  getRimLensingDisplacementMap(params: RimLensingDisplacementMapParams): SdfCacheLookupResult {
    const rimW = sanitizeNonNeg(params.rimWidth ?? 2.02, 2.02);
    const haloW = sanitizeNonNeg(params.rimInnerHaloWidth ?? 3.0, 3.0);
    const isRect = !params.shape || params.shape.kind === 'rect';
    const rayKey = isRect ? '' : `:sh${roundKey(params.rimInwardShift, 1)}`;
    const key =
      `rldisp:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:rw${roundKey(rimW, 2)}:rh${roundKey(haloW, 1)}` +
      `:${serializeShapeKey(params.shape)}${rayKey}`;
    return this.getOrCreate(key, () => renderRimLensingDisplacementCanvas(this.doc, params));
  }

  getGpuRefractionMaps(params: GpuRefractionMapParams): GpuRefractionLookupResult {
    const key =
      `gpuref:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:gp${Math.round(params.guardPad)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:b${roundKey(params.bevelWidth, 1)}` +
      `:es${roundKey(params.effectiveScale, 1)}` +
      `:cd${roundKey(params.chromaticDispersion, 1)}` +
      `:${serializeShapeKey(params.shape)}`;

    const toTapResult = (t: CachedOctantTap): GpuOctantTapResult => ({
      octant: t.octant,
      url: t.entry.url,
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });

    const toTileResult = (t: CachedMaskTile): SdfMaskTileResult => ({
      url: t.entry.url,
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
    });

    const isSubOrMultiTile = (
      tiles: ReadonlyArray<CachedMaskTile>,
      fullW: number,
      fullH: number
    ): boolean => {
      if (tiles.length !== 1) return true;
      const t = tiles[0];
      return (
        Math.abs(t.x) > 1e-3 ||
        Math.abs(t.y) > 1e-3 ||
        Math.abs(t.width - fullW) > 1e-3 ||
        Math.abs(t.height - fullH) > 1e-3
      );
    };

    const toShellResult = (s: CachedGpuRefractionShell): GpuRefractionShellResult => ({
      shiftPx: s.shiftPx,
      taps: s.taps.map(toTapResult),
      postMaskUrl: s.postMaskTiles[0]?.entry.url ?? '',
      postMaskTiles: isSubOrMultiTile(s.postMaskTiles, s.fullWidth, s.fullHeight)
        ? s.postMaskTiles.map(toTileResult)
        : undefined,
    });

    const existing = this.gpuRefractMap.get(key);
    if (existing) {
      this.gpuRefractMap.delete(key);
      this.gpuRefractMap.set(key, existing);
      return {
        shells: existing.shells.map(toShellResult),
        paddedWidth: existing.paddedWidth,
        paddedHeight: existing.paddedHeight,
        guardPad: existing.guardPad,
        cacheHit: true,
      };
    }

    const built = renderGpuRefractionCanvases(this.doc, params);
    const encCanvas = (c: HTMLCanvasElement): CacheEntry => {
      const e = encodeCanvasSync(c, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return e;
    };
    const encTap = (t: BuiltOctantTapCanvas): CachedOctantTap => ({
      octant: t.octant,
      entry: encCanvas(t.canvas),
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });
    const encTile = (t: BuiltMaskTile): CachedMaskTile => ({
      entry: encCanvas(t.canvas),
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
    });
    const safeFullW = sanitizeDim(params.width);
    const safeFullH = sanitizeDim(params.height);

    const entry: GpuRefractionCacheEntry = {
      shells: built.shells.map((s) => ({
        shiftPx: s.shiftPx,
        taps: s.taps.map(encTap),
        postMaskTiles: s.postMaskTiles.map(encTile),
        fullWidth: safeFullW,
        fullHeight: safeFullH,
      })),
      paddedWidth: built.paddedWidth,
      paddedHeight: built.paddedHeight,
      guardPad: built.guardPad,
    };
    this.gpuRefractMap.set(key, entry);

    const maxGpuTuples = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.gpuRefractMap.size > maxGpuTuples) {
      const oldestKey = this.gpuRefractMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.gpuRefractMap.get(oldestKey);
        this.gpuRefractMap.delete(oldestKey);
        if (evicted) {
          this.revokeGpuTupleUrls(evicted);
        }
      }
    }

    return {
      shells: entry.shells.map(toShellResult),
      paddedWidth: entry.paddedWidth,
      paddedHeight: entry.paddedHeight,
      guardPad: entry.guardPad,
      cacheHit: false,
    };
  }

  getRimLensingMaps(params: RimLensingMapParams): RimLensingLookupResult {
    const key =
      `rimlens:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:is${roundKey(params.rimInwardShift, 1)}` +
      `:lb${roundKey(params.rimLensingBlur, 1)}` +
      `:${serializeShapeKey(params.shape)}`;

    const toTapResult = (t: CachedOctantTap): GpuOctantTapResult => ({
      octant: t.octant,
      url: t.entry.url,
      dx: t.dx,
      dy: t.dy,
      qx: t.qx,
      qy: t.qy,
      qw: t.qw,
      qh: t.qh,
    });

    const existing = this.rimLensMap.get(key);
    if (existing) {
      this.rimLensMap.delete(key);
      this.rimLensMap.set(key, existing);
      return {
        taps: existing.taps.map(toTapResult),
        paddedWidth: existing.paddedWidth,
        paddedHeight: existing.paddedHeight,
        guardPad: existing.guardPad,
        effectiveShift: existing.effectiveShift,
        effectiveLensBlur: existing.effectiveLensBlur,
        cacheHit: true,
      };
    }

    const built = renderRimLensingCanvases(this.doc, params);
    const encTap = (t: BuiltOctantTapCanvas): CachedOctantTap => {
      const e = encodeCanvasSync(t.canvas, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return {
        octant: t.octant,
        entry: e,
        dx: t.dx,
        dy: t.dy,
        qx: t.qx,
        qy: t.qy,
        qw: t.qw,
        qh: t.qh,
      };
    };

    const entry: RimLensingCacheEntry = {
      taps: built.taps.map(encTap),
      paddedWidth: built.paddedWidth,
      paddedHeight: built.paddedHeight,
      guardPad: built.guardPad,
      effectiveShift: built.effectiveShift,
      effectiveLensBlur: built.effectiveLensBlur,
    };
    this.rimLensMap.set(key, entry);

    const maxLensTuples = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.rimLensMap.size > maxLensTuples) {
      const oldestKey = this.rimLensMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.rimLensMap.get(oldestKey);
        this.rimLensMap.delete(oldestKey);
        if (evicted) {
          this.revokeRimLensUrls(evicted);
        }
      }
    }

    return {
      taps: entry.taps.map(toTapResult),
      paddedWidth: entry.paddedWidth,
      paddedHeight: entry.paddedHeight,
      guardPad: entry.guardPad,
      effectiveShift: entry.effectiveShift,
      effectiveLensBlur: entry.effectiveLensBlur,
      cacheHit: false,
    };
  }

  getRimMask(params: RimMapParams): SdfCacheLookupResult {
    const dilateFlag = params.dilateOuterEdge !== false ? 1 : 0;
    const key =
      `rim:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:rw${roundKey(params.rimWidth, 2)}` +
      `:rh${roundKey(params.rimInnerHaloWidth, 1)}` +
      `:da${roundKey(params.rimDirectionalAngle, 1)}` +
      `:db${roundKey(params.rimDirectionalBias, 2)}` +
      `:dl${dilateFlag}` +
      `:st${params.singleTexture ? 1 : 0}` +
      `:${serializeShapeKey(params.shape)}`;
    return this.getOrCreateTiled(
      key,
      sanitizeDim(params.width),
      sanitizeDim(params.height),
      () => renderRimMaskTiles(this.doc, params)
    );
  }

  getSpecularMask(params: SpecularMapParams): SdfCacheLookupResult {
    const dilateFlag = params.dilateOuterEdge !== false ? 1 : 0;
    const key =
      `spec:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:rw${roundKey(params.rimWidth, 2)}` +
      `:da${roundKey(params.rimDirectionalAngle, 1)}` +
      `:db${roundKey(params.rimDirectionalBias, 2)}` +
      `:dl${dilateFlag}` +
      `:st${params.singleTexture ? 1 : 0}` +
      `:${serializeShapeKey(params.shape)}`;
    return this.getOrCreateTiled(
      key,
      sanitizeDim(params.width),
      sanitizeDim(params.height),
      () => renderSpecularMaskTiles(this.doc, params)
    );
  }

  /**
   * Generates or retrieves a size-invariant parametric 1:1 rim mask tile pack
   * (`rect-2d`: 8 tiles, `rect-1d-x/y`: 3 tiles, `l-panel-open`: 3 tiles, `rect-single-edge`: 1 tile).
   * Returns `null` if the shape/size is not parametric-eligible (e.g. `hollow-rect` or tiny `<2*cap` square).
   */
  getParametricRimMaskPack(
    rawParams: ParametricRimMaskPackParams
  ): ParametricMaskPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2, 2, 8);
    const rimW = sanitizeNonNeg(rawParams.rimWidth);
    const haloW = sanitizeNonNeg(rawParams.rimInnerHaloWidth);
    const dirAngle = Number.isFinite(rawParams.rimDirectionalAngle) ? rawParams.rimDirectionalAngle : 145;
    const dirBias = clamp(Number.isFinite(rawParams.rimDirectionalBias) ? rawParams.rimDirectionalBias : 0, 0, 1);
    const dilateOuter = rawParams.dilateOuterEdge !== false;
    const maxDepth = Math.max(rimW * 2.1 + 2, rimW + haloW * 2.6 + 2);
    const outerPad = dilateOuter ? 4 : 2;
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const cap = computeParametricMaskCap(cornerSpan, maxDepth);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, cap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `prim:${mode}:${shapeSig}` +
      `:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:rw${roundKey(rimW, 2)}:rh${roundKey(haloW, 1)}` +
      `:da${roundKey(dirAngle, 1)}:db${roundKey(dirBias, 2)}` +
      `:dl${dilateOuter ? 1 : 0}`;

    const existing = this.parametricMaskMap.get(key);
    if (existing) {
      this.parametricMaskMap.delete(key);
      this.parametricMaskMap.set(key, existing);
      return {
        mode: existing.mode,
        tiles: existing.tiles.map((t) => ({ url: t.entry.url, spec: t.spec })),
        cacheHit: true,
      };
    }

    const { lx, ly } = computeLightSourceVector(dirAngle);
    const haloDecay = Math.max(0.5, haloW * 0.44);
    const haloCutoff = rimW + haloW * 2.6;
    const dilateMargin = 3.5;
    const evalByte = (depth: number, nx: number, ny: number): number =>
      evalRimMaskAlphaByte(
        depth,
        nx,
        ny,
        rimW,
        haloW,
        haloDecay,
        haloCutoff,
        maxDepth,
        lx,
        ly,
        dirBias,
        dilateOuter,
        dilateMargin
      );

    let builtTiles: BuiltParametricMaskTile[];
    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      builtTiles = renderParametricOpenMaskTiles(
        this.doc,
        mode,
        rawParams.shape!,
        n,
        maxDepth,
        outerPad,
        evalByte,
        safeInnerR
      );
    } else {
      const refW = mode === 'rect-1d-y' ? fixedDim : cap * 2 + 2;
      const refH = mode === 'rect-1d-x' ? fixedDim : cap * 2 + 2;
      const refCSpan = computeSquircleCornerSpan(refW, refH, cornerR, n);
      const alphas = new Uint8Array(refW * refH);
      for (let py = 0; py < refH; py++) {
        const y = py + 0.5;
        const row = py * refW;
        for (let px = 0; px < refW; px++) {
          const sdf = evaluateSquircleSdf(px + 0.5, y, refW, refH, refCSpan, n);
          const a = evalByte(-sdf.distance, sdf.nx, sdf.ny);
          if (a > 0) alphas[row + px] = a;
        }
      }
      builtTiles = sliceRectAlphasToParametricTiles(this.doc, alphas, mode, refW, refH, cap);
    }

    return this.storeParametricMaskPack(key, mode, builtTiles);
  }

  /**
   * Generates or retrieves a size-invariant parametric 1:1 directional specular mask tile pack.
   */
  getParametricSpecularMaskPack(
    rawParams: ParametricSpecularMaskPackParams
  ): ParametricMaskPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2, 2, 8);
    const rimW = Math.max(0.5, sanitizeNonNeg(rawParams.rimWidth, 0.5));
    const dirAngle = Number.isFinite(rawParams.rimDirectionalAngle) ? rawParams.rimDirectionalAngle : 145;
    const dirBias = clamp(Number.isFinite(rawParams.rimDirectionalBias) ? rawParams.rimDirectionalBias : 0, 0, 1);
    const dilateOuter = rawParams.dilateOuterEdge !== false;

    const specPeak = Math.min(1.12, Math.max(0.82, rimW * 0.49));
    const sigmaOut = Math.max(0.45, specPeak * 0.62);
    const sigmaIn = Math.max(0.42, rimW * 0.42);
    const maxDepth = specPeak + sigmaIn * 3.8 + 1;
    const outerPad = dilateOuter ? 4 : 1;
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const cap = computeParametricMaskCap(cornerSpan, maxDepth);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, cap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `pspec:${mode}:${shapeSig}` +
      `:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:rw${roundKey(rimW, 2)}` +
      `:da${roundKey(dirAngle, 1)}:db${roundKey(dirBias, 2)}` +
      `:dl${dilateOuter ? 1 : 0}`;

    const existing = this.parametricMaskMap.get(key);
    if (existing) {
      this.parametricMaskMap.delete(key);
      this.parametricMaskMap.set(key, existing);
      return {
        mode: existing.mode,
        tiles: existing.tiles.map((t) => ({ url: t.entry.url, spec: t.spec })),
        cacheHit: true,
      };
    }

    const { lx, ly } = computeLightSourceVector(dirAngle);
    const dilateMargin = 3.5;
    const evalByte = (depth: number, nx: number, ny: number): number =>
      evalSpecMaskAlphaByte(
        depth,
        nx,
        ny,
        specPeak,
        sigmaOut,
        sigmaIn,
        maxDepth,
        lx,
        ly,
        dirBias,
        dilateOuter,
        dilateMargin
      );

    let builtTiles: BuiltParametricMaskTile[];
    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      builtTiles = renderParametricOpenMaskTiles(
        this.doc,
        mode,
        rawParams.shape!,
        n,
        maxDepth,
        outerPad,
        evalByte,
        safeInnerR
      );
    } else {
      const refW = mode === 'rect-1d-y' ? fixedDim : cap * 2 + 2;
      const refH = mode === 'rect-1d-x' ? fixedDim : cap * 2 + 2;
      const refCSpan = computeSquircleCornerSpan(refW, refH, cornerR, n);
      const alphas = new Uint8Array(refW * refH);
      for (let py = 0; py < refH; py++) {
        const y = py + 0.5;
        const row = py * refW;
        for (let px = 0; px < refW; px++) {
          const sdf = evaluateSquircleSdf(px + 0.5, y, refW, refH, refCSpan, n);
          const a = evalByte(-sdf.distance, sdf.nx, sdf.ny);
          if (a > 0) alphas[row + px] = a;
        }
      }
      builtTiles = sliceRectAlphasToParametricTiles(this.doc, alphas, mode, refW, refH, cap);
    }

    return this.storeParametricMaskPack(key, mode, builtTiles);
  }

  /**
   * Generates or retrieves a size-invariant 9-slice parametric Branch A displacement pack
   * (4 fixed corners + 4 stretched 2px straight strips, composited over `#808000` neutral flood).
   * Enables 0-PNG-encode SmoothHeight / sash resizing with continuous 360-deg Snell & RGB dispersion.
   */
  getParametricDisplacementPack(
    rawParams: ParametricDisplacementPackParams
  ): ParametricMaskPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(
      Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2,
      2,
      8
    );
    const bevel = computeEffectiveBevelWidth(
      w,
      h,
      sanitizeNonNeg(rawParams.bevelWidth),
      rawParams.shape
    );
    if (bevel <= 0.1) {
      return null;
    }
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const cap = computeParametricMaskCap(cornerSpan, bevel);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, cap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `pdisp:${mode}:${shapeSig}` +
      `:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:b${roundKey(bevel, 2)}`;

    const existing = this.parametricMaskMap.get(key);
    if (existing) {
      this.parametricMaskMap.delete(key);
      this.parametricMaskMap.set(key, existing);
      return {
        mode: existing.mode,
        tiles: existing.tiles.map((t) => ({ url: t.entry.url, spec: t.spec })),
        cacheHit: true,
      };
    }

    const evalPixel = (depth: number, nx: number, ny: number): [number, number, number] => {
      if (depth >= bevel || depth < -1.5) {
        return [128, 128, 0];
      }
      const u = depth <= 0 ? 0 : depth / bevel;
      const uEff = u <= 0.135 ? 0 : (u - 0.135) / 0.865;
      const weight = Math.exp(-5.3 * uEff) * (1 - uEff * uEff);
      let bevelMask = 1;
      if (depth < 0) {
        bevelMask = clamp(depth + 1.0, 0, 1);
      } else if (u > 0.75) {
        const t = clamp((u - 0.75) / 0.25, 0, 1);
        bevelMask = 1 - t * t * (3 - 2 * t);
      }
      const rVal = clamp(Math.round(127.5 + -nx * weight * 127.5), 0, 255);
      const gVal = clamp(Math.round(127.5 + -ny * weight * 127.5), 0, 255);
      const bVal = clamp(Math.round(bevelMask * 255), 0, 255);
      return [rVal, gVal, bVal];
    };

    let builtTiles: BuiltParametricMaskTile[];
    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      builtTiles = renderParametricOpenRgbaTiles(
        this.doc,
        mode,
        rawParams.shape!,
        n,
        bevel,
        evalPixel,
        safeInnerR
      );
    } else {
      const refW = mode === 'rect-1d-y' ? fixedDim : cap * 2 + 2;
      const refH = mode === 'rect-1d-x' ? fixedDim : cap * 2 + 2;
      const refCSpan = computeSquircleCornerSpan(refW, refH, cornerR, n);
      const rgba = new Uint8ClampedArray(refW * refH * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = 128; rgba[i + 1] = 128; rgba[i + 2] = 0; rgba[i + 3] = 255;
      }
      for (let py = 0; py < refH; py++) {
        const y = py + 0.5;
        const row = py * refW * 4;
        for (let px = 0; px < refW; px++) {
          const sdf = evaluateSquircleSdf(px + 0.5, y, refW, refH, refCSpan, n);
          const [r, g, b] = evalPixel(-sdf.distance, sdf.nx, sdf.ny);
          const idx = row + px * 4;
          rgba[idx] = r; rgba[idx + 1] = g; rgba[idx + 2] = b; rgba[idx + 3] = 255;
        }
      }
      builtTiles = sliceRectRgbaToParametricTiles(this.doc, rgba, mode, refW, refH, cap);
    }

    return this.storeParametricMaskPack(key, mode, builtTiles);
  }

  /**
   * Generates or retrieves a size-invariant 9-slice parametric Branch B rim-lensing displacement pack.
   */
  getParametricRimLensingDispPack(
    rawParams: ParametricRimLensingDispPackParams
  ): ParametricMaskPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(
      Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2,
      2,
      8
    );
    const rimW = sanitizeNonNeg(rawParams.rimWidth ?? 2.02, 2.02);
    const haloW = sanitizeNonNeg(rawParams.rimInnerHaloWidth ?? 3.0, 3.0);
    const rimBandSpan = Math.max(12, rimW + haloW * 2.6 + 4);
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const cap = computeParametricMaskCap(cornerSpan, rimBandSpan);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, cap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `prldisp:${mode}:${shapeSig}` +
      `:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:rw${roundKey(rimW, 2)}:rh${roundKey(haloW, 1)}`;

    const existing = this.parametricMaskMap.get(key);
    if (existing) {
      this.parametricMaskMap.delete(key);
      this.parametricMaskMap.set(key, existing);
      return {
        mode: existing.mode,
        tiles: existing.tiles.map((t) => ({ url: t.entry.url, spec: t.spec })),
        cacheHit: true,
      };
    }

    const evalPixel = (depth: number, nx: number, ny: number): [number, number, number] => {
      if (depth >= rimBandSpan || depth < -1.5) {
        return [128, 128, 0];
      }
      let weight = 1;
      if (depth > rimBandSpan * 0.72) {
        const t = clamp((depth - rimBandSpan * 0.72) / (rimBandSpan * 0.28), 0, 1);
        weight = 1 - t * t * (3 - 2 * t);
      }
      const rVal = clamp(Math.round(127.5 + -nx * weight * 127.5), 0, 255);
      const gVal = clamp(Math.round(127.5 + -ny * weight * 127.5), 0, 255);
      return [rVal, gVal, 255];
    };

    let builtTiles: BuiltParametricMaskTile[];
    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      builtTiles = renderParametricOpenRgbaTiles(
        this.doc,
        mode,
        rawParams.shape!,
        n,
        rimBandSpan,
        evalPixel,
        safeInnerR
      );
    } else {
      const refW = mode === 'rect-1d-y' ? fixedDim : cap * 2 + 2;
      const refH = mode === 'rect-1d-x' ? fixedDim : cap * 2 + 2;
      const refCSpan = computeSquircleCornerSpan(refW, refH, cornerR, n);
      const rgba = new Uint8ClampedArray(refW * refH * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = 128; rgba[i + 1] = 128; rgba[i + 2] = 0; rgba[i + 3] = 255;
      }
      for (let py = 0; py < refH; py++) {
        const y = py + 0.5;
        const row = py * refW * 4;
        for (let px = 0; px < refW; px++) {
          const sdf = evaluateSquircleSdf(px + 0.5, y, refW, refH, refCSpan, n);
          const [r, g, b] = evalPixel(-sdf.distance, sdf.nx, sdf.ny);
          const idx = row + px * 4;
          rgba[idx] = r; rgba[idx + 1] = g; rgba[idx + 2] = b; rgba[idx + 3] = 255;
        }
      }
      builtTiles = sliceRectRgbaToParametricTiles(this.doc, rgba, mode, refW, refH, cap);
    }

    return this.storeParametricMaskPack(key, mode, builtTiles);
  }

  /**
   * Generates or retrieves size-invariant parametric multi-shell GPU refraction octant taps
   * and `gpm_1..K` post-blur bevel masks. Because `maxShift` cancels algebraically out of
   * shell ratio weights, resizing updates ONLY `<feImage>`/`<feOffset>` attributes with 0 PNG encodes.
   */
  getParametricGpuRefractionPack(
    rawParams: ParametricGpuRefractionPackParams
  ): ParametricGpuRefractionPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const guardPad = Math.max(0, Math.round(sanitizeNonNeg(rawParams.guardPad)));
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2, 2, 8);
    const oe = resolveOpenEdges(rawParams.shape);
    const isSimpleRect = (!rawParams.shape || rawParams.shape.kind === 'rect') && !oe.any;

    const effScale = sanitizeNonNeg(rawParams.effectiveScale);
    if (effScale <= 0.05) {
      return null;
    }
    const rawBaseShift =
      Math.max(0, effScale * 0.5) +
      Math.max(0, sanitizeNonNeg(rawParams.chromaticDispersion)) * 0.75;
    const maxShift = isSimpleRect
      ? Math.min(Math.min(w, h) * 0.47, rawBaseShift * 1.24)
      : rawBaseShift * 1.24;
    const bevel = computeEffectiveBevelWidth(w, h, rawParams.bevelWidth, rawParams.shape);
    const ratios = computeGpuShellRatios(maxShift);
    if (bevel <= 0.1 || ratios.length === 0) {
      return null;
    }

    const minDim = Math.max(1, Math.min(w, h));
    const minBar = computeMinBarThickness(w, h, rawParams.shape);
    const maxSafeWedge = isSimpleRect
      ? computeParametricWedgeBucket(minDim, 76)
      : Math.min(76, 0.44 * minBar);
    const blurMargin = Math.min(44, Math.max(14, guardPad - 4));

    const preInwardLimits: number[] = [];
    const innerFadeSpans: number[] = [];
    let maxInward = bevel;
    for (let s = 0; s < ratios.length; s++) {
      let postMaxDepth = bevel;
      if (s > 0) {
        const prevRatio = clamp(ratios[s - 1], 0.01, 0.99);
        const uEffMax = clamp(-Math.log(prevRatio) / 5.3, 0, 1);
        postMaxDepth = bevel * (0.135 + 0.865 * uEffMax) + 2.0;
      }
      const inwardLim = Math.max(
        Math.min(bevel, maxSafeWedge),
        Math.min(maxSafeWedge, postMaxDepth + blurMargin)
      );
      preInwardLimits.push(inwardLim);
      innerFadeSpans.push(Math.min(12, Math.max(2.5, inwardLim * 0.28)));
      if (inwardLim > maxInward) {
        maxInward = inwardLim;
      }
    }

    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const postCap = computeParametricMaskCap(cornerSpan, bevel);
    const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, maxInward) + 2) / 2) * 2);
    const reqCap = Math.max(postCap, octCap);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, reqCap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `pgpu:${mode}:${shapeSig}` +
      `:gp${guardPad}:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:b${roundKey(bevel, 2)}:sc${ratios.length}:wb${roundKey(maxSafeWedge, 1)}`;

    const toPackResult = (
      entry: CachedParametricGpuRefractPack,
      cacheHit: boolean
    ): ParametricGpuRefractionPackResult => ({
      mode: entry.mode,
      guardPad: entry.guardPad,
      shells: entry.shells.map((sh) => ({
        shiftRatio: sh.shiftRatio,
        taps: sh.taps.map((t) => ({
          octant: t.octant,
          dirX: t.dirX,
          dirY: t.dirY,
          bboxSpec: t.bboxSpec,
          maskTiles: t.maskTiles.map((mt) => ({ url: mt.entry.url, spec: mt.spec })),
        })),
        postMaskTiles: sh.postMaskTiles.map((pt) => ({ url: pt.entry.url, spec: pt.spec })),
      })),
      cacheHit,
    });

    const existing = this.parametricGpuRefractMap.get(key);
    if (existing) {
      this.parametricGpuRefractMap.delete(key);
      this.parametricGpuRefractMap.set(key, existing);
      return toPackResult(existing, true);
    }

    const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));
    let tapsPerShell: BuiltParametricOctantTap[][];
    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      tapsPerShell = preInwardLimits.map((lim, sIdx) =>
        renderParametricOpenOctantTaps(
          this.doc,
          mode,
          rawParams.shape!,
          n,
          guardPad,
          lim,
          innerFadeSpans[sIdx],
          outerFadeSpan,
          MAX_GPU_REFRACT_DIM,
          safeInnerR
        )
      );
    } else {
      tapsPerShell = renderParametricRectOctantShells(
        this.doc,
        mode,
        fixedDim,
        cornerR,
        n,
        guardPad,
        preInwardLimits,
        innerFadeSpans,
        outerFadeSpan
      );
    }

    // Build size-invariant post-blur bevel masks (`gpm_1..K`)
    const postMasksPerShell: BuiltParametricMaskTile[][] = [];
    const prevRatios = ratios.map((_, s) => (s === 0 ? 0 : ratios[s - 1]));
    const invRatioSpans = ratios.map((r, s) => 1 / Math.max(0.01, r - prevRatios[s]));

    if (mode === 'l-panel-open' || mode === 'rect-single-edge') {
      for (let s = 0; s < ratios.length; s++) {
        const prevR = prevRatios[s];
        const invSpan = invRatioSpans[s];
        const tiles = renderParametricOpenMaskTiles(
          this.doc,
          mode,
          rawParams.shape!,
          n,
          bevel,
          2,
          (depth) => {
            if (depth >= bevel || depth < -1.2) return 0;
            const u0 = depth <= 0 ? 0 : depth / bevel;
            const uEff0 = u0 <= 0.135 ? 0 : (u0 - 0.135) / 0.865;
            const wTotal = Math.exp(-5.3 * uEff0) * (1 - uEff0 * uEff0);
            const edgeFade = depth < 0 ? clamp(depth + 1.1, 0, 1) : 1;
            const pm = clamp((wTotal - prevR) * invSpan, 0, 1) * edgeFade;
            return pm <= 0.002 ? 0 : clamp(Math.round(pm * 255), 0, 255);
          },
          safeInnerR
        );
        postMasksPerShell.push(tiles);
      }
    } else {
      const refW = mode === 'rect-1d-y' ? fixedDim : postCap * 2 + 2;
      const refH = mode === 'rect-1d-x' ? fixedDim : postCap * 2 + 2;
      const refCSpan = computeSquircleCornerSpan(refW, refH, cornerR, n);
      const shellBufs = ratios.map(() => new Uint8Array(refW * refH));
      for (let py = 0; py < refH; py++) {
        const y = py + 0.5;
        const row = py * refW;
        for (let px = 0; px < refW; px++) {
          const sdf = evaluateSquircleSdf(px + 0.5, y, refW, refH, refCSpan, n);
          const depth = -sdf.distance;
          if (depth >= bevel) continue;
          const u0 = depth <= 0 ? 0 : depth / bevel;
          const uEff0 = u0 <= 0.135 ? 0 : (u0 - 0.135) / 0.865;
          const wTotal = Math.exp(-5.3 * uEff0) * (1 - uEff0 * uEff0);
          for (let s = 0; s < ratios.length; s++) {
            const pm = clamp((wTotal - prevRatios[s]) * invRatioSpans[s], 0, 1);
            if (pm > 0.002) {
              shellBufs[s][row + px] = clamp(Math.round(pm * 255), 0, 255);
            }
          }
        }
      }
      for (let s = 0; s < ratios.length; s++) {
        postMasksPerShell.push(
          sliceRectAlphasToParametricTiles(this.doc, shellBufs[s], mode, refW, refH, postCap)
        );
      }
    }

    const builtShells: BuiltParametricGpuShell[] = [];
    for (let s = 0; s < ratios.length; s++) {
      if (tapsPerShell[s].length === 0 || postMasksPerShell[s].length === 0) {
        continue;
      }
      builtShells.push({
        shiftRatio: ratios[s],
        taps: tapsPerShell[s],
        postMaskTiles: postMasksPerShell[s],
      });
    }

    const encCanvas = (c: HTMLCanvasElement): CacheEntry => {
      const e = encodeCanvasSync(c, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return e;
    };
    const cached: CachedParametricGpuRefractPack = {
      mode,
      guardPad,
      shells: builtShells.map((sh) => ({
        shiftRatio: sh.shiftRatio,
        taps: sh.taps.map((t) => ({
          octant: t.octant,
          dirX: t.dirX,
          dirY: t.dirY,
          bboxSpec: t.bboxSpec,
          maskTiles: t.maskTiles.map((mt) => ({ entry: encCanvas(mt.canvas), spec: mt.spec })),
        })),
        postMaskTiles: sh.postMaskTiles.map((pt) => ({
          entry: encCanvas(pt.canvas),
          spec: pt.spec,
        })),
      })),
    };
    this.parametricGpuRefractMap.set(key, cached);

    const maxPacks = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.parametricGpuRefractMap.size > maxPacks) {
      const oldestKey = this.parametricGpuRefractMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.parametricGpuRefractMap.get(oldestKey);
        this.parametricGpuRefractMap.delete(oldestKey);
        if (evicted) {
          this.revokeParametricGpuPack(evicted);
        }
      }
    }

    return toPackResult(cached, false);
  }

  /**
   * Generates or retrieves size-invariant parametric grazing-angle rim lensing octant taps.
   */
  getParametricRimLensingPack(
    rawParams: ParametricRimLensingPackParams
  ): ParametricRimLensingPackResult | null {
    const w = sanitizeDim(rawParams.width);
    const h = sanitizeDim(rawParams.height);
    const cornerR = sanitizeNonNeg(rawParams.cornerRadius);
    const n = clamp(Number.isFinite(rawParams.squircleExponent) ? rawParams.squircleExponent : 2, 2, 8);
    const oe = resolveOpenEdges(rawParams.shape);
    const isSimpleRect = (!rawParams.shape || rawParams.shape.kind === 'rect') && !oe.any;

    const geom = computeEffectiveRimLensing(
      w,
      h,
      rawParams.rimInwardShift,
      rawParams.rimLensingBlur,
      rawParams.shape
    );
    if (geom.effectiveShift <= 0.5 || geom.wedgeInwardLimit <= 0.5) {
      return null;
    }

    const minDim = Math.max(1, Math.min(w, h));
    const wedgeLim = isSimpleRect
      ? computeParametricWedgeBucket(minDim, 76)
      : geom.wedgeInwardLimit;
    const guardPad = geom.padRimLens;
    const cornerSpan = computeSquircleCornerSpan(
      Math.max(256, cornerR * 4),
      Math.max(256, cornerR * 4),
      cornerR,
      n
    );
    const octCap = Math.max(8, Math.ceil((Math.max(cornerSpan, wedgeLim) + 2) / 2) * 2);
    const mode = resolveParametricLayoutMode(w, h, rawParams.shape, octCap);
    if (!mode) {
      return null;
    }

    const fixedDim =
      mode === 'rect-1d-x'
        ? Math.max(2, Math.round(h))
        : mode === 'rect-1d-y'
          ? Math.max(2, Math.round(w))
          : 0;
    const safeInnerR =
      mode === 'l-panel-open'
        ? resolveSafeOpenLPanelInnerRadius(w, h, cornerR, n, rawParams.shape)
        : 0;
    const shapeSig =
      mode === 'l-panel-open' && rawParams.shape?.kind === 'l-panel'
        ? `lp:${rawParams.shape.orientation}:ir${roundKey(safeInnerR, 1)}`
        : mode === 'rect-single-edge'
          ? `se:${resolveSingleClosedRectEdge(rawParams.shape) ?? 'none'}`
          : `f${fixedDim}`;
    const key =
      `prl:${mode}:${shapeSig}` +
      `:gp${guardPad}:r${roundKey(cornerR, 1)}:n${roundKey(n, 2)}` +
      `:wl${roundKey(wedgeLim, 1)}`;

    const toPackResult = (
      entry: CachedParametricRimLensPack,
      cacheHit: boolean
    ): ParametricRimLensingPackResult => ({
      mode: entry.mode,
      guardPad: entry.guardPad,
      taps: entry.taps.map((t) => ({
        octant: t.octant,
        dirX: t.dirX,
        dirY: t.dirY,
        bboxSpec: t.bboxSpec,
        maskTiles: t.maskTiles.map((mt) => ({ url: mt.entry.url, spec: mt.spec })),
      })),
      cacheHit,
    });

    const existing = this.parametricRimLensMap.get(key);
    if (existing) {
      this.parametricRimLensMap.delete(key);
      this.parametricRimLensMap.set(key, existing);
      return toPackResult(existing, true);
    }

    const innerFadeSpan = Math.min(12, Math.max(2, wedgeLim * 0.35));
    const outerFadeSpan = Math.min(8, Math.max(2, guardPad * 0.15));
    const builtTaps =
      mode === 'l-panel-open' || mode === 'rect-single-edge'
        ? renderParametricOpenOctantTaps(
            this.doc,
            mode,
            rawParams.shape!,
            n,
            guardPad,
            wedgeLim,
            innerFadeSpan,
            outerFadeSpan,
            MAX_RIM_LENS_DIM,
            safeInnerR
          )
        : (renderParametricRectOctantShells(
            this.doc,
            mode,
            fixedDim,
            cornerR,
            n,
            guardPad,
            [wedgeLim],
            [innerFadeSpan],
            outerFadeSpan
          )[0] ?? []);

    const encCanvas = (c: HTMLCanvasElement): CacheEntry => {
      const e = encodeCanvasSync(c, this.mode, this.doc);
      if (e.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      return e;
    };
    const cached: CachedParametricRimLensPack = {
      mode,
      guardPad,
      taps: builtTaps.map((t) => ({
        octant: t.octant,
        dirX: t.dirX,
        dirY: t.dirY,
        bboxSpec: t.bboxSpec,
        maskTiles: t.maskTiles.map((mt) => ({ entry: encCanvas(mt.canvas), spec: mt.spec })),
      })),
    };
    this.parametricRimLensMap.set(key, cached);

    const maxPacks = Math.max(8, Math.floor(this.maxEntries / 2));
    if (this.parametricRimLensMap.size > maxPacks) {
      const oldestKey = this.parametricRimLensMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.parametricRimLensMap.get(oldestKey);
        this.parametricRimLensMap.delete(oldestKey);
        if (evicted) {
          this.revokeParametricRimLensPack(evicted);
        }
      }
    }

    return toPackResult(cached, false);
  }

  private storeParametricMaskPack(
    key: string,
    mode: ParametricLayoutMode,
    builtTiles: BuiltParametricMaskTile[]
  ): ParametricMaskPackResult {
    const tiles: CachedParametricMaskTile[] = [];
    for (let i = 0; i < builtTiles.length; i++) {
      const t = builtTiles[i];
      const entry = encodeCanvasSync(t.canvas, this.mode, this.doc);
      if (entry.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      tiles.push({ entry, spec: t.spec });
    }
    const created: CachedParametricMaskPack = { mode, tiles };
    this.parametricMaskMap.set(key, created);

    if (this.parametricMaskMap.size > this.maxEntries) {
      const oldestKey = this.parametricMaskMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.parametricMaskMap.get(oldestKey);
        this.parametricMaskMap.delete(oldestKey);
        if (evicted) {
          this.revokeParametricMaskPack(evicted);
        }
      }
    }

    return {
      mode: created.mode,
      tiles: created.tiles.map((t) => ({ url: t.entry.url, spec: t.spec })),
      cacheHit: false,
    };
  }

  private revokeParametricMaskPack(pack: CachedParametricMaskPack): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < pack.tiles.length; i++) {
      const item = pack.tiles[i].entry;
      if (item.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    }
  }

  private revokeParametricRimLensPack(pack: CachedParametricRimLensPack): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < pack.taps.length; i++) {
      const mt = pack.taps[i].maskTiles;
      for (let j = 0; j < mt.length; j++) {
        if (mt[j].entry.isObjectUrl) {
          urlApi.revokeObjectURL(mt[j].entry.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }
  }

  private revokeParametricGpuPack(pack: CachedParametricGpuRefractPack): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let s = 0; s < pack.shells.length; s++) {
      const sh = pack.shells[s];
      for (let i = 0; i < sh.taps.length; i++) {
        const mt = sh.taps[i].maskTiles;
        for (let j = 0; j < mt.length; j++) {
          if (mt[j].entry.isObjectUrl) {
            urlApi.revokeObjectURL(mt[j].entry.url);
            this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
          }
        }
      }
      for (let i = 0; i < sh.postMaskTiles.length; i++) {
        if (sh.postMaskTiles[i].entry.isObjectUrl) {
          urlApi.revokeObjectURL(sh.postMaskTiles[i].entry.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }
  }

  getClipSdfMap(params: ClipSdfMapParams): ClipSdfLookupResult {
    const key =
      `clipsdf:${roundKey(params.width, 2)}x${roundKey(params.height, 2)}` +
      `:r${roundKey(params.cornerRadius, 1)}` +
      `:n${roundKey(params.squircleExponent, 2)}` +
      `:${serializeShapeKey(params.shape)}`;

    const existing = this.clipSdfMap.get(key);
    if (existing) {
      this.clipSdfMap.delete(key);
      this.clipSdfMap.set(key, existing);
      return {
        url: existing.entry.url,
        sdfRangePx: existing.sdfRangePx,
        zeroLevel: existing.zeroLevel,
        cacheHit: true,
      };
    }

    const built = renderClipSdfCanvas(this.doc, params);
    const encoded = encodeCanvasSync(built.canvas, this.mode, this.doc);
    if (encoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }

    const created: ClipSdfCacheEntry = {
      entry: encoded,
      sdfRangePx: built.sdfRangePx,
      zeroLevel: built.zeroLevel,
    };
    this.clipSdfMap.set(key, created);

    if (this.clipSdfMap.size > this.maxEntries) {
      const oldestKey = this.clipSdfMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.clipSdfMap.get(oldestKey);
        this.clipSdfMap.delete(oldestKey);
        if (evicted?.entry.isObjectUrl) {
          const urlApi = this.doc.defaultView?.URL ?? URL;
          urlApi.revokeObjectURL(evicted.entry.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }

    return {
      url: created.entry.url,
      sdfRangePx: created.sdfRangePx,
      zeroLevel: created.zeroLevel,
      cacheHit: false,
    };
  }

  getStats(): SdfCacheStats {
    return {
      entries:
        this.map.size +
        this.tiledMap.size +
        this.gpuRefractMap.size +
        this.rimLensMap.size +
        this.clipSdfMap.size +
        this.parametricMaskMap.size +
        this.parametricGpuRefractMap.size +
        this.parametricRimLensMap.size,
      activeObjectUrls: this.activeObjectUrls,
    };
  }

  dispose(): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (const entry of this.map.values()) {
      if (entry.isObjectUrl) {
        urlApi.revokeObjectURL(entry.url);
      }
    }
    this.map.clear();
    for (const tiled of this.tiledMap.values()) {
      this.revokeTiledEntryUrls(tiled);
    }
    this.tiledMap.clear();
    for (const tuple of this.gpuRefractMap.values()) {
      this.revokeGpuTupleUrls(tuple);
    }
    this.gpuRefractMap.clear();
    for (const lens of this.rimLensMap.values()) {
      this.revokeRimLensUrls(lens);
    }
    this.rimLensMap.clear();
    for (const clip of this.clipSdfMap.values()) {
      if (clip.entry.isObjectUrl) {
        urlApi.revokeObjectURL(clip.entry.url);
      }
    }
    this.clipSdfMap.clear();
    for (const pack of this.parametricMaskMap.values()) {
      this.revokeParametricMaskPack(pack);
    }
    this.parametricMaskMap.clear();
    for (const pack of this.parametricGpuRefractMap.values()) {
      this.revokeParametricGpuPack(pack);
    }
    this.parametricGpuRefractMap.clear();
    for (const pack of this.parametricRimLensMap.values()) {
      this.revokeParametricRimLensPack(pack);
    }
    this.parametricRimLensMap.clear();
    this.activeObjectUrls = 0;
  }

  private revokeTiledEntryUrls(entry: CachedTiledMaskEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < entry.tiles.length; i++) {
      const item = entry.tiles[i].entry;
      if (item.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    }
  }

  private revokeRimLensUrls(tuple: RimLensingCacheEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    for (let i = 0; i < tuple.taps.length; i++) {
      const item = tuple.taps[i].entry;
      if (item.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    }
  }

  private revokeGpuTupleUrls(tuple: GpuRefractionCacheEntry): void {
    const urlApi = this.doc.defaultView?.URL ?? URL;
    const revokeItem = (item: CacheEntry | null): void => {
      if (item?.isObjectUrl) {
        urlApi.revokeObjectURL(item.url);
        this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
      }
    };
    for (let s = 0; s < tuple.shells.length; s++) {
      const shell = tuple.shells[s];
      for (let i = 0; i < shell.taps.length; i++) {
        revokeItem(shell.taps[i].entry);
      }
      for (let i = 0; i < shell.postMaskTiles.length; i++) {
        revokeItem(shell.postMaskTiles[i].entry);
      }
    }
  }

  private getOrCreateTiled(
    key: string,
    fullWidth: number,
    fullHeight: number,
    renderFn: () => BuiltMaskTile[]
  ): SdfCacheLookupResult {
    const toLookup = (
      entry: CachedTiledMaskEntry,
      cacheHit: boolean
    ): SdfCacheLookupResult => {
      const singleFull =
        entry.tiles.length === 1 &&
        Math.abs(entry.tiles[0].x) <= 1e-3 &&
        Math.abs(entry.tiles[0].y) <= 1e-3 &&
        Math.abs(entry.tiles[0].width - entry.fullWidth) <= 1e-3 &&
        Math.abs(entry.tiles[0].height - entry.fullHeight) <= 1e-3;
      return {
        url: entry.tiles[0]?.entry.url ?? '',
        tiles: singleFull
          ? undefined
          : entry.tiles.map((t) => ({
              url: t.entry.url,
              x: t.x,
              y: t.y,
              width: t.width,
              height: t.height,
            })),
        cacheHit,
      };
    };

    const existing = this.tiledMap.get(key);
    if (existing) {
      this.tiledMap.delete(key);
      this.tiledMap.set(key, existing);
      return toLookup(existing, true);
    }

    const built = renderFn();
    const tiles: CachedMaskTile[] = [];
    for (let i = 0; i < built.length; i++) {
      const t = built[i];
      const encoded = encodeCanvasSync(t.canvas, this.mode, this.doc);
      if (encoded.isObjectUrl) {
        this.activeObjectUrls += 1;
      }
      tiles.push({
        entry: encoded,
        x: t.x,
        y: t.y,
        width: t.width,
        height: t.height,
      });
    }
    const created: CachedTiledMaskEntry = { tiles, fullWidth, fullHeight };
    this.tiledMap.set(key, created);

    if (this.tiledMap.size > this.maxEntries) {
      const oldestKey = this.tiledMap.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.tiledMap.get(oldestKey);
        this.tiledMap.delete(oldestKey);
        if (evicted) {
          this.revokeTiledEntryUrls(evicted);
        }
      }
    }

    return toLookup(created, false);
  }

  private getOrCreate(
    key: string,
    renderFn: () => HTMLCanvasElement
  ): SdfCacheLookupResult {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
      this.map.set(key, existing);
      return { url: existing.url, cacheHit: true };
    }

    const canvas = renderFn();
    const encoded = encodeCanvasSync(canvas, this.mode, this.doc);
    this.map.set(key, encoded);
    if (encoded.isObjectUrl) {
      this.activeObjectUrls += 1;
    }

    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = this.map.get(oldestKey);
        this.map.delete(oldestKey);
        if (evicted?.isObjectUrl) {
          const urlApi = this.doc.defaultView?.URL ?? URL;
          urlApi.revokeObjectURL(evicted.url);
          this.activeObjectUrls = Math.max(0, this.activeObjectUrls - 1);
        }
      }
    }

    return { url: encoded.url, cacheHit: false };
  }
}

