import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostAdapter,
  type AuxSplitOverlayDescriptor,
  type SidePanelStickyHeaderTargets,
  type SoftGlassTargetDescriptor,
} from '@apogee/kernel';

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

function makeMutationRecord(init: {
  type: 'childList' | 'attributes';
  target: Node;
  addedNodes?: Node[];
  removedNodes?: Node[];
  attributeName?: string | null;
}): MutationRecord {
  const added = init.addedNodes ?? [];
  const removed = init.removedNodes ?? [];
  return {
    type: init.type,
    target: init.target,
    addedNodes: added as unknown as NodeList,
    removedNodes: removed as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: init.attributeName ?? null,
    attributeNamespace: null,
    oldValue: null,
  };
}

function findGlassTarget(
  targets: readonly SoftGlassTargetDescriptor[],
  el: HTMLElement
): SoftGlassTargetDescriptor | undefined {
  return targets.find((t) => t.element === el);
}

function buildFloatingComposer(options?: {
  mode?: 'collapsed' | 'expanded';
  visible?: 'true' | 'false' | null;
  presenceVisibility?: string;
  presenceOpacity?: string;
  shellRect?: RectLike;
}) {
  const mode = options?.mode ?? 'collapsed';
  const rect =
    options?.shellRect ??
    (mode === 'expanded'
      ? { top: 720, left: 460, width: 568, height: 120 }
      : { top: 820, left: 600, width: 240, height: 44 });

  const presence = document.createElement('div');
  presence.setAttribute('data-testid', 'aux-pane-floating-composer-presence');
  presence.className = 'agy-floating-composer-presence';
  if (options?.visible !== null) {
    presence.setAttribute('data-visible', options?.visible ?? 'true');
  }
  if (options?.presenceVisibility !== undefined) {
    presence.style.visibility = options.presenceVisibility;
  }
  if (options?.presenceOpacity !== undefined) {
    presence.style.opacity = options.presenceOpacity;
  }
  mockRect(presence, rect);

  if (mode === 'collapsed') {
    const shell = document.createElement('div');
    shell.setAttribute('data-testid', 'aux-pane-floating-composer');
    shell.setAttribute('data-mode', 'collapsed');
    shell.setAttribute('data-has-status', 'false');
    shell.className = 'agy-floating-composer-pill surface-composer';
    shell.style.borderRadius = '22px';
    mockRect(shell, rect);

    const shelf = document.createElement('div');
    shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
    shelf.setAttribute('data-open', 'false');
    mockRect(shelf, { top: rect.top, left: rect.left, width: rect.width, height: 24 });

    const card = document.createElement('div');
    card.className = 'surface-composer-card';
    card.style.borderRadius = '22px';
    mockRect(card, rect);

    shell.append(shelf, card);
    presence.appendChild(shell);
    return { presence, wrapper: shell, shell, shelf, card };
  }

  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-testid', 'aux-pane-floating-composer');
  wrapper.setAttribute('data-mode', 'expanded');
  wrapper.setAttribute('data-has-status', 'true');
  wrapper.className = 'agy-floating-composer-expanded';
  mockRect(wrapper, rect);

  const shell = document.createElement('div');
  shell.className = 'surface-composer';
  shell.style.borderRadius = '18px';
  mockRect(shell, rect);

  const shelf = document.createElement('div');
  shelf.setAttribute('data-testid', 'aux-pane-floating-composer-shelf');
  shelf.setAttribute('data-open', 'true');
  mockRect(shelf, { top: rect.top, left: rect.left, width: rect.width, height: 28 });

  const card = document.createElement('div');
  card.className = 'surface-composer-card';
  card.style.borderRadius = '18px';
  mockRect(card, {
    top: rect.top + 28,
    left: rect.left,
    width: rect.width,
    height: rect.height - 28,
  });

  shell.append(shelf, card);
  wrapper.appendChild(shell);
  presence.appendChild(wrapper);
  return { presence, wrapper, shell, shelf, card };
}

function buildThreeLayerAuxSplit(options?: {
  threeLayer?: 'true' | 'false' | '' | null;
  testId?: string;
  fillEdge?: string | null;
  transition?: string | null;
  overlaid?: string | null;
  overlaidPaneHasBrowserHole?: boolean;
  includeSash?: boolean;
  includeSlidingPane?: boolean;
  slidingFirst?: boolean;
}) {
  const splitRoot = document.createElement('div');
  splitRoot.setAttribute('data-testid', options?.testId ?? 'aux-pane-split');
  if (options?.threeLayer !== null) {
    splitRoot.setAttribute('data-split-three-layer-slide', options?.threeLayer ?? 'true');
  }
  if (options?.transition !== undefined && options.transition !== null) {
    splitRoot.setAttribute('data-split-transition', options.transition);
  }

  const overlaidPane = document.createElement('div');
  overlaidPane.className = 'aux-overlaid-pane';
  if (options?.fillEdge !== null) {
    overlaidPane.setAttribute('data-split-fill-edge', options?.fillEdge ?? 'right');
  }
  if (options?.overlaid !== undefined && options.overlaid !== null) {
    overlaidPane.setAttribute('data-split-overlaid', options.overlaid);
  }
  if (options?.overlaidPaneHasBrowserHole) {
    overlaidPane.setAttribute('data-has-browser-hole', 'true');
  }

  const sash =
    options?.includeSash === false
      ? null
      : (() => {
          const s = document.createElement('div');
          s.setAttribute('role', 'separator');
          s.setAttribute('aria-orientation', 'vertical');
          s.setAttribute('data-split-sash', 'true');
          s.className = 'agy-split-sash';
          return s;
        })();

  const slidingPane =
    options?.includeSlidingPane === false
      ? null
      : (() => {
          const p = document.createElement('div');
          p.setAttribute('data-split-sized', 'true');
          p.className = 'aux-sliding-pane';
          return p;
        })();

  if (options?.slidingFirst) {
    if (slidingPane) splitRoot.appendChild(slidingPane);
    if (sash) splitRoot.appendChild(sash);
    splitRoot.appendChild(overlaidPane);
  } else {
    splitRoot.appendChild(overlaidPane);
    if (sash) splitRoot.appendChild(sash);
    if (slidingPane) splitRoot.appendChild(slidingPane);
  }

  return { splitRoot, overlaidPane, sash, slidingPane };
}

describe('HostAdapter: Review Sticky Headers, Maximized Split Backdrop Clearing, Three-Layer Split Overlay & Floating/Overlaid Visibility (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    document.body.removeAttribute('data-has-browser-hole');
    setViewportSize(1440, 900);
    host = new HostAdapter(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.body.removeAttribute('data-has-browser-hole');
  });

  describe('1. Maximized auxiliary side-panel backdrop wrapper clearing ([data-testid="aux-pane-split"] [data-split-sized] > .browser-hole-ancestor)', () => {
    it('collectCanvasBackdropClearTargets("primary") includes both bg-[var(--shell-canvas)] and bare .browser-hole-ancestor wrappers under [data-testid="aux-pane-split"] [data-split-sized] while strictly protecting [data-browser-hole="true"] and [data-apogee-owned="1"]', () => {
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      auxSplit.setAttribute('data-split-three-layer-slide', 'true');

      // Valid target 1: carries Tailwind bg-[var(--shell-canvas)]
      const sizedPaneA = document.createElement('div');
      sizedPaneA.setAttribute('data-split-sized', 'true');
      const validWithShellCanvas = document.createElement('div');
      validWithShellCanvas.className = 'browser-hole-ancestor bg-[var(--shell-canvas)] flex flex-col';
      sizedPaneA.appendChild(validWithShellCanvas);

      // Valid target 2: bare .browser-hole-ancestor inside nested pane wrapper
      const outerWrapper = document.createElement('div');
      const sizedPaneB = document.createElement('div');
      sizedPaneB.setAttribute('data-split-sized', '');
      const validBare = document.createElement('div');
      validBare.className = 'browser-hole-ancestor';
      sizedPaneB.appendChild(validBare);
      outerWrapper.appendChild(sizedPaneB);

      // Trap 1: Active browser-hole ancestor wrapping a [data-split-sized] > .browser-hole-ancestor
      const activeHoleWrap = document.createElement('div');
      activeHoleWrap.setAttribute('data-browser-hole', 'true');
      const holeSized = document.createElement('div');
      holeSized.setAttribute('data-split-sized', 'true');
      const holeDescendant = document.createElement('div');
      holeDescendant.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      holeSized.appendChild(holeDescendant);
      activeHoleWrap.appendChild(holeSized);

      // Trap 2: .browser-hole-ancestor itself carrying data-browser-hole="true"
      const selfHoleSized = document.createElement('div');
      selfHoleSized.setAttribute('data-split-sized', 'true');
      const selfHoleEl = document.createElement('div');
      selfHoleEl.setAttribute('data-browser-hole', 'true');
      selfHoleEl.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      selfHoleSized.appendChild(selfHoleEl);

      // Trap 3: Apogee-owned ancestor and self-owned .browser-hole-ancestor
      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const ownedSized = document.createElement('div');
      ownedSized.setAttribute('data-split-sized', 'true');
      const ownedDescendant = document.createElement('div');
      ownedDescendant.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      ownedSized.appendChild(ownedDescendant);
      ownedWrap.appendChild(ownedSized);

      const selfOwnedSized = document.createElement('div');
      selfOwnedSized.setAttribute('data-split-sized', 'true');
      const selfOwnedEl = document.createElement('div');
      selfOwnedEl.setAttribute('data-apogee-owned', '1');
      selfOwnedEl.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      selfOwnedSized.appendChild(selfOwnedEl);

      auxSplit.append(
        sizedPaneA,
        outerWrapper,
        activeHoleWrap,
        selfHoleSized,
        ownedWrap,
        selfOwnedSized
      );
      document.body.appendChild(auxSplit);

      // Global body[data-has-browser-hole="true"] MUST NOT suppress valid non-hole wrappers!
      document.body.setAttribute('data-has-browser-hole', 'true');

      const targets = host.collectCanvasBackdropClearTargets('primary');

      expect(targets.filter((el) => el === validWithShellCanvas)).toHaveLength(1);
      expect(targets.filter((el) => el === validBare)).toHaveLength(1);

      expect(targets).not.toContain(holeDescendant);
      expect(targets).not.toContain(selfHoleEl);
      expect(targets).not.toContain(ownedDescendant);
      expect(targets).not.toContain(selfOwnedEl);
    });

    it('collectImmediateStageFastTargets() includes [data-testid="aux-pane-split"] [data-split-sized] > .browser-hole-ancestor on both childList mount and attribute mutation with ZERO reflows while protecting browser-hole & owned subtrees', () => {
      const auxSplit = document.createElement('div');
      auxSplit.setAttribute('data-testid', 'aux-pane-split');
      auxSplit.setAttribute('data-split-three-layer-slide', 'true');
      document.body.appendChild(auxSplit);

      // Case A: childList direct mount of .browser-hole-ancestor into existing [data-split-sized]
      const existingSized = document.createElement('div');
      existingSized.setAttribute('data-split-sized', 'true');
      auxSplit.appendChild(existingSized);

      const mountedDirect = document.createElement('div');
      mountedDirect.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      existingSized.appendChild(mountedDirect);

      // Case B: childList subtree mount of [data-split-sized] > .browser-hole-ancestor
      const mountedSubtreeSized = document.createElement('div');
      mountedSubtreeSized.setAttribute('data-split-sized', 'true');
      const mountedSubtreeChild = document.createElement('div');
      mountedSubtreeChild.className = 'browser-hole-ancestor';
      mountedSubtreeSized.appendChild(mountedSubtreeChild);
      auxSplit.appendChild(mountedSubtreeSized);

      // Case C: attribute mutation on .browser-hole-ancestor (class) and on parent [data-split-sized]
      const attrSizedA = document.createElement('div');
      attrSizedA.setAttribute('data-split-sized', 'true');
      const attrClassTarget = document.createElement('div');
      attrClassTarget.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      attrSizedA.appendChild(attrClassTarget);

      const attrSizedB = document.createElement('div');
      attrSizedB.setAttribute('data-split-sized', 'true');
      const attrParentTarget = document.createElement('div');
      attrParentTarget.className = 'browser-hole-ancestor';
      attrSizedB.appendChild(attrParentTarget);

      // Traps: browser-hole and owned in both childList and attribute records
      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holeSized = document.createElement('div');
      holeSized.setAttribute('data-split-sized', 'true');
      const holeTarget = document.createElement('div');
      holeTarget.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      holeSized.appendChild(holeTarget);
      holeWrap.appendChild(holeSized);

      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const ownedSized = document.createElement('div');
      ownedSized.setAttribute('data-split-sized', 'true');
      const ownedTarget = document.createElement('div');
      ownedTarget.className = 'browser-hole-ancestor bg-[var(--shell-canvas)]';
      ownedSized.appendChild(ownedTarget);
      ownedWrap.appendChild(ownedSized);

      auxSplit.append(attrSizedA, attrSizedB, holeWrap, ownedWrap);

      const gcsSpy = vi.spyOn(window, 'getComputedStyle');
      const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      const fastChildList = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: existingSized,
          addedNodes: [mountedDirect],
        }),
        makeMutationRecord({
          type: 'childList',
          target: auxSplit,
          addedNodes: [mountedSubtreeSized, holeWrap, ownedWrap],
        }),
      ]);

      const fastAttrs = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'attributes',
          target: attrClassTarget,
          attributeName: 'class',
        }),
        makeMutationRecord({
          type: 'attributes',
          target: attrSizedB,
          attributeName: 'data-split-sized',
        }),
        makeMutationRecord({
          type: 'attributes',
          target: holeTarget,
          attributeName: 'class',
        }),
        makeMutationRecord({
          type: 'attributes',
          target: ownedTarget,
          attributeName: 'class',
        }),
      ]);

      // Strictly ZERO reflows!
      expect(gcsSpy, '0 getComputedStyle calls in fast path').toHaveBeenCalledTimes(0);
      expect(elGbcrSpy, '0 Element.getBoundingClientRect calls in fast path').toHaveBeenCalledTimes(0);
      expect(htmlGbcrSpy, '0 HTMLElement.getBoundingClientRect calls in fast path').toHaveBeenCalledTimes(0);

      expect(
        fastChildList.stageClear,
        'childList: direct .browser-hole-ancestor mount into [data-split-sized]'
      ).toContain(mountedDirect);
      expect(
        fastChildList.stageClear,
        'childList: subtree [data-split-sized] > .browser-hole-ancestor mount into [data-testid="aux-pane-split"]'
      ).toContain(mountedSubtreeChild);
      expect(
        fastChildList.stageClear,
        'childList: [data-browser-hole="true"] descendant excluded'
      ).not.toContain(holeTarget);
      expect(
        fastChildList.stageClear,
        'childList: [data-apogee-owned="1"] descendant excluded'
      ).not.toContain(ownedTarget);

      expect(
        fastAttrs.stageClear,
        'attributes: class mutation on .browser-hole-ancestor'
      ).toContain(attrClassTarget);
      expect(
        fastAttrs.stageClear,
        'attributes: data-split-sized mutation on parent pane'
      ).toContain(attrParentTarget);
      expect(
        fastAttrs.stageClear,
        'attributes: [data-browser-hole="true"] target excluded'
      ).not.toContain(holeTarget);
      expect(
        fastAttrs.stageClear,
        'attributes: [data-apogee-owned="1"] target excluded'
      ).not.toContain(ownedTarget);
    });
  });

  describe('2. Side-panel sticky file header exclusion & structural classification', () => {
    it('strictly excludes [data-side-panel-body] sticky headers (.bg-background.sticky & [style*="sticky"]) and ALL descendant .bg-background inner rows from backdrop clear & no-bg-transition while STILL clearing non-sticky .bg-background diff rows', () => {
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', '');

      // 1. Two-layer virtualized sticky file header
      const fileItemA = document.createElement('div');
      fileItemA.setAttribute('data-file-uri', 'file:///src/a.ts');
      const outerWrapA = document.createElement('div');
      outerWrapA.setAttribute('style', 'position: sticky; top: 0px;');
      const stickyHeaderA = document.createElement('div');
      stickyHeaderA.className = 'bg-background sticky top-0 transition-colors';
      const innerRowA = document.createElement('div');
      innerRowA.className = 'bg-background transition-colors flex items-center';
      const deepBgBadgeA = document.createElement('span');
      deepBgBadgeA.className = 'bg-background transition-colors';
      innerRowA.appendChild(deepBgBadgeA);
      stickyHeaderA.appendChild(innerRowA);
      outerWrapA.appendChild(stickyHeaderA);

      // Non-sticky diff row sibling inside same [data-file-uri] -> MUST STILL be cleared!
      const nonStickySiblingDiffA = document.createElement('div');
      nonStickySiblingDiffA.className = 'bg-background transition-colors diff-hunk-row';
      nonStickySiblingDiffA.textContent = '+ added line';
      fileItemA.append(outerWrapA, nonStickySiblingDiffA);

      // 2. Inline [style*="sticky"] sticky header WITHOUT .sticky class
      const fileItemB = document.createElement('div');
      fileItemB.setAttribute('data-file-uri', 'file:///src/b.ts');
      const inlineStickyHeaderB = document.createElement('div');
      inlineStickyHeaderB.className = 'bg-background transition-colors';
      inlineStickyHeaderB.setAttribute('style', 'position: sticky; top: 0;');
      const inlineStickyInnerB = document.createElement('div');
      inlineStickyInnerB.className = 'bg-background transition-colors';
      inlineStickyHeaderB.appendChild(inlineStickyInnerB);
      fileItemB.appendChild(inlineStickyHeaderB);

      // 3. Inline [style*="sticky"] wrapper around a plain .bg-background child
      const fileItemC = document.createElement('div');
      fileItemC.setAttribute('data-file-uri', 'file:///src/c.ts');
      const inlineStickyWrapC = document.createElement('div');
      inlineStickyWrapC.setAttribute('style', 'position:sticky;top:0');
      const childUnderInlineStickyC = document.createElement('div');
      childUnderInlineStickyC.className = 'bg-background transition-colors';
      inlineStickyWrapC.appendChild(childUnderInlineStickyC);
      fileItemC.appendChild(inlineStickyWrapC);

      // 4. Direct non-sticky diff row inside [data-side-panel-body] -> MUST STILL be cleared!
      const directNonStickyDiff = document.createElement('div');
      directNonStickyDiff.className = 'bg-background transition-colors diff-row';
      directNonStickyDiff.textContent = '- removed line';

      sidePanelBody.append(fileItemA, fileItemB, fileItemC, directNonStickyDiff);
      document.body.appendChild(sidePanelBody);

      const protectedStickyNodes: Array<[string, HTMLElement]> = [
        ['outerWrapA (style sticky wrap)', outerWrapA],
        ['stickyHeaderA (.bg-background.sticky)', stickyHeaderA],
        ['innerRowA (child .bg-background)', innerRowA],
        ['deepBgBadgeA (grandchild .bg-background)', deepBgBadgeA],
        ['inlineStickyHeaderB (.bg-background[style*="sticky"])', inlineStickyHeaderB],
        ['inlineStickyInnerB (child .bg-background under .bg-background[style*="sticky"])', inlineStickyInnerB],
        ['inlineStickyWrapC ([style*="sticky"] outer wrap)', inlineStickyWrapC],
        ['childUnderInlineStickyC (.bg-background child under [style*="sticky"] wrap)', childUnderInlineStickyC],
      ];

      // Full collectors
      const clearTargets = host.collectCanvasBackdropClearTargets('primary');
      const noBgTargets = host.collectStageNoBgTransitionTargets();

      for (const [desc, node] of protectedStickyNodes) {
        expect(
          clearTargets,
          `${desc}: must NEVER be in collectCanvasBackdropClearTargets('primary')`
        ).not.toContain(node);
        expect(
          noBgTargets,
          `${desc}: must NEVER be in collectStageNoBgTransitionTargets()`
        ).not.toContain(node);
      }

      expect(clearTargets, 'non-sticky sibling diff row must still be cleared').toContain(
        nonStickySiblingDiffA
      );
      expect(clearTargets, 'direct non-sticky diff row must still be cleared').toContain(
        directNonStickyDiff
      );

      // Zero-reflow fast path (both childList mount & class/style attribute mutations)
      const gcsSpy = vi.spyOn(window, 'getComputedStyle');
      const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      const fastChildList = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: sidePanelBody,
          addedNodes: [fileItemA, fileItemB, fileItemC, directNonStickyDiff],
        }),
      ]);

      const fastAttrs = host.collectImmediateStageFastTargets(
        [...protectedStickyNodes.map(([, n]) => n), nonStickySiblingDiffA, directNonStickyDiff].map(
          (node) =>
            makeMutationRecord({
              type: 'attributes',
              target: node,
              attributeName: 'class',
            })
        )
      );

      expect(gcsSpy).toHaveBeenCalledTimes(0);
      expect(elGbcrSpy).toHaveBeenCalledTimes(0);
      expect(htmlGbcrSpy).toHaveBeenCalledTimes(0);

      for (const [desc, node] of protectedStickyNodes) {
        expect(fastChildList.stageClear, `${desc}: fast childList stageClear`).not.toContain(node);
        expect(fastChildList.noBgTransition, `${desc}: fast childList noBgTransition`).not.toContain(
          node
        );
        expect(fastAttrs.stageClear, `${desc}: fast attributes stageClear`).not.toContain(node);
        expect(fastAttrs.noBgTransition, `${desc}: fast attributes noBgTransition`).not.toContain(
          node
        );
      }

      expect(fastChildList.stageClear).toContain(nonStickySiblingDiffA);
      expect(fastChildList.stageClear).toContain(directNonStickyDiff);
      expect(fastAttrs.stageClear).toContain(nonStickySiblingDiffA);
      expect(fastAttrs.stageClear).toContain(directNonStickyDiff);
    });

    it('collectSidePanelStickyHeaders() and zero-reflow collectImmediateStageFastTargets() classify two-layer, single-layer, and leaf sticky headers accurately while excluding outside-side-panel, owned, and browser-hole subtrees', () => {
      const sidePanelBody = document.createElement('div');
      sidePanelBody.setAttribute('data-side-panel-body', '');

      // Topology 1: Two-layer virtualized sticky header
      // <div style="position: sticky; top: 0"><div class="bg-background sticky"><div class="bg-background">
      const twoLayerFile = document.createElement('div');
      twoLayerFile.setAttribute('data-file-uri', 'file:///two-layer.ts');
      const twoLayerWrap = document.createElement('div');
      twoLayerWrap.setAttribute('style', 'position: sticky; top: 0;');
      const twoLayerHeader = document.createElement('div');
      twoLayerHeader.className = 'bg-background sticky top-0';
      const twoLayerInner = document.createElement('div');
      twoLayerInner.className = 'bg-background flex items-center';
      twoLayerInner.textContent = 'two-layer.ts';
      const twoLayerNonBgSibling = document.createElement('span');
      twoLayerNonBgSibling.className = 'text-xs';
      twoLayerHeader.append(twoLayerInner, twoLayerNonBgSibling);
      twoLayerWrap.appendChild(twoLayerHeader);
      twoLayerFile.appendChild(twoLayerWrap);

      // Topology 2: Single-layer sticky header with non-sticky parent
      // <div class="bg-background sticky"><div>row</div></div>
      const singleLayerFile = document.createElement('div');
      singleLayerFile.setAttribute('data-file-uri', 'file:///single-layer.ts');
      const singleLayerWrap = document.createElement('div');
      singleLayerWrap.className = 'bg-background sticky top-0';
      const singleLayerHeader = document.createElement('div');
      singleLayerHeader.textContent = 'row';
      singleLayerWrap.appendChild(singleLayerHeader);
      singleLayerFile.appendChild(singleLayerWrap);

      // Topology 3: Leaf sticky header with NO element child (text node only)
      const leafFile = document.createElement('div');
      leafFile.setAttribute('data-file-uri', 'file:///leaf.ts');
      const leafHeader = document.createElement('div');
      leafHeader.className = 'bg-background sticky top-0';
      leafHeader.appendChild(document.createTextNode('leaf.ts'));
      leafFile.appendChild(leafHeader);

      // Trap A: Owned subtree inside [data-side-panel-body]
      const ownedTrap = document.createElement('div');
      ownedTrap.setAttribute('data-apogee-owned', '1');
      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('style', 'position: sticky; top: 0;');
      const ownedHeader = document.createElement('div');
      ownedHeader.className = 'bg-background sticky';
      const ownedInner = document.createElement('div');
      ownedInner.className = 'bg-background';
      ownedHeader.appendChild(ownedInner);
      ownedWrap.appendChild(ownedHeader);
      ownedTrap.appendChild(ownedWrap);

      // Trap B: Active browser-hole subtree inside [data-side-panel-body]
      const holeTrap = document.createElement('div');
      holeTrap.setAttribute('data-browser-hole', 'true');
      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('style', 'position: sticky; top: 0;');
      const holeHeader = document.createElement('div');
      holeHeader.className = 'bg-background sticky';
      const holeInner = document.createElement('div');
      holeInner.className = 'bg-background';
      holeHeader.appendChild(holeInner);
      holeWrap.appendChild(holeHeader);
      holeTrap.appendChild(holeWrap);

      sidePanelBody.append(twoLayerFile, singleLayerFile, leafFile, ownedTrap, holeTrap);

      // Trap C: Sticky header OUTSIDE [data-side-panel-body]
      const outsideWrap = document.createElement('div');
      outsideWrap.setAttribute('style', 'position: sticky; top: 0;');
      const outsideHeader = document.createElement('div');
      outsideHeader.className = 'bg-background sticky';
      const outsideInner = document.createElement('div');
      outsideInner.className = 'bg-background';
      outsideHeader.appendChild(outsideInner);
      outsideWrap.appendChild(outsideHeader);

      // Trap D: Owned [data-side-panel-body]
      const ownedSidePanel = document.createElement('div');
      ownedSidePanel.setAttribute('data-side-panel-body', '');
      ownedSidePanel.setAttribute('data-apogee-owned', '1');
      const ownedSideSticky = document.createElement('div');
      ownedSideSticky.className = 'bg-background sticky';
      ownedSidePanel.appendChild(ownedSideSticky);

      document.body.append(sidePanelBody, outsideWrap, ownedSidePanel);

      const assertClassification = (res: SidePanelStickyHeaderTargets, label: string) => {
        // Two-layer: wraps = outer sticky wrapper, headers = .bg-background.sticky, inners = direct .bg-background child
        expect(res.wraps, `${label}: two-layer wrap`).toContain(twoLayerWrap);
        expect(res.wraps, `${label}: two-layer header is not wrap`).not.toContain(twoLayerHeader);
        expect(res.headers, `${label}: two-layer header`).toContain(twoLayerHeader);
        expect(res.headers, `${label}: two-layer inner is not header`).not.toContain(twoLayerInner);
        expect(res.inners, `${label}: two-layer inner`).toContain(twoLayerInner);
        expect(res.inners, `${label}: non-bg sibling is not inner`).not.toContain(
          twoLayerNonBgSibling
        );

        // Single-layer: wraps = sticky element, headers = first child element
        expect(res.wraps, `${label}: single-layer wrap`).toContain(singleLayerWrap);
        expect(res.headers, `${label}: single-layer header`).toContain(singleLayerHeader);
        expect(res.headers, `${label}: single-layer wrap is not header`).not.toContain(
          singleLayerWrap
        );

        // Leaf: headers = self, NO self-wrapping in wraps!
        expect(res.headers, `${label}: leaf header = self`).toContain(leafHeader);
        expect(res.wraps, `${label}: leaf header MUST NOT self-wrap`).not.toContain(leafHeader);

        // Exact counts & deduplication (no traps leaked!)
        expect(new Set(res.wraps)).toEqual(new Set([twoLayerWrap, singleLayerWrap]));
        expect(res.wraps).toHaveLength(2);
        expect(new Set(res.headers)).toEqual(
          new Set([twoLayerHeader, singleLayerHeader, leafHeader])
        );
        expect(res.headers).toHaveLength(3);
        expect(res.inners).toContain(twoLayerInner);

        for (const forbidden of [
          ownedWrap,
          ownedHeader,
          ownedInner,
          holeWrap,
          holeHeader,
          holeInner,
          outsideWrap,
          outsideHeader,
          outsideInner,
          ownedSideSticky,
        ]) {
          expect(res.wraps, `${label}: excluded from wraps`).not.toContain(forbidden);
          expect(res.headers, `${label}: excluded from headers`).not.toContain(forbidden);
          expect(res.inners, `${label}: excluded from inners`).not.toContain(forbidden);
        }
      };

      // 1. Full DOM collector
      assertClassification(host.collectSidePanelStickyHeaders(), 'collectSidePanelStickyHeaders');

      // 2. Zero-reflow collectImmediateStageFastTargets() (including duplicate records for dedup check)
      const gcsSpy = vi.spyOn(window, 'getComputedStyle');
      const elGbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const htmlGbcrSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: sidePanelBody,
          addedNodes: [twoLayerFile, singleLayerFile, leafFile, ownedTrap, holeTrap],
        }),
        // Duplicate nested notification to verify deduplication
        makeMutationRecord({
          type: 'childList',
          target: twoLayerWrap,
          addedNodes: [twoLayerHeader],
        }),
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [outsideWrap, ownedSidePanel],
        }),
      ]);

      expect(gcsSpy).toHaveBeenCalledTimes(0);
      expect(elGbcrSpy).toHaveBeenCalledTimes(0);
      expect(htmlGbcrSpy).toHaveBeenCalledTimes(0);

      assertClassification(
        {
          wraps: fast.reviewStickyWraps ?? [],
          headers: fast.reviewStickyHeaders ?? [],
          inners: fast.reviewStickyInners ?? [],
        },
        'collectImmediateStageFastTargets(childList)'
      );
    });
  });

  describe('3. Three-layer auxiliary split overlay pane collection (collectAuxSplitOverlayPanes)', () => {
    it('matches ONLY [data-testid="aux-pane-split"][data-split-three-layer-slide="true"], excludes regular splits, owned nodes, missing fill-edge panes, and overlaidPane[data-has-browser-hole="true"]', () => {
      const valid = buildThreeLayerAuxSplit({
        threeLayer: 'true',
        fillEdge: 'right',
        transition: 'maximizing',
        overlaid: 'false',
      });

      // Ignored: regular non-three-layer aux split (no attribute)
      const regularSplit = buildThreeLayerAuxSplit({
        threeLayer: null,
        fillEdge: 'right',
        transition: 'maximizing',
      });

      // Ignored: data-split-three-layer-slide="false"
      const falseThreeLayer = buildThreeLayerAuxSplit({
        threeLayer: 'false',
        fillEdge: 'right',
        transition: 'maximizing',
      });

      // Ignored: sidebar-split with three-layer attribute
      const sidebarSplit = buildThreeLayerAuxSplit({
        testId: 'sidebar-split',
        threeLayer: 'true',
        fillEdge: 'right',
        transition: 'maximizing',
      });

      // Ignored: owned split root
      const ownedSplit = buildThreeLayerAuxSplit({
        threeLayer: 'true',
        fillEdge: 'right',
        transition: 'maximizing',
      });
      ownedSplit.splitRoot.setAttribute('data-apogee-owned', '1');

      // Ignored: ancestor-owned split root
      const ownedAncestor = document.createElement('div');
      ownedAncestor.setAttribute('data-apogee-owned', '1');
      const ancestorOwnedSplit = buildThreeLayerAuxSplit({
        threeLayer: 'true',
        fillEdge: 'right',
        transition: 'maximizing',
      });
      ownedAncestor.appendChild(ancestorOwnedSplit.splitRoot);

      // Ignored: overlaidPane carrying data-has-browser-hole="true"
      const browserHoleOverlaid = buildThreeLayerAuxSplit({
        threeLayer: 'true',
        fillEdge: 'right',
        transition: 'maximizing',
        overlaidPaneHasBrowserHole: true,
      });

      // Ignored: split without any [data-split-fill-edge] pane
      const noFillEdge = buildThreeLayerAuxSplit({
        threeLayer: 'true',
        fillEdge: null,
        transition: 'maximizing',
      });

      document.body.append(
        valid.splitRoot,
        regularSplit.splitRoot,
        falseThreeLayer.splitRoot,
        sidebarSplit.splitRoot,
        ownedSplit.splitRoot,
        ownedAncestor,
        browserHoleOverlaid.splitRoot,
        noFillEdge.splitRoot
      );

      // Global body[data-has-browser-hole="true"] MUST NOT falsely exclude a valid overlaidPane!
      document.body.setAttribute('data-has-browser-hole', 'true');

      const panes = host.collectAuxSplitOverlayPanes();
      expect(panes).toHaveLength(1);
      expect(panes[0]).toEqual<AuxSplitOverlayDescriptor>({
        splitRoot: valid.splitRoot,
        overlaidPane: valid.overlaidPane,
        slidingPane: valid.slidingPane,
        fillEdge: 'right',
        transition: 'maximizing',
        overlaid: false,
      });
    });

    it('resolves all 4 fillEdge directions + malformed fallback to "right", strict transition mapping (maximizing/restoring vs opening/closing/false/unknown -> null), non-sash slidingPane sibling (both orders & absent), and overlaid boolean', () => {
      // 1. All 4 valid fillEdge directions + malformed/empty fallback -> 'right'
      const edgeCases: Array<{ attr: string; expected: 'right' | 'left' | 'top' | 'bottom' }> = [
        { attr: 'right', expected: 'right' },
        { attr: 'left', expected: 'left' },
        { attr: 'top', expected: 'top' },
        { attr: 'bottom', expected: 'bottom' },
        { attr: 'diagonal', expected: 'right' },
        { attr: '', expected: 'right' },
        { attr: 'center', expected: 'right' },
      ];

      for (const tc of edgeCases) {
        document.body.replaceChildren();
        const built = buildThreeLayerAuxSplit({
          fillEdge: tc.attr,
          transition: 'maximizing',
          overlaid: 'true',
          includeSash: true,
          slidingFirst: tc.attr === 'left' || tc.attr === 'top',
        });
        // Plant an owned decoy sibling before the real sliding pane to confirm it's skipped
        const ownedDecoy = document.createElement('div');
        ownedDecoy.setAttribute('data-apogee-owned', '1');
        built.splitRoot.insertBefore(ownedDecoy, built.splitRoot.firstChild);

        document.body.appendChild(built.splitRoot);
        host.invalidateCache();

        const panes = host.collectAuxSplitOverlayPanes();
        expect(panes, `fillEdge="${tc.attr}"`).toHaveLength(1);
        expect(panes[0]).toEqual<AuxSplitOverlayDescriptor>({
          splitRoot: built.splitRoot,
          overlaidPane: built.overlaidPane,
          slidingPane: built.slidingPane,
          fillEdge: tc.expected,
          transition: 'maximizing',
          overlaid: true,
        });
        expect(panes[0].slidingPane).not.toBe(built.sash);
        expect(panes[0].slidingPane).not.toBe(ownedDecoy);
      }

      // 2. Strict transition mapping
      const transitionCases: Array<{
        attr: string | null;
        expected: 'maximizing' | 'restoring' | null;
      }> = [
        { attr: 'maximizing', expected: 'maximizing' },
        { attr: 'restoring', expected: 'restoring' },
        { attr: 'opening', expected: null },
        { attr: 'closing', expected: null },
        { attr: 'false', expected: null },
        { attr: '', expected: null },
        { attr: 'sliding-unknown', expected: null },
        { attr: null, expected: null },
      ];

      for (const tc of transitionCases) {
        document.body.replaceChildren();
        const built = buildThreeLayerAuxSplit({
          fillEdge: 'right',
          transition: tc.attr,
          overlaid: null,
        });
        document.body.appendChild(built.splitRoot);
        host.invalidateCache();

        const panes = host.collectAuxSplitOverlayPanes();
        expect(panes, `transition=${String(tc.attr)}`).toHaveLength(1);
        expect(panes[0].transition, `transition=${String(tc.attr)}`).toBe(tc.expected);
        expect(panes[0].overlaid).toBe(false);
      }

      // 3. No sliding sibling (only overlaidPane + sash) -> slidingPane: null
      document.body.replaceChildren();
      const solo = buildThreeLayerAuxSplit({
        fillEdge: 'right',
        includeSash: true,
        includeSlidingPane: false,
        overlaid: 'true',
      });
      document.body.appendChild(solo.splitRoot);
      host.invalidateCache();

      const soloPanes = host.collectAuxSplitOverlayPanes();
      expect(soloPanes).toHaveLength(1);
      expect(soloPanes[0].slidingPane).toBeNull();
      expect(soloPanes[0].overlaid).toBe(true);
    });
  });

  describe('4. Floating composer Frame-0 visibility reveal & split-overlaid Soft Glass preservation (collectSoftGlassTargets)', () => {
    it('accepts [data-testid="aux-pane-floating-composer"] (collapsed & expanded) inside .agy-floating-composer-presence[data-visible="true"] even when presence transiently computes visibility: hidden AND/OR opacity: 0, while rejecting data-visible="false" + visibility: hidden', () => {
      // Case A: data-visible="true" + visibility: hidden
      const visibleHiddenVis = buildFloatingComposer({
        mode: 'collapsed',
        visible: 'true',
        presenceVisibility: 'hidden',
        shellRect: { top: 820, left: 40, width: 240, height: 44 },
      });

      // Case B: data-visible="true" + opacity: 0
      const visibleZeroOpacity = buildFloatingComposer({
        mode: 'collapsed',
        visible: 'true',
        presenceOpacity: '0',
        shellRect: { top: 820, left: 320, width: 240, height: 44 },
      });

      // Case C: data-visible="true" + BOTH visibility: hidden AND opacity: 0 (expanded shell)
      const visibleBothHidden = buildFloatingComposer({
        mode: 'expanded',
        visible: 'true',
        presenceVisibility: 'hidden',
        presenceOpacity: '0',
        shellRect: { top: 720, left: 600, width: 560, height: 112 },
      });

      // Case D (REJECT): data-visible="false" + visibility: hidden
      const hiddenFalse = buildFloatingComposer({
        mode: 'collapsed',
        visible: 'false',
        presenceVisibility: 'hidden',
        shellRect: { top: 640, left: 40, width: 240, height: 44 },
      });

      // Case E (REJECT): data-visible="false" + visibility: hidden + opacity: 0 (expanded)
      const hiddenFalseExpanded = buildFloatingComposer({
        mode: 'expanded',
        visible: 'false',
        presenceVisibility: 'hidden',
        presenceOpacity: '0',
        shellRect: { top: 520, left: 40, width: 560, height: 112 },
      });

      // Case F (REJECT): missing data-visible + visibility: hidden
      const missingVisibleAttr = buildFloatingComposer({
        mode: 'collapsed',
        visible: null,
        presenceVisibility: 'hidden',
        shellRect: { top: 440, left: 40, width: 240, height: 44 },
      });

      // Case G (REJECT): data-visible="true" inside a display: none outer container
      const displayNoneWrap = document.createElement('div');
      displayNoneWrap.style.display = 'none';
      const insideDisplayNone = buildFloatingComposer({
        mode: 'collapsed',
        visible: 'true',
        presenceVisibility: 'hidden',
        shellRect: { top: 360, left: 40, width: 240, height: 44 },
      });
      displayNoneWrap.appendChild(insideDisplayNone.presence);

      document.body.append(
        visibleHiddenVis.presence,
        visibleZeroOpacity.presence,
        visibleBothHidden.presence,
        hiddenFalse.presence,
        hiddenFalseExpanded.presence,
        missingVisibleAttr.presence,
        displayNoneWrap
      );

      const targets = host.collectSoftGlassTargets('primary');

      expect(findGlassTarget(targets, visibleHiddenVis.shell)).toMatchObject({
        element: visibleHiddenVis.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        isFloatingComposer: true,
        innerClearElement: visibleHiddenVis.card,
        floatingPresenceElement: visibleHiddenVis.presence,
      });

      expect(findGlassTarget(targets, visibleZeroOpacity.shell)).toMatchObject({
        element: visibleZeroOpacity.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        isFloatingComposer: true,
        innerClearElement: visibleZeroOpacity.card,
        floatingPresenceElement: visibleZeroOpacity.presence,
      });

      expect(findGlassTarget(targets, visibleBothHidden.shell)).toMatchObject({
        element: visibleBothHidden.shell,
        role: 'composer',
        mountMode: 'leaf-plate',
        isFloatingComposer: true,
        innerClearElement: visibleBothHidden.card,
        floatingPresenceElement: visibleBothHidden.presence,
      });

      for (const rejected of [
        hiddenFalse.shell,
        hiddenFalse.card,
        hiddenFalseExpanded.shell,
        hiddenFalseExpanded.card,
        missingVisibleAttr.shell,
        missingVisibleAttr.card,
        insideDisplayNone.shell,
        insideDisplayNone.card,
      ]) {
        expect(findGlassTarget(targets, rejected)).toBeUndefined();
      }
    });

    it('preserves Soft Glass targets inside [data-apogee-split-overlaid="1"] when ancestor computes opacity: 0 while strictly rejecting targets under regular opacity: 0 ancestors (or display: none)', () => {
      // Overlaid main conversation pane: data-apogee-split-overlaid="1" + opacity: 0 (O(1) EffectNode toggle)
      const overlaidPane = document.createElement('div');
      overlaidPane.setAttribute('data-split-fill-edge', 'right');
      overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
      overlaidPane.style.opacity = '0';
      mockRect(overlaidPane, { top: 0, left: 280, width: 660, height: 900 });

      const convViewport = document.createElement('div');
      convViewport.setAttribute('data-testid', 'autoscroll-viewport');
      mockRect(convViewport, { top: 46, left: 280, width: 660, height: 740 });

      const overlaidBubble = document.createElement('div');
      overlaidBubble.setAttribute('data-testid', 'user-message-bubble');
      overlaidBubble.className = 'agy-user-bubble rounded-2xl';
      overlaidBubble.style.borderRadius = '16px';
      overlaidBubble.textContent = 'Keep glass attached while overlaid opacity: 0';
      mockRect(overlaidBubble, { top: 120, left: 420, width: 320, height: 48 });
      convViewport.appendChild(overlaidBubble);

      const overlaidComposerOuter = document.createElement('div');
      overlaidComposerOuter.className = 'surface-composer';
      mockRect(overlaidComposerOuter, { top: 790, left: 310, width: 600, height: 84 });
      const overlaidComposerCard = document.createElement('div');
      overlaidComposerCard.className = 'surface-composer-card';
      overlaidComposerCard.style.borderRadius = '20px';
      mockRect(overlaidComposerCard, { top: 790, left: 310, width: 600, height: 84 });
      overlaidComposerOuter.appendChild(overlaidComposerCard);

      // Display:none target INSIDE overlaid pane -> STILL rejected!
      const displayNoneBubble = document.createElement('div');
      displayNoneBubble.setAttribute('data-testid', 'user-message-bubble');
      displayNoneBubble.className = 'agy-user-bubble rounded-2xl';
      displayNoneBubble.style.display = 'none';
      displayNoneBubble.textContent = 'Display none must still reject';
      mockRect(displayNoneBubble, { top: 200, left: 420, width: 320, height: 48 });
      convViewport.appendChild(displayNoneBubble);

      overlaidPane.append(convViewport, overlaidComposerOuter);

      // Regular host ancestor with opacity: 0 (NO data-apogee-split-overlaid="1") -> MUST REJECT!
      const regularZeroOpacityPane = document.createElement('div');
      regularZeroOpacityPane.className = 'regular-zero-opacity-ancestor';
      regularZeroOpacityPane.style.opacity = '0';
      mockRect(regularZeroOpacityPane, { top: 0, left: 960, width: 460, height: 900 });

      const hiddenViewport = document.createElement('div');
      hiddenViewport.setAttribute('data-testid', 'autoscroll-viewport');
      mockRect(hiddenViewport, { top: 46, left: 960, width: 460, height: 740 });
      const hiddenBubble = document.createElement('div');
      hiddenBubble.setAttribute('data-testid', 'user-message-bubble');
      hiddenBubble.className = 'agy-user-bubble rounded-2xl';
      hiddenBubble.textContent = 'Regular opacity:0 bubble';
      mockRect(hiddenBubble, { top: 120, left: 1000, width: 320, height: 48 });
      hiddenViewport.appendChild(hiddenBubble);

      const hiddenComposerOuter = document.createElement('div');
      hiddenComposerOuter.className = 'surface-composer';
      mockRect(hiddenComposerOuter, { top: 790, left: 980, width: 420, height: 84 });
      const hiddenComposerCard = document.createElement('div');
      hiddenComposerCard.className = 'surface-composer-card';
      hiddenComposerCard.style.borderRadius = '20px';
      mockRect(hiddenComposerCard, { top: 790, left: 980, width: 420, height: 84 });
      hiddenComposerOuter.appendChild(hiddenComposerCard);

      regularZeroOpacityPane.append(hiddenViewport, hiddenComposerOuter);

      // Spoofed data-apogee-split-overlaid="0" + opacity: 0 -> MUST REJECT!
      const spoofedPane = document.createElement('div');
      spoofedPane.setAttribute('data-apogee-split-overlaid', '0');
      spoofedPane.style.opacity = '0';
      const spoofedComposerOuter = document.createElement('div');
      spoofedComposerOuter.className = 'surface-composer';
      const spoofedComposerCard = document.createElement('div');
      spoofedComposerCard.className = 'surface-composer-card';
      spoofedComposerCard.style.borderRadius = '20px';
      mockRect(spoofedComposerCard, { top: 680, left: 980, width: 420, height: 84 });
      spoofedComposerOuter.appendChild(spoofedComposerCard);
      spoofedPane.appendChild(spoofedComposerOuter);

      document.body.append(overlaidPane, regularZeroOpacityPane, spoofedPane);

      expect(getComputedStyle(overlaidPane).opacity).toBe('0');
      expect(getComputedStyle(regularZeroOpacityPane).opacity).toBe('0');

      const targets = host.collectSoftGlassTargets('primary');

      expect(findGlassTarget(targets, overlaidComposerCard)).toMatchObject({
        element: overlaidComposerCard,
        role: 'composer',
        mountMode: 'leaf-plate',
      });
      expect(findGlassTarget(targets, overlaidBubble)).toMatchObject({
        element: overlaidBubble,
        role: 'user-bubble',
        mountMode: 'leaf-plate',
      });

      expect(findGlassTarget(targets, hiddenComposerCard)).toBeUndefined();
      expect(findGlassTarget(targets, hiddenBubble)).toBeUndefined();
      expect(findGlassTarget(targets, spoofedComposerCard)).toBeUndefined();
      expect(findGlassTarget(targets, displayNoneBubble)).toBeUndefined();
    });

    it('preserves Soft Glass targets inside [data-apogee-split-overlaid="1"] even when ancestor computes visibility: hidden, while strictly rejecting targets under regular visibility: hidden ancestors (or display: none)', () => {
      // Overlaid main conversation pane: data-apogee-split-overlaid="1" + visibility: hidden
      const overlaidPane = document.createElement('div');
      overlaidPane.setAttribute('data-split-fill-edge', 'right');
      overlaidPane.setAttribute('data-apogee-split-overlaid', '1');
      overlaidPane.style.visibility = 'hidden';
      mockRect(overlaidPane, { top: 0, left: 280, width: 660, height: 900 });

      const convViewport = document.createElement('div');
      convViewport.setAttribute('data-testid', 'autoscroll-viewport');
      mockRect(convViewport, { top: 46, left: 280, width: 660, height: 740 });

      const overlaidBubble = document.createElement('div');
      overlaidBubble.setAttribute('data-testid', 'user-message-bubble');
      overlaidBubble.className = 'agy-user-bubble rounded-2xl';
      overlaidBubble.style.borderRadius = '16px';
      overlaidBubble.textContent = 'Keep glass attached while overlaid visibility: hidden';
      mockRect(overlaidBubble, { top: 120, left: 420, width: 320, height: 48 });
      convViewport.appendChild(overlaidBubble);

      const overlaidComposerOuter = document.createElement('div');
      overlaidComposerOuter.className = 'surface-composer';
      mockRect(overlaidComposerOuter, { top: 790, left: 310, width: 600, height: 84 });
      const overlaidComposerCard = document.createElement('div');
      overlaidComposerCard.className = 'surface-composer-card';
      overlaidComposerCard.style.borderRadius = '20px';
      mockRect(overlaidComposerCard, { top: 790, left: 310, width: 600, height: 84 });
      overlaidComposerOuter.appendChild(overlaidComposerCard);

      // Display:none target INSIDE overlaid pane -> STILL rejected!
      const displayNoneBubble = document.createElement('div');
      displayNoneBubble.setAttribute('data-testid', 'user-message-bubble');
      displayNoneBubble.className = 'agy-user-bubble rounded-2xl';
      displayNoneBubble.style.display = 'none';
      displayNoneBubble.textContent = 'Display none must still reject';
      mockRect(displayNoneBubble, { top: 200, left: 420, width: 320, height: 48 });
      convViewport.appendChild(displayNoneBubble);

      overlaidPane.append(convViewport, overlaidComposerOuter);

      // Regular host ancestor with visibility: hidden (NO data-apogee-split-overlaid="1") -> MUST REJECT!
      const regularHiddenPane = document.createElement('div');
      regularHiddenPane.className = 'regular-hidden-ancestor';
      regularHiddenPane.style.visibility = 'hidden';
      mockRect(regularHiddenPane, { top: 0, left: 960, width: 460, height: 900 });

      const hiddenViewport = document.createElement('div');
      hiddenViewport.setAttribute('data-testid', 'autoscroll-viewport');
      mockRect(hiddenViewport, { top: 46, left: 960, width: 460, height: 740 });
      const hiddenBubble = document.createElement('div');
      hiddenBubble.setAttribute('data-testid', 'user-message-bubble');
      hiddenBubble.className = 'agy-user-bubble rounded-2xl';
      hiddenBubble.textContent = 'Regular hidden bubble';
      mockRect(hiddenBubble, { top: 120, left: 1000, width: 320, height: 48 });
      hiddenViewport.appendChild(hiddenBubble);

      const hiddenComposerOuter = document.createElement('div');
      hiddenComposerOuter.className = 'surface-composer';
      mockRect(hiddenComposerOuter, { top: 790, left: 980, width: 420, height: 84 });
      const hiddenComposerCard = document.createElement('div');
      hiddenComposerCard.className = 'surface-composer-card';
      hiddenComposerCard.style.borderRadius = '20px';
      mockRect(hiddenComposerCard, { top: 790, left: 980, width: 420, height: 84 });
      hiddenComposerOuter.appendChild(hiddenComposerCard);

      regularHiddenPane.append(hiddenViewport, hiddenComposerOuter);

      // Spoofed data-apogee-split-overlaid="0" + visibility: hidden -> MUST REJECT!
      const spoofedPane = document.createElement('div');
      spoofedPane.setAttribute('data-apogee-split-overlaid', '0');
      spoofedPane.style.visibility = 'hidden';
      const spoofedComposerOuter = document.createElement('div');
      spoofedComposerOuter.className = 'surface-composer';
      const spoofedComposerCard = document.createElement('div');
      spoofedComposerCard.className = 'surface-composer-card';
      spoofedComposerCard.style.borderRadius = '20px';
      mockRect(spoofedComposerCard, { top: 680, left: 980, width: 420, height: 84 });
      spoofedComposerOuter.appendChild(spoofedComposerCard);
      spoofedPane.appendChild(spoofedComposerOuter);

      document.body.append(overlaidPane, regularHiddenPane, spoofedPane);

      // Sanity check CSS inheritance in happy-dom / browser: both panes compute visibility: hidden
      expect(getComputedStyle(overlaidComposerCard).visibility).toBe('hidden');
      expect(getComputedStyle(hiddenComposerCard).visibility).toBe('hidden');

      const targets = host.collectSoftGlassTargets('primary');

      // Overlaid pane targets preserved!
      expect(findGlassTarget(targets, overlaidComposerCard)).toMatchObject({
        element: overlaidComposerCard,
        role: 'composer',
        mountMode: 'leaf-plate',
      });
      expect(findGlassTarget(targets, overlaidBubble)).toMatchObject({
        element: overlaidBubble,
        role: 'user-bubble',
        mountMode: 'leaf-plate',
      });

      // Regular hidden, spoofed overlaid="0", and display:none targets strictly rejected!
      expect(findGlassTarget(targets, hiddenComposerCard)).toBeUndefined();
      expect(findGlassTarget(targets, hiddenBubble)).toBeUndefined();
      expect(findGlassTarget(targets, spoofedComposerCard)).toBeUndefined();
      expect(findGlassTarget(targets, displayNoneBubble)).toBeUndefined();
    });
  });
});
