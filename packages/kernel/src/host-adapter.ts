import type { SurfaceRole } from '@apogee/protocol';
import type { BoxRect } from './dom-hub';
import { isMacPlatform } from './font-loader';

/**
 * HostAdapter — Single Source of Truth for Antigravity DOM selectors.
 * Architectural invariant: NO other file in Apogee may query raw Antigravity
 * `data-testid` or host-specific class names.
 */

export type HostSlotId =
  | 'shell'
  | 'titleBar'
  | 'activityBar'
  | 'sidebar'
  | 'auxiliaryBar'
  | 'panel'
  | 'statusBar'
  | 'tabBar'
  | 'conversationViewport'
  | 'composer'
  | 'composerFooter'
  | 'modelMenuAnchor'
  | 'modalLayer'
  | 'swarmRoot'
  | 'swarmBoard'
  | 'swarmSidebar';

export type HostRoleQuery = 'cardSurface' | 'codeBlock' | 'messageBubble';

export interface HostGeometryTokens {
  readonly radiusPanel: string;
  readonly radiusCard: string;
  readonly radiusControl: string;
  readonly radiusComposer: string;
  readonly fontSizeBase: string;
  readonly lineHeightBase: string;
  readonly controlHeight: string;
  readonly fontSans: string;
  readonly fontMono: string;
}

export interface CornerRadii {
  readonly tl: number;
  readonly tr: number;
  readonly br: number;
  readonly bl: number;
}

export interface ZoneABounds {
  readonly rects: BoxRect[];
  readonly rectRadii?: readonly CornerRadii[];
  readonly insetRadiusPx: number;
  readonly composerFloatsOverWell: boolean;
  readonly wellElements: HTMLElement[];
}

export interface HostDiagnostics {
  readonly surfaceRole: SurfaceRole;
  readonly colorScheme: 'dark' | 'light';
  readonly urlScheme: string;
  readonly foundSlots: readonly HostSlotId[];
  readonly missingSlots: readonly HostSlotId[];
  readonly sameOriginFrames: number;
  readonly crossOriginFrames: number;
  readonly detectedTokenPrefixes: readonly string[];
}

const tid = (id: string): string => `[data-testid="${id}"]`;
const OWNED =
  '[data-apogee-owned="1"],#apogee-stage-root,#apogee-bg-stage,#apogee-plane-well,#apogee-plane-shell,#apogee-console-root,#apogee-console-host';

const SLOT_SELECTORS: Record<HostSlotId, string> = {
  shell: `.agy-shell,.agy-inset-shell,.monaco-workbench,${tid('workbench-shell')},#root>div`,
  titleBar: `${tid('title-menu-bar')},.part.titlebar,header[role="banner"]`,
  activityBar: `${tid('activity-bar')},.part.activitybar`,
  sidebar: `${tid('sidebar-split')},aside[data-testid*="sidebar"],.part.sidebar,nav[aria-label*="sidebar" i]`,
  auxiliaryBar: `${tid('sidecar-iframe-slot')},${tid('auxiliary-bar')},.part.auxiliarybar`,
  panel: `${tid('bottom-panel')},.part.panel`,
  statusBar: `${tid('status-bar')},.part.statusbar,footer[role="contentinfo"]`,
  tabBar: `${tid('editor-tabs')},.tabs-and-actions-container,[role="tablist"]`,
  conversationViewport: `${tid('conversation-view')},${tid('autoscroll-viewport')},${tid('chat-viewport')},.part.editor`,
  composer: `.surface-composer-card,${tid('agent-input-box')},${tid('chat-composer')}`,
  composerFooter: `.agy-composer-footer,${tid('agent-input-box')} footer,${tid('composer-toolbar')}`,
  modelMenuAnchor: `${tid('model-selector-panel')},${tid('model-picker-trigger')}`,
  modalLayer: `${tid('modal-root')},.monaco-dialog-modal-block,[role="dialog"]`,
  swarmRoot: `${tid('swarm-root')},${tid('swarm-overview')},[data-swarm-view],#swarm-root`,
  swarmBoard: `${tid('swarm-board')},${tid('swarm-timeline')},${tid('swarm-messages')}`,
  swarmSidebar: `${tid('swarm-roster')},${tid('swarm-sidebar')}`,
};

const ROLE_SELECTORS: Record<HostRoleQuery, string> = {
  cardSurface: `${tid('message-card')},${tid('artifact-card')},${tid('tool-call-card')},${tid('swarm-card')},.surface-card`,
  codeBlock: `${tid('code-block')},.rendered-markdown pre,.monaco-editor`,
  messageBubble: `${tid('user-message-bubble')},.agy-user-bubble,${tid('chat-message')},${tid('user-message')},${tid('assistant-message')}`,
};

const SHEET_SEL = '.agy-sheet';
const AUX_SPLIT_SEL = tid('aux-pane-split');
const TITLEBAR_MORE_SEL = tid('titlebar-more-actions');
const TITLEBAR_TOOLBAR_SEL = tid('pane-titlebar-toolbar');
const TOP_RIGHT_ACTION_BTN_SEL = `${tid('toggle-maximize-pane')},${tid('toggle-aux-sidebar')}`;
const WINDOW_CONTROLS_CHROME_SEL = `${tid('window-controls-reserve')},${tid('custom-window-controls')}`;
const SIDEBAR_CHROME_PATCH_SEL = `.bg-sidebar,${tid('project-header')}`;
const SIDEBAR_BACKDROP_BLOCKER_SEL = tid('conversation-list-sidebar');
const ROW_MASK_OVERLAY_SEL = [
  `${tid('conversation-row-sidebar')} .agy-row-actions`,
  `${tid('conversation-row-sidebar')} .agy-row-shortcut-badge`,
  `${tid('conversation-row-sidebar')} ${tid('sidebar-row-shortcut-badge')}`,
  `${tid('conversation-row-history')} .agy-row-actions`,
].join(',');
const ELEVATED_POPOVER_SEL = '[role="menu"],[role="listbox"]';
const PORTAL_ROOT_SEL = `[data-base-ui-portal],[data-radix-portal],[data-floating-ui-portal],${tid('modal-root')}`;
const PRIMARY_SURFACE_CARD_SEL = [
  '.surface-composer-card',
  tid('new-conversation-button'),
  `${tid('conversation-row-sidebar')}[data-selected="true"]`,
  `${tid('conversation-row-sidebar')}[data-active="true"]`,
  `${tid('conversation-row-sidebar')}[aria-current="page"]`,
  tid('user-message-bubble'),
  '.agy-user-bubble',
  `${tid('user-message')}:not(:has(${tid('user-message-bubble')},.agy-user-bubble))`,
  tid('message-card'),
  tid('artifact-card'),
  tid('tool-call-card'),
  '.surface-card',
  `${tid('modal-root')} > div`,
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(',');
const SUBPANEL_SURFACE_CARD_SEL = [
  '.o2-goal',
  '.o2-run',
  '.o2-prog',
  '.o2-th',
  '.o2-lead',
  '.o2-card',
  '.o2-reel',
  '.o2-stall',
  '.hv-card',
  '.gif-modal-card',
  '.msg-card',
  '.board-card',
  tid('swarm-card'),
  '.surface-card',
  '[role="dialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(',');
const STREAMING_TEXT_SEL = `${tid('planner-response-text')},.rendered-markdown,.prose,pre,code`;

const STREAM_SEL = `${tid('input-cancel-button')},${tid('status-loading-spinner')},${tid('stop-generation-button')}`;
const PROTECTED_SEL =
  'pre,code,textarea,input,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.rendered-markdown,.prose';
const CHROME_SLOTS: readonly HostSlotId[] = [
  'titleBar',
  'activityBar',
  'sidebar',
  'auxiliaryBar',
  'statusBar',
  'tabBar',
  'composerFooter',
];
const BACKDROP_SLOTS: readonly HostSlotId[] = [
  'shell',
  'titleBar',
  'sidebar',
  'conversationViewport',
  'auxiliaryBar',
  'panel',
  'statusBar',
];
const SWARM_SLOTS: readonly HostSlotId[] = ['swarmRoot', 'swarmSidebar', 'swarmBoard'];
const LAYOUT_CONTAINER_TAGS = new Set([
  'DIV',
  'MAIN',
  'SECTION',
  'ASIDE',
  'HEADER',
  'FOOTER',
  'NAV',
  'ARTICLE',
]);
const PROTECTED_CONTROL_TAGS = new Set([
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'PRE',
  'CODE',
  'IMG',
  'SVG',
  'CANVAS',
  'VIDEO',
  'IFRAME',
]);
const STAGE_CLEAR_PROTECTED_ANCESTOR_SEL =
  'button,input,textarea,select,pre,code,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[role="tooltip"],[role="button"],[contenteditable]:not([contenteditable="false"])';
const CARD_OR_BUBBLE_SEL = `${ROLE_SELECTORS.cardSurface},${ROLE_SELECTORS.messageBubble},${PRIMARY_SURFACE_CARD_SEL},${SUBPANEL_SURFACE_CARD_SEL}`;

const DEFAULT_FONT_SANS_WIN =
  "'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif";
const DEFAULT_FONT_SANS_MAC =
  "'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif";
const DEFAULT_FONT_MONO =
  "'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace";

const FALLBACK_GEOMETRY_BASE = {
  radiusPanel: '12px',
  radiusCard: '10px',
  radiusControl: '6px',
  radiusComposer: '12px',
  fontSizeBase: '13px',
  lineHeightBase: '1.45',
  controlHeight: '28px',
} as const;

const CSS_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const UA_DEFAULT_FONT_RE = /^(?:["']?times(?:\s+new\s+roman)?["']?|serif|default)$/i;
const PX_RE = /^(-?\d+(?:\.\d+)?)px$/i;
const UNITLESS_NUM_RE = /^(\d+(?:\.\d+)?)$/;

function formatPx(value: number): string {
  return `${Number(value.toFixed(2))}px`;
}

function parsePxValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '0') return 0;
  const m = PX_RE.exec(trimmed);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function parseFirstCornerPx(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const first = raw.trim().split(/[\s/]+/)[0];
  const parsed = parsePxValue(first);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function parseFourCornerRadii(style: CSSStyleDeclaration | null): {
  radii: CornerRadii;
  hasAnyPositive: boolean;
  sawExplicitZero: boolean;
} {
  if (!style) {
    return { radii: { tl: 0, tr: 0, br: 0, bl: 0 }, hasAnyPositive: false, sawExplicitZero: false };
  }

  let tl = parseFirstCornerPx(style.borderTopLeftRadius);
  let tr = parseFirstCornerPx(style.borderTopRightRadius);
  let br = parseFirstCornerPx(style.borderBottomRightRadius);
  let bl = parseFirstCornerPx(style.borderBottomLeftRadius);

  if (tl === null && tr === null && br === null && bl === null && style.borderRadius) {
    const horiz = style.borderRadius.split('/')[0] ?? '';
    const tokens = horiz
      .trim()
      .split(/\s+/)
      .map((t) => parsePxValue(t))
      .filter((n): n is number => n !== null && n >= 0);
    if (tokens.length === 1) {
      tl = tr = br = bl = tokens[0];
    } else if (tokens.length === 2) {
      tl = br = tokens[0];
      tr = bl = tokens[1];
    } else if (tokens.length === 3) {
      tl = tokens[0];
      tr = bl = tokens[1];
      br = tokens[2];
    } else if (tokens.length >= 4) {
      [tl, tr, br, bl] = tokens;
    }
  }

  const parsedVals = [tl, tr, br, bl].filter((v): v is number => v !== null);
  const sawExplicitZero = parsedVals.some((v) => v === 0);
  const clamp = (v: number | null): number =>
    v === null ? 0 : Number(Math.max(0, Math.min(32, v)).toFixed(2));
  const radii: CornerRadii = {
    tl: clamp(tl),
    tr: clamp(tr),
    br: clamp(br),
    bl: clamp(bl),
  };
  const hasAnyPositive = radii.tl > 0 || radii.tr > 0 || radii.br > 0 || radii.bl > 0;
  return { radii, hasAnyPositive, sawExplicitZero };
}

function rectsMatchWithin(a: BoxRect, b: BoxRect, eps = 2): boolean {
  return (
    Math.abs(a.left - b.left) <= eps &&
    Math.abs(a.top - b.top) <= eps &&
    Math.abs(a.width - b.width) <= eps &&
    Math.abs(a.height - b.height) <= eps
  );
}

function clampCornerRadiiToRect(radii: CornerRadii, rect: BoxRect): CornerRadii {
  const maxR = Math.max(0, Math.min(32, rect.width / 2, rect.height / 2));
  const c = (v: number) => Number(Math.max(0, Math.min(maxR, v)).toFixed(2));
  return {
    tl: c(radii.tl),
    tr: c(radii.tr),
    br: c(radii.br),
    bl: c(radii.bl),
  };
}

function parseRadiusValues(style: CSSStyleDeclaration | null): number[] {
  if (!style) return [];
  const out: number[] = [];
  const corners = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ];
  for (const raw of corners) {
    if (!raw) continue;
    const first = raw.trim().split(/[\s/]+/)[0];
    const parsed = parsePxValue(first);
    if (parsed !== null && parsed >= 0) out.push(parsed);
  }
  if (style.borderRadius) {
    const horiz = style.borderRadius.split('/')[0] ?? '';
    for (const token of horiz.trim().split(/\s+/)) {
      const parsed = parsePxValue(token);
      if (parsed !== null && parsed >= 0) out.push(parsed);
    }
  }
  return out;
}

function samplePositiveRadius(
  style: CSSStyleDeclaration | null,
  minPx: number,
  maxPx: number,
  controlHeightPx?: number
): number | null {
  const vals = parseRadiusValues(style);
  let best = -1;
  for (const v of vals) {
    if (v < minPx || v > maxPx) continue;
    if (controlHeightPx && controlHeightPx > 0 && v >= controlHeightPx / 2 - 1) continue;
    if (v > best) best = v;
  }
  return best >= minPx ? best : null;
}

function sampleLineHeight(style: CSSStyleDeclaration | null, fallbackFontSizePx: number): string | null {
  if (!style?.lineHeight) return null;
  const raw = style.lineHeight.trim().toLowerCase();
  if (!raw || raw === 'normal' || CSS_KEYWORDS.has(raw)) return null;

  const unitless = UNITLESS_NUM_RE.exec(raw);
  if (unitless) {
    const ratio = Number(unitless[1]);
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
    return null;
  }

  const lhPx = parsePxValue(raw);
  if (lhPx !== null && lhPx > 0) {
    const selfFs = parsePxValue(style.fontSize);
    const baseFs = selfFs !== null && selfFs >= 10 && selfFs <= 22 ? selfFs : fallbackFontSizePx;
    const ratio = lhPx / baseFs;
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
  }
  return null;
}

function isUaDefaultFont(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.trim();
  return !trimmed || UA_DEFAULT_FONT_RE.test(trimmed);
}

function sampleFontFamily(style: CSSStyleDeclaration | null): string | null {
  if (!style?.fontFamily) return null;
  const raw = style.fontFamily.trim();
  if (!raw || CSS_KEYWORDS.has(raw.toLowerCase()) || UA_DEFAULT_FONT_RE.test(raw)) return null;
  return raw;
}

function safeRect(el: HTMLElement): BoxRect | null {
  try {
    const r = el.getBoundingClientRect();
    if (
      !Number.isFinite(r.top) ||
      !Number.isFinite(r.left) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height) ||
      r.width <= 0 ||
      r.height <= 0
    ) {
      return null;
    }
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

function isElementVisible(el: HTMLElement, style: CSSStyleDeclaration | null): boolean {
  if (!el.isConnected) return false;
  if (!style) return true;
  if (style.display === 'none') return false;
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  if (style.opacity === '0') return false;
  return true;
}

function rectContains(outer: BoxRect, inner: BoxRect, eps = 0.5): boolean {
  return (
    inner.left >= outer.left - eps &&
    inner.top >= outer.top - eps &&
    inner.left + inner.width <= outer.left + outer.width + eps &&
    inner.top + inner.height <= outer.top + outer.height + eps
  );
}

function rectsOverlap(a: BoxRect, b: BoxRect, eps = 1): boolean {
  const overlapX = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const overlapY = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
  return overlapX > eps && overlapY > eps;
}

function parseAlphaComponent(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function parseCssColorAlpha(raw: string | null | undefined): number {
  if (!raw) return 0;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none' || CSS_KEYWORDS.has(s)) return 0;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 6) return 1;
    if (hex.length === 4) {
      const v = parseInt(hex[3] + hex[3], 16);
      return Number.isFinite(v) ? v / 255 : 0;
    }
    if (hex.length === 8) {
      const v = parseInt(hex.slice(6, 8), 16);
      return Number.isFinite(v) ? v / 255 : 0;
    }
    return 0;
  }

  const parenOpen = s.indexOf('(');
  const parenClose = s.lastIndexOf(')');
  if (parenOpen > 0 && parenClose > parenOpen) {
    const fn = s.slice(0, parenOpen).trim();
    const inner = s.slice(parenOpen + 1, parenClose).trim();
    if (!inner) return 0;
    const slashIdx = inner.lastIndexOf('/');
    if (slashIdx >= 0) {
      return parseAlphaComponent(inner.slice(slashIdx + 1));
    }
    if (fn === 'rgba' || fn === 'hsla') {
      const parts = inner.split(',');
      if (parts.length >= 4) {
        return parseAlphaComponent(parts[3]);
      }
    }
    if (
      fn === 'rgb' ||
      fn === 'rgba' ||
      fn === 'hsl' ||
      fn === 'hsla' ||
      fn === 'oklch' ||
      fn === 'oklab' ||
      fn === 'lab' ||
      fn === 'lch' ||
      fn === 'color'
    ) {
      return 1;
    }
    return 0;
  }

  // Named opaque CSS colors (e.g. "black", "white")
  return /^[a-z]+$/.test(s) ? 1 : 0;
}

function isOpaqueOrNearOpaque(style: CSSStyleDeclaration | null): boolean {
  if (!style) return false;
  return parseCssColorAlpha(style.backgroundColor) >= 0.7;
}

export class HostAdapter {
  private readonly doc: Document;
  private readonly cache = new Map<HostSlotId, WeakRef<HTMLElement>>();

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const hit = this.cache.get(slot)?.deref();
    if (hit?.isConnected && !hit.closest(OWNED)) return hit;

    for (const sel of SLOT_SELECTORS[slot].split(',')) {
      for (const el of this.doc.querySelectorAll<HTMLElement>(sel)) {
        if (!el.closest(OWNED)) {
          this.cache.set(slot, new WeakRef(el));
          return el;
        }
      }
    }
    this.cache.delete(slot);
    return null;
  }

  invalidateCache(): void {
    this.cache.clear();
  }

  queryAllRole(role: HostRoleQuery, root: ParentNode = this.doc): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(ROLE_SELECTORS[role])) {
      if (!el.closest(OWNED)) out.push(el);
    }
    return out;
  }

  getChromeContainers(includeSwarm: boolean, surfaceRole: SurfaceRole = 'primary'): HTMLElement[] {
    const found = new Set<HTMLElement>();
    for (const id of includeSwarm ? [...CHROME_SLOTS, ...SWARM_SLOTS] : CHROME_SLOTS) {
      const el = this.getSlot(id);
      if (el) found.add(el);
    }
    if (found.size === 0 && surfaceRole === 'sub-panel' && this.doc.body) {
      found.add(this.doc.body);
    }
    return Array.from(found);
  }

  discoverSameOriginFrames(): Document[] {
    const docs: Document[] = [];
    for (const f of this.doc.querySelectorAll('iframe')) {
      if (f.closest(OWNED)) continue;
      try {
        const d = f.contentDocument;
        if (d?.documentElement && d !== this.doc) docs.push(d);
      } catch {
        // Cross-origin OOPIF handled via CDP multi-target attach.
      }
    }
    return docs;
  }

  isStreamingActive(): boolean {
    for (const el of this.doc.querySelectorAll(STREAM_SEL)) {
      if (!el.closest(OWNED)) return true;
    }
    return false;
  }

  isProtectedContentNode(node: Node): boolean {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    return !el || el.closest(OWNED) !== null || el.closest(PROTECTED_SEL) !== null;
  }

  detectHostColorScheme(): 'dark' | 'light' {
    const h = this.doc.documentElement;
    const b = this.doc.body;
    if (h.classList.contains('dark') || h.dataset.theme === 'dark' || b?.classList.contains('vscode-dark')) {
      return 'dark';
    }
    if (h.classList.contains('light') || h.dataset.theme === 'light' || b?.classList.contains('vscode-light')) {
      return 'light';
    }
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  private safeComputedStyle(el: Element | null): CSSStyleDeclaration | null {
    if (!el || !el.isConnected) return null;
    try {
      const view = this.doc.defaultView;
      if (view && typeof view.getComputedStyle === 'function') {
        return view.getComputedStyle(el);
      }
      if (typeof getComputedStyle === 'function') {
        return getComputedStyle(el);
      }
      return null;
    } catch {
      return null;
    }
  }

  private findFirstCodeElement(): HTMLElement | null {
    try {
      const roleHit = this.queryAllRole('codeBlock')[0];
      if (roleHit) return roleHit;
      for (const el of this.doc.querySelectorAll<HTMLElement>('pre, code')) {
        if (!el.closest(OWNED)) return el;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Samples native Antigravity geometry & typography tokens from matched host slots
   * with calibrated fallbacks. Never throws on detached or restricted documents.
   */
  sampleHostGeometry(): HostGeometryTokens {
    const fallbackSans = isMacPlatform() ? DEFAULT_FONT_SANS_MAC : DEFAULT_FONT_SANS_WIN;
    const fallback: HostGeometryTokens = {
      ...FALLBACK_GEOMETRY_BASE,
      fontSans: fallbackSans,
      fontMono: DEFAULT_FONT_MONO,
    };

    try {
      const sidebar = this.getSlot('sidebar');
      const composer = this.getSlot('composer');
      const composerFooter = this.getSlot('composerFooter');
      const titleBar = this.getSlot('titleBar');
      const viewport = this.getSlot('conversationViewport');
      const modalLayer = this.getSlot('modalLayer');
      const body = this.doc.body;
      const rootEl = this.doc.documentElement;

      const sidebarStyle = this.safeComputedStyle(sidebar);
      const composerStyle = this.safeComputedStyle(composer);
      const viewportStyle = this.safeComputedStyle(viewport);
      const modalStyle = this.safeComputedStyle(modalLayer);
      const bodyStyle = this.safeComputedStyle(body);
      const rootStyle = this.safeComputedStyle(rootEl);

      // 1. Panel radius: sidebar -> modalLayer -> conversationViewport -> composer
      let radiusPanelPx: number | null = null;
      for (const st of [sidebarStyle, modalStyle, viewportStyle, composerStyle]) {
        const r = samplePositiveRadius(st, 1, 32);
        if (r !== null) {
          radiusPanelPx = r;
          break;
        }
      }

      // 2. Composer radius
      const radiusComposerPx = samplePositiveRadius(composerStyle, 1, 32);

      // 3. Card radius from non-owned cardSurface elements
      let radiusCardPx: number | null = null;
      const cards = this.queryAllRole('cardSurface');
      for (let i = 0; i < Math.min(cards.length, 6); i += 1) {
        const r = samplePositiveRadius(this.safeComputedStyle(cards[i]), 1, 28);
        if (r !== null) {
          radiusCardPx = r;
          break;
        }
      }

      // 4. Control radius & height from native buttons/inputs inside matched chrome slots
      let radiusControlPx: number | null = null;
      let controlHeightPx: number | null = null;
      const controlRoots = [composer, composerFooter, sidebar, titleBar];
      for (const container of controlRoots) {
        if (!container || (radiusControlPx !== null && controlHeightPx !== null)) continue;
        const controls = container.querySelectorAll<HTMLElement>(
          'button, input:not([type="hidden"]), [role="button"]'
        );
        const limit = Math.min(controls.length, 12);
        for (let i = 0; i < limit; i += 1) {
          const ctrl = controls[i];
          if (!ctrl || ctrl.closest(OWNED)) continue;
          const st = this.safeComputedStyle(ctrl);
          if (!isElementVisible(ctrl, st)) continue;

          const hStyle = parsePxValue(st?.height) ?? parsePxValue(st?.minHeight);
          const hRect = safeRect(ctrl)?.height ?? null;
          const measuredH =
            hStyle !== null && hStyle >= 20 && hStyle <= 48
              ? hStyle
              : hRect !== null && hRect >= 20 && hRect <= 48
                ? hRect
                : null;

          if (controlHeightPx === null && measuredH !== null) {
            controlHeightPx = measuredH;
          }
          if (radiusControlPx === null) {
            const r = samplePositiveRadius(st, 1, 16, measuredH ?? undefined);
            if (r !== null) radiusControlPx = r;
          }
          if (radiusControlPx !== null && controlHeightPx !== null) break;
        }
      }

      // 5. Base font size, line height, and font stacks
      const typoEntries: readonly (readonly [HTMLElement | null, CSSStyleDeclaration | null])[] = [
        [sidebar, sidebarStyle],
        [viewport, viewportStyle],
        [composer, composerStyle],
        [body, bodyStyle],
        [rootEl, rootStyle],
      ];
      let fontSizePx: number | null = null;
      for (const [el, st] of typoEntries) {
        const fs = parsePxValue(st?.fontSize);
        if (fs === null || fs < 10 || fs > 22) continue;
        // Skip unstyled browser/DOM user-agent default (16px + default serif font).
        if (fs === 16 && !el?.style.fontSize && isUaDefaultFont(st?.fontFamily)) continue;
        fontSizePx = fs;
        break;
      }

      const resolvedFsPx = fontSizePx ?? 13;
      let lineHeightBase: string | null = null;
      for (const [, st] of typoEntries) {
        const lh = sampleLineHeight(st, resolvedFsPx);
        if (lh !== null) {
          lineHeightBase = lh;
          break;
        }
      }

      let fontSans: string | null = null;
      for (const st of [sidebarStyle, viewportStyle, bodyStyle, rootStyle]) {
        const ff = sampleFontFamily(st);
        if (ff !== null) {
          fontSans = ff;
          break;
        }
      }

      const codeEl = this.findFirstCodeElement();
      const fontMono = sampleFontFamily(this.safeComputedStyle(codeEl)) ?? fallback.fontMono;

      return {
        radiusPanel: radiusPanelPx !== null ? formatPx(radiusPanelPx) : fallback.radiusPanel,
        radiusCard: radiusCardPx !== null ? formatPx(radiusCardPx) : fallback.radiusCard,
        radiusControl: radiusControlPx !== null ? formatPx(radiusControlPx) : fallback.radiusControl,
        radiusComposer: radiusComposerPx !== null ? formatPx(radiusComposerPx) : fallback.radiusComposer,
        fontSizeBase: fontSizePx !== null ? formatPx(fontSizePx) : fallback.fontSizeBase,
        lineHeightBase: lineHeightBase ?? fallback.lineHeightBase,
        controlHeight: controlHeightPx !== null ? formatPx(controlHeightPx) : fallback.controlHeight,
        fontSans: fontSans ?? fallback.fontSans,
        fontMono,
      };
    } catch {
      return fallback;
    }
  }

  private findSheetElement(): HTMLElement | null {
    for (const el of this.doc.querySelectorAll<HTMLElement>(SHEET_SEL)) {
      if (!el.closest(OWNED)) return el;
    }
    return null;
  }

  private findAuxSplitElement(): HTMLElement | null {
    for (const el of this.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
      if (!el.closest(OWNED)) return el;
    }
    return null;
  }

  private getSheetClipRight(): number | null {
    const sheet = this.findSheetElement();
    if (sheet) {
      const r = safeRect(sheet);
      if (r && r.width > 0) return r.left + r.width;
    }
    return null;
  }

  private isOnScreenWithinClip(rect: BoxRect, clipRight: number | null): boolean {
    if (clipRight !== null) {
      if (rect.left >= clipRight - 4) return false;
      if (rect.left + rect.width <= 4) return false;
    }
    return true;
  }

  /**
   * Finds the visible right-sidecar split column inside `[data-testid="aux-pane-split"]`,
   * returning `null` when the sidecar is closed or slid offscreen outside `.agy-sheet`.
   */
  private findVisibleRightSplitColumn(): { col: HTMLElement; rect: BoxRect } | null {
    const split = this.findAuxSplitElement();
    if (!split) return null;
    const children = Array.from(split.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
    );
    if (children.length < 2) return null;

    const clipRight = this.getSheetClipRight() ?? (() => {
      const sr = safeRect(split);
      return sr ? sr.left + sr.width : null;
    })();

    // Rightmost pane is typically the last child (ignoring thin 0-2px splitters).
    for (let i = children.length - 1; i >= 1; i -= 1) {
      const candidate = children[i];
      const st = this.safeComputedStyle(candidate);
      if (!isElementVisible(candidate, st)) continue;
      const r = safeRect(candidate);
      if (!r || r.width < 200 || r.height < 240) continue;
      if (!this.isOnScreenWithinClip(r, clipRight)) continue;
      return { col: candidate, rect: r };
    }
    return null;
  }

  /**
   * Finds the content body container (below the ~46px header/tab strip) inside a split column.
   */
  private findColumnContentBody(col: HTMLElement, colRect: BoxRect): HTMLElement | null {
    const composer = this.getSlot('composer');
    const modalLayer = this.getSlot('modalLayer');
    const queue: Array<{ el: HTMLElement; depth: number }> = [];
    for (const child of Array.from(col.children)) {
      if (child instanceof HTMLElement && !child.closest(OWNED)) {
        queue.push({ el: child, depth: 1 });
      }
    }

    let firstMatch: HTMLElement | null = null;
    let visited = 0;
    const MAX_VISITED = 120;
    const MAX_DEPTH = 9;

    while (queue.length > 0 && visited < MAX_VISITED) {
      const next = queue.shift();
      if (!next) break;
      const { el, depth } = next;
      visited += 1;

      if (el.closest(OWNED)) continue;
      if (PROTECTED_CONTROL_TAGS.has(el.tagName)) continue;
      if (el.tagName === 'HEADER' || el.tagName === 'NAV' || el.tagName === 'FOOTER') continue;
      if (composer && (el === composer || composer.contains(el))) continue;
      if (modalLayer && (el === modalLayer || modalLayer.contains(el))) continue;

      const st = this.safeComputedStyle(el);
      if (!isElementVisible(el, st)) continue;
      const r = safeRect(el);
      if (!r) continue;

      const belowTitlebar = r.top >= colRect.top + 28 && r.top <= colRect.top + 96;
      const fillsBody = r.width >= colRect.width * 0.8 && r.height >= colRect.height * 0.65;

      if (belowTitlebar && fillsBody) {
        if (!firstMatch) firstMatch = el;
        const parsed = parseFourCornerRadii(st);
        if (parsed.hasAnyPositive) {
          return el;
        }
      }

      if (depth < MAX_DEPTH) {
        for (const child of Array.from(el.children)) {
          if (child instanceof HTMLElement && LAYOUT_CONTAINER_TAGS.has(child.tagName)) {
            queue.push({ el: child, depth: depth + 1 });
          }
        }
      }
    }

    return firstMatch;
  }

  /**
   * Fallback Zone A primary pane detector for non-conversation routes (New Conversation /
   * Welcome screen, Automations, Plugins) where `[data-testid="conversation-view"]` is absent.
   */
  private findSheetMainContentPane(): HTMLElement | null {
    const sheet = this.findSheetElement();
    if (!sheet) return null;
    const sheetStyle = this.safeComputedStyle(sheet);
    if (!isElementVisible(sheet, sheetStyle)) return null;
    const sheetRect = safeRect(sheet);
    if (!sheetRect || sheetRect.width < 240 || sheetRect.height < 240) return null;

    const split = this.findAuxSplitElement();
    let primaryCol: HTMLElement = sheet;
    let primaryColRect: BoxRect = sheetRect;

    if (split && sheet.contains(split)) {
      const firstChild = Array.from(split.children).find(
        (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
      );
      if (firstChild) {
        const fcStyle = this.safeComputedStyle(firstChild);
        const fcRect = isElementVisible(firstChild, fcStyle) ? safeRect(firstChild) : null;
        if (fcRect && fcRect.width >= 200 && fcRect.height >= 240) {
          primaryCol = firstChild;
          primaryColRect = fcRect;
        }
      }
    }

    return this.findColumnContentBody(primaryCol, primaryColRect);
  }

  /**
   * Generalized right-sidecar content pane detector: handles BOTH plugin `sidecar-iframe-slot`
   * tabs (Swarm UI) AND native React right-sidecar tabs (`AGENTS.md Auditor`, File Viewer,
   * Terminal, etc.) inside `[data-testid="aux-pane-split"]`.
   */
  private findRightSidecarContentPane(primaryRect: BoxRect | null): HTMLElement | null {
    const rightSplit = this.findVisibleRightSplitColumn();
    if (!rightSplit) return null;
    if (primaryRect && rightSplit.rect.left < primaryRect.left + primaryRect.width - 24) {
      return null;
    }
    return this.findColumnContentBody(rightSplit.col, rightSplit.rect) ?? rightSplit.col;
  }

  private sampleElementCornerRadii(
    el: HTMLElement,
    rect: BoxRect,
    style: CSSStyleDeclaration | null,
    shellEl: HTMLElement | null
  ): { radii: CornerRadii; hasAnyPositive: boolean; sawExplicitZero: boolean } {
    const direct = parseFourCornerRadii(style);
    if (direct.hasAnyPositive) {
      return {
        radii: clampCornerRadiiToRect(direct.radii, rect),
        hasAnyPositive: true,
        sawExplicitZero: direct.sawExplicitZero,
      };
    }

    const explicitInlineZero =
      el.style.borderRadius === '0px' || el.style.borderRadius === '0';

    if (!explicitInlineZero) {
      let cur = el.parentElement;
      for (let depth = 0; depth < 16 && cur; depth += 1) {
        if (cur === this.doc.body || cur === this.doc.documentElement || cur === shellEl) break;
        if (cur.closest(OWNED)) break;
        const pRect = safeRect(cur);
        if (!pRect) break;
        if (rectsMatchWithin(pRect, rect, 2)) {
          const pParsed = parseFourCornerRadii(this.safeComputedStyle(cur));
          if (pParsed.hasAnyPositive) {
            return {
              radii: clampCornerRadiiToRect(pParsed.radii, rect),
              hasAnyPositive: true,
              sawExplicitZero: direct.sawExplicitZero || pParsed.sawExplicitZero,
            };
          }
        } else if (
          pRect.top < rect.top - 4 ||
          pRect.left < rect.left - 4 ||
          pRect.width > rect.width + 6 ||
          pRect.height > rect.height + 6
        ) {
          break;
        }
        cur = cur.parentElement;
      }
    }

    return {
      radii: clampCornerRadiiToRect(direct.radii, rect),
      hasAnyPositive: false,
      sawExplicitZero: direct.sawExplicitZero,
    };
  }

  /**
   * Measures live viewport bounds of Zone A (Canvas Well: `conversationViewport` or
   * `.agy-sheet` main content fallback + `auxiliaryBar` / native right-sidecar split pane),
   * sampling per-rect 4-corner native radii and detecting whether `composer` floats over
   * the well. Returns `null` when no visible Zone A slots resolve so callers cleanly fall
   * back to a full-window Zone B plane.
   */
  measureZoneABounds(): ZoneABounds | null {
    try {
      const shellEl = this.getSlot('shell');
      const clipRight = this.getSheetClipRight();
      const hasAuxSplit = this.findAuxSplitElement() !== null;
      const rightSplitCol = hasAuxSplit ? this.findVisibleRightSplitColumn() : null;

      const candidates: HTMLElement[] = [];
      const candidateSet = new Set<HTMLElement>();
      const pushCandidate = (el: HTMLElement | null) => {
        if (!el || candidateSet.has(el) || el.closest(OWNED)) return;
        candidateSet.add(el);
        candidates.push(el);
      };

      const visible: Array<{ el: HTMLElement; rect: BoxRect; style: CSSStyleDeclaration | null }> = [];
      const pushVisible = (el: HTMLElement): boolean => {
        const style = this.safeComputedStyle(el);
        if (!isElementVisible(el, style)) return false;
        const rect = safeRect(el);
        if (!rect) return false;
        if (!this.isOnScreenWithinClip(rect, clipRight)) return false;
        visible.push({ el, rect, style });
        return true;
      };

      const viewport = this.getSlot('conversationViewport');
      let primaryWellEl: HTMLElement | null = null;
      if (viewport) {
        pushCandidate(viewport);
        if (pushVisible(viewport)) {
          primaryWellEl = viewport;
        }
      }

      // Issue #3 fallback: when conversationViewport is absent (New Conversation / Welcome /
      // Automations / Plugins), classify the `.agy-sheet` main body below the titlebar as Zone A.
      if (!primaryWellEl) {
        const sheetMain = this.findSheetMainContentPane();
        if (sheetMain) {
          pushCandidate(sheetMain);
          if (pushVisible(sheetMain)) {
            primaryWellEl = sheetMain;
          }
        }
      }

      const primaryEntry = primaryWellEl ? visible.find((v) => v.el === primaryWellEl) ?? null : null;

      // Auxiliary bar / sidecar iframe slot: when aux-pane-split is present and its right column
      // is closed/offscreen, skip stale sidecar-iframe-slot overlays.
      const aux = this.getSlot('auxiliaryBar');
      if (aux && (!hasAuxSplit || rightSplitCol !== null)) {
        pushCandidate(aux);
        pushVisible(aux);
      }

      // Issue #2: generalize right-sidecar detection to include ANY visible native React
      // right-sidecar content pane (AGENTS.md Auditor, File Viewer, Terminal, etc.).
      const nativeRightPane = this.findRightSidecarContentPane(primaryEntry?.rect ?? null);
      if (nativeRightPane && !candidateSet.has(nativeRightPane)) {
        pushCandidate(nativeRightPane);
        pushVisible(nativeRightPane);
      }

      // If primary well is visible, also detect live right-side plugin/Swarm iframes
      // or generic right-side split panes sitting beside it (for non-aux-pane-split hosts).
      if (primaryEntry) {
        const vpEl = primaryEntry.el;
        const vpRect = primaryEntry.rect;
        const sidebarEl = this.getSlot('sidebar');
        const sidebarRect =
          sidebarEl && isElementVisible(sidebarEl, this.safeComputedStyle(sidebarEl))
            ? safeRect(sidebarEl)
            : null;
        const composerEl = this.getSlot('composer');
        const modalEl = this.getSlot('modalLayer');

        const isValidRightPane = (el: HTMLElement, rect: BoxRect): boolean => {
          if (el === this.doc.body || el === this.doc.documentElement || el === shellEl) return false;
          if (el.closest(OWNED)) return false;
          if (el === vpEl || el.contains(vpEl) || vpEl.contains(el)) return false;
          if (composerEl && (el === composerEl || composerEl.contains(el) || el.contains(composerEl))) {
            return false;
          }
          if (modalEl && (el === modalEl || modalEl.contains(el) || el.contains(modalEl))) {
            return false;
          }
          if (rect.width < 200 || rect.height < 300) return false;
          if (!this.isOnScreenWithinClip(rect, clipRight)) return false;
          if (sidebarRect && rectsOverlap(rect, sidebarRect, 4)) return false;
          // Must sit beside (to the right of) primary well without overlapping it substantially.
          if (rect.left < vpRect.left + vpRect.width - 24) return false;
          const overlapY =
            Math.min(rect.top + rect.height, vpRect.top + vpRect.height) -
            Math.max(rect.top, vpRect.top);
          return overlapY >= Math.min(rect.height, vpRect.height) * 0.5;
        };

        let foundRightPane = visible.some((v) => v.el !== vpEl);

        // 1. Live cross-origin / plugin iframes (e.g. Swarm UI) sitting beside primary well
        if (!hasAuxSplit || rightSplitCol !== null) {
          for (const frame of this.doc.querySelectorAll<HTMLIFrameElement>('iframe')) {
            if (frame.closest(OWNED)) continue;
            const frameStyle = this.safeComputedStyle(frame);
            if (!isElementVisible(frame, frameStyle)) continue;
            const frameRect = safeRect(frame);
            if (!frameRect || !isValidRightPane(frame, frameRect)) continue;

            // Promote to the outermost right-side host container wrapping the iframe (up to 4 levels)
            let hostContainer: HTMLElement = frame;
            let cur = frame.parentElement;
            for (let depth = 0; depth < 4 && cur; depth += 1) {
              const pStyle = this.safeComputedStyle(cur);
              const pRect = isElementVisible(cur, pStyle) ? safeRect(cur) : null;
              if (!pRect || !isValidRightPane(cur, pRect)) break;
              hostContainer = cur;
              cur = cur.parentElement;
            }

            if (!candidateSet.has(hostContainer)) {
              candidateSet.add(hostContainer);
              if (pushVisible(hostContainer)) {
                foundRightPane = true;
              }
            }
          }
        }

        // 2. Fallback: large right-side split container sitting beside primary well
        //    (when `aux-pane-split` is present, `findVisibleRightSplitColumn` is authoritative).
        if (!foundRightPane && !hasAuxSplit) {
          let branch: HTMLElement | null = vpEl;
          let parent = vpEl.parentElement;
          for (let depth = 0; depth < 6 && parent && parent !== this.doc.body; depth += 1) {
            let bestSibling: HTMLElement | null = null;
            let bestArea = 0;
            for (const child of Array.from(parent.children)) {
              if (!(child instanceof HTMLElement) || child === branch) continue;
              if (PROTECTED_CONTROL_TAGS.has(child.tagName)) continue;
              if (child.tagName === 'HEADER' || child.tagName === 'FOOTER' || child.tagName === 'NAV') {
                continue;
              }
              const st = this.safeComputedStyle(child);
              if (!isElementVisible(child, st)) continue;
              const r = safeRect(child);
              if (!r || !isValidRightPane(child, r)) continue;
              const area = r.width * r.height;
              if (area > bestArea) {
                bestArea = area;
                bestSibling = child;
              }
            }
            if (bestSibling && !candidateSet.has(bestSibling)) {
              candidateSet.add(bestSibling);
              pushVisible(bestSibling);
              break;
            }
            branch = parent;
            parent = parent.parentElement;
          }
        }
      }

      if (visible.length === 0) return null;

      // Collapse any candidate rect fully contained inside another candidate rect.
      const deduped: Array<{ el: HTMLElement; rect: BoxRect; style: CSSStyleDeclaration | null }> = [];
      for (let i = 0; i < visible.length; i += 1) {
        const entry = visible[i];
        const entryHasRadii = parseFourCornerRadii(entry.style).hasAnyPositive;
        const containedByOther = visible.some((other, j) => {
          if (i === j) return false;
          if (!rectContains(other.rect, entry.rect)) return false;
          // Break exact-equality ties by preferring entries with explicit positive radii, then earlier index.
          if (rectContains(entry.rect, other.rect)) {
            const otherHasRadii = parseFourCornerRadii(other.style).hasAnyPositive;
            if (entryHasRadii !== otherHasRadii) return otherHasRadii;
            return j < i;
          }
          return true;
        });
        if (!containedByOther) deduped.push(entry);
      }

      const wellElements = visible.map((v) => v.el);
      const rects = deduped.map((v) => v.rect);

      // Sample per-rect 4-corner radii + backward-compatible scalar insetRadiusPx.
      const sampledEntries = deduped.map((entry) =>
        this.sampleElementCornerRadii(entry.el, entry.rect, entry.style, shellEl)
      );

      let maxPositiveRadius = -1;
      let sawExplicitZero = false;
      for (const s of sampledEntries) {
        if (s.sawExplicitZero) sawExplicitZero = true;
        for (const v of [s.radii.tl, s.radii.tr, s.radii.br, s.radii.bl]) {
          if (v > 0 && v <= 32 && v > maxPositiveRadius) maxPositiveRadius = v;
        }
      }

      const minHalfDim = Math.min(...rects.map((r) => Math.min(r.width, r.height) / 2));
      let insetRadiusPx: number;
      if (maxPositiveRadius > 0) {
        insetRadiusPx = Number(Math.min(maxPositiveRadius, minHalfDim, 32).toFixed(2));
      } else if (sawExplicitZero) {
        insetRadiusPx = 0;
      } else {
        insetRadiusPx = Number(Math.min(12, minHalfDim).toFixed(2));
      }

      const rectRadii: CornerRadii[] = sampledEntries.map((s, idx) => {
        if (s.hasAnyPositive || s.sawExplicitZero) {
          return s.radii;
        }
        return clampCornerRadiiToRect(
          { tl: insetRadiusPx, tr: insetRadiusPx, br: insetRadiusPx, bl: insetRadiusPx },
          rects[idx]
        );
      });

      // Detect whether the prompt composer floats over Zone A vs docks outside it
      let composerFloatsOverWell = false;
      const composer = this.getSlot('composer');
      if (composer) {
        const composerStyle = this.safeComputedStyle(composer);
        if (isElementVisible(composer, composerStyle)) {
          const compRect = safeRect(composer);
          if (compRect) {
            composerFloatsOverWell = rects.some((r) => rectsOverlap(compRect, r, 1));
          }
        }
      }

      return {
        rects,
        rectRadii,
        insetRadiusPx,
        composerFloatsOverWell,
        wellElements,
      };
    } catch {
      return null;
    }
  }

  /**
   * Collects structural host containers, their ancestor chain up to `document.body`,
   * and large opaque/near-opaque layout wrappers (`width >= 180 && height >= 40`) so
   * `theme-optics` can transparentize opaque host fills while Plane 0 Stage is active.
   * Never returns Apogee-owned elements, `composer`, `modalLayer`, interactive controls,
   * code blocks, or small cards/bubbles.
   */
  collectOpaqueBackdropContainers(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const body = this.doc.body;
      if (!body) return [];

      const composer = this.getSlot('composer');
      const modalLayer = this.getSlot('modalLayer');
      const viewport = this.getSlot('conversationViewport');
      const viewportRect = viewport ? safeRect(viewport) : null;

      const isProtected = (el: HTMLElement): boolean => {
        if (el === body || el === this.doc.documentElement) return true;
        if (el.closest(OWNED) !== null) return true;
        if (composer && (el === composer || composer.contains(el))) return true;
        if (modalLayer && (el === modalLayer || modalLayer.contains(el))) return true;
        if (PROTECTED_CONTROL_TAGS.has(el.tagName)) return true;
        if (el.closest(STAGE_CLEAR_PROTECTED_ANCESTOR_SEL) !== null) return true;
        return false;
      };

      const addWithAncestors = (el: HTMLElement | null) => {
        let cur: HTMLElement | null = el;
        while (cur && cur !== body && cur !== this.doc.documentElement) {
          if (!isProtected(cur)) {
            out.add(cur);
          }
          cur = cur.parentElement;
        }
      };

      // 1. Matched structural slots + their ancestor chains up to document.body
      for (const slotId of BACKDROP_SLOTS) {
        addWithAncestors(this.getSlot(slotId));
      }
      const scanSubtreeOpaque = (
        roots: readonly HTMLElement[],
        maxVisited: number,
        maxDepth: number,
        containerRectForCardCheck: BoxRect | null
      ) => {
        const q: Array<{ el: HTMLElement; depth: number }> = [];
        for (const root of roots) {
          q.push({ el: root, depth: 0 });
        }
        let vCount = 0;
        while (q.length > 0 && vCount < maxVisited) {
          const next = q.shift();
          if (!next) break;
          const { el, depth } = next;
          vCount += 1;

          if (isProtected(el)) continue;
          if (el.matches(CARD_OR_BUBBLE_SEL) || el.closest(CARD_OR_BUBBLE_SEL) !== null) continue;

          const style = this.safeComputedStyle(el);
          if (!isElementVisible(el, style)) continue;

          if (LAYOUT_CONTAINER_TAGS.has(el.tagName)) {
            const alreadyStamped = el.getAttribute('data-apogee-stage-clear') === '1';
            if (alreadyStamped || isOpaqueOrNearOpaque(style)) {
              const rect = safeRect(el);
              if (rect && rect.width >= 180 && rect.height >= 40) {
                const isSmallNestedCard =
                  containerRectForCardCheck !== null &&
                  rect.height < 200 &&
                  (samplePositiveRadius(style, 1, 64) !== null ||
                    rect.width < containerRectForCardCheck.width * 0.85);
                if (!isSmallNestedCard) {
                  out.add(el);
                }
              }
            }
          }

          if (depth < maxDepth) {
            for (const child of Array.from(el.children)) {
              if (child instanceof HTMLElement && LAYOUT_CONTAINER_TAGS.has(child.tagName)) {
                q.push({ el: child, depth: depth + 1 });
              }
            }
          }
        }
      };

      const zoneA = this.measureZoneABounds();
      if (zoneA) {
        for (const wellEl of zoneA.wellElements) {
          addWithAncestors(wellEl);
        }
        // Dedicated bounded scan inside every Zone A pane (especially native right-sidecar
        // tabs like AGENTS.md Auditor / File Viewer / Terminal) so chat messages never starve
        // transparentization of opaque `#070708` / `.bg-background` sidecar wrappers.
        for (const wellEl of zoneA.wellElements) {
          if (wellEl === viewport) continue;
          const wRect = safeRect(wellEl);
          scanSubtreeOpaque([wellEl], 260, 10, wRect);
        }
        // Also scan the visible right split column itself in case a wrapper sits above content body.
        const rightSplit = this.findVisibleRightSplitColumn();
        if (rightSplit) {
          addWithAncestors(rightSplit.col);
          scanSubtreeOpaque([rightSplit.col], 260, 10, rightSplit.rect);
        }

        // Sample the stacking stack behind each Zone A rect center & corners (catches deeply nested
        // opaque placeholder containers behind overlay-positioned sidecar/Swarm iframes).
        if (typeof this.doc.elementsFromPoint === 'function') {
          for (const rect of zoneA.rects) {
            const pts: readonly (readonly [number, number])[] = [
              [rect.left + rect.width * 0.5, rect.top + rect.height * 0.5],
              [rect.left + Math.min(48, rect.width * 0.25), rect.top + Math.min(48, rect.height * 0.25)],
            ];
            for (const [px, py] of pts) {
              for (const hit of this.doc.elementsFromPoint(px, py)) {
                if (!(hit instanceof HTMLElement) || isProtected(hit)) continue;
                if (!LAYOUT_CONTAINER_TAGS.has(hit.tagName)) continue;
                if (hit.matches(CARD_OR_BUBBLE_SEL) || hit.closest(CARD_OR_BUBBLE_SEL) !== null) {
                  continue;
                }
                const st = this.safeComputedStyle(hit);
                if (!isElementVisible(hit, st)) continue;
                const alreadyStamped = hit.getAttribute('data-apogee-stage-clear') === '1';
                if (alreadyStamped || isOpaqueOrNearOpaque(st)) {
                  const hitRect = safeRect(hit);
                  if (hitRect && hitRect.width >= 180 && hitRect.height >= 120) {
                    out.add(hit);
                  }
                }
              }
            }
          }
        }
      }

      // 2. Bounded BFS for large opaque/near-opaque structural layout wrappers
      const queue: Array<{ el: HTMLElement; depth: number }> = [];
      for (const child of Array.from(body.children)) {
        if (child instanceof HTMLElement) {
          queue.push({ el: child, depth: 1 });
        }
      }

      let visited = 0;
      const MAX_VISITED = 800;
      const MAX_DEPTH = 18;

      while (queue.length > 0 && visited < MAX_VISITED) {
        const next = queue.shift();
        if (!next) break;
        const { el, depth } = next;
        visited += 1;

        if (isProtected(el)) continue;
        if (el.matches(CARD_OR_BUBBLE_SEL) || el.closest(CARD_OR_BUBBLE_SEL) !== null) continue;

        const style = this.safeComputedStyle(el);
        if (!isElementVisible(el, style)) continue;

        if (LAYOUT_CONTAINER_TAGS.has(el.tagName)) {
          const alreadyStamped = el.getAttribute('data-apogee-stage-clear') === '1';
          if (alreadyStamped || isOpaqueOrNearOpaque(style)) {
            const rect = safeRect(el);
            if (rect && rect.width >= 180 && rect.height >= 40) {
              const isSmallNestedCard =
                viewport !== null &&
                el !== viewport &&
                viewport.contains(el) &&
                rect.height < 200 &&
                (samplePositiveRadius(style, 1, 64) !== null ||
                  (viewportRect !== null && rect.width < viewportRect.width * 0.85));
              if (!isSmallNestedCard) {
                out.add(el);
              }
            }
          }
        }

        if (depth < MAX_DEPTH) {
          for (const child of Array.from(el.children)) {
            if (child instanceof HTMLElement && LAYOUT_CONTAINER_TAGS.has(child.tagName)) {
              queue.push({ el: child, depth: depth + 1 });
            }
          }
        }
      }

      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects decorative bottom/top gradient scrim overlays inside the conversation column
   * (empty, non-interactive `pointer-events: none`, `position: absolute` elements painting
   * a CSS `linear-gradient` fade band above the prompt composer).
   */
  collectStageScrimOverlays(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const roots: Array<{ el: HTMLElement; rect: BoxRect }> = [];
      const seen = new Set<HTMLElement>();
      const pushRoot = (el: HTMLElement | null) => {
        if (!el || seen.has(el) || el.closest(OWNED)) return;
        const r = safeRect(el);
        if (!r) return;
        seen.add(el);
        roots.push({ el, rect: r });
      };

      pushRoot(this.getSlot('conversationViewport'));
      const zoneA = this.measureZoneABounds();
      if (zoneA) {
        for (const wellEl of zoneA.wellElements) {
          pushRoot(wellEl);
        }
      }
      if (roots.length === 0) return [];

      const composer = this.getSlot('composer');
      const modalLayer = this.getSlot('modalLayer');

      for (const { el: root, rect: rootRect } of roots) {
        for (const el of root.querySelectorAll<HTMLElement>('div, span')) {
          if (el.closest(OWNED)) continue;
          if (el.children.length > 0) continue;
          if (el.textContent && el.textContent.trim().length > 0) continue;
          if (composer && (el === composer || composer.contains(el))) continue;
          if (modalLayer && (el === modalLayer || modalLayer.contains(el))) continue;
          if (el.matches(CARD_OR_BUBBLE_SEL) || el.closest(CARD_OR_BUBBLE_SEL) !== null) continue;
          if (el.closest(STAGE_CLEAR_PROTECTED_ANCESTOR_SEL) !== null || el.closest(PROTECTED_SEL) !== null) {
            continue;
          }

          const style = this.safeComputedStyle(el);
          if (!isElementVisible(el, style) || !style) continue;
          if (style.pointerEvents !== 'none') continue;
          if (style.position !== 'absolute' && style.position !== 'sticky') continue;

          const alreadyCleared = el.getAttribute('data-apogee-scrim-clear') === '1';
          const hasGradient =
            style.backgroundImage.includes('gradient') ||
            el.style.backgroundImage.includes('gradient');
          if (!alreadyCleared && !hasGradient) continue;

          const rect = safeRect(el);
          if (!rect) continue;
          if (rect.width < rootRect.width * 0.4 || rect.height < 8 || rect.height > 140) continue;
          out.add(el);
        }
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects small structural host chrome patches carrying accidental opaque Zone-B fills
   * (sidebar sticky `.bg-sidebar` headers, `[data-testid="project-header"]` wrappers,
   * top-right `shell-canvas` button strip behind maximize/aux-sidebar buttons, and the
   * outer 1px opaque `.surface-composer` backing frame behind `.surface-composer-card`).
   */
  collectOpaqueChromePatches(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const sidebar = this.getSlot('sidebar');
      if (sidebar) {
        for (const el of sidebar.querySelectorAll<HTMLElement>(SIDEBAR_CHROME_PATCH_SEL)) {
          if (el.closest(OWNED)) continue;
          if (el.closest('[role="dialog"],[role="menu"],[role="listbox"]')) continue;
          const st = this.safeComputedStyle(el);
          if (!isElementVisible(el, st)) continue;
          const alreadyCleared = el.getAttribute('data-apogee-chrome-clear') === '1';
          if (alreadyCleared || isOpaqueOrNearOpaque(st)) {
            out.add(el);
          }
          // Include immediate `.bg-sidebar` wrapper above project headers if opaque.
          const parent = el.parentElement;
          if (parent && parent !== sidebar && sidebar.contains(parent) && !parent.closest(OWNED)) {
            const pSt = this.safeComputedStyle(parent);
            const pCleared = parent.getAttribute('data-apogee-chrome-clear') === '1';
            if (isElementVisible(parent, pSt) && (pCleared || isOpaqueOrNearOpaque(pSt))) {
              out.add(parent);
            }
          }
        }
      }

      // Top-right button strip (`bg-[var(--shell-canvas)]`) behind maximize / aux-sidebar buttons.
      for (const btn of this.doc.querySelectorAll<HTMLElement>(TOP_RIGHT_ACTION_BTN_SEL)) {
        if (btn.closest(OWNED)) continue;
        let cur = btn.parentElement;
        for (let depth = 0; depth < 2 && cur; depth += 1) {
          if (cur === this.doc.body || cur === this.doc.documentElement || cur.closest(OWNED)) break;
          const st = this.safeComputedStyle(cur);
          const alreadyCleared = cur.getAttribute('data-apogee-chrome-clear') === '1';
          if (isElementVisible(cur, st) && (alreadyCleared || isOpaqueOrNearOpaque(st))) {
            out.add(cur);
          }
          cur = cur.parentElement;
        }
      }

      // Top-right native window controls reserve / container (`[data-testid="window-controls-reserve"]`
      // & `[data-testid="custom-window-controls"]` behind `— □ ×`). Never stamps the control buttons
      // themselves so native hover highlights (including red Close hover) remain intact.
      for (const el of this.doc.querySelectorAll<HTMLElement>(WINDOW_CONTROLS_CHROME_SEL)) {
        if (el.closest(OWNED)) continue;
        const st = this.safeComputedStyle(el);
        const alreadyCleared = el.getAttribute('data-apogee-chrome-clear') === '1';
        if (isElementVisible(el, st) && (alreadyCleared || isOpaqueOrNearOpaque(st))) {
          out.add(el);
        }
        for (const child of Array.from(el.children)) {
          if (!(child instanceof HTMLElement) || child.tagName === 'BUTTON' || child.closest(OWNED)) {
            continue;
          }
          const cSt = this.safeComputedStyle(child);
          const cCleared = child.getAttribute('data-apogee-chrome-clear') === '1';
          if (isElementVisible(child, cSt) && (cCleared || isOpaqueOrNearOpaque(cSt))) {
            out.add(child);
          }
        }
      }

      // Outer 1px `.surface-composer` wrapper that paints opaque `#0D0D11` behind `.surface-composer-card`.
      // Only clear when it tightly wraps `.surface-composer-card` (not when it carries a top strip
      // like Welcome's "This Computer | Apogee | main" header bar).
      for (const card of this.doc.querySelectorAll<HTMLElement>('.surface-composer-card')) {
        if (card.closest(OWNED)) continue;
        const parent = card.parentElement;
        if (parent && parent.classList.contains('surface-composer') && !parent.closest(OWNED)) {
          const st = this.safeComputedStyle(parent);
          const alreadyCleared = parent.getAttribute('data-apogee-chrome-clear') === '1';
          const pRect = safeRect(parent);
          const cRect = safeRect(card);
          const isTightWrapper = !pRect || !cRect || pRect.height - cRect.height <= 8;
          if (isTightWrapper && isElementVisible(parent, st) && (alreadyCleared || isOpaqueOrNearOpaque(st))) {
            out.add(parent);
          }
        }
      }

      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects scroll containers whose inline `mask-image` creates a Chromium Backdrop Root
   * (e.g. `[data-testid="conversation-list-sidebar"]`), preventing descendant Zone-C cards
   * such as selected sidebar conversation rows from blurring Plane 0/1 behind them.
   */
  collectBackdropRootBlockers(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_BACKDROP_BLOCKER_SEL)) {
        if (el.closest(OWNED)) continue;
        const st = this.safeComputedStyle(el);
        if (!isElementVisible(el, st)) continue;
        const alreadyUnblocked = el.getAttribute('data-apogee-backdrop-unblock') === '1';
        const hasMask =
          Boolean(st?.maskImage && st.maskImage !== 'none') ||
          Boolean(st?.webkitMaskImage && st.webkitMaskImage !== 'none') ||
          Boolean(el.style.maskImage && el.style.maskImage !== 'none');
        if (alreadyUnblocked || hasMask) {
          out.add(el);
        }
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects right-edge opaque gradient fade overlays on sidebar/history conversation rows
   * (`.agy-row-actions`, `.agy-row-shortcut-badge`) whose `::before` pseudo-element paints
   * an opaque solid-theme gradient mask beside timestamps over translucent Zone-C pills.
   */
  collectRowMaskOverlays(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(ROW_MASK_OVERLAY_SEL)) {
        if (el.closest(OWNED)) continue;
        if (!el.isConnected) continue;
        out.add(el);
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects visible floating menu/listbox popovers (`[role="menu"]`, `[role="listbox"]`)
   * so `theme-optics` can render their Zone-C glass on `::before` rather than the element
   * itself — avoiding a Chromium Backdrop Root on parent menus that would block blur on
   * DOM-nested flyout submenus (e.g. Model Picker -> Thinking effort).
   */
  collectElevatedSurfacePopovers(): Array<{ el: HTMLElement; isStatic: boolean }> {
    const seen = new Set<HTMLElement>();
    const out: Array<{ el: HTMLElement; isStatic: boolean }> = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(ELEVATED_POPOVER_SEL)) {
        if (seen.has(el) || el.closest(OWNED)) continue;
        const st = this.safeComputedStyle(el);
        if (!isElementVisible(el, st)) continue;
        seen.add(el);
        const pos = st?.position || '';
        const alreadyStatic = el.getAttribute('data-apogee-popover-static') === '1';
        out.push({ el, isStatic: alreadyStatic || pos === '' || pos === 'static' });
      }
      return out;
    } catch {
      return out;
    }
  }

  /**
   * Returns active dynamic portal host roots under `document.body` (`[data-base-ui-portal]`,
   * `[data-radix-portal]`, `[data-floating-ui-portal]`, `[data-testid="modal-root"]`) so
   * `theme-optics` can attach lightweight scoped observers for nested submenus mounted
   * inside an already-open portal without observing all of `document.body` subtree.
   */
  getPortalObservationRoots(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(PORTAL_ROOT_SEL)) {
        if (el.closest(OWNED)) continue;
        if (el.isConnected) out.add(el);
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects unified Tier-3 (Zone C) elevated surface cards & floating pills across
   * primary workbench DOM (composer card, prominent sidebar pills, user chat bubbles,
   * collapsed tool/artifact cards, popovers/dialogs) and `sub-panel` Swarm UI cards.
   */
  collectElevatedSurfaceCards(surfaceRole: SurfaceRole = 'primary'): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const sel = surfaceRole === 'sub-panel' ? SUBPANEL_SURFACE_CARD_SEL : PRIMARY_SURFACE_CARD_SEL;
      for (const el of this.doc.querySelectorAll<HTMLElement>(sel)) {
        if (el.closest(OWNED)) continue;
        const st = this.safeComputedStyle(el);
        if (!isElementVisible(el, st)) continue;
        out.add(el);
      }

      if (surfaceRole === 'primary') {
        // When `.surface-composer` carries a header strip above `.surface-composer-card`
        // (e.g. Welcome screen's "This Computer | Apogee | main" bar), style the outer
        // `.surface-composer` as a unified Tier-3 surface card and avoid double-blurring the inner card.
        for (const card of this.doc.querySelectorAll<HTMLElement>('.surface-composer-card')) {
          if (card.closest(OWNED)) continue;
          const parent = card.parentElement;
          if (parent && parent.classList.contains('surface-composer') && !parent.closest(OWNED)) {
            const pRect = safeRect(parent);
            const cRect = safeRect(card);
            if (pRect && cRect && pRect.height - cRect.height > 8) {
              const pSt = this.safeComputedStyle(parent);
              if (isElementVisible(parent, pSt)) {
                out.add(parent);
              }
            }
          }
        }

        // Fallback: if no `.surface-composer-card` matched, include the resolved composer slot itself.
        const hasComposerCard = Array.from(out).some((el) =>
          el.classList.contains('surface-composer-card')
        );
        if (!hasComposerCard) {
          const composer = this.getSlot('composer');
          if (composer && !composer.closest(OWNED)) {
            const st = this.safeComputedStyle(composer);
            if (isElementVisible(composer, st)) {
              out.add(composer);
            }
          }
        }
      }

      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Returns the React-safe outer `justify-end` titlebar action container
   * (`[data-testid="pane-titlebar-toolbar"]`) wrapping `[data-testid="titlebar-more-actions"]`
   * so Apogee Console can embed a native-styled single-letter `A` button cleanly at the
   * rightmost edge (`⋮ [≡] A` in conversations, `⋮ A` on New Conversation).
   */
  getTitleBarActionAnchor(): HTMLElement | null {
    try {
      for (const moreBtn of this.doc.querySelectorAll<HTMLElement>(TITLEBAR_MORE_SEL)) {
        if (moreBtn.closest(OWNED)) continue;
        const st = this.safeComputedStyle(moreBtn);
        if (!isElementVisible(moreBtn, st)) continue;

        const toolbar = moreBtn.closest<HTMLElement>(TITLEBAR_TOOLBAR_SEL);
        if (toolbar && !toolbar.closest(OWNED) && isElementVisible(toolbar, this.safeComputedStyle(toolbar))) {
          return toolbar;
        }
        const grand = moreBtn.parentElement?.parentElement;
        if (grand && !grand.closest(OWNED)) {
          const gst = this.safeComputedStyle(grand);
          if (isElementVisible(grand, gst) && (gst?.justifyContent === 'flex-end' || grand.classList.contains('justify-end'))) {
            return grand;
          }
        }
        if (moreBtn.parentElement && !moreBtn.parentElement.closest(OWNED)) {
          return moreBtn.parentElement;
        }
      }

      for (const toolbar of this.doc.querySelectorAll<HTMLElement>(TITLEBAR_TOOLBAR_SEL)) {
        if (toolbar.closest(OWNED)) continue;
        if (isElementVisible(toolbar, this.safeComputedStyle(toolbar))) {
          return toolbar;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Returns structural host layout containers to observe for route transitions,
   * sidecar tab switches, sidebar selection updates, and titlebar remounts.
   */
  getLayoutObservationRoots(): HTMLElement[] {
    const roots = new Set<HTMLElement>();
    const split = this.findAuxSplitElement();
    if (split) roots.add(split);
    const sheet = this.findSheetElement();
    if (sheet && !roots.has(sheet)) roots.add(sheet);
    const titleBar = this.getSlot('titleBar');
    if (titleBar && !Array.from(roots).some((r) => r === titleBar || r.contains(titleBar))) {
      roots.add(titleBar);
    }
    const sidebar = this.getSlot('sidebar');
    if (sidebar) roots.add(sidebar);
    const shell = this.getSlot('shell');
    if (shell && roots.size === 0) roots.add(shell);
    return Array.from(roots);
  }

  /**
   * Identifies high-frequency streaming assistant prose / code nodes so layout observers
   * can skip redundant Zone A / chrome rescans during active token streaming.
   */
  isStreamingTextMutationTarget(node: Node | null): boolean {
    if (!node) return false;
    const el = node instanceof HTMLElement ? node : node.parentElement;
    if (!el) return false;
    return el.closest(STREAMING_TEXT_SEL) !== null;
  }

  inspectDiagnostics(surfaceRole: SurfaceRole = 'primary'): HostDiagnostics {
    const foundSlots: HostSlotId[] = [];
    const missingSlots: HostSlotId[] = [];
    for (const id of Object.keys(SLOT_SELECTORS) as HostSlotId[]) {
      (this.getSlot(id) ? foundSlots : missingSlots).push(id);
    }

    let sameOriginFrames = 0;
    let crossOriginFrames = 0;
    for (const f of this.doc.querySelectorAll('iframe')) {
      if (f.closest(OWNED)) continue;
      try {
        if (f.contentDocument) sameOriginFrames += 1;
        else crossOriginFrames += 1;
      } catch {
        crossOriginFrames += 1;
      }
    }

    const prefixes = new Set<string>();
    try {
      const st = getComputedStyle(this.doc.documentElement);
      for (let i = 0; i < st.length && prefixes.size < 12; i += 1) {
        const p = st.item(i);
        if (!p.startsWith('--') || p.startsWith('--apogee-')) continue;
        const m = /^(--[a-z0-9]+)-/i.exec(p);
        if (m?.[1]) prefixes.add(m[1]);
      }
    } catch {
      // Ignore restricted computed style inspection.
    }

    return {
      surfaceRole,
      colorScheme: this.detectHostColorScheme(),
      urlScheme: location?.protocol || 'unknown:',
      foundSlots,
      missingSlots,
      sameOriginFrames,
      crossOriginFrames,
      detectedTokenPrefixes: Array.from(prefixes).sort(),
    };
  }
}
