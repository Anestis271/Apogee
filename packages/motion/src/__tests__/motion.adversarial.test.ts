import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { createComponent, createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CUBIC_PRESETS,
  LIGHT_DOM_MOTION_CSS,
  MOTION_TOKENS,
  REDUCED_FADE_MS,
  SHADOW_DOM_MOTION_CSS,
  SPRING_PRESETS,
  STAGGER_CAP_MS,
  STAGGER_STEP_MS,
  SpringGroup,
  SpringValue,
  animateFlip,
  animateListReorder,
  buildLightDomMotionCss,
  buildShadowDomMotionCss,
  captureFlipSnapshot,
  clampZeroOvershootVelocity,
  compileSpringLinear,
  computeSettlingDurationMs,
  computeStaggerDelayMs,
  createAnimatedNumber,
  createDetentSpring,
  createGlidingIndicator,
  createPresenceController,
  createSmoothCaretFollower,
  evaluateCriticallyDamped,
  evaluateMagneticDetent,
  getSpringClockStats,
  observeReducedMotion,
  perceptualMsToOmega,
  prefersSystemReducedMotion,
  resolveEffectiveMotionTier,
  sanitizeDampingRatio,
  sanitizePerceptualMs,
  setGlobalSpringClockSuspended,
  type GlidingIndicatorBox,
  type GlidingIndicatorOptions,
  type GlidingIndicatorPseudoElement,
  type PresencePhase,
  type SpringPresetName,
} from '../index';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import {
  SoftGlassEngine,
  attachSmoothHeight,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
} from '@apogee/soft-glass';
import {
  AnimatedNumber,
  Disclosure,
  Segmented,
  applyMotionTier,
  mountShadowSolid,
} from '@apogee/ui-kit';
import consolePlugin from '../../../plugins/console/src/index';
import themeOpticsPlugin from '../../../plugins/theme-optics/src/index';

// ---------------------------------------------------------------------------
// Shared Adversarial Test Utilities
// ---------------------------------------------------------------------------

/** Deterministic Mulberry32 PRNG for reproducible fuzz/property tests. */
function makePrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ParsedLinearStop {
  t: number;
  y: number;
}

/**
 * Parses a CSS `linear(...)` timing function string into normalized `(t, y)` pairs
 * following the CSS Easing Functions Level 2 specification.
 */
function parseCssLinearStops(easing: string): ParsedLinearStop[] {
  const trimmed = easing.trim();
  expect(trimmed.startsWith('linear('), `Expected linear(...) curve, got: ${trimmed}`).toBe(true);
  expect(trimmed.endsWith(')'), `Expected closing ')' in linear(...), got: ${trimmed}`).toBe(true);
  const inner = trimmed.slice('linear('.length, -1).trim();
  const rawParts = inner.split(',').map((s) => s.trim()).filter(Boolean);
  expect(rawParts.length).toBeGreaterThanOrEqual(2);

  const parsed: Array<{ y: number; t: number | null }> = rawParts.map((part) => {
    const tokens = part.split(/\s+/);
    const y = Number(tokens[0]);
    expect(Number.isFinite(y), `Non-finite y stop '${tokens[0]}' in ${easing}`).toBe(true);
    let t: number | null = null;
    if (tokens.length >= 2) {
      expect(tokens[1].endsWith('%'), `Expected percentage stop '${tokens[1]}' in ${easing}`).toBe(true);
      const pct = Number(tokens[1].slice(0, -1));
      expect(Number.isFinite(pct), `Non-finite pct stop '${tokens[1]}' in ${easing}`).toBe(true);
      t = pct / 100;
    }
    return { y, t };
  });

  if (parsed[0].t === null) parsed[0].t = 0;
  if (parsed[parsed.length - 1].t === null) parsed[parsed.length - 1].t = 1;

  // Fill any omitted intermediate percentages by even distribution between neighbors.
  let i = 0;
  while (i < parsed.length) {
    if (parsed[i].t !== null) {
      i += 1;
      continue;
    }
    const startIdx = i - 1;
    let endIdx = i;
    while (endIdx < parsed.length && parsed[endIdx].t === null) {
      endIdx += 1;
    }
    const startT = parsed[startIdx].t!;
    const endT = parsed[endIdx].t!;
    const span = endIdx - startIdx;
    for (let k = startIdx + 1; k < endIdx; k += 1) {
      parsed[k].t = startT + ((endT - startT) * (k - startIdx)) / span;
    }
    i = endIdx;
  }

  return parsed.map((p) => ({ t: p.t!, y: p.y }));
}

function sampleParsedLinear(stops: readonly ParsedLinearStop[], t: number): number {
  if (t <= stops[0].t) return stops[0].y;
  const last = stops[stops.length - 1];
  if (t >= last.t) return last.y;
  for (let i = 0; i < stops.length - 1; i += 1) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.t && t <= b.t) {
      const dt = b.t - a.t;
      if (dt <= 0) return b.y;
      const frac = (t - a.t) / dt;
      return a.y + (b.y - a.y) * frac;
    }
  }
  return last.y;
}

function assertValidCssWithLightning(css: string, filename = 'test.css'): string {
  const res = lightningTransform({
    filename,
    code: Buffer.from(css, 'utf8'),
    minify: true,
  });
  return Buffer.from(res.code).toString('utf8');
}

/** Controlled fake Window for deterministic rAF / performance.now / visibility tests. */
class FakeClockWindow {
  private nowVal = 1000;
  private nextId = 1;
  private rafQueue = new Map<number, FrameRequestCallback>();
  private visibilityListeners = new Set<() => void>();
  public hidden = false;
  public rafScheduleCount = 0;
  public rafCancelCount = 0;

  public readonly document: {
    readonly hidden: boolean;
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
  };

  public readonly performance = {
    now: () => this.nowVal,
  };

  constructor() {
    const self = this;
    this.document = {
      get hidden() {
        return self.hidden;
      },
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') {
          this.visibilityListeners.add(fn);
        }
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') {
          this.visibilityListeners.delete(fn);
        }
      },
    };
  }

  public requestAnimationFrame = (cb: FrameRequestCallback): number => {
    this.rafScheduleCount += 1;
    const id = this.nextId++;
    this.rafQueue.set(id, cb);
    return id;
  };

  public cancelAnimationFrame = (id: number): void => {
    this.rafCancelCount += 1;
    this.rafQueue.delete(id);
  };

  public get pendingRafCount(): number {
    return this.rafQueue.size;
  }

  public advanceFrame(dtMs: number): void {
    this.nowVal += dtMs;
    const batch = Array.from(this.rafQueue.entries());
    this.rafQueue.clear();
    for (const [, cb] of batch) {
      cb(this.nowVal);
    }
  }

  public advanceTimeOnly(dtMs: number): void {
    this.nowVal += dtMs;
  }

  public setHidden(nextHidden: boolean): void {
    this.hidden = nextHidden;
    for (const fn of Array.from(this.visibilityListeners)) {
      fn();
    }
  }

  public asWindow(): Window {
    return this as unknown as Window;
  }
}

interface MockWaapiRecord {
  keyframes: Keyframe[] | PropertyIndexedKeyframes | null;
  options: KeyframeAnimationOptions | number | undefined;
  anim: Animation;
  finish: () => void;
  cancel: () => void;
  cancelled: boolean;
  finished: boolean;
}

/**
 * Installs a spec-compliant WAAPI `Element.prototype.animate` mock whose `cancel()`
 * rejects `anim.finished` with a `DOMException('Aborted', 'AbortError')`, catching any
 * missing `.finished.catch(() => {})` handlers immediately.
 */
function createRejectingWaapiMock(target: HTMLElement): MockWaapiRecord[] {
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
        const err = new DOMException('The user aborted a request.', 'AbortError');
        rejectFinished(err);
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
  public readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ControlledResizeObserver.instances.push(this);
  }

  observe(el: Element): void {
    this.observed.add(el);
  }

  unobserve(el: Element): void {
    this.observed.delete(el);
  }

  disconnect(): void {
    this.observed.clear();
  }

  public trigger(el: HTMLElement, width: number, height: number): void {
    if (!this.observed.has(el)) return;
    const entry = {
      target: el,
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

  public static triggerAll(el: HTMLElement, width: number, height: number): void {
    for (const inst of ControlledResizeObserver.instances) {
      inst.trigger(el, width, height);
    }
  }
}

function setBoxMetrics(
  el: HTMLElement,
  metrics: {
    offsetLeft?: number;
    offsetTop?: number;
    offsetWidth?: number;
    offsetHeight?: number;
    offsetParent?: Element | null;
  }
): void {
  if (metrics.offsetLeft !== undefined) {
    Object.defineProperty(el, 'offsetLeft', { configurable: true, get: () => metrics.offsetLeft! });
  }
  if (metrics.offsetTop !== undefined) {
    Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => metrics.offsetTop! });
  }
  if (metrics.offsetWidth !== undefined) {
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => metrics.offsetWidth! });
  }
  if (metrics.offsetHeight !== undefined) {
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => metrics.offsetHeight! });
  }
  if (metrics.offsetParent !== undefined) {
    Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => metrics.offsetParent! });
  }
}

function setRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }): void {
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }) as DOMRect;
}

function makeDefaultConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  softGlass?: Partial<ApogeeConfig['softGlass']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
}): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
      ...overrides?.theme,
    },
    softGlass: {
      masterIntensity: 1.08,
      pureWhiteLight: false,
      ...overrides?.softGlass,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
        clickRipple: true,
        interactiveHover: true,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
        ...overrides?.wallpaper?.rememberedSources,
      },
      ...overrides?.wallpaper,
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: false,
      locale: 'zh-CN',
      localizeSwarm: true,
    },
    telemetry: {
      enabled: true,
      showHomeDashboard: true,
      showQuotaBar: true,
    },
    workbench: {
      effortSlider: true,
      inlineDiff: true,
      omniViewer: true,
      chatMode: false,
      codeFolding: true,
      railOutline: true,
      contextMenuBtw: true,
      composerDraftGuard: true,
      projectPartitions: false,
    },
  };
}

function createPluginHarness(initialConfig = makeDefaultConfig()) {
  let config = initialConfig;
  const wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
  const stateListeners = new Set<() => void>();
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:43210', token: 'test-token' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const rpc = {
    buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}`,
  } as unknown as RpcClient;
  const patchConfig = vi.fn((patch: Partial<ApogeeConfig>) => {
    config = {
      ...config,
      ...patch,
      theme: patch.theme ? { ...config.theme, ...patch.theme } : config.theme,
      softGlass: patch.softGlass ? { ...config.softGlass, ...patch.softGlass } : config.softGlass,
      typography: patch.typography ? { ...config.typography, ...patch.typography } : config.typography,
      wallpaper: patch.wallpaper ? { ...config.wallpaper, ...patch.wallpaper } : config.wallpaper,
    };
  });

  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc,
    surfaceRole: 'primary',
    getConfig: () => config,
    patchConfig,
    getCapabilities: () => null,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics', 'console'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: (cb, sig) => {
      stateListeners.add(cb);
      sig.addEventListener('abort', () => stateListeners.delete(cb), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    perf,
    patchConfig,
    setConfig: (next: ApogeeConfig) => {
      config = next;
    },
    emitState: () => {
      for (const fn of stateListeners) fn();
    },
    cleanup: () => {
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Zero-Overshoot Spring Physics & CSS linear() Compilation (spring.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: Zero-Overshoot Spring Physics & CSS linear() Compiler (spring.ts)', () => {
  it('verifies canonical SPRING_PRESETS, CUBIC_PRESETS, and semantic timing constants match DESIGN_SYSTEM.md §6.2', () => {
    expect(REDUCED_FADE_MS).toBe(120);
    expect(STAGGER_STEP_MS).toBe(18);
    expect(STAGGER_CAP_MS).toBe(90);

    expect(CUBIC_PRESETS.micro).toEqual({
      durationMs: 110,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
    });
    expect(CUBIC_PRESETS.exitFast).toEqual({
      durationMs: 115,
      easing: 'cubic-bezier(0.32, 0, 0.24, 1)',
    });
    expect(CUBIC_PRESETS.exitPanel).toEqual({
      durationMs: 165,
      easing: 'cubic-bezier(0.32, 0, 0.24, 1)',
    });

    const expectedPresets: Record<SpringPresetName, { perceptualMs: number; durationMs: number }> = {
      press: { perceptualMs: 140, durationMs: 190 },
      snappy: { perceptualMs: 170, durationMs: 230 },
      morph: { perceptualMs: 210, durationMs: 280 },
      smooth: { perceptualMs: 240, durationMs: 320 },
    };

    for (const name of Object.keys(expectedPresets) as SpringPresetName[]) {
      const preset = SPRING_PRESETS[name];
      expect(preset.perceptualMs).toBe(expectedPresets[name].perceptualMs);
      expect(preset.durationMs).toBe(expectedPresets[name].durationMs);
      expect(preset.dampingRatio).toBe(1);

      // LightningCSS must accept the compiled linear() string without error
      const minified = assertValidCssWithLightning(
        `.ap-test { transition-timing-function: ${preset.easing}; }`,
        `preset-${name}.css`
      );
      expect(minified).toContain('linear(');

      // Exact 0 start, exact 1 end, zero overshoot, strict monotonicity across stops and dense samples
      expect(preset.points[0]).toEqual({ t: 0, y: 0 });
      expect(preset.points[preset.points.length - 1]).toEqual({ t: 1, y: 1 });
      expect(preset.points.length).toBeGreaterThanOrEqual(8);
      expect(preset.points.length).toBeLessThanOrEqual(40);

      const stops = parseCssLinearStops(preset.easing);
      expect(stops[0].t).toBe(0);
      expect(stops[0].y).toBe(0);
      expect(stops[stops.length - 1].t).toBe(1);
      expect(stops[stops.length - 1].y).toBe(1);

      for (let i = 0; i < stops.length; i += 1) {
        expect(stops[i].y).toBeGreaterThanOrEqual(0);
        expect(stops[i].y).toBeLessThanOrEqual(1 + 1e-6);
        if (i > 0) {
          expect(stops[i].t).toBeGreaterThanOrEqual(stops[i - 1].t);
          expect(stops[i].y).toBeGreaterThanOrEqual(stops[i - 1].y - 1e-9);
        }
      }

      let prevY = 0;
      for (let k = 0; k <= 500; k += 1) {
        const t = k / 500;
        const y = sampleParsedLinear(stops, t);
        expect(y).toBeGreaterThanOrEqual(prevY - 1e-9);
        expect(y).toBeLessThanOrEqual(1 + 1e-6);
        prevY = y;
      }
    }
  });

  it('satisfies exact closed-form critically-damped & overdamped ODE solutions, velocity derivatives, and ζ → 1 continuity', () => {
    const perceptualMs = 200;
    const tauSec = perceptualMs / 1000;
    const omega0 = perceptualMsToOmega(perceptualMs);
    expect(omega0).toBeCloseTo((2 * Math.PI) / tauSec, 10);

    // At t = tau, displacement = 1 - (1 + 2*pi) * exp(-2*pi) ≈ 0.986402 (98.64%)
    const atTau = evaluateCriticallyDamped(tauSec, -1, 0, perceptualMs, 1.0);
    const expectedDisp = 1 - (1 + 2 * Math.PI) * Math.exp(-2 * Math.PI);
    expect(1 + atTau.error).toBeCloseTo(expectedDisp, 6);
    expect(1 + atTau.error).toBeCloseTo(0.9864, 4);

    // ODE residual + finite-difference velocity check for zeta = 1.0, 1.0001 (near-critical), 1.5, 3.0
    const h = 1e-5;
    for (const zeta of [1.0, 1.0001, 1.5, 3.0]) {
      const e0 = -120;
      const v0 = 40;
      for (const t of [0.005, 0.03, 0.08, 0.16, 0.3]) {
        const s = evaluateCriticallyDamped(t, e0, v0, perceptualMs, zeta);
        const sPlus = evaluateCriticallyDamped(t + h, e0, v0, perceptualMs, zeta);
        const sMinus = evaluateCriticallyDamped(t - h, e0, v0, perceptualMs, zeta);
        const numVel = (sPlus.error - sMinus.error) / (2 * h);
        const numAcc = (sPlus.error - 2 * s.error + sMinus.error) / (h * h);

        expect(s.velocity).toBeCloseTo(numVel, 2);
        const odeResidual = numAcc + 2 * zeta * omega0 * s.velocity + omega0 * omega0 * s.error;
        expect(Math.abs(odeResidual)).toBeLessThan(1e-1 * (Math.abs(numAcc) + 1));
      }
    }

    // Continuity across ζ = 1.0 vs ζ = 1.0 + 1e-6 (no 0/0 NaN blowup in overdamped branch)
    const sCrit = evaluateCriticallyDamped(0.07, -1, 2, perceptualMs, 1.0);
    const sNear = evaluateCriticallyDamped(0.07, -1, 2, perceptualMs, 1.0 + 1e-6);
    expect(Number.isFinite(sNear.error)).toBe(true);
    expect(Number.isFinite(sNear.velocity)).toBe(true);
    expect(Math.abs(sNear.error - sCrit.error)).toBeLessThan(1e-4);
    expect(Math.abs(sNear.velocity - sCrit.velocity)).toBeLessThan(1e-3);
  });

  it('proves 0% overshoot under extreme inward velocity interruptions (v0 >> omega0 * |e0|) across both signs and ζ >= 1', () => {
    for (const perceptualMs of [80, 140, 170, 210, 240, 400]) {
      const omega0 = perceptualMsToOmega(perceptualMs);
      for (const zeta of [0.2, 0.7, 1.0, 1.2, 2.5]) {
        for (const e0 of [-500, -1, -0.01, 0.01, 1, 500]) {
          // Extreme inward velocity pointing directly at target (1000x critical speed)
          const extremeInwardV = -Math.sign(e0) * omega0 * Math.abs(e0) * 1000;
          const clamped = clampZeroOvershootVelocity(e0, extremeInwardV, omega0, zeta);
          expect(Number.isFinite(clamped)).toBe(true);
          expect(Math.abs(clamped)).toBeLessThanOrEqual(0.95 * omega0 * Math.abs(e0) + 1e-6);
          expect(Math.sign(clamped)).toBe(-Math.sign(e0));

          const tauSec = perceptualMs / 1000;
          for (let i = 0; i <= 400; i += 1) {
            const t = (i / 400) * tauSec * 4;
            const st = evaluateCriticallyDamped(t, e0, extremeInwardV, perceptualMs, zeta);
            expect(Number.isFinite(st.error)).toBe(true);
            expect(Number.isFinite(st.velocity)).toBe(true);
            if (e0 < 0) {
              expect(st.error, `Overshoot detected (e0=${e0}, zeta=${zeta}, t=${t})`).toBeLessThanOrEqual(1e-9);
            } else {
              expect(st.error, `Overshoot detected (e0=${e0}, zeta=${zeta}, t=${t})`).toBeGreaterThanOrEqual(-1e-9);
            }
          }
        }

        // At e0 = 0 (already on target), ANY nonzero velocity would immediately overshoot target
        expect(clampZeroOvershootVelocity(0, 5000, omega0, zeta)).toBe(0);
        expect(clampZeroOvershootVelocity(0, -5000, omega0, zeta)).toBe(0);
        const atTarget = evaluateCriticallyDamped(0.05, 0, 5000, perceptualMs, zeta);
        expect(Math.abs(atTarget.error)).toBe(0);
        expect(Math.abs(atTarget.velocity)).toBe(0);
      }
    }
  });

  it('caps reversal interruption turnaround dip cleanly to <= maxReversalDip and never overshoots 1.0', () => {
    for (const maxDip of [0, 0.01, 0.025, 0.035, 0.08]) {
      for (const negVel of [-0.5, -5, -40, -500, -100000]) {
        const compiled = compileSpringLinear({
          perceptualMs: 210,
          initialVelocityNorm: negVel,
          maxReversalDip: maxDip,
        });
        const stops = parseCssLinearStops(compiled.easing);
        expect(stops[0]).toEqual({ t: 0, y: 0 });
        expect(stops[stops.length - 1]).toEqual({ t: 1, y: 1 });

        let minY = Infinity;
        let maxY = -Infinity;
        for (let k = 0; k <= 400; k += 1) {
          const y = sampleParsedLinear(stops, k / 400);
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        expect(maxY, `Reversal exceeded 1.0 (vel=${negVel}, maxDip=${maxDip})`).toBeLessThanOrEqual(1 + 1e-6);
        expect(minY, `Reversal dip exceeded cap (vel=${negVel}, maxDip=${maxDip})`).toBeGreaterThanOrEqual(
          -(maxDip + 1.5e-3)
        );
        if (maxDip === 0) {
          expect(minY).toBeGreaterThanOrEqual(-1e-6);
        }
      }
    }
  });

  it('survives randomized fuzzing + adversarial NaN/Infinity/zero/negative inputs with zero throws and strict zero overshoot', () => {
    const rand = makePrng(0x50a9ee01);

    // Explicit adversarial sanitizer checks
    for (const bad of [NaN, Infinity, -Infinity, 0, -1, -1e9]) {
      const p = sanitizePerceptualMs(bad);
      expect(Number.isFinite(p) && p > 0).toBe(true);
      const z = sanitizeDampingRatio(bad);
      expect(Number.isFinite(z) && z >= 1.0).toBe(true);
      const settle = computeSettlingDurationMs(bad, { dampingRatio: bad, initialVelocityNorm: bad, threshold: bad });
      expect(Number.isFinite(settle) && settle > 0).toBe(true);
      const st = evaluateCriticallyDamped(bad, bad, bad, bad, bad);
      expect(Number.isFinite(st.error)).toBe(true);
      expect(Number.isFinite(st.velocity)).toBe(true);
    }

    // Underdamped zeta values MUST be clamped to >= 1.0
    for (const under of [-10, -0.5, 0, 0.001, 0.5, 0.999999]) {
      expect(sanitizeDampingRatio(under)).toBeGreaterThanOrEqual(1.0);
    }

    // Explicit duration override shorter than physical settle & extreme rdpTolerance bounds
    for (const opts of [
      { perceptualMs: 500, durationMs: 60 },
      { perceptualMs: 200, dampingRatio: 1.00001 },
      { perceptualMs: 170, rdpTolerance: 0 },
      { perceptualMs: 170, rdpTolerance: 10 },
    ]) {
      const c = compileSpringLinear(opts);
      const st = parseCssLinearStops(c.easing);
      expect(st[0]).toEqual({ t: 0, y: 0 });
      expect(st[st.length - 1]).toEqual({ t: 1, y: 1 });
      for (let i = 0; i < st.length; i += 1) {
        expect(st[i].y).toBeGreaterThanOrEqual(-1e-6);
        expect(st[i].y).toBeLessThanOrEqual(1 + 1e-6);
        if (i > 0) expect(st[i].y).toBeGreaterThanOrEqual(st[i - 1].y - 1e-6);
      }
    }

    // 120 randomized configurations including extreme inward & reversal velocities
    for (let trial = 0; trial < 120; trial += 1) {
      const perceptualMs = trial % 15 === 0 ? [NaN, 0, -50, Infinity, 1e6][trial % 5] : 20 + rand() * 900;
      const dampingRatio = trial % 10 === 0 ? [0.1, 0.7, -2, NaN, Infinity][trial % 5] : 0.4 + rand() * 3.0;
      const velKind = trial % 3;
      const initialVelocityNorm =
        velKind === 0
          ? 0
          : velKind === 1
            ? rand() * 500 // inward
            : -rand() * 500; // reversal
      const maxReversalDip = trial % 12 === 0 ? 0 : 0.01 + rand() * 0.06;

      const compiled = compileSpringLinear({
        perceptualMs,
        dampingRatio,
        initialVelocityNorm,
        maxReversalDip,
      });

      expect(Number.isFinite(compiled.durationMs) && compiled.durationMs > 0).toBe(true);
      expect(Number.isFinite(compiled.perceptualMs) && compiled.perceptualMs > 0).toBe(true);
      expect(Number.isFinite(compiled.dampingRatio) && compiled.dampingRatio >= 1.0).toBe(true);
      expect(compiled.easing).not.toMatch(/NaN|Infinity|undefined/i);

      const stops = parseCssLinearStops(compiled.easing);
      expect(stops[0]).toEqual({ t: 0, y: 0 });
      expect(stops[stops.length - 1]).toEqual({ t: 1, y: 1 });

      for (let i = 0; i < stops.length; i += 1) {
        expect(stops[i].y).toBeLessThanOrEqual(1 + 1e-6);
        if (i > 0) {
          expect(stops[i].t).toBeGreaterThanOrEqual(stops[i - 1].t);
        }
        if (initialVelocityNorm >= 0) {
          expect(stops[i].y).toBeGreaterThanOrEqual(-1e-6);
          if (i > 0) {
            expect(stops[i].y).toBeGreaterThanOrEqual(stops[i - 1].y - 1e-6);
          }
        } else {
          expect(stops[i].y).toBeGreaterThanOrEqual(-(maxReversalDip + 2e-3));
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Token Sheets & MotionTier Resolution (tokens.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: Motion Token Sheets & MotionTier Resolution (tokens.ts)', () => {
  const CANONICAL_CSS_VARS = [
    '--ap-dur-micro',
    '--ap-ease-micro',
    '--ap-dur-press',
    '--ap-ease-press',
    '--ap-dur-snappy',
    '--ap-ease-snappy',
    '--ap-dur-morph',
    '--ap-ease-morph',
    '--ap-dur-smooth',
    '--ap-ease-smooth',
    '--ap-dur-exit-fast',
    '--ap-dur-exit-panel',
    '--ap-ease-exit',
    '--ap-dur-reduced-fade',
    '--ap-ease-reduced-fade',
    '--ap-stagger-step',
    '--ap-stagger-cap',
  ] as const;

  it('compiles LIGHT_DOM_MOTION_CSS and SHADOW_DOM_MOTION_CSS cleanly via LightningCSS with all canonical tokens and zero forbidden constructs', () => {
    expect(buildLightDomMotionCss()).toBe(LIGHT_DOM_MOTION_CSS);
    expect(buildShadowDomMotionCss()).toBe(SHADOW_DOM_MOTION_CSS);

    expect(MOTION_TOKENS.durMicro).toBe('110ms');
    expect(MOTION_TOKENS.durPress).toBe('190ms');
    expect(MOTION_TOKENS.durSnappy).toBe('230ms');
    expect(MOTION_TOKENS.durMorph).toBe('280ms');
    expect(MOTION_TOKENS.durSmooth).toBe('320ms');
    expect(MOTION_TOKENS.durExitFast).toBe('115ms');
    expect(MOTION_TOKENS.durExitPanel).toBe('165ms');
    expect(MOTION_TOKENS.durReducedFade).toBe('120ms');
    expect(MOTION_TOKENS.staggerStep).toBe('18ms');
    expect(MOTION_TOKENS.staggerCap).toBe('90ms');

    const minLight = assertValidCssWithLightning(LIGHT_DOM_MOTION_CSS, 'light-motion.css');
    const minShadow = assertValidCssWithLightning(SHADOW_DOM_MOTION_CSS, 'shadow-motion.css');

    for (const [label, raw, minified] of [
      ['LIGHT_DOM_MOTION_CSS', LIGHT_DOM_MOTION_CSS, minLight],
      ['SHADOW_DOM_MOTION_CSS', SHADOW_DOM_MOTION_CSS, minShadow],
    ] as const) {
      for (const token of CANONICAL_CSS_VARS) {
        expect(minified, `${label} missing ${token}`).toContain(`${token}:`);
      }
      // Hard boundaries: zero @keyframes, zero @property, zero raw host selectors, zero backdrop-filter
      expect(raw, `${label} must not contain @keyframes`).not.toMatch(/@keyframes\b/i);
      expect(raw, `${label} must not contain @property`).not.toMatch(/@property\b/i);
      expect(raw, `${label} must not contain data-testid`).not.toMatch(/data-testid\s*=/i);
      expect(raw, `${label} must not contain .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
      expect(raw, `${label} must not contain backdrop-filter`).not.toMatch(/backdrop-filter/i);
      // Must handle reduced and off tiers
      expect(minified).toContain('data-apogee-motion=reduced');
      expect(minified).toContain('data-apogee-motion=off');
    }

    expect(minLight).toContain(':root[data-apogee-active="1"]');
    expect(minShadow).toContain(':host');
  });

  it('enforces zero-DOM-injection ::before gliding indicator invariants in LIGHT_DOM_MOTION_CSS (raw + LightningCSS minified)', () => {
    const raw = LIGHT_DOM_MOTION_CSS;
    const min = assertValidCssWithLightning(raw, 'light-motion-glide.css');

    // Hard boundary checks on raw and minified output
    for (const css of [raw, min]) {
      expect(css).not.toMatch(/@keyframes\b/i);
      expect(css).not.toMatch(/@property\b/i);
      expect(css).not.toMatch(/backdrop-filter/i);
      expect(css).not.toMatch(/data-testid\s*=/i);
      expect(css).not.toMatch(/(?:^|[^\w-])\.agy-/);
    }

    // Must declare the ::before rule scoped to active & non-off motion
    const rawRuleMatch = raw.match(
      /:root\[data-apogee-active=['"]1['"]\]:not\(\[data-apogee-motion=['"]off['"]\]\)\s+\[data-apogee-seg-glide=['"]1['"]\]\[data-apogee-seg-ready=['"]1['"]\]::before\s*\{([^}]+)\}/
    );
    expect(rawRuleMatch, 'LIGHT_DOM_MOTION_CSS missing scoped ::before gliding rule').not.toBeNull();
    const rawBody = rawRuleMatch![1];

    const minRuleMatch = min.match(
      /:root\[data-apogee-active=["']?1["']?\]:not\(\[data-apogee-motion=["']?off["']?\]\)\s+\[data-apogee-seg-glide=["']?1["']?\]\[data-apogee-seg-ready=["']?1["']?\]::?before\{([^}]+)\}/
    );
    expect(minRuleMatch, `Minified LIGHT_DOM_MOTION_CSS missing ::before gliding rule: ${min}`).not.toBeNull();
    const minBody = minRuleMatch![1];

    // All 5 WAAPI-animated properties MUST consume --ap-glide-* vars and STRICTLY omit !important
    // (otherwise CSS !important overrides WAAPI keyframes on ::before in Chromium).
    const waapiAnimatedProps: ReadonlyArray<[string, RegExp]> = [
      ['transform', /transform\s*:\s*([^;]+)/i],
      ['width', /(?:^|[;\s])width\s*:\s*([^;]+)/i],
      ['height', /(?:^|[;\s])height\s*:\s*([^;]+)/i],
      ['border-radius', /border-radius\s*:\s*([^;]+)/i],
      ['opacity', /(?:^|[;\s])opacity\s*:\s*([^;]+)/i],
    ];

    for (const [label, body] of [
      ['raw', rawBody],
      ['minified', minBody],
    ] as const) {
      for (const [prop, re] of waapiAnimatedProps) {
        const m = body.match(re);
        expect(m, `${label} ::before rule missing ${prop}`).not.toBeNull();
        expect(
          m![1],
          `${label} ::before rule MUST NOT put !important on WAAPI-animated ${prop}`
        ).not.toMatch(/!important/i);
        expect(m![1], `${label} ::before ${prop} must reference --ap-glide-*`).toContain('--ap-glide-');
      }
      // Static non-animated scaffolding must exist
      expect(body).toMatch(/content\s*:/i);
      expect(body).toMatch(/position\s*:\s*absolute/i);
      expect(body).toMatch(/pointer-events\s*:\s*none/i);
    }
  });

  it('enforces MotionTier precedence (off > reduced > OS prefers-reduced-motion > precision) and idempotent observeReducedMotion cleanup', () => {
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();
    const mql = {
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn((type: string, fn: (ev: MediaQueryListEvent) => void) => {
        if (type === 'change') listeners.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: (ev: MediaQueryListEvent) => void) => {
        if (type === 'change') listeners.delete(fn);
      }),
    };
    const fakeWin = { matchMedia: vi.fn(() => mql) } as unknown as Window;

    // OS reduced = false
    expect(prefersSystemReducedMotion(fakeWin)).toBe(false);
    expect(resolveEffectiveMotionTier('off', fakeWin)).toBe('off');
    expect(resolveEffectiveMotionTier('reduced', fakeWin)).toBe('reduced');
    expect(resolveEffectiveMotionTier('precision', fakeWin)).toBe('precision');
    expect(resolveEffectiveMotionTier(null, fakeWin)).toBe('precision');
    expect(resolveEffectiveMotionTier(undefined, fakeWin)).toBe('precision');

    // OS reduced = true -> precision downgrades to reduced; off stays off!
    mql.matches = true;
    expect(prefersSystemReducedMotion(fakeWin)).toBe(true);
    expect(resolveEffectiveMotionTier('off', fakeWin)).toBe('off');
    expect(resolveEffectiveMotionTier('reduced', fakeWin)).toBe('reduced');
    expect(resolveEffectiveMotionTier('precision', fakeWin)).toBe('reduced');
    expect(resolveEffectiveMotionTier(undefined, fakeWin)).toBe('reduced');

    // Broken / throwing matchMedia must never throw
    const throwingWin = {
      matchMedia: () => {
        throw new Error('CSP restricted');
      },
    } as unknown as Window;
    expect(prefersSystemReducedMotion(throwingWin)).toBe(false);
    expect(resolveEffectiveMotionTier('precision', throwingWin)).toBe('precision');

    // observeReducedMotion lifecycle + idempotent cleanup
    const observed: boolean[] = [];
    const stop = observeReducedMotion((reduced) => observed.push(reduced), fakeWin);
    expect(listeners.size).toBe(1);
    for (const fn of listeners) fn({ matches: false } as MediaQueryListEvent);
    for (const fn of listeners) fn({ matches: true } as MediaQueryListEvent);
    expect(observed).toEqual([false, true]);

    stop();
    stop(); // idempotent
    expect(listeners.size).toBe(0);
    for (const fn of listeners) fn({ matches: false } as MediaQueryListEvent);
    expect(observed).toEqual([false, true]);

    // Graceful no-op when matchMedia object lacks addEventListener (never throws, idempotent cleanup)
    const minimalMql = { matches: false };
    const minimalWin = { matchMedia: vi.fn(() => minimalMql) } as unknown as Window;
    const stopMinimal = observeReducedMotion(() => {}, minimalWin);
    expect(() => {
      stopMinimal();
      stopMinimal();
    }).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 3. 0-FPS Auto-Sleeping Spring Driver (driver.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: 0-FPS Auto-Sleeping Spring Driver (driver.ts)', () => {
  it('converges with 0% overshoot under rapid retargeting, clamps dt=5000ms spikes to <=32ms, and sleeps at 0 FPS', () => {
    const fakeWin = new FakeClockWindow();
    const win = fakeWin.asWindow();
    const history: Array<{ v: number; vel: number; settled: boolean }> = [];

    const spring = new SpringValue({
      initial: 0,
      perceptualMs: 240,
      window: win,
      onUpdate: (v, vel, settled) => history.push({ v, vel, settled }),
    });

    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    // Start moving 0 -> 100
    spring.setTarget(100);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 1, rafRunning: true });
    expect(fakeWin.pendingRafCount).toBe(1);

    // dt = 5000ms spike MUST be clamped to <= 32ms (cannot jump directly to 100)
    const beforeSpike = spring.get();
    expect(beforeSpike).toBe(0);
    fakeWin.advanceFrame(5000);
    expect(spring.get()).toBeGreaterThan(0);
    expect(spring.get()).toBeLessThan(50);
    expect(spring.isSettled()).toBe(false);

    // Direct step(5.0) spike clamping verification on a fresh spring
    const stepSpring = new SpringValue({ initial: 0, perceptualMs: 240, window: win });
    stepSpring.setTarget(100);
    stepSpring.step(5.0);
    expect(stepSpring.get()).toBeLessThan(50);
    expect(stepSpring.get()).toBeGreaterThan(0);
    stepSpring.dispose();

    // Rapid inward retargeting with huge velocity must NEVER overshoot the new target!
    spring.setTarget(60, { initialVelocity: 25000 });
    let prev = spring.get();
    for (let f = 0; f < 120 && !spring.isSettled(); f += 1) {
      fakeWin.advanceFrame(16);
      const cur = spring.get();
      expect(cur, `SpringValue overshot target=60 on frame ${f}: ${cur}`).toBeLessThanOrEqual(60 + 1e-6);
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-6);
      prev = cur;
    }

    expect(spring.isSettled()).toBe(true);
    expect(spring.get()).toBe(60);
    expect(spring.getVelocity()).toBe(0);
    // Hard 0 FPS sleep after convergence
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });
    expect(fakeWin.pendingRafCount).toBe(0);

    // Malformed / NaN inputs never corrupt state
    spring.setTarget(NaN);
    spring.snap(Infinity);
    spring.step(NaN);
    spring.step(-1);
    expect(spring.get()).toBe(60);

    spring.dispose();
    spring.dispose(); // idempotent
  });

  it('honors setGlobalSpringClockSuspended, document.hidden visibility pause, reduced/off immediate snap, and SpringGroup teardown', () => {
    const fakeWin = new FakeClockWindow();
    const win = fakeWin.asWindow();

    const s1 = new SpringValue({ initial: 0, perceptualMs: 210, window: win });
    const s2 = new SpringValue({ initial: 0, perceptualMs: 210, window: win });
    s1.setTarget(200);
    s2.setTarget(-200);

    // Multiple springs share ONE rAF loop
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 2, rafRunning: true });
    expect(fakeWin.pendingRafCount).toBe(1);

    fakeWin.advanceFrame(16);
    const mid1 = s1.get();
    expect(mid1).toBeGreaterThan(0);

    // Global suspension immediately cancels rAF (0 FPS)
    setGlobalSpringClockSuspended(true, win);
    expect(getSpringClockStats(win).rafRunning).toBe(false);
    expect(fakeWin.pendingRafCount).toBe(0);

    // Time passing while suspended does NOT advance springs
    fakeWin.advanceFrame(2000);
    expect(s1.get()).toBe(mid1);

    // Resume restarts rAF cleanly without a huge dt jump
    setGlobalSpringClockSuspended(false, win);
    expect(getSpringClockStats(win).rafRunning).toBe(true);
    fakeWin.advanceFrame(16);
    expect(s1.get()).toBeGreaterThan(mid1);
    expect(s1.get()).toBeLessThan(180);

    // document.hidden pauses rAF to 0 FPS and resumes on visible
    fakeWin.setHidden(true);
    expect(getSpringClockStats(win).rafRunning).toBe(false);
    expect(fakeWin.pendingRafCount).toBe(0);
    const pausedVal = s1.get();
    fakeWin.advanceFrame(1000);
    expect(s1.get()).toBe(pausedVal);

    fakeWin.setHidden(false);
    expect(getSpringClockStats(win).rafRunning).toBe(true);

    // Switching to 'reduced' or 'off' mid-flight snaps immediately and removes from clock
    s1.setMotionTier('reduced');
    expect(s1.get()).toBe(200);
    expect(s1.isSettled()).toBe(true);
    s2.setMotionTier('off');
    expect(s2.get()).toBe(-200);
    expect(s2.isSettled()).toBe(true);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    // New targets while in reduced/off snap immediately with zero rAF
    s1.setTarget(50);
    expect(s1.get()).toBe(50);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    s1.dispose();
    s2.dispose();

    // SpringGroup multi-channel zero-overshoot + dispose
    const groupUpdates: Array<{ vals: { x: number; y: number }; settled: boolean }> = [];
    const group = new SpringGroup(
      { x: 0, y: 100 },
      {
        perceptualMs: 170,
        window: win,
        onUpdate: (vals, allSettled) => groupUpdates.push({ vals: { ...vals }, settled: allSettled }),
      }
    );
    group.setTargets({ x: 100, y: 0 });
    expect(getSpringClockStats(win).activeSprings).toBe(2);
    expect(getSpringClockStats(win).rafRunning).toBe(true);

    for (let f = 0; f < 100 && !group.isSettled(); f += 1) {
      fakeWin.advanceFrame(16);
      const v = group.getValues();
      expect(v.x).toBeGreaterThanOrEqual(0);
      expect(v.x).toBeLessThanOrEqual(100 + 1e-6);
      expect(v.y).toBeGreaterThanOrEqual(-1e-6);
      expect(v.y).toBeLessThanOrEqual(100);
    }
    expect(group.isSettled()).toBe(true);
    expect(group.getValues()).toEqual({ x: 100, y: 0 });
    expect(groupUpdates[groupUpdates.length - 1]?.settled).toBe(true);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    // Dispose mid-flight releases all channels immediately
    group.setTargets({ x: 500, y: 500 });
    expect(getSpringClockStats(win).activeSprings).toBe(2);
    group.dispose();
    group.dispose();
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });
  });

  it('handles subscriber re-entrancy (retarget/dispose inside onUpdate) and clamps underdamped configure() to zero overshoot', () => {
    const fakeWin = new FakeClockWindow();
    const win = fakeWin.asWindow();

    // Underdamped configure() MUST still clamp zeta >= 1.0 (0% overshoot)
    const s = new SpringValue({ initial: 0, perceptualMs: 160, window: win });
    s.configure({ perceptualMs: 160, dampingRatio: 0.15 });
    s.setTarget(100);
    for (let f = 0; f < 100 && !s.isSettled(); f += 1) {
      fakeWin.advanceFrame(16);
      expect(s.get()).toBeLessThanOrEqual(100 + 1e-6);
    }
    expect(s.get()).toBe(100);

    // Re-entrant dispose inside subscriber must not throw or leave dangling rAF
    let disposeTrigger = false;
    const unsub = s.subscribe((v) => {
      if (!disposeTrigger && v > 10) {
        disposeTrigger = true;
        unsub();
        unsub(); // idempotent inside callback
        s.dispose();
      }
    });
    s.setTarget(200);
    fakeWin.advanceFrame(16);
    fakeWin.advanceFrame(16);
    expect(disposeTrigger).toBe(true);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });
  });
});

// ---------------------------------------------------------------------------
// 4. Soft-Glass-Safe Presence Controller (presence.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: Soft-Glass-Safe Presence Controller (presence.ts)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('drives unmounted -> starting -> entering -> steady -> exiting -> unmounted, filters transitionend, and supports interruptible mid-flight reopen without unmounting', () => {
    const phases: Array<{ phase: PresencePhase; mounted: boolean }> = [];
    const geomSyncs = vi.fn();
    const ctrl = createPresenceController({
      initialOpen: false,
      timing: 'panel',
      motionTier: 'precision',
      onPhaseChange: (phase, mounted) => phases.push({ phase, mounted }),
      onGeometrySync: geomSyncs,
    });

    const el = document.createElement('aside');
    const child = document.createElement('div');
    el.appendChild(child);
    document.body.appendChild(el);

    expect(ctrl.getPhase()).toBe('unmounted');
    expect(ctrl.isMounted()).toBe(false);

    // 1. Open -> starting
    ctrl.setOpen(true);
    expect(ctrl.getPhase()).toBe('starting');
    expect(ctrl.isMounted()).toBe(true);
    ctrl.bindElement(el);
    expect(el.getAttribute('data-apogee-presence')).toBe('starting');

    // 2. rAF promotion -> entering
    vi.advanceTimersByTime(32);
    expect(ctrl.getPhase()).toBe('entering');
    expect(el.getAttribute('data-apogee-presence')).toBe('entering');
    expect(geomSyncs).toHaveBeenCalled();

    // Unrelated propertyName or child transitionend MUST be ignored
    const bgEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
    Object.defineProperty(bgEv, 'propertyName', { value: 'background-color' });
    el.dispatchEvent(bgEv);
    expect(ctrl.getPhase()).toBe('entering');

    const childTransformEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
    Object.defineProperty(childTransformEv, 'propertyName', { value: 'transform' });
    child.dispatchEvent(childTransformEv);
    expect(ctrl.getPhase()).toBe('entering');

    // Host transform transitionend settles entering -> steady
    const hostTransformEv = new Event('transitionend', { bubbles: true }) as TransitionEvent;
    Object.defineProperty(hostTransformEv, 'propertyName', { value: 'transform' });
    el.dispatchEvent(hostTransformEv);
    expect(ctrl.getPhase()).toBe('steady');
    expect(el.getAttribute('data-apogee-presence')).toBe('steady');

    // 3. Close -> exiting (stays mounted!)
    ctrl.setOpen(false);
    expect(ctrl.getPhase()).toBe('exiting');
    expect(ctrl.isMounted()).toBe(true);
    expect(el.getAttribute('data-apogee-presence')).toBe('exiting');

    // 4. INTERRUPTIBLE MID-FLIGHT REOPEN while exiting: MUST reverse to entering WITHOUT unmounting!
    vi.advanceTimersByTime(60);
    const phaseCountBeforeReopen = phases.length;
    ctrl.setOpen(true);
    expect(ctrl.getPhase()).toBe('entering');
    expect(ctrl.isMounted()).toBe(true);
    expect(el.getAttribute('data-apogee-presence')).toBe('entering');

    // Advance past old exit duration -> MUST NOT unmount!
    vi.advanceTimersByTime(220);
    expect(ctrl.isMounted()).toBe(true);
    // Wait through fallback timeout of entering (~320ms + buffer) -> settles to steady cleanly
    vi.advanceTimersByTime(250);
    expect(ctrl.getPhase()).toBe('steady');
    expect(ctrl.isMounted()).toBe(true);
    const phasesAfterReopen = phases.slice(phaseCountBeforeReopen);
    expect(phasesAfterReopen.every((p) => p.mounted === true)).toBe(true);

    // 5. Full close via fallback timeout (no transitionend fired)
    ctrl.setOpen(false);
    expect(ctrl.getPhase()).toBe('exiting');
    expect(ctrl.isMounted()).toBe(true);
    // Unrelated transitionend during exit ignored
    el.dispatchEvent(bgEv);
    expect(ctrl.getPhase()).toBe('exiting');
    // Fallback timeout unmounts cleanly (panel exit = 165ms + buffer)
    vi.advanceTimersByTime(300);
    expect(ctrl.getPhase()).toBe('unmounted');
    expect(ctrl.isMounted()).toBe(false);

    // 6. Dispose leaves zero attribute residue
    ctrl.setOpen(true);
    ctrl.bindElement(el);
    expect(el.hasAttribute('data-apogee-presence')).toBe(true);
    ctrl.dispose();
    ctrl.dispose();
    expect(el.hasAttribute('data-apogee-presence')).toBe(false);
  });

  it('honors reduced (120ms crossfade) and off (0ms instant) motion tiers cleanly', () => {
    // Reduced tier: 120ms crossfade window
    const reducedCtrl = createPresenceController({
      initialOpen: false,
      timing: 'panel',
      motionTier: 'reduced',
    });
    const el = document.createElement('div');
    document.body.appendChild(el);

    reducedCtrl.setOpen(true);
    reducedCtrl.bindElement(el);
    vi.advanceTimersByTime(32);
    expect(reducedCtrl.getPhase()).toBe('entering');
    // Reduced fallback (~120ms + small buffer) settles much faster than precision panel (320ms)
    vi.advanceTimersByTime(190);
    expect(reducedCtrl.getPhase()).toBe('steady');

    reducedCtrl.setOpen(false);
    expect(reducedCtrl.getPhase()).toBe('exiting');
    vi.advanceTimersByTime(190);
    expect(reducedCtrl.getPhase()).toBe('unmounted');
    expect(reducedCtrl.isMounted()).toBe(false);
    reducedCtrl.dispose();

    // Off tier: 0ms instant transitions
    const offCtrl = createPresenceController({
      initialOpen: false,
      timing: 'panel',
      motionTier: 'off',
    });
    offCtrl.bindElement(el);
    offCtrl.setOpen(true);
    expect(offCtrl.getPhase()).toBe('steady');
    expect(offCtrl.isMounted()).toBe(true);
    expect(el.getAttribute('data-apogee-presence')).toBe('steady');

    offCtrl.setOpen(false);
    expect(offCtrl.getPhase()).toBe('unmounted');
    expect(offCtrl.isMounted()).toBe(false);
    offCtrl.dispose();
  });

  it('cancels stale starting rAF if closed during starting, handles rapid sync toggle spam, element re-bind, and mid-flight setMotionTier(off)', () => {
    const ctrl = createPresenceController({
      initialOpen: false,
      timing: 'overlay',
      motionTier: 'precision',
    });
    const el1 = document.createElement('div');
    const el2 = document.createElement('div');
    document.body.append(el1, el2);

    // 1. Open -> starting, then IMMEDIATELY close before rAF fires!
    ctrl.setOpen(true);
    ctrl.bindElement(el1);
    expect(ctrl.getPhase()).toBe('starting');
    ctrl.setOpen(false);
    // Advance rAF + overlay exit fallback (115ms + buffer): stale starting rAF MUST NOT resurrect entering!
    vi.advanceTimersByTime(32);
    expect(ctrl.getPhase()).not.toBe('entering');
    vi.advanceTimersByTime(220);
    expect(ctrl.getPhase()).toBe('unmounted');
    expect(ctrl.isMounted()).toBe(false);

    // 2. Rapid synchronous toggle spam ending open
    ctrl.setOpen(true);
    ctrl.setOpen(false);
    ctrl.setOpen(true);
    ctrl.setOpen(false);
    ctrl.setOpen(true);
    ctrl.bindElement(el1);
    expect(ctrl.isMounted()).toBe(true);
    expect(ctrl.isOpen()).toBe(true);

    // 3. Re-binding to el2 strips data-apogee-presence from el1 and stamps el2
    ctrl.bindElement(el2);
    expect(el1.hasAttribute('data-apogee-presence')).toBe(false);
    expect(el2.hasAttribute('data-apogee-presence')).toBe(true);

    // 4. Mid-flight setMotionTier('off') during starting settles immediately to steady
    ctrl.setMotionTier('off');
    expect(ctrl.getPhase()).toBe('steady');
    expect(el2.getAttribute('data-apogee-presence')).toBe('steady');

    // 5. Switch back to precision, begin exiting, then flip to 'off' -> unmounts immediately
    ctrl.setMotionTier('precision');
    ctrl.setOpen(false);
    expect(ctrl.getPhase()).toBe('exiting');
    expect(ctrl.isMounted()).toBe(true);
    ctrl.setMotionTier('off');
    expect(ctrl.getPhase()).toBe('unmounted');
    expect(ctrl.isMounted()).toBe(false);
    ctrl.dispose();

    // 6. initialOpen: true starts directly in steady
    const preOpen = createPresenceController({ initialOpen: true, timing: 'panel', motionTier: 'precision' });
    expect(preOpen.getPhase()).toBe('steady');
    expect(preOpen.isMounted()).toBe(true);
    preOpen.bindElement(el1);
    expect(el1.getAttribute('data-apogee-presence')).toBe('steady');
    preOpen.dispose();
    expect(el1.hasAttribute('data-apogee-presence')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. Gliding Indicator & FLIP (layout-morph.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: Gliding Indicator & Compositor FLIP (layout-morph.ts)', () => {
  const OrigResizeObserver = globalThis.ResizeObserver;
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  beforeEach(() => {
    unhandledRejections.length = 0;
    process.on('unhandledRejection', onUnhandledRejection);
    ControlledResizeObserver.instances = [];
    globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    globalThis.ResizeObserver = OrigResizeObserver;
    document.body.replaceChildren();
  });

  it('uses layout offsets (immune to ancestor scale), retargets mid-flight with zero overshoot & zero unhandled AbortError, and snaps on ResizeObserver / reduced / off', async () => {
    const container = document.createElement('div');
    const indicator = document.createElement('span');
    const btn0 = document.createElement('button');
    const btn1 = document.createElement('button');
    const btn2 = document.createElement('button');
    container.append(indicator, btn0, btn1, btn2);
    document.body.appendChild(container);

    // True layout offsets (with offsetParent === container as in a positioned container)
    // vs distorted ancestor-scaled getBoundingClientRect()
    setBoxMetrics(container, { offsetWidth: 300, offsetHeight: 32 });
    setBoxMetrics(btn0, { offsetLeft: 0, offsetTop: 0, offsetWidth: 100, offsetHeight: 32, offsetParent: container });
    setBoxMetrics(btn1, { offsetLeft: 100, offsetTop: 0, offsetWidth: 100, offsetHeight: 32, offsetParent: container });
    setBoxMetrics(btn2, { offsetLeft: 200, offsetTop: 0, offsetWidth: 100, offsetHeight: 32, offsetParent: container });
    // Distorted 0.5x scaled rects MUST NOT corrupt measurement when offsetParent === container
    setRect(container, { left: 10, top: 10, width: 150, height: 16 });
    setRect(btn0, { left: 10, top: 10, width: 50, height: 16 });
    setRect(btn1, { left: 60, top: 10, width: 50, height: 16 });
    setRect(btn2, { left: 110, top: 10, width: 50, height: 16 });

    const anims = createRejectingWaapiMock(indicator);
    let nowVal = 1000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    try {
      const handle = createGlidingIndicator({
        container,
        indicator,
        axis: 'horizontal',
        preset: 'snappy',
        motionTier: 'precision',
        insetPx: 2,
      });

      // Instant initial placement uses layout offsets (0 + 2 = 2, 100 - 4 = 96), zero animate()
      handle.moveTo(btn0, true);
      expect(anims.length).toBe(0);
      expect(indicator.style.opacity).toBe('1');
      expect(indicator.style.width).toBe('96px');
      expect(indicator.style.transform).toContain('2px');

      // Glide btn0 -> btn2
      handle.moveTo(btn2, false);
      expect(anims.length).toBe(1);
      const firstOpts = anims[0].options as KeyframeAnimationOptions;
      expect(typeof firstOpts.easing).toBe('string');
      expect((firstOpts.easing as string).startsWith('linear(')).toBe(true);

      // Mid-flight rapid retargeting at +50ms: btn2 -> btn1
      nowVal += 50;
      handle.moveTo(btn1, false);
      expect(anims.length).toBe(2);
      expect(anims[0].cancelled).toBe(true);

      // Verify second animation easing is a valid zero-overshoot linear() curve
      const secondOpts = anims[1].options as KeyframeAnimationOptions;
      const stops = parseCssLinearStops(secondOpts.easing as string);
      for (const s of stops) {
        expect(s.y).toBeLessThanOrEqual(1 + 1e-6);
      }

      // Rapidly bounce again to verify zero unhandled AbortError
      nowVal += 25;
      handle.moveTo(btn0, false);
      expect(anims.length).toBe(3);
      expect(anims[1].cancelled).toBe(true);
      anims[2].finish();

      // ResizeObserver snap refresh: button grows without triggering glide animation
      setBoxMetrics(btn0, { offsetLeft: 0, offsetTop: 0, offsetWidth: 120, offsetHeight: 32, offsetParent: container });
      const countBeforeResize = anims.length;
      ControlledResizeObserver.triggerAll(container, 360, 32);
      expect(anims.length).toBe(countBeforeResize);
      expect(indicator.style.width).toBe('116px');

      // Reduced & Off tiers snap immediately without WAAPI
      handle.setMotionTier('reduced');
      handle.moveTo(btn2, false);
      expect(anims.length).toBe(countBeforeResize);
      expect(indicator.style.transform).toContain('202px');

      handle.setMotionTier('off');
      handle.moveTo(btn1, false);
      expect(anims.length).toBe(countBeforeResize);
      expect(indicator.style.transform).toContain('102px');

      // Null target hides indicator
      handle.moveTo(null);
      expect(indicator.style.opacity).toBe('0');

      // Dispose disconnects ResizeObserver and is idempotent
      handle.dispose();
      handle.dispose();
      for (const ro of ControlledResizeObserver.instances) {
        expect(ro.observed.size).toBe(0);
      }
    } finally {
      perfSpy.mockRestore();
    }

    await Promise.resolve();
    await Promise.resolve();
    expect(unhandledRejections).toEqual([]);
  });

  it('runs compositor-only translate3d FLIP via captureFlipSnapshot / animateFlip / animateListReorder and skips reduced/off', async () => {
    const a = document.createElement('div');
    const b = document.createElement('div');
    const c = document.createElement('div');
    document.body.append(a, b, c);

    setRect(a, { left: 0, top: 0, width: 200, height: 40 });
    setRect(b, { left: 0, top: 40, width: 200, height: 40 });
    setRect(c, { left: 0, top: 80, width: 200, height: 40 });

    const animsA = createRejectingWaapiMock(a);
    const animsB = createRejectingWaapiMock(b);
    const animsC = createRejectingWaapiMock(c);

    // Precision reorder: swap a & b, leave c within sub-pixel threshold (0.3px < minDeltaPx=1)
    const active = animateListReorder(
      [a, b, c],
      () => {
        setRect(a, { left: 0, top: 40, width: 200, height: 40 });
        setRect(b, { left: 0, top: 0, width: 200, height: 40 });
        setRect(c, { left: 0, top: 80.3, width: 200, height: 40 });
      },
      { preset: 'morph', motionTier: 'precision' }
    );

    expect(active.length).toBe(2);
    expect(animsA.length).toBe(1);
    expect(animsB.length).toBe(1);
    expect(animsC.length).toBe(0);

    const kfA = animsA[0].keyframes as Keyframe[];
    expect(String(kfA[0].transform)).toContain('translate3d(0px, -40px, 0)');
    expect(String(kfA[1].transform)).toContain('translate3d(0, 0, 0)');
    expect((animsA[0].options as KeyframeAnimationOptions).easing).toBe(SPRING_PRESETS.morph.easing);

    // Cancel FLIP animations -> zero unhandled AbortError
    for (const anim of active) anim.cancel();
    await Promise.resolve();
    await Promise.resolve();
    expect(unhandledRejections).toEqual([]);

    // Reduced and Off tiers produce zero FLIP animations
    const snap = captureFlipSnapshot([a, b]);
    setRect(a, { left: 0, top: 120, width: 200, height: 40 });
    expect(animateFlip(snap, { motionTier: 'reduced' })).toEqual([]);
    expect(animateFlip(snap, { motionTier: 'off' })).toEqual([]);

    // Vertical gliding indicator + inset clamping + detached target safety
    const vCont = document.createElement('div');
    const vInd = document.createElement('span');
    const vRow0 = document.createElement('button');
    const vRow1 = document.createElement('button');
    vCont.append(vInd, vRow0, vRow1);
    document.body.appendChild(vCont);
    setBoxMetrics(vCont, { offsetWidth: 200, offsetHeight: 80 });
    setBoxMetrics(vRow0, { offsetLeft: 0, offsetTop: 0, offsetWidth: 200, offsetHeight: 10, offsetParent: vCont });
    setBoxMetrics(vRow1, { offsetLeft: 0, offsetTop: 40, offsetWidth: 200, offsetHeight: 36, offsetParent: vCont });
    const vAnims = createRejectingWaapiMock(vInd);
    const vHandle = createGlidingIndicator({
      container: vCont,
      indicator: vInd,
      axis: 'vertical',
      insetPx: 8, // 2*8 = 16 > vRow0 height 10 -> height must clamp to 0px, never negative!
    });
    vHandle.moveTo(vRow0, true);
    expect(vInd.style.height).toBe('0px');
    vHandle.moveTo(vRow1, false);
    expect(vAnims.length).toBe(1);
    expect(vInd.style.transform).toContain('translate3d(0, 48px, 0)');
    expect(vInd.style.height).toBe('20px');
    const detached = document.createElement('button');
    expect(() => vHandle.moveTo(detached)).not.toThrow();
    vHandle.dispose();
  });

  it('drives 2D pseudo-element (::before & ::after) gliding with zero injected child nodes, bordered clientLeft/clientTop fallback, velocity-preserving WAAPI reversal (0% overshoot), reduced/off tiers, deferred 0x0 ResizeObserver commit, and zero-residue dispose', async () => {
    const container = document.createElement('div');
    const btn0 = document.createElement('button');
    const btn1 = document.createElement('button');
    const btn2 = document.createElement('button');
    btn0.style.borderRadius = '6px';
    btn1.style.borderRadius = '10px';
    btn2.style.borderRadius = '6px';
    container.append(btn0, btn1, btn2);
    document.body.appendChild(container);

    const initialChildCount = container.children.length;
    expect(initialChildCount).toBe(3);

    // Bordered container (border: 1px solid -> clientLeft=1, clientTop=1; p-0.5 -> 2px padding)
    // Simulate offsetParent !== container (e.g. ancestor layout) so getBoundingClientRect fallback runs!
    Object.defineProperty(container, 'clientLeft', { configurable: true, get: () => 1 });
    Object.defineProperty(container, 'clientTop', { configurable: true, get: () => 1 });
    setRect(container, { left: 200, top: 100, width: 122, height: 32 });
    setBoxMetrics(container, { offsetWidth: 122, offsetHeight: 32 });

    // btn0 (44x26 at content x=2, y=2 => viewport left=203, top=103), btn1 (72x26 at content x=46, y=2),
    // btn2 on a shifted Y row (58x28 at content x=14, y=34) to prove true 2D commitment
    setBoxMetrics(btn0, { offsetLeft: 999, offsetTop: 999, offsetWidth: 44, offsetHeight: 26, offsetParent: document.body });
    setBoxMetrics(btn1, { offsetLeft: 999, offsetTop: 999, offsetWidth: 72, offsetHeight: 26, offsetParent: document.body });
    setBoxMetrics(btn2, { offsetLeft: 999, offsetTop: 999, offsetWidth: 58, offsetHeight: 28, offsetParent: document.body });
    setRect(btn0, { left: 203, top: 103, width: 44, height: 26 });
    setRect(btn1, { left: 247, top: 103, width: 72, height: 26 });
    setRect(btn2, { left: 215, top: 135, width: 58, height: 28 });

    const anims = createRejectingWaapiMock(container);
    const commits: GlidingIndicatorBox[] = [];
    let nowVal = 2000;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowVal);

    try {
      const pseudoTarget: GlidingIndicatorPseudoElement = '::before';
      const opts: GlidingIndicatorOptions = {
        container,
        pseudoElement: pseudoTarget,
        axis: 'horizontal',
        preset: 'snappy',
        motionTier: 'precision',
        matchTargetRadius: true,
        onBoxCommit: (box) => commits.push(box),
      };
      const handle = createGlidingIndicator(opts);

      // 1. Zero injected child elements inside container
      expect(container.children.length).toBe(initialChildCount);
      expect(container.querySelector('[data-apogee-owned="1"]')).toBeNull();

      // 2. Initial instant snap: subtracts clientLeft(1) & clientTop(1) -> exact (2, 2, 44, 26, '6px')
      handle.moveTo(btn0, true);
      expect(anims.length).toBe(0);
      expect(container.children.length).toBe(initialChildCount);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
      expect(container.style.getPropertyValue('--ap-glide-h')).toBe('26px');
      expect(container.style.getPropertyValue('--ap-glide-r')).toBe('6px');
      expect(container.style.getPropertyValue('--ap-glide-op')).toBe('1');
      expect(commits).toEqual([{ x: 2, y: 2, width: 44, height: 26, radius: '6px' }]);

      // 3. Border compensation verification with thicker asymmetric border (clientLeft=3, clientTop=5)
      Object.defineProperty(container, 'clientLeft', { configurable: true, get: () => 3 });
      Object.defineProperty(container, 'clientTop', { configurable: true, get: () => 5 });
      handle.refresh();
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('0px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('-2px');
      // Restore 1px border
      Object.defineProperty(container, 'clientLeft', { configurable: true, get: () => 1 });
      Object.defineProperty(container, 'clientTop', { configurable: true, get: () => 1 });
      handle.refresh();
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2px');

      // 4. Precision WAAPI glide btn0 -> btn1 targeting { pseudoElement: '::before' } with snappy curve
      handle.moveTo(btn1, false);
      expect(anims.length).toBe(1);
      const a0Opts = anims[0].options as KeyframeAnimationOptions;
      expect(a0Opts.pseudoElement).toBe('::before');
      expect(a0Opts.duration).toBe(SPRING_PRESETS.snappy.durationMs);
      expect(a0Opts.easing).toBe(SPRING_PRESETS.snappy.easing);
      const a0Kf = anims[0].keyframes as Keyframe[];
      expect(a0Kf[0]).toMatchObject({
        transform: 'translate3d(2px, 2px, 0)',
        width: '44px',
        height: '26px',
        borderRadius: '6px',
      });
      expect(a0Kf[1]).toMatchObject({
        transform: 'translate3d(46px, 2px, 0)',
        width: '72px',
        height: '26px',
        borderRadius: '10px',
      });
      // Resting CSS vars are committed underneath WAAPI immediately for zero visual jump on finish
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('72px');
      expect(container.style.getPropertyValue('--ap-glide-r')).toBe('10px');

      // 5. Velocity-preserving mid-flight reversal at +50ms (btn1 -> btn0): 0% overshoot, cancels anim 0
      nowVal += 50;
      handle.moveTo(btn0, false);
      expect(anims.length).toBe(2);
      expect(anims[0].cancelled).toBe(true);
      const a1Opts = anims[1].options as KeyframeAnimationOptions;
      expect(a1Opts.pseudoElement).toBe('::before');
      expect(typeof a1Opts.easing).toBe('string');
      expect(a1Opts.easing).not.toBe(SPRING_PRESETS.snappy.easing); // dynamic velocity-compiled curve
      const revStops = parseCssLinearStops(a1Opts.easing as string);
      expect(revStops[0]).toEqual({ t: 0, y: 0 });
      expect(revStops[revStops.length - 1]).toEqual({ t: 1, y: 1 });
      for (const s of revStops) {
        expect(s.y).toBeLessThanOrEqual(1 + 1e-6);
        expect(s.y).toBeGreaterThanOrEqual(-0.032); // maxReversalDip = 0.03 + rounding tolerance
      }
      // Starting keyframe originates mid-flight strictly between 2px and 46px (zero jump!)
      const a1Kf = anims[1].keyframes as Keyframe[];
      const midXMatch = /translate3d\(([-0-9.]+)px,\s*([-0-9.]+)px,\s*0\)/.exec(String(a1Kf[0].transform));
      expect(midXMatch).not.toBeNull();
      const midX = Number(midXMatch![1]);
      expect(midX).toBeGreaterThan(2);
      expect(midX).toBeLessThan(46);
      expect(a1Kf[1].transform).toBe('translate3d(2px, 2px, 0)');
      expect(a1Kf[1].width).toBe('44px');
      // Resting vars already at btn0
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
      anims[1].finish();

      // 6. 2D Y-axis movement (btn0 -> btn2) updates both x, y, w, h
      handle.moveTo(btn2, false);
      expect(anims.length).toBe(3);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('14px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('34px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('58px');
      expect(container.style.getPropertyValue('--ap-glide-h')).toBe('28px');
      anims[2].finish();

      // 7. Reduced motion tier: immediate 0-travel spatial snap + 120ms opacity-only crossfade on ::before
      handle.setMotionTier('reduced');
      handle.moveTo(btn1, false);
      expect(anims.length).toBe(4);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
      expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('72px');
      expect(container.style.getPropertyValue('--ap-glide-h')).toBe('26px');
      const redOpts = anims[3].options as KeyframeAnimationOptions;
      expect(redOpts.pseudoElement).toBe('::before');
      expect(redOpts.duration).toBe(REDUCED_FADE_MS);
      const redKf = anims[3].keyframes as Keyframe[];
      expect(redKf).toHaveLength(2);
      for (const frame of redKf) {
        expect(frame).toHaveProperty('opacity');
        expect(frame).not.toHaveProperty('transform');
        expect(frame).not.toHaveProperty('width');
        expect(frame).not.toHaveProperty('height');
      }
      anims[3].finish();

      // 8. Off motion tier: instant snap with ZERO WAAPI calls; switching to off mid-flight cancels running anim
      handle.setMotionTier('precision');
      handle.moveTo(btn0, false);
      expect(anims.length).toBe(5);
      handle.setMotionTier('off');
      expect(anims[4].cancelled).toBe(true);
      const countAtOff = anims.length;
      handle.moveTo(btn1, false);
      expect(anims.length).toBe(countAtOff);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('46px');
      expect(container.style.getPropertyValue('--ap-glide-w')).toBe('72px');

      // 9. Running animation cancelled + ResizeObserver disconnected + ALL --ap-glide-* stripped on dispose()
      handle.setMotionTier('precision');
      handle.moveTo(btn0, false);
      expect(anims.length).toBe(countAtOff + 1);
      const runningAnim = anims[anims.length - 1];
      expect(runningAnim.cancelled).toBe(false);

      handle.dispose();
      handle.dispose(); // idempotent
      expect(runningAnim.cancelled).toBe(true);
      for (const ro of ControlledResizeObserver.instances) {
        expect(ro.observed.has(container)).toBe(false);
      }
      for (const prop of [
        '--ap-glide-x',
        '--ap-glide-y',
        '--ap-glide-w',
        '--ap-glide-h',
        '--ap-glide-r',
        '--ap-glide-op',
      ]) {
        expect(container.style.getPropertyValue(prop), `dispose() leaked ${prop}`).toBe('');
      }
      // Post-dispose calls are strict no-ops
      const countAfterDispose = anims.length;
      handle.moveTo(btn1, false);
      handle.refresh();
      handle.setMotionTier('reduced');
      expect(anims.length).toBe(countAfterDispose);
      expect(container.style.getPropertyValue('--ap-glide-x')).toBe('');
      expect(container.children.length).toBe(initialChildCount);

      // 10. Verify '::after' pseudo-element target works identically
      const afterAnims = createRejectingWaapiMock(container);
      const afterHandle = createGlidingIndicator({
        container,
        pseudoElement: '::after',
        axis: 'horizontal',
        preset: 'snappy',
        motionTier: 'precision',
      });
      afterHandle.moveTo(btn0, true);
      afterHandle.moveTo(btn1, false);
      expect(afterAnims.length).toBe(1);
      expect((afterAnims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::after');
      afterHandle.dispose();
      expect(afterAnims[0].cancelled).toBe(true);
      expect(container.style.getPropertyValue('--ap-glide-op')).toBe('');
    } finally {
      perfSpy.mockRestore();
    }

    await Promise.resolve();
    await Promise.resolve();
    expect(unhandledRejections).toEqual([]);
  });

  it('defers 0x0 unmeasured pseudo-element target until ResizeObserver commits positive box and triggers onBoxCommit before enabling glides', async () => {
    const container = document.createElement('div');
    const btn0 = document.createElement('button');
    const btn1 = document.createElement('button');
    btn0.style.borderRadius = '8px';
    btn1.style.borderRadius = '8px';
    container.append(btn0, btn1);
    document.body.appendChild(container);

    // Initially hidden / 0x0 unmeasured
    setRect(container, { left: 0, top: 0, width: 0, height: 0 });
    setRect(btn0, { left: 0, top: 0, width: 0, height: 0 });
    setRect(btn1, { left: 0, top: 0, width: 0, height: 0 });
    setBoxMetrics(btn0, { offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0, offsetParent: container });
    setBoxMetrics(btn1, { offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0, offsetParent: container });

    const anims = createRejectingWaapiMock(container);
    const commits: GlidingIndicatorBox[] = [];
    const handle = createGlidingIndicator({
      container,
      pseudoElement: '::before',
      axis: 'horizontal',
      motionTier: 'precision',
      onBoxCommit: (box) => commits.push(box),
    });

    handle.moveTo(btn0, false);
    expect(commits).toHaveLength(0);
    expect(anims).toHaveLength(0);
    expect(container.style.getPropertyValue('--ap-glide-w')).toBe('');
    expect(container.style.getPropertyValue('--ap-glide-op')).toBe('');

    // Layout becomes visible; ResizeObserver triggers deferred instant commit (zero fly-in from 0,0)
    setRect(container, { left: 40, top: 20, width: 120, height: 30 });
    setBoxMetrics(btn0, { offsetLeft: 2, offsetTop: 2, offsetWidth: 44, offsetHeight: 26, offsetParent: container });
    setBoxMetrics(btn1, { offsetLeft: 46, offsetTop: 2, offsetWidth: 72, offsetHeight: 26, offsetParent: container });
    ControlledResizeObserver.triggerAll(container, 120, 30);

    expect(commits).toEqual([{ x: 2, y: 2, width: 44, height: 26, radius: '8px' }]);
    expect(anims).toHaveLength(0);
    expect(container.style.getPropertyValue('--ap-glide-x')).toBe('2px');
    expect(container.style.getPropertyValue('--ap-glide-y')).toBe('2px');
    expect(container.style.getPropertyValue('--ap-glide-w')).toBe('44px');
    expect(container.style.getPropertyValue('--ap-glide-h')).toBe('26px');
    expect(container.style.getPropertyValue('--ap-glide-op')).toBe('1');

    // Now that the indicator is seeded via deferred commit, moving to btn1 animates via WAAPI!
    handle.moveTo(btn1, false);
    expect(anims).toHaveLength(1);
    expect((anims[0].options as KeyframeAnimationOptions).pseudoElement).toBe('::before');
    expect(commits).toHaveLength(2);
    expect(commits[1]).toEqual({ x: 46, y: 2, width: 72, height: 26, radius: '8px' });

    handle.dispose();
    await Promise.resolve();
    await Promise.resolve();
    expect(unhandledRejections).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 6. Magnetic Detent & Data Motion (detent.ts, data-motion.ts)
// ---------------------------------------------------------------------------

describe('Adversarial: Magnetic Detent & Data Motion (detent.ts, data-motion.ts)', () => {
  it('proves evaluateMagneticDetent monotonicity, C0 boundary continuity, stop symmetry, and malformed-input safety', () => {
    const stops = [0, 0.25, 0.5, 0.75, 1.0];

    for (const strength of [0, 0.35, 0.78, 0.95, 1.0]) {
      for (const magnetRadius of [0.04, 0.08, 0.11]) {
        const opts = { magnetRadius, strength, snapThresholdRatio: 0.55 };

        // 1. Strict monotonicity across dense sweep [0, 1]
        let prevPos = -Infinity;
        for (let i = 0; i <= 1000; i += 1) {
          const raw = i / 1000;
          const res = evaluateMagneticDetent(raw, stops, opts);
          expect(Number.isFinite(res.position)).toBe(true);
          expect(res.pullFactor).toBeGreaterThanOrEqual(0);
          expect(res.pullFactor).toBeLessThanOrEqual(1);
          expect(
            res.position,
            `Position reversal at raw=${raw} (strength=${strength}, r=${magnetRadius}): ${res.position} < ${prevPos}`
          ).toBeGreaterThanOrEqual(prevPos - 1e-9);
          prevPos = res.position;
        }

        // 2. C0 continuity across the magnetRadius boundary (zero edge jump!)
        const stop = 0.5;
        const eps = 1e-5;
        const insideRight = evaluateMagneticDetent(stop + magnetRadius - eps, stops, opts);
        const outsideRight = evaluateMagneticDetent(stop + magnetRadius + eps, stops, opts);
        expect(Math.abs(insideRight.position - outsideRight.position)).toBeLessThan(1e-3);
        expect(outsideRight.pullFactor).toBe(0);
        expect(insideRight.pullFactor).toBeLessThan(1e-2);

        const insideLeft = evaluateMagneticDetent(stop - magnetRadius + eps, stops, opts);
        const outsideLeft = evaluateMagneticDetent(stop - magnetRadius - eps, stops, opts);
        expect(Math.abs(insideLeft.position - outsideLeft.position)).toBeLessThan(1e-3);

        // 3. Exact symmetry around interior stop 0.5
        for (const d of [0.005, 0.02, 0.04, magnetRadius * 0.8, magnetRadius * 1.2]) {
          const left = evaluateMagneticDetent(stop - d, stops, opts);
          const right = evaluateMagneticDetent(stop + d, stops, opts);
          expect(right.position - stop).toBeCloseTo(-(left.position - stop), 9);
          expect(right.pullFactor).toBeCloseTo(left.pullFactor, 9);
        }

        // 4. Exact stop center lock
        const center = evaluateMagneticDetent(0.5, stops, opts);
        expect(center.position).toBe(0.5);
        expect(center.snappedIndex).toBe(2);
        expect(center.pullFactor).toBe(1);
      }
    }

    // 5. Empty stops, NaN, Infinity, overlapping stops safety
    expect(evaluateMagneticDetent(0.42, [])).toEqual({
      position: 0.42,
      snappedIndex: null,
      pullFactor: 0,
    });
    const nanRes = evaluateMagneticDetent(NaN, stops);
    expect(Number.isFinite(nanRes.position)).toBe(true);
    expect(nanRes.pullFactor).toBeGreaterThanOrEqual(0);

    // Closely spaced stops with overlapping radii should still remain monotonic and finite
    const denseStops = [0, 0.05, 0.1, 0.15];
    let prevDense = -Infinity;
    for (let i = 0; i <= 200; i += 1) {
      const r = evaluateMagneticDetent(i / 1000, denseStops, { magnetRadius: 0.08, strength: 0.78 });
      expect(Number.isFinite(r.position)).toBe(true);
      expect(r.position).toBeGreaterThanOrEqual(prevDense - 1e-6);
      prevDense = r.position;
    }

    // Unsorted stops preserve caller's original stop index in snappedIndex
    const unsorted = [1.0, 0.0, 0.5];
    expect(evaluateMagneticDetent(0.5, unsorted).snappedIndex).toBe(2);
    expect(evaluateMagneticDetent(0.0, unsorted).snappedIndex).toBe(1);
    expect(evaluateMagneticDetent(1.0, unsorted).snappedIndex).toBe(0);
  });

  it('verifies createDetentSpring, createAnimatedNumber, unseeded createSmoothCaretFollower, and computeStaggerDelayMs invariants', () => {
    const fakeWin = new FakeClockWindow();
    const win = fakeWin.asWindow();

    // 1. DetentSpring: drag tracking + zero-overshoot snap + 0 FPS idle + out-of-bounds safety
    const detentUpdates: Array<{ p: number; settled: boolean }> = [];
    const detent = createDetentSpring({
      stops: [0, 0.33, 0.66, 1],
      initialIndex: 0,
      motionTier: 'precision',
      window: win,
      onUpdate: (p, settled) => detentUpdates.push({ p, settled }),
    });
    detent.setImmediate(0.28);
    expect(detent.getNearestStopIndex()).toBe(1);
    detent.snapToStop(3, 500); // huge release velocity must never overshoot 1.0
    for (let i = 0; i < 120 && getSpringClockStats(win).rafRunning; i += 1) {
      fakeWin.advanceFrame(16);
      expect(detent.getPosition()).toBeLessThanOrEqual(1 + 1e-6);
    }
    expect(detent.getPosition()).toBeCloseTo(1, 5);
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });
    detent.setMotionTier('reduced');
    detent.snapToStop(-99, -100); // out-of-bounds index clamps cleanly to 0
    expect(detent.getPosition()).toBe(0);
    detent.setImmediate(NaN);
    expect(Number.isFinite(detent.getPosition())).toBe(true);
    expect(getSpringClockStats(win).rafRunning).toBe(false);
    detent.dispose();

    // Empty stops safety
    const emptyDetent = createDetentSpring({ stops: [], window: win });
    expect(() => {
      emptyDetent.snapToStop(0);
      emptyDetent.setImmediate(0.5);
      emptyDetent.dispose();
    }).not.toThrow();

    // 2. AnimatedNumber: zero overshoot, formatting, reduced/off snap, 0 FPS idle
    const numEvents: Array<{ formatted: string; raw: number; settled: boolean }> = [];
    const num = createAnimatedNumber({
      initial: 0,
      decimals: 1,
      preset: 'snappy',
      motionTier: 'precision',
      window: win,
      onUpdate: (formatted, raw, settled) => numEvents.push({ formatted, raw, settled }),
    });
    num.setTarget(100);
    expect(getSpringClockStats(win).rafRunning).toBe(true);
    for (let i = 0; i < 120 && getSpringClockStats(win).rafRunning; i += 1) {
      fakeWin.advanceFrame(16);
      expect(num.getValue()).toBeLessThanOrEqual(100 + 1e-6);
    }
    expect(num.getValue()).toBe(100);
    expect(numEvents[numEvents.length - 1]).toEqual({ formatted: '100.0', raw: 100, settled: true });
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    num.setMotionTier('off');
    num.setTarget(42.5);
    expect(num.getValue()).toBe(42.5);
    expect(numEvents[numEvents.length - 1]).toEqual({ formatted: '42.5', raw: 42.5, settled: true });
    expect(getSpringClockStats(win).rafRunning).toBe(false);
    num.dispose();

    // 3. SmoothCaretFollower (unseeded): first moveTo snaps to avoid fly-in from (0,0),
    // subsequent small moves animate smoothly, large vertical jumps (> snapJumpPx) snap immediately
    const caretEvents: Array<{ x: number; y: number; settled: boolean }> = [];
    const caret = createSmoothCaretFollower({
      snapJumpPx: 140,
      motionTier: 'precision',
      window: win,
      onUpdate: (x, y, settled) => caretEvents.push({ x, y, settled }),
    });
    // First moveTo without initialX/initialY snaps immediately
    caret.moveTo(10, 20);
    expect(caretEvents[caretEvents.length - 1]).toEqual({ x: 10, y: 20, settled: true });
    expect(getSpringClockStats(win).rafRunning).toBe(false);

    // Subsequent small move (dy = 16 <= 140) animates smoothly
    caret.moveTo(40, 36);
    expect(getSpringClockStats(win).rafRunning).toBe(true);
    fakeWin.advanceFrame(16);
    const midCaret = caretEvents[caretEvents.length - 1];
    expect(midCaret.settled).toBe(false);
    expect(midCaret.x).toBeGreaterThan(10);
    expect(midCaret.x).toBeLessThanOrEqual(40);

    // Large vertical jump (dy = 250 > 140) MUST snap immediately!
    caret.moveTo(12, 286);
    expect(caretEvents[caretEvents.length - 1]).toEqual({ x: 12, y: 286, settled: true });
    expect(getSpringClockStats(win)).toEqual({ activeSprings: 0, rafRunning: false });

    // Reduced tier snaps even tiny moves
    caret.setMotionTier('reduced');
    caret.moveTo(18, 286);
    expect(caretEvents[caretEvents.length - 1]).toEqual({ x: 18, y: 286, settled: true });
    expect(getSpringClockStats(win).rafRunning).toBe(false);
    caret.dispose();

    // 4. computeStaggerDelayMs: 18ms step, 90ms hard cap, 0ms for negative/NaN/reduced/off
    expect(computeStaggerDelayMs(0)).toBe(0);
    expect(computeStaggerDelayMs(1)).toBe(18);
    expect(computeStaggerDelayMs(2)).toBe(36);
    expect(computeStaggerDelayMs(5)).toBe(90);
    expect(computeStaggerDelayMs(6)).toBe(90);
    expect(computeStaggerDelayMs(10000)).toBe(90);
    expect(computeStaggerDelayMs(-1)).toBe(0);
    expect(computeStaggerDelayMs(-500)).toBe(0);
    expect(computeStaggerDelayMs(NaN)).toBe(0);
    expect(computeStaggerDelayMs(-Infinity)).toBe(0);
    expect(computeStaggerDelayMs(3, { motionTier: 'reduced' })).toBe(0);
    expect(computeStaggerDelayMs(3, { motionTier: 'off' })).toBe(0);
    expect(computeStaggerDelayMs(3, { stepMs: 25, capMs: 60 })).toBe(60);
  });

  it('animates from explicitly seeded initialX/initialY on the first small moveTo in createSmoothCaretFollower', () => {
    const fakeWin = new FakeClockWindow();
    const win = fakeWin.asWindow();
    const events: Array<{ x: number; y: number; settled: boolean }> = [];
    const caret = createSmoothCaretFollower({
      initialX: 10,
      initialY: 20,
      snapJumpPx: 140,
      motionTier: 'precision',
      window: win,
      onUpdate: (x, y, settled) => events.push({ x, y, settled }),
    });

    // Caller explicitly seeded (10, 20); a small move (dy=16 <= 140) should glide smoothly, not snap!
    caret.moveTo(40, 36);
    expect(
      getSpringClockStats(win).rafRunning,
      'Explicitly seeded initialX/initialY should glide smoothly on first small moveTo rather than snapping'
    ).toBe(true);
    fakeWin.advanceFrame(16);
    const mid = events[events.length - 1];
    expect(mid.settled).toBe(false);
    expect(mid.x).toBeGreaterThan(10);
    expect(mid.x).toBeLessThan(40);
    caret.dispose();
  });
});

// ---------------------------------------------------------------------------
// 7. Integration: SmoothHeight Velocity-Preserving Retargeting & MotionTier
// ---------------------------------------------------------------------------

describe('Adversarial Integration: SmoothHeightController (@apogee/soft-glass + @apogee/motion)', () => {
  const OrigResizeObserver = globalThis.ResizeObserver;
  const OrigRaf = window.requestAnimationFrame;
  const OrigCaf = window.cancelAnimationFrame;

  beforeEach(() => {
    ControlledResizeObserver.instances = [];
    globalThis.ResizeObserver = ControlledResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = OrigResizeObserver;
    window.requestAnimationFrame = OrigRaf;
    window.cancelAnimationFrame = OrigCaf;
    document.body.replaceChildren();
  });

  it('compiles dynamic zero-overshoot linear() curves on mid-flight same-direction & reversal retargets and respects setMotionTier', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    let currentW = 480;
    let currentH = 100;
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => currentW });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => currentH });

    const anims = createRejectingWaapiMock(el);
    const states: boolean[] = [];
    let nowVal = 5000;
    const perfSpy = vi.spyOn(window.performance, 'now').mockImplementation(() => nowVal);
    const pendingRafs: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      pendingRafs.push(cb);
      return pendingRafs.length;
    }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;

    try {
      const handle = attachSmoothHeight(el, {
        clipMode: 'overflow-clip',
        motionTier: 'precision',
        onAnimationStateChange: (animating) => states.push(animating),
      });

      // 1. Fresh expansion 100 -> 220 uses canonical morph linear() spring
      currentH = 220;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(handle.isAnimating()).toBe(true);
      expect(anims.length).toBe(1);
      const firstEasing = (anims[0].options as KeyframeAnimationOptions).easing as string;
      expect(firstEasing.startsWith('linear(')).toBe(true);
      expect(el.getAttribute('data-apogee-smooth-height')).toBe('1');
      expect(el.style.getPropertyValue('overflow')).toBe('clip');

      // 2. Mid-flight reversal retarget: visual height at 150px after 55ms, then input shrinks natural height to 110px
      nowVal += 55;
      let readCount = 0;
      Object.defineProperty(el, 'offsetHeight', {
        configurable: true,
        get: () => {
          readCount += 1;
          // 1st read in checkMidFlightRetarget measures visualH (150px); 2nd read after cancel measures naturalH (110px)
          return readCount === 1 ? 150 : 110;
        },
      });
      el.dispatchEvent(new Event('input', { bubbles: true }));
      expect(pendingRafs.length).toBe(1);
      pendingRafs.shift()!(nowVal);

      expect(anims.length).toBe(2);
      expect(anims[0].cancelled).toBe(true);
      const revEasing = (anims[1].options as KeyframeAnimationOptions).easing as string;
      expect(revEasing.startsWith('linear(')).toBe(true);
      // Dynamic velocity-preserving curve differs from rest curve and NEVER overshoots 1.0
      expect(revEasing).not.toBe(firstEasing);
      const revStops = parseCssLinearStops(revEasing);
      expect(revStops[0]).toEqual({ t: 0, y: 0 });
      expect(revStops[revStops.length - 1]).toEqual({ t: 1, y: 1 });
      for (let k = 0; k <= 200; k += 1) {
        const y = sampleParsedLinear(revStops, k / 200);
        expect(y).toBeLessThanOrEqual(1 + 1e-6);
        expect(y).toBeGreaterThanOrEqual(-0.027); // capped <= REVERSAL_DIP_CAP (0.025) + tolerance
      }

      // 3. setMotionTier('reduced') mid-flight immediately cancels & restores overflow
      Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => currentH });
      currentH = 110;
      handle.setMotionTier('reduced');
      expect(handle.isAnimating()).toBe(false);
      expect(anims[1].cancelled).toBe(true);
      expect(el.hasAttribute('data-apogee-smooth-height')).toBe(false);
      expect(el.style.getPropertyValue('overflow')).toBe('');

      // Height jumps while 'reduced' or 'off' must NOT trigger WAAPI
      currentH = 260;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(anims.length).toBe(2);
      expect(handle.isAnimating()).toBe(false);

      handle.setMotionTier('off');
      currentH = 140;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(anims.length).toBe(2);

      // Re-enabling 'precision' animates again with zero overshoot
      handle.setMotionTier('precision');
      currentH = 240;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(anims.length).toBe(3);
      expect(handle.isAnimating()).toBe(true);

      // 4. Same-direction mid-flight retarget (140 -> 240 -> 340) compiles dynamic monotonic linear() curve
      nowVal += 45;
      let fwdReads = 0;
      Object.defineProperty(el, 'offsetHeight', {
        configurable: true,
        get: () => {
          fwdReads += 1;
          return fwdReads === 1 ? 185 : 340;
        },
      });
      el.dispatchEvent(new Event('input', { bubbles: true }));
      pendingRafs.shift()!(nowVal);
      expect(anims.length).toBe(4);
      const fwdEasing = (anims[3].options as KeyframeAnimationOptions).easing as string;
      const fwdStops = parseCssLinearStops(fwdEasing);
      expect(fwdStops[0]).toEqual({ t: 0, y: 0 });
      expect(fwdStops[fwdStops.length - 1]).toEqual({ t: 1, y: 1 });
      for (let i = 0; i < fwdStops.length; i += 1) {
        expect(fwdStops[i].y).toBeGreaterThanOrEqual(-1e-6);
        expect(fwdStops[i].y).toBeLessThanOrEqual(1 + 1e-6);
        if (i > 0) expect(fwdStops[i].y).toBeGreaterThanOrEqual(fwdStops[i - 1].y - 1e-6);
      }

      // 5. Width-change bypass mid-flight (sash drag) cancels animation immediately with 0ms lag
      Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => currentH });
      currentW = 540;
      currentH = 340;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(handle.isAnimating()).toBe(false);
      expect(el.hasAttribute('data-apogee-smooth-height')).toBe(false);

      // 6. Popup starting phase suppresses SmoothHeight
      el.setAttribute('data-apogee-popup-phase', 'starting');
      currentH = 420;
      ControlledResizeObserver.triggerAll(el, currentW, currentH);
      expect(anims.length).toBe(4);
      expect(handle.isAnimating()).toBe(false);
      el.removeAttribute('data-apogee-popup-phase');

      handle.dispose();
      expect(handle.isAnimating()).toBe(false);
      expect(el.hasAttribute('data-apogee-smooth-height')).toBe(false);
    } finally {
      perfSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Integration: HostAdapter.collectPopupFadeHosts() & theme-optics Motion
// ---------------------------------------------------------------------------

describe('Adversarial Integration: HostAdapter & theme-optics Popup Motion + Lifecycle', () => {
  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-apogee-active');
    document.documentElement.removeAttribute('data-apogee-motion');
    document.documentElement.removeAttribute('data-apogee-stage-active');
  });

  afterEach(() => {
    clearSoftGlassModuleCaches();
    setGlobalSpringClockSuspended(false, window);
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('detects all 5 popup sides and inline positioning transforms in HostAdapter.collectPopupFadeHosts()', () => {
    const adapter = new HostAdapter(document);
    setRect(document.body, { left: 0, top: 0, width: 1280, height: 800 });

    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    document.body.appendChild(portal);

    const sides: Array<'top' | 'bottom' | 'left' | 'right' | 'top-right'> = [
      'top',
      'bottom',
      'left',
      'right',
      'top-right',
    ];
    const menus: HTMLElement[] = [];
    for (const side of sides) {
      const m = document.createElement('div');
      m.setAttribute('role', 'menu');
      m.setAttribute('data-open', '');
      m.setAttribute('data-side', side);
      setRect(m, { left: 100, top: 100, width: 200, height: 150 });
      portal.appendChild(m);
      menus.push(m);
    }

    // Inherited data-side from parent + inline translate3d guard
    const positionedWrap = document.createElement('div');
    positionedWrap.setAttribute('data-side', 'RIGHT');
    const floatingMenu = document.createElement('div');
    floatingMenu.setAttribute('role', 'menu');
    floatingMenu.setAttribute('data-open', '');
    floatingMenu.style.transform = 'translate3d(240px, 90px, 0)';
    setRect(floatingMenu, { left: 240, top: 90, width: 180, height: 120 });
    positionedWrap.appendChild(floatingMenu);
    portal.appendChild(positionedWrap);

    // Inline CSS `translate` property guard
    const translatePopover = document.createElement('div');
    translatePopover.setAttribute('data-popover-popup', '');
    translatePopover.setAttribute('data-open', '');
    translatePopover.style.translate = '120px 64px';
    setRect(translatePopover, { left: 120, top: 64, width: 180, height: 120 });
    portal.appendChild(translatePopover);

    // Overview default fallback side -> 'top-right'
    const overviewHost = document.createElement('div');
    overviewHost.setAttribute('data-testid', 'overview-panel-host-overlay');
    setRect(overviewHost, { left: 800, top: 50, width: 320, height: 420 });
    document.body.appendChild(overviewHost);

    const map = new Map(adapter.collectPopupFadeHosts().map((d) => [d.element, d]));
    sides.forEach((side, idx) => {
      const desc = map.get(menus[idx]);
      expect(desc, `Missing menu descriptor for side=${side}`).toBeDefined();
      expect(desc!.side).toBe(side);
      expect(desc!.hasInlinePositionTransform).toBe(false);
    });

    const floatingDesc = map.get(floatingMenu);
    expect(floatingDesc).toBeDefined();
    expect(floatingDesc!.side).toBe('right');
    expect(floatingDesc!.hasInlinePositionTransform).toBe(true);

    const translateDesc = map.get(translatePopover);
    expect(translateDesc).toBeDefined();
    expect(translateDesc!.side).toBe('bottom'); // default overlay fallback
    expect(translateDesc!.hasInlinePositionTransform).toBe(true);

    const overviewDesc = map.get(overviewHost);
    expect(overviewDesc).toBeDefined();
    expect(overviewDesc!.side).toBe('top-right'); // default overview fallback
    expect(overviewDesc!.hasInlinePositionTransform).toBe(false);
  });

  it('theme-optics never stamps data-apogee-popup-motion="1" on inline-transformed popups, cleans up popup attrs & #apogee-motion-tokens-css on abort, and preserves reduced rules in LightningCSS-minified theme.css', async () => {
    const themeCssRaw = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../../plugins/theme-optics/src/theme.css'),
      'utf8'
    );
    const minifiedThemeCss = assertValidCssWithLightning(themeCssRaw, 'theme.css');

    // Reduced motion & Backdrop-Root invariants in minified theme.css
    expect(minifiedThemeCss).toContain('data-apogee-motion=reduced');
    expect(minifiedThemeCss).toContain('--ap-dur-reduced-fade');
    expect(minifiedThemeCss).toContain('opacity:1!important');
    expect(minifiedThemeCss).toContain('will-change:auto!important');
    // Zero non-uniform scaleY / scaleX popup squashing in compiled theme.css rules
    expect(minifiedThemeCss).not.toMatch(/\bscale[XY]\s*\(/);

    setRect(document.body, { left: 0, top: 0, width: 1280, height: 800 });
    const portal = document.createElement('div');
    portal.setAttribute('data-base-ui-portal', '');
    document.body.appendChild(portal);

    const cleanMenu = document.createElement('div');
    cleanMenu.setAttribute('role', 'menu');
    cleanMenu.setAttribute('data-open', '');
    cleanMenu.setAttribute('data-side', 'top');
    setRect(cleanMenu, { left: 80, top: 80, width: 200, height: 140 });

    const floatingMenu = document.createElement('div');
    floatingMenu.setAttribute('role', 'menu');
    floatingMenu.setAttribute('data-open', '');
    floatingMenu.setAttribute('data-side', 'left');
    floatingMenu.style.transform = 'translate3d(300px, 120px, 0)';
    setRect(floatingMenu, { left: 300, top: 120, width: 200, height: 140 });

    portal.append(cleanMenu, floatingMenu);

    const h = createPluginHarness(
      makeDefaultConfig({ wallpaper: { source: { kind: 'aurora-ripple' } } })
    );
    const ac = new AbortController();
    let activeSpring: SpringValue | null = null;
    try {
      themeOpticsPlugin.mount(h.ctx, ac.signal);

      // Deterministically flush rAF-batched reads/writes (immune to parallel worker CPU jitter)
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );

      expect(document.getElementById('apogee-motion-tokens-css')).not.toBeNull();
      expect(document.getElementById('apogee-motion-tokens-css')?.getAttribute('data-apogee-owned')).toBe('1');

      // Clean menu gets upgraded motion; Floating UI inline-transformed menu MUST NEVER get data-apogee-popup-motion="1"!
      expect(cleanMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(cleanMenu.getAttribute('data-apogee-popup-side')).toBe('top');
      expect(cleanMenu.getAttribute('data-apogee-popup-motion')).toBe('1');

      expect(floatingMenu.getAttribute('data-apogee-popup-fade-host')).toBe('self');
      expect(floatingMenu.getAttribute('data-apogee-popup-side')).toBe('left');
      expect(floatingMenu.hasAttribute('data-apogee-popup-motion')).toBe(false);

      // PerfGovernor blurred/hidden suspends the global spring clock; active & abort resume it
      activeSpring = new SpringValue({ initial: 0, perceptualMs: 240, window });
      activeSpring.setTarget(100);
      expect(getSpringClockStats(window).rafRunning).toBe(true);
      themeOpticsPlugin.onActivity?.('blurred');
      expect(getSpringClockStats(window).rafRunning).toBe(false);
      themeOpticsPlugin.onActivity?.('active');
      expect(getSpringClockStats(window).rafRunning).toBe(true);
      themeOpticsPlugin.onActivity?.('hidden');
      expect(getSpringClockStats(window).rafRunning).toBe(false);

      // Abort must strip ALL popup motion/side attributes, resume spring clock, AND remove #apogee-motion-tokens-css
      ac.abort();
      expect(getSpringClockStats(window).rafRunning).toBe(true);
      activeSpring.dispose();
      activeSpring = null;
      expect(document.getElementById('apogee-motion-tokens-css')).toBeNull();
      for (const el of [cleanMenu, floatingMenu]) {
        expect(el.hasAttribute('data-apogee-popup-fade-host')).toBe(false);
        expect(el.hasAttribute('data-apogee-popup-timing')).toBe(false);
        expect(el.hasAttribute('data-apogee-popup-side')).toBe(false);
        expect(el.hasAttribute('data-apogee-popup-motion')).toBe(false);
        expect(el.hasAttribute('data-apogee-popup-phase')).toBe(false);
      }
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    } finally {
      activeSpring?.dispose();
      if (!ac.signal.aborted) ac.abort();
      h.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Integration: Console Presence, Interruptible Reopen, Gliding Indicators, Motion Switcher & ui-kit
// ---------------------------------------------------------------------------

describe('Adversarial Integration: Console Rail Presence, Gliding Indicators, Motion Switcher & ui-kit', () => {
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  beforeEach(() => {
    unhandledRejections.length = 0;
    process.on('unhandledRejection', onUnhandledRejection);
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('verifies Console .ap-rail Backdrop-Root-free presence, interruptible mid-flight reopen (single Soft Glass filter), gliding indicators, Motion switcher, and zero unhandled AbortError', async () => {
    // Static CSS checks for Console & ui-kit tokens
    const consoleCssRaw = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../../plugins/console/src/console.css'),
      'utf8'
    );
    const uiTokensCssRaw = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../../ui-kit/src/tokens.css'),
      'utf8'
    );
    const minConsoleCss = assertValidCssWithLightning(consoleCssRaw, 'console.css');
    assertValidCssWithLightning(uiTokensCssRaw, 'tokens.css');

    // Backdrop-Root lock + immediate pointer release on exit + no press scale on anchor trigger
    const presenceBaseRule = minConsoleCss.match(/\.ap-rail\[data-apogee-presence\]\{[^}]+\}/)?.[0] ?? '';
    expect(presenceBaseRule).toContain('opacity:1!important');
    expect(presenceBaseRule).toContain('will-change:auto!important');
    const presenceExitRule = minConsoleCss.match(/\.ap-rail\[data-apogee-presence=exiting\]\{[^}]+\}/)?.[0] ?? '';
    expect(presenceExitRule).toContain('pointer-events:none!important');
    const triggerActiveRule = consoleCssRaw.match(/\.ap-trigger:active\s*\{[^}]*\}/);
    expect(triggerActiveRule).toBeNull();

    // Provide a titlebar anchor so embedded 'A' trigger mounts
    const toolbar = document.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    const moreBtn = document.createElement('button');
    moreBtn.setAttribute('data-testid', 'titlebar-more-actions');
    toolbar.appendChild(moreBtn);
    document.body.appendChild(toolbar);

    const attachSpy = vi.spyOn(SoftGlassEngine.prototype, 'attachSurface');
    const h = createPluginHarness(makeDefaultConfig());
    const ac = new AbortController();

    try {
      consolePlugin.mount(h.ctx, ac.signal);
      await new Promise((r) => setTimeout(r, 30));

      const hostEl = document.getElementById('apogee-console-host');
      expect(hostEl).not.toBeNull();
      const shadow = hostEl!.shadowRoot!;
      expect(shadow).not.toBeNull();
      expect(hostEl!.getAttribute('data-apogee-motion')).toBe('precision');

      // Initially closed -> .ap-rail unmounted
      expect(shadow.querySelector('.ap-rail')).toBeNull();

      // Open Console via Alt+Shift+A
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'A', altKey: true, shiftKey: true, bubbles: true })
      );
      const rail = shadow.querySelector<HTMLElement>('.ap-rail');
      expect(rail).not.toBeNull();
      expect(rail!.getAttribute('data-apogee-presence')).toBe('starting');
      expect(attachSpy).toHaveBeenCalledTimes(1);

      // Promote starting -> entering via rAF
      await new Promise((r) => setTimeout(r, 35));
      expect(rail!.getAttribute('data-apogee-presence')).toBe('entering');

      // Settle entering -> steady via host transform transitionend
      const transformEnd = new Event('transitionend', { bubbles: true }) as TransitionEvent;
      Object.defineProperty(transformEnd, 'propertyName', { value: 'transform' });
      rail!.dispatchEvent(transformEnd);
      expect(rail!.getAttribute('data-apogee-presence')).toBe('steady');

      // Close Console via ESC -> exiting (MUST stay mounted with Soft Glass attached!)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(rail!.getAttribute('data-apogee-presence')).toBe('exiting');
      expect(shadow.querySelector('.ap-rail')).toBe(rail);
      expect(attachSpy).toHaveBeenCalledTimes(1);

      // INTERRUPTIBLE MID-FLIGHT REOPEN while exiting -> reverses to entering WITHOUT unmounting or rebuilding filter!
      await new Promise((r) => setTimeout(r, 40));
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'A', altKey: true, shiftKey: true, bubbles: true })
      );
      expect(shadow.querySelector('.ap-rail')).toBe(rail);
      expect(rail!.getAttribute('data-apogee-presence')).toBe('entering');
      expect(attachSpy).toHaveBeenCalledTimes(1); // ZERO rebuild!

      // Wait past original exit duration (165ms) -> MUST remain mounted & steady
      rail!.dispatchEvent(transformEnd);
      await new Promise((r) => setTimeout(r, 200));
      expect(shadow.querySelector('.ap-rail')).toBe(rail);
      expect(rail!.getAttribute('data-apogee-presence')).toBe('steady');
      expect(attachSpy).toHaveBeenCalledTimes(1);

      // Gliding Tab Indicator + rapid switching with rejecting WAAPI mock (zero unhandled AbortError)
      const tabsNav = shadow.querySelector<HTMLElement>('.ap-tabs')!;
      const tabsIndicator = shadow.querySelector<HTMLElement>('.ap-tabs-indicator')!;
      const tabBtns = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.ap-tab'));
      expect(tabBtns.length).toBe(4);
      setBoxMetrics(tabsNav, { offsetWidth: 360, offsetHeight: 34 });
      tabBtns.forEach((btn, idx) => {
        setBoxMetrics(btn, { offsetLeft: idx * 90, offsetTop: 0, offsetWidth: 90, offsetHeight: 34 });
      });
      const tabIndicatorAnims = createRejectingWaapiMock(tabsIndicator);
      const bodyContent = shadow.querySelector<HTMLElement>('.ap-body-content')!;
      createRejectingWaapiMock(bodyContent);

      // Rapid clicks through all tabs and back to Optics
      tabBtns[1].click();
      tabBtns[2].click();
      tabBtns[3].click();
      tabBtns[0].click();
      expect(tabsNav.getAttribute('data-has-indicator')).toBe('1');
      expect(tabIndicatorAnims.length).toBeGreaterThanOrEqual(1);

      // Segmented Motion Tier Switcher ('Precision' / 'Reduced' / 'Off')
      const segGroups = Array.from(shadow.querySelectorAll<HTMLElement>('.ap-seg'));
      const motionSeg = segGroups.find((g) => {
        const labels = Array.from(g.querySelectorAll('.ap-seg-btn')).map((b) => b.textContent?.trim());
        return labels.includes('Precision') && labels.includes('Reduced') && labels.includes('Off');
      });
      expect(motionSeg).toBeDefined();
      const motionIndicator = motionSeg!.querySelector<HTMLElement>('.ap-seg-indicator')!;
      const motionBtns = Array.from(motionSeg!.querySelectorAll<HTMLButtonElement>('.ap-seg-btn'));
      motionBtns.forEach((btn, idx) => {
        setBoxMetrics(btn, { offsetLeft: idx * 100, offsetTop: 0, offsetWidth: 100, offsetHeight: 28 });
      });
      createRejectingWaapiMock(motionIndicator);

      const reducedBtn = motionBtns.find((b) => b.textContent?.trim() === 'Reduced')!;
      const offBtn = motionBtns.find((b) => b.textContent?.trim() === 'Off')!;

      reducedBtn.click();
      expect(h.patchConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({
          theme: expect.objectContaining({ motion: 'reduced' }),
        })
      );
      consolePlugin.onConfig?.(h.ctx.getConfig());
      expect(hostEl!.getAttribute('data-apogee-motion')).toBe('reduced');

      offBtn.click();
      expect(h.patchConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({
          theme: expect.objectContaining({ motion: 'off' }),
        })
      );
      consolePlugin.onConfig?.(h.ctx.getConfig());
      expect(hostEl!.getAttribute('data-apogee-motion')).toBe('off');

      // Closing while motion='off' unmounts immediately (0ms) and releases Soft Glass refcount
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(shadow.querySelector('.ap-rail')).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      ac.abort();
      expect(document.getElementById('apogee-console-host')).toBeNull();
    } finally {
      attachSpy.mockRestore();
      h.cleanup();
    }

    await Promise.resolve();
    await Promise.resolve();
    expect(unhandledRejections).toEqual([]);
  });

  it('verifies @apogee/ui-kit mountShadowSolid, applyMotionTier, Segmented, AnimatedNumber, and Disclosure', () => {
    const ac = new AbortController();
    const [val, setVal] = createSignal(10);
    const [segVal, setSegVal] = createSignal<'a' | 'b'>('a');

    const host = mountShadowSolid(
      'apogee-uikit-test-host',
      '',
      () =>
        [
          createComponent(Segmented<'a' | 'b'>, {
            options: [
              { value: 'a', label: 'Alpha' },
              { value: 'b', label: 'Beta' },
            ],
            get value() {
              return segVal();
            },
            onChange: (next) => setSegVal(next),
          }),
          createComponent(AnimatedNumber, {
            get value() {
              return val();
            },
            decimals: 0,
            suffix: '%',
            motionTier: 'off',
          }),
          createComponent(Disclosure, {
            title: 'Details',
            children: 'Hidden body',
          }),
        ],
      ac.signal
    );

    expect(host.getAttribute('data-apogee-owned')).toBe('1');
    applyMotionTier(host, 'reduced');
    expect(host.getAttribute('data-apogee-motion')).toBe('reduced');

    const shadow = host.shadowRoot!;
    const numEl = shadow.querySelector('.ap-tabular-num');
    expect(numEl?.textContent).toBe('10%');
    setVal(75);
    expect(numEl?.textContent).toBe('75%');

    const discTrigger = shadow.querySelector<HTMLButtonElement>('.ap-disclosure-trigger')!;
    expect(discTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(shadow.querySelector('.ap-disclosure-body')).toBeNull();
    discTrigger.click();
    expect(discTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(shadow.querySelector('.ap-disclosure-body')?.textContent).toBe('Hidden body');

    ac.abort();
    expect(document.getElementById('apogee-uikit-test-host')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 10. Static Boundary Gate: scripts/check-boundaries.mjs
// ---------------------------------------------------------------------------

describe('Adversarial: Static Boundary Gate (scripts/check-boundaries.mjs)', () => {
  const scriptPath = path.resolve(import.meta.dirname, '../../../../scripts/check-boundaries.mjs');

  it('passes on the real repository with 0 boundary violations', () => {
    const res = spawnSync(process.execPath, [scriptPath], {
      cwd: path.resolve(import.meta.dirname, '../../../..'),
      encoding: 'utf8',
    });
    expect(res.status, `check-boundaries failed:\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PASSED');
  });

  it('rejects @apogee/kernel importing @apogee/motion, @apogee/soft-glass, or @apogee/ui-kit (static, subpath, dynamic, and relative)', () => {
    const forbiddenCases = [
      { label: 'static @apogee/motion', code: `import { SPRING_PRESETS } from '@apogee/motion';\nexport const x = SPRING_PRESETS;\n` },
      { label: 'subpath @apogee/motion/spring', code: `import { compileSpringLinear } from '@apogee/motion/spring';\nexport const x = compileSpringLinear;\n` },
      { label: 'dynamic @apogee/soft-glass', code: `export const load = () => import('@apogee/soft-glass');\n` },
      { label: 'static @apogee/ui-kit', code: `import { Segmented } from '@apogee/ui-kit';\nexport const x = Segmented;\n` },
      { label: 'relative ../../motion/src/index', code: `import { SPRING_PRESETS } from '../../motion/src/index';\nexport const x = SPRING_PRESETS;\n` },
    ];

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apogee-boundary-test-'));
    try {
      const tmpScriptsDir = path.join(tmpRoot, 'scripts');
      const tmpKernelSrc = path.join(tmpRoot, 'packages', 'kernel', 'src');
      fs.mkdirSync(tmpScriptsDir, { recursive: true });
      fs.mkdirSync(tmpKernelSrc, { recursive: true });
      const tmpScript = path.join(tmpScriptsDir, 'check-boundaries.mjs');
      fs.copyFileSync(scriptPath, tmpScript);

      for (const tc of forbiddenCases) {
        const badFile = path.join(tmpKernelSrc, 'bad-import.ts');
        fs.writeFileSync(badFile, tc.code, 'utf8');
        const res = spawnSync(process.execPath, [tmpScript], {
          cwd: tmpRoot,
          encoding: 'utf8',
        });
        expect(res.status, `Boundary gate MUST reject ${tc.label}`).toBe(1);
        expect(res.stderr, `Expected [KernelChunk] violation for ${tc.label}`).toContain('[KernelChunk]');
        fs.unlinkSync(badFile);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('allows raw host selectors strictly inside host-adapter.ts and direct host-adapter/*.ts while preserving [KernelChunk] and [Perf/DOM]', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apogee-host-adapter-boundary-'));
    try {
      const tmpScriptsDir = path.join(tmpRoot, 'scripts');
      const tmpKernelSrc = path.join(tmpRoot, 'packages', 'kernel', 'src');
      const tmpHostAdapterDir = path.join(tmpKernelSrc, 'host-adapter');
      const tmpNestedDir = path.join(tmpHostAdapterDir, 'nested');
      const tmpPluginSrc = path.join(tmpRoot, 'packages', 'plugins', 'demo', 'src');
      fs.mkdirSync(tmpScriptsDir, { recursive: true });
      fs.mkdirSync(tmpNestedDir, { recursive: true });
      fs.mkdirSync(tmpPluginSrc, { recursive: true });
      const tmpScript = path.join(tmpScriptsDir, 'check-boundaries.mjs');
      fs.copyFileSync(scriptPath, tmpScript);

      const runCheck = () =>
        spawnSync(process.execPath, [tmpScript], { cwd: tmpRoot, encoding: 'utf8' });

      // Allowed: packages/kernel/src/host-adapter.ts and direct packages/kernel/src/host-adapter/*.ts
      const barrelFile = path.join(tmpKernelSrc, 'host-adapter.ts');
      const subModuleFile = path.join(tmpHostAdapterDir, 'selectors.ts');
      fs.writeFileSync(barrelFile, `export const S = '[data-testid="root"] .agy-pane';\n`, 'utf8');
      fs.writeFileSync(subModuleFile, `export const Q = '[data-testid="sub"] .agy-card';\n`, 'utf8');
      const okRes = runCheck();
      expect(okRes.status, `host-adapter/*.ts must be allowed:\n${okRes.stderr}`).toBe(0);

      // Rejected: nested subdirectory under host-adapter/
      const nestedFile = path.join(tmpNestedDir, 'leak.ts');
      fs.writeFileSync(nestedFile, `export const X = '[data-testid="nested"]';\n`, 'utf8');
      const nestedRes = runCheck();
      expect(nestedRes.status).toBe(1);
      expect(nestedRes.stderr).toContain('[HostAdapter]');
      fs.unlinkSync(nestedFile);

      // Rejected: prefix spoofing sibling file packages/kernel/src/host-adapter-fake.ts
      const spoofFile = path.join(tmpKernelSrc, 'host-adapter-fake.ts');
      fs.writeFileSync(spoofFile, `export const X = '.agy-spoof';\n`, 'utf8');
      const spoofRes = runCheck();
      expect(spoofRes.status).toBe(1);
      expect(spoofRes.stderr).toContain('[HostAdapter]');
      fs.unlinkSync(spoofFile);

      // Rejected: non-.ts, .d.ts, and hidden dotfiles inside host-adapter/
      for (const badName of ['leak.css', 'leak.tsx', 'leak.d.ts', '.ts', '.hidden.ts']) {
        const badFile = path.join(tmpHostAdapterDir, badName);
        fs.writeFileSync(
          badFile,
          badName.endsWith('.css')
            ? `.agy-leak { color: red; }\n`
            : `export const X = '[data-testid="bad"] .agy-leak';\n`,
          'utf8'
        );
        const badRes = runCheck();
        expect(badRes.status, `host-adapter/${badName} must be rejected`).toBe(1);
        expect(badRes.stderr).toContain('[HostAdapter]');
        fs.unlinkSync(badFile);
      }

      // Rejected: plugin file using raw selector
      const pluginFile = path.join(tmpPluginSrc, 'index.ts');
      fs.writeFileSync(pluginFile, `export const X = '[data-testid="plugin-leak"]';\n`, 'utf8');
      const pluginRes = runCheck();
      expect(pluginRes.status).toBe(1);
      expect(pluginRes.stderr).toContain('[HostAdapter]');
      fs.unlinkSync(pluginFile);

      // Rejected: [KernelChunk] inside host-adapter/*.ts
      const badChunkFile = path.join(tmpHostAdapterDir, 'bad-chunk.ts');
      fs.writeFileSync(badChunkFile, `import { SPRING_PRESETS } from '@apogee/motion';\nexport const x = SPRING_PRESETS;\n`, 'utf8');
      const chunkRes = runCheck();
      expect(chunkRes.status).toBe(1);
      expect(chunkRes.stderr).toContain('[KernelChunk]');
      fs.unlinkSync(badChunkFile);

      // Rejected: [Perf/DOM] MutationObserver inside host-adapter/*.ts
      const badMoFile = path.join(tmpHostAdapterDir, 'bad-mo.ts');
      fs.writeFileSync(badMoFile, `export const mo = new MutationObserver(() => {});\n`, 'utf8');
      const moRes = runCheck();
      expect(moRes.status).toBe(1);
      expect(moRes.stderr).toContain('[Perf/DOM]');
      fs.unlinkSync(badMoFile);

      // Rejected: [XSS/TrustedTypes] unsafe HTML sink inside host-adapter/*.ts
      const badXssFile = path.join(tmpHostAdapterDir, 'bad-xss.ts');
      fs.writeFileSync(
        badXssFile,
        `export function bad(el: HTMLElement) { el.${'inner' + 'HTML'} = ''; }\n`,
        'utf8'
      );
      const xssRes = runCheck();
      expect(xssRes.status).toBe(1);
      expect(xssRes.stderr).toContain('[XSS/TrustedTypes]');
      fs.unlinkSync(badXssFile);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
