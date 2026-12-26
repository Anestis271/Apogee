import type { SurfaceRole } from '@apogee/protocol';
import {
  hasTruthyAttr,
  isElementVisible,
  isOpaqueOrNearOpaque,
  queryAllIsolated,
  runIsolated,
  safeRect,
} from './color-utils';
import type { HostAdapterContext } from './context';
import { isDialogClosed } from './glass-and-popups';
import {
  isInsideSidebarStickyScope,
  isStickySidebarHeaderElement,
  resolveEligibleSidebarScopeTarget,
} from './sidebar-and-swarm';
import {
  AUX_SPLIT_SEL,
  AUX_SPLIT_THREE_LAYER_SEL,
  BACKDROP_UNLOCK_SCROLLER_SEL,
  BROWSER_HOLE_ACTIVE_SEL,
  BROWSER_HOLE_ANCESTOR_SIBLING_SEL,
  CANVAS_BACKDROP_STATIC_SEL,
  CODE_BLOCK_EXCLUDED_ANCESTOR_SEL,
  CODE_BLOCK_SURFACE_SEL,
  COMPOSER_CARD_SEL,
  COMPOSER_CONTEXT_BAR_SEL,
  COMPOSER_FLOATING_ANY_SEL,
  COMPOSER_FLOATING_PILL_SEL,
  COMPOSER_FLOATING_PRESENCE_SEL,
  COMPOSER_FLOATING_SHELF_SEL,
  COMPOSER_FLOATING_WRAPPER_SEL,
  COMPOSER_FROST_SEL,
  COMPOSER_OUTER_SEL,
  COMPOSER_SNOW_DISMISS_SEL,
  COMPOSER_SNOW_SEL,
  CONVERSATION_TOP_FADE_VIEWPORT_SEL,
  DIALOG_TREE_ANCESTOR_SEL,
  FASTPICK_OR_QUICK_INPUT_RAW_SEL,
  FILE_VIEWER_RECONNECTING_BANNER_SEL,
  GLASS_PROTECTED_SURFACE_SEL,
  INSET_SHELL_SEL,
  MAIN_BODY_SEL,
  MEDIA_ZOOM_CONTROLS_SEL,
  MODAL_OCCLUDER_SEL,
  OWNED,
  PAGE_GLASS_EXCLUDED_ANCESTOR_SEL,
  PLUGINS_PAGE_MARKER_SEL,
  PLUGINS_SPOTLIGHT_CARD_SEL,
  PLUGINS_SPOTLIGHT_STAGE_SEL,
  PLUGINS_SPOTLIGHT_TILE_SEL,
  PLUGIN_DETAIL_SEL,
  PROJECT_HEADER_SEL,
  PROTECTED_CONTROL_TAGS,
  PROTECTED_SEL,
  REGION_B_BODY_SEL,
  SCRIM_PROTECTED_ANCESTOR_SEL,
  SETTINGS_EXCLUDED_SUBTREE_SEL,
  SETTINGS_GLASS_DIALOG_SEL,
  SETTINGS_MODAL_SEL,
  SHEET_SEL,
  SIDEBAR_ACCENT_SEL,
  SIDEBAR_BG_PATCH_SEL,
  SIDEBAR_SCOPE_ROOT_SEL,
  SIDEBAR_STICKY_FAST_SEL,
  SIDECARS_VIEW_SEL,
  SIDE_PANEL_BODY_SEL,
  SIDE_PANEL_STICKY_HEADER_LOCAL_SEL,
  SIDE_PANEL_STICKY_HEADER_SEL,
  SIDE_PANEL_STICKY_PROTECTED_SEL,
  SPLIT_PANES_TERMINAL_SEL,
  STAGE_BG_UTILITY_SEL,
  STAGE_PROTECTED_OVERLAY_SEL,
  SWARM_SLOTS,
  TILING_PANE_SEL,
  TOGGLE_GROUP_SEL,
  TOOLBAR_CLEAR_SEL,
  TOP_RIGHT_ACTION_BTN_SEL,
  WINDOW_CONTROLS_CHROME_SEL,
} from './selectors';
import type {
  AuxSplitOverlayDescriptor,
  CodeBlockChromeTargets,
  ComposerParts,
  ImmediateStageFastTargets,
  PageScrollViewportDescriptor,
  RegionBBorderTargets,
  SidePanelStickyHeaderTargets,
  SpotlightChromeTargets,
  ViewerChromeTargets,
} from './types';

// ---------------------------------------------------------------------------
// Shared Pure Classification Predicates (Fast-Path & Full-Path SSOT)
// ---------------------------------------------------------------------------

/**
 * Controls whether shared stage classifiers may query `getComputedStyle`.
 * - Full collectors pass `{ allowComputedStyle: true }`.
 * - `collectImmediateStageFastTargets` ALWAYS passes `{ allowComputedStyle: false }` to keep
 *   microtask pre-stamping strictly zero-`getComputedStyle` / zero forced reflow.
 */
export interface StageClassifyOptions {
  readonly allowComputedStyle: boolean;
}

const FAST_PATH_OPTS: StageClassifyOptions = { allowComputedStyle: false };
const FULL_PATH_OPTS: StageClassifyOptions = { allowComputedStyle: true };

function isStageStructurallyProtected(
  el: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement
): boolean {
  if (el === body || el === docEl) return true;
  if (el.closest(OWNED) !== null) return true;
  if (el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return true;
  if (el.closest(STAGE_PROTECTED_OVERLAY_SEL) !== null) return true;
  if (el.closest(GLASS_PROTECTED_SURFACE_SEL) !== null) return true;
  return false;
}

function isStageProtected(el: HTMLElement, body: HTMLElement, docEl: HTMLElement): boolean {
  return isStageStructurallyProtected(el, body, docEl) || PROTECTED_CONTROL_TAGS.has(el.tagName);
}

function isStickyBgElement(el: HTMLElement): boolean {
  return el.classList.contains('sticky') || el.style.position === 'sticky';
}

function isStaticCanvasClearEligible(
  el: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement
): boolean {
  if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) return false;
  if (el.classList.contains('bg-background') && isStickyBgElement(el)) return false;
  return !isStageProtected(el, body, docEl);
}

function isVerticalScrollerEl(
  ctx: HostAdapterContext,
  el: HTMLElement,
  opts: StageClassifyOptions
): boolean {
  if (
    el.classList.contains('overflow-y-auto') ||
    el.classList.contains('overflow-auto') ||
    el.classList.contains('overflow-y-scroll') ||
    el.style.overflowY === 'auto' ||
    el.style.overflowY === 'scroll' ||
    el.style.overflow === 'auto' ||
    el.style.overflow === 'scroll'
  ) {
    return true;
  }
  if (opts.allowComputedStyle) {
    const ovY = ctx.safeComputedStyle(el)?.overflowY;
    return ovY === 'auto' || ovY === 'scroll';
  }
  return false;
}

function findPluginsPageRootsInScope(
  ctx: HostAdapterContext,
  scope: ParentNode,
  body: HTMLElement,
  docEl: HTMLElement
): HTMLElement[] {
  const roots = new Set<HTMLElement>();
  const considerMarker = (marker: HTMLElement) => {
    if (
      !marker.isConnected ||
      marker.closest(OWNED) !== null ||
      marker.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
      marker.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null
    ) {
      return;
    }
    if (marker.matches(PLUGIN_DETAIL_SEL)) {
      if (isStaticCanvasClearEligible(marker, body, docEl)) {
        roots.add(marker);
      }
      return;
    }
    let outermostBg: HTMLElement | null = null;
    let cur: HTMLElement | null = marker.parentElement;
    while (cur && cur !== body && cur !== docEl) {
      if (
        cur.matches(MAIN_BODY_SEL) ||
        cur.matches(SIDE_PANEL_BODY_SEL) ||
        cur.matches(SHEET_SEL)
      ) {
        break;
      }
      if (cur.classList.contains('bg-background') && !isStickyBgElement(cur)) {
        outermostBg = cur;
      }
      cur = cur.parentElement;
    }
    if (outermostBg && isStaticCanvasClearEligible(outermostBg, body, docEl)) {
      roots.add(outermostBg);
    }
  };

  if (scope instanceof HTMLElement) {
    runIsolated(ctx, () => {
      if (scope.matches(PLUGINS_PAGE_MARKER_SEL)) considerMarker(scope);
    });
  }
  queryAllIsolated(ctx, scope, PLUGINS_PAGE_MARKER_SEL, considerMarker);
  return Array.from(roots);
}

function collectPageScrollViewportsForRoots(
  ctx: HostAdapterContext,
  pageRoots: readonly HTMLElement[],
  opts: StageClassifyOptions
): PageScrollViewportDescriptor[] {
  const out: PageScrollViewportDescriptor[] = [];
  const seenScrollers = new Set<HTMLElement>();
  for (const pageRoot of pageRoots) {
    runIsolated(ctx, () => {
      if (
        !pageRoot.isConnected ||
        pageRoot.closest(OWNED) !== null ||
        pageRoot.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
        pageRoot.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null
      ) {
        return;
      }
      for (const child of Array.from(pageRoot.children)) {
        if (
          !(child instanceof HTMLElement) ||
          seenScrollers.has(child) ||
          child.closest(OWNED) !== null ||
          child.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
          child.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null
        ) {
          continue;
        }
        if (!isVerticalScrollerEl(ctx, child, opts)) continue;
        let stickyHeader: HTMLElement | null = null;
        for (const scChild of Array.from(child.children)) {
          if (
            scChild instanceof HTMLElement &&
            scChild.closest(OWNED) === null &&
            scChild.closest(BROWSER_HOLE_ACTIVE_SEL) === null &&
            scChild.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) === null &&
            scChild.classList.contains('bg-background') &&
            (isStickyBgElement(scChild) ||
              (opts.allowComputedStyle && ctx.safeComputedStyle(scChild)?.position === 'sticky'))
          ) {
            stickyHeader = scChild;
            break;
          }
        }
        seenScrollers.add(child);
        out.push({ scroller: child, stickyHeader });
      }
    });
  }
  return out;
}

function collectSpotlightChromeInScope(
  ctx: HostAdapterContext,
  scope: ParentNode,
  stages: Set<HTMLElement>,
  backdrops: Set<HTMLElement>,
  tiles: Set<HTMLElement>
): void {
  const visitCard = (card: HTMLElement) => {
    if (
      !card.isConnected ||
      card.closest(OWNED) !== null ||
      card.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
      card.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null
    ) {
      return;
    }
    queryAllIsolated(ctx, card, PLUGINS_SPOTLIGHT_STAGE_SEL, (stage) => {
      if (stage.closest(OWNED) !== null || stage.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return;
      stages.add(stage);
      for (const child of Array.from(stage.children)) {
        if (
          child instanceof HTMLElement &&
          child.tagName === 'DIV' &&
          child.closest(OWNED) === null &&
          child.closest(BROWSER_HOLE_ACTIVE_SEL) === null &&
          child.classList.contains('absolute') &&
          child.classList.contains('inset-0') &&
          (child.classList.contains('-z-10') || child.style.zIndex === '-10')
        ) {
          backdrops.add(child);
        }
      }
      queryAllIsolated(ctx, stage, PLUGINS_SPOTLIGHT_TILE_SEL, (tile) => {
        if (tile.closest(OWNED) === null && tile.closest(BROWSER_HOLE_ACTIVE_SEL) === null) {
          tiles.add(tile);
        }
      });
    });
  };
  if (scope instanceof HTMLElement) {
    runIsolated(ctx, () => {
      if (scope.matches(PLUGINS_SPOTLIGHT_CARD_SEL)) visitCard(scope);
    });
  }
  queryAllIsolated(ctx, scope, PLUGINS_SPOTLIGHT_CARD_SEL, visitCard);
}

function isBrowserHoleSiblingEligible(
  ctx: HostAdapterContext,
  el: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement,
  opts: StageClassifyOptions
): boolean {
  if (isStageProtected(el, body, docEl)) return false;
  if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) return false;
  const inlinePos = el.style.position;
  if (inlinePos === 'absolute' || inlinePos === 'fixed') return false;
  if (opts.allowComputedStyle) {
    const st = ctx.safeComputedStyle(el);
    if (st && (st.position === 'absolute' || st.position === 'fixed')) return false;
  }
  return true;
}

function isSidebarBgPatchEligible(
  el: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement
): boolean {
  if (isStageStructurallyProtected(el, body, docEl)) return false;
  if (
    PROTECTED_CONTROL_TAGS.has(el.tagName) &&
    !(el.tagName === 'BUTTON' && el.matches(PROJECT_HEADER_SEL))
  ) {
    return false;
  }
  if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL) !== null) return false;
  return true;
}

function isStageNoBgTransitionEligible(
  el: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement
): boolean {
  if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) return false;
  if (el.classList.contains('bg-background') && isStickyBgElement(el)) return false;
  return isSidebarBgPatchEligible(el, body, docEl);
}

function isEligibleGlassSettingsShell(
  ctx: HostAdapterContext,
  settingsEl: HTMLElement,
  allowComputedStyle: boolean
): boolean {
  if (!settingsEl.matches(SETTINGS_GLASS_DIALOG_SEL)) return false;
  if (settingsEl.matches(FASTPICK_OR_QUICK_INPUT_RAW_SEL)) return false;
  if (settingsEl.parentElement?.closest(SETTINGS_MODAL_SEL) !== null) return false;
  if (settingsEl.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null) return false;
  if (isDialogClosed(ctx.doc, settingsEl)) return false;
  let cur: HTMLElement | null = settingsEl;
  while (cur && cur.tagName !== 'BODY' && cur.tagName !== 'HTML') {
    if (cur === settingsEl || cur.matches(DIALOG_TREE_ANCESTOR_SEL)) {
      if (cur.style.display === 'none') {
        return false;
      }
    }
    cur = cur.parentElement;
  }
  if (allowComputedStyle && !ctx.isVisibleInTree(settingsEl, 5, true, true)) {
    return false;
  }
  return true;
}

function isToggleGroupEligible(
  ctx: HostAdapterContext,
  el: HTMLElement,
  requireConnected: boolean,
  allowComputedStyle: boolean
): boolean {
  if (requireConnected && !el.isConnected) return false;
  if (el.closest(OWNED) !== null || el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) {
    return false;
  }
  const settingsAnc = el.closest<HTMLElement>(SETTINGS_MODAL_SEL);
  if (settingsAnc !== null) {
    if (!isEligibleGlassSettingsShell(ctx, settingsAnc, allowComputedStyle)) {
      return false;
    }
    if (el.closest('[data-has-browser-hole="true"]') !== null) {
      return false;
    }
  }
  return true;
}

function isViewerChromeEligible(el: HTMLElement, requireConnected: boolean): boolean {
  if (requireConnected && !el.isConnected) return false;
  return el.closest(OWNED) === null && el.closest(BROWSER_HOLE_ACTIVE_SEL) === null;
}

function isBackdropUnlockEligible(el: HTMLElement): boolean {
  return el.closest(OWNED) === null && el.closest(BROWSER_HOLE_ACTIVE_SEL) === null;
}

function isRegionBBodyEligible(el: HTMLElement): boolean {
  return el.closest(OWNED) === null && el.closest(BROWSER_HOLE_ACTIVE_SEL) === null;
}

function isDockedComposerOuterEligible(el: HTMLElement): boolean {
  return (
    el.closest(OWNED) === null &&
    el.closest(BROWSER_HOLE_ACTIVE_SEL) === null &&
    !el.matches(COMPOSER_FLOATING_WRAPPER_SEL) &&
    el.closest(COMPOSER_FLOATING_WRAPPER_SEL) === null
  );
}

function isComposerAccessoryEligible(el: HTMLElement): boolean {
  return (
    el.closest(OWNED) === null &&
    el.closest(BROWSER_HOLE_ACTIVE_SEL) === null &&
    !el.matches(COMPOSER_FLOATING_ANY_SEL) &&
    el.closest(COMPOSER_FLOATING_ANY_SEL) === null
  );
}

function isFloatingComposerPresenceEligible(el: HTMLElement, requireConnected: boolean): boolean {
  if (requireConnected && !el.isConnected) return false;
  return el.closest(OWNED) === null && el.closest(BROWSER_HOLE_ACTIVE_SEL) === null;
}

interface SidePanelStickyClassification {
  readonly wrap: HTMLElement | null;
  readonly header: HTMLElement;
  readonly inners: HTMLElement[];
}

function classifySidePanelStickyHeader(
  ctx: HostAdapterContext,
  header: HTMLElement,
  body: HTMLElement,
  docEl: HTMLElement,
  opts: StageClassifyOptions
): SidePanelStickyClassification | null {
  if (
    !header.isConnected ||
    header.closest(OWNED) !== null ||
    header.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
    header.matches(FILE_VIEWER_RECONNECTING_BANNER_SEL) ||
    header.closest(FILE_VIEWER_RECONNECTING_BANNER_SEL) !== null
  ) {
    return null;
  }
  const parent = header.parentElement;
  const hasStickyParent =
    parent !== null &&
    parent !== body &&
    parent !== docEl &&
    parent.closest(OWNED) === null &&
    (parent.style.position === 'sticky' ||
      parent.classList.contains('sticky') ||
      (opts.allowComputedStyle && ctx.safeComputedStyle(parent)?.position === 'sticky'));
  if (hasStickyParent && parent) {
    const inners: HTMLElement[] = [];
    for (const child of Array.from(header.children)) {
      if (
        child instanceof HTMLElement &&
        child.classList.contains('bg-background') &&
        child.closest(OWNED) === null
      ) {
        inners.push(child);
      }
    }
    return { wrap: parent, header, inners };
  }
  if (
    header.firstElementChild instanceof HTMLElement &&
    header.firstElementChild.closest(OWNED) === null
  ) {
    return { wrap: header, header: header.firstElementChild, inners: [] };
  }
  return { wrap: null, header, inners: [] };
}

interface EnclosingAuxSplitState {
  readonly transition: 'maximizing' | 'restoring' | 'opening' | 'closing' | 'other' | null;
  readonly transitioning: boolean;
  readonly threeLayerOverlaid: boolean | null;
}

function findSheetAuxSplit(sheet: HTMLElement | null): HTMLElement | null {
  if (!sheet) return null;
  for (const candidate of sheet.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
    if (!candidate.closest(OWNED)) return candidate;
  }
  return null;
}

function getEnclosingAuxSplitState(
  el: HTMLElement,
  sheet: HTMLElement | null = null
): EnclosingAuxSplitState {
  const auxSplit = el.closest<HTMLElement>(AUX_SPLIT_SEL) ?? findSheetAuxSplit(sheet);
  if (!auxSplit || auxSplit.closest(OWNED)) {
    return { transition: null, transitioning: false, threeLayerOverlaid: null };
  }
  const rawTrans = (auxSplit.getAttribute('data-split-transition') ?? '').trim().toLowerCase();
  const transitioning = rawTrans.length > 0 && rawTrans !== 'false';
  const transition: EnclosingAuxSplitState['transition'] = !transitioning
    ? null
    : rawTrans === 'maximizing' ||
        rawTrans === 'restoring' ||
        rawTrans === 'opening' ||
        rawTrans === 'closing'
      ? rawTrans
      : 'other';

  let threeLayerOverlaid: boolean | null = null;
  if (auxSplit.getAttribute('data-split-three-layer-slide') === 'true') {
    for (const child of Array.from(auxSplit.children)) {
      if (
        child instanceof HTMLElement &&
        !child.closest(OWNED) &&
        !child.hasAttribute('data-split-sash') &&
        child.hasAttribute('data-split-fill-edge')
      ) {
        const rawOverlaid = child.getAttribute('data-split-overlaid');
        if (rawOverlaid === 'true') {
          threeLayerOverlaid = true;
        } else if (rawOverlaid === 'false') {
          threeLayerOverlaid = false;
        }
        break;
      }
    }
  }
  return { transition, transitioning, threeLayerOverlaid };
}

// ---------------------------------------------------------------------------
// Stage Backdrop, Border, Divider & Chrome Collectors
// ---------------------------------------------------------------------------

export function collectCanvasBackdropClearTargets(
  ctx: HostAdapterContext,
  surfaceRole: SurfaceRole = 'primary'
): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const body = ctx.doc.body;
  const docEl = ctx.doc.documentElement;
  if (!body) return [];

  const addSafe = (el: HTMLElement | null | undefined) => {
    if (!el) return;
    runIsolated(ctx, () => {
      if (isStageProtected(el, body, docEl)) return;
      out.add(el);
    });
  };

  const addAncestorsToBody = (el: HTMLElement | null) => {
    let cur: HTMLElement | null = el;
    while (cur && cur !== body && cur !== docEl) {
      addSafe(cur);
      let next: HTMLElement | null = null;
      runIsolated(ctx, () => {
        next = cur?.parentElement ?? null;
      });
      cur = next;
    }
  };

  if (surfaceRole === 'sub-panel') {
    for (const slotId of [...SWARM_SLOTS, 'shell', 'conversationViewport'] as const) {
      runIsolated(ctx, () => {
        addAncestorsToBody(ctx.getSlot(slotId));
      });
    }
    const swarmRoot = ctx.getSlot('swarmRoot');
    if (swarmRoot) {
      for (const child of Array.from(swarmRoot.children)) {
        runIsolated(ctx, () => {
          if (!(child instanceof HTMLElement) || isStageProtected(child, body, docEl)) return;
          const st = ctx.safeComputedStyle(child);
          if (isElementVisible(child, st) && isOpaqueOrNearOpaque(st)) {
            out.add(child);
          }
        });
      }
    }
    return Array.from(out);
  }

  // 1. Primary static structural canvas & Region A chrome selectors
  queryAllIsolated(ctx, ctx.doc, CANVAS_BACKDROP_STATIC_SEL, (el) => {
    if (isStaticCanvasClearEligible(el, body, docEl)) {
      out.add(el);
    }
  });

  // 1a. Plugins page outer `.bg-background` roots & nested non-sticky `.bg-background` wrappers
  for (const pageRoot of findPluginsPageRootsInScope(ctx, ctx.doc, body, docEl)) {
    out.add(pageRoot);
    queryAllIsolated(ctx, pageRoot, '.bg-background', (bgEl) => {
      if (isStaticCanvasClearEligible(bgEl, body, docEl)) {
        out.add(bgEl);
      }
    });
  }

  // 1b. Non-absolute/non-fixed direct siblings inside active `.browser-hole-ancestor` (e.g. URL toolbar)
  queryAllIsolated(ctx, ctx.doc, BROWSER_HOLE_ANCESTOR_SIBLING_SEL, (el) => {
    if (isBrowserHoleSiblingEligible(ctx, el, body, docEl, FULL_PATH_OPTS)) {
      out.add(el);
    }
  });

  // 2. Shell ancestor chain up to document.body (e.g. #root wrapper) + ALL multi-instance slots
  runIsolated(ctx, () => addAncestorsToBody(ctx.getSlot('shell')));
  runIsolated(ctx, () => addSafe(ctx.getSlot('sidebar')));
  for (const slotId of ['titleBar', 'conversationViewport', 'auxiliaryBar'] as const) {
    runIsolated(ctx, () => {
      for (const el of ctx.getAllSlots(slotId)) addSafe(el);
    });
  }

  // 3. Sticky .bg-sidebar headers and [data-testid="project-header"] buttons/wrappers inside sidebar
  queryAllIsolated(ctx, ctx.doc, SIDEBAR_BG_PATCH_SEL, (el) => {
    if (!isSidebarBgPatchEligible(el, body, docEl)) return;
    out.add(el);
    const parent = el.parentElement;
    if (parent && !isStageProtected(parent, body, docEl)) {
      const pSt = ctx.safeComputedStyle(parent);
      const alreadyCleared = parent.getAttribute('data-apogee-stage-clear') === '1';
      if (isElementVisible(parent, pSt) && (alreadyCleared || isOpaqueOrNearOpaque(pSt))) {
        out.add(parent);
      }
    }
  });

  // 4. Floating top-right titlebar corner wrapper (`bg-[var(--shell-canvas)]` behind aux/maximize buttons)
  queryAllIsolated(ctx, ctx.doc, TOP_RIGHT_ACTION_BTN_SEL, (btn) => {
    if (btn.closest(OWNED)) return;
    let cur = btn.parentElement;
    for (let depth = 0; depth < 2 && cur; depth += 1) {
      if (cur === body || cur === docEl || cur.closest(OWNED)) break;
      if (!cur.matches('.agy-inset-shell,.agy-shell')) {
        addSafe(cur);
      }
      cur = cur.parentElement;
    }
  });

  // 5. Window controls reserve & custom-window-controls container (never the control <button>s themselves!)
  queryAllIsolated(ctx, ctx.doc, WINDOW_CONTROLS_CHROME_SEL, (el) => {
    if (isStageProtected(el, body, docEl)) return;
    out.add(el);
    for (const child of Array.from(el.children)) {
      if (
        !(child instanceof HTMLElement) ||
        child.tagName === 'BUTTON' ||
        isStageProtected(child, body, docEl)
      ) {
        continue;
      }
      out.add(child);
    }
  });

  return Array.from(out);
}

/**
 * Canonical collector for `[data-side-panel-body]` elements that should display the internal
 * vertical `0.5px` divider separating the main pane from a docked right side panel.
 *
 * Matches Antigravity's native split behavior:
 * - During maximize/restore transitions (`data-split-transition`), including rapid double-clicks
 *   and window drags, the divider MUST remain visible.
 * - The divider is suppressed ONLY once the side panel is **settled maximized** (no active
 *   `data-split-transition`), or when explicitly undocked / unpaired without a peer main body.
 */
export function collectSidePanelDividers(ctx: HostAdapterContext): HTMLElement[] {
  const sidePanelDividers = new Set<HTMLElement>();
  const hasLayout = ctx.hasActiveLayoutEngine();

  const hasMainBodyElIn = (scope: ParentNode): boolean => {
    for (const mainEl of scope.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
      if (mainEl.getAttribute('data-main-content-body') === 'false') continue;
      if (mainEl.closest(OWNED) || mainEl.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
      return true;
    }
    return false;
  };

  const hasVisibleMainBodyIn = (scope: ParentNode): boolean => {
    for (const mainEl of scope.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
      if (mainEl.getAttribute('data-main-content-body') === 'false') continue;
      if (mainEl.closest(OWNED) || mainEl.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
      if (!ctx.isVisibleInTree(mainEl)) continue;
      if (hasLayout) {
        const mr = safeRect(mainEl);
        if (!mr || mr.width < 8 || mr.height < 8) continue;
      }
      return true;
    }
    return false;
  };

  let docHasVisibleMainBody: boolean | null = null;
  let docHasMainBodyEl: boolean | null = null;

  queryAllIsolated(ctx, ctx.doc, SIDE_PANEL_BODY_SEL, (el) => {
    if (el.getAttribute('data-side-panel-body') === 'false') return;
    if (el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) return;
    if (!ctx.isVisibleInTree(el)) return;

    const sheet = el.closest<HTMLElement>(SHEET_SEL);
    const splitState = getEnclosingAuxSplitState(el, sheet);
    if (hasLayout) {
      const sr = safeRect(el);
      if (!sr || sr.width < 8 || sr.height < 8) {
        // On Frame 0 of an active split slide (e.g. `opening` sliding from 0px -> width),
        // the collapsing/expanding axis transiently measures `0px` while the perpendicular
        // span is full-height (`>= 8px`); keep the divider attached from Frame 0 while still
        // rejecting truly zero-box (`0 x 0`) hidden elements.
        let allowedOnActiveSlide = false;
        if (splitState.transitioning) {
          try {
            const raw = el.getBoundingClientRect();
            allowedOnActiveSlide =
              Number.isFinite(raw.width) &&
              Number.isFinite(raw.height) &&
              raw.width >= 0 &&
              raw.height >= 0 &&
              (raw.width >= 8 || raw.height >= 8);
          } catch {
            allowedOnActiveSlide = false;
          }
        }
        if (!allowedOnActiveSlide) return;
      }
    }

    const isMaximizeOrRestoreTransition =
      splitState.transition === 'maximizing' || splitState.transition === 'restoring';

    if (sheet) {
      if (sheet.hasAttribute('data-side-panel-docked')) {
        if (sheet.getAttribute('data-side-panel-docked') === 'false') {
          return;
        }
      } else {
        const hasPeerMain = isMaximizeOrRestoreTransition
          ? hasMainBodyElIn(sheet)
          : hasVisibleMainBodyIn(sheet);
        if (!hasPeerMain) {
          return;
        }
      }

      if (!splitState.transitioning) {
        const isSheetMaximized = hasTruthyAttr(sheet, 'data-side-panel-maximized');
        if (splitState.threeLayerOverlaid === true) {
          return;
        }
        if (isSheetMaximized && splitState.threeLayerOverlaid !== false) {
          return;
        }
      }
    } else {
      if (!splitState.transitioning && splitState.threeLayerOverlaid === true) {
        return;
      }
      if (isMaximizeOrRestoreTransition) {
        if (docHasMainBodyEl === null) {
          docHasMainBodyEl = hasMainBodyElIn(ctx.doc);
        }
        if (!docHasMainBodyEl) return;
      } else {
        if (docHasVisibleMainBody === null) {
          docHasVisibleMainBody = hasVisibleMainBodyIn(ctx.doc);
        }
        if (!docHasVisibleMainBody) return;
      }
    }

    sidePanelDividers.add(el);
  });

  return Array.from(sidePanelDividers);
}

export function collectRegionBBorderTargets(ctx: HostAdapterContext): RegionBBorderTargets {
  const insetShells = new Set<HTMLElement>();
  const bodies = new Set<HTMLElement>();
  const terminalTopDividers = new Set<HTMLElement>();

  queryAllIsolated(ctx, ctx.doc, `${INSET_SHELL_SEL},${SHEET_SEL}`, (el) => {
    if (isRegionBBodyEligible(el)) insetShells.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, REGION_B_BODY_SEL, (el) => {
    if (isRegionBBodyEligible(el)) bodies.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, SPLIT_PANES_TERMINAL_SEL, (el) => {
    if (isRegionBBodyEligible(el) && bodies.has(el)) {
      terminalTopDividers.add(el);
    }
  });

  const sidePanelDividers = collectSidePanelDividers(ctx);

  return {
    insetShells: Array.from(insetShells),
    bodies: Array.from(bodies),
    sidePanelDividers,
    terminalTopDividers: Array.from(terminalTopDividers),
  };
}

export function collectBackdropUnlockScrollers(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  queryAllIsolated(ctx, ctx.doc, BACKDROP_UNLOCK_SCROLLER_SEL, (el) => {
    if (isBackdropUnlockEligible(el)) out.add(el);
  });
  return Array.from(out);
}

export function collectConversationTopFadeViewports(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  queryAllIsolated(ctx, ctx.doc, CONVERSATION_TOP_FADE_VIEWPORT_SEL, (el) => {
    if (isViewerChromeEligible(el, true)) out.add(el);
  });
  return Array.from(out);
}

export function collectStageNoBgTransitionTargets(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const body = ctx.doc.body;
  const docEl = ctx.doc.documentElement;
  if (!body) return [];
  queryAllIsolated(ctx, ctx.doc, STAGE_BG_UTILITY_SEL, (el) => {
    if (isStageNoBgTransitionEligible(el, body, docEl)) {
      out.add(el);
    }
  });
  for (const pageRoot of findPluginsPageRootsInScope(ctx, ctx.doc, body, docEl)) {
    if (isStageNoBgTransitionEligible(pageRoot, body, docEl)) {
      out.add(pageRoot);
    }
    queryAllIsolated(ctx, pageRoot, '.bg-background', (bgEl) => {
      if (!isStickyBgElement(bgEl) && isStageNoBgTransitionEligible(bgEl, body, docEl)) {
        out.add(bgEl);
      }
    });
  }
  return Array.from(out);
}

export function collectPageScrollViewports(
  ctx: HostAdapterContext
): PageScrollViewportDescriptor[] {
  const body = ctx.doc.body;
  const docEl = ctx.doc.documentElement;
  if (!body) return [];
  const roots = new Set<HTMLElement>();
  queryAllIsolated(ctx, ctx.doc, SIDECARS_VIEW_SEL, (el) => {
    if (
      el.isConnected &&
      el.closest(OWNED) === null &&
      el.closest(BROWSER_HOLE_ACTIVE_SEL) === null &&
      el.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) === null
    ) {
      roots.add(el);
    }
  });
  for (const pageRoot of findPluginsPageRootsInScope(ctx, ctx.doc, body, docEl)) {
    roots.add(pageRoot);
  }
  return collectPageScrollViewportsForRoots(ctx, Array.from(roots), FULL_PATH_OPTS);
}

export function collectSpotlightChrome(ctx: HostAdapterContext): SpotlightChromeTargets {
  const stages = new Set<HTMLElement>();
  const backdrops = new Set<HTMLElement>();
  const tiles = new Set<HTMLElement>();
  collectSpotlightChromeInScope(ctx, ctx.doc, stages, backdrops, tiles);
  return {
    stages: Array.from(stages),
    backdrops: Array.from(backdrops),
    tiles: Array.from(tiles),
  };
}

/**
 * Zero-reflow synchronous microtask fast-path collector sharing canonical pure classification
 * predicates (`allowComputedStyle: false`) with full collectors and granular per-record /
 * per-category error isolation so one malformed node never drops remaining categories.
 */
export function collectImmediateStageFastTargets(
  ctx: HostAdapterContext,
  records: readonly MutationRecord[]
): ImmediateStageFastTargets {
  const stageClear = new Set<HTMLElement>();
  const noBgTransition = new Set<HTMLElement>();
  const backdropUnlock = new Set<HTMLElement>();
  const convViewports = new Set<HTMLElement>();
  const regionBBodies = new Set<HTMLElement>();
  const composerOuters = new Set<HTMLElement>();
  const composerSnows = new Set<HTMLElement>();
  const composerSnowDismisses = new Set<HTMLElement>();
  const composerFrosts = new Set<HTMLElement>();
  const floatingPresences = new Set<HTMLElement>();
  const reviewStickyWraps = new Set<HTMLElement>();
  const reviewStickyHeaders = new Set<HTMLElement>();
  const reviewStickyInners = new Set<HTMLElement>();
  const toolbarClears = new Set<HTMLElement>();
  const floatingWells = new Set<HTMLElement>();
  const stickyBanners = new Set<HTMLElement>();
  const toggleGroups = new Set<HTMLElement>();
  const pageStickyHeaders = new Set<HTMLElement>();
  const sidebarStickyClears = new Set<HTMLElement>();
  const spotlightStages = new Set<HTMLElement>();
  const spotlightBackdrops = new Set<HTMLElement>();
  const spotlightTiles = new Set<HTMLElement>();

  const body = ctx.doc.body;
  const docEl = ctx.doc.documentElement;
  if (!body) {
    return {
      stageClear: [],
      noBgTransition: [],
      backdropUnlock: [],
      convViewports: [],
      regionBBodies: [],
      composerOuters: [],
    };
  }

  const visitSelfAndDescendants = (
    root: HTMLElement,
    selector: string,
    visit: (el: HTMLElement) => void
  ): void => {
    runIsolated(ctx, () => {
      if (root.matches(selector)) visit(root);
    });
    queryAllIsolated(ctx, root, selector, visit);
  };

  const addStaticClear = (el: HTMLElement) => {
    if (isStaticCanvasClearEligible(el, body, docEl)) {
      stageClear.add(el);
      if (el.matches(STAGE_BG_UTILITY_SEL) && isStageNoBgTransitionEligible(el, body, docEl)) {
        noBgTransition.add(el);
      }
    }
  };

  const addSidePanelSticky = (header: HTMLElement) => {
    const classified = classifySidePanelStickyHeader(ctx, header, body, docEl, FAST_PATH_OPTS);
    if (!classified) return;
    if (classified.wrap) reviewStickyWraps.add(classified.wrap);
    reviewStickyHeaders.add(classified.header);
    for (const inner of classified.inners) {
      reviewStickyInners.add(inner);
    }
  };

  const inspectElement = (root: HTMLElement) => {
    // Fail closed if root connectivity or protection-boundary checks throw so owned/detached
    // or browser-hole subtrees can never leak through and poisoned nodes don't cascade errors.
    let skipRoot = true;
    runIsolated(ctx, () => {
      if (
        root.isConnected &&
        root.closest(OWNED) === null &&
        root.closest(BROWSER_HOLE_ACTIVE_SEL) === null
      ) {
        skipRoot = false;
      }
    });
    if (skipRoot) return;

    visitSelfAndDescendants(root, TOGGLE_GROUP_SEL, (el) => {
      if (isToggleGroupEligible(ctx, el, false, false)) {
        toggleGroups.add(el);
      }
    });

    let isStreamingTarget = false;
    runIsolated(ctx, () => {
      isStreamingTarget = ctx.isStreamingTextMutationTarget(root);
    });
    if (isStreamingTarget) return;

    visitSelfAndDescendants(root, TOOLBAR_CLEAR_SEL, (el) => {
      if (isViewerChromeEligible(el, false)) toolbarClears.add(el);
    });
    visitSelfAndDescendants(root, MEDIA_ZOOM_CONTROLS_SEL, (el) => {
      if (isViewerChromeEligible(el, false)) floatingWells.add(el);
    });
    visitSelfAndDescendants(root, FILE_VIEWER_RECONNECTING_BANNER_SEL, (el) => {
      if (isViewerChromeEligible(el, false)) stickyBanners.add(el);
    });

    let inSidePanelBody = false;
    let inAuxSplit = false;
    runIsolated(ctx, () => {
      inSidePanelBody = root.closest(SIDE_PANEL_BODY_SEL) !== null;
      inAuxSplit = root.closest(AUX_SPLIT_SEL) !== null;
    });

    visitSelfAndDescendants(root, CANVAS_BACKDROP_STATIC_SEL, addStaticClear);

    // Automation & Plugins page roots + sticky headers + Spotlight chrome (zero-flash pre-stamp)
    const fastPageRoots = new Set<HTMLElement>(findPluginsPageRootsInScope(ctx, root, body, docEl));
    visitSelfAndDescendants(root, SIDECARS_VIEW_SEL, (el) => {
      if (el.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) === null) {
        fastPageRoots.add(el);
      }
    });
    for (const pageRoot of fastPageRoots) {
      addStaticClear(pageRoot);
      if (isStageNoBgTransitionEligible(pageRoot, body, docEl)) {
        noBgTransition.add(pageRoot);
      }
      queryAllIsolated(ctx, pageRoot, '.bg-background', (bgEl) => {
        if (!isStickyBgElement(bgEl)) {
          addStaticClear(bgEl);
          if (isStageNoBgTransitionEligible(bgEl, body, docEl)) {
            noBgTransition.add(bgEl);
          }
        }
      });
    }
    if (fastPageRoots.size > 0) {
      for (const vp of collectPageScrollViewportsForRoots(
        ctx,
        Array.from(fastPageRoots),
        FAST_PATH_OPTS
      )) {
        if (vp.stickyHeader) {
          pageStickyHeaders.add(vp.stickyHeader);
        }
      }
    }
    collectSpotlightChromeInScope(
      ctx,
      root,
      spotlightStages,
      spotlightBackdrops,
      spotlightTiles
    );

    // Scoped ancestor-independent checks when `root` is mounted inside an existing `aux-pane-split`
    // or `[data-side-panel-body]` (where `root.querySelectorAll('ancestor descendant')` would miss).
    if (inAuxSplit) {
      runIsolated(ctx, () => {
        if (
          root.classList.contains('browser-hole-ancestor') &&
          root.parentElement?.hasAttribute('data-split-sized')
        ) {
          addStaticClear(root);
        }
        if (root.hasAttribute('data-split-sized')) {
          for (const child of Array.from(root.children)) {
            if (child instanceof HTMLElement && child.classList.contains('browser-hole-ancestor')) {
              addStaticClear(child);
            }
          }
        }
      });
      queryAllIsolated(ctx, root, '[data-split-sized]', (sized) => {
        for (const child of Array.from(sized.children)) {
          if (child instanceof HTMLElement && child.classList.contains('browser-hole-ancestor')) {
            addStaticClear(child);
          }
        }
      });
    }
    if (inSidePanelBody) {
      visitSelfAndDescendants(root, '.bg-background', addStaticClear);
    }

    visitSelfAndDescendants(root, BROWSER_HOLE_ANCESTOR_SIBLING_SEL, (el) => {
      if (isBrowserHoleSiblingEligible(ctx, el, body, docEl, FAST_PATH_OPTS)) {
        addStaticClear(el);
      }
    });

    visitSelfAndDescendants(root, SIDEBAR_BG_PATCH_SEL, (el) => {
      if (isSidebarBgPatchEligible(el, body, docEl)) {
        stageClear.add(el);
        if (isStageNoBgTransitionEligible(el, body, docEl)) {
          noBgTransition.add(el);
        }
      }
    });

    let inSidebarScope = false;
    runIsolated(ctx, () => {
      inSidebarScope = isInsideSidebarStickyScope(root);
    });
    if (inSidebarScope) {
      visitSelfAndDescendants(root, SIDEBAR_STICKY_FAST_SEL, (el) => {
        if (isStickySidebarHeaderElement(ctx, el, false)) {
          sidebarStickyClears.add(el);
        }
      });
    } else {
      visitSelfAndDescendants(root, SIDEBAR_SCOPE_ROOT_SEL, (scopeEl) => {
        const targetScope = resolveEligibleSidebarScopeTarget(scopeEl);
        if (!targetScope) return;
        queryAllIsolated(ctx, targetScope, SIDEBAR_STICKY_FAST_SEL, (el) => {
          if (isStickySidebarHeaderElement(ctx, el, false)) {
            sidebarStickyClears.add(el);
          }
        });
      });
    }

    visitSelfAndDescendants(root, BACKDROP_UNLOCK_SCROLLER_SEL, (el) => {
      if (isBackdropUnlockEligible(el)) backdropUnlock.add(el);
    });

    visitSelfAndDescendants(root, CONVERSATION_TOP_FADE_VIEWPORT_SEL, (el) => {
      if (isViewerChromeEligible(el, false)) convViewports.add(el);
    });

    visitSelfAndDescendants(root, REGION_B_BODY_SEL, (el) => {
      if (isRegionBBodyEligible(el)) regionBBodies.add(el);
    });

    visitSelfAndDescendants(root, COMPOSER_OUTER_SEL, (el) => {
      if (isDockedComposerOuterEligible(el)) composerOuters.add(el);
    });

    visitSelfAndDescendants(root, COMPOSER_SNOW_SEL, (el) => {
      if (isComposerAccessoryEligible(el)) composerSnows.add(el);
    });

    visitSelfAndDescendants(root, COMPOSER_SNOW_DISMISS_SEL, (el) => {
      if (isComposerAccessoryEligible(el)) composerSnowDismisses.add(el);
    });

    visitSelfAndDescendants(root, COMPOSER_FROST_SEL, (el) => {
      if (isComposerAccessoryEligible(el)) composerFrosts.add(el);
    });

    visitSelfAndDescendants(root, COMPOSER_FLOATING_PRESENCE_SEL, (el) => {
      if (isFloatingComposerPresenceEligible(el, false)) floatingPresences.add(el);
    });

    visitSelfAndDescendants(
      root,
      inSidePanelBody ? SIDE_PANEL_STICKY_HEADER_LOCAL_SEL : SIDE_PANEL_STICKY_HEADER_SEL,
      addSidePanelSticky
    );
  };

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    runIsolated(ctx, () => {
      if (!rec) return;
      if (rec.type === 'childList') {
        const len = rec.addedNodes.length;
        for (let j = 0; j < len; j += 1) {
          runIsolated(ctx, () => {
            const node = rec.addedNodes[j];
            if (node instanceof HTMLElement) {
              inspectElement(node);
            }
          });
        }
      } else if (rec.type === 'attributes' && rec.target instanceof HTMLElement) {
        if (rec.target.isConnected && !rec.target.closest(OWNED)) {
          if (
            rec.attributeName === 'data-has-browser-hole' ||
            rec.attributeName === 'data-browser-hole' ||
            rec.attributeName === 'data-split-sized' ||
            rec.target.hasAttribute('data-split-sized')
          ) {
            inspectElement(rec.target);
          } else if (
            rec.target.matches(CANVAS_BACKDROP_STATIC_SEL) ||
            rec.target.matches(BROWSER_HOLE_ANCESTOR_SIBLING_SEL) ||
            rec.target.matches(REGION_B_BODY_SEL)
          ) {
            inspectElement(rec.target);
          }
        }
      }
    });
  }

  return {
    stageClear: Array.from(stageClear),
    noBgTransition: Array.from(noBgTransition),
    backdropUnlock: Array.from(backdropUnlock),
    convViewports: Array.from(convViewports),
    regionBBodies: Array.from(regionBBodies),
    composerOuters: Array.from(composerOuters),
    ...(composerSnows.size > 0 ? { composerSnows: Array.from(composerSnows) } : {}),
    ...(composerSnowDismisses.size > 0
      ? { composerSnowDismisses: Array.from(composerSnowDismisses) }
      : {}),
    ...(composerFrosts.size > 0 ? { composerFrosts: Array.from(composerFrosts) } : {}),
    ...(floatingPresences.size > 0
      ? { floatingPresences: Array.from(floatingPresences) }
      : {}),
    ...(reviewStickyWraps.size > 0
      ? { reviewStickyWraps: Array.from(reviewStickyWraps) }
      : {}),
    ...(reviewStickyHeaders.size > 0
      ? { reviewStickyHeaders: Array.from(reviewStickyHeaders) }
      : {}),
    ...(reviewStickyInners.size > 0
      ? { reviewStickyInners: Array.from(reviewStickyInners) }
      : {}),
    ...(toolbarClears.size > 0 ? { toolbarClears: Array.from(toolbarClears) } : {}),
    ...(floatingWells.size > 0 ? { floatingWells: Array.from(floatingWells) } : {}),
    ...(stickyBanners.size > 0 ? { stickyBanners: Array.from(stickyBanners) } : {}),
    ...(toggleGroups.size > 0 ? { toggleGroups: Array.from(toggleGroups) } : {}),
    ...(pageStickyHeaders.size > 0 ? { pageStickyHeaders: Array.from(pageStickyHeaders) } : {}),
    ...(sidebarStickyClears.size > 0
      ? { sidebarStickyClears: Array.from(sidebarStickyClears) }
      : {}),
    ...(spotlightStages.size > 0 ? { spotlightStages: Array.from(spotlightStages) } : {}),
    ...(spotlightBackdrops.size > 0
      ? { spotlightBackdrops: Array.from(spotlightBackdrops) }
      : {}),
    ...(spotlightTiles.size > 0 ? { spotlightTiles: Array.from(spotlightTiles) } : {}),
  };
}

export function collectCodeBlockChrome(ctx: HostAdapterContext): CodeBlockChromeTargets {
  const headers = new Set<HTMLElement>();
  const nestedSurfaces = new Set<HTMLElement>();
  const toggleGroups = new Set<HTMLElement>();

  queryAllIsolated(ctx, ctx.doc, CODE_BLOCK_SURFACE_SEL, (block) => {
    if (!block.isConnected || block.closest(OWNED) || block.closest(BROWSER_HOLE_ACTIVE_SEL)) {
      return;
    }
    const insideOtherGlass = block.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null;
    if (insideOtherGlass) {
      nestedSurfaces.add(block);
      return;
    }
    if (
      block.closest(CONVERSATION_TOP_FADE_VIEWPORT_SEL) === null ||
      block.closest(SIDE_PANEL_BODY_SEL) !== null ||
      block.closest(CODE_BLOCK_EXCLUDED_ANCESTOR_SEL) !== null
    ) {
      return;
    }
    for (const child of Array.from(block.children)) {
      if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
      if (
        child.tagName === 'DIV' &&
        (child.classList.contains('border-b') ||
          child.classList.contains('rounded-t') ||
          child.querySelector(TOGGLE_GROUP_SEL) !== null)
      ) {
        headers.add(child);
        break;
      }
    }
  });

  queryAllIsolated(ctx, ctx.doc, TOGGLE_GROUP_SEL, (tg) => {
    if (isToggleGroupEligible(ctx, tg, true, true)) {
      toggleGroups.add(tg);
    }
  });

  return {
    headers: Array.from(headers),
    nestedSurfaces: Array.from(nestedSurfaces),
    toggleGroups: Array.from(toggleGroups),
  };
}

export function collectViewerChromeTargets(ctx: HostAdapterContext): ViewerChromeTargets {
  const toolbarClears = new Set<HTMLElement>();
  const floatingWells = new Set<HTMLElement>();
  const stickyBanners = new Set<HTMLElement>();

  queryAllIsolated(ctx, ctx.doc, TOOLBAR_CLEAR_SEL, (el) => {
    if (isViewerChromeEligible(el, true)) toolbarClears.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, MEDIA_ZOOM_CONTROLS_SEL, (el) => {
    if (isViewerChromeEligible(el, true)) floatingWells.add(el);
  });
  queryAllIsolated(ctx, ctx.doc, FILE_VIEWER_RECONNECTING_BANNER_SEL, (el) => {
    if (isViewerChromeEligible(el, true)) stickyBanners.add(el);
  });

  return {
    toolbarClears: Array.from(toolbarClears),
    floatingWells: Array.from(floatingWells),
    stickyBanners: Array.from(stickyBanners),
  };
}

export function collectStageScrimOverlays(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const roots = new Set<HTMLElement>();
  runIsolated(ctx, () => {
    for (const vp of ctx.getAllSlots('conversationViewport')) {
      runIsolated(ctx, () => {
        if (!vp.closest(OWNED)) roots.add(vp);
      });
    }
  });
  queryAllIsolated(ctx, ctx.doc, `${MAIN_BODY_SEL},${SIDE_PANEL_BODY_SEL},${TILING_PANE_SEL}`, (bodyEl) => {
    if (!bodyEl.closest(OWNED)) roots.add(bodyEl);
  });
  if (roots.size === 0) return [];

  let modalLayer: HTMLElement | null = null;
  runIsolated(ctx, () => {
    modalLayer = ctx.getSlot('modalLayer');
  });
  const isPrunedSubtree = (el: HTMLElement): boolean =>
    el === modalLayer ||
    el.matches(OWNED) ||
    el.matches(BROWSER_HOLE_ACTIVE_SEL) ||
    el.matches(COMPOSER_OUTER_SEL) ||
    el.matches(MODAL_OCCLUDER_SEL) ||
    el.matches(SCRIM_PROTECTED_ANCESTOR_SEL) ||
    el.matches(PROTECTED_SEL) ||
    el.matches(GLASS_PROTECTED_SURFACE_SEL);

  for (const root of roots) {
    runIsolated(ctx, () => {
      if (
        root.closest(OWNED) !== null ||
        root.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
        root.closest(COMPOSER_OUTER_SEL) !== null ||
        root.closest(MODAL_OCCLUDER_SEL) !== null ||
        (modalLayer && (root === modalLayer || modalLayer.contains(root))) ||
        root.closest(SCRIM_PROTECTED_ANCESTOR_SEL) !== null ||
        root.closest(PROTECTED_SEL) !== null ||
        root.closest(GLASS_PROTECTED_SURFACE_SEL) !== null
      ) {
        return;
      }
      const rootRect = safeRect(root);
      // Iterative subtree-pruning DFS skips entire code/diff/editor/markdown/composer/modal
      // subtrees in O(1) instead of scanning thousands of syntax-highlighted spans.
      const stack: HTMLElement[] = [];
      for (let i = root.children.length - 1; i >= 0; i -= 1) {
        const child = root.children[i];
        if (child instanceof HTMLElement) stack.push(child);
      }
      while (stack.length > 0) {
        const el = stack.pop()!;
        if (isPrunedSubtree(el)) continue;

        if (el.children.length > 0) {
          for (let i = el.children.length - 1; i >= 0; i -= 1) {
            const child = el.children[i];
            if (child instanceof HTMLElement) stack.push(child);
          }
          continue;
        }

        if (el.tagName !== 'DIV' && el.tagName !== 'SPAN') continue;
        if (el.textContent && el.textContent.trim().length > 0) continue;

        const style = ctx.safeComputedStyle(el);
        if (!isElementVisible(el, style) || !style) continue;
        if (style.pointerEvents !== 'none') continue;
        if (style.position !== 'absolute' && style.position !== 'sticky') continue;

        const alreadyCleared = el.getAttribute('data-apogee-scrim-clear') === '1';
        const hasGradient =
          style.backgroundImage.includes('gradient') ||
          el.style.backgroundImage.includes('gradient');
        if (!alreadyCleared && !hasGradient) continue;

        if (rootRect) {
          const rect = safeRect(el);
          if (!rect) continue;
          if (rect.width < rootRect.width * 0.4 || rect.height < 8 || rect.height > 140) continue;
        }
        out.add(el);
      }
    });
  }
  return Array.from(out);
}

export function collectComposerParts(ctx: HostAdapterContext): ComposerParts[] {
  const results: ComposerParts[] = [];
  const seenOuters = new Set<HTMLElement>();
  const seenCards = new Set<HTMLElement>();

  const buildParts = (outer: HTMLElement | null, card: HTMLElement | null): ComposerParts => {
    const searchRoot: ParentNode | null = outer ?? card;
    let deviceProjectBar: HTMLElement | null = null;
    if (searchRoot) {
      for (const bar of searchRoot.querySelectorAll<HTMLElement>(COMPOSER_CONTEXT_BAR_SEL)) {
        if (!bar.closest(OWNED)) {
          deviceProjectBar = bar;
          break;
        }
      }
    }

    let deviceProjectWrapper: HTMLElement | null = null;
    if (deviceProjectBar && outer && outer.contains(deviceProjectBar)) {
      let cur: HTMLElement | null = deviceProjectBar;
      while (cur && cur.parentElement && cur.parentElement !== outer) {
        cur = cur.parentElement;
      }
      deviceProjectWrapper = cur;
    } else if (deviceProjectBar) {
      deviceProjectWrapper = deviceProjectBar;
    }

    let deviceProjectBarVisible = false;
    if (deviceProjectBar && ctx.isVisibleInTree(deviceProjectBar)) {
      const wrapperStyle = ctx.safeComputedStyle(deviceProjectWrapper);
      const gridRows = wrapperStyle?.gridTemplateRows?.trim() ?? '';
      const collapsedByGrid = gridRows === '0px' || gridRows === '0fr';
      if (!collapsedByGrid) {
        const barRect = safeRect(deviceProjectBar);
        const wrapperRect = deviceProjectWrapper ? safeRect(deviceProjectWrapper) : barRect;
        if (barRect && barRect.width >= 24 && barRect.height >= 12) {
          if (!wrapperRect || wrapperRect.height >= 12) {
            deviceProjectBarVisible = true;
          }
        }
      }
    }

    let snowOverlay: HTMLElement | null = null;
    if (searchRoot) {
      for (const snow of searchRoot.querySelectorAll<HTMLElement>(COMPOSER_SNOW_SEL)) {
        if (!snow.closest(OWNED)) {
          snowOverlay = snow;
          break;
        }
      }
    }

    let snowDismissButton: HTMLElement | null = null;
    const dismissSearchRoots: ParentNode[] = [];
    if (snowOverlay) dismissSearchRoots.push(snowOverlay);
    if (searchRoot && searchRoot !== snowOverlay) dismissSearchRoots.push(searchRoot);
    for (const root of dismissSearchRoots) {
      for (const btn of root.querySelectorAll<HTMLElement>(COMPOSER_SNOW_DISMISS_SEL)) {
        if (!btn.closest(OWNED) && !btn.closest(BROWSER_HOLE_ACTIVE_SEL)) {
          snowDismissButton = btn;
          break;
        }
      }
      if (snowDismissButton) break;
    }

    let frostOverlay: HTMLElement | null = null;
    const frostRoot: ParentNode | null = card ?? searchRoot;
    if (frostRoot) {
      for (const frost of frostRoot.querySelectorAll<HTMLElement>(COMPOSER_FROST_SEL)) {
        if (!frost.closest(OWNED)) {
          frostOverlay = frost;
          break;
        }
      }
    }

    const isFloatingPill = Boolean(
      outer &&
        (outer.matches(COMPOSER_FLOATING_PILL_SEL) ||
          outer.getAttribute('data-mode') === 'collapsed')
    );
    const floatingWrapper = outer?.closest<HTMLElement>(COMPOSER_FLOATING_WRAPPER_SEL) ?? null;
    const isFloatingWrapperValid = Boolean(
      floatingWrapper &&
        !floatingWrapper.closest(OWNED) &&
        !floatingWrapper.closest(BROWSER_HOLE_ACTIVE_SEL)
    );
    const floatingShelfRaw =
      outer?.querySelector<HTMLElement>(COMPOSER_FLOATING_SHELF_SEL) ?? null;
    const floatingShelf =
      floatingShelfRaw && !floatingShelfRaw.closest(OWNED) ? floatingShelfRaw : null;
    const floatingPresenceRaw =
      (isFloatingWrapperValid ? floatingWrapper : outer)?.closest<HTMLElement>(
        COMPOSER_FLOATING_PRESENCE_SEL
      ) ?? null;
    const floatingPresence =
      floatingPresenceRaw &&
      !floatingPresenceRaw.closest(OWNED) &&
      !floatingPresenceRaw.closest(BROWSER_HOLE_ACTIVE_SEL)
        ? floatingPresenceRaw
        : null;
    const floatingShell = Boolean(outer && (floatingShelf !== null || isFloatingWrapperValid));

    return {
      outer,
      card,
      deviceProjectWrapper,
      deviceProjectBar,
      deviceProjectBarVisible,
      snowOverlay,
      ...(snowDismissButton ? { snowDismissButton } : {}),
      frostOverlay,
      isFloatingPill,
      ...(floatingShell ? { floatingShell: true } : {}),
      ...(floatingShelf ? { floatingShelf } : {}),
      ...(floatingPresence ? { floatingPresence } : {}),
    };
  };

  const allowFloatingPresenceOpacity = (el: HTMLElement): boolean => {
    const presence = el.closest<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL);
    return Boolean(
      presence &&
        !presence.closest(OWNED) &&
        (presence.getAttribute('data-visible') === 'true' ||
          presence.hasAttribute('data-apogee-floating-presence'))
    );
  };

  queryAllIsolated(ctx, ctx.doc, COMPOSER_CARD_SEL, (candidate) => {
    if (
      candidate.closest(OWNED) ||
      candidate.closest(BROWSER_HOLE_ACTIVE_SEL) ||
      seenCards.has(candidate)
    ) {
      return;
    }
    const allowAnimatingAnc = allowFloatingPresenceOpacity(candidate);
    if (!ctx.isVisibleInTree(candidate, 5, false, allowAnimatingAnc)) return;
    seenCards.add(candidate);
    const closestOuter = candidate.closest<HTMLElement>(COMPOSER_OUTER_SEL);
    const outer =
      closestOuter &&
      !closestOuter.closest(OWNED) &&
      !closestOuter.closest(BROWSER_HOLE_ACTIVE_SEL)
        ? closestOuter
        : null;
    if (outer) seenOuters.add(outer);
    results.push(buildParts(outer, candidate));
  });

  queryAllIsolated(ctx, ctx.doc, COMPOSER_OUTER_SEL, (candidate) => {
    if (
      candidate.closest(OWNED) ||
      candidate.closest(BROWSER_HOLE_ACTIVE_SEL) ||
      seenOuters.has(candidate)
    ) {
      return;
    }
    const allowAnimatingAnc = allowFloatingPresenceOpacity(candidate);
    if (!ctx.isVisibleInTree(candidate, 5, false, allowAnimatingAnc)) return;
    seenOuters.add(candidate);
    results.push(buildParts(candidate, null));
  });

  return results;
}

export function getComposerParts(ctx: HostAdapterContext): ComposerParts {
  const first = ctx.collectComposerParts()[0];
  if (first) return first;
  return {
    outer: null,
    card: null,
    deviceProjectWrapper: null,
    deviceProjectBar: null,
    deviceProjectBarVisible: false,
    snowOverlay: null,
    frostOverlay: null,
    isFloatingPill: false,
  };
}

export function collectSidePanelStickyHeaders(
  ctx: HostAdapterContext
): SidePanelStickyHeaderTargets {
  const wraps = new Set<HTMLElement>();
  const headers = new Set<HTMLElement>();
  const inners = new Set<HTMLElement>();
  const body = ctx.doc.body;
  const docEl = ctx.doc.documentElement;
  if (!body) {
    return { wraps: [], headers: [], inners: [] };
  }
  queryAllIsolated(ctx, ctx.doc, SIDE_PANEL_STICKY_HEADER_SEL, (header) => {
    const classified = classifySidePanelStickyHeader(ctx, header, body, docEl, FULL_PATH_OPTS);
    if (!classified) return;
    if (classified.wrap) wraps.add(classified.wrap);
    headers.add(classified.header);
    for (const inner of classified.inners) {
      inners.add(inner);
    }
  });
  return {
    wraps: Array.from(wraps),
    headers: Array.from(headers),
    inners: Array.from(inners),
  };
}

export function collectAuxSplitOverlayPanes(
  ctx: HostAdapterContext
): AuxSplitOverlayDescriptor[] {
  const out: AuxSplitOverlayDescriptor[] = [];
  queryAllIsolated(ctx, ctx.doc, AUX_SPLIT_THREE_LAYER_SEL, (splitRoot) => {
    if (!splitRoot.isConnected || splitRoot.closest(OWNED)) return;
    let overlaidPane: HTMLElement | null = null;
    let slidingPane: HTMLElement | null = null;
    for (const child of Array.from(splitRoot.children)) {
      if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
      if (child.hasAttribute('data-split-sash')) continue;
      if (!overlaidPane && child.hasAttribute('data-split-fill-edge')) {
        overlaidPane = child;
      } else if (!slidingPane) {
        slidingPane = child;
      }
    }
    if (!overlaidPane || overlaidPane.getAttribute('data-has-browser-hole') === 'true') {
      return;
    }
    const rawEdge = (overlaidPane.getAttribute('data-split-fill-edge') ?? '').trim().toLowerCase();
    const fillEdge: AuxSplitOverlayDescriptor['fillEdge'] =
      rawEdge === 'left' || rawEdge === 'top' || rawEdge === 'bottom' ? rawEdge : 'right';
    const rawTrans = (splitRoot.getAttribute('data-split-transition') ?? '').trim().toLowerCase();
    const transition: AuxSplitOverlayDescriptor['transition'] =
      rawTrans === 'maximizing' || rawTrans === 'restoring' ? rawTrans : null;
    const overlaid = overlaidPane.getAttribute('data-split-overlaid') === 'true';
    out.push({
      splitRoot,
      overlaidPane,
      slidingPane,
      fillEdge,
      transition,
      overlaid,
    });
  });
  return out;
}

export function collectFloatingComposerPresences(ctx: HostAdapterContext): HTMLElement[] {
  const out: HTMLElement[] = [];
  queryAllIsolated(ctx, ctx.doc, COMPOSER_FLOATING_PRESENCE_SEL, (el) => {
    if (isFloatingComposerPresenceEligible(el, true)) {
      out.push(el);
    }
  });
  return out;
}
