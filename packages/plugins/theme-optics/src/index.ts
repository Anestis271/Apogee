import type {
  ApogeePlugin,
  BoxRect,
  CornerRadii,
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

interface MutableCornerRadii {
  tl: number;
  tr: number;
  br: number;
  bl: number;
}

interface ZoneARectWithRadii {
  rect: BoxRect;
  radii: MutableCornerRadii;
}

function uniformRadii(r: number): MutableCornerRadii {
  const v = Math.max(0, r);
  return { tl: v, tr: v, br: v, bl: v };
}

function roundedRectSubpath(rect: BoxRect, radii: CornerRadii): string {
  const x = fmt(rect.left);
  const y = fmt(rect.top);
  const w = fmt(rect.width);
  const h = fmt(rect.height);

  let tl = Math.max(0, radii.tl);
  let tr = Math.max(0, radii.tr);
  let br = Math.max(0, radii.br);
  let bl = Math.max(0, radii.bl);

  // CSS border-radius proportional scaling so adjacent arcs never overlap.
  const scale = Math.min(
    1,
    tl + tr > 0 ? w / (tl + tr) : 1,
    bl + br > 0 ? w / (bl + br) : 1,
    tl + bl > 0 ? h / (tl + bl) : 1,
    tr + br > 0 ? h / (tr + br) : 1
  );
  tl = fmt(tl * scale);
  tr = fmt(tr * scale);
  br = fmt(br * scale);
  bl = fmt(bl * scale);

  const xEnd = fmt(x + w);
  const yEnd = fmt(y + h);

  if (tl <= 0 && tr <= 0 && br <= 0 && bl <= 0) {
    return `M ${x} ${y} H ${xEnd} V ${yEnd} H ${x} Z`;
  }

  const parts: string[] = [`M ${fmt(x + tl)} ${y}`];
  parts.push(`H ${fmt(xEnd - tr)}`);
  if (tr > 0) parts.push(`A ${tr} ${tr} 0 0 1 ${xEnd} ${fmt(y + tr)}`);
  parts.push(`V ${fmt(yEnd - br)}`);
  if (br > 0) parts.push(`A ${br} ${br} 0 0 1 ${fmt(xEnd - br)} ${yEnd}`);
  parts.push(`H ${fmt(x + bl)}`);
  if (bl > 0) parts.push(`A ${bl} ${bl} 0 0 1 ${x} ${fmt(yEnd - bl)}`);
  parts.push(`V ${fmt(y + tl)}`);
  if (tl > 0) parts.push(`A ${tl} ${tl} 0 0 1 ${fmt(x + tl)} ${y}`);
  parts.push('Z');
  return parts.join(' ');
}

function trimRectWithRadiiAgainst(
  a: BoxRect,
  b: ZoneARectWithRadii
): ZoneARectWithRadii | null {
  const overlapX = Math.min(a.left + a.width, b.rect.left + b.rect.width) - Math.max(a.left, b.rect.left);
  const overlapY = Math.min(a.top + a.height, b.rect.top + b.rect.height) - Math.max(a.top, b.rect.top);
  if (overlapX <= 0 || overlapY <= 0) {
    return b;
  }

  // Trim the narrower overlap axis from `b` so the two rects remain disjoint,
  // zeroing corners on the newly trimmed inner seam edge.
  if (overlapX <= overlapY) {
    if (b.rect.left >= a.left) {
      const nextLeft = a.left + a.width;
      const nextWidth = b.rect.left + b.rect.width - nextLeft;
      return nextWidth > 0.5
        ? {
            rect: { ...b.rect, left: nextLeft, width: nextWidth },
            radii: { ...b.radii, tl: 0, bl: 0 },
          }
        : null;
    }
    const nextWidth = a.left - b.rect.left;
    return nextWidth > 0.5
      ? {
          rect: { ...b.rect, width: nextWidth },
          radii: { ...b.radii, tr: 0, br: 0 },
        }
      : null;
  }

  if (b.rect.top >= a.top) {
    const nextTop = a.top + a.height;
    const nextHeight = b.rect.top + b.rect.height - nextTop;
    return nextHeight > 0.5
      ? {
          rect: { ...b.rect, top: nextTop, height: nextHeight },
          radii: { ...b.radii, tl: 0, tr: 0 },
        }
      : null;
  }
  const nextHeight = a.top - b.rect.top;
  return nextHeight > 0.5
    ? {
        rect: { ...b.rect, height: nextHeight },
        radii: { ...b.radii, bl: 0, br: 0 },
      }
    : null;
}

const SEAM_EPS = 2;

function tryMergeFlushPair(
  a: ZoneARectWithRadii,
  b: ZoneARectWithRadii
): ZoneARectWithRadii | null {
  // Horizontal merge: matching top & height within SEAM_EPS and touching vertical edge.
  if (
    Math.abs(a.rect.top - b.rect.top) <= SEAM_EPS &&
    Math.abs(a.rect.height - b.rect.height) <= SEAM_EPS
  ) {
    if (Math.abs(a.rect.left + a.rect.width - b.rect.left) <= SEAM_EPS) {
      const top = Math.min(a.rect.top, b.rect.top);
      const bottom = Math.max(a.rect.top + a.rect.height, b.rect.top + b.rect.height);
      return {
        rect: {
          left: a.rect.left,
          top,
          width: b.rect.left + b.rect.width - a.rect.left,
          height: bottom - top,
        },
        radii: { tl: a.radii.tl, bl: a.radii.bl, tr: b.radii.tr, br: b.radii.br },
      };
    }
    if (Math.abs(b.rect.left + b.rect.width - a.rect.left) <= SEAM_EPS) {
      const top = Math.min(a.rect.top, b.rect.top);
      const bottom = Math.max(a.rect.top + a.rect.height, b.rect.top + b.rect.height);
      return {
        rect: {
          left: b.rect.left,
          top,
          width: a.rect.left + a.rect.width - b.rect.left,
          height: bottom - top,
        },
        radii: { tl: b.radii.tl, bl: b.radii.bl, tr: a.radii.tr, br: a.radii.br },
      };
    }
  }

  // Vertical merge: matching left & width within SEAM_EPS and touching horizontal edge.
  if (
    Math.abs(a.rect.left - b.rect.left) <= SEAM_EPS &&
    Math.abs(a.rect.width - b.rect.width) <= SEAM_EPS
  ) {
    if (Math.abs(a.rect.top + a.rect.height - b.rect.top) <= SEAM_EPS) {
      const left = Math.min(a.rect.left, b.rect.left);
      const right = Math.max(a.rect.left + a.rect.width, b.rect.left + b.rect.width);
      return {
        rect: {
          left,
          top: a.rect.top,
          width: right - left,
          height: b.rect.top + b.rect.height - a.rect.top,
        },
        radii: { tl: a.radii.tl, tr: a.radii.tr, br: b.radii.br, bl: b.radii.bl },
      };
    }
    if (Math.abs(b.rect.top + b.rect.height - a.rect.top) <= SEAM_EPS) {
      const left = Math.min(a.rect.left, b.rect.left);
      const right = Math.max(a.rect.left + a.rect.width, b.rect.left + b.rect.width);
      return {
        rect: {
          left,
          top: b.rect.top,
          width: right - left,
          height: a.rect.top + a.rect.height - b.rect.top,
        },
        radii: { tl: b.radii.tl, tr: b.radii.tr, br: a.radii.br, bl: a.radii.bl },
      };
    }
  }

  return null;
}

function zeroTouchingSeamCorners(items: ZoneARectWithRadii[]): void {
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i];
      const b = items[j];

      const overlapY =
        Math.min(a.rect.top + a.rect.height, b.rect.top + b.rect.height) -
        Math.max(a.rect.top, b.rect.top);
      if (overlapY > SEAM_EPS) {
        if (Math.abs(a.rect.left + a.rect.width - b.rect.left) <= SEAM_EPS) {
          if (a.rect.top >= b.rect.top - SEAM_EPS && a.rect.top <= b.rect.top + b.rect.height + SEAM_EPS) {
            a.radii.tr = 0;
          }
          if (
            a.rect.top + a.rect.height >= b.rect.top - SEAM_EPS &&
            a.rect.top + a.rect.height <= b.rect.top + b.rect.height + SEAM_EPS
          ) {
            a.radii.br = 0;
          }
          if (b.rect.top >= a.rect.top - SEAM_EPS && b.rect.top <= a.rect.top + a.rect.height + SEAM_EPS) {
            b.radii.tl = 0;
          }
          if (
            b.rect.top + b.rect.height >= a.rect.top - SEAM_EPS &&
            b.rect.top + b.rect.height <= a.rect.top + a.rect.height + SEAM_EPS
          ) {
            b.radii.bl = 0;
          }
        } else if (Math.abs(b.rect.left + b.rect.width - a.rect.left) <= SEAM_EPS) {
          if (b.rect.top >= a.rect.top - SEAM_EPS && b.rect.top <= a.rect.top + a.rect.height + SEAM_EPS) {
            b.radii.tr = 0;
          }
          if (
            b.rect.top + b.rect.height >= a.rect.top - SEAM_EPS &&
            b.rect.top + b.rect.height <= a.rect.top + a.rect.height + SEAM_EPS
          ) {
            b.radii.br = 0;
          }
          if (a.rect.top >= b.rect.top - SEAM_EPS && a.rect.top <= b.rect.top + b.rect.height + SEAM_EPS) {
            a.radii.tl = 0;
          }
          if (
            a.rect.top + a.rect.height >= b.rect.top - SEAM_EPS &&
            a.rect.top + a.rect.height <= b.rect.top + b.rect.height + SEAM_EPS
          ) {
            a.radii.bl = 0;
          }
        }
      }

      const overlapX =
        Math.min(a.rect.left + a.rect.width, b.rect.left + b.rect.width) -
        Math.max(a.rect.left, b.rect.left);
      if (overlapX > SEAM_EPS) {
        if (Math.abs(a.rect.top + a.rect.height - b.rect.top) <= SEAM_EPS) {
          if (a.rect.left >= b.rect.left - SEAM_EPS && a.rect.left <= b.rect.left + b.rect.width + SEAM_EPS) {
            a.radii.bl = 0;
          }
          if (
            a.rect.left + a.rect.width >= b.rect.left - SEAM_EPS &&
            a.rect.left + a.rect.width <= b.rect.left + b.rect.width + SEAM_EPS
          ) {
            a.radii.br = 0;
          }
          if (b.rect.left >= a.rect.left - SEAM_EPS && b.rect.left <= a.rect.left + a.rect.width + SEAM_EPS) {
            b.radii.tl = 0;
          }
          if (
            b.rect.left + b.rect.width >= a.rect.left - SEAM_EPS &&
            b.rect.left + b.rect.width <= a.rect.left + a.rect.width + SEAM_EPS
          ) {
            b.radii.tr = 0;
          }
        } else if (Math.abs(b.rect.top + b.rect.height - a.rect.top) <= SEAM_EPS) {
          if (b.rect.left >= a.rect.left - SEAM_EPS && b.rect.left <= a.rect.left + a.rect.width + SEAM_EPS) {
            b.radii.bl = 0;
          }
          if (
            b.rect.left + b.rect.width >= a.rect.left - SEAM_EPS &&
            b.rect.left + b.rect.width <= a.rect.left + a.rect.width + SEAM_EPS
          ) {
            b.radii.br = 0;
          }
          if (a.rect.left >= b.rect.left - SEAM_EPS && a.rect.left <= b.rect.left + b.rect.width + SEAM_EPS) {
            a.radii.tl = 0;
          }
          if (
            a.rect.left + a.rect.width >= b.rect.left - SEAM_EPS &&
            a.rect.left + a.rect.width <= b.rect.left + b.rect.width + SEAM_EPS
          ) {
            a.radii.tr = 0;
          }
        }
      }
    }
  }
}

/**
 * Ensures multi-rect Zone A unions never self-overlap, merges flush adjacent panes into
 * one seamless outer rect preserving native outer corners, and zeroes any remaining
 * touching inner seam corners so concave notches never appear between panes.
 */
function normalizeDisjointRectsWithRadii(
  rects: readonly BoxRect[],
  rectRadii: readonly CornerRadii[] | undefined,
  fallbackRadius: number
): ZoneARectWithRadii[] {
  const valid: ZoneARectWithRadii[] = [];
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (r.width <= 0.5 || r.height <= 0.5) continue;
    const srcRadii = rectRadii?.[i];
    valid.push({
      rect: r,
      radii: srcRadii
        ? { tl: srcRadii.tl, tr: srcRadii.tr, br: srcRadii.br, bl: srcRadii.bl }
        : uniformRadii(fallbackRadius),
    });
  }
  if (valid.length <= 1) return valid;

  const accepted: ZoneARectWithRadii[] = [valid[0]];
  for (let i = 1; i < valid.length; i += 1) {
    let candidate: ZoneARectWithRadii | null = valid[i];
    for (const existing of accepted) {
      if (!candidate) break;
      candidate = trimRectWithRadiiAgainst(existing.rect, candidate);
    }
    if (candidate && candidate.rect.width > 0.5 && candidate.rect.height > 0.5) {
      accepted.push(candidate);
    }
  }

  // Merge flush horizontally/vertically adjacent panes (e.g. conversation + sidecar).
  let merged = true;
  while (merged && accepted.length > 1) {
    merged = false;
    for (let i = 0; i < accepted.length && !merged; i += 1) {
      for (let j = i + 1; j < accepted.length; j += 1) {
        const combined = tryMergeFlushPair(accepted[i], accepted[j]);
        if (combined) {
          accepted.splice(j, 1);
          accepted[i] = combined;
          merged = true;
          break;
        }
      }
    }
  }

  if (accepted.length > 1) {
    zeroTouchingSeamCorners(accepted);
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
    const stampedChromeClear = new Set<HTMLElement>();
    const stampedBackdropUnblock = new Set<HTMLElement>();
    const stampedRowMaskClear = new Set<HTMLElement>();
    const stampedSurfaceCards = new Set<HTMLElement>();
    const stampedSurfacePopovers = new Set<HTMLElement>();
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
    let observedLayoutRoots: HTMLElement[] = [];
    let layoutObserverAc: AbortController | null = null;
    let observedPortalRoots: HTMLElement[] = [];
    let portalObserverAc: AbortController | null = null;
    let observedStageEl: HTMLElement | null = null;
    let stageObserverAc: AbortController | null = null;
    let zoneSyncQueued = false;
    let surfaceCardSyncQueued = false;
    let subPanelSyncQueued = false;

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

    const clearChromeClearMarkers = () => {
      for (const el of stampedChromeClear) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-chrome-clear');
        }
      }
      stampedChromeClear.clear();
    };

    const applyChromeClearMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearChromeClearMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedChromeClear)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-chrome-clear');
          }
          stampedChromeClear.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-chrome-clear') !== '1') {
          el.setAttribute('data-apogee-chrome-clear', '1');
        }
        stampedChromeClear.add(el);
      }
    };

    const clearBackdropUnblockMarkers = () => {
      for (const el of stampedBackdropUnblock) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-backdrop-unblock');
        }
      }
      stampedBackdropUnblock.clear();
    };

    const applyBackdropUnblockMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearBackdropUnblockMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedBackdropUnblock)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-backdrop-unblock');
          }
          stampedBackdropUnblock.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-backdrop-unblock') !== '1') {
          el.setAttribute('data-apogee-backdrop-unblock', '1');
        }
        stampedBackdropUnblock.add(el);
      }
    };

    const clearRowMaskClearMarkers = () => {
      for (const el of stampedRowMaskClear) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-row-mask-clear');
        }
      }
      stampedRowMaskClear.clear();
    };

    const applyRowMaskClearMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearRowMaskClearMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedRowMaskClear)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-row-mask-clear');
          }
          stampedRowMaskClear.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-row-mask-clear') !== '1') {
          el.setAttribute('data-apogee-row-mask-clear', '1');
        }
        stampedRowMaskClear.add(el);
      }
    };

    const clearSurfaceCardMarkers = () => {
      for (const el of stampedSurfaceCards) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-surface-card');
        }
      }
      stampedSurfaceCards.clear();
    };

    const applySurfaceCardMarkers = (targets: readonly HTMLElement[]) => {
      if (signal.aborted || !latestCfg.wallpaper.enabled) {
        clearSurfaceCardMarkers();
        return;
      }
      const nextSet = new Set(targets);
      for (const prev of Array.from(stampedSurfaceCards)) {
        if (!nextSet.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-surface-card');
          }
          stampedSurfaceCards.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute('data-apogee-surface-card') !== '1') {
          el.setAttribute('data-apogee-surface-card', '1');
        }
        stampedSurfaceCards.add(el);
      }
    };

    const clearSurfacePopoverMarkers = () => {
      for (const el of stampedSurfacePopovers) {
        if (el.isConnected) {
          el.removeAttribute('data-apogee-surface-popover');
          el.removeAttribute('data-apogee-popover-static');
        }
      }
      stampedSurfacePopovers.clear();
    };

    const applySurfacePopoverMarkers = (
      targets: ReadonlyArray<{ el: HTMLElement; isStatic: boolean }>
    ) => {
      if (signal.aborted || !latestCfg.wallpaper.enabled) {
        clearSurfacePopoverMarkers();
        return;
      }
      const nextMap = new Map<HTMLElement, boolean>();
      for (const entry of targets) {
        nextMap.set(entry.el, entry.isStatic);
      }
      for (const prev of Array.from(stampedSurfacePopovers)) {
        if (!nextMap.has(prev)) {
          if (prev.isConnected) {
            prev.removeAttribute('data-apogee-surface-popover');
            prev.removeAttribute('data-apogee-popover-static');
          }
          stampedSurfacePopovers.delete(prev);
        }
      }
      for (const [el, isStatic] of nextMap) {
        if (el.getAttribute('data-apogee-surface-popover') !== '1') {
          el.setAttribute('data-apogee-surface-popover', '1');
        }
        if (isStatic) {
          if (el.getAttribute('data-apogee-popover-static') !== '1') {
            el.setAttribute('data-apogee-popover-static', '1');
          }
        } else {
          el.removeAttribute('data-apogee-popover-static');
        }
        stampedSurfacePopovers.add(el);
      }
    };

    const detachLayoutObservers = () => {
      layoutObserverAc?.abort();
      layoutObserverAc = null;
      observedLayoutRoots = [];
    };

    const detachPortalObservers = () => {
      portalObserverAc?.abort();
      portalObserverAc = null;
      observedPortalRoots = [];
    };

    const removeDualZonePlanes = () => {
      stopBlurLoop();
      detachWellResizeObservers();
      detachStageObserver();
      detachPortalObservers();
      clearFloatingComposer();
      clearStageBackdropMarkers();
      clearStageScrimMarkers();
      clearChromeClearMarkers();
      clearBackdropUnblockMarkers();
      clearRowMaskClearMarkers();
      clearSurfaceCardMarkers();
      clearSurfacePopoverMarkers();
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
        const disjoint = normalizeDisjointRectsWithRadii(
          bounds.rects,
          bounds.rectRadii,
          bounds.insetRadiusPx
        );
        if (disjoint.length === 0) {
          planeWell.root.style.display = 'none';
          planeWell.root.style.clipPath = '';
          planeShell.root.style.clipPath = 'none';
          clearFloatingComposer();
        } else {
          const outerPath = `M 0 0 H ${fmt(vw)} V ${fmt(vh)} H 0 Z`;
          const wellSubpaths = disjoint
            .map((entry) => roundedRectSubpath(entry.rect, entry.radii))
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

    const bindLayoutObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted) return;
      const roots = ctx.host.getLayoutObservationRoots();
      if (sameElementList(observedLayoutRoots, roots)) return;
      detachLayoutObservers();
      if (roots.length === 0) return;

      const ac = new AbortController();
      layoutObserverAc = ac;
      observedLayoutRoots = [...roots];

      for (const rootEl of roots) {
        ctx.domHub.observeMutations(
          rootEl,
          {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-selected', 'data-active', 'aria-current', 'aria-selected', 'hidden', 'data-state'],
          },
          (records) => {
            if (signal.aborted || !latestCfg.wallpaper.enabled) return;
            let relevant = false;
            let hasChildList = false;
            for (const rec of records) {
              if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
                continue;
              }
              if (ctx.host.isStreamingTextMutationTarget(rec.target)) continue;
              relevant = true;
              if (rec.type === 'childList') hasChildList = true;
            }
            if (!relevant) return;
            if (hasChildList) ctx.host.invalidateCache();
            scheduleZoneASync();
          },
          ac.signal
        );
      }
    };

    const scheduleSurfaceCardSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (surfaceCardSyncQueued) return;
      surfaceCardSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        surfaceCardSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const surfaceCards = ctx.host.collectElevatedSurfaceCards('primary');
        const surfacePopovers = ctx.host.collectElevatedSurfacePopovers();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          applySurfaceCardMarkers(surfaceCards);
          applySurfacePopoverMarkers(surfacePopovers);
        });
      });
    };

    const bindPortalObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted || !latestCfg.wallpaper.enabled) {
        detachPortalObservers();
        return;
      }
      const roots = ctx.host.getPortalObservationRoots();
      if (sameElementList(observedPortalRoots, roots)) return;
      detachPortalObservers();
      if (roots.length === 0) return;

      const ac = new AbortController();
      portalObserverAc = ac;
      observedPortalRoots = [...roots];

      for (const rootEl of roots) {
        ctx.domHub.observeMutations(
          rootEl,
          {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-open', 'data-state', 'hidden', 'aria-expanded'],
          },
          (records) => {
            if (signal.aborted || !latestCfg.wallpaper.enabled) return;
            for (const rec of records) {
              if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
                continue;
              }
              scheduleSurfaceCardSync();
              return;
            }
          },
          ac.signal
        );
      }
    };

    const scheduleSubPanelSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !latestCfg.wallpaper.enabled) return;
      if (subPanelSyncQueued) return;
      subPanelSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        subPanelSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const clearTargets = ctx.host.collectOpaqueBackdropContainers();
        const surfaceCards = ctx.host.collectElevatedSurfaceCards('sub-panel');
        const surfacePopovers = ctx.host.collectElevatedSurfacePopovers();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          applyStageBackdropMarkers(clearTargets);
          applySurfaceCardMarkers(surfaceCards);
          applySurfacePopoverMarkers(surfacePopovers);
        });
      });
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
        const chromeTargets = ctx.host.collectOpaqueChromePatches();
        const backdropUnblockTargets = ctx.host.collectBackdropRootBlockers();
        const rowMaskTargets = ctx.host.collectRowMaskOverlays();
        const surfaceCards = ctx.host.collectElevatedSurfaceCards('primary');
        const surfacePopovers = ctx.host.collectElevatedSurfacePopovers();
        const vw = Math.max(window.innerWidth || 0, doc.documentElement.clientWidth || 0);
        const vh = Math.max(window.innerHeight || 0, doc.documentElement.clientHeight || 0);

        bindWellResizeObservers(bounds?.wellElements ?? []);
        bindLayoutObservers();
        bindPortalObservers();

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          ensureDualZonePlanes();
          applyZoneAGeometry(bounds, vw, vh);
          applyStageBackdropMarkers(clearTargets);
          applyStageScrimMarkers(scrimTargets);
          applyChromeClearMarkers(chromeTargets);
          applyBackdropUnblockMarkers(backdropUnblockTargets);
          applyRowMaskClearMarkers(rowMaskTargets);
          applySurfaceCardMarkers(surfaceCards);
          applySurfacePopoverMarkers(surfacePopovers);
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

      if (cfg.material.wellBlurPx === 0) {
        root.setAttribute('data-apogee-well-blur-zero', '1');
      } else {
        root.removeAttribute('data-apogee-well-blur-zero');
      }

      if (cfg.material.shellBlurPx === 0) {
        root.setAttribute('data-apogee-shell-blur-zero', '1');
      } else {
        root.removeAttribute('data-apogee-shell-blur-zero');
      }

      if (cfg.material.surfaceBlurPx > 0 && cfg.material.blurStrategy !== 'flat') {
        root.setAttribute('data-apogee-surface-blur-active', '1');
      } else {
        root.removeAttribute('data-apogee-surface-blur-active');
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

      // Three-tier materiality custom properties
      root.style.setProperty('--apogee-well-opacity', String(cfg.material.wellOpacity));
      root.style.setProperty('--apogee-well-blur', `${cfg.material.wellBlurPx}px`);
      root.style.setProperty('--apogee-shell-opacity', String(cfg.material.shellOpacity));
      root.style.setProperty('--apogee-shell-blur', `${cfg.material.shellBlurPx}px`);
      root.style.setProperty('--apogee-surface-opacity', String(cfg.material.surfaceOpacity));
      root.style.setProperty('--apogee-surface-blur', `${cfg.material.surfaceBlurPx}px`);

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
      root.removeAttribute('data-apogee-well-blur-zero');
      root.removeAttribute('data-apogee-shell-blur-zero');
      root.removeAttribute('data-apogee-surface-blur-active');
      for (const prop of ADAPTIVE_CSS_PROPS) {
        root.style.removeProperty(prop);
      }
      root.style.removeProperty('--apogee-well-opacity');
      root.style.removeProperty('--apogee-well-blur');
      root.style.removeProperty('--apogee-shell-opacity');
      root.style.removeProperty('--apogee-shell-blur');
      root.style.removeProperty('--apogee-surface-opacity');
      root.style.removeProperty('--apogee-surface-blur');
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
          applySurfaceCardMarkers(ctx.host.collectElevatedSurfaceCards('sub-panel'));
          applySurfacePopoverMarkers(ctx.host.collectElevatedSurfacePopovers());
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

    // Observe body childList so if #apogee-bg-stage is mounted/replaced we keep Plane 1 right after it,
    // and immediately bind scoped portal observers when Base UI / Radix portals mount.
    if (ctx.surfaceRole === 'primary' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { childList: true, subtree: false },
        () => {
          if (latestCfg.wallpaper.enabled) {
            bindPortalObservers();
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
      bindLayoutObservers();
      bindPortalObservers();
      window.addEventListener('resize', () => scheduleZoneASync(), { passive: true, signal });
    } else if (ctx.surfaceRole === 'sub-panel' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'hidden', 'style', 'data-state'],
        },
        () => {
          if (latestCfg.wallpaper.enabled) {
            scheduleSubPanelSync();
          }
        },
        signal
      );
      window.addEventListener('resize', () => scheduleSubPanelSync(), { passive: true, signal });
      doc.addEventListener('visibilitychange', () => scheduleSubPanelSync(), {
        passive: true,
        signal,
      });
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

        detachLayoutObservers();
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
