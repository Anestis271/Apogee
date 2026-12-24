import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApogeeConfig, ColorThemePreset, WallpaperSource } from '@apogee/protocol';
import {
  COLOR_THEME_PRESETS,
  COLOR_THEME_PRESET_ORDER,
  GpuGlassCompositor,
  STAGE_ELEMENT_ID,
  STAGE_FRAME_EVENT,
  buildUnifiedPointLightPatch,
  clearSoftGlassModuleCaches,
  computeEffectiveStageOpacity,
  resolveColorTheme,
  rgb255ToOklch,
  parseCssColorToRgb255,
  wcagContrastRatioCss,
  type HostColorScheme,
  type HostThemeTokens,
} from '../index';

const HEX6_RE = /^#[0-9a-f]{6}$/;

function makeConfig(overrides?: {
  mode?: ApogeeConfig['theme']['colorScheme']['mode'];
  preset?: ColorThemePreset;
  source?: WallpaperSource;
  readabilityVeil?: number;
  pixelated?: boolean;
  masterIntensity?: number;
  pureWhiteLight?: boolean;
}): Pick<ApogeeConfig, 'theme' | 'softGlass' | 'wallpaper'> {
  return {
    theme: {
      colorScheme: {
        mode: overrides?.mode ?? 'preset',
        preset: overrides?.preset ?? 'prism',
      },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: overrides?.masterIntensity ?? 1.65,
      pureWhiteLight: overrides?.pureWhiteLight ?? false,
    },
    wallpaper: {
      source: overrides?.source ?? { kind: 'aurora-ripple' },
      readabilityVeil: overrides?.readabilityVeil ?? 0,
      glassVeilRelief: 0,
      pixelated: overrides?.pixelated ?? false,
      maxFps: 30,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: false,
        clickRipple: true,
        interactiveHover: true,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
    },
  };
}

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

interface SourceTexFilterEvent {
  readonly pname: number;
  readonly param: number;
}

interface MockWebGL2FilterHarness {
  readonly GL_NEAREST: number;
  readonly GL_LINEAR: number;
  readonly TEXTURE_MIN_FILTER: number;
  readonly TEXTURE_MAG_FILTER: number;
  readonly sourceFilterHistory: SourceTexFilterEvent[];
  readonly stageOpacityHistory: number[];
  readonly uploadedTags: string[];
  clearHistory(): void;
  restore(): void;
}

function installMockWebGL2FilterHarness(): MockWebGL2FilterHarness {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const GL_NEAREST = 0x2600;
  const GL_LINEAR = 0x2601;
  const TEXTURE_2D = 0x0de1;
  const TEXTURE_MIN_FILTER = 0x2801;
  const TEXTURE_MAG_FILTER = 0x2800;

  const sourceFilterHistory: SourceTexFilterEvent[] = [];
  const stageOpacityHistory: number[] = [];
  const uploadedTags: string[] = [];

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => 'data:image/png;base64,AA==');

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type !== 'webgl2') return null;

    let nextId = 1;
    let boundTex: { id: number } | null = null;
    let boundFbo: object | null = null;
    let sourceTexObj: { id: number } | null = null;
    let currentProgram: object | null = null;
    const texParamLogByTex = new Map<object, SourceTexFilterEvent[]>();
    const uniformNames = new Map<object, string>();
    const uniformVals = new Map<string, unknown>();
    const programKind = new WeakMap<object, string>();

    const gl: Record<string, unknown> = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      HALF_FLOAT: 0x140b,
      UNSIGNED_BYTE: 0x1401,
      RGBA: 0x1908,
      RGBA8: 0x8058,
      RGBA16F: 0x881a,
      TEXTURE_2D,
      TEXTURE_MIN_FILTER,
      TEXTURE_MAG_FILTER,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      NEAREST: GL_NEAREST,
      LINEAR: GL_LINEAR,
      REPEAT: 0x2901,
      CLAMP_TO_EDGE: 0x812f,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_ALIGNMENT: 0x0cf5,
      TEXTURE0: 0x84c0,
      TEXTURE1: 0x84c1,
      TEXTURE2: 0x84c2,
      TEXTURE3: 0x84c3,
      TEXTURE4: 0x84c4,
      FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0,
      FRAMEBUFFER_COMPLETE: 0x8cd5,
      SCISSOR_TEST: 0x0c11,
      COLOR_BUFFER_BIT: 0x4000,
      BLEND: 0x0be2,
      ZERO: 0,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      TRIANGLE_STRIP: 0x0005,
      TRIANGLES: 0x0004,

      isContextLost: vi.fn(() => false),
      getExtension: vi.fn((name: string) =>
        name === 'WEBGL_lose_context' ? { loseContext: vi.fn() } : null
      ),
      createShader: vi.fn(() => ({ id: nextId++, src: '' })),
      shaderSource: vi.fn((s: { src: string }, src: string) => {
        s.src = src;
      }),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({ id: nextId++, shaders: [] as Array<{ src: string }> })),
      attachShader: vi.fn((p: { shaders: Array<{ src: string }> }, s: { src: string }) => {
        p.shaders.push(s);
      }),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn((p: { shaders: Array<{ src: string }> }) => {
        const joined = p.shaders.map((s) => s.src).join('\n');
        if (joined.includes('uStageOpacity')) {
          programKind.set(p, 'stage-normalize');
        } else if (joined.includes('uBrowserHoleCount')) {
          programKind.set(p, 'glass');
        } else {
          programKind.set(p, 'kawase');
        }
      }),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      useProgram: vi.fn((p: object | null) => {
        currentProgram = p;
      }),
      createVertexArray: vi.fn(() => ({ id: nextId++ })),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({ id: nextId++ })),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => {
        const t = { id: nextId++ };
        texParamLogByTex.set(t, []);
        return t;
      }),
      bindTexture: vi.fn((_target: number, t: { id: number } | null) => {
        boundTex = t;
      }),
      deleteTexture: vi.fn(),
      texParameteri: vi.fn((target: number, pname: number, param: number) => {
        if (
          target === TEXTURE_2D &&
          boundTex &&
          (pname === TEXTURE_MIN_FILTER || pname === TEXTURE_MAG_FILTER)
        ) {
          texParamLogByTex.get(boundTex)?.push({ pname, param });
          if (sourceTexObj && boundTex === sourceTexObj) {
            sourceFilterHistory.push({ pname, param });
          }
        }
      }),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      texImage2D: vi.fn((...args: unknown[]) => {
        if (args.length === 6 && boundTex) {
          const isFirstDiscovery = sourceTexObj === null;
          sourceTexObj = boundTex;
          if (isFirstDiscovery) {
            // Replay the filter parameters that were configured on sourceTex right before upload
            const pending = texParamLogByTex.get(boundTex) ?? [];
            const tail = pending.slice(-2);
            sourceFilterHistory.push(...tail);
          }
          const el = args[5] as { tagName?: string } | null;
          uploadedTags.push(String(el?.tagName ?? ''));
        }
      }),
      createFramebuffer: vi.fn(() => ({ id: nextId++ })),
      bindFramebuffer: vi.fn((_target: number, fbo: object | null) => {
        boundFbo = fbo;
      }),
      framebufferTexture2D: vi.fn(),
      checkFramebufferStatus: vi.fn(() => 0x8cd5),
      deleteFramebuffer: vi.fn(),
      getUniformLocation: vi.fn((_p: object, name: string) => {
        const loc = { id: nextId++, name };
        uniformNames.set(loc, name);
        return loc;
      }),
      uniform1i: vi.fn((loc: object | null, v: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name) uniformVals.set(name, v);
      }),
      uniform1f: vi.fn((loc: object | null, v: number) => {
        const name = loc ? uniformNames.get(loc) : undefined;
        if (name) uniformVals.set(name, v);
      }),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      uniform4f: vi.fn(),
      uniform4fv: vi.fn(),
      uniform1fv: vi.fn(),
      viewport: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      scissor: vi.fn(),
      blendFunc: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      drawArrays: vi.fn(() => {
        if (boundFbo !== null && currentProgram && programKind.get(currentProgram) === 'stage-normalize') {
          const op = uniformVals.get('uStageOpacity');
          if (typeof op === 'number') {
            stageOpacityHistory.push(op);
          }
        }
      }),
    };

    return gl as unknown as WebGL2RenderingContext;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    GL_NEAREST,
    GL_LINEAR,
    TEXTURE_MIN_FILTER,
    TEXTURE_MAG_FILTER,
    sourceFilterHistory,
    stageOpacityHistory,
    uploadedTags,
    clearHistory() {
      sourceFilterHistory.length = 0;
      stageOpacityHistory.length = 0;
      uploadedTags.length = 0;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

describe('Adversarial: @apogee/soft-glass Stage Opacity, Semantic Tokens, FollowHost & Pixelated GPU Sampling', () => {
  describe('1. computeEffectiveStageOpacity contract & boundary attacks', () => {
    it('returns 1 for null/undefined, none, and ALWAYS 1 for aurora-ripple regardless of readabilityVeil', () => {
      expect(computeEffectiveStageOpacity(null)).toBe(1);
      expect(computeEffectiveStageOpacity(undefined)).toBe(1);

      const adversarialVeils = [0, 0.25, 0.5, 0.85, 0.99, 999, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      for (const veil of adversarialVeils) {
        expect(
          computeEffectiveStageOpacity({ source: { kind: 'none' }, readabilityVeil: veil })
        ).toBe(1);
        expect(
          computeEffectiveStageOpacity({ source: { kind: 'aurora-ripple' }, readabilityVeil: veil })
        ).toBe(1);
      }
    });

    it('clamps readabilityVeil to [0, 0.85] and returns 1 - clampedVeil across ALL 4 media-backed stage sources', () => {
      const mediaSources: WallpaperSource[] = [
        { kind: 'static-image', path: 'C:\\wall.png' },
        { kind: 'video-loop', path: 'C:\\loop.mp4' },
        { kind: 'wallpaper-engine-baked', workshop_id: '12345', baked_video_path: 'C:\\baked.mp4' },
        { kind: 'wallpaper-engine-live', workshop_id: '12345', scene_title: 'Cyber' },
      ];

      for (const source of mediaSources) {
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 0 })).toBe(1);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 0.25 })).toBe(0.75);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 0.5 })).toBe(0.5);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 0.85 })).toBe(0.15);

        // Upper-bound clamping
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 0.9 })).toBe(0.15);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 1 })).toBe(0.15);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: 999 })).toBe(0.15);

        // Lower-bound clamping
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: -0.01 })).toBe(1);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: -5 })).toBe(1);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: -999 })).toBe(1);

        // Non-finite & hostile runtime values
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: Number.NaN })).toBe(1);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: Number.POSITIVE_INFINITY })).toBe(1);
        expect(computeEffectiveStageOpacity({ source, readabilityVeil: Number.NEGATIVE_INFINITY })).toBe(1);
        expect(
          computeEffectiveStageOpacity({ source, readabilityVeil: '0.5' as unknown as number })
        ).toBe(1);
        expect(
          computeEffectiveStageOpacity({ source, readabilityVeil: undefined as unknown as number })
        ).toBe(1);
        expect(
          computeEffectiveStageOpacity({ source, readabilityVeil: null as unknown as number })
        ).toBe(1);
      }
    });
  });

  describe('2. All 6 built-in presets (dark + light): valid #rrggbb & WCAG AA semantic contrast', () => {
    it('every preset in dark and light has valid #rrggbb semantic tokens meeting WCAG AA (>= 3.2:1 status, >= 4.5:1 text) against zoneB', () => {
      expect(COLOR_THEME_PRESET_ORDER).toHaveLength(6);
      const schemes: readonly HostColorScheme[] = ['dark', 'light'];
      const violations: string[] = [];

      for (const presetId of COLOR_THEME_PRESET_ORDER) {
        const def = COLOR_THEME_PRESETS[presetId];
        expect(def).toBeDefined();

        for (const scheme of schemes) {
          const tok = def[scheme];
          const label = `${presetId}/${scheme}`;

          for (const key of [
            'zoneA',
            'zoneB',
            'elevated',
            'ink',
            'inkMuted',
            'accent',
            'onAccent',
            'gradientStart',
            'gradientEnd',
            'success',
            'warning',
            'error',
            'link',
            'codeForeground',
          ] as const) {
            expect(tok[key], `${label}.${key} must be #rrggbb`).toMatch(HEX6_RE);
          }

          expect(tok.uiGradientStops).toHaveLength(6);
          expect(tok.lightStops).toHaveLength(6);
          expect(tok.stage.spectrumStops).toHaveLength(6);
          for (const stop of [...tok.uiGradientStops, ...tok.lightStops, ...tok.stage.spectrumStops]) {
            expect(stop, `${label} stop must be #rrggbb`).toMatch(HEX6_RE);
          }

          // WCAG 2.1 AA thresholds per docs/DESIGN_SYSTEM.md §4.1 & docs/ARCHITECTURE.md §3.5
          const contrastChecks: Array<[string, string, string, number]> = [
            ['success', tok.success, tok.zoneB, 3.2],
            ['warning', tok.warning, tok.zoneB, 3.2],
            ['error', tok.error, tok.zoneB, 3.2],
            ['link', tok.link, tok.zoneB, 4.5],
            ['codeForeground', tok.codeForeground, tok.zoneB, 4.5],
            ['onAccent vs accent', tok.onAccent, tok.accent, 4.5],
          ];
          for (const [tokenName, fg, bg, minRatio] of contrastChecks) {
            const ratio = wcagContrastRatioCss(fg, bg);
            if (ratio < minRatio) {
              violations.push(
                `${label}.${tokenName} (${fg} vs ${bg}): ${ratio.toFixed(3)}:1 < ${minRatio}:1`
              );
            }
          }
        }
      }
      expect(violations).toEqual([]);
    });
  });

  describe('3. FollowHost synthesis (resolveColorTheme & buildUnifiedPointLightPatch)', () => {
    const CHROMATIC_CASES: readonly { name: string; primary: string; link?: string }[] = [
      { name: 'pure-red', primary: '#ff0000' },
      { name: 'pure-red+cyan-link', primary: '#ff0000', link: '#00d4ff' },
      { name: 'bright-yellow', primary: '#ffee00' },
      { name: 'neon-cyan', primary: '#00f5ff' },
      { name: 'emerald', primary: '#10b981', link: '#38bdf8' },
      { name: 'purple', primary: '#8b5cf6' },
      { name: 'hot-magenta', primary: '#ff00b8', link: '#ffb800' },
      { name: 'dark-navy', primary: '#0b1444' },
    ];

    it('synthesizes valid #rrggbb tokens, 6 stops, AuroraRipple stage palette, and WCAG AA semantics across the full chromatic hue wheel', () => {
      const cfg = makeConfig({ mode: 'follow-host', preset: 'prism' });
      const schemes: readonly HostColorScheme[] = ['dark', 'light'];
      const contrastViolations: string[] = [];

      for (const scheme of schemes) {
        for (const tc of CHROMATIC_CASES) {
          const hostTokens: HostThemeTokens = {
            primary: tc.primary,
            link: tc.link ?? null,
            background: scheme === 'dark' ? '#101218' : '#f7f8fb',
            foreground: scheme === 'dark' ? '#eff2f8' : '#12151c',
          };
          const resolved = resolveColorTheme(cfg, scheme, null, hostTokens);
          const ctx = `${tc.name}/${scheme}`;

          expect(resolved.source, ctx).toBe('follow-host');
          expect(resolved.scheme, ctx).toBe(scheme);
          expect(resolved.awaitingAdaptive, ctx).toBe(false);
          expect(resolved.isMonochromeAdaptive, ctx).toBe(false);

          for (const key of [
            'zoneA',
            'zoneB',
            'accent',
            'onAccent',
            'gradientStart',
            'gradientEnd',
            'success',
            'warning',
            'error',
            'link',
            'codeForeground',
          ] as const) {
            expect(resolved[key], `${ctx}.${key}`).toMatch(HEX6_RE);
          }

          expect(resolved.lightStops, `${ctx}.lightStops`).toHaveLength(6);
          expect(resolved.uiGradientStops, `${ctx}.uiGradientStops`).toHaveLength(6);
          expect(resolved.stage.spectrumStops, `${ctx}.stage.spectrumStops`).toHaveLength(6);
          expect(Number.isFinite(resolved.stage.spectrumFlow), `${ctx}.spectrumFlow`).toBe(true);
          expect(resolved.stage.spectrumFlow).toBeGreaterThanOrEqual(0);
          expect(resolved.stage.spectrumFlow).toBeLessThanOrEqual(1);

          for (const field of [
            'bgTop',
            'bgBottom',
            'auroraCore',
            'dotShadow',
            'dotCrest',
            'glyphInk',
            'glyphWave',
          ] as const) {
            expect(resolved.stage[field], `${ctx}.stage.${field}`).toMatch(HEX6_RE);
          }
          for (const stop of [
            ...resolved.lightStops,
            ...resolved.uiGradientStops,
            ...resolved.stage.spectrumStops,
          ]) {
            expect(stop, `${ctx} stop`).toMatch(HEX6_RE);
          }

          // WCAG AA verification for synthesized semantic tokens
          const checks: Array<[string, string, string, number]> = [
            ['success', resolved.success, resolved.zoneB, 3.2],
            ['warning', resolved.warning, resolved.zoneB, 3.2],
            ['error', resolved.error, resolved.zoneB, 3.2],
            ['link', resolved.link, resolved.zoneB, 4.5],
            ['codeForeground', resolved.codeForeground, resolved.zoneB, 4.5],
            ['onAccent vs accent', resolved.onAccent, resolved.accent, 4.5],
          ];
          for (const [tokenName, fg, bg, minRatio] of checks) {
            const ratio = wcagContrastRatioCss(fg, bg);
            if (ratio < minRatio) {
              contrastViolations.push(
                `${ctx}.${tokenName} (${fg} vs ${bg}): ${ratio.toFixed(3)}:1 < ${minRatio}:1`
              );
            }
          }

          // Point-light sectoral patch matches resolved lightStops
          const patch = buildUnifiedPointLightPatch(cfg, scheme, null, hostTokens);
          expect(patch.colorMode, ctx).toBe('sectoral');
          expect(patch.enabled, ctx).toBe(true);
          expect(patch.sectorStops).toHaveLength(6);
          expect(patch.sectorStops?.map((s) => s.color)).toEqual([...resolved.lightStops]);
          expect(patch.sectorStops?.map((s) => s.angleDeg)).toEqual([0, 60, 120, 180, 240, 300]);
        }
      }
      expect(contrastViolations).toEqual([]);
    });

    it('enforces WCAG AA semantic contrast even when host injects deliberately low-contrast semantic tokens', () => {
      const cfg = makeConfig({ mode: 'follow-host', preset: 'prism' });
      const schemes: readonly HostColorScheme[] = ['dark', 'light'];
      const contrastViolations: string[] = [];

      for (const scheme of schemes) {
        const lowContrastTokens: HostThemeTokens = {
          primary: scheme === 'dark' ? '#1c2438' : '#e4e830',
          success: scheme === 'dark' ? '#163022' : '#7ae8ad',
          warning: scheme === 'dark' ? '#362b12' : '#f2df74',
          error: scheme === 'dark' ? '#3a1616' : '#f5a3a3',
          link: scheme === 'dark' ? '#2c3d66' : '#96b4f8',
          codeForeground: scheme === 'dark' ? '#2c303a' : '#b8bec9',
        };
        const resolved = resolveColorTheme(cfg, scheme, null, lowContrastTokens);
        const checks: Array<[string, string, number]> = [
          ['success', resolved.success, 3.2],
          ['warning', resolved.warning, 3.2],
          ['error', resolved.error, 3.2],
          ['link', resolved.link, 4.5],
          ['codeForeground', resolved.codeForeground, 4.5],
        ];
        for (const [tokenName, fg, minRatio] of checks) {
          const ratio = wcagContrastRatioCss(fg, resolved.zoneB);
          if (ratio < minRatio) {
            contrastViolations.push(
              `${scheme}.${tokenName} (${fg} vs ${resolved.zoneB}): ${ratio.toFixed(3)}:1 < ${minRatio}:1`
            );
          }
        }
      }
      expect(contrastViolations).toEqual([]);
    });

    it('handles achromatic / monochrome host --primary (#ffffff, #000000, #808080) with neutral spectrum and zero NaN blowups', () => {
      const cfg = makeConfig({ mode: 'follow-host', preset: 'prism' });
      const monoPrimaries = ['#ffffff', '#000000', '#808080', '#181818', '#e5e5e5'];

      for (const scheme of ['dark', 'light'] as const) {
        for (const primary of monoPrimaries) {
          const resolved = resolveColorTheme(cfg, scheme, null, { primary });
          expect(resolved.source).toBe('follow-host');
          expect(resolved.isMonochromeAdaptive).toBe(true);
          expect(resolved.stage.spectrumFlow).toBe(0.35);

          for (const stop of [
            ...resolved.lightStops,
            ...resolved.uiGradientStops,
            ...resolved.stage.spectrumStops,
          ]) {
            expect(stop).toMatch(HEX6_RE);
            const rgb = parseCssColorToRgb255(stop);
            expect(rgb).not.toBeNull();
            const lch = rgb255ToOklch(rgb!);
            expect(Number.isFinite(lch.l)).toBe(true);
            expect(Number.isFinite(lch.c)).toBe(true);
            expect(Number.isFinite(lch.h)).toBe(true);
            // Neutral spectrum must stay low-chroma (achromatic)
            expect(lch.c).toBeLessThan(0.04);
          }
        }
      }
    });

    it('safely parses valid exotic CSS color formats and rejects malformed/CSS-injection host tokens without throwing', () => {
      const cfg = makeConfig({ mode: 'follow-host', preset: 'cobalt' });

      // Valid non-hex CSS formats parsed cleanly to #rrggbb
      const parsedRgb = resolveColorTheme(cfg, 'dark', null, {
        primary: 'rgb(255, 128, 0)',
        link: 'rgba(64, 200, 255, 0.85)',
      });
      expect(parsedRgb.accent).toBe('#ff8000');

      const parsedShortHex = resolveColorTheme(cfg, 'dark', null, {
        primary: '  #AbC  ',
      });
      expect(parsedShortHex.accent).toBe('#aabbcc');

      const parsedSpaceRgb = resolveColorTheme(cfg, 'dark', null, {
        primary: 'rgb(16 185 129 / 90%)',
      });
      expect(parsedSpaceRgb.accent).toBe('#10b981');

      // Malformed & CSS-injection payloads: zero throws, clean fallback, zero injection leaks
      const hostilePayloads: readonly unknown[] = [
        'color-mix(in srgb, red 50%, blue)',
        '',
        '   ',
        'javascript:alert(1)',
        'red; background-image: url(javascript:alert(1))',
        'not-a-color',
        'rgb(NaN, Infinity, -5)',
        'rgba(255, 0, 0, )',
        '#12345',
        null,
        undefined,
        12345,
        { toString: () => '#ff0000' },
      ];

      for (const payload of hostilePayloads) {
        const hostileTokens = {
          background: payload as string,
          foreground: payload as string,
          primary: payload as string,
          primaryForeground: payload as string,
          link: payload as string,
          success: payload as string,
          warning: payload as string,
          error: payload as string,
          codeForeground: payload as string,
        };

        const resolved = resolveColorTheme(cfg, 'dark', null, hostileTokens);
        expect(resolved.source).toBe('follow-host');
        expect(resolved.accent).toMatch(HEX6_RE);
        expect(resolved.onAccent).toMatch(HEX6_RE);
        expect(resolved.zoneA).toMatch(HEX6_RE);
        expect(resolved.zoneB).toMatch(HEX6_RE);
        expect(resolved.lightStops).toHaveLength(6);
        expect(resolved.uiGradientStops).toHaveLength(6);

        const serialized = JSON.stringify(resolved);
        expect(serialized).not.toContain('javascript:');
        expect(serialized).not.toContain('url(');
        expect(serialized).not.toContain('color-mix(');
        expect(serialized).not.toContain('NaN');

        const patch = buildUnifiedPointLightPatch(cfg, 'dark', null, hostileTokens);
        expect(patch.colorMode).toBe('sectoral');
        for (const stop of patch.sectorStops ?? []) {
          expect(stop.color).toMatch(HEX6_RE);
        }
      }

      // Null / undefined hostTokens object
      expect(() => resolveColorTheme(cfg, 'dark', null, null)).not.toThrow();
      expect(() => resolveColorTheme(cfg, 'light', null, undefined)).not.toThrow();
    });

    it('pureWhiteLight: true overrides point-light to solid #fffdf7 even in follow-host mode', () => {
      const cfg = makeConfig({
        mode: 'follow-host',
        preset: 'prism',
        pureWhiteLight: true,
        masterIntensity: 2.1,
      });
      const hostTokens: HostThemeTokens = {
        primary: '#ff2266',
        link: '#00ddff',
      };

      const patch = buildUnifiedPointLightPatch(cfg, 'dark', null, hostTokens);
      expect(patch.colorMode).toBe('solid');
      expect(patch.solidColor).toBe('#fffdf7');
      expect(patch.enabled).toBe(true);
      expect(patch.intensity).toBe(2.1);

      const disabledPatch = buildUnifiedPointLightPatch(
        makeConfig({ mode: 'follow-host', pureWhiteLight: true, masterIntensity: 0 }),
        'light',
        null,
        hostTokens
      );
      expect(disabledPatch.colorMode).toBe('solid');
      expect(disabledPatch.enabled).toBe(false);
    });

    it('rejects polarity-inverted host --background so dark mode never adopts a white backdrop and vice versa', () => {
      const cfg = makeConfig({ mode: 'follow-host', preset: 'prism' });
      const darkWithWhiteBg = resolveColorTheme(cfg, 'dark', null, {
        background: '#ffffff',
        primary: '#5b8cff',
      });
      expect(darkWithWhiteBg.zoneA).toBe(COLOR_THEME_PRESETS.prism.dark.zoneA);
      expect(darkWithWhiteBg.zoneB).toBe(COLOR_THEME_PRESETS.prism.dark.zoneB);

      const lightWithBlackBg = resolveColorTheme(cfg, 'light', null, {
        background: '#050608',
        primary: '#2563eb',
      });
      expect(lightWithBlackBg.zoneA).toBe(COLOR_THEME_PRESETS.prism.light.zoneA);
      expect(lightWithBlackBg.zoneB).toBe(COLOR_THEME_PRESETS.prism.light.zoneB);
    });
  });

  describe('4. GpuGlassCompositor GL_NEAREST / GL_LINEAR texture filter switching', () => {
    let glHarness: MockWebGL2FilterHarness | null = null;
    let compositor: GpuGlassCompositor | null = null;

    beforeEach(() => {
      document.head.replaceChildren();
      document.body.replaceChildren();
      setViewportSize(1280, 720, 1);
      glHarness = installMockWebGL2FilterHarness();
    });

    afterEach(() => {
      compositor?.dispose();
      compositor = null;
      glHarness?.restore();
      glHarness = null;
      clearSoftGlassModuleCaches();
      document.head.replaceChildren();
      document.body.replaceChildren();
      vi.restoreAllMocks();
    });

    function mountStageWithMedia(
      kind: 'img' | 'video' | 'canvas',
      opts: { pixelated?: boolean; opacity?: number } = {}
    ): HTMLDivElement {
      const stage = document.createElement('div');
      stage.id = STAGE_ELEMENT_ID;
      stage.setAttribute('data-apogee-owned', '1');
      stage.setAttribute(
        'data-apogee-stage-kind',
        kind === 'img' ? 'static-image' : kind === 'video' ? 'video-loop' : 'aurora-ripple'
      );
      stage.setAttribute('data-apogee-stage-opacity', String(opts.opacity ?? 1));
      if (opts.pixelated) {
        stage.setAttribute('data-apogee-stage-pixelated', '1');
      }

      if (kind === 'img') {
        const img = document.createElement('img');
        Object.defineProperty(img, 'complete', { configurable: true, value: true });
        Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 160 });
        Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 90 });
        stage.appendChild(img);
      } else if (kind === 'video') {
        const vid = document.createElement('video');
        Object.defineProperty(vid, 'readyState', { configurable: true, value: 4 });
        Object.defineProperty(vid, 'videoWidth', { configurable: true, value: 320 });
        Object.defineProperty(vid, 'videoHeight', { configurable: true, value: 180 });
        stage.appendChild(vid);
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 360;
        stage.appendChild(canvas);
      }

      document.body.prepend(stage);
      return stage;
    }

    it('switches TEXTURE_MIN_FILTER and TEXTURE_MAG_FILTER between GL_NEAREST and GL_LINEAR on live pixelated toggle for static-image and video-loop', () => {
      const h = glHarness!;
      const stage = mountStageWithMedia('img', { pixelated: false, opacity: 0.65 });

      compositor = new GpuGlassCompositor(document);
      expect(compositor.isActive()).toBe(true);
      compositor.upsertSurface({
        id: 'region-a',
        owner: 'primary',
        left: 0,
        top: 0,
        width: 260,
        height: 720,
        shape: { kind: 'rect' },
      });

      // 1. Initial non-pixelated render -> GL_LINEAR
      compositor.notifyStageDirty();
      compositor.renderNow();

      expect(h.uploadedTags).toEqual(['IMG']);
      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_LINEAR },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_LINEAR },
      ]);
      expect(h.stageOpacityHistory[h.stageOpacityHistory.length - 1]).toBeCloseTo(0.65, 4);

      // 2. Live toggle pixelated ON -> GL_NEAREST
      h.clearHistory();
      stage.setAttribute('data-apogee-stage-pixelated', '1');
      stage.dispatchEvent(new Event(STAGE_FRAME_EVENT, { bubbles: true }));
      compositor.renderNow();

      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_NEAREST },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_NEAREST },
      ]);

      // 3. Live toggle pixelated OFF (reset) -> GL_LINEAR
      h.clearHistory();
      stage.removeAttribute('data-apogee-stage-pixelated');
      stage.dispatchEvent(new Event(STAGE_FRAME_EVENT, { bubbles: true }));
      compositor.renderNow();

      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_LINEAR },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_LINEAR },
      ]);

      // 4. Swap to <video> with pixelated="1" -> GL_NEAREST, then toggle to "0" -> GL_LINEAR
      stage.remove();
      const videoStage = mountStageWithMedia('video', { pixelated: true, opacity: 0.8 });
      h.clearHistory();
      videoStage.dispatchEvent(new Event(STAGE_FRAME_EVENT, { bubbles: true }));
      compositor.renderNow();

      expect(h.uploadedTags).toEqual(['VIDEO']);
      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_NEAREST },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_NEAREST },
      ]);

      h.clearHistory();
      videoStage.setAttribute('data-apogee-stage-pixelated', '0');
      videoStage.dispatchEvent(new Event(STAGE_FRAME_EVENT, { bubbles: true }));
      compositor.renderNow();

      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_LINEAR },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_LINEAR },
      ]);
    });

    it('keeps GL_LINEAR for procedural <canvas> stage even if data-apogee-stage-pixelated="1" is erroneously stamped', () => {
      const h = glHarness!;
      mountStageWithMedia('canvas', { pixelated: true, opacity: 1 });

      compositor = new GpuGlassCompositor(document);
      compositor.upsertSurface({
        id: 'region-a',
        owner: 'primary',
        left: 0,
        top: 0,
        width: 260,
        height: 720,
        shape: { kind: 'rect' },
      });

      compositor.notifyStageDirty();
      compositor.renderNow();

      expect(h.uploadedTags).toEqual(['CANVAS']);
      expect(h.sourceFilterHistory.slice(-2)).toEqual([
        { pname: h.TEXTURE_MIN_FILTER, param: h.GL_LINEAR },
        { pname: h.TEXTURE_MAG_FILTER, param: h.GL_LINEAR },
      ]);
    });
  });
});
