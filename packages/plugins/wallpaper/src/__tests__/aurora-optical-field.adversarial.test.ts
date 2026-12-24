import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  LocalFontLoader,
  PerfGovernor,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type {
  ActivityState,
  ApogeeConfig,
  ColorThemePreset,
  WallpaperStatus,
} from '@apogee/protocol';
import { COLOR_THEME_PRESETS, COLOR_THEME_PRESET_ORDER } from '@apogee/soft-glass';
import { createCanvas2dAuroraRenderer } from '../aurora-ripple/canvas2d-fallback';
import * as shaderExports from '../aurora-ripple/shaders';
import {
  AURORA_HORIZON_FS,
  FULLSCREEN_TRIANGLE_VS,
  HALFTONE_DOT_FS,
  MATRIX_GLYPH_FS,
} from '../aurora-ripple/shaders';
import type { AuroraFrameInput, ResolvedAuroraConfig, StageImpulse } from '../aurora-ripple/types';
import { createWebGL2AuroraRenderer } from '../aurora-ripple/webgl-renderer';
import wallpaperPlugin, {
  MATRIX_CONSTANTS,
  createAuroraRippleEngine,
  resolveAuroraColors,
  sanitizeAuroraConfig,
} from '../index';

// ─────────────────────────────────────────────────────────────────────────────
// GLSL Static Analysis Helpers
// ─────────────────────────────────────────────────────────────────────────────

function stripGlslComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function checkBalancedDelimiters(source: string): { balanced: boolean; detail: string } {
  const clean = stripGlslComments(source);
  const stack: string[] = [];
  const expectedClose: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
  const closers = new Set(['}', ')', ']']);

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch in expectedClose) {
      stack.push(expectedClose[ch]);
    } else if (closers.has(ch)) {
      const top = stack.pop();
      if (top !== ch) {
        return {
          balanced: false,
          detail: `Unexpected '${ch}' at offset ${i}, expected '${top ?? 'none'}'`,
        };
      }
    }
  }
  if (stack.length > 0) {
    return { balanced: false, detail: `Unclosed delimiters expecting: ${stack.join(', ')}` };
  }
  return { balanced: true, detail: '' };
}

interface ParsedUniform {
  readonly type: string;
  readonly name: string;
  readonly arrayLen: number | null;
}

function parseGlslUniforms(source: string): ParsedUniform[] {
  const clean = stripGlslComments(source);
  const out: ParsedUniform[] = [];
  const re = /\buniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)(?:\s*\[\s*(\d+)\s*\])?\s*;/g;
  for (const m of clean.matchAll(re)) {
    out.push({
      type: m[1],
      name: m[2],
      arrayLen: m[3] ? Number(m[3]) : null,
    });
  }
  return out;
}

function extractUnaryCalls(
  source: string,
  fnName: string
): Array<{ arg: string; full: string }> {
  const clean = stripGlslComments(source);
  const calls: Array<{ arg: string; full: string }> = [];
  const re = new RegExp(`\\b${fnName}\\s*\\(`, 'g');

  for (const m of clean.matchAll(re)) {
    const startIdx = m.index ?? 0;
    const openIdx = clean.indexOf('(', startIdx);
    if (openIdx < 0) continue;

    let depth = 0;
    let closeIdx = -1;
    for (let i = openIdx; i < clean.length; i += 1) {
      const ch = clean[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx > openIdx) {
      calls.push({
        arg: clean.slice(openIdx + 1, closeIdx).trim(),
        full: clean.slice(startIdx, closeIdx + 1).trim(),
      });
    }
  }
  return calls;
}

function extractBinaryCalls(
  source: string,
  fnName: string
): Array<{ first: string; second: string; full: string }> {
  const clean = stripGlslComments(source);
  const calls: Array<{ first: string; second: string; full: string }> = [];
  const re = new RegExp(`\\b${fnName}\\s*\\(`, 'g');

  for (const m of clean.matchAll(re)) {
    const startIdx = m.index ?? 0;
    const openIdx = clean.indexOf('(', startIdx);
    if (openIdx < 0) continue;

    let depth = 0;
    let commaIdx = -1;
    let closeIdx = -1;
    for (let i = openIdx; i < clean.length; i += 1) {
      const ch = clean[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      } else if (ch === ',' && depth === 1 && commaIdx === -1) {
        commaIdx = i;
      }
    }
    if (commaIdx > openIdx && closeIdx > commaIdx) {
      calls.push({
        first: clean.slice(openIdx + 1, commaIdx).trim(),
        second: clean.slice(commaIdx + 1, closeIdx).trim(),
        full: clean.slice(startIdx, closeIdx + 1).trim(),
      });
    }
  }
  return calls;
}

function extractTernaryCalls(
  source: string,
  fnName: string
): Array<{ first: string; second: string; third: string; full: string }> {
  const clean = stripGlslComments(source);
  const calls: Array<{ first: string; second: string; third: string; full: string }> = [];
  const re = new RegExp(`\\b${fnName}\\s*\\(`, 'g');

  for (const m of clean.matchAll(re)) {
    const startIdx = m.index ?? 0;
    const openIdx = clean.indexOf('(', startIdx);
    if (openIdx < 0) continue;

    let depth = 0;
    let comma1 = -1;
    let comma2 = -1;
    let closeIdx = -1;
    for (let i = openIdx; i < clean.length; i += 1) {
      const ch = clean[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      } else if (ch === ',' && depth === 1) {
        if (comma1 === -1) comma1 = i;
        else if (comma2 === -1) comma2 = i;
      }
    }
    if (comma1 > openIdx && comma2 > comma1 && closeIdx > comma2) {
      calls.push({
        first: clean.slice(openIdx + 1, comma1).trim(),
        second: clean.slice(comma1 + 1, comma2).trim(),
        third: clean.slice(comma2 + 1, closeIdx).trim(),
        full: clean.slice(startIdx, closeIdx + 1).trim(),
      });
    }
  }
  return calls;
}

function parseSignedConstantScalar(expr: string): number | null {
  const trimmed = expr.trim().replace(/^\((.*)\)$/, '$1').trim();
  const numRe = /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  if (numRe.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) ? val : null;
  }
  const divMatch = /^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(
    trimmed
  );
  if (divMatch) {
    const num = Number(divMatch[1]);
    const den = Number(divMatch[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den !== 0) {
      return num / den;
    }
  }
  return null;
}

function extractGlslFunctionBody(block: string): string {
  const openIdx = block.indexOf('{');
  const closeIdx = block.lastIndexOf('}');
  if (openIdx < 0 || closeIdx <= openIdx) return '';
  return block.slice(openIdx + 1, closeIdx).trim();
}

function glslClamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}

function glslMix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

function glslSmoothstep(edge0: number, edge1: number, x: number): number {
  const t = glslClamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function extractPowCalls(source: string): Array<{ base: string; exponent: string; full: string }> {
  return extractBinaryCalls(source, 'pow').map((c) => ({
    base: c.first,
    exponent: c.second,
    full: c.full,
  }));
}

function parsePositiveConstantScalar(expr: string): number | null {
  const trimmed = expr.trim().replace(/^\((.*)\)$/, '$1').trim();
  const numRe = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  if (numRe.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) ? val : null;
  }
  const divMatch = /^(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*\/\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.exec(
    trimmed
  );
  if (divMatch) {
    const num = Number(divMatch[1]);
    const den = Number(divMatch[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return num / den;
    }
  }
  return null;
}

function parseConstantOrVecScalar(expr: string): number | null {
  const trimmed = expr.trim();
  const direct = parsePositiveConstantScalar(trimmed);
  if (direct !== null) return direct;
  const vecMatch = /^vec[234]\s*\(([^,]+)\)$/.exec(trimmed);
  if (vecMatch) {
    return parsePositiveConstantScalar(vecMatch[1]);
  }
  return null;
}

function isProvablyStrictlyPositiveExpr(expr: string): boolean {
  const trimmed = expr.trim();
  const cVal = parseConstantOrVecScalar(trimmed);
  if (cVal !== null && cVal > 0) return true;
  const maxMatch = /^max\s*\([^,]+,\s*([^)]+(?:\([^)]*\))?)\s*\)$/.exec(trimmed);
  if (maxMatch) {
    const floorVal = parseConstantOrVecScalar(maxMatch[1]);
    if (floorVal !== null && floorVal > 0) return true;
  }
  const clampMatch = /^clamp\s*\([^,]+,\s*([^,]+),/.exec(trimmed);
  if (clampMatch) {
    const floorVal = parseConstantOrVecScalar(clampMatch[1]);
    if (floorVal !== null && floorVal > 0) return true;
  }
  return false;
}

function isProvablyNonNegativeExpr(expr: string): boolean {
  const trimmed = expr.trim();
  if (isProvablyStrictlyPositiveExpr(trimmed)) return true;
  const cVal = parseConstantOrVecScalar(trimmed);
  if (cVal !== null && cVal >= 0) return true;
  if (/^abs\s*\(/.test(trimmed)) return true;
  const maxMatch = /^max\s*\([^,]+,\s*([^)]+(?:\([^)]*\))?)\s*\)$/.exec(trimmed);
  if (maxMatch) {
    const floorVal = parseConstantOrVecScalar(maxMatch[1]);
    if (floorVal !== null && floorVal >= 0) return true;
  }
  const clampMatch = /^clamp\s*\([^,]+,\s*([^,]+),/.exec(trimmed);
  if (clampMatch) {
    const floorVal = parseConstantOrVecScalar(clampMatch[1]);
    if (floorVal !== null && floorVal >= 0) return true;
  }
  return false;
}

function extractGlslBlock(source: string, headerPattern: RegExp): string | null {
  const clean = stripGlslComments(source);
  const m = headerPattern.exec(clean);
  if (!m || m.index === undefined) return null;
  const openIdx = clean.indexOf('{', m.index);
  if (openIdx < 0) return null;
  let depth = 0;
  for (let i = openIdx; i < clean.length; i += 1) {
    if (clean[i] === '{') depth += 1;
    else if (clean[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return clean.slice(m.index, i + 1).replace(/\s+/g, ' ').trim();
      }
    }
  }
  return null;
}

function hexToRgb01Expected(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic Test Harnesses & Instrumented WebGL2 / Canvas 2D Mocks
// ─────────────────────────────────────────────────────────────────────────────

function makeSeededRandom(seed = 0x13579bdf): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeResolvedCfg(overrides?: Partial<ResolvedAuroraConfig>): ResolvedAuroraConfig {
  return {
    colorPreset: 'prism',
    frameRate: 'native',
    auroraIntensity: 0.3,
    dotWaveIntensity: 0.35,
    matrixOpacity: 0.4,
    motionSpeed: 1.0,
    edgeAurora: true,
    clickRipple: true,
    interactiveHover: true,
    maxFps: 30,
    motionTier: 'precision',
    monoFamily: 'Maple Mono',
    ...overrides,
  };
}

function makeDefaultPluginConfig(overrides?: {
  theme?: Partial<ApogeeConfig['theme']>;
  wallpaper?: Partial<ApogeeConfig['wallpaper']>;
  auroraRipple?: Partial<ApogeeConfig['wallpaper']['auroraRipple']>;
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
    softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
    typography: { preferVfCjk: true, useLocalFonts: true, monoFamily: 'Maple Mono' },
    wallpaper: {
      source: { kind: 'aurora-ripple' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      ...overrides?.wallpaper,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
        clickRipple: true,
        interactiveHover: true,
        ...overrides?.wallpaper?.auroraRipple,
        ...overrides?.auroraRipple,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
    },
    mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
    i18n: { enabled: false, locale: 'zh-CN', localizeSwarm: true },
    telemetry: { enabled: true, showHomeDashboard: true, showQuotaBar: true },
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

interface RafController {
  readonly pendingCount: () => number;
  readonly now: () => number;
  flushNext(stepMs?: number): number;
  advanceFrames(count: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNowMs = 1000): RafController {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const perfNowSpy = vi.spyOn(performance, 'now');
  let nowMs = initialNowMs;
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  perfNowSpy.mockImplementation(() => nowMs);
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  const flushNext = (stepMs = 16.67): number => {
    if (callbacks.size === 0) return 0;
    nowMs += stepMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(nowMs);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    now: () => nowMs,
    flushNext,
    advanceFrames: (count: number, stepMs = 16.67) => {
      let ran = 0;
      for (let i = 0; i < count && callbacks.size > 0; i += 1) {
        ran += flushNext(stepMs);
      }
      return ran;
    },
    restore: () => {
      callbacks.clear();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      perfNowSpy.mockRestore();
    },
  };
}

type PassKind = 'aurora' | 'halftone-dot' | 'matrix' | 'unknown';

interface RecordedDrawCall {
  readonly pass: PassKind;
  readonly mode: number;
  readonly first: number;
  readonly count: number;
  readonly blendEnabled: boolean;
  readonly blendSrc: number | null;
  readonly blendDst: number | null;
  readonly uniforms: Record<string, number | number[]>;
}

interface NonFiniteUniformRecord {
  readonly pass: PassKind;
  readonly fn: string;
  readonly uniformName: string;
  readonly values: number[];
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedEllipse {
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly rotation: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly kind: 'filled' | 'stroked' | 'pending';
}

interface RecordedFilledPath {
  readonly minY: number;
  readonly maxY: number;
  readonly vertexCount: number;
}

interface Canvas2dCallStats {
  fillRectCalls: number;
  fillRects: RecordedFillRect[];
  fillCalls: number;
  filledPaths: RecordedFilledPath[];
  strokeCalls: number;
  ellipseCalls: number;
  ellipses: RecordedEllipse[];
  arcCalls: number;
  arcs: RecordedArc[];
  moveToCalls: number;
  lineToCalls: number;
  closePathCalls: number;
  fillTextCalls: number;
  createLinearGradientCalls: number;
  createRadialGradientCalls: number;
  getImageDataCalls: number;
  colorStrings: string[];
  nonFiniteArgs: Array<{ fn: string; args: number[] }>;
  badColorStrings: string[];
}

interface InstrumentedEnv {
  readonly glStats: {
    contextsCreated: number;
    shadersCreated: number;
    shadersDeleted: number;
    programsCreated: number;
    programsDeleted: number;
    vaosCreated: number;
    vaosDeleted: number;
    buffersCreated: number;
    buffersDeleted: number;
    bindBufferCalls: number;
    bufferDataCalls: number;
    enableVertexAttribArrayCalls: number;
    vertexAttribPointerCalls: number;
    texturesCreated: number;
    texturesDeleted: number;
    loseContextCalls: number;
    programSourcesByPass: Map<PassKind, string[]>;
    queriedUniformsByPass: Map<PassKind, Set<string>>;
    draws: RecordedDrawCall[];
    nonFiniteUniforms: NonFiniteUniformRecord[];
    lastCellBytes: Uint8Array | null;
  };
  readonly c2dStats: Canvas2dCallStats;
  clearFrameRecords(): void;
  restore(): void;
}

type MinimalCanvas2dOmit =
  | 'ellipse'
  | 'save'
  | 'restore'
  | 'closePath'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'arc'
  | 'beginPath'
  | 'fill'
  | 'setTransform';

function classifyProgramFromSources(sources: string[]): PassKind {
  for (const src of sources) {
    if (src === AURORA_HORIZON_FS) return 'aurora';
    if (src === HALFTONE_DOT_FS) return 'halftone-dot';
    if (src === MATRIX_GLYPH_FS) return 'matrix';
  }
  return 'unknown';
}

function installInstrumentedCanvasEnv(options?: {
  webgl2Enabled?: boolean;
  omitCanvas2dMethods?: readonly MinimalCanvas2dOmit[];
}): InstrumentedEnv {
  const webgl2Enabled = options?.webgl2Enabled ?? true;
  const omitSet = new Set<string>(options?.omitCanvas2dMethods ?? []);
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const c2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

  const glStats = {
    contextsCreated: 0,
    shadersCreated: 0,
    shadersDeleted: 0,
    programsCreated: 0,
    programsDeleted: 0,
    vaosCreated: 0,
    vaosDeleted: 0,
    buffersCreated: 0,
    buffersDeleted: 0,
    bindBufferCalls: 0,
    bufferDataCalls: 0,
    enableVertexAttribArrayCalls: 0,
    vertexAttribPointerCalls: 0,
    texturesCreated: 0,
    texturesDeleted: 0,
    loseContextCalls: 0,
    programSourcesByPass: new Map<PassKind, string[]>(),
    queriedUniformsByPass: new Map<PassKind, Set<string>>(),
    draws: [] as RecordedDrawCall[],
    nonFiniteUniforms: [] as NonFiniteUniformRecord[],
    lastCellBytes: null as Uint8Array | null,
  };

  const c2dStats: Canvas2dCallStats = {
    fillRectCalls: 0,
    fillRects: [],
    fillCalls: 0,
    filledPaths: [],
    strokeCalls: 0,
    ellipseCalls: 0,
    ellipses: [],
    arcCalls: 0,
    arcs: [],
    moveToCalls: 0,
    lineToCalls: 0,
    closePathCalls: 0,
    fillTextCalls: 0,
    createLinearGradientCalls: 0,
    createRadialGradientCalls: 0,
    getImageDataCalls: 0,
    colorStrings: [],
    nonFiniteArgs: [],
    badColorStrings: [],
  };

  const recordNumericArgs = (fn: string, args: number[]) => {
    if (args.some((v) => !Number.isFinite(v))) {
      c2dStats.nonFiniteArgs.push({ fn, args: [...args] });
    }
  };

  const recordColorString = (val: unknown) => {
    if (typeof val !== 'string') return;
    c2dStats.colorStrings.push(val);
    if (/NaN|Infinity|undefined/i.test(val)) {
      c2dStats.badColorStrings.push(val);
    }
  };

  HTMLCanvasElement.prototype.getContext = vi.fn(function (this: HTMLCanvasElement, type: string) {
    const canvas = this;

    if (type === 'webgl2') {
      if (!webgl2Enabled || c2dByCanvas.has(canvas)) return null;
      const existing = glByCanvas.get(canvas);
      if (existing) return existing;

      let idSeq = 1;
      let contextLost = false;
      let blendEnabled = false;
      let blendSrc: number | null = null;
      let blendDst: number | null = null;
      let activeProgram: { id: number; pass: PassKind; sources: string[] } | null = null;

      const shaderSources = new Map<object, string>();
      const liveShaders = new Set<object>();
      const livePrograms = new Set<object>();
      const liveVaos = new Set<object>();
      const liveBuffers = new Set<object>();
      const liveTextures = new Set<object>();
      const uniformsByProgram = new Map<object, Record<string, number | number[]>>();

      const recordUniform = (
        fn: string,
        loc: WebGLUniformLocation | null,
        vals: number[]
      ) => {
        const name = (loc as unknown as { name?: string } | null)?.name ?? '<null>';
        const pass: PassKind = activeProgram?.pass ?? 'unknown';
        if (vals.some((v) => !Number.isFinite(v))) {
          glStats.nonFiniteUniforms.push({ pass, fn, uniformName: name, values: [...vals] });
        }
        if (activeProgram) {
          let map = uniformsByProgram.get(activeProgram);
          if (!map) {
            map = {};
            uniformsByProgram.set(activeProgram, map);
          }
          map[name] = vals.length === 1 ? vals[0] : [...vals];
        }
      };

      const loseExt = {
        loseContext: vi.fn(() => {
          glStats.loseContextCalls += 1;
          contextLost = true;
        }),
      };

      const gl = {
        canvas,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        UNSIGNED_BYTE: 0x1401,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        CLAMP_TO_EDGE: 0x812f,
        UNPACK_ALIGNMENT: 0x0cf5,
        RGBA: 0x1908,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        BLEND: 0x0be2,
        ONE: 1,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        POINTS: 0x0000,
        TRIANGLES: 0x0004,

        isContextLost: vi.fn(() => contextLost),
        getExtension: vi.fn((name: string) => (name === 'WEBGL_lose_context' ? loseExt : null)),

        createShader: vi.fn(() => {
          const s = { kind: 'shader', id: idSeq++ };
          liveShaders.add(s);
          glStats.shadersCreated += 1;
          return s as unknown as WebGLShader;
        }),
        shaderSource: vi.fn((s: WebGLShader, src: string) => {
          shaderSources.set(s as unknown as object, src);
        }),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn((s: WebGLShader | null) => {
          if (s && liveShaders.delete(s as unknown as object)) {
            glStats.shadersDeleted += 1;
          }
        }),

        createProgram: vi.fn(() => {
          const p = { id: idSeq++, pass: 'unknown' as PassKind, sources: [] as string[] };
          livePrograms.add(p);
          glStats.programsCreated += 1;
          return p as unknown as WebGLProgram;
        }),
        attachShader: vi.fn((p: WebGLProgram, s: WebGLShader) => {
          const prog = p as unknown as { id: number; pass: PassKind; sources: string[] };
          const src = shaderSources.get(s as unknown as object);
          if (src) prog.sources.push(src);
        }),
        linkProgram: vi.fn((p: WebGLProgram) => {
          const prog = p as unknown as { id: number; pass: PassKind; sources: string[] };
          prog.pass = classifyProgramFromSources(prog.sources);
          glStats.programSourcesByPass.set(prog.pass, [...prog.sources]);
        }),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn((p: WebGLProgram | null) => {
          if (p && livePrograms.delete(p as unknown as object)) {
            glStats.programsDeleted += 1;
          }
        }),
        useProgram: vi.fn((p: WebGLProgram | null) => {
          activeProgram = p as unknown as { id: number; pass: PassKind; sources: string[] } | null;
        }),

        createVertexArray: vi.fn(() => {
          const v = { kind: 'vao', id: idSeq++ };
          liveVaos.add(v);
          glStats.vaosCreated += 1;
          return v as unknown as WebGLVertexArrayObject;
        }),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn((v: WebGLVertexArrayObject | null) => {
          if (v && liveVaos.delete(v as unknown as object)) glStats.vaosDeleted += 1;
        }),

        createBuffer: vi.fn(() => {
          const b = { kind: 'buf', id: idSeq++ };
          liveBuffers.add(b);
          glStats.buffersCreated += 1;
          return b as unknown as WebGLBuffer;
        }),
        bindBuffer: vi.fn(() => {
          glStats.bindBufferCalls += 1;
        }),
        bufferData: vi.fn(() => {
          glStats.bufferDataCalls += 1;
        }),
        deleteBuffer: vi.fn((b: WebGLBuffer | null) => {
          if (b && liveBuffers.delete(b as unknown as object)) glStats.buffersDeleted += 1;
        }),

        enableVertexAttribArray: vi.fn(() => {
          glStats.enableVertexAttribArrayCalls += 1;
        }),
        vertexAttribPointer: vi.fn(() => {
          glStats.vertexAttribPointerCalls += 1;
        }),

        createTexture: vi.fn(() => {
          const t = { kind: 'tex', id: idSeq++ };
          liveTextures.add(t);
          glStats.texturesCreated += 1;
          return t as unknown as WebGLTexture;
        }),
        activeTexture: vi.fn(),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        pixelStorei: vi.fn(),
        texImage2D: vi.fn((...args: unknown[]) => {
          const data = args.length >= 9 ? args[8] : null;
          if (data instanceof Uint8Array) {
            glStats.lastCellBytes = new Uint8Array(data);
          }
        }),
        texSubImage2D: vi.fn((...args: unknown[]) => {
          const data = args.length >= 9 ? args[8] : null;
          if (data instanceof Uint8Array) {
            glStats.lastCellBytes = new Uint8Array(data);
          }
        }),
        deleteTexture: vi.fn((t: WebGLTexture | null) => {
          if (t && liveTextures.delete(t as unknown as object)) glStats.texturesDeleted += 1;
        }),

        getUniformLocation: vi.fn((p: WebGLProgram, name: string) => {
          const prog = p as unknown as { pass: PassKind };
          let set = glStats.queriedUniformsByPass.get(prog.pass);
          if (!set) {
            set = new Set<string>();
            glStats.queriedUniformsByPass.set(prog.pass, set);
          }
          set.add(name);
          return { id: idSeq++, name } as unknown as WebGLUniformLocation;
        }),
        uniform1i: vi.fn((loc: WebGLUniformLocation | null, v: number) =>
          recordUniform('uniform1i', loc, [v])
        ),
        uniform1f: vi.fn((loc: WebGLUniformLocation | null, v: number) =>
          recordUniform('uniform1f', loc, [v])
        ),
        uniform2f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number) =>
          recordUniform('uniform2f', loc, [x, y])
        ),
        uniform3f: vi.fn((loc: WebGLUniformLocation | null, x: number, y: number, z: number) =>
          recordUniform('uniform3f', loc, [x, y, z])
        ),
        uniform3fv: vi.fn((loc: WebGLUniformLocation | null, arr: Float32List) =>
          recordUniform('uniform3fv', loc, Array.from(arr))
        ),
        uniform4fv: vi.fn((loc: WebGLUniformLocation | null, arr: Float32List) =>
          recordUniform('uniform4fv', loc, Array.from(arr))
        ),

        viewport: vi.fn(),
        enable: vi.fn((cap: number) => {
          if (cap === 0x0be2) blendEnabled = true;
        }),
        disable: vi.fn((cap: number) => {
          if (cap === 0x0be2) blendEnabled = false;
        }),
        blendFunc: vi.fn((src: number, dst: number) => {
          blendSrc = src;
          blendDst = dst;
        }),
        drawArrays: vi.fn((mode: number, first: number, count: number) => {
          const pass: PassKind = activeProgram?.pass ?? 'unknown';
          const snapshot = activeProgram ? { ...(uniformsByProgram.get(activeProgram) ?? {}) } : {};
          glStats.draws.push({
            pass,
            mode,
            first,
            count,
            blendEnabled,
            blendSrc,
            blendDst,
            uniforms: snapshot,
          });
        }),
      } as unknown as WebGL2RenderingContext;

      glByCanvas.set(canvas, gl);
      glStats.contextsCreated += 1;
      return gl;
    }

    if (type === '2d') {
      if (glByCanvas.has(canvas)) return null;
      const existing = c2dByCanvas.get(canvas);
      if (existing) return existing;

      const makeGrad = () => ({
        addColorStop: vi.fn((offset: number, color: string) => {
          recordNumericArgs('addColorStop', [offset]);
          recordColorString(color);
        }),
      });

      let _fillStyle: unknown = '';
      let _strokeStyle: unknown = '';
      let pendingArcIndex: number | null = null;
      let currentPathYs: number[] = [];

      const ctx2d: Record<string, unknown> = {
        canvas,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        lineWidth: 1,
        font: '',
        textAlign: 'start',
        textBaseline: 'alphabetic',
        get fillStyle() {
          return _fillStyle;
        },
        set fillStyle(v: unknown) {
          _fillStyle = v;
          recordColorString(v);
        },
        get strokeStyle() {
          return _strokeStyle;
        },
        set strokeStyle(v: unknown) {
          _strokeStyle = v;
          recordColorString(v);
        },
        clearRect: vi.fn((x: number, y: number, w: number, h: number) => {
          recordNumericArgs('clearRect', [x, y, w, h]);
        }),
        fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
          c2dStats.fillRectCalls += 1;
          c2dStats.fillRects.push({ x, y, w, h });
          recordNumericArgs('fillRect', [x, y, w, h]);
        }),
        fillText: vi.fn((_text: string, x: number, y: number) => {
          c2dStats.fillTextCalls += 1;
          recordNumericArgs('fillText', [x, y]);
        }),
        createLinearGradient: vi.fn((x0: number, y0: number, x1: number, y1: number) => {
          c2dStats.createLinearGradientCalls += 1;
          recordNumericArgs('createLinearGradient', [x0, y0, x1, y1]);
          return makeGrad();
        }),
        createRadialGradient: vi.fn(
          (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
            c2dStats.createRadialGradientCalls += 1;
            recordNumericArgs('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
            return makeGrad();
          }
        ),
        getImageData: vi.fn(() => {
          c2dStats.getImageDataCalls += 1;
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      };

      const optionalMethods: Record<MinimalCanvas2dOmit, unknown> = {
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn((a: number, b: number, c: number, d: number, e: number, f: number) => {
          recordNumericArgs('setTransform', [a, b, c, d, e, f]);
        }),
        beginPath: vi.fn(() => {
          pendingArcIndex = null;
          currentPathYs = [];
        }),
        closePath: vi.fn(() => {
          c2dStats.closePathCalls += 1;
        }),
        moveTo: vi.fn((x: number, y: number) => {
          c2dStats.moveToCalls += 1;
          currentPathYs.push(y);
          recordNumericArgs('moveTo', [x, y]);
        }),
        lineTo: vi.fn((x: number, y: number) => {
          c2dStats.lineToCalls += 1;
          currentPathYs.push(y);
          recordNumericArgs('lineTo', [x, y]);
        }),
        ellipse: vi.fn(
          (
            x: number,
            y: number,
            rx: number,
            ry: number,
            rotation: number,
            startAngle: number,
            endAngle: number
          ) => {
            c2dStats.ellipseCalls += 1;
            c2dStats.ellipses.push({ x, y, rx, ry, rotation, startAngle, endAngle });
            recordNumericArgs('ellipse', [x, y, rx, ry, rotation, startAngle, endAngle]);
          }
        ),
        arc: vi.fn((x: number, y: number, r: number, startAngle: number, endAngle: number) => {
          c2dStats.arcCalls += 1;
          pendingArcIndex = c2dStats.arcs.length;
          c2dStats.arcs.push({ x, y, r, startAngle, endAngle, kind: 'pending' });
          recordNumericArgs('arc', [x, y, r, startAngle, endAngle]);
        }),
        fill: vi.fn(() => {
          c2dStats.fillCalls += 1;
          if (currentPathYs.length > 0) {
            let minY = Number.POSITIVE_INFINITY;
            let maxY = Number.NEGATIVE_INFINITY;
            for (const py of currentPathYs) {
              if (py < minY) minY = py;
              if (py > maxY) maxY = py;
            }
            c2dStats.filledPaths.push({ minY, maxY, vertexCount: currentPathYs.length });
          }
          if (pendingArcIndex !== null && c2dStats.arcs[pendingArcIndex]) {
            c2dStats.arcs[pendingArcIndex] = {
              ...c2dStats.arcs[pendingArcIndex],
              kind: 'filled',
            };
            pendingArcIndex = null;
          }
        }),
        stroke: vi.fn(() => {
          c2dStats.strokeCalls += 1;
          if (pendingArcIndex !== null && c2dStats.arcs[pendingArcIndex]) {
            c2dStats.arcs[pendingArcIndex] = {
              ...c2dStats.arcs[pendingArcIndex],
              kind: 'stroked',
            };
            pendingArcIndex = null;
          }
        }),
      };

      for (const [name, impl] of Object.entries(optionalMethods)) {
        if (!omitSet.has(name)) {
          ctx2d[name] = impl;
        }
      }

      const typed = ctx2d as unknown as CanvasRenderingContext2D;
      c2dByCanvas.set(canvas, typed);
      return typed;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    glStats,
    c2dStats,
    clearFrameRecords() {
      glStats.draws.length = 0;
      glStats.nonFiniteUniforms.length = 0;
      c2dStats.fillRectCalls = 0;
      c2dStats.fillRects.length = 0;
      c2dStats.fillCalls = 0;
      c2dStats.filledPaths.length = 0;
      c2dStats.strokeCalls = 0;
      c2dStats.ellipseCalls = 0;
      c2dStats.ellipses.length = 0;
      c2dStats.arcCalls = 0;
      c2dStats.arcs.length = 0;
      c2dStats.moveToCalls = 0;
      c2dStats.lineToCalls = 0;
      c2dStats.closePathCalls = 0;
      c2dStats.fillTextCalls = 0;
      c2dStats.createLinearGradientCalls = 0;
      c2dStats.createRadialGradientCalls = 0;
      c2dStats.colorStrings.length = 0;
      c2dStats.nonFiniteArgs.length = 0;
      c2dStats.badColorStrings.length = 0;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    },
  };
}

function makeDirectFrameInput(overrides?: Partial<AuroraFrameInput>): AuroraFrameInput {
  const cols = overrides?.gridCols ?? 8;
  const rows = overrides?.gridRows ?? 4;
  const cellData = overrides?.cellData ?? new Uint8Array(cols * rows * 4);
  if (!overrides?.cellData && cols > 0 && rows > 0) {
    // Populate one visible cell so Pass 3 exercises glyph rendering.
    cellData[0] = 5;
    cellData[1] = 180;
    cellData[2] = 90;
    cellData[3] = 40;
  }
  return {
    widthPx: 1280,
    heightPx: 720,
    dpr: 1,
    timeSec: 12.5,
    pointerX: 0.5,
    pointerY: 0.5,
    pointerStrength: 0.5,
    colors: resolveAuroraColors('prism', 'Maple Mono', document.documentElement, 'dark'),
    auroraIntensity: 0.3,
    dotWaveIntensity: 0.35,
    matrixOpacity: 0.4,
    edgeAurora: true,
    impulses: [],
    gridCols: cols,
    gridRows: rows,
    cellWidthCss: MATRIX_CONSTANTS.cellWidth,
    cellHeightCss: MATRIX_CONSTANTS.cellHeight,
    cellData,
    cellDataDirty: true,
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Adversarial Test Suites
// ─────────────────────────────────────────────────────────────────────────────

describe('Plane-0 AuroraRipple Optical Field — Clean-Context Adversarial Suite', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-apogee-scheme');
    document.documentElement.removeAttribute('data-apogee-color-theme');
  });

  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-apogee-scheme');
    document.documentElement.removeAttribute('data-apogee-color-theme');
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // VECTOR 1: GLSL ES 3.00 Structural Safety, Dead-Code Removal & Uniform Bijection
  // ===========================================================================
  describe('1. GLSL ES 3.00 Structural Safety, Dead-Code Removal & Uniform Bijection', () => {
    const ALL_SHADERS = [
      { name: 'FULLSCREEN_TRIANGLE_VS', src: FULLSCREEN_TRIANGLE_VS, stage: 'vs' as const },
      { name: 'AURORA_HORIZON_FS', src: AURORA_HORIZON_FS, stage: 'fs' as const },
      { name: 'HALFTONE_DOT_FS', src: HALFTONE_DOT_FS, stage: 'fs' as const },
      { name: 'MATRIX_GLYPH_FS', src: MATRIX_GLYPH_FS, stage: 'fs' as const },
    ];

    it('permanently removes DOT_WAVE_VS, DOT_WAVE_FS, and SPINDLE_LATTICE_FS exports and enforces ES 3.00 headers, balanced delimiters, zero legacy 1.00 tokens, and zero gl_PointSize/gl_PointCoord across all 4 shaders', () => {
      // Legacy dead-code exports must be permanently absent from shaders.ts module surface.
      expect('DOT_WAVE_VS' in shaderExports).toBe(false);
      expect('DOT_WAVE_FS' in shaderExports).toBe(false);
      expect('SPINDLE_LATTICE_FS' in shaderExports).toBe(false);
      expect(Object.keys(shaderExports).sort()).toEqual([
        'AURORA_HORIZON_FS',
        'FULLSCREEN_TRIANGLE_VS',
        'HALFTONE_DOT_FS',
        'MATRIX_GLYPH_FS',
      ]);

      for (const shader of ALL_SHADERS) {
        expect(
          shader.src.startsWith('#version 300 es\n'),
          `${shader.name} missing #version 300 es header`
        ).toBe(true);

        const balance = checkBalancedDelimiters(shader.src);
        expect(balance.balanced, `${shader.name}: ${balance.detail}`).toBe(true);

        const clean = stripGlslComments(shader.src);
        expect(clean, `${shader.name} missing void main()`).toMatch(/\bvoid\s+main\s*\(\s*\)\s*\{/);

        // Legacy GLSL 1.00 forbidden tokens
        expect(clean, `${shader.name} uses legacy gl_FragColor`).not.toMatch(/\bgl_FragColor\b/);
        expect(clean, `${shader.name} uses legacy attribute`).not.toMatch(/\battribute\s+/);
        expect(clean, `${shader.name} uses legacy varying`).not.toMatch(/\bvarying\s+/);
        expect(clean, `${shader.name} uses legacy texture2D`).not.toMatch(/\btexture2D\s*\(/);

        // Permanently forbidden 3D point-sprite / vertex-attribute tokens
        expect(clean, `${shader.name} must never reference gl_PointSize`).not.toMatch(
          /\bgl_PointSize\b/
        );
        expect(clean, `${shader.name} must never reference gl_PointCoord`).not.toMatch(
          /\bgl_PointCoord\b/
        );
        expect(clean, `${shader.name} must never declare vertex attribute inputs`).not.toMatch(
          /\blayout\s*\(\s*location\s*=/
        );
        expect(clean, `${shader.name} must never contain 3D perspective wz projection`).not.toMatch(
          /\bwz\b/
        );

        if (shader.stage === 'fs') {
          expect(clean, `${shader.name} missing precision highp float`).toMatch(
            /\bprecision\s+highp\s+float\s*;/
          );
          expect(clean, `${shader.name} missing out vec4 fragColor`).toMatch(
            /\bout\s+vec4\s+fragColor\s*;/
          );
        }
      }
    });

    it('maintains an exact 1:1 uniform bijection between all 4 shaders and createWebGL2AuroraRenderer getUniformLocation calls with zero dead uniforms (uDotMode permanently absent; uAuroraIntensity on Pass 2; uEdgeAurora on Pass 1 & 3 ONLY)', () => {
      const expectedPass1Uniforms = [
        'uResolution',
        'uTime',
        'uAuroraIntensity',
        'uEdgeAurora',
        'uIsLight',
        'uPointer',
        'uPointerStrength',
        'uBgTop',
        'uBgBottom',
        'uAuroraPrimary',
        'uAuroraSecondary',
        'uAuroraCore',
        'uSpectrum',
        'uSpectrumFlow',
        'uImpulses',
      ];
      const expectedPass2Uniforms = [
        'uResolution',
        'uDpr',
        'uTime',
        'uDotWaveIntensity',
        'uAuroraIntensity',
        'uIsLight',
        'uPointer',
        'uPointerStrength',
        'uDotShadow',
        'uDotCrest',
        'uAuroraCore',
        'uSpectrum',
        'uSpectrumFlow',
        'uImpulses',
      ];
      const expectedPass3Uniforms = [
        'uCells',
        'uAtlas',
        'uSize',
        'uGrid',
        'uCellPixels',
        'uAtlasCell',
        'uGlyphCount',
        'uAuroraIntensity',
        'uEdgeAurora',
        'uTime',
        'uIsLight',
        'uPointer',
        'uPointerStrength',
        'uGlyphInk',
        'uGlyphWave',
        'uAuroraCore',
        'uSpectrum',
        'uSpectrumFlow',
      ];

      const checkUniforms = (shaderName: string, src: string, expectedNames: string[]) => {
        const parsed = parseGlslUniforms(src);
        const names = parsed.map((u) => u.name);
        expect(new Set(names), `${shaderName} uniform set mismatch`).toEqual(new Set(expectedNames));
        expect(names.length, `${shaderName} contains duplicate uniform declarations`).toBe(
          expectedNames.length
        );

        // Every declared uniform MUST be actively referenced in executable code (zero dead uniforms).
        const clean = stripGlslComments(src);
        const bodyWithoutDecls = clean.replace(
          /\buniform\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+\w+(?:\s*\[\s*\d+\s*\])?\s*;/g,
          ''
        );
        for (const u of parsed) {
          expect(
            new RegExp(`\\b${u.name}\\b`).test(bodyWithoutDecls),
            `${shaderName} declares unused dead uniform '${u.name}'`
          ).toBe(true);
        }

        // Verify fixed array sizes.
        const spec = parsed.find((u) => u.name === 'uSpectrum');
        if (spec) expect(spec.arrayLen, `${shaderName} uSpectrum length`).toBe(6);
        const imp = parsed.find((u) => u.name === 'uImpulses');
        if (imp) expect(imp.arrayLen, `${shaderName} uImpulses length`).toBe(4);
      };

      expect(parseGlslUniforms(FULLSCREEN_TRIANGLE_VS)).toHaveLength(0);
      checkUniforms('AURORA_HORIZON_FS', AURORA_HORIZON_FS, expectedPass1Uniforms);
      checkUniforms('HALFTONE_DOT_FS', HALFTONE_DOT_FS, expectedPass2Uniforms);
      checkUniforms('MATRIX_GLYPH_FS', MATRIX_GLYPH_FS, expectedPass3Uniforms);
      // Pass 2 (HALFTONE_DOT_FS) is strictly bottom-hero-only and MUST NOT declare or reference uEdgeAurora.
      expect(stripGlslComments(HALFTONE_DOT_FS)).not.toMatch(/\buEdgeAurora\b/);
      // uDotMode, sdSpindle, spindle, and circle dead code MUST be permanently absent from ALL shaders.
      for (const shader of ALL_SHADERS) {
        const clean = stripGlslComments(shader.src);
        expect(clean, `${shader.name} must not reference removed uDotMode`).not.toMatch(/\buDotMode\b/);
        expect(clean, `${shader.name} must not contain removed sdSpindle`).not.toMatch(/\bsdSpindle\b/);
        expect(clean, `${shader.name} must not contain removed spindle branch`).not.toMatch(/\bspindle\b/i);
        expect(clean, `${shader.name} must not contain removed circle branch`).not.toMatch(/\bcircle\b/i);
      }

      // Black-box cross-check against createWebGL2AuroraRenderer's linked programs & uniform lookups.
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      try {
        const canvas = document.createElement('canvas');
        const renderer = createWebGL2AuroraRenderer(canvas);
        expect(renderer).not.toBeNull();

        const normalizeLookups = (pass: PassKind): Set<string> =>
          new Set(
            Array.from(env.glStats.queriedUniformsByPass.get(pass) ?? []).map((n) =>
              n.replace(/\[0\]$/, '')
            )
          );

        expect(normalizeLookups('aurora')).toEqual(new Set(expectedPass1Uniforms));
        expect(normalizeLookups('halftone-dot')).toEqual(new Set(expectedPass2Uniforms));
        expect(normalizeLookups('halftone-dot').has('uEdgeAurora')).toBe(false);
        expect(normalizeLookups('halftone-dot').has('uDotMode')).toBe(false);
        expect(normalizeLookups('aurora').has('uDotMode')).toBe(false);
        expect(normalizeLookups('matrix').has('uDotMode')).toBe(false);
        expect(normalizeLookups('halftone-dot').has('uAuroraIntensity')).toBe(true);
        expect(normalizeLookups('matrix')).toEqual(new Set(expectedPass3Uniforms));

        // All 3 passes MUST link against FULLSCREEN_TRIANGLE_VS (zero custom vertex shaders).
        for (const pass of ['aurora', 'halftone-dot', 'matrix'] as const) {
          const sources = env.glStats.programSourcesByPass.get(pass) ?? [];
          expect(sources, `Pass '${pass}' must pair FULLSCREEN_TRIANGLE_VS + FS`).toHaveLength(2);
          expect(sources[0]).toBe(FULLSCREEN_TRIANGLE_VS);
        }

        renderer?.dispose();
      } finally {
        env.restore();
      }
    });

    it('contains ZERO unsafe pow(), sqrt(), log(), or 2-arg atan() calls across all 4 shaders (GLSL ES 3.00 §8.2 UB guard)', () => {
      const unsafeCalls: string[] = [];
      for (const shader of ALL_SHADERS) {
        for (const call of extractPowCalls(shader.src)) {
          const safeStrictBase = isProvablyStrictlyPositiveExpr(call.base);
          const safeNonNegBaseWithPosExp =
            isProvablyNonNegativeExpr(call.base) && isProvablyStrictlyPositiveExpr(call.exponent);
          if (!safeStrictBase && !safeNonNegBaseWithPosExp) {
            unsafeCalls.push(`${shader.name} pow: ${call.full}`);
          }
        }
        for (const call of extractUnaryCalls(shader.src, 'sqrt')) {
          if (!isProvablyNonNegativeExpr(call.arg)) {
            unsafeCalls.push(`${shader.name} sqrt: ${call.full}`);
          }
        }
        for (const call of extractUnaryCalls(shader.src, 'log')) {
          if (!isProvablyStrictlyPositiveExpr(call.arg)) {
            unsafeCalls.push(`${shader.name} log: ${call.full}`);
          }
        }
        for (const call of extractBinaryCalls(shader.src, 'atan')) {
          if (!isProvablyStrictlyPositiveExpr(call.second)) {
            unsafeCalls.push(`${shader.name} atan2: ${call.full}`);
          }
        }
      }
      expect(
        unsafeCalls,
        `Unsafe pow()/sqrt()/log()/atan() calls with UB-prone arguments:\n${unsafeCalls.join('\n')}`
      ).toEqual([]);
    });

    it('enforces safe denominator guards, bounded periodic mod() wrapping (geometry, spectrum & riseMod), negative impulse age clamping, tone mapping, and 3-channel TPDF dithering', () => {
      const pass1 = stripGlslComments(AURORA_HORIZON_FS);
      const pass2 = stripGlslComments(HALFTONE_DOT_FS);
      const pass3 = stripGlslComments(MATRIX_GLYPH_FS);

      // Pass 1 safe denominators & guards
      expect(pass1).toMatch(/max\s*\(\s*uResolution\s*,\s*vec2\s*\(\s*1\.0\s*\)\s*\)/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*localReach\s*,/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*hSpread\s*,/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*dist\s*,/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*luma\s*,/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*maxCh\s*,/);
      expect(pass1).toMatch(/\/\s*max\s*\(\s*totalEnergy\s*,/);
      expect(pass1).toMatch(/float\s+age\s*=\s*max\s*\(\s*imp\.z\s*,\s*0\.0\s*\)/);

      // Pass 2 safe denominators & guards (resolution, DPR, conformal denom, log, pointer scale, impulse age)
      expect(pass2).toMatch(/max\s*\(\s*uResolution\s*,\s*vec2\s*\(\s*1\.0\s*\)\s*\)/);
      expect(pass2).toMatch(/max\s*\(\s*uDpr\s*,\s*1\.0\s*\)/);
      expect(pass2).toMatch(/float\s+denom\s*=\s*max\s*\(\s*d\s*\+\s*y\s*,\s*0\.05\s*\)/);
      expect(pass2).toMatch(/log\s*\(\s*max\s*\(\s*denom\s*\/\s*k\s*,\s*1e-4\s*\)\s*\)/);
      expect(pass2).toMatch(/\/\s*max\s*\(\s*cssSize\.y\s*,\s*1\.0\s*\)/);
      expect(pass2).toMatch(/\/\s*max\s*\(\s*dist\s*,/);
      expect(pass2).toMatch(/float\s+age\s*=\s*max\s*\(\s*imp\.z\s*,\s*0\.0\s*\)/);
      // Removed multi-mode / 3x3 neighbor dead code must not linger in Pass 2
      expect(pass2).not.toMatch(/\buDotMode\b/);
      expect(pass2).not.toMatch(/\bsdSpindle\b/);
      expect(pass2).not.toMatch(/\bTILT_RAD\b/);

      // Pass 3 safe resolution guard
      expect(pass3).toMatch(/max\s*\(\s*uSize\s*,\s*vec2\s*\(\s*1\.0\s*\)\s*\)/);

      // Bounded periodic mod() time wrapping for BOTH geometry and spectral clocks in ALL 3 passes
      for (const [label, src] of [
        ['Pass 1', pass1],
        ['Pass 2', pass2],
        ['Pass 3', pass3],
      ] as const) {
        expect(src, `${label} must wrap geometry clock via mod()`).toMatch(
          /\bfloat\s+wrapAuroraTime\s*\([^)]*\)\s*\{\s*return\s+mod\s*\(/
        );
        expect(src, `${label} must wrap spectral clock via mod()`).toMatch(
          /\bfloat\s+wrapSpectrumTime\s*\([^)]*\)\s*\{\s*return\s+mod\s*\(/
        );
        expect(src, `${label} main() must call wrapAuroraTime(uTime)`).toMatch(
          /wrapAuroraTime\s*\(\s*uTime\s*\)/
        );
        expect(src, `${label} main() must call wrapSpectrumTime(uTime)`).toMatch(
          /wrapSpectrumTime\s*\(\s*uTime\s*\)/
        );
      }

      // Pass 2 upward evaporation drift MUST wrap modulo cell height (`riseMod`) to prevent float32 phase collapse.
      expect(pass2).toMatch(/float\s+riseMod\s*=\s*mod\s*\(\s*t\s*\*\s*RISE_SPEED\s*,\s*cell\s*\)\s*;/);

      // Pass 1 dark filmic shoulder + max-channel hue-lock rolloff + archival light tone mapping + 3-channel TPDF dithering
      expect(pass1).toMatch(/if\s*\(\s*uIsLight\s*>\s*0\.5\s*\)/);
      expect(pass1).toMatch(/mappedLuma\s*=\s*luma\s*\/\s*\(\s*1\.0\s*\+\s*luma\s*\*/);
      expect(pass1).toMatch(/tanh\s*\(\s*\(\s*maxCh\s*-/);
      expect(pass1).toMatch(/vec3\s+n1\s*=\s*vec3\s*\(\s*hash21/);
      expect(pass1).toMatch(/vec3\s+n2\s*=\s*vec3\s*\(\s*hash21/);
      expect(pass1).toMatch(/\(\s*n1\s*-\s*n2\s*\)\s*\/\s*255\.0/);
      expect(pass1).toMatch(
        /fragColor\s*=\s*vec4\s*\(\s*clamp\s*\(\s*srgb\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*,\s*1\.0\s*\)/
      );
    });

    it('shares byte-identical fBm bottom aurora, color ramp, perimeter & click helpers across Passes 1–3, enforces single-eval conformal perspective halftone (zero 3x3 loops, zero uDotMode/sdSpindle) + band-pass + sqrt(auroraAlpha) zero-orphan + nyquistFade in Pass 2, and enforces 30% top reach + uEdgeAurora gating', () => {
      const sharedAcrossAll3: Array<{ label: string; header: RegExp }> = [
        { label: 'safePow', header: /\bfloat\s+safePow\s*\(/ },
        { label: 'srgbToLin', header: /\bvec3\s+srgbToLin\s*\(/ },
        { label: 'linToSrgb', header: /\bvec3\s+linToSrgb\s*\(/ },
        { label: 'sampleSpectrumLin', header: /\bvec3\s+sampleSpectrumLin\s*\(/ },
        { label: 'sampleSpectrumSrgb', header: /\bvec3\s+sampleSpectrumSrgb\s*\(/ },
        { label: 'struct BottomAuroraField', header: /\bstruct\s+BottomAuroraField\b/ },
        { label: 'struct PerimeterAuroraField', header: /\bstruct\s+PerimeterAuroraField\b/ },
        { label: 'wrapAuroraTime', header: /\bfloat\s+wrapAuroraTime\s*\(/ },
        { label: 'wrapSpectrumTime', header: /\bfloat\s+wrapSpectrumTime\s*\(/ },
        { label: 'hash21', header: /\bfloat\s+hash21\s*\(/ },
        { label: 'valueNoise', header: /\bfloat\s+valueNoise\s*\(/ },
        { label: 'fbm3', header: /\bfloat\s+fbm3\s*\(/ },
        { label: 'fbm4', header: /\bfloat\s+fbm4\s*\(/ },
        { label: 'evalPointerDraft', header: /\bvec2\s+evalPointerDraft\s*\(/ },
        { label: 'evalBottomAuroraField', header: /\bBottomAuroraField\s+evalBottomAuroraField\s*\(/ },
        { label: 'evalAuroraColorLin', header: /\bvec3\s+evalAuroraColorLin\s*\(/ },
        { label: 'evalPerimeterAuroras', header: /\bPerimeterAuroraField\s+evalPerimeterAuroras\s*\(/ },
      ];

      for (const sym of sharedAcrossAll3) {
        const b1 = extractGlslBlock(AURORA_HORIZON_FS, sym.header);
        const b2 = extractGlslBlock(HALFTONE_DOT_FS, sym.header);
        const b3 = extractGlslBlock(MATRIX_GLYPH_FS, sym.header);
        expect(b1, `AURORA_HORIZON_FS missing ${sym.label}`).not.toBeNull();
        expect(b2, `HALFTONE_DOT_FS missing ${sym.label}`).not.toBeNull();
        expect(b3, `MATRIX_GLYPH_FS missing ${sym.label}`).not.toBeNull();
        expect(b2, `Pass 1 & Pass 2 diverged on ${sym.label}`).toBe(b1);
        expect(b3, `Pass 1 & Pass 3 diverged on ${sym.label}`).toBe(b1);
      }

      // Pass 1 & Pass 2 must share byte-identical click refraction helpers.
      for (const sym of [
        { label: 'struct ClickField', header: /\bstruct\s+ClickField\b/ },
        { label: 'evalClickRefraction', header: /\bClickField\s+evalClickRefraction\s*\(/ },
      ]) {
        const b1 = extractGlslBlock(AURORA_HORIZON_FS, sym.header);
        const b2 = extractGlslBlock(HALFTONE_DOT_FS, sym.header);
        expect(b1, `AURORA_HORIZON_FS missing ${sym.label}`).not.toBeNull();
        expect(b2, `HALFTONE_DOT_FS missing ${sym.label}`).not.toBeNull();
        expect(b2, `Pass 1 & Pass 2 diverged on ${sym.label}`).toBe(b1);
      }

      const p1Main = extractGlslBlock(AURORA_HORIZON_FS, /\bvoid\s+main\s*\(\s*\)/) ?? '';
      const p2Main = extractGlslBlock(HALFTONE_DOT_FS, /\bvoid\s+main\s*\(\s*\)/) ?? '';
      const p3Main = extractGlslBlock(MATRIX_GLYPH_FS, /\bvoid\s+main\s*\(\s*\)/) ?? '';

      // Pass 1 evaluates shared fBm bottom aurora + 3-zone color ramp + toggleable Top/Left perimeter + click refraction
      expect(p1Main).toContain('evalClickRefraction(');
      expect(p1Main).toContain('evalBottomAuroraField(');
      expect(p1Main).toContain('evalAuroraColorLin(');
      expect(p1Main).toContain('evalPerimeterAuroras(');
      expect(p1Main).toContain('perim.topVeil');
      expect(p1Main).toContain('perim.topCaustic');
      expect(p1Main).toContain('perim.leftVeil');
      expect(p1Main).toContain('perim.leftCaustic');

      // Shared bottom fBm field uses rotated fBm3/fbm4, 0.261 base reach (+20% trough floor, ~0.33 peak), and unified Chapman volumetric radiance
      const bottomStruct =
        extractGlslBlock(AURORA_HORIZON_FS, /\bstruct\s+BottomAuroraField\b/) ?? '';
      expect(bottomStruct).toMatch(/\bfloat\s+density\s*;/);
      expect(bottomStruct).toMatch(/\bfloat\s+radiance\s*;/);
      expect(bottomStruct).toMatch(/\bfloat\s+crestSignal\s*;/);
      expect(bottomStruct).toMatch(/\bfloat\s+curtainRibbon\s*;/);
      expect(bottomStruct).toMatch(/\bfloat\s+warp\s*;/);
      expect(bottomStruct).toMatch(/\bfloat\s+specPhase\s*;/);
      expect(bottomStruct).not.toMatch(/\bcausticBand\b/);

      const bottomFieldFn =
        extractGlslBlock(AURORA_HORIZON_FS, /\bBottomAuroraField\s+evalBottomAuroraField\s*\(/) ?? '';
      expect(bottomFieldFn).toContain('fbm3(');
      expect(bottomFieldFn).toContain('fbm4(');
      expect(bottomFieldFn).toMatch(/float\s+reachScale\s*=\s*0\.261\s*;/);
      expect(bottomFieldFn).toMatch(/f\.density\s*=\s*D\s*;/);
      expect(bottomFieldFn).toMatch(/f\.radiance\s*=\s*radiance\s*;/);

      // All 3 fragment passes consume unified field.radiance (and Pass 2 preserves field.density for BAND_LOW / zero-orphan)
      expect(p1Main).toContain('field.radiance');
      expect(p2Main).toContain('field.density');
      expect(p2Main).toContain('field.radiance');
      expect(p3Main).toContain('field.radiance');

      // Permanently ban pasted-on secondary caustic overlay stripe identifiers across ALL 4 shaders
      for (const shader of ALL_SHADERS) {
        const clean = stripGlslComments(shader.src);
        for (const forbidden of [
          'causticBand',
          'causticY',
          'causticSpecLin',
          'causticLightTint',
        ] as const) {
          expect(
            clean,
            `${shader.name} must permanently remove secondary caustic overlay symbol '${forbidden}'`
          ).not.toMatch(new RegExp(`\\b${forbidden}\\b`));
        }
      }

      // Pass 2 strictly bottom-hero-only, single-eval conformal perspective lattice (zero sdSpindle / uDotMode / 3x3 loops)
      expect(extractGlslBlock(HALFTONE_DOT_FS, /\bfloat\s+sdSpindle\s*\(/)).toBeNull();
      expect(p2Main).not.toMatch(/\bfor\s*\(/);
      expect(p2Main).not.toMatch(/\buDotMode\b/);
      expect(p2Main).not.toMatch(/\bsdSpindle\b/);
      expect(p2Main).not.toMatch(/\bspindle\b/i);
      expect(p2Main).not.toMatch(/\bcircle\b/i);

      expect(p2Main).toMatch(/if\s*\(\s*dotInt\s*<=\s*0\.001\s*\|\|\s*auroraInt\s*<=\s*0\.001\s*\)\s*discard\s*;/);
      const discardMatch = /if\s*\(\s*uv\.y\s*>\s*(0\.\d+)\s*\)\s*discard\s*;/.exec(p2Main);
      expect(discardMatch, 'HALFTONE_DOT_FS must early-discard fragments above bottom aurora').not.toBeNull();
      expect(Number(discardMatch![1])).toBeCloseTo(0.45, 5);
      expect(p2Main).toContain('evalClickRefraction(');
      expect(p2Main).toContain('evalBottomAuroraField(');
      expect(p2Main).not.toContain('evalPerimeterAuroras(');

      // Stage B upper density cutoff + organic wavy lower boundary + crestMod + early-out short-circuit
      expect(p2Main).toMatch(/const\s+float\s+BAND_LOW\s*=\s*0\.07\s*;/);
      expect(p2Main).toMatch(/float\s+lowerEdgeY\s*=\s*clamp\s*\(/);
      expect(p2Main).toMatch(/float\s+bandFall\s*=\s*smoothstep\s*\(\s*lowerEdgeY/);
      expect(p2Main).toMatch(/float\s+bandPass\s*=\s*bandRise\s*\*\s*bandFall\s*;/);
      expect(p2Main).toMatch(/float\s+dotMask\s*=\s*bandPass\s*\*\s*crestMod\s*;/);
      expect(p2Main).toMatch(/if\s*\(\s*dotMask\s*<=\s*0\.004\s*\|\|\s*auroraAlpha\s*<=\s*0\.002\s*\)\s*discard\s*;/);

      // Exact single-eval conformal perspective lattice constants + Nyquist anti-moire + sqrt(auroraAlpha) zero-orphan constraint
      expect(p2Main).toMatch(/const\s+float\s+d\s*=\s*0\.42\s*;/);
      expect(p2Main).toMatch(/const\s+float\s+cell\s*=\s*10\.8\s*;/);
      expect(p2Main).toMatch(/const\s+float\s+rMin\s*=\s*0\.038\s*;/);
      expect(p2Main).toMatch(/const\s+float\s+rMax\s*=\s*0\.183\s*;/);
      expect(p2Main).toMatch(/float\s+nyquistFade\s*=\s*smoothstep\s*\(/);
      expect(p2Main).toMatch(/dotAlpha\s*=\s*clamp\s*\([\s\S]*?nyquistFade[\s\S]*?sqrt\s*\(\s*max\s*\(\s*auroraAlpha\s*,\s*0\.0\s*\)\s*\)/);
      expect(p2Main).toMatch(/fragColor\s*=\s*vec4\s*\(\s*dotColor\s*\*\s*dotAlpha\s*,\s*dotAlpha\s*\)\s*;/);

      // Pass 3 couples glyph backlighting to BOTH bottom fBm and compact Top/Left perimeter aurora fields
      expect(p3Main).toContain('evalBottomAuroraField(');
      expect(p3Main).toContain('evalPerimeterAuroras(');
      expect(p3Main).toContain('perim.topVeil');
      expect(p3Main).toContain('perim.leftVeil');
      expect(p3Main).toContain('perim.topSpecPhase');
      expect(p3Main).toContain('perim.leftSpecPhase');

      // Pass 1 & Pass 3 MUST gate evalPerimeterAuroras strictly on uEdgeAurora (> 0.001)
      for (const [label, mainBody] of [
        ['Pass 1 (AURORA_HORIZON_FS)', p1Main],
        ['Pass 3 (MATRIX_GLYPH_FS)', p3Main],
      ] as const) {
        expect(mainBody, `${label} must clamp uEdgeAurora to [0, 1]`).toMatch(
          /float\s+edgeMix\s*=\s*clamp\s*\(\s*uEdgeAurora\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*;/
        );
        for (const fieldName of [
          'topMist',
          'topVeil',
          'topCaustic',
          'leftMist',
          'leftVeil',
          'leftCaustic',
        ]) {
          expect(mainBody, `${label} must zero-init perim.${fieldName}`).toMatch(
            new RegExp(`perim\\.${fieldName}\\s*=\\s*0\\.0\\s*;`)
          );
          expect(mainBody, `${label} must scale perim.${fieldName} by edgeMix`).toMatch(
            new RegExp(`perim\\.${fieldName}\\s*\\*=\\s*edgeMix\\s*;`)
          );
        }
        const gateBlock = extractGlslBlock(mainBody, /\bif\s*\(\s*edgeMix\s*>\s*0\.001\s*\)/);
        expect(gateBlock, `${label} must gate perimeter evaluation behind if (edgeMix > 0.001)`).not.toBeNull();
        expect(gateBlock!, `${label} gate block must call evalPerimeterAuroras`).toContain(
          'evalPerimeterAuroras('
        );
        const outsideGate = mainBody.replace(gateBlock!, '');
        expect(outsideGate, `${label} must not call evalPerimeterAuroras outside edgeMix gate`).not.toContain(
          'evalPerimeterAuroras('
        );
      }

      // 30%-compressed top aurora reach & safe positive divisors in evalPerimeterAuroras
      const perimCurtains =
        extractGlslBlock(AURORA_HORIZON_FS, /\bPerimeterAuroraField\s+evalPerimeterAuroras\s*\(/) ?? '';
      const dTopMatch = /float\s+dTop\s*=\s*max\s*\(\s*1\.0\s*-\s*uv\.y\s*,\s*0\.0\s*\)\s*\/\s*(\d+(?:\.\d+)?)\s*;/.exec(
        perimCurtains
      );
      expect(
        dTopMatch,
        'evalPerimeterAuroras must compress dTop vertically by a strictly positive constant divisor'
      ).not.toBeNull();
      const topHeightScale = Number(dTopMatch![1]);
      expect(Number.isFinite(topHeightScale) && topHeightScale > 0).toBe(true);
      expect(topHeightScale).toBeCloseTo(0.3, 4);

      const topVeilReach = /smoothstep\s*\(\s*(0\.\d+)\s*,\s*0\.\d+\s*,\s*dTop\s*\)/.exec(perimCurtains);
      const topCausticReach = /p\.topCaustic\s*=[\s\S]*?smoothstep\s*\(\s*(0\.\d+)\s*,\s*0\.\d+\s*,\s*dTop\s*\)/.exec(
        perimCurtains
      );
      const topMistDivisor = /float\s+topMistN\s*=\s*dTop\s*\/\s*(\d+(?:\.\d+)?)\s*;/.exec(perimCurtains);
      const leftVeilReach = /smoothstep\s*\(\s*(0\.\d+)\s*,\s*0\.\d+\s*,\s*dLeft\s*\)/.exec(perimCurtains);
      expect(topVeilReach).not.toBeNull();
      expect(topCausticReach).not.toBeNull();
      expect(topMistDivisor).not.toBeNull();
      expect(leftVeilReach).not.toBeNull();

      const bottomHeroNominalCutoff = 0.261 * 1.35; // reachScale * smoothstep upper bound
      const effectiveTopVeilReach = Number(topVeilReach![1]) * topHeightScale;
      const effectiveTopCausticReach = Number(topCausticReach![1]) * topHeightScale;
      const effectiveTopMistSigma = Number(topMistDivisor![1]) * topHeightScale;

      expect(effectiveTopVeilReach).toBeGreaterThan(0);
      expect(effectiveTopVeilReach).toBeLessThanOrEqual(0.06);
      expect(effectiveTopVeilReach).toBeLessThan(bottomHeroNominalCutoff * 0.2);
      expect(effectiveTopVeilReach).toBeLessThan(Number(leftVeilReach![1]));
      expect(effectiveTopCausticReach).toBeGreaterThan(0);
      expect(effectiveTopCausticReach).toBeLessThanOrEqual(0.04);
      expect(effectiveTopMistSigma).toBeGreaterThan(0);
      expect(Math.exp(-((0.06 / effectiveTopMistSigma) ** 2) * 1.25)).toBeLessThan(0.002);

      // Verify ALL numeric literal divisors in evalPerimeterAuroras are strictly positive
      const literalDivisors = Array.from(perimCurtains.matchAll(/\/\s*(\d+(?:\.\d+)?)\b/g)).map((m) =>
        Number(m[1])
      );
      expect(literalDivisors.length).toBeGreaterThanOrEqual(4);
      for (const div of literalDivisors) {
        expect(Number.isFinite(div) && div > 0).toBe(true);
      }

      // Left-to-right spectral phase flow on bottom & top, upward flow on left sidebar
      expect(bottomFieldFn).toMatch(/f\.specPhase\s*=\s*uv\.x\s*\*\s*0\.\d+\s*-\s*tSpec\s*\*\s*0\.\d+/);
      expect(perimCurtains).toMatch(/p\.topSpecPhase\s*=\s*uv\.x\s*\*\s*0\.\d+\s*-\s*tSpec\s*\*\s*0\.\d+/);
      expect(perimCurtains).toMatch(/p\.leftSpecPhase\s*=\s*uv\.y\s*\*\s*0\.\d+\s*-\s*tSpec\s*\*\s*0\.\d+/);
    });

    it('enforces unified Chapman atmospheric emission profile math: safe denominators, float32 exp(-z) overflow clamp, exact peak at h == hPeak, non-zero base at h == 0, exact 0 at h >= 1.35, and Crest > Trough physical scaling', () => {
      const bottomFieldFn =
        extractGlslBlock(AURORA_HORIZON_FS, /\bBottomAuroraField\s+evalBottomAuroraField\s*\(/) ?? '';
      expect(bottomFieldFn.length).toBeGreaterThan(0);

      // Parse live Chapman parameters directly from GLSL so any formula/constant regression is caught.
      const hMatch =
        /float\s+h\s*=\s*yWarped\s*\/\s*max\s*\(\s*localReach\s*,\s*([\d.eE+-]+)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const heightNormMatch =
        /float\s+auroraHeightNorm\s*=\s*smoothstep\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*localReach\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const heightCurveMatch =
        /float\s+heightCurve\s*=\s*safePow\s*\(\s*auroraHeightNorm\s*,\s*([\d.eE+-]+)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const hPeakMatch =
        /float\s+hPeak\s*=\s*clamp\s*\(\s*mix\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*heightCurve\s*\)\s*\+\s*coreUndulate\s*,\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const hSpreadMatch =
        /float\s+hSpread\s*=\s*mix\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*heightCurve\s*\)\s*\*\s*mix\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*drapery\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const zChapmanMatch =
        /float\s+zChapman\s*=\s*clamp\s*\(\s*\(\s*h\s*-\s*hPeak\s*\)\s*\/\s*max\s*\(\s*hSpread\s*,\s*([\d.eE+-]+)\s*\)\s*,\s*([+-]?[\d.eE+-]+)\s*,\s*([+-]?[\d.eE+-]+)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const chapmanMatch =
        /float\s+chapman\s*=\s*exp\s*\(\s*([\d.eE+-]+)\s*\*\s*\(\s*1\.0\s*-\s*zChapman\s*-\s*exp\s*\(\s*-\s*zChapman\s*\)\s*\)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const ubCompliantMatch =
        /float\s+upperBoundary\s*=\s*1\.0\s*-\s*smoothstep\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*h\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const ubInvertedMatch =
        /float\s+upperBoundary\s*=\s*smoothstep\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*h\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const crestBoostMatch =
        /float\s+crestBoost\s*=\s*mix\s*\(\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*clamp\s*\(\s*heightCurve\s*\*\s*([\d.eE+-]+)\s*\+\s*drapery\s*\*\s*([\d.eE+-]+)\s*,\s*0\.0\s*,\s*1\.0\s*\)\s*\)\s*;/.exec(
          bottomFieldFn
        );
      const radianceMatch =
        /float\s+radiance\s*=\s*clamp\s*\(\s*chapman\s*\*\s*upperBoundary\s*\*\s*crestBoost\s*,\s*0\.0\s*,\s*([\d.eE+-]+)\s*\)\s*;/.exec(
          bottomFieldFn
        );

      expect(hMatch, 'Missing normalized altitude h = yWarped / max(localReach, floor)').not.toBeNull();
      expect(heightNormMatch, 'Missing auroraHeightNorm smoothstep').not.toBeNull();
      expect(heightCurveMatch, 'Missing heightCurve safePow').not.toBeNull();
      expect(hPeakMatch, 'Missing clamped hPeak scaling').not.toBeNull();
      expect(hSpreadMatch, 'Missing hSpread scaling').not.toBeNull();
      expect(zChapmanMatch, 'Missing clamped zChapman with safe hSpread denominator').not.toBeNull();
      expect(chapmanMatch, 'Missing Chapman exp(p * (1 - z - exp(-z))) equation').not.toBeNull();
      expect(
        ubCompliantMatch ?? ubInvertedMatch,
        'Missing upperBoundary smoothstep attenuation to 0 at h >= 1.35'
      ).not.toBeNull();
      expect(crestBoostMatch, 'Missing crestBoost modulation').not.toBeNull();
      expect(radianceMatch, 'Missing clamped unified radiance output').not.toBeNull();

      const reachFloor = Number(hMatch![1]);
      const reachLo = Number(heightNormMatch![1]);
      const reachHi = Number(heightNormMatch![2]);
      const heightExp = Number(heightCurveMatch![1]);
      const peakLo = Number(hPeakMatch![1]);
      const peakHi = Number(hPeakMatch![2]);
      const peakMin = Number(hPeakMatch![3]);
      const peakMax = Number(hPeakMatch![4]);
      const spreadLo = Number(hSpreadMatch![1]);
      const spreadHi = Number(hSpreadMatch![2]);
      const draperyLo = Number(hSpreadMatch![3]);
      const draperyHi = Number(hSpreadMatch![4]);
      const spreadFloor = Number(zChapmanMatch![1]);
      const zMin = Number(zChapmanMatch![2]);
      const zMax = Number(zChapmanMatch![3]);
      const chapmanP = Number(chapmanMatch![1]);
      const ubLo = ubCompliantMatch ? Number(ubCompliantMatch[1]) : Number(ubInvertedMatch![2]);
      const ubHi = ubCompliantMatch ? Number(ubCompliantMatch[2]) : Number(ubInvertedMatch![1]);
      const boostLo = Number(crestBoostMatch![1]);
      const boostHi = Number(crestBoostMatch![2]);
      const boostHeightW = Number(crestBoostMatch![3]);
      const boostDraperyW = Number(crestBoostMatch![4]);
      const radCap = Number(radianceMatch![1]);

      // Structural safety & spec invariants on extracted parameters
      expect(reachFloor).toBeGreaterThan(0);
      expect(reachLo).toBeGreaterThan(0);
      expect(reachHi).toBeGreaterThan(reachLo);
      expect(heightExp).toBeGreaterThan(0);
      expect(peakMin).toBeGreaterThan(0);
      expect(peakLo).toBeGreaterThanOrEqual(peakMin);
      expect(peakHi).toBeGreaterThan(peakLo);
      expect(peakMax).toBeGreaterThanOrEqual(peakHi);
      expect(peakMax).toBeLessThan(ubLo); // upperBoundary stays identically 1.0 across entire peak range
      expect(spreadLo).toBeGreaterThan(0);
      expect(spreadHi).toBeGreaterThan(spreadLo);
      expect(draperyLo).toBeGreaterThan(0);
      expect(draperyHi).toBeGreaterThan(draperyLo);
      expect(spreadFloor).toBeGreaterThan(0); // prevents division by 0 in zChapman
      expect(zMin).toBeLessThan(0);
      expect(zMax).toBeGreaterThan(0);
      // Float32 exp(x) overflows above ~88.72; keeping -zMin <= 20 preserves huge overflow headroom
      expect(-zMin).toBeLessThanOrEqual(20);
      expect(Math.exp(-zMin)).toBeLessThan(1e4);
      expect(chapmanP).toBeCloseTo(1.38, 5);
      expect(ubHi).toBeCloseTo(1.35, 5);
      expect(ubLo).toBeGreaterThan(0);
      expect(ubLo).toBeLessThan(ubHi);
      expect(boostLo).toBeGreaterThan(0);
      expect(boostHi).toBeGreaterThan(boostLo);
      expect(boostHeightW + boostDraperyW).toBeCloseTo(1.0, 5);
      // Peak radiance must never flat-clip at radCap (preserves C-infinity peak smoothness)
      expect(boostHi).toBeLessThanOrEqual(radCap + 1e-9);

      const evalParsedChapman = (
        h: number,
        localReach: number,
        drapery: number,
        coreUndulate: number
      ) => {
        const auroraHeightNorm = glslSmoothstep(reachLo, reachHi, localReach);
        const heightCurve = auroraHeightNorm > 1e-6 ? Math.pow(auroraHeightNorm, heightExp) : 0;
        const hPeak = glslClamp(glslMix(peakLo, peakHi, heightCurve) + coreUndulate, peakMin, peakMax);
        const hSpread =
          glslMix(spreadLo, spreadHi, heightCurve) * glslMix(draperyLo, draperyHi, drapery);
        const zChapman = glslClamp((h - hPeak) / Math.max(hSpread, spreadFloor), zMin, zMax);
        const expNegZ = Math.exp(-zChapman);
        const chapman = Math.exp(chapmanP * (1.0 - zChapman - expNegZ));
        const upperBoundary = 1.0 - glslSmoothstep(ubLo, ubHi, h);
        const crestBoost = glslMix(
          boostLo,
          boostHi,
          glslClamp(heightCurve * boostHeightW + drapery * boostDraperyW, 0, 1)
        );
        const radiance = glslClamp(chapman * upperBoundary * crestBoost, 0, radCap);
        return { hPeak, hSpread, zChapman, expNegZ, chapman, upperBoundary, crestBoost, radiance };
      };

      // 1. Extreme & boundary sweep: strictly finite, non-negative, bounded, zero exp(-z) overflow
      const reaches = [0.001, 0.05, 0.092, 0.175, 0.261, 0.305, 0.33, 1.0];
      const draperies = [0.0, 0.5, 1.0];
      const undulates = [-0.15, 0.0, 0.15];
      const extremeHs = [-1e9, -100, -1, 0, 0.05, 0.14, 0.24, 0.5, 0.7, 1.0, 1.34, 1.35, 1.3501, 2.0, 1e9];

      for (const lr of reaches) {
        for (const dr of draperies) {
          for (const cu of undulates) {
            const atPeakProbe = evalParsedChapman(0, lr, dr, cu);
            const hPeak = atPeakProbe.hPeak;

            // Non-zero glowing base at h == 0
            expect(Number.isFinite(atPeakProbe.radiance)).toBe(true);
            expect(atPeakProbe.radiance).toBeGreaterThan(0);

            // Exact peak at h == hPeak
            const peakRes = evalParsedChapman(hPeak, lr, dr, cu);
            expect(peakRes.zChapman).toBeCloseTo(0, 12);
            expect(peakRes.chapman).toBeCloseTo(1.0, 12);
            expect(peakRes.upperBoundary).toBeCloseTo(1.0, 12);
            expect(peakRes.radiance).toBeCloseTo(peakRes.crestBoost, 12);

            // Strictly lower on either side of hPeak
            const belowPeak = evalParsedChapman(Math.max(0, hPeak - 1e-3), lr, dr, cu);
            const abovePeak = evalParsedChapman(hPeak + 1e-3, lr, dr, cu);
            expect(belowPeak.radiance).toBeLessThan(peakRes.radiance);
            expect(abovePeak.radiance).toBeLessThan(peakRes.radiance);

            // Exact 0 at upper curtain boundary (h >= 1.35)
            for (const hiH of [1.35, 1.35001, 1.5, 2.0, 100.0, 1e9]) {
              const out = evalParsedChapman(hiH, lr, dr, cu);
              expect(out.radiance).toBe(0);
            }

            // Extreme negative & positive h stay strictly finite & bounded without overflow
            for (const hVal of extremeHs) {
              const out = evalParsedChapman(hVal, lr, dr, cu);
              expect(Number.isFinite(out.zChapman)).toBe(true);
              expect(Number.isFinite(out.expNegZ)).toBe(true);
              expect(out.expNegZ).toBeLessThan(1e4);
              expect(Number.isFinite(out.chapman)).toBe(true);
              expect(out.chapman).toBeGreaterThan(0);
              expect(out.chapman).toBeLessThanOrEqual(1.0 + 1e-12);
              expect(Number.isFinite(out.radiance)).toBe(true);
              expect(out.radiance).toBeGreaterThanOrEqual(0);
              expect(out.radiance).toBeLessThanOrEqual(radCap);
            }
          }
        }
      }

      // 2. Monotonicity on [0, hPeak] (strictly rising) and [hPeak, 1.35] (strictly falling)
      const monoPeak = evalParsedChapman(0, 0.245, 0.5, 0).hPeak;
      let prevRise = -1;
      for (let i = 0; i <= 20; i += 1) {
        const h = (monoPeak * i) / 20;
        const r = evalParsedChapman(h, 0.245, 0.5, 0).radiance;
        expect(r).toBeGreaterThan(prevRise);
        prevRise = r;
      }
      let prevFall = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= 30; i += 1) {
        const h = monoPeak + ((1.35 - monoPeak) * i) / 30;
        const r = evalParsedChapman(h, 0.245, 0.5, 0).radiance;
        expect(r).toBeLessThan(prevFall);
        prevFall = r;
      }
      expect(prevFall).toBe(0);

      // 3. Physical peak altitude (hPeak * localReach) & physical thickness (hSpread * localReach & FWHM)
      //    scale directly with localReach: tall surging crests produce far wider glowing plumes than low troughs.
      const troughReach = 0.175;
      const midReach = 0.261;
      const crestReach = 0.305;
      const surgeReach = 0.33;

      const troughEval = evalParsedChapman(0, troughReach, 0.5, 0);
      const midEval = evalParsedChapman(0, midReach, 0.5, 0);
      const crestEval = evalParsedChapman(0, crestReach, 0.5, 0);
      const surgeEval = evalParsedChapman(0, surgeReach, 0.5, 0);

      const physPeakTrough = troughEval.hPeak * troughReach;
      const physPeakMid = midEval.hPeak * midReach;
      const physPeakCrest = crestEval.hPeak * crestReach;
      expect(physPeakMid).toBeGreaterThan(physPeakTrough);
      expect(physPeakCrest).toBeGreaterThan(physPeakMid);
      expect(physPeakCrest / physPeakTrough).toBeGreaterThan(2.8);

      const physThickTrough = troughEval.hSpread * troughReach;
      const physThickMid = midEval.hSpread * midReach;
      const physThickCrest = crestEval.hSpread * crestReach;
      const physThickSurge = surgeEval.hSpread * surgeReach;
      expect(physThickMid).toBeGreaterThan(physThickTrough);
      expect(physThickCrest).toBeGreaterThan(physThickMid);
      expect(physThickSurge).toBeGreaterThan(physThickCrest);
      // Spec dynamic range (~3.0x-3.3x wider under tall surging crests than in low troughs)
      expect(physThickCrest / physThickTrough).toBeGreaterThanOrEqual(2.8);
      expect(physThickCrest / physThickTrough).toBeLessThanOrEqual(3.6);
      expect(physThickSurge / physThickTrough).toBeGreaterThanOrEqual(3.1);

      // Even under adversarial opposing drapery (narrowest crest drapery=0 vs widest trough drapery=1),
      // tall crest remains strictly thicker than low trough.
      const narrowCrestThick = evalParsedChapman(0, crestReach, 0.0, 0).hSpread * crestReach;
      const wideTroughThick = evalParsedChapman(0, troughReach, 1.0, 0).hSpread * troughReach;
      expect(narrowCrestThick).toBeGreaterThan(wideTroughThick * 2.1);

      // Numerically measure physical Full-Width at Half-Maximum (FWHM) in viewport y units
      const measurePhysicalFwhm = (localReach: number): number => {
        const probe = evalParsedChapman(0, localReach, 0.5, 0);
        const halfPeak = 0.5 * evalParsedChapman(probe.hPeak, localReach, 0.5, 0).radiance;
        const steps = 4000;
        const maxY = localReach * 1.35;
        let yLow: number | null = null;
        let yHigh: number | null = null;
        for (let i = 0; i <= steps; i += 1) {
          const y = (maxY * i) / steps;
          const rad = evalParsedChapman(y / localReach, localReach, 0.5, 0).radiance;
          if (rad >= halfPeak) {
            if (yLow === null) yLow = y;
            yHigh = y;
          }
        }
        return yLow !== null && yHigh !== null ? yHigh - yLow : 0;
      };
      const fwhmTrough = measurePhysicalFwhm(troughReach);
      const fwhmCrest = measurePhysicalFwhm(crestReach);
      expect(fwhmTrough).toBeGreaterThan(0);
      expect(fwhmCrest / fwhmTrough).toBeGreaterThanOrEqual(2.8);
    });

    it('enforces GLSL ES 3.00 §8.3 smoothstep(edge0, edge1, x) strict edge0 < edge1 ordering in evalBottomAuroraField and evalAuroraColorLin (zero Metal/SPIR-V UB)', () => {
      const violations: string[] = [];
      for (const [label, header] of [
        ['evalBottomAuroraField', /\bBottomAuroraField\s+evalBottomAuroraField\s*\(/],
        ['evalAuroraColorLin', /\bvec3\s+evalAuroraColorLin\s*\(/],
      ] as const) {
        const block = extractGlslBlock(AURORA_HORIZON_FS, header);
        expect(block, `Missing ${label} in AURORA_HORIZON_FS`).not.toBeNull();
        const calls = extractTernaryCalls(block!, 'smoothstep');
        expect(calls.length, `${label} expected smoothstep calls`).toBeGreaterThan(0);
        for (const call of calls) {
          const e0 = parseSignedConstantScalar(call.first);
          const e1 = parseSignedConstantScalar(call.second);
          if (e0 !== null && e1 !== null && e0 >= e1) {
            violations.push(
              `${label}: ${call.full} violates GLSL ES 3.00 §8.3 (edge0=${e0} >= edge1=${e1}; rewrite as 1.0 - smoothstep(${e1}, ${e0}, ${call.third}))`
            );
          }
        }
      }
      expect(
        violations,
        `GLSL ES 3.00 §8.3 undefined behavior smoothstep(edge0 >= edge1) calls:\n${violations.join('\n')}`
      ).toEqual([]);
    });

    it('enforces Exact Color Unity & Pure-Chroma invariants in evalAuroraColorLin: zero inter-zone tSpec hue drift, zero white coreLin dilution, strict Mono achromaticity, and non-washed saturated cores', () => {
      const colorFnBlock =
        extractGlslBlock(AURORA_HORIZON_FS, /\bvec3\s+evalAuroraColorLin\s*\(/) ?? '';
      expect(colorFnBlock.length).toBeGreaterThan(0);
      const body = extractGlslFunctionBody(colorFnBlock);
      expect(body.length).toBeGreaterThan(0);

      // 1. Zero white coreLin dilution anywhere inside evalAuroraColorLin body
      expect(body, 'evalAuroraColorLin must NOT dilute aurora core with coreLin').not.toMatch(
        /\bcoreLin\b/
      );

      // Dark-mode branch must not blend toward white literals
      const darkBranchMatch = /\belse\s*\{([\s\S]*)\}\s*$/.exec(body);
      expect(darkBranchMatch, 'evalAuroraColorLin missing dark-mode else branch').not.toBeNull();
      const darkBranch = darkBranchMatch![1];
      expect(darkBranch).not.toMatch(/vec3\s*\(\s*1\.0\s*(?:,\s*1\.0\s*,\s*1\.0\s*)?\)/);
      expect(darkBranch).not.toMatch(/vec3\s*\(\s*0\.9\d*\s*,/);

      // 2. Zero diverging tSpec multipliers across halo / mid / core spectral samples
      const specCalls = extractUnaryCalls(body, 'sampleSpectrumLin');
      expect(specCalls, 'evalAuroraColorLin must sample 3 zones (halo, mid, core)').toHaveLength(3);
      for (const call of specCalls) {
        expect(
          call.arg,
          `sampleSpectrumLin(${call.arg}) must not carry a direct tSpec drift term`
        ).not.toMatch(/\btSpec\b/);
      }
      // Any reference to tSpec inside evalAuroraColorLin body must be strictly multiplied by 0.0
      const tSpecStmts = body
        .split(';')
        .map((s) => s.trim())
        .filter((s) => /\btSpec\b/.test(s));
      for (const stmt of tSpecStmts) {
        expect(
          stmt,
          `evalAuroraColorLin statement '${stmt}' must not apply a non-zero tSpec multiplier`
        ).toMatch(/\btSpec\s*\*\s*0(?:\.0+)?\b|\b0(?:\.0+)?\s*\*\s*tSpec\b/);
      }

      // Extract the 3 static spatial phase offsets around phaseLock / specPhase
      const phaseOffsets: number[] = [];
      for (const call of specCalls) {
        const m = /^(?:phaseLock|specPhase)(?:\s*([+-])\s*([\d.]+))?$/.exec(call.arg);
        expect(
          m,
          `Zone sample '${call.full}' must be strictly phase-locked to shared phaseLock/specPhase`
        ).not.toBeNull();
        const sign = m![1] === '-' ? -1 : 1;
        const delta = m![2] ? sign * Number(m![2]) : 0;
        expect(Math.abs(delta)).toBeLessThanOrEqual(0.05);
        phaseOffsets.push(delta);
      }

      // 3. Parse core chroma boost & Rec. 709 luma weights directly from GLSL
      const lumaMatch =
        /float\s+coreLuma\s*=\s*dot\s*\(\s*specCore\s*,\s*vec3\s*\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)\s*\)\s*;/.exec(
          body
        );
      const vividMatch =
        /vec3\s+vividCore\s*=\s*max\s*\(\s*specCore\s*\+\s*\(\s*specCore\s*-\s*vec3\s*\(\s*coreLuma\s*\)\s*\)\s*\*\s*([\d.]+)\s*,\s*vec3\s*\(\s*0\.0\s*\)\s*\)\s*\*\s*([\d.]+)\s*;/.exec(
          body
        );
      expect(lumaMatch, 'Missing Rec. 709 coreLuma dot product in evalAuroraColorLin').not.toBeNull();
      expect(vividMatch, 'Missing pure-chroma vividCore boost with non-negative max(..., vec3(0.0))').not.toBeNull();

      const [wR, wG, wB] = [Number(lumaMatch![1]), Number(lumaMatch![2]), Number(lumaMatch![3])];
      const chromaBoost = Number(vividMatch![1]);
      const coreGain = Number(vividMatch![2]);

      // Exact Rec. 709 weight unity is mandatory for strict Mono achromaticity (v - luma(v,v,v) === 0)
      expect(wR + wG + wB).toBeCloseTo(1.0, 9);
      expect(chromaBoost).toBeGreaterThan(0);
      expect(coreGain).toBeGreaterThanOrEqual(1.0);

      const evalVividCore = (rgb: [number, number, number]): [number, number, number] => {
        const luma = rgb[0] * wR + rgb[1] * wG + rgb[2] * wB;
        return [
          Math.max(rgb[0] + (rgb[0] - luma) * chromaBoost, 0) * coreGain,
          Math.max(rgb[1] + (rgb[1] - luma) * chromaBoost, 0) * coreGain,
          Math.max(rgb[2] + (rgb[2] - luma) * chromaBoost, 0) * coreGain,
        ];
      };

      // 4. Strict Mono achromaticity: (v, v, v) -> zero chroma shift, exact R == G == B == v * coreGain
      for (const v of [0, 1e-6, 0.05, 0.25, 0.5, 0.85, 1.0]) {
        const [r, g, b] = evalVividCore([v, v, v]);
        expect(Math.abs(r - g)).toBeLessThan(1e-12);
        expect(Math.abs(g - b)).toBeLessThan(1e-12);
        expect(r).toBeCloseTo(v * coreGain, 12);
      }

      // 5. Saturated chromatic hues gain purity without white dilution (subordinate ratio never rises)
      const chromaticSamples: Array<[number, number, number]> = [
        [0.9, 0.1, 0.1],
        [0.05, 0.85, 0.15],
        [0.05, 0.2, 0.95],
        [0.85, 0.05, 0.9],
        [0.0, 0.8, 0.9],
      ];
      for (const rgb of chromaticSamples) {
        const out = evalVividCore(rgb);
        for (const ch of out) {
          expect(Number.isFinite(ch)).toBe(true);
          expect(ch).toBeGreaterThanOrEqual(0);
        }
        const inMax = Math.max(...rgb);
        const inMin = Math.min(...rgb);
        const outMax = Math.max(...out);
        const outMin = Math.min(...out);
        expect(outMax).toBeGreaterThan(inMax);
        // Zero white washout: subordinate/dominant ratio must never increase
        expect(outMin / outMax).toBeLessThanOrEqual(inMin / inMax + 1e-12);
        if (inMin > 0) {
          expect(outMin / outMax).toBeLessThan(inMin / inMax);
        }
      }

      // 6. End-to-end dark-mode evalAuroraColorLin mirror: zero tSpec inter-zone drift + Mono purity
      const evalDarkAuroraColor = (
        D: number,
        specPhase: number,
        tSpec: number,
        curtainRibbon: number,
        flow: number,
        stopsLin: Array<[number, number, number]>,
        primLin: [number, number, number],
        secLin: [number, number, number]
      ): [number, number, number] => {
        const sampleSpec = (ph: number): [number, number, number] => {
          const frac = ((ph % 1) + 1) % 1;
          const p = frac * 6;
          const i0 = Math.floor(p) % 6;
          const i1 = (i0 + 1) % 6;
          const f = glslSmoothstep(0, 1, p - Math.floor(p));
          return [
            glslMix(stopsLin[i0][0], stopsLin[i1][0], f),
            glslMix(stopsLin[i0][1], stopsLin[i1][1], f),
            glslMix(stopsLin[i0][2], stopsLin[i1][2], f),
          ];
        };
        const mix3 = (
          a: [number, number, number],
          b: [number, number, number],
          t: number
        ): [number, number, number] => [
          glslMix(a[0], b[0], t),
          glslMix(a[1], b[1], t),
          glslMix(a[2], b[2], t),
        ];
        const scale3 = (a: [number, number, number], s: number): [number, number, number] => [
          a[0] * s,
          a[1] * s,
          a[2] * s,
        ];
        const flowDyn = glslClamp(flow * 1.15 + 0.15, 0, 1);
        const phaseLock = specPhase + tSpec * 0.0;
        const specHalo = mix3(secLin, sampleSpec(phaseLock + phaseOffsets[0]), flowDyn);
        const specMid = mix3(primLin, sampleSpec(phaseLock + phaseOffsets[1]), flowDyn);
        const specCore = mix3(primLin, sampleSpec(phaseLock + phaseOffsets[2]), flowDyn);
        const vividCore = evalVividCore(specCore);
        const haloCol = scale3(specHalo, 0.28);
        const midGain = 0.96 * glslMix(0.88, 1.14, glslSmoothstep(0.2, 0.8, curtainRibbon));
        const midCol = scale3(specMid, midGain);
        const deepHorizonCol = mix3(scale3(midCol, 1.16), vividCore, 0.36);
        let col = mix3(haloCol, midCol, glslSmoothstep(0.06, 0.58, D));
        const coreStep = glslSmoothstep(0.56, 1.0, D);
        col = mix3(col, deepHorizonCol, coreStep > 1e-6 ? Math.pow(coreStep, 1.25) : 0);
        return col;
      };

      // Fixed specPhase across wildly different tSpec values -> exact identical output (zero inter-zone hue drift)
      const prismStopsLin: Array<[number, number, number]> = [
        [0.9, 0.08, 0.18],
        [0.95, 0.55, 0.05],
        [0.1, 0.85, 0.35],
        [0.05, 0.72, 0.95],
        [0.18, 0.28, 0.95],
        [0.78, 0.12, 0.88],
      ];
      const refDark = evalDarkAuroraColor(0.92, 0.37, 0.0, 0.65, 1.0, prismStopsLin, [0.1, 0.35, 0.95], [0.6, 0.12, 0.85]);
      for (const tSpec of [1.5, 42.75, 500.0, 999.99]) {
        const drifted = evalDarkAuroraColor(
          0.92,
          0.37,
          tSpec,
          0.65,
          1.0,
          prismStopsLin,
          [0.1, 0.35, 0.95],
          [0.6, 0.12, 0.85]
        );
        expect(drifted).toEqual(refDark);
      }

      // Strictly achromatic Mono stops & bases -> dark-mode output stays strictly R == G == B everywhere
      const monoStopsLin: Array<[number, number, number]> = [
        [0.2, 0.2, 0.2],
        [0.35, 0.35, 0.35],
        [0.5, 0.5, 0.5],
        [0.65, 0.65, 0.65],
        [0.45, 0.45, 0.45],
        [0.3, 0.3, 0.3],
      ];
      for (const D of [0, 0.25, 0.6, 0.9, 1.0]) {
        for (const rib of [0, 0.5, 1.0]) {
          const [r, g, b] = evalDarkAuroraColor(D, 0.42, 17.5, rib, 0.35, monoStopsLin, [0.4, 0.4, 0.4], [0.25, 0.25, 0.25]);
          expect(Math.abs(r - g)).toBeLessThan(1e-12);
          expect(Math.abs(g - b)).toBeLessThan(1e-12);
        }
      }
    });

    it('enforces dark-mode luminance-preserving filmic compression + hue-preserving max-channel soft rolloff (zero single-channel white clip)', () => {
      const p1Main = extractGlslBlock(AURORA_HORIZON_FS, /\bvoid\s+main\s*\(\s*\)/) ?? '';
      expect(p1Main.length).toBeGreaterThan(0);

      // Parse both stages of dark-mode tone mapping directly from AURORA_HORIZON_FS
      const lumaDotMatch =
        /float\s+luma\s*=\s*dot\s*\(\s*col\s*,\s*vec3\s*\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)\s*\)\s*;/.exec(
          p1Main
        );
      const mappedLumaMatch =
        /float\s+mappedLuma\s*=\s*luma\s*\/\s*\(\s*1\.0\s*\+\s*luma\s*\*\s*([\d.eE+-]+)\s*\)\s*;/.exec(
          p1Main
        );
      const lumaScaleMatch =
        /col\s*\*=\s*mappedLuma\s*\/\s*max\s*\(\s*luma\s*,\s*([\d.eE+-]+)\s*\)\s*;/.exec(p1Main);
      const maxChDeclMatch =
        /float\s+maxCh\s*=\s*max\s*\(\s*col\.r\s*,\s*max\s*\(\s*col\.g\s*,\s*col\.b\s*\)\s*\)\s*;/.exec(
          p1Main
        );
      const rolloffMatch =
        /if\s*\(\s*maxCh\s*>\s*([\d.]+)\s*\)\s*\{\s*float\s+softMax\s*=\s*([\d.]+)\s*\+\s*([\d.]+)\s*\*\s*tanh\s*\(\s*\(\s*maxCh\s*-\s*([\d.]+)\s*\)\s*\/\s*([\d.eE+-]+)\s*\)\s*;\s*col\s*\*=\s*softMax\s*\/\s*max\s*\(\s*maxCh\s*,\s*([\d.eE+-]+)\s*\)\s*;\s*\}/.exec(
          p1Main
        );

      expect(lumaDotMatch, 'Pass 1 missing Rec. 709 luma dot in dark tone mapper').not.toBeNull();
      expect(mappedLumaMatch, 'Pass 1 missing luminance-preserving filmic compression').not.toBeNull();
      expect(lumaScaleMatch, 'Pass 1 missing guarded luma scaling col *= mappedLuma / max(luma, eps)').not.toBeNull();
      expect(maxChDeclMatch, 'Pass 1 missing maxCh = max(col.r, max(col.g, col.b))').not.toBeNull();
      expect(rolloffMatch, 'Pass 1 missing hue-preserving max-channel tanh soft rolloff').not.toBeNull();

      const [wR, wG, wB] = [
        Number(lumaDotMatch![1]),
        Number(lumaDotMatch![2]),
        Number(lumaDotMatch![3]),
      ];
      const filmicK = Number(mappedLumaMatch![1]);
      const lumaEps = Number(lumaScaleMatch![1]);
      const kneeCond = Number(rolloffMatch![1]);
      const kneeBase = Number(rolloffMatch![2]);
      const headroom = Number(rolloffMatch![3]);
      const kneeOffset = Number(rolloffMatch![4]);
      const rolloffWidth = Number(rolloffMatch![5]);
      const maxChEps = Number(rolloffMatch![6]);

      // Algebraic consistency & asymptote safety invariants
      expect(wR + wG + wB).toBeCloseTo(1.0, 9);
      expect(filmicK).toBeGreaterThan(0);
      expect(lumaEps).toBeGreaterThan(0);
      expect(kneeCond).toBeCloseTo(kneeBase, 9);
      expect(kneeOffset).toBeCloseTo(kneeBase, 9);
      expect(kneeBase).toBeGreaterThan(0.5);
      expect(kneeBase).toBeLessThan(1.0);
      expect(headroom).toBeGreaterThan(0);
      // Critical asymptote invariant: knee + headroom MUST NOT exceed 1.0 (otherwise channels still clip!)
      expect(kneeBase + headroom).toBeLessThanOrEqual(1.0 + 1e-6);
      expect(rolloffWidth).toBeGreaterThan(0);
      expect(maxChEps).toBeGreaterThan(0);

      const applyStage1Only = (col: [number, number, number]): [number, number, number] => {
        const luma = col[0] * wR + col[1] * wG + col[2] * wB;
        const mappedLuma = luma / (1.0 + luma * filmicK);
        const s = mappedLuma / Math.max(luma, lumaEps);
        return [col[0] * s, col[1] * s, col[2] * s];
      };

      const applyFullToneMap = (col: [number, number, number]): [number, number, number] => {
        const c1 = applyStage1Only(col);
        const maxCh = Math.max(c1[0], c1[1], c1[2]);
        if (maxCh > kneeCond) {
          const softMax = kneeBase + headroom * Math.tanh((maxCh - kneeOffset) / rolloffWidth);
          const s = softMax / Math.max(maxCh, maxChEps);
          return [c1[0] * s, c1[1] * s, c1[2] * s];
        }
        return c1;
      };

      // 1. Zero & sub-epsilon stability (zero NaN / div-by-zero)
      expect(applyFullToneMap([0, 0, 0])).toEqual([0, 0, 0]);
      const tinyOut = applyFullToneMap([1e-9, 2e-9, 3e-9]);
      for (const ch of tinyOut) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThan(1e-6);
      }

      // 2. Saturated single-channel linear overflow: Stage 1 alone WOULD exceed 1.0 on saturated blue,
      //    while Stage 1 + Stage 2 keeps ALL channels <= 1.0 AND preserves exact RGB ratios (zero white clip).
      const saturatedBlue: [number, number, number] = [0.08, 0.22, 3.5];
      expect(Math.max(...applyStage1Only(saturatedBlue))).toBeGreaterThan(1.0);

      const overflowCases: Array<[number, number, number]> = [
        saturatedBlue,
        [0.0, 0.0, 5.0],
        [4.2, 0.15, 0.08],
        [2.8, 0.06, 4.0],
        [0.05, 3.8, 0.4],
        [50.0, 12.0, 1.5],
      ];
      for (const inp of overflowCases) {
        const out = applyFullToneMap(inp);
        const inMax = Math.max(...inp);
        const outMax = Math.max(...out);
        expect(outMax).toBeGreaterThan(kneeBase);
        expect(outMax).toBeLessThanOrEqual(1.0 + 1e-12);
        for (let i = 0; i < 3; i += 1) {
          expect(Number.isFinite(out[i])).toBe(true);
          expect(out[i]).toBeGreaterThanOrEqual(0);
          expect(out[i]).toBeLessThanOrEqual(1.0 + 1e-12);
          // Exact hue lock: channel ratios relative to dominant channel stay invariant
          expect(out[i] / outMax).toBeCloseTo(inp[i] / inMax, 9);
        }
      }

      // 3. C0 continuity & strict monotonicity across the knee threshold
      let prevMax = -1;
      for (let g = 0.05; g <= 10.0; g += 0.25) {
        const out = applyFullToneMap([0.2 * g, 0.5 * g, 1.0 * g]);
        const curMax = Math.max(...out);
        expect(curMax).toBeGreaterThan(prevMax);
        expect(curMax).toBeLessThanOrEqual(1.0 + 1e-12);
        prevMax = curMax;
      }
      // Probe directly across maxCh === kneeBase (choosing input so Stage-1 maxCh lands at kneeBase +/- eps)
      const kneeScale = kneeBase / (1.0 - filmicK * kneeBase * (0.2 * wR + 0.5 * wG + 1.0 * wB));
      const justBelow = applyFullToneMap([
        0.2 * kneeScale * (1 - 1e-5),
        0.5 * kneeScale * (1 - 1e-5),
        1.0 * kneeScale * (1 - 1e-5),
      ]);
      const justAbove = applyFullToneMap([
        0.2 * kneeScale * (1 + 1e-5),
        0.5 * kneeScale * (1 + 1e-5),
        1.0 * kneeScale * (1 + 1e-5),
      ]);
      expect(Math.abs(justAbove[2] - justBelow[2])).toBeLessThan(1e-4);

      // 4. Mono achromaticity under tone mapping across full dynamic range
      for (const v of [0.01, 0.5, 1.0, 2.5, 10.0]) {
        const [r, g, b] = applyFullToneMap([v, v, v]);
        expect(Math.abs(r - g)).toBeLessThan(1e-12);
        expect(Math.abs(g - b)).toBeLessThan(1e-12);
        expect(r).toBeLessThanOrEqual(1.0 + 1e-12);
      }
    });
  });

  // ===========================================================================
  // VECTOR 2: 3-Pass Lifecycle, Zero-VBO / Zero-GL_POINTS & Zero-Orphan Invariant
  // ===========================================================================
  describe('2. 3-Pass Lifecycle, Zero-VBO / Zero-GL_POINTS & Zero-Orphan Invariant', () => {
    it('at calibrated defaults (auroraIntensity: 0.30, dotWaveIntensity: 0.35, matrixOpacity: 0.40, motionSpeed: 1.0, no dotMode), runs 3 fullscreen TRIANGLES passes with 0 POINTS, 0 VBOs, 1 VAO, zero uDotMode uploads, full uSpectrum/uSpectrumFlow on all 3 passes, and synced uImpulses', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(3000);
      try {
        const sanitizedDefaults = sanitizeAuroraConfig(undefined, 'prism', 30, 'precision', 'Maple Mono');
        expect(sanitizedDefaults.auroraIntensity).toBeCloseTo(0.3, 5);
        expect(sanitizedDefaults.dotWaveIntensity).toBeCloseTo(0.35, 5);
        expect(sanitizedDefaults.matrixOpacity).toBeCloseTo(0.4, 5);
        expect(sanitizedDefaults.motionSpeed).toBeCloseTo(1.0, 5);
        expect(sanitizedDefaults.edgeAurora).toBe(false);
        expect(sanitizedDefaults.clickRipple).toBe(true);
        expect(sanitizedDefaults.interactiveHover).toBe(true);
        expect('dotMode' in sanitizedDefaults).toBe(false);

        const engine = createAuroraRippleEngine(document, sanitizedDefaults, makeSeededRandom(22));
        document.body.appendChild(engine.canvas);
        expect(engine.backend).toBe('webgl2');
        engine.resize(1280, 720, 1.5);

        // Resource contract: strictly 0 VBOs, 0 vertex attribute pointers, 1 empty VAO across all 3 passes.
        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.bindBufferCalls).toBe(0);
        expect(env.glStats.bufferDataCalls).toBe(0);
        expect(env.glStats.enableVertexAttribArrayCalls).toBe(0);
        expect(env.glStats.vertexAttribPointerCalls).toBe(0);
        expect(env.glStats.vaosCreated).toBe(1);
        expect(env.glStats.programsCreated).toBe(3);

        // Draw contract: strictly 3 fullscreen TRIANGLES draws (count = 3), 0 POINTS draws.
        expect(env.glStats.draws).toHaveLength(3);
        expect(env.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);
        expect(env.glStats.draws.filter((d) => d.mode === 0x0000)).toHaveLength(0); // 0 gl.POINTS
        for (const draw of env.glStats.draws) {
          expect(draw.mode).toBe(0x0004); // gl.TRIANGLES
          expect(draw.first).toBe(0);
          expect(draw.count).toBe(3);
          expect(draw.uniforms.uDotMode).toBeUndefined();

          // All 3 passes MUST receive 18 finite floats for uSpectrum and finite uSpectrumFlow.
          const spec = draw.uniforms['uSpectrum[0]'] as number[];
          expect(Array.isArray(spec)).toBe(true);
          expect(spec).toHaveLength(18);
          expect(spec.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
          expect(Number.isFinite(draw.uniforms.uSpectrumFlow as number)).toBe(true);
        }

        // Identical spectrum across all 3 passes; Pass 1 opaque, Passes 2 & 3 premultiplied alpha blend.
        expect(env.glStats.draws[1].uniforms['uSpectrum[0]']).toEqual(
          env.glStats.draws[0].uniforms['uSpectrum[0]']
        );
        expect(env.glStats.draws[2].uniforms['uSpectrum[0]']).toEqual(
          env.glStats.draws[0].uniforms['uSpectrum[0]']
        );
        expect(env.glStats.draws[0].blendEnabled).toBe(false);
        expect(env.glStats.draws[1].blendEnabled).toBe(true);
        expect(env.glStats.draws[1].blendSrc).toBe(1); // gl.ONE
        expect(env.glStats.draws[1].blendDst).toBe(0x0303); // gl.ONE_MINUS_SRC_ALPHA
        expect(env.glStats.draws[2].blendEnabled).toBe(true);
        expect(env.glStats.draws[1].uniforms.uDpr).toBeCloseTo(1.5, 5);
        expect(env.glStats.draws[1].uniforms.uDotWaveIntensity).toBeCloseTo(0.35, 5);
        expect(env.glStats.draws[1].uniforms.uAuroraIntensity).toBeCloseTo(0.3, 5);
        expect(env.glStats.queriedUniformsByPass.get('halftone-dot')?.has('uDotMode')).toBe(false);

        // Primary click uploads identical synchronized uImpulses to BOTH Pass 1 and Pass 2.
        env.clearFrameRecords();
        engine.triggerClick(320, 180);
        raf.flushNext(20);
        expect(env.glStats.draws).toHaveLength(3);
        const seedP1Imp = env.glStats.draws[0].uniforms['uImpulses[0]'] as number[];
        const seedP2Imp = env.glStats.draws[1].uniforms['uImpulses[0]'] as number[];
        expect(seedP1Imp).toHaveLength(16);
        expect(seedP2Imp).toEqual(seedP1Imp);
        expect(seedP1Imp[0]).toBeCloseTo(0.25, 2);
        expect(seedP1Imp[1]).toBeCloseTo(0.75, 2); // WebGL bottom-up UV
        expect(seedP1Imp[2]).toBe(0);
        expect(seedP1Imp[3]).toBeCloseTo(1.0, 4);

        env.clearFrameRecords();
        raf.flushNext(20);
        expect(env.glStats.draws).toHaveLength(3);
        const p1Imp = env.glStats.draws[0].uniforms['uImpulses[0]'] as number[];
        const p2Imp = env.glStats.draws[1].uniforms['uImpulses[0]'] as number[];
        expect(p2Imp).toEqual(p1Imp);
        expect(p1Imp[2]).toBeGreaterThan(0);
        expect(p1Imp[3]).toBeCloseTo(1.0, 4);

        // Live toggle at boundary: 0.35 -> 0 -> 0.001 (skipped) -> 0.002 (active) -> 0.35
        env.clearFrameRecords();
        engine.updateConfig({ ...sanitizedDefaults, dotWaveIntensity: 0 });
        expect(env.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);

        env.clearFrameRecords();
        engine.updateConfig({ ...sanitizedDefaults, dotWaveIntensity: 0.001 });
        expect(env.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);

        env.clearFrameRecords();
        engine.updateConfig({ ...sanitizedDefaults, dotWaveIntensity: 0.002 });
        expect(env.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);

        env.clearFrameRecords();
        engine.updateConfig({ ...sanitizedDefaults, dotWaveIntensity: 0.35 });
        expect(env.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);
        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.vaosCreated).toBe(1);

        engine.dispose();
      } finally {
        raf.restore();
        env.restore();
      }
    });

    it('at dotWaveIntensity: 0, executes strictly 2 TRIANGLES draws (aurora + matrix, 0 halftone-dot, 0 POINTS) while click STILL enqueues uImpulses to Pass 1 and drives the 2D character PDE wave', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(2000);
      try {
        const engine = createAuroraRippleEngine(
          document,
          makeResolvedCfg({
            dotWaveIntensity: 0,
            auroraIntensity: 1.0,
            matrixOpacity: 0.38,
            motionSpeed: 1.0,
          }),
          makeSeededRandom(11)
        );
        document.body.appendChild(engine.canvas);
        expect(engine.backend).toBe('webgl2');

        engine.resize(1280, 720, 1);

        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.vaosCreated).toBe(1);
        expect(env.glStats.draws).toHaveLength(2);
        expect(env.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);
        expect(env.glStats.draws.filter((d) => d.mode === 0x0000)).toHaveLength(0);
        expect(env.glStats.draws.filter((d) => d.mode === 0x0004)).toHaveLength(2);
        expect(env.glStats.draws[0].blendEnabled).toBe(false);
        expect(env.glStats.draws[1].blendEnabled).toBe(true);

        // Trigger a primary click while dotWaveIntensity === 0.
        env.clearFrameRecords();
        engine.triggerClick(640, 360);

        const diagImmediate = engine.getDiagnostics();
        expect(diagImmediate.activeImpulses).toBe(1);
        expect(diagImmediate.waveActive).toBe(true);

        // Advance two frames and verify Pass 1 receives non-zero uImpulses with 0 halftone-dot draws.
        raf.advanceFrames(2, 20);
        const auroraDraws = env.glStats.draws.filter((d) => d.pass === 'aurora');
        const halftoneDraws = env.glStats.draws.filter((d) => d.pass === 'halftone-dot');
        const matrixDraws = env.glStats.draws.filter((d) => d.pass === 'matrix');

        expect(halftoneDraws).toHaveLength(0);
        expect(env.glStats.draws.filter((d) => d.mode === 0x0000)).toHaveLength(0);
        expect(auroraDraws.length).toBeGreaterThanOrEqual(2);
        expect(matrixDraws.length).toBe(auroraDraws.length);

        const lastAurora = auroraDraws[auroraDraws.length - 1];
        const uploadedImpulses = lastAurora.uniforms['uImpulses[0]'] as number[];
        expect(Array.isArray(uploadedImpulses)).toBe(true);
        expect(uploadedImpulses).toHaveLength(16);
        expect(uploadedImpulses[0]).toBeCloseTo(0.5, 2);
        expect(uploadedImpulses[1]).toBeCloseTo(0.5, 2);
        expect(uploadedImpulses[2]).toBeGreaterThan(0);
        expect(uploadedImpulses[3]).toBeCloseTo(1.0, 4);

        // Rapid 6-click storm wraps the 4-slot impulse ring buffer cleanly and NEVER invokes Pass 2.
        env.clearFrameRecords();
        for (let i = 0; i < 6; i += 1) {
          engine.triggerClick(160 + i * 150, 120 + i * 80);
        }
        expect(engine.getDiagnostics().activeImpulses).toBe(4);
        raf.flushNext(20);
        expect(env.glStats.draws).toHaveLength(2);
        expect(env.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);
        const stormImpulses = env.glStats.draws[0].uniforms['uImpulses[0]'] as number[];
        for (let slot = 0; slot < 4; slot += 1) {
          expect(stormImpulses[slot * 4 + 3]).toBeCloseTo(1.0, 4);
        }

        // Advance well beyond impulse lifetime (2.6s) and PDE decay: impulses & waves settle cleanly.
        raf.advanceFrames(240, 33);
        expect(engine.getDiagnostics().activeImpulses).toBe(0);
        expect(engine.getDiagnostics().waveActive).toBe(false);

        engine.dispose();
      } finally {
        raf.restore();
        env.restore();
      }
    });

    it('enforces strict ZERO-ORPHAN invariant: when auroraIntensity: 0 (even with dotWaveIntensity: 1.5), Pass 2 is skipped completely in BOTH WebGL2 and Canvas 2D', () => {
      // 1. WebGL2 direct renderer + threshold boundary (0, 0.001 skipped; 0.002 active)
      const glEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      try {
        const glRenderer = createWebGL2AuroraRenderer(document.createElement('canvas'));
        expect(glRenderer).not.toBeNull();

        const impulse: StageImpulse = { x: 0.5, y: 0.5, ageSec: 0.2, amplitude: 1.0 };
        for (const auroraIntensity of [0, 0.001]) {
          glEnv.clearFrameRecords();
          glRenderer!.draw(
            makeDirectFrameInput({
              auroraIntensity,
              dotWaveIntensity: 1.5,
              matrixOpacity: 0.4,
              impulses: [impulse],
            })
          );
          expect(
            glEnv.glStats.draws.map((d) => d.pass),
            `auroraIntensity=${auroraIntensity} must emit 0 halftone-dot draws`
          ).toEqual(['aurora', 'matrix']);
          expect(glEnv.glStats.draws.filter((d) => d.pass === 'halftone-dot')).toHaveLength(0);
          expect(glEnv.glStats.nonFiniteUniforms).toEqual([]);
        }

        // With matrixOpacity: 0 too -> strictly 1 draw (base atmospheric gradient only)
        glEnv.clearFrameRecords();
        glRenderer!.draw(
          makeDirectFrameInput({
            auroraIntensity: 0,
            dotWaveIntensity: 0.35,
            matrixOpacity: 0,
            impulses: [impulse],
          })
        );
        expect(glEnv.glStats.draws).toHaveLength(1);
        expect(glEnv.glStats.draws[0].pass).toBe('aurora');
        expect(glEnv.glStats.draws[0].uniforms.uAuroraIntensity).toBe(0);

        // Just above threshold (0.002) -> Pass 2 activates with exact uAuroraIntensity and zero uDotMode
        glEnv.clearFrameRecords();
        glRenderer!.draw(
          makeDirectFrameInput({
            auroraIntensity: 0.002,
            dotWaveIntensity: 0.35,
            matrixOpacity: 0.4,
          })
        );
        expect(glEnv.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);
        expect(glEnv.glStats.draws[1].uniforms.uAuroraIntensity).toBeCloseTo(0.002, 5);
        expect(glEnv.glStats.draws[1].uniforms.uDotMode).toBeUndefined();
        glRenderer!.dispose();
      } finally {
        glEnv.restore();
      }

      // 2. Live engine transition auroraIntensity: 0.3 -> 0 -> 0.3 skips Pass 2 immediately
      const engEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(3200);
      try {
        const baseCfg = makeResolvedCfg({
          auroraIntensity: 0.3,
          dotWaveIntensity: 0.35,
          matrixOpacity: 0.4,
        });
        const engine = createAuroraRippleEngine(document, baseCfg, makeSeededRandom(29));
        engine.resize(1280, 720, 1);
        expect(engEnv.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);

        engEnv.clearFrameRecords();
        engine.updateConfig({ ...baseCfg, auroraIntensity: 0 });
        expect(engEnv.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);

        engEnv.clearFrameRecords();
        engine.updateConfig({ ...baseCfg, auroraIntensity: 0.3 });
        expect(engEnv.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);
        engine.dispose();
      } finally {
        raf.restore();
        engEnv.restore();
      }

      // 3. Canvas 2D fallback: auroraIntensity === 0 (even with dotWaveIntensity === 1.5)
      //    -> ONLY base gradient fillRect (zero halftone dots, zero ribbons, zero perimeter washes, zero click rings)
      const c2dEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const c2dRenderer = createCanvas2dAuroraRenderer(document.createElement('canvas'));
        expect(c2dRenderer).not.toBeNull();

        const impulse: StageImpulse = { x: 0.5, y: 0.5, ageSec: 0.25, amplitude: 1.0 };
        c2dEnv.clearFrameRecords();
        c2dRenderer!.draw(
          makeDirectFrameInput({
            auroraIntensity: 0,
            dotWaveIntensity: 1.5,
            matrixOpacity: 0,
            pointerX: 0.7,
            pointerY: 0.4,
            pointerStrength: 1.0,
            impulses: [impulse],
          })
        );

        expect(c2dEnv.c2dStats.fillRectCalls).toBe(1);
        expect(c2dEnv.c2dStats.createLinearGradientCalls).toBe(1);
        expect(c2dEnv.c2dStats.createRadialGradientCalls).toBe(0);
        expect(c2dEnv.c2dStats.fillCalls).toBe(0);
        expect(c2dEnv.c2dStats.strokeCalls).toBe(0);
        expect(c2dEnv.c2dStats.ellipseCalls).toBe(0);
        expect(c2dEnv.c2dStats.arcCalls).toBe(0);
        expect(c2dEnv.c2dStats.moveToCalls).toBe(0);
        expect(c2dEnv.c2dStats.lineToCalls).toBe(0);
        expect(c2dEnv.c2dStats.fillTextCalls).toBe(0);
        expect(c2dEnv.c2dStats.getImageDataCalls).toBe(0);
        c2dRenderer!.dispose();
      } finally {
        c2dEnv.restore();
      }
    });

    it('calibrates motionSpeed to exact 1.3x baseline (motionSpeed 1.0 -> 1.3*dt, 2.0 -> 2.6*dt, 0.5 -> 0.65*dt, 0 -> strictly frozen at 0 with 0 FPS at rest) across all 3 passes and live speed updates', () => {
      // 1. Exact proportionality across motionSpeed = 1.0, 2.0, 0.5
      for (const [motionSpeed, expectedRate] of [
        [1.0, 1.3],
        [2.0, 2.6],
        [0.5, 0.65],
      ] as const) {
        const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(3400);
        try {
          const engine = createAuroraRippleEngine(
            document,
            makeResolvedCfg({
              motionSpeed,
              motionTier: 'precision',
              frameRate: 'native',
              auroraIntensity: 0.3,
              dotWaveIntensity: 0.35,
              matrixOpacity: 0.4,
            }),
            makeSeededRandom(53)
          );
          document.body.appendChild(engine.canvas);
          engine.resize(1280, 720, 1);

          expect(env.glStats.draws).toHaveLength(3);
          for (const d of env.glStats.draws) {
            expect(d.uniforms.uTime, `initial frame uTime at motionSpeed=${motionSpeed}`).toBe(0);
          }

          const stepMs = 20; // 0.02s (below dt clamp)
          // First rAF tick establishes the rAF timestamp anchor (`lastNowMs = now`, dt = 0)
          raf.flushNext(16);
          expect(env.glStats.draws.at(-1)!.uniforms.uTime).toBe(0);

          for (let step = 1; step <= 10; step += 1) {
            env.clearFrameRecords();
            raf.flushNext(stepMs);
            expect(env.glStats.draws.map((d) => d.pass)).toEqual([
              'aurora',
              'halftone-dot',
              'matrix',
            ]);
            const expectedTime = expectedRate * (step * (stepMs / 1000));
            for (const d of env.glStats.draws) {
              expect(
                d.uniforms.uTime as number,
                `motionSpeed=${motionSpeed} step=${step} pass=${d.pass}`
              ).toBeCloseTo(expectedTime, 5);
            }
          }

          engine.dispose();
        } finally {
          raf.restore();
          env.restore();
        }
      }

      // 2. motionSpeed: 0 stays strictly frozen at uTime === 0 with 0 FPS at rest AND even during a click ripple
      {
        const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(3600);
        try {
          const engine = createAuroraRippleEngine(
            document,
            makeResolvedCfg({
              motionSpeed: 0,
              motionTier: 'precision',
              frameRate: 'native',
              auroraIntensity: 0.3,
              dotWaveIntensity: 0.35,
              matrixOpacity: 0.4,
            }),
            makeSeededRandom(54)
          );
          document.body.appendChild(engine.canvas);
          engine.resize(1280, 720, 1);

          expect(engine.getDiagnostics().running).toBe(false);
          expect(raf.pendingCount()).toBe(0);
          for (const d of env.glStats.draws) {
            expect(d.uniforms.uTime).toBe(0);
          }
          expect(raf.flushNext(20)).toBe(0);

          // Click while motionSpeed === 0 drives impulse/PDE without advancing ambient uTime
          env.clearFrameRecords();
          engine.triggerClick(640, 360);
          raf.advanceFrames(5, 20);
          expect(env.glStats.draws.length).toBeGreaterThan(0);
          for (const d of env.glStats.draws) {
            expect(d.uniforms.uTime).toBe(0);
          }
          // Once impulse + PDE decay, returns strictly to 0 FPS
          raf.advanceFrames(240, 33);
          expect(engine.getDiagnostics().running).toBe(false);
          expect(raf.pendingCount()).toBe(0);
          engine.dispose();
        } finally {
          raf.restore();
          env.restore();
        }
      }

      // 3. Live motionSpeed transitions (1.0 -> 2.0 -> 0 -> 1.0) accumulate continuously without jumps
      {
        const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(3800);
        try {
          const base = makeResolvedCfg({
            motionSpeed: 1.0,
            motionTier: 'precision',
            frameRate: 'native',
          });
          const engine = createAuroraRippleEngine(document, base, makeSeededRandom(55));
          document.body.appendChild(engine.canvas);
          engine.resize(1280, 720, 1);

          // Anchor first rAF tick, then 5 frames * 20ms = 0.10s at 1.0x -> 0.13s
          raf.flushNext(16);
          raf.advanceFrames(5, 20);
          expect(env.glStats.draws.at(-1)!.uniforms.uTime as number).toBeCloseTo(0.13, 5);

          // Live switch to 2.0x -> synchronous redraw preserves 0.13s, anchor + 0.10s adds 0.26s -> 0.39s
          env.clearFrameRecords();
          engine.updateConfig({ ...base, motionSpeed: 2.0 });
          expect(env.glStats.draws[0].uniforms.uTime as number).toBeCloseTo(0.13, 5);
          raf.flushNext(16);
          raf.advanceFrames(5, 20);
          expect(env.glStats.draws.at(-1)!.uniforms.uTime as number).toBeCloseTo(0.39, 5);

          // Live switch to 0 -> halts rAF immediately (0 FPS) with frozen uTime === 0.39s
          env.clearFrameRecords();
          engine.updateConfig({ ...base, motionSpeed: 0 });
          expect(engine.getDiagnostics().running).toBe(false);
          expect(raf.pendingCount()).toBe(0);
          expect(env.glStats.draws[0].uniforms.uTime as number).toBeCloseTo(0.39, 5);
          expect(raf.flushNext(20)).toBe(0);

          // Resume to 1.0x -> anchor + 0.10s adds 0.13s -> 0.52s
          env.clearFrameRecords();
          engine.updateConfig({ ...base, motionSpeed: 1.0 });
          expect(engine.getDiagnostics().running).toBe(true);
          expect(raf.pendingCount()).toBe(1);
          raf.flushNext(16);
          raf.advanceFrames(5, 20);
          expect(env.glStats.draws.at(-1)!.uniforms.uTime as number).toBeCloseTo(0.52, 5);

          engine.dispose();
        } finally {
          raf.restore();
          env.restore();
        }
      }
    });

    it('uploads uEdgeAurora === 1/0 on BOTH Pass 1 and Pass 3 (never Pass 2) and immediately redraws on live engine.updateConfig({ edgeAurora }) toggles across active and static motion tiers', () => {
      // 1. Direct WebGL2 renderer uniform uploads across dark & light schemes
      const glEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      try {
        const renderer = createWebGL2AuroraRenderer(document.createElement('canvas'));
        expect(renderer).not.toBeNull();

        for (const scheme of ['dark', 'light'] as const) {
          for (const edgeAurora of [true, false]) {
            glEnv.clearFrameRecords();
            renderer!.draw(
              makeDirectFrameInput({
                colors: resolveAuroraColors('aurora', 'Maple Mono', document.documentElement, scheme),
                auroraIntensity: 1.0,
                dotWaveIntensity: 0.9,
                matrixOpacity: 0.38,
                edgeAurora,
              })
            );
            expect(glEnv.glStats.draws.map((d) => d.pass)).toEqual([
              'aurora',
              'halftone-dot',
              'matrix',
            ]);
            const expectedVal = edgeAurora ? 1 : 0;
            expect(glEnv.glStats.draws[0].uniforms.uEdgeAurora).toBe(expectedVal);
            expect(glEnv.glStats.draws[1].uniforms.uEdgeAurora).toBeUndefined();
            expect(glEnv.glStats.draws[2].uniforms.uEdgeAurora).toBe(expectedVal);
            expect(glEnv.glStats.nonFiniteUniforms).toEqual([]);
          }
        }
        renderer!.dispose();
      } finally {
        glEnv.restore();
      }

      // 2. Live engine.updateConfig({ ...cfg, edgeAurora: false -> true }) triggers immediate redraw
      //    (even before the next rAF tick) in BOTH precision and static reduced/off motion tiers.
      for (const motionTier of ['precision', 'reduced', 'off'] as const) {
        const engEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(3500);
        try {
          const baseCfg = makeResolvedCfg({
            edgeAurora: true,
            dotWaveIntensity: 0.9,
            auroraIntensity: 1.0,
            matrixOpacity: 0.38,
            motionTier,
          });
          const engine = createAuroraRippleEngine(document, baseCfg, makeSeededRandom(61));
          document.body.appendChild(engine.canvas);
          engine.resize(1280, 720, 1);

          expect(engEnv.glStats.draws.map((d) => d.pass)).toEqual([
            'aurora',
            'halftone-dot',
            'matrix',
          ]);
          expect(engEnv.glStats.draws[0].uniforms.uEdgeAurora).toBe(1);
          expect(engEnv.glStats.draws[1].uniforms.uEdgeAurora).toBeUndefined();
          expect(engEnv.glStats.draws[2].uniforms.uEdgeAurora).toBe(1);

          // Live toggle -> false MUST redraw immediately (zero rAF flush needed) uploading 0 on Pass 1 & 3
          const framesBeforeOff = engine.getDiagnostics().frameCount;
          engEnv.clearFrameRecords();
          engine.updateConfig({ ...baseCfg, edgeAurora: false });
          expect(engine.getDiagnostics().frameCount).toBe(framesBeforeOff + 1);
          expect(engEnv.glStats.draws.map((d) => d.pass)).toEqual([
            'aurora',
            'halftone-dot',
            'matrix',
          ]);
          expect(engEnv.glStats.draws[0].uniforms.uEdgeAurora).toBe(0);
          expect(engEnv.glStats.draws[1].uniforms.uEdgeAurora).toBeUndefined();
          expect(engEnv.glStats.draws[2].uniforms.uEdgeAurora).toBe(0);
          if (motionTier !== 'precision') {
            expect(raf.pendingCount(), `${motionTier} must stay at 0 FPS after edgeAurora toggle`).toBe(0);
          }

          // Live toggle -> true MUST redraw immediately uploading 1 on Pass 1 & 3
          const framesBeforeOn = engine.getDiagnostics().frameCount;
          engEnv.clearFrameRecords();
          engine.updateConfig({ ...baseCfg, edgeAurora: true });
          expect(engine.getDiagnostics().frameCount).toBe(framesBeforeOn + 1);
          expect(engEnv.glStats.draws[0].uniforms.uEdgeAurora).toBe(1);
          expect(engEnv.glStats.draws[1].uniforms.uEdgeAurora).toBeUndefined();
          expect(engEnv.glStats.draws[2].uniforms.uEdgeAurora).toBe(1);
          expect(engEnv.glStats.buffersCreated).toBe(0);
          expect(engEnv.glStats.programsCreated).toBe(3);
          expect(engEnv.glStats.nonFiniteUniforms).toEqual([]);

          engine.dispose();
        } finally {
          raf.restore();
          engEnv.restore();
        }
      }
    });
  });

  // ===========================================================================
  // VECTOR 3: Extreme & Adversarial Inputs (WebGL2 + Canvas 2D Conformal Halftone)
  // ===========================================================================
  describe('3. Extreme & Adversarial Inputs (WebGL2 + Canvas 2D Conformal Halftone)', () => {
    it('handles extreme aspect ratios (2400x200, 200x2400, 1x1) and multi-day timeSec (864000, 1e6, -864000) cleanly on WebGL2 and Canvas 2D', () => {
      const extremes: Array<{ w: number; h: number; timeSec: number; dpr: number }> = [
        { w: 2400, h: 200, timeSec: 864000, dpr: 1 },
        { w: 200, h: 2400, timeSec: 1e6, dpr: 2 },
        { w: 1, h: 1, timeSec: 864000, dpr: 1 },
        { w: 1, h: 1, timeSec: -864000, dpr: 2 },
        { w: 2400, h: 200, timeSec: 0, dpr: 1 },
      ];

      // WebGL2
      const glEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      try {
        const canvas = document.createElement('canvas');
        const renderer = createWebGL2AuroraRenderer(canvas);
        expect(renderer).not.toBeNull();

        for (const tc of extremes) {
          glEnv.clearFrameRecords();
          expect(() =>
            renderer!.draw(
              makeDirectFrameInput({
                widthPx: tc.w,
                heightPx: tc.h,
                dpr: tc.dpr,
                timeSec: tc.timeSec,
                impulses: [{ x: 0.3, y: 0.4, ageSec: 0.25, amplitude: 1.0 }],
              })
            )
          ).not.toThrow();
          expect(glEnv.glStats.draws).toHaveLength(3);
          expect(glEnv.glStats.draws.map((d) => d.pass)).toEqual([
            'aurora',
            'halftone-dot',
            'matrix',
          ]);
          expect(glEnv.glStats.draws[1].uniforms.uDotMode).toBeUndefined();
          expect(glEnv.glStats.nonFiniteUniforms).toEqual([]);
          expect(canvas.width).toBe(tc.w);
          expect(canvas.height).toBe(tc.h);
        }
        renderer!.dispose();
      } finally {
        glEnv.restore();
      }

      // Canvas 2D
      const c2dEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const canvas = document.createElement('canvas');
        const renderer = createCanvas2dAuroraRenderer(canvas);
        expect(renderer).not.toBeNull();

        for (const tc of extremes) {
          c2dEnv.clearFrameRecords();
          expect(() =>
            renderer!.draw(
              makeDirectFrameInput({
                widthPx: tc.w,
                heightPx: tc.h,
                dpr: tc.dpr,
                timeSec: tc.timeSec,
                impulses: [{ x: 0.3, y: 0.4, ageSec: 0.25, amplitude: 1.0 }],
              })
            )
          ).not.toThrow();
          expect(c2dEnv.c2dStats.nonFiniteArgs).toEqual([]);
          expect(c2dEnv.c2dStats.badColorStrings).toEqual([]);
          expect(c2dEnv.c2dStats.getImageDataCalls).toBe(0);
          // Even at extreme aspect ratios, any emitted halftone dot MUST stay strictly in bottom zone.
          const cssH = tc.h / tc.dpr;
          for (const el of c2dEnv.c2dStats.ellipses) {
            expect(el.y).toBeGreaterThanOrEqual(cssH * 0.42 - 1e-6);
            expect(el.y).toBeLessThanOrEqual(cssH + 1e-6);
          }
          for (const arc of c2dEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')) {
            expect(arc.y).toBeGreaterThanOrEqual(cssH * 0.42 - 1e-6);
            expect(arc.y).toBeLessThanOrEqual(cssH + 1e-6);
          }
        }
        renderer!.dispose();
      } finally {
        c2dEnv.restore();
      }
    });

    it('WebGL2 sanitizes poisoned NaN/±Infinity/negative impulses, pointer coords, timeSec, auroraIntensity, dotWaveIntensity, and dpr so ZERO non-finite uniforms ever reach gl.uniform* and uDotMode is never queried/uploaded', () => {
      const poisonedImpulses: StageImpulse[] = [
        { x: Number.NaN, y: 0.5, ageSec: 0.2, amplitude: 1.0 },
        { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY, ageSec: 0.2, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: Number.NaN, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: -12, amplitude: Number.POSITIVE_INFINITY },
      ];
      const negativeAndZeroImpulses: StageImpulse[] = [
        { x: 0.5, y: 0.5, ageSec: -4.5, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: 0, amplitude: 0 },
        { x: 0.5, y: 0.5, ageSec: 0.3, amplitude: -5 },
        { x: 0.5, y: 0.5, ageSec: Number.POSITIVE_INFINITY, amplitude: Number.POSITIVE_INFINITY },
      ];

      const poisonFrames: Array<Partial<AuroraFrameInput>> = [
        { pointerX: Number.NaN, pointerY: Number.POSITIVE_INFINITY, pointerStrength: 1.0, impulses: poisonedImpulses },
        { pointerX: Number.NEGATIVE_INFINITY, pointerY: Number.NaN, pointerStrength: Number.NaN, impulses: poisonedImpulses },
        { pointerX: 0.5, pointerY: 0.5, pointerStrength: Number.POSITIVE_INFINITY, impulses: poisonedImpulses },
        { pointerX: -2, pointerY: 3, pointerStrength: -5, impulses: negativeAndZeroImpulses },
        { timeSec: Number.NaN, dpr: Number.NaN, auroraIntensity: Number.NaN, dotWaveIntensity: Number.NaN },
        { timeSec: Number.POSITIVE_INFINITY, dpr: Number.POSITIVE_INFINITY, auroraIntensity: Number.POSITIVE_INFINITY, dotWaveIntensity: Number.POSITIVE_INFINITY },
        { timeSec: Number.NEGATIVE_INFINITY, dpr: Number.NEGATIVE_INFINITY, auroraIntensity: Number.NEGATIVE_INFINITY, dotWaveIntensity: Number.NEGATIVE_INFINITY },
        { dpr: 0, auroraIntensity: -5, dotWaveIntensity: -5, impulses: negativeAndZeroImpulses },
        { dpr: -3, auroraIntensity: 99, dotWaveIntensity: 99, impulses: negativeAndZeroImpulses },
        { widthPx: Number.NaN, heightPx: Number.NEGATIVE_INFINITY, dpr: 12, dotWaveIntensity: 0.35 },
        { ...({ dotMode: 'circle' } as Record<string, unknown>), dotWaveIntensity: 0.35 } as Partial<AuroraFrameInput>,
      ];

      const glEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      try {
        const canvas = document.createElement('canvas');
        const renderer = createWebGL2AuroraRenderer(canvas);
        expect(renderer).not.toBeNull();

        for (const patch of poisonFrames) {
          glEnv.clearFrameRecords();
          expect(() => renderer!.draw(makeDirectFrameInput(patch))).not.toThrow();
          expect(
            glEnv.glStats.nonFiniteUniforms,
            `WebGL2 uploaded non-finite uniforms for patch=${JSON.stringify(patch)}`
          ).toEqual([]);

          // Verify clamped ranges on Pass 1 & Pass 2 whenever drawn.
          const p1 = glEnv.glStats.draws.find((d) => d.pass === 'aurora');
          expect(p1).toBeDefined();
          expect(p1!.uniforms.uAuroraIntensity as number).toBeGreaterThanOrEqual(0);
          expect(p1!.uniforms.uAuroraIntensity as number).toBeLessThanOrEqual(1.5);
          const impVec = p1!.uniforms['uImpulses[0]'] as number[];
          for (let slot = 0; slot < 4; slot += 1) {
            expect(impVec[slot * 4 + 2]).toBeGreaterThanOrEqual(0); // negative age clamped to 0
            expect(impVec[slot * 4 + 3]).toBeGreaterThanOrEqual(0);
            expect(impVec[slot * 4 + 3]).toBeLessThanOrEqual(2);
          }

          const p2 = glEnv.glStats.draws.find((d) => d.pass === 'halftone-dot');
          if (p2) {
            expect(p2.uniforms.uDpr as number).toBeGreaterThanOrEqual(1);
            expect(p2.uniforms.uDpr as number).toBeLessThanOrEqual(4);
            expect(p2.uniforms.uDotWaveIntensity as number).toBeGreaterThan(0.001);
            expect(p2.uniforms.uDotWaveIntensity as number).toBeLessThanOrEqual(1.5);
            expect(p2.uniforms.uAuroraIntensity as number).toBeGreaterThan(0.001);
            expect(p2.uniforms.uAuroraIntensity as number).toBeLessThanOrEqual(1.5);
            expect(p2.uniforms.uDotMode).toBeUndefined();
          }
        }

        // Explicitly confirm poisoned non-finite/non-positive dotWaveIntensity OR auroraIntensity skips Pass 2 completely.
        for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, 0, 0.001]) {
          glEnv.clearFrameRecords();
          renderer!.draw(makeDirectFrameInput({ dotWaveIntensity: badVal, auroraIntensity: 0.3 }));
          expect(glEnv.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);
          expect(glEnv.glStats.nonFiniteUniforms).toEqual([]);

          glEnv.clearFrameRecords();
          renderer!.draw(makeDirectFrameInput({ auroraIntensity: badVal, dotWaveIntensity: 0.35 }));
          expect(glEnv.glStats.draws.map((d) => d.pass)).toEqual(['aurora', 'matrix']);
          expect(glEnv.glStats.nonFiniteUniforms).toEqual([]);
        }

        expect(glEnv.glStats.queriedUniformsByPass.get('halftone-dot')?.has('uDotMode')).toBe(false);
        renderer!.dispose();
      } finally {
        glEnv.restore();
      }
    });

    it('Canvas 2D sanitizes poisoned NaN/±Infinity/negative impulses, pointer coords, timeSec, auroraIntensity, dotWaveIntensity, and dpr without throwing or emitting bad args/colors (and emits 0 dots when auroraIntensity or dotWaveIntensity is poisoned)', () => {
      const poisonedImpulses: StageImpulse[] = [
        { x: Number.NaN, y: 0.5, ageSec: 0.2, amplitude: 1.0 },
        { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY, ageSec: 0.2, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: Number.NaN, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: -12, amplitude: Number.POSITIVE_INFINITY },
        { x: 0.5, y: 0.5, ageSec: -3, amplitude: 1.0 },
        { x: 0.5, y: 0.5, ageSec: 0.3, amplitude: -5 },
      ];

      const poisonFrames: Array<Partial<AuroraFrameInput>> = [
        { pointerX: Number.NaN, pointerY: Number.POSITIVE_INFINITY, pointerStrength: 1.0, impulses: poisonedImpulses },
        { pointerX: Number.NEGATIVE_INFINITY, pointerY: Number.NaN, pointerStrength: Number.NaN, impulses: poisonedImpulses },
        { pointerX: 0.5, pointerY: 0.5, pointerStrength: Number.POSITIVE_INFINITY, impulses: poisonedImpulses },
        { pointerX: -2, pointerY: 3, pointerStrength: -5, impulses: poisonedImpulses },
        { timeSec: Number.NaN, dpr: Number.NaN, auroraIntensity: Number.NaN, dotWaveIntensity: Number.NaN },
        { timeSec: Number.POSITIVE_INFINITY, dpr: Number.POSITIVE_INFINITY, auroraIntensity: Number.POSITIVE_INFINITY, dotWaveIntensity: Number.POSITIVE_INFINITY },
        { timeSec: Number.NEGATIVE_INFINITY, dpr: Number.NEGATIVE_INFINITY, auroraIntensity: Number.NEGATIVE_INFINITY, dotWaveIntensity: Number.NEGATIVE_INFINITY },
        { dpr: 0, auroraIntensity: 99, dotWaveIntensity: 99, impulses: poisonedImpulses },
        { dpr: -4, auroraIntensity: -5, dotWaveIntensity: -5, impulses: poisonedImpulses },
        { widthPx: Number.NaN, heightPx: Number.POSITIVE_INFINITY, dpr: 10, dotWaveIntensity: 0.35 },
      ];

      const c2dEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const canvas = document.createElement('canvas');
        const renderer = createCanvas2dAuroraRenderer(canvas);
        expect(renderer).not.toBeNull();

        for (const patch of poisonFrames) {
          c2dEnv.clearFrameRecords();
          expect(() => renderer!.draw(makeDirectFrameInput(patch))).not.toThrow();
          expect(
            c2dEnv.c2dStats.nonFiniteArgs,
            `Canvas 2D received non-finite geometry args for patch=${JSON.stringify(patch)}`
          ).toEqual([]);
          expect(
            c2dEnv.c2dStats.badColorStrings,
            `Canvas 2D emitted invalid CSS color strings for patch=${JSON.stringify(patch)}`
          ).toEqual([]);
          expect(c2dEnv.c2dStats.getImageDataCalls).toBe(0);
          for (const css of c2dEnv.c2dStats.colorStrings) {
            const m = /rgba\(\d+,\d+,\d+,([\d.eE+-]+)\)/.exec(css);
            if (m) {
              const alpha = Number(m[1]);
              expect(alpha).toBeGreaterThanOrEqual(0);
              expect(alpha).toBeLessThanOrEqual(1);
            }
          }
        }

        // Poisoned non-finite / non-positive auroraIntensity or dotWaveIntensity emits 0 dots
        for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, 0]) {
          c2dEnv.clearFrameRecords();
          renderer!.draw(
            makeDirectFrameInput({ auroraIntensity: badVal, dotWaveIntensity: 0.35, matrixOpacity: 0 })
          );
          expect(c2dEnv.c2dStats.ellipseCalls).toBe(0);
          expect(c2dEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);

          c2dEnv.clearFrameRecords();
          renderer!.draw(
            makeDirectFrameInput({ auroraIntensity: 0.3, dotWaveIntensity: badVal, matrixOpacity: 0 })
          );
          expect(c2dEnv.c2dStats.ellipseCalls).toBe(0);
          expect(c2dEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);
        }

        renderer!.dispose();
      } finally {
        c2dEnv.restore();
      }
    });

    it('AuroraRippleEngine and sanitizeAuroraConfig recover exact calibrated defaults on undefined/NaN/Infinity, clamp out-of-range values, and never return dotMode', () => {
      // Exact defaults on undefined / null
      for (const raw of [undefined, null] as const) {
        const defaults = sanitizeAuroraConfig(raw, 'prism', 30, 'precision', 'Maple Mono');
        expect(defaults).toEqual({
          colorPreset: 'prism',
          frameRate: 'native',
          auroraIntensity: 0.3,
          dotWaveIntensity: 0.35,
          matrixOpacity: 0.4,
          motionSpeed: 1.0,
          edgeAurora: false,
          clickRipple: true,
          interactiveHover: true,
          maxFps: 30,
          motionTier: 'precision',
          monoFamily: 'Maple Mono',
        });
        expect('dotMode' in defaults).toBe(false);
      }

      // Config sanitization boundaries for auroraIntensity, dotWaveIntensity, matrixOpacity, motionSpeed
      expect(
        sanitizeAuroraConfig(
          { auroraIntensity: 0, dotWaveIntensity: 0, matrixOpacity: 0, motionSpeed: 0 } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        )
      ).toMatchObject({ auroraIntensity: 0, dotWaveIntensity: 0, matrixOpacity: 0, motionSpeed: 0 });
      expect(
        sanitizeAuroraConfig(
          { auroraIntensity: 1.5, dotWaveIntensity: 1.5, matrixOpacity: 1.0, motionSpeed: 2.0 } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        )
      ).toMatchObject({ auroraIntensity: 1.5, dotWaveIntensity: 1.5, matrixOpacity: 1.0, motionSpeed: 2.0 });
      expect(
        sanitizeAuroraConfig(
          { auroraIntensity: 99, dotWaveIntensity: 99, matrixOpacity: 99, motionSpeed: 99 } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        )
      ).toMatchObject({ auroraIntensity: 1.5, dotWaveIntensity: 1.5, matrixOpacity: 1.0, motionSpeed: 2.0 });
      expect(
        sanitizeAuroraConfig(
          { auroraIntensity: -5, dotWaveIntensity: -5, matrixOpacity: -5, motionSpeed: -5 } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        )
      ).toMatchObject({ auroraIntensity: 0, dotWaveIntensity: 0, matrixOpacity: 0, motionSpeed: 0 });
      expect(
        sanitizeAuroraConfig(
          {
            auroraIntensity: Number.NaN,
            dotWaveIntensity: Number.POSITIVE_INFINITY,
            matrixOpacity: Number.NEGATIVE_INFINITY,
            motionSpeed: Number.NaN,
          } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        )
      ).toMatchObject({
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: false,
        clickRipple: true,
        interactiveHover: true,
      });

      // Legacy dotMode values passed at runtime are stripped completely without clobbering siblings
      for (const legacyDotMode of ['spindle', 'perspective', 'circle', 123, null, {}]) {
        const sanitized = sanitizeAuroraConfig(
          {
            dotMode: legacyDotMode,
            auroraIntensity: 0.85,
            dotWaveIntensity: 0.72,
            matrixOpacity: 0.55,
            motionSpeed: 1.4,
            edgeAurora: false,
          } as never,
          'aurora',
          45,
          'precision',
          'Maple Mono'
        );
        expect('dotMode' in sanitized).toBe(false);
        expect(sanitized.auroraIntensity).toBeCloseTo(0.85, 5);
        expect(sanitized.dotWaveIntensity).toBeCloseTo(0.72, 5);
        expect(sanitized.matrixOpacity).toBeCloseTo(0.55, 5);
        expect(sanitized.motionSpeed).toBeCloseTo(1.4, 5);
        expect(sanitized.edgeAurora).toBe(false);
      }

      // edgeAurora sanitization: defaults to false when omitted/undefined/null/non-true, enables only on explicit true
      expect(sanitizeAuroraConfig(undefined, 'prism', 30, 'precision', 'Maple Mono').edgeAurora).toBe(
        false
      );
      expect(sanitizeAuroraConfig(null, 'prism', 30, 'precision', 'Maple Mono').edgeAurora).toBe(false);
      expect(
        sanitizeAuroraConfig({ auroraIntensity: 0.8 } as never, 'prism', 30, 'precision', 'Maple Mono')
          .edgeAurora
      ).toBe(false);
      expect(
        sanitizeAuroraConfig(
          { edgeAurora: undefined } as never,
          'prism',
          30,
          'precision',
          'Maple Mono'
        ).edgeAurora
      ).toBe(false);
      expect(
        sanitizeAuroraConfig({ edgeAurora: true } as never, 'prism', 30, 'precision', 'Maple Mono')
          .edgeAurora
      ).toBe(true);
      expect(
        sanitizeAuroraConfig({ edgeAurora: false } as never, 'prism', 30, 'precision', 'Maple Mono')
          .edgeAurora
      ).toBe(false);
      for (const nonBool of ['true', 'false', 1, 0, null, '']) {
        expect(
          sanitizeAuroraConfig(
            { edgeAurora: nonBool } as never,
            'prism',
            30,
            'precision',
            'Maple Mono'
          ).edgeAurora
        ).toBe(false);
      }

      const engEnv = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(4000);
      try {
        const engine = createAuroraRippleEngine(document, makeResolvedCfg(), makeSeededRandom(33));
        engine.resize(800, 600, 1);
        engEnv.clearFrameRecords();
        engine.triggerClick(Number.NaN, 100);
        engine.triggerClick(100, Number.POSITIVE_INFINITY);
        engine.setPointer(Number.NEGATIVE_INFINITY, Number.NaN);
        engine.resize(Number.NaN, -50, Number.POSITIVE_INFINITY);
        expect(engine.getDiagnostics().activeImpulses).toBe(0);
        expect(engEnv.glStats.nonFiniteUniforms).toEqual([]);
        engine.dispose();
      } finally {
        raf.restore();
        engEnv.restore();
      }
    });

    it('Canvas 2D renders bottom-only conformal perspective stretched ellipses (or arc fallback when ellipse is absent), respects edgeAurora & 30% top height, survives minimal mocks, and calls getImageData 0 times', () => {
      // 1. Full Canvas 2D mock with aurora + click ring + dotWaveIntensity: 0 (no dots)
      const auroraOnlyEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const renderer = createCanvas2dAuroraRenderer(document.createElement('canvas'))!;
        const w = 1280;
        const h = 720;
        renderer.draw(
          makeDirectFrameInput({
            widthPx: w,
            heightPx: h,
            auroraIntensity: 1.0,
            dotWaveIntensity: 0,
            matrixOpacity: 0,
            impulses: [{ x: 0.45, y: 0.35, ageSec: 0.25, amplitude: 1.0 }],
          })
        );

        // Verify base + bottom hero washes + compact 30%-height Top perimeter wash + compact Left perimeter wash + focal bloom
        expect(auroraOnlyEnv.c2dStats.fillRectCalls).toBe(6);
        const topWash = auroraOnlyEnv.c2dStats.fillRects.find(
          (r) => r.x === 0 && r.y === 0 && r.w === w && r.h > 0 && r.h <= h * 0.045
        );
        const leftWash = auroraOnlyEnv.c2dStats.fillRects.find(
          (r) => r.x === 0 && r.y === 0 && r.h === h && r.w > 0 && r.w <= w * 0.25
        );
        const bottomWash = auroraOnlyEnv.c2dStats.fillRects.find(
          (r) => r.x === 0 && r.y >= h * 0.5 && r.w === w && r.h > h * 0.2
        );
        expect(topWash, 'Canvas 2D missing compact 30%-height Top Region A perimeter wash (h <= 0.045 * H)').toBeDefined();
        expect(leftWash, 'Canvas 2D missing compact Left Region A perimeter wash').toBeDefined();
        expect(bottomWash, 'Canvas 2D missing bottom hero aurora wash').toBeDefined();
        expect(topWash!.h).toBeLessThan(bottomWash!.h * 0.2);

        // 4 layered curved silk veil ribbons (3 bottom hero + 1 compact 30%-height top titlebar veil strictly within upper 3%)
        expect(auroraOnlyEnv.c2dStats.fillCalls).toBe(4);
        expect(auroraOnlyEnv.c2dStats.filledPaths).toHaveLength(4);
        const topRibbons = auroraOnlyEnv.c2dStats.filledPaths.filter((p) => p.maxY <= h * 0.03);
        const bottomRibbons = auroraOnlyEnv.c2dStats.filledPaths.filter((p) => p.maxY > h * 0.5);
        expect(topRibbons, 'Canvas 2D top silk ribbon must stay strictly within upper 3% of height').toHaveLength(1);
        expect(bottomRibbons).toHaveLength(3);
        expect(auroraOnlyEnv.c2dStats.moveToCalls).toBe(4);
        expect(auroraOnlyEnv.c2dStats.lineToCalls).toBeGreaterThanOrEqual(4 * 50);
        expect(auroraOnlyEnv.c2dStats.closePathCalls).toBe(4);
        expect(auroraOnlyEnv.c2dStats.ellipseCalls).toBe(0);
        expect(auroraOnlyEnv.c2dStats.arcCalls).toBe(1); // 1 active click ring (stroked)
        expect(auroraOnlyEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);
        expect(auroraOnlyEnv.c2dStats.strokeCalls).toBe(1);
        expect(auroraOnlyEnv.c2dStats.createRadialGradientCalls).toBe(1);
        expect(auroraOnlyEnv.c2dStats.getImageDataCalls).toBe(0);
        renderer.dispose();
      } finally {
        auroraOnlyEnv.restore();
      }

      // 1b. Canvas 2D edgeAurora toggle (true vs false) across dark & light modes + multiple viewports
      const toggleEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const renderer = createCanvas2dAuroraRenderer(document.createElement('canvas'))!;
        const viewports = [
          { w: 1280, h: 720, dpr: 1 },
          { w: 1920, h: 1080, dpr: 2 },
          { w: 2400, h: 200, dpr: 1 },
          { w: 200, h: 2400, dpr: 1 },
        ];
        for (const scheme of ['dark', 'light'] as const) {
          const colors = resolveAuroraColors('prism', 'Maple Mono', document.documentElement, scheme);
          for (const vp of viewports) {
            const cssW = vp.w / vp.dpr;
            const cssH = vp.h / vp.dpr;

            toggleEnv.clearFrameRecords();
            renderer.draw(
              makeDirectFrameInput({
                widthPx: vp.w,
                heightPx: vp.h,
                dpr: vp.dpr,
                timeSec: 7.25,
                colors,
                auroraIntensity: 1.0,
                dotWaveIntensity: 0,
                matrixOpacity: 0,
                edgeAurora: true,
                impulses: [],
              })
            );
            expect(toggleEnv.c2dStats.fillRectCalls).toBe(6);
            const topWashesOn = toggleEnv.c2dStats.fillRects.filter(
              (r) => r.x === 0 && r.y === 0 && Math.abs(r.w - cssW) < 1e-4 && r.h > 0 && r.h < cssH
            );
            const leftWashesOn = toggleEnv.c2dStats.fillRects.filter(
              (r) => r.x === 0 && r.y === 0 && Math.abs(r.h - cssH) < 1e-4 && r.w > 0 && r.w < cssW
            );
            expect(topWashesOn, `${scheme} ${vp.w}x${vp.h} edgeAurora=true top wash`).toHaveLength(1);
            expect(topWashesOn[0].h).toBeLessThanOrEqual(cssH * 0.045 + 1e-6);
            expect(leftWashesOn, `${scheme} ${vp.w}x${vp.h} edgeAurora=true left wash`).toHaveLength(1);
            expect(toggleEnv.c2dStats.fillCalls).toBe(4);
            expect(toggleEnv.c2dStats.filledPaths).toHaveLength(4);
            expect(toggleEnv.c2dStats.filledPaths.filter((p) => p.maxY <= cssH * 0.03 + 1e-6)).toHaveLength(1);
            expect(toggleEnv.c2dStats.filledPaths.filter((p) => p.maxY > cssH * 0.5)).toHaveLength(3);
            expect(toggleEnv.c2dStats.getImageDataCalls).toBe(0);
            expect(toggleEnv.c2dStats.nonFiniteArgs).toEqual([]);
            expect(toggleEnv.c2dStats.badColorStrings).toEqual([]);

            toggleEnv.clearFrameRecords();
            renderer.draw(
              makeDirectFrameInput({
                widthPx: vp.w,
                heightPx: vp.h,
                dpr: vp.dpr,
                timeSec: 7.25,
                colors,
                auroraIntensity: 1.0,
                dotWaveIntensity: 0,
                matrixOpacity: 0,
                edgeAurora: false,
                impulses: [],
              })
            );
            expect(toggleEnv.c2dStats.fillRectCalls).toBe(4);
            const topWashesOff = toggleEnv.c2dStats.fillRects.filter(
              (r) => r.x === 0 && r.y === 0 && Math.abs(r.w - cssW) < 1e-4 && r.h > 0 && r.h < cssH
            );
            const leftWashesOff = toggleEnv.c2dStats.fillRects.filter(
              (r) => r.x === 0 && r.y === 0 && Math.abs(r.h - cssH) < 1e-4 && r.w > 0 && r.w < cssW
            );
            expect(topWashesOff, `${scheme} ${vp.w}x${vp.h} edgeAurora=false must draw 0 top wash`).toHaveLength(0);
            expect(leftWashesOff, `${scheme} ${vp.w}x${vp.h} edgeAurora=false must draw 0 left wash`).toHaveLength(0);
            expect(toggleEnv.c2dStats.fillCalls).toBe(3);
            expect(toggleEnv.c2dStats.moveToCalls).toBe(3);
            expect(toggleEnv.c2dStats.closePathCalls).toBe(3);
            expect(toggleEnv.c2dStats.filledPaths).toHaveLength(3);
            expect(toggleEnv.c2dStats.filledPaths.filter((p) => p.maxY <= cssH * 0.25)).toHaveLength(0);
            expect(toggleEnv.c2dStats.filledPaths.filter((p) => p.maxY > cssH * 0.5)).toHaveLength(3);
            expect(toggleEnv.c2dStats.getImageDataCalls).toBe(0);
            expect(toggleEnv.c2dStats.nonFiniteArgs).toEqual([]);
            expect(toggleEnv.c2dStats.badColorStrings).toEqual([]);
          }
        }
        renderer.dispose();
      } finally {
        toggleEnv.restore();
      }

      // 1c. Live engine.updateConfig({ edgeAurora: false }) & dotWaveIntensity toggles on Canvas 2D
      const c2dEngineEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      const c2dRaf = installManualRaf(4200);
      try {
        const cfgOn = makeResolvedCfg({
          edgeAurora: true,
          auroraIntensity: 1.0,
          dotWaveIntensity: 0,
          matrixOpacity: 0,
          motionTier: 'reduced',
        });
        const engine = createAuroraRippleEngine(document, cfgOn, makeSeededRandom(71));
        expect(engine.backend).toBe('canvas2d');
        engine.resize(1280, 720, 1);
        expect(c2dEngineEnv.c2dStats.fillRectCalls).toBe(6);
        expect(c2dEngineEnv.c2dStats.fillCalls).toBe(4);

        c2dEngineEnv.clearFrameRecords();
        engine.updateConfig({ ...cfgOn, edgeAurora: false });
        expect(c2dEngineEnv.c2dStats.fillRectCalls).toBe(4);
        expect(c2dEngineEnv.c2dStats.fillCalls).toBe(3);
        expect(c2dEngineEnv.c2dStats.filledPaths.filter((p) => p.maxY <= 720 * 0.25)).toHaveLength(0);

        // Enabling conformal perspective halftone lattice on Canvas 2D draws stretched ellipses (0 filled dot arcs)
        c2dEngineEnv.clearFrameRecords();
        engine.updateConfig({ ...cfgOn, dotWaveIntensity: 0.35 });
        expect(c2dEngineEnv.c2dStats.ellipseCalls).toBeGreaterThan(10);
        expect(c2dEngineEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);

        c2dEngineEnv.clearFrameRecords();
        engine.updateConfig({ ...cfgOn, dotWaveIntensity: 0 });
        expect(c2dEngineEnv.c2dStats.ellipseCalls).toBe(0);
        expect(c2dEngineEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);

        expect(c2dEngineEnv.c2dStats.getImageDataCalls).toBe(0);
        engine.dispose();
      } finally {
        c2dRaf.restore();
        c2dEngineEnv.restore();
      }

      // 2. Canvas 2D conformal perspective stretched ellipses geometry (radial-aligned center, wing stretch > center)
      const modeEnv = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      try {
        const renderer = createCanvas2dAuroraRenderer(document.createElement('canvas'))!;
        const w = 1280;
        const h = 720;

        modeEnv.clearFrameRecords();
        renderer.draw(
          makeDirectFrameInput({
            widthPx: w,
            heightPx: h,
            auroraIntensity: 0.3,
            dotWaveIntensity: 0.35,
            matrixOpacity: 0,
            impulses: [],
          })
        );
        expect(modeEnv.c2dStats.ellipseCalls).toBeGreaterThan(10);
        expect(modeEnv.c2dStats.arcs.filter((a) => a.kind === 'filled')).toHaveLength(0);
        expect(modeEnv.c2dStats.getImageDataCalls).toBe(0);
        expect(modeEnv.c2dStats.nonFiniteArgs).toEqual([]);
        expect(modeEnv.c2dStats.badColorStrings).toEqual([]);

        let centerMaxRatio = 0;
        let wingMaxRatio = 0;
        let centerPerspAngleSamples = 0;
        for (const bead of modeEnv.c2dStats.ellipses) {
          expect(bead.y).toBeGreaterThanOrEqual(h * 0.42);
          expect(bead.y).toBeLessThanOrEqual(h);
          expect(bead.ry).toBeGreaterThanOrEqual(bead.rx - 1e-6);
          expect(Number.isFinite(bead.rotation)).toBe(true);
          const ratio = bead.ry / bead.rx;
          const dx = Math.abs(bead.x - w * 0.5);
          if (dx < w * 0.08) {
            centerPerspAngleSamples += 1;
            if (ratio > centerMaxRatio) centerMaxRatio = ratio;
            // Aligned along conformal radial ray (near 0 rad at center, no +45 deg spindle tilt)
            expect(Math.abs(bead.rotation)).toBeLessThan(0.35);
          } else if (dx > w * 0.25) {
            if (ratio > wingMaxRatio) wingMaxRatio = ratio;
          }
        }
        expect(centerPerspAngleSamples).toBeGreaterThan(0);
        expect(wingMaxRatio).toBeGreaterThan(centerMaxRatio);

        renderer.dispose();
      } finally {
        modeEnv.restore();
      }

      // 3. Minimal mock omitting `ellipse` (retaining `arc`) falls back cleanly to bottom-only filled arcs
      const arcFallbackEnv = installInstrumentedCanvasEnv({
        webgl2Enabled: false,
        omitCanvas2dMethods: ['ellipse'],
      });
      try {
        const renderer = createCanvas2dAuroraRenderer(document.createElement('canvas'))!;
        const w = 1280;
        const h = 720;
        arcFallbackEnv.clearFrameRecords();
        expect(() =>
          renderer.draw(
            makeDirectFrameInput({
              widthPx: w,
              heightPx: h,
              auroraIntensity: 0.3,
              dotWaveIntensity: 0.35,
              matrixOpacity: 0,
              impulses: [],
            })
          )
        ).not.toThrow();

        const filledArcs = arcFallbackEnv.c2dStats.arcs.filter((a) => a.kind === 'filled');
        expect(filledArcs.length).toBeGreaterThan(10);
        for (const bead of filledArcs) {
          expect(bead.y).toBeGreaterThanOrEqual(h * 0.42);
          expect(bead.y).toBeLessThanOrEqual(h);
          expect(bead.r).toBeGreaterThan(0);
        }
        expect(arcFallbackEnv.c2dStats.getImageDataCalls).toBe(0);
        renderer.dispose();
      } finally {
        arcFallbackEnv.restore();
      }

      // 4. Exhaustive minimal Canvas 2D mock profiles omitting subsets & all optional methods
      const omitProfiles: MinimalCanvas2dOmit[][] = [
        ['ellipse'],
        ['ellipse', 'arc'],
        ['ellipse', 'save', 'restore', 'closePath', 'moveTo', 'lineTo', 'stroke'],
        ['save', 'restore', 'closePath'],
        ['ellipse', 'moveTo', 'lineTo', 'stroke', 'arc', 'beginPath', 'fill', 'setTransform'],
        ['ellipse', 'save', 'restore', 'closePath', 'moveTo', 'lineTo', 'stroke', 'arc', 'beginPath', 'fill', 'setTransform'],
        ['stroke'],
      ];

      for (const omitMethods of omitProfiles) {
        const minEnv = installInstrumentedCanvasEnv({
          webgl2Enabled: false,
          omitCanvas2dMethods: omitMethods,
        });
        try {
          const renderer = createCanvas2dAuroraRenderer(document.createElement('canvas'))!;
          expect(renderer).not.toBeNull();
          for (const scheme of ['dark', 'light'] as const) {
            for (const dotWaveIntensity of [0, 0.35]) {
              expect(() =>
                renderer.draw(
                  makeDirectFrameInput({
                    colors: resolveAuroraColors('aurora', 'Maple Mono', document.documentElement, scheme),
                    auroraIntensity: 0.3,
                    dotWaveIntensity,
                    matrixOpacity: 0.4,
                    impulses: [{ x: 0.5, y: 0.5, ageSec: 0.2, amplitude: 1.0 }],
                  })
                )
              ).not.toThrow();
            }
          }
          // Poisoned inputs under stripped Canvas 2D mock must never throw either.
          expect(() =>
            renderer.draw(
              makeDirectFrameInput({
                timeSec: Number.NaN,
                dpr: Number.POSITIVE_INFINITY,
                auroraIntensity: Number.POSITIVE_INFINITY,
                dotWaveIntensity: Number.NaN,
                pointerX: Number.NaN,
                pointerStrength: Number.POSITIVE_INFINITY,
                impulses: [{ x: Number.NaN, y: Number.POSITIVE_INFINITY, ageSec: -1, amplitude: Number.NaN }],
              })
            )
          ).not.toThrow();

          expect(minEnv.c2dStats.getImageDataCalls).toBe(0);
          expect(minEnv.c2dStats.nonFiniteArgs).toEqual([]);
          expect(minEnv.c2dStats.badColorStrings).toEqual([]);
          expect(minEnv.c2dStats.fillRectCalls).toBeGreaterThan(0);
          renderer.dispose();
        } finally {
          minEnv.restore();
        }
      }
    });
  });

  // ===========================================================================
  // VECTOR 4: All 6 Unified Color Themes × Dark/Light & Static Frame-0
  // ===========================================================================
  describe('4. All 6 Unified Color Themes × Dark/Light & Static Frame-0', () => {
    it('exercises all 6 presets × dark/light × (dotWaveIntensity=0 and 0.35) on WebGL2 with exact uSpectrum, uSpectrumFlow, uIsLight, zero uDotMode, 0 POINTS, and 0 VBOs', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(5000);
      try {
        expect(COLOR_THEME_PRESET_ORDER).toEqual([
          'prism',
          'aurora',
          'cobalt',
          'nebula',
          'amber',
          'mono',
        ]);

        const engine = createAuroraRippleEngine(
          document,
          makeResolvedCfg({ colorPreset: 'prism', dotWaveIntensity: 0, motionTier: 'reduced' }),
          makeSeededRandom(44)
        );
        document.body.appendChild(engine.canvas);
        engine.resize(960, 540, 1);

        const intensityCases = [0, 0.35, 0.9];

        for (const preset of COLOR_THEME_PRESET_ORDER) {
          for (const scheme of ['dark', 'light'] as const) {
            document.documentElement.setAttribute('data-apogee-scheme', scheme);
            engine.refreshTheme();
            const expectedStage = COLOR_THEME_PRESETS[preset][scheme].stage;
            const expectedSpectrumFlat = expectedStage.spectrumStops.flatMap(hexToRgb01Expected);
            const expectedIsLight = scheme === 'light' ? 1.0 : 0.0;

            for (const dotWaveIntensity of intensityCases) {
              env.clearFrameRecords();
              engine.updateConfig(
                makeResolvedCfg({
                  colorPreset: preset,
                  dotWaveIntensity,
                  auroraIntensity: 0.3,
                  matrixOpacity: 0.4,
                  motionTier: 'reduced',
                })
              );

              const expectedPasses: PassKind[] =
                dotWaveIntensity === 0
                  ? ['aurora', 'matrix']
                  : ['aurora', 'halftone-dot', 'matrix'];
              expect(
                env.glStats.draws.map((d) => d.pass),
                `Pass mismatch for ${preset}/${scheme}/dot=${dotWaveIntensity}`
              ).toEqual(expectedPasses);

              if (dotWaveIntensity > 0) {
                expect(env.glStats.draws[1].uniforms.uDotMode).toBeUndefined();
                expect(env.glStats.draws[1].uniforms.uAuroraIntensity).toBeCloseTo(0.3, 5);
                expect(env.glStats.draws[1].uniforms.uDotWaveIntensity).toBeCloseTo(dotWaveIntensity, 5);
              }

              for (const draw of env.glStats.draws) {
                expect(draw.mode).toBe(0x0004); // gl.TRIANGLES
                expect(draw.count).toBe(3);
                expect(draw.uniforms.uDotMode).toBeUndefined();
                const uSpec = draw.uniforms['uSpectrum[0]'] as number[];
                expect(Array.isArray(uSpec)).toBe(true);
                expect(uSpec).toHaveLength(18);
                for (let i = 0; i < 18; i += 1) {
                  expect(Number.isFinite(uSpec[i])).toBe(true);
                  expect(uSpec[i]).toBeGreaterThanOrEqual(0);
                  expect(uSpec[i]).toBeLessThanOrEqual(1);
                  expect(uSpec[i]).toBeCloseTo(expectedSpectrumFlat[i], 4);
                }
                expect(draw.uniforms.uSpectrumFlow).toBeCloseTo(expectedStage.spectrumFlow, 5);
                expect(draw.uniforms.uIsLight).toBe(expectedIsLight);
              }

              // Confirm mono stays near-achromatic while prism spans full spectrum flow.
              if (preset === 'mono') {
                expect(expectedStage.spectrumFlow).toBeCloseTo(0.35, 5);
                for (let stop = 0; stop < 6; stop += 1) {
                  const r = expectedSpectrumFlat[stop * 3];
                  const g = expectedSpectrumFlat[stop * 3 + 1];
                  const b = expectedSpectrumFlat[stop * 3 + 2];
                  expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(0.2);
                }
              } else if (preset === 'prism') {
                expect(expectedStage.spectrumFlow).toBeCloseTo(1.0, 5);
              }
            }
          }
        }

        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.vaosCreated).toBe(1);
        expect(env.glStats.nonFiniteUniforms).toEqual([]);
        engine.dispose();
      } finally {
        raf.restore();
        env.restore();
      }
    });

    it('exercises all 6 presets × dark/light × (dotWaveIntensity=0 and 0.35) on Canvas 2D fallback under click storms & hover sweeps with bottom-only conformal perspective ellipses and ZERO getImageData', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: false });
      const raf = installManualRaf(6000);
      try {
        const w = 640;
        const h = 360;
        const engine = createAuroraRippleEngine(
          document,
          makeResolvedCfg({ colorPreset: 'prism', dotWaveIntensity: 0 }),
          makeSeededRandom(55)
        );
        document.body.appendChild(engine.canvas);
        expect(engine.backend).toBe('canvas2d');
        engine.resize(w, h, 1);

        for (const preset of COLOR_THEME_PRESET_ORDER) {
          for (const scheme of ['dark', 'light'] as const) {
            document.documentElement.setAttribute('data-apogee-scheme', scheme);
            engine.refreshTheme();
            for (const dotWaveIntensity of [0, 0.35]) {
              env.clearFrameRecords();
              engine.updateConfig(
                makeResolvedCfg({
                  colorPreset: preset as ColorThemePreset,
                  dotWaveIntensity,
                  auroraIntensity: 0.3,
                  matrixOpacity: 0.4,
                })
              );
              engine.setPointer(200, 150);
              engine.triggerClick(320, 180);
              engine.triggerClick(120, 260);
              raf.advanceFrames(2, 25);

              expect(env.c2dStats.getImageDataCalls).toBe(0);
              expect(env.c2dStats.nonFiniteArgs).toEqual([]);
              expect(env.c2dStats.badColorStrings).toEqual([]);
              expect(env.c2dStats.fillRectCalls).toBeGreaterThan(0);
              expect(env.c2dStats.fillCalls).toBeGreaterThanOrEqual(4); // 4 silk ribbons drawn

              const filledArcs = env.c2dStats.arcs.filter((a) => a.kind === 'filled');
              if (dotWaveIntensity === 0) {
                expect(env.c2dStats.ellipseCalls).toBe(0);
                expect(filledArcs).toHaveLength(0);
              } else {
                expect(env.c2dStats.ellipseCalls).toBeGreaterThan(0);
                expect(filledArcs).toHaveLength(0);
                for (const bead of env.c2dStats.ellipses) {
                  expect(bead.y).toBeGreaterThanOrEqual(h * 0.42);
                  expect(bead.y).toBeLessThanOrEqual(h);
                }
              }
            }
          }
        }

        engine.dispose();
      } finally {
        raf.restore();
        env.restore();
      }
    });

    it('produces deterministic static Frame-0 draws with strict 0 FPS stop under motionTier reduced/off and motionSpeed: 0 across 2-pass and 3-pass conformal halftone modes', () => {
      for (const dotWaveIntensity of [0, 0.35]) {
        for (const staticVariant of [
          { label: 'reduced', patch: { motionTier: 'reduced' as const, motionSpeed: 1.0 } },
          { label: 'off', patch: { motionTier: 'off' as const, motionSpeed: 1.0 } },
          { label: 'motionSpeed=0', patch: { motionTier: 'precision' as const, motionSpeed: 0 } },
        ]) {
          const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
          const raf = installManualRaf(7000);
          try {
            const cfg = makeResolvedCfg({
              dotWaveIntensity,
              ...staticVariant.patch,
            });
            const engA = createAuroraRippleEngine(document, cfg, makeSeededRandom(77));
            engA.resize(640, 360, 1);
            const snapA = {
              draws: [...env.glStats.draws],
              cellBytes: env.glStats.lastCellBytes ? Array.from(env.glStats.lastCellBytes) : null,
            };

            const tag = `${staticVariant.label}/dot=${dotWaveIntensity}`;
            expect(engA.getDiagnostics().frameCount, tag).toBe(1);
            expect(engA.getDiagnostics().running, tag).toBe(false);
            expect(raf.pendingCount(), `${tag} must stop at 0 FPS`).toBe(0);
            expect(snapA.draws[0].uniforms.uTime).toBe(0);
            expect(snapA.draws.map((d) => d.pass)).toEqual(
              dotWaveIntensity === 0
                ? ['aurora', 'matrix']
                : ['aurora', 'halftone-dot', 'matrix']
            );
            if (dotWaveIntensity > 0) {
              expect(snapA.draws[1].uniforms.uDotMode, tag).toBeUndefined();
            }

            if (staticVariant.patch.motionTier !== 'precision') {
              // In reduced/off tiers, clicks & pointer moves must NOT wake rAF or inject impulses.
              engA.triggerClick(320, 180);
              engA.setPointer(100, 100);
              expect(engA.getDiagnostics().activeImpulses).toBe(0);
              expect(engA.getDiagnostics().waveActive).toBe(false);
              expect(engA.getDiagnostics().running).toBe(false);
              expect(raf.pendingCount()).toBe(0);
            }

            // Second identical run produces byte-for-byte identical Frame-0 output.
            env.clearFrameRecords();
            const engB = createAuroraRippleEngine(document, cfg, makeSeededRandom(77));
            engB.resize(640, 360, 1);
            const snapB = {
              draws: [...env.glStats.draws],
              cellBytes: env.glStats.lastCellBytes ? Array.from(env.glStats.lastCellBytes) : null,
            };

            expect(snapB.draws).toEqual(snapA.draws);
            expect(snapB.cellBytes).toEqual(snapA.cellBytes);

            engA.dispose();
            engB.dispose();
          } finally {
            raf.restore();
            env.restore();
          }
        }
      }

      // Transitioning precision -> reduced mid-click clears active impulses/waves and halts rAF immediately.
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(8000);
      try {
        const engine = createAuroraRippleEngine(
          document,
          makeResolvedCfg({ motionTier: 'precision', dotWaveIntensity: 0.9 }),
          makeSeededRandom(88)
        );
        engine.resize(640, 360, 1);
        engine.triggerClick(320, 180);
        raf.flushNext(20);
        expect(engine.getDiagnostics().activeImpulses).toBe(1);
        expect(engine.getDiagnostics().waveActive).toBe(true);
        expect(raf.pendingCount()).toBe(1);

        engine.updateConfig(makeResolvedCfg({ motionTier: 'reduced', dotWaveIntensity: 0.9 }));
        expect(engine.getDiagnostics().activeImpulses).toBe(0);
        expect(engine.getDiagnostics().waveActive).toBe(false);
        expect(engine.getDiagnostics().running).toBe(false);
        expect(raf.pendingCount()).toBe(0);
        engine.dispose();
      } finally {
        raf.restore();
        env.restore();
      }
    });
  });

  // ===========================================================================
  // VECTOR 5: PerfGovernor Suspension & Zero-Residue Resource Balance
  // ===========================================================================
  describe('5. PerfGovernor Suspension & Zero-Residue Resource Balance', () => {
    it('setSuspended(true) freezes rAF immediately (0 FPS) mid-click impulse and resumes cleanly on setSuspended(false)', () => {
      for (const dotWaveIntensity of [0.9, 0]) {
        const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(9000);
        try {
          const engine = createAuroraRippleEngine(
            document,
            makeResolvedCfg({ dotWaveIntensity, motionSpeed: 1.0 }),
            makeSeededRandom(99)
          );
          document.body.appendChild(engine.canvas);
          engine.resize(1024, 600, 1);

          engine.setPointer(700, 300);
          engine.triggerClick(512, 300);
          raf.advanceFrames(2, 20);
          expect(engine.getDiagnostics().running).toBe(true);
          expect(engine.getDiagnostics().activeImpulses).toBe(1);
          expect(engine.getDiagnostics().waveActive).toBe(true);

          // Hard-suspend mid-impulse.
          const framesBeforeSuspend = engine.getDiagnostics().frameCount;
          engine.setSuspended(true);
          engine.setSuspended(true); // idempotent
          expect(engine.getDiagnostics().running).toBe(false);
          expect(raf.pendingCount()).toBe(0);

          // Clicks, pointer moves, and rAF flushes while suspended must stay strictly 0 FPS.
          env.clearFrameRecords();
          engine.triggerClick(200, 200);
          engine.setPointer(100, 100);
          expect(raf.flushNext(500)).toBe(0);
          expect(engine.getDiagnostics().frameCount).toBe(framesBeforeSuspend);
          expect(env.glStats.draws).toHaveLength(0);

          // Resume cleanly: rAF restarts and continues without explosion.
          engine.setSuspended(false);
          engine.setSuspended(false); // idempotent
          expect(engine.getDiagnostics().running).toBe(true);
          expect(raf.pendingCount()).toBe(1);

          raf.advanceFrames(2, 20);
          expect(engine.getDiagnostics().frameCount).toBeGreaterThan(framesBeforeSuspend);
          expect(env.glStats.nonFiniteUniforms).toEqual([]);

          engine.dispose();
        } finally {
          raf.restore();
          env.restore();
        }
      }
    });

    it('integrates PerfGovernor states (streaming, scrolling, blurred, hidden -> active) through wallpaperPlugin across default 3-pass and 2-pass modes with 0 POINTS and 0 VBOs', () => {
      for (const dotWaveIntensity of [0.9, 0]) {
        const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
        const raf = installManualRaf(10000);
        const ac = new AbortController();
        try {
          const cfg = makeDefaultPluginConfig({
            auroraRipple: { dotWaveIntensity, auroraIntensity: 0.3, matrixOpacity: 0.4 },
          });
          const status: WallpaperStatus = {
            workerRunning: false,
            paused: true,
            activeFps: 0,
            mediaUrl: null,
            backend: 'off',
            lastError: null,
          };
          const host = new HostAdapter(document);
          const domHub = new DomEventHub();
          const lifecycle = new HostLifecycleStream(host, domHub, document);
          const perf = new PerfGovernor(host);
          const fontLoader = new LocalFontLoader(
            { origin: 'http://127.0.0.1:43210', token: 'test-token' },
            { doc: document, fetch: vi.fn() as unknown as typeof fetch }
          );
          const ctx: PluginContext = {
            host,
            domHub,
            lifecycle,
            fontLoader,
            perf,
            rpc: { buildMediaUrl: (p: string) => `http://127.0.0.1:43210${p}` } as unknown as RpcClient,
            surfaceRole: 'primary',
            getConfig: () => cfg,
            patchConfig: vi.fn(),
            getCapabilities: () => null,
            getWallpaperStatus: () => status,
            getAdaptivePalette: () => null,
            getTelemetry: () => null,
            getActivePlugins: () => ['wallpaper'],
            getDiagnostics: () => host.inspectDiagnostics('primary'),
            onStateChange: () => {},
          };

          wallpaperPlugin.mount(ctx, ac.signal);
          raf.flushNext(16);
          expect(raf.pendingCount()).toBe(1);

          window.dispatchEvent(
            new PointerEvent('pointerdown', { button: 0, clientX: 400, clientY: 250 })
          );
          raf.flushNext(16);

          for (const pauseState of ['streaming', 'scrolling', 'blurred', 'hidden'] as ActivityState[]) {
            wallpaperPlugin.onActivity?.(pauseState);
            expect(raf.pendingCount(), `PerfGovernor '${pauseState}' must freeze at 0 FPS`).toBe(0);

            wallpaperPlugin.onActivity?.('active');
            expect(raf.pendingCount(), `Returning to 'active' from '${pauseState}' must resume`).toBe(1);
            raf.flushNext(16);
          }

          // Strictly 0 gl.POINTS and 0 VBO allocations across the entire plugin lifecycle.
          expect(env.glStats.draws.filter((d) => d.mode === 0x0000)).toHaveLength(0);
          expect(env.glStats.buffersCreated).toBe(0);
          expect(env.glStats.vaosCreated).toBe(1);
          if (dotWaveIntensity === 0) {
            expect(env.glStats.draws.filter((d) => d.pass === 'halftone-dot')).toHaveLength(0);
          } else {
            expect(env.glStats.draws.filter((d) => d.pass === 'halftone-dot').length).toBeGreaterThan(0);
          }

          ac.abort();
          expect(raf.pendingCount()).toBe(0);
          expect(document.getElementById('apogee-bg-stage')).toBeNull();
          lifecycle.dispose();
          domHub.dispose();
          perf.dispose();
        } finally {
          ac.abort();
          raf.restore();
          env.restore();
        }
      }
    });

    it('balances 100% of WebGL2 shaders, programs, VAOs (cycles * 1), VBOs (0), textures (cycles * 2), and WEBGL_lose_context across 5 mount/resize/click/draw/dispose cycles', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(11000);
      try {
        const cycles = 5;
        for (let cycle = 1; cycle <= cycles; cycle += 1) {
          const engine = createAuroraRippleEngine(
            document,
            makeResolvedCfg({
              dotWaveIntensity: cycle % 2 === 0 ? 0 : 0.35,
            }),
            makeSeededRandom(100 + cycle)
          );
          const canvas = engine.canvas;
          document.body.appendChild(canvas);
          engine.resize(800, 480, 1.5);
          engine.triggerClick(400, 240);
          raf.advanceFrames(2, 20);

          engine.dispose();
          // Double dispose must be strictly idempotent.
          engine.dispose();

          expect(env.glStats.shadersDeleted, `cycle ${cycle}: leaked shaders`).toBe(
            env.glStats.shadersCreated
          );
          expect(env.glStats.programsDeleted, `cycle ${cycle}: leaked programs`).toBe(
            env.glStats.programsCreated
          );
          expect(env.glStats.vaosDeleted, `cycle ${cycle}: leaked VAOs`).toBe(
            env.glStats.vaosCreated
          );
          expect(env.glStats.buffersCreated, `cycle ${cycle}: unexpected VBO allocation`).toBe(0);
          expect(env.glStats.buffersDeleted, `cycle ${cycle}: leaked VBOs`).toBe(0);
          expect(env.glStats.texturesDeleted, `cycle ${cycle}: leaked textures`).toBe(
            env.glStats.texturesCreated
          );
          expect(env.glStats.loseContextCalls, `cycle ${cycle}: loseContext mismatch`).toBe(cycle);
          expect(raf.pendingCount(), `cycle ${cycle}: lingering rAF`).toBe(0);
          expect(canvas.width).toBe(0);
          expect(canvas.height).toBe(0);
          expect(canvas.isConnected).toBe(false);

          // Post-dispose mutations and context events must be total no-ops.
          const drawsAfterDispose = env.glStats.draws.length;
          expect(() => {
            canvas.dispatchEvent(new Event('webglcontextlost'));
            canvas.dispatchEvent(new Event('webglcontextrestored'));
            engine.resize(1280, 720, 1);
            engine.updateConfig(makeResolvedCfg({ colorPreset: 'amber' }));
            engine.setSuspended(false);
            engine.refreshTheme();
            engine.triggerClick(100, 100);
            engine.setPointer(100, 100);
            engine.clearPointer();
            engine.paintNow();
          }).not.toThrow();
          expect(env.glStats.draws.length).toBe(drawsAfterDispose);
          expect(raf.pendingCount()).toBe(0);
        }

        // Exact resource allocation counts across all 5 cycles.
        expect(env.glStats.shadersCreated).toBe(cycles * 6);
        expect(env.glStats.shadersDeleted).toBe(cycles * 6);
        expect(env.glStats.programsCreated).toBe(cycles * 3);
        expect(env.glStats.programsDeleted).toBe(cycles * 3);
        expect(env.glStats.vaosCreated).toBe(cycles * 1);
        expect(env.glStats.vaosDeleted).toBe(cycles * 1);
        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.buffersDeleted).toBe(0);
        expect(env.glStats.texturesCreated).toBe(cycles * 2);
        expect(env.glStats.texturesDeleted).toBe(cycles * 2);
        expect(env.glStats.loseContextCalls).toBe(cycles);
        expect(env.glStats.draws.filter((d) => d.mode === 0x0000)).toHaveLength(0);
      } finally {
        raf.restore();
        env.restore();
      }
    });

    it('recovers cleanly from mid-session webglcontextlost -> webglcontextrestored preserving conformal halftone state with zero uDotMode, 0 VBOs, and zero residual leaks', () => {
      const env = installInstrumentedCanvasEnv({ webgl2Enabled: true });
      const raf = installManualRaf(12000);
      try {
        const engine = createAuroraRippleEngine(
          document,
          makeResolvedCfg({ auroraIntensity: 0.3, dotWaveIntensity: 0.35 }),
          makeSeededRandom(120)
        );
        const canvas = engine.canvas;
        document.body.appendChild(canvas);
        engine.resize(960, 540, 1);
        raf.flushNext(20);

        // Simulate GPU context loss -> rAF must stop immediately (0 FPS).
        const lostEvent = new Event('webglcontextlost', { cancelable: true });
        canvas.dispatchEvent(lostEvent);
        expect(lostEvent.defaultPrevented).toBe(true);
        expect(engine.getDiagnostics().running).toBe(false);
        expect(raf.pendingCount()).toBe(0);

        // Simulate GPU context restoration -> rebuilds 3 programs + 1 VAO + 2 textures + 0 VBOs and resumes 3-pass conformal halftone with zero uDotMode.
        env.clearFrameRecords();
        canvas.dispatchEvent(new Event('webglcontextrestored'));
        expect(env.glStats.draws.map((d) => d.pass)).toEqual([
          'aurora',
          'halftone-dot',
          'matrix',
        ]);
        expect(env.glStats.draws[1].uniforms.uDotMode).toBeUndefined();
        expect(env.glStats.draws[1].uniforms.uAuroraIntensity).toBeCloseTo(0.3, 5);
        expect(env.glStats.draws[1].uniforms.uDotWaveIntensity).toBeCloseTo(0.35, 5);
        expect(env.glStats.buffersCreated).toBe(0);
        expect(env.glStats.vaosCreated).toBe(2); // 1 initial + 1 restored
        expect(env.glStats.programsCreated).toBe(6); // 3 initial + 3 restored
        expect(env.glStats.texturesCreated).toBe(4); // 2 initial + 2 restored
        expect(engine.getDiagnostics().running).toBe(true);
        expect(raf.pendingCount()).toBe(1);

        engine.dispose();
        expect(env.glStats.loseContextCalls).toBe(1);
        expect(raf.pendingCount()).toBe(0);
      } finally {
        raf.restore();
        env.restore();
      }
    });
  });
});
