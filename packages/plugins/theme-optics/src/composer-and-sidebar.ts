import type {
  ComposerParts,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
} from '@apogee/kernel';
import {
  ATTR_COMPOSER_CONTEXT_WRAPPER,
  ATTR_COMPOSER_FROST,
  ATTR_COMPOSER_OUTER,
  ATTR_COMPOSER_SNOW,
  ATTR_COMPOSER_SNOW_DISMISS,
  ATTR_MODIFIER_MIRROR,
  ATTR_ROW_FADE_ROW,
  ATTR_ROW_FADE_TITLE,
  ATTR_SIDEBAR_STICKY_CLEAR,
  sameElementList,
  setStylePropIfChanged,
  toggleAttr,
} from './attr-registry';
import type { ThemeOpticsRuntime } from './runtime-context';

function clearRowFadeRow(row: HTMLElement): void {
  row.removeAttribute('data-apogee-row-mask-host');
  row.removeAttribute('data-apogee-row-has-hover-fade');
  row.removeAttribute('data-apogee-row-has-shortcut');
  row.removeAttribute('data-apogee-row-focus-within');
}

function clearRowFadeTitle(titleEl: HTMLElement): void {
  titleEl.removeAttribute('data-apogee-row-title');
  titleEl.style.removeProperty('--apogee-row-hover-fade-end');
  titleEl.style.removeProperty('--apogee-row-shortcut-fade-end');
}

export interface ComposerAndSidebarController {
  clearComposerAdaptation(): void;
  detachComposerResizeObservers(): void;
  applyComposerAdaptation(partsList: readonly ComposerParts[]): void;
  clearAllRowFades(): void;
  applySidebarRowFades(descriptors: readonly SidebarRowFadeDescriptor[]): void;
  clearSidebarModifierMirrors(): void;
  syncSidebarModifierMirrors(scopes: readonly SidebarModifierScope[]): void;
  detachSidebarModifierObservers(): void;
  bindSidebarModifierObservers(scopes: readonly SidebarModifierScope[]): void;
  detachSidebarStickyObservers(): void;
  bindSidebarStickyObservers(): void;
}

export function createComposerAndSidebarController(
  rt: ThemeOpticsRuntime
): ComposerAndSidebarController {
  const { ctx, signal, stamps, sidebarModifierAttr } = rt;

  const stampedComposerOuters = stamps.bucket(ATTR_COMPOSER_OUTER);
  const stampedRowFadeRows = stamps.bucket(ATTR_ROW_FADE_ROW);
  const stampedRowFadeTitles = stamps.bucket(ATTR_ROW_FADE_TITLE);
  const stampedModifierMirrors = stamps.bucket(ATTR_MODIFIER_MIRROR);

  const activeComposerPairs = new Map<HTMLElement, HTMLElement>();
  let observedComposerResizeEls: HTMLElement[] = [];
  let composerResizeAc: AbortController | null = null;

  let observedModifierTargets: HTMLElement[] = [];
  let observedModifierRoot: HTMLElement | null = null;
  let modifierObserverAc: AbortController | null = null;

  let observedStickyRoots: HTMLElement[] = [];
  let stickyObserverAc: AbortController | null = null;
  let sidebarStickyRescanQueued = false;

  const clearComposerAdaptation = () => {
    for (const outer of stampedComposerOuters) {
      outer.removeAttribute('data-apogee-composer-outer');
      outer.style.removeProperty('--apogee-composer-card-offset-top');
    }
    stampedComposerOuters.clear();
    activeComposerPairs.clear();
    stamps.sync(ATTR_COMPOSER_FROST, [], false);
    stamps.sync(ATTR_COMPOSER_SNOW, [], false);
    stamps.sync(ATTR_COMPOSER_SNOW_DISMISS, [], false);
    stamps.sync(ATTR_COMPOSER_CONTEXT_WRAPPER, [], false);
  };

  const detachComposerResizeObservers = () => {
    composerResizeAc?.abort();
    composerResizeAc = null;
    observedComposerResizeEls = [];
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
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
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

    stamps.sync(ATTR_COMPOSER_FROST, nextFrosts, true);
    stamps.sync(ATTR_COMPOSER_SNOW, nextSnows, true);
    stamps.sync(ATTR_COMPOSER_SNOW_DISMISS, nextSnowDismisses, true);
    stamps.sync(ATTR_COMPOSER_CONTEXT_WRAPPER, nextContextWrappers, true);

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
              if (signal.aborted || !rt.stageEnabled()) return;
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
                  if (signal.aborted || !rt.stageEnabled()) return;
                  for (const [outer, val] of updates) {
                    if (outer.isConnected) {
                      outer.style.setProperty('--apogee-composer-card-offset-top', val);
                    }
                  }
                  rt.syncPrimaryGpuCardGeometry(true);
                });
              } else {
                if (activeComposerPairs.size === 0) {
                  const latestList = ctx.host.collectComposerParts();
                  ctx.domHub.scheduleWrite(() => {
                    if (signal.aborted || !rt.stageEnabled()) return;
                    for (const item of latestList) {
                      updateComposerSnowOffset(item.outer, item.card);
                    }
                    rt.syncPrimaryGpuCardGeometry(true);
                  });
                } else {
                  rt.syncPrimaryGpuCardGeometry(true);
                }
              }
            },
            ac.signal
          );
        }
      }
    }
  };

  // ---- Sidebar / History / Review file row title alpha fades (hover actions & Ctrl/Cmd shortcut badges) ----
  const clearAllRowFades = () => {
    for (const row of stampedRowFadeRows) clearRowFadeRow(row);
    stampedRowFadeRows.clear();
    for (const titleEl of stampedRowFadeTitles) clearRowFadeTitle(titleEl);
    stampedRowFadeTitles.clear();
  };

  const applySidebarRowFades = (descriptors: readonly SidebarRowFadeDescriptor[]) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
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
      rt.stageEnabled() &&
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
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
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
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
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
      if (signal.aborted || !rt.stageEnabled()) return;
      let unknownScope = false;
      for (const rec of records) {
        if (rec.type !== 'attributes' || rec.attributeName !== sidebarModifierAttr) continue;
        const target = rec.target;
        if (!(target instanceof HTMLElement) || target.closest('[data-apogee-owned="1"]')) continue;
        if (!observedModifierTargets.includes(target)) unknownScope = true;
        // Synchronous microtask mirror: 0-frame latency on Ctrl/Cmd press & release.
        mirrorSidebarModifierHeld(target);
      }
      if (unknownScope) rt.schedulePrimarySync();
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

  // ---- Sidebar-scoped sticky header attribute watcher (`class`/`style` only inside sidebar scopes) ----
  const detachSidebarStickyObservers = () => {
    stickyObserverAc?.abort();
    stickyObserverAc = null;
    observedStickyRoots = [];
    sidebarStickyRescanQueued = false;
  };

  const scheduleSidebarStickyRescan = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
    if (sidebarStickyRescanQueued) return;
    sidebarStickyRescanQueued = true;
    ctx.domHub.scheduleRead(() => {
      sidebarStickyRescanQueued = false;
      if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
      const nextHeaders = ctx.host.collectSidebarStickyHeaders();
      const tracked = stamps.bucket(ATTR_SIDEBAR_STICKY_CLEAR);
      let changed = nextHeaders.length !== tracked.size;
      if (!changed) {
        for (const el of nextHeaders) {
          if (!tracked.has(el)) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return;
      ctx.domHub.scheduleWrite(() => {
        if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) return;
        stamps.sync(ATTR_SIDEBAR_STICKY_CLEAR, nextHeaders, true);
      });
    });
  };

  const bindSidebarStickyObservers = () => {
    if (signal.aborted || ctx.surfaceRole !== 'primary' || !rt.stageEnabled()) {
      detachSidebarStickyObservers();
      return;
    }
    const roots = ctx.host
      .getSidebarStickyObservationRoots()
      .filter((el) => el.isConnected);
    if (sameElementList(observedStickyRoots, roots)) return;
    detachSidebarStickyObservers();
    if (roots.length === 0) return;

    const ac = new AbortController();
    stickyObserverAc = ac;
    observedStickyRoots = [...roots];
    const onRecords = (records: MutationRecord[]) => {
      if (signal.aborted || !rt.stageEnabled()) return;
      let needsStickyRescan = false;
      for (const rec of records) {
        if (rec.type !== 'attributes') continue;
        if (rec.attributeName !== 'class' && rec.attributeName !== 'style') continue;
        const target = rec.target;
        if (!(target instanceof HTMLElement)) continue;
        if (target.getAttribute(ATTR_SIDEBAR_STICKY_CLEAR) === '1') continue;
        if (target.closest('[data-apogee-owned="1"]')) continue;
        const kind = ctx.host.classifySidebarStickyMutationTarget(target);
        if (kind === 'sticky') {
          stamps.stamp(ATTR_SIDEBAR_STICKY_CLEAR, target);
        } else if (kind === 'candidate') {
          needsStickyRescan = true;
        }
      }
      if (needsStickyRescan) {
        scheduleSidebarStickyRescan();
      }
    };
    for (const root of roots) {
      ctx.domHub.observeMutations(
        root,
        { attributes: true, subtree: true, attributeFilter: ['class', 'style'] },
        onRecords,
        ac.signal
      );
    }
  };

  return {
    clearComposerAdaptation,
    detachComposerResizeObservers,
    applyComposerAdaptation,
    clearAllRowFades,
    applySidebarRowFades,
    clearSidebarModifierMirrors,
    syncSidebarModifierMirrors,
    detachSidebarModifierObservers,
    bindSidebarModifierObservers,
    detachSidebarStickyObservers,
    bindSidebarStickyObservers,
  };
}
