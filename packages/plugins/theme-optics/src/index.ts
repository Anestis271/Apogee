import type {
  ApogeePlugin,
  BoxRect,
  ComposerParts,
  HostSlotId,
  PluginContext,
  PopupFadeHostDescriptor,
  RegionAFrame,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
} from '@apogee/kernel';
import type {
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  LightGradientPreset,
  MotionTier,
  PaletteId,
  PaletteTokenSet,
} from '@apogee/protocol';
import {
  LIGHT_DOM_MOTION_CSS,
  SPRING_PRESETS,
  observeReducedMotion,
  resolveEffectiveMotionTier,
  setGlobalSpringClockSuspended,
} from '@apogee/motion';
import {
  AURORA_PRESET_LIGHT_STOPS,
  POINT_LIGHT_PRESETS,
  attachSmoothHeight,
  getSharedSoftGlassEngine,
  releaseSharedSoftGlassEngine,
  type AuroraStageMoodPreset,
  type PointLightColorStop,
  type PointLightPresetName,
  type SmoothHeightHandle,
  type SoftGlassEngine,
  type SoftGlassPointLightConfig,
  type SoftGlassShape,
  type SurfaceHandle,
} from '@apogee/soft-glass';
import themeCss from './theme.css?inline';

const STYLE_ID = 'apogee-theme-optics-css';
const MOTION_STYLE_ID = 'apogee-motion-tokens-css';
const STAGE_ID = 'apogee-bg-stage';
const REGION_A_GLASS_ID = 'apogee-region-a-glass';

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

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const CURATED_AUTO_LIGHT_FALLBACKS: Record<Exclude<PaletteId, 'auto'>, readonly string[]> = {
  'zenith-dark': ['#6e9bff', '#5bb8ff', '#6de6dc', '#8cb8ff', '#a892ff', '#7ca4ff'],
  'graphite-warm': ['#f2b866', '#ffd285', '#f4a261', '#e8c488', '#d99b52', '#f0a978'],
  'alabaster-light': ['#5a82ff', '#6ea8ff', '#7cc7ff', '#8ea0ff', '#a78bfa', '#6490ff'],
  'porcelain-cool': ['#4d88ff', '#4cb8ff', '#5ad6e8', '#7ba4ff', '#8f96ff', '#589eff'],
};

const LIGHT_PRESET_MAP: Record<Exclude<LightGradientPreset, 'auto-stage'>, PointLightPresetName> = {
  'prism-sectoral': 'prism-sectoral',
  'aurora-sectoral': 'aurora-sectoral',
  'warm-gold-solid': 'warm-gold-solid',
  'ice-cyan-solid': 'ice-cyan-solid',
  'pure-white-soft-light': 'pure-white-soft',
};

type ResolvedPalette =
  | { readonly kind: 'curated'; readonly id: Exclude<PaletteId, 'auto'>; readonly scheme: 'dark' | 'light' }
  | { readonly kind: 'adaptive'; readonly tokens: PaletteTokenSet; readonly scheme: 'dark' | 'light' };

interface ManagedPlane2Surface {
  readonly hostEl: HTMLElement;
  readonly glassEl: HTMLElement;
  readonly plateEl: HTMLDivElement | null;
  readonly role: SoftGlassTargetRole;
  readonly mountMode: 'direct' | 'leaf-plate';
  readonly smoothHeightAllowed: boolean;
  radiusPx: number;
  readonly handle: SurfaceHandle;
  readonly smoothHeight: SmoothHeightHandle | null;
}

type PopupFadeAppliedPhase = 'starting' | 'entering' | 'ending' | 'steady';

interface ManagedPopupFadeHost {
  readonly element: HTMLElement;
  phase: PopupFadeAppliedPhase;
  timerId: ReturnType<typeof setTimeout> | null;
  settleAc: AbortController | null;
}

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

function buildAutoStageStops(
  cfg: ApogeeConfig,
  adaptive: AdaptivePalette | null,
  resolved: ResolvedPalette
): PointLightColorStop[] {
  const rawStops = (adaptive?.lightStops ?? [])
    .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
    .filter((s) => HEX_COLOR_RE.test(s));

  let paletteStops: readonly string[];
  if (rawStops.length >= 2) {
    paletteStops = rawStops;
  } else if (
    cfg.wallpaper?.enabled &&
    cfg.wallpaper?.source?.kind === 'aurora-ripple' &&
    cfg.wallpaper?.auroraRipple?.palette &&
    cfg.wallpaper.auroraRipple.palette !== 'follow-theme'
  ) {
    const mood = cfg.wallpaper.auroraRipple.palette as AuroraStageMoodPreset;
    paletteStops =
      AURORA_PRESET_LIGHT_STOPS[mood] ??
      CURATED_AUTO_LIGHT_FALLBACKS[
        resolved.scheme === 'light' ? 'porcelain-cool' : 'zenith-dark'
      ];
  } else if (resolved.kind === 'adaptive') {
    const t = resolved.tokens;
    const derived = [
      t.accent,
      t.gradientStart,
      t.gradientEnd,
      t.accent,
      t.gradientEnd,
      t.gradientStart,
    ]
      .map((s) => s.trim().toLowerCase())
      .filter((s) => HEX_COLOR_RE.test(s));
    paletteStops =
      derived.length >= 2
        ? derived
        : CURATED_AUTO_LIGHT_FALLBACKS[
            resolved.scheme === 'light' ? 'porcelain-cool' : 'zenith-dark'
          ];
  } else {
    paletteStops = CURATED_AUTO_LIGHT_FALLBACKS[resolved.id];
  }

  const count = Math.min(6, paletteStops.length);
  const stepDeg = 360 / count;
  const stops: PointLightColorStop[] = [];
  for (let i = 0; i < count; i += 1) {
    stops.push({
      angleDeg: Math.round(i * stepDeg),
      color: paletteStops[i],
    });
  }
  return stops;
}

function buildPointLightPatch(
  cfg: ApogeeConfig,
  adaptive: AdaptivePalette | null,
  resolved: ResolvedPalette
): Partial<SoftGlassPointLightConfig> {
  const rawIntensity = cfg.softGlass?.masterIntensity;
  const intensity =
    typeof rawIntensity === 'number' && Number.isFinite(rawIntensity)
      ? Math.max(0, Math.min(3, rawIntensity))
      : 1.08;
  const enabled = intensity > 0.001;
  const preset = cfg.softGlass?.lightPalette ?? 'prism-sectoral';

  if (preset === 'auto-stage') {
    const base = POINT_LIGHT_PRESETS['prism-sectoral'];
    return {
      ...base,
      enabled,
      intensity,
      colorMode: 'sectoral',
      sectorStops: buildAutoStageStops(cfg, adaptive, resolved),
    };
  }

  const mapped = LIGHT_PRESET_MAP[preset] ?? 'prism-sectoral';
  const base = POINT_LIGHT_PRESETS[mapped];
  return {
    ...base,
    enabled,
    intensity,
    sectorStops: base.sectorStops.map((s) => ({ ...s })),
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

function ensureMotionStyleElement(doc: Document): HTMLStyleElement {
  let styleEl = doc.getElementById(MOTION_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = MOTION_STYLE_ID;
    styleEl.setAttribute('data-apogee-owned', '1');
    styleEl.textContent = LIGHT_DOM_MOTION_CSS;
    (doc.head ?? doc.documentElement).appendChild(styleEl);
  }
  return styleEl;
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

function sameElementList(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameRegionAFrame(a: RegionAFrame | null, b: RegionAFrame | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.sidebarWidth === b.sidebarWidth &&
    a.titlebarHeight === b.titlebarHeight &&
    a.innerCornerRadius === b.innerCornerRadius
  );
}

/**
 * Runtime ancestor anti-nesting guard: crosses ShadowRoot boundaries via `root.host`
 * and refuses Soft Glass attachment whenever any ancestor already hosts Soft Glass
 * (strictly permitting DOM-child submenus inside `'menu'` / `'popover'` leaf-plate hosts,
 * whose glass lives on a non-enclosing sibling plate).
 */
function hasSoftGlassAncestor(el: HTMLElement): boolean {
  let cur: Node | null = el.parentNode;
  while (cur) {
    if (cur instanceof HTMLElement) {
      if (cur.getAttribute('data-apogee-glass-attached') === '1') {
        return true;
      }
      if (cur.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
        const hostRole = cur.getAttribute('data-apogee-glass-role');
        if (hostRole !== 'menu' && hostRole !== 'popover') {
          return true;
        }
      }
    }
    if (cur.parentNode) {
      cur = cur.parentNode;
    } else if (cur.nodeType === 11 && 'host' in cur) {
      cur = (cur as ShadowRoot).host;
    } else {
      cur = null;
    }
  }
  return false;
}

function hasSoftGlassDescendant(el: HTMLElement): boolean {
  return el.querySelector('[data-apogee-glass-attached="1"]') !== null;
}

function isOwnedOnlyChildListMutation(rec: MutationRecord): boolean {
  if (rec.type !== 'childList') return false;
  if (rec.addedNodes.length === 0 && rec.removedNodes.length === 0) return true;
  const checkList = (nodes: NodeList): boolean => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!(node instanceof Element) || node.getAttribute('data-apogee-owned') !== '1') {
        return false;
      }
    }
    return true;
  };
  return checkList(rec.addedNodes) && checkList(rec.removedNodes);
}

const AGY_NATIVE_CIRCULAR_SQUIRCLE = 2.0;
const MIN_BROWSER_HOLE_CUTOUT_PX = 4;

interface ClampedCutoutRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function roundCutoutPx(n: number): number {
  return Number(n.toFixed(2));
}

/**
 * Computes a CSS `clip-path: path(evenodd, ...)` string for Plane 0 (`#apogee-bg-stage`) that
 * covers `[0, vw] × [0, vh]` while punching out the exact union of all active browser-hole
 * rectangles. Uses an exact Y-sweep horizontal-strip decomposition so duplicate, nested, or
 * partially overlapping rectangles NEVER invert `evenodd` fill parity.
 *
 * Returns `''` when the viewport is invalid or no non-degenerate (`>= 4×4`) clamped hole exists.
 */
export function buildBrowserHoleCutoutClipPath(
  viewportWidth: number,
  viewportHeight: number,
  holes: readonly BoxRect[]
): string {
  if (
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    holes.length === 0
  ) {
    return '';
  }

  const vw = roundCutoutPx(viewportWidth);
  const vh = roundCutoutPx(viewportHeight);
  const clamped: ClampedCutoutRect[] = [];

  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i];
    if (
      !h ||
      !Number.isFinite(h.left) ||
      !Number.isFinite(h.top) ||
      !Number.isFinite(h.width) ||
      !Number.isFinite(h.height) ||
      h.width <= 0 ||
      h.height <= 0
    ) {
      continue;
    }
    const right = h.left + h.width;
    const bottom = h.top + h.height;
    if (!Number.isFinite(right) || !Number.isFinite(bottom)) continue;

    const x1 = roundCutoutPx(Math.max(0, Math.min(vw, h.left)));
    const y1 = roundCutoutPx(Math.max(0, Math.min(vh, h.top)));
    const x2 = roundCutoutPx(Math.max(0, Math.min(vw, right)));
    const y2 = roundCutoutPx(Math.max(0, Math.min(vh, bottom)));
    if (x2 - x1 < MIN_BROWSER_HOLE_CUTOUT_PX || y2 - y1 < MIN_BROWSER_HOLE_CUTOUT_PX) continue;
    clamped.push({ x1, y1, x2, y2 });
  }

  if (clamped.length === 0) return '';

  if (clamped.length === 1) {
    const r = clamped[0];
    return `path(evenodd, "M 0 0 H ${vw} V ${vh} H 0 Z M ${r.x1} ${r.y1} H ${r.x2} V ${r.y2} H ${r.x1} Z")`;
  }

  const ySet = new Set<number>();
  for (const r of clamped) {
    ySet.add(r.y1);
    ySet.add(r.y2);
  }
  const ys = Array.from(ySet).sort((a, b) => a - b);

  const strips: ClampedCutoutRect[] = [];
  let prevBand: ClampedCutoutRect[] = [];

  for (let i = 0; i < ys.length - 1; i += 1) {
    const by1 = ys[i];
    const by2 = ys[i + 1];
    if (by2 <= by1) continue;

    const xIntervals: Array<[number, number]> = [];
    for (const r of clamped) {
      if (r.y1 <= by1 && r.y2 >= by2) {
        xIntervals.push([r.x1, r.x2]);
      }
    }
    if (xIntervals.length === 0) {
      prevBand = [];
      continue;
    }

    xIntervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const mergedX: Array<[number, number]> = [];
    for (const [ix1, ix2] of xIntervals) {
      const last = mergedX[mergedX.length - 1];
      if (last && ix1 <= last[1]) {
        if (ix2 > last[1]) last[1] = ix2;
      } else {
        mergedX.push([ix1, ix2]);
      }
    }

    const nextBand: ClampedCutoutRect[] = [];
    for (const [mx1, mx2] of mergedX) {
      const match = prevBand.find((p) => p.x1 === mx1 && p.x2 === mx2 && p.y2 === by1);
      if (match) {
        match.y2 = by2;
        nextBand.push(match);
      } else {
        const rect: ClampedCutoutRect = { x1: mx1, y1: by1, x2: mx2, y2: by2 };
        strips.push(rect);
        nextBand.push(rect);
      }
    }
    prevBand = nextBand;
  }

  if (strips.length === 0) return '';

  const parts: string[] = [`M 0 0 H ${vw} V ${vh} H 0 Z`];
  for (const r of strips) {
    parts.push(`M ${r.x1} ${r.y1} H ${r.x2} V ${r.y2} H ${r.x1} Z`);
  }
  return `path(evenodd, "${parts.join(' ')}")`;
}

/**
 * Tier-0 Core Theme, Soft Glass Four-Plane Engine & VF Typography Plugin (Schema v3).
 *
 * - Native Geometry Inheritance across curated + pure-Rust OKLCH AdaptivePalettes.
 * - Primary-only `@apogee/soft-glass` integration:
 *   - Plane 1: `#apogee-region-a-glass` (`l-panel` top-left, collapses to top-bar `rect` when sidebar closed).
 *   - Plane 2: Flattened Prompt Composer, standalone New Conversation Device/Project pill,
 *     User Message Bubbles (exact-box <filter> backed by 4px SdfMapCache + viewport culling + scroll-ancestor isolation unlock),
 *     Overview Panel (`single` vs `cards` mutual exclusion), leaf-plate Menus & Popovers.
 *   - Plane 3: Top-most WebGL2 `GlassPointLightEngine` synced with `softGlass.masterIntensity`,
 *     `softGlass.lightPalette` (including `AutoStage` 6-stop OKLCH), `PerfGovernor` suspension,
 *     and non-glass modal occluders.
 * - Strict structural + runtime ancestor anti-nesting enforcement and zero-residue teardown.
 */
const themeOpticsPlugin: ApogeePlugin = {
  id: 'theme-optics',
  tier: 'core',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const doc = document;
    const html = doc.documentElement;
    const motionStyleEl = ensureMotionStyleElement(doc);
    const styleEl = ensureStyleElement(doc);

    const stampedSurfaces = new Set<HTMLElement>();
    const stampedStageClear = new Set<HTMLElement>();
    const stampedNoBgTransition = new Set<HTMLElement>();
    const stampedScrimClear = new Set<HTMLElement>();
    const stampedRegionBShells = new Set<HTMLElement>();
    const stampedRegionBBodies = new Set<HTMLElement>();
    const stampedSidePanelDividers = new Set<HTMLElement>();
    const stampedBackdropUnlock = new Set<HTMLElement>();
    const stampedSidebarAccents = new Set<HTMLElement>();
    const stampedRowMaskClear = new Set<HTMLElement>();
    const mirroredDocs = new Set<Document>();

    const managedPlane2 = new Map<HTMLElement, ManagedPlane2Surface>();
    const managedPopupFadeHosts = new Map<HTMLElement, ManagedPopupFadeHost>();

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();

    let softGlassEngine: SoftGlassEngine | null = null;
    let ownsEngineRef = false;
    let pointerSubAc: AbortController | null = null;
    let lastPointLightPatchKey: string | null = null;
    let regionAEl: HTMLDivElement | null = null;
    let regionAHandle: SurfaceHandle | null = null;
    let lastRegionAFrame: RegionAFrame | null = null;

    const stampedComposerOuters = new Set<HTMLElement>();
    const stampedComposerFrosts = new Set<HTMLElement>();
    const stampedComposerSnows = new Set<HTMLElement>();
    const stampedComposerContextWrappers = new Set<HTMLElement>();
    const activeComposerPairs = new Map<HTMLElement, HTMLElement>();

    let observedLayoutRoots: HTMLElement[] = [];
    let layoutObserverAc: AbortController | null = null;
    let observedPortalRoots: HTMLElement[] = [];
    let portalObserverAc: AbortController | null = null;
    let observedRegionAResizeEls: HTMLElement[] = [];
    let regionAResizeAc: AbortController | null = null;
    let observedAuxSplitResizeEls: HTMLElement[] = [];
    let auxSplitResizeAc: AbortController | null = null;
    let observedComposerResizeEls: HTMLElement[] = [];
    let composerResizeAc: AbortController | null = null;
    let observedBrowserHoleResizeEls: HTMLElement[] = [];
    let browserHoleResizeAc: AbortController | null = null;
    let lastBrowserHoleStageEl: HTMLElement | null = null;
    let lastBrowserHoleClipPath: string | null = null;
    let browserHoleActive = false;

    let primarySyncQueued = false;
    let regionAGeomSyncQueued = false;
    let auxPosSyncQueued = false;
    let browserHoleSyncQueued = false;
    let portalSyncQueued = false;
    let subPanelSyncQueued = false;
    let subPanelResizeTimer: ReturnType<typeof setTimeout> | null = null;
    let isSyncingPopupsNow = false;

    const syncAttrSet = (
      tracked: Set<HTMLElement>,
      nextTargets: readonly HTMLElement[],
      attr: string,
      active: boolean
    ) => {
      if (!active || signal.aborted) {
        for (const el of tracked) {
          el.removeAttribute(attr);
        }
        tracked.clear();
        return;
      }
      const nextSet = new Set(nextTargets);
      for (const prev of Array.from(tracked)) {
        if (!nextSet.has(prev)) {
          prev.removeAttribute(attr);
          tracked.delete(prev);
        }
      }
      for (const el of nextSet) {
        if (el.getAttribute(attr) !== '1') {
          el.setAttribute(attr, '1');
        }
        tracked.add(el);
      }
    };

    const detachPointerSub = () => {
      pointerSubAc?.abort();
      pointerSubAc = null;
      if (softGlassEngine && !softGlassEngine.isDisposed()) {
        softGlassEngine.setExternalPointerControlled(false);
      }
    };

    const ensureSoftGlassEngine = (): SoftGlassEngine | null => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        return null;
      }
      if (!softGlassEngine) {
        softGlassEngine = getSharedSoftGlassEngine(doc);
        ownsEngineRef = true;
        if (ctx.pointer) {
          softGlassEngine.setExternalPointerControlled(true);
          const pAc = new AbortController();
          pointerSubAc = pAc;
          ctx.pointer.subscribe((snap) => {
            if (signal.aborted || !softGlassEngine || softGlassEngine.isDisposed()) return;
            softGlassEngine.setPointLightCursor(snap.x, snap.y, snap.inside, false);
          }, pAc.signal);
          const initSnap = ctx.pointer.state;
          if (initSnap.inside) {
            softGlassEngine.setPointLightCursor(initSnap.x, initSnap.y, true, false);
          }
        }
      }
      return softGlassEngine;
    };

    const syncEnginePointLight = (resolved: ResolvedPalette) => {
      if (!softGlassEngine || softGlassEngine.isDisposed()) return;
      const patch = buildPointLightPatch(latestCfg, latestAdaptive, resolved);
      const patchKey = JSON.stringify(patch);
      if (patchKey !== lastPointLightPatchKey) {
        lastPointLightPatchKey = patchKey;
        softGlassEngine.updatePointLight(patch);
      }
      // Keep point light active during unfocused ('blurred') hover over unoccluded window areas;
      // when the cursor leaves, HostPointerHub emits `inside: false` and the engine returns to 0 FPS.
      const shouldSuspend =
        latestCfg.theme.motion === 'off' || latestActivity === 'hidden';
      softGlassEngine.setSuspended(shouldSuspend);
    };

    const clearComposerAdaptation = () => {
      for (const outer of stampedComposerOuters) {
        outer.removeAttribute('data-apogee-composer-outer');
        outer.style.removeProperty('--apogee-composer-card-offset-top');
      }
      stampedComposerOuters.clear();
      activeComposerPairs.clear();
      syncAttrSet(stampedComposerFrosts, [], 'data-apogee-composer-frost', false);
      syncAttrSet(stampedComposerSnows, [], 'data-apogee-composer-snow', false);
      syncAttrSet(stampedComposerContextWrappers, [], 'data-apogee-composer-context-wrapper', false);
    };

    const detachComposerResizeObservers = () => {
      composerResizeAc?.abort();
      composerResizeAc = null;
      observedComposerResizeEls = [];
    };

    const detachRegionAResizeObservers = () => {
      regionAResizeAc?.abort();
      regionAResizeAc = null;
      observedRegionAResizeEls = [];
    };

    const detachAuxSplitResizeObservers = () => {
      auxSplitResizeAc?.abort();
      auxSplitResizeAc = null;
      observedAuxSplitResizeEls = [];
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

    const detachBrowserHoleResizeObservers = () => {
      browserHoleResizeAc?.abort();
      browserHoleResizeAc = null;
      observedBrowserHoleResizeEls = [];
    };

    const clearBrowserHoleCutout = () => {
      detachBrowserHoleResizeObservers();
      const hadManagedCutout =
        browserHoleActive || lastBrowserHoleStageEl !== null || lastBrowserHoleClipPath !== null;
      browserHoleActive = false;
      if (ctx.surfaceRole !== 'primary') {
        lastBrowserHoleStageEl = null;
        lastBrowserHoleClipPath = null;
        return;
      }
      if (html.hasAttribute('data-apogee-browser-hole-active')) {
        html.removeAttribute('data-apogee-browser-hole-active');
      }
      if (hadManagedCutout) {
        const stageEl = doc.getElementById(STAGE_ID) ?? lastBrowserHoleStageEl;
        if (stageEl) {
          stageEl.style.removeProperty('clip-path');
        }
      }
      lastBrowserHoleStageEl = null;
      lastBrowserHoleClipPath = null;
    };

    const applyBrowserHoleCutout = (
      hasHole: boolean,
      holeEls: readonly HTMLElement[],
      holeRects: readonly BoxRect[]
    ) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearBrowserHoleCutout();
        return;
      }

      const active = hasHole || holeRects.length > 0;
      browserHoleActive = active;

      if (active) {
        if (html.getAttribute('data-apogee-browser-hole-active') !== '1') {
          html.setAttribute('data-apogee-browser-hole-active', '1');
        }
      } else if (html.hasAttribute('data-apogee-browser-hole-active')) {
        html.removeAttribute('data-apogee-browser-hole-active');
      }

      const stageEl = doc.getElementById(STAGE_ID);
      if (stageEl) {
        const vw = Math.max(doc.defaultView?.innerWidth || 0, html.clientWidth || 0);
        const vh = Math.max(doc.defaultView?.innerHeight || 0, html.clientHeight || 0);
        const nextClip = active ? buildBrowserHoleCutoutClipPath(vw, vh, holeRects) : '';
        if (stageEl !== lastBrowserHoleStageEl || nextClip !== lastBrowserHoleClipPath) {
          if (nextClip) {
            stageEl.style.clipPath = nextClip;
          } else {
            stageEl.style.removeProperty('clip-path');
          }
          lastBrowserHoleStageEl = stageEl;
          lastBrowserHoleClipPath = nextClip;
        }
      } else if (!active) {
        lastBrowserHoleStageEl = null;
        lastBrowserHoleClipPath = null;
      }

      const connectedHoleEls = active
        ? holeEls.filter((el): el is HTMLElement => el.isConnected)
        : [];
      if (!sameElementList(observedBrowserHoleResizeEls, connectedHoleEls)) {
        detachBrowserHoleResizeObservers();
        if (connectedHoleEls.length > 0 && !signal.aborted) {
          const ac = new AbortController();
          browserHoleResizeAc = ac;
          observedBrowserHoleResizeEls = [...connectedHoleEls];
          for (const el of connectedHoleEls) {
            ctx.domHub.observeResize(
              el,
              () => {
                if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                scheduleBrowserHoleCutoutSync();
              },
              ac.signal
            );
          }
        }
      }
    };

    const scheduleBrowserHoleCutoutSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (browserHoleSyncQueued) return;
      browserHoleSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        browserHoleSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const hasHole = ctx.host.hasActiveBrowserHole();
        const holeEls = ctx.host.collectBrowserHoleElements();
        const holeRects = ctx.host.collectBrowserHoleRects();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          applyBrowserHoleCutout(hasHole, holeEls, holeRects);
        });
      });
    };

    const syncBrowserHoleActiveAttrImmediate = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      const active = ctx.host.hasActiveBrowserHole();
      browserHoleActive = active;
      if (active) {
        if (html.getAttribute('data-apogee-browser-hole-active') !== '1') {
          html.setAttribute('data-apogee-browser-hole-active', '1');
        }
      } else {
        if (html.hasAttribute('data-apogee-browser-hole-active')) {
          html.removeAttribute('data-apogee-browser-hole-active');
        }
        const stageEl = doc.getElementById(STAGE_ID) ?? lastBrowserHoleStageEl;
        if (stageEl) {
          stageEl.style.removeProperty('clip-path');
        }
        lastBrowserHoleClipPath = '';
      }
    };

    const applyImmediateFastTargets = (records: readonly MutationRecord[]) => {
      const fast = ctx.host.collectImmediateStageFastTargets(records);
      for (const el of fast.stageClear) {
        if (el.getAttribute('data-apogee-stage-clear') !== '1') {
          el.setAttribute('data-apogee-stage-clear', '1');
        }
        stampedStageClear.add(el);
      }
      for (const el of fast.noBgTransition) {
        if (el.getAttribute('data-apogee-no-bg-transition') !== '1') {
          el.setAttribute('data-apogee-no-bg-transition', '1');
        }
        stampedNoBgTransition.add(el);
      }
      for (const el of fast.backdropUnlock) {
        if (el.getAttribute('data-apogee-backdrop-unlock') !== '1') {
          el.setAttribute('data-apogee-backdrop-unlock', '1');
        }
        stampedBackdropUnlock.add(el);
      }
      for (const el of fast.regionBBodies) {
        if (el.getAttribute('data-apogee-region-b-body') !== '1') {
          el.setAttribute('data-apogee-region-b-body', '1');
        }
        stampedRegionBBodies.add(el);
      }
      for (const el of fast.composerOuters) {
        if (el.getAttribute('data-apogee-composer-outer') !== '1') {
          el.setAttribute('data-apogee-composer-outer', '1');
        }
        stampedComposerOuters.add(el);
      }
    };

    const updateComposerSnowOffset = (outer: HTMLElement | null, card: HTMLElement | null) => {
      if (!outer || !card || !outer.isConnected || !card.isConnected) return;
      const offsetTop = Math.max(0, Math.round(card.offsetTop || 0));
      const nextVal = `${offsetTop}px`;
      if (outer.style.getPropertyValue('--apogee-composer-card-offset-top') !== nextVal) {
        outer.style.setProperty('--apogee-composer-card-offset-top', nextVal);
      }
    };

    const applyComposerAdaptation = (partsList: readonly ComposerParts[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        clearComposerAdaptation();
        return;
      }

      const nextOuters = new Set<HTMLElement>();
      const nextFrosts: HTMLElement[] = [];
      const nextSnows: HTMLElement[] = [];
      const nextContextWrappers: HTMLElement[] = [];
      const resizeSet = new Set<HTMLElement>();

      activeComposerPairs.clear();

      for (const parts of partsList) {
        if (parts.outer) {
          nextOuters.add(parts.outer);
          if (parts.card) {
            activeComposerPairs.set(parts.outer, parts.card);
          }
          if (parts.outer.isConnected) resizeSet.add(parts.outer);
        }
        if (parts.card && parts.card.isConnected) {
          resizeSet.add(parts.card);
        }
        if (parts.frostOverlay) {
          nextFrosts.push(parts.frostOverlay);
        }
        if (parts.snowOverlay) {
          nextSnows.push(parts.snowOverlay);
        }
        if (parts.deviceProjectBarVisible && parts.deviceProjectWrapper) {
          nextContextWrappers.push(parts.deviceProjectWrapper);
          if (parts.deviceProjectWrapper.isConnected) {
            resizeSet.add(parts.deviceProjectWrapper);
          }
        }
      }

      for (const prev of Array.from(stampedComposerOuters)) {
        if (!nextOuters.has(prev)) {
          prev.removeAttribute('data-apogee-composer-outer');
          prev.style.removeProperty('--apogee-composer-card-offset-top');
          stampedComposerOuters.delete(prev);
        }
      }
      for (const outer of nextOuters) {
        if (outer.getAttribute('data-apogee-composer-outer') !== '1') {
          outer.setAttribute('data-apogee-composer-outer', '1');
        }
        stampedComposerOuters.add(outer);
      }

      syncAttrSet(stampedComposerFrosts, nextFrosts, 'data-apogee-composer-frost', true);
      syncAttrSet(stampedComposerSnows, nextSnows, 'data-apogee-composer-snow', true);
      syncAttrSet(
        stampedComposerContextWrappers,
        nextContextWrappers,
        'data-apogee-composer-context-wrapper',
        true
      );

      for (const [outer, card] of activeComposerPairs.entries()) {
        updateComposerSnowOffset(outer, card);
      }

      const resizeEls = Array.from(resizeSet);
      if (!sameElementList(observedComposerResizeEls, resizeEls)) {
        detachComposerResizeObservers();
        if (resizeEls.length > 0 && !signal.aborted) {
          const ac = new AbortController();
          composerResizeAc = ac;
          observedComposerResizeEls = [...resizeEls];
          for (const el of resizeEls) {
            ctx.domHub.observeResize(
              el,
              () => {
                if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                const updates: Array<readonly [HTMLElement, string]> = [];
                for (const [outer, card] of activeComposerPairs.entries()) {
                  if (!outer.isConnected || !card.isConnected) continue;
                  const offsetTop = Math.max(0, Math.round(card.offsetTop || 0));
                  const nextVal = `${offsetTop}px`;
                  if (outer.style.getPropertyValue('--apogee-composer-card-offset-top') !== nextVal) {
                    updates.push([outer, nextVal]);
                  }
                }
                if (updates.length > 0) {
                  ctx.domHub.scheduleWrite(() => {
                    if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                    for (const [outer, val] of updates) {
                      if (outer.isConnected) {
                        outer.style.setProperty('--apogee-composer-card-offset-top', val);
                      }
                    }
                  });
                } else if (activeComposerPairs.size === 0) {
                  const latestList = ctx.host.collectComposerParts();
                  ctx.domHub.scheduleWrite(() => {
                    if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                    for (const item of latestList) {
                      updateComposerSnowOffset(item.outer, item.card);
                    }
                  });
                }
              },
              ac.signal
            );
          }
        }
      }
    };

    const detachManagedSurface = (entry: ManagedPlane2Surface) => {
      try {
        entry.smoothHeight?.dispose();
      } catch {
        // Ignore already-disposed SmoothHeight handle.
      }
      try {
        entry.handle.dispose();
      } catch {
        // Ignore already-disposed handle.
      }
      entry.glassEl.removeAttribute('data-apogee-glass-attached');
      if (entry.plateEl) {
        entry.plateEl.remove();
        entry.hostEl.removeAttribute('data-apogee-glass-host');
        entry.hostEl.removeAttribute('data-apogee-glass-role');
        entry.hostEl.removeAttribute('data-apogee-leaf-host-static');
        entry.hostEl.removeAttribute('data-apogee-leaf-host-auto-z');
      } else {
        entry.hostEl.removeAttribute('data-apogee-glass-role');
      }
    };

    const detachAllPlane2Surfaces = () => {
      for (const entry of managedPlane2.values()) {
        detachManagedSurface(entry);
      }
      managedPlane2.clear();
    };

    const ensureRegionAElement = (): HTMLDivElement | null => {
      if (!doc.body) return null;
      if (!regionAEl) {
        regionAEl = doc.createElement('div');
        regionAEl.id = REGION_A_GLASS_ID;
        regionAEl.setAttribute('data-apogee-owned', '1');
        regionAEl.setAttribute('aria-hidden', 'true');
      }
      const stage = doc.getElementById(STAGE_ID);
      if (stage && stage.parentNode === doc.body) {
        if (regionAEl.previousSibling !== stage) {
          stage.after(regionAEl);
        }
      } else if (regionAEl.parentNode !== doc.body) {
        doc.body.prepend(regionAEl);
      }
      return regionAEl;
    };

    const disposeRegionAGlass = () => {
      if (regionAHandle) {
        try {
          regionAHandle.dispose();
        } catch {
          // Ignore already disposed handle.
        }
        regionAHandle = null;
      }
      if (regionAEl) {
        regionAEl.removeAttribute('data-apogee-glass-attached');
        regionAEl.remove();
        regionAEl = null;
      }
      lastRegionAFrame = null;
    };

    const syncRegionAGlass = (frame: RegionAFrame | null) => {
      const engine = ensureSoftGlassEngine();
      if (!engine || !frame || (frame.sidebarWidth <= 0 && frame.titlebarHeight <= 0)) {
        disposeRegionAGlass();
        return;
      }

      const el = ensureRegionAElement();
      if (!el) return;

      const frameChanged = !sameRegionAFrame(lastRegionAFrame, frame);
      if (!frameChanged && regionAHandle) {
        return;
      }
      lastRegionAFrame = frame;

      let shape: SoftGlassShape;
      let targetW: number;
      let targetH: number;
      if (frame.sidebarWidth > 0 && frame.titlebarHeight > 0) {
        el.style.top = '0px';
        el.style.left = '0px';
        el.style.right = '0px';
        el.style.bottom = '0px';
        el.style.width = `${frame.viewportWidth}px`;
        el.style.height = `${frame.viewportHeight}px`;
        targetW = frame.viewportWidth;
        targetH = frame.viewportHeight;
        shape = {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: frame.sidebarWidth,
          armHeight: frame.titlebarHeight,
          innerCornerRadius: frame.innerCornerRadius,
          openEdges: { top: true, right: true, bottom: true, left: true },
        };
      } else if (frame.titlebarHeight > 0) {
        // Sidebar closed: collapse cleanly to a top-bar rect with glass edge strictly on bottom.
        el.style.top = '0px';
        el.style.left = '0px';
        el.style.right = '0px';
        el.style.bottom = 'auto';
        el.style.width = `${frame.viewportWidth}px`;
        el.style.height = `${frame.titlebarHeight}px`;
        targetW = frame.viewportWidth;
        targetH = frame.titlebarHeight;
        shape = {
          kind: 'rect',
          openEdges: { top: true, right: true, left: true },
        };
      } else {
        // Titlebar absent but sidebar present: left-bar rect fallback with glass edge strictly on right.
        el.style.top = '0px';
        el.style.left = '0px';
        el.style.right = 'auto';
        el.style.bottom = '0px';
        el.style.width = `${frame.sidebarWidth}px`;
        el.style.height = `${frame.viewportHeight}px`;
        targetW = frame.sidebarWidth;
        targetH = frame.viewportHeight;
        shape = {
          kind: 'rect',
          openEdges: { top: true, bottom: true, left: true },
        };
      }

      if (!regionAHandle) {
        if (hasSoftGlassAncestor(el)) return;
        el.setAttribute('data-apogee-glass-attached', '1');
        regionAHandle = engine.attachSurface(el, {
          shape,
          params: { cornerRadius: 0, squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE },
          skipFilterSdfClip: true,
          viewportCulling: false,
          pointLightLayer: 'root-underlay',
          label: 'region-a',
        });
        engine.notifySurfaceOrderChanged();
      } else {
        // Parametric zero-PNG in-place update when open l-panel/single-edge structure is unchanged;
        // atomic rebuild automatically when shape kind flips (e.g. l-panel <-> collapsed topbar).
        regionAHandle.updateGeometry({
          shape,
          width: targetW,
          height: targetH,
        });
      }
    };

    const reconcilePlane2SoftGlass = (targets: readonly SoftGlassTargetDescriptor[]) => {
      const engine = ensureSoftGlassEngine();
      if (!engine) {
        detachAllPlane2Surfaces();
        return;
      }

      const nextByHost = new Map<HTMLElement, SoftGlassTargetDescriptor>();
      for (const target of targets) {
        nextByHost.set(target.element, target);
      }

      let topologyChanged = false;

      // 1. Detach removed, disconnected, or mode-changed surfaces
      for (const [hostEl, entry] of Array.from(managedPlane2.entries())) {
        const next = nextByHost.get(hostEl);
        const nextSmoothAllowed = Boolean(next && !next.disableSmoothHeight);
        if (
          !next ||
          !hostEl.isConnected ||
          next.mountMode !== entry.mountMode ||
          next.role !== entry.role ||
          nextSmoothAllowed !== entry.smoothHeightAllowed ||
          (entry.plateEl && !entry.plateEl.isConnected)
        ) {
          detachManagedSurface(entry);
          managedPlane2.delete(hostEl);
          topologyChanged = true;
        }
      }

      // 2. Attach new surfaces (strictly enforcing runtime ancestor anti-nesting guard)
      for (const target of targets) {
        const existing = managedPlane2.get(target.element);
        if (existing) {
          if (Math.abs(existing.radiusPx - target.radiusPx) >= 0.5) {
            existing.radiusPx = target.radiusPx;
            existing.handle.updateParams({ cornerRadius: target.radiusPx });
          }
          continue;
        }

        if (target.mountMode === 'leaf-plate') {
          const allowsChildSubmenus = target.role === 'menu' || target.role === 'popover';
          if (
            hasSoftGlassAncestor(target.element) ||
            (!allowsChildSubmenus && hasSoftGlassDescendant(target.element))
          ) {
            continue;
          }
          const cs = doc.defaultView?.getComputedStyle(target.element);
          const isStatic = !cs || cs.position === '' || cs.position === 'static';
          const isAutoZ = !cs || cs.zIndex === '' || cs.zIndex === 'auto';
          target.element.setAttribute('data-apogee-glass-host', 'leaf-plate');
          target.element.setAttribute('data-apogee-glass-role', target.role);
          if (isStatic) {
            target.element.setAttribute('data-apogee-leaf-host-static', '1');
          } else {
            target.element.removeAttribute('data-apogee-leaf-host-static');
          }
          if (isAutoZ) {
            target.element.setAttribute('data-apogee-leaf-host-auto-z', '1');
          } else {
            target.element.removeAttribute('data-apogee-leaf-host-auto-z');
          }

          const plate = doc.createElement('div');
          plate.setAttribute('data-apogee-owned', '1');
          plate.setAttribute('data-apogee-glass-plate', '1');
          target.element.prepend(plate);

          plate.setAttribute('data-apogee-glass-attached', '1');
          const isBubble = target.role === 'user-bubble';
          const handle = engine.attachSurface(plate, {
            shape: { kind: 'rect' },
            params: {
              cornerRadius: target.radiusPx,
              squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            },
            viewportCulling: isBubble,
            sizeQuantization: 4,
            pointLightLayer: 'local-underlay',
            label: target.role,
          });
          let smoothHeight: SmoothHeightHandle | null = null;
          const smoothHeightAllowed = !target.disableSmoothHeight;
          if (
            smoothHeightAllowed &&
            (target.role === 'composer' ||
              target.role === 'menu' ||
              target.role === 'popover' ||
              target.role === 'overview')
          ) {
            const effectiveTier: MotionTier = resolveEffectiveMotionTier(
              latestCfg.theme.motion,
              doc.defaultView
            );
            smoothHeight = attachSmoothHeight(target.element, {
              perceptualMs: target.role === 'overview' ? 225 : SPRING_PRESETS.morph.perceptualMs,
              clipMode: target.role === 'composer' ? 'composer-flex' : 'overflow-clip',
              motionTier: effectiveTier,
              disabled: effectiveTier !== 'precision',
              onAnimationStateChange: (animating) => {
                if (!animating) {
                  const settledW = plate.offsetWidth || target.element.offsetWidth;
                  const settledH = plate.offsetHeight || target.element.offsetHeight;
                  if (settledW >= 2 && settledH >= 2) {
                    handle.updateGeometry({ width: settledW, height: settledH });
                  }
                  if (!signal.aborted && latestCfg.wallpaper.enabled) {
                    softGlassEngine?.notifySurfacePositionChanged();
                  }
                }
              },
            });
          }
          managedPlane2.set(target.element, {
            hostEl: target.element,
            glassEl: plate,
            plateEl: plate,
            role: target.role,
            mountMode: 'leaf-plate',
            smoothHeightAllowed,
            radiusPx: target.radiusPx,
            handle,
            smoothHeight,
          });
          topologyChanged = true;
        } else {
          // Runtime ancestor + descendant anti-nesting guard for direct surfaces
          if (hasSoftGlassAncestor(target.element) || hasSoftGlassDescendant(target.element)) {
            continue;
          }
          target.element.setAttribute('data-apogee-glass-role', target.role);
          target.element.setAttribute('data-apogee-glass-attached', '1');

          const isBubble = target.role === 'user-bubble';
          const handle = engine.attachSurface(target.element, {
            shape: { kind: 'rect' },
            params: {
              cornerRadius: target.radiusPx,
              squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            },
            viewportCulling: isBubble,
            sizeQuantization: 4,
            label: target.role,
          });
          managedPlane2.set(target.element, {
            hostEl: target.element,
            glassEl: target.element,
            plateEl: null,
            role: target.role,
            mountMode: 'direct',
            smoothHeightAllowed: !target.disableSmoothHeight,
            radiusPx: target.radiusPx,
            handle,
            smoothHeight: null,
          });
          topologyChanged = true;
        }
      }

      if (topologyChanged) {
        engine.notifySurfaceOrderChanged();
      }
    };

    const clearPopupFadeSettle = (entry: ManagedPopupFadeHost) => {
      if (entry.timerId !== null) {
        clearTimeout(entry.timerId);
        entry.timerId = null;
      }
      if (entry.settleAc) {
        entry.settleAc.abort();
        entry.settleAc = null;
      }
    };

    const detachPopupFadeHost = (entry: ManagedPopupFadeHost) => {
      clearPopupFadeSettle(entry);
      entry.element.removeAttribute('data-apogee-popup-fade-host');
      entry.element.removeAttribute('data-apogee-popup-timing');
      entry.element.removeAttribute('data-apogee-popup-side');
      entry.element.removeAttribute('data-apogee-popup-motion');
      entry.element.removeAttribute('data-apogee-popup-phase');
    };

    const detachAllPopupFadeHosts = () => {
      for (const entry of managedPopupFadeHosts.values()) {
        detachPopupFadeHost(entry);
      }
      managedPopupFadeHosts.clear();
    };

    const applyPopupPhaseTransition = (
      entry: ManagedPopupFadeHost,
      el: HTMLElement,
      rawPhase: 'starting' | 'ending' | 'steady',
      instant: boolean,
      timing: 'overview' | 'overlay',
      mode: 'self' | 'ancestor',
      effectiveMotion: MotionTier
    ) => {
      if (instant || effectiveMotion === 'off') {
        clearPopupFadeSettle(entry);
        entry.phase = 'steady';
        if (el.hasAttribute('data-apogee-popup-phase')) {
          el.removeAttribute('data-apogee-popup-phase');
        }
        return;
      }

      if (rawPhase === 'starting') {
        clearPopupFadeSettle(entry);
        entry.phase = 'starting';
        if (el.getAttribute('data-apogee-popup-phase') !== 'starting') {
          el.setAttribute('data-apogee-popup-phase', 'starting');
        }
        return;
      }

      if (rawPhase === 'ending') {
        clearPopupFadeSettle(entry);
        entry.phase = 'ending';
        if (el.getAttribute('data-apogee-popup-phase') !== 'ending') {
          el.setAttribute('data-apogee-popup-phase', 'ending');
        }
        return;
      }

      // rawPhase === 'steady'
      if (entry.phase === 'starting') {
        clearPopupFadeSettle(entry);
        entry.phase = 'entering';
        el.setAttribute('data-apogee-popup-phase', 'entering');

        const activeEntry = entry;
        const settle = () => {
          if (managedPopupFadeHosts.get(el) !== activeEntry) return;
          clearPopupFadeSettle(activeEntry);
          if (activeEntry.phase !== 'entering') return;
          activeEntry.phase = 'steady';
          if (el.isConnected && el.getAttribute('data-apogee-popup-phase') === 'entering') {
            el.removeAttribute('data-apogee-popup-phase');
          }
          if (!signal.aborted && latestCfg.wallpaper.enabled) {
            softGlassEngine?.notifySurfacePositionChanged();
          }
        };

        const settleAc = new AbortController();
        activeEntry.settleAc = settleAc;
        el.addEventListener(
          'transitionend',
          (ev: Event) => {
            const prop = (ev as TransitionEvent).propertyName;
            const isHostTransform = ev.target === el && (!prop || prop === 'transform');
            const isPlateOpacity =
              ev.target instanceof Element &&
              ev.target.getAttribute('data-apogee-glass-plate') === '1' &&
              (!prop || prop === 'opacity') &&
              (mode === 'self'
                ? ev.target.parentElement === el
                : ev.target.closest('[data-apogee-popup-fade-host]') === el);
            if (isHostTransform || isPlateOpacity) {
              settle();
            }
          },
          { passive: true, signal: settleAc.signal }
        );
        const fallbackMs =
          effectiveMotion === 'reduced'
            ? 160
            : timing === 'overview'
              ? SPRING_PRESETS.smooth.durationMs + 40
              : SPRING_PRESETS.snappy.durationMs + 40;
        activeEntry.timerId = setTimeout(settle, fallbackMs);

        // Kick point-light out of any Frame-0 `starting` effectiveOpacity=0 cache immediately.
        softGlassEngine?.notifySurfacePositionChanged();
      } else if (entry.phase !== 'entering') {
        clearPopupFadeSettle(entry);
        entry.phase = 'steady';
        if (el.hasAttribute('data-apogee-popup-phase')) {
          el.removeAttribute('data-apogee-popup-phase');
        }
      }
    };

    /**
     * Zero-reflow pre-sync of already-tracked popup fade hosts BEFORE any `getBoundingClientRect()`
     * or `getComputedStyle()` call can force a Blink style recalc. Prevents transient mismatch
     * between Base UI `data-starting-style` / `data-ending-style` / `data-instant` mutations and
     * `data-apogee-popup-phase` from cancelling transitions mid-microtask.
     */
    const preSyncTrackedPopupPhases = () => {
      if (managedPopupFadeHosts.size === 0) return;
      const effectiveMotion = resolveEffectiveMotionTier(latestCfg.theme.motion, doc.defaultView);
      const hasTruthy = (el: Element, attr: string): boolean =>
        el.hasAttribute(attr) && el.getAttribute(attr) !== 'false';
      for (const [el, entry] of managedPopupFadeHosts.entries()) {
        if (!el.isConnected) continue;
        const instant = hasTruthy(el, 'data-instant');
        const reopening =
          hasTruthy(el, 'data-open') &&
          !hasTruthy(el, 'data-closed') &&
          hasTruthy(el, 'data-ending-style') &&
          el.getAttribute('data-state') !== 'closed';
        const parent = el.parentElement;
        const parentIsOpenPositioner =
          parent !== null &&
          parent.getAttribute('role') === 'presentation' &&
          hasTruthy(parent, 'data-open') &&
          !hasTruthy(parent, 'data-closed') &&
          parent.getAttribute('data-state') !== 'closed';
        const parentRawOp = parentIsOpenPositioner ? (parent!.style.opacity?.trim() ?? '') : '';
        const parentOp = parentRawOp ? Number.parseFloat(parentRawOp) : Number.NaN;
        const prePosition =
          el.getAttribute('data-open') !== 'false' &&
          !hasTruthy(el, 'data-closed') &&
          el.getAttribute('data-state') !== 'closed' &&
          parentIsOpenPositioner &&
          Number.isFinite(parentOp) &&
          parentOp <= 0.005;
        const rawPhase: 'starting' | 'ending' | 'steady' =
          hasTruthy(el, 'data-starting-style') || reopening || prePosition
            ? 'starting'
            : hasTruthy(el, 'data-ending-style')
              ? 'ending'
              : 'steady';
        const timing: 'overview' | 'overlay' =
          el.getAttribute('data-apogee-popup-timing') === 'overview' ? 'overview' : 'overlay';
        const mode: 'self' | 'ancestor' =
          el.getAttribute('data-apogee-popup-fade-host') === 'ancestor' ? 'ancestor' : 'self';
        applyPopupPhaseTransition(entry, el, rawPhase, instant, timing, mode, effectiveMotion);
      }
    };

    const syncPopupFadeHosts = (descriptors: readonly PopupFadeHostDescriptor[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) {
        detachAllPopupFadeHosts();
        return;
      }

      const nextByEl = new Map<HTMLElement, PopupFadeHostDescriptor>();
      for (const desc of descriptors) {
        nextByEl.set(desc.element, desc);
      }

      for (const [el, entry] of Array.from(managedPopupFadeHosts.entries())) {
        if (!nextByEl.has(el) || !el.isConnected) {
          detachPopupFadeHost(entry);
          managedPopupFadeHosts.delete(el);
        }
      }

      const effectiveMotion = resolveEffectiveMotionTier(latestCfg.theme.motion, doc.defaultView);

      for (const desc of descriptors) {
        const el = desc.element;
        if (!el.isConnected) continue;

        if (el.getAttribute('data-apogee-popup-fade-host') !== desc.mode) {
          el.setAttribute('data-apogee-popup-fade-host', desc.mode);
        }
        if (el.getAttribute('data-apogee-popup-timing') !== desc.timing) {
          el.setAttribute('data-apogee-popup-timing', desc.timing);
        }
        if (el.getAttribute('data-apogee-popup-side') !== desc.side) {
          el.setAttribute('data-apogee-popup-side', desc.side);
        }
        const canUpgradeMotion =
          !desc.hasInlinePositionTransform && (desc.mode === 'self' || desc.timing === 'overview');
        if (canUpgradeMotion) {
          if (el.getAttribute('data-apogee-popup-motion') !== '1') {
            el.setAttribute('data-apogee-popup-motion', '1');
          }
        } else if (el.hasAttribute('data-apogee-popup-motion')) {
          el.removeAttribute('data-apogee-popup-motion');
        }

        let entry = managedPopupFadeHosts.get(el);
        if (!entry) {
          entry = {
            element: el,
            phase: 'steady',
            timerId: null,
            settleAc: null,
          };
          managedPopupFadeHosts.set(el, entry);
        }

        applyPopupPhaseTransition(
          entry,
          el,
          desc.phase,
          desc.instant,
          desc.timing,
          desc.mode,
          effectiveMotion
        );
      }
    };

    const syncPopupsNow = () => {
      if (
        signal.aborted ||
        ctx.surfaceRole !== 'primary' ||
        !latestCfg.wallpaper.enabled ||
        isSyncingPopupsNow
      ) {
        return;
      }
      isSyncingPopupsNow = true;
      try {
        // Mirror phase transitions on already-tracked hosts BEFORE any layout/style reads below
        // so forced style recalculation never starts a mismatched transition.
        preSyncTrackedPopupPhases();
        const targets = ctx.host.collectSoftGlassTargets();
        const fadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        const engine = ensureSoftGlassEngine();
        reconcilePlane2SoftGlass(targets);
        syncPopupFadeHosts(fadeHosts);
        if (engine) {
          engine.setPointLightOccluderRects(occluders);
          engine.notifySurfacePositionChanged();
        }
      } finally {
        isSyncingPopupsNow = false;
      }
    };

    const teardownSoftGlassPipeline = () => {
      detachRegionAResizeObservers();
      detachAuxSplitResizeObservers();
      detachComposerResizeObservers();
      detachPortalObservers();
      clearBrowserHoleCutout();
      clearComposerAdaptation();
      detachAllPopupFadeHosts();
      detachAllPlane2Surfaces();
      disposeRegionAGlass();

      syncAttrSet(stampedStageClear, [], 'data-apogee-stage-clear', false);
      syncAttrSet(stampedNoBgTransition, [], 'data-apogee-no-bg-transition', false);
      syncAttrSet(stampedScrimClear, [], 'data-apogee-scrim-clear', false);
      syncAttrSet(stampedRegionBShells, [], 'data-apogee-region-b-shell', false);
      syncAttrSet(stampedRegionBBodies, [], 'data-apogee-region-b-body', false);
      syncAttrSet(stampedSidePanelDividers, [], 'data-apogee-side-panel-divider', false);
      syncAttrSet(stampedBackdropUnlock, [], 'data-apogee-backdrop-unlock', false);
      syncAttrSet(stampedSidebarAccents, [], 'data-apogee-sidebar-accent', false);
      syncAttrSet(stampedRowMaskClear, [], 'data-apogee-row-mask-clear', false);

      detachPointerSub();
      if (ownsEngineRef) {
        ownsEngineRef = false;
        softGlassEngine = null;
        lastPointLightPatchKey = null;
        releaseSharedSoftGlassEngine(doc);
      } else {
        softGlassEngine = null;
        lastPointLightPatchKey = null;
      }
    };

    const scheduleRegionAGeometrySync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (regionAGeomSyncQueued) return;
      regionAGeomSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        regionAGeomSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const regionAFrame = ctx.host.measureRegionAFrame();
        const syncHole = browserHoleActive;
        const hasHole = syncHole ? ctx.host.hasActiveBrowserHole() : false;
        const holeEls = syncHole ? ctx.host.collectBrowserHoleElements() : [];
        const holeRects = syncHole ? ctx.host.collectBrowserHoleRects() : [];
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          syncRegionAGlass(regionAFrame);
          if (syncHole) {
            applyBrowserHoleCutout(hasHole, holeEls, holeRects);
          }
          softGlassEngine?.notifySurfacePositionChanged();
        });
      });
    };

    const bindRegionAResizeObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted || !latestCfg.wallpaper.enabled) {
        detachRegionAResizeObservers();
        detachAuxSplitResizeObservers();
        return;
      }
      const candidates = ctx.host
        .getRegionAResizeTargets()
        .filter((el): el is HTMLElement => el.isConnected);
      if (!sameElementList(observedRegionAResizeEls, candidates)) {
        detachRegionAResizeObservers();
        if (candidates.length > 0) {
          const ac = new AbortController();
          regionAResizeAc = ac;
          observedRegionAResizeEls = [...candidates];
          for (const el of candidates) {
            ctx.domHub.observeResize(
              el,
              () => {
                if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                scheduleRegionAGeometrySync();
              },
              ac.signal
            );
            const onLayoutTransitionSettled = (ev: Event) => {
              if (ev.target !== el || signal.aborted || !latestCfg.wallpaper.enabled) return;
              scheduleRegionAGeometrySync();
              schedulePrimarySync();
            };
            el.addEventListener('transitionend', onLayoutTransitionSettled, {
              passive: true,
              signal: ac.signal,
            });
            el.addEventListener('transitioncancel', onLayoutTransitionSettled, {
              passive: true,
              signal: ac.signal,
            });
          }
        }
      }

      // Right auxiliary split resizes never alter Region A or DOM topology; notify point-light
      // positions only (eliminates full 12-collector DOM scans on every drag frame).
      const auxCandidates = ctx.host
        .getAuxSplitResizeTargets()
        .filter((el): el is HTMLElement => el.isConnected);
      if (!sameElementList(observedAuxSplitResizeEls, auxCandidates)) {
        detachAuxSplitResizeObservers();
        if (auxCandidates.length > 0) {
          const ac = new AbortController();
          auxSplitResizeAc = ac;
          observedAuxSplitResizeEls = [...auxCandidates];
          const scheduleAuxPosSync = () => {
            if (signal.aborted || !latestCfg.wallpaper.enabled || auxPosSyncQueued) return;
            auxPosSyncQueued = true;
            ctx.domHub.scheduleRead(() => {
              auxPosSyncQueued = false;
              if (signal.aborted || !latestCfg.wallpaper.enabled) return;
              softGlassEngine?.notifySurfacePositionChanged();
              if (browserHoleActive) {
                scheduleBrowserHoleCutoutSync();
              }
            });
          };
          for (const el of auxCandidates) {
            ctx.domHub.observeResize(el, scheduleAuxPosSync, ac.signal);
            const onAuxTransitionSettled = (ev: Event) => {
              if (ev.target !== el) return;
              scheduleAuxPosSync();
            };
            el.addEventListener('transitionend', onAuxTransitionSettled, {
              passive: true,
              signal: ac.signal,
            });
            el.addEventListener('transitioncancel', onAuxTransitionSettled, {
              passive: true,
              signal: ac.signal,
            });
          }
        }
      }
    };

    const schedulePortalSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (portalSyncQueued) return;
      portalSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        portalSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const targets = ctx.host.collectSoftGlassTargets();
        const fadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          reconcilePlane2SoftGlass(targets);
          syncPopupFadeHosts(fadeHosts);
          softGlassEngine?.setPointLightOccluderRects(occluders);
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
            attributeFilter: [
              'data-open',
              'data-closed',
              'data-starting-style',
              'data-ending-style',
              'data-instant',
              'data-layout',
              'data-cards-overlay',
              'data-state',
              'hidden',
              'aria-expanded',
              'style',
            ],
          },
          (records) => {
            if (signal.aborted || !latestCfg.wallpaper.enabled) return;
            const relevantRecords: MutationRecord[] = [];
            for (const rec of records) {
              if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
                continue;
              }
              if (isOwnedOnlyChildListMutation(rec)) continue;
              relevantRecords.push(rec);
            }
            if (relevantRecords.length === 0) return;
            // Synchronously reconcile popup mounts/transitions in the microtask BEFORE Chromium's
            // first paint; defer unrelated portal noise (e.g. tooltip style moves) to rAF.
            if (ctx.host.hasPopupMutation(relevantRecords)) {
              syncPopupsNow();
            } else {
              schedulePortalSync();
            }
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
            attributeFilter: [
              'data-sidebar-closed',
              'data-side-panel-docked',
              'data-side-panel-maximized',
              'data-has-browser-hole',
              'data-browser-hole',
              'data-layout',
              'data-cards-overlay',
              'data-starting-style',
              'data-ending-style',
              'data-instant',
              'data-open',
              'data-closed',
              'data-selected',
              'data-active',
              'data-visible',
              'aria-current',
              'aria-selected',
              'hidden',
              'data-state',
            ],
          },
          (records) => {
            if (signal.aborted || !latestCfg.wallpaper.enabled) return;
            const relevantRecords: MutationRecord[] = [];
            let hasChildList = false;
            let hasBrowserHoleAttr = false;
            for (const rec of records) {
              if (rec.target instanceof HTMLElement && rec.target.closest('[data-apogee-owned="1"]')) {
                continue;
              }
              if (isOwnedOnlyChildListMutation(rec)) continue;
              if (ctx.host.isStreamingTextMutationTarget(rec.target)) continue;
              relevantRecords.push(rec);
              if (rec.type === 'childList') hasChildList = true;
              if (
                rec.type === 'attributes' &&
                (rec.attributeName === 'data-has-browser-hole' ||
                  rec.attributeName === 'data-browser-hole')
              ) {
                hasBrowserHoleAttr = true;
              }
            }
            if (relevantRecords.length === 0) return;
            if (hasChildList) ctx.host.invalidateCache();
            // Zero-reflow synchronous microtask pre-stamp BEFORE Chromium First Paint:
            // prevents 1-2 frame opaque black flashes & 150ms `transition-colors` black fades
            // on newly mounted conversation views, Forked banners, sidecar slots, browser panes,
            // and composers.
            applyImmediateFastTargets(relevantRecords);
            if (hasBrowserHoleAttr) {
              syncBrowserHoleActiveAttrImmediate();
              scheduleBrowserHoleCutoutSync();
            }
            if (ctx.host.hasPopupMutation(relevantRecords)) {
              syncPopupsNow();
            }
            schedulePrimarySync();
          },
          ac.signal
        );
      }
    };

    const syncSurfaceBindings = () => {
      const nextSurfaces = new Map<HTMLElement, string>();
      for (const [slotId, surfaceTag] of SURFACE_BINDINGS) {
        for (const el of ctx.host.getAllSlots(slotId)) {
          if (!nextSurfaces.has(el)) {
            nextSurfaces.set(el, surfaceTag);
          }
        }
      }
      for (const prev of Array.from(stampedSurfaces)) {
        if (!nextSurfaces.has(prev)) {
          prev.removeAttribute('data-apogee-surface');
          stampedSurfaces.delete(prev);
        }
      }
      for (const [el, surfaceTag] of nextSurfaces) {
        if (el.getAttribute('data-apogee-surface') !== surfaceTag) {
          el.setAttribute('data-apogee-surface', surfaceTag);
        }
        stampedSurfaces.add(el);
      }
    };

    // Sub-panel iframes (e.g. background Swarm tabs) have `display: none` where Chromium suspends
    // `requestAnimationFrame()` indefinitely (`0 Hz`). Coalesce via microtask instead of rAF so
    // transparentization completes BEFORE the iframe ever becomes visible (0ms first-frame flash).
    const scheduleSubPanelSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !latestCfg.wallpaper.enabled) return;
      if (subPanelSyncQueued) return;
      subPanelSyncQueued = true;

      queueMicrotask(() => {
        subPanelSyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('sub-panel');
        syncAttrSet(stampedStageClear, clearTargets, 'data-apogee-stage-clear', true);
      });
    };

    const schedulePrimarySync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !latestCfg.wallpaper.enabled) return;
      if (primarySyncQueued) return;
      primarySyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        primarySyncQueued = false;
        if (signal.aborted || !latestCfg.wallpaper.enabled) return;

        const hostScheme = ctx.host.detectHostColorScheme();
        const resolved = resolvePalette(latestCfg, hostScheme, latestAdaptive);
        const regionAFrame = ctx.host.measureRegionAFrame();
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('primary');
        const noBgTransitionTargets = ctx.host.collectStageNoBgTransitionTargets();
        const scrimTargets = ctx.host.collectStageScrimOverlays();
        const regionBTargets = ctx.host.collectRegionBBorderTargets();
        const unlockScrollers = ctx.host.collectBackdropUnlockScrollers();
        const composerPartsList = ctx.host.collectComposerParts();
        const sidebarTargets = ctx.host.collectSidebarAccentHighlights();
        const softGlassTargets = ctx.host.collectSoftGlassTargets();
        const popupFadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        const hasBrowserHole = ctx.host.hasActiveBrowserHole();
        const browserHoleEls = ctx.host.collectBrowserHoleElements();
        const browserHoleRects = ctx.host.collectBrowserHoleRects();

        bindRegionAResizeObservers();
        bindLayoutObservers();
        bindPortalObservers();

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !latestCfg.wallpaper.enabled) return;
          const engine = ensureSoftGlassEngine();
          syncSurfaceBindings();
          syncAttrSet(stampedStageClear, clearTargets, 'data-apogee-stage-clear', true);
          syncAttrSet(stampedNoBgTransition, noBgTransitionTargets, 'data-apogee-no-bg-transition', true);
          syncAttrSet(stampedScrimClear, scrimTargets, 'data-apogee-scrim-clear', true);
          syncAttrSet(stampedRegionBShells, regionBTargets.insetShells, 'data-apogee-region-b-shell', true);
          syncAttrSet(stampedRegionBBodies, regionBTargets.bodies, 'data-apogee-region-b-body', true);
          syncAttrSet(
            stampedSidePanelDividers,
            regionBTargets.sidePanelDividers ?? [],
            'data-apogee-side-panel-divider',
            true
          );
          syncAttrSet(stampedBackdropUnlock, unlockScrollers, 'data-apogee-backdrop-unlock', true);
          syncAttrSet(stampedSidebarAccents, sidebarTargets.accents, 'data-apogee-sidebar-accent', true);
          syncAttrSet(stampedRowMaskClear, sidebarTargets.rowMasks, 'data-apogee-row-mask-clear', true);
          applyBrowserHoleCutout(hasBrowserHole, browserHoleEls, browserHoleRects);
          applyComposerAdaptation(composerPartsList);
          syncRegionAGlass(regionAFrame);
          reconcilePlane2SoftGlass(softGlassTargets);
          syncPopupFadeHosts(popupFadeHosts);
          if (engine) {
            syncEnginePointLight(resolved);
            engine.setPointLightOccluderRects(occluders);
            engine.notifySurfacePositionChanged();
          }
        });
      });
    };

    const applyRootTokens = (
      targetDoc: Document,
      cfg: ApogeeConfig,
      resolved: ResolvedPalette,
      surfaceRole: string,
      stageActive: boolean
    ) => {
      const root = targetDoc.documentElement;
      if (!root) return;

      const setAttrIfChanged = (name: string, value: string) => {
        if (root.getAttribute(name) !== value) {
          root.setAttribute(name, value);
        }
      };
      const removeAttrIfPresent = (name: string) => {
        if (root.hasAttribute(name)) {
          root.removeAttribute(name);
        }
      };
      const setPropIfChanged = (prop: string, value: string) => {
        if (root.style.getPropertyValue(prop) !== value) {
          root.style.setProperty(prop, value);
        }
      };

      setAttrIfChanged('data-apogee-active', '1');
      setAttrIfChanged('data-apogee-palette', resolved.kind === 'adaptive' ? 'auto' : resolved.id);
      setAttrIfChanged('data-apogee-scheme', resolved.scheme);
      setAttrIfChanged('data-apogee-surface-role', surfaceRole);
      setAttrIfChanged(
        'data-apogee-motion',
        resolveEffectiveMotionTier(cfg.theme.motion, targetDoc.defaultView)
      );

      if (stageActive) {
        setAttrIfChanged('data-apogee-stage-active', '1');
      } else {
        removeAttrIfPresent('data-apogee-stage-active');
      }

      if (surfaceRole === 'sub-panel' && cfg.wallpaper.enabled) {
        setAttrIfChanged('data-apogee-stage-passthrough', '1');
      } else {
        removeAttrIfPresent('data-apogee-stage-passthrough');
      }

      // Apply or clear discrete OKLCH adaptive tokens (never animated via @property).
      if (resolved.kind === 'adaptive') {
        const t = resolved.tokens;
        setPropIfChanged('--apogee-zone-a', t.zoneA);
        setPropIfChanged('--apogee-zone-b', t.zoneB);
        setPropIfChanged('--apogee-bg-elevated', t.elevated);
        setPropIfChanged('--apogee-ink', t.ink);
        setPropIfChanged('--apogee-ink-muted', t.inkMuted);
        setPropIfChanged('--apogee-accent', t.accent);
        setPropIfChanged('--apogee-on-accent', t.onAccent);
        setPropIfChanged('--apogee-accent-soft', t.accentSoft);
        setPropIfChanged('--apogee-hairline', t.hairline);
        setPropIfChanged('--apogee-hairline-strong', t.hairlineStrong);
        setPropIfChanged(
          '--apogee-top-sheen',
          resolved.scheme === 'light' ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.06)'
        );
        setPropIfChanged('--apogee-gradient-start', t.gradientStart);
        setPropIfChanged('--apogee-gradient-end', t.gradientEnd);
      } else {
        for (const prop of ADAPTIVE_CSS_PROPS) {
          if (root.style.getPropertyValue(prop) !== '') {
            root.style.removeProperty(prop);
          }
        }
      }

      // Platform-aware VF typography custom properties
      setPropIfChanged(
        '--apogee-font-sans',
        buildFontSansStack(cfg.typography.preferVfCjk, isMacPlatform())
      );
      setPropIfChanged('--apogee-font-mono', buildFontMonoStack(cfg.typography.monoFamily));
    };

    const clearRootTokens = (targetDoc: Document) => {
      const root = targetDoc.documentElement;
      if (!root) return;
      root.removeAttribute('data-apogee-active');
      root.removeAttribute('data-apogee-palette');
      root.removeAttribute('data-apogee-scheme');
      root.removeAttribute('data-apogee-surface-role');
      root.removeAttribute('data-apogee-motion');
      root.removeAttribute('data-apogee-stage-active');
      root.removeAttribute('data-apogee-stage-passthrough');
      if (ctx.surfaceRole === 'primary') {
        root.removeAttribute('data-apogee-browser-hole-active');
      }
      for (const prop of ADAPTIVE_CSS_PROPS) {
        root.style.removeProperty(prop);
      }
      root.style.removeProperty('--apogee-font-sans');
      root.style.removeProperty('--apogee-font-mono');
    };

    const applyVisualTargets = (cfg: ApogeeConfig, activity: ActivityState = latestActivity) => {
      latestCfg = cfg;
      latestActivity = activity;

      if (cfg.typography.useLocalFonts && ctx.surfaceRole === 'primary') {
        void ctx.fontLoader.loadAll();
      }

      const runWrite = () => {
        if (signal.aborted) return;
        const hostScheme = ctx.host.detectHostColorScheme();
        const resolved = resolvePalette(cfg, hostScheme, latestAdaptive);
        const stageActive = ctx.surfaceRole === 'primary' && cfg.wallpaper.enabled;

        applyRootTokens(doc, cfg, resolved, ctx.surfaceRole, stageActive);
        syncSurfaceBindings();

        if (stageActive) {
          ensureSoftGlassEngine();
          syncEnginePointLight(resolved);
          const effectiveTier = resolveEffectiveMotionTier(cfg.theme.motion, doc.defaultView);
          for (const entry of managedPlane2.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          schedulePrimarySync();
        } else if (ctx.surfaceRole === 'sub-panel' && cfg.wallpaper.enabled) {
          teardownSoftGlassPipeline();
          syncAttrSet(
            stampedStageClear,
            ctx.host.collectCanvasBackdropClearTargets('sub-panel'),
            'data-apogee-stage-clear',
            true
          );
        } else {
          teardownSoftGlassPipeline();
        }

        // Mirror lightweight palette + typography into accessible same-origin embedded iframes.
        for (const subDoc of ctx.host.discoverSameOriginFrames()) {
          ensureMotionStyleElement(subDoc);
          ensureStyleElement(subDoc);
          applyRootTokens(subDoc, cfg, resolved, 'sub-panel', false);
          mirroredDocs.add(subDoc);
        }
      };

      // In `sub-panel` cross-origin iframes (which may be `display: none` in background tabs),
      // Chromium suspends `requestAnimationFrame()` indefinitely (`0 Hz`). Apply satellite root
      // tokens and stage passthrough synchronously so hidden Swarm/plugin frames are already
      // transparent BEFORE their very first visible paint.
      if (ctx.surfaceRole === 'sub-panel') {
        runWrite();
      } else {
        ctx.domHub.scheduleWrite(runWrite);
      }
    };

    // Observe shell layout changes to re-stamp slots and refresh Soft Glass topology.
    // Rebindable so React locale remounts (`<Fragment key={locale}>`) never leave an orphaned observer.
    let observedShellEl: HTMLElement | null = null;
    let shellObserverAc: AbortController | null = null;
    let localeRemountTimer: ReturnType<typeof setTimeout> | null = null;

    const detachShellObserver = () => {
      shellObserverAc?.abort();
      shellObserverAc = null;
      observedShellEl = null;
    };

    const bindShellObserver = () => {
      if (signal.aborted) return;
      const nextShell = ctx.host.getSlot('shell');
      if (nextShell && nextShell === observedShellEl && nextShell.isConnected) return;
      detachShellObserver();
      if (!nextShell) return;
      const ac = new AbortController();
      shellObserverAc = ac;
      observedShellEl = nextShell;
      ctx.domHub.observeMutations(
        nextShell,
        { childList: true, subtree: false },
        (records) => {
          if (records.every(isOwnedOnlyChildListMutation)) return;
          ctx.host.invalidateCache();
          applyVisualTargets(latestCfg, latestActivity);
        },
        ac.signal
      );
    };

    bindShellObserver();

    // Observe document.body childList to keep Plane 1 right after #apogee-bg-stage and
    // immediately bind scoped portal observers when Base UI / Radix portals mount.
    if (ctx.surfaceRole === 'primary' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { childList: true, subtree: false },
        (records) => {
          if (!latestCfg.wallpaper.enabled) return;
          const hasStageMount = records.some(
            (r) =>
              Array.from(r.addedNodes).some((n) => n instanceof Element && n.id === STAGE_ID) ||
              Array.from(r.removedNodes).some((n) => n instanceof Element && n.id === STAGE_ID)
          );
          if (!hasStageMount && records.every(isOwnedOnlyChildListMutation)) return;
          bindPortalObservers();
          if (hasStageMount) {
            if (regionAEl) {
              ctx.domHub.scheduleWrite(() => {
                if (signal.aborted || !latestCfg.wallpaper.enabled) return;
                ensureRegionAElement();
              });
            }
            scheduleBrowserHoleCutoutSync();
          }
          if (ctx.host.hasPopupMutation(records)) {
            syncPopupsNow();
          } else {
            schedulePortalSync();
          }
        },
        signal
      );
    }

    // Observe host theme class/attribute and locale (`lang`) changes on <html> and <body>.
    // Filter explicitly against merged DomEventHub MutationObserver records so Apogee's own
    // `data-apogee-palette`/`data-apogee-scheme` or `body` childList mutations never re-trigger loops.
    const handleHostLocaleRemount = () => {
      if (signal.aborted) return;
      const rebindAll = () => {
        if (signal.aborted) return;
        ctx.host.invalidateCache();
        bindShellObserver();
        if (ctx.surfaceRole === 'primary') {
          bindLayoutObservers();
          bindPortalObservers();
        }
        applyVisualTargets(latestCfg, latestActivity);
        if (ctx.surfaceRole === 'primary' && latestCfg.wallpaper.enabled) {
          schedulePrimarySync();
        }
      };

      rebindAll();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => rebindAll());
      }
      if (localeRemountTimer !== null) {
        clearTimeout(localeRemountTimer);
      }
      localeRemountTimer = setTimeout(() => {
        localeRemountTimer = null;
        rebindAll();
      }, 80);
    };

    ctx.domHub.observeMutations(
      html,
      { attributes: true, attributeFilter: ['class', 'data-theme', 'lang'] },
      (records) => {
        let themeChanged = false;
        let langChanged = false;
        for (const r of records) {
          if (r.type !== 'attributes') continue;
          if (r.attributeName === 'class' || r.attributeName === 'data-theme') {
            themeChanged = true;
          } else if (r.attributeName === 'lang') {
            langChanged = true;
          }
        }
        if (langChanged) {
          handleHostLocaleRemount();
        } else if (themeChanged) {
          applyVisualTargets(latestCfg, latestActivity);
        }
      },
      signal
    );
    if (doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { attributes: true, attributeFilter: ['class', 'data-has-browser-hole'] },
        (records) => {
          let classChanged = false;
          let browserHoleChanged = false;
          for (const r of records) {
            if (r.type !== 'attributes') continue;
            if (r.attributeName === 'class') classChanged = true;
            if (r.attributeName === 'data-has-browser-hole') browserHoleChanged = true;
          }
          if (classChanged) {
            applyVisualTargets(latestCfg, latestActivity);
          }
          if (browserHoleChanged && ctx.surfaceRole === 'primary' && latestCfg.wallpaper.enabled) {
            applyImmediateFastTargets(records);
            syncBrowserHoleActiveAttrImmediate();
            scheduleBrowserHoleCutoutSync();
            schedulePrimarySync();
          }
        },
        signal
      );
    }

    if (ctx.surfaceRole === 'primary') {
      bindLayoutObservers();
      bindPortalObservers();
      window.addEventListener('resize', () => schedulePrimarySync(), {
        passive: true,
        signal,
      });
    } else if (ctx.surfaceRole === 'sub-panel' && doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'hidden', 'style', 'data-state'],
        },
        (records) => {
          if (records.every(isOwnedOnlyChildListMutation)) return;
          if (latestCfg.wallpaper.enabled) {
            scheduleSubPanelSync();
          }
        },
        signal
      );
      window.addEventListener(
        'resize',
        () => {
          if (subPanelResizeTimer !== null) clearTimeout(subPanelResizeTimer);
          subPanelResizeTimer = setTimeout(() => {
            subPanelResizeTimer = null;
            if (!signal.aborted && latestCfg.wallpaper.enabled) {
              scheduleSubPanelSync();
            }
          }, 120);
        },
        { passive: true, signal }
      );
      doc.addEventListener('visibilitychange', () => scheduleSubPanelSync(), {
        passive: true,
        signal,
      });
    }

    const stopReducedMotionWatch = observeReducedMotion(() => {
      if (!signal.aborted) {
        applyVisualTargets(latestCfg, latestActivity);
      }
    }, doc.defaultView);

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      applyVisualTargets(nextCfg, latestActivity);
    };
    this.onActivity = (nextActivity) => {
      if (signal.aborted) return;
      latestActivity = nextActivity;
      const shouldSuspendSprings =
        latestCfg.theme.motion === 'off' ||
        latestActivity === 'blurred' ||
        latestActivity === 'hidden';
      const shouldSuspendPointLight =
        latestCfg.theme.motion === 'off' || latestActivity === 'hidden';
      setGlobalSpringClockSuspended(shouldSuspendSprings, doc.defaultView ?? undefined);
      if (softGlassEngine && !softGlassEngine.isDisposed()) {
        softGlassEngine.setSuspended(shouldSuspendPointLight);
      }
    };
    this.onWallpaperStatus = () => {
      if (signal.aborted) return;
      if (latestCfg.wallpaper.enabled && ctx.surfaceRole === 'primary') {
        schedulePrimarySync();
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

        stopReducedMotionWatch();
        setGlobalSpringClockSuspended(false, doc.defaultView ?? undefined);
        if (subPanelResizeTimer !== null) {
          clearTimeout(subPanelResizeTimer);
          subPanelResizeTimer = null;
        }
        if (localeRemountTimer !== null) {
          clearTimeout(localeRemountTimer);
          localeRemountTimer = null;
        }
        detachShellObserver();
        detachLayoutObservers();
        teardownSoftGlassPipeline();
        clearRootTokens(doc);

        for (const el of stampedSurfaces) {
          el.removeAttribute('data-apogee-surface');
        }
        stampedSurfaces.clear();

        for (const subDoc of mirroredDocs) {
          try {
            clearRootTokens(subDoc);
            subDoc.getElementById(MOTION_STYLE_ID)?.remove();
            subDoc.getElementById(STYLE_ID)?.remove();
          } catch {
            // Frame may already be detached.
          }
        }
        mirroredDocs.clear();
        motionStyleEl.remove();
        styleEl.remove();
      },
      { once: true }
    );
  },
};

export default themeOpticsPlugin;
