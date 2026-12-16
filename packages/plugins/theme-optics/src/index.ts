import type {
  ApogeePlugin,
  BoxRect,
  HostSlotId,
  PluginContext,
  ZoneABounds,
} from '@apogee/kernel';
import type {
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  PaletteId,
  PaletteTokenSet,
  WallpaperStatus,
} from '@apogee/protocol';
import themeCss from './theme.css?inline';

const STYLE_ID = 'apogee-theme-optics-css';
const STAGE_ID = 'apogee-bg-stage';
const PLANE_SHELL_ID = 'apogee-plane-shell';
const PLANE_WELL_ID = 'apogee-plane-well';

const DOWNSAMPLED_W = 160;
const DOWNSAMPLED_H = 90;

const SURFACE_BINDINGS: readonly (readonly [HostSlotId, string])[] = [
  ['shell', 'shell'],
  ['titleBar', 'titlebar'],
  ['activityBar', 'activitybar'],
  ['sidebar', 'sidebar'],
  ['auxiliaryBar', 'auxiliarybar'],
  ['panel', 'panel'],
  ['statusBar', 'statusbar'],
  ['tabBar', 'tabbar'],
  ['conversationViewport', 'well'],
  ['composer', 'composer'],
  ['modalLayer', 'modal'],
  ['swarmRoot', 'swarm-root'],
  ['swarmBoard', 'swarm-board'],
  ['swarmSidebar', 'swarm-sidebar'],
];

const ADAPTIVE_CSS_PROPS: readonly string[] = [
  '--apogee-zone-a',
  '--apogee-zone-b',
  '--apogee-bg-elevated',
  '--apogee-ink',
  '--apogee-ink-muted',
  '--apogee-accent',
  '--apogee-on-accent',
  '--apogee-accent-soft',
  '--apogee-hairline',
  '--apogee-hairline-strong',
  '--apogee-top-sheen',
  '--apogee-gradient-start',
  '--apogee-gradient-end',
];

const GENERIC_FONT_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
]);

const DEFAULT_MONO_FALLBACKS = [
  'Maple Mono',
  'Maple Mono NF CN',
  'JetBrains Mono',
  'Cascadia Code',
  'ui-monospace',
  'SFMono-Regular',
  'monospace',
] as const;

type ResolvedPalette =
  | { readonly kind: 'curated'; readonly id: Exclude<PaletteId, 'auto'>; readonly scheme: 'dark' | 'light' }
  | { readonly kind: 'adaptive'; readonly tokens: PaletteTokenSet; readonly scheme: 'dark' | 'light' };

function isLightCurated(palette: Exclude<PaletteId, 'auto'>): boolean {
  return palette === 'alabaster-light' || palette === 'porcelain-cool';
}

function resolvePalette(
  cfg: ApogeeConfig,
  hostScheme: 'dark' | 'light',
  adaptive: AdaptivePalette | null
): ResolvedPalette {
  const chosen = cfg.theme.palette;
  if (chosen === 'auto') {
    if (adaptive) {
      return {
        kind: 'adaptive',
        tokens: hostScheme === 'light' ? adaptive.light : adaptive.dark,
        scheme: hostScheme,
      };
    }
    const fallbackId: Exclude<PaletteId, 'auto'> =
      hostScheme === 'light' ? 'porcelain-cool' : 'zenith-dark';
    return { kind: 'curated', id: fallbackId, scheme: hostScheme };
  }

  let effective: Exclude<PaletteId, 'auto'> = chosen;
  if (cfg.theme.followHostScheme) {
    if (hostScheme === 'light' && !isLightCurated(chosen)) {
      effective = chosen === 'graphite-warm' ? 'alabaster-light' : 'porcelain-cool';
    } else if (hostScheme === 'dark' && isLightCurated(chosen)) {
      effective = chosen === 'alabaster-light' ? 'graphite-warm' : 'zenith-dark';
    }
  }
  return {
    kind: 'curated',
    id: effective,
    scheme: isLightCurated(effective) ? 'light' : 'dark',
  };
}

function quoteFontToken(raw: string): string {
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '');
  if (!trimmed) return '';
  if (GENERIC_FONT_FAMILIES.has(trimmed.toLowerCase()) || /^[a-z0-9-]+$/i.test(trimmed)) {
    return trimmed;
  }
  return `'${trimmed.replace(/'/g, "\\'")}'`;
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  return /mac/i.test(platform) || /\b(?:macintosh|mac\s?os\s?x|macos)\b/i.test(ua);
}

function buildFontSansStack(preferVfCjk: boolean, mac: boolean): string {
  if (mac) {
    return "'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif";
  }
  if (preferVfCjk) {
    return "'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif";
  }
  return "'Google Sans', 'Google Sans Text', system-ui, sans-serif";
}

function buildFontMonoStack(primaryRaw: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (name: string) => {
    const clean = name.trim().replace(/^["']+|["']+$/g, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(quoteFontToken(clean));
  };

  for (const part of primaryRaw.split(',')) {
    push(part);
  }
  for (const fb of DEFAULT_MONO_FALLBACKS) {
    push(fb);
  }
  return out.join(', ');
}

function fmt(n: number): number {
  return Number(n.toFixed(2));
}

function roundedRectSubpath(rect: BoxRect, radiusPx: number): string {
  const x = fmt(rect.left);
  const y = fmt(rect.top);
  const w = fmt(rect.width);
  const h = fmt(rect.height);
  const r = fmt(Math.max(0, Math.min(radiusPx, w / 2, h / 2)));

  if (r <= 0) {
    return `M ${x} ${y} H ${fmt(x + w)} V ${fmt(y + h)} H ${x} Z`;
  }
  const x1 = fmt(x + r);
  const x2 = fmt(x + w - r);
  const xEnd = fmt(x + w);
  const y1 = fmt(y + r);
  const y2 = fmt(y + h - r);
  const yEnd = fmt(y + h);
  return `M ${x1} ${y} H ${x2} A ${r} ${r} 0 0 1 ${xEnd} ${y1} V ${y2} A ${r} ${r} 0 0 1 ${x2} ${yEnd} H ${x1} A ${r} ${r} 0 0 1 ${x} ${y2} V ${y1} A ${r} ${r} 0 0 1 ${x1} ${y} Z`;
}

function trimRectAgainst(a: BoxRect, b: BoxRect): BoxRect | null {
  const overlapX = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  if (overlapX <= 0 || overlapY <= 0) {
    return b;
  }

  // Trim the narrower overlap axis from rect `b` so the two rects remain disjoint.
  if (overlapX <= overlapY) {
    if (b.left >= a.left) {
      const nextLeft = a.left + a.width;
      const nextWidth = b.left + b.width - nextLeft;
      return nextWidth > 0.5 ? { ...b, left: nextLeft, width: nextWidth } : null;
    }
    const nextWidth = a.left - b.left;
    return nextWidth > 0.5 ? { ...b, width: nextWidth } : null;
  }

  if (b.top >= a.top) {
    const nextTop = a.top + a.height;
    const nextHeight = b.top + b.height - nextTop;
    return nextHeight > 0.5 ? { ...b, top: nextTop, height: nextHeight } : null;
  }
  const nextHeight = a.top - b.top;
  return nextHeight > 0.5 ? { ...b, height: nextHeight } : null;
}

/**
 * Ensures multi-rect Zone A unions never self-overlap so `clip-path: path(evenodd, ...)`
 * cutouts on `#apogee-plane-shell` remain geometrically disjoint.
 */
function normalizeDisjointRects(rects: readonly BoxRect[]): BoxRect[] {
  const valid = rects.filter((r) => r.width > 0.5 && r.height > 0.5);
  if (valid.length <= 1) return valid;

  const accepted: BoxRect[] = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    let candidate: BoxRect | null = valid[i];
    for (const existing of accepted) {
      if (!candidate) break;
      candidate = trimRectAgainst(existing, candidate);
    }
    if (candidate && candidate.width > 0.5 && candidate.height > 0.5) {
      accepted.push(candidate);
    }
  }
  return accepted;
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

interface PlaneNode {
  readonly root: HTMLDivElement;
  readonly blurLayer: HTMLDivElement;
  readonly tintLayer: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  ctx2d: CanvasRenderingContext2D | null;
  preblurImg: HTMLImageElement | null;
}

function createBackdropPlane(doc: Document, id: string): PlaneNode {
  const root = doc.createElement('div');
  root.id = id;
  root.setAttribute('data-apogee-owned', '1');

  const blurLayer = doc.createElement('div');
  blurLayer.className = 'apogee-plane-blur-layer';

  const tintLayer = doc.createElement('div');
  tintLayer.className = 'apogee-plane-tint';

  root.append(blurLayer, tintLayer);
  return { root, blurLayer, tintLayer, canvas: null, ctx2d: null, preblurImg: null };
}

function sameElementList(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function findStageMediaSource(doc: Document): HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null {
  const stage = doc.getElementById(STAGE_ID);
  if (!stage) return null;
  const media = stage.querySelector('video, canvas, img');
  if (
    media instanceof HTMLVideoElement ||
    media instanceof HTMLCanvasElement ||
    media instanceof HTMLImageElement
  ) {
    return media;
  }
  return null;
}

function isMediaSourceDrawable(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement
): boolean {
  if (source instanceof HTMLVideoElement) {
    return source.readyState >= 2 && source.videoWidth > 0 && source.videoHeight > 0;
  }
  if (source instanceof HTMLImageElement) {
    return source.complete && source.naturalWidth > 0 && source.naturalHeight > 0;
  }
  return source.width > 0 && source.height > 0;
}

/**
 * Tier-0 Core Theme, Dual-Zone Materiality & VF Typography Plugin (Milestone 1).
 *
 * - Native Geometry Inheritance: zero overrides of Antigravity's native radii or sizing.
 * - Curated palettes + instant OKLCH `AdaptivePalette` (`dark`/`light`) + WCAG `--apogee-on-accent`.
 * - Geometrically mutually exclusive `#apogee-plane-shell` (Zone B) and `#apogee-plane-well` (Zone A)
 *   as direct siblings of `#apogee-bg-stage`, synchronized via `DomEventHub`.
 * - Platform-aware VF typography (`Google Sans` + `Noto Sans SC` on Win/Linux, native `PingFang SC`
 *   on macOS, `Maple Mono` default monospace).
 * - Guaranteed zero-residue teardown on `signal.abort`.
 */
const themeOpticsPlugin: ApogeePlugin = {
  id: 'theme-optics',
  tier: 'core',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const doc = document;
    const html = doc.documentElement;
    const styleEl = ensureStyleElement(doc);

    const stampedSurfaces = new Set<HTMLElement>();
    const stampedStageClear = new Set<HTMLElement>();
    const stampedScrimClear = new Set<HTMLElement>();
    const mirroredDocs = new Set<Document>();

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();
    let latestWpStatus: WallpaperStatus = ctx.getWallpaperStatus();

    let planeShell: PlaneNode | null = null;
    let planeWell: PlaneNode | null = null;
    let floatingComposerEl: HTMLElement | null = null;
    let observedWellEls: HTMLElement[] = [];
    let wellResizeAc: AbortController | null = null;
    let observedStageEl: HTMLElement | null = null;
    let stageObserverAc: AbortController | null = null;
    let zoneSyncQueued = false;

    let blurRafId = 0;
    let lastBlurDrawMs = 0;
    let activePreblurUrl = '';

    const stopBlurLoop = () => {
      if (blurRafId !== 0) {
        cancelAnimationFrame(blurRafId);
        blurRafId = 0;
      }
    };

    const clearPlaneBlurMedia = (plane: PlaneNode | null) => {
      if (!plane) return;
      plane.blurLayer.removeAttribute('data-active');
      plane.blurLayer.replaceChildren();
      plane.canvas = null;
      plane.ctx2d = null;
      plane.preblurImg = null;
    };

    const ensurePlaneCanvas = (plane: PlaneNode): CanvasRenderingContext2D | null => {
      if (plane.preblurImg) {
        plane.blurLayer.replaceChildren();
        plane.preblurImg = null;
      }
      if (!plane.canvas) {
        const canvas = doc.createElement('canvas');
        canvas.className = 'apogee-plane-blur-media';
        canvas.width = DOWNSAMPLED_W;
        canvas.height = DOWNSAMPLED_H;
        plane.canvas = canvas;
        try {
          plane.ctx2d = canvas.getContext('2d', { alpha: false });
        } catch {
          plane.ctx2d = null;
        }
        plane.blurLayer.appendChild(canvas);
      }
      return plane.ctx2d;
    };

    const ensurePlanePreblurImg = (plane: PlaneNode, url: string) => {
      if (plane.canvas) {
        plane.blurLayer.replaceChildren();
        plane.canvas = null;
        plane.ctx2d = null;
      }
      if (!plane.preblurImg) {
        const img = doc.createElement('img');
        img.className = 'apogee-plane-blur-media';
        img.decoding = 'async';
        img.alt = '';
        plane.preblurImg = img;
        plane.blurLayer.appendChild(img);
      }
      if (plane.preblurImg.src !== url) {
        plane.preblurImg.src = url;
      }
      plane.blurLayer.setAttribute('data-active', '1');
    };

    const isAmbientPaused = (cfg: ApogeeConfig, activity: ActivityState): boolean => {
      if ((activity === 'blurred' || activity === 'hidden') && cfg.wallpaper.pauseOnBlur) {
        return true;
      }
      if ((activity === 'streaming' || activity === 'scrolling') && cfg.wallpaper.pauseOnStreaming) {
        return true;
      }
      return false;
    };

    const drawDownsampledBlurFrame = (): boolean => {
      if (signal.aborted || !planeShell || !planeWell) return false;
      if (!latestCfg.wallpaper.enabled || latestCfg.material.blurStrategy !== 'gpu-downsampled-blur') {
        return false;
      }

      const source = findStageMediaSource(doc);
      if (!source || !isMediaSourceDrawable(source)) {
        return false;
      }

      const shellNeeds = latestCfg.material.shellBlurPx > 0;
      const wellNeeds = latestCfg.material.wellBlurPx > 0 && planeWell.root.style.display !== 'none';

      if (shellNeeds) {
        const ctx2d = ensurePlaneCanvas(planeShell);
        if (ctx2d) {
          try {
            ctx2d.drawImage(source, 0, 0, DOWNSAMPLED_W, DOWNSAMPLED_H);
            planeShell.blurLayer.setAttribute('data-active', '1');
          } catch {
            // Ignore transient decode state errors.
          }
        }
      } else {
        planeShell.blurLayer.removeAttribute('data-active');
      }

      if (wellNeeds) {
        const ctx2d = ensurePlaneCanvas(planeWell);
        if (ctx2d) {
          try {
            ctx2d.drawImage(source, 0, 0, DOWNSAMPLED_W, DOWNSAMPLED_H);
            planeWell.blurLayer.setAttribute('data-active', '1');
          } catch {
            // Ignore transient decode state errors.
          }
        }
      } else {
        planeWell.blurLayer.removeAttribute('data-active');
      }

      // Dynamic sources (<video> or procedural <canvas>) animate; static <img> is one-shot.
      return source instanceof HTMLVideoElement || source instanceof HTMLCanvasElement;
    };

    const syncGpuBlurPipeline = () => {
      stopBlurLoop();
      if (
        signal.aborted ||
        ctx.surfaceRole !== 'primary' ||
        !latestCfg.wallpaper.enabled ||
        latestCfg.material.blurStrategy !== 'gpu-downsampled-blur' ||
        !planeShell ||
        !planeWell
      ) {
        activePreblurUrl = '';
        clearPlaneBlurMedia(planeShell);
        clearPlaneBlurMedia(planeWell);
        return;
      }

      const preblurUrl = latestWpStatus.preblurUrl
        ? ctx.rpc.buildMediaUrl(latestWpStatus.preblurUrl)
        : '';

      if (preblurUrl) {
        activePreblurUrl = preblurUrl;
        if (latestCfg.material.shellBlurPx > 0) {
          ensurePlanePreblurImg(planeShell, preblurUrl);
        } else {
          planeShell.blurLayer.removeAttribute('data-active');
        }
        if (latestCfg.material.wellBlurPx > 0 && planeWell.root.style.display !== 'none') {
          ensurePlanePreblurImg(planeWell, preblurUrl);
        } else {
          planeWell.blurLayer.removeAttribute('data-active');
        }
        return;
      }

      if (activePreblurUrl) {
        activePreblurUrl = '';
        clearPlaneBlurMedia(planeShell);
        clearPlaneBlurMedia(planeWell);
      }

      if (latestCfg.material.shellBlurPx === 0 && latestCfg.material.wellBlurPx === 0) {
        clearPlaneBlurMedia(planeShell);
        clearPlaneBlurMedia(planeWell);
        return;
      }

      const isDynamic = drawDownsampledBlurFrame();
      if (!isDynamic || isAmbientPaused(latestCfg, latestActivity) || latestCfg.theme.motion === 'off') {
        return;
      }

      const targetFps = Math.max(1, Math.min(latestCfg.wallpaper.maxFps || 20, 20));
      const frameIntervalMs = 1000 / targetFps;
      lastBlurDrawMs = 0;

      const tick = (now: number) => {
        blurRafId = 0;
        if (
          signal.aborted ||
          !latestCfg.wallpaper.enabled ||
          latestCfg.material.blurStrategy !== 'gpu-downsampled-blur' ||
          isAmbientPaused(latestCfg, latestActivity) ||
          latestCfg.theme.motion === 'off'
        ) {
          return;
        }
        if (now - lastBlurDrawMs >= frameIntervalMs) {
          lastBlurDrawMs = now;
          const stillDynamic = drawDownsampledBlurFrame();
          if (!stillDynamic) return;
        }
        blurRafId = requestAnimationFrame(tick);
      };
      blurRafId = requestAnimationFrame(tick);
    };

    const clearFloatingComposer = () => {
      if (floatingComposerEl?.isConnected) {
        floatingComposerEl.removeAttribute('data-apogee-floating-composer');
      }
      floatingComposerEl = null;
      ctx.host.getSlot('composer')?.removeAttribute('data-apogee-floating-composer');
    };

    const detachWellResizeObservers = () => {
      wellResizeAc?.abort();
      wellResizeAc = null;
      observedWellEls = [];
    };

    const detachStageObserver = () => {
      stageObserverAc?.abort();
      stageObserverAc = null;
      observedStageEl = null;
    };

    const bindStageObserver = (stage: HTMLElement | null) => {
      if (stage === observedStageEl) return;
      detachStageObserver();
      if (!stage || signal.aborted) return;
      const ac = new AbortController();
      stageObserverAc = ac;
      observedStageEl = stage;
      ctx.domHub.observeMutations(
        stage,
        { childList: true, subtree: false },
        () => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          const media = findStageMediaSource(doc);
          if (media instanceof HTMLImageElement && !media.complete) {
            media.addEventListener('load', () => syncGpuBlurPipeline(), { once: true, signal: ac.signal });
          } else if (media instanceof HTMLVideoElement && media.readyState < 2) {
            media.addEventListener('loadeddata', () => syncGpuBlurPipeline(), { once: true, signal: ac.signal });
          }
          syncGpuBlurPipeline();
        },
        ac.signal
      );
    };

    const clearStageBackdropMarkers = () => {
      for (const el of stampedStageClear) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-stage-clear');
        }
      }
      stampedStageClear.clear();
    };

    const applyStageBackdropMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || !latestCfg.wallpaper.enabled) {
        clearStageBackdropMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedStageClear)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-stage-clear');
          }
          stampedStageClear.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-stage-clear') !== '1') {
          el.setAttribute('data-apogee-stage-clear', '1');
        }
        stampedStageClear.add(el);
      }
    };

    const clearStageScrimMarkers = () => {
      for (const el of stampedScrimClear) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-scrim-clear');
        }
      }
      stampedScrimClear.clear();
    };

    const applyStageScrimMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearStageScrimMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedScrimClear)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-scrim-clear');
          }
          stampedScrimClear.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-scrim-clear') !== '1') {
          el.setAttribute('data-apogee-scrim-clear', '1');
        }
        stampedScrimClear.add(el);
      }
    };

    const removeDualZonePlanes = () => {
      stopBlurLoop();
      detachWellResizeObservers();
      detachStageObserver();
      clearFloatingComposer();
      clearStageBackdropMarkers();
      clearStageScrimMarkers();
      planeShell?.root.remove();
      planeWell?.root.remove();
      planeShell = null;
      planeWell = null;
      activePreblurUrl = '';
    };

    const ensureDualZonePlanes = () => {
      if (!doc.body) return;
      if (!planeShell) {
        planeShell = createBackdropPlane(doc, PLANE_SHELL_ID);
      }
      if (!planeWell) {
        planeWell = createBackdropPlane(doc, PLANE_WELL_ID);
      }

      // Mount directly as siblings right after #apogee-bg-stage (NO intervening wrapper).
      const stage = doc.getElementById(STAGE_ID);
      bindStageObserver(stage);
      if (stage && stage.parentNode === doc.body) {
        if (planeShell.root.previousSibling !== stage) {
          stage.after(planeShell.root, planeWell.root);
        } else if (planeWell.root.previousSibling !== planeShell.root) {
          planeShell.root.after(planeWell.root);
        }
      } else {
        if (!planeShell.root.isConnected) {
          doc.body.prepend(planeShell.root, planeWell.root);
        } else if (planeWell.root.previousSibling !== planeShell.root) {
          planeShell.root.after(planeWell.root);
        }
      }
    };

    const applyZoneAGeometry = (bounds: ZoneABounds | null, vw: number, vh: number) => {
      if (signal.aborted || !planeShell || !planeWell) return;

      if (!bounds || bounds.rects.length === 0 || vw <= 0 || vh <= 0) {
        // Graceful fallback: hide Zone A plane and render Zone B unclipped across full window.
        planeWell.root.style.display = 'none';
        planeWell.root.style.clipPath = '';
        planeShell.root.style.clipPath = 'none';
        clearFloatingComposer();
      } else {
        const disjoint = normalizeDisjointRects(bounds.rects);
        if (disjoint.length === 0) {
          planeWell.root.style.display = 'none';
          planeWell.root.style.clipPath = '';
          planeShell.root.style.clipPath = 'none';
          clearFloatingComposer();
        } else {
          const outerPath = `M 0 0 H ${fmt(vw)} V ${fmt(vh)} H 0 Z`;
          const wellSubpaths = disjoint
            .map((rect) => roundedRectSubpath(rect, bounds.insetRadiusPx))
            .join(' ');

          planeShell.root.style.clipPath = `path(evenodd, "${outerPath} ${wellSubpaths}")`;
          planeWell.root.style.display = '';
          planeWell.root.style.clipPath = `path("${wellSubpaths}")`;

          if (bounds.composerFloatsOverWell) {
            const composer = ctx.host.getSlot('composer');
            if (floatingComposerEl && floatingComposerEl !== composer && floatingComposerEl.isConnected) {
              floatingComposerEl.removeAttribute('data-apogee-floating-composer');
            }
            if (composer) {
              composer.setAttribute('data-apogee-floating-composer', '1');
              floatingComposerEl = composer;
            } else {
              floatingComposerEl = null;
            }
          } else {
            clearFloatingComposer();
          }
        }
      }

      syncGpuBlurPipeline();
    };

    const bindWellResizeObservers = (wellElements: HTMLElement[]) => {
      if (sameElementList(observedWellEls, wellElements)) return;
      detachWellResizeObservers();
      if (wellElements.length === 0 || signal.aborted) return;

      const ac = new AbortController();
      wellResizeAc = ac;
      observedWellEls = [...wellElements];

      for (const el of wellElements) {
        ctx.domHub.observeResize(
          el,
          () => {
            scheduleZoneASync();
          },
          ac.signal
        );
      }
    };

    const scheduleZoneASync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (zoneSyncQueued) return;
      zoneSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        zoneSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;

        const bounds = ctx.host.measureZoneABounds();
        const clearTargets = ctx.host.collectOpaqueBackdropContainers();
        const scrimTargets = ctx.host.collectStageScrimOverlays();
        const vw = Math.max(window.innerWidth || 0, doc.documentElement.clientWidth || 0);
        const vh = Math.max(window.innerHeight || 0, doc.documentElement.clientHeight || 0);

        bindWellResizeObservers(bounds?.wellElements ?? []);

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          ensureDualZonePlanes();
          applyZoneAGeometry(bounds, vw, vh);
          applyStageBackdropMarkers(clearTargets);
          applyStageScrimMarkers(scrimTargets);
        });
      });
    };

    const applyRootTokens = (
      targetDoc: Document,
      cfg: ApogeeConfig,
      resolved: ResolvedPalette,
      surfaceRole: string,
      ambientPaused: boolean,
      stageActive: boolean
    ) => {
      const root = targetDoc.documentElement;
      if (!root) return;

      root.setAttribute('data-apogee-active', '1');
      root.setAttribute('data-apogee-palette', resolved.kind === 'adaptive' ? 'auto' : resolved.id);
      root.setAttribute('data-apogee-scheme', resolved.scheme);
      root.setAttribute('data-apogee-surface-role', surfaceRole);
      root.setAttribute('data-apogee-motion', cfg.theme.motion);
      root.setAttribute('data-apogee-blur-strategy', cfg.material.blurStrategy);

      if (stageActive) {
        root.setAttribute('data-apogee-stage-active', '1');
      } else {
        root.removeAttribute('data-apogee-stage-active');
      }

      if (surfaceRole === 'sub-panel' && cfg.wallpaper.enabled) {
        root.setAttribute('data-apogee-stage-passthrough', '1');
      } else {
        root.removeAttribute('data-apogee-stage-passthrough');
      }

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

      // Apply or clear discrete OKLCH adaptive tokens (never animated via @property).
      if (resolved.kind === 'adaptive') {
        const t = resolved.tokens;
        root.style.setProperty('--apogee-zone-a', t.zoneA);
        root.style.setProperty('--apogee-zone-b', t.zoneB);
        root.style.setProperty('--apogee-bg-elevated', t.elevated);
        root.style.setProperty('--apogee-ink', t.ink);
        root.style.setProperty('--apogee-ink-muted', t.inkMuted);
        root.style.setProperty('--apogee-accent', t.accent);
        root.style.setProperty('--apogee-on-accent', t.onAccent);
        root.style.setProperty('--apogee-accent-soft', t.accentSoft);
        root.style.setProperty('--apogee-hairline', t.hairline);
        root.style.setProperty('--apogee-hairline-strong', t.hairlineStrong);
        root.style.setProperty(
          '--apogee-top-sheen',
          resolved.scheme === 'light' ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.06)'
        );
        root.style.setProperty('--apogee-gradient-start', t.gradientStart);
        root.style.setProperty('--apogee-gradient-end', t.gradientEnd);
      } else {
        for (const prop of ADAPTIVE_CSS_PROPS) {
          root.style.removeProperty(prop);
        }
      }

      // Dual-zone materiality custom properties
      root.style.setProperty('--apogee-well-opacity', String(cfg.material.wellOpacity));
      root.style.setProperty('--apogee-well-blur', `${cfg.material.wellBlurPx}px`);
      root.style.setProperty('--apogee-shell-opacity', String(cfg.material.shellOpacity));
      root.style.setProperty('--apogee-shell-blur', `${cfg.material.shellBlurPx}px`);

      // Platform-aware VF typography custom properties
      root.style.setProperty(
        '--apogee-font-sans',
        buildFontSansStack(cfg.typography.preferVfCjk, isMacPlatform())
      );
      root.style.setProperty('--apogee-font-mono', buildFontMonoStack(cfg.typography.monoFamily));
    };

    const clearRootTokens = (targetDoc: Document) => {
      const root = targetDoc.documentElement;
      if (!root) return;
      root.removeAttribute('data-apogee-active');
      root.removeAttribute('data-apogee-palette');
      root.removeAttribute('data-apogee-scheme');
      root.removeAttribute('data-apogee-surface-role');
      root.removeAttribute('data-apogee-motion');
      root.removeAttribute('data-apogee-horizon-aura');
      root.removeAttribute('data-apogee-ambient-paused');
      root.removeAttribute('data-apogee-stage-active');
      root.removeAttribute('data-apogee-stage-passthrough');
      root.removeAttribute('data-apogee-blur-strategy');
      for (const prop of ADAPTIVE_CSS_PROPS) {
        root.style.removeProperty(prop);
      }
      root.style.removeProperty('--apogee-well-opacity');
      root.style.removeProperty('--apogee-well-blur');
      root.style.removeProperty('--apogee-shell-opacity');
      root.style.removeProperty('--apogee-shell-blur');
      root.style.removeProperty('--apogee-font-sans');
      root.style.removeProperty('--apogee-font-mono');
    };

    const applyVisualTargets = (cfg: ApogeeConfig, activity: ActivityState = latestActivity) => {
      latestCfg = cfg;
      latestActivity = activity;

      if (cfg.typography.useLocalFonts && ctx.surfaceRole === 'primary') {
        void ctx.fontLoader.loadAll();
      }

      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted) return;
        const hostScheme = ctx.host.detectHostColorScheme();
        const resolved = resolvePalette(cfg, hostScheme, latestAdaptive);
        const ambientPaused = isAmbientPaused(cfg, activity);
        const stageActive = ctx.surfaceRole === 'primary' && cfg.wallpaper.enabled;

        applyRootTokens(doc, cfg, resolved, ctx.surfaceRole, ambientPaused, stageActive);

        // Stamp semantic surface markers strictly via HostAdapter (zero host geometry overrides).
        for (const [slotId, surfaceTag] of SURFACE_BINDINGS) {
          const el = ctx.host.getSlot(slotId);
          if (el) {
            el.setAttribute('data-apogee-surface', surfaceTag);
            stampedSurfaces.add(el);
          }
        }

        if (stageActive) {
          ensureDualZonePlanes();
          scheduleZoneASync();
        } else if (ctx.surfaceRole === 'sub-panel' && cfg.wallpaper.enabled) {
          removeDualZonePlanes();
          applyStageBackdropMarkers(ctx.host.collectOpaqueBackdropContainers());
        } else {
          removeDualZonePlanes();
        }

        // Mirror theme CSS + tokens into accessible same-origin embedded iframes.
        for (const subDoc of ctx.host.discoverSameOriginFrames()) {
          ensureStyleElement(subDoc);
          applyRootTokens(subDoc, cfg, resolved, 'sub-panel', ambientPaused, false);
          mirroredDocs.add(subDoc);
        }
      });
    };

    // Observe shell layout changes to re-stamp slots and re-measure Zone A cutouts.
    const shell = ctx.host.getSlot('shell');
    if (shell) {
      ctx.domHub.observeMutations(
        shell,
        { childList: true, subtree: false },
        () => {
          ctx.host.invalidateCache();
          applyVisualTargets(latestCfg, latestActivity);
        },
        signal
      );
    }

    // Observe body childList so if #apogee-bg-stage is mounted/replaced we keep Plane 1 right after it.
    if (ctx.surfaceRole === 'primary' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { childList: true, subtree: false },
        () => {
          if (latestCfg.wallpaper.enabled) {
            ctx.domHub.scheduleWrite(() => {
              if (signal.aborted || !latestCfg.wallpaper.enabled) return;
              ensureDualZonePlanes();
              syncGpuBlurPipeline();
            });
            scheduleZoneASync();
          }
        },
        signal
      );
    }

    // Observe host theme class/attribute changes on <html> and <body> for instant dark/light flip.
    ctx.domHub.observeMutations(
      html,
      { attributes: true, attributeFilter: ['class', 'data-theme'] },
      () => applyVisualTargets(latestCfg, latestActivity),
      signal
    );
    if (doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { attributes: true, attributeFilter: ['class'] },
        () => applyVisualTargets(latestCfg, latestActivity),
        signal
      );
    }

    if (ctx.surfaceRole === 'primary') {
      window.addEventListener('resize', () => scheduleZoneASync(), { passive: true, signal });
    }

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      applyVisualTargets(nextCfg, latestActivity);
    };
    this.onActivity = (nextActivity) => {
      if (signal.aborted) return;
      applyVisualTargets(latestCfg, nextActivity);
    };
    this.onWallpaperStatus = (status) => {
      if (signal.aborted) return;
      latestWpStatus = status;
      if (latestCfg.wallpaper.enabled && ctx.surfaceRole === 'primary') {
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          ensureDualZonePlanes();
          syncGpuBlurPipeline();
        });
      }
    };
    this.onAdaptivePalette = (palette) => {
      if (signal.aborted) return;
      latestAdaptive = palette;
      applyVisualTargets(latestCfg, latestActivity);
    };

    applyVisualTargets(latestCfg, latestActivity);

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onActivity = undefined;
        this.onWallpaperStatus = undefined;
        this.onAdaptivePalette = undefined;

        removeDualZonePlanes();
        clearRootTokens(doc);

        for (const el of stampedSurfaces) {
          if (el.isConnected) el.removeAttribute('data-apogee-surface');
        }
        stampedSurfaces.clear();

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
