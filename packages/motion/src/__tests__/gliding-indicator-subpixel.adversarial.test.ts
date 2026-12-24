import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGlidingIndicator, type GlidingIndicatorBox } from '../index';

interface MockLayoutMetrics {
  offsetLeft?: number;
  offsetTop?: number;
  offsetWidth?: number;
  offsetHeight?: number;
  offsetParent?: Element | null;
  clientLeft?: number;
  clientTop?: number;
  clientWidth?: number;
  clientHeight?: number;
}

interface MockRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface WaapiCallRecord {
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  options: KeyframeAnimationOptions | number | undefined;
  cancelled: boolean;
  finished: boolean;
  finish: () => void;
  cancel: () => void;
}

function setLayoutMetrics(el: HTMLElement, metrics: MockLayoutMetrics): void {
  const keys: Array<keyof MockLayoutMetrics> = [
    'offsetLeft',
    'offsetTop',
    'offsetWidth',
    'offsetHeight',
    'offsetParent',
    'clientLeft',
    'clientTop',
    'clientWidth',
    'clientHeight',
  ];
  for (const key of keys) {
    if (metrics[key] !== undefined) {
      Object.defineProperty(el, key, {
        configurable: true,
        get: () => metrics[key],
      });
    }
  }
}

function setBoundingRect(el: HTMLElement, rect: MockRect): void {
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect;
}

function installRejectingWaapiMock(el: HTMLElement): WaapiCallRecord[] {
  const calls: WaapiCallRecord[] = [];
  el.animate = ((
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ) => {
    let resolveFinished!: (anim: Animation) => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finished = new Promise<Animation>((resolve, reject) => {
      resolveFinished = resolve;
      rejectFinished = reject;
    });
    let settled = false;
    const rec: WaapiCallRecord = {
      keyframes,
      options,
      cancelled: false,
      finished: false,
      finish: () => {
        if (settled) return;
        settled = true;
        rec.finished = true;
        resolveFinished(anim);
        anim.onfinish?.(new Event('finish') as unknown as AnimationPlaybackEvent);
      },
      cancel: () => {
        if (settled) return;
        settled = true;
        rec.cancelled = true;
        rejectFinished(new DOMException('Animation aborted', 'AbortError'));
        anim.oncancel?.(new Event('cancel') as unknown as AnimationPlaybackEvent);
      },
    };
    const anim = {
      onfinish: null as ((ev: AnimationPlaybackEvent) => void) | null,
      oncancel: null as ((ev: AnimationPlaybackEvent) => void) | null,
      finished,
      finish: () => rec.finish(),
      cancel: () => rec.cancel(),
    } as unknown as Animation;
    calls.push(rec);
    return anim;
  }) as unknown as typeof el.animate;
  return calls;
}

/**
 * Configures a container + tab item under uniform or non-uniform ancestor CSS `scale(sx, sy)`.
 *
 * True unscaled coordinates:
 * - `container` outer border-box: `containerW × containerH` with border `(borderLeft, borderTop)`
 * - `target` inside container padding-box: `(innerX, innerY, targetW, targetH)`
 * - Integer layout offsets emulate browser integer rounding (`Math.round`) while
 *   `getBoundingClientRect()` returns the exact scaled viewport geometry.
 */
function configureScaledPair(opts: {
  container: HTMLElement;
  target: HTMLElement;
  containerW: number;
  containerH: number;
  borderLeft?: number;
  borderTop?: number;
  viewportLeft?: number;
  viewportTop?: number;
  innerX: number;
  innerY: number;
  targetW: number;
  targetH: number;
  offsetLeft?: number;
  offsetTop?: number;
  offsetWidth?: number;
  offsetHeight?: number;
  scaleX?: number;
  scaleY?: number;
  offsetParent?: Element | null;
}): void {
  const borderLeft = opts.borderLeft ?? 1;
  const borderTop = opts.borderTop ?? 1;
  const vpLeft = opts.viewportLeft ?? 0;
  const vpTop = opts.viewportTop ?? 0;
  const sx = opts.scaleX ?? 1;
  const sy = opts.scaleY ?? sx;

  setLayoutMetrics(opts.container, {
    offsetWidth: Math.round(opts.containerW),
    offsetHeight: Math.round(opts.containerH),
    clientLeft: borderLeft,
    clientTop: borderTop,
    clientWidth: Math.round(opts.containerW) - borderLeft * 2,
    clientHeight: Math.round(opts.containerH) - borderTop * 2,
  });
  setBoundingRect(opts.container, {
    left: vpLeft,
    top: vpTop,
    width: opts.containerW * sx,
    height: opts.containerH * sy,
  });

  setLayoutMetrics(opts.target, {
    offsetParent: opts.offsetParent !== undefined ? opts.offsetParent : opts.container,
    offsetLeft: opts.offsetLeft ?? Math.round(opts.innerX),
    offsetTop: opts.offsetTop ?? Math.round(opts.innerY),
    offsetWidth: opts.offsetWidth ?? Math.round(opts.targetW),
    offsetHeight: opts.offsetHeight ?? Math.round(opts.targetH),
  });
  setBoundingRect(opts.target, {
    left: vpLeft + (borderLeft + opts.innerX) * sx,
    top: vpTop + (borderTop + opts.innerY) * sy,
    width: opts.targetW * sx,
    height: opts.targetH * sy,
  });
}

describe('Adversarial Black-Box: Sub-Pixel Scale-Compensated createGlidingIndicator (@apogee/motion)', () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  describe('1. Fractional Horizontal Grid Columns & Symmetric Gap Preservation', () => {
    it('commits exact x=273.5px & width=88.5px for 4 fractional 88.5px tabs in a 366px container (preserving symmetric 2.0px inner / 3.0px outer right gap)', () => {
      const container = document.createElement('nav');
      const indicator = document.createElement('span');
      const tabs = Array.from({ length: 4 }, () => document.createElement('button'));
      container.append(indicator, ...tabs);
      document.body.appendChild(container);

      // 366px outer border-box, 1px border each side (clientWidth=364), 2px padding each side,
      // 3 gaps of 2px => (364 - 4 - 6) / 4 = 88.5px per tab.
      const exactTabs = [
        { innerX: 2.0, offsetLeft: 2, offsetWidth: 89 },
        { innerX: 92.5, offsetLeft: 93, offsetWidth: 89 },
        { innerX: 183.0, offsetLeft: 183, offsetWidth: 89 },
        { innerX: 273.5, offsetLeft: 274, offsetWidth: 89 },
      ];

      setLayoutMetrics(container, {
        offsetWidth: 366,
        offsetHeight: 32,
        clientLeft: 1,
        clientTop: 1,
        clientWidth: 364,
        clientHeight: 30,
      });
      setBoundingRect(container, { left: 0, top: 0, width: 366, height: 32 });

      tabs.forEach((tab, idx) => {
        const spec = exactTabs[idx];
        setLayoutMetrics(tab, {
          offsetParent: container,
          offsetLeft: spec.offsetLeft,
          offsetTop: 2,
          offsetWidth: spec.offsetWidth,
          offsetHeight: 26,
        });
        // borderLeft (1) + innerX
        setBoundingRect(tab, {
          left: 1 + spec.innerX,
          top: 3,
          width: 88.5,
          height: 26,
        });
      });

      const committed: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        motionTier: 'precision',
        onBoxCommit: (box) => committed.push(box),
      });

      // Verify rightmost 4th tab specifically: integer offsetLeft=274 + offsetWidth=89 = 363 would
      // pinch inner right gap to 1px; sub-pixel refinement must commit x=273.5, width=88.5 -> 362.0.
      handle.moveTo(tabs[3], true);
      expect(committed).toHaveLength(1);
      expect(committed[0].x).toBe(273.5);
      expect(committed[0].width).toBe(88.5);
      expect(indicator.style.transform).toBe('translate3d(273.5px, 0, 0)');
      expect(indicator.style.width).toBe('88.5px');
      expect(indicator.style.opacity).toBe('1');

      const innerLeftGap = exactTabs[0].innerX;
      const innerRightGap = container.clientWidth - (committed[0].x + committed[0].width);
      const outerRightGap = innerRightGap + container.clientLeft;
      expect(innerLeftGap).toBe(2);
      expect(innerRightGap).toBe(2);
      expect(outerRightGap).toBe(3);

      // Verify all 4 columns commit exact sub-pixel coordinates with zero cumulative drift
      for (let i = 0; i < tabs.length; i += 1) {
        handle.moveTo(tabs[i], true);
        const latest = committed[committed.length - 1];
        expect(latest.x).toBe(exactTabs[i].innerX);
        expect(latest.width).toBe(88.5);
        expect(indicator.style.transform).toBe(`translate3d(${exactTabs[i].innerX}px, 0, 0)`);
        expect(indicator.style.width).toBe('88.5px');
      }

      handle.dispose();
    });

    it('preserves sub-pixel precision across non-zero fractional viewport origins and animated precision transitions', () => {
      const container = document.createElement('nav');
      const indicator = document.createElement('span');
      const tab0 = document.createElement('button');
      const tab3 = document.createElement('button');
      container.append(indicator, tab0, tab3);
      document.body.appendChild(container);

      const waapiCalls = installRejectingWaapiMock(indicator);

      // Docked Console rail on a fractional viewport origin (e.g. DPR 1.25 / 1.5 viewport)
      const vpLeft = 1123.75;
      const vpTop = 58.25;
      setLayoutMetrics(container, {
        offsetWidth: 366,
        offsetHeight: 32,
        clientLeft: 1,
        clientTop: 1,
      });
      setBoundingRect(container, { left: vpLeft, top: vpTop, width: 366, height: 32 });

      setLayoutMetrics(tab0, {
        offsetParent: container,
        offsetLeft: 2,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
      });
      setBoundingRect(tab0, { left: vpLeft + 3.0, top: vpTop + 3.0, width: 88.5, height: 26 });

      setLayoutMetrics(tab3, {
        offsetParent: container,
        offsetLeft: 274,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
      });
      setBoundingRect(tab3, { left: vpLeft + 274.5, top: vpTop + 3.0, width: 88.5, height: 26 });

      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        motionTier: 'precision',
      });

      handle.moveTo(tab0, true);
      expect(indicator.style.transform).toBe('translate3d(2px, 0, 0)');
      expect(indicator.style.width).toBe('88.5px');

      // Animated glide from tab0 -> tab3
      handle.moveTo(tab3, false);
      expect(waapiCalls).toHaveLength(1);
      const frames = waapiCalls[0].keyframes as Keyframe[];
      expect(frames[0].transform).toBe('translate3d(2px, 0, 0)');
      expect(frames[0].width).toBe('88.5px');
      expect(frames[1].transform).toBe('translate3d(273.5px, 0, 0)');
      expect(frames[1].width).toBe('88.5px');
      expect(indicator.style.transform).toBe('translate3d(273.5px, 0, 0)');
      expect(indicator.style.width).toBe('88.5px');

      waapiCalls[0].finish();
      handle.dispose();
    });

    it('rounds repeating fractional column thirds cleanly to 0.01px without falsely scaling unscaled fractional containers', () => {
      const container = document.createElement('div');
      const indicator = document.createElement('span');
      const tab2 = document.createElement('button');
      container.append(indicator, tab2);
      document.body.appendChild(container);

      // Unscaled container whose true CSS width is 365.6px (rounded offsetWidth=366, diff 0.4px <= 0.6).
      // Must keep scaleX=1 rather than applying a spurious 365.6/366 distortion.
      const colW = (365.6 - 2 - 4 - 4) / 3; // 118.5333...
      const innerX = 2 + 2 * (colW + 2); // 243.0666...
      setLayoutMetrics(container, {
        offsetWidth: 366,
        offsetHeight: 32,
        clientLeft: 1,
        clientTop: 1,
      });
      setBoundingRect(container, { left: 10, top: 20, width: 365.6, height: 32 });

      setLayoutMetrics(tab2, {
        offsetParent: container,
        offsetLeft: 243,
        offsetTop: 2,
        offsetWidth: 119,
        offsetHeight: 26,
      });
      setBoundingRect(tab2, {
        left: 10 + 1 + innerX,
        top: 23,
        width: colW,
        height: 26,
      });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(tab2, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].x).toBe(243.07);
      expect(boxes[0].width).toBe(118.53);
      handle.dispose();
    });
  });

  describe('2. Ancestor CSS transform: scale(0.985) and scale(0.5) Compensation (Horizontal, Vertical & 2D ::before)', () => {
    it.each([0.985, 0.5])(
      'horizontal axis recovers exact unscaled x=273.5px & width=88.5px under ancestor transform: scale(%s)',
      (scale) => {
        const container = document.createElement('nav');
        const indicator = document.createElement('span');
        const tab3 = document.createElement('button');
        container.append(indicator, tab3);
        document.body.appendChild(container);

        configureScaledPair({
          container,
          target: tab3,
          containerW: 366,
          containerH: 32,
          borderLeft: 1,
          borderTop: 1,
          viewportLeft: 420.5,
          viewportTop: 64.25,
          innerX: 273.5,
          innerY: 2,
          targetW: 88.5,
          targetH: 26,
          offsetLeft: 274,
          offsetTop: 2,
          offsetWidth: 89,
          offsetHeight: 26,
          scaleX: scale,
          scaleY: scale,
        });

        const boxes: GlidingIndicatorBox[] = [];
        const handle = createGlidingIndicator({
          container,
          indicator,
          axis: 'horizontal',
          onBoxCommit: (b) => boxes.push(b),
        });

        handle.moveTo(tab3, true);
        expect(boxes).toHaveLength(1);
        expect(boxes[0].x).toBe(273.5);
        expect(boxes[0].width).toBe(88.5);
        expect(indicator.style.transform).toBe('translate3d(273.5px, 0, 0)');
        expect(indicator.style.width).toBe('88.5px');

        handle.dispose();
      }
    );

    it.each([0.985, 0.5])(
      'vertical axis recovers exact unscaled fractional y & height under ancestor transform: scale(%s)',
      (scale) => {
        const container = document.createElement('div');
        const indicator = document.createElement('span');
        const item = document.createElement('button');
        container.append(indicator, item);
        document.body.appendChild(container);

        // 240px-tall vertical sidebar rail with 1px top border and fractional row heights (38.5px)
        configureScaledPair({
          container,
          target: item,
          containerW: 220,
          containerH: 240,
          borderLeft: 1,
          borderTop: 1,
          viewportLeft: 16,
          viewportTop: 90.5,
          innerX: 4,
          innerY: 160.5,
          targetW: 210,
          targetH: 38.5,
          offsetLeft: 4,
          offsetTop: 161,
          offsetWidth: 210,
          offsetHeight: 39,
          scaleX: scale,
          scaleY: scale,
        });

        const boxes: GlidingIndicatorBox[] = [];
        const handle = createGlidingIndicator({
          container,
          indicator,
          axis: 'vertical',
          onBoxCommit: (b) => boxes.push(b),
        });

        handle.moveTo(item, true);
        expect(boxes).toHaveLength(1);
        expect(boxes[0].y).toBe(160.5);
        expect(boxes[0].height).toBe(38.5);
        expect(indicator.style.transform).toBe('translate3d(0, 160.5px, 0)');
        expect(indicator.style.height).toBe('38.5px');

        handle.dispose();
      }
    );

    it.each([0.985, 0.5])(
      'pseudoElement "::before" 2D mode on tall container (366x120) recovers exact unscaled (x, y, width, height) under scale(%s)',
      (scale) => {
        const container = document.createElement('div');
        const target = document.createElement('button');
        target.style.borderRadius = '9999px';
        container.appendChild(target);
        document.body.appendChild(container);

        configureScaledPair({
          container,
          target,
          containerW: 366,
          containerH: 120,
          borderLeft: 1,
          borderTop: 1,
          viewportLeft: 120,
          viewportTop: 80,
          innerX: 273.5,
          innerY: 61.5,
          targetW: 88.5,
          targetH: 36.5,
          offsetLeft: 274,
          offsetTop: 62,
          offsetWidth: 89,
          offsetHeight: 37,
          scaleX: scale,
          scaleY: scale,
        });

        const boxes: GlidingIndicatorBox[] = [];
        const handle = createGlidingIndicator({
          container,
          pseudoElement: '::before',
          axis: 'horizontal',
          onBoxCommit: (b) => boxes.push(b),
        });

        handle.moveTo(target, true);
        expect(boxes).toHaveLength(1);
        expect(boxes[0].x).toBe(273.5);
        expect(boxes[0].y).toBe(61.5);
        expect(boxes[0].width).toBe(88.5);
        expect(boxes[0].height).toBe(36.5);
        expect(container.style.getPropertyValue('--ap-glide-x')).toBe('273.5px');
        expect(container.style.getPropertyValue('--ap-glide-y')).toBe('61.5px');
        expect(container.style.getPropertyValue('--ap-glide-w')).toBe('88.5px');
        expect(container.style.getPropertyValue('--ap-glide-h')).toBe('36.5px');
        expect(container.style.getPropertyValue('--ap-glide-op')).toBe('1');

        handle.dispose();
        expect(container.style.getPropertyValue('--ap-glide-x')).toBe('');
      }
    );

    it('pseudoElement "::before" 2D mode on realistic 32px-tall AGY pill bar recovers exact unscaled (x, y, width, height) under scale(0.5)', () => {
      const container = document.createElement('div');
      const target = document.createElement('button');
      container.appendChild(target);
      document.body.appendChild(container);

      configureScaledPair({
        container,
        target,
        containerW: 366,
        containerH: 32,
        borderLeft: 1,
        borderTop: 1,
        viewportLeft: 200,
        viewportTop: 100,
        innerX: 273.5,
        innerY: 2.25,
        targetW: 88.5,
        targetH: 25.5,
        offsetLeft: 274,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
        scaleX: 0.5,
        scaleY: 0.5,
      });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        pseudoElement: '::before',
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(target, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].x).toBe(273.5);
      expect(boxes[0].y).toBe(2.25);
      expect(boxes[0].width).toBe(88.5);
      expect(boxes[0].height).toBe(25.5);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('273.5px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2.25px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('88.5px');
      expect(container.style.getPropertyValue('--ap-glide-h')).toBe('25.5px');

      handle.dispose();
    });

    it('pseudoElement "::before" 2D mode on realistic 32px-tall AGY pill bar recovers exact unscaled Y & height under uniform Console/modal entrance transform: scale(0.985)', () => {
      // `.ap-rail[data-apogee-presence='starting']` animates from `scale(0.985)` while native
      // AGY segmented pill controls (`[data-slot="toggle-group"]`, `.ap-tabs`) are 32px tall.
      // Because `|32 * 0.985 - 32| = 0.48px <= 0.6px`, independent per-axis absolute thresholding
      // must NOT silently drop Y-axis scale compensation and shrink `--ap-glide-h` from 26px to 25.61px.
      const container = document.createElement('div');
      const target = document.createElement('button');
      container.appendChild(target);
      document.body.appendChild(container);

      configureScaledPair({
        container,
        target,
        containerW: 366,
        containerH: 32,
        borderLeft: 1,
        borderTop: 1,
        viewportLeft: 200,
        viewportTop: 100,
        innerX: 273.5,
        innerY: 2.0,
        targetW: 88.5,
        targetH: 26.0,
        offsetLeft: 274,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
        scaleX: 0.985,
        scaleY: 0.985,
      });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        pseudoElement: '::before',
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(target, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].x).toBe(273.5);
      expect(boxes[0].width).toBe(88.5);
      expect(boxes[0].y).toBe(2);
      expect(boxes[0].height).toBe(26);
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-h')).toBe('26px');

      handle.dispose();
    });

    it('recovers exact unscaled coordinates when target.offsetParent !== container under ancestor scale(0.5)', () => {
      // Positioned wrapper inside container causes target.offsetParent !== container.
      // Because the indicator/::before still lives inside the scaled container, its committed
      // coordinates MUST still be unscaled local coordinates (not double-scaled by 0.5).
      const container = document.createElement('div');
      const wrapper = document.createElement('div');
      const target = document.createElement('button');
      const indicator = document.createElement('span');
      wrapper.appendChild(target);
      container.append(indicator, wrapper);
      document.body.appendChild(container);

      configureScaledPair({
        container,
        target,
        containerW: 366,
        containerH: 32,
        borderLeft: 1,
        borderTop: 1,
        viewportLeft: 40,
        viewportTop: 20,
        innerX: 273.5,
        innerY: 2,
        targetW: 88.5,
        targetH: 26,
        offsetLeft: 0,
        offsetTop: 0,
        offsetWidth: 89,
        offsetHeight: 26,
        scaleX: 0.5,
        scaleY: 0.5,
        offsetParent: wrapper,
      });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(target, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].x).toBe(273.5);
      expect(boxes[0].width).toBe(88.5);
      expect(indicator.style.transform).toBe('translate3d(273.5px, 0, 0)');
      expect(indicator.style.width).toBe('88.5px');

      handle.dispose();
    });
  });

  describe('3. Degenerate & Adversarial Rect Geometries (Safe Fallback, Zero NaN/Corrupt Transforms)', () => {
    it('falls back cleanly to integer layout offsets when getBoundingClientRect() returns 0x0', () => {
      const container = document.createElement('nav');
      const indicator = document.createElement('span');
      const tab = document.createElement('button');
      container.append(indicator, tab);
      document.body.appendChild(container);

      setLayoutMetrics(container, {
        offsetWidth: 366,
        offsetHeight: 32,
        clientLeft: 1,
        clientTop: 1,
      });
      setLayoutMetrics(tab, {
        offsetParent: container,
        offsetLeft: 274,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
      });
      // Unmocked/hidden 0x0 bounding rects (e.g. happy-dom defaults)
      setBoundingRect(container, { left: 0, top: 0, width: 0, height: 0 });
      setBoundingRect(tab, { left: 0, top: 0, width: 0, height: 0 });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(tab, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0]).toMatchObject({ x: 274, y: 2, width: 89, height: 26 });
      expect(indicator.style.transform).toBe('translate3d(274px, 0, 0)');
      expect(indicator.style.width).toBe('89px');
      expect(indicator.style.transform).not.toContain('NaN');
      expect(indicator.style.transform).not.toContain('Infinity');

      handle.dispose();
    });

    it('rejects NaN and ±Infinity in every rect and border property, falling back safely without NaN transforms', () => {
      const poisonValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

      for (const poison of poisonValues) {
        const cases: Array<{
          label: string;
          cRect: MockRect;
          tRect: MockRect;
          clientLeft?: number;
          clientTop?: number;
        }> = [
          {
            label: `cRect.left=${poison}`,
            cRect: { left: poison, top: 0, width: 366, height: 32 },
            tRect: { left: 274.5, top: 3, width: 88.5, height: 26 },
          },
          {
            label: `cRect.width=${poison}`,
            cRect: { left: 0, top: 0, width: poison, height: 32 },
            tRect: { left: 274.5, top: 3, width: 88.5, height: 26 },
          },
          {
            label: `tRect.left=${poison}`,
            cRect: { left: 0, top: 0, width: 366, height: 32 },
            tRect: { left: poison, top: 3, width: 88.5, height: 26 },
          },
          {
            label: `tRect.width=${poison}`,
            cRect: { left: 0, top: 0, width: 366, height: 32 },
            tRect: { left: 274.5, top: 3, width: poison, height: 26 },
          },
          {
            label: `tRect.top=${poison} & tRect.height=${poison}`,
            cRect: { left: 0, top: 0, width: 366, height: 32 },
            tRect: { left: 274.5, top: poison, width: 88.5, height: poison },
          },
          {
            label: `all poisoned=${poison}`,
            cRect: { left: poison, top: poison, width: poison, height: poison },
            tRect: { left: poison, top: poison, width: poison, height: poison },
          },
          {
            label: `clientLeft=${poison}, clientTop=${poison}`,
            cRect: { left: 0, top: 0, width: 366, height: 32 },
            tRect: { left: 274.5, top: 3, width: 88.5, height: 26 },
            clientLeft: poison,
            clientTop: poison,
          },
        ];

        for (const tc of cases) {
          const container = document.createElement('nav');
          const tab = document.createElement('button');
          container.appendChild(tab);
          document.body.appendChild(container);

          setLayoutMetrics(container, {
            offsetWidth: 366,
            offsetHeight: 32,
            clientLeft: tc.clientLeft ?? 1,
            clientTop: tc.clientTop ?? 1,
          });
          setLayoutMetrics(tab, {
            offsetParent: container,
            offsetLeft: 274,
            offsetTop: 2,
            offsetWidth: 89,
            offsetHeight: 26,
          });
          setBoundingRect(container, tc.cRect);
          setBoundingRect(tab, tc.tRect);

          const boxes: GlidingIndicatorBox[] = [];
          const handle = createGlidingIndicator({
            container,
            pseudoElement: '::before',
            onBoxCommit: (b) => boxes.push(b),
          });

          handle.moveTo(tab, true);
          expect(boxes, tc.label).toHaveLength(1);
          const committed = boxes[0];
          expect(Number.isFinite(committed.x), `${tc.label}: finite x`).toBe(true);
          expect(Number.isFinite(committed.y), `${tc.label}: finite y`).toBe(true);
          expect(Number.isFinite(committed.width), `${tc.label}: finite width`).toBe(true);
          expect(Number.isFinite(committed.height), `${tc.label}: finite height`).toBe(true);
          expect(committed.width, `${tc.label}: positive width`).toBeGreaterThan(0);
          expect(committed.height, `${tc.label}: positive height`).toBeGreaterThan(0);

          for (const prop of ['--ap-glide-x', '--ap-glide-y', '--ap-glide-w', '--ap-glide-h']) {
            const val = container.style.getPropertyValue(prop);
            expect(val, `${tc.label}: ${prop} non-empty`).not.toBe('');
            expect(val, `${tc.label}: ${prop} no NaN`).not.toContain('NaN');
            expect(val, `${tc.label}: ${prop} no Infinity`).not.toContain('Infinity');
          }

          handle.dispose();
          container.remove();
        }
      }
    });

    it('refuses to commit corrupt transforms on zero or negative target/container offsetWidth and handles poisoned non-offsetParent rects safely', () => {
      const container = document.createElement('nav');
      const indicator = document.createElement('span');
      const badTab = document.createElement('button');
      container.append(indicator, badTab);
      document.body.appendChild(container);

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        onBoxCommit: (b) => boxes.push(b),
      });

      // Zero and negative target offsetWidth with 0x0 rect -> must return null (no commit)
      for (const badW of [0, -1, -88.5, Number.NaN]) {
        setLayoutMetrics(container, { offsetWidth: 366, offsetHeight: 32, clientLeft: 1 });
        setLayoutMetrics(badTab, {
          offsetParent: container,
          offsetLeft: 274,
          offsetWidth: badW,
          offsetHeight: 26,
        });
        setBoundingRect(container, { left: 0, top: 0, width: 0, height: 0 });
        setBoundingRect(badTab, { left: 0, top: 0, width: 0, height: 0 });

        handle.moveTo(badTab, true);
        expect(boxes).toHaveLength(0);
        expect(indicator.style.transform).toBe('');
        expect(indicator.style.width).toBe('');
      }

      // Poisoned rect with offsetParent !== container (else branch) must never commit NaN or Infinity
      setLayoutMetrics(badTab, {
        offsetParent: document.body,
        offsetLeft: 274,
        offsetWidth: 0,
        offsetHeight: 26,
      });
      setBoundingRect(container, { left: Number.NaN, top: 0, width: 366, height: 32 });
      setBoundingRect(badTab, { left: 274.5, top: 3, width: Number.POSITIVE_INFINITY, height: 26 });
      handle.moveTo(badTab, true);
      expect(boxes).toHaveLength(0);
      expect(indicator.style.transform).toBe('');

      // Zero / negative container.offsetWidth while target.offsetWidth is valid -> safe fallback to offsets
      for (const badContainerW of [0, -366, Number.NaN, Number.POSITIVE_INFINITY]) {
        setLayoutMetrics(container, { offsetWidth: badContainerW, offsetHeight: 32, clientLeft: 1 });
        setLayoutMetrics(badTab, {
          offsetParent: container,
          offsetLeft: 274,
          offsetWidth: 89,
          offsetHeight: 26,
        });
        setBoundingRect(container, { left: 0, top: 0, width: 366, height: 32 });
        setBoundingRect(badTab, { left: 274.5, top: 3, width: 88.5, height: 26 });

        handle.moveTo(badTab, true);
        const latest = boxes[boxes.length - 1];
        expect(latest).toBeDefined();
        expect(Number.isFinite(latest.x)).toBe(true);
        expect(Number.isFinite(latest.width)).toBe(true);
        expect(indicator.style.transform).not.toContain('NaN');
        expect(indicator.style.transform).not.toContain('Infinity');
      }

      handle.dispose();
    });

    it('falls back to layout offsets whenever stale mocked rects diverge > 1px from offsetLeft/offsetWidth (and offsetTop/offsetHeight)', () => {
      const container = document.createElement('nav');
      const tab = document.createElement('button');
      container.appendChild(tab);
      document.body.appendChild(container);

      setLayoutMetrics(container, {
        offsetWidth: 366,
        offsetHeight: 120,
        clientLeft: 1,
        clientTop: 1,
      });
      setLayoutMetrics(tab, {
        offsetParent: container,
        offsetLeft: 274,
        offsetTop: 40,
        offsetWidth: 89,
        offsetHeight: 26,
      });
      setBoundingRect(container, { left: 0, top: 0, width: 366, height: 120 });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        pseudoElement: '::before',
        onBoxCommit: (b) => boxes.push(b),
      });

      // 1. Stale X position diverging by +1.01px (rx = 275.01 vs offsetLeft = 274) -> falls back to X offsets,
      //    while valid Y (ry = 39.5, rh = 25.5) still refines independently.
      setBoundingRect(tab, { left: 1 + 275.01, top: 1 + 39.5, width: 88.5, height: 25.5 });
      handle.moveTo(tab, true);
      expect(boxes[boxes.length - 1]).toMatchObject({ x: 274, width: 89, y: 39.5, height: 25.5 });

      // 2. Stale width diverging by +1.01px (rw = 90.01 vs offsetWidth = 89) -> rejects BOTH rx & rw
      setBoundingRect(tab, { left: 1 + 273.5, top: 1 + 39.5, width: 90.01, height: 25.5 });
      handle.moveTo(tab, true);
      expect(boxes[boxes.length - 1]).toMatchObject({ x: 274, width: 89, y: 39.5, height: 25.5 });

      // 3. Stale X diverging wildly (+60px from old layout) -> falls back to X offsets cleanly
      setBoundingRect(tab, { left: 1 + 334, top: 1 + 39.5, width: 88.5, height: 25.5 });
      handle.moveTo(tab, true);
      expect(boxes[boxes.length - 1]).toMatchObject({ x: 274, width: 89, y: 39.5, height: 25.5 });

      // 4. Stale Y diverging by -1.01px (ry = 38.99 vs offsetTop = 40) -> falls back to Y offsets,
      //    while valid X (rx = 273.5, rw = 88.5) still refines cleanly.
      setBoundingRect(tab, { left: 1 + 273.5, top: 1 + 38.99, width: 88.5, height: 25.5 });
      handle.moveTo(tab, true);
      expect(boxes[boxes.length - 1]).toMatchObject({ x: 273.5, width: 88.5, y: 40, height: 26 });

      // 5. Boundary exact 1.0px divergence IS accepted
      setBoundingRect(tab, { left: 1 + 273.0, top: 1 + 39.0, width: 88.0, height: 25.0 });
      handle.moveTo(tab, true);
      expect(boxes[boxes.length - 1]).toMatchObject({ x: 273, width: 88, y: 39, height: 25 });

      handle.dispose();
    });

    it('handles negative bounding rect widths, oversized insetPx clamping, disconnected targets, and moveTo(null) without corrupt state', () => {
      const container = document.createElement('nav');
      const indicator = document.createElement('span');
      const tab = document.createElement('button');
      container.append(indicator, tab);
      document.body.appendChild(container);

      setLayoutMetrics(container, { offsetWidth: 366, offsetHeight: 32, clientLeft: 1, clientTop: 1 });
      setLayoutMetrics(tab, {
        offsetParent: container,
        offsetLeft: 274,
        offsetTop: 2,
        offsetWidth: 89,
        offsetHeight: 26,
      });
      // Negative rect width -> ignored, falls back to layout offsets
      setBoundingRect(container, { left: 0, top: 0, width: 366, height: 32 });
      setBoundingRect(tab, { left: 274.5, top: 3, width: -88.5, height: 26 });

      const boxes: GlidingIndicatorBox[] = [];
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        insetPx: 2,
        onBoxCommit: (b) => boxes.push(b),
      });

      handle.moveTo(tab, true);
      expect(boxes).toHaveLength(1);
      expect(boxes[0].x).toBe(276);
      expect(boxes[0].width).toBe(85);
      expect(indicator.style.opacity).toBe('1');

      // Disconnected target -> no-op, does not throw or corrupt prior state
      const detached = document.createElement('button');
      handle.moveTo(detached, true);
      expect(boxes).toHaveLength(1);

      // moveTo(null) hides indicator
      handle.moveTo(null);
      expect(indicator.style.opacity).toBe('0');
      handle.dispose();

      // Oversized insetPx clamps width to 0 (never negative) and hides opacity
      const clampedBoxes: GlidingIndicatorBox[] = [];
      const clampedHandle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        insetPx: 50,
        onBoxCommit: (b) => clampedBoxes.push(b),
      });
      clampedHandle.moveTo(tab, true);
      expect(clampedBoxes).toHaveLength(1);
      expect(clampedBoxes[0].width).toBe(0);
      expect(indicator.style.width).toBe('0px');
      expect(indicator.style.opacity).toBe('0');
      clampedHandle.dispose();
    });
  });
});
