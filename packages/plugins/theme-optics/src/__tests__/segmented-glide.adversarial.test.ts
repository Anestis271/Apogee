import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDUCED_FADE_MS, SPRING_PRESETS } from '@apogee/motion';
import {
  STAGE_ELEMENT_ID,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import {
  createThemeOpticsHarness,
  flushMicrotasks,
  installManualRaf,
  installMockCanvasContexts,
  makeDefaultConfig,
  mockRect,
  setViewportSize,
  stripCssComments,
  type RafController,
} from './_harness';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

interface MockWaapiRecord {
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  options: KeyframeAnimationOptions | number | undefined;
  anim: Animation;
  cancelled: boolean;
  finished: boolean;
  finish: () => void;
  cancel: () => void;
}

function installRejectingWaapiMock(target: HTMLElement): MockWaapiRecord[] {
  const records: MockWaapiRecord[] = [];
  target.animate = ((
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ) => {
    let resolveFinished!: () => void;
    let rejectFinished!: (reason?: unknown) => void;
    const finishedPromise = new Promise<Animation>((resolve, reject) => {
      resolveFinished = () => resolve(anim);
      rejectFinished = reject;
    });
    let settled = false;
    const rec: MockWaapiRecord = {
      keyframes,
      options,
      anim: null as unknown as Animation,
      cancelled: false,
      finished: false,
      finish: () => {
        if (settled) return;
        settled = true;
        rec.finished = true;
        resolveFinished();
        anim.onfinish?.(new Event('finish') as unknown as AnimationPlaybackEvent);
      },
      cancel: () => {
        if (settled) return;
        settled = true;
        rec.cancelled = true;
        rejectFinished(new DOMException('Aborted', 'AbortError'));
        anim.oncancel?.(new Event('cancel') as unknown as AnimationPlaybackEvent);
      },
    };
    const anim = {
      onfinish: null as ((ev: AnimationPlaybackEvent) => void) | null,
      oncancel: null as ((ev: AnimationPlaybackEvent) => void) | null,
      finished: finishedPromise,
      cancel: () => rec.cancel(),
      finish: () => rec.finish(),
    } as unknown as Animation;
    rec.anim = anim;
    records.push(rec);
    return anim;
  }) as unknown as typeof target.animate;
  return records;
}

class ControlledResizeObserver {
  public static instances: ControlledResizeObserver[] = [];
  public readonly observed = new Set<Element>();
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ControlledResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }

  trigger(target: Element, width: number, height: number): void {
    if (!this.observed.has(target)) return;
    const entry = {
      target,
      contentRect: {
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRectReadOnly,
      borderBoxSize: [{ inlineSize: width, blockSize: height }] as unknown as ReadonlyArray<ResizeObserverSize>,
      contentBoxSize: [{ inlineSize: width, blockSize: height }] as unknown as ReadonlyArray<ResizeObserverSize>,
      devicePixelContentBoxSize: [] as unknown as ReadonlyArray<ResizeObserverSize>,
    } as ResizeObserverEntry;
    this.callback([entry], this as unknown as ResizeObserver);
  }

  public static triggerAll(target: Element, width: number, height: number): void {
    for (const inst of ControlledResizeObserver.instances) {
      inst.trigger(target, width, height);
    }
  }
}

function setLayoutBox(
  target: HTMLElement,
  rect: { top: number; left: number; width: number; height: number },
  offsets?: {
    offsetLeft?: number;
    offsetTop?: number;
    offsetParent?: Element | null;
    clientLeft?: number;
    clientTop?: number;
  }
): void {
  mockRect(target, rect, { setOffsetSize: true });
  if (offsets?.offsetLeft !== undefined) {
    Object.defineProperty(target, 'offsetLeft', { configurable: true, get: () => offsets.offsetLeft! });
  }
  if (offsets?.offsetTop !== undefined) {
    Object.defineProperty(target, 'offsetTop', { configurable: true, get: () => offsets.offsetTop! });
  }
  if (offsets && 'offsetParent' in offsets) {
    Object.defineProperty(target, 'offsetParent', { configurable: true, get: () => offsets.offsetParent });
  }
  if (offsets?.clientLeft !== undefined) {
    Object.defineProperty(target, 'clientLeft', { configurable: true, get: () => offsets.clientLeft! });
  }
  if (offsets?.clientTop !== undefined) {
    Object.defineProperty(target, 'clientTop', { configurable: true, get: () => offsets.clientTop! });
  }
}

function parseLinearMaxMin(easing: string): { minY: number; maxY: number } {
  expect(easing.startsWith('linear(') && easing.endsWith(')')).toBe(true);
  const parts = easing
    .slice('linear('.length, -1)
    .split(',')
    .map((s) => Number(s.trim().split(/\s+/)[0]));
  let minY = Infinity;
  let maxY = -Infinity;
  for (const y of parts) {
    expect(Number.isFinite(y)).toBe(true);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minY, maxY };
}

/**
 * Computes exact CSS Selectors Level 4 specificity `(a, b, c)` for a single complex selector
 * supporting `#id`, `.class`, `[attr]`, `:pseudo-class`, `:is(...)`, `:not(...)`, `::pseudo-element`,
 * and type selectors.
 */
function computeSelectorSpecificity(selector: string): [number, number, number] {
  const s = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  let a = 0;
  let b = 0;
  let c = 0;

  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s|>|\+|~/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '*') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      a += 1;
      i += 1;
      while (i < s.length && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '.') {
      b += 1;
      i += 1;
      while (i < s.length && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '[') {
      b += 1;
      let depth = 1;
      i += 1;
      while (i < s.length && depth > 0) {
        if (s[i] === '[') depth += 1;
        else if (s[i] === ']') depth -= 1;
        i += 1;
      }
      continue;
    }
    if (ch === ':') {
      if (s[i + 1] === ':') {
        c += 1;
        i += 2;
        while (i < s.length && /[\w-]/.test(s[i])) i += 1;
        continue;
      }
      i += 1;
      const start = i;
      while (i < s.length && /[\w-]/.test(s[i])) i += 1;
      const pseudo = s.slice(start, i).toLowerCase();
      if (s[i] === '(') {
        let depth = 1;
        const innerStart = i + 1;
        i += 1;
        while (i < s.length && depth > 0) {
          if (s[i] === '(') depth += 1;
          else if (s[i] === ')') depth -= 1;
          i += 1;
        }
        const inner = s.slice(innerStart, i - 1);
        if (pseudo === 'is' || pseudo === 'not' || pseudo === 'has') {
          // Split top-level comma-separated argument list and take maximum specificity.
          const args: string[] = [];
          let cur = '';
          let pDepth = 0;
          let bDepth = 0;
          for (let k = 0; k < inner.length; k += 1) {
            const cch = inner[k];
            if (cch === '(') pDepth += 1;
            else if (cch === ')') pDepth -= 1;
            else if (cch === '[') bDepth += 1;
            else if (cch === ']') bDepth -= 1;
            if (cch === ',' && pDepth === 0 && bDepth === 0) {
              args.push(cur);
              cur = '';
            } else {
              cur += cch;
            }
          }
          if (cur.trim()) args.push(cur);
          let best: [number, number, number] = [0, 0, 0];
          for (const arg of args) {
            const sp = computeSelectorSpecificity(arg);
            if (
              sp[0] > best[0] ||
              (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))
            ) {
              best = sp;
            }
          }
          a += best[0];
          b += best[1];
          c += best[2];
        } else if (pseudo !== 'where') {
          b += 1;
        }
      } else {
        b += 1;
      }
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      c += 1;
      while (i < s.length && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    i += 1;
  }

  return [a, b, c];
}

function compareSpecificity(
  x: [number, number, number],
  y: [number, number, number]
): number {
  if (x[0] !== y[0]) return x[0] - y[0];
  if (x[1] !== y[1]) return x[1] - y[1];
  return x[2] - y[2];
}

function mountPrimaryShellWithStage(includeStageEl = true) {
  if (includeStageEl) {
    const stage = el('div', {
      id: STAGE_ELEMENT_ID,
      'data-apogee-owned': '1',
      'data-apogee-stage-kind': 'aurora-ripple',
      'data-apogee-stage-opacity': '1',
    });
    const stageCanvas = document.createElement('canvas');
    stageCanvas.width = 1440;
    stageCanvas.height = 900;
    stage.appendChild(stageCanvas);
    document.body.prepend(stage);
  }

  const root = el('div', { id: 'root' });
  const shell = el('div', { class: 'agy-shell' });
  const sheet = el('div', { class: 'agy-sheet' });
  setLayoutBox(shell, { top: 0, left: 0, width: 1440, height: 900 });
  setLayoutBox(sheet, { top: 40, left: 260, width: 1180, height: 860 });
  shell.appendChild(sheet);
  root.appendChild(shell);
  document.body.appendChild(root);
  return { root, shell, sheet };
}

/**
 * Builds realistic Antigravity Settings `[ 排队 | 立即发送 ]` bordered Base UI toggle-group
 * (`border: 1px solid`, `p-0.5`, `44×26` ↔ `72×26`, tooltip `<span><button>`).
 */
function buildQueueSendToggleGroup(options?: {
  position?: string;
  zIndex?: string;
  activeBg?: string;
  activeShadow?: string;
  activeBorder?: string;
  zeroSize?: boolean;
}) {
  const container = el('div', {
    'data-slot': 'toggle-group',
    role: 'group',
    class: 'inline-flex items-center rounded-lg border p-0.5',
  });
  container.style.position = options?.position ?? 'static';
  container.style.zIndex = options?.zIndex ?? 'auto';
  container.style.borderRadius = '8px';
  container.style.border = '1px solid rgba(255, 255, 255, 0.12)';
  container.style.padding = '2px';

  const wrap0 = el('span');
  const btnQueue = el(
    'button',
    { type: 'button', 'data-pressed': '', 'aria-pressed': 'true' },
    '排队'
  );
  btnQueue.style.borderRadius = '6px';
  btnQueue.style.backgroundColor = options?.activeBg ?? 'rgb(44, 48, 60)';
  if (options?.activeShadow) btnQueue.style.boxShadow = options.activeShadow;
  if (options?.activeBorder) btnQueue.style.border = options.activeBorder;
  wrap0.appendChild(btnQueue);

  const wrap1 = el('span');
  const btnSendNow = el(
    'button',
    { type: 'button', 'aria-pressed': 'false' },
    '立即发送'
  );
  btnSendNow.style.borderRadius = '6px';
  btnSendNow.style.backgroundColor = 'transparent';
  wrap1.appendChild(btnSendNow);

  container.append(wrap0, wrap1);

  if (options?.zeroSize) {
    setLayoutBox(container, { top: 0, left: 0, width: 0, height: 0 }, { clientLeft: 1, clientTop: 1 });
    setLayoutBox(btnQueue, { top: 0, left: 0, width: 0, height: 0 }, { offsetLeft: 0, offsetTop: 0, offsetParent: document.body });
    setLayoutBox(btnSendNow, { top: 0, left: 0, width: 0, height: 0 }, { offsetLeft: 0, offsetTop: 0, offsetParent: document.body });
  } else {
    // Border 1px (clientLeft=1, clientTop=1) + p-0.5 (2px) -> btn0 at (x=2, y=2, 44x26), btn1 at (x=46, y=2, 72x26)
    setLayoutBox(
      container,
      { top: 200, left: 400, width: 122, height: 32 },
      { clientLeft: 1, clientTop: 1 }
    );
    setLayoutBox(
      btnQueue,
      { top: 203, left: 403, width: 44, height: 26 },
      { offsetLeft: 2, offsetTop: 2, offsetParent: document.body }
    );
    setLayoutBox(
      btnSendNow,
      { top: 203, left: 447, width: 72, height: 26 },
      { offsetLeft: 46, offsetTop: 2, offsetParent: document.body }
    );
  }

  return { container, wrap0, wrap1, btnQueue, btnSendNow };
}

describe('Adversarial: Native Segmented Pill Zero-DOM-Injection Gliding (theme-optics)', () => {
  const OrigResizeObserver = globalThis.ResizeObserver;
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  let raf: RafController | null = null;
  let restoreCanvas: (() => void) | null = null;

  beforeEach(() => {
    unhandledRejections.length = 0;
    process.on('unhandledRejection', onUnhandledRejection);
    clearSoftGlassModuleCaches();
    ControlledResizeObserver.instances = [];
    globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    document.body.className = 'theme-dark';
    setViewportSize(1440, 900, 1);
    restoreCanvas = installMockCanvasContexts();
    raf = installManualRaf(1000, 16, 30);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    vi.restoreAllMocks();
    raf?.restore();
    raf = null;
    restoreCanvas?.();
    restoreCanvas = null;
    globalThis.ResizeObserver = OrigResizeObserver;
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    document.body.className = '';
  });

  async function settleAll(): Promise<void> {
    await flushMicrotasks(6);
    raf?.flushAll(16, 16);
    await flushMicrotasks(6);
    raf?.flushAll(16, 16);
    await flushMicrotasks(4);
  }

  // ==========================================================================
  // 1. Live [ 排队 | 立即发送 ] End-to-End under Stage = active AND Stage = none
  // ==========================================================================

  describe('1. Live [ 排队 | 立即发送 ] end-to-end under BOTH Stage = aurora-ripple and Stage = none', () => {
    for (const stageKind of ['aurora-ripple', 'none'] as const) {
      it(`glides [ 排队 | 立即发送 ] with zero injected children, exact 2D coords, static/auto-z guards, and velocity-preserving mid-flight reversal under Stage = ${stageKind}`, async () => {
        const { root } = mountPrimaryShellWithStage(stageKind === 'aurora-ripple');

        const portal = el('div', { 'data-base-ui-portal': '' });
        const settingsDialog = el('div', {
          role: 'dialog',
          class: 'agy-dialog settings-modal-container rounded-2xl',
          'data-open': '',
        });
        setLayoutBox(settingsDialog, { top: 80, left: 260, width: 860, height: 640 });

        // Primary toggle group (static, z-index: auto)
        const tg = buildQueueSendToggleGroup();

        // Non-static container (`position: absolute`, explicit `z-index: 10`) -> must NOT get static/auto-z stamped!
        const positionedTg = buildQueueSendToggleGroup({
          position: 'absolute',
          zIndex: '10',
        });

        settingsDialog.append(tg.container, positionedTg.container);
        portal.appendChild(settingsDialog);
        root.appendChild(portal);

        const anims = installRejectingWaapiMock(tg.container);
        let nowVal = 5000;
        const winPerf = (document.defaultView ?? window).performance;
        const perfSpy = vi.spyOn(winPerf, 'now').mockImplementation(() => nowVal);

        const harness = createThemeOpticsHarness({
          config: makeDefaultConfig({
            wallpaper: { source: { kind: stageKind } },
            theme: { motion: 'precision' },
          }),
        });
        const ac = new AbortController();

        try {
          themeOpticsPlugin.mount(harness.ctx, ac.signal);
          await settleAll();

          // Zero injected [data-apogee-owned="1"] child nodes inside toggle-group!
          expect(tg.container.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
          expect(tg.container.children).toHaveLength(2);
          if (stageKind === 'none') {
            // Zero [data-apogee-owned="1"] anywhere inside Settings dialog on Stage = none!
            expect(settingsDialog.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
          }

          // Exact 2D --ap-glide-* coordinates (border 1px subtracted -> x=2, y=2, w=44, h=26, r=6px)
          expect(tg.container.getAttribute('data-apogee-seg-glide')).toBe('1');
          expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
          expect(tg.container.getAttribute('data-apogee-seg-static')).toBe('1');
          expect(tg.container.getAttribute('data-apogee-seg-auto-z')).toBe('1');
          expect(tg.btnQueue.getAttribute('data-apogee-seg-active-item')).toBe('1');
          expect(tg.btnSendNow.hasAttribute('data-apogee-seg-active-item')).toBe(false);

          expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
          expect(tg.container.style.getPropertyValue('--ap-glide-y')).toBe('2px');
          expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
          expect(tg.container.style.getPropertyValue('--ap-glide-h')).toBe('26px');
          expect(tg.container.style.getPropertyValue('--ap-glide-r')).toBe('6px');
          expect(tg.container.style.getPropertyValue('--ap-glide-op')).toBe('1');

          // Non-static / explicit z-index container MUST NOT get static / auto-z stamped!
          expect(positionedTg.container.getAttribute('data-apogee-seg-glide')).toBe('1');
          expect(positionedTg.container.hasAttribute('data-apogee-seg-static')).toBe(false);
          expect(positionedTg.container.hasAttribute('data-apogee-seg-auto-z')).toBe(false);

          // Initial mount snapped with zero WAAPI fly-in
          expect(anims).toHaveLength(0);

          // Click/toggle 排队 -> 立即发送
          tg.btnQueue.removeAttribute('data-pressed');
          tg.btnQueue.setAttribute('aria-pressed', 'false');
          tg.btnSendNow.setAttribute('data-pressed', '');
          tg.btnSendNow.setAttribute('aria-pressed', 'true');
          await flushMicrotasks(4);

          expect(anims).toHaveLength(1);
          expect(
            anims[0].cancelled,
            'WAAPI glide animation must stay running after click (must not be cancelled on the next microtask by portal style-mutation reconciliation)'
          ).toBe(false);
          const a0Opts = anims[0].options as KeyframeAnimationOptions;
          expect(a0Opts.pseudoElement).toBe('::before');
          expect(a0Opts.duration).toBe(SPRING_PRESETS.snappy.durationMs);
          expect(a0Opts.easing).toBe(SPRING_PRESETS.snappy.easing);
          expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
          expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('72px');
          expect(tg.btnQueue.hasAttribute('data-apogee-seg-active-item')).toBe(false);
          expect(tg.btnSendNow.getAttribute('data-apogee-seg-active-item')).toBe('1');

          // Rapid mid-flight toggle back at +50ms (立即发送 -> 排队)
          nowVal += 50;
          tg.btnSendNow.removeAttribute('data-pressed');
          tg.btnSendNow.setAttribute('aria-pressed', 'false');
          tg.btnQueue.setAttribute('data-pressed', '');
          tg.btnQueue.setAttribute('aria-pressed', 'true');
          await flushMicrotasks(4);

          expect(anims).toHaveLength(2);
          expect(anims[0].cancelled).toBe(true);
          const a1Opts = anims[1].options as KeyframeAnimationOptions;
          expect(a1Opts.pseudoElement).toBe('::before');
          expect(a1Opts.easing).not.toBe(SPRING_PRESETS.snappy.easing);
          const { minY, maxY } = parseLinearMaxMin(a1Opts.easing as string);
          expect(maxY).toBeLessThanOrEqual(1 + 1e-6);
          expect(minY).toBeGreaterThanOrEqual(-0.032);
          expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
          expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
          expect(tg.btnQueue.getAttribute('data-apogee-seg-active-item')).toBe('1');
        } finally {
          ac.abort();
          perfSpy.mockRestore();
          harness.dispose();
        }

        await flushMicrotasks(4);
        expect(unhandledRejections).toEqual([]);
      });
    }
  });

  // ==========================================================================
  // 2. Stage = none Native & Official /theme Style Fidelity
  // ==========================================================================

  describe('2. Stage = none native & official /theme style fidelity', () => {
    it('samples real native active pill backgroundColor (including CSS Color 4 color(srgb) & oklab), boxShadow, and full 4-sided border into --apogee-seg-*, and re-samples on dark<->light switch, /theme token edit, and Stage none<->aurora-ripple transitions', async () => {
      const { root, sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup();
      sheet.appendChild(tg.container);

      // Simulate Chromium CSS Color 4 computed styles (happy-dom strips color(srgb)/oklab in el.style)
      // while faithfully respecting `[data-apogee-seg-ready='1']` transparentization during sampling!
      let activeNativeBg = 'color(srgb 0.22 0.26 0.34 / 0.92)';
      let activeNativeShadow = '0 1px 3px rgba(0, 0, 0, 0.35)';
      let activeNativeBorderColor = 'rgba(255, 255, 255, 0.16)';
      let activeNativeBorderWidth = '1px';
      let activeNativeBorderStyle = 'solid';

      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
        const real = origGetComputedStyle(target, pseudo);
        if (!pseudo && target === tg.btnQueue) {
          const maskedByReady =
            tg.container.getAttribute('data-apogee-seg-ready') === '1' &&
            tg.btnQueue.getAttribute('data-apogee-seg-active-item') === '1';
          return new Proxy(real, {
            get(obj, prop, receiver) {
              if (prop === 'backgroundColor') return maskedByReady ? 'rgba(0, 0, 0, 0)' : activeNativeBg;
              if (prop === 'backgroundImage') return 'none';
              if (prop === 'boxShadow') return maskedByReady ? 'none' : activeNativeShadow;
              if (prop === 'borderTopWidth' || prop === 'borderRightWidth' || prop === 'borderBottomWidth' || prop === 'borderLeftWidth') {
                return activeNativeBorderWidth;
              }
              if (prop === 'borderTopStyle' || prop === 'borderRightStyle' || prop === 'borderBottomStyle' || prop === 'borderLeftStyle') {
                return activeNativeBorderStyle;
              }
              if (prop === 'borderTopColor' || prop === 'borderRightColor' || prop === 'borderBottomColor' || prop === 'borderLeftColor') {
                return maskedByReady ? 'rgba(0, 0, 0, 0)' : activeNativeBorderColor;
              }
              if (prop === 'borderRadius') return '6px';
              const val = Reflect.get(obj, prop, receiver);
              return typeof val === 'function' ? val.bind(obj) : val;
            },
          });
        }
        return real;
      });

      const noneCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'none' } },
        theme: { colorScheme: { mode: 'preset', preset: 'prism' }, motion: 'precision' },
      });
      const harness = createThemeOpticsHarness({ config: noneCfg });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // 1. Initial Stage = none sampling: CSS Color 4 color(srgb ...), boxShadow, 4-sided border
        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe(
          'color(srgb 0.22 0.26 0.34 / 0.92)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-shadow')).toBe(
          '0 1px 3px rgba(0, 0, 0, 0.35)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-border')).toBe(
          '1px solid rgba(255, 255, 255, 0.16)'
        );

        // 2. Host dark -> light scheme switch: active native pill becomes oklab(...) light pill
        activeNativeBg = 'oklab(0.96 -0.005 -0.01)';
        activeNativeShadow = '0 1px 2px rgba(15, 23, 42, 0.08)';
        activeNativeBorderColor = 'rgba(15, 23, 42, 0.12)';
        document.body.classList.remove('theme-dark');
        document.body.classList.add('theme-light');
        await settleAll();

        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe(
          'oklab(0.96 -0.005 -0.01)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-shadow')).toBe(
          '0 1px 2px rgba(15, 23, 42, 0.08)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-border')).toBe(
          '1px solid rgba(15, 23, 42, 0.12)'
        );

        // 3. Official /theme inline token edit on html.style within same light scheme (even on default mode='preset'!)
        activeNativeBg = 'oklab(0.88 0.04 0.03)';
        activeNativeShadow = 'none';
        activeNativeBorderWidth = '0px';
        activeNativeBorderStyle = 'none';
        document.documentElement.style.setProperty('--primary', '#be185d');
        document.documentElement.style.setProperty('--background', '#fdf2f8');
        await settleAll();

        expect(
          tg.container.style.getPropertyValue('--apogee-seg-bg'),
          'Official /theme inline token edit on Stage = none must re-sample --apogee-seg-bg'
        ).toBe('oklab(0.88 0.04 0.03)');
        expect(tg.container.style.getPropertyValue('--apogee-seg-shadow')).toBe('none');
        expect(tg.container.style.getPropertyValue('--apogee-seg-border')).toBe('none');

        // 4. Transition Stage = none -> aurora-ripple: clears --apogee-seg-* so theme.css Stage styling paints ::before
        const stage = el('div', {
          id: STAGE_ELEMENT_ID,
          'data-apogee-owned': '1',
          'data-apogee-stage-kind': 'aurora-ripple',
          'data-apogee-stage-opacity': '1',
        });
        document.body.prepend(stage);
        const auroraCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'aurora-ripple' } },
          theme: { colorScheme: { mode: 'preset', preset: 'prism' }, motion: 'precision' },
        });
        harness.setConfig(auroraCfg);
        themeOpticsPlugin.onConfig?.(auroraCfg);
        await settleAll();

        expect(tg.container.getAttribute('data-apogee-toggle-group')).toBe('1');
        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe('');
        expect(tg.container.style.getPropertyValue('--apogee-seg-shadow')).toBe('');
        expect(tg.container.style.getPropertyValue('--apogee-seg-border')).toBe('');

        // 5. Transition Stage = aurora-ripple -> none: re-samples live native pill style cleanly
        activeNativeBg = 'color(srgb 0.94 0.95 0.98)';
        activeNativeShadow = '0 1px 2px rgba(0, 0, 0, 0.1)';
        activeNativeBorderWidth = '1px';
        activeNativeBorderStyle = 'solid';
        activeNativeBorderColor = 'rgba(15, 23, 42, 0.15)';
        harness.setConfig(noneCfg);
        themeOpticsPlugin.onConfig?.(noneCfg);
        await settleAll();

        expect(tg.container.hasAttribute('data-apogee-toggle-group')).toBe(false);
        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe(
          'color(srgb 0.94 0.95 0.98)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-shadow')).toBe(
          '0 1px 2px rgba(0, 0, 0, 0.1)'
        );
        expect(tg.container.style.getPropertyValue('--apogee-seg-border')).toBe(
          '1px solid rgba(15, 23, 42, 0.15)'
        );
        expect(root.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      } finally {
        ac.abort();
        harness.dispose();
      }
    });

    it('also re-samples native pill visuals on /theme inline token edit when colorScheme.mode is follow-host on Stage = none', async () => {
      const { sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup();
      sheet.appendChild(tg.container);

      let activeNativeBg = 'color(srgb 0.18 0.22 0.30)';
      const origGetComputedStyle = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
        const real = origGetComputedStyle(target, pseudo);
        if (!pseudo && target === tg.btnQueue) {
          const masked =
            tg.container.getAttribute('data-apogee-seg-ready') === '1' &&
            tg.btnQueue.getAttribute('data-apogee-seg-active-item') === '1';
          return new Proxy(real, {
            get(obj, prop, receiver) {
              if (prop === 'backgroundColor') return masked ? 'rgba(0, 0, 0, 0)' : activeNativeBg;
              if (prop === 'backgroundImage') return 'none';
              if (prop === 'boxShadow') return 'none';
              if (prop === 'borderRadius') return '6px';
              const val = Reflect.get(obj, prop, receiver);
              return typeof val === 'function' ? val.bind(obj) : val;
            },
          });
        }
        return real;
      });

      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({
          wallpaper: { source: { kind: 'none' } },
          theme: { colorScheme: { mode: 'follow-host', preset: 'prism' }, motion: 'precision' },
        }),
      });
      const ac = new AbortController();
      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe(
          'color(srgb 0.18 0.22 0.30)'
        );

        activeNativeBg = 'oklab(0.35 0.05 -0.06)';
        document.documentElement.style.setProperty('--primary', '#c084fc');
        await settleAll();
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe(
          'oklab(0.35 0.05 -0.06)'
        );
      } finally {
        ac.abort();
        harness.dispose();
      }
    });
  });

  // ==========================================================================
  // 3. Coexistence with Soft Glass `page-control` ([data-testid="plugins-tabs"])
  // ==========================================================================

  describe('3. Coexistence with Soft Glass page-control ([data-testid="plugins-tabs"])', () => {
    it('glides <a> links inside [data-testid="plugins-tabs"] cleanly alongside Soft Glass plate without nesting, preserving overflow:visible and glass plate intact', async () => {
      const { sheet } = mountPrimaryShellWithStage(true);

      const pageRoot = el('div', { class: 'flex flex-col h-full bg-background' });
      const scroller = el('div', { class: 'flex-1 overflow-y-auto' });
      const stickyHeader = el('div', { class: 'sticky top-0 z-10 bg-background' });
      setLayoutBox(pageRoot, { top: 40, left: 260, width: 1180, height: 860 });
      setLayoutBox(scroller, { top: 40, left: 260, width: 1180, height: 860 });
      setLayoutBox(stickyHeader, { top: 40, left: 260, width: 1180, height: 64 });

      const tabs = el('div', { 'data-testid': 'plugins-tabs', class: 'inline-flex rounded-lg p-1' });
      tabs.style.borderRadius = '10px';
      tabs.style.overflow = 'visible';
      setLayoutBox(tabs, { top: 52, left: 284, width: 204, height: 34 }, { clientLeft: 0, clientTop: 0 });

      const linkMarket = el('a', { href: '#marketplace', 'aria-current': 'page' }, 'Marketplace');
      const linkInstalled = el('a', { href: '#installed' }, 'Installed');
      linkMarket.style.borderRadius = '8px';
      linkInstalled.style.borderRadius = '8px';
      setLayoutBox(linkMarket, { top: 54, left: 286, width: 100, height: 30 }, { offsetLeft: 2, offsetTop: 2, offsetParent: tabs });
      setLayoutBox(linkInstalled, { top: 54, left: 386, width: 100, height: 30 }, { offsetLeft: 102, offsetTop: 2, offsetParent: tabs });
      tabs.append(linkMarket, linkInstalled);

      const marketBody = el('div', { 'data-testid': 'customizations-marketplace' });
      stickyHeader.appendChild(tabs);
      scroller.append(stickyHeader, marketBody);
      pageRoot.appendChild(scroller);
      sheet.appendChild(pageRoot);

      const anims = installRejectingWaapiMock(tabs);
      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // Coexists with Soft Glass page-control (GPU blit plate or SVG leaf-plate)
        expect(tabs.getAttribute('data-apogee-glass-role')).toBe('page-control');
        const glassPlate =
          tabs.querySelector('[data-apogee-gpu-glass-plate="1"]') ??
          tabs.querySelector('[data-apogee-glass-plate="1"]');
        expect(glassPlate, 'Expected Soft Glass plate (GPU or SVG) intact on plugins-tabs').not.toBeNull();

        // Segmented gliding active & ready without injecting any extra non-glass owned node
        expect(tabs.getAttribute('data-apogee-seg-glide')).toBe('1');
        expect(tabs.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(linkMarket.getAttribute('data-apogee-seg-active-item')).toBe('1');
        expect(tabs.style.getPropertyValue('--ap-glide-x')).toBe('2px');
        expect(tabs.style.getPropertyValue('--ap-glide-w')).toBe('100px');
        expect(tabs.style.overflow).not.toBe('hidden');
        // Stage-styled page-control uses theme.css ::before fill, not native sampled vars
        expect(tabs.style.getPropertyValue('--apogee-seg-bg')).toBe('');

        // Switch active <a> link -> WAAPI glides ::before while Soft Glass plate stays intact
        linkMarket.removeAttribute('aria-current');
        linkInstalled.setAttribute('aria-current', 'page');
        await flushMicrotasks(4);

        expect(anims).toHaveLength(1);
        expect((anims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');
        expect(tabs.style.getPropertyValue('--ap-glide-x')).toBe('102px');
        expect(linkInstalled.getAttribute('data-apogee-seg-active-item')).toBe('1');
        expect(
          tabs.querySelector('[data-apogee-gpu-glass-plate="1"]') ??
            tabs.querySelector('[data-apogee-glass-plate="1"]')
        ).toBe(glassPlate);

        ac.abort();
        expect(getSharedSoftGlassRefCount(document)).toBe(0);
      } finally {
        ac.abort();
        harness.dispose();
      }
    });

    it('preserves static positioning fallback (data-apogee-seg-static="1") when plugins-tabs mounts dynamically under Stage = aurora-ripple and later transitions to Stage = none', async () => {
      const { sheet } = mountPrimaryShellWithStage(true);
      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } }),
      });
      const ac = new AbortController();

      const origGcs = window.getComputedStyle.bind(window);
      let tabsEl: HTMLElement | null = null;
      // Faithfully mirror Chromium's theme.css cascade for static/auto-z attributes
      // (happy-dom ignores rules after @container scroll-state in theme.css).
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
        const real = origGcs(target, pseudo);
        if (!pseudo && tabsEl && target === tabsEl) {
          const isRel =
            tabsEl.getAttribute('data-apogee-leaf-host-static') === '1' ||
            tabsEl.getAttribute('data-apogee-gpu-host-static') === '1' ||
            tabsEl.getAttribute('data-apogee-seg-static') === '1';
          const isZeroZ =
            tabsEl.getAttribute('data-apogee-leaf-host-auto-z') === '1' ||
            tabsEl.getAttribute('data-apogee-gpu-host-auto-z') === '1' ||
            tabsEl.getAttribute('data-apogee-seg-auto-z') === '1';
          return new Proxy(real, {
            get(obj, prop, receiver) {
              if (prop === 'position') return isRel ? 'relative' : 'static';
              if (prop === 'zIndex') return isZeroZ ? '0' : 'auto';
              const val = Reflect.get(obj, prop, receiver);
              return typeof val === 'function' ? val.bind(obj) : val;
            },
          });
        }
        return real;
      });

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // Dynamically navigate to Plugins page AFTER theme-optics is already running with Stage active
        const pageRoot = el('div', { class: 'flex flex-col h-full bg-background' });
        const scroller = el('div', { class: 'flex-1 overflow-y-auto' });
        const stickyHeader = el('div', { class: 'sticky top-0 z-10 bg-background' });
        setLayoutBox(pageRoot, { top: 40, left: 260, width: 1180, height: 860 });
        setLayoutBox(scroller, { top: 40, left: 260, width: 1180, height: 860 });
        setLayoutBox(stickyHeader, { top: 40, left: 260, width: 1180, height: 64 });

        const tabs = el('div', { 'data-testid': 'plugins-tabs', class: 'inline-flex rounded-lg p-1' });
        tabsEl = tabs;
        tabs.style.borderRadius = '10px';
        setLayoutBox(tabs, { top: 52, left: 284, width: 204, height: 34 }, { clientLeft: 0, clientTop: 0 });
        const linkMarket = el('a', { href: '#marketplace', 'aria-current': 'page' }, 'Marketplace');
        const linkInstalled = el('a', { href: '#installed' }, 'Installed');
        linkMarket.style.borderRadius = '8px';
        linkMarket.style.backgroundColor = 'rgb(44, 48, 60)';
        linkInstalled.style.borderRadius = '8px';
        setLayoutBox(linkMarket, { top: 54, left: 286, width: 100, height: 30 }, { offsetLeft: 2, offsetTop: 2, offsetParent: tabs });
        setLayoutBox(linkInstalled, { top: 54, left: 386, width: 100, height: 30 }, { offsetLeft: 102, offsetTop: 2, offsetParent: tabs });
        tabs.append(linkMarket, linkInstalled);

        const marketBody = el('div', { 'data-testid': 'customizations-marketplace' });
        stickyHeader.appendChild(tabs);
        scroller.append(stickyHeader, marketBody);
        pageRoot.appendChild(scroller);
        sheet.appendChild(pageRoot);

        await settleAll();
        expect(tabs.getAttribute('data-apogee-glass-role')).toBe('page-control');
        expect(tabs.getAttribute('data-apogee-seg-glide')).toBe('1');
        expect(tabs.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(window.getComputedStyle(tabs).position).toBe('relative');

        // Transition Stage = aurora-ripple -> Stage = none (tears down Soft Glass & its static/auto-z attrs)
        const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        harness.setConfig(noneCfg);
        themeOpticsPlugin.onConfig?.(noneCfg);
        await settleAll();

        expect(tabs.hasAttribute('data-apogee-leaf-host-static')).toBe(false);
        expect(tabs.hasAttribute('data-apogee-gpu-host-static')).toBe(false);
        expect(tabs.getAttribute('data-apogee-seg-ready')).toBe('1');
        // tabs MUST NOT drop back to position: static while ::before (position: absolute) is active!
        expect(
          tabs.getAttribute('data-apogee-seg-static'),
          'plugins-tabs lost data-apogee-seg-static="1" after Stage -> none teardown because Soft Glass held position:relative during attachDescriptor'
        ).toBe('1');
        expect(
          window.getComputedStyle(tabs).position,
          'plugins-tabs lost positioned containing block after Stage -> none teardown'
        ).toBe('relative');

        // Also test the deterministic motion: off -> precision -> Stage: none sequence
        // where Soft Glass is GUARANTEED to hold data-apogee-{gpu,leaf}-host-static="1" when
        // segmented-glide attaches!
        const stageMotionOffCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'aurora-ripple' } },
          theme: { motion: 'off' },
        });
        harness.setConfig(stageMotionOffCfg);
        themeOpticsPlugin.onConfig?.(stageMotionOffCfg);
        await settleAll();
        expect(tabs.getAttribute('data-apogee-glass-role')).toBe('page-control');
        expect(tabs.hasAttribute('data-apogee-seg-glide')).toBe(false);
        expect(window.getComputedStyle(tabs).position).toBe('relative');

        const stageMotionPrecCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'aurora-ripple' } },
          theme: { motion: 'precision' },
        });
        harness.setConfig(stageMotionPrecCfg);
        themeOpticsPlugin.onConfig?.(stageMotionPrecCfg);
        await settleAll();
        expect(tabs.getAttribute('data-apogee-seg-ready')).toBe('1');

        harness.setConfig(noneCfg);
        themeOpticsPlugin.onConfig?.(noneCfg);
        await settleAll();
        expect(tabs.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(
          tabs.getAttribute('data-apogee-seg-static'),
          'plugins-tabs lost data-apogee-seg-static="1" when segmented-glide attached while Soft Glass held position:relative (motion off -> precision) and Stage later switched to none'
        ).toBe('1');
        expect(window.getComputedStyle(tabs).position).toBe('relative');
      } finally {
        ac.abort();
        harness.dispose();
      }
    });
  });

  // ==========================================================================
  // 4. Portal Mount Discovery on Stage = none (#root & body portals)
  // ==========================================================================

  describe('4. Automatic portal discovery on Stage = none (#root > portal & body > portal)', () => {
    it('discovers dynamically mounted portals inside #root and document.body automatically even when Stage = none', async () => {
      const { root } = mountPrimaryShellWithStage(false);
      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
      });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // Mount #root > [data-base-ui-portal] dynamically AFTER plugin mount
        const rootPortal = el('div', { 'data-base-ui-portal': '' });
        const rootDlg = el('div', { role: 'dialog', 'data-open': '' });
        const rootTg = buildQueueSendToggleGroup();
        const rootAnims = installRejectingWaapiMock(rootTg.container);
        rootDlg.appendChild(rootTg.container);
        rootPortal.appendChild(rootDlg);
        root.appendChild(rootPortal);
        await settleAll();

        expect(rootTg.container.getAttribute('data-apogee-seg-glide')).toBe('1');
        expect(rootTg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(rootDlg.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);

        // Live toggle triggers WAAPI glide
        rootTg.btnQueue.removeAttribute('data-pressed');
        rootTg.btnQueue.setAttribute('aria-pressed', 'false');
        rootTg.btnSendNow.setAttribute('data-pressed', '');
        rootTg.btnSendNow.setAttribute('aria-pressed', 'true');
        await flushMicrotasks(4);
        expect(rootAnims).toHaveLength(1);
        expect((rootAnims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');

        // Mount body > [data-base-ui-portal] dynamically AFTER plugin mount
        const bodyPortal = el('div', { 'data-base-ui-portal': '' });
        const bodyDlg = el('div', { role: 'dialog', 'data-open': '' });
        const bodyTg = buildQueueSendToggleGroup();
        const bodyAnims = installRejectingWaapiMock(bodyTg.container);
        bodyDlg.appendChild(bodyTg.container);
        bodyPortal.appendChild(bodyDlg);
        document.body.appendChild(bodyPortal);
        await settleAll();

        expect(bodyTg.container.getAttribute('data-apogee-seg-glide')).toBe('1');
        expect(bodyTg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(bodyDlg.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);

        bodyTg.btnQueue.removeAttribute('data-pressed');
        bodyTg.btnQueue.setAttribute('aria-pressed', 'false');
        bodyTg.btnSendNow.setAttribute('data-pressed', '');
        bodyTg.btnSendNow.setAttribute('aria-pressed', 'true');
        await flushMicrotasks(4);
        expect(bodyAnims).toHaveLength(1);
        expect((bodyAnims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');
      } finally {
        ac.abort();
        harness.dispose();
      }
    });
  });

  // ==========================================================================
  // 5. Sub-Panel Swarm .tab-btn.active Gliding (Stage passthrough & Stage = none)
  // ==========================================================================

  describe('5. Sub-panel (surfaceRole: "sub-panel") Swarm .tab-btn.active pill tablist gliding', () => {
    for (const stageKind of ['aurora-ripple', 'none'] as const) {
      it(`glides Swarm .tab-btn.active pill tablist under surfaceRole="sub-panel" with Stage = ${stageKind}`, async () => {
        const board = el('div', { id: 'board' });
        const header = el('header');
        const tablist = el('div', { role: 'tablist', class: 'tabs' });
        tablist.style.borderRadius = '9999px';
        tablist.style.backgroundColor = 'rgb(24, 28, 36)';
        setLayoutBox(tablist, { top: 12, left: 20, width: 244, height: 32 }, { clientLeft: 0, clientTop: 0 });

        const tab0 = el('button', { class: 'tab-btn active' }, 'Overview');
        const tab1 = el('button', { class: 'tab-btn' }, 'Board');
        const tab2 = el('button', { class: 'tab-btn' }, 'Graph');
        tab0.style.borderRadius = '9999px';
        tab0.style.backgroundColor = 'rgb(52, 60, 78)';
        tab1.style.borderRadius = '9999px';
        tab1.style.backgroundColor = 'transparent';
        tab2.style.borderRadius = '9999px';
        tab2.style.backgroundColor = 'transparent';
        setLayoutBox(tab0, { top: 14, left: 22, width: 80, height: 28 }, { offsetLeft: 2, offsetTop: 2, offsetParent: tablist });
        setLayoutBox(tab1, { top: 14, left: 102, width: 80, height: 28 }, { offsetLeft: 82, offsetTop: 2, offsetParent: tablist });
        setLayoutBox(tab2, { top: 14, left: 182, width: 80, height: 28 }, { offsetLeft: 162, offsetTop: 2, offsetParent: tablist });

        tablist.append(tab0, tab1, tab2);
        header.appendChild(tablist);
        board.appendChild(header);
        document.body.appendChild(board);

        const anims = installRejectingWaapiMock(tablist);
        const harness = createThemeOpticsHarness({
          surfaceRole: 'sub-panel',
          config: makeDefaultConfig({
            wallpaper: { source: { kind: stageKind } },
            theme: { motion: 'precision' },
          }),
        });
        const ac = new AbortController();

        try {
          themeOpticsPlugin.mount(harness.ctx, ac.signal);
          await settleAll();

          expect(tablist.getAttribute('data-apogee-seg-glide')).toBe('1');
          expect(tablist.getAttribute('data-apogee-seg-ready')).toBe('1');
          expect(tab0.getAttribute('data-apogee-seg-active-item')).toBe('1');
          expect(tablist.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
          expect(tablist.style.getPropertyValue('--ap-glide-x')).toBe('2px');
          expect(tablist.style.getPropertyValue('--ap-glide-w')).toBe('80px');

          // Switch active Swarm tab via `.active` class toggle
          tab0.classList.remove('active');
          tab2.classList.add('active');
          await flushMicrotasks(4);

          expect(anims).toHaveLength(1);
          expect((anims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');
          expect(tablist.style.getPropertyValue('--ap-glide-x')).toBe('162px');
          expect(tab0.hasAttribute('data-apogee-seg-active-item')).toBe(false);
          expect(tab2.getAttribute('data-apogee-seg-active-item')).toBe('1');
        } finally {
          ac.abort();
          harness.dispose();
        }
      });
    }
  });

  // ==========================================================================
  // 6. Edge Guards: Multi-Select Yield, Host ::before, 0x0 Deferred RO, Reduced/Off & Zero-Residue Abort
  // ==========================================================================

  describe('6. Edge guards & zero-residue lifecycle', () => {
    it('auto-yields on multi-select (activeCount = 2) and cleanly restores on return to single-select', async () => {
      const { sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup();
      sheet.appendChild(tg.container);

      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
      });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--ap-glide-op')).toBe('1');

        // Enter multi-select (both items active -> activeCount = 2)
        tg.btnSendNow.setAttribute('data-pressed', '');
        tg.btnSendNow.setAttribute('aria-pressed', 'true');
        await flushMicrotasks(4);

        expect(tg.container.hasAttribute('data-apogee-seg-ready')).toBe(false);
        expect(tg.container.style.getPropertyValue('--ap-glide-op')).toBe('0');
        expect(tg.btnQueue.hasAttribute('data-apogee-seg-active-item')).toBe(false);
        expect(tg.btnSendNow.hasAttribute('data-apogee-seg-active-item')).toBe(false);

        // Return to single-select (only btnSendNow active -> activeCount = 1)
        tg.btnQueue.removeAttribute('data-pressed');
        tg.btnQueue.setAttribute('aria-pressed', 'false');
        await flushMicrotasks(4);

        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--ap-glide-op')).toBe('1');
        expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
        expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('72px');
        expect(tg.btnSendNow.getAttribute('data-apogee-seg-active-item')).toBe('1');
      } finally {
        ac.abort();
        harness.dispose();
      }
    });

    it('skips containers with pre-existing host ::before content safely', async () => {
      const { sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup();
      sheet.appendChild(tg.container);

      const origGcs = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((target: Element, pseudo?: string | null) => {
        const real = origGcs(target, pseudo);
        if (target === tg.container && pseudo === '::before') {
          return new Proxy(real, {
            get(obj, prop, receiver) {
              if (prop === 'content') return '"•"';
              const val = Reflect.get(obj, prop, receiver);
              return typeof val === 'function' ? val.bind(obj) : val;
            },
          });
        }
        return real;
      });

      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
      });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        expect(tg.container.hasAttribute('data-apogee-seg-glide')).toBe(false);
        expect(tg.container.hasAttribute('data-apogee-seg-ready')).toBe(false);
        expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('');
        expect(tg.container.style.getPropertyValue('--apogee-seg-bg')).toBe('');
        expect(tg.btnQueue.hasAttribute('data-apogee-seg-active-item')).toBe(false);
      } finally {
        ac.abort();
        harness.dispose();
      }
    });

    it('waits on 0x0 hidden mount until ResizeObserver commits positive box before stamping data-apogee-seg-ready="1"', async () => {
      const { sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup({ zeroSize: true });
      sheet.appendChild(tg.container);
      const anims = installRejectingWaapiMock(tg.container);

      const harness = createThemeOpticsHarness({
        config: makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } }),
      });
      const ac = new AbortController();

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // Attached, but NOT ready while 0x0!
        expect(tg.container.getAttribute('data-apogee-seg-glide')).toBe('1');
        expect(tg.container.hasAttribute('data-apogee-seg-ready')).toBe(false);
        expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('');
        expect(anims).toHaveLength(0);

        // Reveal layout and trigger ResizeObserver
        setLayoutBox(tg.container, { top: 200, left: 400, width: 122, height: 32 }, { clientLeft: 1, clientTop: 1 });
        setLayoutBox(tg.btnQueue, { top: 203, left: 403, width: 44, height: 26 }, { offsetLeft: 2, offsetTop: 2, offsetParent: document.body });
        setLayoutBox(tg.btnSendNow, { top: 203, left: 447, width: 72, height: 26 }, { offsetLeft: 46, offsetTop: 2, offsetParent: document.body });
        ControlledResizeObserver.triggerAll(tg.container, 122, 32);

        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');
        expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
        expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
        expect(tg.container.style.getPropertyValue('--ap-glide-op')).toBe('1');
        expect(anims).toHaveLength(0); // Initial reveal snaps without fly-in

        // Subsequent toggle glides smoothly
        tg.btnQueue.removeAttribute('data-pressed');
        tg.btnQueue.setAttribute('aria-pressed', 'false');
        tg.btnSendNow.setAttribute('data-pressed', '');
        tg.btnSendNow.setAttribute('aria-pressed', 'true');
        await flushMicrotasks(4);

        expect(anims).toHaveLength(1);
        expect((anims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');
      } finally {
        ac.abort();
        harness.dispose();
      }
    });

    it('honors motion="reduced" (0-travel snap + 120ms opacity fade), motion="off" zero-residue teardown, and ac.abort() zero-residue + zero post-abort mutations', async () => {
      const { sheet } = mountPrimaryShellWithStage(false);
      const tg = buildQueueSendToggleGroup();
      sheet.appendChild(tg.container);
      const anims = installRejectingWaapiMock(tg.container);

      const reducedCfg = makeDefaultConfig({
        wallpaper: { source: { kind: 'none' } },
        theme: { motion: 'reduced' },
      });
      const harness = createThemeOpticsHarness({ config: reducedCfg });
      const ac = new AbortController();

      const assertZeroResidue = () => {
        for (const attr of [
          'data-apogee-seg-glide',
          'data-apogee-seg-ready',
          'data-apogee-seg-static',
          'data-apogee-seg-auto-z',
        ]) {
          expect(tg.container.hasAttribute(attr), `Leaked ${attr}`).toBe(false);
        }
        expect(tg.btnQueue.hasAttribute('data-apogee-seg-active-item')).toBe(false);
        expect(tg.btnSendNow.hasAttribute('data-apogee-seg-active-item')).toBe(false);
        for (const prop of [
          '--ap-glide-x',
          '--ap-glide-y',
          '--ap-glide-w',
          '--ap-glide-h',
          '--ap-glide-r',
          '--ap-glide-op',
          '--apogee-seg-bg',
          '--apogee-seg-bg-image',
          '--apogee-seg-shadow',
          '--apogee-seg-border',
        ]) {
          expect(tg.container.style.getPropertyValue(prop), `Leaked ${prop}`).toBe('');
        }
      };

      try {
        themeOpticsPlugin.mount(harness.ctx, ac.signal);
        await settleAll();

        // Reduced tier: toggle snaps coordinates immediately and runs 120ms opacity-only crossfade on ::before
        tg.btnQueue.removeAttribute('data-pressed');
        tg.btnQueue.setAttribute('aria-pressed', 'false');
        tg.btnSendNow.setAttribute('data-pressed', '');
        tg.btnSendNow.setAttribute('aria-pressed', 'true');
        await flushMicrotasks(4);

        expect(anims).toHaveLength(1);
        const redOpts = anims[0].options as KeyframeAnimationOptions;
        expect(redOpts.pseudoElement).toBe('::before');
        expect(redOpts.duration).toBe(REDUCED_FADE_MS);
        for (const frame of anims[0].keyframes as Keyframe[]) {
          expect(frame).toHaveProperty('opacity');
          expect(frame).not.toHaveProperty('transform');
          expect(frame).not.toHaveProperty('width');
        }
        expect(tg.container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
        expect(tg.container.style.getPropertyValue('--ap-glide-w')).toBe('72px');

        // Switch to motion="off" -> 100% zero residue & cancels active anim
        const offCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'none' } },
          theme: { motion: 'off' },
        });
        harness.setConfig(offCfg);
        themeOpticsPlugin.onConfig?.(offCfg);
        await settleAll();

        expect(anims[0].cancelled).toBe(true);
        assertZeroResidue();

        // Mutating toggle while motion="off" causes zero mutations / zero WAAPI
        const animCountAtOff = anims.length;
        tg.btnSendNow.removeAttribute('data-pressed');
        tg.btnSendNow.setAttribute('aria-pressed', 'false');
        tg.btnQueue.setAttribute('data-pressed', '');
        tg.btnQueue.setAttribute('aria-pressed', 'true');
        await settleAll();
        expect(anims).toHaveLength(animCountAtOff);
        assertZeroResidue();

        // Re-enable precision, then ac.abort() -> 100% zero residue & zero post-abort mutations
        const precCfg = makeDefaultConfig({
          wallpaper: { source: { kind: 'none' } },
          theme: { motion: 'precision' },
        });
        harness.setConfig(precCfg);
        themeOpticsPlugin.onConfig?.(precCfg);
        await settleAll();
        expect(tg.container.getAttribute('data-apogee-seg-ready')).toBe('1');

        ac.abort();
        assertZeroResidue();

        const animCountAfterAbort = anims.length;
        tg.btnQueue.removeAttribute('data-pressed');
        tg.btnQueue.setAttribute('aria-pressed', 'false');
        tg.btnSendNow.setAttribute('data-pressed', '');
        tg.btnSendNow.setAttribute('aria-pressed', 'true');
        await settleAll();
        expect(anims).toHaveLength(animCountAfterAbort);
        assertZeroResidue();
      } finally {
        ac.abort();
        harness.dispose();
      }

      await flushMicrotasks(4);
      expect(unhandledRejections).toEqual([]);
    });
  });

  // ==========================================================================
  // 7. Static CSS Audit on theme.css (raw + LightningCSS minified)
  // ==========================================================================

  describe('7. Static CSS audit on theme.css (raw + LightningCSS minified)', () => {
    it('contains zero border-radius, zero raw host selectors, backdrop-filter:none!important on ::before, and active-item transparentization selector specificity >= (0,8,1) outranking light-mode Stage toggle-group', () => {
      const stripped = stripCssComments(REAL_THEME_CSS);
      const minified = Buffer.from(
        lightningTransform({
          filename: 'theme.css',
          code: Buffer.from(REAL_THEME_CSS, 'utf8'),
          minify: true,
        }).code
      ).toString('utf8');

      // 1. Zero border-radius: declarations (Native Geometry Inheritance)
      expect(stripped, 'theme.css must never declare border-radius').not.toMatch(/\bborder-radius\s*:/i);
      expect(minified, 'Minified theme.css must never declare border-radius').not.toMatch(/\bborder-radius\s*:/i);

      // 2. Zero raw host selectors
      for (const [label, css] of [
        ['raw', stripped],
        ['minified', minified],
      ] as const) {
        expect(css, `${label} theme.css leaked data-testid`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label} theme.css leaked .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      }

      // 3. backdrop-filter: none !important on ::before gliding pill (strict non-nesting)
      const beforeRuleRaw = stripped.match(
        /:root\[data-apogee-active=['"]1['"]\]:not\(\[data-apogee-motion=['"]off['"]\]\)\s+\[data-apogee-seg-glide=['"]1['"]\]\[data-apogee-seg-ready=['"]1['"]\]::before\s*\{([^}]+)\}/
      );
      expect(beforeRuleRaw, 'Missing ::before paint rule in theme.css').not.toBeNull();
      expect(beforeRuleRaw![1]).toMatch(/backdrop-filter\s*:\s*none\s*!important/i);

      const beforeRuleMin = minified.match(
        /:root\[data-apogee-active=["']?1["']?\]:not\(\[data-apogee-motion=["']?off["']?\]\)\s+\[data-apogee-seg-glide=["']?1["']?\]\[data-apogee-seg-ready=["']?1["']?\]::?before\{([^}]+)\}/
      );
      expect(beforeRuleMin, 'Missing ::before paint rule in minified theme.css').not.toBeNull();
      expect(beforeRuleMin![1]).toMatch(/backdrop-filter\s*:\s*none\s*!important/i);

      // 4. Active-item transparentization selector specificity >= (0,8,1) and strictly outranks light-mode Stage toggle-group
      const lightToggleActiveMatch = stripped.match(
        /(:root\[data-apogee-active=['"]1['"]\]\[data-apogee-stage-active=['"]1['"]\]\[data-apogee-scheme=['"]light['"]\]\s+body\s+\[data-apogee-toggle-group=['"]1['"]\]\s*>\s*button:is\([^\{]+)\{/
      );
      expect(lightToggleActiveMatch, 'Missing light-mode Stage toggle-group active button selector').not.toBeNull();
      const lightToggleSpec = computeSelectorSpecificity(lightToggleActiveMatch![1]);
      expect(lightToggleSpec).toEqual([0, 7, 2]);

      const activeItemClearMatch = stripped.match(
        /(:root\[data-apogee-active=['"]1['"]\]:not\(\[data-apogee-motion=['"]off['"]\]\)\s+body\s+\[data-apogee-seg-glide=['"]1['"]\]\[data-apogee-seg-ready=['"]1['"]\]\s+\[data-apogee-seg-active-item=['"]1['"]\][^\{]+)\{/
      );
      expect(activeItemClearMatch, 'Missing active-item transparentization selector in theme.css').not.toBeNull();
      const activeItemSpec = computeSelectorSpecificity(activeItemClearMatch![1]);
      expect(activeItemSpec).toEqual([0, 8, 1]);

      expect(
        compareSpecificity(activeItemSpec, [0, 8, 1]),
        `Active-item selector specificity ${JSON.stringify(activeItemSpec)} must be >= [0,8,1]`
      ).toBeGreaterThanOrEqual(0);
      expect(
        compareSpecificity(activeItemSpec, lightToggleSpec),
        `Active-item selector ${JSON.stringify(activeItemSpec)} must strictly outrank light Stage toggle-group ${JSON.stringify(lightToggleSpec)}`
      ).toBeGreaterThan(0);
    });
  });
});
