import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import themeCss from './theme.css?inline';

const STYLE_ID = 'apogee-theme-optics-css';

/**
 * Tier-0 Core Theme & Three-Plane Optical Compositing Plugin.
 *
 * Enforces bounded sidebar frosted glass over full-bleed wallpaper while keeping
 * the reading/streaming conversation canvas strictly free of `backdrop-filter`.
 */
const themeOpticsPlugin: ApogeePlugin = {
  id: 'theme-optics',
  tier: 'core',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const doc = document;
    const html = doc.documentElement;
    let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.setAttribute('data-apogee-owned', '1');
      styleEl.textContent = themeCss;
      doc.head.appendChild(styleEl);
    }
    html.setAttribute('data-apogee-active', '1');

    const applyVisualTargets = (cfg: ApogeeConfig) => {
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;
        html.setAttribute('data-apogee-palette', cfg.theme.palette);
        html.style.setProperty('--apogee-canvas-scrim-alpha', String(cfg.theme.canvasScrimOpacity));
        html.style.setProperty('--apogee-sidebar-blur', `${cfg.wallpaper.blurPx}px`);

        const sidebar = ctx.host.getSlot('sidebar');
        if (sidebar) {
          if (cfg.wallpaper.enabled) {
            sidebar.setAttribute('data-apogee-sidebar-glass', cfg.wallpaper.sidebarGlass);
          } else {
            sidebar.removeAttribute('data-apogee-sidebar-glass');
          }
        }

        const viewport = ctx.host.getSlot('conversationViewport');
        if (viewport) {
          if (cfg.wallpaper.enabled) {
            viewport.setAttribute('data-apogee-canvas-scrim', '1');
          } else {
            viewport.removeAttribute('data-apogee-canvas-scrim');
          }
        }
      });
    };

    // Re-bind attributes if Antigravity remounts sidebar/viewport containers.
    const shell = ctx.host.getSlot('shell');
    if (shell) {
      ctx.domHub.observeMutations(
        shell,
        { childList: true, subtree: false },
        () => applyVisualTargets(ctx.getConfig()),
        signal
      );
    }

    this.onConfig = applyVisualTargets;
    applyVisualTargets(ctx.getConfig());

    signal.addEventListener(
      'abort',
      () => {
        html.removeAttribute('data-apogee-active');
        html.removeAttribute('data-apogee-palette');
        html.style.removeProperty('--apogee-canvas-scrim-alpha');
        html.style.removeProperty('--apogee-sidebar-blur');
        ctx.host.getSlot('sidebar')?.removeAttribute('data-apogee-sidebar-glass');
        ctx.host.getSlot('conversationViewport')?.removeAttribute('data-apogee-canvas-scrim');
        styleEl?.remove();
      },
      { once: true }
    );
  },
};

export default themeOpticsPlugin;
