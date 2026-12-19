import { fractalNoise2d, MATRIX_CONSTANTS } from './noise';

/**
 * Clean-room 2D damped wave PDE solver (`∂²h/∂t² = c²∇²h − γ∂h/∂t`) using symplectic Euler
 * integration on an anisotropic character grid (`dx = 7px, dy = 15px`) so rings stay circular.
 *
 * CFL stability check:
 *   c_max = 1.4 * speedNear = 1540 px/s
 *   sqrt(4 / 7² + 4 / 15²) = 0.31528 px⁻¹
 *   c_max * WAVE_STEP * 0.31528 = 1540 * (1/360) * 0.31528 ≈ 1.349 < 2.0 (1.48× safety margin)
 *
 * Conceptually inspired by MIT `Nwflower/dsh-claude-style` (`ripple-wave.ts`) &
 * `0DNANCY/agy-claude-style` (`ripple-core.js`).
 */

export const WAVE_PDE = Object.freeze({
  stepSec: 1 / 360,
  maxAdvanceSec: 0.05,
  restHeight: 0.003,
  speedNear: 1100,
  speedFar: 80,
  speedFalloff: 240,
  damping: 1.0,
  dcBleed: 0.35,
  borderCells: 6,
  turbulence: 0.45,
  turbulenceScale: 180,
  sourceFrequency: 6,
  sourceRadius: 36,
  sourceAmplitude: 1.4,
  maxConcurrentSources: 16,
});

interface WaveSource {
  column: number;
  row: number;
  time: number;
  duration: number;
  radiusScale: number;
  amplitudeScale: number;
}

export interface WaveField {
  readonly columns: number;
  readonly rows: number;
  readonly height: Float32Array;
  active(): boolean;
  disturb(column: number, row: number): void;
  advance(seconds: number): void;
  reset(): void;
}

export function createWaveField(
  rawColumns: number,
  rawRows: number,
  random: () => number = Math.random
): WaveField {
  const columns = Math.max(0, Math.floor(Number.isFinite(rawColumns) ? rawColumns : 0));
  const rows = Math.max(0, Math.floor(Number.isFinite(rawRows) ? rawRows : 0));
  const cells = columns * rows;

  const height = new Float32Array(cells);
  const velocity = new Float32Array(cells);
  const speedSquared = new Float32Array(cells);
  const speedFactor = new Float32Array(cells);
  const damping = new Float32Array(cells);

  const cellWidth = MATRIX_CONSTANTS.cellWidth;
  const cellHeight = MATRIX_CONSTANTS.cellHeight;
  const invWidthSq = 1 / (cellWidth * cellWidth);
  const invHeightSq = 1 / (cellHeight * cellHeight);
  const seed = random() * 1000;

  for (let row = 0; row < rows; row += 1) {
    const rowOffset = row * columns;
    const yScaled = (row * cellHeight) / WAVE_PDE.turbulenceScale + seed;
    for (let col = 0; col < columns; col += 1) {
      const cell = rowOffset + col;
      const n = fractalNoise2d((col * cellWidth) / WAVE_PDE.turbulenceScale + seed, yScaled);
      const factor = 1 + WAVE_PDE.turbulence * (n - 0.5) * 3.2;
      speedFactor[cell] = factor < 0.3 ? 0.3 : factor > 1.4 ? 1.4 : factor;

      const edge = Math.min(col, row, columns - 1 - col, rows - 1 - row);
      const border = edge < WAVE_PDE.borderCells ? 1 - edge / WAVE_PDE.borderCells : 0;
      damping[cell] = WAVE_PDE.damping + border * border * 12;
    }
  }

  const sources: WaveSource[] = [];
  let moving = false;
  let accumulator = 0;

  function raiseSpeeds(originCol: number, originRow: number): void {
    const nearDelta = WAVE_PDE.speedNear - WAVE_PDE.speedFar;
    const invFalloff = 1 / WAVE_PDE.speedFalloff;
    for (let r = 0; r < rows; r += 1) {
      const rowOffset = r * columns;
      const dy = (r - originRow) * cellHeight;
      const dySq = dy * dy;
      for (let c = 0; c < columns; c += 1) {
        const cell = rowOffset + c;
        const dx = (c - originCol) * cellWidth;
        const dist = Math.sqrt(dx * dx + dySq);
        const speed =
          (WAVE_PDE.speedFar + nearDelta * Math.exp(-dist * invFalloff)) * speedFactor[cell];
        const sq = speed * speed;
        if (sq > speedSquared[cell]) {
          speedSquared[cell] = sq;
        }
      }
    }
  }

  function driveSources(): void {
    const dt = WAVE_PDE.stepSec;
    const twoPiFreq = 2 * Math.PI * WAVE_PDE.sourceFrequency;
    let writeIdx = 0;

    for (let i = 0; i < sources.length; i += 1) {
      const src = sources[i];
      const envelope = Math.sin((Math.PI * src.time) / src.duration);
      const rate = Math.cos(twoPiFreq * src.time) * twoPiFreq;
      const radius = WAVE_PDE.sourceRadius * src.radiusScale;
      const invTwoRadiusSq = 1 / (2 * radius * radius);
      const scale = WAVE_PDE.sourceAmplitude * src.amplitudeScale * envelope * rate * dt;

      const reachCols = Math.ceil((radius * 3) / cellWidth);
      const reachRows = Math.ceil((radius * 3) / cellHeight);
      const rMin = Math.max(0, src.row - reachRows);
      const rMax = Math.min(rows - 1, src.row + reachRows);
      const cMin = Math.max(0, src.column - reachCols);
      const cMax = Math.min(columns - 1, src.column + reachCols);

      for (let r = rMin; r <= rMax; r += 1) {
        const rowOffset = r * columns;
        const dy = (r - src.row) * cellHeight;
        const dySq = dy * dy;
        for (let c = cMin; c <= cMax; c += 1) {
          const dx = (c - src.column) * cellWidth;
          const gauss = Math.exp(-(dx * dx + dySq) * invTwoRadiusSq);
          height[rowOffset + c] += scale * gauss;
        }
      }

      src.time += dt;
      if (src.time < src.duration) {
        sources[writeIdx] = src;
        writeIdx += 1;
      }
    }
    sources.length = writeIdx;
  }

  function step(): void {
    const dt = WAVE_PDE.stepSec;
    const bleed = 1 - WAVE_PDE.dcBleed * dt;
    const maxCol = columns - 1;
    const maxRow = rows - 1;

    for (let r = 0; r < rows; r += 1) {
      const rowOffset = r * columns;
      const aboveOffset = r > 0 ? rowOffset - columns : rowOffset;
      const belowOffset = r < maxRow ? rowOffset + columns : rowOffset;
      for (let c = 0; c < columns; c += 1) {
        const cell = rowOffset + c;
        const here = height[cell];
        const left = c > 0 ? height[cell - 1] : here;
        const right = c < maxCol ? height[cell + 1] : here;
        const above = height[aboveOffset + c];
        const below = height[belowOffset + c];
        const laplacian =
          (left + right - 2 * here) * invWidthSq + (above + below - 2 * here) * invHeightSq;
        velocity[cell] += (speedSquared[cell] * laplacian - damping[cell] * velocity[cell]) * dt;
      }
    }

    let peak = 0;
    for (let cell = 0; cell < cells; cell += 1) {
      const next = (height[cell] + velocity[cell] * dt) * bleed;
      height[cell] = next;
      const absH = next < 0 ? -next : next;
      if (absH > peak) peak = absH;
    }

    if (sources.length > 0) {
      driveSources();
    }

    moving = sources.length > 0 || peak > WAVE_PDE.restHeight;
    if (!moving) {
      height.fill(0);
      velocity.fill(0);
      speedSquared.fill(0);
    }
  }

  return {
    columns,
    rows,
    height,
    active: () => moving,
    disturb(rawCol: number, rawRow: number): void {
      if (columns <= 0 || rows <= 0) return;
      if (!Number.isFinite(rawCol) || !Number.isFinite(rawRow)) return;
      const col = Math.max(0, Math.min(columns - 1, Math.floor(rawCol)));
      const row = Math.max(0, Math.min(rows - 1, Math.floor(rawRow)));
      raiseSpeeds(col, row);
      if (sources.length >= WAVE_PDE.maxConcurrentSources) {
        sources.shift();
      }
      sources.push({
        column: col,
        row,
        time: 0,
        duration: (1 + Math.floor(random() * 2)) / WAVE_PDE.sourceFrequency,
        radiusScale: 0.7 + random() * 1.0,
        amplitudeScale: 0.65 + random() * 0.75,
      });
      moving = true;
    },
    advance(rawSeconds: number): void {
      if (cells === 0 || (!moving && sources.length === 0)) {
        accumulator = 0;
        return;
      }
      if (!Number.isFinite(rawSeconds) || rawSeconds <= 0) return;
      accumulator += Math.min(rawSeconds, WAVE_PDE.maxAdvanceSec);
      while (accumulator >= WAVE_PDE.stepSec && moving) {
        step();
        accumulator -= WAVE_PDE.stepSec;
      }
      if (!moving) {
        accumulator = 0;
      }
    },
    reset(): void {
      sources.length = 0;
      moving = false;
      accumulator = 0;
      height.fill(0);
      velocity.fill(0);
      speedSquared.fill(0);
    },
  };
}
