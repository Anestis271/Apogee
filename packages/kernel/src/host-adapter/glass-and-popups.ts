import type { SurfaceRole } from '@apogee/protocol';
import type { BoxRect } from '../dom-hub';
import {
  hasTruthyAttr,
  parseCssColorAlpha,
  queryAllIsolated,
  runIsolated,
  safeRect,
} from './color-utils';
import type { HostAdapterContext } from './context';
import {
  ARCHIVED_CHAT_BANNER_SEL,
  ARTIFACT_CARD_SEL,
  AUTOMATION_HEADER_CONTROL_SEL,
  AUTOMATION_PROMPT_TEXTAREA_SEL,
  AUTOMATION_TRIGGER_ANCHOR_SEL,
  BACKDROP_UNLOCK_SCROLLER_SEL,
  BROWSER_HOLE_ACTIVE_SEL,
  CHANGED_FILES_CARD_HEADER_SEL,
  CHANGED_FILES_CARD_SEL,
  CHAT_MENTION_MENU_SEL,
  CLOSED_POPUP_ANCESTOR_SEL,
  CODE_BLOCK_EXCLUDED_ANCESTOR_SEL,
  CODE_BLOCK_SURFACE_SEL,
  COMMENTABLE_CONTENT_SEL,
  COMMENT_BOX_SEL,
  COMMENT_BUBBLE_POPOVER_SEL,
  COMMENT_CARD_SEL,
  COMMENT_INLINE_ROW_SEL,
  COMMENT_PDF_POPOVER_SEL,
  COMMENT_SURFACE_SEL,
  COMPOSER_TRAY_CARD_SEL,
  CONVERSATION_TOP_FADE_VIEWPORT_SEL,
  DETACHED_POPUP_SEL,
  DIALOG_BACKDROP_EXPLICIT_SEL,
  DIALOG_POPUP_SEL,
  DIALOG_SURFACE_ANY_SEL,
  DIALOG_TREE_ANCESTOR_SEL,
  FASTPICK_OR_QUICK_INPUT_RAW_SEL,
  FASTPICK_POPUP_SEL,
  FLOATING_SCROLL_BTN_SEL,
  GLASS_PROTECTED_SURFACE_SEL,
  INSET_SHELL_SEL,
  MAIN_BODY_SEL,
  MENTION_MENU_SEL,
  MENU_POPUP_SEL,
  MODAL_OCCLUDER_SEL,
  NEW_SIDECAR_MODAL_SEL,
  OBSERVED_HOST_ATTRIBUTES,
  OVERVIEW_CARD_SEL,
  OVERVIEW_HOST_SEL,
  OVERVIEW_PANEL_SEL,
  OWNED,
  PAGE_GLASS_EXCLUDED_ANCESTOR_SEL,
  PLUGINS_ENV_SWITCHER_SEL,
  PLUGINS_FILTER_BTN_SEL,
  PLUGINS_SEARCH_FIELD_SEL,
  PLUGINS_SEARCH_INPUT_SEL,
  PLUGINS_SPOTLIGHT_CARD_SEL,
  PLUGINS_TABS_SEL,
  PLUGIN_DETAIL_SEL,
  PLUGIN_SUGGESTED_PROMPT_LIST_SEL,
  POPOVER_POPUP_SEL,
  POPUP_ANIM_WRAPPER_SEL,
  POPUP_ANY_SEL,
  POPUP_MUTATION_ATTRS,
  PORTAL_CHILD_POPUP_SEL,
  PORTAL_ROOT_SEL,
  QUICK_INPUT_POPUP_SEL,
  REMOTE_AUTOMATION_CARD_SEL,
  RUNNING_ITEMS_CARD_SEL,
  SETTINGS_EXCLUDED_SUBTREE_SEL,
  SETTINGS_MODAL_SEL,
  SETTINGS_SIDEBAR_SEL,
  SHEET_SEL,
  SIDECARS_VIEW_SEL,
  SIDE_PANEL_BODY_SEL,
  STAGE_PROTECTED_OVERLAY_SEL,
  STEP_PLAN_SEL,
  SWARM_BOARD_SEL,
  SWARM_CARD_SEL,
  SWARM_JUMP_BTN_SEL,
  TAKEOVER_CARD_SEL,
  TAKEOVER_FRAME_SEL,
  USER_BUBBLE_SEL,
} from './selectors';
import type {
  ComposerParts,
  ObservedHostAttributes,
  PopupFadeHostDescriptor,
  PopupFadeHostMode,
  PopupFadeRawPhase,
  PopupFadeSide,
  PopupFadeTiming,
  PopupPhaseSnapshot,
  SoftGlassTargetDescriptor,
} from './types';

// ---------------------------------------------------------------------------
// Canonical Popup-Phase, Dialog-Closed & Faded-Out SSOT
// ---------------------------------------------------------------------------

/**
 * Base UI can mount a rapidly re-opened submenu/popover with BOTH `data-open` and
 * `data-ending-style` (no `data-closed`) as its initial frame before removing `data-ending-style`
 * to animate in; treat this as actively opening, never as closed.
 */
function isReopeningWithEndingStyle(el: Element): boolean {
  return (
    hasTruthyAttr(el, 'data-open') &&
    !hasTruthyAttr(el, 'data-closed') &&
    hasTruthyAttr(el, 'data-ending-style') &&
    el.getAttribute('data-state') !== 'closed'
  );
}

export function isOpenPresentationPositioner(parent: HTMLElement | null): boolean {
  return (
    parent !== null &&
    parent.getAttribute('role') === 'presentation' &&
    hasTruthyAttr(parent, 'data-open') &&
    !hasTruthyAttr(parent, 'data-closed') &&
    parent.getAttribute('data-state') !== 'closed'
  );
}

/**
 * Floating UI / Base UI `<Positioner role="presentation">` mounts newly opened popups &
 * rapidly switched submenus with inline `opacity: 0` until coordinates resolve — sometimes
 * omitting `data-starting-style` on the inner popup. Hold `'starting'` until positioner
 * reveals so every submenu switch plays its full spring enter animation instead of snapping.
 */
function isFloatingUiPrePosition(el: Element): boolean {
  if (
    el.getAttribute('data-open') === 'false' ||
    hasTruthyAttr(el, 'data-closed') ||
    el.getAttribute('data-state') === 'closed'
  ) {
    return false;
  }
  const parent = el.parentElement;
  if (!isOpenPresentationPositioner(parent)) return false;
  const rawOp = parent!.style.opacity?.trim() ?? '';
  if (!rawOp) return false;
  const op = Number.parseFloat(rawOp);
  return Number.isFinite(op) && op <= 0.005;
}

/**
 * Canonical zero-reflow evaluation of a Base UI / Floating UI popup's live transition phase.
 * Single Source of Truth shared by `HostAdapter.collectPopupFadeHosts`, `theme-optics`
 * `preSyncTrackedPopupPhases`, and `SmoothHeight` popup-phase suppression.
 */
export function evaluatePopupPhase(el: Element | null | undefined): PopupPhaseSnapshot {
  if (!el) {
    return { phase: 'steady', instant: false, reopening: false, prePosition: false };
  }
  const instant = hasTruthyAttr(el, 'data-instant');
  const reopening = isReopeningWithEndingStyle(el);
  const prePosition = isFloatingUiPrePosition(el);
  let phase: PopupFadeRawPhase = 'steady';
  if (hasTruthyAttr(el, 'data-starting-style') || reopening || prePosition) {
    phase = 'starting';
  } else if (hasTruthyAttr(el, 'data-ending-style')) {
    phase = 'ending';
  }
  return { phase, instant, reopening, prePosition };
}

function isAlreadyGlassDialog(el: HTMLElement): boolean {
  return (
    el.getAttribute('data-apogee-glass-role') === 'dialog' &&
    (el.getAttribute('data-apogee-glass-host') === 'leaf-plate' ||
      el.getAttribute('data-apogee-glass-attached') === '1')
  );
}

/**
 * Evaluates whether `el` or an enclosing `[role="dialog"]` / `[role="alertdialog"]` /
 * `[data-modal-shell]` ancestor is actively in a Base UI `data-ending-style` exit transition
 * (strictly excluding `hidden` trees, `data-instant` dismisses, and open/reopening dialogs).
 * Note: throws on poisoned DOM nodes so callers (`isDialogClosed`) fail closed atomically.
 */
function findDialogEndingStateOrThrow(
  doc: Document,
  el: HTMLElement
): { ending: boolean; endingShell: HTMLElement | null } {
  let cur: HTMLElement | null = el;
  let ending = false;
  let endingShell: HTMLElement | null = null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (cur === el || cur.matches(DIALOG_TREE_ANCESTOR_SEL)) {
      if (cur.hidden || hasTruthyAttr(cur, 'data-instant')) {
        return { ending: false, endingShell: null };
      }
      // Base UI removes `data-open` (or sets `data-open="false"`) during an active close transition.
      // Any dialog still carrying truthy `data-open` alongside `data-ending-style` is reopening
      // (or conflicting with `data-state="closed"`) and MUST NOT be treated as an active exit.
      if (hasTruthyAttr(cur, 'data-ending-style') && !hasTruthyAttr(cur, 'data-open')) {
        ending = true;
        if (cur !== el && !endingShell) {
          endingShell = cur;
        }
      }
    }
    cur = cur.parentElement;
  }
  return { ending, endingShell };
}

function findDialogEndingState(
  doc: Document,
  el: HTMLElement
): { ending: boolean; endingShell: HTMLElement | null } {
  try {
    return findDialogEndingStateOrThrow(doc, el);
  } catch {
    return { ending: false, endingShell: null };
  }
}

/**
 * Canonical dialog-tree closed predicate shared by `collectSoftGlassTargets`,
 * `collectNonGlassModalOccluders`, `isEligibleGlassSettingsShell`, and `theme-optics` dialog
 * enter/exit choreography.
 *
 * Keeps an already-attached glass dialog alive while Base UI plays its `data-ending-style`
 * exit transition (exact parity with `isClosedPopup` and `isOverviewClosed`), while failing
 * closed immediately on bare `data-closed` (without `data-ending-style`), `data-instant`,
 * `hidden`, conflicting `[data-open][data-state="closed"]`, unattached closed dialogs, or
 * poisoned DOM nodes.
 */
export function isDialogClosed(doc: Document, el: HTMLElement | null | undefined): boolean {
  if (!el) return true;
  let cur: HTMLElement | null = el;
  try {
    const keepEndingAttached =
      isAlreadyGlassDialog(el) && findDialogEndingStateOrThrow(doc, el).ending;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      if (cur === el || cur.matches(DIALOG_TREE_ANCESTOR_SEL)) {
        if (cur.hidden) return true;
        if (
          !keepEndingAttached &&
          (hasTruthyAttr(cur, 'data-closed') || cur.getAttribute('data-state') === 'closed')
        ) {
          return true;
        }
      }
      cur = cur.parentElement;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Canonical visibility/fade-out predicate for persistent host floating controls (e.g. scroll-jump
 * buttons hidden via `opacity-0`, `pointer-events-none`, `hidden`, or inline/computed opacity).
 */
export function isElementFadedOut(
  ctx: HostAdapterContext,
  el: Element | null | undefined
): boolean {
  if (!(el instanceof HTMLElement) || !el.isConnected) return true;
  if (el.hidden) return true;
  if (
    el.classList.contains('opacity-0') ||
    el.classList.contains('pointer-events-none') ||
    el.classList.contains('hidden')
  ) {
    return true;
  }
  const inlineOp = el.style.opacity?.trim();
  if (inlineOp) {
    const parsed = Number.parseFloat(inlineOp);
    if (Number.isFinite(parsed) && parsed < 0.05) return true;
  }
  // Only inspect computed opacity when Apogee has not locked host opacity to 1 for
  // Backdrop-Root-free child fade forwarding.
  if (el.getAttribute('data-apogee-glass-role') !== 'floating-button') {
    const cs = ctx.safeComputedStyle(el);
    const rawOp = cs ? Number.parseFloat(cs.opacity) : 1;
    if (Number.isFinite(rawOp) && rawOp < 0.05) return true;
  }
  return false;
}

export function isFloatingButtonHidden(
  ctx: HostAdapterContext,
  el: Element | null | undefined
): boolean {
  return isElementFadedOut(ctx, el);
}

export function getObservedHostAttributes(): ObservedHostAttributes {
  return OBSERVED_HOST_ATTRIBUTES;
}

// ---------------------------------------------------------------------------
// Shared internal popup & overview helpers (used by SoftGlass & PopupFade collectors)
// ---------------------------------------------------------------------------

function isAlreadyGlassPopup(el: HTMLElement): boolean {
  return (
    el.getAttribute('data-apogee-glass-host') === 'leaf-plate' ||
    el.getAttribute('data-apogee-glass-attached') === '1' ||
    el.hasAttribute('data-apogee-popup-fade-host')
  );
}

function isEndingAttachedPopup(el: HTMLElement): boolean {
  return hasTruthyAttr(el, 'data-ending-style') && isAlreadyGlassPopup(el);
}

function isClosedPopup(el: HTMLElement): boolean {
  if (isReopeningWithEndingStyle(el)) return false;
  // Keep an already-attached popup mounted while its exit fade-out (`data-ending-style`) plays
  // so it fades out smoothly with Soft Glass rather than flashing back to opaque native fill.
  if (isEndingAttachedPopup(el)) return false;
  if (hasTruthyAttr(el, 'data-closed') || hasTruthyAttr(el, 'data-ending-style')) return true;
  if (el.getAttribute('data-state') === 'closed') return true;
  const closedAnc = el.closest<HTMLElement>(CLOSED_POPUP_ANCESTOR_SEL);
  if (closedAnc && !isEndingAttachedPopup(closedAnc)) return true;
  return false;
}

function isActivelyAnimatingPopup(el: HTMLElement): boolean {
  return (
    !el.hidden &&
    !isClosedPopup(el) &&
    (el.hasAttribute('data-open') ||
      hasTruthyAttr(el, 'data-starting-style') ||
      isAlreadyGlassPopup(el) ||
      el.getAttribute('data-state') === 'open' ||
      (el.getAttribute('data-open') !== 'false' && isOpenPresentationPositioner(el.parentElement)))
  );
}

function isOverviewAlreadyAttached(host: HTMLElement): boolean {
  return (
    isAlreadyGlassPopup(host) ||
    host.querySelector('[data-apogee-glass-host="leaf-plate"]') !== null
  );
}

function isOverviewClosed(host: HTMLElement): boolean {
  if (isReopeningWithEndingStyle(host)) return false;
  if (hasTruthyAttr(host, 'data-ending-style') && isOverviewAlreadyAttached(host)) {
    return false;
  }
  if (hasTruthyAttr(host, 'data-closed') || hasTruthyAttr(host, 'data-ending-style')) {
    return true;
  }
  return host.getAttribute('data-state') === 'closed';
}

function isOverviewHostAnimating(host: HTMLElement): boolean {
  return (
    !host.hidden &&
    !isOverviewClosed(host) &&
    (hasTruthyAttr(host, 'data-open') ||
      hasTruthyAttr(host, 'data-starting-style') ||
      isOverviewAlreadyAttached(host))
  );
}

function findInlineCardOverflowContainer(
  ctx: HostAdapterContext,
  card: HTMLElement
): { element: HTMLElement; mode: 'visible' | 'clip-x' } | null {
  let cur = card.parentElement;
  for (let depth = 0; depth < 4 && cur; depth += 1) {
    if (
      cur === ctx.doc.body ||
      cur === ctx.doc.documentElement ||
      cur.closest(OWNED) ||
      cur.closest(BROWSER_HOLE_ACTIVE_SEL) ||
      cur.matches(CONVERSATION_TOP_FADE_VIEWPORT_SEL) ||
      cur.matches(BACKDROP_UNLOCK_SCROLLER_SEL) ||
      cur.matches(GLASS_PROTECTED_SURFACE_SEL) ||
      cur.matches(STAGE_PROTECTED_OVERLAY_SEL)
    ) {
      break;
    }
    const prevMode = cur.getAttribute('data-apogee-glass-overflow-unlock');
    const st = ctx.safeComputedStyle(cur);
    const hasAutoY =
      cur.classList.contains('overflow-y-auto') ||
      cur.classList.contains('overflow-auto') ||
      cur.style.overflowY === 'auto' ||
      cur.style.overflowY === 'scroll' ||
      cur.style.overflow === 'auto' ||
      cur.style.overflow === 'scroll' ||
      prevMode === 'visible' ||
      prevMode === 'clip-x' ||
      st?.overflowY === 'auto' ||
      st?.overflowY === 'scroll';
    if (!hasAutoY) {
      cur = cur.parentElement;
      continue;
    }
    const hidesX =
      cur.classList.contains('overflow-x-hidden') ||
      cur.classList.contains('overflow-x-clip') ||
      cur.style.overflowX === 'hidden' ||
      cur.style.overflowX === 'clip' ||
      (prevMode !== 'clip-x' && (st?.overflowX === 'hidden' || st?.overflowX === 'clip'));
    if (hidesX) return null;

    const hasMaxHClass = Array.from(cur.classList).some(
      (cls) =>
        (cls.startsWith('max-h-') && cls !== 'max-h-none') ||
        (cls.startsWith('h-') &&
          cls !== 'h-auto' &&
          cls !== 'h-fit' &&
          cls !== 'h-max' &&
          cls !== 'h-min')
    );
    const maxHInline = cur.style.maxHeight?.trim() ?? '';
    const maxHComputed = st?.maxHeight?.trim() ?? '';
    const heightInline = cur.style.height?.trim() ?? '';
    const hasBoundedHeight =
      hasMaxHClass ||
      (maxHInline.length > 0 && maxHInline !== 'none') ||
      (maxHComputed.length > 0 && maxHComputed !== 'none') ||
      (heightInline.length > 0 && heightInline !== 'auto');
    return {
      element: cur,
      mode: hasBoundedHeight ? 'clip-x' : 'visible',
    };
  }
  return null;
}

function isShellStopBoundary(doc: Document, el: HTMLElement): boolean {
  return (
    el === doc.body ||
    el === doc.documentElement ||
    el.id === 'root' ||
    el.classList.contains('agy-shell') ||
    el.matches(INSET_SHELL_SEL) ||
    el.closest(OWNED) !== null
  );
}

function hasVisibleBackdropSurface(ctx: HostAdapterContext, cand: HTMLElement): boolean {
  if (
    cand.getAttribute('data-apogee-dialog-backdrop') === 'ancestor' &&
    (cand.getAttribute('data-apogee-dialog-phase') === 'starting' ||
      cand.getAttribute('data-apogee-dialog-phase') === 'exiting')
  ) {
    return true;
  }
  const cs = ctx.safeComputedStyle(cand);
  if (!cs) return false;
  if (parseCssColorAlpha(cs.backgroundColor) > 0.01) return true;
  const bgImg = cs.backgroundImage?.trim() ?? '';
  if (bgImg && bgImg !== 'none') return true;
  const bf = (
    cs.backdropFilter ||
    (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter ||
    ''
  ).trim();
  if (bf && bf !== 'none') return true;
  return false;
}

function isFixedPositioned(ctx: HostAdapterContext, el: HTMLElement): boolean {
  if (el.classList.contains('fixed')) return true;
  return ctx.safeComputedStyle(el)?.position === 'fixed';
}

const INTERACTIVE_NON_BACKDROP_TAGS = new Set([
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'A',
  'AUDIO',
  'VIDEO',
  'IFRAME',
  'CANVAS',
  'IMG',
]);

function tryMeasureBackdropRect(
  el: HTMLElement
): { ok: true; rect: BoxRect | null } | { ok: false } {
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
      return { ok: true, rect: null };
    }
    return {
      ok: true,
      rect: { top: r.top, left: r.left, width: r.width, height: r.height },
    };
  } catch {
    return { ok: false };
  }
}

function isFullViewportOverlay(
  ctx: HostAdapterContext,
  el: HTMLElement,
  minViewportRatio: number
): boolean {
  const view = ctx.doc.defaultView;
  const vw = view?.innerWidth ?? 0;
  const vh = view?.innerHeight ?? 0;
  const measured = tryMeasureBackdropRect(el);
  if (!measured.ok) return false;
  if (measured.rect !== null) {
    const minW = vw > 0 ? Math.max(200, vw * minViewportRatio) : 200;
    const minH = vh > 0 ? Math.max(150, vh * minViewportRatio) : 150;
    return measured.rect.width >= minW && measured.rect.height >= minH;
  }
  if (el.classList.contains('inset-0')) return true;
  const cs = ctx.safeComputedStyle(el);
  if (
    cs &&
    cs.top === '0px' &&
    cs.left === '0px' &&
    (cs.right === '0px' || cs.width === '100%' || cs.width === '100vw') &&
    (cs.bottom === '0px' || cs.height === '100%' || cs.height === '100vh')
  ) {
    return true;
  }
  return false;
}

function isInertBackdropWalkSkipNode(ctx: HostAdapterContext, el: HTMLElement): boolean {
  if (
    el.hasAttribute('data-base-ui-focus-guard') ||
    el.hasAttribute('data-focus-guard') ||
    el.tagName === 'SCRIPT' ||
    el.tagName === 'STYLE' ||
    el.tagName === 'TEMPLATE'
  ) {
    return true;
  }
  return (
    el.tagName === 'SPAN' &&
    el.childElementCount === 0 &&
    (el.textContent?.trim().length ?? 0) === 0 &&
    !hasVisibleBackdropSurface(ctx, el)
  );
}

function findDialogBackdropElement(
  ctx: HostAdapterContext,
  dialog: HTMLElement,
  modalWrapper: HTMLElement | null
): HTMLElement | null {
  const doc = ctx.doc;

  const isActualDialogNode = (cand: HTMLElement): boolean =>
    cand.matches(DIALOG_SURFACE_ANY_SEL) ||
    cand.matches(DIALOG_POPUP_SEL) ||
    (cand.hasAttribute('data-modal-shell') &&
      !cand.matches(DIALOG_BACKDROP_EXPLICIT_SEL) &&
      cand.getAttribute('role') !== 'presentation');

  const isSafeBackdropCandidate = (cand: HTMLElement): boolean =>
    !isShellStopBoundary(doc, cand) &&
    !isActualDialogNode(cand) &&
    cand.querySelector(DIALOG_SURFACE_ANY_SEL) === null &&
    cand.querySelector(DIALOG_POPUP_SEL) === null;

  const checkSiblingBackdrop = (
    sib: HTMLElement,
    parentCoversOverlay: boolean
  ): 'match' | 'skip' | 'stop' => {
    if (sib.closest(OWNED) !== null) return 'skip';
    if (
      sib.id === 'root' ||
      sib.classList.contains('agy-shell') ||
      sib.matches(INSET_SHELL_SEL)
    ) {
      return 'stop';
    }
    if (sib.matches(DIALOG_BACKDROP_EXPLICIT_SEL)) {
      return isSafeBackdropCandidate(sib) ? 'match' : 'stop';
    }
    if (isInertBackdropWalkSkipNode(ctx, sib)) {
      return 'skip';
    }
    if (
      INTERACTIVE_NON_BACKDROP_TAGS.has(sib.tagName) ||
      isActualDialogNode(sib) ||
      sib.matches(PORTAL_ROOT_SEL) ||
      sib.querySelector(DIALOG_SURFACE_ANY_SEL) !== null ||
      sib.querySelector(DIALOG_POPUP_SEL) !== null
    ) {
      return 'stop';
    }
    if (sib.childElementCount > 0 || (sib.textContent?.trim().length ?? 0) > 0) {
      return 'stop';
    }
    const cs = ctx.safeComputedStyle(sib);
    const isFixed = sib.classList.contains('fixed') || cs?.position === 'fixed';
    const isAbsoluteInOverlay =
      parentCoversOverlay && (sib.classList.contains('absolute') || cs?.position === 'absolute');
    if (!isFixed && !isAbsoluteInOverlay) {
      return 'stop';
    }
    const measured = tryMeasureBackdropRect(sib);
    if (!measured.ok) {
      return 'stop';
    }
    if (measured.rect !== null) {
      const view = doc.defaultView;
      const vw = view?.innerWidth ?? 0;
      const vh = view?.innerHeight ?? 0;
      const minW = vw > 0 ? Math.max(200, vw * 0.6) : 200;
      const minH = vh > 0 ? Math.max(150, vh * 0.6) : 150;
      if (measured.rect.width < minW || measured.rect.height < minH) {
        return 'stop';
      }
    }
    return hasVisibleBackdropSurface(ctx, sib) ? 'match' : 'skip';
  };

  let cur: HTMLElement | null = dialog;
  for (let depth = 0; depth <= 4 && cur; depth += 1) {
    if (
      isShellStopBoundary(doc, cur) ||
      cur.matches(MAIN_BODY_SEL) ||
      cur.matches(SIDE_PANEL_BODY_SEL) ||
      cur.matches(SHEET_SEL)
    ) {
      break;
    }

    const parent: HTMLElement | null = cur.parentElement;
    const parentCoversOverlay = Boolean(
      parent &&
        (parent === doc.body ||
          isFixedPositioned(ctx, parent) ||
          isFullViewportOverlay(ctx, parent, 0.85))
    );

    // 1. Prefer preceding sibling backdrop at this level (skips Base UI / Radix focus guards).
    let sib = cur.previousElementSibling;
    for (let steps = 0; steps < 8 && sib; steps += 1) {
      if (sib instanceof HTMLElement) {
        const verdict = checkSiblingBackdrop(sib, parentCoversOverlay);
        if (verdict === 'match') return sib;
        if (verdict === 'stop') break;
      }
      sib = sib.previousElementSibling;
    }

    // 2. Check whether this ancestor wrapper itself paints the full-viewport dimming scrim.
    if (cur !== dialog) {
      if (cur === modalWrapper && hasVisibleBackdropSurface(ctx, cur)) {
        return cur;
      }
      if (
        isFixedPositioned(ctx, cur) &&
        isFullViewportOverlay(ctx, cur, 0.85) &&
        hasVisibleBackdropSurface(ctx, cur)
      ) {
        return cur;
      }
    }

    // 3. Inside an enclosing modal/portal wrapper (never directly on document.body), also handle
    //    rare `[dialog, -z-10 backdrop]` sibling order.
    if (parent && parent !== doc.body && parent !== doc.documentElement) {
      let nextSib = cur.nextElementSibling;
      for (let steps = 0; steps < 4 && nextSib; steps += 1) {
        if (nextSib instanceof HTMLElement) {
          const verdict = checkSiblingBackdrop(nextSib, parentCoversOverlay);
          if (verdict === 'match') return nextSib;
          if (verdict === 'stop') break;
        }
        nextSib = nextSib.nextElementSibling;
      }
    }

    cur = parent;
  }

  return null;
}

function hasNonOwnedContent(el: HTMLElement): boolean {
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) {
      if ((node as Element).getAttribute('data-apogee-owned') !== '1') return true;
    } else if (node.nodeType === 3 && (node.nodeValue?.trim().length ?? 0) > 0) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Plane-2 Soft Glass Target Collector (Per-Category / Per-Element Isolation)
// ---------------------------------------------------------------------------

export function collectSoftGlassTargets(
  ctx: HostAdapterContext,
  surfaceRole: SurfaceRole = 'primary'
): SoftGlassTargetDescriptor[] {
  const out: SoftGlassTargetDescriptor[] = [];
  const seen = new Set<HTMLElement>();
  const hasLayout = ctx.hasActiveLayoutEngine();

  const hasLaidOutAncestor = (el: HTMLElement): boolean => {
    let cur = el.parentElement;
    while (cur && cur !== ctx.doc.documentElement) {
      if (safeRect(cur) !== null) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const canAccept = (
    el: HTMLElement,
    requireNonZeroRect: boolean,
    allowSelfZeroOpacity = false,
    allowAnimatingAncestorZeroOpacity = false
  ): BoxRect | null | false => {
    if (seen.has(el) || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) return false;
    if (!ctx.isVisibleInTree(el, 5, allowSelfZeroOpacity, allowAnimatingAncestorZeroOpacity)) {
      return false;
    }
    const rect = safeRect(el);
    if (rect !== null) {
      if (rect.width < 8 || rect.height < 8) return false;
    } else if (requireNonZeroRect || hasLayout || hasLaidOutAncestor(el)) {
      return false;
    }
    return rect;
  };

  const isInsideAccepted = (el: HTMLElement): boolean => {
    let cur = el.parentElement;
    while (cur) {
      if (seen.has(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  };

  if (surfaceRole === 'sub-panel') {
    // 1. Bounded Swarm Overview / Graph detail / Modal / Toast cards (NEVER unbounded .feed .msg or .o2-mrow!)
    let threadFallbackIdx = 0;
    queryAllIsolated(ctx, ctx.doc, SWARM_CARD_SEL, (card) => {
      const isTopOverlay =
        card.classList.contains('gif-modal-card') || card.classList.contains('toast');
      if (!isTopOverlay && !card.closest(SWARM_BOARD_SEL)) return;
      if (card.closest('.feed .msg, .o2-mrow')) return;
      if (isInsideAccepted(card)) return;
      const rect = canAccept(card, false, false, true);
      if (rect === false) return;

      let smoothHeightKey: string | undefined;
      let disableSmoothHeight = true;
      if (card.classList.contains('o2-prog')) {
        smoothHeightKey = 'o2-prog';
        disableSmoothHeight = false;
      } else if (card.classList.contains('o2-th')) {
        const tidAttr = card
          .querySelector<HTMLElement>('[data-o2t]')
          ?.getAttribute('data-o2t')
          ?.trim();
        smoothHeightKey = tidAttr ? `o2-th:${tidAttr}` : `o2-th:#${threadFallbackIdx}`;
        threadFallbackIdx += 1;
        disableSmoothHeight = false;
      } else if (card.classList.contains('o2-run')) {
        smoothHeightKey = 'o2-run';
        disableSmoothHeight = false;
      } else if (card.classList.contains('hv-card')) {
        smoothHeightKey = 'hv-card';
        disableSmoothHeight = false;
      }

      const fallbackRadius =
        card.classList.contains('o2-goal') ||
        card.classList.contains('o2-run') ||
        card.classList.contains('o2-reel') ||
        card.classList.contains('hv-card') ||
        card.classList.contains('gif-modal-card')
          ? 12
          : 10;

      const isFloatingOverlayCard = isTopOverlay || card.classList.contains('hv-card');

      seen.add(card);
      out.push({
        element: card,
        role: 'swarm-card',
        mountMode: 'leaf-plate',
        radiusPx: ctx.sampleNativeRadiusPx(card, fallbackRadius, rect),
        disableSmoothHeight,
        smoothHeightKey,
        gpuGlassEligible: !isFloatingOverlayCard,
      });
    });

    // 2. Swarm floating `#jump-latest` (`↓ Latest`) pill button (native `.jump` plays an
    // opacity: 0 `rise` entrance animation when `.hidden` is removed, so allow Frame-0 opacity).
    queryAllIsolated(ctx, ctx.doc, SWARM_JUMP_BTN_SEL, (btn) => {
      if (!btn.closest(SWARM_BOARD_SEL) || isInsideAccepted(btn)) return;
      const rect = canAccept(btn, false, true, true);
      if (rect === false) return;
      const pillFallback =
        rect && rect.height >= 8 ? Math.min(rect.width, rect.height) * 0.5 : 14;
      seen.add(btn);
      out.push({
        element: btn,
        role: 'floating-button',
        mountMode: 'leaf-plate',
        radiusPx: ctx.sampleNativeRadiusPx(btn, pillFallback, rect),
        disableSmoothHeight: true,
      });
    });

    return out;
  }

  // 1. ALL Flattened Prompt Composer cards (main + subagent + maximized-pane floating composer) & standalone Device/Project pills
  let composers: ComposerParts[] = [];
  runIsolated(ctx, () => {
    composers = ctx.collectComposerParts();
  });
  for (let i = 0; i < composers.length; i += 1) {
    const composer = composers[i];
    runIsolated(ctx, () => {
      if (composer.floatingShell && composer.outer) {
        const rect = canAccept(composer.outer, false, false, true);
        if (rect !== false) {
          seen.add(composer.outer);
          if (composer.card) seen.add(composer.card);
          const fallbackRadius = composer.isFloatingPill
            ? composer.outer.getAttribute('data-has-status') === 'true'
              ? 18
              : 22
            : 16;
          out.push({
            element: composer.outer,
            role: 'composer',
            mountMode: 'leaf-plate',
            radiusPx: ctx.sampleNativeRadiusPx(composer.outer, fallbackRadius, rect, true),
            disableSmoothHeight: true,
            innerClearElement: composer.card,
            isFloatingComposer: true,
            ...(composer.floatingShelf ? { floatingShelfElement: composer.floatingShelf } : {}),
            ...(composer.floatingPresence
              ? { floatingPresenceElement: composer.floatingPresence }
              : {}),
          });
        }
      } else if (composer.card) {
        const rect = canAccept(composer.card, false);
        if (rect !== false) {
          seen.add(composer.card);
          out.push({
            element: composer.card,
            role: 'composer',
            mountMode: 'leaf-plate',
            radiusPx: ctx.sampleNativeRadiusPx(composer.card, 20, rect),
            disableSmoothHeight: composer.isFloatingPill,
          });
        }
      }
    });

    runIsolated(ctx, () => {
      if (composer.deviceProjectBar && composer.deviceProjectBarVisible) {
        const rect = canAccept(composer.deviceProjectBar, true);
        if (rect !== false && rect) {
          seen.add(composer.deviceProjectBar);
          const pillRadius = Number(Math.max(12, Math.min(24, rect.height / 2)).toFixed(2));
          out.push({
            element: composer.deviceProjectBar,
            role: 'composer-context-bar',
            mountMode: 'leaf-plate',
            radiusPx: pillRadius,
            gpuGlassEligible: true,
          });
        }
      }
    });
  }

  // 1b. Composer Takeover & Status Banners (terminated subagent banner, interaction takeover cards, archived chat banner)
  queryAllIsolated(ctx, ctx.doc, TAKEOVER_FRAME_SEL, (frame) => {
    if (frame.closest(BROWSER_HOLE_ACTIVE_SEL)) return;
    const rect = canAccept(frame, false);
    if (rect === false) return;
    let innerCard: HTMLElement | null = null;
    for (const child of Array.from(frame.children)) {
      if (
        child instanceof HTMLElement &&
        child.matches(TAKEOVER_CARD_SEL) &&
        !child.closest(OWNED)
      ) {
        innerCard = child;
        break;
      }
    }
    seen.add(frame);
    out.push({
      element: frame,
      role: 'takeover-card',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(innerCard ?? frame, 20, rect),
      innerClearElement: innerCard,
    });
  });

  queryAllIsolated(ctx, ctx.doc, ARCHIVED_CHAT_BANNER_SEL, (banner) => {
    const enclosingFrame = banner.closest<HTMLElement>(TAKEOVER_FRAME_SEL);
    if (enclosingFrame && seen.has(enclosingFrame)) return;
    const rect = canAccept(banner, false);
    if (rect === false) return;
    seen.add(banner);
    out.push({
      element: banner,
      role: 'takeover-card',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(banner, 16, rect),
      disableSmoothHeight: true,
    });
  });

  // 1c. Composer Tray Cards (Queued Messages, notification/error cards, dictation prompt, admin/feature banners)
  queryAllIsolated(ctx, ctx.doc, COMPOSER_TRAY_CARD_SEL, (card) => {
    if (isInsideAccepted(card)) return;
    const hasFadeInAnim =
      card.classList.contains('animate-in') || card.classList.contains('fade-in');
    const rect = canAccept(card, false, hasFadeInAnim, true);
    if (rect === false) return;
    let scrollBodyElement: HTMLElement | null = null;
    const st = ctx.safeComputedStyle(card);
    const hasScrollableOverflow =
      card.classList.contains('overflow-y-auto') ||
      card.classList.contains('overflow-auto') ||
      card.style.overflowY === 'auto' ||
      card.style.overflowY === 'scroll' ||
      st?.overflowY === 'auto' ||
      st?.overflowY === 'scroll';
    if (hasScrollableOverflow) {
      const directChildren = Array.from(card.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
      );
      const textFg =
        directChildren.find(
          (c) => c.tagName === 'DIV' && c.classList.contains('text-foreground')
        ) ?? directChildren.find((c) => c.classList.contains('text-foreground'));
      if (textFg) {
        scrollBodyElement = textFg;
      }
    }
    seen.add(card);
    out.push({
      element: card,
      role: 'composer-tray-card',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(card, 16, rect),
      disableSmoothHeight: true,
      ...(scrollBodyElement ? { scrollBodyElement } : {}),
    });
  });

  // 2. User Message Bubbles (regular user messages, Proceeded/Auto-Proceeded pills, Rewind request bubbles)
  queryAllIsolated(ctx, ctx.doc, USER_BUBBLE_SEL, (bubble) => {
    if (bubble.closest(SETTINGS_MODAL_SEL) !== null) return;
    // Never inject a leaf-plate into Antigravity's empty `.agy-user-bubble` placeholder
    // inside `.agy-user-bubble-frame` (which Tailwind hides via `&:has(>.agy-user-bubble-frame>:empty)`).
    if (
      bubble.parentElement?.classList.contains('agy-user-bubble-frame') &&
      !hasNonOwnedContent(bubble)
    ) {
      return;
    }
    const rect = canAccept(bubble, false);
    if (rect === false) return;
    seen.add(bubble);
    out.push({
      element: bubble,
      role: 'user-bubble',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(bubble, 20, rect),
      gpuGlassEligible: true,
    });
  });

  // 2b. Inline Changed Files Cards (collapsed summary bar & expanded file list)
  queryAllIsolated(ctx, ctx.doc, CHANGED_FILES_CARD_SEL, (card) => {
    if (card.closest(BROWSER_HOLE_ACTIVE_SEL) || card.closest(SETTINGS_MODAL_SEL) !== null) return;
    const rect = canAccept(card, false);
    if (rect === false) return;
    const header = card.querySelector<HTMLElement>(CHANGED_FILES_CARD_HEADER_SEL);
    const radiusSource = header && !header.closest(OWNED) ? header : card;
    const overflowUnlock = findInlineCardOverflowContainer(ctx, card);
    seen.add(card);
    out.push({
      element: card,
      role: 'changed-files-card',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(radiusSource, 12, rect),
      gpuGlassEligible: true,
      ...(overflowUnlock
        ? {
            overflowUnlockElement: overflowUnlock.element,
            overflowUnlockMode: overflowUnlock.mode,
          }
        : {}),
    });
  });

  // 2c. Inline Artifact / Implementation Plan Cards (with or without Proceed action button)
  queryAllIsolated(ctx, ctx.doc, ARTIFACT_CARD_SEL, (card) => {
    if (card.closest(BROWSER_HOLE_ACTIVE_SEL) || card.closest(SETTINGS_MODAL_SEL) !== null) return;
    const rect = canAccept(card, false);
    if (rect === false) return;
    const overflowUnlock = findInlineCardOverflowContainer(ctx, card);
    seen.add(card);
    out.push({
      element: card,
      role: 'artifact-card',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(card, 16, rect),
      gpuGlassEligible: true,
      ...(overflowUnlock
        ? {
            overflowUnlockElement: overflowUnlock.element,
            overflowUnlockMode: overflowUnlock.mode,
          }
        : {}),
    });
  });

  // 2d. Inline Step Plan / Checklist Cards (`update_steps` live & expanded checklist panels)
  queryAllIsolated(ctx, ctx.doc, STEP_PLAN_SEL, (card) => {
    if (card.closest(BROWSER_HOLE_ACTIVE_SEL) || card.closest(SETTINGS_MODAL_SEL) !== null) return;
    const rect = canAccept(card, false);
    if (rect === false) return;
    const overflowUnlock = findInlineCardOverflowContainer(ctx, card);
    seen.add(card);
    out.push({
      element: card,
      role: 'step-plan',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(card, 12, rect),
      gpuGlassEligible: true,
      ...(overflowUnlock
        ? {
            overflowUnlockElement: overflowUnlock.element,
            overflowUnlockMode: overflowUnlock.mode,
          }
        : {}),
    });
  });

  // 2e. Inline Conversation Code Blocks & Mermaid Diagrams (`.md-code-surface`, `.mermaid-wrapper`)
  // Strictly scoped to `autoscroll-viewport` (never side-panel viewers without scroll groups)
  // and strictly non-nested (excludes nested `.md-code-surface` inside markdown preview, user
  // bubbles, dialogs, overview, popovers, comments, or other accepted Soft Glass hosts).
  queryAllIsolated(ctx, ctx.doc, CODE_BLOCK_SURFACE_SEL, (block) => {
    if (block.closest(BROWSER_HOLE_ACTIVE_SEL)) return;
    if (block.closest(CONVERSATION_TOP_FADE_VIEWPORT_SEL) === null) return;
    if (block.closest(SIDE_PANEL_BODY_SEL) !== null) return;
    if (
      block.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null ||
      block.closest(CODE_BLOCK_EXCLUDED_ANCESTOR_SEL) !== null
    ) {
      return;
    }
    if (isInsideAccepted(block)) return;
    const rect = canAccept(block, false);
    if (rect === false) return;
    const overflowUnlock = findInlineCardOverflowContainer(ctx, block);
    seen.add(block);
    out.push({
      element: block,
      role: 'code-block',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(block, 12, rect),
      gpuGlassEligible: true,
      ...(overflowUnlock
        ? {
            overflowUnlockElement: overflowUnlock.element,
            overflowUnlockMode: overflowUnlock.mode,
          }
        : {}),
    });
  });

  // 2f. Automation & Plugins Page Curated Soft Glass Controls & Hero Cards
  // Strictly bounded (never unbounded plugin marketplace grids) & strictly non-nested:
  // collect all page candidates first, sort strictly outer-DOM-ancestors-first, then accept so
  // nested controls/cards in any permutation can never produce nested Soft Glass descriptors.
  interface PendingPageGlassCandidate {
    readonly element: HTMLElement;
    readonly role: 'page-card' | 'page-control';
    readonly fallbackRadius: number;
    readonly radiusSource?: HTMLElement;
    readonly disableSmoothHeight: boolean;
    readonly innerClearElement?: HTMLElement | null;
  }
  const pageCandidates: PendingPageGlassCandidate[] = [];
  const queuedPageEls = new Set<HTMLElement>();

  const queuePageCandidate = (cand: PendingPageGlassCandidate) => {
    if (queuedPageEls.has(cand.element)) return;
    if (cand.element.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null) return;
    queuedPageEls.add(cand.element);
    pageCandidates.push(cand);
  };

  // Automation remote-setup hero callout card
  queryAllIsolated(ctx, ctx.doc, REMOTE_AUTOMATION_CARD_SEL, (card) => {
    if (card.closest(SIDECARS_VIEW_SEL) === null) return;
    queuePageCandidate({
      element: card,
      role: 'page-card',
      fallbackRadius: 12,
      disableSmoothHeight: true,
    });
  });

  // Automation Create/Edit Triggers card & Instructions textarea wrapper
  queryAllIsolated(ctx, ctx.doc, NEW_SIDECAR_MODAL_SEL, (modal) => {
    if (
      modal.closest(OWNED) !== null ||
      modal.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
      modal.closest(PAGE_GLASS_EXCLUDED_ANCESTOR_SEL) !== null
    ) {
      return;
    }
    queryAllIsolated(ctx, modal, AUTOMATION_TRIGGER_ANCHOR_SEL, (anchor) => {
      if (anchor.closest(OWNED) !== null) return;
      let card: HTMLElement | null = null;
      let cur = anchor.parentElement;
      while (cur && cur !== modal && cur.tagName !== 'SECTION') {
        if (cur.classList.contains('rounded-xl') && cur.classList.contains('border')) {
          card = cur;
          break;
        }
        cur = cur.parentElement;
      }
      if (!card) return;
      queuePageCandidate({
        element: card,
        role: 'page-card',
        fallbackRadius: 12,
        disableSmoothHeight: false,
      });
    });

    queryAllIsolated(ctx, modal, AUTOMATION_PROMPT_TEXTAREA_SEL, (textarea) => {
      if (textarea.tagName !== 'TEXTAREA' || textarea.closest(OWNED) !== null) return;
      const parent = textarea.parentElement;
      if (
        !parent ||
        parent.tagName !== 'DIV' ||
        parent === modal ||
        parent.closest(OWNED) !== null ||
        parent.closest(BROWSER_HOLE_ACTIVE_SEL) !== null
      ) {
        return;
      }
      const nonOwnedChildren = Array.from(parent.children).filter(
        (c) => c.getAttribute('data-apogee-owned') !== '1'
      );
      if (nonOwnedChildren.length !== 1 || nonOwnedChildren[0] !== textarea) return;
      queuePageCandidate({
        element: parent,
        role: 'page-card',
        fallbackRadius: 12,
        radiusSource: textarea,
        disableSmoothHeight: true,
        innerClearElement: textarea,
      });
    });
  });

  // Plugins Marketplace Featured Spotlight hero card
  queryAllIsolated(ctx, ctx.doc, PLUGINS_SPOTLIGHT_CARD_SEL, (card) => {
    queuePageCandidate({
      element: card,
      role: 'page-card',
      fallbackRadius: 24,
      disableSmoothHeight: true,
    });
  });

  // Plugin Detail suggested prompt starter card
  queryAllIsolated(ctx, ctx.doc, PLUGIN_SUGGESTED_PROMPT_LIST_SEL, (card) => {
    if (card.closest(PLUGIN_DETAIL_SEL) === null) return;
    queuePageCandidate({
      element: card,
      role: 'page-card',
      fallbackRadius: 16,
      disableSmoothHeight: true,
    });
  });

  // Automation header pill buttons (`Create with prompt`, `New`)
  queryAllIsolated(ctx, ctx.doc, AUTOMATION_HEADER_CONTROL_SEL, (btn) => {
    if (btn.closest(SIDECARS_VIEW_SEL) === null) return;
    queuePageCandidate({
      element: btn,
      role: 'page-control',
      fallbackRadius: 16,
      disableSmoothHeight: true,
    });
  });

  // Plugins sticky header pill controls: tabs, environment switcher, filter button, search field
  queryAllIsolated(
    ctx,
    ctx.doc,
    `${PLUGINS_TABS_SEL},${PLUGINS_ENV_SWITCHER_SEL},${PLUGINS_FILTER_BTN_SEL}`,
    (ctrl) => {
      queuePageCandidate({
        element: ctrl,
        role: 'page-control',
        fallbackRadius: 16,
        disableSmoothHeight: true,
      });
    }
  );

  queryAllIsolated(ctx, ctx.doc, PLUGINS_SEARCH_INPUT_SEL, (input) => {
    const field = input.closest<HTMLElement>(PLUGINS_SEARCH_FIELD_SEL);
    if (!field) return;
    queuePageCandidate({
      element: field,
      role: 'page-control',
      fallbackRadius: 16,
      disableSmoothHeight: true,
    });
  });

  const computeDomDepth = (el: HTMLElement): number => {
    let depth = 0;
    let cur: HTMLElement | null = el.parentElement;
    while (cur) {
      depth += 1;
      cur = cur.parentElement;
    }
    return depth;
  };

  pageCandidates
    .map((cand, index) => ({ cand, depth: computeDomDepth(cand.element), index }))
    .sort((a, b) => a.depth - b.depth || a.index - b.index)
    .forEach(({ cand }) => {
      if (isInsideAccepted(cand.element)) return;
      const rect = canAccept(cand.element, false);
      if (rect === false) return;
      seen.add(cand.element);
      out.push({
        element: cand.element,
        role: cand.role,
        mountMode: 'leaf-plate',
        radiusPx: ctx.sampleNativeRadiusPx(
          cand.radiusSource ?? cand.element,
          cand.fallbackRadius,
          rect
        ),
        disableSmoothHeight: cand.disableSmoothHeight,
        ...(cand.innerClearElement ? { innerClearElement: cand.innerClearElement } : {}),
        gpuGlassEligible: true,
      });
    });

  // 3. Overview Panel (`single` vs `cards` strictly mutually exclusive)
  queryAllIsolated(ctx, ctx.doc, OVERVIEW_HOST_SEL, (host) => {
    if (host.closest(OWNED) || host.closest(BROWSER_HOLE_ACTIVE_SEL) || isOverviewClosed(host)) {
      return;
    }
    const overviewAnimating = isOverviewHostAnimating(host);
    if (!ctx.isVisibleInTree(host, 5, overviewAnimating, overviewAnimating)) return;
    const panel = host.querySelector<HTMLElement>(OVERVIEW_PANEL_SEL);
    const layout = panel?.getAttribute('data-layout');
    const isCardsLayout =
      layout === 'cards' || host.getAttribute('data-cards-overlay') === 'true';

    if (isCardsLayout) {
      queryAllIsolated(ctx, host, OVERVIEW_CARD_SEL, (card) => {
        const cardAnimating = overviewAnimating || hasTruthyAttr(card, 'data-starting-style');
        const rect = canAccept(card, false, cardAnimating, cardAnimating);
        if (rect === false) return;
        seen.add(card);
        out.push({
          element: card,
          role: 'overview',
          mountMode: 'leaf-plate',
          radiusPx: ctx.sampleNativeRadiusPx(card, 16, rect),
        });
      });
    } else if (layout === 'single' || panel !== null || !isCardsLayout) {
      const rect = canAccept(host, false, overviewAnimating, overviewAnimating);
      if (rect !== false) {
        seen.add(host);
        out.push({
          element: host,
          role: 'overview',
          mountMode: 'leaf-plate',
          radiusPx: ctx.sampleNativeRadiusPx(host, 12, rect),
        });
      }
    }
  });

  // 4. Menus (Model Picker, DOM-child Level-2/Level-3 submenus, Permissions menu — ALWAYS leaf-plate)
  queryAllIsolated(ctx, ctx.doc, MENU_POPUP_SEL, (menu) => {
    if (isClosedPopup(menu)) return;
    const anim = isActivelyAnimatingPopup(menu);
    const rect = canAccept(menu, false, anim, anim);
    if (rect === false) return;
    seen.add(menu);
    out.push({
      element: menu,
      role: 'menu',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(menu, 10, rect),
    });
  });

  // 5. Popovers, Select Dropdowns, Hover Cards, Composer Typeahead Mention Menus & Comment Boxes/Cards
  queryAllIsolated(ctx, ctx.doc, POPOVER_POPUP_SEL, (popover) => {
    if (isClosedPopup(popover)) return;
    const isCommentBox = popover.matches(COMMENT_BOX_SEL);
    const isCommentCard = !isCommentBox && popover.matches(COMMENT_CARD_SEL);
    const isCommentSurface = isCommentBox || isCommentCard;
    if (
      isCommentSurface &&
      (isInsideAccepted(popover) ||
        popover.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null)
    ) {
      return;
    }
    const anim = !isCommentSurface && isActivelyAnimatingPopup(popover);
    const rect = canAccept(popover, false, anim, anim);
    if (rect === false) return;
    const isHoverCard = !isCommentSurface && popover.hasAttribute('data-hover-card-popup');
    const isMentionMenu = !isCommentSurface && popover.matches(MENTION_MENU_SEL);
    const isChatMentionMenu = !isCommentSurface && popover.matches(CHAT_MENTION_MENU_SEL);
    let scrollBodyElement: HTMLElement | null = null;
    let commentEditorElement: HTMLElement | null = null;
    let commentContainerElement: HTMLElement | null = null;
    if (isCommentSurface) {
      if (isCommentBox) {
        const editor = popover.querySelector<HTMLElement>('[contenteditable="true"].bg-secondary');
        if (editor && !editor.closest(OWNED)) {
          commentEditorElement = editor;
        }
      }
      const commentable = popover.closest<HTMLElement>(COMMENTABLE_CONTENT_SEL);
      if (commentable && !commentable.closest(OWNED)) {
        commentContainerElement = commentable;
      }
    } else if (isHoverCard) {
      const st = ctx.safeComputedStyle(popover);
      const hasScrollableOverflow =
        popover.classList.contains('overflow-y-auto') ||
        popover.classList.contains('overflow-auto') ||
        st?.overflowY === 'auto' ||
        st?.overflowY === 'scroll';
      if (hasScrollableOverflow) {
        const directChildren = Array.from(popover.children).filter(
          (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
        );
        const runningCard = directChildren.find((c) => c.matches(RUNNING_ITEMS_CARD_SEL));
        if (runningCard) {
          scrollBodyElement = runningCard;
        } else if (directChildren.length === 1 && directChildren[0].tagName === 'DIV') {
          scrollBodyElement = directChildren[0];
        }
      }
    } else if (isMentionMenu) {
      const directChildren = Array.from(popover.children).filter(
        (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
      );
      if (directChildren.length === 1 && directChildren[0].tagName === 'DIV') {
        scrollBodyElement = directChildren[0];
      }
    }
    const fallbackPopoverRadius = isCommentSurface
      ? 12
      : isMentionMenu
        ? 16
        : isHoverCard || isChatMentionMenu
          ? 12
          : 8;
    seen.add(popover);
    out.push({
      element: popover,
      role: 'popover',
      mountMode: isChatMentionMenu ? 'direct' : 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(popover, fallbackPopoverRadius, rect),
      ...(isChatMentionMenu || isCommentSurface ? { disableSmoothHeight: true } : {}),
      ...(scrollBodyElement ? { scrollBodyElement } : {}),
      ...(commentEditorElement ? { commentEditorElement } : {}),
      ...(commentContainerElement ? { commentContainerElement } : {}),
    });
  });

  // 5b. Floating Modal Dialogs (including floating rounded Settings shell) & FastPick / Quick Input palettes
  // Strictly excludes fullscreen/sharp `rounded-none` shells and any dialog nested inside `.settings-modal-container`.
  queryAllIsolated(ctx, ctx.doc, DIALOG_POPUP_SEL, (dialog) => {
    if (
      dialog.parentElement?.closest(SETTINGS_MODAL_SEL) !== null ||
      isDialogClosed(ctx.doc, dialog)
    ) {
      return;
    }
    const isSettingsModal = dialog.matches(SETTINGS_MODAL_SEL);
    if (isSettingsModal) {
      if (
        dialog.matches(FASTPICK_OR_QUICK_INPUT_RAW_SEL) ||
        dialog.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null
      ) {
        return;
      }
    }
    const rect = canAccept(dialog, false, true, true);
    if (rect === false) return;
    let modalWrapper: HTMLElement | null = null;
    let enclosingDialogShell: HTMLElement | null = null;
    let anc: HTMLElement | null = dialog.parentElement;
    for (let depth = 0; depth < 3 && anc; depth += 1) {
      if (anc === ctx.doc.body || anc === ctx.doc.documentElement || anc.closest(OWNED)) {
        break;
      }
      if (!enclosingDialogShell && anc.matches(DIALOG_TREE_ANCESTOR_SEL)) {
        enclosingDialogShell = anc;
      }
      if (
        !modalWrapper &&
        (anc.classList.contains('animate-modalFadeIn') ||
          anc.hasAttribute('data-apogee-modal-wrapper'))
      ) {
        modalWrapper = anc;
      }
      anc = anc.parentElement;
    }

    const endingState = isAlreadyGlassDialog(dialog)
      ? findDialogEndingState(ctx.doc, dialog)
      : { ending: false, endingShell: null };

    const dialogBackdropElement = findDialogBackdropElement(ctx, dialog, modalWrapper);

    let settingsBodyElement: HTMLElement | null = null;
    let settingsSidebarElement: HTMLElement | null = null;
    let settingsSidebarStickyElement: HTMLElement | null = null;
    if (isSettingsModal) {
      for (const candidate of dialog.querySelectorAll<HTMLElement>(SETTINGS_SIDEBAR_SEL)) {
        if (candidate.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null) continue;
        settingsSidebarElement = candidate;
        break;
      }
      if (settingsSidebarElement) {
        let cur: HTMLElement | null = settingsSidebarElement.parentElement;
        while (cur && cur !== dialog) {
          if (
            cur.classList.contains('bg-background') &&
            cur.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) === null
          ) {
            settingsBodyElement = cur;
          }
          cur = cur.parentElement;
        }
        for (const candidate of settingsSidebarElement.querySelectorAll<HTMLElement>('.bg-sidebar')) {
          if (candidate.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null) continue;
          if (candidate.classList.contains('sticky') || candidate.style.position === 'sticky') {
            settingsSidebarStickyElement = candidate;
            break;
          }
        }
      }
      if (!settingsBodyElement) {
        for (const candidate of dialog.querySelectorAll<HTMLElement>('div.bg-background')) {
          if (
            candidate === dialog ||
            candidate.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null ||
            candidate.closest('button,input,select,textarea') !== null ||
            candidate.classList.contains('sticky') ||
            candidate.style.position === 'sticky'
          ) {
            continue;
          }
          settingsBodyElement = candidate;
          break;
        }
      }
    }

    const fallbackDialogRadius = dialog.matches(FASTPICK_POPUP_SEL)
      ? 12
      : dialog.matches(QUICK_INPUT_POPUP_SEL)
        ? 6
        : 24;
    const dialogShellElement = enclosingDialogShell ?? endingState.endingShell;
    seen.add(dialog);
    out.push({
      element: dialog,
      role: 'dialog',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(dialog, fallbackDialogRadius, rect, isSettingsModal),
      modalWrapper,
      ...(isSettingsModal ? { disableSmoothHeight: true } : {}),
      ...(settingsBodyElement ? { settingsBodyElement } : {}),
      ...(settingsSidebarElement ? { settingsSidebarElement } : {}),
      ...(settingsSidebarStickyElement ? { settingsSidebarStickyElement } : {}),
      ...(endingState.ending ? { dialogEnding: true } : {}),
      ...(dialogShellElement ? { dialogShellElement } : {}),
      ...(dialogBackdropElement ? { dialogBackdropElement } : {}),
    });
  });

  // 6. Floating circular scroll-jump buttons (`.agy-scroll-bottom`: both `↑` top & `↓` bottom)
  queryAllIsolated(ctx, ctx.doc, FLOATING_SCROLL_BTN_SEL, (btn) => {
    if (btn.closest(BROWSER_HOLE_ACTIVE_SEL)) return;
    if (isInsideAccepted(btn)) return;
    const rect = canAccept(btn, false, true, false);
    if (rect === false) return;
    const hiddenByOpacity = ctx.isElementFadedOut(btn);
    const circleRadius =
      rect && rect.width >= 8 && rect.height >= 8
        ? Math.min(rect.width, rect.height) * 0.5
        : 16;
    seen.add(btn);
    out.push({
      element: btn,
      role: 'floating-button',
      mountMode: 'leaf-plate',
      radiusPx: ctx.sampleNativeRadiusPx(btn, circleRadius, rect),
      disableSmoothHeight: true,
      hiddenByOpacity,
    });
  });

  return out;
}

// ---------------------------------------------------------------------------
// Popup Fade Host Collector (Per-Category / Per-Element Isolation)
// ---------------------------------------------------------------------------

export function collectPopupFadeHosts(ctx: HostAdapterContext): PopupFadeHostDescriptor[] {
  const out: PopupFadeHostDescriptor[] = [];
  const seen = new Set<HTMLElement>();

  const resolveSide = (el: HTMLElement, timing: PopupFadeTiming): PopupFadeSide => {
    const raw = (
      el.getAttribute('data-side') ??
      el.parentElement?.getAttribute('data-side') ??
      el.getAttribute('data-placement') ??
      ''
    )
      .trim()
      .toLowerCase();
    if (
      raw === 'top' ||
      raw === 'bottom' ||
      raw === 'left' ||
      raw === 'right' ||
      raw === 'top-right'
    ) {
      return raw;
    }
    if (el.classList.contains('bottom-full')) {
      return 'top';
    }
    if (el.closest(COMMENT_BUBBLE_POPOVER_SEL) !== null) {
      return 'left';
    }
    return timing === 'overview' ? 'top-right' : 'bottom';
  };

  const hasInlinePositionTransform = (el: HTMLElement): boolean => {
    const tf = el.style.transform?.trim() ?? '';
    const tr = el.style.translate?.trim() ?? '';
    return (tf.length > 0 && tf !== 'none') || (tr.length > 0 && tr !== 'none');
  };

  const addHost = (
    el: HTMLElement,
    timing: PopupFadeTiming,
    mode: PopupFadeHostMode,
    enterOnMount = false
  ): void => {
    if (seen.has(el) || !el.isConnected || el.closest(OWNED)) return;
    if (el === ctx.doc.body || el === ctx.doc.documentElement) return;
    const evalPhase = evaluatePopupPhase(el);
    seen.add(el);
    out.push({
      element: el,
      timing,
      mode,
      phase: evalPhase.phase,
      instant: evalPhase.instant,
      side: resolveSide(el, timing),
      hasInlinePositionTransform: hasInlinePositionTransform(el),
      ...(enterOnMount ? { enterOnMount: true } : {}),
    });
  };

  const hasLayout = ctx.hasActiveLayoutEngine();

  // 1. Overview Panel hosts (`single` = self, `cards` = ancestor)
  queryAllIsolated(ctx, ctx.doc, OVERVIEW_HOST_SEL, (host) => {
    if (host.closest(OWNED) || host.closest(BROWSER_HOLE_ACTIVE_SEL) || isOverviewClosed(host)) {
      return;
    }
    const anim = isOverviewHostAnimating(host);
    if (!ctx.isVisibleInTree(host, 5, anim, anim)) return;
    if (hasLayout) {
      const rect = safeRect(host);
      if (!rect || rect.width < 8 || rect.height < 8) return;
    }
    const panel = host.querySelector<HTMLElement>(OVERVIEW_PANEL_SEL);
    const layout = panel?.getAttribute('data-layout');
    const isCardsLayout =
      layout === 'cards' || host.getAttribute('data-cards-overlay') === 'true';
    addHost(host, 'overview', isCardsLayout ? 'ancestor' : 'self');
  });

  // 2. Menus & Popovers (and any immediate portal animation wrapper above them)
  queryAllIsolated(ctx, ctx.doc, `${MENU_POPUP_SEL},${POPOVER_POPUP_SEL}`, (popup) => {
    if (
      popup.closest(OWNED) ||
      popup.closest(BROWSER_HOLE_ACTIVE_SEL) ||
      isClosedPopup(popup)
    ) {
      return;
    }
    const isCommentSurface = popup.matches(COMMENT_SURFACE_SEL);
    if (
      isCommentSurface &&
      (popup.closest(COMMENT_INLINE_ROW_SEL) !== null ||
        popup.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null)
    ) {
      return;
    }
    const anim = !isCommentSurface && isActivelyAnimatingPopup(popup);
    if (!ctx.isVisibleInTree(popup, 5, anim, anim)) return;
    if (hasLayout) {
      const rect = safeRect(popup);
      if (!rect || rect.width < 8 || rect.height < 8) return;
    }

    const isReactMountOnlyPopup =
      isCommentSurface || popup.matches(`${MENTION_MENU_SEL},${CHAT_MENTION_MENU_SEL}`);
    addHost(popup, 'overlay', 'self', isReactMountOnlyPopup);

    // Also neutralize any near non-popup wrapper (up to 2 ancestors inside portal) carrying
    // `data-starting-style` / `data-ending-style` / `.animate-slideIn` so it never forms a Backdrop Root.
    let anc = popup.parentElement;
    for (let depth = 0; depth < 2 && anc; depth += 1) {
      if (anc === ctx.doc.body || anc === ctx.doc.documentElement || anc.closest(OWNED)) {
        break;
      }
      if (
        !anc.matches(`${MENU_POPUP_SEL},${POPOVER_POPUP_SEL},${OVERVIEW_HOST_SEL}`) &&
        anc.matches(POPUP_ANIM_WRAPPER_SEL)
      ) {
        addHost(anc, 'overlay', 'ancestor');
      }
      anc = anc.parentElement;
    }
  });

  return out;
}

export function hasPopupMutation(
  ctx: HostAdapterContext,
  records: readonly MutationRecord[]
): boolean {
  const nodeTouchesPopup = (
    node: Node,
    allowDetachedMatch: boolean,
    targetInsidePortal: boolean
  ): boolean => {
    try {
      if (!(node instanceof Element)) return false;
      if (node.getAttribute('data-apogee-owned') === '1') return false;
      if (node.closest(OWNED)) return false;
      if (node.matches(`${POPUP_ANY_SEL},${PORTAL_ROOT_SEL}`)) return true;
      if (allowDetachedMatch || targetInsidePortal) {
        if (node.matches(DETACHED_POPUP_SEL)) return true;
        if (node.querySelector(DETACHED_POPUP_SEL) !== null) return true;
      }
      return node.querySelector(POPUP_ANY_SEL) !== null;
    } catch {
      ctx.recordCollectorError();
      return false;
    }
  };

  for (let i = 0; i < records.length; i += 1) {
    let matched = false;
    runIsolated(ctx, () => {
      const rec = records[i];
      if (!rec) return;
      if (rec.target instanceof Element && rec.target.closest(OWNED)) return;
      if (rec.type === 'attributes') {
        if (!rec.attributeName || !POPUP_MUTATION_ATTRS.has(rec.attributeName)) return;
        if (rec.target instanceof Element) {
          // Segmented pill indicator CSS var updates (`--ap-glide-*` / `--apogee-seg-*`) on a
          // non-popup segmented control inside a dialog/popover are self-caused and must not
          // trigger full synchronous portal popup reconciliation on every toggle click.
          if (
            rec.attributeName === 'style' &&
            rec.target.hasAttribute('data-apogee-seg-glide') &&
            !rec.target.matches(POPUP_ANY_SEL)
          ) {
            return;
          }
          if (
            rec.target.matches(POPUP_ANY_SEL) ||
            rec.target.closest(POPUP_ANY_SEL) !== null ||
            rec.target.querySelector(POPUP_ANY_SEL) !== null ||
            rec.target.hasAttribute('data-apogee-popup-fade-host') ||
            rec.target.querySelector('[data-apogee-popup-fade-host]') !== null ||
            rec.target.hasAttribute('data-apogee-dialog-backdrop') ||
            (rec.target.closest(PORTAL_ROOT_SEL) !== null &&
              rec.target.querySelector(DETACHED_POPUP_SEL) !== null)
          ) {
            matched = true;
          }
        }
        return;
      }
      if (rec.type === 'childList') {
        const targetInsidePortal =
          rec.target instanceof Element && rec.target.closest(PORTAL_ROOT_SEL) !== null;
        for (let j = 0; j < rec.addedNodes.length; j += 1) {
          if (nodeTouchesPopup(rec.addedNodes[j], false, targetInsidePortal)) {
            matched = true;
            return;
          }
        }
        for (let j = 0; j < rec.removedNodes.length; j += 1) {
          if (nodeTouchesPopup(rec.removedNodes[j], true, targetInsidePortal)) {
            matched = true;
            return;
          }
        }
      }
    });
    if (matched) return true;
  }
  return false;
}

export function collectNonGlassModalOccluders(ctx: HostAdapterContext): BoxRect[] {
  const out: BoxRect[] = [];
  const isEligibleGlassDialogNode = (node: HTMLElement): boolean =>
    node.matches(DIALOG_POPUP_SEL) &&
    node.parentElement?.closest(SETTINGS_MODAL_SEL) === null &&
    !(
      node.matches(SETTINGS_MODAL_SEL) &&
      (node.matches(FASTPICK_OR_QUICK_INPUT_RAW_SEL) ||
        node.closest(SETTINGS_EXCLUDED_SUBTREE_SEL) !== null)
    );

  queryAllIsolated(ctx, ctx.doc, MODAL_OCCLUDER_SEL, (el) => {
    if (el.closest(OWNED)) return;
    if (isDialogClosed(ctx.doc, el)) return;
    const hasEligibleGlassDialogChild =
      el.closest(SETTINGS_MODAL_SEL) === null &&
      Array.from(el.querySelectorAll<HTMLElement>(DIALOG_POPUP_SEL)).some(
        (child) =>
          !child.closest(OWNED) &&
          isEligibleGlassDialogNode(child) &&
          !isDialogClosed(ctx.doc, child) &&
          ctx.isVisibleInTree(child, 5, true, true)
      );
    if (
      isEligibleGlassDialogNode(el) ||
      el.matches(POPOVER_POPUP_SEL) ||
      el.getAttribute('data-apogee-glass-attached') === '1' ||
      el.hasAttribute('data-apogee-glass-host') ||
      el.hasAttribute('data-apogee-glass-role') ||
      el.querySelector('[data-apogee-glass-plate="1"]') !== null ||
      hasEligibleGlassDialogChild
    ) {
      return;
    }
    const allowAnimatingZeroOpacity =
      hasTruthyAttr(el, 'data-open') || el.closest('.animate-modalFadeIn') !== null;
    if (!ctx.isVisibleInTree(el, 5, allowAnimatingZeroOpacity, allowAnimatingZeroOpacity)) {
      return;
    }
    const rect = safeRect(el);
    if (!rect || rect.width < 8 || rect.height < 8) return;
    out.push(rect);
  });
  return out;
}

export function getPortalObservationRoots(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  queryAllIsolated(ctx, ctx.doc, PORTAL_ROOT_SEL, (el) => {
    if (el.closest(OWNED) || !el.isConnected) return;
    out.add(el);
  });
  runIsolated(ctx, () => {
    if (!ctx.doc.body) return;
    for (const child of Array.from(ctx.doc.body.children)) {
      if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
      if (child.id === 'root' || child.classList.contains('agy-shell')) continue;
      if (
        child.matches(PORTAL_CHILD_POPUP_SEL) ||
        child.querySelector(PORTAL_CHILD_POPUP_SEL) !== null
      ) {
        out.add(child);
      }
    }
  });
  // Also attach scoped `style` observers onto in-pane Floating UI comment popovers (e.g. PDF
  // annotation & selection comments that start with `visibility: hidden` until positioned).
  const isContainedInOut = (el: HTMLElement): boolean => {
    for (const root of out) {
      if (root === el || root.contains(el)) return true;
    }
    return false;
  };
  queryAllIsolated(ctx, ctx.doc, `${COMMENT_PDF_POPOVER_SEL},${COMMENT_BOX_SEL}`, (el) => {
    if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) return;
    if (el.matches(COMMENT_BOX_SEL) && el.closest(COMMENT_INLINE_ROW_SEL) !== null) return;
    if (isContainedInOut(el)) return;
    out.add(el);
  });
  return Array.from(out);
}
