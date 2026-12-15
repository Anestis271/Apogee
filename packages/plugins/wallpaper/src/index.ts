import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ActivityState, ApogeeConfig, WallpaperStatus } from '@apogee/protocol';

const STAGE_ID = 'apogee-bg-stage';

/**
 * Tier-2 Ambient Full-Bleed Background Presenter.
 *
 * Zero in-renderer WebGL2 shaders, zero CPU pixel readbacks (`mica-sampler`),
 * zero `:root` CSS thrashing. Hardware-decoded `<video>` / `<img>` lives strictly in
 * Plane 0 (`#apogee-bg-stage`) and immediately pauses to 0 FPS when `PerfGovernor`
 * enters `streaming`, `scrolling`, `blurred`, or `hidden`.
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
    let activeUrl = '';
    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;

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

    const syncPlayback = () => {
      if (!(mediaEl instanceof HTMLVideoElement)) return;
      if (shouldPauseNow()) {
        if (!mediaEl.paused) mediaEl.pause();
      } else if (mediaEl.paused) {
        void mediaEl.play().catch(() => {});
      }
    };

    const applyStatus = (status: WallpaperStatus) => {
      const url = status.mediaUrl ? ctx.rpc.buildMediaUrl(status.mediaUrl) : '';
      if (url === activeUrl) {
        syncPlayback();
        return;
      }
      activeUrl = url;
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;
        stage.replaceChildren();
        mediaEl = null;
        if (!url) return;

        const isImage = status.backend === 'static-image';
        if (isImage) {
          const img = document.createElement('img');
          img.src = url;
          img.decoding = 'async';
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
          syncPlayback();
        }
      });
    };

    this.onConfig = (cfg) => {
      latestCfg = cfg;
      ctx.domHub.scheduleWrite(() => {
        stage.style.opacity = String(cfg.wallpaper.opacity);
      });
      syncPlayback();
    };

    this.onActivity = (state) => {
      latestActivity = state;
      syncPlayback();
    };

    this.onWallpaperStatus = applyStatus;

    stage.style.opacity = String(latestCfg.wallpaper.opacity);
    applyStatus(ctx.getWallpaperStatus());

    signal.addEventListener(
      'abort',
      () => {
        if (mediaEl instanceof HTMLVideoElement) {
          mediaEl.pause();
          mediaEl.removeAttribute('src');
          mediaEl.load();
        }
        stage.remove();
      },
      { once: true }
    );
  },
};

export default wallpaperPlugin;
