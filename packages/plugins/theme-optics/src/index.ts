import type { ApogeePlugin, HostSlotId, PluginContext } from '@apogee/kernel';
import type { ActivityState, ApogeeConfig, PaletteId } from '@apogee/protocol';
import themeCss from './theme.css?inline';

const STYLE_ID = 'apogee-theme-optics-css';

const SURFACE_BINDINGS: readonly (readonly [HostSlotId, string])[] = [
  ['shell', 'shell'],
  ['titleBar', 'titlebar'],
  ['activityBar', 'activitybar'],
  ['sidebar', 'sidebar'],
  ['auxiliaryBar', 'auxiliarybar'],
  ['panel', 'panel'],
  ['statusBar', 'statusbar'],
  ['tabBar', 'tabbar'],
  ['composer', 'composer'],
  ['modalLayer', 'modal'],
  ['swarmRoot', 'swarm-root'],
  ['swarmBoard', 'swarm-board'],
  ['swarmSidebar', 'swarm-sidebar'],
];

function isLightPalette(palette: PaletteId): boolean {
  return palette === 'alabaster-light' || palette === 'porcelain-cool';
}

function resolveEffectivePalette(cfg: ApogeeConfig, hostScheme: 'dark' | 'light'): PaletteId {
  const chosen = cfg.theme.palette;
  if (!cfg.theme.followHostScheme) return chosen;
  if (hostScheme === 'light' && !isLightPalette(chosen)) {
    return chosen === 'graphite-warm' ? 'alabaster-light' : 'porcelain-cool';
  }
  if (hostScheme === 'dark' && isLightPalette(chosen)) {
    return chosen === 'alabaster-light' ? 'graphite-warm' : 'zenith-dark';
  }
  return chosen;
}

function ensureStyleElement(doc: Document): HTMLStyleElement {
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.setAttribute('data-apogee-owned', '1');
    styleEl.textContent = themeCss;
    (doc.head ?? doc.documentElement).appendChild(styleEl);
  }
  return styleEl;
}

/**
 * Tier-0 Core Theme & Three-Plane Optical Compositing Plugin.
 *
 * - Maps curated Orbital Precision palettes onto host semantic CSS tokens.
 * - Stamps semantic `data-apogee-surface` / `data-apogee-card` markers strictly through
 *   `HostAdapter` (zero leaked host selectors).
 * - Enforces bounded sidebar frosted glass over full-bleed wallpaper while keeping
 *   the reading/streaming conversation canvas strictly free of `backdrop-filter`.
 * - Mirrors theme tokens into accessible same-origin `<iframe>` panels and runs natively
 *   inside isolated `sub-panel` CDP targets (e.g. Swarm UI webviews).
 */
const themeOpticsPlugin: ApogeePlugin = {
  id: 'theme-optics',
  tier: 'core',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const doc = document;
    const html = doc.documentElement;
    const styleEl = ensureStyleElement(doc);
    const stampedSurfaces = new Set<HTMLElement>();
    const stampedCards = new Set<HTMLElement>();
    const mirroredDocs = new Set<Document>();

    const applyRootTokens = (
      targetDoc: Document,
      cfg: ApogeeConfig,
      palette: PaletteId,
      surfaceRole: string,
      ambientPaused: boolean
    ) => {
      const root = targetDoc.documentElement;
      if (!root) return;
      root.setAttribute('data-apogee-active', '1');
      root.setAttribute('data-apogee-palette', palette);
      root.setAttribute('data-apogee-surface-role', surfaceRole);
      root.setAttribute('data-apogee-motion', cfg.theme.motion);
      if (cfg.theme.horizonAura && surfaceRole === 'primary') {
        root.setAttribute('data-apogee-horizon-aura', '1');
      } else {
        root.removeAttribute('data-apogee-horizon-aura');
      }
      if (ambientPaused) {
        root.setAttribute('data-apogee-ambient-paused', '1');
      } else {
        root.removeAttribute('data-apogee-ambient-paused');
      }
      root.style.setProperty('--apogee-canvas-scrim-alpha', String(cfg.theme.canvasScrimOpacity));
      root.style.setProperty('--apogee-sidebar-blur', `${cfg.wallpaper.blurPx}px`);
    };

    const clearRootTokens = (targetDoc: Document) => {
      const root = targetDoc.documentElement;
      if (!root) return;
      root.removeAttribute('data-apogee-active');
      root.removeAttribute('data-apogee-palette');
      root.removeAttribute('data-apogee-surface-role');
      root.removeAttribute('data-apogee-motion');
      root.removeAttribute('data-apogee-horizon-aura');
      root.removeAttribute('data-apogee-ambient-paused');
      root.style.removeProperty('--apogee-canvas-scrim-alpha');
      root.style.removeProperty('--apogee-sidebar-blur');
    };

    const applyVisualTargets = (cfg: ApogeeConfig, activity: ActivityState = ctx.perf.state) => {
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;
        const effectivePalette = resolveEffectivePalette(cfg, ctx.host.detectHostColorScheme());
        const ambientPaused =
          activity === 'blurred' ||
          activity === 'hidden' ||
          activity === 'streaming' ||
          activity === 'scrolling';

        applyRootTokens(doc, cfg, effectivePalette, ctx.surfaceRole, ambientPaused);

        // Stamp structural surfaces via HostAdapter slots (0px rails + crisp 1px hairlines).
        for (const [slotId, surfaceTag] of SURFACE_BINDINGS) {
          const el = ctx.host.getSlot(slotId);
          if (el) {
            el.setAttribute('data-apogee-surface', surfaceTag);
            stampedSurfaces.add(el);
          }
        }

        // Flatten nested rounded cards inside the active document.
        for (const card of ctx.host.queryAllRole('cardSurface')) {
          card.setAttribute('data-apogee-card', '1');
          stampedCards.add(card);
        }

        // Apply three-plane compositing attributes exclusively on primary workbench surfaces.
        if (ctx.surfaceRole === 'primary') {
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
        }

        // Mirror theme CSS + tokens into any accessible same-origin embedded iframes.
        for (const subDoc of ctx.host.discoverSameOriginFrames()) {
          ensureStyleElement(subDoc);
          applyRootTokens(subDoc, cfg, effectivePalette, 'sub-panel', ambientPaused);
          mirroredDocs.add(subDoc);
        }
      });
    };

    // Re-bind attributes if Antigravity remounts layout containers or swaps theme classes on <html>.
    const shell = ctx.host.getSlot('shell');
    if (shell) {
      ctx.domHub.observeMutations(
        shell,
        { childList: true, subtree: false },
        () => {
          ctx.host.invalidateCache();
          applyVisualTargets(ctx.getConfig());
        },
        signal
      );
    }

    ctx.domHub.observeMutations(
      html,
      { attributes: true },
      () => applyVisualTargets(ctx.getConfig()),
      signal
    );

    this.onConfig = (nextCfg) => applyVisualTargets(nextCfg);
    this.onActivity = (nextActivity) => applyVisualTargets(ctx.getConfig(), nextActivity);
    applyVisualTargets(ctx.getConfig(), ctx.perf.state);

    signal.addEventListener(
      'abort',
      () => {
        clearRootTokens(doc);
        ctx.host.getSlot('sidebar')?.removeAttribute('data-apogee-sidebar-glass');
        ctx.host.getSlot('conversationViewport')?.removeAttribute('data-apogee-canvas-scrim');
        for (const el of stampedSurfaces) {
          if (el.isConnected) el.removeAttribute('data-apogee-surface');
        }
        stampedSurfaces.clear();
        for (const card of stampedCards) {
          if (card.isConnected) card.removeAttribute('data-apogee-card');
        }
        stampedCards.clear();
        for (const subDoc of mirroredDocs) {
          try {
            clearRootTokens(subDoc);
            subDoc.getElementById(STYLE_ID)?.remove();
          } catch {
            // Frame may already be detached.
          }
        }
        mirroredDocs.clear();
        styleEl.remove();
      },
      { once: true }
    );
  },
};

export default themeOpticsPlugin;
