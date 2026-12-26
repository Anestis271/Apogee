import { parsePxValue, queryAllIsolated, runIsolated, safeRect } from './color-utils';
import type { HostAdapterContext } from './context';
import {
  BROWSER_HOLE_ACTIVE_SEL,
  CHANGED_FILE_ACTION_SEL,
  CHANGED_FILE_NAME_SEL,
  CHANGED_FILE_ROW_SEL,
  DEFAULT_ROW_HOVER_FADE_END_PX,
  DEFAULT_ROW_SHORTCUT_FADE_END_PX,
  DEFAULT_SWARM_HEADER_GAP_PX,
  DEFAULT_SWARM_MAIN_PAD_BOTTOM_PX,
  LOCAL_SUBPANEL_SCHEME_RE,
  OWNED,
  ROW_FADE_ACTIONS_SEL,
  ROW_FADE_ROW_SEL,
  ROW_FADE_SHORTCUT_SEL,
  ROW_FADE_TITLE_TEXT_SEL,
  ROW_FADE_TITLE_WRAP_SEL,
  ROW_MASK_OVERLAY_SEL,
  SHEET_SEL,
  SIDEBAR_ACCENT_SEL,
  SIDEBAR_BG_PATCH_SEL,
  SIDEBAR_EXPLICIT_CONTAINER_SEL,
  SIDEBAR_MODIFIER_HELD_ATTR,
  SIDEBAR_MODIFIER_SCOPE_SEL,
  SIDEBAR_NAV_SEL,
  SIDEBAR_SCOPE_ROOT_SEL,
  SIDEBAR_SPLIT_SEL,
  SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL,
  SIDEBAR_STICKY_HEADER_SEL,
  SUBPANEL_IFRAME_SEL,
  SWARM_BOARD_SEL,
  SWARM_HEADER_CLIP_PANE_SEL,
  SWARM_HEADER_SEL,
  SWARM_HIVE_MAX_GLASS_CELLS,
  SWARM_HIVE_MIN_GLASS_RADIUS_PX,
  SWARM_HIVE_STAGE_SEL,
  SWARM_MAIN_SEL,
  SWARM_TAB_PANE_SEL,
  SWARM_TOOLBAR_CLIP_FEED_SEL,
  SWARM_TOOLBAR_SEL,
} from './selectors';
import type {
  SidebarAccentTargets,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SidebarStickyMutationKind,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
  SwarmHiveStageDescriptor,
  SwarmStickyClipTargets,
  SwarmToolbarDescriptor,
} from './types';

function isAbsoluteOverlay(ctx: HostAdapterContext, el: HTMLElement): boolean {
  if (el.classList.contains('absolute')) return true;
  if (el.style.position === 'absolute') return true;
  return ctx.safeComputedStyle(el)?.position === 'absolute';
}

function hasBgGradientMask(el: HTMLElement): boolean {
  const bg = el.style.background || el.style.backgroundImage || '';
  if (/linear-gradient\s*\(/i.test(bg)) return true;
  const rawStyle = el.getAttribute('style') ?? '';
  if (/background(?:-image)?\s*:[^;]*linear-gradient\s*\(/i.test(rawStyle)) return true;
  return el.classList.contains('bg-gradient-to-r') || el.classList.contains('bg-linear-to-r');
}

function findChangedFileRowOverlay(ctx: HostAdapterContext, row: HTMLElement): HTMLElement | null {
  // 1. Button-anchored match: `[data-testid="vcs-file-action"]` inside an absolute/gradient overlay.
  for (const btn of row.querySelectorAll<HTMLElement>(CHANGED_FILE_ACTION_SEL)) {
    if (!btn.isConnected || btn.closest(OWNED)) continue;
    if (btn.closest(CHANGED_FILE_ROW_SEL) !== row) continue;
    let cur = btn.parentElement;
    for (let depth = 0; depth < 2 && cur && cur !== row; depth += 1) {
      if (cur.closest(OWNED)) break;
      if (
        cur.tagName === 'DIV' &&
        !cur.matches(CHANGED_FILE_NAME_SEL) &&
        cur.querySelector(CHANGED_FILE_NAME_SEL) === null &&
        (isAbsoluteOverlay(ctx, cur) ||
          hasBgGradientMask(cur) ||
          cur.classList.contains('right-full'))
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
  }

  // 2. Empty hover-action wrapper (e.g. `agentEdits` view renders an empty `pl-3` absolute div
  //    with `linear-gradient(to right, transparent 0%, var(--background) 25%)`).
  for (const el of row.querySelectorAll<HTMLElement>('div')) {
    if (!el.isConnected || el.closest(OWNED)) continue;
    if (el.closest(CHANGED_FILE_ROW_SEL) !== row) continue;
    if (el.matches(CHANGED_FILE_NAME_SEL) || el.querySelector(CHANGED_FILE_NAME_SEL) !== null) {
      continue;
    }
    if (!isAbsoluteOverlay(ctx, el)) continue;
    if (
      hasBgGradientMask(el) ||
      (el.classList.contains('right-full') &&
        (el.classList.contains('group-hover/file-title:visible') ||
          el.classList.contains('can-hover:invisible') ||
          el.classList.contains('group-focus-within/file-title:visible')))
    ) {
      return el;
    }
  }
  return null;
}

function isDisplayHiddenUpTo(
  ctx: HostAdapterContext,
  el: HTMLElement,
  stopAt: HTMLElement
): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== stopAt) {
    if (cur.hidden || cur.style.display === 'none') return true;
    if (ctx.safeComputedStyle(cur)?.display === 'none') return true;
    cur = cur.parentElement;
  }
  return false;
}

function findChangedFileRowFadeTargets(
  ctx: HostAdapterContext,
  row: HTMLElement,
  overlay: HTMLElement
): HTMLElement[] {
  const directChildren = Array.from(row.children).filter(
    (c): c is HTMLElement =>
      c instanceof HTMLElement &&
      !c.closest(OWNED) &&
      c !== overlay &&
      !c.contains(overlay) &&
      !isDisplayHiddenUpTo(ctx, c, row)
  );
  if (directChildren.length === 0) return [];

  const nameIdx = directChildren.findIndex(
    (c) => c.matches(CHANGED_FILE_NAME_SEL) || c.querySelector(CHANGED_FILE_NAME_SEL) !== null
  );
  if (nameIdx >= 0) {
    return directChildren.slice(nameIdx);
  }
  return directChildren.filter(
    (c) =>
      c.tagName !== 'SVG' &&
      (c.matches('.truncate,.flex-1') || c.querySelector('.truncate') !== null)
  );
}

function measureChangedFileAnchorLeft(
  ctx: HostAdapterContext,
  overlay: HTMLElement,
  buttons: readonly HTMLElement[]
): number | null {
  let minLeft = Infinity;
  for (const btn of buttons) {
    const r = safeRect(btn);
    if (r && r.left < minLeft) {
      minLeft = r.left;
    }
  }
  if (Number.isFinite(minLeft)) return minLeft;
  const r = safeRect(overlay);
  if (!r) return null;
  const pad = parsePxValue(ctx.safeComputedStyle(overlay)?.paddingLeft);
  return r.left + (pad !== null && pad > 0 ? pad : 0);
}

function findOwnRowPart(row: HTMLElement, selector: string): HTMLElement | null {
  for (const el of row.querySelectorAll<HTMLElement>(selector)) {
    if (el.closest(OWNED)) continue;
    if (el.closest(ROW_FADE_ROW_SEL) !== row) continue;
    return el;
  }
  return null;
}

function findRowTitleElement(
  row: HTMLElement,
  actions: HTMLElement | null,
  badge: HTMLElement | null
): HTMLElement | null {
  const isOverlayBranch = (el: HTMLElement): boolean =>
    (actions !== null && (el === actions || el.contains(actions))) ||
    (badge !== null && (el === badge || el.contains(badge)));
  const children = Array.from(row.children).filter(
    (c): c is HTMLElement =>
      c instanceof HTMLElement && c.tagName === 'DIV' && !c.closest(OWNED) && !isOverlayBranch(c)
  );
  for (const child of children) {
    if (child.matches(ROW_FADE_TITLE_WRAP_SEL)) return child;
  }
  for (const child of children) {
    if (child.matches(ROW_FADE_TITLE_TEXT_SEL) || child.querySelector(ROW_FADE_TITLE_TEXT_SEL)) {
      return child;
    }
  }
  return null;
}

function measureRowFadeAnchorLeft(
  ctx: HostAdapterContext,
  container: HTMLElement,
  innerSel: string
): number | null {
  const inner = container.querySelector<HTMLElement>(innerSel);
  if (inner) {
    const r = safeRect(inner);
    if (r) return r.left;
  }
  const r = safeRect(container);
  if (!r) return null;
  const pad = parsePxValue(ctx.safeComputedStyle(container)?.paddingLeft);
  return r.left + (pad !== null && pad > 0 ? pad : 0);
}

export function collectSidebarAccentHighlights(ctx: HostAdapterContext): SidebarAccentTargets {
  const accents = new Set<HTMLElement>();
  const rowMasks = new Set<HTMLElement>();
  queryAllIsolated(ctx, ctx.doc, SIDEBAR_ACCENT_SEL, (el) => {
    if (el.closest(OWNED)) return;
    if (!ctx.isVisibleInTree(el)) return;
    accents.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, ROW_MASK_OVERLAY_SEL, (el) => {
    if (el.closest(OWNED) || !el.isConnected) return;
    rowMasks.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, CHANGED_FILE_ROW_SEL, (row) => {
    if (!row.isConnected || row.closest(OWNED) || row.closest(BROWSER_HOLE_ACTIVE_SEL)) {
      return;
    }
    const overlay = findChangedFileRowOverlay(ctx, row);
    if (overlay && overlay.isConnected && !overlay.closest(OWNED)) {
      rowMasks.add(overlay);
    }
  });
  return {
    accents: Array.from(accents),
    rowMasks: Array.from(rowMasks),
  };
}

export function collectSidebarRowFades(ctx: HostAdapterContext): SidebarRowFadeDescriptor[] {
  const out: SidebarRowFadeDescriptor[] = [];
  queryAllIsolated(ctx, ctx.doc, ROW_FADE_ROW_SEL, (row) => {
    if (!row.isConnected || row.closest(OWNED)) return;
    const actions = findOwnRowPart(row, ROW_FADE_ACTIONS_SEL);
    const badge = findOwnRowPart(row, ROW_FADE_SHORTCUT_SEL);
    if (!actions && !badge) return;
    const titleEl = findRowTitleElement(row, actions, badge);
    if (!titleEl) return;

    const titleRect = safeRect(titleEl);
    const titleRight = titleRect ? titleRect.left + titleRect.width : null;

    let hoverFadeEndPx = 0;
    if (actions) {
      const anchorLeft = measureRowFadeAnchorLeft(ctx, actions, 'button');
      hoverFadeEndPx =
        titleRight !== null && anchorLeft !== null
          ? Math.max(0, Math.ceil(titleRight - anchorLeft) + 2)
          : DEFAULT_ROW_HOVER_FADE_END_PX;
    }

    let shortcutFadeEndPx = 0;
    if (badge) {
      const anchorLeft = measureRowFadeAnchorLeft(ctx, badge, 'kbd');
      shortcutFadeEndPx =
        titleRight !== null && anchorLeft !== null
          ? Math.max(0, Math.ceil(titleRight - anchorLeft) + 2)
          : DEFAULT_ROW_SHORTCUT_FADE_END_PX;
    }

    out.push({
      row,
      titleEl,
      hoverFadeEndPx: Number.isFinite(hoverFadeEndPx) ? hoverFadeEndPx : 0,
      hasShortcut: badge !== null,
      shortcutFadeEndPx: Number.isFinite(shortcutFadeEndPx) ? shortcutFadeEndPx : 0,
    });
  });

  queryAllIsolated(ctx, ctx.doc, CHANGED_FILE_ROW_SEL, (row) => {
    if (!row.isConnected || row.closest(OWNED) || row.closest(BROWSER_HOLE_ACTIVE_SEL)) {
      return;
    }
    const overlay = findChangedFileRowOverlay(ctx, row);
    if (!overlay) return;

    const actionButtons = Array.from(
      overlay.querySelectorAll<HTMLElement>(`${CHANGED_FILE_ACTION_SEL},button`)
    ).filter(
      (btn) =>
        btn.isConnected &&
        !btn.closest(OWNED) &&
        btn.closest(CHANGED_FILE_ROW_SEL) === row &&
        !isDisplayHiddenUpTo(ctx, btn, row)
    );
    // Empty hover-action wrapper (e.g. Review `agentEdits` view): background mask is cleared
    // via `rowMasks`, and text/path stays 100% un-faded because no buttons appear on hover.
    if (actionButtons.length === 0) return;

    const targets = findChangedFileRowFadeTargets(ctx, row, overlay);
    if (targets.length === 0) return;

    const anchorLeft = measureChangedFileAnchorLeft(ctx, overlay, actionButtons);
    let measuredAnyTarget = false;
    const rowDescriptors: SidebarRowFadeDescriptor[] = [];

    if (anchorLeft !== null) {
      for (const targetEl of targets) {
        const rect = safeRect(targetEl);
        if (!rect) continue;
        measuredAnyTarget = true;
        const targetRight = rect.left + rect.width;
        if (targetRight > anchorLeft) {
          const hoverFadeEndPx = Math.max(0, Math.ceil(targetRight - anchorLeft) + 2);
          rowDescriptors.push({
            row,
            titleEl: targetEl,
            hoverFadeEndPx: Number.isFinite(hoverFadeEndPx) ? hoverFadeEndPx : 0,
            hasShortcut: false,
            shortcutFadeEndPx: 0,
            fadeOnFocusWithin: true,
          });
        }
      }
    }

    if (anchorLeft === null || !measuredAnyTarget) {
      const fallbackEl =
        targets.find((el) => el.classList.contains('flex-1')) ?? targets[targets.length - 1];
      if (fallbackEl) {
        rowDescriptors.push({
          row,
          titleEl: fallbackEl,
          hoverFadeEndPx: DEFAULT_ROW_HOVER_FADE_END_PX,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        });
      }
    }

    for (const desc of rowDescriptors) {
      out.push(desc);
    }
  });
  return out;
}

export function getSidebarModifierHeldAttribute(): string {
  return SIDEBAR_MODIFIER_HELD_ATTR;
}

export function isSidebarModifierHeld(el: Element | null | undefined): boolean {
  return el instanceof HTMLElement && el.getAttribute(SIDEBAR_MODIFIER_HELD_ATTR) === 'true';
}

export function collectSidebarModifierScopes(ctx: HostAdapterContext): SidebarModifierScope[] {
  const out: SidebarModifierScope[] = [];
  queryAllIsolated(ctx, ctx.doc, SIDEBAR_MODIFIER_SCOPE_SEL, (el) => {
    if (el.closest(OWNED)) return;
    out.push({ element: el, held: isSidebarModifierHeld(el) });
  });
  return out;
}

export function getSidebarModifierObservationRoot(ctx: HostAdapterContext): HTMLElement | null {
  const leftPane = ctx.findLeftSidebarPane();
  if (leftPane && leftPane.isConnected) return leftPane;
  const slot = ctx.getSlot('sidebar');
  return slot && !slot.closest(OWNED) ? slot : null;
}

const INLINE_STICKY_POS = new Set(['sticky', '-webkit-sticky']);

export function isExcludedSidebarStickyContainer(el: HTMLElement): boolean {
  if (!el.isConnected) return true;
  return el.closest(SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL) !== null;
}

/**
 * Resolves an eligible sidebar sticky scope element from a candidate matching
 * `SIDEBAR_SCOPE_ROOT_SEL`, enforcing all exclusion boundaries (owned, browser holes,
 * `.agy-sheet`, dialogs, Settings modal, and any `.agy-sheet` ancestor).
 */
export function resolveEligibleSidebarScopeTarget(scopeEl: HTMLElement): HTMLElement | null {
  if (!scopeEl.isConnected) return null;
  if (scopeEl.matches(SIDEBAR_SPLIT_SEL)) {
    if (scopeEl.closest(OWNED) !== null) return null;
    if (scopeEl.closest(SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL) !== null) return null;
    const first = scopeEl.firstElementChild;
    if (!(first instanceof HTMLElement)) return null;
    if (isExcludedSidebarStickyContainer(first)) return null;
    if (first.querySelector(SHEET_SEL) !== null) return null;
    return first;
  }
  if (isExcludedSidebarStickyContainer(scopeEl)) return null;
  if (scopeEl.querySelector(SHEET_SEL) !== null) return null;
  return scopeEl;
}

function isSidebarScopeRootElement(el: HTMLElement): boolean {
  if (el.matches(SIDEBAR_NAV_SEL) || el.matches(SIDEBAR_EXPLICIT_CONTAINER_SEL)) {
    return true;
  }
  const parent = el.parentElement;
  return Boolean(
    parent &&
      parent.matches(SIDEBAR_SPLIT_SEL) &&
      parent.closest(OWNED) === null &&
      parent.firstElementChild === el
  );
}

/**
 * Returns every deduplicated non-owned sidebar container outside Region B (`.agy-sheet`),
 * modal dialogs, and Settings modals — covering both docked `[data-testid="sidebar-split"]`
 * left panes AND collapsed peek/floating sidebar drawers (`SIDEBAR_NAV_SEL` / explicit sidebar
 * containers). Never returns `[data-testid="sidebar-split"]` itself or any `.agy-sheet` ancestor.
 */
export function collectSidebarStickyScopes(ctx: HostAdapterContext): HTMLElement[] {
  const raw = new Set<HTMLElement>();

  queryAllIsolated(ctx, ctx.doc, SIDEBAR_SCOPE_ROOT_SEL, (scopeEl) => {
    const target = resolveEligibleSidebarScopeTarget(scopeEl);
    if (target) raw.add(target);
  });

  const list = Array.from(raw);
  return list.filter((el) => !list.some((other) => other !== el && other.contains(el)));
}

export function isInsideSidebarStickyScope(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest(SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL) !== null) return false;
  const nav = el.closest<HTMLElement>(SIDEBAR_NAV_SEL);
  if (nav && !isExcludedSidebarStickyContainer(nav) && nav.querySelector(SHEET_SEL) === null) {
    return true;
  }
  const explicit = el.closest<HTMLElement>(SIDEBAR_EXPLICIT_CONTAINER_SEL);
  if (
    explicit &&
    !isExcludedSidebarStickyContainer(explicit) &&
    explicit.querySelector(SHEET_SEL) === null
  ) {
    return true;
  }
  const split = el.closest<HTMLElement>(SIDEBAR_SPLIT_SEL);
  if (split && split.closest(OWNED) === null) {
    const first = split.firstElementChild;
    if (
      first instanceof HTMLElement &&
      !isExcludedSidebarStickyContainer(first) &&
      first.querySelector(SHEET_SEL) === null &&
      (el === first || first.contains(el))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Shared SSOT sticky-header predicate used by both full `collectSidebarStickyHeaders()`
 * (`allowComputedStyle: true`) and zero-reflow fast-path / attribute observers
 * (`allowComputedStyle: false`).
 */
export function isStickySidebarHeaderElement(
  ctx: HostAdapterContext,
  el: HTMLElement,
  allowComputedStyle: boolean
): boolean {
  if (!el.isConnected) return false;
  if (el.closest(SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL) !== null) return false;
  if (isSidebarScopeRootElement(el)) return false;
  if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL) !== null) return false;
  if (el.getAttribute('data-apogee-sidebar-sticky-clear') === '1') {
    return true;
  }
  const inlinePos = el.style.position.trim().toLowerCase();
  if (INLINE_STICKY_POS.has(inlinePos)) {
    return true;
  }
  const hasStickyClass = el.classList.contains('sticky');
  if (inlinePos.length > 0) {
    if (!allowComputedStyle) return false;
    const st = ctx.safeComputedStyle(el);
    const compPos = st?.position?.trim().toLowerCase() ?? '';
    return INLINE_STICKY_POS.has(compPos);
  }
  if (!allowComputedStyle) {
    return hasStickyClass;
  }
  const st = ctx.safeComputedStyle(el);
  const compPos = st?.position?.trim().toLowerCase() ?? '';
  if (INLINE_STICKY_POS.has(compPos)) {
    return true;
  }
  // Cold-start / unloaded-stylesheet resilience: Tailwind `.sticky` when computed style has not
  // explicitly overridden `position` to another positioned mode (`relative` / `absolute` / `fixed`).
  if (hasStickyClass && (!compPos || compPos === 'static')) {
    return true;
  }
  return false;
}

export function getSidebarStickyObservationRoots(ctx: HostAdapterContext): HTMLElement[] {
  return collectSidebarStickyScopes(ctx);
}

export function classifySidebarStickyMutationTarget(
  ctx: HostAdapterContext,
  el: HTMLElement
): SidebarStickyMutationKind {
  let result: SidebarStickyMutationKind = 'ignore';
  runIsolated(ctx, () => {
    if (!el.isConnected || el.getAttribute('data-apogee-sidebar-sticky-clear') === '1') return;
    if (!isInsideSidebarStickyScope(el)) return;
    if (isStickySidebarHeaderElement(ctx, el, false)) {
      result = 'sticky';
      return;
    }
    if (
      !isSidebarScopeRootElement(el) &&
      !el.matches(SIDEBAR_ACCENT_SEL) &&
      el.closest(SIDEBAR_ACCENT_SEL) === null &&
      el.matches(SIDEBAR_BG_PATCH_SEL)
    ) {
      result = 'candidate';
    }
  });
  return result;
}

export function hasSidebarContainerMutation(
  ctx: HostAdapterContext,
  records: readonly MutationRecord[]
): boolean {
  let found = false;
  for (let r = 0; r < records.length && !found; r += 1) {
    const rec = records[r];
    if (!rec || rec.type !== 'childList' || rec.addedNodes.length === 0) continue;
    for (let i = 0; i < rec.addedNodes.length && !found; i += 1) {
      runIsolated(ctx, () => {
        const node = rec.addedNodes[i];
        if (!(node instanceof HTMLElement)) return;
        if (!node.isConnected || node.closest(SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL) !== null) {
          return;
        }
        if (
          node.matches(SIDEBAR_SCOPE_ROOT_SEL) &&
          resolveEligibleSidebarScopeTarget(node) !== null
        ) {
          found = true;
          return;
        }
        for (const candidate of node.querySelectorAll<HTMLElement>(SIDEBAR_SCOPE_ROOT_SEL)) {
          if (resolveEligibleSidebarScopeTarget(candidate) !== null) {
            found = true;
            return;
          }
        }
      });
    }
  }
  return found;
}

export function collectSidebarStickyHeaders(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const scopes = collectSidebarStickyScopes(ctx);
  if (scopes.length === 0) return [];
  for (const scope of scopes) {
    queryAllIsolated(ctx, scope, SIDEBAR_STICKY_HEADER_SEL, (el) => {
      if (isStickySidebarHeaderElement(ctx, el, true)) {
        out.add(el);
      }
    });
  }
  return Array.from(out);
}

export function collectSwarmStickyClipTargets(ctx: HostAdapterContext): SwarmStickyClipTargets {
  const headerClipTargets: HTMLElement[] = [];
  const toolbarClipTargets: HTMLElement[] = [];
  const tabPanes: HTMLElement[] = [];
  let headerGapPx = DEFAULT_SWARM_HEADER_GAP_PX;
  let mainPaddingBottomPx = DEFAULT_SWARM_MAIN_PAD_BOTTOM_PX;
  let headerEl: HTMLElement | null = null;
  queryAllIsolated(ctx, ctx.doc, SWARM_HEADER_SEL, (el) => {
    if (headerEl !== null || !el.isConnected || el.closest(OWNED)) return;
    headerEl = el;
  });
  queryAllIsolated(ctx, ctx.doc, SWARM_HEADER_CLIP_PANE_SEL, (el) => {
    if (el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) return;
    headerClipTargets.push(el);
  });
  queryAllIsolated(ctx, ctx.doc, SWARM_TOOLBAR_CLIP_FEED_SEL, (el) => {
    if (el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) return;
    toolbarClipTargets.push(el);
  });
  queryAllIsolated(ctx, ctx.doc, SWARM_TAB_PANE_SEL, (el) => {
    if (!el.isConnected || el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) return;
    tabPanes.push(el);
  });
  runIsolated(ctx, () => {
    const anchor = headerClipTargets[0] ?? toolbarClipTargets[0] ?? null;
    const main =
      anchor?.closest<HTMLElement>(SWARM_MAIN_SEL) ??
      ctx.doc.querySelector<HTMLElement>(`${SWARM_BOARD_SEL} > ${SWARM_MAIN_SEL}`) ??
      null;
    if (main) {
      const st = ctx.safeComputedStyle(main);
      const padTop = Number.parseFloat(st?.paddingTop ?? '');
      if (Number.isFinite(padTop) && padTop >= 0) {
        headerGapPx = padTop;
      }
      const padBottom = Number.parseFloat(st?.paddingBottom ?? '');
      if (Number.isFinite(padBottom) && padBottom >= 0) {
        mainPaddingBottomPx = padBottom;
      }
    }
  });
  return {
    headerClipTargets,
    toolbarClipTargets,
    headerGapPx,
    headerEl,
    mainPaddingBottomPx,
    tabPanes,
  };
}

export function collectSwarmToolbars(ctx: HostAdapterContext): SwarmToolbarDescriptor[] {
  const out: SwarmToolbarDescriptor[] = [];
  queryAllIsolated(ctx, ctx.doc, SWARM_TOOLBAR_SEL, (el) => {
    if (!el.isConnected || el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) return;
    out.push({ element: el, stuck: el.classList.contains('stuck') });
  });
  return out;
}

export function collectSwarmHiveStages(ctx: HostAdapterContext): SwarmHiveStageDescriptor[] {
  const out: SwarmHiveStageDescriptor[] = [];
  const coordPairRe = /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g;

  const parseHexFromPath = (
    d: string
  ): { cx: number; cy: number; circumradius: number; width: number; height: number } | null => {
    if (!d) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let count = 0;
    coordPairRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = coordPairRe.exec(d)) !== null) {
      const x = Number.parseFloat(m[1]);
      const y = Number.parseFloat(m[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count += 1;
    }
    if (count < 6) return null;
    const width = maxX - minX;
    const height = maxY - minY;
    if (width < 12 || height < 10) return null;
    return {
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
      circumradius: width * 0.5,
      width,
      height,
    };
  };

  const parseProgress = (progEl: SVGElement | null): number => {
    if (!progEl) return 0;
    const raw = progEl.getAttribute('stroke-dasharray') ?? '';
    const first = Number.parseFloat(raw.trim().split(/[\s,]+/)[0] ?? '');
    if (!Number.isFinite(first)) return 0;
    return Math.max(0, Math.min(1, first));
  };

  queryAllIsolated(ctx, ctx.doc, SWARM_HIVE_STAGE_SEL, (stageEl) => {
    if (!stageEl.isConnected || stageEl.closest(OWNED) || !stageEl.closest(SWARM_BOARD_SEL)) {
      return;
    }
    if (!ctx.isVisibleInTree(stageEl, 8, false, true)) return;
    const rootEl = stageEl.closest<HTMLElement>('.hv');
    const svgEl = stageEl.querySelector<SVGElement>(':scope > svg.hv-svg, :scope > .hv-svg');
    if (!rootEl || !svgEl) return;

    const viewEl = stageEl.closest<HTMLElement>('.hv-view');
    const beesEl = stageEl.querySelector<HTMLElement>(':scope > .hv-bees');
    const selRingEl = svgEl.querySelector<SVGElement>('path.hv-selring, .hv-selring');

    const rawSize = rootEl.getAttribute('data-size') ?? 'full';
    const sizeMode: 'full' | 'mid' | 'tiny' =
      rawSize === 'tiny' ? 'tiny' : rawSize === 'mid' ? 'mid' : 'full';

    const vbParts = (svgEl.getAttribute('viewBox') ?? '')
      .trim()
      .split(/[\s,]+/)
      .map((v) => Number.parseFloat(v));
    const stageWidth =
      vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0
        ? vbParts[2]
        : Number.parseFloat(stageEl.style.width) || stageEl.offsetWidth || 0;
    const stageHeight =
      vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0
        ? vbParts[3]
        : Number.parseFloat(stageEl.style.height) || stageEl.offsetHeight || 0;

    const cells: SwarmHiveCellDescriptor[] = [];
    let minRadius = Infinity;
    for (const cellEl of svgEl.querySelectorAll<SVGElement>('path.hv-cell[data-c]')) {
      const cellKey = cellEl.getAttribute('data-c') ?? '';
      if (!cellKey) continue;
      const geom = parseHexFromPath(cellEl.getAttribute('d') ?? '');
      if (!geom) continue;
      const nextSib = cellEl.nextElementSibling;
      const progEl =
        nextSib instanceof SVGElement && nextSib.classList.contains('hv-prog') ? nextSib : null;
      const progress = parseProgress(progEl);
      const status: SwarmHiveCellDescriptor['status'] = cellEl.classList.contains('bad')
        ? 'bad'
        : cellEl.classList.contains('warn')
          ? 'warn'
          : cellEl.classList.contains('busy')
            ? 'busy'
            : cellEl.classList.contains('full')
              ? 'full'
              : 'default';
      if (geom.circumradius < minRadius) minRadius = geom.circumradius;
      cells.push({
        cellKey,
        cellEl,
        progEl,
        cx: geom.cx,
        cy: geom.cy,
        circumradius: geom.circumradius,
        width: geom.width,
        height: geom.height,
        progress,
        status,
        selected: cellEl.classList.contains('sel'),
      });
    }

    const eligible =
      sizeMode !== 'tiny' &&
      cells.length > 0 &&
      cells.length <= SWARM_HIVE_MAX_GLASS_CELLS &&
      minRadius >= SWARM_HIVE_MIN_GLASS_RADIUS_PX;

    out.push({
      rootEl,
      viewEl,
      stageEl,
      svgEl,
      beesEl,
      selRingEl,
      stageWidth,
      stageHeight,
      sizeMode,
      eligible,
      cells,
    });
  });
  return out;
}

export function collectSubPanelIframes(ctx: HostAdapterContext): SubPanelIframeTarget[] {
  const out: SubPanelIframeTarget[] = [];
  const seen = new Set<HTMLIFrameElement>();
  queryAllIsolated(ctx, ctx.doc, SUBPANEL_IFRAME_SEL, (iframeEl) => {
    const iframe = iframeEl as HTMLIFrameElement;
    if (seen.has(iframe) || !iframe.isConnected || iframe.closest(OWNED)) return;
    const src = (iframe.getAttribute('src') ?? iframe.src ?? '').trim();
    if (!LOCAL_SUBPANEL_SCHEME_RE.test(src)) return;
    if (!ctx.isVisibleInTree(iframe, 8)) return;
    const rect = safeRect(iframe);
    if (!rect || rect.width < 8 || rect.height < 8) return;

    let targetOrigin = '*';
    try {
      const parsed = new URL(src);
      if (parsed.origin && parsed.origin !== 'null') {
        targetOrigin = parsed.origin;
      } else if (parsed.protocol && parsed.host) {
        targetOrigin = `${parsed.protocol}//${parsed.host}`;
      } else {
        const m = /^((?:plugin|vscode-webview|webview):\/\/[^/?#\s]+)/i.exec(src);
        if (m?.[1]) {
          targetOrigin = m[1];
        }
      }
    } catch {
      const m = /^((?:plugin|vscode-webview|webview):\/\/[^/?#\s]+)/i.exec(src);
      targetOrigin = m?.[1] ?? '*';
    }
    seen.add(iframe);
    out.push({ iframe, targetOrigin, rect });
  });
  return out;
}
