import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  computeBevelConeClarity,
  computeBevelOpticalThickness,
  evaluateBeerLambertGlassTint,
  type GpuGlassSurfaceDescriptor,
  type Rgb01,
} from '../index';

// ============================================================================
// DETERMINISTIC HARNESSES & GLSL STATIC ANALYZERS
// ============================================================================

function setViewportSize(width: number, height: number, dpr = 1): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: height,
  });
}

function mockLayoutBox(
  el: HTMLElement,
  box: { width: number; height: number; left?: number; top?: number }
): void {
  const left = box.left ?? 0;
  const top = box.top ?? 0;
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: box.width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: box.height });
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      top,
      width: box.width,
      height: box.height,
      right: left + box.width,
      bottom: top + box.height,
      x: left,
      y: top,
      toJSON: () => ({ left, top, width: box.width, height: box.height }),
    }),
  });
}

interface ManualRafHarness {
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNow = 1000): ManualRafHarness {
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  const queue = new Map<number, FrameRequestCallback>();

  const rafImpl = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const cafImpl = (id: number): void => {
    queue.delete(id);
  };

  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;
  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;

  return {
    flushAll(maxSteps = 120, stepMs = 16): number {
      let ran = 0;
      while (queue.size > 0 && ran < maxSteps) {
        const snapshot = Array.from(queue.entries());
        queue.clear();
        now += stepMs;
        for (const [, cb] of snapshot) {
          cb(now);
        }
        ran += 1;
      }
      return ran;
    },
    restore(): void {
      queue.clear();
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCaf;
    },
  };
}

interface CapturedShader {
  readonly contextId: number;
  readonly shaderType: 'vertex' | 'fragment';
  readonly source: string;
}

interface CapturedDrawUniforms {
  readonly contextId: number;
  readonly programId: number;
  readonly uniforms: Record<string, unknown>;
}

interface ShaderSpyWebGL2Harness {
  readonly shaders: CapturedShader[];
  readonly draws: CapturedDrawUniforms[];
  readonly getImageDataCalls: () => number;
  restore(): void;
}

function installShaderSpyWebGL2(): ShaderSpyWebGL2Harness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const shaders: CapturedShader[] = [];
  const draws: CapturedDrawUniforms[] = [];
  let nextContextId = 1;
  let getImageDataCount = 0;

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === '2d') {
      const ctx2d = {
        canvas: this,
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn(),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w * h * 4)),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          getImageDataCount += 1;
          return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
        }),
      };
      return ctx2d as unknown as CanvasRenderingContext2D;
    }

    if (type !== 'webgl2') {
      return null;
    }

    const contextId = nextContextId++;
    let nextSeq = 1;
    let currentProgram: { id: number } | null = null;
    let boundFbo: object | null = null;

    const uniformLocNames = new Map<object, string>();
    const uniformValues = new Map<string, unknown>();
    const loseContextExt = { loseContext: vi.fn() };

    const gl: Record<string, unknown> = {
      canvas: this,
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      DYNAMIC_DRAW: 0x88e8,
      FLOAT: 0x1406,
      HALF_FLOAT: 0x140b,
      UNSIGNED_BYTE: 0x1401,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      RGBA16F: 0x881a,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      LINEAR: 0x2601,
      NEAREST: 0x2600,
      REPEAT: 0x2901,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      UNPACK_ALIGNMENT: 0x0cf5,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TEXTURE4: 0x84c4,
      TEXTURE5: 0x84c5,
      TEXTURE6: 0x84c6,
      TEXTURE7: 0x84c7,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      SRC_ALPHA: 0x0302,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      ONE_MINUS_SRC_COLOR: 0x0301,
      DST_COLOR: 0x0306,
      ONE_MINUS_DST_COLOR: 0x0307,
      FUNC_ADD: 0x8006,
      MAX: 0x8008,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,
      MAX_TEXTURE_SIZE: 0x0d33,

      isContextLost: vi.fn(() => false),
      getParameter: vi.fn((pname: number) => {
        if (pname === 0x0d33) return 4096;
        return 0;
      }),
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_lose_context') return loseContextExt;
        if (name === 'EXT_color_buffer_float') return {};
        return null;
      }),

      createShader: vi.fn((shaderType: number) => ({
        id: nextSeq++,
        shaderType,
        src: '',
      })),
      shaderSource: vi.fn((shader: { shaderType: number; src: string }, src: string) => {
        shader.src = src;
        shaders.push({
          contextId,
          shaderType: shader.shaderType === 0x8b30 ? 'fragment' : 'vertex',
          source: src,
        });
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      getShaderInfoLog: vi.fn(() => ''),
      deleteShader: vi.fn(),

      createProgram: vi.fn(() => ({ id: nextSeq++ })),
      attachShader: vi.fn(),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      getProgramInfoLog: vi.fn(() => ''),
      deleteProgram: vi.fn(),
      useProgram: vi.fn((prog: { id: number } | null) => {
        currentProgram = prog;
      }),

      createVertexArray: vi.fn(() => ({ id: nextSeq++ })),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),

      createBuffer: vi.fn(() => ({ id: nextSeq++ })),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),

      createTexture: vi.fn(() => ({ id: nextSeq++ })),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn(),
      texParameteri: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      texImage2D: vi.fn(),
      texSubImage2D: vi.fn(),

      createFramebuffer: vi.fn(() => ({ id: nextSeq++ })),
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
        boundFbo = fbo;
      }),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn(),

      getUniformLocation: vi.fn((_prog: object, name: string) => {
        const loc = { id: nextSeq++, name };
        uniformLocNames.set(loc, name);
        return loc;
      }),
      uniform1i: vi.fn((loc: object | null, v: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, v);
      }),
      uniform2f: vi.fn((loc: object | null, x: number, y: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, [x, y]);
      }),
      uniform3f: vi.fn((loc: object | null, x: number, y: number, z: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, [x, y, z]);
      }),
      uniform4f: vi.fn((loc: object | null, x: number, y: number, z: number, w: number) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, [x, y, z, w]);
      }),
      uniform4fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, Array.from(arr));
      }),
      uniform1fv: vi.fn((loc: object | null, arr: Float32Array | number[]) => {
        const name = loc ? uniformLocNames.get(loc) : undefined;
        if (name) uniformValues.set(name, Array.from(arr));
      }),

      viewport: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      scissor: vi.fn(),
      blendFunc: vi.fn(),
      blendFuncSeparate: vi.fn(),
      blendEquation: vi.fn(),
      blendEquationSeparate: vi.fn(),
      colorMask: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      flush: vi.fn(),
      finish: vi.fn(),
      drawArrays: vi.fn(() => {
        if (boundFbo === null && currentProgram) {
          draws.push({
            contextId,
            programId: currentProgram.id,
            uniforms: Object.fromEntries(uniformValues.entries()),
          });
        }
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    shaders,
    draws,
    getImageDataCalls: () => getImageDataCount,
    restore(): void {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

function stripGlslComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/**
 * Extracts a top-level GLSL function definition (signature + balanced `{ ... }` body) by name.
 */
function extractGlslFunction(src: string, fnName: string): string | null {
  const clean = stripGlslComments(src);
  const re = new RegExp(`\\b[A-Za-z_][A-Za-z0-9_]*\\s+${fnName}\\s*\\(`);
  const match = re.exec(clean);
  if (!match) return null;

  const start = match.index;
  const openBrace = clean.indexOf('{', start);
  if (openBrace < 0) return null;

  let depth = 0;
  for (let i = openBrace; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return clean.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * Extracts all balanced `pow(base, exp)` calls from comment-stripped GLSL.
 */
function extractPowCalls(
  src: string
): Array<{ base: string; exp: string; full: string; context: string }> {
  const clean = stripGlslComments(src);
  const calls: Array<{ base: string; exp: string; full: string; context: string }> = [];
  const re = /\bpow\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    const openParen = clean.indexOf('(', m.index);
    let depth = 0;
    let commaIdx = -1;
    let closeParen = -1;
    for (let i = openParen; i < clean.length; i += 1) {
      const ch = clean[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          closeParen = i;
          break;
        }
      } else if (ch === ',' && depth === 1 && commaIdx < 0) {
        commaIdx = i;
      }
    }
    if (commaIdx > openParen && closeParen > commaIdx) {
      calls.push({
        base: clean.slice(openParen + 1, commaIdx).trim(),
        exp: clean.slice(commaIdx + 1, closeParen).trim(),
        full: clean.slice(m.index, closeParen + 1),
        context: clean.slice(Math.max(0, m.index - 120), Math.min(clean.length, closeParen + 40)),
      });
    }
  }
  return calls;
}

/**
 * Verifies whether a GLSL expression is provably non-negative (`>= 0.0`) statically,
 * recursively checking simple local variable assignments when `expr` is an identifier.
 */
function isPowCallProvablySafe(
  call: { base: string; exp: string; full: string; context: string },
  fullShader: string
): boolean {
  if (isProvablyNonNegativeGlslExpr(call.base, fullShader)) {
    return true;
  }
  // Explicitly accept guarded helper pattern: `x <= 1e-7 ? 0.0 : pow(x, e)` or `x > 0.0 ? pow(x, e) : 0.0`
  const ident = call.base.trim();
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(ident)) {
    const escapedFull = call.full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const guardTernaryA = new RegExp(
      `\\b${ident}\\s*<=?\\s*(?:0(?:\\.0*)?|[0-9]*\\.?[0-9]+e-[0-9]+)\\s*\\?\\s*0\\.0\\s*:\\s*${escapedFull}`
    );
    const guardTernaryB = new RegExp(
      `\\b${ident}\\s*>=?\\s*(?:0(?:\\.0*)?|[0-9]*\\.?[0-9]+e-[0-9]+)\\s*\\?\\s*${escapedFull}`
    );
    if (guardTernaryA.test(call.context) || guardTernaryB.test(call.context)) {
      return true;
    }
  }
  return false;
}

function splitTopLevelBinary(expr: string, ops: readonly string[]): string[] | null {
  let depth = 0;
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth -= 1;
    else if (depth === 0 && ops.includes(ch)) {
      // Skip scientific notation like 1e-7 or 1e+5
      if ((ch === '+' || ch === '-') && i > 0 && /[0-9.]e$/i.test(expr.slice(0, i))) {
        continue;
      }
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (parts.length === 0) return null;
  parts.push(expr.slice(start).trim());
  return parts;
}

function isProvablyNonNegativeGlslExpr(
  expr: string,
  fullShader: string,
  visited = new Set<string>()
): boolean {
  let trimmed = expr.trim();
  // Strip outer balanced parens only if they wrap the entire expression
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') {
        depth -= 1;
        if (depth === 0 && i < trimmed.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll) break;
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed.length === 0) return false;
  if (/^(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:e[+-]?[0-9]+)?f?$/i.test(trimmed)) {
    return Number.parseFloat(trimmed) >= 0;
  }
  // Subtraction at top level is NEVER assumed non-negative unless wrapped in max/clamp/abs
  if (splitTopLevelBinary(trimmed, ['-']) !== null) {
    return false;
  }
  // Sum of non-negative terms is non-negative
  const addParts = splitTopLevelBinary(trimmed, ['+']);
  if (addParts !== null) {
    return addParts.every((p) => isProvablyNonNegativeGlslExpr(p, fullShader, new Set(visited)));
  }
  // Product / quotient of non-negative terms is non-negative
  const mulParts = splitTopLevelBinary(trimmed, ['*', '/']);
  if (mulParts !== null) {
    return mulParts.every((p) => isProvablyNonNegativeGlslExpr(p, fullShader, new Set(visited)));
  }
  // Explicit non-negative clamping/guards
  if (/^(?:max|abs|length|distance|exp|exp2|sqrt|smoothstep)\s*\(/.test(trimmed)) {
    if (trimmed.startsWith('max')) {
      const open = trimmed.indexOf('(');
      const inner = trimmed.slice(open + 1, trimmed.lastIndexOf(')'));
      let depth = 0;
      const args: string[] = [];
      let start = 0;
      for (let i = 0; i < inner.length; i += 1) {
        if (inner[i] === '(') depth += 1;
        else if (inner[i] === ')') depth -= 1;
        else if (inner[i] === ',' && depth === 0) {
          args.push(inner.slice(start, i).trim());
          start = i + 1;
        }
      }
      args.push(inner.slice(start).trim());
      return args.some((a) =>
        /^(?:vec[234]\s*\(\s*)?(?:0(?:\.0*)?|0?\.[0-9]+|[0-9]*\.?[0-9]+e-[0-9]+|[1-9][0-9]*(?:\.[0-9]*)?)\s*\)?$/.test(
          a
        )
      );
    }
    return true;
  }
  if (/^clamp\s*\(/.test(trimmed)) {
    const open = trimmed.indexOf('(');
    let depth = 0;
    const commas: number[] = [];
    for (let i = open; i < trimmed.length; i += 1) {
      if (trimmed[i] === '(') depth += 1;
      else if (trimmed[i] === ')') depth -= 1;
      else if (trimmed[i] === ',' && depth === 1) commas.push(i);
    }
    if (commas.length >= 2) {
      const minArg = trimmed.slice(commas[0] + 1, commas[1]).trim();
      return /^(?:vec[234]\s*\(\s*)?(?:0(?:\.0*)?|[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)\s*\)?$/.test(
        minArg
      );
    }
  }
  // If expr is a plain identifier, trace its declaration/assignment in the shader
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed) && !visited.has(trimmed)) {
    visited.add(trimmed);
    const assignRe = new RegExp(
      `(?:\\b(?:float|vec2|vec3|vec4)\\s+)?\\b${trimmed}\\s*=\\s*([^;]+);`,
      'g'
    );
    const assignments: string[] = [];
    let am: RegExpExecArray | null;
    while ((am = assignRe.exec(fullShader)) !== null) {
      assignments.push(am[1].trim());
    }
    if (assignments.length > 0) {
      return assignments.every((rhs) => isProvablyNonNegativeGlslExpr(rhs, fullShader, visited));
    }
  }
  return false;
}

/**
 * Checks for ESSL 3.00 illegal struct-valued ternary expressions (`cond ? structVal : structVal`).
 */
function findStructTernaryViolations(src: string): string[] {
  const clean = stripGlslComments(src);
  const structNames = new Set<string>();
  const structDeclRe = /\bstruct\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  let sm: RegExpExecArray | null;
  while ((sm = structDeclRe.exec(clean)) !== null) {
    structNames.add(sm[1]);
  }
  if (structNames.size === 0) return [];

  const structVars = new Set<string>();
  const structFns = new Set<string>();
  for (const sName of structNames) {
    const fnRe = new RegExp(`\\b${sName}\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`, 'g');
    let fm: RegExpExecArray | null;
    while ((fm = fnRe.exec(clean)) !== null) {
      structFns.add(fm[1]);
    }
    const varRe = new RegExp(`\\b${sName}\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*(?:[=;,)])`, 'g');
    let vm: RegExpExecArray | null;
    while ((vm = varRe.exec(clean)) !== null) {
      structVars.add(vm[1]);
    }
  }

  const violations: string[] = [];
  for (let i = 0; i < clean.length; i += 1) {
    if (clean[i] !== '?') continue;
    // Extract ternary true/false branches up to enclosing `;`, `)`, or `,`
    let depth = 0;
    let colonPos = -1;
    let endPos = clean.length;
    for (let j = i + 1; j < clean.length; j += 1) {
      const ch = clean[j];
      if (ch === '(' || ch === '[') depth += 1;
      else if (ch === ')' || ch === ']') {
        if (depth === 0) {
          endPos = j;
          break;
        }
        depth -= 1;
      } else if (ch === ':' && depth === 0 && colonPos < 0) {
        colonPos = j;
      } else if ((ch === ';' || ch === ',') && depth === 0) {
        endPos = j;
        break;
      }
    }
    if (colonPos < 0) continue;
    const branchA = clean.slice(i + 1, colonPos).trim();
    const branchB = clean.slice(colonPos + 1, endPos).trim();
    const isStructExpr = (expr: string): boolean => {
      const unwrapped = expr.trim().replace(/^\((.*)\)$/, '$1').trim();
      for (const sName of structNames) {
        if (new RegExp(`^${sName}\\s*\\(`).test(unwrapped)) return true;
      }
      for (const fn of structFns) {
        if (new RegExp(`^${fn}\\s*\\(`).test(unwrapped)) return true;
      }
      for (const v of structVars) {
        if (unwrapped === v) return true;
      }
      return false;
    };
    if (isStructExpr(branchA) || isStructExpr(branchB)) {
      violations.push(clean.slice(Math.max(0, i - 30), Math.min(clean.length, endPos + 1)));
    }
  }
  return violations;
}

/**
 * Verifies that `dFdx` / `dFdy` / `fwidth` are never invoked inside non-uniform branches
 * (`if`/`else`/`for`/`while` blocks conditioned on per-fragment non-uniform variables).
 */
function findNonUniformDerivativeCalls(src: string): string[] {
  const clean = stripGlslComments(src);
  const uniformNames = new Set<string>();
  const uniformRe = /\buniform\s+(?:(?:highp|mediump|lowp)\s+)?[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  let um: RegExpExecArray | null;
  while ((um = uniformRe.exec(clean)) !== null) {
    uniformNames.add(um[1]);
  }

  const isUniformCondition = (cond: string): boolean => {
    const idents = cond.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
    const keywords = new Set(['true', 'false', 'int', 'float', 'bool', 'abs', 'max', 'min']);
    for (const id of idents) {
      if (keywords.has(id)) continue;
      if (!uniformNames.has(id)) return false;
    }
    return true;
  };

  interface ScopeEntry {
    readonly kind: 'fn' | 'uniform-branch' | 'non-uniform-branch' | 'other';
    readonly label: string;
  }

  const violations: string[] = [];
  const stack: ScopeEntry[] = [];
  let pendingBranch: ScopeEntry | null = null;

  // Also detect helper functions that invoke dFdx/dFdy/fwidth so calling them from a
  // non-uniform branch is caught inter-procedurally.
  const derivHelperFns = new Set<string>();
  const fnHeaderRe = /\b[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^)]*\)\s*\{/g;
  let fm: RegExpExecArray | null;
  while ((fm = fnHeaderRe.exec(clean)) !== null) {
    const fnName = fm[1];
    if (fnName === 'main' || fnName === 'if' || fnName === 'for' || fnName === 'while') continue;
    const body = extractGlslFunction(clean, fnName);
    if (body && /\b(?:dFdx|dFdy|fwidth)\s*\(/.test(body)) {
      derivHelperFns.add(fnName);
    }
  }

  let i = 0;
  while (i < clean.length) {
    // Check direct derivative call
    const derivMatch = /^(?:dFdx|dFdy|fwidth)\s*\(/.exec(clean.slice(i));
    if (derivMatch && (i === 0 || !/[A-Za-z0-9_]/.test(clean[i - 1]))) {
      const badScope = stack.find((s) => s.kind === 'non-uniform-branch');
      if (badScope) {
        violations.push(`${derivMatch[0]}...) inside non-uniform ${badScope.label}`);
      }
      i += derivMatch[0].length;
      continue;
    }

    // Check inter-procedural call to a helper containing derivatives
    if (derivHelperFns.size > 0 && (i === 0 || !/[A-Za-z0-9_]/.test(clean[i - 1]))) {
      const callMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(clean.slice(i));
      if (callMatch && derivHelperFns.has(callMatch[1])) {
        const badScope = stack.find((s) => s.kind === 'non-uniform-branch');
        if (badScope) {
          violations.push(`helper ${callMatch[1]}(...) with derivatives inside non-uniform ${badScope.label}`);
        }
      }
    }

    // Track `if (...)`, `for (...)`, `while (...)`, `else`
    const kwMatch = /^(if|for|while)\s*\(/.exec(clean.slice(i));
    if (kwMatch && (i === 0 || !/[A-Za-z0-9_]/.test(clean[i - 1]))) {
      const kw = kwMatch[1];
      const openParen = i + kwMatch[0].length - 1;
      let depth = 0;
      let closeParen = openParen;
      for (let j = openParen; j < clean.length; j += 1) {
        if (clean[j] === '(') depth += 1;
        else if (clean[j] === ')') {
          depth -= 1;
          if (depth === 0) {
            closeParen = j;
            break;
          }
        }
      }
      const cond = clean.slice(openParen + 1, closeParen).trim();
      const kind: ScopeEntry['kind'] =
        kw === 'if' && isUniformCondition(cond) ? 'uniform-branch' : 'non-uniform-branch';
      pendingBranch = { kind, label: `${kw} (${cond})` };

      // Handle single-statement body without `{`
      let after = closeParen + 1;
      while (after < clean.length && /\s/.test(clean[after])) after += 1;
      if (clean[after] !== '{') {
        const semi = clean.indexOf(';', after);
        if (semi > after && pendingBranch.kind === 'non-uniform-branch') {
          const singleStmt = clean.slice(after, semi);
          if (/\b(?:dFdx|dFdy|fwidth)\s*\(/.test(singleStmt)) {
            violations.push(`derivative in single-stmt ${pendingBranch.label}: ${singleStmt}`);
          }
        }
        pendingBranch = null;
      }
      i = closeParen + 1;
      continue;
    }

    const elseMatch = /^else\b/.exec(clean.slice(i));
    if (elseMatch && (i === 0 || !/[A-Za-z0-9_]/.test(clean[i - 1]))) {
      // If followed by `if`, let the `if` handler classify it; if followed by `{`, keep conservative non-uniform unless preceded by uniform if
      let after = i + 4;
      while (after < clean.length && /\s/.test(clean[after])) after += 1;
      if (clean.slice(after, after + 2) !== 'if') {
        pendingBranch = { kind: 'non-uniform-branch', label: 'else' };
      }
      i += 4;
      continue;
    }

    if (clean[i] === '{') {
      stack.push(pendingBranch ?? { kind: 'other', label: '{' });
      pendingBranch = null;
    } else if (clean[i] === '}') {
      stack.pop();
    }
    i += 1;
  }

  return violations;
}

function chroma(rgb: Rgb01): number {
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
}

function luma(rgb: Rgb01): number {
  return rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
}

function linearMixRgb(bg: Rgb01, tint: Rgb01, t: number): [number, number, number] {
  return [
    bg[0] + (tint[0] - bg[0]) * t,
    bg[1] + (tint[1] - bg[1]) * t,
    bg[2] + (tint[2] - bg[2]) * t,
  ];
}

function makeGpuSurface(
  id: string,
  overrides: Partial<GpuGlassSurfaceDescriptor> = {}
): GpuGlassSurfaceDescriptor {
  return {
    id,
    left: 40,
    top: 60,
    width: 320,
    height: 180,
    cornerRadius: 16,
    squircleExponent: 2.8,
    opacity: 1,
    pointLight: true,
    zOrder: 0,
    ...overrides,
  };
}

// ============================================================================
// SUITE 1: DEPTH-VARYING BEVEL CONE-SPREAD CLARITY & OPTICAL THICKNESS
// ============================================================================

describe('Adversarial: Depth-Varying Bevel Cone-Spread Clarity & Optical Thickness', () => {
  describe('computeBevelConeClarity', () => {
    it('peaks at exact 0.62 at the polished outer chamfer (depthPx <= 0) for all valid bevel widths', () => {
      const bevelWidths = [0.1001, 0.25, 1, 8, 24, 64, 500, 1e6];
      const chamferDepths = [0, -1e-9, -0.5, -12, -1e5, -1e308];

      for (const bw of bevelWidths) {
        for (const d of chamferDepths) {
          const clarity = computeBevelConeClarity(d, bw);
          expect(Number.isFinite(clarity)).toBe(true);
          expect(clarity).toBeCloseTo(0.62, 12);
          expect(clarity).toBeLessThanOrEqual(0.62);
          expect(clarity).toBeGreaterThanOrEqual(0);
        }
      }
    });

    it('is strictly monotonically non-increasing across depthPx in [0, bevelWidthPx], scale-invariant, and hits strict 0 at >= 0.72 * bevelWidthPx', () => {
      for (const bw of [0.2, 6, 16, 24, 48, 120]) {
        const steps = 400;
        let prev = computeBevelConeClarity(0, bw);
        expect(prev).toBeCloseTo(0.62, 12);

        for (let i = 1; i <= steps; i += 1) {
          const depth = (i / steps) * bw;
          const val = computeBevelConeClarity(depth, bw);
          expect(Number.isFinite(val)).toBe(true);
          expect(val).toBeGreaterThanOrEqual(0);
          expect(val).toBeLessThanOrEqual(0.62);
          expect(val).toBeLessThanOrEqual(prev);
          prev = val;
        }

        // Strictly positive inside the active bevel zone (0 <= u < 0.72) and strictly decreasing
        const c0 = computeBevelConeClarity(0, bw);
        const c1 = computeBevelConeClarity(0.1 * bw, bw);
        const c2 = computeBevelConeClarity(0.25 * bw, bw);
        const c3 = computeBevelConeClarity(0.5 * bw, bw);
        const c4 = computeBevelConeClarity(0.71 * bw, bw);
        expect(c0).toBeGreaterThan(c1);
        expect(c1).toBeGreaterThan(c2);
        expect(c2).toBeGreaterThan(c3);
        expect(c3).toBeGreaterThan(c4);
        expect(c4).toBeGreaterThan(0);

        // Strict 0 at and beyond 0.72 * bevelWidthPx so flat frosted interior stays 100% on L2 blur
        for (const interiorDepth of [
          0.72 * bw,
          0.72 * bw + 1e-9,
          0.75 * bw,
          0.99 * bw,
          bw,
          bw * 2,
          bw * 1000,
        ]) {
          expect(computeBevelConeClarity(interiorDepth, bw)).toBe(0);
        }
      }

      // Dimensionless scale invariance: depends solely on depthPx / bevelWidthPx
      for (const u of [0, 0.08, 0.135, 0.25, 0.45, 0.7, 0.72, 0.9]) {
        expect(computeBevelConeClarity(u * 12, 12)).toBeCloseTo(
          computeBevelConeClarity(u * 48, 48),
          12
        );
      }

      // Smooth continuity at piecewise knee u = 0.135 and taper cutoff u = 0.72 (zero jump cliffs)
      expect(
        Math.abs(
          computeBevelConeClarity((0.135 - 1e-6) * 24, 24) -
            computeBevelConeClarity((0.135 + 1e-6) * 24, 24)
        )
      ).toBeLessThan(1e-4);
      expect(computeBevelConeClarity(0.719 * 24, 24)).toBeLessThan(1e-3);
      expect(computeBevelConeClarity(0.72 * 24, 24)).toBe(0);
    });

    it('handles hostile and degenerate inputs (bevelWidth <= 0.1, negative, NaN, ±Infinity, extreme depths) safely without NaN or throw', () => {
      const degenerateWidths = [0.1, 0.099999, 0.01, 0, -0, -1, -24, -1e9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      const hostileDepths = [
        -1e308,
        -100,
        -0.5,
        0,
        Number.MIN_VALUE,
        0.05,
        10,
        1e308,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ];

      for (const bw of degenerateWidths) {
        for (const d of hostileDepths) {
          const val = computeBevelConeClarity(d, bw);
          expect(Number.isFinite(val)).toBe(true);
          expect(val).toBe(0);
        }
      }

      // Non-finite depth with valid bevel width must return strict 0
      for (const badDepth of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(computeBevelConeClarity(badDepth, 24)).toBe(0);
      }
    });
  });

  describe('computeBevelOpticalThickness', () => {
    it('transitions smoothly and monotonically from 0.55 at chamfer (depthPx <= 0) to 1.0 at depthPx >= bevelWidthPx when edgeMask > 0.5', () => {
      for (const bw of [0.2, 8, 24, 60]) {
        // Chamfer and exterior depths clamp cleanly to 0.55
        expect(computeBevelOpticalThickness(0, bw)).toBeCloseTo(0.55, 12);
        expect(computeBevelOpticalThickness(-5, bw, 1)).toBeCloseTo(0.55, 12);
        expect(computeBevelOpticalThickness(-1e308, bw, 0.501)).toBeCloseTo(0.55, 12);

        // Midpoint smoothstep(0, 1, 0.5) === 0.5 => 0.55 + 0.45 * 0.5 = 0.775
        expect(computeBevelOpticalThickness(0.5 * bw, bw, 1)).toBeCloseTo(0.775, 12);

        // Interior at and beyond bevelWidthPx hits exact 1.0
        expect(computeBevelOpticalThickness(bw, bw, 1)).toBe(1.0);
        expect(computeBevelOpticalThickness(bw * 3, bw, 1)).toBe(1.0);
        expect(computeBevelOpticalThickness(1e9, bw, 1)).toBe(1.0);

        // Dense monotonicity & smoothness check (no step jumps)
        const steps = 400;
        let prev = computeBevelOpticalThickness(0, bw, 1);
        let maxStep = 0;
        for (let i = 1; i <= steps; i += 1) {
          const d = (i / steps) * bw;
          const val = computeBevelOpticalThickness(d, bw, 1);
          expect(Number.isFinite(val)).toBe(true);
          expect(val).toBeGreaterThanOrEqual(prev);
          expect(val).toBeGreaterThanOrEqual(0.55);
          expect(val).toBeLessThanOrEqual(1.0);
          maxStep = Math.max(maxStep, val - prev);
          prev = val;
        }
        // Smoothstep max derivative is 1.5 => max step over 400 samples is 0.45 * 1.5 / 400 = 0.0016875
        expect(maxStep).toBeLessThan(0.0025);
      }
    });

    it('returns exact 1.0 whenever bevelWidthPx <= 0.1, edgeMask <= 0.5, or any argument is non-finite', () => {
      // bevelWidthPx <= 0.1
      for (const bw of [0.1, 0.0999, 0, -0, -5, -1e6]) {
        expect(computeBevelOpticalThickness(0, bw, 1)).toBe(1.0);
        expect(computeBevelOpticalThickness(0.05, bw, 1)).toBe(1.0);
      }

      // edgeMask <= 0.5 (exclude cutouts / open edges)
      for (const mask of [0.5, 0.4999, 0.25, 0, -0, -1, -100]) {
        expect(computeBevelOpticalThickness(0, 24, mask)).toBe(1.0);
        expect(computeBevelOpticalThickness(6, 24, mask)).toBe(1.0);
        expect(computeBevelOpticalThickness(-2, 24, mask)).toBe(1.0);
      }

      // Non-finite inputs in any parameter
      const badNums = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (const bad of badNums) {
        expect(computeBevelOpticalThickness(bad, 24, 1)).toBe(1.0);
        expect(computeBevelOpticalThickness(4, bad, 1)).toBe(1.0);
        expect(computeBevelOpticalThickness(4, 24, bad)).toBe(1.0);
      }

      // Exact boundary transitions just above thresholds (bevelWidth > 0.1, edgeMask > 0.5)
      expect(computeBevelOpticalThickness(0, 0.10001, 1)).toBeCloseTo(0.55, 12);
      expect(computeBevelOpticalThickness(0, 24, 0.50001)).toBeCloseTo(0.55, 12);
    });
  });
});

// ============================================================================
// SUITE 2: BEER-LAMBERT PHYSICAL OPTICAL-PATH ABSORPTION
// ============================================================================

describe('Adversarial: Beer-Lambert Physical Optical-Path Absorption (evaluateBeerLambertGlassTint)', () => {
  it('is an exact clamped identity when opacity <= 0 or opticalDepthScale <= 0', () => {
    const backdrops: Rgb01[] = [
      [0, 0, 0],
      [1, 1, 1],
      [0.23, 0.51, 0.87],
      [-0.4, 0.5, 2.7], // must clamp bg to [0, 1]
    ];
    const tints: Rgb01[] = [
      [0, 0, 0],
      [1, 1, 1],
      [0.24, 0.84, 0.6],
    ];

    for (const bg of backdrops) {
      const expected: [number, number, number] = [
        Math.min(1, Math.max(0, bg[0])),
        Math.min(1, Math.max(0, bg[1])),
        Math.min(1, Math.max(0, bg[2])),
      ];
      for (const tint of tints) {
        for (const badOp of [0, -0, -0.25, -100, Number.NaN, Number.NEGATIVE_INFINITY]) {
          expect(evaluateBeerLambertGlassTint(bg, tint, badOp, 1.0, 0.9)).toEqual(expected);
        }
        for (const badDepth of [0, -0, -0.5, -50, Number.NaN, Number.NEGATIVE_INFINITY]) {
          expect(evaluateBeerLambertGlassTint(bg, tint, 0.6, badDepth, 0.9)).toEqual(expected);
        }
      }
    }
  });

  it('delivers strictly higher chromatic richness than linear mix over bright backdrops without milky white wash', () => {
    const coloredTints: Array<{ name: string; rgb: Rgb01; dominantIdx: number; absorbedIdx: number }> = [
      { name: 'emerald #3dd699', rgb: [0x3d / 255, 0xd6 / 255, 0x99 / 255], dominantIdx: 1, absorbedIdx: 0 },
      { name: 'amber #f5a623', rgb: [0xf5 / 255, 0xa6 / 255, 0x23 / 255], dominantIdx: 0, absorbedIdx: 2 },
      { name: 'violet #a78bfa', rgb: [0xa7 / 255, 0x8b / 255, 0xfa / 255], dominantIdx: 2, absorbedIdx: 1 },
      { name: 'cobalt #5b8cff', rgb: [0x5b / 255, 0x8c / 255, 0xff / 255], dominantIdx: 2, absorbedIdx: 0 },
    ];
    const brightBackdrops: Rgb01[] = [
      [0.75, 0.8, 0.9],
      [0.85, 0.85, 0.85],
      [0.72, 0.84, 0.88],
    ];
    const opacities = [0.1, 0.2, 0.35, 0.5];

    for (const { name, rgb: tint, dominantIdx, absorbedIdx } of coloredTints) {
      for (const bg of brightBackdrops) {
        for (const op of opacities) {
          const beer = evaluateBeerLambertGlassTint(bg, tint, op, 1.0);
          const lin = linearMixRgb(bg, tint, op);

          // Strictly within [0, 1]
          for (const ch of beer) {
            expect(Number.isFinite(ch)).toBe(true);
            expect(ch).toBeGreaterThanOrEqual(0);
            expect(ch).toBeLessThanOrEqual(1);
          }

          // Strictly richer chromatic spread (max - min) than flat linear mix
          expect(
            chroma(beer),
            `${name} at op=${op} over [${bg.join(',')}] should beat linear mix chroma`
          ).toBeGreaterThan(chroma(lin));

          // Non-milky physical absorption: absorbed complementary channel drops strictly deeper than linear mix
          expect(
            beer[absorbedIdx],
            `${name} absorbed channel should attenuate deeper than linear mix`
          ).toBeLessThan(lin[absorbedIdx]);

          // Dominant hue channel remains higher than absorbed channel
          expect(beer[dominantIdx]).toBeGreaterThan(beer[absorbedIdx]);
        }
      }
    }
  });

  it('maintains strictly positive bounded semantic tint legibility over pure black [0, 0, 0]', () => {
    const black: Rgb01 = [0, 0, 0];
    const tints: Array<{ rgb: Rgb01; dominantIdx: number }> = [
      { rgb: [0x3d / 255, 0xd6 / 255, 0x99 / 255], dominantIdx: 1 },
      { rgb: [0xf5 / 255, 0xa6 / 255, 0x23 / 255], dominantIdx: 0 },
      { rgb: [0xa7 / 255, 0x8b / 255, 0xfa / 255], dominantIdx: 2 },
    ];

    for (const { rgb: tint, dominantIdx } of tints) {
      const outLow = evaluateBeerLambertGlassTint(black, tint, 0.2, 1.0, 0.25);
      const outDef = evaluateBeerLambertGlassTint(black, tint, 0.2, 1.0, 0.42);
      const outHigh = evaluateBeerLambertGlassTint(black, tint, 0.6, 1.0, 0.65);

      for (const out of [outLow, outDef, outHigh]) {
        expect(Math.max(...out)).toBeGreaterThan(0);
        expect(out[dominantIdx]).toBe(Math.max(...out));
        for (const ch of out) {
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(1);
        }
      }

      // Monotonic increase with scatterFloor & opacity over pure black
      expect(luma(outDef)).toBeGreaterThan(luma(outLow));
      expect(luma(outHigh)).toBeGreaterThan(luma(outDef));

      // Zero scatterFloor on chromatic tint over pure black produces pure absorption ([0,0,0])
      expect(evaluateBeerLambertGlassTint(black, tint, 0.5, 1.0, 0)).toEqual([0, 0, 0]);
    }
  });

  it('preserves smooth monotonic luminance lift for bright achromatic frosted white tints over dark backdrops despite ln(1) = 0', () => {
    const darkBackdrops: Rgb01[] = [
      [0, 0, 0],
      [0.06, 0.07, 0.09],
      [0.18, 0.18, 0.18],
    ];
    const whiteTint: Rgb01 = [1, 1, 1];

    for (const bg of darkBackdrops) {
      let prevLum = luma(bg);
      for (const op of [0.1, 0.25, 0.5, 0.75, 1.0]) {
        const out = evaluateBeerLambertGlassTint(bg, whiteTint, op, 1.0, 0.42);
        const lum = luma(out);
        expect(lum).toBeGreaterThan(prevLum);
        expect(lum).toBeLessThanOrEqual(1.0);
        prevLum = lum;

        // Even with scatterFloor = 0, frosted white MUST NOT collapse to identity over dark backdrops
        const outZeroScatter = evaluateBeerLambertGlassTint(bg, whiteTint, op, 1.0, 0.0);
        expect(luma(outZeroScatter)).toBeGreaterThan(luma(bg));
      }
    }

    // Neutral gray backdrop + pure white tint stays strictly achromatic (zero hue shift)
    const neutralOut = evaluateBeerLambertGlassTint([0.12, 0.12, 0.12], whiteTint, 0.4, 1.0);
    expect(neutralOut[0]).toBeCloseTo(neutralOut[1], 12);
    expect(neutralOut[1]).toBeCloseTo(neutralOut[2], 12);
  });

  it('attenuates bright backdrops monotonically with dark smoky tints as opacity and opticalDepthScale (bevel vs interior) increase', () => {
    const smokyTint: Rgb01 = [0.05, 0.06, 0.08];
    const brightBg: Rgb01 = [0.88, 0.9, 0.94];

    // Monotonic attenuation with increasing opacity
    let prevOpLum = luma(brightBg);
    for (const op of [0.05, 0.15, 0.3, 0.5, 0.75, 1.0]) {
      const out = evaluateBeerLambertGlassTint(brightBg, smokyTint, op, 1.0);
      const lum = luma(out);
      expect(lum).toBeLessThan(prevOpLum);
      expect(lum).toBeGreaterThanOrEqual(0);
      prevOpLum = lum;
    }

    // Monotonic attenuation with increasing opticalDepthScale: thin bevel transmits strictly more light than thick interior slab
    const chamferThickness = computeBevelOpticalThickness(0, 24, 1); // 0.55
    const midBevelThickness = computeBevelOpticalThickness(12, 24, 1); // 0.775
    const interiorThickness = computeBevelOpticalThickness(24, 24, 1); // 1.0
    const thickSlab = 1.6;

    const lChamfer = luma(evaluateBeerLambertGlassTint(brightBg, smokyTint, 0.35, chamferThickness));
    const lMid = luma(evaluateBeerLambertGlassTint(brightBg, smokyTint, 0.35, midBevelThickness));
    const lInterior = luma(evaluateBeerLambertGlassTint(brightBg, smokyTint, 0.35, interiorThickness));
    const lThick = luma(evaluateBeerLambertGlassTint(brightBg, smokyTint, 0.35, thickSlab));

    expect(lChamfer).toBeGreaterThan(lMid);
    expect(lMid).toBeGreaterThan(lInterior);
    expect(lInterior).toBeGreaterThan(lThick);
  });

  it('survives pure black tint [0, 0, 0] (no log(0) Infinity/NaN), out-of-range values, NaN, and ±Infinity strictly inside [0, 1]', () => {
    // Pure black tint MUST NOT produce NaN or Infinity from log(0)
    for (const op of [0.01, 0.25, 0.5, 1.0, 5.0]) {
      for (const depth of [0.5, 1.0, 2.0, 10.0]) {
        const res = evaluateBeerLambertGlassTint([0.8, 0.8, 0.8], [0, 0, 0], op, depth, 0.42);
        for (const ch of res) {
          expect(Number.isFinite(ch)).toBe(true);
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(1);
        }
      }
    }

    const hostileTriples: Rgb01[] = [
      [-5, 999, -0.001],
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [0, 0, 0],
      [1e308, -1e308, 0.5],
    ];
    const hostileScalars = [-100, -0.01, 0, 0.5, 9999, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

    for (const bg of hostileTriples) {
      for (const tint of hostileTriples) {
        for (const op of hostileScalars) {
          for (const ds of [-5, 0, 1, 999, Number.NaN, Number.POSITIVE_INFINITY]) {
            const out = evaluateBeerLambertGlassTint(bg, tint, op, ds, Number.NaN);
            expect(out).toHaveLength(3);
            for (const ch of out) {
              expect(Number.isFinite(ch)).toBe(true);
              expect(ch).toBeGreaterThanOrEqual(0);
              expect(ch).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    }

    // Saturation clamping: values above upper bounds clamp cleanly and never mutate inputs
    const bgFixed: [number, number, number] = [0.7, 0.75, 0.8];
    const tintFixed: [number, number, number] = [0.24, 0.84, 0.6];
    expect(evaluateBeerLambertGlassTint(bgFixed, tintFixed, 1.0, 2.0, 1.0)).toEqual(
      evaluateBeerLambertGlassTint(bgFixed, tintFixed, 5.0, 50.0, 10.0)
    );
    expect(bgFixed).toEqual([0.7, 0.75, 0.8]);
    expect(tintFixed).toEqual([0.24, 0.84, 0.6]);

    // Smooth continuity across tau = 1e-5 identity threshold (zero sudden step)
    const belowEps = evaluateBeerLambertGlassTint([0.7, 0.8, 0.9], [0.2, 0.8, 0.5], 0.9e-5, 1.0);
    const aboveEps = evaluateBeerLambertGlassTint([0.7, 0.8, 0.9], [0.2, 0.8, 0.5], 1.1e-5, 1.0);
    for (let c = 0; c < 3; c += 1) {
      expect(Math.abs(aboveEps[c] - belowEps[c])).toBeLessThan(1e-4);
    }

    // Deterministic 200-iteration hostile PRNG fuzzing
    let seed = 0x1a2b3c4d;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 0; i < 200; i += 1) {
      const bg: Rgb01 = [-2 + rand() * 5, -2 + rand() * 5, -2 + rand() * 5];
      const tint: Rgb01 = [-2 + rand() * 5, -2 + rand() * 5, -2 + rand() * 5];
      const op = -1 + rand() * 4;
      const ds = -1 + rand() * 5;
      const sf = -1 + rand() * 3;
      const out = evaluateBeerLambertGlassTint(bg, tint, op, ds, sf);
      for (const ch of out) {
        expect(Number.isFinite(ch)).toBe(true);
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(1);
      }
    }
  });
});

// ============================================================================
// SUITE 3: LIVE WEBGL2 FRAGMENT SHADER VERIFICATION & SAFETY INVARIANTS
// ============================================================================

describe('Adversarial: Live WebGL2 Fragment Shader Verification & Safety Invariants', () => {
  let raf: ManualRafHarness;
  const disposables: Array<{ dispose(): void }> = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    setViewportSize(1440, 900, 1);
    raf = installManualRaf();
  });

  afterEach(() => {
    while (disposables.length > 0) {
      try {
        disposables.pop()!.dispose();
      } catch {
        // Ignore cleanup errors from partially-failed assertions.
      }
    }
    raf.restore();
    vi.restoreAllMocks();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function captureBothLiveFragmentShaders(): {
    spy: ShaderSpyWebGL2Harness;
    gpuFragSrc: string;
    pointLightFragSrc: string;
    gpuQuadPads: number[];
    pointLightQuadPads: number[];
  } {
    const spy = installShaderSpyWebGL2();

    // Mount stage + root for GpuGlassCompositor
    const stage = document.createElement('div');
    stage.id = STAGE_ELEMENT_ID;
    stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
    stage.setAttribute('data-apogee-stage-opacity', '1');
    const stageCanvas = document.createElement('canvas');
    stageCanvas.width = 1440;
    stageCanvas.height = 900;
    stage.appendChild(stageCanvas);
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(stage);
    document.body.appendChild(root);

    // 1. Live compile & draw GpuGlassCompositor
    const shadersBeforeGpu = spy.shaders.length;
    const drawsBeforeGpu = spy.draws.length;
    const compositor = track(new GpuGlassCompositor(document));
    expect(compositor.isActive()).toBe(true);
    compositor.upsertSurface(makeGpuSurface('gpu-card-1'));
    compositor.setCursor(120, 120, true, true);
    raf.flushAll();
    const gpuShaders = spy.shaders.slice(shadersBeforeGpu);
    const gpuDraws = spy.draws.slice(drawsBeforeGpu);

    // 2. Live compile & draw GlassPointLightEngine (driven via SoftGlassEngine Plane-3 local-underlay)
    const shadersBeforePl = spy.shaders.length;
    const drawsBeforePl = spy.draws.length;
    const sgEngine = track(new SoftGlassEngine(document, { sdfMapMode: 'data-url' }));
    const hostEl = document.createElement('div');
    mockLayoutBox(hostEl, { left: 200, top: 200, width: 280, height: 140 });
    root.appendChild(hostEl);
    sgEngine.attachSurface(hostEl, {
      viewportCulling: false,
      pointLight: true,
      pointLightLayer: 'local-underlay',
    });
    sgEngine.setPointLightCursor(260, 260, true, true);
    raf.flushAll();
    const plShaders = spy.shaders.slice(shadersBeforePl);
    const plDraws = spy.draws.slice(drawsBeforePl);

    const gpuFrag = gpuShaders.find(
      (s) => s.shaderType === 'fragment' && s.source.includes('uTexInterior')
    );
    const plFrag = plShaders.find(
      (s) => s.shaderType === 'fragment' && s.source.includes('uRenderRole')
    );

    expect(gpuFrag, 'Expected GpuGlassCompositor to compile glass fragment shader').toBeDefined();
    expect(plFrag, 'Expected GlassPointLightEngine to compile point-light fragment shader').toBeDefined();

    const gpuQuadPads = gpuDraws
      .map((d) => d.uniforms.uQuadPad)
      .filter((v): v is number => typeof v === 'number');
    const pointLightQuadPads = plDraws
      .map((d) => d.uniforms.uQuadPad)
      .filter((v): v is number => typeof v === 'number');

    return {
      spy,
      gpuFragSrc: gpuFrag!.source,
      pointLightFragSrc: plFrag!.source,
      gpuQuadPads,
      pointLightQuadPads,
    };
  }

  it('verifies Tier-1 GpuGlassCompositor samples BOTH uTexInterior (L2) and uTexRimLocal (L1) weighted by coneClarity with zero extra texture units or cone uniforms', () => {
    const { spy, gpuFragSrc } = captureBothLiveFragmentShaders();
    try {
      const clean = stripGlslComments(gpuFragSrc);

      // Must compute coneClarity inside the bevel refraction block matching TS reference constants
      expect(clean).toMatch(/\bconeClarity\b/);
      expect(clean).toMatch(/\b0\.135\b/);
      expect(clean).toMatch(/\b0\.865\b/);
      expect(clean).toMatch(/-5\.3\b/);
      expect(clean).toMatch(/smoothstep\s*\(\s*0\.0\s*,\s*0\.72\b/);
      expect(clean).toMatch(/\b0\.62\b/);

      // Must also compute bevel optical thickness (0.55 + 0.45 * smoothstep) for Beer-Lambert slab path
      expect(clean).toMatch(/\b0\.55\s*\+\s*0\.45\s*\*\s*smoothstep\b/);

      // Extract the bevel refraction block surrounding `coneClarity` and verify BOTH L2 (uTexInterior)
      // and L1 (uTexRimLocal) are sampled and mixed by coneClarity
      const coneIdx = clean.indexOf('coneClarity');
      expect(coneIdx).toBeGreaterThan(-1);
      const bevelSlice = clean.slice(Math.max(0, coneIdx - 400), Math.min(clean.length, coneIdx + 1600));
      expect(bevelSlice).toMatch(/texture\s*\(\s*uTexInterior\b/);
      expect(bevelSlice).toMatch(/texture\s*\(\s*uTexRimLocal\b/);
      expect(bevelSlice).toMatch(/mix\s*\([^;]*\bconeClarity\b/);

      // Zero new sampler2D texture units or extra uniforms for cone clarity
      const samplerDecls = clean.match(/\buniform\s+sampler2D\s+[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
      expect(samplerDecls.length).toBeLessThanOrEqual(6);
      expect(clean).not.toMatch(/\buniform\s+[A-Za-z0-9_]+\s+uCone[A-Za-z0-9_]*/);
      expect(clean).not.toMatch(/\buniform\s+sampler2D\s+uTexCone[A-Za-z0-9_]*/);

      expect(spy.getImageDataCalls()).toBe(0);
    } finally {
      spy.restore();
    }
  });

  it('verifies Tier-1 GpuGlassCompositor defines applyBeerLambertGlassTint with safe vec3(0.04)..vec3(1.0) log floor and applies it to interior tint, semantic wash, and prism SSS', () => {
    const { spy, gpuFragSrc } = captureBothLiveFragmentShaders();
    try {
      const clean = stripGlslComments(gpuFragSrc);
      const fnBody = extractGlslFunction(gpuFragSrc, 'applyBeerLambertGlassTint');
      expect(fnBody, 'applyBeerLambertGlassTint must be defined in GpuGlassCompositor FS').not.toBeNull();

      // Safe log floor clamp(..., vec3(0.04), vec3(1.0)) feeding log() inside applyBeerLambertGlassTint
      const inlineLogFloor = /log\s*\(\s*clamp\s*\([^)]*,\s*vec3\s*\(\s*0\.04\s*\)\s*,\s*vec3\s*\(\s*1\.0\s*\)\s*\)\s*\)/.test(
        fnBody!
      );
      const varFloorMatch = /vec3\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*clamp\s*\([^;]*,\s*vec3\s*\(\s*0\.04\s*\)\s*,\s*vec3\s*\(\s*1\.0\s*\)\s*\)\s*;/.exec(
        fnBody!
      );
      const varLogFloor =
        varFloorMatch !== null &&
        new RegExp(`-\\s*log\\s*\\(\\s*${varFloorMatch[1]}\\s*\\)`).test(fnBody!);
      expect(inlineLogFloor || varLogFloor).toBe(true);
      expect(fnBody!).toMatch(/\bexp\s*\(/);

      // Verify 1:1 numerical constant parity between TS reference and GLSL applyBeerLambertGlassTint
      for (const constant of ['1e-5', '0.04', '1.65', '0.85', '0.299', '0.587', '0.114', '2.5', '0.55', '0.95', '0.75']) {
        expect(fnBody!, `applyBeerLambertGlassTint missing TS parity constant ${constant}`).toContain(constant);
      }

      // Must be applied to all 3 specified optical paths:
      // 1) Interior tint (`uTintOpacity`)
      expect(clean).toMatch(/applyBeerLambertGlassTint\s*\([^;]*uTintOpacity[^;]*\)/);
      // 2) Semantic subsurface wash (`uEdgeAccentParams.z`)
      expect(clean).toMatch(/applyBeerLambertGlassTint\s*\([^;]*uEdgeAccentParams\.z[^;]*\)/);
      // 3) Edge-Lit Prism subsurface scatter (`sssMix`)
      expect(clean).toMatch(/applyBeerLambertGlassTint\s*\([^;]*\bsssMix\b[^;]*\)/);

      expect(spy.getImageDataCalls()).toBe(0);
    } finally {
      spy.restore();
    }
  });

  it('proves GLSL static analyzers catch synthetic pow(neg), struct ternary, and non-uniform derivative bugs (non-vacuous audit)', () => {
    const badPowShader = 'void main() { float a = depth - 1.0; float b = pow(a, 1.5); }';
    const badPowCalls = extractPowCalls(badPowShader);
    expect(badPowCalls).toHaveLength(1);
    expect(isPowCallProvablySafe(badPowCalls[0], badPowShader)).toBe(false);

    const badStructTernary = 'struct SdfRes { float d; }; void main() { SdfRes r = flag ? SdfRes(1.0) : SdfRes(2.0); }';
    expect(findStructTernaryViolations(badStructTernary).length).toBeGreaterThan(0);

    const badNonUniformDeriv = 'void main() { if (depth < 0.0) { float w = fwidth(depth); } }';
    expect(findNonUniformDerivativeCalls(badNonUniformDeriv).length).toBeGreaterThan(0);

    const badHelperDeriv = 'float fw(float x) { return fwidth(x); } void main() { if (depth < 0.0) { float w = fw(depth); } }';
    expect(findNonUniformDerivativeCalls(badHelperDeriv).length).toBeGreaterThan(0);
  });

  it('enforces uQuadPad = 6, provably non-negative pow() bases, ESSL 3.00 safety, zero non-uniform derivatives, and zero getImageData across BOTH engines', () => {
    const { spy, gpuFragSrc, pointLightFragSrc, gpuQuadPads, pointLightQuadPads } =
      captureBothLiveFragmentShaders();
    try {
      // 1. Runtime uQuadPad uniform verified === 6 on BOTH engines
      expect(gpuQuadPads.length).toBeGreaterThan(0);
      expect(pointLightQuadPads.length).toBeGreaterThan(0);
      for (const pad of gpuQuadPads) {
        expect(pad).toBe(6);
      }
      for (const pad of pointLightQuadPads) {
        expect(pad).toBe(6);
      }

      // 2. Provably non-negative pow(...) bases, zero struct ternaries, and zero non-uniform derivatives
      //    across BOTH fragment shaders (zero HLSL/ANGLE NaN hazard)
      for (const [label, src] of [
        ['GpuGlassCompositor', gpuFragSrc],
        ['GlassPointLightEngine', pointLightFragSrc],
      ] as const) {
        const clean = stripGlslComments(src);
        const powCalls = extractPowCalls(src);
        expect(powCalls.length, `${label} should have pow() calls audited`).toBeGreaterThan(0);
        for (const call of powCalls) {
          expect(
            isPowCallProvablySafe(call, clean),
            `${label} has potentially negative pow() base: ${call.full} in context:\n${call.context}`
          ).toBe(true);
        }

        // 3. Zero ESSL 3.00 struct-valued ternary violations
        expect(
          findStructTernaryViolations(src),
          `${label} contains illegal ESSL 3.00 struct-valued ternary`
        ).toEqual([]);

        // 4. Zero dFdx/dFdy/fwidth calls inside non-uniform control flow (direct or inter-procedural)
        expect(
          findNonUniformDerivativeCalls(src),
          `${label} invokes screen-space derivatives inside non-uniform branch`
        ).toEqual([]);
      }

      // 5. Zero getImageData calls on renderer main thread
      expect(spy.getImageDataCalls()).toBe(0);
    } finally {
      spy.restore();
    }
  });
});
