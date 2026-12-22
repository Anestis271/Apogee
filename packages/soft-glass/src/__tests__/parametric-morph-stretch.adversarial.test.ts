import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SOFT_GLASS_BASE_OPTICS,
  buildShapeClipPathData,
  clearSoftGlassModuleCaches,
  computeGpuShellRatios,
  computeMaxSafeRefractionScale,
  computeParametricMaskCap,
  createSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  resolveParametricLayoutMode,
} from '../index';

function mockRect(
  el: HTMLElement,
  rect: { top: number; left: number; width: number; height: number }
): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

interface Canvas2DRecorder {
  readonly getEncodeCount: () => number;
  readonly getImageDataCalls: () => number;
  restore(): void;
}

function installCanvas2DRecorder(prefix = 'morph'): Canvas2DRecorder {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const buffers = new WeakMap<
    HTMLCanvasElement,
    { width: number; height: number; data: Uint8ClampedArray }
  >();
  let encodes = 0;
  let getImageDataCalls = 0;

  const ensureBuffer = (canvas: HTMLCanvasElement) => {
    const w = Math.max(0, Math.floor(canvas.width || 0));
    const h = Math.max(0, Math.floor(canvas.height || 0));
    const existing = buffers.get(canvas);
    if (existing && existing.width === w && existing.height === h) {
      return existing;
    }
    const next = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    buffers.set(canvas, next);
    return next;
  };

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type !== '2d') return null;
    const canvas = this;
    return {
      canvas,
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
      }),
      putImageData: (img: ImageData, dx = 0, dy = 0) => {
        const buf = ensureBuffer(canvas);
        for (let y = 0; y < img.height; y += 1) {
          const ty = dy + y;
          if (ty < 0 || ty >= buf.height) continue;
          for (let x = 0; x < img.width; x += 1) {
            const tx = dx + x;
            if (tx < 0 || tx >= buf.width) continue;
            const si = (y * img.width + x) * 4;
            const di = (ty * buf.width + tx) * 4;
            buf.data[di] = img.data[si];
            buf.data[di + 1] = img.data[si + 1];
            buf.data[di + 2] = img.data[si + 2];
            buf.data[di + 3] = img.data[si + 3];
          }
        }
      },
      drawImage: () => {
        ensureBuffer(canvas);
      },
      clearRect: () => {
        ensureBuffer(canvas).data.fill(0);
      },
      getImageData: () => {
        getImageDataCalls += 1;
        throw new Error('getImageData is strictly forbidden on renderer main thread');
      },
    } as unknown as CanvasRenderingContext2D;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(function (this: HTMLCanvasElement) {
    ensureBuffer(this);
    encodes += 1;
    return `data:image/png;base64,${btoa(`${prefix}-${encodes}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  return {
    getEncodeCount: () => encodes,
    getImageDataCalls: () => getImageDataCalls,
    restore: () => {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

interface ControlledResizeObserverHarness {
  trigger(
    el: Element,
    dims?: {
      borderBoxWidth?: number;
      borderBoxHeight?: number;
    }
  ): void;
  restore(): void;
}

function installControlledResizeObserver(): ControlledResizeObserverHarness {
  const origRO = globalThis.ResizeObserver;
  const origWinRO = window.ResizeObserver;
  const instances = new Set<MockRO>();

  class MockRO implements ResizeObserver {
    readonly cb: ResizeObserverCallback;
    readonly observed = new Set<Element>();

    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      instances.add(this);
    }

    observe(target: Element): void {
      this.observed.add(target);
    }

    unobserve(target: Element): void {
      this.observed.delete(target);
    }

    disconnect(): void {
      this.observed.clear();
      instances.delete(this);
    }
  }

  globalThis.ResizeObserver = MockRO as unknown as typeof ResizeObserver;
  (window as unknown as Record<string, unknown>).ResizeObserver = MockRO;

  return {
    trigger(el, dims) {
      const rect = el.getBoundingClientRect();
      const bw = dims?.borderBoxWidth ?? rect.width;
      const bh = dims?.borderBoxHeight ?? rect.height;
      const entry = {
        target: el,
        borderBoxSize: [{ inlineSize: bw, blockSize: bh }],
        contentBoxSize: [{ inlineSize: bw, blockSize: bh }],
        contentRect: {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          width: bw,
          height: bh,
          right: bw,
          bottom: bh,
          toJSON: () => ({}),
        },
      } as unknown as ResizeObserverEntry;

      for (const inst of Array.from(instances)) {
        if (inst.observed.has(el)) {
          inst.cb([entry], inst as unknown as ResizeObserver);
        }
      }
    },
    restore() {
      instances.clear();
      globalThis.ResizeObserver = origRO;
      (window as unknown as Record<string, unknown>).ResizeObserver = origWinRO;
    },
  };
}

interface ControlledIntersectionObserverHarness {
  setIntersecting(el: Element, isIntersecting: boolean): void;
  restore(): void;
}

function installControlledIntersectionObserver(): ControlledIntersectionObserverHarness {
  const origIO = globalThis.IntersectionObserver;
  const origWinIO = window.IntersectionObserver;
  const instances = new Set<MockIO>();

  class MockIO implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds: ReadonlyArray<number> = [0];
    readonly cb: IntersectionObserverCallback;
    readonly observed = new Set<Element>();

    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb;
      instances.add(this);
    }

    observe(target: Element): void {
      this.observed.add(target);
    }

    unobserve(target: Element): void {
      this.observed.delete(target);
    }

    disconnect(): void {
      this.observed.clear();
      instances.delete(this);
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  globalThis.IntersectionObserver = MockIO as unknown as typeof IntersectionObserver;
  (window as unknown as Record<string, unknown>).IntersectionObserver = MockIO;

  return {
    setIntersecting(el, isIntersecting) {
      const entry = {
        target: el,
        isIntersecting,
        intersectionRatio: isIntersecting ? 1 : 0,
        boundingClientRect: el.getBoundingClientRect(),
        intersectionRect: el.getBoundingClientRect(),
        rootBounds: null,
        time: performance.now(),
      } as unknown as IntersectionObserverEntry;
      for (const inst of Array.from(instances)) {
        if (inst.observed.has(el)) {
          inst.cb([entry], inst as unknown as IntersectionObserver);
        }
      }
    },
    restore() {
      instances.clear();
      globalThis.IntersectionObserver = origIO;
      (window as unknown as Record<string, unknown>).IntersectionObserver = origWinIO;
    },
  };
}

interface ManualRafHarness {
  flushAll(maxSteps?: number): number;
  restore(): void;
}

function installManualRaf(): ManualRafHarness {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;

  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();

  const rafImpl = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  const cafImpl = ((id: number) => {
    queue.delete(id);
  }) as typeof cancelAnimationFrame;

  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;
  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;

  return {
    flushAll(maxSteps = 16) {
      let total = 0;
      for (let i = 0; i < maxSteps && queue.size > 0; i += 1) {
        const batch = Array.from(queue.entries());
        queue.clear();
        for (const [, cb] of batch) {
          cb(performance.now());
          total += 1;
        }
      }
      return total;
    },
    restore() {
      queue.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
    },
  };
}

function assertValidSvgFilterGraph(filterEl: Element, label: string): void {
  expect(filterEl.namespaceURI, `${label}: filter namespace`).toBe('http://www.w3.org/2000/svg');
  const defined = new Set<string>([
    'SourceGraphic',
    'SourceAlpha',
    'BackgroundImage',
    'BackgroundAlpha',
    'FillPaint',
    'StrokePaint',
  ]);
  const numericAttrs = [
    'x',
    'y',
    'width',
    'height',
    'dx',
    'dy',
    'k1',
    'k2',
    'k3',
    'k4',
    'scale',
    'slope',
    'intercept',
    'amplitude',
    'exponent',
    'offset',
  ];

  const primitives = Array.from(filterEl.children);
  expect(primitives.length, `${label}: non-empty filter`).toBeGreaterThan(0);

  for (let i = 0; i < primitives.length; i += 1) {
    const prim = primitives[i];
    const tag = `${label}#${i}:${prim.localName}(${prim.getAttribute('result') ?? ''})`;
    const inAttr = prim.getAttribute('in');
    if (inAttr !== null) {
      expect(defined.has(inAttr), `${tag}: dangling in="${inAttr}"`).toBe(true);
    }
    const in2Attr = prim.getAttribute('in2');
    if (in2Attr !== null) {
      expect(defined.has(in2Attr), `${tag}: dangling in2="${in2Attr}"`).toBe(true);
    }
    if (prim.localName === 'feMerge') {
      for (const node of Array.from(prim.children)) {
        const mn = node.getAttribute('in');
        if (mn !== null) {
          expect(defined.has(mn), `${tag}: dangling feMergeNode in="${mn}"`).toBe(true);
        }
      }
    }
    for (const attr of numericAttrs) {
      const raw = prim.getAttribute(attr);
      if (raw !== null) {
        const val = Number(raw);
        expect(Number.isFinite(val), `${tag}: non-finite ${attr}="${raw}"`).toBe(true);
        if (attr === 'width' || attr === 'height') {
          expect(val, `${tag}: negative ${attr}=${val}`).toBeGreaterThanOrEqual(0);
        }
      }
    }
    const res = prim.getAttribute('result');
    if (res) defined.add(res);
  }
}

function snapshotFilterGeometry(filterEl: Element): {
  root: Record<string, string | null>;
  children: Array<Record<string, string | null>>;
} {
  const geomAttrs = ['x', 'y', 'width', 'height', 'dx', 'dy', 'stdDeviation', 'scale'];
  const root: Record<string, string | null> = {};
  for (const attr of geomAttrs) {
    if (filterEl.hasAttribute(attr)) root[attr] = filterEl.getAttribute(attr);
  }
  const children = Array.from(filterEl.children).map((child) => {
    const entry: Record<string, string | null> = {
      tag: child.tagName,
      result: child.getAttribute('result'),
    };
    for (const attr of geomAttrs) {
      if (child.hasAttribute(attr)) entry[attr] = child.getAttribute(attr);
    }
    return entry;
  });
  return { root, children };
}

function assertFilterGeometryMatchesOracle(
  actualFilter: Element,
  oracleFilter: Element,
  label: string
): void {
  const actual = snapshotFilterGeometry(actualFilter);
  const oracle = snapshotFilterGeometry(oracleFilter);

  const rootKeys = new Set([...Object.keys(actual.root), ...Object.keys(oracle.root)]);
  for (const key of rootKeys) {
    const av = Number(actual.root[key]);
    const ov = Number(oracle.root[key]);
    if (Number.isFinite(av) && Number.isFinite(ov)) {
      expect(
        Math.abs(av - ov),
        `${label}: root.${key} actual=${av} vs oracle=${ov}`
      ).toBeLessThanOrEqual(0.05);
    } else {
      expect(actual.root[key], `${label}: root.${key}`).toBe(oracle.root[key]);
    }
  }

  expect(actual.children.length, `${label}: primitive count`).toBe(oracle.children.length);
  for (let i = 0; i < actual.children.length; i += 1) {
    const ac = actual.children[i];
    const oc = oracle.children[i];
    expect(ac.tag, `${label}[${i}] tag`).toBe(oc.tag);
    expect(ac.result, `${label}[${i}] result`).toBe(oc.result);
    const keys = new Set([...Object.keys(ac), ...Object.keys(oc)]);
    for (const key of keys) {
      if (key === 'tag' || key === 'result') continue;
      const aNums = (ac[key] ?? '').trim().split(/\s+/).map(Number);
      const oNums = (oc[key] ?? '').trim().split(/\s+/).map(Number);
      expect(aNums.length, `${label}[${i}].${key} arity`).toBe(oNums.length);
      for (let k = 0; k < aNums.length; k += 1) {
        expect(
          Math.abs(aNums[k] - oNums[k]),
          `${label}[${i}](${ac.tag}:${ac.result}).${key}[${k}] actual=${ac[key]} vs oracle=${oc[key]}`
        ).toBeLessThanOrEqual(0.05);
      }
    }
  }
}

interface FeImageRect {
  readonly result: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Traces every `<feComposite operator="arithmetic" k2="1" k3="1">` bipartite mask merge in
 * a `rect-2d` `<filter>` back to its leaf `<feImage>` tiles and verifies that:
 * 1. Top-row tiles never overlap bottom-row tiles (`top.y + top.height <= bottom.y + 1px`),
 * 2. Left-column tiles never overlap right-column tiles (`left.x + left.width <= right.x + 1px`),
 * 3. No pair of tiles combined via arithmetic addition has an overlap area exceeding 1px along both axes.
 */
function assertZeroArithmeticMaskTileOverlap(
  filterEl: Element,
  liveW: number,
  liveH: number,
  label: string
): number {
  const byResult = new Map<string, Element>();
  for (const child of Array.from(filterEl.children)) {
    const res = child.getAttribute('result');
    if (res) byResult.set(res, child);
  }

  const collectFeImageLeaves = (resultName: string | null, seen = new Set<string>()): FeImageRect[] => {
    if (!resultName || seen.has(resultName)) return [];
    seen.add(resultName);
    const node = byResult.get(resultName);
    if (!node) return [];
    if (node.localName === 'feImage') {
      const x = Number(node.getAttribute('x') ?? 0);
      const y = Number(node.getAttribute('y') ?? 0);
      const width = Number(node.getAttribute('width') ?? 0);
      const height = Number(node.getAttribute('height') ?? 0);
      return [{ result: resultName, x, y, width, height }];
    }
    if (node.localName === 'feMerge') {
      const out: FeImageRect[] = [];
      for (const mn of Array.from(node.children)) {
        out.push(...collectFeImageLeaves(mn.getAttribute('in'), seen));
      }
      return out;
    }
    return [];
  };

  let checkedArithmeticGroups = 0;
  for (const child of Array.from(filterEl.children)) {
    if (
      child.localName !== 'feComposite' ||
      child.getAttribute('operator') !== 'arithmetic' ||
      Number(child.getAttribute('k2') ?? 0) !== 1 ||
      Number(child.getAttribute('k3') ?? 0) !== 1
    ) {
      continue;
    }
    const groupA = collectFeImageLeaves(child.getAttribute('in'));
    const groupB = collectFeImageLeaves(child.getAttribute('in2'));
    if (groupA.length === 0 || groupB.length === 0) continue;
    const allTiles = [...groupA, ...groupB];
    checkedArithmeticGroups += 1;

    const groupResult = child.getAttribute('result') ?? 'arith';

    // All tile coordinates must be finite, non-negative dimensions, and within live box tolerance
    for (const t of allTiles) {
      expect(Number.isFinite(t.x) && Number.isFinite(t.y), `${label}:${groupResult}:${t.result} finite pos`).toBe(true);
      expect(t.width, `${label}:${groupResult}:${t.result} width >= 0`).toBeGreaterThanOrEqual(0);
      expect(t.height, `${label}:${groupResult}:${t.result} height >= 0`).toBeGreaterThanOrEqual(0);
      expect(t.x + t.width, `${label}:${groupResult}:${t.result} within liveW`).toBeLessThanOrEqual(
        Math.ceil(liveW) + 1.5
      );
      expect(t.y + t.height, `${label}:${groupResult}:${t.result} within liveH`).toBeLessThanOrEqual(
        Math.ceil(liveH) + 1.5
      );
    }

    // Check EVERY pair of tiles inside this arithmetic mask group for overlap > 1px
    const overlaps: string[] = [];
    for (let i = 0; i < allTiles.length; i += 1) {
      const a = allTiles[i];
      if (a.width <= 0 || a.height <= 0) continue;
      for (let j = i + 1; j < allTiles.length; j += 1) {
        const b = allTiles[j];
        if (b.width <= 0 || b.height <= 0) continue;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (overlapX > 1 && overlapY > 1) {
          overlaps.push(
            `${a.result}(${a.x},${a.y},${a.width}x${a.height}) vs ${b.result}(${b.x},${b.y},${b.width}x${b.height}) [overlap=${overlapX.toFixed(2)}x${overlapY.toFixed(2)}px]`
          );
        }
      }
    }
    expect(
      overlaps,
      `${label} [${groupResult}]: arithmetic mask tiles must not overlap > 1px (all tiles: ${allTiles
        .map((t) => `${t.result}=[${t.x},${t.y},${t.width}x${t.height}]`)
        .join(', ')})`
    ).toEqual([]);

    // Explicitly verify top-row tiles stay strictly above bottom-row tiles (y + height <= bottom.y + 1px)
    const midY = liveH / 2;
    const topTiles = allTiles.filter((t) => t.height > 0 && t.y < 1 && t.y + t.height <= midY + 1.5);
    const bottomTiles = allTiles.filter((t) => t.height > 0 && t.y >= midY - 1.5 && t.y + t.height >= liveH - 2);
    for (const topT of topTiles) {
      for (const botT of bottomTiles) {
        const horizOverlap = Math.min(topT.x + topT.width, botT.x + botT.width) - Math.max(topT.x, botT.x);
        if (horizOverlap > 1) {
          expect(
            topT.y + topT.height,
            `${label}[${groupResult}]: top tile ${topT.result} (y=${topT.y}, h=${topT.height}) overlaps bottom tile ${botT.result} (y=${botT.y})`
          ).toBeLessThanOrEqual(botT.y + 1);
        }
      }
    }
  }

  return checkedArithmeticGroups;
}

describe('Adversarial: SvgGlassFilterEngine Rapid Cross-Bucket Parametric Morphing & Proportional Clamping', () => {
  let ro: ControlledResizeObserverHarness | null = null;
  let io: ControlledIntersectionObserverHarness | null = null;
  let raf: ManualRafHarness | null = null;
  let canvasRec: Canvas2DRecorder | null = null;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
    });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900);
    ro = installControlledResizeObserver();
    io = installControlledIntersectionObserver();
    raf = installManualRaf();
    canvasRec = installCanvas2DRecorder('morph-stretch');
  });

  afterEach(() => {
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    canvasRec?.restore();
    canvasRec = null;
    raf?.restore();
    raf = null;
    io?.restore();
    io = null;
    ro?.restore();
    ro = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('1. stretches in-place with 0 toDataURL encodes and 0 <filter> creations across rapid multi-frame rect-1d-x -> rect-2d height sweep (42->48->54->60->70->82px), tracking live filter bounds & squircle clip on every frame, then commits ONE exact settle rebuild after >=75ms', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    const origCreateElementNS = document.createElementNS.bind(document);
    let filterElementCreations = 0;
    const createNsSpy = vi.spyOn(document, 'createElementNS').mockImplementation(((
      ns: string | null,
      qualifiedName: string,
      options?: ElementCreationOptions
    ) => {
      if (qualifiedName === 'filter') {
        filterElementCreations += 1;
      }
      return origCreateElementNS(ns, qualifiedName, options);
    }) as typeof document.createElementNS);

    try {
      const el = document.createElement('div');
      const cornerRadius = 22;
      const squircleExponent = 2.0;
      mockRect(el, { top: 600, left: 400, width: 236, height: 42 });
      document.body.appendChild(el);

      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });

      const initialDiag = handle.getDiagnostics();
      expect(initialDiag.parametricActive).toBe(true);
      expect(initialDiag.refractionMode).toBe('displacement');
      expect(parseFloat(el.style.borderRadius), 'initial 236x42 borderRadius').toBeCloseTo(
        cornerRadius,
        2
      );
      const initialFilterId = initialDiag.filterId;
      const initialFilterNode = document.getElementById(initialFilterId)!;
      expect(initialFilterNode).not.toBeNull();

      // Confirm 236x42 starts in rect-1d-x (below 2*cap + 2)
      const cap = computeParametricMaskCap(cornerRadius, SOFT_GLASS_BASE_OPTICS.bevelWidth);
      expect(resolveParametricLayoutMode(236, 42, { kind: 'rect' }, cap)).toBe('rect-1d-x');

      // Kick off rapid multi-frame resize cadence with an initial same-bucket width frame (236x42 -> 244x42),
      // proving same-bucket frames stamp the rapid-resize clock with 0 encodes so EVERY subsequent
      // cross-bucket height step (48 -> 54 -> 60 -> 70 -> 82, 16ms < 120ms apart) stretches with 0 encodes!
      vi.advanceTimersByTime(200);
      const encodesBeforeSweep = canvasRec!.getEncodeCount();
      const filterCreationsBeforeSweep = filterElementCreations;
      const defsCountBeforeSweep = document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter').length;

      mockRect(el, { top: 600, left: 400, width: 244, height: 42 });
      ro!.trigger(el, { borderBoxWidth: 244, borderBoxHeight: 42 });
      expect(canvasRec!.getEncodeCount(), 'lead-in same-bucket frame: 0 encodes').toBe(encodesBeforeSweep);
      expect(filterElementCreations, 'lead-in same-bucket frame: 0 <filter> creations').toBe(
        filterCreationsBeforeSweep
      );

      const sweepFrames: Array<[number, number]> = [
        [280, 48],
        [340, 54],
        [410, 60],
        [490, 70],
        [568, 82],
      ];

      for (const [w, h] of sweepFrames) {
        vi.advanceTimersByTime(16);
        mockRect(el, { top: 600 - (h - 42), left: 400, width: w, height: h });
        ro!.trigger(el, { borderBoxWidth: w, borderBoxHeight: h });

        // Zero mid-morph PNG encodes and zero mid-morph <filter> DOM creations / ID swaps!
        expect(
          canvasRec!.getEncodeCount(),
          `frame ${w}x${h}: 0 mid-morph canvas.toDataURL encodes`
        ).toBe(encodesBeforeSweep);
        expect(
          filterElementCreations,
          `frame ${w}x${h}: 0 mid-morph <filter> DOM node creations`
        ).toBe(filterCreationsBeforeSweep);
        expect(handle.getDiagnostics().filterId, `frame ${w}x${h}: filterId unchanged`).toBe(
          initialFilterId
        );
        expect(document.getElementById(initialFilterId)).toBe(initialFilterNode);
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(
          defsCountBeforeSweep
        );

        // Live <filter> width & height attributes MUST track the live box on every single frame!
        expect(
          Number(initialFilterNode.getAttribute('width')),
          `frame ${w}x${h}: <filter> width tracks live box`
        ).toBe(Math.ceil(w));
        expect(
          Number(initialFilterNode.getAttribute('height')),
          `frame ${w}x${h}: <filter> height tracks live box`
        ).toBe(Math.ceil(h));

        // Live border-radius tracks cornerRadius on every frame (circular squircleExponent=2.0 fast-path)
        expect(
          parseFloat(el.style.borderRadius),
          `frame ${w}x${h}: borderRadius tracks live box`
        ).toBeCloseTo(cornerRadius, 2);

        assertValidSvgFilterGraph(initialFilterNode, `rapid-sweep-${w}x${h}`);
      }

      // Before debounce completes (e.g. 50ms < 75ms), settle rebuild MUST NOT have fired prematurely
      vi.advanceTimersByTime(50);
      expect(canvasRec!.getEncodeCount(), 'no premature rebuild at 50ms').toBe(encodesBeforeSweep);
      expect(filterElementCreations, 'no premature <filter> creation at 50ms').toBe(
        filterCreationsBeforeSweep
      );

      // After settling (>= 75ms debounce), ONE single exact settle rebuild commits exact pixel-accurate <filter>
      vi.advanceTimersByTime(30); // total 80ms since last RO frame
      const encodesAfterSettle = canvasRec!.getEncodeCount();
      const filterCreationsAfterSettle = filterElementCreations;
      const settledFilterId = handle.getDiagnostics().filterId;
      const settledFilterNode = document.getElementById(settledFilterId)!;

      expect(settledFilterNode).not.toBeNull();
      expect(filterCreationsAfterSettle).toBe(filterCreationsBeforeSweep + 1);
      expect(handle.getDiagnostics().width).toBe(568);
      expect(handle.getDiagnostics().height).toBe(82);
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      assertValidSvgFilterGraph(settledFilterNode, 'rapid-sweep-settled-568x82');

      // Advancing timers much further MUST cause ZERO additional rebuilds or encodes (check BEFORE creating oracle!)
      vi.advanceTimersByTime(500);
      expect(canvasRec!.getEncodeCount(), '0 extra encodes after settle').toBe(encodesAfterSettle);
      expect(filterElementCreations, '0 extra <filter> creations after settle').toBe(
        filterCreationsAfterSettle
      );
      expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(1);

      // Compare against a freshly built oracle filter at 568x82 (exact geometry & primitive parity!)
      const oracleEl = document.createElement('div');
      mockRect(oracleEl, { top: 560, left: 400, width: 568, height: 82 });
      document.body.appendChild(oracleEl);
      const oracleHandle = oracleEngine.attachSurface(oracleEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      const oracleFilterNode = document.getElementById(oracleHandle.getDiagnostics().filterId)!;
      assertFilterGeometryMatchesOracle(settledFilterNode, oracleFilterNode, 'settled-568x82-vs-oracle');

      oracleHandle.dispose();
      handle.dispose();
      expect(canvasRec!.getImageDataCalls()).toBe(0);
    } finally {
      createNsSpy.mockRestore();
      oracleEngine.dispose();
      engine.dispose();
    }
  });

  it('2. detects WAAPI-running animation on the surface parent even after long idle (>= 500ms), stretching from frame 1 with 0 encodes / 0 rebuilds and settling cleanly once animation ends', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    const origCreateElementNS = document.createElementNS.bind(document);
    let filterCreations = 0;
    const createNsSpy = vi.spyOn(document, 'createElementNS').mockImplementation(((
      ns: string | null,
      qualifiedName: string,
      options?: ElementCreationOptions
    ) => {
      if (qualifiedName === 'filter') filterCreations += 1;
      return origCreateElementNS(ns, qualifiedName, options);
    }) as typeof document.createElementNS);

    try {
      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);

      const cornerRadius = 22;
      const squircleExponent = 3.2;
      mockRect(el, { top: 600, left: 400, width: 236, height: 42 });

      let parentPlayState: AnimationPlayState = 'running';
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => [{ playState: parentPlayState } as Animation],
      });

      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      const initialId = handle.getDiagnostics().filterId;
      const initialNode = document.getElementById(initialId)!;

      // Wait a full 1000ms (> 150ms discrete threshold!) so ONLY parent WAAPI running signals active morph
      vi.advanceTimersByTime(1000);
      const encodesBefore = canvasRec!.getEncodeCount();
      const creationsBefore = filterCreations;

      // Single frame step from 42 -> 48 -> 54 -> 60 -> 70 -> 82 even with wide 40ms spacing
      const steps: Array<[number, number]> = [
        [270, 48],
        [320, 54],
        [390, 60],
        [480, 70],
        [568, 82],
      ];
      for (const [w, h] of steps) {
        mockRect(el, { top: 560, left: 400, width: w, height: h });
        ro!.trigger(el, { borderBoxWidth: w, borderBoxHeight: h });

        expect(canvasRec!.getEncodeCount(), `WAAPI step ${w}x${h}: 0 encodes`).toBe(encodesBefore);
        expect(filterCreations, `WAAPI step ${w}x${h}: 0 <filter> creations`).toBe(creationsBefore);
        expect(handle.getDiagnostics().filterId).toBe(initialId);
        expect(document.getElementById(initialId)).toBe(initialNode);
        expect(Number(initialNode.getAttribute('width'))).toBe(Math.ceil(w));
        expect(Number(initialNode.getAttribute('height'))).toBe(Math.ceil(h));
        const expectedPath = buildShapeClipPathData(w, h, cornerRadius, squircleExponent, {
          kind: 'rect',
        });
        expect(el.style.clipPath.replace(/'/g, '"')).toBe(`path("${expectedPath}")`);
        vi.advanceTimersByTime(40);
      }

      // Animation finishes and debounce settles (>= 75ms since last RO trigger; already 40ms elapsed)
      parentPlayState = 'finished';
      vi.advanceTimersByTime(40); // total 80ms since last frame

      expect(filterCreations).toBe(creationsBefore + 1);
      const settledNode = document.getElementById(handle.getDiagnostics().filterId)!;
      assertValidSvgFilterGraph(settledNode, 'waapi-settled');

      const oracleEl = document.createElement('div');
      mockRect(oracleEl, { top: 560, left: 400, width: 568, height: 82 });
      document.body.appendChild(oracleEl);
      const oracleHandle = oracleEngine.attachSurface(oracleEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        skipFilterSdfClip: true,
        viewportCulling: false,
      });
      assertFilterGeometryMatchesOracle(
        settledNode,
        document.getElementById(oracleHandle.getDiagnostics().filterId)!,
        'waapi-settled-vs-oracle'
      );

      // Fail-safe check: throwing parent.getAnimations() must never crash resize handling
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => {
          throw new Error('Synthetic getAnimations error');
        },
      });
      vi.advanceTimersByTime(300);
      mockRect(el, { top: 560, left: 400, width: 568, height: 112 });
      expect(() => ro!.trigger(el, { borderBoxWidth: 568, borderBoxHeight: 112 })).not.toThrow();

      oracleHandle.dispose();
      handle.dispose();
    } finally {
      createNsSpy.mockRestore();
      oracleEngine.dispose();
      engine.dispose();
    }
  });

  it('3. handles reverse collapse morph from rect-2d (568x112) shrinking transiently below 2*maxCap (236x42 and extreme 36x32) with 0 mid-morph encodes/rebuilds, proportional scaling preventing top/bottom & left/right tile overlap (> 1px), and crisp rect-1d-x settle rebuild', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    const origCreateElementNS = document.createElementNS.bind(document);
    let filterCreations = 0;
    const createNsSpy = vi.spyOn(document, 'createElementNS').mockImplementation(((
      ns: string | null,
      qualifiedName: string,
      options?: ElementCreationOptions
    ) => {
      if (qualifiedName === 'filter') filterCreations += 1;
      return origCreateElementNS(ns, qualifiedName, options);
    }) as typeof document.createElementNS);

    try {
      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);

      const cornerRadius = 22;
      const squircleExponent = 2.0;
      mockRect(el, { top: 520, left: 300, width: 568, height: 112 });

      let running = true;
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => (running ? [{ playState: 'running' } as Animation] : []),
      });

      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });

      const startId = handle.getDiagnostics().filterId;
      const startNode = document.getElementById(startId)!;
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      // Verify 568x112 starts in rect-2d (has bipartite arithmetic mask merges, ~74 primitives)
      const cap = computeParametricMaskCap(cornerRadius, SOFT_GLASS_BASE_OPTICS.bevelWidth);
      expect(resolveParametricLayoutMode(568, 112, { kind: 'rect' }, cap)).toBe('rect-2d');
      const initialArithGroups = assertZeroArithmeticMaskTileOverlap(
        startNode,
        568,
        112,
        'initial-rect-2d-568x112'
      );
      expect(initialArithGroups, 'rect-2d filter must have bipartite arithmetic mask merges').toBeGreaterThanOrEqual(
        2
      );
      const rect2dPrimitiveCount = startNode.children.length;

      const encodesBefore = canvasRec!.getEncodeCount();
      const creationsBefore = filterCreations;

      // Collapse progressively below 2*maxCap (including 236x42 pill height AND extreme 2-axis crush 36x32!)
      const collapseFrames: Array<[number, number]> = [
        [460, 88],
        [360, 68],
        [290, 52],
        [236, 42], // collapsed floating pill dimensions (42 < 2*maxCap on Y!)
        [36, 32],  // extreme transient shrink below 2*maxCap on BOTH X and Y axes!
        [236, 42], // settle target: collapsed floating pill dimensions
      ];

      for (const [w, h] of collapseFrames) {
        vi.advanceTimersByTime(16);
        mockRect(el, { top: 560, left: 300, width: w, height: h });
        ro!.trigger(el, { borderBoxWidth: w, borderBoxHeight: h });

        expect(
          canvasRec!.getEncodeCount(),
          `collapse ${w}x${h}: 0 mid-morph toDataURL encodes`
        ).toBe(encodesBefore);
        expect(
          filterCreations,
          `collapse ${w}x${h}: 0 mid-morph <filter> rebuilds`
        ).toBe(creationsBefore);
        expect(handle.getDiagnostics().filterId, `collapse ${w}x${h}: filterId preserved`).toBe(startId);
        expect(document.getElementById(startId)).toBe(startNode);

        expect(Number(startNode.getAttribute('width'))).toBe(Math.ceil(w));
        expect(Number(startNode.getAttribute('height'))).toBe(Math.ceil(h));

        assertValidSvgFilterGraph(startNode, `collapse-${w}x${h}`);
        const checkedGroups = assertZeroArithmeticMaskTileOverlap(
          startNode,
          w,
          h,
          `collapse-${w}x${h}`
        );
        expect(checkedGroups).toBe(initialArithGroups);
        expect(
          parseFloat(el.style.borderRadius),
          `collapse ${w}x${h}: live borderRadius preserved`
        ).toBeCloseTo(cornerRadius, 2);
      }

      // Stop WAAPI animation and wait for >= 75ms debounce settle
      running = false;
      vi.advanceTimersByTime(80);

      expect(filterCreations).toBe(creationsBefore + 1);
      const settledId = handle.getDiagnostics().filterId;
      const settledNode = document.getElementById(settledId)!;
      expect(settledNode).not.toBeNull();
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      expect(handle.getDiagnostics().width).toBe(236);
      expect(handle.getDiagnostics().height).toBe(42);
      // Settled 236x42 MUST now be crisp rect-1d-x (strictly fewer primitives than rect-2d's 74!)
      expect(settledNode.children.length).toBeLessThan(rect2dPrimitiveCount);
      assertValidSvgFilterGraph(settledNode, 'collapse-settled-236x42');

      const oracleEl = document.createElement('div');
      mockRect(oracleEl, { top: 560, left: 300, width: 236, height: 42 });
      document.body.appendChild(oracleEl);
      const oracleHandle = oracleEngine.attachSurface(oracleEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      const oracleNode = document.getElementById(oracleHandle.getDiagnostics().filterId)!;
      assertFilterGeometryMatchesOracle(settledNode, oracleNode, 'collapse-settled-236x42-vs-oracle');

      oracleHandle.dispose();
      handle.dispose();
    } finally {
      createNsSpy.mockRestore();
      oracleEngine.dispose();
      engine.dispose();
    }
  });

  it('3b. checks rect-1d-x horizontal collapse below 2*maxCap (236x42 -> 36x42) for zero mid-morph encodes and zero arithmetic-mask overlap', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    try {
      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);

      let running = true;
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => (running ? [{ playState: 'running' } as Animation] : []),
      });

      const cornerRadius = 22;
      const squircleExponent = 2.0;
      mockRect(el, { top: 600, left: 300, width: 236, height: 42 });
      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      const startId = handle.getDiagnostics().filterId;
      const startNode = document.getElementById(startId)!;
      const encodesBefore = canvasRec!.getEncodeCount();

      vi.advanceTimersByTime(16);
      mockRect(el, { top: 600, left: 300, width: 36, height: 42 });
      ro!.trigger(el, { borderBoxWidth: 36, borderBoxHeight: 42 });

      expect(canvasRec!.getEncodeCount()).toBe(encodesBefore);
      expect(handle.getDiagnostics().filterId).toBe(startId);
      expect(Number(startNode.getAttribute('width'))).toBe(36);
      expect(Number(startNode.getAttribute('height'))).toBe(42);
      assertValidSvgFilterGraph(startNode, 'rect-1d-x-collapse-36x42');
      assertZeroArithmeticMaskTileOverlap(startNode, 36, 42, 'rect-1d-x-collapse-36x42');

      running = false;
      vi.advanceTimersByTime(80);
      assertValidSvgFilterGraph(
        document.getElementById(handle.getDiagnostics().filterId)!,
        'rect-1d-x-collapse-36x42-settled'
      );
      handle.dispose();
    } finally {
      engine.dispose();
    }
  });

  it('4. cancels pending morph settle timers cleanly on updateGeometry(), updateParams(), setFilterSuspended(true), refresh(), handle.dispose(), and engine.dispose() with 0 late rebuilds or errors', () => {
    const startPendingMorph = (
      engine: ReturnType<typeof createSoftGlassEngine>
    ) => {
      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);

      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => [{ playState: 'running' } as Animation],
      });

      mockRect(el, { top: 400, left: 200, width: 236, height: 42 });
      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius: 22, squircleExponent: 2.0 },
        viewportCulling: false,
      });
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      const startId = handle.getDiagnostics().filterId;
      const encodesBefore = canvasRec!.getEncodeCount();

      // Trigger cross-bucket morph -> enters stretch mode and arms 75ms settle timer
      vi.advanceTimersByTime(16);
      mockRect(el, { top: 360, left: 200, width: 568, height: 112 });
      ro!.trigger(el, { borderBoxWidth: 568, borderBoxHeight: 112 });

      expect(handle.getDiagnostics().filterId).toBe(startId);
      expect(canvasRec!.getEncodeCount()).toBe(encodesBefore);
      // Advance partially into debounce window (25ms < 75ms)
      vi.advanceTimersByTime(25);
      return { parent, el, handle, startId };
    };

    // 4a. Explicit updateGeometry() cancels pending settle timer and commits immediately
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const { el, handle } = startPendingMorph(engine);
        mockRect(el, { top: 360, left: 200, width: 568, height: 112 });
        handle.updateGeometry({ width: 568, height: 112 });

        const idAfterExplicit = handle.getDiagnostics().filterId;
        const encAfterExplicit = canvasRec!.getEncodeCount();
        const rebuildsAfterExplicit = handle.getDiagnostics().rebuildCount;

        // Advancing well past 75ms MUST NOT trigger a late rebuild or encode!
        vi.advanceTimersByTime(500);
        expect(handle.getDiagnostics().filterId).toBe(idAfterExplicit);
        expect(canvasRec!.getEncodeCount()).toBe(encAfterExplicit);
        expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsAfterExplicit);
        handle.dispose();
      } finally {
        engine.dispose();
      }
    }

    // 4b. updateParams() cancels pending settle timer and applies new params cleanly
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const { handle } = startPendingMorph(engine);
        handle.updateParams({ cornerRadius: 16, blurRadius: 18 });

        const idAfterParams = handle.getDiagnostics().filterId;
        const encAfterParams = canvasRec!.getEncodeCount();
        const rebuildsAfterParams = handle.getDiagnostics().rebuildCount;

        vi.advanceTimersByTime(500);
        expect(handle.getDiagnostics().filterId).toBe(idAfterParams);
        expect(canvasRec!.getEncodeCount()).toBe(encAfterParams);
        expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsAfterParams);
        handle.dispose();
      } finally {
        engine.dispose();
      }
    }

    // 4c. setFilterSuspended(true) cancels pending settle timer, detaches filter, and causes 0 late work
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const { el, handle } = startPendingMorph(engine);
        handle.setFilterSuspended(true);

        const encAfterSuspend = canvasRec!.getEncodeCount();
        expect(el.style.backdropFilter).toBe('none');
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);

        vi.advanceTimersByTime(500);
        expect(canvasRec!.getEncodeCount()).toBe(encAfterSuspend);
        expect(el.style.backdropFilter).toBe('none');
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);

        // Resuming restores exact filter synchronously for live dimensions
        handle.setFilterSuspended(false);
        expect(el.style.backdropFilter).toContain('url(#');
        expect(document.getElementById(handle.getDiagnostics().filterId)).not.toBeNull();
        handle.dispose();
      } finally {
        engine.dispose();
      }
    }

    // 4d. refresh() cancels pending settle timer and reconciles immediately
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const { handle } = startPendingMorph(engine);
        handle.refresh();

        const idAfterRefresh = handle.getDiagnostics().filterId;
        const encAfterRefresh = canvasRec!.getEncodeCount();
        const rebuildsAfterRefresh = handle.getDiagnostics().rebuildCount;

        vi.advanceTimersByTime(500);
        expect(handle.getDiagnostics().filterId).toBe(idAfterRefresh);
        expect(canvasRec!.getEncodeCount()).toBe(encAfterRefresh);
        expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsAfterRefresh);
        handle.dispose();
      } finally {
        engine.dispose();
      }
    }

    // 4e. handle.dispose() cancels pending settle timer cleanly (0 late encodes, 0 errors, 0 orphaned defs)
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const { handle } = startPendingMorph(engine);
        handle.dispose();

        const encAfterDispose = canvasRec!.getEncodeCount();
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
        expect(() => vi.advanceTimersByTime(500)).not.toThrow();
        expect(canvasRec!.getEncodeCount()).toBe(encAfterDispose);
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
      } finally {
        engine.dispose();
      }
    }

    // 4f. engine.dispose() while multiple surfaces have pending settle timers cancels ALL cleanly
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      startPendingMorph(engine);
      startPendingMorph(engine);
      engine.dispose();

      const encAfterDispose = canvasRec!.getEncodeCount();
      expect(document.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      expect(() => vi.advanceTimersByTime(500)).not.toThrow();
      expect(canvasRec!.getEncodeCount()).toBe(encAfterDispose);
      expect(document.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
    }

    // 4g. ShadowRoot surface with pending settle timer disposed cleanly
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const shadowHost = document.createElement('div');
        const sr = shadowHost.attachShadow({ mode: 'open' });
        const parent = document.createElement('div');
        const el = document.createElement('div');
        Object.defineProperty(parent, 'getAnimations', {
          configurable: true,
          value: () => [{ playState: 'running' } as Animation],
        });
        parent.appendChild(el);
        sr.appendChild(parent);
        document.body.appendChild(shadowHost);

        mockRect(el, { top: 40, left: 40, width: 236, height: 42 });
        const handle = engine.attachSurface(el, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 22, squircleExponent: 2.0 },
          viewportCulling: false,
        });
        expect(handle.getDiagnostics().parametricActive).toBe(true);
        vi.advanceTimersByTime(16);
        mockRect(el, { top: 40, left: 40, width: 568, height: 112 });
        ro!.trigger(el, { borderBoxWidth: 568, borderBoxHeight: 112 });
        vi.advanceTimersByTime(20);

        handle.dispose();
        const encAfter = canvasRec!.getEncodeCount();
        expect(() => vi.advanceTimersByTime(500)).not.toThrow();
        expect(canvasRec!.getEncodeCount()).toBe(encAfter);
        expect(sr.querySelectorAll('svg[data-apogee-owned="1"]')).toHaveLength(0);
      } finally {
        engine.dispose();
      }
    }

    // 4h. IntersectionObserver viewport culling while settle timer is pending must not encode while culled
    {
      const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
      try {
        const parent = document.createElement('div');
        const el = document.createElement('div');
        Object.defineProperty(parent, 'getAnimations', {
          configurable: true,
          value: () => [{ playState: 'running' } as Animation],
        });
        parent.appendChild(el);
        document.body.appendChild(parent);

        mockRect(el, { top: 400, left: 200, width: 236, height: 42 });
        const handle = engine.attachSurface(el, {
          preset: 'ide-dark-card',
          params: { cornerRadius: 22, squircleExponent: 2.0 },
          viewportCulling: true,
        });
        io!.setIntersecting(el, true);

        vi.advanceTimersByTime(16);
        mockRect(el, { top: 360, left: 200, width: 568, height: 112 });
        ro!.trigger(el, { borderBoxWidth: 568, borderBoxHeight: 112 });

        // Cull offscreen before 75ms settle fires
        vi.advanceTimersByTime(20);
        io!.setIntersecting(el, false);
        const encWhileCulled = canvasRec!.getEncodeCount();

        vi.advanceTimersByTime(500);
        expect(handle.getDiagnostics().culledByViewport).toBe(true);
        expect(canvasRec!.getEncodeCount(), '0 encodes while culled after settle timer expiry').toBe(
          encWhileCulled
        );
        expect(document.querySelectorAll('svg[data-apogee-owned="1"] defs > filter')).toHaveLength(0);
        handle.dispose();
      } finally {
        engine.dispose();
      }
    }
  });

  it('5. non-regression: discrete single-step resizes (>= 150ms apart, no running WAAPI) rebuild synchronously before paint with 0 debounce delay', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    try {
      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);

      // Finished / idle WAAPI animation MUST NOT be misclassified as running!
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => [{ playState: 'finished' } as Animation, { playState: 'idle' } as Animation],
      });

      const cornerRadius = 22;
      const squircleExponent = 2.0;
      mockRect(el, { top: 600, left: 400, width: 236, height: 42 });
      const handle = engine.attachSurface(el, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      const id1d = handle.getDiagnostics().filterId;

      // Discrete step 1: wait 200ms (>= 150ms), single RO resize 236x42 -> 568x112
      vi.advanceTimersByTime(200);
      mockRect(el, { top: 530, left: 400, width: 568, height: 112 });
      ro!.trigger(el, { borderBoxWidth: 568, borderBoxHeight: 112 });

      // MUST ALREADY be synchronously rebuilt to exact rect-2d BEFORE advancing any timers or flushing rAF!
      const id2d = handle.getDiagnostics().filterId;
      expect(id2d).not.toBe(id1d);
      const filter2d = document.getElementById(id2d)!;
      expect(filter2d).not.toBeNull();

      const oracle2dEl = document.createElement('div');
      mockRect(oracle2dEl, { top: 530, left: 400, width: 568, height: 112 });
      document.body.appendChild(oracle2dEl);
      const oracle2dHandle = oracleEngine.attachSurface(oracle2dEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      assertFilterGeometryMatchesOracle(
        filter2d,
        document.getElementById(oracle2dHandle.getDiagnostics().filterId)!,
        'discrete-expand-568x112-sync'
      );

      // No deferred settle timer should be armed
      const encAfterSyncExpand = canvasRec!.getEncodeCount();
      const rebuildsAfterSyncExpand = handle.getDiagnostics().rebuildCount;
      vi.advanceTimersByTime(200);
      expect(canvasRec!.getEncodeCount()).toBe(encAfterSyncExpand);
      expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsAfterSyncExpand);

      // Discrete step 2: reverse shrink 568x112 -> 236x42 after >= 150ms -> synchronously crisp rect-1d-x!
      mockRect(el, { top: 600, left: 400, width: 236, height: 42 });
      ro!.trigger(el, { borderBoxWidth: 236, borderBoxHeight: 42 });

      const filterBack1d = document.getElementById(handle.getDiagnostics().filterId)!;
      const oracle1dEl = document.createElement('div');
      mockRect(oracle1dEl, { top: 600, left: 400, width: 236, height: 42 });
      document.body.appendChild(oracle1dEl);
      const oracle1dHandle = oracleEngine.attachSurface(oracle1dEl, {
        preset: 'ide-dark-card',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      assertFilterGeometryMatchesOracle(
        filterBack1d,
        document.getElementById(oracle1dHandle.getDiagnostics().filterId)!,
        'discrete-collapse-236x42-sync'
      );

      const encAfterSyncCollapse = canvasRec!.getEncodeCount();
      vi.advanceTimersByTime(200);
      expect(canvasRec!.getEncodeCount()).toBe(encAfterSyncCollapse);

      oracle1dHandle.dispose();
      oracle2dHandle.dispose();
      handle.dispose();
    } finally {
      oracleEngine.dispose();
      engine.dispose();
    }
  });

  it('6. non-regression: opt-in refractionMode: "gpu" crossing 2<->3 shells within rect-2d updates synchronously without waiting for morph debounce even during rapid RO / WAAPI motion', () => {
    const engine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });
    const oracleEngine = createSoftGlassEngine(document, { sdfMapMode: 'data-url' });

    try {
      const cornerRadius = 16;
      const squircleExponent = 2.0;
      const refractionStrength = SOFT_GLASS_BASE_OPTICS.refractionStrength;
      const bevelWidth = SOFT_GLASS_BASE_OPTICS.bevelWidth;
      const cap = computeParametricMaskCap(cornerRadius, bevelWidth);

      // Find exact rect-2d heights that yield 2 shells vs 3 shells in opt-in 'gpu' mode
      const width = 420;
      let h2Shells = -1;
      let h3Shells = -1;
      for (let h = 2 * cap + 4; h <= 400; h += 2) {
        if (resolveParametricLayoutMode(width, h, { kind: 'rect' }, cap) !== 'rect-2d') continue;
        const safeScale = computeMaxSafeRefractionScale(
          width,
          h,
          refractionStrength,
          SOFT_GLASS_BASE_OPTICS.chromaticDispersion
        );
        const shells = computeGpuShellRatios(0.5 * safeScale).length;
        if (shells === 2 && h2Shells === -1) h2Shells = h;
        if (shells === 3 && h3Shells === -1) h3Shells = h;
        if (h2Shells !== -1 && h3Shells !== -1) break;
      }
      expect(h2Shells, 'found valid rect-2d height for 2 GPU shells').toBeGreaterThan(0);
      expect(h3Shells, 'found valid rect-2d height for 3 GPU shells').toBeGreaterThan(h2Shells);

      const parent = document.createElement('div');
      const el = document.createElement('div');
      parent.appendChild(el);
      document.body.appendChild(parent);
      Object.defineProperty(parent, 'getAnimations', {
        configurable: true,
        value: () => [{ playState: 'running' } as Animation],
      });

      mockRect(el, { top: 100, left: 100, width, height: h2Shells });
      const handle = engine.attachSurface(el, {
        refractionMode: 'gpu',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      expect(handle.getDiagnostics().refractionMode).toBe('gpu');
      expect(handle.getDiagnostics().parametricActive).toBe(true);
      const id2Shells = handle.getDiagnostics().filterId;

      // Rapid 16ms RO cross from 2 shells -> 3 shells with parent WAAPI running
      vi.advanceTimersByTime(16);
      mockRect(el, { top: 100, left: 100, width, height: h3Shells });
      ro!.trigger(el, { borderBoxWidth: width, borderBoxHeight: h3Shells });

      // MUST update synchronously immediately (no 75ms morph debounce in opt-in 'gpu' mode!)
      const id3Shells = handle.getDiagnostics().filterId;
      expect(id3Shells).not.toBe(id2Shells);
      const filter3Shells = document.getElementById(id3Shells)!;
      assertValidSvgFilterGraph(filter3Shells, 'gpu-3-shells-sync');

      const oracle3El = document.createElement('div');
      mockRect(oracle3El, { top: 100, left: 100, width, height: h3Shells });
      document.body.appendChild(oracle3El);
      const oracle3Handle = oracleEngine.attachSurface(oracle3El, {
        refractionMode: 'gpu',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      assertFilterGeometryMatchesOracle(
        filter3Shells,
        document.getElementById(oracle3Handle.getDiagnostics().filterId)!,
        'gpu-2-to-3-shells-sync-oracle'
      );

      // And rapid 16ms RO cross BACK from 3 shells -> 2 shells ALSO updates synchronously immediately!
      vi.advanceTimersByTime(16);
      mockRect(el, { top: 100, left: 100, width, height: h2Shells });
      ro!.trigger(el, { borderBoxWidth: width, borderBoxHeight: h2Shells });

      const filterBack2 = document.getElementById(handle.getDiagnostics().filterId)!;
      const oracle2El = document.createElement('div');
      mockRect(oracle2El, { top: 100, left: 100, width, height: h2Shells });
      document.body.appendChild(oracle2El);
      const oracle2Handle = oracleEngine.attachSurface(oracle2El, {
        refractionMode: 'gpu',
        params: { cornerRadius, squircleExponent },
        viewportCulling: false,
      });
      assertFilterGeometryMatchesOracle(
        filterBack2,
        document.getElementById(oracle2Handle.getDiagnostics().filterId)!,
        'gpu-3-to-2-shells-sync-oracle'
      );

      // Zero deferred settle work later
      const encAfterGpu = canvasRec!.getEncodeCount();
      const rebuildsAfterGpu = handle.getDiagnostics().rebuildCount;
      vi.advanceTimersByTime(500);
      expect(canvasRec!.getEncodeCount()).toBe(encAfterGpu);
      expect(handle.getDiagnostics().rebuildCount).toBe(rebuildsAfterGpu);

      oracle2Handle.dispose();
      oracle3Handle.dispose();
      handle.dispose();
    } finally {
      oracleEngine.dispose();
      engine.dispose();
    }
  });
});
