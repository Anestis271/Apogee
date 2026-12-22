import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter, type ImmediateStageFastTargets } from '../host-adapter';

function makeMutationRecord(init: {
  type: 'childList' | 'attributes' | 'characterData';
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

function installZeroReflowTripwires(): {
  getComputedStyleSpy: ReturnType<typeof vi.spyOn>;
  getBoundingClientRectSpy: ReturnType<typeof vi.spyOn>;
  assertZeroReflow(): void;
  restore(): void;
} {
  const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
  const getBoundingClientRectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
  return {
    getComputedStyleSpy,
    getBoundingClientRectSpy,
    assertZeroReflow() {
      expect(getComputedStyleSpy).toHaveBeenCalledTimes(0);
      expect(getBoundingClientRectSpy).toHaveBeenCalledTimes(0);
    },
    restore() {
      getComputedStyleSpy.mockRestore();
      getBoundingClientRectSpy.mockRestore();
    },
  };
}

describe('HostAdapter.collectImmediateStageFastTargets() — convViewports contract (adversarial black-box)', () => {
  let host: HostAdapter;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    host = new HostAdapter(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('collects directly added, subtree-nested, split-pane, and attribute-mutated [data-testid="autoscroll-viewport"] nodes with strict deduplication and 0 reflows', () => {
    const sheet = document.createElement('div');
    sheet.className = 'agy-sheet';
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    sheet.appendChild(mainBody);
    document.body.appendChild(sheet);

    // 1. Direct childList addition of autoscroll-viewport
    const convA = document.createElement('div');
    convA.setAttribute('data-testid', 'conversation-view');
    const directVp = document.createElement('div');
    directVp.setAttribute('data-testid', 'autoscroll-viewport');
    convA.appendChild(directVp);
    mainBody.appendChild(convA);

    // 2. Subtree childList addition containing TWO split-pane viewports (e.g. switched tab / side-by-side)
    const switchedWrapper = document.createElement('div');
    const convB = document.createElement('div');
    convB.setAttribute('data-testid', 'conversation-view');
    const nestedVp1 = document.createElement('div');
    nestedVp1.setAttribute('data-testid', 'autoscroll-viewport');
    convB.appendChild(nestedVp1);

    const convC = document.createElement('div');
    convC.setAttribute('data-testid', 'conversation-view');
    const nestedDeepWrap = document.createElement('section');
    const nestedVp2 = document.createElement('div');
    nestedVp2.setAttribute('data-testid', 'autoscroll-viewport');
    nestedDeepWrap.appendChild(nestedVp2);
    convC.appendChild(nestedDeepWrap);

    switchedWrapper.append(convB, convC);
    mainBody.appendChild(switchedWrapper);

    // 3. Attribute-mutated element acquiring data-testid="autoscroll-viewport"
    const attrVp = document.createElement('div');
    attrVp.setAttribute('data-testid', 'autoscroll-viewport');
    mainBody.appendChild(attrVp);

    // 4. Positive contrast: viewport inside an INACTIVE browser hole ([data-browser-hole="false"]) MUST be included
    const inactiveHole = document.createElement('div');
    inactiveHole.setAttribute('data-browser-hole', 'false');
    const inactiveHoleVp = document.createElement('div');
    inactiveHoleVp.setAttribute('data-testid', 'autoscroll-viewport');
    inactiveHole.appendChild(inactiveHoleVp);
    mainBody.appendChild(inactiveHole);

    const tripwire = installZeroReflowTripwires();
    try {
      const result: ImmediateStageFastTargets = host.collectImmediateStageFastTargets([
        // Direct add + duplicate add of same viewport
        makeMutationRecord({ type: 'childList', target: convA, addedNodes: [directVp] }),
        makeMutationRecord({ type: 'childList', target: convA, addedNodes: [directVp] }),
        // Subtree add + overlapping direct child record to test deduplication
        makeMutationRecord({ type: 'childList', target: mainBody, addedNodes: [switchedWrapper] }),
        makeMutationRecord({ type: 'childList', target: convB, addedNodes: [nestedVp1] }),
        // Attribute mutation on attrVp + duplicate attribute mutation on directVp
        makeMutationRecord({ type: 'attributes', target: attrVp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'attributes', target: directVp, attributeName: 'class' }),
        // Inactive browser-hole subtree add
        makeMutationRecord({ type: 'childList', target: mainBody, addedNodes: [inactiveHole] }),
      ]);

      tripwire.assertZeroReflow();

      expect(Array.isArray(result.convViewports)).toBe(true);
      expect(result.convViewports).toContain(directVp);
      expect(result.convViewports).toContain(nestedVp1);
      expect(result.convViewports).toContain(nestedVp2);
      expect(result.convViewports).toContain(attrVp);
      expect(result.convViewports).toContain(inactiveHoleVp);

      // Strict deduplication: no viewport appears more than once
      expect(new Set(result.convViewports).size).toBe(result.convViewports.length);
      expect(result.convViewports).toHaveLength(5);
    } finally {
      tripwire.restore();
    }
  });

  it('strictly excludes Apogee-owned subtrees ([data-apogee-owned="1"]) via direct add, subtree add, and attribute mutations', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    // Owned container with nested spoofed viewport
    const ownedContainer = document.createElement('div');
    ownedContainer.setAttribute('data-apogee-owned', '1');
    const ownedNestedVp = document.createElement('div');
    ownedNestedVp.setAttribute('data-testid', 'autoscroll-viewport');
    ownedContainer.appendChild(ownedNestedVp);
    root.appendChild(ownedContainer);

    // Self-owned viewport
    const selfOwnedVp = document.createElement('div');
    selfOwnedVp.setAttribute('data-apogee-owned', '1');
    selfOwnedVp.setAttribute('data-testid', 'autoscroll-viewport');
    root.appendChild(selfOwnedVp);

    // Deeply nested viewport inside owned Shadow-like overlay wrapper
    const ownedDeepWrapper = document.createElement('div');
    ownedDeepWrapper.setAttribute('data-apogee-owned', '1');
    const inner = document.createElement('div');
    const deepOwnedVp = document.createElement('div');
    deepOwnedVp.setAttribute('data-testid', 'autoscroll-viewport');
    inner.appendChild(deepOwnedVp);
    ownedDeepWrapper.appendChild(inner);
    root.appendChild(ownedDeepWrapper);

    const tripwire = installZeroReflowTripwires();
    try {
      const result = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [ownedContainer] }),
        makeMutationRecord({ type: 'childList', target: ownedContainer, addedNodes: [ownedNestedVp] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [selfOwnedVp] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [ownedDeepWrapper] }),
        makeMutationRecord({ type: 'attributes', target: ownedNestedVp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'attributes', target: selfOwnedVp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'attributes', target: deepOwnedVp, attributeName: 'class' }),
      ]);

      tripwire.assertZeroReflow();
      expect(result.convViewports).toEqual([]);
    } finally {
      tripwire.restore();
    }
  });

  it('strictly excludes active browser-hole subtrees ([data-browser-hole]:not([data-browser-hole="false"])), including empty, "1", "true", self-marked, and nested overrides', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    const makeHoleWithVp = (attrVal: string) => {
      const hole = document.createElement('div');
      hole.setAttribute('data-browser-hole', attrVal);
      const vp = document.createElement('div');
      vp.setAttribute('data-testid', 'autoscroll-viewport');
      hole.appendChild(vp);
      root.appendChild(hole);
      return { hole, vp };
    };

    const holeEmpty = makeHoleWithVp('');
    const holeOne = makeHoleWithVp('1');
    const holeTrue = makeHoleWithVp('true');
    const holeActive = makeHoleWithVp('active');

    // Viewport element itself carrying active data-browser-hole
    const selfHoleVp = document.createElement('div');
    selfHoleVp.setAttribute('data-browser-hole', 'true');
    selfHoleVp.setAttribute('data-testid', 'autoscroll-viewport');
    root.appendChild(selfHoleVp);

    // Adversarial nesting: active outer browser hole containing a child with data-browser-hole="false"
    // Must STILL be excluded because an ancestor matches [data-browser-hole]:not([data-browser-hole="false"]).
    const outerActiveHole = document.createElement('div');
    outerActiveHole.setAttribute('data-browser-hole', 'true');
    const innerFalseHole = document.createElement('div');
    innerFalseHole.setAttribute('data-browser-hole', 'false');
    const trappedVp = document.createElement('div');
    trappedVp.setAttribute('data-testid', 'autoscroll-viewport');
    innerFalseHole.appendChild(trappedVp);
    outerActiveHole.appendChild(innerFalseHole);
    root.appendChild(outerActiveHole);

    const tripwire = installZeroReflowTripwires();
    try {
      const result = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [holeEmpty.hole] }),
        makeMutationRecord({ type: 'childList', target: holeEmpty.hole, addedNodes: [holeEmpty.vp] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [holeOne.hole] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [holeTrue.hole] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [holeActive.hole] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [selfHoleVp] }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [outerActiveHole] }),
        makeMutationRecord({ type: 'childList', target: innerFalseHole, addedNodes: [trappedVp] }),
        makeMutationRecord({ type: 'attributes', target: holeTrue.vp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'attributes', target: selfHoleVp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'attributes', target: trappedVp, attributeName: 'data-testid' }),
      ]);

      tripwire.assertZeroReflow();
      expect(result.convViewports).toEqual([]);
    } finally {
      tripwire.restore();
    }
  });

  it('strictly excludes streaming text mutation targets (.rendered-markdown, [data-testid="planner-response-text"], characterData) and does not re-emit existing parent viewports during token streaming', () => {
    const existingVp = document.createElement('div');
    existingVp.setAttribute('data-testid', 'autoscroll-viewport');

    const renderedMd = document.createElement('div');
    renderedMd.className = 'rendered-markdown';
    const mdList = document.createElement('ul');
    const mdLi = document.createElement('li');
    mdLi.setAttribute('style', 'animation: fade-in 200ms ease both;');
    const mdSpoofVp = document.createElement('div');
    mdSpoofVp.setAttribute('data-testid', 'autoscroll-viewport');
    mdLi.appendChild(mdSpoofVp);
    mdList.appendChild(mdLi);
    renderedMd.appendChild(mdList);

    const plannerText = document.createElement('div');
    plannerText.setAttribute('data-testid', 'planner-response-text');
    const plannerChunk = document.createElement('div');
    const plannerSpoofVp = document.createElement('div');
    plannerSpoofVp.setAttribute('data-testid', 'autoscroll-viewport');
    plannerChunk.appendChild(plannerSpoofVp);
    plannerText.appendChild(plannerChunk);

    const streamingTextNode = document.createTextNode('token chunk');
    mdLi.appendChild(streamingTextNode);

    existingVp.append(renderedMd, plannerText);
    document.body.appendChild(existingVp);

    const tripwire = installZeroReflowTripwires();
    try {
      const result = host.collectImmediateStageFastTargets([
        // Streaming appends inside .rendered-markdown
        makeMutationRecord({ type: 'childList', target: renderedMd, addedNodes: [mdList] }),
        makeMutationRecord({ type: 'childList', target: mdList, addedNodes: [mdLi] }),
        makeMutationRecord({ type: 'childList', target: mdLi, addedNodes: [mdSpoofVp] }),
        makeMutationRecord({ type: 'attributes', target: mdSpoofVp, attributeName: 'data-testid' }),
        // Streaming appends inside planner-response-text
        makeMutationRecord({ type: 'childList', target: plannerText, addedNodes: [plannerChunk] }),
        makeMutationRecord({ type: 'childList', target: plannerChunk, addedNodes: [plannerSpoofVp] }),
        makeMutationRecord({ type: 'attributes', target: plannerSpoofVp, attributeName: 'data-testid' }),
        // characterData text streaming mutation
        makeMutationRecord({ type: 'characterData', target: streamingTextNode }),
      ]);

      tripwire.assertZeroReflow();
      expect(result.convViewports).toEqual([]);
      expect(result.convViewports).not.toContain(existingVp);
      expect(result.convViewports).not.toContain(mdSpoofVp);
      expect(result.convViewports).not.toContain(plannerSpoofVp);
    } finally {
      tripwire.restore();
    }
  });

  it('handles detached nodes, non-HTMLElement nodes (Text, Comment, SVGElement), spoofed testid strings, and empty records safely with 0 reflows', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);

    // Detached viewport (never appended to document)
    const detachedVp = document.createElement('div');
    detachedVp.setAttribute('data-testid', 'autoscroll-viewport');

    // Detached subtree containing viewport
    const detachedWrap = document.createElement('div');
    const detachedNestedVp = document.createElement('div');
    detachedNestedVp.setAttribute('data-testid', 'autoscroll-viewport');
    detachedWrap.appendChild(detachedNestedVp);

    // Non-HTMLElement nodes
    const textNode = document.createTextNode('autoscroll-viewport');
    const commentNode = document.createComment('autoscroll-viewport');
    const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.setAttribute('data-testid', 'autoscroll-viewport');
    root.append(textNode, commentNode, svgEl);

    // Spoofed data-testid values
    const spoof1 = document.createElement('div');
    spoof1.setAttribute('data-testid', 'autoscroll-viewport-extra');
    const spoof2 = document.createElement('div');
    spoof2.setAttribute('data-testid', 'autoscroll-viewport ');
    const spoof3 = document.createElement('div');
    spoof3.setAttribute('data-testid', 'AUTOSCROLL-VIEWPORT');
    root.append(spoof1, spoof2, spoof3);

    const tripwire = installZeroReflowTripwires();
    try {
      const empty = host.collectImmediateStageFastTargets([]);
      expect(empty.convViewports).toEqual([]);

      const result = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [detachedVp, detachedWrap] }),
        makeMutationRecord({ type: 'attributes', target: detachedVp, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [textNode, commentNode, svgEl] }),
        makeMutationRecord({ type: 'attributes', target: svgEl, attributeName: 'data-testid' }),
        makeMutationRecord({ type: 'childList', target: root, addedNodes: [spoof1, spoof2, spoof3] }),
        makeMutationRecord({ type: 'attributes', target: spoof1, attributeName: 'data-testid' }),
      ]);

      tripwire.assertZeroReflow();
      expect(result.convViewports).toEqual([]);
    } finally {
      tripwire.restore();
    }
  });

  it('ignores removedNodes and descendant attribute mutations while isolating valid viewports from sibling traps in the same mixed wrapper', () => {
    const mainBody = document.createElement('div');
    mainBody.setAttribute('data-main-content-body', 'true');
    document.body.appendChild(mainBody);

    // Existing viewport with a non-viewport child receiving attribute mutations
    const existingVp = document.createElement('div');
    existingVp.setAttribute('data-testid', 'autoscroll-viewport');
    const innerChild = document.createElement('div');
    innerChild.className = 'message-row';
    existingVp.appendChild(innerChild);
    mainBody.appendChild(existingVp);

    // Removed viewport (disconnected)
    const removedVp = document.createElement('div');
    removedVp.setAttribute('data-testid', 'autoscroll-viewport');

    // Mixed wrapper containing ONE valid viewport alongside owned + active browser-hole siblings
    const mixedWrapper = document.createElement('div');
    const validVp = document.createElement('div');
    validVp.setAttribute('data-testid', 'autoscroll-viewport');

    const siblingOwned = document.createElement('div');
    siblingOwned.setAttribute('data-apogee-owned', '1');
    const ownedSiblingVp = document.createElement('div');
    ownedSiblingVp.setAttribute('data-testid', 'autoscroll-viewport');
    siblingOwned.appendChild(ownedSiblingVp);

    const siblingHole = document.createElement('div');
    siblingHole.setAttribute('data-browser-hole', '1');
    const holeSiblingVp = document.createElement('div');
    holeSiblingVp.setAttribute('data-testid', 'autoscroll-viewport');
    siblingHole.appendChild(holeSiblingVp);

    mixedWrapper.append(siblingOwned, validVp, siblingHole);
    mainBody.appendChild(mixedWrapper);

    const tripwire = installZeroReflowTripwires();
    try {
      const result = host.collectImmediateStageFastTargets([
        makeMutationRecord({ type: 'childList', target: mainBody, removedNodes: [removedVp] }),
        makeMutationRecord({ type: 'attributes', target: innerChild, attributeName: 'class' }),
        makeMutationRecord({ type: 'childList', target: mainBody, addedNodes: [mixedWrapper] }),
      ]);

      tripwire.assertZeroReflow();
      expect(result.convViewports).toEqual([validVp]);
      expect(result.convViewports).not.toContain(existingVp);
      expect(result.convViewports).not.toContain(removedVp);
      expect(result.convViewports).not.toContain(ownedSiblingVp);
      expect(result.convViewports).not.toContain(holeSiblingVp);
    } finally {
      tripwire.restore();
    }
  });
});
