import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type {
  ActivityState,
  ApogeeConfig,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';

const STAGE_ID = 'apogee-bg-stage';
const RIPPLE_GLYPHS = ' .:-=+*#%@';

interface ProceduralPaletteColors {
  readonly base: string;
  readonly shell: string;
  readonly accent: string;
  readonly gradStart: string;
  readonly gradEnd: string;
  readonly inkMuted: string;
  readonly isLight: boolean;
}

function readStageColors(): ProceduralPaletteColors {
  const root = document.documentElement;
  let cs: CSSStyleDeclaration | null = null;
  try {
    cs = getComputedStyle(root);
  } catch {
    cs = null;
  }
  const getVar = (name: string, fallback: string): string => {
    const val = cs?.getPropertyValue(name).trim();
    return val || fallback;
  };
  const isLight = root.getAttribute('data-apogee-scheme') === 'light';
  return {
    base: getVar('--apogee-zone-a', isLight ? '#faf9f5' : '#090a0d'),
    shell: getVar('--apogee-zone-b', isLight ? '#eeece6' : '#12141a'),
    accent: getVar('--apogee-accent', isLight ? '#2d5bff' : '#5b8cff'),
    gradStart: getVar('--apogee-gradient-start', isLight ? '#2d5bff' : '#5b8cff'),
    gradEnd: getVar('--apogee-gradient-end', isLight ? '#5479ff' : '#7ca4ff'),
    inkMuted: getVar('--apogee-ink-muted', isLight ? '#5d6470' : '#8c95a6'),
    isLight,
  };
}

function isProceduralSource(
  source: WallpaperSource
): source is
  | { readonly kind: 'onboarding-ambient-glow' }
  | { readonly kind: 'character-sea-ripple' } {
  return (
    source.kind === 'onboarding-ambient-glow' || source.kind === 'character-sea-ripple'
  );
}

/**
 * Clean-room atmospheric light & anti-banded tonal wave renderer inspired by
 * Antigravity's native onboarding screen (zero GPL code/assets, M2-refinable).
 */
function renderOnboardingAmbientGlow(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  phaseSec: number,
  colors: ProceduralPaletteColors
): void {
  // Base vertical atmospheric gradient
  const bg = ctx2d.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, colors.base);
  bg.addColorStop(0.55, colors.shell);
  bg.addColorStop(1, colors.base);
  ctx2d.globalAlpha = 1;
  ctx2d.globalCompositeOperation = 'source-over';
  ctx2d.fillStyle = bg;
  ctx2d.fillRect(0, 0, w, h);

  // Three slow-drifting low-chroma atmospheric lobes
  const cx1 = w * (0.28 + 0.14 * Math.sin(phaseSec * 0.21));
  const cy1 = h * (0.34 + 0.12 * Math.cos(phaseSec * 0.17));
  const r1 = Math.max(w, h) * 0.62;
  const g1 = ctx2d.createRadialGradient(cx1, cy1, 0, cx1, cy1, r1);
  g1.addColorStop(0, colors.gradStart);
  g1.addColorStop(1, 'transparent');

  ctx2d.save();
  ctx2d.globalAlpha = colors.isLight ? 0.16 : 0.24;
  ctx2d.fillStyle = g1;
  ctx2d.fillRect(0, 0, w, h);

  const cx2 = w * (0.74 + 0.12 * Math.cos(phaseSec * 0.19 + 1.4));
  const cy2 = h * (0.64 + 0.11 * Math.sin(phaseSec * 0.15 + 0.9));
  const r2 = Math.max(w, h) * 0.56;
  const g2 = ctx2d.createRadialGradient(cx2, cy2, 0, cx2, cy2, r2);
  g2.addColorStop(0, colors.gradEnd);
  g2.addColorStop(1, 'transparent');

  ctx2d.globalAlpha = colors.isLight ? 0.12 : 0.19;
  ctx2d.fillStyle = g2;
  ctx2d.fillRect(0, 0, w, h);

  // Subtle horizon tonal ribbon
  const ribbonY = h * (0.78 + 0.04 * Math.sin(phaseSec * 0.26));
  const g3 = ctx2d.createRadialGradient(w * 0.5, ribbonY, 0, w * 0.5, ribbonY, w * 0.65);
  g3.addColorStop(0, colors.accent);
  g3.addColorStop(1, 'transparent');
  ctx2d.globalAlpha = colors.isLight ? 0.08 : 0.12;
  ctx2d.fillStyle = g3;
  ctx2d.fillRect(0, 0, w, h);
  ctx2d.restore();
}

/**
 * Clean-room typographic/ASCII wave-ripple field inspired by MIT `dsh-claude-style`.
 * Renders muted low-contrast glyphs aligned to the active palette accent.
 */
function renderCharacterSeaRipple(
  ctx2d: CanvasRenderingContext2D,
  w: number,
  h: number,
  phaseSec: number,
  colors: ProceduralPaletteColors,
  monoFamily: string
): void {
  ctx2d.globalAlpha = 1;
  ctx2d.fillStyle = colors.base;
  ctx2d.fillRect(0, 0, w, h);

  const cellW = 16;
  const cellH = 20;
  const cols = Math.ceil(w / cellW);
  const rows = Math.ceil(h / cellH);
  const safeMono = monoFamily.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono';

  ctx2d.font = `12px '${safeMono.replace(/'/g, "\\'")}', ui-monospace, monospace`;
  ctx2d.textAlign = 'center';
  ctx2d.textBaseline = 'middle';

  const cx = cols * 0.52;
  const cy = rows * 0.5;
  const maxGlyphIdx = RIPPLE_GLYPHS.length - 1;

  for (let row = 0; row < rows; row += 1) {
    const dy = (row - cy) * 0.26;
    const py = row * cellH + cellH * 0.5;
    for (let col = 0; col < cols; col += 1) {
      const dx = (col - cx) * 0.18;
      const dist = Math.hypot(dx, dy);
      const waveA = Math.sin(dist * 1.45 - phaseSec * 1.35);
      const waveB = Math.cos(col * 0.16 - row * 0.11 + phaseSec * 0.72);
      const intensity = (waveA * 0.6 + waveB * 0.4 + 1) * 0.5;
      if (intensity < 0.24) continue;

      const idx = Math.min(maxGlyphIdx, Math.max(1, Math.floor(intensity * maxGlyphIdx)));
      const glyph = RIPPLE_GLYPHS[idx];
      if (!glyph || glyph === ' ') continue;

      const isCrest = intensity > 0.78;
      ctx2d.fillStyle = isCrest ? colors.accent : colors.inkMuted;
      ctx2d.globalAlpha = isCrest
        ? colors.isLight
          ? 0.28
          : 0.34
        : (intensity - 0.2) * (colors.isLight ? 0.18 : 0.22);
      ctx2d.fillText(glyph, col * cellW + cellW * 0.5, py);
    }
  }
  ctx2d.globalAlpha = 1;
}

/**
 * Tier-2 Ambient Full-Bleed Stage Presenter (Plane 0 — `#apogee-bg-stage`).
 *
 * Supports:
 * - Static images (`<img>`), local videos (`<video>`), Wallpaper Engine baked/live video streams.
 * - Clean-room procedural `<canvas>` stages (`onboarding-ambient-glow`, `character-sea-ripple`).
 * - Strict `PerfGovernor` `0 FPS` hard pause during `streaming`, `scrolling`, `blurred`, or `hidden`.
 * - Zero CPU pixel readbacks and zero `:root` CSS thrashing.
 */
const wallpaperPlugin: ApogeePlugin = {
  id: 'wallpaper',
  tier: 'ambient',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const stage = document.createElement('div');
    stage.id = STAGE_ID;
    stage.setAttribute('data-apogee-owned', '1');
    document.body.prepend(stage);

    let mediaEl: HTMLVideoElement | HTMLImageElement | null = null;
    let proceduralCanvas: HTMLCanvasElement | null = null;
    let proceduralCtx: CanvasRenderingContext2D | null = null;
    let activeMode: 'none' | 'media' | 'onboarding-ambient-glow' | 'character-sea-ripple' = 'none';
    let activeUrl = '';
    let activeBackend = '';

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestStatus: WallpaperStatus = ctx.getWallpaperStatus();
    let cachedColors: ProceduralPaletteColors = readStageColors();

    let rafId = 0;
    let phaseSec = 0;
    let lastFrameMs = 0;

    const shouldPauseNow = (): boolean => {
      if (!latestCfg.wallpaper.enabled) return true;
      if (
        (latestActivity === 'blurred' || latestActivity === 'hidden') &&
        latestCfg.wallpaper.pauseOnBlur
      ) {
        return true;
      }
      if (
        (latestActivity === 'streaming' || latestActivity === 'scrolling') &&
        latestCfg.wallpaper.pauseOnStreaming
      ) {
        return true;
      }
      return false;
    };

    const stopProceduralLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastFrameMs = 0;
    };

    const sizeProceduralCanvas = (kind: 'onboarding-ambient-glow' | 'character-sea-ripple') => {
      if (!proceduralCanvas) return;
      const vw = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, 320);
      const vh = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 180);

      if (kind === 'onboarding-ambient-glow') {
        // Low-res canvas scaled smoothly via CSS for zero-jank atmospheric blur gradients.
        const scale = Math.min(0.5, 640 / vw);
        proceduralCanvas.width = Math.max(160, Math.round(vw * scale));
        proceduralCanvas.height = Math.max(90, Math.round(vh * scale));
      } else {
        // Crisp glyph grid capped at 1x CSS px to avoid high-DPI fillText overdraw.
        proceduralCanvas.width = Math.min(vw, 1920);
        proceduralCanvas.height = Math.min(vh, 1080);
      }
    };

    const paintProceduralFrame = (kind: 'onboarding-ambient-glow' | 'character-sea-ripple') => {
      if (!proceduralCanvas || !proceduralCtx) return;
      const w = proceduralCanvas.width;
      const h = proceduralCanvas.height;
      if (w <= 0 || h <= 0) return;

      if (kind === 'onboarding-ambient-glow') {
        renderOnboardingAmbientGlow(proceduralCtx, w, h, phaseSec, cachedColors);
      } else {
        renderCharacterSeaRipple(
          proceduralCtx,
          w,
          h,
          phaseSec,
          cachedColors,
          latestCfg.typography.monoFamily
        );
      }
    };

    const syncProceduralLoop = () => {
      stopProceduralLoop();
      if (signal.aborted || !proceduralCanvas || !proceduralCtx) return;
      if (
        activeMode !== 'onboarding-ambient-glow' &&
        activeMode !== 'character-sea-ripple'
      ) {
        return;
      }

      const kind = activeMode;
      // Always ensure a static frame is painted even when paused or motion is off.
      paintProceduralFrame(kind);

      if (shouldPauseNow() || latestCfg.theme.motion === 'off') {
        return;
      }

      const maxProceduralFps =
        kind === 'onboarding-ambient-glow'
          ? Math.min(latestCfg.wallpaper.maxFps || 30, 30)
          : Math.min(latestCfg.wallpaper.maxFps || 24, 24);
      const effectiveFps =
        latestActivity === 'idle' ? Math.min(maxProceduralFps, 12) : Math.max(1, maxProceduralFps);
      const frameIntervalMs = 1000 / effectiveFps;

      const tick = (now: number) => {
        rafId = 0;
        if (signal.aborted || shouldPauseNow() || latestCfg.theme.motion === 'off') {
          lastFrameMs = 0;
          return;
        }
        if (activeMode !== kind) return;

        if (lastFrameMs === 0) {
          lastFrameMs = now;
        }
        const elapsed = now - lastFrameMs;
        if (elapsed >= frameIntervalMs) {
          // Clamp dt so waking from pause never leaps forward erratically.
          phaseSec += Math.min(elapsed, 250) / 1000;
          lastFrameMs = now;
          paintProceduralFrame(kind);
        }
        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    };

    const teardownVideo = () => {
      if (mediaEl instanceof HTMLVideoElement) {
        mediaEl.pause();
        mediaEl.removeAttribute('src');
        mediaEl.load();
      }
      mediaEl = null;
    };

    const syncVideoPlayback = () => {
      if (!(mediaEl instanceof HTMLVideoElement)) return;
      if (shouldPauseNow()) {
        if (!mediaEl.paused) mediaEl.pause();
      } else if (mediaEl.paused) {
        void mediaEl.play().catch(() => {});
      }
    };

    const reconcileStage = () => {
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;

        stage.style.opacity = String(latestCfg.wallpaper.opacity);
        cachedColors = readStageColors();
        const source = latestCfg.wallpaper.source;

        if (!latestCfg.wallpaper.enabled || source.kind === 'none') {
          stopProceduralLoop();
          teardownVideo();
          proceduralCanvas = null;
          proceduralCtx = null;
          activeMode = 'none';
          activeUrl = '';
          activeBackend = '';
          stage.replaceChildren();
          return;
        }

        if (isProceduralSource(source)) {
          const kind = source.kind;
          if (activeMode !== kind || !proceduralCanvas) {
            stopProceduralLoop();
            teardownVideo();
            activeUrl = '';
            activeBackend = '';
            stage.replaceChildren();

            const canvas = document.createElement('canvas');
            canvas.setAttribute('data-apogee-stage-kind', kind);
            canvas.style.cssText = 'width:100%;height:100%;display:block;';
            proceduralCanvas = canvas;
            try {
              proceduralCtx = canvas.getContext('2d', { alpha: false });
            } catch {
              proceduralCtx = null;
            }
            activeMode = kind;
            stage.appendChild(canvas);
            sizeProceduralCanvas(kind);
          }
          syncProceduralLoop();
          return;
        }

        // Media-backed Stage sources: static-image, video-loop, wallpaper-engine-baked, wallpaper-engine-live
        const url = latestStatus.mediaUrl ? ctx.rpc.buildMediaUrl(latestStatus.mediaUrl) : '';
        const isImage =
          source.kind === 'static-image' || latestStatus.backend === 'static-image';
        const backendTag = isImage ? 'image' : 'video';

        if (activeMode === 'media' && url === activeUrl && backendTag === activeBackend) {
          syncVideoPlayback();
          return;
        }

        stopProceduralLoop();
        teardownVideo();
        proceduralCanvas = null;
        proceduralCtx = null;
        activeMode = 'media';
        activeUrl = url;
        activeBackend = backendTag;
        stage.replaceChildren();

        if (!url) return;

        if (isImage) {
          const img = document.createElement('img');
          img.src = url;
          img.decoding = 'async';
          img.alt = '';
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          mediaEl = img;
          stage.appendChild(img);
        } else {
          const video = document.createElement('video');
          video.src = url;
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.preload = 'metadata';
          video.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          mediaEl = video;
          stage.appendChild(video);
          syncVideoPlayback();
        }
      });
    };

    const onResize = () => {
      if (
        signal.aborted ||
        (activeMode !== 'onboarding-ambient-glow' && activeMode !== 'character-sea-ripple')
      ) {
        return;
      }
      const kind = activeMode;
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || activeMode !== kind) return;
        sizeProceduralCanvas(kind);
        paintProceduralFrame(kind);
      });
    };
    window.addEventListener('resize', onResize, { passive: true, signal });

    // Re-read palette CSS vars when theme-optics switches palette or scheme.
    ctx.domHub.observeMutations(
      document.documentElement,
      { attributes: true, attributeFilter: ['data-apogee-palette', 'data-apogee-scheme'] },
      () => {
        if (activeMode === 'onboarding-ambient-glow' || activeMode === 'character-sea-ripple') {
          cachedColors = readStageColors();
          paintProceduralFrame(activeMode);
        }
      },
      signal
    );

    this.onConfig = (cfg) => {
      if (signal.aborted) return;
      latestCfg = cfg;
      reconcileStage();
    };

    this.onActivity = (state) => {
      if (signal.aborted) return;
      latestActivity = state;
      if (activeMode === 'media') {
        syncVideoPlayback();
      } else if (
        activeMode === 'onboarding-ambient-glow' ||
        activeMode === 'character-sea-ripple'
      ) {
        syncProceduralLoop();
      }
    };

    this.onWallpaperStatus = (status) => {
      if (signal.aborted) return;
      latestStatus = status;
      reconcileStage();
    };

    this.onAdaptivePalette = () => {
      if (signal.aborted) return;
      if (activeMode === 'onboarding-ambient-glow' || activeMode === 'character-sea-ripple') {
        ctx.domHub.scheduleWrite(() => {
          if (
            signal.aborted ||
            (activeMode !== 'onboarding-ambient-glow' && activeMode !== 'character-sea-ripple')
          ) {
            return;
          }
          cachedColors = readStageColors();
          paintProceduralFrame(activeMode);
        });
      }
    };

    reconcileStage();

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onActivity = undefined;
        this.onWallpaperStatus = undefined;
        this.onAdaptivePalette = undefined;
        stopProceduralLoop();
        teardownVideo();
        proceduralCanvas = null;
        proceduralCtx = null;
        stage.remove();
      },
      { once: true }
    );
  },
};

export default wallpaperPlugin;
