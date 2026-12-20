import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import { observeReducedMotion, resolveEffectiveMotionTier } from '@apogee/motion';
import type { ActivityState, ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import { isStageActive } from '@apogee/soft-glass';
import {
  createAuroraRippleEngine,
  type AuroraRippleEngine,
} from './aurora-ripple/engine';
import { sanitizeAuroraConfig } from './aurora-ripple/types';

export { createAuroraRippleEngine, type AuroraRippleEngine } from './aurora-ripple/engine';
export { createWaveField, WAVE_PDE, type WaveField } from './aurora-ripple/wave-field';
export {
  MATRIX_CONSTANTS,
  MATRIX_GLYPHS,
  fractalNoise2d,
  hash2i,
  sampleCellGlint,
  sampleCloudMask,
  sampleGlyphIndex,
  samplePatchMask,
  valueNoise2d,
} from './aurora-ripple/noise';
export { resolveAuroraColors } from './aurora-ripple/palettes';
export { sanitizeAuroraConfig, type ResolvedAuroraConfig } from './aurora-ripple/types';

const STAGE_ID = 'apogee-bg-stage';
const CONSOLE_HOST_ID = 'apogee-console-host';

function isEventInsideApogeeConsole(ev: Event): boolean {
  if (typeof ev.composedPath === 'function') {
    for (const node of ev.composedPath()) {
      if (node instanceof Element && node.id === CONSOLE_HOST_ID) {
        return true;
      }
    }
  }
  const target = ev.target;
  if (target instanceof Element && target.closest(`#${CONSOLE_HOST_ID}`) !== null) {
    return true;
  }
  return false;
}

/**
 * Tier-2 Ambient Full-Bleed Stage Presenter (Plane 0 — `#apogee-bg-stage`).
 *
 * Supports:
 * - Unified `AuroraRipple` WebGL2 procedural stage (anti-banded volumetric bottom-horizon
 *   aurora + 3D perspective dotted particle ocean + 2D damped-wave alphanumeric matrix).
 * - Static images (`<img>`), local videos (`<video>`), Wallpaper Engine baked/live streams.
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
    let auroraEngine: AuroraRippleEngine | null = null;
    let activeMode: 'none' | 'media' | 'aurora-ripple' = 'none';
    let activeUrl = '';
    let activeBackend = '';

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestStatus: WallpaperStatus = ctx.getWallpaperStatus();
    let osReducedMotionOverride: boolean | null = null;

    const shouldPauseNow = (): boolean => {
      if (!isStageActive(latestCfg.wallpaper.source)) return true;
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

    const resolveViewportSize = (): readonly [number, number, number] => {
      const w = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, 320);
      const h = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 180);
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
      return [w, h, dpr];
    };

    const resolveEffectiveTier = () => {
      if (latestCfg.theme.motion === 'off') return 'off' as const;
      if (latestCfg.theme.motion === 'reduced') return 'reduced' as const;
      if (osReducedMotionOverride !== null) {
        return osReducedMotionOverride ? ('reduced' as const) : ('precision' as const);
      }
      return resolveEffectiveMotionTier(latestCfg.theme.motion, window);
    };

    const buildAuroraRuntimeCfg = () =>
      sanitizeAuroraConfig(
        latestCfg.wallpaper.auroraRipple,
        latestCfg.theme.colorScheme?.preset,
        latestCfg.wallpaper.maxFps,
        resolveEffectiveTier(),
        latestCfg.typography.monoFamily
      );

    const teardownAurora = () => {
      if (auroraEngine) {
        auroraEngine.dispose();
        auroraEngine = null;
      }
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
        const source = latestCfg.wallpaper.source;

        if (source.kind === 'none') {
          teardownAurora();
          teardownVideo();
          activeMode = 'none';
          activeUrl = '';
          activeBackend = '';
          stage.replaceChildren();
          return;
        }

        if (source.kind === 'aurora-ripple') {
          const runtimeCfg = buildAuroraRuntimeCfg();
          if (activeMode !== 'aurora-ripple' || !auroraEngine) {
            teardownVideo();
            teardownAurora();
            activeUrl = '';
            activeBackend = '';
            stage.replaceChildren();

            auroraEngine = createAuroraRippleEngine(document, runtimeCfg);
            stage.appendChild(auroraEngine.canvas);
            const [w, h, dpr] = resolveViewportSize();
            auroraEngine.setSuspended(shouldPauseNow());
            auroraEngine.resize(w, h, dpr);
            if (ctx.pointer?.state.inside) {
              auroraEngine.setPointer(ctx.pointer.state.x, ctx.pointer.state.y);
            }
            activeMode = 'aurora-ripple';
          } else {
            auroraEngine.updateConfig(runtimeCfg);
            auroraEngine.setSuspended(shouldPauseNow());
          }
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

        teardownAurora();
        teardownVideo();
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
      if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) {
        return;
      }
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
        const [w, h, dpr] = resolveViewportSize();
        auroraEngine.resize(w, h, dpr);
      });
    };
    window.addEventListener('resize', onResize, { passive: true, signal });

    // Passive primary click listener triggers 2D character ripples + 3D dot-wave rings
    // everywhere in the workbench except inside Apogee's Console drawer.
    const onPointerDown = (ev: PointerEvent) => {
      if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
      if (ev.button !== 0) return;
      if (isEventInsideApogeeConsole(ev)) return;
      auroraEngine.triggerClick(ev.clientX, ev.clientY);
    };
    window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true, signal });

    if (ctx.pointer) {
      ctx.pointer.subscribe((snap) => {
        if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
        if (snap.inside) {
          auroraEngine.setPointer(snap.x, snap.y);
        } else {
          auroraEngine.clearPointer();
        }
      }, signal);
    } else {
      const onPointerMove = (ev: PointerEvent) => {
        if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
        auroraEngine.setPointer(ev.clientX, ev.clientY);
      };
      window.addEventListener('pointermove', onPointerMove, {
        passive: true,
        capture: true,
        signal,
      });

      const onPointerLeave = () => {
        if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
        auroraEngine.clearPointer();
      };
      document.addEventListener('mouseleave', onPointerLeave, { passive: true, signal });
    }

    // Re-read unified theme colors when theme-optics switches color theme or host dark/light scheme.
    ctx.domHub.observeMutations(
      document.documentElement,
      { attributes: true, attributeFilter: ['data-apogee-color-theme', 'data-apogee-scheme'] },
      () => {
        if (activeMode === 'aurora-ripple' && auroraEngine) {
          auroraEngine.refreshTheme();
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
      } else if (activeMode === 'aurora-ripple' && auroraEngine) {
        auroraEngine.setSuspended(shouldPauseNow());
      }
    };

    this.onWallpaperStatus = (status) => {
      if (signal.aborted) return;
      latestStatus = status;
      reconcileStage();
    };

    this.onAdaptivePalette = () => {
      if (signal.aborted) return;
      if (activeMode === 'aurora-ripple' && auroraEngine) {
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
          auroraEngine.refreshTheme();
        });
      }
    };

    const stopReducedMotionObserver = observeReducedMotion((reduced) => {
      if (signal.aborted) return;
      osReducedMotionOverride = reduced;
      if (activeMode === 'aurora-ripple' && auroraEngine) {
        auroraEngine.updateConfig(buildAuroraRuntimeCfg());
      }
    });

    reconcileStage();

    signal.addEventListener(
      'abort',
      () => {
        stopReducedMotionObserver();
        this.onConfig = undefined;
        this.onActivity = undefined;
        this.onWallpaperStatus = undefined;
        this.onAdaptivePalette = undefined;
        teardownAurora();
        teardownVideo();
        stage.remove();
      },
      { once: true }
    );
  },
};

export default wallpaperPlugin;
