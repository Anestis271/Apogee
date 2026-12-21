import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter, type SidebarRowFadeDescriptor } from '../host-adapter';

interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

function mockRect(el: HTMLElement, rect: RectLike): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
}

type OverlayStyleVariant =
  | 'inline-background'
  | 'inline-background-image'
  | 'tailwind-bg-gradient'
  | 'tailwind-structural'
  | 'combined-all';

interface BuildReviewRowOptions {
  fileName?: string;
  relPath?: string | null;
  includeBadge?: boolean;
  includeDiffStats?: boolean;
  overlay?: OverlayStyleVariant | 'none';
  overlayVisibilityHidden?: boolean;
  buttons?: Array<{
    label?: string;
    rect?: RectLike;
    hidden?: boolean;
    displayNone?: boolean;
    owned?: boolean;
    wrappedOwned?: boolean;
    testId?: string;
  }>;
  statusLetter?: string;
  rects?: {
    row?: RectLike;
    icon?: RectLike;
    fileName?: RectLike;
    relPath?: RectLike;
    badge?: RectLike;
    diffStats?: RectLike;
    trailingActions?: RectLike;
    overlay?: RectLike;
    statusBadge?: RectLike;
  };
}

interface ReviewRowParts {
  row: HTMLDivElement;
  icon: HTMLSpanElement;
  fileNameEl: HTMLSpanElement;
  relPathEl: HTMLDivElement | null;
  badgeEl: HTMLSpanElement | null;
  diffStatsEl: HTMLDivElement | null;
  trailingActionsEl: HTMLDivElement;
  overlayEl: HTMLDivElement | null;
  buttons: HTMLButtonElement[];
  statusBadgeEl: HTMLDivElement;
}

function buildReviewFileRow(opts: BuildReviewRowOptions = {}): ReviewRowParts {
  const row = document.createElement('div');
  row.setAttribute('data-testid', 'changed-file-row');
  row.setAttribute('data-file-uri', `file:///d:/Repositories/Apogee/${opts.fileName ?? 'theme.css'}`);
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  row.className =
    'flex w-full items-center justify-between gap-1.5 px-2 py-1 min-w-0 cursor-pointer group/file-title';

  const icon = document.createElement('span');
  icon.className = 'shrink-0';
  icon.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
  row.appendChild(icon);

  const fileNameEl = document.createElement('span');
  fileNameEl.setAttribute('data-testid', 'file-title-name');
  fileNameEl.className = 'truncate min-w-0 text-secondary-foreground group-hover/file-title:text-foreground';
  fileNameEl.textContent = opts.fileName ?? 'theme.css';
  row.appendChild(fileNameEl);

  let relPathEl: HTMLDivElement | null = null;
  if (opts.relPath !== null) {
    relPathEl = document.createElement('div');
    relPathEl.className =
      'overflow-hidden whitespace-nowrap max-w-full min-w-0 text-sm text-muted-foreground flex-1';
    relPathEl.style.direction = 'rtl';
    relPathEl.style.textAlign = 'left';
    relPathEl.style.textOverflow = 'ellipsis';
    const innerSpan = document.createElement('span');
    innerSpan.style.direction = 'ltr';
    innerSpan.style.unicodeBidi = 'embed';
    innerSpan.textContent = opts.relPath ?? 'packages/plugins/theme-optics/src';
    relPathEl.appendChild(innerSpan);
    row.appendChild(relPathEl);
  }

  let badgeEl: HTMLSpanElement | null = null;
  if (opts.includeBadge) {
    badgeEl = document.createElement('span');
    badgeEl.setAttribute('data-testid', 'file-title-badge');
    badgeEl.className = 'shrink-0 text-xs';
    badgeEl.textContent = 'renamed';
    row.appendChild(badgeEl);
  }

  let diffStatsEl: HTMLDivElement | null = null;
  if (opts.includeDiffStats) {
    diffStatsEl = document.createElement('div');
    diffStatsEl.className = 'flex items-center gap-1 shrink-0 text-xs font-mono';
    const added = document.createElement('span');
    added.textContent = '+10';
    const removed = document.createElement('span');
    removed.textContent = '-2';
    diffStatsEl.append(added, removed);
    row.appendChild(diffStatsEl);
  }

  const trailingActionsEl = document.createElement('div');
  trailingActionsEl.className = 'flex items-center gap-0.5 shrink-0 z-10';

  const relWrap = document.createElement('div');
  relWrap.className = 'relative flex items-center';

  let overlayEl: HTMLDivElement | null = null;
  const buttons: HTMLButtonElement[] = [];
  const overlayKind = opts.overlay ?? 'inline-background';

  if (overlayKind !== 'none') {
    overlayEl = document.createElement('div');
    const baseClasses =
      'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 can-hover:invisible group-hover/file-title:visible group-focus-within/file-title:visible';

    if (overlayKind === 'inline-background') {
      overlayEl.className = baseClasses;
      overlayEl.setAttribute(
        'style',
        'background: linear-gradient(to right, transparent 0%, var(--background) 25%)'
      );
    } else if (overlayKind === 'inline-background-image') {
      overlayEl.className = baseClasses;
      overlayEl.style.backgroundImage =
        'linear-gradient(to right, transparent 0%, var(--background) 25%)';
    } else if (overlayKind === 'tailwind-bg-gradient') {
      overlayEl.className =
        'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 bg-gradient-to-r from-transparent to-background';
    } else if (overlayKind === 'tailwind-structural') {
      overlayEl.className =
        'absolute top-0 bottom-0 right-full pl-3 flex items-center justify-end gap-0.5 group-hover/file-title:visible';
    } else if (overlayKind === 'combined-all') {
      overlayEl.className = `${baseClasses} bg-gradient-to-r`;
      overlayEl.style.background =
        'linear-gradient(to right, transparent 0%, var(--background) 25%)';
      overlayEl.style.backgroundImage =
        'linear-gradient(to right, transparent 0%, var(--background) 25%)';
    }

    if (opts.overlayVisibilityHidden) {
      overlayEl.style.visibility = 'hidden';
    }

    for (const btnSpec of opts.buttons ?? []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-testid', btnSpec.testId ?? 'vcs-file-action');
      btn.textContent = btnSpec.label ?? 'Stage';
      if (btnSpec.hidden) btn.hidden = true;
      if (btnSpec.displayNone) btn.style.display = 'none';
      if (btnSpec.owned) btn.setAttribute('data-apogee-owned', '1');
      if (btnSpec.rect) mockRect(btn, btnSpec.rect);

      if (btnSpec.wrappedOwned) {
        const ownedWrap = document.createElement('div');
        ownedWrap.setAttribute('data-apogee-owned', '1');
        ownedWrap.appendChild(btn);
        overlayEl.appendChild(ownedWrap);
      } else {
        overlayEl.appendChild(btn);
      }
      buttons.push(btn);
    }

    relWrap.appendChild(overlayEl);
  }

  const statusBadgeEl = document.createElement('div');
  statusBadgeEl.className =
    'flex items-center justify-center w-4 h-4 text-sm font-medium select-none shrink-0';
  const letter = document.createElement('span');
  letter.textContent = opts.statusLetter ?? 'M';
  statusBadgeEl.appendChild(letter);

  relWrap.appendChild(statusBadgeEl);
  trailingActionsEl.appendChild(relWrap);
  row.appendChild(trailingActionsEl);

  if (opts.rects?.row) mockRect(row, opts.rects.row);
  if (opts.rects?.icon) mockRect(icon, opts.rects.icon);
  if (opts.rects?.fileName) mockRect(fileNameEl, opts.rects.fileName);
  if (opts.rects?.relPath && relPathEl) mockRect(relPathEl, opts.rects.relPath);
  if (opts.rects?.badge && badgeEl) mockRect(badgeEl, opts.rects.badge);
  if (opts.rects?.diffStats && diffStatsEl) mockRect(diffStatsEl, opts.rects.diffStats);
  if (opts.rects?.trailingActions) mockRect(trailingActionsEl, opts.rects.trailingActions);
  if (opts.rects?.overlay && overlayEl) mockRect(overlayEl, opts.rects.overlay);
  if (opts.rects?.statusBadge) mockRect(statusBadgeEl, opts.rects.statusBadge);

  return {
    row,
    icon,
    fileNameEl,
    relPathEl,
    badgeEl,
    diffStatsEl,
    trailingActionsEl,
    overlayEl,
    buttons,
    statusBadgeEl,
  };
}

function fadesForRow(
  fades: readonly SidebarRowFadeDescriptor[],
  row: HTMLElement
): SidebarRowFadeDescriptor[] {
  return fades.filter((f) => f.row === row);
}

describe('HostAdapter Review Changes file row masks & fades (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    setViewportSize(1440, 900);
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  describe('1. Empty hover overlay (agentEdits & hidden/display:none/owned buttons)', () => {
    it('collects all empty hover overlay variants in rowMasks (deduplicated) and emits ZERO fade descriptors', () => {
      const variants: OverlayStyleVariant[] = [
        'inline-background',
        'inline-background-image',
        'tailwind-bg-gradient',
        'tailwind-structural',
        'combined-all',
      ];

      const built = variants.map((variant, idx) => {
        const y = idx * 32;
        const parts = buildReviewFileRow({
          fileName: `file-${idx}.ts`,
          overlay: variant,
          buttons: [],
          rects: {
            row: { top: y, left: 0, width: 320, height: 28 },
            icon: { top: y + 6, left: 8, width: 16, height: 16 },
            fileName: { top: y + 4, left: 28, width: 120, height: 20 },
            relPath: { top: y + 4, left: 154, width: 140, height: 20 },
            trailingActions: { top: y + 4, left: 296, width: 16, height: 20 },
            overlay: { top: y, left: 284, width: 12, height: 28 },
            statusBadge: { top: y + 6, left: 296, width: 16, height: 16 },
          },
        });
        document.body.appendChild(parts.row);
        return parts;
      });

      const { rowMasks } = host.collectSidebarAccentHighlights();
      const fades = host.collectSidebarRowFades();

      for (const parts of built) {
        expect(rowMasks.filter((el) => el === parts.overlayEl)).toHaveLength(1);
        expect(rowMasks).not.toContain(parts.row);
        expect(rowMasks).not.toContain(parts.icon);
        expect(rowMasks).not.toContain(parts.fileNameEl);
        expect(rowMasks).not.toContain(parts.relPathEl);
        expect(rowMasks).not.toContain(parts.trailingActionsEl);
        expect(rowMasks).not.toContain(parts.statusBadgeEl);
        expect(fadesForRow(fades, parts.row)).toEqual([]);
      }
      expect(fades).toHaveLength(0);
    });

    it('treats overlays containing only hidden, display:none, or data-apogee-owned buttons (and buttons outside overlay) as empty', () => {
      const hiddenOnly = buildReviewFileRow({
        fileName: 'hidden.ts',
        buttons: [{ hidden: true, rect: { top: 4, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 4, left: 28, width: 220, height: 20 },
          relPath: { top: 4, left: 252, width: 40, height: 20 },
        },
      });

      const displayNoneOnly = buildReviewFileRow({
        fileName: 'display-none.ts',
        buttons: [{ displayNone: true, rect: { top: 36, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 28, width: 220, height: 20 },
          relPath: { top: 36, left: 252, width: 40, height: 20 },
        },
      });

      const ownedOnly = buildReviewFileRow({
        fileName: 'owned-btn.ts',
        buttons: [
          { owned: true, rect: { top: 68, left: 220, width: 20, height: 20 } },
          { wrappedOwned: true, rect: { top: 68, left: 244, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 68, left: 28, width: 220, height: 20 },
          relPath: { top: 68, left: 252, width: 40, height: 20 },
        },
      });

      const mixedInert = buildReviewFileRow({
        fileName: 'mixed-inert.ts',
        buttons: [
          { hidden: true, rect: { top: 100, left: 200, width: 20, height: 20 } },
          { displayNone: true, rect: { top: 100, left: 222, width: 20, height: 20 } },
          { owned: true, rect: { top: 100, left: 244, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 100, left: 28, width: 220, height: 20 },
          relPath: { top: 100, left: 252, width: 40, height: 20 },
        },
      });

      // Empty overlay with an unrelated button sitting outside the overlay inside the row
      const outsideBtnRow = buildReviewFileRow({
        fileName: 'outside-btn.ts',
        buttons: [],
        rects: {
          fileName: { top: 132, left: 28, width: 220, height: 20 },
          relPath: { top: 132, left: 252, width: 40, height: 20 },
        },
      });
      const strayButton = document.createElement('button');
      strayButton.setAttribute('data-testid', 'vcs-file-action');
      strayButton.textContent = 'Stray';
      mockRect(strayButton, { top: 132, left: 200, width: 20, height: 20 });
      outsideBtnRow.statusBadgeEl.appendChild(strayButton);

      // Empty overlay with non-button decorative child <span> / <div> inside overlay -> still empty!
      const nonButtonChildRow = buildReviewFileRow({
        fileName: 'non-button-child.ts',
        buttons: [],
        rects: {
          fileName: { top: 164, left: 28, width: 220, height: 20 },
          relPath: { top: 164, left: 252, width: 40, height: 20 },
        },
      });
      const decorativeChild = document.createElement('span');
      decorativeChild.className = 'w-2';
      nonButtonChildRow.overlayEl!.appendChild(decorativeChild);

      document.body.append(
        hiddenOnly.row,
        displayNoneOnly.row,
        ownedOnly.row,
        mixedInert.row,
        outsideBtnRow.row,
        nonButtonChildRow.row
      );

      const { rowMasks } = host.collectSidebarAccentHighlights();
      const fades = host.collectSidebarRowFades();

      for (const p of [
        hiddenOnly,
        displayNoneOnly,
        ownedOnly,
        mixedInert,
        outsideBtnRow,
        nonButtonChildRow,
      ]) {
        expect(rowMasks).toContain(p.overlayEl);
        for (const btn of p.buttons) {
          expect(rowMasks).not.toContain(btn);
        }
        expect(fadesForRow(fades, p.row)).toEqual([]);
      }
      expect(fades).toHaveLength(0);
    });

    it('treats overlays whose buttons live inside hidden or display:none ancestor containers as empty (no bogus 24px fallback)', () => {
      const hiddenWrapperRow = buildReviewFileRow({
        fileName: 'hidden-wrapper-btn.ts',
        buttons: [],
        rects: {
          fileName: { top: 4, left: 28, width: 220, height: 20 },
          relPath: { top: 4, left: 252, width: 40, height: 20 },
        },
      });
      const hiddenAncestor = document.createElement('div');
      hiddenAncestor.hidden = true;
      const btnInHiddenAncestor = document.createElement('button');
      btnInHiddenAncestor.setAttribute('data-testid', 'vcs-file-action');
      hiddenAncestor.appendChild(btnInHiddenAncestor);

      const displayNoneAncestor = document.createElement('div');
      displayNoneAncestor.style.display = 'none';
      const btnInDisplayNoneAncestor = document.createElement('button');
      btnInDisplayNoneAncestor.setAttribute('data-testid', 'vcs-file-action');
      displayNoneAncestor.appendChild(btnInDisplayNoneAncestor);

      hiddenWrapperRow.overlayEl!.append(hiddenAncestor, displayNoneAncestor);
      document.body.appendChild(hiddenWrapperRow.row);

      expect(host.collectSidebarAccentHighlights().rowMasks).toContain(hiddenWrapperRow.overlayEl);
      expect(fadesForRow(host.collectSidebarRowFades(), hiddenWrapperRow.row)).toEqual([]);
    });
  });

  describe('2. Populated hover overlay (workingDirectory / staged) math, ordering & edge cases', () => {
    it('includes ONLY overlay in rowMasks (never buttons/icon/text/status) and computes exact overlap math even when overlay has visibility:hidden at rest', () => {
      const parts = buildReviewFileRow({
        fileName: 'theme.css',
        relPath: 'packages/plugins/theme-optics/src',
        includeBadge: true,
        includeDiffStats: true,
        overlayVisibilityHidden: true,
        buttons: [
          { label: 'Revert', rect: { top: 4, left: 229.8, width: 20, height: 20 } },
          { label: 'Stage', rect: { top: 4, left: 252, width: 20, height: 20 } },
        ],
        rects: {
          row: { top: 0, left: 0, width: 320, height: 28 },
          // Adversarially wide leading icon overlapping leftmostButtonLeft: MUST stay excluded (before file-title-name)
          icon: { top: 6, left: 8, width: 260, height: 16 },
          // Filename right = 108 <= 229.8 -> NO fade
          fileName: { top: 4, left: 28, width: 80, height: 20 },
          // relPath right = 250.2 > 229.8 -> diff = 20.4 -> ceil(20.4) + 2 = 23
          relPath: { top: 4, left: 114, width: 136.2, height: 20 },
          // badge right = 260.0 > 229.8 -> diff = 30.2 -> ceil(30.2) + 2 = 33
          badge: { top: 4, left: 240, width: 20, height: 20 },
          // diffStats right = 290.0 > 229.8 -> diff = 60.2 -> ceil(60.2) + 2 = 63
          diffStats: { top: 4, left: 262, width: 28, height: 20 },
          // Trailing actions container & status badge sit right of buttons -> MUST stay excluded!
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
          overlay: { top: 0, left: 218, width: 78, height: 28 },
          statusBadge: { top: 6, left: 296, width: 16, height: 16 },
        },
      });
      document.body.appendChild(parts.row);

      const { rowMasks } = host.collectSidebarAccentHighlights();
      expect(rowMasks).toEqual([parts.overlayEl]);
      for (const excluded of [
        parts.row,
        parts.icon,
        parts.fileNameEl,
        parts.relPathEl,
        parts.badgeEl,
        parts.diffStatsEl,
        parts.trailingActionsEl,
        parts.statusBadgeEl,
        ...parts.buttons,
      ]) {
        expect(rowMasks).not.toContain(excluded);
      }

      const fades = fadesForRow(host.collectSidebarRowFades(), parts.row);
      expect(fades).toHaveLength(3);
      expect(fades).toEqual([
        {
          row: parts.row,
          titleEl: parts.relPathEl,
          hoverFadeEndPx: 23,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: parts.row,
          titleEl: parts.badgeEl,
          hoverFadeEndPx: 33,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: parts.row,
          titleEl: parts.diffStatsEl,
          hoverFadeEndPx: 63,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
      // Leading icon, non-overlapping filename, trailingActions, overlay, statusBadge MUST NOT appear
      const fadedEls = fades.map((f) => f.titleEl);
      expect(fadedEls).not.toContain(parts.icon);
      expect(fadedEls).not.toContain(parts.fileNameEl);
      expect(fadedEls).not.toContain(parts.trailingActionsEl);
      expect(fadedEls).not.toContain(parts.overlayEl);
      expect(fadedEls).not.toContain(parts.statusBadgeEl);
    });

    it('multi-button ordering attack: picks minimum rect.left across reversed DOM buttons and ignores hidden/display:none/owned/0x0 buttons', () => {
      const parts = buildReviewFileRow({
        fileName: 'reversed.ts',
        buttons: [
          // First in DOM is rightmost (left = 264)
          { label: 'Stage', rect: { top: 4, left: 264, width: 20, height: 20 } },
          // Second in DOM is visually leftmost (left = 212) -> MUST be selected!
          { label: 'Open', rect: { top: 4, left: 212, width: 20, height: 20 } },
          // Third in DOM is middle (left = 238)
          { label: 'Discard', rect: { top: 4, left: 238, width: 20, height: 20 } },
          // Adversarial decoys further left that MUST be ignored:
          { label: 'Hidden', hidden: true, rect: { top: 4, left: 90, width: 20, height: 20 } },
          { label: 'None', displayNone: true, rect: { top: 4, left: 70, width: 20, height: 20 } },
          { label: 'Owned', owned: true, rect: { top: 4, left: 50, width: 20, height: 20 } },
          // Visible button with 0x0 unmeasured rect (left = 0) MUST NOT pull min left to 0!
          { label: 'ZeroRect', rect: { top: 0, left: 0, width: 0, height: 0 } },
        ],
        rects: {
          // Filename right = 100 <= 212 -> untouched
          fileName: { top: 4, left: 28, width: 72, height: 20 },
          // relPath right = 260 > 212 -> ceil(260 - 212) + 2 = 50
          relPath: { top: 4, left: 106, width: 154, height: 20 },
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
        },
      });
      document.body.appendChild(parts.row);

      const fades = fadesForRow(host.collectSidebarRowFades(), parts.row);
      expect(fades).toEqual([
        {
          row: parts.row,
          titleEl: parts.relPathEl,
          hoverFadeEndPx: 50,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('non-overlapping filename attack (including exact equality targetRight === leftmostButtonLeft): leaves filename untouched and fades only overlapping path', () => {
      // Exact touch: filename right = 220.0 === leftmostButtonLeft = 220.0
      const touchingRow = buildReviewFileRow({
        fileName: 'exact-touch.ts',
        buttons: [{ rect: { top: 4, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 4, left: 28, width: 192, height: 20 }, // right = 220 (exact boundary)
          relPath: { top: 4, left: 220, width: 65, height: 20 }, // right = 285 -> 65 + 2 = 67
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
        },
      });

      // Tiny subpixel overlap on filename: right = 220.01 > 220 -> ceil(0.01) + 2 = 3
      const subpixelRow = buildReviewFileRow({
        fileName: 'subpixel-overlap.ts',
        buttons: [{ rect: { top: 36, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 28, width: 192.01, height: 20 }, // right = 220.01 -> 3
          relPath: { top: 36, left: 224, width: 50, height: 20 }, // right = 274 -> 56
          trailingActions: { top: 36, left: 296, width: 16, height: 20 },
        },
      });

      document.body.append(touchingRow.row, subpixelRow.row);

      const fades = host.collectSidebarRowFades();

      expect(fadesForRow(fades, touchingRow.row)).toEqual([
        {
          row: touchingRow.row,
          titleEl: touchingRow.relPathEl,
          hoverFadeEndPx: 67,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      expect(fadesForRow(fades, subpixelRow.row)).toEqual([
        {
          row: subpixelRow.row,
          titleEl: subpixelRow.fileNameEl,
          hoverFadeEndPx: 3,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: subpixelRow.row,
          titleEl: subpixelRow.relPathEl,
          hoverFadeEndPx: 56,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('narrow panel multi-overlap: emits distinct exact descriptors for filename, flex-1 path, badge, and diffStats all overlapping buttons', () => {
      const parts = buildReviewFileRow({
        fileName: 'very-long-component-filename.tsx',
        relPath: 'packages/plugins/theme-optics/src/components',
        includeBadge: true,
        includeDiffStats: true,
        buttons: [
          { label: 'Open', rect: { top: 4, left: 160, width: 18, height: 18 } },
          { label: 'Stage', rect: { top: 4, left: 180, width: 18, height: 18 } },
        ],
        rects: {
          row: { top: 0, left: 0, width: 220, height: 28 },
          fileName: { top: 4, left: 24, width: 152, height: 20 }, // right = 176 -> 16 + 2 = 18
          relPath: { top: 4, left: 178, width: 18, height: 20 }, // right = 196 -> 36 + 2 = 38
          badge: { top: 4, left: 182, width: 20, height: 20 }, // right = 202 -> 42 + 2 = 44
          diffStats: { top: 4, left: 188, width: 26, height: 20 }, // right = 214 -> 54 + 2 = 56
          trailingActions: { top: 4, left: 200, width: 16, height: 20 },
        },
      });
      document.body.appendChild(parts.row);

      const fades = fadesForRow(host.collectSidebarRowFades(), parts.row);
      expect(fades).toEqual([
        {
          row: parts.row,
          titleEl: parts.fileNameEl,
          hoverFadeEndPx: 18,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: parts.row,
          titleEl: parts.relPathEl,
          hoverFadeEndPx: 38,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: parts.row,
          titleEl: parts.badgeEl,
          hoverFadeEndPx: 44,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: parts.row,
          titleEl: parts.diffStatsEl,
          hoverFadeEndPx: 56,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('root-level file edge case: collapsed 0x0 flex-1 path (or absent path) still computes exact fade on overlapping long filename', () => {
      // Case A: flex-1 path exists in DOM but collapsed to 0x0 (root-level file has empty relative dir)
      const collapsedPathRow = buildReviewFileRow({
        fileName: 'super-long-root-level-configuration-file.config.ts',
        relPath: '',
        buttons: [{ rect: { top: 4, left: 210, width: 22, height: 22 } }],
        rects: {
          fileName: { top: 4, left: 28, width: 230, height: 20 }, // right = 258 -> 48 + 2 = 50
          relPath: { top: 4, left: 258, width: 0, height: 0 }, // 0x0 -> safeRect null
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
        },
      });

      // Case B: flex-1 path completely omitted from DOM
      const absentPathRow = buildReviewFileRow({
        fileName: 'README.zh-CN.md',
        relPath: null,
        buttons: [{ rect: { top: 36, left: 190, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 28, width: 180, height: 20 }, // right = 208 -> 18 + 2 = 20
          trailingActions: { top: 36, left: 296, width: 16, height: 20 },
        },
      });

      document.body.append(collapsedPathRow.row, absentPathRow.row);

      const fades = host.collectSidebarRowFades();

      expect(fadesForRow(fades, collapsedPathRow.row)).toEqual([
        {
          row: collapsedPathRow.row,
          titleEl: collapsedPathRow.fileNameEl,
          hoverFadeEndPx: 50,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
      expect(fadesForRow(fades, absentPathRow.row)).toEqual([
        {
          row: absentPathRow.row,
          titleEl: absentPathRow.fileNameEl,
          hoverFadeEndPx: 20,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('zero-overlap row: keeps overlay in rowMasks and emits ZERO fade descriptors (no bogus 24px fallback)', () => {
      const zeroOverlapRow = buildReviewFileRow({
        fileName: 'a.ts',
        relPath: 'src',
        includeBadge: true,
        includeDiffStats: true,
        buttons: [
          { rect: { top: 4, left: 250, width: 20, height: 20 } },
          { rect: { top: 4, left: 272, width: 20, height: 20 } },
        ],
        rects: {
          fileName: { top: 4, left: 28, width: 32, height: 20 }, // right = 60 <= 250
          relPath: { top: 4, left: 66, width: 40, height: 20 }, // right = 106 <= 250
          badge: { top: 4, left: 112, width: 44, height: 20 }, // right = 156 <= 250
          diffStats: { top: 4, left: 162, width: 48, height: 20 }, // right = 210 <= 250
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
        },
      });

      // Root-level file with 0x0 relPath and short non-overlapping filename -> also zero overlap
      const zeroOverlapRootRow = buildReviewFileRow({
        fileName: 'a.ts',
        relPath: '',
        buttons: [{ rect: { top: 36, left: 250, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 28, width: 32, height: 20 }, // right = 60 <= 250
          relPath: { top: 36, left: 60, width: 0, height: 0 },
          trailingActions: { top: 36, left: 296, width: 16, height: 20 },
        },
      });

      document.body.append(zeroOverlapRow.row, zeroOverlapRootRow.row);

      const { rowMasks } = host.collectSidebarAccentHighlights();
      expect(rowMasks).toContain(zeroOverlapRow.overlayEl);
      expect(rowMasks).toContain(zeroOverlapRootRow.overlayEl);

      const fades = host.collectSidebarRowFades();
      expect(fadesForRow(fades, zeroOverlapRow.row)).toEqual([]);
      expect(fadesForRow(fades, zeroOverlapRootRow.row)).toEqual([]);
    });

    it('layoutless fallback (0x0 rects): emits hoverFadeEndPx === 24 with fadeOnFocusWithin: true on flex-1 path, or last text target when no flex-1 exists', () => {
      // Case A: standard row with flex-1 path, no mocked rects anywhere
      const withFlex1 = buildReviewFileRow({
        fileName: 'index.ts',
        relPath: 'packages/kernel/src',
        includeDiffStats: true,
        buttons: [{ label: 'Stage' }],
      });

      // Case B: no flex-1 path, only filename -> fallback targets filename
      const filenameOnly = buildReviewFileRow({
        fileName: 'Cargo.toml',
        relPath: null,
        buttons: [{ label: 'Stage' }],
      });

      // Case C: no flex-1 path, filename + badge + diffStats -> fallback targets last text target (diffStats)
      const multiNoFlex1 = buildReviewFileRow({
        fileName: 'Cargo.lock',
        relPath: null,
        includeBadge: true,
        includeDiffStats: true,
        buttons: [{ label: 'Stage' }],
      });

      // Case D: buttons unmeasured (0x0) even though text targets have rects -> layoutless fallback engages on flex-1
      const unmeasuredBtns = buildReviewFileRow({
        fileName: 'unmeasured-btns.ts',
        relPath: 'src/utils',
        buttons: [{ label: 'Stage' }], // 0x0
        rects: {
          fileName: { top: 100, left: 28, width: 120, height: 20 },
          relPath: { top: 100, left: 154, width: 100, height: 20 },
        },
      });

      document.body.append(withFlex1.row, filenameOnly.row, multiNoFlex1.row, unmeasuredBtns.row);

      const fades = host.collectSidebarRowFades();

      expect(fadesForRow(fades, withFlex1.row)).toEqual([
        {
          row: withFlex1.row,
          titleEl: withFlex1.relPathEl,
          hoverFadeEndPx: 24,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      expect(fadesForRow(fades, filenameOnly.row)).toEqual([
        {
          row: filenameOnly.row,
          titleEl: filenameOnly.fileNameEl,
          hoverFadeEndPx: 24,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      expect(fadesForRow(fades, multiNoFlex1.row)).toEqual([
        {
          row: multiNoFlex1.row,
          titleEl: multiNoFlex1.diffStatsEl,
          hoverFadeEndPx: 24,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      expect(fadesForRow(fades, unmeasuredBtns.row)).toEqual([
        {
          row: unmeasuredBtns.row,
          titleEl: unmeasuredBtns.relPathEl,
          hoverFadeEndPx: 24,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });
  });

  describe('3. Isolation, nesting & security boundaries', () => {
    it('emits zero rowMasks and zero fade descriptors for plain Overview [data-testid="changed-file-row"] without hover overlay', () => {
      const overviewRow = buildReviewFileRow({
        fileName: 'overview-file.ts',
        relPath: 'src/pages',
        overlay: 'none',
        rects: {
          row: { top: 0, left: 0, width: 320, height: 28 },
          fileName: { top: 4, left: 28, width: 120, height: 20 },
          relPath: { top: 4, left: 154, width: 140, height: 20 },
        },
      });

      // Even if a plain row has a non-overlay decorative linear-gradient element or unrelated absolute badge, neither may match
      const decorative = document.createElement('div');
      decorative.className = 'shrink-0';
      decorative.style.background = 'linear-gradient(to right, transparent, var(--background))';
      const unrelatedAbsolute = document.createElement('div');
      unrelatedAbsolute.className = 'absolute top-0 right-0 w-1 h-1';
      overviewRow.row.append(decorative, unrelatedAbsolute);

      document.body.appendChild(overviewRow.row);

      expect(host.collectSidebarAccentHighlights().rowMasks).toEqual([]);
      expect(host.collectSidebarRowFades()).toEqual([]);
    });

    it('skips Apogee-owned siblings after [data-testid="file-title-name"] even when their rects overlap buttons', () => {
      const measured = buildReviewFileRow({
        fileName: 'sibling-filter.ts',
        buttons: [{ rect: { top: 4, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 4, left: 28, width: 80, height: 20 }, // right = 108 <= 200
          relPath: { top: 4, left: 114, width: 120, height: 20 }, // right = 234 -> 36
          trailingActions: { top: 4, left: 296, width: 16, height: 20 },
        },
      });
      const ownedSibling = document.createElement('span');
      ownedSibling.setAttribute('data-apogee-owned', '1');
      ownedSibling.textContent = 'badge';
      mockRect(ownedSibling, { top: 4, left: 180, width: 80, height: 20 });
      measured.row.insertBefore(ownedSibling, measured.trailingActionsEl);
      document.body.appendChild(measured.row);

      expect(fadesForRow(host.collectSidebarRowFades(), measured.row)).toEqual([
        {
          row: measured.row,
          titleEl: measured.relPathEl,
          hoverFadeEndPx: 36,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('skips hidden and display:none trailing siblings in layoutless fallback (no flex-1 path)', () => {
      const layoutless = buildReviewFileRow({
        fileName: 'layoutless-hidden-tail.ts',
        relPath: null,
        buttons: [{ label: 'Stage' }],
      });
      const hiddenTail = document.createElement('span');
      hiddenTail.hidden = true;
      const displayNoneTail = document.createElement('span');
      displayNoneTail.style.display = 'none';
      layoutless.row.insertBefore(hiddenTail, layoutless.trailingActionsEl);
      layoutless.row.insertBefore(displayNoneTail, layoutless.trailingActionsEl);
      document.body.appendChild(layoutless.row);

      expect(fadesForRow(host.collectSidebarRowFades(), layoutless.row)).toEqual([
        {
          row: layoutless.row,
          titleEl: layoutless.fileNameEl,
          hoverFadeEndPx: 24,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('strictly excludes [data-apogee-owned="1"] decoy rows (direct, ancestor, and owned overlay) from BOTH rowMasks and collectSidebarRowFades()', () => {
      // 1. Direct data-apogee-owned="1" on changed-file-row
      const directOwned = buildReviewFileRow({
        fileName: 'direct-owned.ts',
        buttons: [{ rect: { top: 4, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 4, left: 28, width: 200, height: 20 },
          relPath: { top: 4, left: 232, width: 50, height: 20 },
        },
      });
      directOwned.row.setAttribute('data-apogee-owned', '1');

      // 2. Ancestor data-apogee-owned="1" wrapping empty + populated rows
      const ownedWrapper = document.createElement('div');
      ownedWrapper.setAttribute('data-apogee-owned', '1');
      const wrappedOwnedEmpty = buildReviewFileRow({
        fileName: 'owned-empty.ts',
        buttons: [],
      });
      const wrappedOwnedPopulated = buildReviewFileRow({
        fileName: 'owned-populated.ts',
        buttons: [{ rect: { top: 36, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 28, width: 200, height: 20 },
          relPath: { top: 36, left: 232, width: 50, height: 20 },
        },
      });
      ownedWrapper.append(wrappedOwnedEmpty.row, wrappedOwnedPopulated.row);

      // 3. Overlay itself stamped data-apogee-owned="1" on an otherwise normal row
      const ownedOverlayRow = buildReviewFileRow({
        fileName: 'owned-overlay.ts',
        buttons: [{ rect: { top: 100, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 100, left: 28, width: 200, height: 20 },
        },
      });
      ownedOverlayRow.overlayEl!.setAttribute('data-apogee-owned', '1');

      // Positive control outside owned boundaries
      const controlRow = buildReviewFileRow({
        fileName: 'control.ts',
        buttons: [{ rect: { top: 140, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 140, left: 28, width: 80, height: 20 },
          relPath: { top: 140, left: 114, width: 150, height: 20 }, // right = 264 -> 46
        },
      });

      document.body.append(directOwned.row, ownedWrapper, ownedOverlayRow.row, controlRow.row);

      const { rowMasks } = host.collectSidebarAccentHighlights();
      const fades = host.collectSidebarRowFades();

      expect(rowMasks).toEqual([controlRow.overlayEl]);
      expect(fades).toEqual([
        {
          row: controlRow.row,
          titleEl: controlRow.relPathEl,
          hoverFadeEndPx: 46,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('strictly excludes active [data-browser-hole="true"] and [data-browser-hole=""] ancestor rows from BOTH rowMasks and collectSidebarRowFades(), while allowing [data-browser-hole="false"] and document.body[data-has-browser-hole="true"]', () => {
      // Window-wide flag set by Antigravity on document.body when embedded browser is open
      document.body.setAttribute('data-has-browser-hole', 'true');

      const holeTrueWrapper = document.createElement('div');
      holeTrueWrapper.setAttribute('data-browser-hole', 'true');
      const holeEmpty = buildReviewFileRow({
        fileName: 'hole-empty.ts',
        buttons: [],
      });
      const holePopulated = buildReviewFileRow({
        fileName: 'hole-populated.ts',
        buttons: [{ rect: { top: 68, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 68, left: 28, width: 200, height: 20 },
          relPath: { top: 68, left: 232, width: 50, height: 20 },
        },
      });
      holeTrueWrapper.append(holeEmpty.row, holePopulated.row);

      // Boolean empty-string data-browser-hole="" is also an active browser hole
      const holeBareWrapper = document.createElement('div');
      holeBareWrapper.setAttribute('data-browser-hole', '');
      const holeBarePopulated = buildReviewFileRow({
        fileName: 'hole-bare.ts',
        buttons: [{ rect: { top: 100, left: 200, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 100, left: 28, width: 200, height: 20 },
        },
      });
      holeBareWrapper.appendChild(holeBarePopulated.row);

      // Inactive data-browser-hole="false" MUST NOT exclude valid Review Changes rows
      const inactiveHoleWrapper = document.createElement('div');
      inactiveHoleWrapper.setAttribute('data-browser-hole', 'false');
      const inactiveHoleRow = buildReviewFileRow({
        fileName: 'inactive-hole.ts',
        buttons: [{ rect: { top: 132, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 132, left: 28, width: 80, height: 20 },
          relPath: { top: 132, left: 114, width: 150, height: 20 }, // right = 264 -> 46
        },
      });
      inactiveHoleWrapper.appendChild(inactiveHoleRow.row);

      // Normal row outside any [data-browser-hole] while body has data-has-browser-hole="true"
      const controlRow = buildReviewFileRow({
        fileName: 'control-hole.ts',
        buttons: [{ rect: { top: 164, left: 220, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 164, left: 28, width: 80, height: 20 },
          relPath: { top: 164, left: 114, width: 140, height: 20 }, // right = 254 -> 36
        },
      });

      document.body.append(holeTrueWrapper, holeBareWrapper, inactiveHoleWrapper, controlRow.row);

      try {
        const { rowMasks } = host.collectSidebarAccentHighlights();
        const fades = host.collectSidebarRowFades();

        expect(rowMasks).toEqual([inactiveHoleRow.overlayEl, controlRow.overlayEl]);
        expect(fades).toEqual([
          {
            row: inactiveHoleRow.row,
            titleEl: inactiveHoleRow.relPathEl,
            hoverFadeEndPx: 46,
            hasShortcut: false,
            shortcutFadeEndPx: 0,
            fadeOnFocusWithin: true,
          },
          {
            row: controlRow.row,
            titleEl: controlRow.relPathEl,
            hoverFadeEndPx: 36,
            hasShortcut: false,
            shortcutFadeEndPx: 0,
            fadeOnFocusWithin: true,
          },
        ]);
      } finally {
        document.body.removeAttribute('data-has-browser-hole');
      }
    });

    it('prevents inner nested [data-testid="changed-file-row"] overlays and buttons from leaking into an outer [data-testid="changed-file-row"]', () => {
      // Scenario A: Outer has NO overlay; inner has populated overlay -> outer MUST NOT inherit inner overlay/buttons
      const outerNoOverlay = buildReviewFileRow({
        fileName: 'outer-plain.ts',
        overlay: 'none',
        rects: {
          fileName: { top: 4, left: 28, width: 240, height: 20 },
          relPath: { top: 4, left: 270, width: 40, height: 20 },
        },
      });
      const innerInPlain = buildReviewFileRow({
        fileName: 'inner-in-plain.ts',
        buttons: [{ rect: { top: 36, left: 160, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 36, left: 40, width: 140, height: 20 }, // right = 180 -> 22
          relPath: { top: 36, left: 184, width: 40, height: 20 }, // right = 224 -> 66
          trailingActions: { top: 36, left: 296, width: 16, height: 20 },
        },
      });
      outerNoOverlay.row.appendChild(innerInPlain.row);

      // Scenario B: Outer has EMPTY overlay; inner has populated overlay -> outer overlay stays empty (0 fades)
      const outerEmptyOverlay = buildReviewFileRow({
        fileName: 'outer-empty.ts',
        buttons: [],
        rects: {
          fileName: { top: 72, left: 28, width: 240, height: 20 },
          relPath: { top: 72, left: 270, width: 40, height: 20 },
          trailingActions: { top: 72, left: 296, width: 16, height: 20 },
        },
      });
      const innerInEmpty = buildReviewFileRow({
        fileName: 'inner-in-empty.ts',
        buttons: [{ rect: { top: 104, left: 150, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 104, left: 40, width: 100, height: 20 }, // right = 140 <= 150
          relPath: { top: 104, left: 144, width: 60, height: 20 }, // right = 204 -> 56
          trailingActions: { top: 104, left: 296, width: 16, height: 20 },
        },
      });
      outerEmptyOverlay.row.appendChild(innerInEmpty.row);

      // Scenario C: Both outer and inner have populated overlays; inner button is FAR left (left = 100) vs outer button (left = 260)
      const outerPopulated = buildReviewFileRow({
        fileName: 'outer-populated.ts',
        buttons: [{ rect: { top: 140, left: 260, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 140, left: 28, width: 100, height: 20 }, // right = 128 <= 260 (would wrongly overlap if inner's 100 leaked!)
          relPath: { top: 140, left: 134, width: 146, height: 20 }, // right = 280 -> ceil(280 - 260) + 2 = 22
          trailingActions: { top: 140, left: 296, width: 16, height: 20 },
        },
      });
      const innerInPopulated = buildReviewFileRow({
        fileName: 'inner-in-populated.ts',
        buttons: [{ rect: { top: 172, left: 100, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 172, left: 40, width: 80, height: 20 }, // right = 120 -> 22
          relPath: { top: 172, left: 124, width: 40, height: 20 }, // right = 164 -> 66
          trailingActions: { top: 172, left: 296, width: 16, height: 20 },
        },
      });
      outerPopulated.row.appendChild(innerInPopulated.row);

      document.body.append(outerNoOverlay.row, outerEmptyOverlay.row, outerPopulated.row);

      const { rowMasks } = host.collectSidebarAccentHighlights();
      expect(rowMasks).toContain(innerInPlain.overlayEl);
      expect(rowMasks).toContain(outerEmptyOverlay.overlayEl);
      expect(rowMasks).toContain(innerInEmpty.overlayEl);
      expect(rowMasks).toContain(outerPopulated.overlayEl);
      expect(rowMasks).toContain(innerInPopulated.overlayEl);

      const fades = host.collectSidebarRowFades();

      // Outer without overlay -> ZERO fades
      expect(fadesForRow(fades, outerNoOverlay.row)).toEqual([]);
      // Inner inside plain -> own exact fades
      expect(fadesForRow(fades, innerInPlain.row)).toEqual([
        {
          row: innerInPlain.row,
          titleEl: innerInPlain.fileNameEl,
          hoverFadeEndPx: 22,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: innerInPlain.row,
          titleEl: innerInPlain.relPathEl,
          hoverFadeEndPx: 66,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      // Outer with empty overlay -> ZERO fades (inner buttons MUST NOT leak!)
      expect(fadesForRow(fades, outerEmptyOverlay.row)).toEqual([]);
      expect(fadesForRow(fades, innerInEmpty.row)).toEqual([
        {
          row: innerInEmpty.row,
          titleEl: innerInEmpty.relPathEl,
          hoverFadeEndPx: 56,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);

      // Outer populated uses its own button (left = 260), NOT inner button (left = 100), and does NOT fade inner targets!
      expect(fadesForRow(fades, outerPopulated.row)).toEqual([
        {
          row: outerPopulated.row,
          titleEl: outerPopulated.relPathEl,
          hoverFadeEndPx: 22,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
      expect(fadesForRow(fades, innerInPopulated.row)).toEqual([
        {
          row: innerInPopulated.row,
          titleEl: innerInPopulated.fileNameEl,
          hoverFadeEndPx: 22,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
        {
          row: innerInPopulated.row,
          titleEl: innerInPopulated.relPathEl,
          hoverFadeEndPx: 66,
          hasShortcut: false,
          shortcutFadeEndPx: 0,
          fadeOnFocusWithin: true,
        },
      ]);
    });

    it('sets fadeOnFocusWithin: true ONLY on Review Changes rows and NEVER on conversation-row-sidebar or conversation-row-history', () => {
      // Sidebar conversation row
      const sidebarRow = document.createElement('div');
      sidebarRow.setAttribute('data-testid', 'conversation-row-sidebar');
      const sidebarTitle = document.createElement('div');
      sidebarTitle.className = 'grow min-w-0';
      sidebarTitle.textContent = 'Active Conversation';
      const sidebarActions = document.createElement('div');
      sidebarActions.className = 'agy-row-actions';
      const archiveBtn = document.createElement('button');
      archiveBtn.textContent = 'Archive';
      sidebarActions.appendChild(archiveBtn);
      const shortcutBadge = document.createElement('div');
      shortcutBadge.className = 'agy-row-shortcut-badge';
      const kbd = document.createElement('kbd');
      kbd.textContent = 'Ctrl+1';
      shortcutBadge.appendChild(kbd);
      sidebarRow.append(sidebarTitle, sidebarActions, shortcutBadge);
      mockRect(sidebarTitle, { top: 10, left: 16, width: 190, height: 20 }); // right = 206
      mockRect(archiveBtn, { top: 10, left: 170, width: 24, height: 20 });
      mockRect(kbd, { top: 10, left: 190, width: 16, height: 20 });

      // History conversation row
      const historyRow = document.createElement('div');
      historyRow.setAttribute('data-testid', 'conversation-row-history');
      const historyTitle = document.createElement('div');
      historyTitle.className = 'truncate';
      historyTitle.textContent = 'Older Conversation';
      const historyActions = document.createElement('div');
      historyActions.className = 'agy-row-actions';
      const deleteBtn = document.createElement('button');
      deleteBtn.textContent = 'Delete';
      historyActions.appendChild(deleteBtn);
      historyRow.append(historyTitle, historyActions);
      mockRect(historyTitle, { top: 44, left: 16, width: 190, height: 20 }); // right = 206
      mockRect(deleteBtn, { top: 44, left: 175, width: 24, height: 20 });

      // Review Changes row
      const reviewRow = buildReviewFileRow({
        fileName: 'host-adapter.ts',
        buttons: [{ rect: { top: 80, left: 210, width: 20, height: 20 } }],
        rects: {
          fileName: { top: 80, left: 28, width: 80, height: 20 },
          relPath: { top: 80, left: 114, width: 136, height: 20 }, // right = 250 -> 42
        },
      });

      document.body.append(sidebarRow, historyRow, reviewRow.row);

      const fades = host.collectSidebarRowFades();

      const sidebarFades = fadesForRow(fades, sidebarRow);
      expect(sidebarFades).toHaveLength(1);
      expect(sidebarFades[0].fadeOnFocusWithin).not.toBe(true);

      const historyFades = fadesForRow(fades, historyRow);
      expect(historyFades).toHaveLength(1);
      expect(historyFades[0].fadeOnFocusWithin).not.toBe(true);

      const reviewFades = fadesForRow(fades, reviewRow.row);
      expect(reviewFades).toHaveLength(1);
      expect(reviewFades[0].fadeOnFocusWithin).toBe(true);
    });

    it('handles malformed changed-file-row missing [data-testid="file-title-name"] without throwing while still collecting overlay mask', () => {
      const malformedRow = document.createElement('div');
      malformedRow.setAttribute('data-testid', 'changed-file-row');
      const trailing = document.createElement('div');
      const rel = document.createElement('div');
      const overlay = document.createElement('div');
      overlay.className = 'absolute top-0 bottom-0 right-full group-hover/file-title:visible';
      overlay.style.background =
        'linear-gradient(to right, transparent 0%, var(--background) 25%)';
      const btn = document.createElement('button');
      btn.setAttribute('data-testid', 'vcs-file-action');
      mockRect(btn, { top: 4, left: 200, width: 20, height: 20 });
      overlay.appendChild(btn);
      rel.appendChild(overlay);
      trailing.appendChild(rel);
      malformedRow.appendChild(trailing);
      document.body.appendChild(malformedRow);

      expect(() => host.collectSidebarAccentHighlights()).not.toThrow();
      expect(() => host.collectSidebarRowFades()).not.toThrow();
      expect(host.collectSidebarAccentHighlights().rowMasks).toContain(overlay);
      expect(fadesForRow(host.collectSidebarRowFades(), malformedRow)).toEqual([]);
    });
  });
});
