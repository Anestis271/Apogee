import type { SurfaceRole } from '@apogee/protocol';
import { isIgnorableStreamingMutationRecord } from './browser-and-terminal';
import {
  hasTruthyAttr,
  parseCssColorAlpha,
  parseFirstCornerPx,
  parsePxValue,
  queryAllIsolated,
  runIsolated,
  safeRect,
} from './color-utils';
import type { HostAdapterContext } from './context';
import { getLayoutObservationRoots } from './geometry-and-theme';
import { getPortalObservationRoots, isDialogClosed } from './glass-and-popups';
import {
  DIALOG_TREE_ANCESTOR_SEL,
  OWNED,
  PLUGINS_TABS_SEL,
  PORTAL_ROOT_SEL,
  SEGMENTED_ALL_CANDIDATE_SEL,
  SEGMENTED_EXCLUDED_ANCESTOR_SEL,
  SEGMENTED_EXCLUDED_CONTAINER_SEL,
  SEGMENTED_EXPLICIT_SEL,
  SEGMENTED_ITEM_TAG_SEL,
} from './selectors';
import type {
  SegmentedControlDescriptor,
  SegmentedControlKind,
  SegmentedControlState,
  SegmentedObservationRoots,
} from './types';

const MIN_SEGMENT_ITEMS = 2;
const MAX_SEGMENT_ITEMS = 12;
const MAX_EXPLICIT_ITEM_HEIGHT_PX = 60;
const MAX_SEMANTIC_PILL_ITEM_HEIGHT_PX = 52;
const MAX_CROSS_AXIS_DRIFT_PX = 6;
const MAX_ROW_HEIGHT_DIFF_PX = 10;
const MIN_PILL_TRACK_RADIUS_PX = 4;

const EXPLICIT_TOGGLE_ATTRS = [
  'aria-pressed',
  'data-pressed',
  'aria-selected',
  'aria-checked',
  'data-checked',
  'aria-current',
  'data-state',
  'data-active',
  'data-selected',
] as const;

function isSegmentItemHidden(ctx: HostAdapterContext, el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  const cs = ctx.safeComputedStyle(el);
  if (!cs) return false;
  return cs.display === 'none' || cs.visibility === 'hidden';
}

function extractSegmentItems(ctx: HostAdapterContext, container: HTMLElement): HTMLElement[] {
  const items: HTMLElement[] = [];
  const children = Array.from(container.children);
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!(child instanceof HTMLElement)) continue;
    if (child.tagName === 'INPUT' || child.closest(OWNED) !== null) continue;
    if (isSegmentItemHidden(ctx, child)) continue;

    if (child.matches(SEGMENTED_ITEM_TAG_SEL)) {
      items.push(child);
      continue;
    }

    // Support single-item wrapper spans/divs/labels (e.g., tooltip trigger wrapping a button).
    if (child.tagName === 'SPAN' || child.tagName === 'DIV' || child.tagName === 'LABEL') {
      const nested = Array.from(child.querySelectorAll<HTMLElement>(SEGMENTED_ITEM_TAG_SEL)).filter(
        (n) => n.closest(OWNED) === null && !isSegmentItemHidden(ctx, n)
      );
      if (nested.length === 1) {
        items.push(nested[0]);
      }
    }
  }
  return items;
}

function hasExplicitToggleSemanticAttr(el: HTMLElement): boolean {
  for (let i = 0; i < EXPLICIT_TOGGLE_ATTRS.length; i += 1) {
    if (el.hasAttribute(EXPLICIT_TOGGLE_ATTRS[i])) return true;
  }
  return false;
}

function isSegmentItemSemanticallyActive(el: HTMLElement): boolean {
  if (el.getAttribute('aria-pressed') === 'true') return true;
  if (hasTruthyAttr(el, 'data-pressed')) return true;
  if (el.getAttribute('aria-selected') === 'true') return true;
  if (el.getAttribute('aria-checked') === 'true') return true;
  if (hasTruthyAttr(el, 'data-checked')) return true;

  const ariaCurrent = el.getAttribute('aria-current')?.trim().toLowerCase();
  if (ariaCurrent === 'page' || ariaCurrent === 'true' || ariaCurrent === 'step') return true;

  const dataState = el.getAttribute('data-state')?.trim().toLowerCase();
  if (dataState === 'on' || dataState === 'active' || dataState === 'checked') return true;

  if (hasTruthyAttr(el, 'data-active') || hasTruthyAttr(el, 'data-selected')) return true;
  return false;
}

function resolveOrientation(container: HTMLElement): 'horizontal' | 'vertical' {
  const dataOrient = container.getAttribute('data-orientation')?.trim().toLowerCase();
  if (dataOrient === 'vertical') return 'vertical';
  const ariaOrient = container.getAttribute('aria-orientation')?.trim().toLowerCase();
  if (ariaOrient === 'vertical') return 'vertical';
  return 'horizontal';
}

function hasVisibleBorderSide(widthRaw: string, styleRaw: string, colorRaw: string): boolean {
  const w = parsePxValue(widthRaw);
  if (w === null || w <= 0) return false;
  if (!styleRaw || styleRaw === 'none' || styleRaw === 'hidden') return false;
  return parseCssColorAlpha(colorRaw) > 0;
}

function hasPillSurfaceAppearance(ctx: HostAdapterContext, el: HTMLElement): boolean {
  const cs = ctx.safeComputedStyle(el);
  if (!cs) return false;
  if (parseCssColorAlpha(cs.backgroundColor) > 0) return true;
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
  if (cs.boxShadow && cs.boxShadow !== 'none') return true;

  // Full 4-sided visible border counts as a pill outline; bottom-only border (underline tab) does NOT.
  const fullBorder =
    hasVisibleBorderSide(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor) &&
    hasVisibleBorderSide(cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor) &&
    hasVisibleBorderSide(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor) &&
    hasVisibleBorderSide(cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor);
  return fullBorder;
}

function hasVisibleTrackSurface(cs: CSSStyleDeclaration): boolean {
  if (parseCssColorAlpha(cs.backgroundColor) > 0) return true;
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
  return (
    hasVisibleBorderSide(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor) ||
    hasVisibleBorderSide(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor)
  );
}

function checkMeasuredItemGeometry(
  items: readonly HTMLElement[],
  axis: 'horizontal' | 'vertical',
  maxItemHeightPx: number
): { valid: boolean; measuredCount: number } {
  let firstTop = 0;
  let firstLeft = 0;
  let firstHeight = 0;
  let measuredCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    const r = safeRect(items[i]);
    if (!r || r.width <= 0 || r.height <= 0) continue;
    if (r.height > maxItemHeightPx) {
      return { valid: false, measuredCount: measuredCount + 1 };
    }
    if (measuredCount === 0) {
      firstTop = r.top;
      firstLeft = r.left;
      firstHeight = r.height;
    } else if (axis === 'horizontal') {
      if (
        Math.abs(r.top - firstTop) > MAX_CROSS_AXIS_DRIFT_PX ||
        Math.abs(r.height - firstHeight) > MAX_ROW_HEIGHT_DIFF_PX
      ) {
        return { valid: false, measuredCount: measuredCount + 1 };
      }
    } else if (Math.abs(r.left - firstLeft) > MAX_CROSS_AXIS_DRIFT_PX) {
      return { valid: false, measuredCount: measuredCount + 1 };
    }
    measuredCount += 1;
  }

  return { valid: true, measuredCount };
}

export function resolveSegmentedControlState(
  ctx: HostAdapterContext,
  container: HTMLElement
): SegmentedControlState | null {
  let result: SegmentedControlState | null = null;
  runIsolated(ctx, () => {
    if (!container.isConnected || container.closest(SEGMENTED_EXCLUDED_ANCESTOR_SEL) !== null) {
      return;
    }
    const items = extractSegmentItems(ctx, container);
    if (items.length < MIN_SEGMENT_ITEMS || items.length > MAX_SEGMENT_ITEMS) {
      return;
    }

    const axis = resolveOrientation(container);
    const activeItems: HTMLElement[] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (isSegmentItemSemanticallyActive(items[i])) {
        activeItems.push(items[i]);
      }
    }

    // Class `.active` fallback strictly for explicit controls / `[role="tablist"]` when zero
    // semantic ARIA/data active states exist (e.g. Swarm `#board` tab strips).
    if (
      activeItems.length === 0 &&
      (container.matches(SEGMENTED_EXPLICIT_SEL) || container.getAttribute('role') === 'tablist')
    ) {
      for (let i = 0; i < items.length; i += 1) {
        if (items[i].classList.contains('active')) {
          activeItems.push(items[i]);
        }
      }
    }

    result = {
      items,
      activeItem: activeItems.length === 1 ? activeItems[0] : null,
      activeCount: activeItems.length,
      axis,
    };
  });
  return result;
}

function classifySegmentedContainer(
  ctx: HostAdapterContext,
  container: HTMLElement,
  state: SegmentedControlState
): SegmentedControlKind | null {
  if (container.matches(SEGMENTED_EXCLUDED_CONTAINER_SEL)) return null;
  if (container.closest(SEGMENTED_EXCLUDED_ANCESTOR_SEL) !== null) return null;

  const dlgAnc = container.closest<HTMLElement>(DIALOG_TREE_ANCESTOR_SEL);
  if (dlgAnc && isDialogClosed(ctx.doc, dlgAnc)) return null;

  const isExplicit = container.matches(SEGMENTED_EXPLICIT_SEL);
  if (isExplicit) {
    const geom = checkMeasuredItemGeometry(state.items, state.axis, MAX_EXPLICIT_ITEM_HEIGHT_PX);
    if (!geom.valid) return null;
    return container.matches(PLUGINS_TABS_SEL) ? 'page-tabs' : 'toggle-group';
  }

  // Tier B: General semantic segmented pill (`[role="tablist"]`, `[role="radiogroup"]`, `[role="group"]`).
  // Strictly exclude sidebar navigation lists, multi-line card grids, underline-only tab strips,
  // and plain action button toolbars.
  if (container.closest('nav[role="navigation"], [role="navigation"].bg-sidebar') !== null) {
    return null;
  }

  const cs = ctx.safeComputedStyle(container);
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return null;

  const geom = checkMeasuredItemGeometry(state.items, state.axis, MAX_SEMANTIC_PILL_ITEM_HEIGHT_PX);
  if (!geom.valid) return null;

  // Require rounded pill track + visible container background or border.
  const trackRad = parseFirstCornerPx(cs.borderRadius) ?? 0;
  if (trackRad < MIN_PILL_TRACK_RADIUS_PX || !hasVisibleTrackSurface(cs)) {
    return null;
  }

  // For `[role="group"]`, require at least 2 items with explicit toggle/selection semantics so
  // icon toolbars (`[ Back | Forward ]`) are never misclassified.
  const role = container.getAttribute('role')?.trim().toLowerCase();
  if (role === 'group') {
    let semanticCount = 0;
    for (let i = 0; i < state.items.length; i += 1) {
      if (hasExplicitToggleSemanticAttr(state.items[i])) semanticCount += 1;
    }
    if (semanticCount < MIN_SEGMENT_ITEMS) return null;
  }

  // When an active item is present and we haven't transferred its fill to `::before` yet, confirm
  // it has pill surface styling (rejecting bare underline-only tabs).
  if (
    state.activeItem !== null &&
    container.getAttribute('data-apogee-seg-ready') !== '1' &&
    !hasPillSurfaceAppearance(ctx, state.activeItem)
  ) {
    return null;
  }

  return 'semantic-pill';
}

export function collectSegmentedControls(ctx: HostAdapterContext): SegmentedControlDescriptor[] {
  const candidates: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  queryAllIsolated(ctx, ctx.doc, SEGMENTED_ALL_CANDIDATE_SEL, (el) => {
    if (seen.has(el) || !el.isConnected) return;
    if (el.closest(SEGMENTED_EXCLUDED_ANCESTOR_SEL) !== null) return;
    seen.add(el);
    candidates.push(el);
  });

  if (candidates.length === 0) return [];

  const acceptedSet = new Set<HTMLElement>();
  const out: SegmentedControlDescriptor[] = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const container = candidates[i];
    runIsolated(ctx, () => {
      // Never nest segmented indicators inside an already-accepted segmented control.
      let anc = container.parentElement;
      while (anc) {
        if (acceptedSet.has(anc)) return;
        anc = anc.parentElement;
      }

      const state = resolveSegmentedControlState(ctx, container);
      if (!state) return;

      const kind = classifySegmentedContainer(ctx, container, state);
      if (!kind) return;

      acceptedSet.add(container);
      out.push({ container, kind, state });
    });
  }

  return out;
}

export function getSegmentedObservationRoots(
  ctx: HostAdapterContext,
  surfaceRole: SurfaceRole = 'primary'
): SegmentedObservationRoots {
  if (surfaceRole === 'sub-panel') {
    return {
      subtreeRoots: ctx.doc.body ? [ctx.doc.body] : [],
      directChildRoots: [],
    };
  }

  const subtreeSet = new Set<HTMLElement>();
  runIsolated(ctx, () => {
    for (const el of getLayoutObservationRoots(ctx)) {
      if (el.isConnected && el.closest(OWNED) === null) subtreeSet.add(el);
    }
    for (const el of getPortalObservationRoots(ctx)) {
      if (el.isConnected && el.closest(OWNED) === null) subtreeSet.add(el);
    }
  });

  const subtreeList = Array.from(subtreeSet);
  const subtreeRoots = subtreeList.filter(
    (el) => !subtreeList.some((other) => other !== el && other.contains(el))
  );

  // Direct childList-only roots catch newly mounted portals inside `#root` or `document.body`
  // even when `Stage = none` (zero streaming subtree overhead).
  const directChildRoots: HTMLElement[] = [];
  runIsolated(ctx, () => {
    const rootEl = ctx.doc.getElementById('root');
    if (rootEl && rootEl.isConnected && !subtreeRoots.some((r) => r === rootEl || r.contains(rootEl))) {
      directChildRoots.push(rootEl);
    }
    if (
      ctx.doc.body &&
      ctx.doc.body.isConnected &&
      !subtreeRoots.some((r) => r === ctx.doc.body || r.contains(ctx.doc.body))
    ) {
      directChildRoots.push(ctx.doc.body);
    }
  });

  return { subtreeRoots, directChildRoots };
}

function nodeTouchesSegmentedOrPortal(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest(OWNED) !== null) return false;
  if (
    node.matches(SEGMENTED_ALL_CANDIDATE_SEL) ||
    node.matches(PORTAL_ROOT_SEL) ||
    node.matches(DIALOG_TREE_ANCESTOR_SEL)
  ) {
    return true;
  }
  return (
    node.querySelector(SEGMENTED_ALL_CANDIDATE_SEL) !== null ||
    node.querySelector(PORTAL_ROOT_SEL) !== null ||
    node.querySelector(DIALOG_TREE_ANCESTOR_SEL) !== null
  );
}

export function hasSegmentedControlMutation(
  ctx: HostAdapterContext,
  records: readonly MutationRecord[]
): boolean {
  for (let i = 0; i < records.length; i += 1) {
    let matched = false;
    runIsolated(ctx, () => {
      const rec = records[i];
      if (!rec) return;
      if (rec.target instanceof Element && rec.target.closest(OWNED) !== null) return;
      if (isIgnorableStreamingMutationRecord(ctx, rec)) return;

      if (rec.type === 'childList') {
        if (
          rec.target instanceof Element &&
          (rec.target.matches(SEGMENTED_ALL_CANDIDATE_SEL) ||
            rec.target.closest(SEGMENTED_ALL_CANDIDATE_SEL) !== null ||
            rec.target.matches(PORTAL_ROOT_SEL))
        ) {
          matched = true;
          return;
        }
        for (let j = 0; j < rec.addedNodes.length; j += 1) {
          if (nodeTouchesSegmentedOrPortal(rec.addedNodes[j])) {
            matched = true;
            return;
          }
        }
        for (let j = 0; j < rec.removedNodes.length; j += 1) {
          if (nodeTouchesSegmentedOrPortal(rec.removedNodes[j])) {
            matched = true;
            return;
          }
        }
      } else if (rec.type === 'attributes' && rec.target instanceof Element) {
        const attr = rec.attributeName;
        if (
          (attr === 'data-open' || attr === 'data-closed' || attr === 'hidden') &&
          (rec.target.matches(DIALOG_TREE_ANCESTOR_SEL) ||
            rec.target.querySelector(SEGMENTED_ALL_CANDIDATE_SEL) !== null)
        ) {
          matched = true;
        }
      }
    });
    if (matched) return true;
  }
  return false;
}
