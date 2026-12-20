import type {
  ApogeePlugin,
  BoxRect,
  ComposerParts,
  HostSlotId,
  PluginContext,
  PopupFadeHostDescriptor,
  RegionAFrame,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
} from '@apogee/kernel';
import type {
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  MotionTier,
} from '@apogee/protocol';
import {
  LIGHT_DOM_MOTION_CSS,
  SPRING_PRESETS,
  observeReducedMotion,
  resolveEffectiveMotionTier,
  setGlobalSpringClockSuspended,
} from '@apogee/motion';
import {
  attachSmoothHeight,
  buildLinearGradientCss,
  buildUnifiedPointLightPatch,
  getSharedSoftGlassEngine,
  isStageActive,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
  type ResolvedColorTheme,
  type SmoothHeightHandle,
  type SoftGlassEngine,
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

const THEME_CSS_PROPS: readonly string[] = [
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
  '--apogee-gradient',
  '--apogee-gradient-stop-0',
  '--apogee-gradient-stop-1',
  '--apogee-gradient-stop-2',
  '--apogee-gradient-stop-3',
  '--apogee-gradient-stop-4',
  '--apogee-gradient-stop-5',
  '--apogee-light-stop-0',
  '--apogee-light-stop-1',
  '--apogee-light-stop-2',
  '--apogee-light-stop-3',
  '--apogee-light-stop-4',
  '--apogee-light-stop-5',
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

function currentDevicePixelRatio(): number {
  const raw = typeof window !== 'undefined' ? Number(window.devicePixelRatio) : 1;
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Live native sidebar edge (float CSS px), tolerating legacy frames without `sidebarEdge`. */
function resolveRegionASidebarEdge(frame: RegionAFrame): number {
  const raw = (frame as Partial<RegionAFrame>).sidebarEdge;
  const edge = typeof raw === 'number' && Number.isFinite(raw) ? raw : frame.sidebarWidth;
  return typeof edge === 'number' && Number.isFinite(edge) && edge > 0 ? edge : 0;
}

/** Settled-closed flag, tolerating legacy frames without `sidebarSettledClosed`. */
function resolveRegionASettledClosed(frame: RegionAFrame): boolean {
  const raw = (frame as Partial<RegionAFrame>).sidebarSettledClosed;
  return typeof raw === 'boolean' ? raw : resolveRegionASidebarEdge(frame) <= 0.01;
}

function sameRegionAFrame(a: RegionAFrame | null, b: RegionAFrame | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    Math.abs(resolveRegionASidebarEdge(a) - resolveRegionASidebarEdge(b)) <=
      0.5 / currentDevicePixelRatio() &&
    resolveRegionASettledClosed(a) === resolveRegionASettledClosed(b) &&
    a.titlebarHeight === b.titlebarHeight &&
    a.innerCornerRadius === b.innerCornerRadius
  );
}

/**
 * C1-continuous knee remap of the live native sidebar edge `W` onto the Region A L-panel arm x
 * (`K = 2r`): identity for `W >= K`, and `W - r * (1 - W / K)^2` below, so the inner corner fillet
 * slides out continuously with the native deceleration, reaching exactly `-r` (fully off-screen)
 * at `W = 0`. Strictly monotone (slope 2 at `W = 0`, slope 1 at `W = K`).
 */
export function computeRegionASidebarArmX(sidebarEdge: number, innerRadius: number): number {
  const w = Number.isFinite(sidebarEdge) ? Math.max(0, sidebarEdge) : 0;
  const r = Number.isFinite(innerRadius) ? Math.max(0, innerRadius) : 0;
  if (r <= 0) return w;
  const k = 2 * r;
  if (w >= k) return w;
  const t = 1 - w / k;
  return w - r * t * t;
}

type ScrollTimelineCtor = new (options: {
  source: Element;
  axis?: 'block' | 'inline' | 'x' | 'y';
}) => AnimationTimeline;

type SwarmClipKind = 'header' | 'toolbar';

interface ManagedSwarmClip {
  readonly el: HTMLElement;
  readonly kind: SwarmClipKind;
  track: HTMLDivElement | null;
  viewport: HTMLDivElement | null;
  animation: Animation | null;
  key: string;
}

function formatSwarmPx(px: number): string {
  const v = Number.isFinite(px) ? Number(px.toFixed(2)) : 0;
  return `${v === 0 ? 0 : v}px`;
}

function buildSwarmTranslateY(offsetPx: number): string {
  const v = Number.isFinite(offsetPx) ? Number(offsetPx.toFixed(2)) : 0;
  return `translate3d(0, ${v === 0 ? 0 : v}px, 0)`;
}

function buildSwarmTransformKeyframes(maxScroll: number, gap: number): Keyframe[] {
  const safeMax = Number.isFinite(maxScroll) ? Math.max(0, maxScroll) : 0;
  const safeGap = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const travel = Math.max(0, safeMax - safeGap);
  if (safeGap > 0 && safeMax > safeGap) {
    const stickyOffset = Number(Math.min(1, Math.max(0, safeGap / safeMax)).toFixed(6));
    return [
      { offset: 0, transform: buildSwarmTranslateY(0) },
      { offset: stickyOffset, transform: buildSwarmTranslateY(0) },
      { offset: 1, transform: buildSwarmTranslateY(-travel) },
    ];
  }
  return [
    { offset: 0, transform: buildSwarmTranslateY(0) },
    { offset: 1, transform: buildSwarmTranslateY(-travel) },
  ];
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
    const stampedTerminalTopDividers = new Set<HTMLElement>();
    const stampedSidebarStickyClear = new Set<HTMLElement>();
    const stampedRowFadeRows = new Set<HTMLElement>();
    const stampedRowFadeTitles = new Set<HTMLElement>();
    const stampedModifierMirrors = new Set<HTMLElement>();
    const stampedSwarmToolbars = new Set<HTMLElement>();
    const stampedSwarmToolbarStuck = new Set<HTMLElement>();
    const stampedTopFadeEls = new Set<HTMLElement>();
    const mirroredDocs = new Set<Document>();
    const sidebarModifierAttr = ctx.host.getSidebarModifierHeldAttribute();

    let observedTopFadeViewports: HTMLElement[] = [];
    let topFadeObserverAc: AbortController | null = null;
    let cachedVpGlassHosts: HTMLElement[] = [];

    const managedSwarmClips = new Map<HTMLElement, ManagedSwarmClip>();
    let swarmTimeline: AnimationTimeline | null = null;
    let swarmTimelineSource: Element | null = null;
    let swarmScrollAc: AbortController | null = null;
    let swarmResizeAc: AbortController | null = null;
    let observedSwarmResizeEls: HTMLElement[] = [];
    let swarmHeaderGapPx = 12;

    let observedModifierTargets: HTMLElement[] = [];
    let observedModifierRoot: HTMLElement | null = null;
    let modifierObserverAc: AbortController | null = null;

    const managedPlane2 = new Map<HTMLElement, ManagedPlane2Surface>();
    const managedPopupFadeHosts = new Map<HTMLElement, ManagedPopupFadeHost>();

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();
    let lastObservedHostScheme: 'dark' | 'light' = ctx.host.detectHostColorScheme();
    const stageEnabled = (cfg: ApogeeConfig = latestCfg): boolean =>
      isStageActive(cfg.wallpaper?.source);

    let softGlassEngine: SoftGlassEngine | null = null;
    let ownsEngineRef = false;
    let pointerSubAc: AbortController | null = null;
    let lastPointLightPatchKey: string | null = null;
    let regionAEl: HTMLDivElement | null = null;
    let regionAHandle: SurfaceHandle | null = null;
    let lastRegionAFrame: RegionAFrame | null = null;
    let lastRegionAShapeKind: 'l-panel' | 'rect' | null = null;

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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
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

    const syncEnginePointLight = (hostScheme: 'dark' | 'light') => {
      if (!softGlassEngine || softGlassEngine.isDisposed()) return;
      const patch = buildUnifiedPointLightPatch(latestCfg, hostScheme, latestAdaptive);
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

    // ---- Sidebar / History row title alpha fades (hover actions & Ctrl/Cmd shortcut badges) ----
    const clearRowFadeRow = (row: HTMLElement) => {
      row.removeAttribute('data-apogee-row-mask-host');
      row.removeAttribute('data-apogee-row-has-hover-fade');
      row.removeAttribute('data-apogee-row-has-shortcut');
    };

    const clearRowFadeTitle = (titleEl: HTMLElement) => {
      titleEl.removeAttribute('data-apogee-row-title');
      titleEl.style.removeProperty('--apogee-row-hover-fade-end');
      titleEl.style.removeProperty('--apogee-row-shortcut-fade-end');
    };

    const clearAllRowFades = () => {
      for (const row of stampedRowFadeRows) clearRowFadeRow(row);
      stampedRowFadeRows.clear();
      for (const titleEl of stampedRowFadeTitles) clearRowFadeTitle(titleEl);
      stampedRowFadeTitles.clear();
    };

    const toggleAttr = (el: HTMLElement, attr: string, on: boolean) => {
      if (on) {
        if (el.getAttribute(attr) !== '1') el.setAttribute(attr, '1');
      } else if (el.hasAttribute(attr)) {
        el.removeAttribute(attr);
      }
    };

    const setStylePropIfChanged = (el: HTMLElement, prop: string, value: string) => {
      if (el.style.getPropertyValue(prop) !== value) {
        el.style.setProperty(prop, value);
      }
    };

    const applySidebarRowFades = (descriptors: readonly SidebarRowFadeDescriptor[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearAllRowFades();
        return;
      }
      const live = descriptors.filter((d) => d.row.isConnected && d.titleEl.isConnected);
      const nextRows = new Set(live.map((d) => d.row));
      const nextTitles = new Set(live.map((d) => d.titleEl));
      for (const prev of Array.from(stampedRowFadeRows)) {
        if (!nextRows.has(prev)) {
          clearRowFadeRow(prev);
          stampedRowFadeRows.delete(prev);
        }
      }
      for (const prev of Array.from(stampedRowFadeTitles)) {
        if (!nextTitles.has(prev)) {
          clearRowFadeTitle(prev);
          stampedRowFadeTitles.delete(prev);
        }
      }
      for (const desc of live) {
        const hoverPx = Number.isFinite(desc.hoverFadeEndPx) ? Math.max(0, desc.hoverFadeEndPx) : 0;
        const shortcutPx = Number.isFinite(desc.shortcutFadeEndPx)
          ? Math.max(0, desc.shortcutFadeEndPx)
          : 0;
        toggleAttr(desc.row, 'data-apogee-row-mask-host', true);
        toggleAttr(desc.row, 'data-apogee-row-has-hover-fade', hoverPx > 0);
        toggleAttr(desc.row, 'data-apogee-row-has-shortcut', desc.hasShortcut && shortcutPx > 0);
        stampedRowFadeRows.add(desc.row);
        toggleAttr(desc.titleEl, 'data-apogee-row-title', true);
        setStylePropIfChanged(desc.titleEl, '--apogee-row-hover-fade-end', `${hoverPx}px`);
        setStylePropIfChanged(desc.titleEl, '--apogee-row-shortcut-fade-end', `${shortcutPx}px`);
        stampedRowFadeTitles.add(desc.titleEl);
      }
    };

    // ---- Sidebar Ctrl/Cmd modifier-held mirror (keeps theme.css free of raw host attributes) ----
    const mirrorSidebarModifierHeld = (el: HTMLElement) => {
      const held =
        !signal.aborted &&
        ctx.surfaceRole === 'primary' &&
        stageEnabled() &&
        el.isConnected &&
        ctx.host.isSidebarModifierHeld(el);
      if (held) {
        if (el.getAttribute('data-apogee-sidebar-modifier-held') !== '1') {
          el.setAttribute('data-apogee-sidebar-modifier-held', '1');
        }
        stampedModifierMirrors.add(el);
      } else {
        if (el.hasAttribute('data-apogee-sidebar-modifier-held')) {
          el.removeAttribute('data-apogee-sidebar-modifier-held');
        }
        stampedModifierMirrors.delete(el);
      }
    };

    const clearSidebarModifierMirrors = () => {
      for (const el of stampedModifierMirrors) {
        el.removeAttribute('data-apogee-sidebar-modifier-held');
      }
      stampedModifierMirrors.clear();
    };

    const syncSidebarModifierMirrors = (scopes: readonly SidebarModifierScope[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearSidebarModifierMirrors();
        return;
      }
      const next = new Set(scopes.map((s) => s.element));
      for (const prev of Array.from(stampedModifierMirrors)) {
        if (!next.has(prev)) {
          prev.removeAttribute('data-apogee-sidebar-modifier-held');
          stampedModifierMirrors.delete(prev);
        }
      }
      // Re-read the live native attribute (never the possibly stale read-phase snapshot).
      for (const el of next) mirrorSidebarModifierHeld(el);
    };

    const detachSidebarModifierObservers = () => {
      modifierObserverAc?.abort();
      modifierObserverAc = null;
      observedModifierTargets = [];
      observedModifierRoot = null;
    };

    const bindSidebarModifierObservers = (scopes: readonly SidebarModifierScope[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        detachSidebarModifierObservers();
        return;
      }
      const targets = scopes.map((s) => s.element).filter((el) => el.isConnected);
      const root = ctx.host.getSidebarModifierObservationRoot();
      if (sameElementList(observedModifierTargets, targets) && root === observedModifierRoot) {
        return;
      }
      detachSidebarModifierObservers();
      if (targets.length === 0 && !root) return;
      const ac = new AbortController();
      modifierObserverAc = ac;
      observedModifierTargets = [...targets];
      observedModifierRoot = root;
      const onRecords = (records: MutationRecord[]) => {
        if (signal.aborted || !stageEnabled()) return;
        let unknownScope = false;
        for (const rec of records) {
          if (rec.type !== 'attributes' || rec.attributeName !== sidebarModifierAttr) continue;
          const target = rec.target;
          if (!(target instanceof HTMLElement) || target.closest('[data-apogee-owned="1"]')) continue;
          if (!observedModifierTargets.includes(target)) unknownScope = true;
          // Synchronous microtask mirror: 0-frame latency on Ctrl/Cmd press & release.
          mirrorSidebarModifierHeld(target);
        }
        if (unknownScope) schedulePrimarySync();
      };
      for (const el of targets) {
        ctx.domHub.observeMutations(
          el,
          { attributes: true, attributeFilter: [sidebarModifierAttr] },
          onRecords,
          ac.signal
        );
      }
      if (root) {
        ctx.domHub.observeMutations(
          root,
          { attributes: true, subtree: true, attributeFilter: [sidebarModifierAttr] },
          onRecords,
          ac.signal
        );
      }
    };

    // ---- Swarm board (sub-panel) GPU-composited sticky-viewport scissor clipping ----
    const setInlinePropIfChanged = (el: HTMLElement, prop: string, value: string) => {
      if (value) {
        if (el.style.getPropertyValue(prop) !== value) {
          el.style.setProperty(prop, value);
        }
      } else if (el.style.getPropertyValue(prop)) {
        el.style.removeProperty(prop);
      }
    };

    const measureSwarmBoxHeight = (el: HTMLElement | null | undefined): number => {
      if (!el || !el.isConnected) return 0;
      try {
        const rectH = el.getBoundingClientRect().height;
        if (Number.isFinite(rectH) && rectH > 0) return rectH;
      } catch {
        // Ignore restricted layout reads.
      }
      const offH = el.offsetHeight;
      return Number.isFinite(offH) && offH > 0 ? offH : 0;
    };

    const isSwarmTargetHidden = (el: HTMLElement): boolean => {
      let cur: HTMLElement | null = el;
      while (cur && cur !== doc.body) {
        if (cur.hidden) return true;
        try {
          if (getComputedStyle(cur).display === 'none') return true;
        } catch {
          // Ignore restricted style reads.
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const isSwarmClipInternalNode = (node: Node): boolean => {
      if (!(node instanceof HTMLElement)) return false;
      return (
        node.getAttribute('data-apogee-swarm-clip-track') === '1' ||
        node.getAttribute('data-apogee-swarm-clip-viewport') === '1' ||
        managedSwarmClips.has(node)
      );
    };

    const isSwarmClipOnlyMutation = (rec: MutationRecord): boolean => {
      if (rec.type === 'attributes') {
        return (
          rec.attributeName === 'style' &&
          rec.target instanceof HTMLElement &&
          isSwarmClipInternalNode(rec.target)
        );
      }
      if (rec.type === 'childList') {
        if (rec.addedNodes.length === 0 && rec.removedNodes.length === 0) return true;
        for (let i = 0; i < rec.addedNodes.length; i += 1) {
          if (!isSwarmClipInternalNode(rec.addedNodes[i])) return false;
        }
        for (let i = 0; i < rec.removedNodes.length; i += 1) {
          if (!isSwarmClipInternalNode(rec.removedNodes[i])) return false;
        }
        return true;
      }
      return false;
    };

    const cancelSwarmEntryAnimation = (entry: ManagedSwarmClip) => {
      if (entry.animation) {
        try {
          entry.animation.cancel();
        } catch {
          // Ignore already-cancelled animations.
        }
        entry.animation = null;
      }
      setInlinePropIfChanged(entry.el, 'will-change', '');
      setInlinePropIfChanged(entry.el, 'transform', '');
    };

    const ensureSwarmClipWrappers = (entry: ManagedSwarmClip) => {
      if (
        entry.track &&
        entry.viewport &&
        entry.track.isConnected &&
        entry.viewport.parentNode === entry.track &&
        entry.el.parentNode === entry.viewport
      ) {
        return;
      }
      if (entry.track) {
        if (
          entry.track.parentNode &&
          entry.viewport &&
          entry.el.parentNode === entry.viewport
        ) {
          entry.track.parentNode.insertBefore(entry.el, entry.track);
        }
        entry.track.remove();
        entry.track = null;
        entry.viewport = null;
      }
      const parent = entry.el.parentNode;
      if (!parent || entry.el.querySelector('iframe') !== null) return;
      const track = doc.createElement('div');
      track.setAttribute('data-apogee-swarm-clip-track', '1');
      const viewport = doc.createElement('div');
      viewport.setAttribute('data-apogee-swarm-clip-viewport', '1');
      parent.insertBefore(track, entry.el);
      viewport.appendChild(entry.el);
      track.appendChild(viewport);
      entry.track = track;
      entry.viewport = viewport;
    };

    const detachSwarmClip = (entry: ManagedSwarmClip) => {
      cancelSwarmEntryAnimation(entry);
      entry.el.style.removeProperty('clip-path');
      entry.el.removeAttribute('data-apogee-swarm-clip');
      if (entry.track) {
        const trackParent = entry.track.parentNode;
        if (trackParent && entry.viewport && entry.el.parentNode === entry.viewport) {
          trackParent.insertBefore(entry.el, entry.track);
        }
        entry.track.remove();
        entry.track = null;
        entry.viewport = null;
      }
    };

    const detachSwarmResizeObservers = () => {
      swarmResizeAc?.abort();
      swarmResizeAc = null;
      observedSwarmResizeEls = [];
    };

    const clearSwarmStickyClips = () => {
      for (const entry of managedSwarmClips.values()) detachSwarmClip(entry);
      managedSwarmClips.clear();
      swarmScrollAc?.abort();
      swarmScrollAc = null;
      detachSwarmResizeObservers();
      swarmTimeline = null;
      swarmTimelineSource = null;
      syncAttrSet(stampedSwarmToolbars, [], 'data-apogee-swarm-toolbar', false);
      syncAttrSet(stampedSwarmToolbarStuck, [], 'data-apogee-swarm-toolbar-stuck', false);
    };

    const computeSwarmFallbackTransform = (kind: SwarmClipKind, scrollY: number): string => {
      const gap = kind === 'header' ? swarmHeaderGapPx : 0;
      if (!Number.isFinite(scrollY) || scrollY <= gap) return '';
      return buildSwarmTranslateY(-Math.max(0, scrollY - gap));
    };

    const applySwarmFallbackClip = (entry: ManagedSwarmClip) => {
      if (entry.animation) return;
      if (!entry.track || !entry.viewport || isSwarmTargetHidden(entry.el)) {
        setInlinePropIfChanged(entry.el, 'transform', '');
        return;
      }
      const view = doc.defaultView ?? window;
      const next = computeSwarmFallbackTransform(entry.kind, view.scrollY || 0);
      setInlinePropIfChanged(entry.el, 'transform', next);
    };

    const ensureSwarmFallbackScrollListener = () => {
      if (swarmScrollAc) return;
      const ac = new AbortController();
      swarmScrollAc = ac;
      (doc.defaultView ?? window).addEventListener(
        'scroll',
        () => {
          if (signal.aborted || !stageEnabled()) return;
          for (const entry of managedSwarmClips.values()) applySwarmFallbackClip(entry);
        },
        { passive: true, signal: ac.signal }
      );
    };

    const syncSwarmStickyClips = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !stageEnabled()) {
        clearSwarmStickyClips();
        return;
      }
      const {
        headerClipTargets,
        toolbarClipTargets,
        headerGapPx,
        headerEl,
        mainPaddingBottomPx,
      } = ctx.host.collectSwarmStickyClipTargets();
      const swarmToolbars = ctx.host.collectSwarmToolbars();
      syncAttrSet(
        stampedSwarmToolbars,
        swarmToolbars.map((t) => t.element),
        'data-apogee-swarm-toolbar',
        true
      );
      syncAttrSet(
        stampedSwarmToolbarStuck,
        swarmToolbars.filter((t) => t.stuck).map((t) => t.element),
        'data-apogee-swarm-toolbar-stuck',
        true
      );
      swarmHeaderGapPx = Number.isFinite(headerGapPx) && headerGapPx >= 0 ? headerGapPx : 12;
      const padBottom =
        typeof mainPaddingBottomPx === 'number' &&
        Number.isFinite(mainPaddingBottomPx) &&
        mainPaddingBottomPx >= 0
          ? mainPaddingBottomPx
          : 32;
      const primaryToolbarEl = swarmToolbars[0]?.element ?? null;

      const next = new Map<HTMLElement, SwarmClipKind>();
      for (const el of headerClipTargets) if (el.isConnected) next.set(el, 'header');
      for (const el of toolbarClipTargets) if (el.isConnected) next.set(el, 'toolbar');

      for (const [el, entry] of Array.from(managedSwarmClips.entries())) {
        if (next.get(el) !== entry.kind || !el.isConnected) {
          detachSwarmClip(entry);
          managedSwarmClips.delete(el);
        }
      }

      if (next.size === 0) {
        for (const entry of managedSwarmClips.values()) detachSwarmClip(entry);
        managedSwarmClips.clear();
        swarmScrollAc?.abort();
        swarmScrollAc = null;
        detachSwarmResizeObservers();
        swarmTimeline = null;
        swarmTimelineSource = null;
        return;
      }

      const view = doc.defaultView ?? window;
      const scroller = doc.scrollingElement ?? doc.documentElement;
      const headerH = measureSwarmBoxHeight(headerEl);
      const toolbarH = measureSwarmBoxHeight(primaryToolbarEl);
      const initialClientH =
        (scroller && scroller.clientHeight > 0 ? scroller.clientHeight : view.innerHeight) || 0;

      // Pass 1: mount/reuse GPU sticky-viewport wrappers and size outer tracks so native
      // document scrollHeight stays pixel-identical before measuring settled `maxScroll`.
      const visibleEntries: ManagedSwarmClip[] = [];
      for (const [el, kind] of next) {
        let entry = managedSwarmClips.get(el);
        if (!entry) {
          entry = { el, kind, track: null, viewport: null, animation: null, key: '' };
          managedSwarmClips.set(el, entry);
        }
        if (el.getAttribute('data-apogee-swarm-clip') !== kind) {
          el.setAttribute('data-apogee-swarm-clip', kind);
        }

        if (isSwarmTargetHidden(el)) {
          cancelSwarmEntryAnimation(entry);
          if (entry.track) {
            setInlinePropIfChanged(entry.track, 'height', '');
            setInlinePropIfChanged(entry.track, 'margin-bottom', '');
          }
          if (entry.viewport) {
            setInlinePropIfChanged(entry.viewport, 'top', '');
            setInlinePropIfChanged(entry.viewport, 'height', '');
          }
          entry.key = 'hidden';
          continue;
        }

        ensureSwarmClipWrappers(entry);
        if (!entry.track || !entry.viewport) {
          // Target could not be wrapped safely (e.g. contains a pre-existing live iframe);
          // never apply counter-scroll transform without a matching sticky clip viewport.
          cancelSwarmEntryAnimation(entry);
          entry.key = 'unwrapped';
          continue;
        }
        const clipTop = kind === 'toolbar' ? headerH + toolbarH : headerH;
        const contentH = measureSwarmBoxHeight(el);
        setInlinePropIfChanged(entry.viewport, 'top', formatSwarmPx(clipTop));
        if (contentH > 0) {
          const trackH = contentH + padBottom;
          const vpH =
            initialClientH > clipTop ? Math.min(trackH, initialClientH - clipTop) : trackH;
          setInlinePropIfChanged(entry.track, 'height', formatSwarmPx(trackH));
          setInlinePropIfChanged(
            entry.track,
            'margin-bottom',
            padBottom > 0 ? formatSwarmPx(-padBottom) : ''
          );
          setInlinePropIfChanged(entry.viewport, 'height', formatSwarmPx(vpH));
        } else {
          setInlinePropIfChanged(entry.track, 'height', '');
          setInlinePropIfChanged(entry.track, 'margin-bottom', '');
          setInlinePropIfChanged(entry.viewport, 'height', '');
        }
        visibleEntries.push(entry);
      }

      // Pass 2: measure settled scroller range (`scrollHeight - clientHeight`, never `innerHeight`)
      // and bind GPU-composited `ScrollTimeline` `transform: translate3d(...)` counter-scroll.
      const TimelineCtor = (view as unknown as { ScrollTimeline?: unknown }).ScrollTimeline;
      const canTimeline = typeof TimelineCtor === 'function' && doc.scrollingElement !== null;
      const settledClientH =
        (scroller && scroller.clientHeight > 0 ? scroller.clientHeight : view.innerHeight) || 0;
      const maxScroll = scroller ? Math.max(0, scroller.scrollHeight - settledClientH) : 0;

      if (
        canTimeline &&
        (swarmTimeline === null || swarmTimelineSource !== doc.scrollingElement)
      ) {
        try {
          swarmTimeline = new (TimelineCtor as ScrollTimelineCtor)({
            source: doc.scrollingElement as Element,
            axis: 'block',
          });
          swarmTimelineSource = doc.scrollingElement;
        } catch {
          swarmTimeline = null;
          swarmTimelineSource = null;
        }
      }

      let needsFallback = false;
      for (const entry of visibleEntries) {
        const { el, kind } = entry;
        const gap = kind === 'header' ? swarmHeaderGapPx : 0;
        if (swarmTimeline && typeof el.animate === 'function') {
          if (maxScroll <= gap) {
            cancelSwarmEntryAnimation(entry);
            entry.key = 'none';
            continue;
          }
          const keyframes = buildSwarmTransformKeyframes(maxScroll, gap);
          const key = `${maxScroll}|${gap}`;
          if (entry.animation && entry.key === key) continue;
          setInlinePropIfChanged(el, 'transform', '');
          setInlinePropIfChanged(el, 'will-change', 'transform');
          const effect = entry.animation?.effect;
          if (
            entry.animation &&
            effect &&
            typeof (effect as KeyframeEffect).setKeyframes === 'function'
          ) {
            (effect as KeyframeEffect).setKeyframes(keyframes);
          } else {
            try {
              entry.animation?.cancel();
            } catch {
              // Ignore.
            }
            entry.animation = el.animate(keyframes, { timeline: swarmTimeline, fill: 'both' });
          }
          entry.key = key;
        } else {
          if (entry.animation) {
            try {
              entry.animation.cancel();
            } catch {
              // Ignore.
            }
            entry.animation = null;
          }
          setInlinePropIfChanged(el, 'will-change', '');
          entry.key = 'fallback';
          needsFallback = true;
          applySwarmFallbackClip(entry);
        }
      }

      if (needsFallback) {
        ensureSwarmFallbackScrollListener();
      } else if (swarmScrollAc) {
        swarmScrollAc.abort();
        swarmScrollAc = null;
      }

      // Refresh track heights, sticky offsets, and maxScroll whenever viewport, header,
      // toolbar (e.g. Filter drawer toggle), or board content resizes.
      const resizeSet = new Set<HTMLElement>();
      if (doc.documentElement) resizeSet.add(doc.documentElement);
      if (doc.body) resizeSet.add(doc.body);
      if (headerEl?.isConnected) resizeSet.add(headerEl);
      if (primaryToolbarEl?.isConnected) resizeSet.add(primaryToolbarEl);
      for (const el of next.keys()) resizeSet.add(el);
      const resizeEls = Array.from(resizeSet);
      if (!sameElementList(observedSwarmResizeEls, resizeEls)) {
        detachSwarmResizeObservers();
        const ac = new AbortController();
        swarmResizeAc = ac;
        observedSwarmResizeEls = [...resizeEls];
        for (const el of resizeEls) {
          ctx.domHub.observeResize(
            el,
            () => {
              if (signal.aborted || !stageEnabled()) return;
              scheduleSubPanelSync();
            },
            ac.signal
          );
        }
      }
    };

    const detachRegionAResizeObservers = () => {
      regionAResizeAc?.abort();
      regionAResizeAc = null;
      observedRegionAResizeEls = [];
    };

    const TOP_FADE_DEFAULT_PX = 28;
    const TOP_FADE_MASK_PX_RE =
      /transparent\s*,\s*(?:black|#000(?:000)?|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))\s+(\d+(?:\.\d+)?)px/i;

    const parseTopFadeSpanPx = (vp: HTMLElement): number => {
      const raw = vp.style.maskImage || vp.style.webkitMaskImage || '';
      const m = TOP_FADE_MASK_PX_RE.exec(raw);
      if (m) {
        const parsed = Number.parseFloat(m[1]);
        if (Number.isFinite(parsed) && parsed > 0) {
          return Math.max(12, Math.min(64, parsed));
        }
      }
      return TOP_FADE_DEFAULT_PX;
    };

    const roundHalfPx = (v: number): number => Math.round(v * 2) / 2;

    const clearTopFadeEl = (el: HTMLElement) => {
      el.removeAttribute('data-apogee-top-fade');
      el.style.removeProperty('--apogee-top-fade-start');
      el.style.removeProperty('--apogee-top-fade-end');
    };

    const detachConversationTopFadeObservers = () => {
      topFadeObserverAc?.abort();
      topFadeObserverAc = null;
      observedTopFadeViewports = [];
      cachedVpGlassHosts = [];
    };

    const clearConversationTopFades = () => {
      detachConversationTopFadeObservers();
      for (const el of stampedTopFadeEls) {
        clearTopFadeEl(el);
      }
      stampedTopFadeEls.clear();
    };

    const refreshCachedVpGlassHosts = (viewports: readonly HTMLElement[]) => {
      const hosts = new Set<HTMLElement>();
      for (const entry of managedPlane2.values()) {
        if (entry.hostEl.isConnected) hosts.add(entry.hostEl);
      }
      for (const vp of viewports) {
        if (!vp.isConnected) continue;
        try {
          for (const el of vp.querySelectorAll<HTMLElement>(
            '[data-apogee-glass-host="leaf-plate"], [data-apogee-glass-attached="1"]'
          )) {
            if (el.isConnected) hosts.add(el);
          }
        } catch {
          // Ignore query failures.
        }
      }
      cachedVpGlassHosts = Array.from(hosts);
    };

    const buildGlassAncestorSet = (vp: HTMLElement): Set<HTMLElement> => {
      const ancestors = new Set<HTMLElement>();
      const addChain = (leaf: HTMLElement) => {
        if (!leaf.isConnected) return;
        let cur = leaf.parentElement;
        while (cur && cur !== vp) {
          if (ancestors.has(cur)) break;
          ancestors.add(cur);
          cur = cur.parentElement;
        }
      };
      for (const entry of managedPlane2.values()) addChain(entry.hostEl);
      for (const host of cachedVpGlassHosts) addChain(host);
      return ancestors;
    };

    const collectStraddlingTopFadeTargets = (
      parent: HTMLElement,
      vpTop: number,
      fadeEnd: number,
      glassAncestors: ReadonlySet<HTMLElement>,
      out: Array<{ el: HTMLElement; rectTop: number }>
    ): void => {
      const kids = parent.children;
      for (let i = 0; i < kids.length; i += 1) {
        const child = kids[i];
        if (!(child instanceof HTMLElement)) continue;
        if (child.getAttribute('data-apogee-owned') === '1') continue;
        const r = child.getBoundingClientRect();
        if (r.height <= 0 || r.width <= 0) continue;
        if (r.bottom <= vpTop || r.top >= fadeEnd) continue;

        if (child.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
          // NEVER mask a Soft Glass leaf-plate host (would create a Backdrop Root blinding
          // its child glass plate). Forward the top fade strictly onto straddling direct children.
          const hostKids = child.children;
          for (let j = 0; j < hostKids.length; j += 1) {
            const hk = hostKids[j];
            if (!(hk instanceof HTMLElement)) continue;
            const hr = hk.getBoundingClientRect();
            if (hr.height <= 0 || hr.width <= 0 || hr.bottom <= vpTop || hr.top >= fadeEnd) continue;
            out.push({ el: hk, rectTop: hr.top });
          }
          continue;
        }

        if (child.getAttribute('data-apogee-glass-attached') !== '1' && glassAncestors.has(child)) {
          collectStraddlingTopFadeTargets(child, vpTop, fadeEnd, glassAncestors, out);
        } else {
          out.push({ el: child, rectTop: r.top });
        }
      }
    };

    const syncConversationTopFades = (
      viewports: readonly HTMLElement[] = observedTopFadeViewports,
      refreshGlassCache = false
    ) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        for (const el of stampedTopFadeEls) clearTopFadeEl(el);
        stampedTopFadeEls.clear();
        return;
      }

      if (refreshGlassCache) {
        refreshCachedVpGlassHosts(viewports);
      }

      const nextTargets = new Map<HTMLElement, { startVal: string; endVal: string }>();
      for (const vp of viewports) {
        if (!vp.isConnected) continue;
        const scrollTop = vp.scrollTop || 0;
        if (!Number.isFinite(scrollTop) || scrollTop <= 0.5) continue;
        const vpRect = vp.getBoundingClientRect();
        if (vpRect.height <= 0 || vpRect.width <= 0) continue;

        const targetFadePx = parseTopFadeSpanPx(vp);
        const effFadePx = Math.min(targetFadePx, scrollTop);
        if (effFadePx <= 0.5) continue;

        const glassAncestors = buildGlassAncestorSet(vp);
        const straddling: Array<{ el: HTMLElement; rectTop: number }> = [];
        collectStraddlingTopFadeTargets(
          vp,
          vpRect.top,
          vpRect.top + effFadePx,
          glassAncestors,
          straddling
        );
        for (const item of straddling) {
          const startPx = roundHalfPx(vpRect.top - item.rectTop);
          const endPx = roundHalfPx(startPx + effFadePx);
          nextTargets.set(item.el, {
            startVal: `${startPx}px`,
            endVal: `${endPx}px`,
          });
        }
      }

      for (const prev of Array.from(stampedTopFadeEls)) {
        if (!nextTargets.has(prev) || !prev.isConnected) {
          clearTopFadeEl(prev);
          stampedTopFadeEls.delete(prev);
        }
      }

      for (const [el, vals] of nextTargets) {
        if (el.getAttribute('data-apogee-top-fade') !== '1') {
          el.setAttribute('data-apogee-top-fade', '1');
        }
        if (el.style.getPropertyValue('--apogee-top-fade-start') !== vals.startVal) {
          el.style.setProperty('--apogee-top-fade-start', vals.startVal);
        }
        if (el.style.getPropertyValue('--apogee-top-fade-end') !== vals.endVal) {
          el.style.setProperty('--apogee-top-fade-end', vals.endVal);
        }
        stampedTopFadeEls.add(el);
      }
    };

    const bindConversationTopFadeObservers = (viewports: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearConversationTopFades();
        return;
      }
      const connected = viewports.filter((v) => v.isConnected);
      if (sameElementList(observedTopFadeViewports, connected)) return;
      detachConversationTopFadeObservers();
      if (connected.length === 0) return;

      const ac = new AbortController();
      topFadeObserverAc = ac;
      observedTopFadeViewports = [...connected];
      for (const vp of connected) {
        vp.addEventListener(
          'scroll',
          () => {
            if (signal.aborted || !stageEnabled()) return;
            syncConversationTopFades(observedTopFadeViewports);
          },
          { passive: true, signal: ac.signal }
        );
        ctx.domHub.observeResize(
          vp,
          () => {
            if (signal.aborted || !stageEnabled()) return;
            syncConversationTopFades(observedTopFadeViewports);
          },
          ac.signal
        );
      }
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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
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
                if (signal.aborted || !stageEnabled()) return;
                scheduleBrowserHoleCutoutSync();
              },
              ac.signal
            );
          }
        }
      }
    };

    const scheduleBrowserHoleCutoutSync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
      if (browserHoleSyncQueued) return;
      browserHoleSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        browserHoleSyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;
        const hasHole = ctx.host.hasActiveBrowserHole();
        const holeEls = ctx.host.collectBrowserHoleElements();
        const holeRects = ctx.host.collectBrowserHoleRects();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !stageEnabled()) return;
          applyBrowserHoleCutout(hasHole, holeEls, holeRects);
        });
      });
    };

    const syncBrowserHoleActiveAttrImmediate = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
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
                if (signal.aborted || !stageEnabled()) return;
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
                    if (signal.aborted || !stageEnabled()) return;
                    for (const [outer, val] of updates) {
                      if (outer.isConnected) {
                        outer.style.setProperty('--apogee-composer-card-offset-top', val);
                      }
                    }
                  });
                } else if (activeComposerPairs.size === 0) {
                  const latestList = ctx.host.collectComposerParts();
                  ctx.domHub.scheduleWrite(() => {
                    if (signal.aborted || !stageEnabled()) return;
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
      lastRegionAShapeKind = null;
    };

    const syncRegionAGlass = (frame: RegionAFrame | null) => {
      const engine = ensureSoftGlassEngine();
      const sidebarEdge = frame ? resolveRegionASidebarEdge(frame) : 0;
      if (!engine || !frame || (sidebarEdge <= 0.01 && frame.titlebarHeight <= 0)) {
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

      const innerRadius = Number.isFinite(frame.innerCornerRadius)
        ? Math.max(0, frame.innerCornerRadius)
        : 0;
      // Swap to the collapsed top-bar rect ONLY once the native slide has fully settled closed
      // (the L-panel arm already sits at -r, i.e. invisibly off-screen, so the swap never pops).
      const settledClosed =
        resolveRegionASettledClosed(frame) || (sidebarEdge <= 0.01 && innerRadius <= 0);

      let shape: SoftGlassShape;
      let targetW: number;
      let targetH: number;
      let shapeKind: 'l-panel' | 'rect';
      if (frame.titlebarHeight > 0 && !settledClosed) {
        let armX = computeRegionASidebarArmX(sidebarEdge, innerRadius);
        // Expand pre-warm: first L-panel frame after the collapsed rect starts from the canonical
        // invisible arm (-r) so the rebuild lands on a frame with nothing visible, then updates in place.
        if (lastRegionAShapeKind === 'rect' && regionAHandle && armX <= -innerRadius + 1.5) {
          armX = -innerRadius;
        }
        el.style.top = '0px';
        el.style.left = '0px';
        el.style.right = '0px';
        el.style.bottom = '0px';
        el.style.width = `${frame.viewportWidth}px`;
        el.style.height = `${frame.viewportHeight}px`;
        targetW = frame.viewportWidth;
        targetH = frame.viewportHeight;
        shapeKind = 'l-panel';
        shape = {
          kind: 'l-panel',
          orientation: 'top-left',
          armWidth: Math.max(0, armX),
          armWidthPx: armX,
          armHeight: frame.titlebarHeight,
          innerCornerRadius: frame.innerCornerRadius,
          openEdges: { top: true, right: true, bottom: true, left: true },
        };
      } else if (frame.titlebarHeight > 0) {
        // Sidebar settled closed: collapse cleanly to a top-bar rect with glass edge strictly on bottom.
        el.style.top = '0px';
        el.style.left = '0px';
        el.style.right = '0px';
        el.style.bottom = 'auto';
        el.style.width = `${frame.viewportWidth}px`;
        el.style.height = `${frame.titlebarHeight}px`;
        targetW = frame.viewportWidth;
        targetH = frame.titlebarHeight;
        shapeKind = 'rect';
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
        el.style.width = `${sidebarEdge}px`;
        el.style.height = `${frame.viewportHeight}px`;
        targetW = sidebarEdge;
        targetH = frame.viewportHeight;
        shapeKind = 'rect';
        shape = {
          kind: 'rect',
          openEdges: { top: true, bottom: true, left: true },
        };
      }
      lastRegionAShapeKind = shapeKind;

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
                  if (!signal.aborted && stageEnabled()) {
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
          if (!signal.aborted && stageEnabled()) {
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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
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
        !stageEnabled() ||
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
      syncAttrSet(stampedTerminalTopDividers, [], 'data-apogee-terminal-top-divider', false);
      syncAttrSet(stampedSidebarStickyClear, [], 'data-apogee-sidebar-sticky-clear', false);
      clearAllRowFades();
      clearConversationTopFades();
      detachSidebarModifierObservers();
      clearSidebarModifierMirrors();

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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
      if (regionAGeomSyncQueued) return;
      regionAGeomSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        regionAGeomSyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;
        const regionAFrame = ctx.host.measureRegionAFrame();
        const syncHole = browserHoleActive;
        const hasHole = syncHole ? ctx.host.hasActiveBrowserHole() : false;
        const holeEls = syncHole ? ctx.host.collectBrowserHoleElements() : [];
        const holeRects = syncHole ? ctx.host.collectBrowserHoleRects() : [];
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !stageEnabled()) return;
          syncRegionAGlass(regionAFrame);
          if (syncHole) {
            applyBrowserHoleCutout(hasHole, holeEls, holeRects);
          }
          softGlassEngine?.notifySurfacePositionChanged();
        });
      });
    };

    const bindRegionAResizeObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted || !stageEnabled()) {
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
                if (signal.aborted || !stageEnabled()) return;
                scheduleRegionAGeometrySync();
              },
              ac.signal
            );
            const onLayoutTransitionSettled = (ev: Event) => {
              if (ev.target !== el || signal.aborted || !stageEnabled()) return;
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
            if (signal.aborted || !stageEnabled() || auxPosSyncQueued) return;
            auxPosSyncQueued = true;
            ctx.domHub.scheduleRead(() => {
              auxPosSyncQueued = false;
              if (signal.aborted || !stageEnabled()) return;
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
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
      if (portalSyncQueued) return;
      portalSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        portalSyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;
        const targets = ctx.host.collectSoftGlassTargets();
        const fadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !stageEnabled()) return;
          reconcilePlane2SoftGlass(targets);
          syncPopupFadeHosts(fadeHosts);
          softGlassEngine?.setPointLightOccluderRects(occluders);
        });
      });
    };

    const bindPortalObservers = () => {
      if (ctx.surfaceRole !== 'primary' || signal.aborted || !stageEnabled()) {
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
            if (signal.aborted || !stageEnabled()) return;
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
            if (signal.aborted || !stageEnabled()) return;
            const relevantRecords: MutationRecord[] = [];
            let hasChildList = false;
            let hasBrowserHoleAttr = false;
            for (const rec of records) {
              if (rec.type === 'attributes' && rec.attributeName === sidebarModifierAttr) {
                // Ctrl/Cmd modifier toggles are mirrored synchronously by their own observer;
                // never trigger full collector scans on every key press.
                continue;
              }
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
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !stageEnabled()) return;
      if (subPanelSyncQueued) return;
      subPanelSyncQueued = true;

      queueMicrotask(() => {
        subPanelSyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('sub-panel');
        syncAttrSet(stampedStageClear, clearTargets, 'data-apogee-stage-clear', true);
        syncSwarmStickyClips();
      });
    };

    const schedulePrimarySync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
      if (primarySyncQueued) return;
      primarySyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        primarySyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;

        const hostScheme = ctx.host.detectHostColorScheme();
        lastObservedHostScheme = hostScheme;
        const regionAFrame = ctx.host.measureRegionAFrame();
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('primary');
        const noBgTransitionTargets = ctx.host.collectStageNoBgTransitionTargets();
        const scrimTargets = ctx.host.collectStageScrimOverlays();
        const regionBTargets = ctx.host.collectRegionBBorderTargets();
        const unlockScrollers = ctx.host.collectBackdropUnlockScrollers();
        const topFadeViewports = ctx.host.collectConversationTopFadeViewports();
        const composerPartsList = ctx.host.collectComposerParts();
        const sidebarTargets = ctx.host.collectSidebarAccentHighlights();
        const rowFades = ctx.host.collectSidebarRowFades();
        const stickyHeaders = ctx.host.collectSidebarStickyHeaders();
        const modifierScopes = ctx.host.collectSidebarModifierScopes();
        const softGlassTargets = ctx.host.collectSoftGlassTargets();
        const popupFadeHosts = ctx.host.collectPopupFadeHosts();
        const occluders = ctx.host.collectNonGlassModalOccluders();
        const hasBrowserHole = ctx.host.hasActiveBrowserHole();
        const browserHoleEls = ctx.host.collectBrowserHoleElements();
        const browserHoleRects = ctx.host.collectBrowserHoleRects();

        bindRegionAResizeObservers();
        bindLayoutObservers();
        bindPortalObservers();
        bindSidebarModifierObservers(modifierScopes);

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !stageEnabled()) return;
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
          syncAttrSet(
            stampedTerminalTopDividers,
            regionBTargets.terminalTopDividers ?? [],
            'data-apogee-terminal-top-divider',
            true
          );
          syncAttrSet(
            stampedSidebarStickyClear,
            stickyHeaders,
            'data-apogee-sidebar-sticky-clear',
            true
          );
          applySidebarRowFades(rowFades);
          syncSidebarModifierMirrors(modifierScopes);
          applyBrowserHoleCutout(hasBrowserHole, browserHoleEls, browserHoleRects);
          applyComposerAdaptation(composerPartsList);
          syncRegionAGlass(regionAFrame);
          reconcilePlane2SoftGlass(softGlassTargets);
          bindConversationTopFadeObservers(topFadeViewports);
          syncConversationTopFades(topFadeViewports, true);
          syncPopupFadeHosts(popupFadeHosts);
          if (engine) {
            syncEnginePointLight(hostScheme);
            engine.setPointLightOccluderRects(occluders);
            engine.notifySurfacePositionChanged();
          }
        });
      });
    };

    const applyRootTokens = (
      targetDoc: Document,
      cfg: ApogeeConfig,
      resolved: ResolvedColorTheme,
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
      setAttrIfChanged(
        'data-apogee-color-theme',
        resolved.source === 'follow-background' ? 'follow-background' : resolved.preset
      );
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

      if (surfaceRole === 'sub-panel' && stageEnabled(cfg)) {
        setAttrIfChanged('data-apogee-stage-passthrough', '1');
      } else {
        removeAttrIfPresent('data-apogee-stage-passthrough');
      }

      // Apply discrete unified theme tokens (never animated via @property).
      setPropIfChanged('--apogee-zone-a', resolved.zoneA);
      setPropIfChanged('--apogee-zone-b', resolved.zoneB);
      setPropIfChanged('--apogee-bg-elevated', resolved.elevated);
      setPropIfChanged('--apogee-ink', resolved.ink);
      setPropIfChanged('--apogee-ink-muted', resolved.inkMuted);
      setPropIfChanged('--apogee-accent', resolved.accent);
      setPropIfChanged('--apogee-on-accent', resolved.onAccent);
      setPropIfChanged('--apogee-accent-soft', resolved.accentSoft);
      setPropIfChanged('--apogee-hairline', resolved.hairline);
      setPropIfChanged('--apogee-hairline-strong', resolved.hairlineStrong);
      setPropIfChanged('--apogee-top-sheen', resolved.topSheen);
      setPropIfChanged('--apogee-gradient-start', resolved.gradientStart);
      setPropIfChanged('--apogee-gradient-end', resolved.gradientEnd);
      setPropIfChanged('--apogee-gradient', buildLinearGradientCss(resolved.uiGradientStops));
      for (let i = 0; i < 6; i += 1) {
        setPropIfChanged(`--apogee-gradient-stop-${i}`, resolved.uiGradientStops[i]);
        setPropIfChanged(`--apogee-light-stop-${i}`, resolved.lightStops[i]);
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
      root.removeAttribute('data-apogee-color-theme');
      root.removeAttribute('data-apogee-scheme');
      root.removeAttribute('data-apogee-surface-role');
      root.removeAttribute('data-apogee-motion');
      root.removeAttribute('data-apogee-stage-active');
      root.removeAttribute('data-apogee-stage-passthrough');
      if (ctx.surfaceRole === 'primary') {
        root.removeAttribute('data-apogee-browser-hole-active');
      }
      for (const prop of THEME_CSS_PROPS) {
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
        lastObservedHostScheme = hostScheme;
        const resolved = resolveColorTheme(cfg, hostScheme, latestAdaptive);
        const active = stageEnabled(cfg);
        const stageActive = ctx.surfaceRole === 'primary' && active;

        applyRootTokens(doc, cfg, resolved, ctx.surfaceRole, stageActive);
        syncSurfaceBindings();

        if (stageActive) {
          ensureSoftGlassEngine();
          syncEnginePointLight(hostScheme);
          const effectiveTier = resolveEffectiveMotionTier(cfg.theme.motion, doc.defaultView);
          for (const entry of managedPlane2.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          schedulePrimarySync();
        } else if (ctx.surfaceRole === 'sub-panel' && active) {
          teardownSoftGlassPipeline();
          syncAttrSet(
            stampedStageClear,
            ctx.host.collectCanvasBackdropClearTargets('sub-panel'),
            'data-apogee-stage-clear',
            true
          );
          syncSwarmStickyClips();
        } else {
          teardownSoftGlassPipeline();
          clearSwarmStickyClips();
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
          if (records.every((r) => r.type !== 'childList' || isOwnedOnlyChildListMutation(r))) return;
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
          if (!stageEnabled()) return;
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
                if (signal.aborted || !stageEnabled()) return;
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

    // Observe host theme class/attribute/color-scheme and locale (`lang`) changes on <html> and <body>.
    // Guard `html[style]` strictly on scheme-change detection so Apogee's own `--apogee-*` writes
    // never re-trigger mutation loops.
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
        if (ctx.surfaceRole === 'primary' && stageEnabled()) {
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
      { attributes: true, attributeFilter: ['class', 'data-theme', 'lang', 'style'] },
      (records) => {
        let themeChanged = false;
        let langChanged = false;
        let styleChanged = false;
        for (const r of records) {
          if (r.type !== 'attributes') continue;
          if (r.attributeName === 'class' || r.attributeName === 'data-theme') {
            themeChanged = true;
          } else if (r.attributeName === 'lang') {
            langChanged = true;
          } else if (r.attributeName === 'style') {
            styleChanged = true;
          }
        }
        if (langChanged) {
          handleHostLocaleRemount();
        } else if (themeChanged) {
          applyVisualTargets(latestCfg, latestActivity);
        } else if (styleChanged) {
          const nextScheme = ctx.host.detectHostColorScheme();
          if (nextScheme !== lastObservedHostScheme) {
            applyVisualTargets(latestCfg, latestActivity);
          }
        }
      },
      signal
    );
    if (doc.body) {
      ctx.domHub.observeMutations(
        doc.body,
        { attributes: true, attributeFilter: ['class', 'data-theme', 'style', 'data-has-browser-hole'] },
        (records) => {
          let themeAttrChanged = false;
          let styleChanged = false;
          let browserHoleChanged = false;
          for (const r of records) {
            if (r.type !== 'attributes') continue;
            if (r.attributeName === 'class' || r.attributeName === 'data-theme') {
              themeAttrChanged = true;
            } else if (r.attributeName === 'style') {
              styleChanged = true;
            } else if (r.attributeName === 'data-has-browser-hole') {
              browserHoleChanged = true;
            }
          }
          if (themeAttrChanged) {
            applyVisualTargets(latestCfg, latestActivity);
          } else if (styleChanged) {
            const nextScheme = ctx.host.detectHostColorScheme();
            if (nextScheme !== lastObservedHostScheme) {
              applyVisualTargets(latestCfg, latestActivity);
            }
          }
          if (browserHoleChanged && ctx.surfaceRole === 'primary' && stageEnabled()) {
            applyImmediateFastTargets(records);
            syncBrowserHoleActiveAttrImmediate();
            scheduleBrowserHoleCutoutSync();
            schedulePrimarySync();
          }
        },
        signal
      );
    }

    try {
      const mql = doc.defaultView?.matchMedia?.('(prefers-color-scheme: light)');
      if (mql && typeof mql.addEventListener === 'function') {
        mql.addEventListener(
          'change',
          () => {
            if (!signal.aborted) {
              applyVisualTargets(latestCfg, latestActivity);
            }
          },
          { signal }
        );
      }
    } catch {
      // Ignore environments without matchMedia listener support.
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
          const relevant = records.filter(
            (r) => !isOwnedOnlyChildListMutation(r) && !isSwarmClipOnlyMutation(r)
          );
          if (relevant.length === 0) return;
          if (stageEnabled()) {
            scheduleSubPanelSync();
          }
        },
        signal
      );
      window.addEventListener(
        'resize',
        () => {
          if (!signal.aborted && stageEnabled()) {
            scheduleSubPanelSync();
          }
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
      if (stageEnabled() && ctx.surfaceRole === 'primary') {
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
        if (localeRemountTimer !== null) {
          clearTimeout(localeRemountTimer);
          localeRemountTimer = null;
        }
        detachShellObserver();
        detachLayoutObservers();
        teardownSoftGlassPipeline();
        clearSwarmStickyClips();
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
