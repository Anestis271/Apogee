import { MATRIX_CONSTANTS, MATRIX_GLYPHS } from './noise';
import type { AuroraFrameInput, AuroraStageRenderer, Rgb01 } from './types';

function toCssRgba(c: Rgb01, alpha: number): string {
  const r = Math.round(Math.max(0, Math.min(1, c[0])) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c[1])) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c[2])) * 255);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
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
      const w = Math.max(1, Math.round(frame.widthPx));
      const h = Math.max(1, Math.round(frame.heightPx));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;

      const c = frame.colors;
      const dpr = Math.max(1, frame.dpr);
      const cssW = w / dpr;
      const cssH = h / dpr;

      if (typeof ctx.setTransform === 'function') {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;

      // 1. Atmospheric base wash
      const bg = ctx.createLinearGradient(0, 0, 0, cssH);
      bg.addColorStop(0, toCssRgba(c.bgTop, 1));
      bg.addColorStop(1, toCssRgba(c.bgBottom, 1));
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cssW, cssH);

      // 2. Bottom horizon aurora lobes
      if (frame.auroraIntensity > 0.001) {
        const t = frame.timeSec;
        const px = (frame.pointerX - 0.5) * frame.pointerStrength * cssW * 0.06;
        const alphaScale = (c.isLight ? 0.24 : 0.48) * frame.auroraIntensity;

        const x1 = cssW * (0.77 + 0.05 * Math.sin(t * 0.21)) + px;
        const y1 = cssH * 0.99;
        const r1 = Math.max(cssW * 0.42, cssH * 0.36);
        const g1 = ctx.createRadialGradient(x1, y1, 0, x1, y1, r1);
        g1.addColorStop(0, toCssRgba(c.auroraCore, Math.min(1, alphaScale * 0.85)));
        g1.addColorStop(0.35, toCssRgba(c.auroraPrimary, Math.min(1, alphaScale)));
        g1.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g1;
        ctx.fillRect(0, 0, cssW, cssH);

        const x2 = cssW * (0.38 + 0.06 * Math.cos(t * 0.16 + 1.1)) + px * 0.6;
        const y2 = cssH * 0.98;
        const r2 = Math.max(cssW * 0.52, cssH * 0.34);
        const g2 = ctx.createRadialGradient(x2, y2, 0, x2, y2, r2);
        g2.addColorStop(0, toCssRgba(c.auroraSecondary, Math.min(1, alphaScale * 0.72)));
        g2.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g2;
        ctx.fillRect(0, 0, cssW, cssH);
      }

      // 3. Lightweight projected 3D dot wave
      if (
        frame.dotWaveIntensity > 0.001 &&
        typeof ctx.beginPath === 'function' &&
        typeof ctx.arc === 'function' &&
        typeof ctx.fill === 'function'
      ) {
        const cols = 48;
        const rows = 20;
        const t = frame.timeSec;
        const aspect = cssW / Math.max(cssH, 1);
        const invAspect = 1.35 / Math.max(aspect, 0.55);

        for (let row = 0; row < rows; row += 1) {
          const v = row / (rows - 1);
          const wz = 0.75 + v * 4.8;
          const horizonFade = Math.max(0, Math.min(1, (1 - v) / 0.64));
          for (let col = 0; col < cols; col += 1) {
            const u = col / (cols - 1);
            const wx = (u - 0.5) * 6.2;
            const wy =
              0.2 * Math.sin(wx * 1.1 + wz * 0.84 - t * 0.5) +
              0.13 * Math.cos(wx * 1.72 - wz * 1.28 + t * 0.36);
            const ndcX = (wx * 1.35 * invAspect) / wz;
            const ndcY = ((wy - 1.48) * 1.35) / wz + 0.07;
            const sx = (ndcX * 0.5 + 0.5) * cssW;
            const sy = (0.5 - ndcY * 0.5) * cssH;
            if (sx < 0 || sx > cssW || sy < 0 || sy > cssH) continue;

            const sideFade = Math.max(0, Math.min(1, (0.5 - Math.abs(u - 0.5)) / 0.35));
            const alpha = Math.min(1, 0.48 * horizonFade * sideFade * frame.dotWaveIntensity);
            if (alpha <= 0.02) continue;
            const radius = Math.max(0.7, Math.min(1.8, 2.2 / wz));
            ctx.fillStyle = toCssRgba(c.dotCrest, alpha);
            ctx.beginPath();
            ctx.arc(sx, sy, radius, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // 4. Alphanumeric matrix characters
      if (frame.matrixOpacity > 0.001 && frame.gridCols > 0 && frame.gridRows > 0) {
        ctx.font = `500 ${MATRIX_CONSTANTS.fontSize}px ${c.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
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
            const r = c.glyphInk[0] + (c.glyphWave[0] - c.glyphInk[0]) * mix;
            const g = c.glyphInk[1] + (c.glyphWave[1] - c.glyphInk[1]) * mix;
            const b = c.glyphInk[2] + (c.glyphWave[2] - c.glyphInk[2]) * mix;
            ctx.fillStyle = toCssRgba([r, g, b], alpha);
            ctx.fillText(MATRIX_GLYPHS[data[at]] ?? '0', col * cw + cw * 0.5, py);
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
