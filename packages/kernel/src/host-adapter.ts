import type { SurfaceRole } from '@apogee/protocol';
import type { BoxRect } from './dom-hub';
import {
  collectBrowserHoleElements,
  collectBrowserHoleRects,
  collectTerminalHandles,
  hasActiveBrowserHole,
  hasTerminalMutation,
  isIgnorableStreamingMutationRecord,
  isStreamingTextMutationTarget,
  measureTerminalScreenCellSize,
  setBrowserOccluder,
} from './host-adapter/browser-and-terminal';
import {
  hasTruthyAttr,
  isElementVisible,
  parseCssColorAlpha,
  parseFirstCornerPx,
  queryAllIsolated,
  safeRect,
} from './host-adapter/color-utils';
import type { HostAdapterContext } from './host-adapter/context';
import {
  collectPluginThemeWallpaperTargets,
  detectHostColorScheme,
  getAuxSplitResizeTargets,
  getAuxSplitTransitionKey,
  getLayoutObservationRoots,
  getLayoutResizeTargets,
  getRegionAResizeTargets,
  getTitleBarActionAnchor,
  inspectDiagnostics,
  isAuxSplitTransitioning,
  measureRegionAFrame,
  readHostThemeTokens,
  sampleHostGeometry,
} from './host-adapter/geometry-and-theme';
import {
  collectNonGlassModalOccluders,
  collectPopupFadeHosts,
  collectSoftGlassTargets,
  evaluatePopupPhase,
  getObservedHostAttributes,
  getPortalObservationRoots,
  hasPopupMutation,
  isDialogClosed,
  isElementFadedOut,
  isFloatingButtonHidden,
  isOpenPresentationPositioner,
} from './host-adapter/glass-and-popups';
import {
  collectSegmentedControls,
  getSegmentedObservationRoots,
  hasSegmentedControlMutation,
  resolveSegmentedControlState,
} from './host-adapter/segmented-controls';
import {
  AUX_SPLIT_SEL,
  CHROME_SLOTS,
  COMPOSER_FLOATING_PRESENCE_SEL,
  OWNED,
  PROTECTED_SEL,
  ROLE_SELECTORS,
  SHEET_SEL,
  SIDEBAR_SPLIT_SEL,
  SLOT_SELECTORS,
  STREAM_SEL,
  SWARM_SLOTS,
} from './host-adapter/selectors';
import {
  collectSidebarAccentHighlights,
  collectSidebarModifierScopes,
  collectSidebarRowFades,
  collectSidebarStickyHeaders,
  collectSubPanelIframes,
  collectSwarmHiveStages,
  collectSwarmStickyClipTargets,
  collectSwarmToolbars,
  getSidebarModifierHeldAttribute,
  getSidebarModifierObservationRoot,
  isSidebarModifierHeld,
} from './host-adapter/sidebar-and-swarm';
import {
  collectAuxSplitOverlayPanes,
  collectBackdropUnlockScrollers,
  collectCanvasBackdropClearTargets,
  collectCodeBlockChrome,
  collectComposerParts,
  collectConversationTopFadeViewports,
  collectFloatingComposerPresences,
  collectImmediateStageFastTargets,
  collectPageScrollViewports,
  collectRegionBBorderTargets,
  collectSidePanelDividers,
  collectSidePanelStickyHeaders,
  collectSpotlightChrome,
  collectStageNoBgTransitionTargets,
  collectStageScrimOverlays,
  collectViewerChromeTargets,
  getComposerParts,
} from './host-adapter/stage-collectors';
import type {
  AuxSplitOverlayDescriptor,
  CodeBlockChromeTargets,
  ComposerParts,
  HostDiagnostics,
  HostGeometryTokens,
  HostRoleQuery,
  HostSlotId,
  HostTerminalHandle,
  HostThemeTokenSnapshot,
  HostXtermTerminal,
  ImmediateStageFastTargets,
  ObservedHostAttributes,
  PageScrollViewportDescriptor,
  PluginThemeWallpaperTargets,
  PopupFadeHostDescriptor,
  PopupPhaseSnapshot,
  RegionAFrame,
  RegionBBorderTargets,
  SegmentedControlDescriptor,
  SegmentedControlState,
  SegmentedObservationRoots,
  SidebarAccentTargets,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SidePanelStickyHeaderTargets,
  SoftGlassTargetDescriptor,
  SpotlightChromeTargets,
  SubPanelIframeTarget,
  SwarmHiveStageDescriptor,
  SwarmStickyClipTargets,
  SwarmToolbarDescriptor,
  ViewerChromeTargets,
} from './host-adapter/types';

export { parseCssColorAlpha };
export type { SegmentedControlKind } from './host-adapter/types';

export type {
  AuxSplitOverlayDescriptor,
  CodeBlockChromeTargets,
  ComposerParts,
  HostDiagnostics,
  HostGeometryTokens,
  HostRoleQuery,
  HostSlotId,
  HostTerminalHandle,
  HostTerminalProcess,
  HostThemeTokenSnapshot,
  HostXtermCore,
  HostXtermCoreRenderDimensions,
  HostXtermOptions,
  HostXtermTerminal,
  ImmediateStageFastTargets,
  ObservedHostAttributes,
  PageScrollViewportDescriptor,
  PluginThemeWallpaperTargets,
  PopupFadeHostDescriptor,
  PopupFadeHostMode,
  PopupFadeRawPhase,
  PopupFadeSide,
  PopupFadeTiming,
  PopupPhaseSnapshot,
  RegionAFrame,
  RegionBBorderTargets,
  SegmentedControlDescriptor,
  SegmentedControlState,
  SegmentedObservationRoots,
  SidebarAccentTargets,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SidePanelStickyHeaderTargets,
  SoftGlassMountMode,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
  SpotlightChromeTargets,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
  SwarmHiveStageDescriptor,
  SwarmStickyClipTargets,
  SwarmToolbarDescriptor,
  ViewerChromeTargets,
} from './host-adapter/types';

/**
 * HostAdapter — Single Source of Truth for Antigravity DOM selectors.
 * Architectural invariant: NO other file in Apogee (outside `host-adapter.ts` and
 * `host-adapter/*.ts`) may query raw Antigravity `data-testid` or host-specific class names.
 */
export class HostAdapter {
  private readonly doc: Document;
  private readonly cache = new Map<HostSlotId, WeakRef<HTMLElement>>();
  private readonly nativeRadiusCache = new WeakMap<HTMLElement, number>();
  private auxSplitCache: WeakRef<HTMLElement>[] | null = null;
  private collectorErrorCount = 0;
  private readonly ctx: HostAdapterContext;

  constructor(doc: Document = document) {
    this.doc = doc;
    this.ctx = {
      doc,
      getSlot: (slot) => this.getSlot(slot),
      getAllSlots: (slot) => this.getAllSlots(slot),
      queryAllRole: (role, root) => this.queryAllRole(role, root),
      safeComputedStyle: (el) => this.safeComputedStyle(el),
      isVisibleInTree: (
        el,
        maxAncestorCheck,
        allowSelfZeroOpacity,
        allowAnimatingAncestorZeroOpacity
      ) =>
        this.isVisibleInTree(
          el,
          maxAncestorCheck,
          allowSelfZeroOpacity,
          allowAnimatingAncestorZeroOpacity
        ),
      hasActiveLayoutEngine: () => this.hasActiveLayoutEngine(),
      sampleNativeRadiusPx: (el, fallbackPx, rect, bypassCache) =>
        this.sampleNativeRadiusPx(el, fallbackPx, rect, bypassCache),
      findFirstCodeElement: () => this.findFirstCodeElement(),
      findSheetElement: () => this.findSheetElement(),
      findAuxSplitElements: () => this.findAuxSplitElements(),
      findAuxSplitElement: () => this.findAuxSplitElement(),
      findLeftSidebarPane: () => this.findLeftSidebarPane(),
      detectHostColorScheme: () => this.detectHostColorScheme(),
      collectComposerParts: () => this.collectComposerParts(),
      isFloatingButtonHidden: (el) => this.isFloatingButtonHidden(el),
      isElementFadedOut: (el) => this.isElementFadedOut(el),
      isStreamingTextMutationTarget: (node) => this.isStreamingTextMutationTarget(node),
      collectBrowserHoleElements: () => this.collectBrowserHoleElements(),
      getRegionAResizeTargets: () => this.getRegionAResizeTargets(),
      getAuxSplitResizeTargets: () => this.getAuxSplitResizeTargets(),
      recordCollectorError: () => {
        this.collectorErrorCount += 1;
      },
      getCollectorErrorCount: () => this.collectorErrorCount,
    };
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const hit = this.cache.get(slot)?.deref();
    if (hit) {
      try {
        if (hit.isConnected && !hit.closest(OWNED)) return hit;
      } catch {
        this.collectorErrorCount += 1;
      }
    }

    for (const sel of SLOT_SELECTORS[slot].split(',')) {
      let nodes: NodeListOf<HTMLElement>;
      try {
        nodes = this.doc.querySelectorAll<HTMLElement>(sel);
      } catch {
        this.collectorErrorCount += 1;
        continue;
      }
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        try {
          if (!el.closest(OWNED)) {
            this.cache.set(slot, new WeakRef(el));
            return el;
          }
        } catch {
          this.collectorErrorCount += 1;
        }
      }
    }
    this.cache.delete(slot);
    return null;
  }

  /**
   * Returns all deduplicated, non-owned host elements matching a slot selector.
   * Essential for multi-instance host slots (`auxiliaryBar` / `sidecar-iframe-slot` across
   * multiple conversations, `composer` across main + subagent panes, `conversationViewport`).
   */
  getAllSlots(slot: HostSlotId): HTMLElement[] {
    const out = new Set<HTMLElement>();
    for (const sel of SLOT_SELECTORS[slot].split(',')) {
      let nodes: NodeListOf<HTMLElement>;
      try {
        nodes = this.doc.querySelectorAll<HTMLElement>(sel);
      } catch {
        this.collectorErrorCount += 1;
        continue;
      }
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        try {
          if (!el.closest(OWNED)) out.add(el);
        } catch {
          this.collectorErrorCount += 1;
        }
      }
    }
    return Array.from(out);
  }

  getAppRoot(): HTMLElement | null {
    return this.doc.getElementById('root');
  }

  invalidateCache(): void {
    this.cache.clear();
    this.auxSplitCache = null;
  }

  queryAllRole(role: HostRoleQuery, root: ParentNode = this.doc): HTMLElement[] {
    const out: HTMLElement[] = [];
    queryAllIsolated(this.ctx, root, ROLE_SELECTORS[role], (el) => {
      if (!el.closest(OWNED)) out.push(el);
    });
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
    let active = false;
    queryAllIsolated(this.ctx, this.doc, STREAM_SEL, (el) => {
      if (!active && !el.closest(OWNED)) active = true;
    });
    return active;
  }

  isProtectedContentNode(node: Node): boolean {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    return !el || el.closest(OWNED) !== null || el.closest(PROTECTED_SEL) !== null;
  }

  detectHostColorScheme(): 'dark' | 'light' {
    return detectHostColorScheme(this.ctx);
  }

  readHostThemeTokens(): HostThemeTokenSnapshot {
    return readHostThemeTokens(this.ctx);
  }

  collectPluginThemeWallpaperTargets(): PluginThemeWallpaperTargets {
    return collectPluginThemeWallpaperTargets(this.ctx);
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

  private isVisibleInTree(
    el: HTMLElement,
    maxAncestorCheck = 5,
    allowSelfZeroOpacity = false,
    allowAnimatingAncestorZeroOpacity = false
  ): boolean {
    if (!el.isConnected) return false;

    const rawPresenceAnc = allowAnimatingAncestorZeroOpacity
      ? (el.parentElement?.closest<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL) ?? null)
      : null;
    const revealingPresenceAnc =
      rawPresenceAnc && rawPresenceAnc.getAttribute('data-visible') === 'true'
        ? rawPresenceAnc
        : null;
    const splitOverlaidAnc =
      el.parentElement?.closest<HTMLElement>('[data-apogee-split-overlaid="1"]') ?? null;
    const splitOverlaidStyle = splitOverlaidAnc ? this.safeComputedStyle(splitOverlaidAnc) : null;
    if (splitOverlaidAnc && (splitOverlaidAnc.hidden || splitOverlaidStyle?.display === 'none')) {
      return false;
    }
    const splitOverlaidInheritsHidden =
      splitOverlaidAnc !== null &&
      (splitOverlaidStyle?.visibility === 'hidden' ||
        splitOverlaidStyle?.visibility === 'collapse');
    const presenceStyle = revealingPresenceAnc
      ? this.safeComputedStyle(revealingPresenceAnc)
      : null;
    if (revealingPresenceAnc && (revealingPresenceAnc.hidden || presenceStyle?.display === 'none')) {
      return false;
    }
    const presenceInheritsHidden =
      revealingPresenceAnc !== null &&
      (presenceStyle?.visibility === 'hidden' || presenceStyle?.visibility === 'collapse');

    const checkAboveExempt = (exemptAnc: HTMLElement | null): boolean => {
      if (!exemptAnc) return true;
      let above = exemptAnc.parentElement;
      for (let d = 0; d < maxAncestorCheck && above; d += 1) {
        if (above === this.doc.body || above === this.doc.documentElement) break;
        const ast = this.safeComputedStyle(above);
        if (!isElementVisible(above, ast, false, false)) return false;
        above = above.parentElement;
      }
      return true;
    };
    if (!checkAboveExempt(revealingPresenceAnc) || !checkAboveExempt(splitOverlaidAnc)) {
      return false;
    }

    let cur: HTMLElement | null = el;
    let passedPresence = revealingPresenceAnc === null;
    let passedSplitOverlaid = splitOverlaidAnc === null;
    for (let depth = 0; depth <= maxAncestorCheck && cur; depth += 1) {
      if (cur === this.doc.body || cur === this.doc.documentElement) break;
      const st = this.safeComputedStyle(cur);
      const isCurPresence = revealingPresenceAnc !== null && cur === revealingPresenceAnc;
      const isCurSplitOverlaid = splitOverlaidAnc !== null && cur === splitOverlaidAnc;
      const hasExplicitHiddenSelf =
        !isCurPresence &&
        !isCurSplitOverlaid &&
        (cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse');
      const allowInheritedHidden =
        !hasExplicitHiddenSelf &&
        ((presenceInheritsHidden && !passedPresence) ||
          (splitOverlaidInheritsHidden && !passedSplitOverlaid));
      const allowZeroOpacity =
        (depth === 0 && allowSelfZeroOpacity) ||
        isCurSplitOverlaid ||
        (depth > 0 &&
          allowAnimatingAncestorZeroOpacity &&
          (hasTruthyAttr(cur, 'data-starting-style') ||
            hasTruthyAttr(cur, 'data-ending-style') ||
            cur.hasAttribute('data-apogee-popup-fade-host') ||
            cur.hasAttribute('data-apogee-modal-wrapper') ||
            cur.hasAttribute('data-apogee-floating-presence') ||
            isCurPresence ||
            cur.classList.contains('animate-modalFadeIn') ||
            (cur.classList.contains('active') && cur.classList.contains('tab-body')) ||
            isOpenPresentationPositioner(cur)));
      const allowHiddenVisibility = isCurPresence || isCurSplitOverlaid || allowInheritedHidden;
      if (!isElementVisible(cur, st, allowZeroOpacity, allowHiddenVisibility)) return false;
      if (isCurPresence) passedPresence = true;
      if (isCurSplitOverlaid) passedSplitOverlaid = true;
      cur = cur.parentElement;
    }
    return true;
  }

  private hasActiveLayoutEngine(): boolean {
    if (this.doc.body && safeRect(this.doc.body) !== null) return true;
    const shell = this.getSlot('shell');
    return shell !== null && safeRect(shell) !== null;
  }

  private sampleNativeRadiusPx(
    el: HTMLElement,
    fallbackPx: number,
    rect: BoxRect | null,
    bypassCache = false
  ): number {
    if (!bypassCache) {
      const cached = this.nativeRadiusCache.get(el);
      if (cached !== undefined) {
        if (rect) {
          const maxR = Math.max(0, Math.min(rect.width / 2, rect.height / 2));
          return Number(Math.min(cached, maxR).toFixed(2));
        }
        return cached;
      }
    }

    const st = this.safeComputedStyle(el);
    let sampled: number | null = null;
    if (st) {
      sampled =
        parseFirstCornerPx(st.borderTopLeftRadius) ??
        parseFirstCornerPx(st.borderTopRightRadius) ??
        parseFirstCornerPx(st.borderRadius);
    }

    const isAlreadyGlass =
      el.getAttribute('data-apogee-glass-attached') === '1' ||
      el.hasAttribute('data-apogee-glass-role');
    if ((sampled === null || (sampled === 0 && isAlreadyGlass)) && fallbackPx > 0) {
      sampled = fallbackPx;
    }

    const raw = sampled !== null && Number.isFinite(sampled) ? Math.max(0, sampled) : fallbackPx;
    const clamped = Math.min(raw, 48);
    if (!bypassCache && (!isAlreadyGlass || raw > 0)) {
      this.nativeRadiusCache.set(el, clamped);
    }
    if (rect) {
      const maxR = Math.max(0, Math.min(rect.width / 2, rect.height / 2));
      return Number(Math.min(clamped, maxR).toFixed(2));
    }
    return Number(clamped.toFixed(2));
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

  private findSheetElement(): HTMLElement | null {
    for (const el of this.doc.querySelectorAll<HTMLElement>(SHEET_SEL)) {
      if (!el.closest(OWNED)) return el;
    }
    return null;
  }

  private findAuxSplitElements(): HTMLElement[] {
    if (this.auxSplitCache !== null) {
      const live: HTMLElement[] = [];
      let allAlive = true;
      for (let i = 0; i < this.auxSplitCache.length; i += 1) {
        const el = this.auxSplitCache[i].deref();
        if (el?.isConnected && !el.closest(OWNED)) {
          live.push(el);
        } else {
          allAlive = false;
        }
      }
      if (allAlive) return live;
    }
    const found: HTMLElement[] = [];
    for (const el of this.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
      if (!el.closest(OWNED)) found.push(el);
    }
    this.auxSplitCache = found.length > 0 ? found.map((el) => new WeakRef(el)) : null;
    return found;
  }

  private findAuxSplitElement(): HTMLElement | null {
    return this.findAuxSplitElements()[0] ?? null;
  }

  private findLeftSidebarPane(): HTMLElement | null {
    for (const split of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_SPLIT_SEL)) {
      if (split.closest(OWNED)) continue;
      const first = split.firstElementChild;
      if (first instanceof HTMLElement && !first.closest(OWNED)) {
        return first;
      }
    }
    return null;
  }

  sampleHostGeometry(): HostGeometryTokens {
    return sampleHostGeometry(this.ctx);
  }

  measureRegionAFrame(): RegionAFrame | null {
    return measureRegionAFrame(this.ctx);
  }

  collectCanvasBackdropClearTargets(surfaceRole: SurfaceRole = 'primary'): HTMLElement[] {
    return collectCanvasBackdropClearTargets(this.ctx, surfaceRole);
  }

  collectRegionBBorderTargets(): RegionBBorderTargets {
    return collectRegionBBorderTargets(this.ctx);
  }

  collectSidePanelDividers(): HTMLElement[] {
    return collectSidePanelDividers(this.ctx);
  }

  collectBackdropUnlockScrollers(): HTMLElement[] {
    return collectBackdropUnlockScrollers(this.ctx);
  }

  collectConversationTopFadeViewports(): HTMLElement[] {
    return collectConversationTopFadeViewports(this.ctx);
  }

  collectStageNoBgTransitionTargets(): HTMLElement[] {
    return collectStageNoBgTransitionTargets(this.ctx);
  }

  collectImmediateStageFastTargets(
    records: readonly MutationRecord[]
  ): ImmediateStageFastTargets {
    return collectImmediateStageFastTargets(this.ctx, records);
  }

  collectCodeBlockChrome(): CodeBlockChromeTargets {
    return collectCodeBlockChrome(this.ctx);
  }

  collectViewerChromeTargets(): ViewerChromeTargets {
    return collectViewerChromeTargets(this.ctx);
  }

  collectPageScrollViewports(): PageScrollViewportDescriptor[] {
    return collectPageScrollViewports(this.ctx);
  }

  collectSpotlightChrome(): SpotlightChromeTargets {
    return collectSpotlightChrome(this.ctx);
  }

  collectStageScrimOverlays(): HTMLElement[] {
    return collectStageScrimOverlays(this.ctx);
  }

  collectComposerParts(): ComposerParts[] {
    return collectComposerParts(this.ctx);
  }

  getComposerParts(): ComposerParts {
    return getComposerParts(this.ctx);
  }

  collectSoftGlassTargets(surfaceRole: SurfaceRole = 'primary'): SoftGlassTargetDescriptor[] {
    return collectSoftGlassTargets(this.ctx, surfaceRole);
  }

  isFloatingButtonHidden(el: Element | null | undefined): boolean {
    return isFloatingButtonHidden(this.ctx, el);
  }

  isElementFadedOut(el: Element | null | undefined): boolean {
    return isElementFadedOut(this.ctx, el);
  }

  evaluatePopupPhase(el: Element | null | undefined): PopupPhaseSnapshot {
    return evaluatePopupPhase(el);
  }

  isDialogClosed(el: HTMLElement | null | undefined): boolean {
    return isDialogClosed(this.doc, el);
  }

  getObservedHostAttributes(): ObservedHostAttributes {
    return getObservedHostAttributes();
  }

  getCollectorErrorCount(): number {
    return this.collectorErrorCount;
  }

  collectPopupFadeHosts(): PopupFadeHostDescriptor[] {
    return collectPopupFadeHosts(this.ctx);
  }

  hasPopupMutation(records: readonly MutationRecord[]): boolean {
    return hasPopupMutation(this.ctx, records);
  }

  collectSidebarAccentHighlights(): SidebarAccentTargets {
    return collectSidebarAccentHighlights(this.ctx);
  }

  collectSidebarRowFades(): SidebarRowFadeDescriptor[] {
    return collectSidebarRowFades(this.ctx);
  }

  getSidebarModifierHeldAttribute(): string {
    return getSidebarModifierHeldAttribute();
  }

  isSidebarModifierHeld(el: Element | null | undefined): boolean {
    return isSidebarModifierHeld(el);
  }

  collectSidebarModifierScopes(): SidebarModifierScope[] {
    return collectSidebarModifierScopes(this.ctx);
  }

  getSidebarModifierObservationRoot(): HTMLElement | null {
    return getSidebarModifierObservationRoot(this.ctx);
  }

  collectSidebarStickyHeaders(): HTMLElement[] {
    return collectSidebarStickyHeaders(this.ctx);
  }

  collectSwarmStickyClipTargets(): SwarmStickyClipTargets {
    return collectSwarmStickyClipTargets(this.ctx);
  }

  collectSwarmToolbars(): SwarmToolbarDescriptor[] {
    return collectSwarmToolbars(this.ctx);
  }

  collectSwarmHiveStages(): SwarmHiveStageDescriptor[] {
    return collectSwarmHiveStages(this.ctx);
  }

  collectSubPanelIframes(): SubPanelIframeTarget[] {
    return collectSubPanelIframes(this.ctx);
  }

  collectBrowserHoleElements(): HTMLElement[] {
    return collectBrowserHoleElements(this.ctx);
  }

  collectBrowserHoleRects(): BoxRect[] {
    return collectBrowserHoleRects(this.ctx);
  }

  hasActiveBrowserHole(): boolean {
    return hasActiveBrowserHole(this.ctx);
  }

  setBrowserOccluder(el: HTMLElement | null | undefined, active: boolean): void {
    setBrowserOccluder(el, active);
  }

  collectNonGlassModalOccluders(): BoxRect[] {
    return collectNonGlassModalOccluders(this.ctx);
  }

  getPortalObservationRoots(): HTMLElement[] {
    return getPortalObservationRoots(this.ctx);
  }

  getTitleBarActionAnchor(): HTMLElement | null {
    return getTitleBarActionAnchor(this.ctx);
  }

  getRegionAResizeTargets(): HTMLElement[] {
    return getRegionAResizeTargets(this.ctx);
  }

  getAuxSplitResizeTargets(): HTMLElement[] {
    return getAuxSplitResizeTargets(this.ctx);
  }

  getLayoutResizeTargets(): HTMLElement[] {
    return getLayoutResizeTargets(this.ctx);
  }

  getLayoutObservationRoots(): HTMLElement[] {
    return getLayoutObservationRoots(this.ctx);
  }

  isAuxSplitTransitioning(): boolean {
    return isAuxSplitTransitioning(this.ctx);
  }

  getAuxSplitTransitionKey(): string {
    return getAuxSplitTransitionKey(this.ctx);
  }

  collectSidePanelStickyHeaders(): SidePanelStickyHeaderTargets {
    return collectSidePanelStickyHeaders(this.ctx);
  }

  collectAuxSplitOverlayPanes(): AuxSplitOverlayDescriptor[] {
    return collectAuxSplitOverlayPanes(this.ctx);
  }

  collectFloatingComposerPresences(): HTMLElement[] {
    return collectFloatingComposerPresences(this.ctx);
  }

  collectSegmentedControls(): SegmentedControlDescriptor[] {
    return collectSegmentedControls(this.ctx);
  }

  resolveSegmentedControlState(container: HTMLElement): SegmentedControlState | null {
    return resolveSegmentedControlState(this.ctx, container);
  }

  getSegmentedObservationRoots(surfaceRole: SurfaceRole = 'primary'): SegmentedObservationRoots {
    return getSegmentedObservationRoots(this.ctx, surfaceRole);
  }

  hasSegmentedControlMutation(records: readonly MutationRecord[]): boolean {
    return hasSegmentedControlMutation(this.ctx, records);
  }

  collectTerminalHandles(): HostTerminalHandle[] {
    return collectTerminalHandles(this.ctx);
  }

  measureTerminalScreenCellSize(
    terminal: HostXtermTerminal
  ): { width: number; height: number } | null {
    return measureTerminalScreenCellSize(terminal);
  }

  hasTerminalMutation(records: readonly MutationRecord[]): boolean {
    return hasTerminalMutation(this.ctx, records);
  }

  isStreamingTextMutationTarget(node: Node | null): boolean {
    return isStreamingTextMutationTarget(node);
  }

  isIgnorableStreamingMutationRecord(rec: MutationRecord | null | undefined): boolean {
    return isIgnorableStreamingMutationRecord(this.ctx, rec);
  }

  parseCssColorAlpha(raw: string | null | undefined): number {
    return parseCssColorAlpha(raw);
  }

  inspectDiagnostics(surfaceRole: SurfaceRole = 'primary'): HostDiagnostics {
    return inspectDiagnostics(this.ctx, surfaceRole);
  }
}
