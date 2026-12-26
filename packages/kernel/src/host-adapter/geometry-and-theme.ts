import type { SurfaceRole } from '@apogee/protocol';
import { isMacPlatform } from '../font-loader';
import {
  detectSchemeFromInlineTokens,
  formatPx,
  hasPositiveTransitionDuration,
  hasTruthyAttr,
  isElementVisible,
  isUaDefaultFont,
  parseFirstCornerPx,
  parsePxValue,
  safeRect,
  sampleFontFamily,
  sampleLineHeight,
  samplePositiveRadius,
} from './color-utils';
import type { HostAdapterContext } from './context';
import { collectSidebarStickyScopes } from './sidebar-and-swarm';
import {
  AUX_SPLIT_SEL,
  BOTTOM_TERMINAL_PANEL_SEL,
  DEFAULT_FONT_MONO,
  DEFAULT_FONT_SANS_MAC,
  DEFAULT_FONT_SANS_WIN,
  FALLBACK_GEOMETRY_BASE,
  INSET_SHELL_SEL,
  MAIN_BODY_SEL,
  MAIN_HEADER_SEL,
  OWNED,
  PLUGIN_THEME_HOME_FROSTED_SEL,
  PLUGIN_THEME_HOME_GLOW_SHEET_SEL,
  PLUGIN_THEME_HOME_MARKER_SEL,
  PLUGIN_THEME_WALLPAPER_SEL,
  SIDEBAR_NAV_SEL,
  SIDEBAR_SPLIT_SEL,
  SLOT_SELECTORS,
  TITLEBAR_MORE_SEL,
  TITLEBAR_TOOLBAR_SEL,
} from './selectors';
import type {
  HostDiagnostics,
  HostGeometryTokens,
  HostSlotId,
  HostThemeTokenSnapshot,
  PluginThemeWallpaperTargets,
  RegionAFrame,
} from './types';

export function detectHostColorScheme(ctx: HostAdapterContext): 'dark' | 'light' {
  const h = ctx.doc.documentElement;
  const b = ctx.doc.body;

  const classifyThemeAttr = (raw: string | undefined): 'dark' | 'light' | null => {
    const normalized = raw?.trim().toLowerCase() ?? '';
    if (!normalized) return null;
    const hasLight = /(?:^|[\s_-])light(?:$|[\s_+-])/.test(normalized);
    const hasDark = /(?:^|[\s_-])dark(?:$|[\s_+-])/.test(normalized);
    if (hasLight && !hasDark) return 'light';
    if (hasDark && !hasLight) return 'dark';
    return null;
  };

  const classifyColorSchemeKeyword = (raw: string | undefined): 'dark' | 'light' | null => {
    const normalized = raw?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
    if (normalized === 'light' || normalized === 'only light') return 'light';
    if (normalized === 'dark' || normalized === 'only dark') return 'dark';
    return null;
  };

  const hasExplicitClass = (el: Element | null | undefined): 'dark' | 'light' | null => {
    if (!el) return null;
    const isDark =
      el.classList.contains('dark') ||
      el.classList.contains('dark-theme') ||
      el.classList.contains('theme-dark') ||
      el.classList.contains('vscode-dark');
    const isLight =
      el.classList.contains('light') ||
      el.classList.contains('light-theme') ||
      el.classList.contains('theme-light') ||
      el.classList.contains('vscode-light');
    if (isLight && !isDark) return 'light';
    if (isDark && !isLight) return 'dark';
    return null;
  };

  // 1–2. Explicit scheme classes on <html> then <body> (e.g. Primary `body.theme-light`).
  const htmlClassScheme = hasExplicitClass(h);
  if (htmlClassScheme) return htmlClassScheme;

  const bodyClassScheme = hasExplicitClass(b);
  if (bodyClassScheme) return bodyClassScheme;

  // 3. Explicit host inline `html.style.colorScheme`.
  const inlineScheme = classifyColorSchemeKeyword(h.style?.colorScheme);
  if (inlineScheme) return inlineScheme;

  // 4. Live host-injected inline surface CSS tokens (`--background`, `--vscode-editor-background`,
  // `--content`, inverted `--foreground` / `--vscode-foreground`). Outranks stale static
  // `<html data-theme="dark">` shipped by embedded sidecar/plugin iframes (e.g. Swarm UI) when
  // Antigravity's theme bridge injects Light Mode tokens inline without updating `data-theme`.
  // Apogee never writes these host custom properties inline, so this reads strictly host state.
  const inlineTokenScheme =
    detectSchemeFromInlineTokens(h.style) ?? (b ? detectSchemeFromInlineTokens(b.style) : null);
  if (inlineTokenScheme) return inlineTokenScheme;

  // 5. `data-theme` attributes on <html> then <body> (fallback when no live inline tokens exist).
  const htmlAttrScheme = classifyThemeAttr(h.dataset.theme);
  if (htmlAttrScheme) return htmlAttrScheme;

  const bodyAttrScheme = classifyThemeAttr(b?.dataset.theme);
  if (bodyAttrScheme) return bodyAttrScheme;

  // 6. Computed `color-scheme` on <html>, skipped when Apogee is actively synchronizing
  // `sub-panel` `:root { color-scheme: ... !important }` so our own rule never latches.
  const isApogeeManagedSubPanel =
    h.getAttribute('data-apogee-active') === '1' &&
    h.getAttribute('data-apogee-surface-role') === 'sub-panel';
  if (!isApogeeManagedSubPanel) {
    const computedScheme = classifyColorSchemeKeyword(ctx.safeComputedStyle(h)?.colorScheme);
    if (computedScheme) return computedScheme;
  }

  try {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function readHostThemeTokens(ctx: HostAdapterContext): HostThemeTokenSnapshot {
  const h = ctx.doc.documentElement;
  const st = h?.style;
  const read = (prop: string): string | null => {
    if (!st) return null;
    const raw = st.getPropertyValue(prop)?.trim();
    return raw && raw.length > 0 ? raw : null;
  };
  return {
    background: read('--background'),
    foreground: read('--foreground'),
    primary: read('--primary'),
    primaryForeground: read('--primary-foreground'),
    link: read('--link'),
    success: read('--success'),
    warning: read('--warning'),
    error: read('--error'),
    codeForeground: read('--code-foreground'),
  };
}

export function collectPluginThemeWallpaperTargets(
  ctx: HostAdapterContext
): PluginThemeWallpaperTargets {
  const wallpapers: HTMLElement[] = [];
  const homeFrostedPills: HTMLElement[] = [];
  const homeGlowSheets: HTMLElement[] = [];
  try {
    for (const el of ctx.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_WALLPAPER_SEL)) {
      if (!el.closest(OWNED)) {
        wallpapers.push(el);
      }
    }
    for (const el of ctx.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_HOME_FROSTED_SEL)) {
      if (!el.closest(OWNED)) {
        homeFrostedPills.push(el);
      }
    }
    for (const sheet of ctx.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_HOME_GLOW_SHEET_SEL)) {
      if (!sheet.closest(OWNED) && sheet.querySelector(PLUGIN_THEME_HOME_MARKER_SEL)) {
        homeGlowSheets.push(sheet);
      }
    }
  } catch {
    // Ignore query failures.
  }
  return { wallpapers, homeFrostedPills, homeGlowSheets };
}

export function sampleHostGeometry(ctx: HostAdapterContext): HostGeometryTokens {
  const fallbackSans = isMacPlatform() ? DEFAULT_FONT_SANS_MAC : DEFAULT_FONT_SANS_WIN;
  const fallback: HostGeometryTokens = {
    ...FALLBACK_GEOMETRY_BASE,
    fontSans: fallbackSans,
    fontMono: DEFAULT_FONT_MONO,
  };

  try {
    const sidebar = ctx.getSlot('sidebar');
    const composer = ctx.getSlot('composer');
    const composerFooter = ctx.getSlot('composerFooter');
    const titleBar = ctx.getSlot('titleBar');
    const viewport = ctx.getSlot('conversationViewport');
    const modalLayer = ctx.getSlot('modalLayer');
    const body = ctx.doc.body;
    const rootEl = ctx.doc.documentElement;

    const sidebarStyle = ctx.safeComputedStyle(sidebar);
    const composerStyle = ctx.safeComputedStyle(composer);
    const viewportStyle = ctx.safeComputedStyle(viewport);
    const modalStyle = ctx.safeComputedStyle(modalLayer);
    const bodyStyle = ctx.safeComputedStyle(body);
    const rootStyle = ctx.safeComputedStyle(rootEl);

    // 1. Panel radius: sidebar -> native inset-shell `--card-radius` / main-content-body -> modalLayer -> conversationViewport -> composer
    let radiusPanelPx: number | null = samplePositiveRadius(sidebarStyle, 1, 32);
    if (radiusPanelPx === null) {
      for (const insetShell of ctx.doc.querySelectorAll<HTMLElement>(INSET_SHELL_SEL)) {
        if (insetShell.closest(OWNED)) continue;
        const cardRadius = parsePxValue(
          ctx.safeComputedStyle(insetShell)?.getPropertyValue('--card-radius')
        );
        if (cardRadius !== null && cardRadius >= 1 && cardRadius <= 32) {
          radiusPanelPx = cardRadius;
          break;
        }
      }
    }
    if (radiusPanelPx === null) {
      for (const mainBody of ctx.doc.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
        if (mainBody.closest(OWNED)) continue;
        const r = samplePositiveRadius(ctx.safeComputedStyle(mainBody), 1, 32);
        if (r !== null) {
          radiusPanelPx = r;
          break;
        }
      }
    }
    if (radiusPanelPx === null) {
      for (const st of [modalStyle, viewportStyle, composerStyle]) {
        const r = samplePositiveRadius(st, 1, 32);
        if (r !== null) {
          radiusPanelPx = r;
          break;
        }
      }
    }

    // 2. Composer radius
    const radiusComposerPx = samplePositiveRadius(composerStyle, 1, 32);

    // 3. Card radius from non-owned cardSurface elements
    let radiusCardPx: number | null = null;
    const cards = ctx.queryAllRole('cardSurface');
    for (let i = 0; i < Math.min(cards.length, 6); i += 1) {
      const r = samplePositiveRadius(ctx.safeComputedStyle(cards[i]), 1, 28);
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
        const st = ctx.safeComputedStyle(ctrl);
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

    const codeEl = ctx.findFirstCodeElement();
    const fontMono = sampleFontFamily(ctx.safeComputedStyle(codeEl)) ?? fallback.fontMono;

    return {
      radiusPanel: radiusPanelPx !== null ? formatPx(radiusPanelPx) : fallback.radiusPanel,
      radiusCard: radiusCardPx !== null ? formatPx(radiusCardPx) : fallback.radiusCard,
      radiusControl: radiusControlPx !== null ? formatPx(radiusControlPx) : fallback.radiusControl,
      radiusComposer:
        radiusComposerPx !== null ? formatPx(radiusComposerPx) : fallback.radiusComposer,
      fontSizeBase: fontSizePx !== null ? formatPx(fontSizePx) : fallback.fontSizeBase,
      lineHeightBase: lineHeightBase ?? fallback.lineHeightBase,
      controlHeight:
        controlHeightPx !== null ? formatPx(controlHeightPx) : fallback.controlHeight,
      fontSans: fontSans ?? fallback.fontSans,
      fontMono,
    };
  } catch {
    return fallback;
  }
}

export function measureRegionAFrame(ctx: HostAdapterContext): RegionAFrame | null {
  try {
    const view = ctx.doc.defaultView ?? window;
    const viewportWidth = Math.max(
      view?.innerWidth || 0,
      ctx.doc.documentElement?.clientWidth || 0
    );
    const viewportHeight = Math.max(
      view?.innerHeight || 0,
      ctx.doc.documentElement?.clientHeight || 0
    );
    if (viewportWidth <= 0 || viewportHeight <= 0) return null;

    const sheet = ctx.findSheetElement();
    const sheetRect = sheet && ctx.isVisibleInTree(sheet) ? safeRect(sheet) : null;
    const isSidebarExplicitlyClosed =
      sheet !== null && hasTruthyAttr(sheet, 'data-sidebar-closed');

    // Inspect animated left sidebar pane (`sidebar-split > :first-child`) for active CSS slide transition.
    const leftPane = ctx.findLeftSidebarPane();
    const leftPaneStyle = leftPane ? ctx.safeComputedStyle(leftPane) : null;
    const leftPaneHasTransition =
      leftPaneStyle !== null &&
      leftPaneStyle.display !== 'none' &&
      leftPaneStyle.transitionProperty !== 'none' &&
      hasPositiveTransitionDuration(leftPaneStyle.transitionDuration);
    let leftPaneRawWidth: number | null = null;
    if (leftPane && leftPaneHasTransition) {
      try {
        const pr = leftPane.getBoundingClientRect();
        if (
          Number.isFinite(pr.width) &&
          pr.width >= 0 &&
          Number.isFinite(pr.height) &&
          pr.height > 0
        ) {
          leftPaneRawWidth = pr.width;
        }
      } catch {
        leftPaneRawWidth = null;
      }
    }

    // 1. Measure the live left sidebar edge (`rawEdge`, float CSS px incl. the 1px sash meeting
    //    `.agy-sheet`) continuously across the native 500ms slide, plus the legacy integer
    //    `sidebarWidth` (0 below 2px) kept verbatim for Console diagnostics.
    let rawEdge = 0;
    let sidebarWidth = 0;
    if (isSidebarExplicitlyClosed) {
      if (
        leftPaneHasTransition &&
        leftPaneRawWidth !== null &&
        sheetRect &&
        sheetRect.left > 0 &&
        sheetRect.left < viewportWidth * 0.65 &&
        Math.abs(sheetRect.left - leftPaneRawWidth) <= 4
      ) {
        rawEdge = sheetRect.left;
        if (sheetRect.left >= 2) {
          sidebarWidth = Math.round(sheetRect.left);
        }
      }
    } else if (
      leftPaneHasTransition &&
      leftPaneRawWidth !== null &&
      sheetRect &&
      sheetRect.left < viewportWidth * 0.65 &&
      Math.abs(sheetRect.left - leftPaneRawWidth) <= 4
    ) {
      rawEdge = Math.max(0, sheetRect.left);
      sidebarWidth = sheetRect.left >= 2 ? Math.round(sheetRect.left) : 0;
    } else {
      for (const nav of ctx.doc.querySelectorAll<HTMLElement>(SIDEBAR_NAV_SEL)) {
        if (nav.closest(OWNED)) continue;
        if (!ctx.isVisibleInTree(nav)) continue;
        const r = safeRect(nav);
        if (!r || r.width < 16 || r.left + r.width <= 4 || r.width >= viewportWidth * 0.65) {
          continue;
        }
        const navRight = r.left + r.width;
        if (sheetRect && sheetRect.left >= navRight && sheetRect.left <= navRight + 6) {
          rawEdge = sheetRect.left;
        } else {
          rawEdge = navRight;
        }
        sidebarWidth = Math.round(rawEdge);
        break;
      }

      if (
        sidebarWidth === 0 &&
        sheetRect &&
        sheetRect.left > 16 &&
        sheetRect.left < viewportWidth * 0.65
      ) {
        rawEdge = sheetRect.left;
        sidebarWidth = Math.round(sheetRect.left);
      }

      if (sidebarWidth === 0) {
        const sidebarSlot = ctx.getSlot('sidebar');
        if (sidebarSlot && ctx.isVisibleInTree(sidebarSlot)) {
          const sr = safeRect(sidebarSlot);
          if (sr && sr.width >= 16 && sr.width < viewportWidth * 0.65 && sr.left <= 4) {
            rawEdge = sr.left + sr.width;
            sidebarWidth = Math.round(rawEdge);
          }
        }
      }
    }

    // 1b. Native slide state: any running animation (CSS width transition) on the left pane.
    let leftPaneAnimationsKnown = false;
    let leftPaneHasRunningAnimation = false;
    if (leftPane && typeof leftPane.getAnimations === 'function') {
      try {
        leftPaneHasRunningAnimation = leftPane
          .getAnimations()
          .some((a) => a.playState === 'running');
        leftPaneAnimationsKnown = true;
      } catch {
        leftPaneAnimationsKnown = false;
        leftPaneHasRunningAnimation = false;
      }
    }

    const rawDpr = Number(view?.devicePixelRatio);
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
    const clampedEdge = Number.isFinite(rawEdge)
      ? Math.max(0, Math.min(viewportWidth, rawEdge))
      : 0;
    let sidebarEdge = Math.round(clampedEdge * dpr) / dpr;
    // Settled explicit close: drop sub-2px residue (e.g. sash) once no native slide is running.
    if (
      isSidebarExplicitlyClosed &&
      leftPaneAnimationsKnown &&
      !leftPaneHasRunningAnimation &&
      sidebarEdge < 2
    ) {
      sidebarEdge = 0;
    }
    if (!Number.isFinite(sidebarEdge) || sidebarEdge < 0) sidebarEdge = 0;
    // `data-sidebar-closed` removal (expand click) makes this `false` immediately, even on frame 0
    // while the live edge is still 0/1px. Without any sheet there is no sidebar to slide at all.
    const sidebarSettledClosed =
      (isSidebarExplicitlyClosed || sheet === null) &&
      sidebarEdge <= 0.01 &&
      !leftPaneHasRunningAnimation;

    // 2. Measure top titlebar arm height from [data-main-content-header], [data-main-content-body], or titleBar slot.
    let titlebarHeight = 0;
    for (const header of ctx.doc.querySelectorAll<HTMLElement>(MAIN_HEADER_SEL)) {
      if (header.closest(OWNED)) continue;
      if (!ctx.isVisibleInTree(header)) continue;
      const r = safeRect(header);
      if (r && r.height > 0 && r.top + r.height <= viewportHeight * 0.35) {
        titlebarHeight = Math.round(r.top + r.height);
        break;
      }
    }

    if (titlebarHeight === 0) {
      for (const bodyEl of ctx.doc.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
        if (bodyEl.closest(OWNED)) continue;
        if (!ctx.isVisibleInTree(bodyEl)) continue;
        const r = safeRect(bodyEl);
        if (r && r.top > 0 && r.top <= viewportHeight * 0.35) {
          titlebarHeight = Math.round(r.top);
          break;
        }
      }
    }

    if (titlebarHeight === 0) {
      const titleBarSlot = ctx.getSlot('titleBar');
      if (titleBarSlot && ctx.isVisibleInTree(titleBarSlot)) {
        const r = safeRect(titleBarSlot);
        if (r && r.height > 0 && r.top + r.height <= viewportHeight * 0.35) {
          titlebarHeight = Math.round(r.top + r.height);
        }
      }
    }

    // 3. Measure native Region B inner corner fillet radius (`--card-radius`, default 12px).
    let innerCornerRadius = 12;
    const insetShell = ctx.doc.querySelector<HTMLElement>(INSET_SHELL_SEL);
    if (insetShell && !insetShell.closest(OWNED)) {
      const st = ctx.safeComputedStyle(insetShell);
      const cardRadius = parsePxValue(st?.getPropertyValue('--card-radius'));
      if (cardRadius !== null && cardRadius >= 0 && cardRadius <= 32) {
        innerCornerRadius = Number(cardRadius.toFixed(2));
      }
    } else {
      const mainBody = ctx.doc.querySelector<HTMLElement>(MAIN_BODY_SEL);
      if (mainBody && !mainBody.closest(OWNED)) {
        const st = ctx.safeComputedStyle(mainBody);
        const br = parseFirstCornerPx(st?.borderTopLeftRadius);
        if (br !== null && br >= 0 && br <= 32) {
          innerCornerRadius = Number(br.toFixed(2));
        }
      }
    }

    return {
      viewportWidth: Math.round(viewportWidth),
      viewportHeight: Math.round(viewportHeight),
      sidebarWidth: Math.max(0, Math.min(Math.round(viewportWidth), sidebarWidth)),
      sidebarEdge,
      sidebarSettledClosed,
      titlebarHeight: Math.max(0, Math.min(Math.round(viewportHeight), titlebarHeight)),
      innerCornerRadius,
    };
  } catch {
    return null;
  }
}

export function getTitleBarActionAnchor(ctx: HostAdapterContext): HTMLElement | null {
  try {
    for (const moreBtn of ctx.doc.querySelectorAll<HTMLElement>(TITLEBAR_MORE_SEL)) {
      if (moreBtn.closest(OWNED)) continue;
      const st = ctx.safeComputedStyle(moreBtn);
      if (!isElementVisible(moreBtn, st)) continue;

      const toolbar = moreBtn.closest<HTMLElement>(TITLEBAR_TOOLBAR_SEL);
      if (
        toolbar &&
        !toolbar.closest(OWNED) &&
        isElementVisible(toolbar, ctx.safeComputedStyle(toolbar))
      ) {
        return toolbar;
      }
      const grand = moreBtn.parentElement?.parentElement;
      if (grand && !grand.closest(OWNED)) {
        const gst = ctx.safeComputedStyle(grand);
        if (
          isElementVisible(grand, gst) &&
          (gst?.justifyContent === 'flex-end' || grand.classList.contains('justify-end'))
        ) {
          return grand;
        }
      }
      if (moreBtn.parentElement && !moreBtn.parentElement.closest(OWNED)) {
        return moreBtn.parentElement;
      }
    }

    for (const toolbar of ctx.doc.querySelectorAll<HTMLElement>(TITLEBAR_TOOLBAR_SEL)) {
      if (toolbar.closest(OWNED)) continue;
      if (isElementVisible(toolbar, ctx.safeComputedStyle(toolbar))) {
        return toolbar;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function getRegionAResizeTargets(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const addSafe = (el: Element | null | undefined) => {
    if (!(el instanceof HTMLElement)) return;
    if (!el.isConnected || el.closest(OWNED)) return;
    out.add(el);
  };
  try {
    let foundSidebarSplit = false;
    for (const split of ctx.doc.querySelectorAll<HTMLElement>(SIDEBAR_SPLIT_SEL)) {
      if (split.closest(OWNED)) continue;
      foundSidebarSplit = true;
      addSafe(split.firstElementChild);
      addSafe(split.lastElementChild);
    }
    if (!foundSidebarSplit) {
      addSafe(ctx.getSlot('sidebar'));
    }
    addSafe(ctx.findSheetElement());
    const titleBar = ctx.getSlot('titleBar');
    if (titleBar && !titleBar.closest(AUX_SPLIT_SEL)) {
      addSafe(titleBar);
    }
    addSafe(ctx.getSlot('shell'));
  } catch {
    // Ignore query errors on detached documents.
  }
  return Array.from(out);
}

export function getAuxSplitResizeTargets(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>();
  const addSafe = (el: Element | null | undefined) => {
    if (!(el instanceof HTMLElement)) return;
    if (!el.isConnected || el.closest(OWNED)) return;
    out.add(el);
  };
  try {
    for (const auxSplit of ctx.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
      if (auxSplit.closest(OWNED)) continue;
      addSafe(auxSplit.firstElementChild);
      addSafe(auxSplit.lastElementChild);
    }
  } catch {
    // Ignore query errors on detached documents.
  }
  return Array.from(out);
}

export function getLayoutResizeTargets(ctx: HostAdapterContext): HTMLElement[] {
  const out = new Set<HTMLElement>(ctx.getRegionAResizeTargets());
  for (const el of ctx.getAuxSplitResizeTargets()) {
    out.add(el);
  }
  return Array.from(out);
}

export function getLayoutObservationRoots(ctx: HostAdapterContext): HTMLElement[] {
  const roots = new Set<HTMLElement>();
  const split = ctx.findAuxSplitElement();
  if (split) roots.add(split);
  const sheet = ctx.findSheetElement();
  if (sheet && !roots.has(sheet)) roots.add(sheet);
  const titleBar = ctx.getSlot('titleBar');
  if (titleBar) roots.add(titleBar);
  const sidebar = ctx.getSlot('sidebar');
  if (sidebar) roots.add(sidebar);
  for (const sidebarScope of collectSidebarStickyScopes(ctx)) {
    roots.add(sidebarScope);
  }
  try {
    const bottomPanel = ctx.doc.querySelector<HTMLElement>(BOTTOM_TERMINAL_PANEL_SEL);
    if (bottomPanel && bottomPanel.isConnected && !bottomPanel.closest(OWNED)) {
      roots.add(bottomPanel);
    }
  } catch {
    // Ignore query failures on detached documents.
  }
  const shell = ctx.getSlot('shell');
  if (shell && roots.size === 0) roots.add(shell);
  // Deduplicate ancestor/descendant overlap (e.g. `.agy-sheet` containing `aux-pane-split`)
  // so subtree MutationObservers never receive and reconcile every mutation twice.
  const list = Array.from(roots);
  return list.filter((el) => !list.some((other) => other !== el && other.contains(el)));
}

/**
 * Direct-child (`subtree: false`) shell containers whose immediate children include
 * `[data-testid="sidebar-split"]` and any sibling peek/floating sidebar overlay drawers.
 */
export function getShellObservationRoots(ctx: HostAdapterContext): HTMLElement[] {
  const roots = new Set<HTMLElement>();
  const shell = ctx.getSlot('shell');
  if (shell && shell.isConnected && shell.closest(OWNED) === null) {
    roots.add(shell);
  }
  try {
    for (const inset of ctx.doc.querySelectorAll<HTMLElement>(INSET_SHELL_SEL)) {
      if (inset.isConnected && inset.closest(OWNED) === null) {
        roots.add(inset);
      }
    }
  } catch {
    // Ignore query failures on detached documents.
  }
  return Array.from(roots);
}

export function isAuxSplitTransitioning(ctx: HostAdapterContext): boolean {
  try {
    const splits = ctx.findAuxSplitElements();
    for (let i = 0; i < splits.length; i += 1) {
      const val = splits[i].getAttribute('data-split-transition');
      if (val && val !== 'false') return true;
    }
    return false;
  } catch {
    ctx.recordCollectorError();
    return false;
  }
}

/**
 * Returns a deterministic signature of all active `data-split-transition` states across live
 * auxiliary splits (empty string when idle). Enables controllers to detect genuine phase
 * reversals (`maximizing` <-> `restoring`) without reading raw host attributes.
 */
export function getAuxSplitTransitionKey(ctx: HostAdapterContext): string {
  try {
    const splits = ctx.findAuxSplitElements();
    if (splits.length === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < splits.length; i += 1) {
      const raw = (splits[i].getAttribute('data-split-transition') ?? '').trim().toLowerCase();
      parts.push(raw && raw !== 'false' ? raw : '');
    }
    return parts.some((p) => p.length > 0) ? parts.join('|') : '';
  } catch {
    ctx.recordCollectorError();
    return '';
  }
}

export function inspectDiagnostics(
  ctx: HostAdapterContext,
  surfaceRole: SurfaceRole = 'primary'
): HostDiagnostics {
  const foundSlots: HostSlotId[] = [];
  const missingSlots: HostSlotId[] = [];
  for (const id of Object.keys(SLOT_SELECTORS) as HostSlotId[]) {
    (ctx.getSlot(id) ? foundSlots : missingSlots).push(id);
  }

  let sameOriginFrames = 0;
  let crossOriginFrames = 0;
  for (const f of ctx.doc.querySelectorAll('iframe')) {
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
    const st = getComputedStyle(ctx.doc.documentElement);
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
    colorScheme: ctx.detectHostColorScheme(),
    urlScheme: location?.protocol || 'unknown:',
    foundSlots,
    missingSlots,
    sameOriginFrames,
    crossOriginFrames,
    detectedTokenPrefixes: Array.from(prefixes).sort(),
    collectorErrorCount: ctx.getCollectorErrorCount(),
  };
}
