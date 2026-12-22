import { createCanvas2dAuroraRenderer } from './canvas2d-fallback';
import {
  MATRIX_CONSTANTS,
  sampleCellGlint,
  sampleCloudMask,
  sampleGlyphIndex,
  samplePatchMask,
} from './noise';
import { resolveAuroraColors } from './palettes';
import type {
  AuroraStageRenderer,
  ResolvedAuroraColors,
  ResolvedAuroraConfig,
  StageImpulse,
} from './types';
import { createWaveField, type WaveField } from './wave-field';
import { createWebGL2AuroraRenderer } from './webgl-renderer';

const MAX_IMPULSES = 4;
const IMPULSE_LIFETIME_SEC = 2.6;
const POINTER_DAMPING = 9.0;
const POINTER_SETTLE_EPS = 0.0015;
const MAX_DPR = 2.0;
// Calibrates 100% (`motionSpeed = 1.0`) to the previous 130% baseline speed.
const BASE_MOTION_SPEED_SCALE = 1.3;

export interface AuroraRippleEngineDiagnostics {
  readonly backend: 'webgl2' | 'canvas2d' | 'none';
  readonly gridCols: number;
  readonly gridRows: number;
  readonly running: boolean;
  readonly waveActive: boolean;
  readonly activeImpulses: number;
  readonly frameCount: number;
  readonly cellUploadCount: number;
}

export interface AuroraRippleEngine {
  readonly canvas: HTMLCanvasElement;
  readonly backend: 'webgl2' | 'canvas2d' | 'none';
  updateConfig(cfg: ResolvedAuroraConfig): void;
  setSuspended(suspended: boolean): void;
  refreshTheme(): void;
  resize(widthCss: number, heightCss: number, dpr?: number): void;
  triggerClick(clientX: number, clientY: number): void;
  setPointer(clientX: number, clientY: number): void;
  clearPointer(): void;
  paintNow(): void;
  getDiagnostics(): AuroraRippleEngineDiagnostics;
  dispose(): void;
}

/**
 * Unified Plane-0 `Aurora Ripple` stage engine:
 *  - Orchestrates the 2D damped wave PDE, 4-slot aurora/halftone-lattice click impulse buffer,
 *    damped pointer parallax, drifting fractal cloud pockets, and split-rate scheduling.
 *  - Strictly enforces `0 FPS` hard pause when suspended or under `reduced`/`off` motion tiers.
 */
function createStageCanvas(doc: Document): HTMLCanvasElement {
  const el = doc.createElement('canvas');
  el.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none;';
  return el;
}

export function createAuroraRippleEngine(
  doc: Document,
  initialCfg: ResolvedAuroraConfig,
  random: () => number = Math.random
): AuroraRippleEngine {
  let canvas = createStageCanvas(doc);

  let cfg: ResolvedAuroraConfig = initialCfg;
  let colors: ResolvedAuroraColors = resolveAuroraColors(
    cfg.colorPreset,
    cfg.monoFamily,
    doc.documentElement,
    undefined,
    cfg.stagePalette
  );

  let widthCss = 0;
  let heightCss = 0;
  let dpr = 1;
  let gridCols = 0;
  let gridRows = 0;

  let waves: WaveField = createWaveField(0, 0, random);
  let glow = new Float32Array(0);
  let patch = new Float32Array(0);
  let glyphs = new Uint8Array(0);
  let glints = new Uint8Array(0);
  let cellData = new Uint8Array(0);
  const cloudColumns = new Map<number, Float32Array>();
  let activeClouds: Float32Array[] = [];

  const impulses: StageImpulse[] = Array.from({ length: MAX_IMPULSES }, () => ({
    x: 0.5,
    y: 0.5,
    ageSec: 0,
    amplitude: 0,
  }));
  let nextImpulseSlot = 0;

  // Damped hover parallax coordinates in WebGL normalized UV space (bottom-up Y).
  let targetPointerX = 0.5;
  let targetPointerY = 0.25;
  let targetPointerStrength = 0;
  let curPointerX = 0.5;
  let curPointerY = 0.25;
  let curPointerStrength = 0;

  let suspended = false;
  let gpuContextLost = false;
  let timeSec = 0;
  let lastTickIndex = -1;
  let lastDriftCols = Number.NaN;
  let cellBufferDirty = true;
  let lastNowMs = 0;
  let lastDrawMs = 0;
  let glowing = false;
  let stale = true;
  let rafId = 0;
  let sleepTimer = 0;
  let disposed = false;
  let frameCount = 0;
  let cellUploadCount = 0;

  let renderer: AuroraStageRenderer | null = createWebGL2AuroraRenderer(
    canvas,
    () => {
      gpuContextLost = false;
      cellBufferDirty = true;
      stale = true;
      scheduleLoop();
    },
    () => {
      gpuContextLost = true;
      stopLoop();
    }
  );
  if (!renderer) {
    // Per WHATWG HTML Canvas §4.12.5.1, a canvas whose getContext('webgl2') succeeded
    // is permanently locked to WebGL2 mode; allocate a fresh canvas for Canvas 2D fallback.
    canvas = createStageCanvas(doc);
    renderer = createCanvas2dAuroraRenderer(canvas);
  }

  function isMotionStatic(): boolean {
    return cfg.motionTier === 'off' || cfg.motionTier === 'reduced';
  }

  function hasActiveImpulses(): boolean {
    for (let i = 0; i < MAX_IMPULSES; i += 1) {
      if (impulses[i].amplitude > 0.001) return true;
    }
    return false;
  }

  function isPointerSettling(): boolean {
    if (!cfg.interactiveHover || isMotionStatic()) return false;
    return (
      Math.abs(targetPointerStrength - curPointerStrength) > POINTER_SETTLE_EPS ||
      (curPointerStrength > POINTER_SETTLE_EPS &&
        (Math.abs(targetPointerX - curPointerX) > POINTER_SETTLE_EPS ||
          Math.abs(targetPointerY - curPointerY) > POINTER_SETTLE_EPS))
    );
  }

  function isBurstActive(): boolean {
    return waves.active() || glowing || hasActiveImpulses() || isPointerSettling();
  }

  function stopLoop(): void {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (sleepTimer !== 0) {
      clearTimeout(sleepTimer);
      sleepTimer = 0;
    }
    lastNowMs = 0;
  }

  function rebuildGrid(nextCols: number, nextRows: number): void {
    gridCols = nextCols;
    gridRows = nextRows;
    const cells = gridCols * gridRows;
    waves = createWaveField(gridCols, gridRows, random);
    glow = new Float32Array(cells);
    patch = new Float32Array(cells);
    glyphs = new Uint8Array(cells);
    glints = new Uint8Array(cells);
    cellData = new Uint8Array(cells * 4);
    cloudColumns.clear();
    activeClouds = new Array(gridCols);
    lastTickIndex = -1;
    lastDriftCols = Number.NaN;
    cellBufferDirty = true;
    glowing = false;
    stale = true;

    const cw = MATRIX_CONSTANTS.cellWidth;
    const ch = MATRIX_CONSTANTS.cellHeight;
    for (let row = 0; row < gridRows; row += 1) {
      const rowOff = row * gridCols;
      const y = row * ch + ch * 0.5;
      for (let col = 0; col < gridCols; col += 1) {
        patch[rowOff + col] = samplePatchMask(col * cw + cw * 0.5, y);
      }
    }
  }

  function getCloudColumn(absCol: number): Float32Array {
    let col = cloudColumns.get(absCol);
    if (!col) {
      col = new Float32Array(gridRows);
      const cw = MATRIX_CONSTANTS.cellWidth;
      const ch = MATRIX_CONSTANTS.cellHeight;
      const x = absCol * cw + cw * 0.5;
      for (let row = 0; row < gridRows; row += 1) {
        col[row] = sampleCloudMask(x, row * ch + ch * 0.5);
      }
      cloudColumns.set(absCol, col);
    }
    return col;
  }

  function updateCellBuffer(dtSec: number, staticMode: boolean): boolean {
    if (cfg.matrixOpacity <= 0.001 || gridCols <= 0 || gridRows <= 0) {
      glowing = false;
      cellBufferDirty = false;
      return false;
    }

    const tick =
      staticMode || cfg.motionSpeed <= 0.001
        ? 0
        : Math.floor(timeSec * MATRIX_CONSTANTS.changeRate);
    const driftCols =
      staticMode || cfg.motionSpeed <= 0.001
        ? 0
        : Math.floor((timeSec * MATRIX_CONSTANTS.cloudDrift) / MATRIX_CONSTANTS.cellWidth);

    const needsRebuild =
      cellBufferDirty ||
      waves.active() ||
      glowing ||
      tick !== lastTickIndex ||
      driftCols !== lastDriftCols;
    if (!needsRebuild) {
      return false;
    }

    if (tick !== lastTickIndex) {
      for (let row = 0; row < gridRows; row += 1) {
        const rowOff = row * gridCols;
        for (let col = 0; col < gridCols; col += 1) {
          const idx = rowOff + col;
          glyphs[idx] = sampleGlyphIndex(col, row, tick);
          const glintFactor = sampleCellGlint(col, row, tick);
          glints[idx] = glintFactor > 1.0 ? Math.min(255, Math.round((glintFactor - 1.0) * 380)) : 0;
        }
      }
      lastTickIndex = tick;
    }

    if (driftCols !== lastDriftCols) {
      for (const key of cloudColumns.keys()) {
        if (key < driftCols) cloudColumns.delete(key);
      }
      for (let col = 0; col < gridCols; col += 1) {
        activeClouds[col] = getCloudColumn(col + driftCols);
      }
      lastDriftCols = driftCols;
    }

    const decay =
      dtSec > 0 ? Math.exp(-Math.min(dtSec, 0.1) / MATRIX_CONSTANTS.glowDecay) : 1.0;
    const baseOpacity = cfg.matrixOpacity * (colors.isLight ? 0.85 : 0.72);
    const heights = waves.height;
    const waveGain = MATRIX_CONSTANTS.waveGain;
    const glowAlpha = MATRIX_CONSTANTS.glowAlpha;
    const waveAlpha = MATRIX_CONSTANTS.waveAlpha;
    const minAlpha = MATRIX_CONSTANTS.invisibleAlpha;

    let maxLit = 0;
    for (let row = 0; row < gridRows; row += 1) {
      const rowOff = row * gridCols;
      for (let col = 0; col < gridCols; col += 1) {
        const cell = rowOff + col;
        const h = heights[cell];
        const strength = h === 0 ? 0 : Math.tanh(waveGain * (h < 0 ? -h : h));
        const prev = glow[cell] * decay;
        const shown = prev > strength ? prev : strength;
        const lit = shown < 0.01 ? 0 : shown;
        glow[cell] = lit;

        const glintByte = glints[cell];
        const glintBoost = glintByte > 0 ? 1.0 + (glintByte / 255) * 0.55 : 1.0;
        let alpha = baseOpacity * activeClouds[col][row] * glintBoost;
        if (lit > 0) {
          if (lit > maxLit) maxLit = lit;
          const waveScale = Math.max(0.35, Math.min(1.0, cfg.matrixOpacity * 2.2));
          alpha = Math.min(1, alpha + patch[cell] * (lit * glowAlpha + strength * waveAlpha) * waveScale);
        }

        const at = cell << 2;
        cellData[at] = glyphs[cell];
        cellData[at + 1] = alpha < minAlpha ? 0 : Math.min(255, Math.round(alpha * 255));
        cellData[at + 2] = lit > 0 ? Math.min(255, Math.round(strength * 255)) : 0;
        cellData[at + 3] = glintByte;
      }
    }

    glowing = maxLit > 0;
    cellBufferDirty = false;
    cellUploadCount += 1;
    return true;
  }

  function advanceDynamics(dtSec: number): void {
    if (dtSec <= 0 || isMotionStatic()) return;

    const clampedDt = Math.min(dtSec, 0.1);
    if (cfg.motionSpeed > 0.001) {
      timeSec += clampedDt * cfg.motionSpeed * BASE_MOTION_SPEED_SCALE;
    }

    if (waves.active()) {
      waves.advance(clampedDt);
    }

    for (let i = 0; i < MAX_IMPULSES; i += 1) {
      const imp = impulses[i];
      if (imp.amplitude <= 0.001) continue;
      imp.ageSec += clampedDt;
      if (imp.ageSec >= IMPULSE_LIFETIME_SEC) {
        imp.amplitude = 0;
        imp.ageSec = 0;
      }
    }

    if (cfg.interactiveHover) {
      const k = 1 - Math.exp(-POINTER_DAMPING * clampedDt);
      curPointerX += (targetPointerX - curPointerX) * k;
      curPointerY += (targetPointerY - curPointerY) * k;
      curPointerStrength += (targetPointerStrength - curPointerStrength) * k;
      if (Math.abs(targetPointerStrength - curPointerStrength) <= POINTER_SETTLE_EPS) {
        curPointerStrength = targetPointerStrength;
      }
      if (Math.abs(targetPointerX - curPointerX) <= POINTER_SETTLE_EPS) {
        curPointerX = targetPointerX;
      }
      if (Math.abs(targetPointerY - curPointerY) <= POINTER_SETTLE_EPS) {
        curPointerY = targetPointerY;
      }
    } else {
      curPointerStrength = 0;
      targetPointerStrength = 0;
    }
  }

  function paintFrame(dtSec: number): void {
    if (disposed || gpuContextLost || !renderer || widthCss <= 0 || heightCss <= 0) return;
    const staticMode = isMotionStatic();
    const cellDataDirty = updateCellBuffer(staticMode ? 0 : dtSec, staticMode);

    renderer.draw({
      widthPx: Math.round(widthCss * dpr),
      heightPx: Math.round(heightCss * dpr),
      dpr,
      timeSec,
      pointerX: curPointerX,
      pointerY: curPointerY,
      pointerStrength: cfg.interactiveHover && !staticMode ? curPointerStrength : 0,
      colors,
      auroraIntensity: cfg.auroraIntensity,
      dotWaveIntensity: cfg.dotWaveIntensity,
      matrixOpacity: cfg.matrixOpacity,
      edgeAurora: cfg.edgeAurora,
      impulses,
      gridCols,
      gridRows,
      cellWidthCss: MATRIX_CONSTANTS.cellWidth,
      cellHeightCss: MATRIX_CONSTANTS.cellHeight,
      cellData,
      cellDataDirty,
    });
    frameCount += 1;
    stale = false;
    try {
      const EventCtor = doc.defaultView?.Event ?? (typeof Event !== 'undefined' ? Event : null);
      if (EventCtor && canvas.isConnected) {
        canvas.dispatchEvent(new EventCtor('apogee:stage-frame', { bubbles: true }));
      }
    } catch {
      // Ignore synthetic event dispatch errors in restricted test DOMs.
    }
  }

  function resolveTargetFps(): number {
    if (suspended || gpuContextLost || isMotionStatic()) return 0;
    if (!isBurstActive() && cfg.motionSpeed <= 0.001) {
      return 0;
    }
    if (cfg.frameRate === '30') return 30;
    if (cfg.frameRate === '60') return 60;
    return Number.POSITIVE_INFINITY;
  }

  function scheduleLoop(): void {
    stopLoop();
    if (disposed || gpuContextLost || widthCss <= 0 || heightCss <= 0) return;

    if (stale) {
      paintFrame(0);
    }

    const targetFps = resolveTargetFps();
    if (targetFps <= 0) return;

    const tick = (now: number) => {
      rafId = 0;
      if (disposed) return;

      const fps = resolveTargetFps();
      if (fps <= 0) {
        lastNowMs = 0;
        return;
      }

      if (lastNowMs === 0) {
        lastNowMs = now;
        lastDrawMs = now;
      }

      const sinceDraw = now - lastDrawMs;
      const shouldDraw = !Number.isFinite(fps) || sinceDraw >= 1000 / fps - 1.0 || stale;

      if (shouldDraw) {
        const dtSec = Math.max(0, (now - lastNowMs) / 1000);
        lastNowMs = now;
        lastDrawMs = now;
        advanceDynamics(dtSec);
        paintFrame(dtSec);
      }

      const nextFps = resolveTargetFps();
      if (nextFps > 0) {
        rafId = requestAnimationFrame(tick);
      } else {
        lastNowMs = 0;
      }
    };

    rafId = requestAnimationFrame(tick);
  }

  return {
    canvas,
    backend: renderer?.backend ?? 'none',

    updateConfig(nextCfg: ResolvedAuroraConfig): void {
      if (disposed) return;
      const fontChanged = nextCfg.monoFamily !== cfg.monoFamily;
      const stageOverrideKey = (sp?: ResolvedAuroraConfig['stagePalette']) =>
        sp
          ? `${sp.bgTop}|${sp.bgBottom}|${sp.auroraCore}|${sp.spectrumStops.join(',')}|${sp.spectrumFlow}`
          : '';
      const paletteChanged =
        nextCfg.colorPreset !== cfg.colorPreset ||
        stageOverrideKey(nextCfg.stagePalette) !== stageOverrideKey(cfg.stagePalette);
      const matrixOpacityChanged =
        Math.abs(nextCfg.matrixOpacity - cfg.matrixOpacity) > 0.0001;
      const becameStatic =
        (nextCfg.motionTier === 'off' || nextCfg.motionTier === 'reduced') && !isMotionStatic();

      cfg = nextCfg;

      if (fontChanged) {
        renderer?.invalidateAtlas();
      }
      if (paletteChanged || fontChanged) {
        colors = resolveAuroraColors(
          cfg.colorPreset,
          cfg.monoFamily,
          doc.documentElement,
          undefined,
          cfg.stagePalette
        );
      }
      if (matrixOpacityChanged || paletteChanged || becameStatic) {
        cellBufferDirty = true;
      }
      if (!cfg.interactiveHover || becameStatic) {
        curPointerStrength = 0;
        targetPointerStrength = 0;
      }
      if (becameStatic) {
        waves.reset();
        glow.fill(0);
        glowing = false;
        for (let i = 0; i < MAX_IMPULSES; i += 1) {
          impulses[i].amplitude = 0;
          impulses[i].ageSec = 0;
        }
      }

      stale = true;
      scheduleLoop();
    },

    setSuspended(nextSuspended: boolean): void {
      if (disposed) return;
      if (nextSuspended === suspended) return;
      suspended = nextSuspended;

      if (suspended) {
        stopLoop();
      } else {
        scheduleLoop();
      }
    },

    refreshTheme(): void {
      if (disposed) return;
      colors = resolveAuroraColors(
        cfg.colorPreset,
        cfg.monoFamily,
        doc.documentElement,
        undefined,
        cfg.stagePalette
      );
      cellBufferDirty = true;
      stale = true;
      if (suspended || resolveTargetFps() <= 0) {
        paintFrame(0);
      } else {
        scheduleLoop();
      }
    },

    resize(nextWidthCss: number, nextHeightCss: number, rawDpr?: number): void {
      if (disposed) return;
      const w = Math.max(0, Math.round(Number.isFinite(nextWidthCss) ? nextWidthCss : 0));
      const h = Math.max(0, Math.round(Number.isFinite(nextHeightCss) ? nextHeightCss : 0));
      const nextDpr = Math.max(
        1,
        Math.min(MAX_DPR, Number.isFinite(rawDpr ?? 1) ? (rawDpr ?? 1) : 1)
      );

      if (w === 0 || h === 0) {
        widthCss = 0;
        heightCss = 0;
        stopLoop();
        return;
      }

      const nextCols = Math.max(1, Math.ceil(w / MATRIX_CONSTANTS.cellWidth));
      const nextRows = Math.max(1, Math.ceil(h / MATRIX_CONSTANTS.cellHeight));
      const dimsChanged =
        w !== widthCss || h !== heightCss || Math.abs(nextDpr - dpr) > 0.01;
      const gridChanged = nextCols !== gridCols || nextRows !== gridRows;

      if (!dimsChanged && !gridChanged) return;

      widthCss = w;
      heightCss = h;
      dpr = nextDpr;

      if (gridChanged) {
        rebuildGrid(nextCols, nextRows);
      }
      renderer?.resize(Math.round(w * dpr), Math.round(h * dpr), dpr, gridCols, gridRows);
      stale = true;
      if (suspended || resolveTargetFps() <= 0) {
        paintFrame(0);
      } else {
        scheduleLoop();
      }
    },

    triggerClick(clientX: number, clientY: number): void {
      if (disposed || suspended || gpuContextLost || !cfg.clickRipple || isMotionStatic()) return;
      if (widthCss <= 0 || heightCss <= 0) return;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

      const rect = canvas.getBoundingClientRect();
      const baseLeft = Number.isFinite(rect.left) ? rect.left : 0;
      const baseTop = Number.isFinite(rect.top) ? rect.top : 0;
      const baseW = rect.width > 0 ? rect.width : widthCss;
      const baseH = rect.height > 0 ? rect.height : heightCss;

      const localX = clientX - baseLeft;
      const localY = clientY - baseTop;
      const nx = Math.max(0, Math.min(1, localX / Math.max(1, baseW)));
      const nyTopDown = Math.max(0, Math.min(1, localY / Math.max(1, baseH)));

      if (cfg.matrixOpacity > 0.001 && gridCols > 0 && gridRows > 0) {
        const col = Math.floor(nx * gridCols);
        const row = Math.floor(nyTopDown * gridRows);
        waves.disturb(col, row);
      }

      if (cfg.dotWaveIntensity > 0.001 || cfg.auroraIntensity > 0.001) {
        const slot = impulses[nextImpulseSlot];
        slot.x = nx;
        slot.y = 1 - nyTopDown; // WebGL bottom-up UV
        slot.ageSec = 0;
        slot.amplitude = 1.0;
        nextImpulseSlot = (nextImpulseSlot + 1) % MAX_IMPULSES;
      }

      stale = true;
      if (rafId === 0) {
        scheduleLoop();
      }
    },

    setPointer(clientX: number, clientY: number): void {
      if (disposed || suspended || gpuContextLost || !cfg.interactiveHover || isMotionStatic()) return;
      if (widthCss <= 0 || heightCss <= 0) return;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

      const nx = Math.max(0, Math.min(1, clientX / Math.max(1, widthCss)));
      const ny = Math.max(0, Math.min(1, 1 - clientY / Math.max(1, heightCss)));
      targetPointerX = nx;
      targetPointerY = ny;
      targetPointerStrength = 1.0;

      if (rafId === 0) {
        scheduleLoop();
      }
    },

    clearPointer(): void {
      if (disposed) return;
      targetPointerStrength = 0;
      if (!suspended && !isMotionStatic() && curPointerStrength > POINTER_SETTLE_EPS && rafId === 0) {
        scheduleLoop();
      }
    },

    paintNow(): void {
      if (disposed) return;
      paintFrame(0);
    },

    getDiagnostics(): AuroraRippleEngineDiagnostics {
      let activeImpulses = 0;
      for (let i = 0; i < MAX_IMPULSES; i += 1) {
        if (impulses[i].amplitude > 0.001) activeImpulses += 1;
      }
      return {
        backend: renderer?.backend ?? 'none',
        gridCols,
        gridRows,
        running: rafId !== 0,
        waveActive: waves.active() || glowing,
        activeImpulses,
        frameCount,
        cellUploadCount,
      };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      stopLoop();
      waves.reset();
      cloudColumns.clear();
      activeClouds = [];
      renderer?.dispose();
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    },
  };
}
