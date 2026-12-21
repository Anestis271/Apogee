import { MATRIX_CONSTANTS, MATRIX_GLYPHS } from './noise';
import type { AuroraFrameInput, AuroraStageRenderer, Rgb01 } from './types';

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function toCssRgba(c: Rgb01, alpha: number): string {
  const r = Math.round(clampFinite(c[0], 0, 1, 0) * 255);
  const g = Math.round(clampFinite(c[1], 0, 1, 0) * 255);
  const b = Math.round(clampFinite(c[2], 0, 1, 0) * 255);
  const a = clampFinite(alpha, 0, 1, 0);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

function sampleSpectrumRgb01(
  stops: readonly [Rgb01, Rgb01, Rgb01, Rgb01, Rgb01, Rgb01],
  phase: number
): Rgb01 {
  const safePhase = Number.isFinite(phase) ? phase : 0;
  const norm = ((safePhase % 1) + 1) % 1;
  const scaled = norm * 6;
  const i0 = Math.floor(scaled) % 6;
  const i1 = (i0 + 1) % 6;
  const t = scaled - Math.floor(scaled);
  const a = stops[i0];
  const b = stops[i1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Lightweight Canvas 2D fallback renderer for environments where WebGL2 is unavailable
 * (e.g., headless `happy-dom` tests or GPU-disabled systems).
 */
export function createCanvas2dAuroraRenderer(
  canvas: HTMLCanvasElement
): AuroraStageRenderer | null {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', { alpha: false });
  } catch {
    ctx = null;
  }
  if (!ctx) return null;

  let disposed = false;

  return {
    backend: 'canvas2d',

    resize(widthPx: number, heightPx: number): void {
      if (disposed) return;
      const w = Math.max(1, Math.round(widthPx));
      const h = Math.max(1, Math.round(heightPx));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    },

    invalidateAtlas(): void {
      // No GPU atlas in 2D fallback.
    },

    draw(frame: AuroraFrameInput): void {
      if (disposed || !ctx) return;
      const drawCtx = ctx;
      const w = Math.max(1, Math.round(Number.isFinite(frame.widthPx) ? frame.widthPx : 1));
      const h = Math.max(1, Math.round(Number.isFinite(frame.heightPx) ? frame.heightPx : 1));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;

      const c = frame.colors;
      const dpr = clampFinite(frame.dpr, 1, 4, 1);
      const cssW = w / dpr;
      const cssH = h / dpr;
      const safeTime = Number.isFinite(frame.timeSec)
        ? ((frame.timeSec % 6283.18530718) + 6283.18530718) % 6283.18530718
        : 0;
      const safeSpecTime = Number.isFinite(frame.timeSec)
        ? ((frame.timeSec % 1000) + 1000) % 1000
        : 0;
      const safeAuroraIntensity = clampFinite(frame.auroraIntensity, 0, 1.5, 0);
      const safeDotWaveIntensity = clampFinite(frame.dotWaveIntensity, 0, 1.5, 0);
      const safeMatrixOpacity = clampFinite(frame.matrixOpacity, 0, 1, 0);
      const safePointerX = clampFinite(frame.pointerX, 0, 1, 0.5);
      const safePointerStrength = clampFinite(frame.pointerStrength, 0, 1, 0);

      if (typeof drawCtx.setTransform === 'function') {
        drawCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      drawCtx.globalCompositeOperation = 'source-over';
      drawCtx.globalAlpha = 1;

      // 1. Atmospheric base wash
      const bg = drawCtx.createLinearGradient(0, 0, 0, cssH);
      bg.addColorStop(0, toCssRgba(c.bgTop, 1));
      bg.addColorStop(1, toCssRgba(c.bgBottom, 1));
      drawCtx.fillStyle = bg;
      drawCtx.fillRect(0, 0, cssW, cssH);

      // 2. Multi-layer volumetric silk aurora (Bottom hero + compact Left/Top Region A perimeter)
      if (safeAuroraIntensity > 0.001) {
        const t = safeTime;
        const tSpec = safeSpecTime;
        const intensity = safeAuroraIntensity;
        const px = (safePointerX - 0.5) * safePointerStrength * cssW * 0.05;
        const alphaScale = (c.isLight ? 0.24 : 0.44) * intensity;

        const buildHorizSpectrumGrad = (phaseOffset: number, speed: number, alpha: number) => {
          const grad = drawCtx.createLinearGradient(0, cssH, cssW, cssH);
          for (let i = 0; i < 6; i += 1) {
            const col = sampleSpectrumRgb01(
              c.spectrumStops,
              (i / 6) * 0.72 - tSpec * speed + phaseOffset
            );
            grad.addColorStop(i / 5, toCssRgba(col, Math.min(1, alpha)));
          }
          return grad;
        };

        // 2a. Soft atmospheric bottom under-glow wash (70% height, brighter horizon base) + compact Top & Left washes
        const bandTop = cssH * 0.69;
        drawCtx.save?.();
        const vertMask = drawCtx.createLinearGradient(0, cssH, 0, bandTop);
        vertMask.addColorStop(0, toCssRgba(c.auroraSecondary, Math.min(1, alphaScale * 0.58)));
        vertMask.addColorStop(0.55, toCssRgba(c.auroraPrimary, Math.min(1, alphaScale * 0.13)));
        vertMask.addColorStop(1, 'rgba(0,0,0,0)');
        drawCtx.fillStyle = vertMask;
        drawCtx.fillRect(0, bandTop, cssW, cssH - bandTop);

        const horizonSpectrum = buildHorizSpectrumGrad(0, 0.085, alphaScale * 0.48);
        drawCtx.fillStyle = horizonSpectrum;
        drawCtx.fillRect(0, cssH * 0.80, cssW, cssH * 0.20);

        if (frame.edgeAurora) {
          // Compact Top edge perimeter wash (30% compressed height) for Region A titlebar refraction
          const topReach = cssH * 0.042;
          drawCtx.fillStyle = buildHorizSpectrumGrad(0.36, 0.08, alphaScale * 0.22);
          drawCtx.fillRect(0, 0, cssW, topReach);

          // Compact Left edge vertical perimeter wash for Region A sidebar refraction
          const leftReach = Math.min(cssW * 0.18, cssH * 0.24);
          const leftGrad = drawCtx.createLinearGradient(0, cssH, 0, 0);
          for (let i = 0; i < 6; i += 1) {
            const col = sampleSpectrumRgb01(
              c.spectrumStops,
              (i / 6) * 0.62 - tSpec * 0.075 + 0.14
            );
            leftGrad.addColorStop(i / 5, toCssRgba(col, Math.min(1, alphaScale * 0.22)));
          }
          drawCtx.fillStyle = leftGrad;
          drawCtx.fillRect(0, 0, leftReach, cssH);
        }
        drawCtx.restore?.();

        // 2b. Layered curved silk veil ribbons & caustic filament (polyline-safe for headless mocks)
        if (
          typeof drawCtx.beginPath === 'function' &&
          typeof drawCtx.moveTo === 'function' &&
          typeof drawCtx.lineTo === 'function' &&
          typeof drawCtx.fill === 'function'
        ) {
          const drawSilkRibbon = (
            baseFrac: number,
            ampFrac: number,
            thicknessFrac: number,
            freq: number,
            speed: number,
            phase: number,
            phaseOffset: number,
            specSpeed: number,
            ribbonAlpha: number
          ) => {
            const steps = 28;
            const upperY: number[] = new Array(steps + 1);
            const lowerY: number[] = new Array(steps + 1);
            for (let i = 0; i <= steps; i += 1) {
              const u = i / steps;
              const wave =
                Math.sin(u * freq - t * speed + phase) * ampFrac +
                Math.cos(u * (freq * 1.72) + t * (speed * 0.75) + phase * 1.4) * (ampFrac * 0.48);
              const centerY = cssH * (1 - baseFrac - wave);
              const halfH = cssH * thicknessFrac * (0.75 + 0.25 * Math.sin(u * 3.1 + phase));
              upperY[i] = centerY - halfH * 1.35;
              lowerY[i] = centerY + halfH * 0.65;
            }
            drawCtx.save?.();
            drawCtx.globalCompositeOperation = c.isLight ? 'source-over' : 'lighter';
            drawCtx.fillStyle = buildHorizSpectrumGrad(
              phaseOffset,
              specSpeed,
              Math.min(1, ribbonAlpha)
            );
            drawCtx.beginPath();
            drawCtx.moveTo(0, upperY[0]);
            for (let i = 1; i <= steps; i += 1) {
              drawCtx.lineTo((i / steps) * cssW + px * 0.35, upperY[i]);
            }
            for (let i = steps; i >= 0; i -= 1) {
              drawCtx.lineTo((i / steps) * cssW + px * 0.35, lowerY[i]);
            }
            drawCtx.closePath?.();
            drawCtx.fill();
            drawCtx.restore?.();
          };

          // Bottom hero veils & irregular +20% lower caustic peak spine + optional 30%-height top titlebar veil
          drawSilkRibbon(0.126, 0.029, 0.080, 3.1, 0.19, 0.7, -0.08, 0.07, alphaScale * 0.34);
          drawSilkRibbon(0.084, 0.022, 0.050, 3.65, -0.21, 1.35, 0.16, 0.095, alphaScale * 0.36);
          drawSilkRibbon(0.042, 0.017, 0.019, 4.35, 0.28, 0.4, 0.0, 0.11, alphaScale * 0.72);
          if (frame.edgeAurora) {
            drawSilkRibbon(0.988, 0.0042, 0.0096, 3.8, 0.22, 1.1, 0.36, 0.08, alphaScale * 0.26);
          }
        }

        // 2c. Soft focal horizon bloom & synchronized click rings
        const x1 = cssW * (0.74 + 0.04 * Math.sin(t * 0.18)) + px;
        const y1 = cssH * 0.96;
        const r1 = Math.max(cssW * 0.4, cssH * 0.34);
        const g1 = drawCtx.createRadialGradient(x1, y1, 0, x1, y1, r1);
        g1.addColorStop(0, toCssRgba(c.auroraCore, Math.min(1, alphaScale * 0.45)));
        g1.addColorStop(0.42, toCssRgba(c.auroraPrimary, Math.min(1, alphaScale * 0.34)));
        g1.addColorStop(1, 'rgba(0,0,0,0)');
        drawCtx.save?.();
        drawCtx.globalCompositeOperation = c.isLight ? 'source-over' : 'lighter';
        drawCtx.fillStyle = g1;
        drawCtx.fillRect(0, 0, cssW, cssH);

        if (
          typeof drawCtx.beginPath === 'function' &&
          typeof drawCtx.arc === 'function' &&
          typeof drawCtx.stroke === 'function'
        ) {
          for (let i = 0; i < frame.impulses.length; i += 1) {
            const imp = frame.impulses[i];
            if (
              !imp ||
              !Number.isFinite(imp.x) ||
              !Number.isFinite(imp.y) ||
              !Number.isFinite(imp.ageSec) ||
              !Number.isFinite(imp.amplitude) ||
              imp.amplitude <= 0.001
            ) {
              continue;
            }
            const age = Math.max(0, imp.ageSec);
            const decay = Math.exp(-age * 1.55) * Math.min(1, age / 0.06);
            const alpha = Math.min(1, Math.min(2, imp.amplitude) * decay * alphaScale * 0.55);
            if (!Number.isFinite(alpha) || alpha <= 0.01) continue;
            const impX = Math.max(0, Math.min(1, imp.x));
            const impY = Math.max(0, Math.min(1, imp.y));
            const ix = impX * cssW;
            const iy = (1 - impY) * cssH;
            const radius = (0.032 + age * 0.34) * cssH;
            if (!Number.isFinite(radius) || radius <= 0) continue;
            const ringCol = sampleSpectrumRgb01(c.spectrumStops, impX * 0.72 - tSpec * 0.085);
            drawCtx.strokeStyle = toCssRgba(ringCol, alpha);
            drawCtx.lineWidth = Math.max(1.5, cssH * 0.012);
            drawCtx.beginPath();
            drawCtx.arc(ix, iy, Math.max(1, radius), 0, Math.PI * 2);
            drawCtx.stroke();
          }
        }
        drawCtx.restore?.();
      }

      // 3. Conformal perspective fan-radial halftone dot matrix (bottom aurora crest transition band only)
      if (
        safeDotWaveIntensity > 0.001 &&
        safeAuroraIntensity > 0.001 &&
        typeof drawCtx.beginPath === 'function' &&
        typeof drawCtx.fill === 'function' &&
        (typeof drawCtx.ellipse === 'function' || typeof drawCtx.arc === 'function')
      ) {
        const t = safeTime;
        const tSpec = safeSpecTime;
        const d = 0.42;
        const yRef = 0.17;
        const k = d + yRef;
        const cell = 11.5;
        const useEllipse = typeof drawCtx.ellipse === 'function';
        const riseOffset = (t * 8.5) % cell;
        const at = (t + 18.4) * 0.65;
        const xSpan = Math.max(0.85, Math.min(2.35, cssW / Math.max(1, cssH)));
        const cols = Math.min(104, Math.max(8, Math.ceil(cssW / cell) + 4));
        const halfCols = Math.floor(cols / 2);
        const rows = 28;

        for (let row = 0; row < rows; row += 1) {
          const gy = (row - 18) * cell - riseOffset;
          const denom = k * Math.exp(Math.max(-4, Math.min(4, gy / Math.max(1, cssH * k))));
          const yNorm = denom - d;
          if (yNorm < 0.0 || yNorm > 0.42) continue;
          const sy = cssH * (1 - yNorm);
          const spacing = Math.max(4, cell * (denom / k));

          for (let col = -halfCols; col <= halfCols; col += 1) {
            const gx = (col + 0.5) * cell;
            const wave =
              Math.sin(gx * 0.0115 + t * 0.68) * 11.0 +
              Math.sin(gx * 0.0193 - t * 0.68 * 0.67 + 1.85) * 5.72;
            const sx = gx * (denom / k) + cssW * 0.5;
            const syWaved = sy - (wave * (denom / k)) * 0.45;
            if (sx < 0 || sx > cssW || syWaved < cssH * 0.56 || syWaved > cssH) continue;

            const u = sx / Math.max(1, cssW);
            const yEff = Math.max(0, 1 - syWaved / Math.max(1, cssH));
            const xN = (u - 0.5) * xSpan;
            const crestSignal =
              0.44 *
              (0.4 * Math.sin(xN * 2.15 + at * 0.34) +
                0.32 * Math.sin(xN * 3.62 - at * 0.23 + 1.35) +
                0.28 * Math.sin(xN * 1.18 + at * 0.16 - 0.9));
            const localReach = Math.max(0.077, 0.245 + crestSignal * (0.245 * 0.42));
            const hRatio = yEff / localReach;
            const falloff = Math.max(0, Math.min(1, 1 - hRatio / 1.35));
            const density = falloff > 1e-4 ? Math.pow(falloff, 1.42) : 0;
            const lowerMacro =
              0.44 * Math.sin(xN * 2.15 - at * 0.26 + 0.85) +
              0.34 * Math.cos(xN * 3.75 + at * 0.19 + 2.1) +
              0.22 * Math.sin(xN * 1.15 - at * 0.14 + 3.4);
            const lowerEdgeY = Math.max(-0.038, Math.min(0.088, 0.02 + lowerMacro * 0.034));
            const lowerMist =
              0.029 * Math.sin(xN * 5.6 + yEff * 20.0 - at * 0.32) +
              0.018 * Math.cos(xN * 9.2 - yEff * 15.0 + at * 0.21);
            if (density <= 0.07 || yEff + lowerMist <= lowerEdgeY) continue;

            const bandRise = Math.max(0, Math.min(1, (density - 0.07) / 0.22));
            const bandFall = Math.max(0, Math.min(1, (yEff + lowerMist - lowerEdgeY) / 0.108));
            const crestWeight = Math.max(0, Math.min(1, (crestSignal + 0.3) / 0.78));
            const dotMask = bandRise * bandFall * (0.1 + 0.9 * crestWeight);
            if (dotMask <= 0.03) continue;

            const auroraAlpha = Math.min(1, Math.pow(density, 0.82) * safeAuroraIntensity);
            const lowerFade = Math.pow(bandFall, 1.25);
            const alpha = Math.min(
              1,
              dotMask *
                lowerFade *
                (c.isLight ? 0.56 : 0.72) *
                safeDotWaveIntensity *
                Math.sqrt(auroraAlpha)
            );
            if (alpha <= 0.015) continue;

            const edgeTaper = 0.32 + 0.68 * Math.min(1, dotMask / 0.22);
            const rFrac = (0.038 + dotMask * 0.145) * edgeTaper;
            const rBase = Math.max(0.4, rFrac * spacing);
            const specCol = sampleSpectrumRgb01(c.spectrumStops, u * 0.72 - tSpec * 0.085);
            const dotCol: Rgb01 = c.isLight
              ? [specCol[0] * 0.38, specCol[1] * 0.38, specCol[2] * 0.38]
              : [
                  Math.min(1, specCol[0] * 1.35 + 0.12),
                  Math.min(1, specCol[1] * 1.35 + 0.12),
                  Math.min(1, specCol[2] * 1.35 + 0.12),
                ];

            const rayAngle = Math.atan2(sx - cssW * 0.5, Math.max(1, cssH * denom));
            drawCtx.fillStyle = toCssRgba(dotCol, alpha);
            drawCtx.beginPath();
            if (useEllipse) {
              const stretch =
                1 + Math.min(0.85, (Math.abs(sx - cssW * 0.5) / Math.max(1, cssW * 0.45)) * 0.55);
              drawCtx.ellipse(
                sx,
                syWaved,
                Math.max(0.5, rBase),
                Math.max(0.5, rBase * stretch),
                rayAngle,
                0,
                Math.PI * 2
              );
            } else {
              drawCtx.arc(sx, syWaved, rBase, 0, Math.PI * 2);
            }
            drawCtx.fill();
          }
        }
      }

      // 4. Alphanumeric matrix characters
      if (safeMatrixOpacity > 0.001 && frame.gridCols > 0 && frame.gridRows > 0) {
        drawCtx.font = `500 ${MATRIX_CONSTANTS.fontSize}px ${c.fontFamily}`;
        drawCtx.textAlign = 'center';
        drawCtx.textBaseline = 'middle';
        const data = frame.cellData;
        const cw = frame.cellWidthCss;
        const ch = frame.cellHeightCss;

        for (let row = 0; row < frame.gridRows; row += 1) {
          const rowOff = row * frame.gridCols;
          const py = row * ch + ch * 0.5;
          for (let col = 0; col < frame.gridCols; col += 1) {
            const at = (rowOff + col) << 2;
            const alpha = data[at + 1] / 255;
            if (alpha <= MATRIX_CONSTANTS.invisibleAlpha) continue;
            const mix = data[at + 2] / 255;
            const waveCol = sampleSpectrumRgb01(
              c.spectrumStops,
              (col / Math.max(1, frame.gridCols)) * 0.72 - safeSpecTime * 0.085
            );
            const r = c.glyphInk[0] + (waveCol[0] - c.glyphInk[0]) * mix;
            const g = c.glyphInk[1] + (waveCol[1] - c.glyphInk[1]) * mix;
            const b = c.glyphInk[2] + (waveCol[2] - c.glyphInk[2]) * mix;
            drawCtx.fillStyle = toCssRgba([r, g, b], alpha);
            drawCtx.fillText(MATRIX_GLYPHS[data[at]] ?? '0', col * cw + cw * 0.5, py);
          }
        }
      }
    },

    dispose(): void {
      disposed = true;
      ctx = null;
    },
  };
}
