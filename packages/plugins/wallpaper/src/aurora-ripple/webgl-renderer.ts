import { MATRIX_CONSTANTS, MATRIX_GLYPHS } from './noise';
import {
  AURORA_HORIZON_FS,
  FULLSCREEN_TRIANGLE_VS,
  HALFTONE_DOT_FS,
  MATRIX_GLYPH_FS,
} from './shaders';
import type { AuroraFrameInput, AuroraStageRenderer } from './types';

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('aurora-ripple: failed to allocate WebGL2 shader');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`aurora-ripple: shader compile failed: ${info}`);
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) {
    throw new Error('aurora-ripple: failed to allocate WebGL2 program');
  }
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`aurora-ripple: program link failed: ${info}`);
  }
  return program;
}

function createLinearTexture(gl: WebGL2RenderingContext, unit: number, filter: number): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new Error('aurora-ripple: failed to allocate WebGL2 texture');
  }
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

interface AuroraProgramUniforms {
  uResolution: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uAuroraIntensity: WebGLUniformLocation | null;
  uEdgeAurora: WebGLUniformLocation | null;
  uIsLight: WebGLUniformLocation | null;
  uPointer: WebGLUniformLocation | null;
  uPointerStrength: WebGLUniformLocation | null;
  uBgTop: WebGLUniformLocation | null;
  uBgBottom: WebGLUniformLocation | null;
  uAuroraPrimary: WebGLUniformLocation | null;
  uAuroraSecondary: WebGLUniformLocation | null;
  uAuroraCore: WebGLUniformLocation | null;
  uSpectrum: WebGLUniformLocation | null;
  uSpectrumFlow: WebGLUniformLocation | null;
  uImpulses: WebGLUniformLocation | null;
}

interface HalftoneProgramUniforms {
  uResolution: WebGLUniformLocation | null;
  uDpr: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uDotWaveIntensity: WebGLUniformLocation | null;
  uAuroraIntensity: WebGLUniformLocation | null;
  uIsLight: WebGLUniformLocation | null;
  uPointer: WebGLUniformLocation | null;
  uPointerStrength: WebGLUniformLocation | null;
  uDotShadow: WebGLUniformLocation | null;
  uDotCrest: WebGLUniformLocation | null;
  uAuroraCore: WebGLUniformLocation | null;
  uSpectrum: WebGLUniformLocation | null;
  uSpectrumFlow: WebGLUniformLocation | null;
  uImpulses: WebGLUniformLocation | null;
}

interface MatrixProgramUniforms {
  uCells: WebGLUniformLocation | null;
  uAtlas: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uGrid: WebGLUniformLocation | null;
  uCellPixels: WebGLUniformLocation | null;
  uAtlasCell: WebGLUniformLocation | null;
  uGlyphCount: WebGLUniformLocation | null;
  uAuroraIntensity: WebGLUniformLocation | null;
  uEdgeAurora: WebGLUniformLocation | null;
  uTime: WebGLUniformLocation | null;
  uIsLight: WebGLUniformLocation | null;
  uPointer: WebGLUniformLocation | null;
  uPointerStrength: WebGLUniformLocation | null;
  uGlyphInk: WebGLUniformLocation | null;
  uGlyphWave: WebGLUniformLocation | null;
  uAuroraCore: WebGLUniformLocation | null;
  uSpectrum: WebGLUniformLocation | null;
  uSpectrumFlow: WebGLUniformLocation | null;
}

/**
 * Single-context WebGL2 multi-pass renderer for the unified `Aurora Ripple` stage.
 * Uses ONE WebGL2 context, ONE empty VAO, and ZERO VBOs across all 3 fullscreen passes:
 *  - Pass 1: Fused Quintic fBm bottom aurora + toggleable Left/Top Region A perimeter auroras
 *  - Pass 2: Single-eval conformal perspective halftone dot matrix (bottom aurora crest band)
 *  - Pass 3: HiDPI alphanumeric character matrix coupled to the live fBm aurora field
 */
export function createWebGL2AuroraRenderer(
  canvas: HTMLCanvasElement,
  onContextRestored?: () => void,
  onContextLost?: () => void
): AuroraStageRenderer | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: true,
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  const atlasCanvas = canvas.ownerDocument.createElement('canvas');
  const atlasCtx = atlasCanvas.getContext('2d');
  if (!atlasCtx) return null;

  let auroraProgram: WebGLProgram | null = null;
  let halftoneProgram: WebGLProgram | null = null;
  let matrixProgram: WebGLProgram | null = null;
  let auroraUniforms: AuroraProgramUniforms | null = null;
  let halftoneUniforms: HalftoneProgramUniforms | null = null;
  let matrixUniforms: MatrixProgramUniforms | null = null;

  let emptyVao: WebGLVertexArrayObject | null = null;
  let cellTexture: WebGLTexture | null = null;
  let atlasTexture: WebGLTexture | null = null;

  let allocatedCols = 0;
  let allocatedRows = 0;
  let atlasKey = '';
  let atlasCellW = 1;
  let atlasCellH = 1;
  let contextLost = false;
  let disposed = false;

  const isGlLost = (): boolean =>
    !gl || contextLost || (typeof gl.isContextLost === 'function' && gl.isContextLost());

  // Validate required WebGL2 entrypoints before committing to the GPU backend
  // (minimal mock contexts in unit tests degrade cleanly to Canvas 2D fallback).
  if (
    typeof gl.createVertexArray !== 'function' ||
    typeof gl.bindVertexArray !== 'function' ||
    typeof gl.uniform4fv !== 'function' ||
    typeof gl.texSubImage2D !== 'function'
  ) {
    return null;
  }

  const impulseVec = new Float32Array(16);
  const spectrumVec = new Float32Array(18);

  function buildResources(): void {
    if (!gl || disposed) return;
    auroraProgram = linkProgram(gl, FULLSCREEN_TRIANGLE_VS, AURORA_HORIZON_FS);
    halftoneProgram = linkProgram(gl, FULLSCREEN_TRIANGLE_VS, HALFTONE_DOT_FS);
    matrixProgram = linkProgram(gl, FULLSCREEN_TRIANGLE_VS, MATRIX_GLYPH_FS);

    auroraUniforms = {
      uResolution: gl.getUniformLocation(auroraProgram, 'uResolution'),
      uTime: gl.getUniformLocation(auroraProgram, 'uTime'),
      uAuroraIntensity: gl.getUniformLocation(auroraProgram, 'uAuroraIntensity'),
      uEdgeAurora: gl.getUniformLocation(auroraProgram, 'uEdgeAurora'),
      uIsLight: gl.getUniformLocation(auroraProgram, 'uIsLight'),
      uPointer: gl.getUniformLocation(auroraProgram, 'uPointer'),
      uPointerStrength: gl.getUniformLocation(auroraProgram, 'uPointerStrength'),
      uBgTop: gl.getUniformLocation(auroraProgram, 'uBgTop'),
      uBgBottom: gl.getUniformLocation(auroraProgram, 'uBgBottom'),
      uAuroraPrimary: gl.getUniformLocation(auroraProgram, 'uAuroraPrimary'),
      uAuroraSecondary: gl.getUniformLocation(auroraProgram, 'uAuroraSecondary'),
      uAuroraCore: gl.getUniformLocation(auroraProgram, 'uAuroraCore'),
      uSpectrum: gl.getUniformLocation(auroraProgram, 'uSpectrum[0]'),
      uSpectrumFlow: gl.getUniformLocation(auroraProgram, 'uSpectrumFlow'),
      uImpulses: gl.getUniformLocation(auroraProgram, 'uImpulses[0]'),
    };

    halftoneUniforms = {
      uResolution: gl.getUniformLocation(halftoneProgram, 'uResolution'),
      uDpr: gl.getUniformLocation(halftoneProgram, 'uDpr'),
      uTime: gl.getUniformLocation(halftoneProgram, 'uTime'),
      uDotWaveIntensity: gl.getUniformLocation(halftoneProgram, 'uDotWaveIntensity'),
      uAuroraIntensity: gl.getUniformLocation(halftoneProgram, 'uAuroraIntensity'),
      uIsLight: gl.getUniformLocation(halftoneProgram, 'uIsLight'),
      uPointer: gl.getUniformLocation(halftoneProgram, 'uPointer'),
      uPointerStrength: gl.getUniformLocation(halftoneProgram, 'uPointerStrength'),
      uDotShadow: gl.getUniformLocation(halftoneProgram, 'uDotShadow'),
      uDotCrest: gl.getUniformLocation(halftoneProgram, 'uDotCrest'),
      uAuroraCore: gl.getUniformLocation(halftoneProgram, 'uAuroraCore'),
      uSpectrum: gl.getUniformLocation(halftoneProgram, 'uSpectrum[0]'),
      uSpectrumFlow: gl.getUniformLocation(halftoneProgram, 'uSpectrumFlow'),
      uImpulses: gl.getUniformLocation(halftoneProgram, 'uImpulses[0]'),
    };

    matrixUniforms = {
      uCells: gl.getUniformLocation(matrixProgram, 'uCells'),
      uAtlas: gl.getUniformLocation(matrixProgram, 'uAtlas'),
      uSize: gl.getUniformLocation(matrixProgram, 'uSize'),
      uGrid: gl.getUniformLocation(matrixProgram, 'uGrid'),
      uCellPixels: gl.getUniformLocation(matrixProgram, 'uCellPixels'),
      uAtlasCell: gl.getUniformLocation(matrixProgram, 'uAtlasCell'),
      uGlyphCount: gl.getUniformLocation(matrixProgram, 'uGlyphCount'),
      uAuroraIntensity: gl.getUniformLocation(matrixProgram, 'uAuroraIntensity'),
      uEdgeAurora: gl.getUniformLocation(matrixProgram, 'uEdgeAurora'),
      uTime: gl.getUniformLocation(matrixProgram, 'uTime'),
      uIsLight: gl.getUniformLocation(matrixProgram, 'uIsLight'),
      uPointer: gl.getUniformLocation(matrixProgram, 'uPointer'),
      uPointerStrength: gl.getUniformLocation(matrixProgram, 'uPointerStrength'),
      uGlyphInk: gl.getUniformLocation(matrixProgram, 'uGlyphInk'),
      uGlyphWave: gl.getUniformLocation(matrixProgram, 'uGlyphWave'),
      uAuroraCore: gl.getUniformLocation(matrixProgram, 'uAuroraCore'),
      uSpectrum: gl.getUniformLocation(matrixProgram, 'uSpectrum[0]'),
      uSpectrumFlow: gl.getUniformLocation(matrixProgram, 'uSpectrumFlow'),
    };

    emptyVao = gl.createVertexArray();
    cellTexture = createLinearTexture(gl, 0, gl.NEAREST);
    atlasTexture = createLinearTexture(gl, 1, gl.LINEAR);

    gl.useProgram(matrixProgram);
    gl.uniform1i(matrixUniforms.uCells, 0);
    gl.uniform1i(matrixUniforms.uAtlas, 1);

    allocatedCols = 0;
    allocatedRows = 0;
    atlasKey = '';
  }

  function ensureGlyphAtlas(fontFamily: string, dpr: number): void {
    if (!gl || !atlasCtx || !atlasTexture) return;
    const key = `${fontFamily}|${dpr.toFixed(2)}`;
    if (key === atlasKey) return;

    const cellW = Math.max(1, Math.ceil(MATRIX_CONSTANTS.cellWidth * dpr));
    const cellH = Math.max(1, Math.ceil(MATRIX_CONSTANTS.cellHeight * dpr));
    atlasCanvas.width = cellW * MATRIX_GLYPHS.length;
    atlasCanvas.height = cellH;

    atlasCtx.setTransform(
      cellW / MATRIX_CONSTANTS.cellWidth,
      0,
      0,
      cellH / MATRIX_CONSTANTS.cellHeight,
      0,
      0
    );
    atlasCtx.clearRect(0, 0, MATRIX_CONSTANTS.cellWidth * MATRIX_GLYPHS.length, MATRIX_CONSTANTS.cellHeight);
    atlasCtx.font = `500 ${MATRIX_CONSTANTS.fontSize}px ${fontFamily}`;
    atlasCtx.textAlign = 'center';
    atlasCtx.textBaseline = 'middle';
    atlasCtx.fillStyle = '#ffffff';

    for (let i = 0; i < MATRIX_GLYPHS.length; i += 1) {
      atlasCtx.fillText(
        MATRIX_GLYPHS[i],
        i * MATRIX_CONSTANTS.cellWidth + MATRIX_CONSTANTS.cellWidth * 0.5,
        MATRIX_CONSTANTS.cellHeight * 0.5
      );
    }

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
    if (typeof gl.pixelStorei === 'function') {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);

    // Immediately free temporary 2D atlas backing buffer after GPU upload.
    atlasCanvas.width = 0;
    atlasCanvas.height = 0;

    atlasCellW = cellW;
    atlasCellH = cellH;
    atlasKey = key;
  }

  function handleContextLost(ev: Event): void {
    ev.preventDefault();
    contextLost = true;
    onContextLost?.();
  }

  function handleContextRestored(): void {
    contextLost = false;
    if (disposed) return;
    try {
      buildResources();
      onContextRestored?.();
    } catch {
      contextLost = true;
      onContextLost?.();
    }
  }

  try {
    buildResources();
  } catch {
    if (gl && !isGlLost()) {
      if (auroraProgram) gl.deleteProgram(auroraProgram);
      if (halftoneProgram) gl.deleteProgram(halftoneProgram);
      if (matrixProgram) gl.deleteProgram(matrixProgram);
      if (emptyVao && typeof gl.deleteVertexArray === 'function') gl.deleteVertexArray(emptyVao);
      if (cellTexture) gl.deleteTexture(cellTexture);
      if (atlasTexture) gl.deleteTexture(atlasTexture);
      try {
        if (typeof gl.getExtension === 'function') {
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  canvas.addEventListener('webglcontextlost', handleContextLost);
  canvas.addEventListener('webglcontextrestored', handleContextRestored);

  return {
    backend: 'webgl2',

    resize(widthPx: number, heightPx: number, _dpr: number, _gridCols: number, _gridRows: number): void {
      if (disposed) return;
      const w = Math.max(1, Math.round(widthPx));
      const h = Math.max(1, Math.round(heightPx));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    },

    invalidateAtlas(): void {
      atlasKey = '';
    },

    draw(frame: AuroraFrameInput): void {
      if (!gl || disposed || isGlLost()) return;
      if (!auroraProgram || !halftoneProgram || !matrixProgram) return;
      if (!auroraUniforms || !halftoneUniforms || !matrixUniforms) return;

      const clampFinite = (v: number, min: number, max: number, fallback: number): number =>
        Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;

      const w = Math.max(1, Math.round(Number.isFinite(frame.widthPx) ? frame.widthPx : 1));
      const h = Math.max(1, Math.round(Number.isFinite(frame.heightPx) ? frame.heightPx : 1));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;

      const safeDpr = clampFinite(frame.dpr, 1, 4, 1);
      const safeTimeSec = Number.isFinite(frame.timeSec) ? frame.timeSec : 0;
      const safeAuroraIntensity = clampFinite(frame.auroraIntensity, 0, 1.5, 0);
      const safeDotWaveIntensity = clampFinite(frame.dotWaveIntensity, 0, 1.5, 0);
      const safeMatrixOpacity = clampFinite(frame.matrixOpacity, 0, 1, 0);
      const safePointerX = clampFinite(frame.pointerX, 0, 1, 0.5);
      const safePointerY = clampFinite(frame.pointerY, 0, 1, 0.25);
      const safePointerStrength = clampFinite(frame.pointerStrength, 0, 1, 0);

      // Pack up to 4 active click impulses without per-frame allocation (reject non-finite poison).
      for (let i = 0; i < 4; i += 1) {
        const imp = frame.impulses[i];
        const base = i * 4;
        if (
          imp &&
          Number.isFinite(imp.x) &&
          Number.isFinite(imp.y) &&
          Number.isFinite(imp.ageSec) &&
          Number.isFinite(imp.amplitude) &&
          imp.amplitude > 0.001
        ) {
          impulseVec[base] = Math.max(0, Math.min(1, imp.x));
          impulseVec[base + 1] = Math.max(0, Math.min(1, imp.y));
          impulseVec[base + 2] = Math.max(0, imp.ageSec);
          impulseVec[base + 3] = Math.min(2, imp.amplitude);
        } else {
          impulseVec[base] = 0;
          impulseVec[base + 1] = 0;
          impulseVec[base + 2] = 0;
          impulseVec[base + 3] = 0;
        }
      }

      const c = frame.colors;
      const isLightF = c.isLight ? 1.0 : 0.0;
      const edgeAuroraF = frame.edgeAurora ? 1.0 : 0.0;
      const safeSpectrumFlow = clampFinite(c.spectrumFlow, 0, 1, 0);
      for (let i = 0; i < 6; i += 1) {
        const stop = c.spectrumStops[i];
        const base = i * 3;
        spectrumVec[base] = clampFinite(stop[0], 0, 1, 0);
        spectrumVec[base + 1] = clampFinite(stop[1], 0, 1, 0);
        spectrumVec[base + 2] = clampFinite(stop[2], 0, 1, 0);
      }

      gl.viewport(0, 0, w, h);
      gl.bindVertexArray(emptyVao);

      // ── Pass 1: Atmospheric Base + Volumetric Silk & Caustic Aurora (Bottom + Region A Perimeter) ──
      gl.disable(gl.BLEND);
      gl.useProgram(auroraProgram);
      gl.uniform2f(auroraUniforms.uResolution, w, h);
      gl.uniform1f(auroraUniforms.uTime, safeTimeSec);
      gl.uniform1f(auroraUniforms.uAuroraIntensity, safeAuroraIntensity);
      gl.uniform1f(auroraUniforms.uEdgeAurora, edgeAuroraF);
      gl.uniform1f(auroraUniforms.uIsLight, isLightF);
      gl.uniform2f(auroraUniforms.uPointer, safePointerX, safePointerY);
      gl.uniform1f(auroraUniforms.uPointerStrength, safePointerStrength);
      gl.uniform3f(auroraUniforms.uBgTop, c.bgTop[0], c.bgTop[1], c.bgTop[2]);
      gl.uniform3f(auroraUniforms.uBgBottom, c.bgBottom[0], c.bgBottom[1], c.bgBottom[2]);
      gl.uniform3f(
        auroraUniforms.uAuroraPrimary,
        c.auroraPrimary[0],
        c.auroraPrimary[1],
        c.auroraPrimary[2]
      );
      gl.uniform3f(
        auroraUniforms.uAuroraSecondary,
        c.auroraSecondary[0],
        c.auroraSecondary[1],
        c.auroraSecondary[2]
      );
      gl.uniform3f(auroraUniforms.uAuroraCore, c.auroraCore[0], c.auroraCore[1], c.auroraCore[2]);
      if (typeof gl.uniform3fv === 'function') {
        gl.uniform3fv(auroraUniforms.uSpectrum, spectrumVec);
      }
      gl.uniform1f(auroraUniforms.uSpectrumFlow, safeSpectrumFlow);
      gl.uniform4fv(auroraUniforms.uImpulses, impulseVec);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Premultiplied alpha compositing for Passes 2 & 3
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      // ── Pass 2: Conformal Perspective Halftone Dot Matrix (Bottom Aurora Crest Band Only) ──
      if (safeDotWaveIntensity > 0.001 && safeAuroraIntensity > 0.001) {
        gl.useProgram(halftoneProgram);
        gl.uniform2f(halftoneUniforms.uResolution, w, h);
        gl.uniform1f(halftoneUniforms.uDpr, safeDpr);
        gl.uniform1f(halftoneUniforms.uTime, safeTimeSec);
        gl.uniform1f(halftoneUniforms.uDotWaveIntensity, safeDotWaveIntensity);
        gl.uniform1f(halftoneUniforms.uAuroraIntensity, safeAuroraIntensity);
        gl.uniform1f(halftoneUniforms.uIsLight, isLightF);
        gl.uniform2f(halftoneUniforms.uPointer, safePointerX, safePointerY);
        gl.uniform1f(halftoneUniforms.uPointerStrength, safePointerStrength);
        gl.uniform3f(halftoneUniforms.uDotShadow, c.dotShadow[0], c.dotShadow[1], c.dotShadow[2]);
        gl.uniform3f(halftoneUniforms.uDotCrest, c.dotCrest[0], c.dotCrest[1], c.dotCrest[2]);
        gl.uniform3f(halftoneUniforms.uAuroraCore, c.auroraCore[0], c.auroraCore[1], c.auroraCore[2]);
        if (typeof gl.uniform3fv === 'function') {
          gl.uniform3fv(halftoneUniforms.uSpectrum, spectrumVec);
        }
        gl.uniform1f(halftoneUniforms.uSpectrumFlow, safeSpectrumFlow);
        gl.uniform4fv(halftoneUniforms.uImpulses, impulseVec);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      // ── Pass 3: Alphanumeric Character Matrix & 2D Wave Field ──
      if (safeMatrixOpacity > 0.001 && frame.gridCols > 0 && frame.gridRows > 0 && cellTexture) {
        ensureGlyphAtlas(c.fontFamily, safeDpr);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, cellTexture);
        if (allocatedCols !== frame.gridCols || allocatedRows !== frame.gridRows) {
          if (typeof gl.pixelStorei === 'function') {
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          }
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            frame.gridCols,
            frame.gridRows,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            frame.cellData
          );
          allocatedCols = frame.gridCols;
          allocatedRows = frame.gridRows;
        } else if (frame.cellDataDirty) {
          if (typeof gl.pixelStorei === 'function') {
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          }
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            0,
            0,
            frame.gridCols,
            frame.gridRows,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            frame.cellData
          );
        }

        gl.useProgram(matrixProgram);
        gl.uniform2f(matrixUniforms.uSize, w, h);
        gl.uniform2f(matrixUniforms.uGrid, frame.gridCols, frame.gridRows);
        gl.uniform2f(
          matrixUniforms.uCellPixels,
          frame.cellWidthCss * safeDpr,
          frame.cellHeightCss * safeDpr
        );
        gl.uniform2f(matrixUniforms.uAtlasCell, atlasCellW, atlasCellH);
        gl.uniform1f(matrixUniforms.uGlyphCount, MATRIX_GLYPHS.length);
        gl.uniform1f(matrixUniforms.uAuroraIntensity, safeAuroraIntensity);
        gl.uniform1f(matrixUniforms.uEdgeAurora, edgeAuroraF);
        gl.uniform1f(matrixUniforms.uTime, safeTimeSec);
        gl.uniform1f(matrixUniforms.uIsLight, isLightF);
        gl.uniform2f(matrixUniforms.uPointer, safePointerX, safePointerY);
        gl.uniform1f(matrixUniforms.uPointerStrength, safePointerStrength);
        gl.uniform3f(matrixUniforms.uGlyphInk, c.glyphInk[0], c.glyphInk[1], c.glyphInk[2]);
        gl.uniform3f(matrixUniforms.uGlyphWave, c.glyphWave[0], c.glyphWave[1], c.glyphWave[2]);
        gl.uniform3f(matrixUniforms.uAuroraCore, c.auroraCore[0], c.auroraCore[1], c.auroraCore[2]);
        if (typeof gl.uniform3fv === 'function') {
          gl.uniform3fv(matrixUniforms.uSpectrum, spectrumVec);
        }
        gl.uniform1f(matrixUniforms.uSpectrumFlow, safeSpectrumFlow);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }

      gl.bindVertexArray(null);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      atlasCanvas.width = 0;
      atlasCanvas.height = 0;

      if (gl && !isGlLost()) {
        if (auroraProgram) gl.deleteProgram(auroraProgram);
        if (halftoneProgram) gl.deleteProgram(halftoneProgram);
        if (matrixProgram) gl.deleteProgram(matrixProgram);
        if (emptyVao && typeof gl.deleteVertexArray === 'function') gl.deleteVertexArray(emptyVao);
        if (cellTexture) gl.deleteTexture(cellTexture);
        if (atlasTexture) gl.deleteTexture(atlasTexture);
        try {
          if (typeof gl.getExtension === 'function') {
            gl.getExtension('WEBGL_lose_context')?.loseContext();
          }
        } catch {
          // ignore
        }
      }
      auroraProgram = null;
      halftoneProgram = null;
      matrixProgram = null;
      emptyVao = null;
      cellTexture = null;
      atlasTexture = null;
      gl = null;
    },
  };
}
