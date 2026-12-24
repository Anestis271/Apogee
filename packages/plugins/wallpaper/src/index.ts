import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ActivityState, ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import {
  computeEffectiveGlassStageOpacity,
  computeEffectiveStageOpacity,
  isMediaBackedStage,
  isStageActive,
  resolveColorTheme,
} from '@apogee/soft-glass';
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
 * - Unified `AuroraRipple` WebGL2 procedural stage (anti-banded volumetric silk & caustic
 *   bottom + Region A perimeter aurora + single-eval conformal perspective halftone dot lattice
 *   + 2D damped-wave alphanumeric matrix).
 * - Static images (`<img>`), local videos (`<video>`), Wallpaper Engine baked/live streams.
 * - Strict `PerfGovernor` `0 FPS` hard pause during `streaming`, `scrolling`, `blurred`, or `hidden`.
 * - Zero CPU pixel readbacks and zero `:root` CSS thrashing.
 */
const wallpaperPlugin: ApogeePlugin = {
  id: 'wallpaper',
  tier: 'ambient',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    if (signal.aborted) return;
    const stage = document.createElement('div');
    stage.id = STAGE_ID;
    stage.setAttribute('data-apogee-owned', '1');
    document.body.prepend(stage);

    let mediaEl: HTMLVideoElement | HTMLImageElement | null = null;
    let videoFrameCbHandle: number | null = null;
    let videoRafHandle: number | null = null;
    let videoFrameTarget: HTMLVideoElement | null = null;
    let auroraEngine: AuroraRippleEngine | null = null;
    let activeMode: 'none' | 'media' | 'aurora-ripple' = 'none';
    let activeUrl = '';
    let activeBackend = '';

    const emitStageFrame = () => {
      if (signal.aborted || !stage.isConnected) return;
      try {
        const EventCtor = window.Event ?? (typeof Event !== 'undefined' ? Event : null);
        if (EventCtor) {
          stage.dispatchEvent(new EventCtor('apogee:stage-frame', { bubbles: true }));
        }
      } catch {
        // Ignore synthetic event errors in headless test DOMs.
      }
    };

    const stopVideoFramePump = () => {
      if (
        videoFrameCbHandle !== null &&
        videoFrameTarget &&
        typeof (videoFrameTarget as HTMLVideoElement & {
          cancelVideoFrameCallback?: (id: number) => void;
        }).cancelVideoFrameCallback === 'function'
      ) {
        try {
          (videoFrameTarget as HTMLVideoElement & {
            cancelVideoFrameCallback: (id: number) => void;
          }).cancelVideoFrameCallback(videoFrameCbHandle);
        } catch {
          // Ignore already cancelled callbacks.
        }
      }
      videoFrameCbHandle = null;
      if (videoRafHandle !== null) {
        cancelAnimationFrame(videoRafHandle);
        videoRafHandle = null;
      }
      videoFrameTarget = null;
    };

    const startVideoFramePump = (video: HTMLVideoElement) => {
      stopVideoFramePump();
      if (signal.aborted || video.paused || video.ended) return;
      videoFrameTarget = video;
      const rvfc = (video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      }).requestVideoFrameCallback;
      if (typeof rvfc === 'function') {
        const onVideoFrame = () => {
          videoFrameCbHandle = null;
          if (signal.aborted || mediaEl !== video || video.paused || video.ended) return;
          emitStageFrame();
          videoFrameCbHandle = rvfc.call(video, onVideoFrame);
        };
        videoFrameCbHandle = rvfc.call(video, onVideoFrame);
      } else {
        let lastTime = -1;
        const onRaf = () => {
          videoRafHandle = null;
          if (signal.aborted || mediaEl !== video || video.paused || video.ended) return;
          if (video.readyState >= 2 && video.currentTime !== lastTime) {
            lastTime = video.currentTime;
            emitStageFrame();
          }
          videoRafHandle = requestAnimationFrame(onRaf);
        };
        videoRafHandle = requestAnimationFrame(onRaf);
      }
    };

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestStatus: WallpaperStatus = ctx.getWallpaperStatus();
    const lifecycle = ctx.lifecycle;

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
      return lifecycle.reducedMotion ? ('reduced' as const) : ('precision' as const);
    };

    const buildAuroraRuntimeCfg = () => {
      const mode = latestCfg.theme.colorScheme?.mode;
      const stagePalette =
        mode === 'follow-host'
          ? resolveColorTheme(
              latestCfg,
              ctx.host.detectHostColorScheme(),
              ctx.getAdaptivePalette(),
              ctx.host.readHostThemeTokens()
            ).stage
          : undefined;
      return sanitizeAuroraConfig(
        latestCfg.wallpaper.auroraRipple,
        latestCfg.theme.colorScheme?.preset,
        latestCfg.wallpaper.maxFps,
        resolveEffectiveTier(),
        latestCfg.typography.monoFamily,
        stagePalette
      );
    };

    const teardownAurora = () => {
      if (auroraEngine) {
        auroraEngine.dispose();
        auroraEngine = null;
      }
    };

    const teardownVideo = () => {
      stopVideoFramePump();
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
        stopVideoFramePump();
        if (!mediaEl.paused) mediaEl.pause();
      } else {
        if (mediaEl.paused) {
          void mediaEl.play().catch(() => {});
        }
        startVideoFramePump(mediaEl);
      }
    };

    const reconcileStage = () => {
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;

        const source = latestCfg.wallpaper.source;
        const isMediaStage = isMediaBackedStage(source);
        const effectiveOpacity = computeEffectiveStageOpacity(latestCfg.wallpaper);
        const effectiveGlassOpacity = computeEffectiveGlassStageOpacity(latestCfg.wallpaper);
        const opacityStr = String(effectiveOpacity);
        const glassOpacityStr = String(effectiveGlassOpacity);
        const prevOpacityAttr = stage.getAttribute('data-apogee-stage-opacity');
        const prevGlassOpacityAttr = stage.getAttribute('data-apogee-stage-glass-opacity');
        const opacityChanged = prevOpacityAttr !== opacityStr;
        const glassOpacityChanged = prevGlassOpacityAttr !== glassOpacityStr;
        const pixelated = isMediaStage && Boolean(latestCfg.wallpaper.pixelated);
        const prevPixelated = stage.getAttribute('data-apogee-stage-pixelated') === '1';
        const pixelatedChanged = pixelated !== prevPixelated;

        stage.style.opacity = '1';
        stage.style.backgroundColor = isMediaStage ? 'var(--apogee-zone-b)' : '';
        stage.setAttribute('data-apogee-stage-opacity', opacityStr);
        stage.setAttribute('data-apogee-stage-glass-opacity', glassOpacityStr);
        if (pixelated) {
          stage.setAttribute('data-apogee-stage-pixelated', '1');
        } else {
          stage.removeAttribute('data-apogee-stage-pixelated');
        }

        if (source.kind === 'none') {
          teardownAurora();
          teardownVideo();
          activeMode = 'none';
          activeUrl = '';
          activeBackend = '';
          stage.setAttribute('data-apogee-stage-kind', 'none');
          stage.replaceChildren();
          emitStageFrame();
          return;
        }

        if (source.kind === 'aurora-ripple') {
          stage.setAttribute('data-apogee-stage-kind', 'aurora-ripple');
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
            emitStageFrame();
          } else {
            auroraEngine.updateConfig(runtimeCfg);
            auroraEngine.setSuspended(shouldPauseNow());
            if (opacityChanged || glassOpacityChanged) {
              emitStageFrame();
            }
          }
          return;
        }

        // Media-backed Stage sources: static-image, video-loop, wallpaper-engine-baked, wallpaper-engine-live
        const url = latestStatus.mediaUrl ? ctx.rpc.buildMediaUrl(latestStatus.mediaUrl) : '';
        const isImage =
          source.kind === 'static-image' || latestStatus.backend === 'static-image';
        const backendTag = isImage ? 'image' : 'video';
        stage.setAttribute('data-apogee-stage-kind', isImage ? 'static-image' : 'video-loop');

        const applyMediaPresentation = (el: HTMLImageElement | HTMLVideoElement) => {
          el.style.opacity = opacityStr;
          el.style.imageRendering = pixelated ? 'pixelated' : '';
        };

        if (activeMode === 'media' && url === activeUrl && backendTag === activeBackend) {
          if (mediaEl) {
            applyMediaPresentation(mediaEl);
          }
          syncVideoPlayback();
          if (opacityChanged || glassOpacityChanged || pixelatedChanged) {
            emitStageFrame();
          }
          return;
        }

        teardownAurora();
        teardownVideo();
        activeMode = 'media';
        activeUrl = url;
        activeBackend = backendTag;
        stage.replaceChildren();

        if (!url) {
          emitStageFrame();
          return;
        }

        if (isImage) {
          const img = document.createElement('img');
          img.crossOrigin = 'anonymous';
          img.decoding = 'async';
          img.alt = '';
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          applyMediaPresentation(img);
          img.addEventListener('load', () => {
            if (!signal.aborted && mediaEl === img) emitStageFrame();
          });
          img.src = url;
          mediaEl = img;
          stage.appendChild(img);
          if (img.complete && img.naturalWidth > 0) {
            emitStageFrame();
          }
        } else {
          const video = document.createElement('video');
          video.crossOrigin = 'anonymous';
          video.muted = true;
          video.loop = true;
          video.playsInline = true;
          video.preload = 'metadata';
          video.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          applyMediaPresentation(video);
          video.addEventListener('loadeddata', () => {
            if (!signal.aborted && mediaEl === video) emitStageFrame();
          });
          video.addEventListener('seeked', () => {
            if (!signal.aborted && mediaEl === video) emitStageFrame();
          });
          video.addEventListener('play', () => {
            if (!signal.aborted && mediaEl === video) startVideoFramePump(video);
          });
          video.addEventListener('pause', () => {
            if (videoFrameTarget === video) stopVideoFramePump();
          });
          video.src = url;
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

    // Passive primary click listener triggers 2D character ripples + aurora refraction impulses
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

    // Re-read unified theme colors via the kernel's HostLifecycleStream so `--apogee-*` inline
    // writes from `theme-optics` never trigger redundant `auroraEngine.updateConfig()` refreshes.
    lifecycle.onThemeChange((ev) => {
      if (signal.aborted || activeMode !== 'aurora-ripple' || !auroraEngine) return;
      const followHost = latestCfg.theme.colorScheme?.mode === 'follow-host';
      if (
        !ev.apogeeRootAttrChanged &&
        !ev.schemeChanged &&
        !(followHost && ev.hostThemeChanged)
      ) {
        return;
      }
      auroraEngine.updateConfig(buildAuroraRuntimeCfg());
      auroraEngine.refreshTheme();
    }, signal);

    lifecycle.onReducedMotionChange(() => {
      if (signal.aborted) return;
      if (activeMode === 'aurora-ripple' && auroraEngine) {
        auroraEngine.updateConfig(buildAuroraRuntimeCfg());
      }
    }, signal);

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

    reconcileStage();

    signal.addEventListener(
      'abort',
      () => {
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
