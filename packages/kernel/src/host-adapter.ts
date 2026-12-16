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

export interface ZoneABounds {
  readonly rects: BoxRect[];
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
const OWNED = '[data-apogee-owned="1"]';

const SLOT_SELECTORS: Record<HostSlotId, string> = {
  shell: `.agy-shell,.agy-inset-shell,.monaco-workbench,${tid('workbench-shell')},#root>div`,
  titleBar: `${tid('title-menu-bar')},.part.titlebar,header[role="banner"]`,
  activityBar: `${tid('activity-bar')},.part.activitybar`,
  sidebar: `${tid('sidebar-split')},aside[data-testid*="sidebar"],.part.sidebar,nav[aria-label*="sidebar" i]`,
  auxiliaryBar: `${tid('auxiliary-bar')},.part.auxiliarybar`,
  panel: `${tid('bottom-panel')},.part.panel`,
  statusBar: `${tid('status-bar')},.part.statusbar,footer[role="contentinfo"]`,
  tabBar: `${tid('editor-tabs')},.tabs-and-actions-container,[role="tablist"]`,
  conversationViewport: `${tid('autoscroll-viewport')},${tid('conversation-view')},${tid('chat-viewport')},.part.editor`,
  composer: `${tid('agent-input-box')},.surface-composer-card,${tid('chat-composer')}`,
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
  messageBubble: `${tid('chat-message')},${tid('user-message')},${tid('assistant-message')}`,
};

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
const SWARM_SLOTS: readonly HostSlotId[] = ['swarmRoot', 'swarmSidebar', 'swarmBoard'];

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

export class HostAdapter {
  private readonly doc: Document;
  private readonly cache = new Map<HostSlotId, WeakRef<HTMLElement>>();

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const hit = this.cache.get(slot)?.deref();
    if (hit?.isConnected) return hit;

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

  /**
   * Measures live viewport bounds of Zone A (Canvas Well: `conversationViewport` +
   * `auxiliaryBar`), supporting single-rect or L-shaped multi-rect unions, sampling
   * the native inset corner radius, and detecting whether `composer` floats over the well.
   * Returns `null` when no visible Zone A slots resolve so callers cleanly fall back
   * to a full-window Zone B plane.
   */
  measureZoneABounds(): ZoneABounds | null {
    try {
      const candidates: HTMLElement[] = [];
      const viewport = this.getSlot('conversationViewport');
      if (viewport) candidates.push(viewport);
      const aux = this.getSlot('auxiliaryBar');
      if (aux && aux !== viewport) candidates.push(aux);

      const visible: Array<{ el: HTMLElement; rect: BoxRect; style: CSSStyleDeclaration | null }> = [];
      for (const el of candidates) {
        const style = this.safeComputedStyle(el);
        if (!isElementVisible(el, style)) continue;
        const rect = safeRect(el);
        if (!rect) continue;
        visible.push({ el, rect, style });
      }

      if (visible.length === 0) return null;

      const wellElements = visible.map((v) => v.el);
      let rects: BoxRect[];
      if (visible.length === 1) {
        rects = [visible[0].rect];
      } else {
        const a = visible[0].rect;
        const b = visible[1].rect;
        if (rectContains(a, b)) {
          rects = [a];
        } else if (rectContains(b, a)) {
          rects = [b];
        } else {
          rects = [a, b];
        }
      }

      // Sample native inset corner radius from visible well elements
      let maxPositiveRadius = -1;
      let sawExplicitZero = false;
      for (const entry of visible) {
        for (const v of parseRadiusValues(entry.style)) {
          if (v === 0) sawExplicitZero = true;
          else if (v > 0 && v <= 32 && v > maxPositiveRadius) maxPositiveRadius = v;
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
        insetRadiusPx,
        composerFloatsOverWell,
        wellElements,
      };
    } catch {
      return null;
    }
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
