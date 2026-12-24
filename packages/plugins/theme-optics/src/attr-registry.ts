import type { SoftGlassTargetDescriptor, SoftGlassTargetRole } from '@apogee/kernel';

/**
 * Centralized attribute stamp registry replacing 38 ad-hoc `stamped*` `Set<HTMLElement>` instances.
 * Guarantees deterministic tracking, idempotent stamping, and zero-residue teardown.
 */
export class AttrStampManager {
  private readonly buckets = new Map<string, Set<HTMLElement>>();

  constructor(private readonly signal: AbortSignal) {}

  bucket(attr: string): Set<HTMLElement> {
    let set = this.buckets.get(attr);
    if (!set) {
      set = new Set<HTMLElement>();
      this.buckets.set(attr, set);
    }
    return set;
  }

  stamp(attr: string, el: HTMLElement, value = '1'): void {
    if (this.signal.aborted) return;
    if (el.getAttribute(attr) !== value) {
      el.setAttribute(attr, value);
    }
    this.bucket(attr).add(el);
  }

  unstamp(attr: string, el: HTMLElement): void {
    el.removeAttribute(attr);
    this.buckets.get(attr)?.delete(el);
  }

  has(attr: string, el: HTMLElement): boolean {
    return this.buckets.get(attr)?.has(el) ?? false;
  }

  sync(attr: string, nextTargets: readonly HTMLElement[], active: boolean): void {
    const tracked = this.bucket(attr);
    if (!active || this.signal.aborted) {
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
  }

  clearAttr(attr: string): void {
    const tracked = this.buckets.get(attr);
    if (!tracked) return;
    for (const el of tracked) {
      el.removeAttribute(attr);
    }
    tracked.clear();
  }

  clearAttrs(attrs: readonly string[]): void {
    for (const attr of attrs) {
      this.clearAttr(attr);
    }
  }
}

export const ATTR_SURFACE = 'data-apogee-surface';
export const ATTR_STAGE_CLEAR = 'data-apogee-stage-clear';
export const ATTR_NO_BG_TRANSITION = 'data-apogee-no-bg-transition';
export const ATTR_SCRIM_CLEAR = 'data-apogee-scrim-clear';
export const ATTR_HOST_WALLPAPER_HIDDEN = 'data-apogee-host-wallpaper-hidden';
export const ATTR_HOST_FROSTED_CLEAR = 'data-apogee-host-frosted-clear';
export const ATTR_HOST_HOME_GLOW_CLEAR = 'data-apogee-host-home-glow-clear';
export const ATTR_REGION_B_SHELL = 'data-apogee-region-b-shell';
export const ATTR_REGION_B_BODY = 'data-apogee-region-b-body';
export const ATTR_SIDE_PANEL_DIVIDER = 'data-apogee-side-panel-divider';
export const ATTR_BACKDROP_UNLOCK = 'data-apogee-backdrop-unlock';
export const ATTR_CONV_VP = 'data-apogee-conv-vp';
export const ATTR_SIDEBAR_ACCENT = 'data-apogee-sidebar-accent';
export const ATTR_ROW_MASK_CLEAR = 'data-apogee-row-mask-clear';
export const ATTR_TERMINAL_TOP_DIVIDER = 'data-apogee-terminal-top-divider';
export const ATTR_SIDEBAR_STICKY_CLEAR = 'data-apogee-sidebar-sticky-clear';
export const ATTR_REVIEW_STICKY_WRAP = 'data-apogee-review-sticky-wrap';
export const ATTR_REVIEW_STICKY_HEADER = 'data-apogee-review-sticky-header';
export const ATTR_REVIEW_STICKY_INNER = 'data-apogee-review-sticky-inner';
export const ATTR_CODE_HEADER = 'data-apogee-code-header';
export const ATTR_CODE_NESTED = 'data-apogee-code-nested';
export const ATTR_TOGGLE_GROUP = 'data-apogee-toggle-group';
export const ATTR_TOOLBAR_CLEAR = 'data-apogee-toolbar-clear';
export const ATTR_FLOATING_WELL = 'data-apogee-floating-well';
export const ATTR_STICKY_BANNER = 'data-apogee-sticky-banner';
export const ATTR_PAGE_STICKY = 'data-apogee-page-sticky';
export const ATTR_PAGE_STICKY_STUCK = 'data-apogee-page-sticky-stuck';
export const ATTR_SPOTLIGHT_STAGE = 'data-apogee-spotlight-stage';
export const ATTR_SPOTLIGHT_BACKDROP = 'data-apogee-spotlight-backdrop';
export const ATTR_SPOTLIGHT_TILE = 'data-apogee-spotlight-tile';
export const ATTR_SPLIT_OVERLAID = 'data-apogee-split-overlaid';
export const ATTR_ROW_FADE_ROW = 'data-apogee-row-mask-host';
export const ATTR_ROW_FADE_TITLE = 'data-apogee-row-title';
export const ATTR_MODIFIER_MIRROR = 'data-apogee-sidebar-modifier-held';
export const ATTR_SWARM_TOOLBAR = 'data-apogee-swarm-toolbar';
export const ATTR_SWARM_TOOLBAR_STUCK = 'data-apogee-swarm-toolbar-stuck';
export const ATTR_SWARM_TAB_PANE = 'data-apogee-swarm-tab-pane';
export const ATTR_TOP_FADE = 'data-apogee-top-fade';
export const ATTR_BOTTOM_FADE = 'data-apogee-bottom-fade';
export const ATTR_COMPOSER_OUTER = 'data-apogee-composer-outer';
export const ATTR_COMPOSER_FROST = 'data-apogee-composer-frost';
export const ATTR_COMPOSER_SNOW = 'data-apogee-composer-snow';
export const ATTR_COMPOSER_SNOW_DISMISS = 'data-apogee-composer-snow-dismiss';
export const ATTR_COMPOSER_CONTEXT_WRAPPER = 'data-apogee-composer-context-wrapper';
export const ATTR_FLOATING_PRESENCE = 'data-apogee-floating-presence';
export const ATTR_SEG_GLIDE = 'data-apogee-seg-glide';
export const ATTR_SEG_READY = 'data-apogee-seg-ready';
export const ATTR_SEG_STATIC = 'data-apogee-seg-static';
export const ATTR_SEG_AUTO_Z = 'data-apogee-seg-auto-z';
export const ATTR_SEG_ACTIVE_ITEM = 'data-apogee-seg-active-item';

export function sameElementList(a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function toggleAttr(el: HTMLElement, attr: string, on: boolean): void {
  if (on) {
    if (el.getAttribute(attr) !== '1') el.setAttribute(attr, '1');
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

export function setStylePropIfChanged(el: HTMLElement, prop: string, value: string): void {
  if (el.style.getPropertyValue(prop) !== value) {
    el.style.setProperty(prop, value);
  }
}

export function setInlinePropIfChanged(el: HTMLElement, prop: string, value: string): void {
  if (!value) {
    if (el.style.getPropertyValue(prop)) el.style.removeProperty(prop);
    return;
  }
  if (el.style.getPropertyValue(prop) !== value) {
    el.style.setProperty(prop, value);
  }
}

export function isFloatingOverlayRole(role: string | null | undefined): boolean {
  return role === 'menu' || role === 'popover' || role === 'dialog';
}

/**
 * Runtime ancestor anti-nesting guard: crosses ShadowRoot boundaries via `root.host`
 * and refuses Soft Glass attachment whenever any ancestor already hosts Soft Glass
 * (strictly permitting DOM-child submenus inside `'menu'` / `'popover'` leaf-plate hosts,
 * whose glass lives on a non-enclosing sibling plate).
 */
export function hasSoftGlassAncestor(
  el: HTMLElement,
  candidateRole?: SoftGlassTargetRole
): boolean {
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

export function hasSoftGlassDescendant(
  el: HTMLElement,
  allowFloatingOverlays = false
): boolean {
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

export function sortTargetsAncestorsFirst(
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

export function isOwnedOnlyChildListMutation(rec: MutationRecord): boolean {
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

export function readResizeEntryBox(
  el: HTMLElement,
  entry: ResizeObserverEntry
): { w: number; h: number } {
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
  if (
    cr &&
    Number.isFinite(cr.width) &&
    Number.isFinite(cr.height) &&
    cr.width > 0 &&
    cr.height > 0
  ) {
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
}

export function measureHostLayoutBox(el: HTMLElement): { w: number; h: number } {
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
}

export function currentViewportWidths(doc: Document): { innerW: number; clientW: number } {
  const view = doc.defaultView ?? window;
  const innerW = Number.isFinite(view?.innerWidth) ? view.innerWidth : 0;
  const clientW = Number.isFinite(doc.documentElement?.clientWidth)
    ? doc.documentElement.clientWidth
    : 0;
  return { innerW, clientW };
}
