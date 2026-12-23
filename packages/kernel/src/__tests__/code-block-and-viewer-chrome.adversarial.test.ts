import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostAdapter } from '@apogee/kernel';

function makeMutationRecord(init: {
  type: 'childList' | 'attributes' | 'characterData';
  target: Node;
  addedNodes?: Node[];
  removedNodes?: Node[];
  attributeName?: string | null;
}): MutationRecord {
  return {
    type: init.type,
    target: init.target,
    addedNodes: (init.addedNodes ?? []) as unknown as NodeList,
    removedNodes: (init.removedNodes ?? []) as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: init.attributeName ?? null,
    attributeNamespace: null,
    oldValue: null,
  };
}

function mockBox(el: HTMLElement, width: number, height: number, left = 24, top = 80): void {
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height });
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({ left, top, width, height }),
      }) as DOMRect,
  });
}

function makeCodeBlock(opts?: {
  className?: string;
  withHeader?: boolean;
  headerVariant?: 'border-b' | 'rounded-t' | 'toggle-group' | 'none';
  withToggleGroup?: 'slot' | 'preview-toggle' | 'none';
  width?: number;
  height?: number;
}): {
  block: HTMLElement;
  header: HTMLElement | null;
  toggleGroup: HTMLElement | null;
  pre: HTMLElement;
  code: HTMLElement;
} {
  const block = document.createElement('div');
  block.className = opts?.className ?? 'md-code-surface rounded-xl';
  block.style.borderRadius = '12px';

  let header: HTMLElement | null = null;
  let toggleGroup: HTMLElement | null = null;

  if (opts?.withHeader !== false) {
    header = document.createElement('div');
    const variant = opts?.headerVariant ?? 'border-b';
    if (variant === 'border-b') header.className = 'flex items-center border-b px-3 py-1.5';
    else if (variant === 'rounded-t') header.className = 'flex items-center rounded-t px-3 py-1.5';
    else header.className = 'flex items-center px-3 py-1.5';

    if (opts?.withToggleGroup === 'slot') {
      toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-slot', 'toggle-group');
      header.appendChild(toggleGroup);
    } else if (opts?.withToggleGroup === 'preview-toggle') {
      toggleGroup = document.createElement('div');
      toggleGroup.setAttribute('data-testid', 'code-block-preview-toggle');
      header.appendChild(toggleGroup);
    }
    block.appendChild(header);
  }

  const pre = document.createElement('pre');
  const code = document.createElement('code');
  code.textContent = 'const answer = 42;';
  pre.appendChild(code);
  block.appendChild(pre);

  mockBox(block, opts?.width ?? 620, opts?.height ?? 180);
  return { block, header, toggleGroup, pre, code };
}

describe('Adversarial: HostAdapter code-block Soft Glass, toggle groups, streaming filter & viewer chrome', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    host = new HostAdapter(document);
  });

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ==========================================================================
  // 1. Code Block Soft Glass Collection & Strict Non-Nesting / Scope Exclusions
  // ==========================================================================

  describe('1. collectSoftGlassTargets() — code-block role, non-nesting & scope exclusions', () => {
    it('collects .md-code-surface and .mermaid-wrapper inside [data-testid="autoscroll-viewport"] as role="code-block", leaf-plate, gpuGlassEligible=true', () => {
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      mockBox(vp, 900, 700, 200, 40);

      const { block: mdBlock } = makeCodeBlock({
        className: 'md-code-surface rounded-xl',
        width: 640,
        height: 180,
      });
      const mermaidBlock = document.createElement('div');
      mermaidBlock.className = 'mermaid-wrapper rounded-xl';
      mermaidBlock.style.borderRadius = '14px';
      mermaidBlock.textContent = 'flowchart TD; A-->B';
      mockBox(mermaidBlock, 580, 260, 220, 280);

      // Wrap mermaid in an overflow-y-auto collapsible container to verify overflowUnlockElement
      const collapsible = document.createElement('div');
      collapsible.className = 'overflow-y-auto';
      collapsible.appendChild(mermaidBlock);

      vp.append(mdBlock, collapsible);
      document.body.appendChild(vp);

      const targets = host.collectSoftGlassTargets('primary');
      const codeTargets = targets.filter((t) => t.role === 'code-block');

      expect(codeTargets).toHaveLength(2);
      const mdTarget = codeTargets.find((t) => t.element === mdBlock);
      const mermaidTarget = codeTargets.find((t) => t.element === mermaidBlock);

      expect(mdTarget).toBeDefined();
      expect(mdTarget!.mountMode).toBe('leaf-plate');
      expect(mdTarget!.gpuGlassEligible).toBe(true);
      expect(mdTarget!.radiusPx).toBe(12);

      expect(mermaidTarget).toBeDefined();
      expect(mermaidTarget!.mountMode).toBe('leaf-plate');
      expect(mermaidTarget!.gpuGlassEligible).toBe(true);
      expect(mermaidTarget!.radiusPx).toBe(14);
      expect(mermaidTarget!.overflowUnlockElement).toBe(collapsible);
      expect(mermaidTarget!.overflowUnlockMode).toBe('visible');
    });

    it('rejects .md-code-surface and .mermaid-wrapper outside [data-testid="autoscroll-viewport"]', () => {
      const bare = makeCodeBlock().block;
      const mermaid = document.createElement('div');
      mermaid.className = 'mermaid-wrapper';
      mockBox(mermaid, 400, 200);
      document.body.append(bare, mermaid);

      const targets = host.collectSoftGlassTargets('primary');
      expect(targets.filter((t) => t.role === 'code-block')).toHaveLength(0);
    });

    it('strictly rejects .md-code-surface and .mermaid-wrapper inside every excluded scope and ancestor Soft Glass surface', () => {
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      mockBox(vp, 900, 700);
      document.body.appendChild(vp);

      const makeWrapped = (
        label: string,
        buildAncestor: () => HTMLElement,
        parent: HTMLElement = vp
      ): { label: string; md: HTMLElement; mermaid: HTMLElement } => {
        const anc = buildAncestor();
        mockBox(anc, 700, 300);
        const md = makeCodeBlock().block;
        const mermaid = document.createElement('div');
        mermaid.className = 'mermaid-wrapper';
        mockBox(mermaid, 400, 140);
        anc.append(md, mermaid);
        parent.appendChild(anc);
        return { label, md, mermaid };
      };

      const rejectedCases: Array<{ label: string; md: HTMLElement; mermaid: HTMLElement }> = [];

      // 1. Inside [data-side-panel-body] (even with a nested autoscroll-viewport inside!)
      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      const sidePanelVp = document.createElement('div');
      sidePanelVp.setAttribute('data-testid', 'autoscroll-viewport');
      sidePanel.appendChild(sidePanelVp);
      document.body.appendChild(sidePanel);
      rejectedCases.push(
        makeWrapped(
          '[data-side-panel-body] with nested autoscroll-viewport',
          () => document.createElement('div'),
          sidePanelVp
        )
      );

      // 2. Inside [data-browser-hole]
      rejectedCases.push(
        makeWrapped('[data-browser-hole]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-browser-hole', 'true');
          return el;
        })
      );

      // 3. Inside [data-apogee-owned="1"]
      rejectedCases.push(
        makeWrapped('[data-apogee-owned="1"]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-apogee-owned', '1');
          return el;
        })
      );

      // 4. Inside .agy-user-bubble
      rejectedCases.push(
        makeWrapped('.agy-user-bubble', () => {
          const el = document.createElement('div');
          el.className = 'agy-user-bubble';
          return el;
        })
      );

      // 5. Inside [data-testid="user-message-bubble"]
      rejectedCases.push(
        makeWrapped('[data-testid="user-message-bubble"]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'user-message-bubble');
          return el;
        })
      );

      // 6. Inside [role="dialog"].agy-dialog
      rejectedCases.push(
        makeWrapped('[role="dialog"].agy-dialog', () => {
          const el = document.createElement('div');
          el.setAttribute('role', 'dialog');
          el.className = 'agy-dialog';
          return el;
        })
      );

      // 7. Inside plain [role="dialog"] (without .agy-dialog class!)
      rejectedCases.push(
        makeWrapped('plain [role="dialog"]', () => {
          const el = document.createElement('div');
          el.setAttribute('role', 'dialog');
          return el;
        })
      );

      // 8. Inside [data-testid="comment-box"]
      rejectedCases.push(
        makeWrapped('[data-testid="comment-box"]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'comment-box');
          return el;
        })
      );

      // 9. Inside [data-testid="comment-card"]
      rejectedCases.push(
        makeWrapped('[data-testid="comment-card"]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'comment-card');
          return el;
        })
      );

      // 10. Inside Overview panel
      rejectedCases.push(
        makeWrapped('overview panel', () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'overview-panel-host-sibling');
          return el;
        })
      );

      // 11. Inside [role="menu"], [data-popover-popup], [data-hover-card-popup]
      rejectedCases.push(
        makeWrapped('[role="menu"]', () => {
          const el = document.createElement('div');
          el.setAttribute('role', 'menu');
          return el;
        })
      );
      rejectedCases.push(
        makeWrapped('[data-popover-popup]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-popover-popup', '');
          return el;
        })
      );
      rejectedCases.push(
        makeWrapped('[data-hover-card-popup]', () => {
          const el = document.createElement('div');
          el.setAttribute('data-hover-card-popup', '');
          return el;
        })
      );

      // 12. Inside [data-testid="changed-files-card"], [data-testid="artifact-card"], [data-testid="step-plan"]
      for (const tid of ['changed-files-card', 'artifact-card', 'step-plan']) {
        rejectedCases.push(
          makeWrapped(`[data-testid="${tid}"]`, () => {
            const el = document.createElement('div');
            el.setAttribute('data-testid', tid);
            return el;
          })
        );
      }

      const targets = host.collectSoftGlassTargets('primary');
      const collectedCodeBlocks = new Set(
        targets.filter((t) => t.role === 'code-block').map((t) => t.element)
      );

      for (const c of rejectedCases) {
        expect(collectedCodeBlocks.has(c.md), `md-code-surface inside ${c.label}`).toBe(false);
        expect(collectedCodeBlocks.has(c.mermaid), `mermaid-wrapper inside ${c.label}`).toBe(false);
      }
    });

    it('accepts outer .md-code-surface while strictly rejecting nested .md-code-surface inside markdown-code-block-preview and reporting nested in collectCodeBlockChrome()', () => {
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      mockBox(vp, 900, 700);
      document.body.appendChild(vp);

      const {
        block: outerBlock,
        header: outerHeader,
        toggleGroup: previewToggle,
      } = makeCodeBlock({
        headerVariant: 'border-b',
        withToggleGroup: 'preview-toggle',
        width: 680,
        height: 360,
      });

      const preview = document.createElement('div');
      preview.setAttribute('data-testid', 'markdown-code-block-preview');
      const { block: innerBlock, header: innerHeader } = makeCodeBlock({
        headerVariant: 'border-b',
        width: 620,
        height: 120,
      });
      const innerMermaid = document.createElement('div');
      innerMermaid.className = 'mermaid-wrapper';
      mockBox(innerMermaid, 500, 140);
      preview.append(innerBlock, innerMermaid);
      outerBlock.appendChild(preview);
      vp.appendChild(outerBlock);

      const glassTargets = host.collectSoftGlassTargets('primary');
      const codeBlocks = glassTargets.filter((t) => t.role === 'code-block').map((t) => t.element);
      expect(codeBlocks).toEqual([outerBlock]);
      expect(codeBlocks).not.toContain(innerBlock);
      expect(codeBlocks).not.toContain(innerMermaid);

      const chrome = host.collectCodeBlockChrome();
      expect(chrome.headers).toContain(outerHeader);
      expect(chrome.headers).not.toContain(innerHeader);
      expect(chrome.nestedSurfaces).toContain(innerBlock);
      expect(chrome.nestedSurfaces).toContain(innerMermaid);
      expect(chrome.nestedSurfaces).not.toContain(outerBlock);
      expect(chrome.toggleGroups).toContain(previewToggle);
    });
  });

  // ==========================================================================
  // 2. collectCodeBlockChrome() Exclusions
  // ==========================================================================

  describe('2. collectCodeBlockChrome() exclusions and header matching', () => {
    it('collects headers across border-b, rounded-t, and toggle-group-bearing header divs, while strictly excluding .settings-modal-container, [data-browser-hole], and [data-apogee-owned="1"]', () => {
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      mockBox(vp, 900, 700);
      document.body.appendChild(vp);

      const b1 = makeCodeBlock({ headerVariant: 'border-b' });
      const b2 = makeCodeBlock({ headerVariant: 'rounded-t' });
      const b3 = makeCodeBlock({ headerVariant: 'none', withToggleGroup: 'slot' });
      // Owned child inside block must never be collected as header
      const ownedChild = document.createElement('div');
      ownedChild.setAttribute('data-apogee-owned', '1');
      ownedChild.className = 'border-b';
      b1.block.prepend(ownedChild);
      vp.append(b1.block, b2.block, b3.block);

      // Valid standalone toggle-group outside settings modal
      const standaloneTg = document.createElement('div');
      standaloneTg.setAttribute('data-slot', 'toggle-group');
      document.body.appendChild(standaloneTg);

      // Excluded: inside .settings-modal-container
      const settingsModal = document.createElement('div');
      settingsModal.className = 'settings-modal-container';
      const settingsTg = document.createElement('div');
      settingsTg.setAttribute('data-slot', 'toggle-group');
      const settingsPreviewTg = document.createElement('div');
      settingsPreviewTg.setAttribute('data-testid', 'code-block-preview-toggle');
      settingsModal.append(settingsTg, settingsPreviewTg);
      document.body.appendChild(settingsModal);

      // Excluded: inside [data-browser-hole]
      const browserHole = document.createElement('div');
      browserHole.setAttribute('data-browser-hole', 'true');
      const holeTg = document.createElement('div');
      holeTg.setAttribute('data-slot', 'toggle-group');
      const holeCode = makeCodeBlock().block;
      browserHole.append(holeTg, holeCode);
      vp.appendChild(browserHole);

      // Excluded: inside [data-apogee-owned="1"]
      const ownedRoot = document.createElement('div');
      ownedRoot.setAttribute('data-apogee-owned', '1');
      const ownedTg = document.createElement('div');
      ownedTg.setAttribute('data-slot', 'toggle-group');
      const ownedCode = makeCodeBlock().block;
      ownedRoot.append(ownedTg, ownedCode);
      vp.appendChild(ownedRoot);

      const chrome = host.collectCodeBlockChrome();

      expect(chrome.headers).toContain(b1.header);
      expect(chrome.headers).toContain(b2.header);
      expect(chrome.headers).toContain(b3.header);
      expect(chrome.headers).not.toContain(ownedChild);

      expect(chrome.toggleGroups).toContain(b3.toggleGroup);
      expect(chrome.toggleGroups).toContain(standaloneTg);
      expect(chrome.toggleGroups).not.toContain(settingsTg);
      expect(chrome.toggleGroups).not.toContain(settingsPreviewTg);
      expect(chrome.toggleGroups).not.toContain(holeTg);
      expect(chrome.toggleGroups).not.toContain(ownedTg);
    });
  });

  // ==========================================================================
  // 3. Streaming Mutation Filter (isIgnorableStreamingMutationRecord)
  // ==========================================================================

  describe('3. isIgnorableStreamingMutationRecord() — never ignores code-block or toggle-group mutations', () => {
    const STREAMING_CONTAINERS: Array<[string, () => HTMLElement]> = [
      [
        '[data-markdown-root]',
        () => {
          const el = document.createElement('div');
          el.setAttribute('data-markdown-root', '');
          return el;
        },
      ],
      [
        '.rendered-markdown',
        () => {
          const el = document.createElement('div');
          el.className = 'rendered-markdown';
          return el;
        },
      ],
      [
        '.prose',
        () => {
          const el = document.createElement('div');
          el.className = 'prose';
          return el;
        },
      ],
      [
        '[data-testid="planner-response-text"]',
        () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'planner-response-text');
          return el;
        },
      ],
      [
        '[data-testid="agent-response"]',
        () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'agent-response');
          return el;
        },
      ],
    ];

    const STRUCTURAL_CODE_AND_TOGGLE_NODES: Array<[string, () => HTMLElement]> = [
      [
        '.md-code-surface',
        () => {
          const el = document.createElement('div');
          el.className = 'md-code-surface';
          return el;
        },
      ],
      [
        '.mermaid-wrapper',
        () => {
          const el = document.createElement('div');
          el.className = 'mermaid-wrapper';
          return el;
        },
      ],
      [
        '[data-slot="toggle-group"]',
        () => {
          const el = document.createElement('div');
          el.setAttribute('data-slot', 'toggle-group');
          return el;
        },
      ],
      [
        '[data-testid="code-block-preview-toggle"]',
        () => {
          const el = document.createElement('div');
          el.setAttribute('data-testid', 'code-block-preview-toggle');
          return el;
        },
      ],
    ];

    it('returns false (NOT ignored) when inserting or removing code-block / toggle-group nodes directly or wrapped inside streaming containers', () => {
      for (const [containerLabel, makeContainer] of STREAMING_CONTAINERS) {
        const container = makeContainer();
        document.body.appendChild(container);

        for (const [nodeLabel, makeNode] of STRUCTURAL_CODE_AND_TOGGLE_NODES) {
          // Direct insertion
          const direct = makeNode();
          expect(
            host.isIgnorableStreamingMutationRecord(
              makeMutationRecord({ type: 'childList', target: container, addedNodes: [direct] })
            ),
            `direct insert ${nodeLabel} into ${containerLabel}`
          ).toBe(false);

          // Wrapped insertion (React fragment / wrapper div)
          const wrapper = document.createElement('div');
          wrapper.appendChild(makeNode());
          expect(
            host.isIgnorableStreamingMutationRecord(
              makeMutationRecord({ type: 'childList', target: container, addedNodes: [wrapper] })
            ),
            `wrapped insert ${nodeLabel} into ${containerLabel}`
          ).toBe(false);

          // Removal (needed for zero-residue cleanup)
          expect(
            host.isIgnorableStreamingMutationRecord(
              makeMutationRecord({ type: 'childList', target: container, removedNodes: [direct] })
            ),
            `remove ${nodeLabel} from ${containerLabel}`
          ).toBe(false);
        }

        // Control: plain streaming prose span is STILL ignored
        const plainP = document.createElement('p');
        plainP.textContent = 'streaming chunk';
        expect(
          host.isIgnorableStreamingMutationRecord(
            makeMutationRecord({ type: 'childList', target: container, addedNodes: [plainP] })
          ),
          `plain prose into ${containerLabel} should remain ignorable`
        ).toBe(true);
      }
    });
  });

  // ==========================================================================
  // 4. Viewer Chrome Targets, Immediate Fast Targets & Side-Panel Sticky Exclusion
  // ==========================================================================

  describe('4. collectViewerChromeTargets(), collectImmediateStageFastTargets() & collectSidePanelStickyHeaders()', () => {
    it('collects viewer toolbars, floating wells, and sticky banners while excluding [data-browser-hole], [data-apogee-owned="1"], and safe exclusions', () => {
      const mediaToolbar = document.createElement('div');
      mediaToolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      mediaToolbar.className = 'bg-background/95 border-b';

      const crossWindowBanner = document.createElement('div');
      crossWindowBanner.setAttribute('data-testid', 'agent-browser-cross-window-banner');
      crossWindowBanner.className = 'bg-muted/80';

      const zoomControls = document.createElement('div');
      zoomControls.setAttribute('data-testid', 'media-zoom-controls');
      zoomControls.className = 'bg-card rounded-lg';

      const reconnectingBanner = document.createElement('div');
      reconnectingBanner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      reconnectingBanner.className = 'sticky top-0 bg-background';

      // Exclusions: browser-hole & owned
      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', 'true');
      const holeToolbar = document.createElement('div');
      holeToolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const holeZoom = document.createElement('div');
      holeZoom.setAttribute('data-testid', 'media-zoom-controls');
      const holeBanner = document.createElement('div');
      holeBanner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      hole.append(holeToolbar, holeZoom, holeBanner);

      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      const ownedToolbar = document.createElement('div');
      ownedToolbar.setAttribute('data-testid', 'agent-browser-cross-window-banner');
      const ownedZoom = document.createElement('div');
      ownedZoom.setAttribute('data-testid', 'media-zoom-controls');
      const ownedBanner = document.createElement('div');
      ownedBanner.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      owned.append(ownedToolbar, ownedZoom, ownedBanner);

      // Safe exclusions that must NEVER be captured by viewer chrome collectors
      const dropIndicator = document.createElement('div');
      dropIndicator.setAttribute('data-testid', 'side-panel-link-drop-indicator');
      dropIndicator.className = 'bg-background/80';

      const modalBackdrop = document.createElement('div');
      modalBackdrop.className = 'fixed inset-0 bg-background/80';

      const codeGutter = document.createElement('div');
      codeGutter.setAttribute('data-testid', 'code-gutter');
      codeGutter.className = 'bg-background';

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      const reviewStickyHeader = document.createElement('div');
      reviewStickyHeader.className = 'sticky top-0 bg-background';
      reviewStickyHeader.textContent = 'src/app.ts';
      // Also put reconnecting banner inside [data-side-panel-body] to verify mutual exclusion
      sidePanel.append(reviewStickyHeader, reconnectingBanner);

      document.body.append(
        mediaToolbar,
        crossWindowBanner,
        zoomControls,
        hole,
        owned,
        dropIndicator,
        modalBackdrop,
        codeGutter,
        sidePanel
      );

      const viewer = host.collectViewerChromeTargets();
      expect(viewer.toolbarClears).toEqual(
        expect.arrayContaining([mediaToolbar, crossWindowBanner])
      );
      expect(viewer.toolbarClears).toHaveLength(2);
      expect(viewer.floatingWells).toEqual([zoomControls]);
      expect(viewer.stickyBanners).toEqual([reconnectingBanner]);

      // Safe exclusions never appear in any viewer chrome bucket
      for (const safeEl of [dropIndicator, modalBackdrop, codeGutter, reviewStickyHeader]) {
        expect(viewer.toolbarClears).not.toContain(safeEl);
        expect(viewer.floatingWells).not.toContain(safeEl);
        expect(viewer.stickyBanners).not.toContain(safeEl);
      }

      // collectSidePanelStickyHeaders() collects normal review sticky header, NOT reconnecting banner
      const sticky = host.collectSidePanelStickyHeaders();
      expect(sticky.headers).toContain(reviewStickyHeader);
      expect(sticky.headers).not.toContain(reconnectingBanner);
      expect(sticky.wraps).not.toContain(reconnectingBanner);
      expect(sticky.inners).not.toContain(reconnectingBanner);

      // Even a nested .bg-background.sticky child inside file-viewer-reconnecting-banner must NOT be collected as review sticky header
      const nestedBannerChild = document.createElement('div');
      nestedBannerChild.className = 'sticky bg-background';
      reconnectingBanner.appendChild(nestedBannerChild);
      const sticky2 = host.collectSidePanelStickyHeaders();
      expect(sticky2.headers).not.toContain(nestedBannerChild);
      expect(sticky2.wraps).not.toContain(nestedBannerChild);
    });

    it('collectImmediateStageFastTargets() collects toggleGroups (even inside markdown streaming containers), toolbarClears, floatingWells, stickyBanners, while enforcing exclusions', () => {
      const root = document.createElement('div');
      document.body.appendChild(root);

      const mdRoot = document.createElement('div');
      mdRoot.setAttribute('data-markdown-root', '');
      const mdToggle = document.createElement('div');
      mdToggle.setAttribute('data-slot', 'toggle-group');
      const mdPreviewToggle = document.createElement('div');
      mdPreviewToggle.setAttribute('data-testid', 'code-block-preview-toggle');
      mdRoot.append(mdToggle, mdPreviewToggle);

      const settingsModal = document.createElement('div');
      settingsModal.className = 'settings-modal-container';
      const settingsToggle = document.createElement('div');
      settingsToggle.setAttribute('data-slot', 'toggle-group');
      settingsModal.appendChild(settingsToggle);

      const sidePanel = document.createElement('div');
      sidePanel.setAttribute('data-side-panel-body', '');
      const toolbar = document.createElement('div');
      toolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const crossBanner = document.createElement('div');
      crossBanner.setAttribute('data-testid', 'agent-browser-cross-window-banner');
      const zoom = document.createElement('div');
      zoom.setAttribute('data-testid', 'media-zoom-controls');
      const reconn = document.createElement('div');
      reconn.setAttribute('data-testid', 'file-viewer-reconnecting-banner');
      reconn.className = 'sticky top-0 bg-background';
      const reviewHdr = document.createElement('div');
      reviewHdr.className = 'sticky top-0 bg-background';
      const dropIndicator = document.createElement('div');
      dropIndicator.setAttribute('data-testid', 'side-panel-link-drop-indicator');
      const codeGutter = document.createElement('div');
      codeGutter.setAttribute('data-testid', 'code-gutter');
      sidePanel.append(toolbar, crossBanner, zoom, reconn, reviewHdr, dropIndicator, codeGutter);

      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', 'true');
      const holeToolbar = document.createElement('div');
      holeToolbar.setAttribute('data-testid', 'media-viewport-toolbar');
      const holeToggle = document.createElement('div');
      holeToggle.setAttribute('data-slot', 'toggle-group');
      hole.append(holeToolbar, holeToggle);

      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      const ownedZoom = document.createElement('div');
      ownedZoom.setAttribute('data-testid', 'media-zoom-controls');
      owned.appendChild(ownedZoom);

      root.append(mdRoot, settingsModal, sidePanel, hole, owned);

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: root,
          addedNodes: [mdRoot, settingsModal, sidePanel, hole, owned],
        }),
      ]);

      expect(fast.toggleGroups).toEqual(expect.arrayContaining([mdToggle, mdPreviewToggle]));
      expect(fast.toggleGroups).not.toContain(settingsToggle);
      expect(fast.toggleGroups).not.toContain(holeToggle);

      expect(fast.toolbarClears).toEqual(expect.arrayContaining([toolbar, crossBanner]));
      expect(fast.toolbarClears).not.toContain(holeToolbar);

      expect(fast.floatingWells).toEqual([zoom]);
      expect(fast.floatingWells).not.toContain(ownedZoom);

      expect(fast.stickyBanners).toEqual([reconn]);

      // Reconnecting banner must NOT sneak into reviewStickyHeaders / reviewStickyWraps
      expect(fast.reviewStickyHeaders ?? []).not.toContain(reconn);
      expect(fast.reviewStickyWraps ?? []).not.toContain(reconn);
      expect(fast.reviewStickyHeaders ?? []).toContain(reviewHdr);

      // Safe exclusions must NOT be stamped
      for (const safeEl of [dropIndicator, codeGutter]) {
        expect(fast.toolbarClears ?? []).not.toContain(safeEl);
        expect(fast.floatingWells ?? []).not.toContain(safeEl);
        expect(fast.stickyBanners ?? []).not.toContain(safeEl);
      }
    });
  });
});
