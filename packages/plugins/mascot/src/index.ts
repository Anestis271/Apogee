import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ActivityState } from '@apogee/protocol';

/**
 * Tier-2 Ambient Pixel Companion Rig.
 *
 * Architectural isolation:
 * - Anchors above the composer strictly via `ctx.domHub.observeResize` (zero layout thrashing).
 * - Renders onto a single isolated `<canvas>` (`contain: strict`).
 * - Immediately suspends its render loop to 0 FPS on `streaming`, `scrolling`, `blurred`, or `hidden`.
 */
const mascotPlugin: ApogeePlugin = {
  id: 'mascot',
  tier: 'ambient',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    if (signal.aborted) return;

    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 48;
    canvas.setAttribute('data-apogee-owned', '1');
    canvas.style.cssText =
      'position:fixed;pointer-events:none;z-index:40;width:96px;height:48px;contain:strict;image-rendering:pixelated;';
    document.body.appendChild(canvas);

    const g2d = canvas.getContext('2d');
    let latestCfg = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    const computePaused = (state: ActivityState): boolean =>
      state === 'hidden' ||
      state === 'blurred' ||
      ((state === 'streaming' || state === 'scrolling') && latestCfg.mascot.pauseOnStreaming);
    let paused = computePaused(latestActivity);
    let rafId = 0;
    let tick = 0;

    const composer = ctx.host.getSlot('composer');
    if (composer) {
      ctx.domHub.observeResize(
        composer,
        (rect) => {
          ctx.domHub.scheduleWrite(() => {
            if (signal.aborted) return;
            canvas.style.left = `${Math.round(rect.left + 12)}px`;
            canvas.style.top = `${Math.max(8, Math.round(rect.top - 48))}px`;
          });
        },
        signal
      );
    }

    const drawFrame = () => {
      if (signal.aborted || paused || !g2d) {
        rafId = 0;
        return;
      }
      tick += 1;
      // Placeholder minimal pixel silhouette proving 0-DOM-churn canvas rig; sprite atlases plug in cleanly here.
      if (tick % 12 === 1) {
        g2d.clearRect(0, 0, canvas.width, canvas.height);
        const bob = Math.round(Math.sin(tick * 0.08) * 2);
        g2d.fillStyle = '#3b82f6';
        g2d.fillRect(28, 22 + bob, 32, 16);
        g2d.fillStyle = '#f8fafc';
        g2d.fillRect(32, 32 + bob, 24, 6);
        g2d.fillStyle = '#0f172a';
        g2d.fillRect(36, 26 + bob, 3, 3);
      }
      rafId = requestAnimationFrame(drawFrame);
    };

    const syncPause = (state: ActivityState) => {
      if (signal.aborted) return;
      latestActivity = state;
      const nextPaused = computePaused(latestActivity);
      if (nextPaused === paused) return;
      paused = nextPaused;
      if (paused && rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!paused && rafId === 0 && g2d) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      latestCfg = nextCfg;
      syncPause(latestActivity);
    };
    this.onActivity = syncPause;
    if (!paused && g2d) rafId = requestAnimationFrame(drawFrame);

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onActivity = undefined;
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        canvas.remove();
      },
      { once: true }
    );
  },
};

export default mascotPlugin;
