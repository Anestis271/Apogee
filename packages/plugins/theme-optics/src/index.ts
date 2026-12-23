import type {
  ApogeePlugin,
  AuxSplitOverlayDescriptor,
  BoxRect,
  ComposerParts,
  HostPointerSnapshot,
  HostSlotId,
  HostTerminalHandle,
  HostTerminalProcess,
  HostThemeTokenSnapshot,
  HostXtermTerminal,
  PluginContext,
  PopupFadeHostDescriptor,
  RegionAFrame,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
  SwarmHiveStageDescriptor,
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
  buildHexagonPathData,
  buildLinearGradientCss,
  buildUnifiedPointLightPatch,
  getSharedSoftGlassEngine,
  isStageActive,
  observePostSmoothHeightResize,
  registerPostResizeBatchHook,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
  type GpuGlassClipRect,
  type GpuGlassEdgeAccent,
  type GpuGlassSurfaceDescriptor,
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
  '--apogee-success',
  '--apogee-warning',
  '--apogee-error',
  '--apogee-link',
  '--apogee-code-fg',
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

const TERMINAL_REJECTED_GENERIC_FAMILIES = new Set([
  'monospace',
  'sans-serif',
  'serif',
  'ui-monospace',
  'ui-sans-serif',
  'ui-serif',
  'ui-rounded',
  'system-ui',
  '-apple-system',
  'blinkmacsystemfont',
  'cursive',
  'fantasy',
  'emoji',
  'math',
  'fangsong',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'none',
  'normal',
  'default',
  'auto',
]);

const SAFE_TERMINAL_FONT_RE = /^[\p{L}\p{N} _.\-+]+$/u;
const MAX_TERMINAL_FONT_LEN = 128;
const MAX_TERMINAL_FONT_FAMILIES = 8;

const TERMINAL_FALLBACKS_WINDOWS = [
  'Maple Mono NF CN',
  'Maple Mono',
  'JetBrains Mono',
  'Cascadia Code',
  'Cascadia Mono',
  'Consolas',
  'Noto Sans SC',
  'Source Han Sans SC',
  'ui-monospace',
  'monospace',
] as const;

const TERMINAL_FALLBACKS_MACOS = [
  'Maple Mono NF CN',
  'Maple Mono',
  'SF Mono',
  'Menlo',
  'JetBrains Mono',
  'Cascadia Code',
  '-apple-system',
  'PingFang SC',
  'ui-monospace',
  'monospace',
] as const;

const TERMINAL_FALLBACKS_LINUX = [
  'Maple Mono NF CN',
  'Maple Mono',
  'JetBrains Mono',
  'Cascadia Code',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Noto Sans CJK SC',
  'Source Han Sans SC',
  'ui-monospace',
  'monospace',
] as const;

interface ManagedPlane2Surface {
  readonly hostEl: HTMLElement;
  readonly glassEl: HTMLElement;
  readonly plateEl: HTMLDivElement | null;
  readonly role: SoftGlassTargetRole;
  readonly mountMode: 'direct' | 'leaf-plate';
  readonly smoothHeightAllowed: boolean;
  readonly smoothHeightKey?: string;
  radiusPx: number;
  hiddenByOpacity: boolean;
  suspendTimerId: ReturnType<typeof setTimeout> | null;
  innerClearEl: HTMLElement | null;
  modalWrapperEl: HTMLElement | null;
  scrollBodyEl: HTMLElement | null;
  overflowUnlockEl: HTMLElement | null;
  overflowUnlockMode: 'visible' | 'clip-x' | null;
  floatingShelfEl: HTMLElement | null;
  floatingPresenceEl: HTMLElement | null;
  commentEditorEl: HTMLElement | null;
  commentContainerEl: HTMLElement | null;
  isFloatingComposer: boolean;
  mountedWithInlineRelative: boolean;
  dialogEnterRafId: number | null;
  dialogEnterTimerId: ReturnType<typeof setTimeout> | null;
  dialogEnterAc: AbortController | null;
  lastLayoutW: number;
  lastLayoutH: number;
  lastViewportInnerW: number;
  lastDocClientW: number;
  readonly handle: SurfaceHandle;
  readonly smoothHeight: SmoothHeightHandle | null;
}

interface ManagedConvFadeViewport {
  readonly vp: HTMLElement;
  readonly groupId: string;
  targetFadePx: number;
  gpuIsolated: boolean;
  mode: '' | 'top' | 'bottom' | 'both';
  topVal: string;
  bottomVal: string;
  effTopPx: number;
  effBottomPx: number;
  scrollTop: number;
  contentEl: HTMLElement | null;
}

interface ManagedGpuCard {
  readonly id: string;
  readonly hostEl: HTMLElement;
  readonly role: SoftGlassTargetRole;
  readonly blitCanvas: HTMLCanvasElement | null;
  overflowUnlockEl: HTMLElement | null;
  overflowUnlockMode: 'visible' | 'clip-x' | null;
  readonly smoothHeightAllowed: boolean;
  readonly smoothHeightKey?: string;
  radiusPx: number;
  lastLayoutW: number;
  lastLayoutH: number;
  lastObservedW: number;
  lastObservedH: number;
  lastViewportInnerW: number;
  lastDocClientW: number;
  readonly smoothHeight: SmoothHeightHandle | null;
  readonly unobserveResize: () => void;
}

interface SubPanelPublishedSurface {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  shape?: SoftGlassShape;
  clipRect?: GpuGlassClipRect | null;
  zOrder?: number;
  edgeAccent?: GpuGlassEdgeAccent | null;
}

interface ManagedHiveCell {
  readonly cellKey: string;
  readonly hostEl: HTMLDivElement;
  readonly plateEl: HTMLDivElement;
  readonly handle: SurfaceHandle;
  geomKey: string;
  cornerRadius: number;
  width: number;
  height: number;
}

interface ManagedHiveStage {
  readonly stageEl: HTMLElement;
  svgEl: SVGElement;
  beesEl: HTMLElement | null;
  viewEl: HTMLElement | null;
  readonly glassLayerEl: HTMLDivElement;
  readonly progOverlayEl: SVGSVGElement;
  readonly cells: Map<string, ManagedHiveCell>;
  readonly stampedClearCells: Set<SVGElement>;
  readonly stampedHiddenProgs: Set<SVGElement>;
  stampedSelRing: SVGElement | null;
  scrollAc: AbortController | null;
  overlayKey: string;
  gpuDelegated: boolean;
  lastCells: readonly SwarmHiveCellDescriptor[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SUBPANEL_BRIDGE_FALLBACK_TYPE = 'apogee:subpanel-pointer';
const SUBPANEL_GLASS_READY_TYPE = 'apogee:subpanel-glass-ready';
const SUBPANEL_GPU_MODE_TYPE = 'apogee:subpanel-gpu-glass-mode';
const SUBPANEL_GLASS_SURFACES_TYPE = 'apogee:subpanel-glass-surfaces';
const SUBPANEL_BRIDGE_PROXIMITY_PX = 520;
const FLOATING_BTN_SUSPEND_DELAY_MS = 130;
const REGION_A_GPU_SURFACE_ID = 'primary:region-a';
const INV_SQRT3_HALF = 2 / Math.sqrt(3);
const SQRT3 = Math.sqrt(3);

/**
 * Resolves a Soft-Glass-proportioned hexagonal corner radius (`10..20px`, ~`19%` of circumradius)
 * so rounded honeycomb vertices carry RGB dispersion and 3D cursor light smoothly without pinching
 * while preserving flat parallel honeycomb seams and inner bee/label clearance.
 */
function resolveHiveHexCornerRadius(circumradius: number): number {
  if (!Number.isFinite(circumradius) || circumradius <= 0) return 10;
  return Number(Math.max(10, Math.min(20, circumradius * 0.19)).toFixed(2));
}

/**
 * Maps a Swarm Hive cell's progress, status, and selection state into an optical Edge-Lit Prism
 * Rim descriptor (`GpuGlassEdgeAccent`) rendered natively inside the WebGL2 glass bevel.
 */
function resolveHiveCellEdgeAccent(
  cell: SwarmHiveCellDescriptor,
  isLight: boolean,
  accentHex: string,
  semantic?: { success?: string; warning?: string; error?: string }
): GpuGlassEdgeAccent | null {
  const okColor = semantic?.success || (isLight ? '#169c5b' : '#42d98e');
  const warnColor = semantic?.warning || (isLight ? '#b87206' : '#f5b041');
  const badColor = semantic?.error || (isLight ? '#dc2626' : '#f87171');
  const selColor = accentHex || (isLight ? '#2563eb' : '#5b8cff');

  if (cell.selected) {
    return {
      color: selColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.92 : 0.96,
      washOpacity: isLight ? 0.07 : 0.055,
      outerHaloOpacity: isLight ? 0.42 : 0.56,
    };
  }

  const prog = Number.isFinite(cell.progress) ? Math.max(0, Math.min(1, cell.progress)) : 0;
  if (prog > 0.001) {
    const settled = prog >= 0.999;
    return {
      color: cell.status === 'bad' ? badColor : okColor,
      progress: Number(prog.toFixed(3)),
      startAngleDeg: -120,
      intensity: settled ? (isLight ? 0.58 : 0.52) : isLight ? 0.88 : 0.94,
      washOpacity: settled
        ? isLight
          ? 0.045
          : 0.028
        : cell.status === 'bad'
          ? isLight
            ? 0.07
            : 0.05
          : cell.status === 'warn'
            ? isLight
              ? 0.065
              : 0.045
            : isLight
              ? 0.04
              : 0.025,
      outerHaloOpacity: settled ? 0 : 0.14,
    };
  }

  if (cell.status === 'bad') {
    return {
      color: badColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.72 : 0.68,
      washOpacity: isLight ? 0.075 : 0.055,
      outerHaloOpacity: 0.1,
    };
  }
  if (cell.status === 'warn') {
    return {
      color: warnColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.68 : 0.62,
      washOpacity: isLight ? 0.07 : 0.05,
      outerHaloOpacity: 0.08,
    };
  }
  if (cell.status === 'busy') {
    return {
      color: selColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.5 : 0.45,
      washOpacity: isLight ? 0.06 : 0.04,
      outerHaloOpacity: 0.06,
    };
  }
  if (cell.status === 'full') {
    return {
      color: okColor,
      progress: 1,
      startAngleDeg: -120,
      intensity: isLight ? 0.58 : 0.52,
      washOpacity: isLight ? 0.045 : 0.028,
      outerHaloOpacity: 0,
    };
  }
  return null;
}

type PopupFadeAppliedPhase = 'starting' | 'entering' | 'ending' | 'steady';

interface ManagedPopupFadeHost {
  readonly element: HTMLElement;
  phase: PopupFadeAppliedPhase;
  enterRafId: number | null;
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

function sanitizeTerminalFontTokens(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  const bounded = raw.slice(0, 1024);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of bounded.split(',')) {
    if (out.length >= MAX_TERMINAL_FONT_FAMILIES) break;
    let token = part.trim();
    while (
      token.length >= 2 &&
      ((token.startsWith('"') && token.endsWith('"')) ||
        (token.startsWith("'") && token.endsWith("'")))
    ) {
      token = token.slice(1, -1).trim();
    }
    if (!token || token.length > MAX_TERMINAL_FONT_LEN) continue;
    if (!SAFE_TERMINAL_FONT_RE.test(token)) continue;
    const key = token.toLowerCase();
    if (TERMINAL_REJECTED_GENERIC_FAMILIES.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

function resolveTerminalPlatform(platform?: string | null): 'macos' | 'linux' | 'windows' {
  if (typeof platform === 'string' && platform.trim().length > 0) {
    const p = platform.trim().toLowerCase();
    if (p.includes('mac') || p.includes('darwin')) return 'macos';
    if (p.includes('linux') || p.includes('bsd') || p.includes('unix')) return 'linux';
    if (p.includes('win')) return 'windows';
  }
  if (isMacPlatform()) return 'macos';
  if (typeof navigator !== 'undefined') {
    const p = typeof navigator.platform === 'string' ? navigator.platform : '';
    const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    if (/linux/i.test(p) || /\blinux\b/i.test(ua)) return 'linux';
  }
  return 'windows';
}

/**
 * Builds a concrete, Canvas2D/OffscreenCanvas-safe xterm.js `fontFamily` stack (NEVER emitting
 * CSS custom properties like `var(...)`).
 *
 * Priority:
 *   1. Sanitized `overrideFont` (`cfg.typography.terminalFontFamily`)
 *   2. Sanitized `systemTerminalFont` (`capabilities.systemTerminalFont`)
 *   3. Platform fallback (`Maple Mono NF CN` / `Maple Mono` + platform monospace first, then CJK
 *      fallback strictly AFTER monospace, ending with `ui-monospace, monospace`).
 */
export function buildTerminalFontStack(
  overrideFont?: string | null,
  systemTerminalFont?: string | null,
  platform?: string | null
): string {
  const overrideTokens = sanitizeTerminalFontTokens(overrideFont);
  const primaryTokens =
    overrideTokens.length > 0 ? overrideTokens : sanitizeTerminalFontTokens(systemTerminalFont);
  const resolvedPlatform = resolveTerminalPlatform(platform);
  const fallbacks =
    resolvedPlatform === 'macos'
      ? TERMINAL_FALLBACKS_MACOS
      : resolvedPlatform === 'linux'
        ? TERMINAL_FALLBACKS_LINUX
        : TERMINAL_FALLBACKS_WINDOWS;

  const seen = new Set<string>();
  const out: string[] = [];
  const push = (token: string) => {
    const key = token.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(quoteFontToken(token));
  };

  for (const token of primaryTokens) {
    push(token);
  }
  for (const fb of fallbacks) {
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
function isFloatingOverlayRole(role: string | null | undefined): boolean {
  return role === 'menu' || role === 'popover' || role === 'dialog';
}

function hasSoftGlassAncestor(el: HTMLElement, candidateRole?: SoftGlassTargetRole): boolean {
  const isFloatingOverlayCandidate = isFloatingOverlayRole(candidateRole);
  let cur: Node | null = el.parentNode;
  while (cur) {
    if (cur instanceof HTMLElement) {
      if (cur.getAttribute('data-apogee-glass-attached') === '1') {
        return true;
      }
      if (cur.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
        const hostRole = cur.getAttribute('data-apogee-glass-role');
        const allowsFloatingOverlayChild =
          hostRole === 'menu' ||
          hostRole === 'dialog' ||
          (hostRole === 'popover' && candidateRole === 'menu') ||
          (hostRole === 'composer' && cur.getAttribute('data-apogee-floating-composer') === '1');
        if (!isFloatingOverlayCandidate || !allowsFloatingOverlayChild) {
          return true;
        }
      }
      if (cur.getAttribute('data-apogee-gpu-glass-host') === '1') {
        return true;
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

function hasSoftGlassDescendant(el: HTMLElement, allowFloatingOverlays = false): boolean {
  const nodes = el.querySelectorAll<HTMLElement>(
    '[data-apogee-glass-attached="1"], [data-apogee-gpu-glass-host="1"]'
  );
  if (nodes.length === 0) return false;
  if (!allowFloatingOverlays) return true;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const hostEl =
      node.getAttribute('data-apogee-glass-plate') === '1' ? node.parentElement : node;
    const role = hostEl?.getAttribute('data-apogee-glass-role');
    if (!isFloatingOverlayRole(role)) {
      return true;
    }
  }
  return false;
}

function sortTargetsAncestorsFirst(
  targets: readonly SoftGlassTargetDescriptor[]
): SoftGlassTargetDescriptor[] {
  if (targets.length <= 1) return [...targets];
  const computeDepth = (el: HTMLElement): number => {
    let depth = 0;
    let cur: Node | null = el.parentNode;
    while (cur) {
      depth += 1;
      if (cur.parentNode) {
        cur = cur.parentNode;
      } else if (cur.nodeType === 11 && 'host' in cur) {
        cur = (cur as ShadowRoot).host;
      } else {
        cur = null;
      }
    }
    return depth;
  };
  return targets
    .map((target, index) => ({ target, depth: computeDepth(target.element), index }))
    .sort((a, b) => a.depth - b.depth || a.index - b.index)
    .map((item) => item.target);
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
    const stampedHostWallpapers = new Set<HTMLElement>();
    const stampedHostFrostedPills = new Set<HTMLElement>();
    const stampedHostHomeGlowSheets = new Set<HTMLElement>();
    const stampedRegionBShells = new Set<HTMLElement>();
    const stampedRegionBBodies = new Set<HTMLElement>();
    const stampedSidePanelDividers = new Set<HTMLElement>();
    const stampedBackdropUnlock = new Set<HTMLElement>();
    const stampedConvViewports = new Set<HTMLElement>();
    const stampedSidebarAccents = new Set<HTMLElement>();
    const stampedRowMaskClear = new Set<HTMLElement>();
    const stampedTerminalTopDividers = new Set<HTMLElement>();
    const stampedSidebarStickyClear = new Set<HTMLElement>();
    const stampedReviewStickyWraps = new Set<HTMLElement>();
    const stampedReviewStickyHeaders = new Set<HTMLElement>();
    const stampedReviewStickyInners = new Set<HTMLElement>();
    const stampedCodeHeaders = new Set<HTMLElement>();
    const stampedCodeNested = new Set<HTMLElement>();
    const stampedToggleGroups = new Set<HTMLElement>();
    const stampedToolbarClears = new Set<HTMLElement>();
    const stampedFloatingWells = new Set<HTMLElement>();
    const stampedStickyBanners = new Set<HTMLElement>();
    const managedReviewStickyCanvases = new Map<
      HTMLElement,
      {
        id: string;
        headerEl: HTMLElement;
        canvas: HTMLCanvasElement;
        lastObservedW: number;
        lastObservedH: number;
        unobserveResize: () => void;
      }
    >();
    let reviewStickySeq = 0;
    let unregisterGpuResizeBatchHook: (() => void) | null = null;
    let gpuCardResizeDirty = false;
    let reviewStickyResizeDirty = false;
    const stampedSplitOverlaid = new Set<HTMLElement>();
    const activeSplitClipAnims = new Map<
      HTMLElement,
      {
        anim: Animation | null;
        mode: 'maximizing' | 'restoring';
        axis: 'x' | 'y';
        fillEdge: AuxSplitOverlayDescriptor['fillEdge'];
        fullSizePx: number;
        frozenChildren: HTMLElement[];
        completed: boolean;
      }
    >();
    const stampedRowFadeRows = new Set<HTMLElement>();
    const stampedRowFadeTitles = new Set<HTMLElement>();
    const stampedModifierMirrors = new Set<HTMLElement>();
    const stampedSwarmToolbars = new Set<HTMLElement>();
    const stampedSwarmToolbarStuck = new Set<HTMLElement>();
    const stampedSwarmTabPanes = new Set<HTMLElement>();
    const stampedTopFadeEls = new Set<HTMLElement>();
    const stampedBottomFadeEls = new Set<HTMLElement>();
    const mirroredDocs = new Set<Document>();
    const sidebarModifierAttr = ctx.host.getSidebarModifierHeldAttribute();

    let observedTopFadeViewports: HTMLElement[] = [];
    let topFadeObserverAc: AbortController | null = null;
    let cachedVpGlassHosts: HTMLElement[] = [];
    const managedConvViewports = new Map<HTMLElement, ManagedConvFadeViewport>();
    let convViewportSeq = 0;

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
    const managedGpuCards = new Map<HTMLElement, ManagedGpuCard>();
    const managedHiveStages = new Map<HTMLElement, ManagedHiveStage>();
    const managedPopupFadeHosts = new Map<HTMLElement, ManagedPopupFadeHost>();

    let cachedSubPanelIframes: SubPanelIframeTarget[] = [];
    const bridgedIframeActive = new WeakMap<HTMLIFrameElement, boolean>();
    const bridgedIframeGpuMode = new WeakMap<HTMLIFrameElement, boolean>();
    const iframeOwnerIds = new WeakMap<HTMLIFrameElement, string>();
    const cachedSubPanelPayloads = new WeakMap<
      HTMLIFrameElement,
      { clipTopPx: number; surfaces: SubPanelPublishedSurface[] }
    >();
    let iframeOwnerSeq = 0;
    let gpuCardSeq = 0;
    let subPanelGpuDelegated = false;
    let subPanelPublishRafId: number | null = null;
    let lastPublishedSubPanelSig = '';
    let swarmLastHeaderEl: HTMLElement | null = null;
    let observedFloatingBtnEls: HTMLElement[] = [];
    let floatingBtnObserverAc: AbortController | null = null;
    let subPanelScrollAc: AbortController | null = null;
    let subPanelInteractionAc: AbortController | null = null;

    let latestCfg: ApogeeConfig = ctx.getConfig();
    let latestActivity: ActivityState = ctx.perf.state;
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();
    let lastObservedHostScheme: 'dark' | 'light' = ctx.host.detectHostColorScheme();
    const readHostTokensSafe = (): HostThemeTokenSnapshot | null =>
      typeof ctx.host.readHostThemeTokens === 'function' ? ctx.host.readHostThemeTokens() : null;
    const fingerprintHostTokens = (t: HostThemeTokenSnapshot | null): string =>
      t
        ? `${t.background ?? ''}|${t.foreground ?? ''}|${t.primary ?? ''}|${t.primaryForeground ?? ''}|${t.link ?? ''}|${t.success ?? ''}|${t.warning ?? ''}|${t.error ?? ''}|${t.codeForeground ?? ''}`
        : '';
    let lastHostTokenFingerprint = fingerprintHostTokens(readHostTokensSafe());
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
    const stampedComposerSnowDismisses = new Set<HTMLElement>();
    const stampedComposerContextWrappers = new Set<HTMLElement>();
    const stampedFloatingPresences = new Set<HTMLElement>();
    const activeComposerPairs = new Map<HTMLElement, HTMLElement>();

    let observedLayoutRoots: HTMLElement[] = [];
    let layoutObserverAc: AbortController | null = null;
    let observedPortalRoots: HTMLElement[] = [];
    let portalObserverAc: AbortController | null = null;
    let observedOverflowUnlockEls: HTMLElement[] = [];
    let overflowUnlockObserverAc: AbortController | null = null;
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
    let primarySyncDeferredForAuxSplit = false;
    let auxSplitDeferFallbackTimerId: ReturnType<typeof setTimeout> | null = null;
    let regionAGeomSyncQueued = false;
    let auxPosSyncQueued = false;
    let auxMainPaneResized = false;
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

    const getIframeOwnerId = (iframe: HTMLIFrameElement): string => {
      let id = iframeOwnerIds.get(iframe);
      if (!id) {
        iframeOwnerSeq += 1;
        id = `subpanel-${iframeOwnerSeq}`;
        iframeOwnerIds.set(iframe, id);
      }
      return id;
    };

    const postGpuModeToSubPanel = (target: SubPanelIframeTarget, enabled: boolean) => {
      if (!target.iframe.isConnected) return;
      const win = target.iframe.contentWindow;
      if (!win) return;
      try {
        win.postMessage(
          { type: SUBPANEL_GPU_MODE_TYPE, enabled: Boolean(enabled) },
          target.targetOrigin
        );
        bridgedIframeGpuMode.set(target.iframe, Boolean(enabled));
      } catch {
        // Ignore cross-origin / torn-down frame postMessage errors.
      }
    };

    const projectSubPanelSurfacesToGpu = (
      target: SubPanelIframeTarget,
      payload: { clipTopPx: number; surfaces: SubPanelPublishedSurface[] },
      immediate = false
    ) => {
      if (!softGlassEngine || softGlassEngine.isDisposed() || !softGlassEngine.isGpuGlassActive()) {
        return;
      }
      const ownerId = getIframeOwnerId(target.iframe);
      const ir = target.rect;
      if (ir.width <= 0 || ir.height <= 0 || payload.surfaces.length === 0) {
        softGlassEngine.clearGpuOwnerSurfaces(ownerId);
        return;
      }
      const clipTop = Number.isFinite(payload.clipTopPx) ? Math.max(0, payload.clipTopPx) : 0;
      const iframeBounds: GpuGlassClipRect = {
        left: ir.left,
        top: ir.top + clipTop,
        right: ir.left + ir.width,
        bottom: ir.top + ir.height,
      };
      const projected: GpuGlassSurfaceDescriptor[] = [];
      for (let i = 0; i < payload.surfaces.length; i += 1) {
        const s = payload.surfaces[i];
        let clipRect: GpuGlassClipRect | null = iframeBounds;
        if (s.clipRect) {
          clipRect = {
            left: Math.max(iframeBounds.left, ir.left + s.clipRect.left),
            top: Math.max(iframeBounds.top, ir.top + s.clipRect.top),
            right: Math.min(iframeBounds.right, ir.left + s.clipRect.right),
            bottom: Math.min(iframeBounds.bottom, ir.top + s.clipRect.bottom),
          };
        }
        projected.push({
          id: `${ownerId}:${s.id}`,
          owner: ownerId,
          left: ir.left + s.left,
          top: ir.top + s.top,
          width: s.width,
          height: s.height,
          shape: s.shape,
          cornerRadius: s.cornerRadius,
          squircleExponent: s.squircleExponent,
          clipRect,
          pointLight: true,
          zOrder: s.zOrder ?? 5,
          edgeAccent: s.edgeAccent ?? null,
        });
      }
      softGlassEngine.replaceGpuOwnerSurfaces(ownerId, projected, iframeBounds, immediate);
    };

    const syncAllSubPanelGpuModes = (enabled: boolean) => {
      if (ctx.surfaceRole !== 'primary') return;
      for (let i = 0; i < cachedSubPanelIframes.length; i += 1) {
        const target = cachedSubPanelIframes[i];
        postGpuModeToSubPanel(target, enabled);
        if (enabled) {
          const cached = cachedSubPanelPayloads.get(target.iframe);
          if (cached) {
            projectSubPanelSurfacesToGpu(target, cached);
          }
        } else {
          softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(target.iframe));
        }
      }
    };

    const postPointerToSubPanelIframe = (
      target: SubPanelIframeTarget,
      x: number,
      y: number,
      inside: boolean
    ) => {
      if (!target.iframe.isConnected) return;
      const win = target.iframe.contentWindow;
      if (!win) return;
      try {
        win.postMessage(
          {
            type: ctx.pointer?.bridgeMessageType ?? SUBPANEL_BRIDGE_FALLBACK_TYPE,
            x,
            y,
            inside,
          },
          target.targetOrigin
        );
      } catch {
        // Ignore cross-origin / torn-down frame postMessage errors.
      }
    };

    const forwardPointerToSubPanels = (snap: HostPointerSnapshot) => {
      if (ctx.surfaceRole !== 'primary' || cachedSubPanelIframes.length === 0) return;
      for (let i = 0; i < cachedSubPanelIframes.length; i += 1) {
        const target = cachedSubPanelIframes[i];
        if (!target.iframe.isConnected) continue;
        const localX = snap.x - target.rect.left;
        const localY = snap.y - target.rect.top;
        const inProx =
          snap.inside &&
          Number.isFinite(localX) &&
          Number.isFinite(localY) &&
          localX >= -SUBPANEL_BRIDGE_PROXIMITY_PX &&
          localX <= target.rect.width + SUBPANEL_BRIDGE_PROXIMITY_PX &&
          localY >= -SUBPANEL_BRIDGE_PROXIMITY_PX &&
          localY <= target.rect.height + SUBPANEL_BRIDGE_PROXIMITY_PX;
        const wasActive = bridgedIframeActive.get(target.iframe) === true;
        if (inProx) {
          bridgedIframeActive.set(target.iframe, true);
          postPointerToSubPanelIframe(target, localX, localY, true);
        } else if (wasActive) {
          bridgedIframeActive.set(target.iframe, false);
          postPointerToSubPanelIframe(target, localX, localY, false);
        }
      }
    };

    const clearSubPanelPointerBridge = () => {
      for (let i = 0; i < cachedSubPanelIframes.length; i += 1) {
        const target = cachedSubPanelIframes[i];
        if (bridgedIframeActive.get(target.iframe) === true) {
          bridgedIframeActive.set(target.iframe, false);
          postPointerToSubPanelIframe(target, -9999, -9999, false);
        }
        if (bridgedIframeGpuMode.get(target.iframe) === true) {
          postGpuModeToSubPanel(target, false);
        }
        softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(target.iframe));
      }
      cachedSubPanelIframes = [];
    };

    const refreshSubPanelIframes = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearSubPanelPointerBridge();
        return;
      }
      const next =
        typeof ctx.host.collectSubPanelIframes === 'function'
          ? ctx.host.collectSubPanelIframes()
          : [];
      const nextSet = new Set(next.map((t) => t.iframe));
      for (let i = 0; i < cachedSubPanelIframes.length; i += 1) {
        const prev = cachedSubPanelIframes[i];
        if (!nextSet.has(prev.iframe)) {
          if (bridgedIframeActive.get(prev.iframe) === true) {
            bridgedIframeActive.set(prev.iframe, false);
            postPointerToSubPanelIframe(prev, -9999, -9999, false);
          }
          softGlassEngine?.clearGpuOwnerSurfaces(getIframeOwnerId(prev.iframe));
          cachedSubPanelPayloads.delete(prev.iframe);
        }
      }
      cachedSubPanelIframes = next;
      const gpuActive = Boolean(softGlassEngine?.isGpuGlassActive());
      for (let i = 0; i < next.length; i += 1) {
        const target = next[i];
        const prevMode = bridgedIframeGpuMode.get(target.iframe);
        if (gpuActive) {
          if (prevMode !== true) {
            postGpuModeToSubPanel(target, true);
          }
          const cached = cachedSubPanelPayloads.get(target.iframe);
          if (cached) {
            projectSubPanelSurfacesToGpu(target, cached);
          }
        } else if (prevMode === true) {
          postGpuModeToSubPanel(target, false);
        }
      }
      if (ctx.pointer && ctx.pointer.state.inside && next.length > 0) {
        forwardPointerToSubPanels(ctx.pointer.state);
      }
    };

    const detachPointerSub = () => {
      pointerSubAc?.abort();
      pointerSubAc = null;
      if (softGlassEngine && !softGlassEngine.isDisposed()) {
        softGlassEngine.setExternalPointerControlled(false);
      }
    };

    const syncGpuGlassActiveRootAttr = (active: boolean) => {
      if (ctx.surfaceRole !== 'primary') return;
      const shouldSet = active && stageEnabled() && !signal.aborted;
      if (shouldSet) {
        if (html.getAttribute('data-apogee-gpu-glass-active') !== '1') {
          html.setAttribute('data-apogee-gpu-glass-active', '1');
        }
      } else if (html.hasAttribute('data-apogee-gpu-glass-active')) {
        html.removeAttribute('data-apogee-gpu-glass-active');
      }
    };

    const ensureSoftGlassEngine = (): SoftGlassEngine | null => {
      if (
        signal.aborted ||
        (ctx.surfaceRole !== 'primary' && ctx.surfaceRole !== 'sub-panel') ||
        !stageEnabled()
      ) {
        return null;
      }
      if (!softGlassEngine) {
        softGlassEngine = getSharedSoftGlassEngine(doc);
        ownsEngineRef = true;
        if (ctx.surfaceRole === 'primary') {
          softGlassEngine.enableGpuGlass((active) => {
            syncGpuGlassActiveRootAttr(active);
            if (signal.aborted || !stageEnabled()) return;
            syncAllSubPanelGpuModes(active);
            schedulePrimarySync();
          });
          syncGpuGlassActiveRootAttr(softGlassEngine.isGpuGlassActive());
          const zoneB = doc.documentElement?.style.getPropertyValue('--apogee-zone-b');
          if (zoneB) {
            softGlassEngine.setGpuStageBackdropColor(zoneB);
          }
        }
        if (ctx.pointer) {
          softGlassEngine.setExternalPointerControlled(true);
          const pAc = new AbortController();
          pointerSubAc = pAc;
          ctx.pointer.subscribe((snap) => {
            if (signal.aborted || !softGlassEngine || softGlassEngine.isDisposed()) return;
            softGlassEngine.setPointLightCursor(snap.x, snap.y, snap.inside, false);
            if (ctx.surfaceRole === 'primary') {
              forwardPointerToSubPanels(snap);
            }
          }, pAc.signal);
          const initSnap = ctx.pointer.state;
          if (initSnap.inside) {
            softGlassEngine.setPointLightCursor(initSnap.x, initSnap.y, true, false);
            if (ctx.surfaceRole === 'primary') {
              forwardPointerToSubPanels(initSnap);
            }
          }
        }
      }
      return softGlassEngine;
    };

    const syncEnginePointLight = (hostScheme: 'dark' | 'light') => {
      if (!softGlassEngine || softGlassEngine.isDisposed()) return;
      const patch = buildUnifiedPointLightPatch(
        latestCfg,
        hostScheme,
        latestAdaptive,
        readHostTokensSafe()
      );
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
      syncAttrSet(stampedComposerSnowDismisses, [], 'data-apogee-composer-snow-dismiss', false);
      syncAttrSet(stampedComposerContextWrappers, [], 'data-apogee-composer-context-wrapper', false);
    };

    const detachComposerResizeObservers = () => {
      composerResizeAc?.abort();
      composerResizeAc = null;
      observedComposerResizeEls = [];
    };

    // ---- Sidebar / History / Review file row title alpha fades (hover actions & Ctrl/Cmd shortcut badges) ----
    const clearRowFadeRow = (row: HTMLElement) => {
      row.removeAttribute('data-apogee-row-mask-host');
      row.removeAttribute('data-apogee-row-has-hover-fade');
      row.removeAttribute('data-apogee-row-has-shortcut');
      row.removeAttribute('data-apogee-row-focus-within');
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
      const rowFlags = new Map<
        HTMLElement,
        { hasHover: boolean; hasShortcut: boolean; focusWithin: boolean }
      >();
      for (const desc of live) {
        const hoverPx = Number.isFinite(desc.hoverFadeEndPx) ? Math.max(0, desc.hoverFadeEndPx) : 0;
        const shortcutPx = Number.isFinite(desc.shortcutFadeEndPx)
          ? Math.max(0, desc.shortcutFadeEndPx)
          : 0;
        const prev = rowFlags.get(desc.row);
        if (prev) {
          prev.hasHover = prev.hasHover || hoverPx > 0;
          prev.hasShortcut = prev.hasShortcut || (desc.hasShortcut && shortcutPx > 0);
          prev.focusWithin = prev.focusWithin || Boolean(desc.fadeOnFocusWithin);
        } else {
          rowFlags.set(desc.row, {
            hasHover: hoverPx > 0,
            hasShortcut: desc.hasShortcut && shortcutPx > 0,
            focusWithin: Boolean(desc.fadeOnFocusWithin),
          });
        }
        toggleAttr(desc.titleEl, 'data-apogee-row-title', true);
        setStylePropIfChanged(desc.titleEl, '--apogee-row-hover-fade-end', `${hoverPx}px`);
        setStylePropIfChanged(desc.titleEl, '--apogee-row-shortcut-fade-end', `${shortcutPx}px`);
        stampedRowFadeTitles.add(desc.titleEl);
      }
      for (const [row, flags] of rowFlags) {
        toggleAttr(row, 'data-apogee-row-mask-host', true);
        toggleAttr(row, 'data-apogee-row-has-hover-fade', flags.hasHover);
        toggleAttr(row, 'data-apogee-row-has-shortcut', flags.hasShortcut);
        toggleAttr(row, 'data-apogee-row-focus-within', flags.focusWithin);
        stampedRowFadeRows.add(row);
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
      syncAttrSet(stampedSwarmTabPanes, [], 'data-apogee-swarm-tab-pane', false);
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
        tabPanes,
      } = ctx.host.collectSwarmStickyClipTargets();
      swarmLastHeaderEl = headerEl ?? null;
      syncAttrSet(stampedSwarmTabPanes, tabPanes ?? [], 'data-apogee-swarm-tab-pane', true);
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

    const clearBottomFadeEl = (el: HTMLElement) => {
      el.removeAttribute('data-apogee-bottom-fade');
      el.style.removeProperty('--apogee-bottom-fade-start');
      el.style.removeProperty('--apogee-bottom-fade-end');
    };

    const clearNativeConvFadeVp = (vp: HTMLElement, meta?: ManagedConvFadeViewport) => {
      if (vp.hasAttribute('data-apogee-conv-gpu-isolated')) {
        vp.removeAttribute('data-apogee-conv-gpu-isolated');
      }
      if (vp.hasAttribute('data-apogee-conv-fade-vp')) {
        vp.removeAttribute('data-apogee-conv-fade-vp');
      }
      if (vp.style.getPropertyValue('--apogee-vp-fade-top')) {
        vp.style.removeProperty('--apogee-vp-fade-top');
      }
      if (vp.style.getPropertyValue('--apogee-vp-fade-bottom')) {
        vp.style.removeProperty('--apogee-vp-fade-bottom');
      }
      if (meta) {
        meta.gpuIsolated = false;
        meta.mode = '';
        meta.topVal = '';
        meta.bottomVal = '';
        meta.effTopPx = 0;
        meta.effBottomPx = 0;
      }
    };

    const ensureConvFadeViewportMeta = (vp: HTMLElement): ManagedConvFadeViewport => {
      let meta = managedConvViewports.get(vp);
      if (!meta) {
        convViewportSeq += 1;
        meta = {
          vp,
          groupId: `conv-vp-${convViewportSeq}`,
          targetFadePx: parseTopFadeSpanPx(vp),
          gpuIsolated: false,
          mode: '',
          topVal: '',
          bottomVal: '',
          effTopPx: 0,
          effBottomPx: 0,
          scrollTop: 0,
          contentEl: vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null,
        };
        managedConvViewports.set(vp, meta);
      }
      return meta;
    };

    const hasTier2SurfaceInsideVp = (vp: HTMLElement): boolean => {
      for (const entry of managedPlane2.values()) {
        if (entry.hostEl.isConnected && vp.contains(entry.hostEl)) {
          return true;
        }
      }
      return false;
    };

    const computeVpEdgeFades = (
      vp: HTMLElement,
      targetFadePx: number
    ): { scrollTop: number; effTopFadePx: number; effBottomFadePx: number } | null => {
      const rawScrollTop = vp.scrollTop || 0;
      if (!Number.isFinite(rawScrollTop)) return null;
      const scrollTop = Math.max(0, rawScrollTop);
      let clientHeight = vp.clientHeight || 0;
      if (clientHeight <= 0) {
        const vpRect = vp.getBoundingClientRect();
        if (vpRect.height <= 0 || vpRect.width <= 0) return null;
        clientHeight = vpRect.height;
      }
      const rawTopFadePx = scrollTop > 0.5 ? Math.min(targetFadePx, scrollTop) : 0;
      const scrollHeight = vp.scrollHeight || 0;
      const maxScrollTop =
        Number.isFinite(scrollHeight) &&
        Number.isFinite(clientHeight) &&
        scrollHeight > clientHeight
          ? scrollHeight - clientHeight
          : 0;
      const remainingBottom = Math.max(0, maxScrollTop - scrollTop);
      const rawBottomFadePx = remainingBottom > 0.5 ? Math.min(targetFadePx, remainingBottom) : 0;
      const bothActive = rawTopFadePx > 0.5 && rawBottomFadePx > 0.5;
      const maxSpan = bothActive ? clientHeight * 0.5 : clientHeight;
      const effTopFadePx = rawTopFadePx > 0.5 ? Math.min(rawTopFadePx, maxSpan) : 0;
      const effBottomFadePx = rawBottomFadePx > 0.5 ? Math.min(rawBottomFadePx, maxSpan) : 0;
      return { scrollTop, effTopFadePx, effBottomFadePx };
    };

    const applyNativeConvFadeForVp = (meta: ManagedConvFadeViewport): boolean => {
      const { vp } = meta;
      if (!vp.isConnected) {
        clearNativeConvFadeVp(vp, meta);
        return false;
      }
      const metrics = computeVpEdgeFades(vp, meta.targetFadePx);
      if (!metrics) {
        clearNativeConvFadeVp(vp, meta);
        softGlassEngine?.setGpuScrollGroupState(meta.groupId, 0, 0, 0, { deferBlitOnly: true });
        return false;
      }
      if (!meta.gpuIsolated) {
        meta.gpuIsolated = true;
        if (vp.getAttribute('data-apogee-conv-gpu-isolated') !== '1') {
          vp.setAttribute('data-apogee-conv-gpu-isolated', '1');
        }
      }
      const { scrollTop, effTopFadePx, effBottomFadePx } = metrics;
      const nextMode: '' | 'top' | 'bottom' | 'both' =
        effTopFadePx > 0.5 && effBottomFadePx > 0.5
          ? 'both'
          : effTopFadePx > 0.5
            ? 'top'
            : effBottomFadePx > 0.5
              ? 'bottom'
              : '';
      const nextTopVal = effTopFadePx > 0.5 ? `${roundHalfPx(effTopFadePx)}px` : '';
      const nextBottomVal = effBottomFadePx > 0.5 ? `${roundHalfPx(effBottomFadePx)}px` : '';

      // Zero DOM mutations mid-scroll when already at full 28px top/bottom steady state.
      if (meta.mode !== nextMode) {
        meta.mode = nextMode;
        if (nextMode) {
          vp.setAttribute('data-apogee-conv-fade-vp', nextMode);
        } else {
          vp.removeAttribute('data-apogee-conv-fade-vp');
        }
      }
      if (meta.topVal !== nextTopVal) {
        meta.topVal = nextTopVal;
        if (nextTopVal) {
          vp.style.setProperty('--apogee-vp-fade-top', nextTopVal);
        } else {
          vp.style.removeProperty('--apogee-vp-fade-top');
        }
      }
      if (meta.bottomVal !== nextBottomVal) {
        meta.bottomVal = nextBottomVal;
        if (nextBottomVal) {
          vp.style.setProperty('--apogee-vp-fade-bottom', nextBottomVal);
        } else {
          vp.style.removeProperty('--apogee-vp-fade-bottom');
        }
      }
      meta.effTopPx = effTopFadePx;
      meta.effBottomPx = effBottomFadePx;
      meta.scrollTop = scrollTop;
      softGlassEngine?.setGpuScrollGroupState(
        meta.groupId,
        scrollTop,
        effTopFadePx,
        effBottomFadePx,
        { deferBlitOnly: true }
      );
      return true;
    };

    const detachConversationTopFadeObservers = () => {
      topFadeObserverAc?.abort();
      topFadeObserverAc = null;
      observedTopFadeViewports = [];
      cachedVpGlassHosts = [];
    };

    const clearConversationTopFades = () => {
      detachConversationTopFadeObservers();
      for (const meta of managedConvViewports.values()) {
        clearNativeConvFadeVp(meta.vp, meta);
        softGlassEngine?.clearGpuScrollGroup(meta.groupId);
      }
      managedConvViewports.clear();
      for (const el of stampedTopFadeEls) {
        clearTopFadeEl(el);
      }
      stampedTopFadeEls.clear();
      for (const el of stampedBottomFadeEls) {
        clearBottomFadeEl(el);
      }
      stampedBottomFadeEls.clear();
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

    const collectStraddlingEdgeFadeTargets = (
      parent: HTMLElement,
      bandStart: number,
      bandEnd: number,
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
        if (r.bottom <= bandStart || r.top >= bandEnd) continue;

        if (child.getAttribute('data-apogee-glass-host') === 'leaf-plate') {
          // NEVER mask a Soft Glass leaf-plate host (would create a Backdrop Root blinding
          // its child glass plate). Forward the edge fade strictly onto straddling direct children.
          const hostKids = child.children;
          for (let j = 0; j < hostKids.length; j += 1) {
            const hk = hostKids[j];
            if (!(hk instanceof HTMLElement)) continue;
            const hr = hk.getBoundingClientRect();
            if (hr.height <= 0 || hr.width <= 0 || hr.bottom <= bandStart || hr.top >= bandEnd) {
              continue;
            }
            out.push({ el: hk, rectTop: hr.top });
          }
          continue;
        }

        if (child.getAttribute('data-apogee-glass-attached') !== '1' && glassAncestors.has(child)) {
          collectStraddlingEdgeFadeTargets(child, bandStart, bandEnd, glassAncestors, out);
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
        for (const meta of managedConvViewports.values()) {
          clearNativeConvFadeVp(meta.vp, meta);
        }
        for (const el of stampedTopFadeEls) clearTopFadeEl(el);
        stampedTopFadeEls.clear();
        for (const el of stampedBottomFadeEls) clearBottomFadeEl(el);
        stampedBottomFadeEls.clear();
        return;
      }

      const gpuActive = Boolean(
        softGlassEngine && !softGlassEngine.isDisposed() && softGlassEngine.isGpuGlassActive()
      );
      if (refreshGlassCache) {
        refreshCachedVpGlassHosts(viewports);
      }

      const nextTopTargets = new Map<
        HTMLElement,
        { startVal: string; endVal: string; endPx: number }
      >();
      const nextBottomTargets = new Map<HTMLElement, { startVal: string; endVal: string }>();

      for (const vp of viewports) {
        if (!vp.isConnected) continue;
        const meta = ensureConvFadeViewportMeta(vp);
        if (refreshGlassCache) {
          meta.targetFadePx = parseTopFadeSpanPx(vp);
        }

        // Fast GPU path: zero Tier-2 SVG backdrop-filter descendants inside `vp` ->
        // 100% hardware-composited native CSS mask-image + GLSL `uEdgeFade` (0 layout reads).
        if (gpuActive && !hasTier2SurfaceInsideVp(vp)) {
          applyNativeConvFadeForVp(meta);
          continue;
        }

        // Fallback path (WebGL2 unavailable / context-lost / Tier-2 leaf inside `vp`):
        // strictly clear native viewport mask so no Backdrop Root blinds child SVG glass,
        // then forward edge fades onto straddling leaf content blocks.
        clearNativeConvFadeVp(vp, meta);

        const rawScrollTop = vp.scrollTop || 0;
        if (!Number.isFinite(rawScrollTop)) continue;
        const scrollTop = Math.max(0, rawScrollTop);
        const vpRect = vp.getBoundingClientRect();
        if (vpRect.height <= 0 || vpRect.width <= 0) continue;

        const targetFadePx = parseTopFadeSpanPx(vp);
        const rawTopFadePx = scrollTop > 0.5 ? Math.min(targetFadePx, scrollTop) : 0;

        const scrollHeight = vp.scrollHeight || 0;
        const clientHeight = vp.clientHeight > 0 ? vp.clientHeight : vpRect.height;
        const maxScrollTop =
          Number.isFinite(scrollHeight) &&
          Number.isFinite(clientHeight) &&
          scrollHeight > clientHeight
            ? scrollHeight - clientHeight
            : 0;
        const remainingBottom = Math.max(0, maxScrollTop - scrollTop);
        const rawBottomFadePx = remainingBottom > 0.5 ? Math.min(targetFadePx, remainingBottom) : 0;

        if (rawTopFadePx <= 0.5 && rawBottomFadePx <= 0.5) continue;

        const bothActive = rawTopFadePx > 0.5 && rawBottomFadePx > 0.5;
        const maxSpan = bothActive ? vpRect.height * 0.5 : vpRect.height;
        const effTopFadePx = rawTopFadePx > 0.5 ? Math.min(rawTopFadePx, maxSpan) : 0;
        const effBottomFadePx = rawBottomFadePx > 0.5 ? Math.min(rawBottomFadePx, maxSpan) : 0;

        const glassAncestors = buildGlassAncestorSet(vp);

        if (effTopFadePx > 0.5) {
          const straddlingTop: Array<{ el: HTMLElement; rectTop: number }> = [];
          collectStraddlingEdgeFadeTargets(
            vp,
            vpRect.top,
            vpRect.top + effTopFadePx,
            glassAncestors,
            straddlingTop
          );
          for (const item of straddlingTop) {
            const startPx = roundHalfPx(vpRect.top - item.rectTop);
            const endPx = roundHalfPx(startPx + effTopFadePx);
            nextTopTargets.set(item.el, {
              startVal: `${startPx}px`,
              endVal: `${endPx}px`,
              endPx,
            });
          }
        }

        if (effBottomFadePx > 0.5) {
          const bottomBandStart = vpRect.bottom - effBottomFadePx;
          const straddlingBottom: Array<{ el: HTMLElement; rectTop: number }> = [];
          collectStraddlingEdgeFadeTargets(
            vp,
            bottomBandStart,
            vpRect.bottom,
            glassAncestors,
            straddlingBottom
          );
          for (const item of straddlingBottom) {
            const endPx = roundHalfPx(vpRect.bottom - item.rectTop);
            let startPx = roundHalfPx(endPx - effBottomFadePx);
            const topEntry = nextTopTargets.get(item.el);
            if (topEntry && startPx < topEntry.endPx) {
              startPx = Math.min(endPx, topEntry.endPx);
            }
            nextBottomTargets.set(item.el, {
              startVal: `${startPx}px`,
              endVal: `${endPx}px`,
            });
          }
        }
      }

      if (stampedTopFadeEls.size > 0) {
        for (const prev of Array.from(stampedTopFadeEls)) {
          if (!nextTopTargets.has(prev) || !prev.isConnected) {
            clearTopFadeEl(prev);
            stampedTopFadeEls.delete(prev);
          }
        }
      }

      if (stampedBottomFadeEls.size > 0) {
        for (const prev of Array.from(stampedBottomFadeEls)) {
          if (!nextBottomTargets.has(prev) || !prev.isConnected) {
            clearBottomFadeEl(prev);
            stampedBottomFadeEls.delete(prev);
          }
        }
      }

      for (const [el, vals] of nextTopTargets) {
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

      for (const [el, vals] of nextBottomTargets) {
        if (el.getAttribute('data-apogee-bottom-fade') !== '1') {
          el.setAttribute('data-apogee-bottom-fade', '1');
        }
        if (el.style.getPropertyValue('--apogee-bottom-fade-start') !== vals.startVal) {
          el.style.setProperty('--apogee-bottom-fade-start', vals.startVal);
        }
        if (el.style.getPropertyValue('--apogee-bottom-fade-end') !== vals.endVal) {
          el.style.setProperty('--apogee-bottom-fade-end', vals.endVal);
        }
        stampedBottomFadeEls.add(el);
      }
    };

    const bindConversationTopFadeObservers = (viewports: readonly HTMLElement[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearConversationTopFades();
        return;
      }
      const connected = viewports.filter((v) => v.isConnected);
      const nextSet = new Set(connected);
      for (const [vp, meta] of Array.from(managedConvViewports.entries())) {
        if (!nextSet.has(vp) || !vp.isConnected) {
          clearNativeConvFadeVp(vp, meta);
          softGlassEngine?.clearGpuScrollGroup(meta.groupId);
          managedConvViewports.delete(vp);
        }
      }
      let contentChildrenMatch = sameElementList(observedTopFadeViewports, connected);
      if (contentChildrenMatch) {
        for (const vp of connected) {
          const meta = managedConvViewports.get(vp);
          const curContent = vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null;
          if (!meta || meta.contentEl !== curContent) {
            contentChildrenMatch = false;
            break;
          }
        }
      }
      if (contentChildrenMatch) return;
      detachConversationTopFadeObservers();
      if (connected.length === 0) return;

      const ac = new AbortController();
      topFadeObserverAc = ac;
      observedTopFadeViewports = [...connected];
      for (const vp of connected) {
        const meta = ensureConvFadeViewportMeta(vp);
        const contentEl = vp.firstElementChild instanceof HTMLElement ? vp.firstElementChild : null;
        meta.contentEl = contentEl;
        vp.addEventListener(
          'scroll',
          () => {
            if (signal.aborted || !stageEnabled()) return;
            const gpuActive = Boolean(
              softGlassEngine &&
                !softGlassEngine.isDisposed() &&
                softGlassEngine.isGpuGlassActive()
            );
            if (gpuActive && !hasTier2SurfaceInsideVp(vp)) {
              applyNativeConvFadeForVp(meta);
              if (stampedTopFadeEls.size > 0) {
                for (const el of Array.from(stampedTopFadeEls)) {
                  if (!el.isConnected || vp.contains(el)) {
                    clearTopFadeEl(el);
                    stampedTopFadeEls.delete(el);
                  }
                }
              }
              if (stampedBottomFadeEls.size > 0) {
                for (const el of Array.from(stampedBottomFadeEls)) {
                  if (!el.isConnected || vp.contains(el)) {
                    clearBottomFadeEl(el);
                    stampedBottomFadeEls.delete(el);
                  }
                }
              }
              return;
            }
            syncConversationTopFades(observedTopFadeViewports);
          },
          { passive: true, signal: ac.signal }
        );
        const onVpResized = () => {
          if (signal.aborted || !stageEnabled()) return;
          meta.targetFadePx = parseTopFadeSpanPx(vp);
          syncPrimaryGpuCardGeometry(false);
          syncConversationTopFades(observedTopFadeViewports);
        };
        const onContentResized = () => {
          if (signal.aborted || !stageEnabled()) return;
          syncPrimaryGpuCardGeometry(false);
          syncConversationTopFades(observedTopFadeViewports);
        };
        ctx.domHub.observeResize(vp, onVpResized, ac.signal);
        if (contentEl && contentEl !== vp) {
          ctx.domHub.observeResize(contentEl, onContentResized, ac.signal);
        }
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
      softGlassEngine?.setGpuBrowserHoleRects([], '');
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

      const vw = Math.max(doc.defaultView?.innerWidth || 0, html.clientWidth || 0);
      const vh = Math.max(doc.defaultView?.innerHeight || 0, html.clientHeight || 0);
      const nextClip = active ? buildBrowserHoleCutoutClipPath(vw, vh, holeRects) : '';

      const stageEl = doc.getElementById(STAGE_ID);
      if (stageEl) {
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

      softGlassEngine?.setGpuBrowserHoleRects(active ? holeRects : [], nextClip);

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
      for (const el of fast.convViewports) {
        if (el.getAttribute('data-apogee-conv-vp') !== '1') {
          el.setAttribute('data-apogee-conv-vp', '1');
        }
        stampedConvViewports.add(el);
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
      if (fast.composerSnows) {
        for (const el of fast.composerSnows) {
          if (el.getAttribute('data-apogee-composer-snow') !== '1') {
            el.setAttribute('data-apogee-composer-snow', '1');
          }
          stampedComposerSnows.add(el);
        }
      }
      if (fast.composerSnowDismisses) {
        for (const el of fast.composerSnowDismisses) {
          if (el.getAttribute('data-apogee-composer-snow-dismiss') !== '1') {
            el.setAttribute('data-apogee-composer-snow-dismiss', '1');
          }
          stampedComposerSnowDismisses.add(el);
        }
      }
      if (fast.composerFrosts) {
        for (const el of fast.composerFrosts) {
          if (el.getAttribute('data-apogee-composer-frost') !== '1') {
            el.setAttribute('data-apogee-composer-frost', '1');
          }
          stampedComposerFrosts.add(el);
        }
      }
      if (fast.floatingPresences) {
        for (const el of fast.floatingPresences) {
          if (el.getAttribute('data-apogee-floating-presence') !== '1') {
            el.setAttribute('data-apogee-floating-presence', '1');
          }
          stampedFloatingPresences.add(el);
        }
      }
      if (fast.reviewStickyWraps) {
        for (const el of fast.reviewStickyWraps) {
          if (el.getAttribute('data-apogee-review-sticky-wrap') !== '1') {
            el.setAttribute('data-apogee-review-sticky-wrap', '1');
          }
          stampedReviewStickyWraps.add(el);
        }
      }
      if (fast.reviewStickyHeaders) {
        let addedStickyHeader = false;
        for (const el of fast.reviewStickyHeaders) {
          if (el.getAttribute('data-apogee-review-sticky-header') !== '1') {
            el.setAttribute('data-apogee-review-sticky-header', '1');
            addedStickyHeader = true;
          }
          stampedReviewStickyHeaders.add(el);
        }
        if (addedStickyHeader && softGlassEngine?.isGpuGlassActive()) {
          reconcileReviewStickyCanvases(Array.from(stampedReviewStickyHeaders));
          syncPrimaryReviewStickyCanvases(true);
        }
      }
      if (fast.reviewStickyInners) {
        for (const el of fast.reviewStickyInners) {
          if (el.getAttribute('data-apogee-review-sticky-inner') !== '1') {
            el.setAttribute('data-apogee-review-sticky-inner', '1');
          }
          stampedReviewStickyInners.add(el);
        }
      }
      if (fast.toolbarClears) {
        for (const el of fast.toolbarClears) {
          if (el.getAttribute('data-apogee-toolbar-clear') !== '1') {
            el.setAttribute('data-apogee-toolbar-clear', '1');
          }
          stampedToolbarClears.add(el);
        }
      }
      if (fast.floatingWells) {
        for (const el of fast.floatingWells) {
          if (el.getAttribute('data-apogee-floating-well') !== '1') {
            el.setAttribute('data-apogee-floating-well', '1');
          }
          stampedFloatingWells.add(el);
        }
      }
      if (fast.stickyBanners) {
        for (const el of fast.stickyBanners) {
          if (el.getAttribute('data-apogee-sticky-banner') !== '1') {
            el.setAttribute('data-apogee-sticky-banner', '1');
          }
          stampedStickyBanners.add(el);
        }
      }
      if (fast.toggleGroups) {
        for (const el of fast.toggleGroups) {
          if (el.getAttribute('data-apogee-toggle-group') !== '1') {
            el.setAttribute('data-apogee-toggle-group', '1');
          }
          stampedToggleGroups.add(el);
        }
      }
    };

    const readResizeEntryBox = (
      el: HTMLElement,
      entry: ResizeObserverEntry
    ): { w: number; h: number } => {
      const borderBox = entry.borderBoxSize?.[0];
      if (
        borderBox &&
        Number.isFinite(borderBox.inlineSize) &&
        Number.isFinite(borderBox.blockSize) &&
        borderBox.inlineSize > 0 &&
        borderBox.blockSize > 0
      ) {
        return { w: borderBox.inlineSize, h: borderBox.blockSize };
      }
      const offW = el.offsetWidth;
      const offH = el.offsetHeight;
      if (offW > 0 && offH > 0) {
        return { w: offW, h: offH };
      }
      const cr = entry.contentRect;
      if (cr && Number.isFinite(cr.width) && Number.isFinite(cr.height) && cr.width > 0 && cr.height > 0) {
        return { w: cr.width, h: cr.height };
      }
      try {
        const r = el.getBoundingClientRect();
        if (Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) {
          return { w: r.width, h: r.height };
        }
      } catch {
        // Ignore detached layout reads.
      }
      return { w: 0, h: 0 };
    };

    const releaseGpuResizeBatchHook = () => {
      if (unregisterGpuResizeBatchHook) {
        try {
          unregisterGpuResizeBatchHook();
        } catch {
          // Ignore already-unregistered batch hook.
        }
        unregisterGpuResizeBatchHook = null;
      }
      gpuCardResizeDirty = false;
      reviewStickyResizeDirty = false;
    };

    const ensureGpuResizeBatchHook = () => {
      if (unregisterGpuResizeBatchHook || signal.aborted) return;
      unregisterGpuResizeBatchHook = registerPostResizeBatchHook(doc, {
        begin: () => {
          gpuCardResizeDirty = false;
          reviewStickyResizeDirty = false;
        },
        end: () => {
          const cardDirty = gpuCardResizeDirty;
          const stickyDirty = reviewStickyResizeDirty;
          gpuCardResizeDirty = false;
          reviewStickyResizeDirty = false;
          if (signal.aborted || !stageEnabled()) return;
          if (cardDirty) {
            if (ctx.surfaceRole === 'primary') {
              syncPrimaryGpuCardGeometry(true);
              syncConversationTopFades(observedTopFadeViewports);
              if (managedPlane2.size > 0) {
                softGlassEngine?.notifySurfacePositionChanged();
              }
            } else if (ctx.surfaceRole === 'sub-panel' && subPanelGpuDelegated) {
              cancelSubPanelPublishRaf();
              publishSubPanelGlassSurfaces(false);
            }
          }
          if (stickyDirty && ctx.surfaceRole === 'primary') {
            syncPrimaryReviewStickyCanvases(true);
          }
        },
      });
    };

    const clearReviewStickyCanvases = () => {
      for (const entry of managedReviewStickyCanvases.values()) {
        try {
          entry.unobserveResize();
        } catch {
          // Ignore resize unobserve errors.
        }
        if (entry.canvas.parentElement) {
          entry.canvas.remove();
        }
      }
      managedReviewStickyCanvases.clear();
      if (ctx.surfaceRole === 'primary') {
        softGlassEngine?.clearGpuOwnerSurfaces('primary-review-sticky');
      }
    };

    const reconcileReviewStickyCanvases = (headers: readonly HTMLElement[]) => {
      if (
        signal.aborted ||
        ctx.surfaceRole !== 'primary' ||
        !stageEnabled() ||
        !softGlassEngine ||
        softGlassEngine.isDisposed() ||
        !softGlassEngine.isGpuGlassActive()
      ) {
        clearReviewStickyCanvases();
        return;
      }
      const nextSet = new Set<HTMLElement>();
      for (const h of headers) {
        if (h.isConnected) nextSet.add(h);
      }
      for (const [headerEl, entry] of Array.from(managedReviewStickyCanvases.entries())) {
        if (!nextSet.has(headerEl) || !headerEl.isConnected) {
          try {
            entry.unobserveResize();
          } catch {
            // Ignore resize unobserve errors.
          }
          if (entry.canvas.parentElement) {
            entry.canvas.remove();
          }
          managedReviewStickyCanvases.delete(headerEl);
        }
      }
      for (const headerEl of nextSet) {
        let entry = managedReviewStickyCanvases.get(headerEl);
        if (!entry) {
          reviewStickySeq += 1;
          const canvas = doc.createElement('canvas');
          canvas.setAttribute('data-apogee-owned', '1');
          canvas.setAttribute('data-apogee-review-sticky-canvas', '1');
          canvas.setAttribute('aria-hidden', 'true');
          headerEl.prepend(canvas);
          ensureGpuResizeBatchHook();
          const initRect = measureHostLayoutBox(headerEl);
          let entryRef: {
            id: string;
            headerEl: HTMLElement;
            canvas: HTMLCanvasElement;
            lastObservedW: number;
            lastObservedH: number;
            unobserveResize: () => void;
          } | null = null;
          const unobserveResize = observePostSmoothHeightResize(doc, headerEl, (roEntry) => {
            if (!entryRef || signal.aborted || !headerEl.isConnected) return;
            const box = readResizeEntryBox(headerEl, roEntry);
            if (box.w < 4 || box.h < 4) return;
            if (
              Math.abs(box.w - entryRef.lastObservedW) <= 0.5 &&
              Math.abs(box.h - entryRef.lastObservedH) <= 0.5
            ) {
              return;
            }
            entryRef.lastObservedW = box.w;
            entryRef.lastObservedH = box.h;
            reviewStickyResizeDirty = true;
          });
          entry = {
            id: `review-sticky:${reviewStickySeq}`,
            headerEl,
            canvas,
            lastObservedW: initRect.w,
            lastObservedH: initRect.h,
            unobserveResize,
          };
          entryRef = entry;
          managedReviewStickyCanvases.set(headerEl, entry);
        } else if (entry.canvas.parentElement !== headerEl) {
          headerEl.prepend(entry.canvas);
        }
      }
    };

    const findNearestVerticalScroller = (el: HTMLElement): HTMLElement | null => {
      const view = doc.defaultView;
      if (!view) return null;
      let cur = el.parentElement;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        try {
          const ovY = view.getComputedStyle(cur).overflowY;
          if (ovY === 'auto' || ovY === 'scroll') return cur;
        } catch {
          // Ignore restricted style reads.
        }
        cur = cur.parentElement;
      }
      return null;
    };

    const syncPrimaryReviewStickyCanvases = (immediate = false) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary') return;
      if (!softGlassEngine || softGlassEngine.isDisposed() || !softGlassEngine.isGpuGlassActive()) {
        return;
      }
      if (managedReviewStickyCanvases.size === 0) {
        softGlassEngine.clearGpuOwnerSurfaces('primary-review-sticky');
        return;
      }
      const view = doc.defaultView;
      const scrollerTopCache = new Map<HTMLElement, number>();
      const next: GpuGlassSurfaceDescriptor[] = [];

      for (const entry of managedReviewStickyCanvases.values()) {
        if (!entry.headerEl.isConnected || !entry.canvas.isConnected) continue;
        let hr: DOMRect;
        try {
          hr = entry.headerEl.getBoundingClientRect();
        } catch {
          continue;
        }
        if (!Number.isFinite(hr.width) || !Number.isFinite(hr.height) || hr.width < 4 || hr.height < 4) {
          continue;
        }
        let stuckTop = hr.top;
        const scroller = findNearestVerticalScroller(entry.headerEl);
        if (scroller) {
          let scBaseTop = scrollerTopCache.get(scroller);
          if (scBaseTop === undefined) {
            try {
              const sr = scroller.getBoundingClientRect();
              const scCs = view?.getComputedStyle(scroller);
              const borderTop = Number.parseFloat(scCs?.borderTopWidth ?? '0') || 0;
              const padTop = Number.parseFloat(scCs?.paddingTop ?? '0') || 0;
              scBaseTop = sr.top + borderTop + padTop;
            } catch {
              scBaseTop = hr.top;
            }
            scrollerTopCache.set(scroller, scBaseTop);
          }
          const readStickyTopOffset = (el: HTMLElement | null): number | null => {
            if (!el || !view) return null;
            try {
              const cs = view.getComputedStyle(el);
              if (cs.position !== 'sticky') return null;
              const parsed = Number.parseFloat(cs.top ?? '');
              return Number.isFinite(parsed) ? parsed : 0;
            } catch {
              return null;
            }
          };
          const wrapEl = entry.headerEl.closest<HTMLElement>('[data-apogee-review-sticky-wrap="1"]');
          const headerTop = readStickyTopOffset(entry.headerEl);
          const wrapTop =
            wrapEl && wrapEl !== entry.headerEl ? readStickyTopOffset(wrapEl) : null;
          let stickyOffset = 0;
          if (headerTop !== null && wrapTop !== null) {
            stickyOffset = Math.max(headerTop, wrapTop);
          } else if (headerTop !== null) {
            stickyOffset = headerTop;
          } else if (wrapTop !== null) {
            stickyOffset = wrapTop;
          }
          stuckTop = scBaseTop + stickyOffset;
        }
        next.push({
          id: entry.id,
          owner: 'primary-review-sticky',
          left: hr.left,
          top: stuckTop,
          width: hr.width,
          height: hr.height,
          blitCanvas: entry.canvas,
          rawStagePassthrough: true,
          pointLight: false,
          zOrder: 1,
        });
      }
      softGlassEngine.replaceGpuOwnerSurfaces('primary-review-sticky', next, undefined, immediate);
    };

    const measureSplitAxisSize = (el: HTMLElement, axis: 'x' | 'y'): number => {
      try {
        const r = el.getBoundingClientRect();
        const raw = axis === 'x' ? r.width : r.height;
        if (Number.isFinite(raw) && raw > 0) return raw;
      } catch {
        // Fallback below.
      }
      const off = axis === 'x' ? el.offsetWidth : el.offsetHeight;
      return Number.isFinite(off) && off > 0 ? off : 0;
    };

    const measureSplitLiveVisiblePx = (
      overlaidPane: HTMLElement,
      slidingPane: HTMLElement | null,
      edge: AuxSplitOverlayDescriptor['fillEdge'],
      fullSizePx: number,
      fallbackPx: number
    ): number => {
      if (slidingPane) {
        try {
          const or = overlaidPane.getBoundingClientRect();
          const sr = slidingPane.getBoundingClientRect();
          let visible: number;
          if (edge === 'right') {
            visible = sr.left - or.left;
          } else if (edge === 'left') {
            visible = or.right - sr.right;
          } else if (edge === 'bottom') {
            visible = sr.top - or.top;
          } else {
            visible = or.bottom - sr.bottom;
          }
          if (Number.isFinite(visible)) {
            return Math.max(0, Math.min(fullSizePx, visible));
          }
        } catch {
          // Fallback below.
        }
      }
      const liveAxis = measureSplitAxisSize(overlaidPane, edge === 'top' || edge === 'bottom' ? 'y' : 'x');
      if (liveAxis > 0) {
        return Math.max(0, Math.min(fullSizePx, liveAxis));
      }
      return Math.max(0, Math.min(fullSizePx, fallbackPx));
    };

    const sampleSplitSlideDurationMs = (slidingPane: HTMLElement | null): number => {
      if (!slidingPane) return 500;
      try {
        const cs = doc.defaultView?.getComputedStyle(slidingPane);
        if (!cs || cs.transitionProperty === 'none') return 0;
        const raw = (cs.transitionDuration ?? '').split(',')[0]?.trim() ?? '';
        if (!raw) return 500;
        if (raw.endsWith('ms')) {
          const n = Number.parseFloat(raw.slice(0, -2));
          return Number.isFinite(n) && n >= 0 ? n : 500;
        }
        if (raw.endsWith('s')) {
          const n = Number.parseFloat(raw.slice(0, -1));
          return Number.isFinite(n) && n >= 0 ? n * 1000 : 500;
        }
      } catch {
        // Ignore restricted style reads.
      }
      return 500;
    };

    const applySplitClipFreeze = (
      overlaidPane: HTMLElement,
      axis: 'x' | 'y',
      fillEdge: AuxSplitOverlayDescriptor['fillEdge'],
      fullSizePx: number
    ): HTMLElement[] => {
      const frozenChildren: HTMLElement[] = [];
      const kids = Array.from(overlaidPane.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && c.getAttribute('data-apogee-owned') !== '1'
      );
      for (const child of kids) {
        const childPx = kids.length === 1 ? fullSizePx : measureSplitAxisSize(child, axis) || fullSizePx;
        child.setAttribute('data-apogee-split-clip-inner', '1');
        child.style.setProperty('--apogee-split-clip-size', `${Number(childPx.toFixed(2))}px`);
        frozenChildren.push(child);
      }
      overlaidPane.setAttribute('data-apogee-split-clipping', axis);
      overlaidPane.setAttribute('data-apogee-split-clip-edge', fillEdge);
      return frozenChildren;
    };

    const cleanupSplitClipFreeze = (
      overlaidPane: HTMLElement,
      frozenChildren: readonly HTMLElement[]
    ) => {
      overlaidPane.removeAttribute('data-apogee-split-clipping');
      overlaidPane.removeAttribute('data-apogee-split-clip-edge');
      for (const child of frozenChildren) {
        child.removeAttribute('data-apogee-split-clip-inner');
        child.style.removeProperty('--apogee-split-clip-size');
      }
    };

    const cancelSplitClipAnim = (el: HTMLElement) => {
      const prev = activeSplitClipAnims.get(el);
      if (!prev) return;
      activeSplitClipAnims.delete(el);
      if (prev.anim && !prev.completed) {
        try {
          prev.anim.cancel();
        } catch {
          // Ignore already-cancelled animations.
        }
      }
      cleanupSplitClipFreeze(el, prev.frozenChildren);
    };

    const clearAuxSplitOverlayPanes = () => {
      for (const el of Array.from(activeSplitClipAnims.keys())) {
        cancelSplitClipAnim(el);
      }
      syncAttrSet(stampedSplitOverlaid, [], 'data-apogee-split-overlaid', false);
    };

    const syncAuxSplitOverlayPanes = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        clearAuxSplitOverlayPanes();
        return;
      }
      if (typeof ctx.host.collectAuxSplitOverlayPanes !== 'function') return;
      const descriptors = ctx.host.collectAuxSplitOverlayPanes();
      const activePanes = new Set<HTMLElement>();
      const effectiveTier = resolveEffectiveMotionTier(latestCfg.theme.motion, doc.defaultView);
      let visibilityChanged = false;

      for (const desc of descriptors) {
        const { overlaidPane, slidingPane, fillEdge, transition, overlaid } = desc;
        activePanes.add(overlaidPane);

        if (transition === null) {
          if (overlaid) {
            if (!stampedSplitOverlaid.has(overlaidPane)) {
              overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
              stampedSplitOverlaid.add(overlaidPane);
              visibilityChanged = true;
            }
            cancelSplitClipAnim(overlaidPane);
          } else {
            cancelSplitClipAnim(overlaidPane);
            if (stampedSplitOverlaid.has(overlaidPane)) {
              overlaidPane.removeAttribute('data-apogee-split-overlaid');
              stampedSplitOverlaid.delete(overlaidPane);
              visibilityChanged = true;
            }
          }
          continue;
        }

        const existing = activeSplitClipAnims.get(overlaidPane);
        if (existing && existing.mode === transition) {
          continue;
        }

        const durationMs =
          effectiveTier === 'off' ? 0 : sampleSplitSlideDurationMs(slidingPane);
        const axis: 'x' | 'y' = fillEdge === 'top' || fillEdge === 'bottom' ? 'y' : 'x';
        const dimProp = axis === 'x' ? 'width' : 'height';
        const fullSizePx = existing ? existing.fullSizePx : measureSplitAxisSize(overlaidPane, axis);
        const canAnimate =
          durationMs > 10 && fullSizePx > 1 && typeof overlaidPane.animate === 'function';

        if (!canAnimate) {
          cancelSplitClipAnim(overlaidPane);
          if (transition === 'maximizing') {
            if (!stampedSplitOverlaid.has(overlaidPane)) {
              overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
              stampedSplitOverlaid.add(overlaidPane);
              visibilityChanged = true;
            }
          } else if (stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.removeAttribute('data-apogee-split-overlaid');
            stampedSplitOverlaid.delete(overlaidPane);
            visibilityChanged = true;
          }
          continue;
        }

        if (transition === 'maximizing') {
          const fromPx = stampedSplitOverlaid.has(overlaidPane)
            ? 0
            : existing?.mode === 'restoring'
              ? measureSplitLiveVisiblePx(overlaidPane, slidingPane, fillEdge, fullSizePx, fullSizePx)
              : fullSizePx;
          cancelSplitClipAnim(overlaidPane);
          if (stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.removeAttribute('data-apogee-split-overlaid');
            stampedSplitOverlaid.delete(overlaidPane);
            visibilityChanged = true;
          }
          const frozenChildren = applySplitClipFreeze(overlaidPane, axis, fillEdge, fullSizePx);
          const anim = overlaidPane.animate(
            [
              { [dimProp]: `${Number(fromPx.toFixed(2))}px` },
              { [dimProp]: '0px' },
            ],
            {
              duration: durationMs,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'forwards',
            }
          );
          activeSplitClipAnims.set(overlaidPane, {
            anim,
            mode: 'maximizing',
            axis,
            fillEdge,
            fullSizePx,
            frozenChildren,
            completed: false,
          });
        } else {
          const fromPx = stampedSplitOverlaid.has(overlaidPane)
            ? 0
            : measureSplitLiveVisiblePx(overlaidPane, slidingPane, fillEdge, fullSizePx, 0);
          if (fromPx >= fullSizePx - 1) {
            cancelSplitClipAnim(overlaidPane);
            if (stampedSplitOverlaid.has(overlaidPane)) {
              overlaidPane.removeAttribute('data-apogee-split-overlaid');
              stampedSplitOverlaid.delete(overlaidPane);
              visibilityChanged = true;
            }
            activeSplitClipAnims.set(overlaidPane, {
              anim: null,
              mode: 'restoring',
              axis,
              fillEdge,
              fullSizePx,
              frozenChildren: [],
              completed: true,
            });
            continue;
          }
          cancelSplitClipAnim(overlaidPane);
          const frozenChildren = applySplitClipFreeze(overlaidPane, axis, fillEdge, fullSizePx);
          const anim = overlaidPane.animate(
            [
              { [dimProp]: `${Number(fromPx.toFixed(2))}px` },
              { [dimProp]: `${Number(fullSizePx.toFixed(2))}px` },
            ],
            {
              duration: durationMs,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'none',
            }
          );
          const rec = {
            anim,
            mode: 'restoring' as const,
            axis,
            fillEdge,
            fullSizePx,
            frozenChildren,
            completed: false,
          };
          activeSplitClipAnims.set(overlaidPane, rec);
          anim.addEventListener?.(
            'finish',
            () => {
              if (activeSplitClipAnims.get(overlaidPane) === rec) {
                rec.completed = true;
                cleanupSplitClipFreeze(overlaidPane, rec.frozenChildren);
                rec.frozenChildren = [];
              }
            },
            { once: true }
          );
          if (stampedSplitOverlaid.has(overlaidPane)) {
            overlaidPane.removeAttribute('data-apogee-split-overlaid');
            stampedSplitOverlaid.delete(overlaidPane);
            visibilityChanged = true;
          }
        }
      }

      for (const el of Array.from(activeSplitClipAnims.keys())) {
        if (!activePanes.has(el) || !el.isConnected) {
          cancelSplitClipAnim(el);
        }
      }
      for (const el of Array.from(stampedSplitOverlaid)) {
        if (!activePanes.has(el) || !el.isConnected) {
          el.removeAttribute('data-apogee-split-overlaid');
          stampedSplitOverlaid.delete(el);
          visibilityChanged = true;
        }
      }

      if (visibilityChanged) {
        let hasSharedCanvasCard = false;
        for (const card of managedGpuCards.values()) {
          if (!card.blitCanvas) {
            hasSharedCanvasCard = true;
            break;
          }
        }
        if (hasSharedCanvasCard) {
          ctx.domHub.scheduleWrite(() => {
            if (!signal.aborted && stageEnabled()) {
              syncPrimaryGpuCardGeometry(false);
            }
          });
        }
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
      const nextSnowDismisses: HTMLElement[] = [];
      const nextContextWrappers: HTMLElement[] = [];
      const resizeSet = new Set<HTMLElement>();

      activeComposerPairs.clear();

      for (const parts of partsList) {
        if (parts.floatingShell) {
          continue;
        }
        if (parts.outer) {
          nextOuters.add(parts.outer);
          if (parts.card && parts.snowOverlay) {
            activeComposerPairs.set(parts.outer, parts.card);
          }
          if (parts.outer.isConnected && (parts.snowOverlay || parts.deviceProjectBarVisible)) {
            resizeSet.add(parts.outer);
          }
        }
        if (
          parts.card &&
          parts.card.isConnected &&
          (parts.snowOverlay || parts.deviceProjectBarVisible)
        ) {
          resizeSet.add(parts.card);
        }
        if (parts.frostOverlay) {
          nextFrosts.push(parts.frostOverlay);
        }
        if (parts.snowOverlay) {
          nextSnows.push(parts.snowOverlay);
        }
        if (parts.snowDismissButton) {
          nextSnowDismisses.push(parts.snowDismissButton);
        }
        if (parts.deviceProjectBarVisible) {
          if (parts.deviceProjectWrapper) {
            nextContextWrappers.push(parts.deviceProjectWrapper);
            if (parts.deviceProjectWrapper.isConnected) {
              resizeSet.add(parts.deviceProjectWrapper);
            }
          }
          if (parts.deviceProjectBar && parts.deviceProjectBar.isConnected) {
            resizeSet.add(parts.deviceProjectBar);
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
        stampedComposerSnowDismisses,
        nextSnowDismisses,
        'data-apogee-composer-snow-dismiss',
        true
      );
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
                    syncPrimaryGpuCardGeometry(true);
                  });
                } else {
                  if (activeComposerPairs.size === 0) {
                    const latestList = ctx.host.collectComposerParts();
                    ctx.domHub.scheduleWrite(() => {
                      if (signal.aborted || !stageEnabled()) return;
                      for (const item of latestList) {
                        updateComposerSnowOffset(item.outer, item.card);
                      }
                      syncPrimaryGpuCardGeometry(true);
                    });
                  } else {
                    syncPrimaryGpuCardGeometry(true);
                  }
                }
              },
              ac.signal
            );
          }
        }
      }
    };

    const detachFloatingButtonObservers = () => {
      floatingBtnObserverAc?.abort();
      floatingBtnObserverAc = null;
      observedFloatingBtnEls = [];
    };

    const clearFloatingButtonSuspendTimer = (entry: ManagedPlane2Surface) => {
      if (entry.suspendTimerId !== null) {
        clearTimeout(entry.suspendTimerId);
        entry.suspendTimerId = null;
      }
    };

    const syncFloatingButtonHiddenAttr = (entry: ManagedPlane2Surface, hidden: boolean) => {
      const next = Boolean(hidden);
      if (entry.hiddenByOpacity === next) {
        toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', next);
        return;
      }
      clearFloatingButtonSuspendTimer(entry);
      entry.hiddenByOpacity = next;
      if (!next) {
        // Restore SVG backdrop-filter synchronously BEFORE removing hidden attr so Frame 0
        // enters with full Soft Glass (zero black flash).
        entry.handle.setFilterSuspended(false);
        toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', false);
      } else {
        toggleAttr(entry.hostEl, 'data-apogee-floating-btn-hidden', true);
        const effectiveTier = resolveEffectiveMotionTier(latestCfg.theme.motion, doc.defaultView);
        if (effectiveTier === 'off') {
          entry.handle.setFilterSuspended(true);
        } else {
          entry.suspendTimerId = setTimeout(() => {
            entry.suspendTimerId = null;
            if (!signal.aborted && entry.hiddenByOpacity && managedPlane2.get(entry.hostEl) === entry) {
              entry.handle.setFilterSuspended(true);
            }
          }, FLOATING_BTN_SUSPEND_DELAY_MS);
        }
      }
      if (!signal.aborted && stageEnabled()) {
        softGlassEngine?.notifySurfacePositionChanged();
      }
    };

    const bindFloatingButtonObservers = () => {
      if (signal.aborted || !stageEnabled()) {
        detachFloatingButtonObservers();
        return;
      }
      const btns: HTMLElement[] = [];
      for (const entry of managedPlane2.values()) {
        if (entry.role === 'floating-button' && entry.hostEl.isConnected) {
          btns.push(entry.hostEl);
        }
      }
      if (sameElementList(observedFloatingBtnEls, btns)) return;
      detachFloatingButtonObservers();
      if (btns.length === 0) return;

      const ac = new AbortController();
      floatingBtnObserverAc = ac;
      observedFloatingBtnEls = [...btns];
      for (const btn of btns) {
        ctx.domHub.observeMutations(
          btn,
          { attributes: true, attributeFilter: ['class', 'style', 'hidden'] },
          () => {
            if (signal.aborted || !stageEnabled()) return;
            const entry = managedPlane2.get(btn);
            if (!entry || entry.role !== 'floating-button') return;
            const hidden =
              typeof ctx.host.isFloatingButtonHidden === 'function'
                ? ctx.host.isFloatingButtonHidden(btn)
                : btn.hidden || btn.classList.contains('opacity-0');
            syncFloatingButtonHiddenAttr(entry, hidden);
          },
          ac.signal
        );
      }
    };

    const detachOverflowUnlockObservers = () => {
      overflowUnlockObserverAc?.abort();
      overflowUnlockObserverAc = null;
      observedOverflowUnlockEls = [];
    };

    const bindOverflowUnlockObservers = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) {
        detachOverflowUnlockObservers();
        return;
      }
      const seenEls = new Set<HTMLElement>();
      for (const entry of managedPlane2.values()) {
        if (entry.overflowUnlockEl && entry.overflowUnlockEl.isConnected) {
          seenEls.add(entry.overflowUnlockEl);
        }
      }
      for (const entry of managedGpuCards.values()) {
        if (entry.overflowUnlockEl && entry.overflowUnlockEl.isConnected) {
          seenEls.add(entry.overflowUnlockEl);
        }
      }
      const nextEls = Array.from(seenEls);
      if (sameElementList(observedOverflowUnlockEls, nextEls)) return;
      detachOverflowUnlockObservers();
      if (nextEls.length === 0) return;

      const ac = new AbortController();
      overflowUnlockObserverAc = ac;
      observedOverflowUnlockEls = [...nextEls];
      for (const el of nextEls) {
        ctx.domHub.observeMutations(
          el,
          { attributes: true, attributeFilter: ['class', 'style'] },
          () => {
            if (signal.aborted || !stageEnabled()) return;
            schedulePrimarySync();
          },
          ac.signal
        );
      }
    };

    const measureHostLayoutBox = (el: HTMLElement): { w: number; h: number } => {
      const offW = el.offsetWidth;
      const offH = el.offsetHeight;
      if (offW >= 8 && offH >= 8) return { w: offW, h: offH };
      try {
        const r = el.getBoundingClientRect();
        if (
          Number.isFinite(r.width) &&
          Number.isFinite(r.height) &&
          r.width >= 8 &&
          r.height >= 8
        ) {
          return { w: r.width, h: r.height };
        }
      } catch {
        // Ignore restricted layout reads.
      }
      return { w: 0, h: 0 };
    };

    const currentViewportWidths = (): { innerW: number; clientW: number } => {
      const view = doc.defaultView ?? window;
      const innerW = Number.isFinite(view?.innerWidth) ? view.innerWidth : 0;
      const clientW = Number.isFinite(doc.documentElement?.clientWidth)
        ? doc.documentElement.clientWidth
        : 0;
      return { innerW, clientW };
    };

    const snapshotSwarmCardHeights = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel') return;
      const vpW = currentViewportWidths();
      const captureEntry = (entry: {
        hostEl: HTMLElement;
        smoothHeightKey?: string;
        lastLayoutW: number;
        lastLayoutH: number;
        lastViewportInnerW: number;
        lastDocClientW: number;
      }) => {
        if (!entry.smoothHeightKey || !entry.hostEl.isConnected) return;
        // Prefer getBoundingClientRect() when animating so mid-flight clicks glide seamlessly
        // from the exact current visual height rather than snapping to a stale rest height.
        let w = 0;
        let h = 0;
        try {
          const r = entry.hostEl.getBoundingClientRect();
          if (Number.isFinite(r.width) && Number.isFinite(r.height) && r.width >= 8 && r.height >= 8) {
            w = r.width;
            h = r.height;
          }
        } catch {
          // Fallback below.
        }
        if (w < 8 || h < 8) {
          const box = measureHostLayoutBox(entry.hostEl);
          w = box.w;
          h = box.h;
        }
        if (w >= 8 && h >= 8) {
          entry.lastLayoutW = w;
          entry.lastLayoutH = h;
          entry.lastViewportInnerW = vpW.innerW;
          entry.lastDocClientW = vpW.clientW;
        }
      };
      for (const entry of managedPlane2.values()) captureEntry(entry);
      for (const entry of managedGpuCards.values()) captureEntry(entry);
    };

    const cancelSubPanelPublishRaf = () => {
      if (subPanelPublishRafId !== null) {
        const view = doc.defaultView ?? window;
        const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
        if (typeof caf === 'function') {
          caf.call(view, subPanelPublishRafId);
        }
        subPanelPublishRafId = null;
      }
    };

    const postSubPanelSurfacesToParent = (
      clipTopPx: number,
      surfaces: SubPanelPublishedSurface[]
    ) => {
      if (ctx.surfaceRole !== 'sub-panel') return;
      const view = doc.defaultView ?? window;
      const parentWin = view.parent;
      if (!parentWin || parentWin === view) return;
      try {
        parentWin.postMessage(
          {
            type: SUBPANEL_GLASS_SURFACES_TYPE,
            clipTopPx,
            surfaces,
          },
          '*'
        );
      } catch {
        // Ignore cross-origin / torn-down parent postMessage errors.
      }
    };

    const postSubPanelClearSurfaces = () => {
      cancelSubPanelPublishRaf();
      if (lastPublishedSubPanelSig !== 'empty') {
        lastPublishedSubPanelSig = 'empty';
        postSubPanelSurfacesToParent(0, []);
      }
    };

    const publishSubPanelGlassSurfaces = (force = false) => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel') return;
      if (!stageEnabled() || !subPanelGpuDelegated) {
        postSubPanelClearSurfaces();
        return;
      }

      const headerBottom =
        swarmLastHeaderEl && swarmLastHeaderEl.isConnected
          ? Math.max(0, swarmLastHeaderEl.getBoundingClientRect().bottom)
          : 0;
      const clipTopPx = Math.round(headerBottom * 2) / 2;
      const surfaces: SubPanelPublishedSurface[] = [];
      const sigParts: string[] = [`c:${clipTopPx}`];

      // 1. Delegated Swarm Overview cards
      for (const card of managedGpuCards.values()) {
        if (!card.hostEl.isConnected) continue;
        if (!card.blitCanvas && card.hostEl.closest('[data-apogee-split-overlaid="1"]') !== null) {
          continue;
        }
        let r: DOMRect;
        try {
          r = card.hostEl.getBoundingClientRect();
        } catch {
          continue;
        }
        if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width < 8 || r.height < 8) {
          continue;
        }
        const left = Math.round(r.left * 2) / 2;
        const top = Math.round(r.top * 2) / 2;
        const width = Math.round(r.width * 2) / 2;
        const height = Math.round(r.height * 2) / 2;
        surfaces.push({
          id: card.id,
          left,
          top,
          width,
          height,
          cornerRadius: card.radiusPx,
          squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          shape: { kind: 'rect' },
          zOrder: 4,
        });
        sigParts.push(`${card.id}:${left},${top},${width},${height},${card.radiusPx}`);
      }

      // 2. Delegated Swarm Honeycomb Hive hexagonal cells
      for (const managed of managedHiveStages.values()) {
        if (!managed.gpuDelegated || !managed.stageEl.isConnected || managed.lastCells.length === 0) {
          continue;
        }
        let stageRect: DOMRect;
        try {
          stageRect = managed.stageEl.getBoundingClientRect();
        } catch {
          continue;
        }
        let viewClip: GpuGlassClipRect | null = null;
        if (managed.viewEl && managed.viewEl.isConnected) {
          try {
            const vr = managed.viewEl.getBoundingClientRect();
            if (Number.isFinite(vr.width) && Number.isFinite(vr.height) && vr.width > 0 && vr.height > 0) {
              viewClip = {
                left: Math.round(vr.left * 2) / 2,
                top: Math.round(vr.top * 2) / 2,
                right: Math.round(vr.right * 2) / 2,
                bottom: Math.round(vr.bottom * 2) / 2,
              };
            }
          } catch {
            viewClip = null;
          }
        }

        const isLightScheme = doc.documentElement?.getAttribute('data-apogee-scheme') === 'light';
        const rootSt = doc.documentElement?.style;
        const accentHex = (rootSt?.getPropertyValue('--apogee-accent') ?? '').trim();
        const hiveSemantic = {
          success: (rootSt?.getPropertyValue('--apogee-success') ?? '').trim(),
          warning: (rootSt?.getPropertyValue('--apogee-warning') ?? '').trim(),
          error: (rootSt?.getPropertyValue('--apogee-error') ?? '').trim(),
        };

        for (const cell of managed.lastCells) {
          const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);
          const left = Math.round((stageRect.left + cell.cx - cell.width * 0.5) * 2) / 2;
          const top = Math.round((stageRect.top + cell.cy - cell.height * 0.5) * 2) / 2;
          const width = Math.round(cell.width * 2) / 2;
          const height = Math.round(cell.height * 2) / 2;
          const id = `hive:${cell.cellKey}`;
          const edgeAccent = resolveHiveCellEdgeAccent(cell, isLightScheme, accentHex, hiveSemantic);
          surfaces.push({
            id,
            left,
            top,
            width,
            height,
            cornerRadius: outerCornerR,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            shape: { kind: 'hexagon', orientation: 'flat-top' },
            clipRect: viewClip,
            zOrder: 5,
            edgeAccent,
          });
          const eaSig = edgeAccent
            ? `${edgeAccent.color}|${edgeAccent.progress}|${edgeAccent.intensity ?? 1}|${edgeAccent.washOpacity ?? 0}|${edgeAccent.outerHaloOpacity ?? 0}`
            : '0';
          sigParts.push(
            `${id}:${left},${top},${width},${height},${outerCornerR},${viewClip ? `${viewClip.left},${viewClip.top},${viewClip.right},${viewClip.bottom}` : 'n'},${eaSig}`
          );
        }
      }

      const nextSig = surfaces.length === 0 ? 'empty' : sigParts.join(';');
      if (!force && nextSig === lastPublishedSubPanelSig) return;
      lastPublishedSubPanelSig = nextSig;
      postSubPanelSurfacesToParent(clipTopPx, surfaces);
    };

    const scheduleSubPanelGlassPublish = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !subPanelGpuDelegated) return;
      if (subPanelPublishRafId !== null) return;
      const view = doc.defaultView ?? window;
      const raf = view.requestAnimationFrame ?? requestAnimationFrame;
      if (typeof raf === 'function') {
        subPanelPublishRafId = raf.call(view, () => {
          subPanelPublishRafId = null;
          publishSubPanelGlassSurfaces(false);
        });
      } else {
        publishSubPanelGlassSurfaces(false);
      }
    };

    const syncPrimaryGpuCardGeometry = (immediate = false) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary') return;
      if (!softGlassEngine || softGlassEngine.isDisposed() || !softGlassEngine.isGpuGlassActive()) {
        return;
      }
      if (managedGpuCards.size === 0) {
        softGlassEngine.clearGpuOwnerSurfaces('primary-cards');
        return;
      }

      // Measure each active conversation scroll viewport ONCE so all in-flow conversation
      // cards inside it share O(1) delta scroll translation + analytical 28px GLSL edge fade.
      const vpSnapshots = new Map<
        HTMLElement,
        {
          meta: ManagedConvFadeViewport;
          clipRect: GpuGlassClipRect;
          scrollTop: number;
          effTopPx: number;
          effBottomPx: number;
        }
      >();
      for (const vp of observedTopFadeViewports) {
        if (!vp.isConnected) continue;
        let vr: DOMRect;
        try {
          vr = vp.getBoundingClientRect();
        } catch {
          continue;
        }
        if (!Number.isFinite(vr.width) || !Number.isFinite(vr.height) || vr.width <= 0 || vr.height <= 0) {
          continue;
        }
        const meta = ensureConvFadeViewportMeta(vp);
        const metrics = computeVpEdgeFades(vp, meta.targetFadePx);
        const scrollTop = metrics?.scrollTop ?? Math.max(0, vp.scrollTop || 0);
        const effTopPx = metrics?.effTopFadePx ?? 0;
        const effBottomPx = metrics?.effBottomFadePx ?? 0;
        meta.scrollTop = scrollTop;
        meta.effTopPx = effTopPx;
        meta.effBottomPx = effBottomPx;
        vpSnapshots.set(vp, {
          meta,
          clipRect: {
            left: vr.left,
            top: vr.top,
            right: vr.right,
            bottom: vr.bottom,
          },
          scrollTop,
          effTopPx,
          effBottomPx,
        });
      }

      const next: GpuGlassSurfaceDescriptor[] = [];
      const usedScrollGroups = new Map<
        string,
        { scrollTop: number; effTopPx: number; effBottomPx: number }
      >();
      for (const card of managedGpuCards.values()) {
        if (!card.hostEl.isConnected) continue;
        if (!card.blitCanvas && card.hostEl.closest('[data-apogee-split-overlaid="1"]') !== null) {
          continue;
        }
        let r: DOMRect;
        try {
          r = card.hostEl.getBoundingClientRect();
        } catch {
          continue;
        }
        if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width < 8 || r.height < 8) {
          continue;
        }
        let enclosingVp:
          | {
              meta: ManagedConvFadeViewport;
              clipRect: GpuGlassClipRect;
              scrollTop: number;
              effTopPx: number;
              effBottomPx: number;
            }
          | undefined;
        for (const [vp, snap] of vpSnapshots.entries()) {
          if (vp.contains(card.hostEl)) {
            enclosingVp = snap;
            break;
          }
        }
        if (enclosingVp) {
          usedScrollGroups.set(enclosingVp.meta.groupId, {
            scrollTop: enclosingVp.scrollTop,
            effTopPx: enclosingVp.effTopPx,
            effBottomPx: enclosingVp.effBottomPx,
          });
          next.push({
            id: card.id,
            owner: 'primary-cards',
            left: r.left,
            // Store unscrolled reference Y so scroll events translate at O(1) via scrollGroup.offsetY.
            top: r.top + enclosingVp.scrollTop,
            width: r.width,
            height: r.height,
            shape: { kind: 'rect' },
            cornerRadius: card.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            clipRect: enclosingVp.clipRect,
            edgeFadeTopPx: enclosingVp.effTopPx,
            edgeFadeBottomPx: enclosingVp.effBottomPx,
            scrollGroupId: enclosingVp.meta.groupId,
            blitCanvas: card.blitCanvas,
            pointLight: true,
            zOrder: 6,
          });
        } else {
          next.push({
            id: card.id,
            owner: 'primary-cards',
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            shape: { kind: 'rect' },
            cornerRadius: card.radiusPx,
            squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            blitCanvas: card.blitCanvas,
            pointLight: true,
            zOrder: 10,
          });
        }
      }
      for (const [groupId, g] of usedScrollGroups) {
        // Defer scroll-group render here so `replaceGpuOwnerSurfaces(..., immediate)` performs
        // one authoritative render with both updated scroll state and updated surface geometry.
        softGlassEngine.setGpuScrollGroupState(groupId, g.scrollTop, g.effTopPx, g.effBottomPx, {
          deferBlitOnly: true,
        });
      }
      softGlassEngine.replaceGpuOwnerSurfaces('primary-cards', next, undefined, immediate);
    };

    const releaseGpuOverflowUnlock = (el: HTMLElement | null, excluding?: ManagedGpuCard) => {
      if (!el) return;
      for (const other of managedGpuCards.values()) {
        if (other !== excluding && other.overflowUnlockEl === el) return;
      }
      for (const other of managedPlane2.values()) {
        if (other.overflowUnlockEl === el) return;
      }
      el.removeAttribute('data-apogee-glass-overflow-unlock');
    };

    const detachManagedGpuCard = (entry: ManagedGpuCard) => {
      try {
        entry.unobserveResize();
      } catch {
        // Ignore already-unobserved element.
      }
      try {
        entry.smoothHeight?.dispose();
      } catch {
        // Ignore already-disposed SmoothHeight handle.
      }
      releaseGpuOverflowUnlock(entry.overflowUnlockEl, entry);
      if (entry.blitCanvas && entry.blitCanvas.parentElement) {
        entry.blitCanvas.remove();
      }
      entry.hostEl.removeAttribute('data-apogee-gpu-glass-blitted');
      entry.hostEl.removeAttribute('data-apogee-gpu-host-static');
      entry.hostEl.removeAttribute('data-apogee-gpu-host-auto-z');
      entry.hostEl.removeAttribute('data-apogee-gpu-glass-host');
      entry.hostEl.removeAttribute('data-apogee-glass-role');
    };

    const detachAllGpuCards = () => {
      for (const entry of managedGpuCards.values()) {
        detachManagedGpuCard(entry);
      }
      managedGpuCards.clear();
      if (ctx.surfaceRole === 'primary') {
        softGlassEngine?.clearGpuOwnerSurfaces('primary-cards');
      }
    };

    const detachSubPanelListeners = () => {
      subPanelScrollAc?.abort();
      subPanelScrollAc = null;
      subPanelInteractionAc?.abort();
      subPanelInteractionAc = null;
    };

    const syncSubPanelListeners = () => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !stageEnabled()) {
        detachSubPanelListeners();
        return;
      }
      const hasGlass =
        managedPlane2.size > 0 || managedGpuCards.size > 0 || managedHiveStages.size > 0;
      if (!hasGlass) {
        detachSubPanelListeners();
        return;
      }
      if (!subPanelScrollAc) {
        const ac = new AbortController();
        subPanelScrollAc = ac;
        (doc.defaultView ?? window).addEventListener(
          'scroll',
          () => {
            if (signal.aborted || !stageEnabled()) return;
            softGlassEngine?.notifySurfacePositionChanged();
            if (subPanelGpuDelegated) {
              // Publish synchronously on scroll (0 extra sub-panel rAF hop before postMessage).
              cancelSubPanelPublishRaf();
              publishSubPanelGlassSurfaces(false);
            }
          },
          { passive: true, signal: ac.signal }
        );
      }
      if (!subPanelInteractionAc) {
        const ac = new AbortController();
        subPanelInteractionAc = ac;
        doc.addEventListener('pointerdown', snapshotSwarmCardHeights, {
          capture: true,
          passive: true,
          signal: ac.signal,
        });
        doc.addEventListener('keydown', snapshotSwarmCardHeights, {
          capture: true,
          passive: true,
          signal: ac.signal,
        });
      }
    };

    const clearDialogEnterState = (entry: ManagedPlane2Surface) => {
      if (entry.dialogEnterRafId !== null) {
        const view = doc.defaultView ?? window;
        const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
        if (typeof caf === 'function') {
          caf.call(view, entry.dialogEnterRafId);
        }
        entry.dialogEnterRafId = null;
      }
      if (entry.dialogEnterTimerId !== null) {
        clearTimeout(entry.dialogEnterTimerId);
        entry.dialogEnterTimerId = null;
      }
      if (entry.dialogEnterAc) {
        entry.dialogEnterAc.abort();
        entry.dialogEnterAc = null;
      }
      entry.hostEl.removeAttribute('data-apogee-dialog-phase');
    };

    const releaseSurfaceAuxAttr = (
      el: HTMLElement | null,
      attr:
        | 'data-apogee-glass-inner-clear'
        | 'data-apogee-modal-wrapper'
        | 'data-apogee-glass-scroll-body'
        | 'data-apogee-glass-overflow-unlock'
        | 'data-apogee-floating-shelf'
        | 'data-apogee-floating-presence'
        | 'data-apogee-comment-editor'
        | 'data-apogee-comment-container',
      field:
        | 'innerClearEl'
        | 'modalWrapperEl'
        | 'scrollBodyEl'
        | 'overflowUnlockEl'
        | 'floatingShelfEl'
        | 'floatingPresenceEl'
        | 'commentEditorEl'
        | 'commentContainerEl',
      excluding: ManagedPlane2Surface
    ) => {
      if (!el) return;
      if (field === 'floatingPresenceEl' && stampedFloatingPresences.has(el) && el.isConnected) {
        return;
      }
      for (const other of managedPlane2.values()) {
        if (other !== excluding && other[field] === el) return;
      }
      if (field === 'overflowUnlockEl') {
        for (const other of managedGpuCards.values()) {
          if (other.overflowUnlockEl === el) return;
        }
      }
      el.removeAttribute(attr);
      if (field === 'scrollBodyEl') {
        el.style.removeProperty('--apogee-glass-scroll-radius');
      }
    };

    const detachManagedSurface = (entry: ManagedPlane2Surface) => {
      clearFloatingButtonSuspendTimer(entry);
      clearDialogEnterState(entry);
      releaseSurfaceAuxAttr(entry.innerClearEl, 'data-apogee-glass-inner-clear', 'innerClearEl', entry);
      releaseSurfaceAuxAttr(entry.modalWrapperEl, 'data-apogee-modal-wrapper', 'modalWrapperEl', entry);
      releaseSurfaceAuxAttr(
        entry.scrollBodyEl,
        'data-apogee-glass-scroll-body',
        'scrollBodyEl',
        entry
      );
      releaseSurfaceAuxAttr(
        entry.overflowUnlockEl,
        'data-apogee-glass-overflow-unlock',
        'overflowUnlockEl',
        entry
      );
      releaseSurfaceAuxAttr(
        entry.floatingShelfEl,
        'data-apogee-floating-shelf',
        'floatingShelfEl',
        entry
      );
      releaseSurfaceAuxAttr(
        entry.floatingPresenceEl,
        'data-apogee-floating-presence',
        'floatingPresenceEl',
        entry
      );
      releaseSurfaceAuxAttr(
        entry.commentEditorEl,
        'data-apogee-comment-editor',
        'commentEditorEl',
        entry
      );
      releaseSurfaceAuxAttr(
        entry.commentContainerEl,
        'data-apogee-comment-container',
        'commentContainerEl',
        entry
      );
      entry.innerClearEl = null;
      entry.modalWrapperEl = null;
      entry.scrollBodyEl = null;
      entry.overflowUnlockEl = null;
      entry.overflowUnlockMode = null;
      entry.floatingShelfEl = null;
      entry.floatingPresenceEl = null;
      entry.commentEditorEl = null;
      entry.commentContainerEl = null;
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
      entry.hostEl.removeAttribute('data-apogee-floating-btn-hidden');
      entry.hostEl.removeAttribute('data-apogee-floating-composer');
      if (entry.plateEl) {
        entry.plateEl.remove();
        entry.hostEl.removeAttribute('data-apogee-glass-host');
        entry.hostEl.removeAttribute('data-apogee-glass-role');
        entry.hostEl.removeAttribute('data-apogee-leaf-host-static');
        entry.hostEl.removeAttribute('data-apogee-leaf-host-auto-z');
        entry.hostEl.removeAttribute('data-apogee-hive-detail-card');
      } else {
        entry.hostEl.removeAttribute('data-apogee-glass-role');
        entry.hostEl.removeAttribute('data-apogee-hive-detail-card');
      }
    };

    const detachAllPlane2Surfaces = () => {
      detachFloatingButtonObservers();
      detachOverflowUnlockObservers();
      for (const entry of managedPlane2.values()) {
        detachManagedSurface(entry);
      }
      managedPlane2.clear();
    };

    const detachManagedHiveStage = (managed: ManagedHiveStage) => {
      managed.scrollAc?.abort();
      managed.scrollAc = null;
      for (const cell of managed.cells.values()) {
        try {
          cell.handle.dispose();
        } catch {
          // Ignore already-disposed handle.
        }
        cell.plateEl.removeAttribute('data-apogee-glass-attached');
        cell.hostEl.remove();
      }
      managed.cells.clear();
      managed.glassLayerEl.remove();
      managed.progOverlayEl.remove();
      managed.stageEl.removeAttribute('data-apogee-hive-glass-active');
      managed.svgEl.removeAttribute('data-apogee-hive-svg');
      managed.beesEl?.removeAttribute('data-apogee-hive-bees');
      for (const el of managed.stampedClearCells) {
        el.removeAttribute('data-apogee-hive-cell-clear');
      }
      managed.stampedClearCells.clear();
      for (const el of managed.stampedHiddenProgs) {
        el.removeAttribute('data-apogee-hive-prog-hidden');
      }
      managed.stampedHiddenProgs.clear();
      if (managed.stampedSelRing) {
        managed.stampedSelRing.removeAttribute('data-apogee-hive-sel-hidden');
        managed.stampedSelRing = null;
      }
    };

    const clearSwarmHiveGlass = () => {
      for (const managed of managedHiveStages.values()) {
        detachManagedHiveStage(managed);
      }
      managedHiveStages.clear();
    };

    const syncSwarmHiveGlass = (stages: readonly SwarmHiveStageDescriptor[]) => {
      if (signal.aborted || ctx.surfaceRole !== 'sub-panel' || !stageEnabled()) {
        clearSwarmHiveGlass();
        return;
      }

      const nextEligible = new Map<HTMLElement, SwarmHiveStageDescriptor>();
      for (const stage of stages) {
        if (stage.eligible && stage.stageEl.isConnected && stage.svgEl.isConnected) {
          nextEligible.set(stage.stageEl, stage);
        }
      }

      for (const [stageEl, managed] of Array.from(managedHiveStages.entries())) {
        if (!nextEligible.has(stageEl) || !stageEl.isConnected) {
          detachManagedHiveStage(managed);
          managedHiveStages.delete(stageEl);
        }
      }

      if (nextEligible.size === 0) return;

      const useGpuDelegation = subPanelGpuDelegated;
      const engine = useGpuDelegation ? null : ensureSoftGlassEngine();
      if (!useGpuDelegation && !engine) {
        clearSwarmHiveGlass();
        return;
      }

      let anyTopologyChanged = false;

      for (const [stageEl, stage] of nextEligible) {
        let managed = managedHiveStages.get(stageEl);
        if (!managed) {
          const glassLayerEl = doc.createElement('div');
          glassLayerEl.setAttribute('data-apogee-owned', '1');
          glassLayerEl.setAttribute('data-apogee-hive-glass-layer', '1');
          glassLayerEl.setAttribute('aria-hidden', 'true');

          const progOverlayEl = doc.createElementNS(SVG_NS, 'svg');
          progOverlayEl.setAttribute('data-apogee-owned', '1');
          progOverlayEl.setAttribute('data-apogee-hive-prog-overlay', '1');
          progOverlayEl.setAttribute('aria-hidden', 'true');

          managed = {
            stageEl,
            svgEl: stage.svgEl,
            beesEl: stage.beesEl,
            viewEl: null,
            glassLayerEl,
            progOverlayEl,
            cells: new Map(),
            stampedClearCells: new Set(),
            stampedHiddenProgs: new Set(),
            stampedSelRing: null,
            scrollAc: null,
            overlayKey: '',
            gpuDelegated: useGpuDelegation,
            lastCells: [],
          };
          managedHiveStages.set(stageEl, managed);
        }

        managed.gpuDelegated = useGpuDelegation;
        managed.lastCells = stage.cells;

        if (managed.svgEl !== stage.svgEl) {
          managed.svgEl.removeAttribute('data-apogee-hive-svg');
          managed.svgEl = stage.svgEl;
        }
        if (managed.beesEl !== stage.beesEl) {
          managed.beesEl?.removeAttribute('data-apogee-hive-bees');
          managed.beesEl = stage.beesEl;
        }

        // Maintain exact sibling order strictly behind .hv-svg:
        // [glassLayerEl (z=0, SVG fallback only)] -> [progOverlayEl (z=1)] -> [.hv-svg (z=2)] -> [.hv-bees (z=3)].
        if (managed.progOverlayEl.nextSibling !== stage.svgEl) {
          stageEl.insertBefore(managed.progOverlayEl, stage.svgEl);
        }
        if (useGpuDelegation) {
          if (managed.glassLayerEl.parentNode) {
            managed.glassLayerEl.remove();
          }
        } else if (managed.glassLayerEl.nextSibling !== managed.progOverlayEl) {
          stageEl.insertBefore(managed.glassLayerEl, managed.progOverlayEl);
        }

        toggleAttr(stageEl, 'data-apogee-hive-glass-active', true);
        if (stage.svgEl.getAttribute('data-apogee-hive-svg') !== '1') {
          stage.svgEl.setAttribute('data-apogee-hive-svg', '1');
        }
        if (stage.beesEl) {
          toggleAttr(stage.beesEl, 'data-apogee-hive-bees', true);
        }

        // Sync zoomed `.hv-view` scroll listener so panned/scrolled hex cells update point-light / GPU rects.
        if (managed.viewEl !== stage.viewEl) {
          managed.scrollAc?.abort();
          managed.scrollAc = null;
          managed.viewEl = stage.viewEl;
          if (stage.viewEl && stage.viewEl.isConnected) {
            const ac = new AbortController();
            managed.scrollAc = ac;
            stage.viewEl.addEventListener(
              'scroll',
              () => {
                if (signal.aborted || !stageEnabled()) return;
                softGlassEngine?.notifySurfacePositionChanged();
                if (subPanelGpuDelegated) {
                  scheduleSubPanelGlassPublish();
                }
              },
              { passive: true, signal: ac.signal }
            );
          }
        }

        // Transparentize native `.hv-cell` fills (preserving hit-testing) and hide native `.hv-prog`/`.hv-selring`.
        const nextClearCells = new Set<SVGElement>();
        const nextHiddenProgs = new Set<SVGElement>();
        for (const cell of stage.cells) {
          nextClearCells.add(cell.cellEl);
          if (cell.progEl) nextHiddenProgs.add(cell.progEl);
        }
        for (const prev of Array.from(managed.stampedClearCells)) {
          if (!nextClearCells.has(prev)) {
            prev.removeAttribute('data-apogee-hive-cell-clear');
            managed.stampedClearCells.delete(prev);
          }
        }
        for (const el of nextClearCells) {
          if (el.getAttribute('data-apogee-hive-cell-clear') !== '1') {
            el.setAttribute('data-apogee-hive-cell-clear', '1');
          }
          managed.stampedClearCells.add(el);
        }

        for (const prev of Array.from(managed.stampedHiddenProgs)) {
          if (!nextHiddenProgs.has(prev)) {
            prev.removeAttribute('data-apogee-hive-prog-hidden');
            managed.stampedHiddenProgs.delete(prev);
          }
        }
        for (const el of nextHiddenProgs) {
          if (el.getAttribute('data-apogee-hive-prog-hidden') !== '1') {
            el.setAttribute('data-apogee-hive-prog-hidden', '1');
          }
          managed.stampedHiddenProgs.add(el);
        }

        if (managed.stampedSelRing !== stage.selRingEl) {
          managed.stampedSelRing?.removeAttribute('data-apogee-hive-sel-hidden');
          managed.stampedSelRing = stage.selRingEl;
        }
        if (stage.selRingEl && stage.selRingEl.getAttribute('data-apogee-hive-sel-hidden') !== '1') {
          stage.selRingEl.setAttribute('data-apogee-hive-sel-hidden', '1');
        }

        // Reconcile per-cell hexagonal Soft Glass surfaces:
        // - Tier-1 GPU delegated: dispose any local SVG hex plates (Primary WebGL2 renders all cells in 1 pass!)
        // - Tier-2 SVG fallback: share 1 pooled <filter> across equal-radius cells.
        if (useGpuDelegation) {
          for (const cellEntry of managed.cells.values()) {
            try {
              cellEntry.handle.dispose();
            } catch {
              // Ignore already-disposed handle.
            }
            cellEntry.plateEl.removeAttribute('data-apogee-glass-attached');
            cellEntry.hostEl.remove();
          }
          managed.cells.clear();
        } else {
          const nextCellKeys = new Set(stage.cells.map((c) => c.cellKey));
          for (const [key, cellEntry] of Array.from(managed.cells.entries())) {
            if (!nextCellKeys.has(key) || !cellEntry.hostEl.isConnected) {
              try {
                cellEntry.handle.dispose();
              } catch {
                // Ignore already-disposed handle.
              }
              cellEntry.plateEl.removeAttribute('data-apogee-glass-attached');
              cellEntry.hostEl.remove();
              managed.cells.delete(key);
              anyTopologyChanged = true;
            }
          }
        }

        const overlayKeyParts: string[] = [
          `${stage.stageWidth.toFixed(1)}x${stage.stageHeight.toFixed(1)}`,
        ];

        for (const cell of stage.cells) {
          const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);
          const left = cell.cx - cell.width * 0.5;
          const top = cell.cy - cell.height * 0.5;
          const width = cell.width;
          const height = cell.height;
          const geomKey = `${left.toFixed(1)}|${top.toFixed(1)}|${width.toFixed(1)}|${height.toFixed(1)}|${outerCornerR}`;
          overlayKeyParts.push(
            `${cell.cellKey}:${cell.cx.toFixed(1)},${cell.cy.toFixed(1)},${cell.circumradius.toFixed(1)},${cell.progress.toFixed(3)},${cell.status},${cell.selected ? 1 : 0}`
          );

          if (useGpuDelegation || !engine) continue;

          const existing = managed.cells.get(cell.cellKey);
          if (existing) {
            if (existing.geomKey !== geomKey) {
              existing.hostEl.style.left = `${left.toFixed(2)}px`;
              existing.hostEl.style.top = `${top.toFixed(2)}px`;
              existing.hostEl.style.width = `${width.toFixed(2)}px`;
              existing.hostEl.style.height = `${height.toFixed(2)}px`;
              if (Math.abs(existing.cornerRadius - outerCornerR) >= 0.25) {
                existing.cornerRadius = outerCornerR;
                existing.handle.updateParams({ cornerRadius: outerCornerR });
              }
              if (
                Math.abs(existing.width - width) >= 0.5 ||
                Math.abs(existing.height - height) >= 0.5
              ) {
                existing.width = width;
                existing.height = height;
                existing.handle.updateGeometry({ width, height });
              }
              existing.geomKey = geomKey;
              anyTopologyChanged = true;
            }
          } else {
            const hostEl = doc.createElement('div');
            hostEl.setAttribute('data-apogee-owned', '1');
            hostEl.setAttribute('data-apogee-hive-hex-host', '1');
            hostEl.setAttribute('data-apogee-hive-cell-key', cell.cellKey);
            hostEl.setAttribute('aria-hidden', 'true');
            hostEl.style.left = `${left.toFixed(2)}px`;
            hostEl.style.top = `${top.toFixed(2)}px`;
            hostEl.style.width = `${width.toFixed(2)}px`;
            hostEl.style.height = `${height.toFixed(2)}px`;

            const plateEl = doc.createElement('div');
            plateEl.setAttribute('data-apogee-owned', '1');
            plateEl.setAttribute('data-apogee-glass-plate', '1');
            plateEl.setAttribute('data-apogee-glass-attached', '1');
            hostEl.appendChild(plateEl);
            managed.glassLayerEl.appendChild(hostEl);

            const handle = engine.attachSurface(plateEl, {
              shape: { kind: 'hexagon', orientation: 'flat-top' },
              params: {
                cornerRadius: outerCornerR,
                squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
              },
              viewportCulling: true,
              sizeQuantization: 4,
              pointLightLayer: 'local-underlay',
              label: 'swarm-hive-cell',
            });

            managed.cells.set(cell.cellKey, {
              cellKey: cell.cellKey,
              hostEl,
              plateEl,
              handle,
              geomKey,
              cornerRadius: outerCornerR,
              width,
              height,
            });
            anyTopologyChanged = true;
          }
        }

        // On Tier-1 GPU delegation, `GpuGlassCompositor` infuses progress arcs, washes, and
        // selection micro-blooms directly inside the WebGL2 glass prism bevel (`edgeAccent`), so
        // keep the SVG overlay empty (zero double-border clash). On Tier-2 SVG fallback, render
        // geometrically concentric rounded-hex optical filaments & subtle washes.
        if (useGpuDelegation) {
          if (managed.overlayKey !== 'gpu-delegated') {
            managed.overlayKey = 'gpu-delegated';
            managed.progOverlayEl.replaceChildren();
          }
        } else {
          const nextOverlayKey = overlayKeyParts.join(';');
          if (managed.overlayKey !== nextOverlayKey) {
            managed.overlayKey = nextOverlayKey;
            const vbW = Math.max(1, stage.stageWidth);
            const vbH = Math.max(1, stage.stageHeight);
            managed.progOverlayEl.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
            managed.progOverlayEl.replaceChildren();

            const appendPath = (attrs: Record<string, string>) => {
              const p = doc.createElementNS(SVG_NS, 'path');
              for (const [k, v] of Object.entries(attrs)) {
                p.setAttribute(k, v);
              }
              managed!.progOverlayEl.appendChild(p);
            };

            for (const cell of stage.cells) {
              const outerCornerR = resolveHiveHexCornerRadius(cell.circumradius);

              // 1. Restrained inner semantic tint wash (inset 1.5px so outer glass bevel stays crisp)
              if (cell.selected || cell.status !== 'default') {
                const washR = Math.max(8, cell.circumradius - 1.5 * INV_SQRT3_HALF);
                const washW = washR * 2;
                const washH = washR * SQRT3;
                const washCornerR = Math.max(2, outerCornerR - 1.5);
                const washD = buildHexagonPathData(washW, washH, washCornerR, 'flat-top', 0);
                appendPath({
                  d: washD,
                  transform: `translate(${(cell.cx - washW * 0.5).toFixed(2)} ${(cell.cy - washH * 0.5).toFixed(2)})`,
                  'data-apogee-hive-wash': cell.selected ? 'sel' : cell.status,
                });
              }

              // 2. Concentric rounded-hex optical task-progress filament (exact 1:1 fillet offset)
              if (cell.progress > 0.001) {
                const insetPx = Math.max(4.0, Math.min(5.5, cell.circumradius * 0.075));
                const innerR = Math.max(8, cell.circumradius - insetPx * INV_SQRT3_HALF);
                const innerW = innerR * 2;
                const innerH = innerR * SQRT3;
                const innerCornerR = Math.max(2, outerCornerR - insetPx);
                const filamentD = buildHexagonPathData(innerW, innerH, innerCornerR, 'flat-top', -120);
                const translate = `translate(${(cell.cx - innerW * 0.5).toFixed(2)} ${(cell.cy - innerH * 0.5).toFixed(2)})`;
                const settled = cell.progress >= 0.999;

                if (!settled) {
                  appendPath({
                    d: filamentD,
                    transform: translate,
                    'data-apogee-hive-track': '1',
                  });
                }

                const dash = `${Math.min(1, cell.progress).toFixed(3)} 1`;
                appendPath({
                  d: filamentD,
                  transform: translate,
                  pathLength: '1',
                  'stroke-dasharray': dash,
                  'data-apogee-hive-filament-glow': '1',
                  ...(settled ? { 'data-apogee-hive-settled': '1' } : {}),
                });
                appendPath({
                  d: filamentD,
                  transform: translate,
                  pathLength: '1',
                  'stroke-dasharray': dash,
                  'data-apogee-hive-filament': '1',
                  ...(settled ? { 'data-apogee-hive-settled': '1' } : {}),
                });
              }

              // 3. Outer accent selection halo (concentric offset inside the inter-cell gap)
              if (cell.selected) {
                const selOffset = 1.75;
                const selR = cell.circumradius + selOffset * INV_SQRT3_HALF;
                const selW = selR * 2;
                const selH = selR * SQRT3;
                const selCornerR = outerCornerR + selOffset;
                const selD = buildHexagonPathData(selW, selH, selCornerR, 'flat-top', 0);
                const selTranslate = `translate(${(cell.cx - selW * 0.5).toFixed(2)} ${(cell.cy - selH * 0.5).toFixed(2)})`;
                appendPath({
                  d: selD,
                  transform: selTranslate,
                  'data-apogee-hive-sel-glow': '1',
                });
                appendPath({
                  d: selD,
                  transform: selTranslate,
                  'data-apogee-hive-sel-halo': '1',
                });
              }
            }
          }
        }
      }

      if (anyTopologyChanged && engine) {
        engine.notifySurfaceOrderChanged();
        engine.notifySurfacePositionChanged();
      }
      if (useGpuDelegation) {
        publishSubPanelGlassSurfaces(false);
      }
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
      softGlassEngine?.removeGpuSurface(REGION_A_GPU_SURFACE_ID);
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

      const useGpu = engine.isGpuGlassActive();
      const frameChanged = !sameRegionAFrame(lastRegionAFrame, frame);
      if (!frameChanged && (useGpu ? regionAHandle === null : regionAHandle !== null)) {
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
        if (lastRegionAShapeKind === 'rect' && (regionAHandle || useGpu) && armX <= -innerRadius + 1.5) {
          armX = -innerRadius;
        }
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
        targetW = frame.viewportWidth;
        targetH = frame.titlebarHeight;
        shapeKind = 'rect';
        shape = {
          kind: 'rect',
          openEdges: { top: true, right: true, left: true },
        };
      } else {
        targetW = sidebarEdge;
        targetH = frame.viewportHeight;
        shapeKind = 'rect';
        shape = {
          kind: 'rect',
          openEdges: { top: true, bottom: true, left: true },
        };
      }
      lastRegionAShapeKind = shapeKind;

      // Tier-1 Unified WebGL2 GPU Glass fast path: eliminates full-viewport SVG blur & separate root-underlay canvas.
      if (useGpu) {
        if (regionAHandle) {
          try {
            regionAHandle.dispose();
          } catch {
            // Ignore already-disposed handle.
          }
          regionAHandle = null;
        }
        if (regionAEl) {
          regionAEl.removeAttribute('data-apogee-glass-attached');
          regionAEl.remove();
          regionAEl = null;
        }
        engine.upsertGpuSurface({
          id: REGION_A_GPU_SURFACE_ID,
          owner: 'primary',
          left: 0,
          top: 0,
          width: targetW,
          height: targetH,
          shape,
          cornerRadius: 0,
          squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
          pointLight: true,
          zOrder: 0,
        });
        return;
      }

      // Tier-2 SVG fallback when WebGL2 GPU Glass is unavailable or context-lost.
      const el = ensureRegionAElement();
      if (!el) return;
      el.style.top = '0px';
      el.style.left = '0px';
      el.style.right = frame.titlebarHeight > 0 ? '0px' : 'auto';
      el.style.bottom = frame.titlebarHeight > 0 && settledClosed ? 'auto' : '0px';
      el.style.width = `${targetW}px`;
      el.style.height = `${targetH}px`;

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
        regionAHandle.updateGeometry({
          shape,
          width: targetW,
          height: targetH,
        });
      }
    };

    const releaseSubPanelEngineIfIdle = () => {
      if (ctx.surfaceRole !== 'sub-panel') return;
      let hasSvgHiveCells = false;
      for (const managed of managedHiveStages.values()) {
        if (!managed.gpuDelegated && managed.cells.size > 0) {
          hasSvgHiveCells = true;
          break;
        }
      }
      if (managedPlane2.size > 0 || hasSvgHiveCells) return;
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

    const reconcilePlane2SoftGlass = (targets: readonly SoftGlassTargetDescriptor[]): boolean => {
      const canUseGpuForTarget = (target: SoftGlassTargetDescriptor): boolean => {
        if (!target.gpuGlassEligible) return false;
        if (ctx.surfaceRole === 'primary') {
          return Boolean(softGlassEngine?.isGpuGlassActive());
        }
        if (ctx.surfaceRole === 'sub-panel') {
          return subPanelGpuDelegated;
        }
        return false;
      };

      const gpuTargetsRaw: SoftGlassTargetDescriptor[] = [];
      const svgTargetsRaw: SoftGlassTargetDescriptor[] = [];
      for (const target of targets) {
        if (canUseGpuForTarget(target)) {
          gpuTargetsRaw.push(target);
        } else {
          svgTargetsRaw.push(target);
        }
      }
      // Always attach outer DOM ancestors strictly before deeper descendants across BOTH
      // Tier-1 GPU and Tier-2 SVG so a nested GPU-eligible inline card can never invert
      // anti-nesting priority over an enclosing Tier-2 host (composer / dialog / overview).
      const orderedTargets = sortTargetsAncestorsFirst(targets);
      const gpuTargets = gpuTargetsRaw;
      const svgTargets = svgTargetsRaw;

      const vpW = currentViewportWidths();
      const replacedCardDims = new Map<
        string,
        { w: number; h: number; innerW: number; clientW: number }
      >();

      const nextAllSmoothKeys = new Set<string>();
      for (const target of targets) {
        if (target.smoothHeightKey) {
          nextAllSmoothKeys.add(target.smoothHeightKey);
        }
      }

      const captureReplacedDims = (entry: {
        hostEl: HTMLElement;
        smoothHeightKey?: string;
        lastLayoutW: number;
        lastLayoutH: number;
        lastViewportInnerW: number;
        lastDocClientW: number;
      }) => {
        if (!entry.smoothHeightKey || !nextAllSmoothKeys.has(entry.smoothHeightKey)) return;
        let prevW = entry.lastLayoutW;
        let prevH = entry.lastLayoutH;
        let prevInnerW = entry.lastViewportInnerW;
        let prevClientW = entry.lastDocClientW;
        if (entry.hostEl.isConnected) {
          const live = measureHostLayoutBox(entry.hostEl);
          if (live.w >= 8 && live.h >= 8) {
            prevW = live.w;
            prevH = live.h;
            prevInnerW = vpW.innerW;
            prevClientW = vpW.clientW;
          }
        }
        if (prevW >= 8 && prevH >= 8) {
          replacedCardDims.set(entry.smoothHeightKey, {
            w: prevW,
            h: prevH,
            innerW: prevInnerW,
            clientW: prevClientW,
          });
        }
      };

      // --- A. Reconcile Tier-1 GPU Glass cards (`composer-context-bar` & delegated Swarm Overview cards) ---
      const nextGpuByHost = new Map<HTMLElement, SoftGlassTargetDescriptor>();
      for (const target of gpuTargets) {
        nextGpuByHost.set(target.element, target);
      }
      let gpuTopologyChanged = false;
      for (const [hostEl, entry] of Array.from(managedGpuCards.entries())) {
        const next = nextGpuByHost.get(hostEl);
        const nextSmoothAllowed = Boolean(next && !next.disableSmoothHeight);
        if (
          !next ||
          !hostEl.isConnected ||
          next.role !== entry.role ||
          nextSmoothAllowed !== entry.smoothHeightAllowed
        ) {
          captureReplacedDims(entry);
          detachManagedGpuCard(entry);
          managedGpuCards.delete(hostEl);
          gpuTopologyChanged = true;
        }
      }

      // First detach any SVG surfaces that migrated to GPU (or disappeared) BEFORE attaching GPU hosts
      const nextSvgByHost = new Map<HTMLElement, SoftGlassTargetDescriptor>();
      for (const target of svgTargets) {
        nextSvgByHost.set(target.element, target);
      }

      let topologyChanged = false;

      // 1. Detach removed, disconnected, migrated, or mode-changed Tier-2 SVG surfaces
      for (const [hostEl, entry] of Array.from(managedPlane2.entries())) {
        const next = nextSvgByHost.get(hostEl);
        const nextSmoothAllowed = Boolean(next && !next.disableSmoothHeight);
        if (
          !next ||
          !hostEl.isConnected ||
          next.mountMode !== entry.mountMode ||
          next.role !== entry.role ||
          nextSmoothAllowed !== entry.smoothHeightAllowed ||
          (entry.plateEl && !entry.plateEl.isConnected)
        ) {
          captureReplacedDims(entry);
          detachManagedSurface(entry);
          managedPlane2.delete(hostEl);
          topologyChanged = true;
        }
      }

      // Resolve Tier-2 SVG engine lazily without allocating a sub-panel context when idle.
      let engine: SoftGlassEngine | null = null;
      if (ctx.surfaceRole === 'sub-panel' && svgTargets.length === 0) {
        detachAllPlane2Surfaces();
      } else {
        engine = svgTargets.length > 0 ? ensureSoftGlassEngine() : softGlassEngine;
        if (!engine) {
          detachAllPlane2Surfaces();
        }
      }

      const attachOrUpdateGpuTarget = (target: SoftGlassTargetDescriptor) => {
        const wantsInFlowBlit =
          ctx.surfaceRole === 'primary' &&
          (target.role === 'user-bubble' ||
            target.role === 'changed-files-card' ||
            target.role === 'artifact-card' ||
            target.role === 'step-plan' ||
            target.role === 'code-block');

        const existing = managedGpuCards.get(target.element);
        if (existing) {
          if (Math.abs(existing.radiusPx - target.radiusPx) >= 0.5) {
            existing.radiusPx = target.radiusPx;
          }
          if (wantsInFlowBlit) {
            const nextOverflowUnlock = target.overflowUnlockElement ?? null;
            const nextOverflowMode = nextOverflowUnlock
              ? (target.overflowUnlockMode ?? 'visible')
              : null;
            if (
              existing.overflowUnlockEl !== nextOverflowUnlock ||
              existing.overflowUnlockMode !== nextOverflowMode
            ) {
              if (existing.overflowUnlockEl !== nextOverflowUnlock) {
                releaseGpuOverflowUnlock(existing.overflowUnlockEl, existing);
              }
              existing.overflowUnlockEl = nextOverflowUnlock;
              existing.overflowUnlockMode = nextOverflowMode;
              if (nextOverflowUnlock && nextOverflowMode) {
                if (
                  nextOverflowUnlock.getAttribute('data-apogee-glass-overflow-unlock') !==
                  nextOverflowMode
                ) {
                  nextOverflowUnlock.setAttribute(
                    'data-apogee-glass-overflow-unlock',
                    nextOverflowMode
                  );
                }
              }
            }
          }
          if (existing.smoothHeightKey && !existing.smoothHeight?.isAnimating()) {
            const box = measureHostLayoutBox(existing.hostEl);
            if (box.w >= 8 && box.h >= 8) {
              existing.lastLayoutW = box.w;
              existing.lastLayoutH = box.h;
              existing.lastViewportInnerW = vpW.innerW;
              existing.lastDocClientW = vpW.clientW;
            }
          }
          return;
        }

        if (
          hasSoftGlassAncestor(target.element, target.role) ||
          hasSoftGlassDescendant(target.element)
        ) {
          return;
        }

        target.element.setAttribute('data-apogee-gpu-glass-host', '1');
        target.element.setAttribute('data-apogee-glass-role', target.role);

        let blitCanvas: HTMLCanvasElement | null = null;
        let overflowUnlockEl: HTMLElement | null = null;
        let overflowUnlockMode: 'visible' | 'clip-x' | null = null;
        if (wantsInFlowBlit) {
          const cs = doc.defaultView?.getComputedStyle(target.element);
          const isStatic = !cs || cs.position === '' || cs.position === 'static';
          const isAutoZ = !cs || cs.zIndex === '' || cs.zIndex === 'auto';
          target.element.setAttribute('data-apogee-gpu-glass-blitted', '1');
          if (isStatic) {
            target.element.setAttribute('data-apogee-gpu-host-static', '1');
          } else {
            target.element.removeAttribute('data-apogee-gpu-host-static');
          }
          if (isAutoZ) {
            target.element.setAttribute('data-apogee-gpu-host-auto-z', '1');
          } else {
            target.element.removeAttribute('data-apogee-gpu-host-auto-z');
          }
          overflowUnlockEl = target.overflowUnlockElement ?? null;
          overflowUnlockMode = overflowUnlockEl
            ? (target.overflowUnlockMode ?? 'visible')
            : null;
          if (overflowUnlockEl && overflowUnlockMode) {
            overflowUnlockEl.setAttribute('data-apogee-glass-overflow-unlock', overflowUnlockMode);
          }
          blitCanvas = doc.createElement('canvas');
          blitCanvas.setAttribute('data-apogee-owned', '1');
          blitCanvas.setAttribute('data-apogee-gpu-glass-plate', '1');
          const bL = cs ? Number.parseFloat(cs.borderLeftWidth || '0') || 0 : 0;
          const bT = cs ? Number.parseFloat(cs.borderTopWidth || '0') || 0 : 0;
          if (bL > 0) blitCanvas.setAttribute('data-apogee-border-l', String(bL));
          if (bT > 0) blitCanvas.setAttribute('data-apogee-border-t', String(bT));
          target.element.prepend(blitCanvas);
        }

        const smoothHeightAllowed = !target.disableSmoothHeight;
        const wantsSmoothHeight =
          smoothHeightAllowed &&
          (target.role === 'swarm-card' ||
            target.role === 'changed-files-card' ||
            target.role === 'artifact-card' ||
            target.role === 'step-plan' ||
            target.role === 'code-block');
        let entryRef: ManagedGpuCard | null = null;
        let smoothHeight: SmoothHeightHandle | null = null;

        if (wantsSmoothHeight) {
          const effectiveTier: MotionTier = resolveEffectiveMotionTier(
            latestCfg.theme.motion,
            doc.defaultView
          );
          const prevDims = target.smoothHeightKey
            ? replacedCardDims.get(target.smoothHeightKey)
            : undefined;
          let seedWidthPx = prevDims?.w;
          if (
            prevDims &&
            prevDims.innerW > 0 &&
            vpW.innerW > 0 &&
            Math.abs(vpW.innerW - prevDims.innerW) <= 1.5 &&
            prevDims.clientW > 0 &&
            vpW.clientW > 0
          ) {
            const scrollbarDelta = prevDims.clientW - vpW.clientW;
            if (Math.abs(scrollbarDelta) > 0 && Math.abs(scrollbarDelta) <= 24) {
              seedWidthPx = prevDims.w - scrollbarDelta;
            }
          }
          smoothHeight = attachSmoothHeight(target.element, {
            perceptualMs: SPRING_PRESETS.morph.perceptualMs,
            clipMode: 'overflow-clip',
            motionTier: effectiveTier,
            disabled: effectiveTier !== 'precision',
            initialHeightPx: prevDims?.h,
            initialWidthPx: seedWidthPx,
            onAnimationFrame: () => {
              if (signal.aborted || !stageEnabled()) return;
              if (ctx.surfaceRole === 'sub-panel') {
                cancelSubPanelPublishRaf();
                publishSubPanelGlassSurfaces(false);
              } else if (ctx.surfaceRole === 'primary') {
                syncPrimaryGpuCardGeometry(true);
              }
            },
            onAnimationStateChange: (animating) => {
              if (signal.aborted || !stageEnabled()) return;
              if (ctx.surfaceRole === 'sub-panel') {
                cancelSubPanelPublishRaf();
                publishSubPanelGlassSurfaces(false);
                if (!animating) {
                  const settled = measureHostLayoutBox(target.element);
                  if (entryRef && settled.w >= 8 && settled.h >= 8) {
                    const settledVp = currentViewportWidths();
                    entryRef.lastLayoutW = settled.w;
                    entryRef.lastLayoutH = settled.h;
                    entryRef.lastViewportInnerW = settledVp.innerW;
                    entryRef.lastDocClientW = settledVp.clientW;
                  }
                  scheduleSubPanelSync();
                }
              } else if (ctx.surfaceRole === 'primary') {
                syncPrimaryGpuCardGeometry(true);
                if (!animating) {
                  const settled = measureHostLayoutBox(target.element);
                  if (entryRef && settled.w >= 8 && settled.h >= 8) {
                    const settledVp = currentViewportWidths();
                    entryRef.lastLayoutW = settled.w;
                    entryRef.lastLayoutH = settled.h;
                    entryRef.lastViewportInnerW = settledVp.innerW;
                    entryRef.lastDocClientW = settledVp.clientW;
                  }
                  syncConversationTopFades(observedTopFadeViewports);
                }
              }
            },
          });
        }

        gpuCardSeq += 1;
        const initBox = measureHostLayoutBox(target.element);
        ensureGpuResizeBatchHook();
        const unobserveResize = observePostSmoothHeightResize(doc, target.element, (roEntry) => {
          if (!entryRef || signal.aborted || !target.element.isConnected) return;
          const box = readResizeEntryBox(target.element, roEntry);
          if (box.w < 2 || box.h < 2) return;
          const widthChanged = Math.abs(box.w - entryRef.lastObservedW) > 0.5;
          const heightChanged = Math.abs(box.h - entryRef.lastObservedH) > 0.5;
          if (!widthChanged && !heightChanged) return;
          entryRef.lastObservedW = box.w;
          entryRef.lastObservedH = box.h;
          // While SmoothHeight is actively pumping WAAPI height frames on an invariant width,
          // its own `onAnimationFrame`/`onAnimationStateChange` handles lockstep GPU syncing.
          if (!widthChanged && entryRef.smoothHeight?.isAnimating()) {
            return;
          }
          gpuCardResizeDirty = true;
        });
        const gpuEntry: ManagedGpuCard = {
          id: target.smoothHeightKey
            ? `card:${target.smoothHeightKey}`
            : `card:${target.role}-${gpuCardSeq}`,
          hostEl: target.element,
          role: target.role,
          blitCanvas,
          overflowUnlockEl,
          overflowUnlockMode,
          smoothHeightAllowed,
          smoothHeightKey: target.smoothHeightKey,
          radiusPx: target.radiusPx,
          lastLayoutW: initBox.w,
          lastLayoutH: initBox.h,
          lastObservedW: initBox.w,
          lastObservedH: initBox.h,
          lastViewportInnerW: vpW.innerW,
          lastDocClientW: vpW.clientW,
          smoothHeight,
          unobserveResize,
        };
        entryRef = gpuEntry;
        managedGpuCards.set(target.element, gpuEntry);
        gpuTopologyChanged = true;
      };

      const attachOrUpdateSvgTarget = (
        target: SoftGlassTargetDescriptor,
        activeEngine: SoftGlassEngine
      ) => {
        const existing = managedPlane2.get(target.element);
        if (existing) {
          if (Math.abs(existing.radiusPx - target.radiusPx) >= 0.5) {
            existing.radiusPx = target.radiusPx;
            existing.handle.updateParams({ cornerRadius: target.radiusPx });
            if (existing.scrollBodyEl) {
              existing.scrollBodyEl.style.setProperty(
                '--apogee-glass-scroll-radius',
                `${Math.max(0, target.radiusPx)}px`
              );
            }
          }
          if (existing.role === 'floating-button') {
            syncFloatingButtonHiddenAttr(existing, Boolean(target.hiddenByOpacity));
          }
          const nextInnerClear = target.innerClearElement ?? null;
          if (existing.innerClearEl !== nextInnerClear) {
            releaseSurfaceAuxAttr(
              existing.innerClearEl,
              'data-apogee-glass-inner-clear',
              'innerClearEl',
              existing
            );
            existing.innerClearEl = nextInnerClear;
            if (nextInnerClear) {
              nextInnerClear.setAttribute('data-apogee-glass-inner-clear', '1');
            }
          }
          const nextModalWrapper = target.modalWrapper ?? null;
          if (existing.modalWrapperEl !== nextModalWrapper) {
            releaseSurfaceAuxAttr(
              existing.modalWrapperEl,
              'data-apogee-modal-wrapper',
              'modalWrapperEl',
              existing
            );
            existing.modalWrapperEl = nextModalWrapper;
            if (nextModalWrapper) {
              nextModalWrapper.setAttribute('data-apogee-modal-wrapper', '1');
            }
          }
          const nextScrollBody = target.scrollBodyElement ?? null;
          if (existing.scrollBodyEl !== nextScrollBody) {
            releaseSurfaceAuxAttr(
              existing.scrollBodyEl,
              'data-apogee-glass-scroll-body',
              'scrollBodyEl',
              existing
            );
            existing.scrollBodyEl = nextScrollBody;
            if (nextScrollBody) {
              nextScrollBody.setAttribute('data-apogee-glass-scroll-body', '1');
              nextScrollBody.style.setProperty(
                '--apogee-glass-scroll-radius',
                `${Math.max(0, existing.radiusPx)}px`
              );
            }
          }
          const nextOverflowUnlock = target.overflowUnlockElement ?? null;
          const nextOverflowMode = nextOverflowUnlock
            ? (target.overflowUnlockMode ?? 'visible')
            : null;
          if (
            existing.overflowUnlockEl !== nextOverflowUnlock ||
            existing.overflowUnlockMode !== nextOverflowMode
          ) {
            if (existing.overflowUnlockEl !== nextOverflowUnlock) {
              releaseSurfaceAuxAttr(
                existing.overflowUnlockEl,
                'data-apogee-glass-overflow-unlock',
                'overflowUnlockEl',
                existing
              );
            }
            existing.overflowUnlockEl = nextOverflowUnlock;
            existing.overflowUnlockMode = nextOverflowMode;
            if (nextOverflowUnlock && nextOverflowMode) {
              if (
                nextOverflowUnlock.getAttribute('data-apogee-glass-overflow-unlock') !==
                nextOverflowMode
              ) {
                nextOverflowUnlock.setAttribute(
                  'data-apogee-glass-overflow-unlock',
                  nextOverflowMode
                );
              }
            }
          }
          const nextFloatingShelf = target.floatingShelfElement ?? null;
          if (existing.floatingShelfEl !== nextFloatingShelf) {
            releaseSurfaceAuxAttr(
              existing.floatingShelfEl,
              'data-apogee-floating-shelf',
              'floatingShelfEl',
              existing
            );
            existing.floatingShelfEl = nextFloatingShelf;
            if (nextFloatingShelf) {
              nextFloatingShelf.setAttribute('data-apogee-floating-shelf', '1');
            }
          }
          const nextFloatingPresence = target.floatingPresenceElement ?? null;
          if (existing.floatingPresenceEl !== nextFloatingPresence) {
            releaseSurfaceAuxAttr(
              existing.floatingPresenceEl,
              'data-apogee-floating-presence',
              'floatingPresenceEl',
              existing
            );
            existing.floatingPresenceEl = nextFloatingPresence;
            if (nextFloatingPresence) {
              nextFloatingPresence.setAttribute('data-apogee-floating-presence', '1');
            }
          }
          const nextCommentEditor = target.commentEditorElement ?? null;
          if (existing.commentEditorEl !== nextCommentEditor) {
            releaseSurfaceAuxAttr(
              existing.commentEditorEl,
              'data-apogee-comment-editor',
              'commentEditorEl',
              existing
            );
            existing.commentEditorEl = nextCommentEditor;
            if (nextCommentEditor) {
              nextCommentEditor.setAttribute('data-apogee-comment-editor', '1');
            }
          }
          const nextCommentContainer = target.commentContainerElement ?? null;
          if (existing.commentContainerEl !== nextCommentContainer) {
            releaseSurfaceAuxAttr(
              existing.commentContainerEl,
              'data-apogee-comment-container',
              'commentContainerEl',
              existing
            );
            existing.commentContainerEl = nextCommentContainer;
            if (nextCommentContainer) {
              nextCommentContainer.setAttribute('data-apogee-comment-container', '1');
            }
          }
          const nextIsFloatingComposer = Boolean(target.isFloatingComposer);
          if (existing.isFloatingComposer !== nextIsFloatingComposer) {
            existing.isFloatingComposer = nextIsFloatingComposer;
            toggleAttr(existing.hostEl, 'data-apogee-floating-composer', nextIsFloatingComposer);
          }
          if (
            existing.mountMode === 'leaf-plate' &&
            existing.mountedWithInlineRelative &&
            existing.hostEl.style.position === ''
          ) {
            existing.mountedWithInlineRelative = false;
            const liveCs = doc.defaultView?.getComputedStyle(existing.hostEl);
            if (!liveCs || liveCs.position === '' || liveCs.position === 'static') {
              existing.hostEl.setAttribute('data-apogee-leaf-host-static', '1');
            }
          }
          if (existing.smoothHeightKey && !existing.smoothHeight?.isAnimating()) {
            const box = measureHostLayoutBox(existing.hostEl);
            if (box.w >= 8 && box.h >= 8) {
              existing.lastLayoutW = box.w;
              existing.lastLayoutH = box.h;
              existing.lastViewportInnerW = vpW.innerW;
              existing.lastDocClientW = vpW.clientW;
            }
          }
          return;
        }

        if (target.mountMode === 'leaf-plate') {
          const allowsChildSubmenus =
            isFloatingOverlayRole(target.role) || Boolean(target.isFloatingComposer);
          if (
            hasSoftGlassAncestor(target.element, target.role) ||
            hasSoftGlassDescendant(target.element, allowsChildSubmenus)
          ) {
            return;
          }
          const cs = doc.defaultView?.getComputedStyle(target.element);
          const isStatic = !cs || cs.position === '' || cs.position === 'static';
          const mountedWithInlineRelative =
            !isStatic && target.element.style.position === 'relative';
          const isAutoZ = !cs || cs.zIndex === '' || cs.zIndex === 'auto';
          const initialHidden =
            target.role === 'floating-button' ? Boolean(target.hiddenByOpacity) : false;

          target.element.setAttribute('data-apogee-glass-host', 'leaf-plate');
          target.element.setAttribute('data-apogee-glass-role', target.role);
          if (target.isFloatingComposer) {
            target.element.setAttribute('data-apogee-floating-composer', '1');
          }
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
          if (target.role === 'floating-button') {
            toggleAttr(target.element, 'data-apogee-floating-btn-hidden', initialHidden);
          }
          if (target.role === 'swarm-card' && target.smoothHeightKey === 'hv-card') {
            target.element.setAttribute('data-apogee-hive-detail-card', '1');
          }
          const innerClearEl = target.innerClearElement ?? null;
          if (innerClearEl) {
            innerClearEl.setAttribute('data-apogee-glass-inner-clear', '1');
          }
          const modalWrapperEl = target.modalWrapper ?? null;
          if (modalWrapperEl) {
            modalWrapperEl.setAttribute('data-apogee-modal-wrapper', '1');
          }
          const scrollBodyEl = target.scrollBodyElement ?? null;
          if (scrollBodyEl) {
            scrollBodyEl.setAttribute('data-apogee-glass-scroll-body', '1');
            scrollBodyEl.style.setProperty(
              '--apogee-glass-scroll-radius',
              `${Math.max(0, target.radiusPx)}px`
            );
          }
          const overflowUnlockEl = target.overflowUnlockElement ?? null;
          const overflowUnlockMode = overflowUnlockEl
            ? (target.overflowUnlockMode ?? 'visible')
            : null;
          if (overflowUnlockEl && overflowUnlockMode) {
            overflowUnlockEl.setAttribute(
              'data-apogee-glass-overflow-unlock',
              overflowUnlockMode
            );
          }
          const floatingShelfEl = target.floatingShelfElement ?? null;
          if (floatingShelfEl) {
            floatingShelfEl.setAttribute('data-apogee-floating-shelf', '1');
          }
          const floatingPresenceEl = target.floatingPresenceElement ?? null;
          if (floatingPresenceEl) {
            floatingPresenceEl.setAttribute('data-apogee-floating-presence', '1');
          }
          const commentEditorEl = target.commentEditorElement ?? null;
          if (commentEditorEl) {
            commentEditorEl.setAttribute('data-apogee-comment-editor', '1');
          }
          const commentContainerEl = target.commentContainerElement ?? null;
          if (commentContainerEl) {
            commentContainerEl.setAttribute('data-apogee-comment-container', '1');
          }

          const plate = doc.createElement('div');
          plate.setAttribute('data-apogee-owned', '1');
          plate.setAttribute('data-apogee-glass-plate', '1');
          target.element.prepend(plate);

          plate.setAttribute('data-apogee-glass-attached', '1');

          const smoothHeightAllowed = !target.disableSmoothHeight;
          const wantsSmoothHeight =
            smoothHeightAllowed &&
            (target.role === 'composer' ||
              target.role === 'takeover-card' ||
              target.role === 'changed-files-card' ||
              target.role === 'artifact-card' ||
              target.role === 'step-plan' ||
              target.role === 'code-block' ||
              target.role === 'dialog' ||
              target.role === 'menu' ||
              target.role === 'popover' ||
              target.role === 'overview' ||
              target.role === 'swarm-card');

          let handle: SurfaceHandle | null = null;
          let entryRef: ManagedPlane2Surface | null = null;
          let smoothHeight: SmoothHeightHandle | null = null;
          const effectiveTier: MotionTier = resolveEffectiveMotionTier(
            latestCfg.theme.motion,
            doc.defaultView
          );

          if (wantsSmoothHeight) {
            const prevDims = target.smoothHeightKey
              ? replacedCardDims.get(target.smoothHeightKey)
              : undefined;
            // Compensate strictly for a vertical scrollbar gutter appearing/disappearing when a
            // Swarm card expands/collapses across the iframe scroll threshold (window.innerWidth
            // is invariant while documentElement.clientWidth shifts by <= 24px). Real sash/window
            // resizes alter innerWidth and still bypass SmoothHeight immediately.
            let seedWidthPx = prevDims?.w;
            if (
              prevDims &&
              prevDims.innerW > 0 &&
              vpW.innerW > 0 &&
              Math.abs(vpW.innerW - prevDims.innerW) <= 1.5 &&
              prevDims.clientW > 0 &&
              vpW.clientW > 0
            ) {
              const scrollbarDelta = prevDims.clientW - vpW.clientW;
              if (Math.abs(scrollbarDelta) > 0 && Math.abs(scrollbarDelta) <= 24) {
                seedWidthPx = prevDims.w - scrollbarDelta;
              }
            }
            const hasContextBarGpuCard = (): boolean => {
              for (const card of managedGpuCards.values()) {
                if (card.role === 'composer-context-bar' && card.hostEl.isConnected) {
                  return true;
                }
              }
              return false;
            };
            smoothHeight = attachSmoothHeight(target.element, {
              perceptualMs: target.role === 'overview' ? 225 : SPRING_PRESETS.morph.perceptualMs,
              clipMode: target.role === 'composer' ? 'composer-flex' : 'overflow-clip',
              motionTier: effectiveTier,
              disabled: effectiveTier !== 'precision',
              initialHeightPx: prevDims?.h,
              initialWidthPx: seedWidthPx,
              ...(target.role === 'composer' && ctx.surfaceRole === 'primary'
                ? {
                    onAnimationFrame: () => {
                      if (!signal.aborted && stageEnabled() && hasContextBarGpuCard()) {
                        syncPrimaryGpuCardGeometry(true);
                      }
                    },
                  }
                : {}),
              onAnimationStateChange: (animating) => {
                if (!animating) {
                  const settledW = plate.offsetWidth || target.element.offsetWidth;
                  const settledH = plate.offsetHeight || target.element.offsetHeight;
                  if (settledW >= 2 && settledH >= 2) {
                    handle?.updateGeometry({ width: settledW, height: settledH });
                    if (entryRef) {
                      const settledVp = currentViewportWidths();
                      entryRef.lastLayoutW = settledW;
                      entryRef.lastLayoutH = settledH;
                      entryRef.lastViewportInnerW = settledVp.innerW;
                      entryRef.lastDocClientW = settledVp.clientW;
                    }
                  }
                  if (!signal.aborted && stageEnabled()) {
                    if (
                      target.role === 'composer' &&
                      ctx.surfaceRole === 'primary' &&
                      hasContextBarGpuCard()
                    ) {
                      syncPrimaryGpuCardGeometry(true);
                    }
                    softGlassEngine?.notifySurfacePositionChanged();
                    if (ctx.surfaceRole === 'sub-panel') {
                      scheduleSubPanelSync();
                    }
                  }
                }
              },
            });
          }

          const useViewportCulling =
            target.role === 'user-bubble' ||
            target.role === 'changed-files-card' ||
            target.role === 'artifact-card' ||
            target.role === 'step-plan' ||
            target.role === 'code-block' ||
            target.role === 'swarm-card';
          const allowParametric = target.role !== 'floating-button';
          handle = activeEngine.attachSurface(plate, {
            shape: { kind: 'rect' },
            params: {
              cornerRadius: target.radiusPx,
              squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            },
            viewportCulling: useViewportCulling,
            sizeQuantization: 4,
            allowParametric,
            pointLightLayer: 'local-underlay',
            label: target.role,
          });
          if (target.role === 'floating-button' && initialHidden) {
            // Hidden floating buttons start strictly suspended (0 SVG blurs / 0 GPU cost).
            handle.setFilterSuspended(true);
          }

          const initBox = measureHostLayoutBox(target.element);
          const entry: ManagedPlane2Surface = {
            hostEl: target.element,
            glassEl: plate,
            plateEl: plate,
            role: target.role,
            mountMode: 'leaf-plate',
            smoothHeightAllowed,
            smoothHeightKey: target.smoothHeightKey,
            radiusPx: target.radiusPx,
            hiddenByOpacity: initialHidden,
            suspendTimerId: null,
            innerClearEl,
            modalWrapperEl,
            scrollBodyEl,
            overflowUnlockEl,
            overflowUnlockMode,
            floatingShelfEl,
            floatingPresenceEl,
            commentEditorEl,
            commentContainerEl,
            isFloatingComposer: Boolean(target.isFloatingComposer),
            mountedWithInlineRelative,
            dialogEnterRafId: null,
            dialogEnterTimerId: null,
            dialogEnterAc: null,
            lastLayoutW: initBox.w,
            lastLayoutH: initBox.h,
            lastViewportInnerW: vpW.innerW,
            lastDocClientW: vpW.clientW,
            handle,
            smoothHeight,
          };
          entryRef = entry;
          managedPlane2.set(target.element, entry);
          const isDialogClosed = (el: HTMLElement): boolean => {
            let cur: HTMLElement | null = el;
            while (cur && cur !== doc.body && cur !== doc.documentElement) {
              if (
                cur === el ||
                cur.matches('[role="dialog"],[role="alertdialog"],[data-modal-shell]')
              ) {
                if (
                  cur.hidden ||
                  (cur.hasAttribute('data-closed') && cur.getAttribute('data-closed') !== 'false') ||
                  cur.getAttribute('data-state') === 'closed'
                ) {
                  return true;
                }
              }
              cur = cur.parentElement;
            }
            return false;
          };
          if (
            target.role === 'dialog' &&
            effectiveTier !== 'off' &&
            !isDialogClosed(target.element)
          ) {
            const view = doc.defaultView ?? window;
            const raf = view.requestAnimationFrame ?? requestAnimationFrame;
            if (typeof raf === 'function') {
              target.element.setAttribute('data-apogee-dialog-phase', 'starting');
              const settleDialogEnter = () => {
                if (managedPlane2.get(target.element) !== entry) return;
                clearDialogEnterState(entry);
                if (!signal.aborted && stageEnabled()) {
                  softGlassEngine?.notifySurfacePositionChanged();
                }
              };
              entry.dialogEnterRafId = raf.call(view, () => {
                entry.dialogEnterRafId = null;
                if (
                  signal.aborted ||
                  !stageEnabled() ||
                  managedPlane2.get(target.element) !== entry ||
                  !target.element.isConnected ||
                  isDialogClosed(target.element)
                ) {
                  clearDialogEnterState(entry);
                  return;
                }
                const liveTier = resolveEffectiveMotionTier(
                  latestCfg.theme.motion,
                  doc.defaultView
                );
                if (liveTier === 'off') {
                  clearDialogEnterState(entry);
                  return;
                }
                // Force starting pose style commit before transitioning to `entering`.
                void target.element.offsetWidth;
                target.element.setAttribute('data-apogee-dialog-phase', 'entering');
                const enterAc = new AbortController();
                entry.dialogEnterAc = enterAc;
                target.element.addEventListener(
                  'transitionend',
                  (ev: Event) => {
                    const prop = (ev as TransitionEvent).propertyName;
                    const isHostTransform =
                      ev.target === target.element && (!prop || prop === 'transform');
                    const isPlateOpacity =
                      ev.target === plate && (!prop || prop === 'opacity');
                    if (isHostTransform || isPlateOpacity) {
                      settleDialogEnter();
                    }
                  },
                  { passive: true, signal: enterAc.signal }
                );
                const fallbackMs =
                  liveTier === 'reduced' ? 160 : SPRING_PRESETS.smooth.durationMs + 40;
                entry.dialogEnterTimerId = setTimeout(settleDialogEnter, fallbackMs);
                softGlassEngine?.notifySurfacePositionChanged();
              });
            }
          }
          topologyChanged = true;
        } else {
          // Runtime ancestor + descendant anti-nesting guard for direct surfaces
          if (
            hasSoftGlassAncestor(target.element, target.role) ||
            hasSoftGlassDescendant(target.element)
          ) {
            return;
          }
          target.element.setAttribute('data-apogee-glass-role', target.role);
          target.element.setAttribute('data-apogee-glass-attached', '1');

          const useViewportCulling =
            target.role === 'user-bubble' ||
            target.role === 'changed-files-card' ||
            target.role === 'artifact-card' ||
            target.role === 'step-plan' ||
            target.role === 'code-block' ||
            target.role === 'swarm-card';
          const handle = activeEngine.attachSurface(target.element, {
            shape: { kind: 'rect' },
            params: {
              cornerRadius: target.radiusPx,
              squircleExponent: AGY_NATIVE_CIRCULAR_SQUIRCLE,
            },
            viewportCulling: useViewportCulling,
            sizeQuantization: 4,
            label: target.role,
          });
          const initBox = measureHostLayoutBox(target.element);
          managedPlane2.set(target.element, {
            hostEl: target.element,
            glassEl: target.element,
            plateEl: null,
            role: target.role,
            mountMode: 'direct',
            smoothHeightAllowed: !target.disableSmoothHeight,
            smoothHeightKey: target.smoothHeightKey,
            radiusPx: target.radiusPx,
            hiddenByOpacity: false,
            suspendTimerId: null,
            innerClearEl: null,
            modalWrapperEl: null,
            scrollBodyEl: null,
            overflowUnlockEl: null,
            overflowUnlockMode: null,
            floatingShelfEl: null,
            floatingPresenceEl: null,
            commentEditorEl: null,
            commentContainerEl: null,
            isFloatingComposer: false,
            mountedWithInlineRelative: false,
            dialogEnterRafId: null,
            dialogEnterTimerId: null,
            dialogEnterAc: null,
            lastLayoutW: initBox.w,
            lastLayoutH: initBox.h,
            lastViewportInnerW: vpW.innerW,
            lastDocClientW: vpW.clientW,
            handle,
            smoothHeight: null,
          });
          topologyChanged = true;
        }
      };

      // Unified outer-ancestor-first pass across Tier-1 GPU & Tier-2 SVG targets.
      for (const target of orderedTargets) {
        if (canUseGpuForTarget(target)) {
          attachOrUpdateGpuTarget(target);
        } else if (engine) {
          attachOrUpdateSvgTarget(target, engine);
        }
      }

      if (ctx.surfaceRole === 'primary') {
        const skipGpuGeomDuringSlide =
          isSyncingPopupsNow &&
          !gpuTopologyChanged &&
          typeof ctx.host.isAuxSplitTransitioning === 'function' &&
          ctx.host.isAuxSplitTransitioning();
        if (!skipGpuGeomDuringSlide) {
          syncPrimaryGpuCardGeometry(gpuTopologyChanged);
        }
      } else if (ctx.surfaceRole === 'sub-panel' && subPanelGpuDelegated) {
        publishSubPanelGlassSurfaces(false);
      }

      if (engine) {
        bindFloatingButtonObservers();
        bindOverflowUnlockObservers();
        if (topologyChanged) {
          engine.notifySurfaceOrderChanged();
        }
      }
      return topologyChanged || gpuTopologyChanged;
    };

    const clearPopupFadeSettle = (entry: ManagedPopupFadeHost) => {
      if (entry.enterRafId !== null) {
        const view = doc.defaultView ?? window;
        const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
        if (typeof caf === 'function') {
          caf.call(view, entry.enterRafId);
        }
        entry.enterRafId = null;
      }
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
        if (entry.enterRafId !== null && !instant && effectiveMotion !== 'off') {
          continue;
        }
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
        const isFreshMount = !entry;
        if (!entry) {
          entry = {
            element: el,
            phase: 'steady',
            enterRafId: null,
            timerId: null,
            settleAc: null,
          };
          managedPopupFadeHosts.set(el, entry);
        }

        if (
          isFreshMount &&
          desc.enterOnMount &&
          desc.phase === 'steady' &&
          !desc.instant &&
          effectiveMotion !== 'off'
        ) {
          const view = doc.defaultView ?? window;
          const raf = view.requestAnimationFrame ?? requestAnimationFrame;
          if (typeof raf === 'function') {
            applyPopupPhaseTransition(
              entry,
              el,
              'starting',
              false,
              desc.timing,
              desc.mode,
              effectiveMotion
            );
            const mountEntry = entry;
            mountEntry.enterRafId = raf.call(view, () => {
              mountEntry.enterRafId = null;
              if (
                signal.aborted ||
                !stageEnabled() ||
                managedPopupFadeHosts.get(el) !== mountEntry ||
                !el.isConnected
              ) {
                return;
              }
              const liveTier = resolveEffectiveMotionTier(
                latestCfg.theme.motion,
                doc.defaultView
              );
              const liveInstant =
                el.hasAttribute('data-instant') && el.getAttribute('data-instant') !== 'false';
              if (liveTier === 'off' || liveInstant) {
                applyPopupPhaseTransition(
                  mountEntry,
                  el,
                  'steady',
                  true,
                  desc.timing,
                  desc.mode,
                  liveTier
                );
                return;
              }
              // Commit starting pose before transitioning to `entering`.
              void el.offsetWidth;
              applyPopupPhaseTransition(
                mountEntry,
                el,
                'steady',
                false,
                desc.timing,
                desc.mode,
                liveTier
              );
            });
            continue;
          }
        }

        if (entry.enterRafId !== null && !desc.instant && effectiveMotion !== 'off') {
          continue;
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
        const changed = reconcilePlane2SoftGlass(targets);
        syncPopupFadeHosts(fadeHosts);
        if (engine) {
          engine.setPointLightOccluderRects(occluders);
          const auxTransitioning =
            typeof ctx.host.isAuxSplitTransitioning === 'function' &&
            ctx.host.isAuxSplitTransitioning();
          if (!auxTransitioning || changed) {
            engine.notifySurfacePositionChanged();
          }
        }
      } finally {
        isSyncingPopupsNow = false;
      }
    };

    const clearAuxSplitDeferTimer = () => {
      if (auxSplitDeferFallbackTimerId !== null) {
        clearTimeout(auxSplitDeferFallbackTimerId);
        auxSplitDeferFallbackTimerId = null;
      }
      primarySyncDeferredForAuxSplit = false;
    };

    const teardownSoftGlassPipeline = () => {
      clearAuxSplitDeferTimer();
      detachRegionAResizeObservers();
      detachAuxSplitResizeObservers();
      detachComposerResizeObservers();
      detachPortalObservers();
      detachFloatingButtonObservers();
      detachOverflowUnlockObservers();
      detachSubPanelListeners();
      clearSubPanelPointerBridge();
      clearBrowserHoleCutout();
      clearComposerAdaptation();
      detachAllPopupFadeHosts();
      clearSwarmHiveGlass();
      detachAllGpuCards();
      postSubPanelClearSurfaces();
      detachAllPlane2Surfaces();
      disposeRegionAGlass();

      syncAttrSet(stampedFloatingPresences, [], 'data-apogee-floating-presence', false);
      clearAuxSplitOverlayPanes();
      clearReviewStickyCanvases();
      releaseGpuResizeBatchHook();
      syncAttrSet(stampedReviewStickyWraps, [], 'data-apogee-review-sticky-wrap', false);
      syncAttrSet(stampedReviewStickyHeaders, [], 'data-apogee-review-sticky-header', false);
      syncAttrSet(stampedReviewStickyInners, [], 'data-apogee-review-sticky-inner', false);
      syncAttrSet(stampedCodeHeaders, [], 'data-apogee-code-header', false);
      syncAttrSet(stampedCodeNested, [], 'data-apogee-code-nested', false);
      syncAttrSet(stampedToggleGroups, [], 'data-apogee-toggle-group', false);
      syncAttrSet(stampedToolbarClears, [], 'data-apogee-toolbar-clear', false);
      syncAttrSet(stampedFloatingWells, [], 'data-apogee-floating-well', false);
      syncAttrSet(stampedStickyBanners, [], 'data-apogee-sticky-banner', false);
      syncAttrSet(stampedStageClear, [], 'data-apogee-stage-clear', false);
      syncAttrSet(stampedNoBgTransition, [], 'data-apogee-no-bg-transition', false);
      syncAttrSet(stampedScrimClear, [], 'data-apogee-scrim-clear', false);
      syncAttrSet(stampedHostWallpapers, [], 'data-apogee-host-wallpaper-hidden', false);
      syncAttrSet(stampedHostFrostedPills, [], 'data-apogee-host-frosted-clear', false);
      syncAttrSet(stampedHostHomeGlowSheets, [], 'data-apogee-host-home-glow-clear', false);
      syncAttrSet(stampedRegionBShells, [], 'data-apogee-region-b-shell', false);
      syncAttrSet(stampedRegionBBodies, [], 'data-apogee-region-b-body', false);
      syncAttrSet(stampedSidePanelDividers, [], 'data-apogee-side-panel-divider', false);
      syncAttrSet(stampedBackdropUnlock, [], 'data-apogee-backdrop-unlock', false);
      syncAttrSet(stampedConvViewports, [], 'data-apogee-conv-vp', false);
      syncAttrSet(stampedSidebarAccents, [], 'data-apogee-sidebar-accent', false);
      syncAttrSet(stampedRowMaskClear, [], 'data-apogee-row-mask-clear', false);
      syncAttrSet(stampedTerminalTopDividers, [], 'data-apogee-terminal-top-divider', false);
      syncAttrSet(stampedSidebarStickyClear, [], 'data-apogee-sidebar-sticky-clear', false);
      clearAllRowFades();
      clearConversationTopFades();
      syncGpuGlassActiveRootAttr(false);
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

    const isSameRegionAFrame = (
      a: RegionAFrame | null,
      b: RegionAFrame | null
    ): boolean => {
      if (a === b) return true;
      if (!a || !b) return false;
      return (
        a.viewportWidth === b.viewportWidth &&
        a.viewportHeight === b.viewportHeight &&
        a.sidebarWidth === b.sidebarWidth &&
        a.sidebarEdge === b.sidebarEdge &&
        a.sidebarSettledClosed === b.sidebarSettledClosed &&
        a.titlebarHeight === b.titlebarHeight &&
        a.innerCornerRadius === b.innerCornerRadius
      );
    };

    const scheduleRegionAGeometrySync = () => {
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !stageEnabled()) return;
      if (regionAGeomSyncQueued) return;
      regionAGeomSyncQueued = true;

      ctx.domHub.scheduleRead(() => {
        regionAGeomSyncQueued = false;
        if (signal.aborted || !stageEnabled()) return;
        const regionAFrame = ctx.host.measureRegionAFrame();
        const auxTransitioning =
          typeof ctx.host.isAuxSplitTransitioning === 'function' &&
          ctx.host.isAuxSplitTransitioning();
        if (auxTransitioning && isSameRegionAFrame(regionAFrame, lastRegionAFrame)) {
          // Auxiliary split slide (`maximizing`/`restoring`) never alters Region A geometry;
          // skip redundant GPU card re-blits & full point-light invalidations when unchanged.
          return;
        }
        refreshSubPanelIframes();
        const syncHole = browserHoleActive;
        const hasHole = syncHole ? ctx.host.hasActiveBrowserHole() : false;
        const holeEls = syncHole ? ctx.host.collectBrowserHoleElements() : [];
        const holeRects = syncHole ? ctx.host.collectBrowserHoleRects() : [];
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !stageEnabled()) return;
          syncRegionAGlass(regionAFrame);
          syncPrimaryGpuCardGeometry();
          syncPrimaryReviewStickyCanvases();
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
      // During active overlay `data-split-transition` (maximize/restore), skip redundant main-pane
      // GPU card & full-document point-light invalidations when only the overlaid side panel resizes.
      const auxCandidates = ctx.host
        .getAuxSplitResizeTargets()
        .filter((el): el is HTMLElement => el.isConnected);
      if (!sameElementList(observedAuxSplitResizeEls, auxCandidates)) {
        detachAuxSplitResizeObservers();
        if (auxCandidates.length > 0) {
          const ac = new AbortController();
          auxSplitResizeAc = ac;
          observedAuxSplitResizeEls = [...auxCandidates];
          const primaryAuxChild = auxCandidates.length >= 2 ? auxCandidates[0] : null;
          const scheduleAuxPosSync = (isMainPaneResize: boolean, settled = false) => {
            if (signal.aborted || !stageEnabled()) return;
            if (isMainPaneResize || settled) auxMainPaneResized = true;
            if (auxPosSyncQueued) return;
            auxPosSyncQueued = true;
            ctx.domHub.scheduleRead(() => {
              const mainMoved = auxMainPaneResized;
              auxMainPaneResized = false;
              auxPosSyncQueued = false;
              if (signal.aborted || !stageEnabled()) return;
              const auxTransitioning =
                typeof ctx.host.isAuxSplitTransitioning === 'function' &&
                ctx.host.isAuxSplitTransitioning();
              if (auxTransitioning && !mainMoved) {
                if (cachedSubPanelIframes.length > 0) {
                  refreshSubPanelIframes();
                }
                if (managedReviewStickyCanvases.size > 0) {
                  syncPrimaryReviewStickyCanvases(false);
                }
                for (const entry of managedPlane2.values()) {
                  if (entry.isFloatingComposer) {
                    softGlassEngine?.notifySurfacePositionChanged(entry.glassEl);
                  }
                }
                if (browserHoleActive) {
                  scheduleBrowserHoleCutoutSync();
                }
                return;
              }
              refreshSubPanelIframes();
              syncPrimaryGpuCardGeometry();
              syncPrimaryReviewStickyCanvases();
              softGlassEngine?.notifySurfacePositionChanged();
              if (browserHoleActive) {
                scheduleBrowserHoleCutoutSync();
              }
            });
          };
          for (const el of auxCandidates) {
            const isPrimaryAuxChild = primaryAuxChild === null || el === primaryAuxChild;
            ctx.domHub.observeResize(
              el,
              () => scheduleAuxPosSync(isPrimaryAuxChild && !activeSplitClipAnims.has(el), false),
              ac.signal
            );
            const onAuxTransitionSettled = (ev: Event) => {
              if (ev.target !== el) return;
              scheduleAuxPosSync(true, true);
              if (
                primarySyncDeferredForAuxSplit &&
                !(
                  typeof ctx.host.isAuxSplitTransitioning === 'function' &&
                  ctx.host.isAuxSplitTransitioning()
                )
              ) {
                clearAuxSplitDeferTimer();
                schedulePrimarySync();
              }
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
              'data-split-transition',
              'data-split-overlaid',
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
              'data-mode',
              'data-has-status',
              'aria-current',
              'aria-selected',
              'hidden',
              'data-state',
            ],
          },
          (records) => {
            if (signal.aborted) return;
            if (
              (typeof ctx.host.hasTerminalMutation === 'function' &&
                ctx.host.hasTerminalMutation(records)) ||
              hasPendingTerminalRefit()
            ) {
              scheduleTerminalFontSync(false);
            }
            if (!stageEnabled()) return;
            const relevantRecords: MutationRecord[] = [];
            let hasChildList = false;
            let hasBrowserHoleAttr = false;
            let hasSplitTransitionAttr = false;
            let hasSplitOverlaidAttr = false;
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
              if (
                typeof ctx.host.isIgnorableStreamingMutationRecord === 'function'
                  ? ctx.host.isIgnorableStreamingMutationRecord(rec)
                  : ctx.host.isStreamingTextMutationTarget(rec.target)
              ) {
                continue;
              }
              relevantRecords.push(rec);
              if (rec.type === 'childList') hasChildList = true;
              if (
                rec.type === 'attributes' &&
                (rec.attributeName === 'data-has-browser-hole' ||
                  rec.attributeName === 'data-browser-hole')
              ) {
                hasBrowserHoleAttr = true;
              }
              if (rec.type === 'attributes' && rec.attributeName === 'data-split-transition') {
                hasSplitTransitionAttr = true;
              }
              if (rec.type === 'attributes' && rec.attributeName === 'data-split-overlaid') {
                hasSplitOverlaidAttr = true;
              }
            }
            if (relevantRecords.length === 0) return;
            if (hasChildList) ctx.host.invalidateCache();
            // Zero-reflow synchronous microtask pre-stamp BEFORE Chromium First Paint:
            // prevents 1-2 frame opaque black flashes & 150ms `transition-colors` black fades
            // on newly mounted conversation views, Forked banners, sidecar slots, browser panes,
            // floating composer presence wrappers, sticky Review file headers, and composers.
            applyImmediateFastTargets(relevantRecords);
            if (hasSplitTransitionAttr || hasSplitOverlaidAttr) {
              syncAuxSplitOverlayPanes();
            }
            if (hasBrowserHoleAttr) {
              syncBrowserHoleActiveAttrImmediate();
              scheduleBrowserHoleCutoutSync();
            }
            if (ctx.host.hasPopupMutation(relevantRecords)) {
              if (hasChildList) bindPortalObservers();
              syncPopupsNow();
            }
            const auxTransitioning =
              typeof ctx.host.isAuxSplitTransitioning === 'function' &&
              ctx.host.isAuxSplitTransitioning();
            if (auxTransitioning) {
              // Defer heavy 18-collector primary syncs while the auxiliary split pane animates
              // width (`maximizing`/`restoring`/`opening`/`closing`) so diff virtualizer &
              // side-panel mutations never force synchronous layouts mid-slide.
              primarySyncDeferredForAuxSplit = true;
              if (auxSplitDeferFallbackTimerId === null) {
                auxSplitDeferFallbackTimerId = setTimeout(() => {
                  auxSplitDeferFallbackTimerId = null;
                  if (signal.aborted || !stageEnabled() || !primarySyncDeferredForAuxSplit) return;
                  primarySyncDeferredForAuxSplit = false;
                  schedulePrimarySync();
                }, 650);
              }
              return;
            }
            if (hasSplitTransitionAttr || primarySyncDeferredForAuxSplit) {
              clearAuxSplitDeferTimer();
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
    // transparentization and Soft Glass reconciliation complete BEFORE first paint (0ms flash).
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
        const subTargets = ctx.host.collectSoftGlassTargets('sub-panel');
        const hiveStages =
          typeof ctx.host.collectSwarmHiveStages === 'function'
            ? ctx.host.collectSwarmHiveStages()
            : [];
        reconcilePlane2SoftGlass(subTargets);
        syncSwarmHiveGlass(hiveStages);
        if (subPanelGpuDelegated) {
          publishSubPanelGlassSurfaces(false);
        }
        syncSubPanelListeners();
        releaseSubPanelEngineIfIdle();
        if (softGlassEngine && !softGlassEngine.isDisposed()) {
          syncEnginePointLight(lastObservedHostScheme);
          softGlassEngine.notifySurfacePositionChanged();
        }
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
        refreshSubPanelIframes();
        const clearTargets = ctx.host.collectCanvasBackdropClearTargets('primary');
        const noBgTransitionTargets = ctx.host.collectStageNoBgTransitionTargets();
        const scrimTargets = ctx.host.collectStageScrimOverlays();
        const pluginThemeTargets =
          typeof ctx.host.collectPluginThemeWallpaperTargets === 'function'
            ? ctx.host.collectPluginThemeWallpaperTargets()
            : { wallpapers: [], homeFrostedPills: [], homeGlowSheets: [] };
        const regionBTargets = ctx.host.collectRegionBBorderTargets();
        const unlockScrollers = ctx.host.collectBackdropUnlockScrollers();
        const topFadeViewports = ctx.host.collectConversationTopFadeViewports();
        const composerPartsList = ctx.host.collectComposerParts();
        const floatingPresences =
          typeof ctx.host.collectFloatingComposerPresences === 'function'
            ? ctx.host.collectFloatingComposerPresences()
            : [];
        const sidebarTargets = ctx.host.collectSidebarAccentHighlights();
        const rowFades = ctx.host.collectSidebarRowFades();
        const stickyHeaders = ctx.host.collectSidebarStickyHeaders();
        const reviewStickyHeaders =
          typeof ctx.host.collectSidePanelStickyHeaders === 'function'
            ? ctx.host.collectSidePanelStickyHeaders()
            : { wraps: [], headers: [], inners: [] };
        const codeBlockChrome =
          typeof ctx.host.collectCodeBlockChrome === 'function'
            ? ctx.host.collectCodeBlockChrome()
            : { headers: [], nestedSurfaces: [], toggleGroups: [] };
        const viewerChrome =
          typeof ctx.host.collectViewerChromeTargets === 'function'
            ? ctx.host.collectViewerChromeTargets()
            : { toolbarClears: [], floatingWells: [], stickyBanners: [] };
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
          syncAttrSet(
            stampedHostWallpapers,
            pluginThemeTargets.wallpapers,
            'data-apogee-host-wallpaper-hidden',
            true
          );
          syncAttrSet(
            stampedHostFrostedPills,
            pluginThemeTargets.homeFrostedPills,
            'data-apogee-host-frosted-clear',
            true
          );
          syncAttrSet(
            stampedHostHomeGlowSheets,
            pluginThemeTargets.homeGlowSheets,
            'data-apogee-host-home-glow-clear',
            true
          );
          syncAttrSet(stampedRegionBShells, regionBTargets.insetShells, 'data-apogee-region-b-shell', true);
          syncAttrSet(stampedRegionBBodies, regionBTargets.bodies, 'data-apogee-region-b-body', true);
          syncAttrSet(
            stampedSidePanelDividers,
            regionBTargets.sidePanelDividers ?? [],
            'data-apogee-side-panel-divider',
            true
          );
          syncAttrSet(stampedBackdropUnlock, unlockScrollers, 'data-apogee-backdrop-unlock', true);
          syncAttrSet(stampedConvViewports, topFadeViewports, 'data-apogee-conv-vp', true);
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
          syncAttrSet(
            stampedReviewStickyWraps,
            reviewStickyHeaders.wraps,
            'data-apogee-review-sticky-wrap',
            true
          );
          syncAttrSet(
            stampedReviewStickyHeaders,
            reviewStickyHeaders.headers,
            'data-apogee-review-sticky-header',
            true
          );
          syncAttrSet(
            stampedReviewStickyInners,
            reviewStickyHeaders.inners,
            'data-apogee-review-sticky-inner',
            true
          );
          syncAttrSet(stampedCodeHeaders, codeBlockChrome.headers, 'data-apogee-code-header', true);
          syncAttrSet(
            stampedCodeNested,
            codeBlockChrome.nestedSurfaces,
            'data-apogee-code-nested',
            true
          );
          syncAttrSet(
            stampedToggleGroups,
            codeBlockChrome.toggleGroups,
            'data-apogee-toggle-group',
            true
          );
          syncAttrSet(
            stampedToolbarClears,
            viewerChrome.toolbarClears,
            'data-apogee-toolbar-clear',
            true
          );
          syncAttrSet(
            stampedFloatingWells,
            viewerChrome.floatingWells,
            'data-apogee-floating-well',
            true
          );
          syncAttrSet(
            stampedStickyBanners,
            viewerChrome.stickyBanners,
            'data-apogee-sticky-banner',
            true
          );
          reconcileReviewStickyCanvases(reviewStickyHeaders.headers);
          syncPrimaryReviewStickyCanvases(false);
          syncAuxSplitOverlayPanes();
          applySidebarRowFades(rowFades);
          syncSidebarModifierMirrors(modifierScopes);
          applyBrowserHoleCutout(hasBrowserHole, browserHoleEls, browserHoleRects);
          syncAttrSet(
            stampedFloatingPresences,
            floatingPresences,
            'data-apogee-floating-presence',
            true
          );
          applyComposerAdaptation(composerPartsList);
          syncRegionAGlass(regionAFrame);
          bindConversationTopFadeObservers(topFadeViewports);
          reconcilePlane2SoftGlass(softGlassTargets);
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
        resolved.source === 'follow-background'
          ? 'follow-background'
          : resolved.source === 'follow-host'
            ? 'follow-host'
            : resolved.preset
      );
      setAttrIfChanged('data-apogee-scheme', resolved.scheme);
      setAttrIfChanged('data-apogee-surface-role', surfaceRole);
      setAttrIfChanged(
        'data-apogee-motion',
        resolveEffectiveMotionTier(cfg.theme.motion, targetDoc.defaultView)
      );

      if (stageEnabled(cfg) && resolved.source !== 'follow-host') {
        setAttrIfChanged('data-apogee-override-accent', '1');
      } else {
        removeAttrIfPresent('data-apogee-override-accent');
      }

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
      if (targetDoc === doc && surfaceRole === 'primary') {
        softGlassEngine?.setGpuStageBackdropColor(resolved.zoneB);
      }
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
      setPropIfChanged('--apogee-success', resolved.success);
      setPropIfChanged('--apogee-warning', resolved.warning);
      setPropIfChanged('--apogee-error', resolved.error);
      setPropIfChanged('--apogee-link', resolved.link);
      setPropIfChanged('--apogee-code-fg', resolved.codeForeground);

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
      root.removeAttribute('data-apogee-override-accent');
      root.removeAttribute('data-apogee-stage-active');
      root.removeAttribute('data-apogee-stage-passthrough');
      if (ctx.surfaceRole === 'primary') {
        root.removeAttribute('data-apogee-browser-hole-active');
        root.removeAttribute('data-apogee-gpu-glass-active');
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
        void Promise.resolve(ctx.fontLoader.loadAll()).then((loaded) => {
          if (!signal.aborted && Array.isArray(loaded) && loaded.length > 0) {
            scheduleTerminalFontSync(true);
          }
        });
      }

      if (ctx.surfaceRole === 'primary') {
        bindLayoutObservers();
        const caps = ctx.getCapabilities?.() ?? null;
        lastCapsTerminalFont = caps?.systemTerminalFont ?? null;
        lastCapsPlatform = caps?.platform ?? null;
        scheduleTerminalFontSync(false);
      }

      const runWrite = () => {
        if (signal.aborted) return;
        const hostScheme = ctx.host.detectHostColorScheme();
        lastObservedHostScheme = hostScheme;
        const hostTokens = readHostTokensSafe();
        lastHostTokenFingerprint = fingerprintHostTokens(hostTokens);
        const resolved = resolveColorTheme(cfg, hostScheme, latestAdaptive, hostTokens);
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
          for (const entry of managedGpuCards.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          schedulePrimarySync();
        } else if (ctx.surfaceRole === 'sub-panel' && active) {
          syncAttrSet(
            stampedStageClear,
            ctx.host.collectCanvasBackdropClearTargets('sub-panel'),
            'data-apogee-stage-clear',
            true
          );
          syncSwarmStickyClips();
          reconcilePlane2SoftGlass(ctx.host.collectSoftGlassTargets('sub-panel'));
          syncSwarmHiveGlass(
            typeof ctx.host.collectSwarmHiveStages === 'function'
              ? ctx.host.collectSwarmHiveStages()
              : []
          );
          if (subPanelGpuDelegated) {
            publishSubPanelGlassSurfaces(false);
          }
          syncSubPanelListeners();
          releaseSubPanelEngineIfIdle();
          const effectiveTier = resolveEffectiveMotionTier(cfg.theme.motion, doc.defaultView);
          for (const entry of managedGpuCards.values()) {
            entry.smoothHeight?.setMotionTier(effectiveTier);
            entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
          }
          if (softGlassEngine && !softGlassEngine.isDisposed()) {
            syncEnginePointLight(hostScheme);
            for (const entry of managedPlane2.values()) {
              entry.smoothHeight?.setMotionTier(effectiveTier);
              entry.smoothHeight?.setDisabled(effectiveTier !== 'precision');
            }
          }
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

    // Seamless automatic system terminal font synchronization for live xterm.js instances
    // (side-panel terminal tabs + bottom terminal panels + split terminal panes).
    interface TrackedTerminalEntry {
      readonly deref: () => HostXtermTerminal | undefined;
      containerEl: HTMLElement;
      process: HostTerminalProcess;
      pendingRefit: boolean;
      rafId: number | null;
      resizeAc: AbortController | null;
    }

    const originalTerminalFonts = new WeakMap<HostXtermTerminal, string>();
    const trackedByTerminal = new WeakMap<HostXtermTerminal, TrackedTerminalEntry>();
    const trackedTerminals = new Set<TrackedTerminalEntry>();
    const initialCaps = ctx.getCapabilities?.() ?? null;
    let lastCapsTerminalFont: string | null = initialCaps?.systemTerminalFont ?? null;
    let lastCapsPlatform: string | null = initialCaps?.platform ?? null;
    let terminalSyncQueued = false;
    let terminalSyncForceRemeasure = false;

    const cancelTrackedTerminalAsync = (entry: TrackedTerminalEntry) => {
      if (entry.rafId !== null) {
        const view = doc.defaultView ?? window;
        const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
        if (typeof caf === 'function') {
          caf.call(view, entry.rafId);
        }
        entry.rafId = null;
      }
      if (entry.resizeAc) {
        entry.resizeAc.abort();
        entry.resizeAc = null;
      }
    };

    const resolveActiveTerminalFontStack = (): string => {
      const caps = ctx.getCapabilities?.() ?? null;
      return buildTerminalFontStack(
        latestCfg.typography.terminalFontFamily,
        caps?.systemTerminalFont,
        caps?.platform
      );
    };

    const proposeTerminalDimensions = (
      terminal: HostXtermTerminal,
      parentEl: HTMLElement,
      parentRect: DOMRect
    ): { cols: number; rows: number } | null => {
      const termEl = terminal.element;
      if (!termEl || !termEl.isConnected) return null;

      let cellW = 0;
      let cellH = 0;
      const coreCell = terminal._core?._renderService?.dimensions?.css?.cell;
      if (
        coreCell &&
        Number.isFinite(coreCell.width) &&
        coreCell.width > 0 &&
        Number.isFinite(coreCell.height) &&
        coreCell.height > 0
      ) {
        cellW = coreCell.width;
        cellH = coreCell.height;
      } else if (typeof ctx.host.measureTerminalScreenCellSize === 'function') {
        const fallbackCell = ctx.host.measureTerminalScreenCellSize(terminal);
        if (fallbackCell) {
          cellW = fallbackCell.width;
          cellH = fallbackCell.height;
        }
      }
      if (!Number.isFinite(cellW) || cellW <= 0 || !Number.isFinite(cellH) || cellH <= 0) {
        return null;
      }

      const view = doc.defaultView ?? window;
      let padH = 0;
      let padV = 0;
      try {
        const parentCs = view.getComputedStyle(parentEl);
        const termCs = view.getComputedStyle(termEl);
        padH =
          (Number.parseFloat(parentCs.getPropertyValue('padding-left')) || 0) +
          (Number.parseFloat(parentCs.getPropertyValue('padding-right')) || 0) +
          (Number.parseFloat(termCs.getPropertyValue('padding-left')) || 0) +
          (Number.parseFloat(termCs.getPropertyValue('padding-right')) || 0);
        padV =
          (Number.parseFloat(parentCs.getPropertyValue('padding-top')) || 0) +
          (Number.parseFloat(parentCs.getPropertyValue('padding-bottom')) || 0) +
          (Number.parseFloat(termCs.getPropertyValue('padding-top')) || 0) +
          (Number.parseFloat(termCs.getPropertyValue('padding-bottom')) || 0);
      } catch {
        // Ignore restricted style reads.
      }

      const scrollback = terminal.options.scrollback;
      const rulerWidth = terminal.options.overviewRuler?.width;
      const scrollbarW =
        scrollback === 0
          ? 0
          : typeof rulerWidth === 'number' && Number.isFinite(rulerWidth) && rulerWidth > 0
            ? rulerWidth
            : 14;

      const availW = parentRect.width - padH - scrollbarW;
      const availH = parentRect.height - padV;
      if (!Number.isFinite(availW) || !Number.isFinite(availH)) return null;

      const cols = Math.max(2, Math.floor(availW / cellW));
      const rows = Math.max(1, Math.floor(availH / cellH));
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
      return { cols, rows };
    };

    const runGuardedTerminalRefit = (
      entry: TrackedTerminalEntry,
      terminal: HostXtermTerminal,
      allowPendingObserve: boolean
    ): void => {
      const termEl = terminal.element;
      const parentEl = termEl?.parentElement ?? null;
      if (!termEl || !termEl.isConnected || !parentEl || !parentEl.isConnected) {
        return;
      }

      let parentRect: DOMRect | null = null;
      try {
        parentRect = parentEl.getBoundingClientRect();
      } catch {
        parentRect = null;
      }

      const isVisible =
        parentEl.offsetParent !== null &&
        parentRect !== null &&
        Number.isFinite(parentRect.width) &&
        Number.isFinite(parentRect.height) &&
        parentRect.width >= 32 &&
        parentRect.height >= 24;

      if (!isVisible || !parentRect) {
        entry.pendingRefit = true;
        if (allowPendingObserve && !signal.aborted && !entry.resizeAc) {
          const ac = new AbortController();
          entry.resizeAc = ac;
          signal.addEventListener('abort', () => ac.abort(), { once: true });
          ctx.domHub.observeResize(
            parentEl,
            () => {
              if (signal.aborted || !entry.pendingRefit) return;
              const live = entry.deref();
              if (!live) {
                ac.abort();
                if (entry.resizeAc === ac) entry.resizeAc = null;
                return;
              }
              runGuardedTerminalRefit(entry, live, true);
            },
            ac.signal
          );
        }
        return;
      }

      entry.pendingRefit = false;
      if (entry.resizeAc) {
        entry.resizeAc.abort();
        entry.resizeAc = null;
      }

      const proposed = proposeTerminalDimensions(terminal, parentEl, parentRect);
      if (!proposed) return;
      if (proposed.cols === terminal.cols && proposed.rows === terminal.rows) return;

      try {
        terminal._core?._renderService?.clear?.();
      } catch {
        // Ignore internal render service errors.
      }
      try {
        terminal.resize(proposed.cols, proposed.rows);
      } catch {
        // Ignore disposed terminal resize errors.
      }
      try {
        entry.process.resize(proposed.cols, proposed.rows);
      } catch {
        // Ignore closed PTY process resize errors.
      }
    };

    const forceTerminalFontRemeasure = (terminal: HostXtermTerminal, resolvedStack: string) => {
      const measureFn = terminal._core?._charSizeService?.measure;
      if (typeof measureFn === 'function') {
        try {
          measureFn.call(terminal._core?._charSizeService);
        } catch {
          // Ignore internal char-size service errors.
        }
        try {
          terminal._core?._renderService?.handleCharSizeChanged?.();
        } catch {
          // Ignore internal render service errors.
        }
      } else {
        // Public-API fallback when `_core` is unavailable: nudge OptionsService via trailing space
        // so identical-value suppression (`rawOptions[k] !== next`) does not drop the re-measure.
        try {
          terminal.options.fontFamily = `${resolvedStack} `;
          terminal.options.fontFamily = resolvedStack;
        } catch {
          // Ignore disposed terminal option writes.
        }
      }
    };

    const syncTerminalFonts = (forceRemeasure: boolean) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary') return;
      if (typeof ctx.host.collectTerminalHandles !== 'function') return;

      // Prune GC'd or detached entries so disposed terminals never leak.
      for (const entry of Array.from(trackedTerminals)) {
        const live = entry.deref();
        if (!live || !entry.containerEl.isConnected) {
          cancelTrackedTerminalAsync(entry);
          trackedTerminals.delete(entry);
        }
      }

      const handles: HostTerminalHandle[] = ctx.host.collectTerminalHandles();
      if (handles.length === 0) return;

      const resolvedStack = resolveActiveTerminalFontStack();
      const view = doc.defaultView ?? window;
      const raf = view.requestAnimationFrame ?? requestAnimationFrame;

      for (const handle of handles) {
        const { terminal, process, containerEl } = handle;
        let entry = trackedByTerminal.get(terminal);
        const isNewlyTracked = !entry;

        if (!originalTerminalFonts.has(terminal)) {
          const orig =
            typeof terminal.options.fontFamily === 'string' && terminal.options.fontFamily.length > 0
              ? terminal.options.fontFamily
              : 'monospace';
          originalTerminalFonts.set(terminal, orig);
        }

        if (!entry) {
          const ref = typeof WeakRef === 'function' ? new WeakRef(terminal) : null;
          entry = {
            deref: () => (ref ? ref.deref() : terminal),
            containerEl,
            process,
            pendingRefit: false,
            rafId: null,
            resizeAc: null,
          };
          trackedByTerminal.set(terminal, entry);
          trackedTerminals.add(entry);
        } else {
          entry.containerEl = containerEl;
          entry.process = process;
        }

        const fontChanged = terminal.options.fontFamily !== resolvedStack;
        if (fontChanged) {
          try {
            terminal.options.fontFamily = resolvedStack;
          } catch {
            continue;
          }
          try {
            terminal.refresh(0, Math.max(0, terminal.rows - 1));
          } catch {
            // Ignore refresh failures on disposed terminals.
          }
        } else if (forceRemeasure) {
          forceTerminalFontRemeasure(terminal, resolvedStack);
          try {
            terminal.refresh(0, Math.max(0, terminal.rows - 1));
          } catch {
            // Ignore refresh failures on disposed terminals.
          }
        } else if (!entry.pendingRefit) {
          continue;
        }

        if (isNewlyTracked && typeof raf === 'function') {
          if (entry.rafId === null) {
            const targetEntry = entry;
            targetEntry.rafId = raf.call(view, () => {
              targetEntry.rafId = null;
              if (signal.aborted) return;
              const live = targetEntry.deref();
              if (!live || !targetEntry.containerEl.isConnected) return;
              runGuardedTerminalRefit(targetEntry, live, true);
            });
          }
        } else if (entry.rafId === null) {
          runGuardedTerminalRefit(entry, terminal, true);
        }
      }
    };

    const scheduleTerminalFontSync = (forceRemeasure = false) => {
      if (signal.aborted || ctx.surfaceRole !== 'primary') return;
      if (forceRemeasure) terminalSyncForceRemeasure = true;
      if (terminalSyncQueued) return;
      terminalSyncQueued = true;
      queueMicrotask(() => {
        const force = terminalSyncForceRemeasure;
        terminalSyncQueued = false;
        terminalSyncForceRemeasure = false;
        syncTerminalFonts(force);
      });
    };

    const hasPendingTerminalRefit = (): boolean => {
      for (const entry of trackedTerminals) {
        if (entry.pendingRefit) return true;
      }
      return false;
    };

    const restoreAllTrackedTerminalFonts = () => {
      terminalSyncQueued = false;
      terminalSyncForceRemeasure = false;
      for (const entry of Array.from(trackedTerminals)) {
        cancelTrackedTerminalAsync(entry);
        const terminal = entry.deref();
        if (terminal && entry.containerEl.isConnected) {
          const orig = originalTerminalFonts.get(terminal);
          if (typeof orig === 'string') {
            try {
              if (terminal.options.fontFamily !== orig) {
                terminal.options.fontFamily = orig;
              }
            } catch {
              // Ignore disposed terminal option writes.
            }
            try {
              terminal.refresh(0, Math.max(0, terminal.rows - 1));
            } catch {
              // Ignore refresh errors on teardown.
            }
            runGuardedTerminalRefit(entry, terminal, false);
          }
        }
      }
      trackedTerminals.clear();
    };

    if (ctx.surfaceRole === 'primary') {
      if (typeof ctx.onStateChange === 'function') {
        ctx.onStateChange(() => {
          if (signal.aborted) return;
          const caps = ctx.getCapabilities?.() ?? null;
          const nextSysFont = caps?.systemTerminalFont ?? null;
          const nextPlat = caps?.platform ?? null;
          if (nextSysFont !== lastCapsTerminalFont || nextPlat !== lastCapsPlatform) {
            lastCapsTerminalFont = nextSysFont;
            lastCapsPlatform = nextPlat;
            scheduleTerminalFontSync(false);
          }
        }, signal);
      }

      if (typeof ctx.onFontSyncStatus === 'function') {
        ctx.onFontSyncStatus((syncState) => {
          if (signal.aborted || syncState.phase !== 'completed') return;
          if (!latestCfg.typography.useLocalFonts) return;
          void Promise.resolve(ctx.fontLoader.loadAll()).then((loaded) => {
            if (!signal.aborted && Array.isArray(loaded) && loaded.length > 0) {
              scheduleTerminalFontSync(true);
            }
          });
        }, signal);
      }

      const fontSet = doc.fonts;
      if (fontSet) {
        if (typeof fontSet.addEventListener === 'function') {
          try {
            fontSet.addEventListener(
              'loadingdone',
              () => {
                if (!signal.aborted) {
                  scheduleTerminalFontSync(true);
                }
              },
              { signal }
            );
          } catch {
            // Ignore environments where FontFaceSet lacks EventTarget listener options.
          }
        }
        if (fontSet.ready && typeof fontSet.ready.then === 'function') {
          void fontSet.ready.then(() => {
            if (!signal.aborted) {
              scheduleTerminalFontSync(true);
            }
          });
        }
      }
    }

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
          if (signal.aborted) return;
          if (
            typeof ctx.host.hasTerminalMutation === 'function' &&
            ctx.host.hasTerminalMutation(records)
          ) {
            scheduleTerminalFontSync(false);
          }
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
          const nextFp = fingerprintHostTokens(readHostTokensSafe());
          if (
            nextScheme !== lastObservedHostScheme ||
            (latestCfg.theme.colorScheme?.mode === 'follow-host' &&
              nextFp !== lastHostTokenFingerprint)
          ) {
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

      // Authenticated Primary receiver for Swarm sub-panel Tier-1 GPU Glass geometry bridge.
      // Strictly validates ev.source against tracked local sub-panel iframe contentWindows.
      window.addEventListener(
        'message',
        (ev: MessageEvent) => {
          if (signal.aborted || !stageEnabled()) return;
          if (!ev.source) return;
          const data = ev.data as {
            type?: unknown;
            clipTopPx?: unknown;
            surfaces?: unknown;
          } | null;
          if (!data || typeof data !== 'object') return;
          if (
            data.type !== SUBPANEL_GLASS_READY_TYPE &&
            data.type !== SUBPANEL_GLASS_SURFACES_TYPE
          ) {
            return;
          }
          let matched = cachedSubPanelIframes.find(
            (t) => t.iframe.contentWindow !== null && t.iframe.contentWindow === ev.source
          );
          if (!matched) {
            refreshSubPanelIframes();
            matched = cachedSubPanelIframes.find(
              (t) => t.iframe.contentWindow !== null && t.iframe.contentWindow === ev.source
            );
          }
          if (!matched || !matched.iframe.isConnected) return;

          if (data.type === SUBPANEL_GLASS_READY_TYPE) {
            const eng = ensureSoftGlassEngine();
            postGpuModeToSubPanel(matched, Boolean(eng?.isGpuGlassActive()));
            return;
          }

          if (!Array.isArray(data.surfaces)) return;
          const clipTopPx =
            typeof data.clipTopPx === 'number' && Number.isFinite(data.clipTopPx)
              ? Math.max(0, data.clipTopPx)
              : 0;
          const cleanSurfaces: SubPanelPublishedSurface[] = [];
          const maxCount = Math.min(64, data.surfaces.length);
          for (let i = 0; i < maxCount; i += 1) {
            const raw = data.surfaces[i] as Partial<SubPanelPublishedSurface> | null;
            if (
              !raw ||
              typeof raw !== 'object' ||
              typeof raw.id !== 'string' ||
              raw.id.length === 0 ||
              !Number.isFinite(raw.left) ||
              !Number.isFinite(raw.top) ||
              !Number.isFinite(raw.width) ||
              !Number.isFinite(raw.height) ||
              (raw.width as number) < 2 ||
              (raw.height as number) < 2
            ) {
              continue;
            }
            let shape: SoftGlassShape | undefined;
            if (raw.shape && typeof raw.shape === 'object') {
              if (raw.shape.kind === 'hexagon') {
                shape = {
                  kind: 'hexagon',
                  orientation: raw.shape.orientation === 'pointy-top' ? 'pointy-top' : 'flat-top',
                };
              } else if (raw.shape.kind === 'rect') {
                shape = { kind: 'rect' };
              }
            }
            let clipRect: GpuGlassClipRect | null = null;
            if (
              raw.clipRect &&
              typeof raw.clipRect === 'object' &&
              Number.isFinite(raw.clipRect.left) &&
              Number.isFinite(raw.clipRect.top) &&
              Number.isFinite(raw.clipRect.right) &&
              Number.isFinite(raw.clipRect.bottom)
            ) {
              clipRect = {
                left: raw.clipRect.left,
                top: raw.clipRect.top,
                right: raw.clipRect.right,
                bottom: raw.clipRect.bottom,
              };
            }
            let edgeAccent: GpuGlassEdgeAccent | null = null;
            if (raw.edgeAccent && typeof raw.edgeAccent === 'object') {
              const ea = raw.edgeAccent as Partial<GpuGlassEdgeAccent>;
              const color = typeof ea.color === 'string' ? ea.color.trim().slice(0, 64) : '';
              const progress =
                typeof ea.progress === 'number' && Number.isFinite(ea.progress)
                  ? Math.max(0, Math.min(1, ea.progress))
                  : 0;
              const intensity =
                typeof ea.intensity === 'number' && Number.isFinite(ea.intensity)
                  ? Math.max(0, Math.min(1.5, ea.intensity))
                  : 1;
              const washOpacity =
                typeof ea.washOpacity === 'number' && Number.isFinite(ea.washOpacity)
                  ? Math.max(0, Math.min(0.25, ea.washOpacity))
                  : 0;
              const outerHaloOpacity =
                typeof ea.outerHaloOpacity === 'number' && Number.isFinite(ea.outerHaloOpacity)
                  ? Math.max(0, Math.min(1, ea.outerHaloOpacity))
                  : 0;
              const startAngleDeg =
                typeof ea.startAngleDeg === 'number' && Number.isFinite(ea.startAngleDeg)
                  ? ea.startAngleDeg
                  : -120;
              if (color.length > 0 && ((progress > 0.001 && intensity > 0.001) || washOpacity > 0.001)) {
                edgeAccent = {
                  color,
                  progress,
                  startAngleDeg,
                  intensity,
                  washOpacity,
                  outerHaloOpacity,
                };
              }
            }
            cleanSurfaces.push({
              id: raw.id,
              left: raw.left as number,
              top: raw.top as number,
              width: raw.width as number,
              height: raw.height as number,
              cornerRadius:
                typeof raw.cornerRadius === 'number' && Number.isFinite(raw.cornerRadius)
                  ? Math.max(0, Math.min(64, raw.cornerRadius))
                  : 10,
              squircleExponent:
                typeof raw.squircleExponent === 'number' && Number.isFinite(raw.squircleExponent)
                  ? Math.max(2, Math.min(8, raw.squircleExponent))
                  : AGY_NATIVE_CIRCULAR_SQUIRCLE,
              shape,
              clipRect,
              zOrder:
                typeof raw.zOrder === 'number' && Number.isFinite(raw.zOrder) ? raw.zOrder : 5,
              edgeAccent,
            });
          }

          const payload = { clipTopPx, surfaces: cleanSurfaces };
          cachedSubPanelPayloads.set(matched.iframe, payload);
          projectSubPanelSurfacesToGpu(matched, payload, true);
        },
        { signal }
      );
    } else if (ctx.surfaceRole === 'sub-panel' && doc.body) {
      // Authenticated Sub-Panel receiver for Primary's Tier-1 GPU Glass delegation toggle.
      window.addEventListener(
        'message',
        (ev: MessageEvent) => {
          if (signal.aborted) return;
          if (!ev.source || window.parent === window || ev.source !== window.parent) return;
          const data = ev.data as { type?: unknown; enabled?: unknown } | null;
          if (!data || typeof data !== 'object' || data.type !== SUBPANEL_GPU_MODE_TYPE) {
            return;
          }
          const next = Boolean(data.enabled);
          if (next === subPanelGpuDelegated) {
            if (next && stageEnabled()) {
              publishSubPanelGlassSurfaces(true);
            }
            return;
          }
          subPanelGpuDelegated = next;
          lastPublishedSubPanelSig = '';
          if (!next) {
            postSubPanelClearSurfaces();
          }
          if (stageEnabled()) {
            scheduleSubPanelSync();
          }
        },
        { signal }
      );
      window.addEventListener(
        'pagehide',
        () => {
          postSubPanelClearSurfaces();
        },
        { passive: true, signal }
      );
      if (window.parent && window.parent !== window) {
        try {
          window.parent.postMessage({ type: SUBPANEL_GLASS_READY_TYPE }, '*');
        } catch {
          // Ignore cross-origin / detached parent errors.
        }
      }
      ctx.domHub.observeMutations(
        doc.body,
        {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'hidden', 'style', 'data-state', 'data-size'],
        },
        (records) => {
          const relevant = records.filter((r) => {
            if (r.target instanceof Element && r.target.closest('[data-apogee-owned="1"]') !== null) {
              return false;
            }
            if (isOwnedOnlyChildListMutation(r) || isSwarmClipOnlyMutation(r)) {
              return false;
            }
            if (
              r.type === 'attributes' &&
              r.attributeName === 'style' &&
              r.target instanceof HTMLElement &&
              (managedPlane2.has(r.target) || managedGpuCards.has(r.target)) &&
              r.target.style.display !== 'none'
            ) {
              return false;
            }
            return true;
          });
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
        restoreAllTrackedTerminalFonts();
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
