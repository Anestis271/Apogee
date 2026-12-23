import { afterEach, describe, expect, it } from 'vitest';
import { HostAdapter } from '../host-adapter';

function setRect(el: HTMLElement, rect: Partial<DOMRect>): void {
  const full: DOMRect = {
    x: rect.x ?? rect.left ?? 100,
    y: rect.y ?? rect.top ?? 100,
    width: rect.width ?? 320,
    height: rect.height ?? 140,
    top: rect.top ?? rect.y ?? 100,
    left: rect.left ?? rect.x ?? 100,
    right: (rect.left ?? rect.x ?? 100) + (rect.width ?? 320),
    bottom: (rect.top ?? rect.y ?? 100) + (rect.height ?? 140),
    toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => full;
}

function createCommentBox(options?: {
  withOpaqueEditor?: boolean;
  editorOpaqueStyle?: boolean;
  borderRadius?: string;
  inlineTransform?: string;
  visibility?: string;
  rect?: Partial<DOMRect>;
}): { box: HTMLDivElement; editor: HTMLDivElement | null } {
  const box = document.createElement('div');
  box.setAttribute('data-testid', 'comment-box');
  if (options?.borderRadius) {
    box.style.borderRadius = options.borderRadius;
  }
  if (options?.inlineTransform) {
    box.style.transform = options.inlineTransform;
  }
  if (options?.visibility) {
    box.style.visibility = options.visibility;
  }
  setRect(box, options?.rect ?? { x: 120, y: 180, width: 320, height: 140 });

  let editor: HTMLDivElement | null = null;
  if (options?.withOpaqueEditor !== false) {
    editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.setAttribute('role', 'textbox');
    if (options?.editorOpaqueStyle) {
      editor.style.backgroundColor = 'rgb(30, 32, 40)';
    } else {
      editor.className = 'bg-secondary rounded-md p-2';
    }
    setRect(editor, { x: 132, y: 192, width: 296, height: 64 });
    box.appendChild(editor);
  }
  return { box, editor };
}

function createCommentCard(options?: {
  borderRadius?: string;
  inlineTransform?: string;
  visibility?: string;
  rect?: Partial<DOMRect>;
}): HTMLDivElement {
  const card = document.createElement('div');
  card.setAttribute('data-testid', 'comment-card');
  if (options?.borderRadius) {
    card.style.borderRadius = options.borderRadius;
  }
  if (options?.inlineTransform) {
    card.style.transform = options.inlineTransform;
  }
  if (options?.visibility) {
    card.style.visibility = options.visibility;
  }
  const text = document.createElement('p');
  text.textContent = 'Review thread comment body';
  card.appendChild(text);
  setRect(card, options?.rect ?? { x: 140, y: 200, width: 300, height: 110 });
  return card;
}

function makeMutationRecord(
  partial: Partial<MutationRecord> & Pick<MutationRecord, 'type' | 'target'>
): MutationRecord {
  return {
    type: partial.type,
    target: partial.target,
    addedNodes: partial.addedNodes ?? ([] as unknown as NodeList),
    removedNodes: partial.removedNodes ?? ([] as unknown as NodeList),
    previousSibling: null,
    nextSibling: null,
    attributeName: partial.attributeName ?? null,
    attributeNamespace: null,
    oldValue: partial.oldValue ?? null,
  };
}

describe('HostAdapter — Comment Box & Comment Card Popover Adversarial Spec', () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
  });

  describe('collectSoftGlassTargets across all comment host layouts', () => {
    it('collects document.body-portaled floating comment-box (image drag-selection / marker edit)', () => {
      const portalWrap = document.createElement('div');
      portalWrap.style.position = 'fixed';
      portalWrap.style.transform = 'translate(210px, 340px)';
      const { box, editor } = createCommentBox({
        inlineTransform: 'translate(210px, 340px)',
      });
      portalWrap.appendChild(box);
      document.body.appendChild(portalWrap);

      const adapter = new HostAdapter(document);
      const targets = adapter.collectSoftGlassTargets('primary');
      const desc = targets.find((t) => t.element === box);

      expect(desc).toBeDefined();
      expect(desc?.role).toBe('popover');
      expect(desc?.mountMode).toBe('leaf-plate');
      expect(desc?.gpuGlassEligible).toBeFalsy();
      expect(desc?.disableSmoothHeight).toBe(true);
      expect(desc?.radiusPx).toBe(12);
      expect(desc?.commentEditorElement).toBe(editor);
      expect(desc?.commentContainerElement ?? null).toBeNull();
    });

    it('collects floating comment-box inside [data-testid="commentable-content"] with commentContainerElement', () => {
      const container = document.createElement('div');
      container.setAttribute('data-testid', 'commentable-content');
      container.className = 'relative isolate';
      setRect(container, { x: 40, y: 60, width: 720, height: 500 });

      const { box, editor } = createCommentBox({
        inlineTransform: 'translate(16px, 48px)',
      });
      container.appendChild(box);
      document.body.appendChild(container);

      const adapter = new HostAdapter(document);
      const desc = adapter
        .collectSoftGlassTargets('primary')
        .find((t) => t.element === box);

      expect(desc).toBeDefined();
      expect(desc?.role).toBe('popover');
      expect(desc?.mountMode).toBe('leaf-plate');
      expect(desc?.gpuGlassEligible).toBeFalsy();
      expect(desc?.disableSmoothHeight).toBe(true);
      expect(desc?.radiusPx).toBe(12);
      expect(desc?.commentEditorElement).toBe(editor);
      expect(desc?.commentContainerElement).toBe(container);
    });

    it('collects comment-box and comment-card inside [data-comment-bubble-popover="true"]', () => {
      const container = document.createElement('div');
      container.setAttribute('data-testid', 'commentable-content');

      const bubbleBoxHost = document.createElement('div');
      bubbleBoxHost.setAttribute('data-comment-bubble-popover', 'true');
      const { box, editor } = createCommentBox();
      bubbleBoxHost.appendChild(box);
      container.appendChild(bubbleBoxHost);

      const bubbleCardHost = document.createElement('div');
      bubbleCardHost.setAttribute('data-comment-bubble-popover', 'true');
      const card = createCommentCard({ rect: { x: 480, y: 200, width: 280, height: 100 } });
      bubbleCardHost.appendChild(card);
      container.appendChild(bubbleCardHost);

      document.body.appendChild(container);

      const adapter = new HostAdapter(document);
      const targets = adapter.collectSoftGlassTargets('primary');
      const boxDesc = targets.find((t) => t.element === box);
      const cardDesc = targets.find((t) => t.element === card);

      expect(boxDesc).toBeDefined();
      expect(boxDesc?.role).toBe('popover');
      expect(boxDesc?.mountMode).toBe('leaf-plate');
      expect(boxDesc?.gpuGlassEligible).toBeFalsy();
      expect(boxDesc?.disableSmoothHeight).toBe(true);
      expect(boxDesc?.radiusPx).toBe(12);
      expect(boxDesc?.commentEditorElement).toBe(editor);
      expect(boxDesc?.commentContainerElement).toBe(container);

      expect(cardDesc).toBeDefined();
      expect(cardDesc?.role).toBe('popover');
      expect(cardDesc?.mountMode).toBe('leaf-plate');
      expect(cardDesc?.gpuGlassEligible).toBeFalsy();
      expect(cardDesc?.disableSmoothHeight).toBe(true);
      expect(cardDesc?.radiusPx).toBe(12);
      expect(cardDesc?.commentContainerElement).toBe(container);
    });

    it('collects comment-box and comment-card inside [data-testid="pdf-selected-annotation-popover"]', () => {
      const pdfPopover1 = document.createElement('div');
      pdfPopover1.setAttribute('data-testid', 'pdf-selected-annotation-popover');
      const { box, editor } = createCommentBox();
      pdfPopover1.appendChild(box);
      document.body.appendChild(pdfPopover1);

      const pdfPopover2 = document.createElement('div');
      pdfPopover2.setAttribute('data-testid', 'pdf-selected-annotation-popover');
      const card = createCommentCard({ rect: { x: 460, y: 180, width: 290, height: 120 } });
      pdfPopover2.appendChild(card);
      document.body.appendChild(pdfPopover2);

      const adapter = new HostAdapter(document);
      const targets = adapter.collectSoftGlassTargets('primary');
      const boxDesc = targets.find((t) => t.element === box);
      const cardDesc = targets.find((t) => t.element === card);

      expect(boxDesc).toBeDefined();
      expect(boxDesc?.role).toBe('popover');
      expect(boxDesc?.mountMode).toBe('leaf-plate');
      expect(boxDesc?.gpuGlassEligible).toBeFalsy();
      expect(boxDesc?.disableSmoothHeight).toBe(true);
      expect(boxDesc?.radiusPx).toBe(12);
      expect(boxDesc?.commentEditorElement).toBe(editor);

      expect(cardDesc).toBeDefined();
      expect(cardDesc?.role).toBe('popover');
      expect(cardDesc?.mountMode).toBe('leaf-plate');
      expect(cardDesc?.gpuGlassEligible).toBeFalsy();
      expect(cardDesc?.disableSmoothHeight).toBe(true);
      expect(cardDesc?.radiusPx).toBe(12);
    });

    it('collects inline comment-box inside [data-testid="comment-box-row"] and inline comment-card inside [data-testid="comment-thread-row"]', () => {
      const boxRow = document.createElement('div');
      boxRow.setAttribute('data-testid', 'comment-box-row');
      boxRow.className = 'bg-background px-4 py-2';
      setRect(boxRow, { x: 20, y: 100, width: 640, height: 150 });
      const { box } = createCommentBox({ withOpaqueEditor: true });
      boxRow.appendChild(box);
      document.body.appendChild(boxRow);

      const threadRow = document.createElement('div');
      threadRow.setAttribute('data-testid', 'comment-thread-row');
      setRect(threadRow, { x: 20, y: 270, width: 640, height: 120 });
      const card = createCommentCard({ rect: { x: 36, y: 280, width: 600, height: 100 } });
      threadRow.appendChild(card);
      document.body.appendChild(threadRow);

      const adapter = new HostAdapter(document);
      const targets = adapter.collectSoftGlassTargets('primary');
      const boxDesc = targets.find((t) => t.element === box);
      const cardDesc = targets.find((t) => t.element === card);

      expect(boxDesc).toBeDefined();
      expect(boxDesc?.role).toBe('popover');
      expect(boxDesc?.mountMode).toBe('leaf-plate');
      expect(boxDesc?.gpuGlassEligible).toBeFalsy();
      expect(boxDesc?.disableSmoothHeight).toBe(true);
      expect(boxDesc?.radiusPx).toBe(12);

      expect(cardDesc).toBeDefined();
      expect(cardDesc?.role).toBe('popover');
      expect(cardDesc?.mountMode).toBe('leaf-plate');
      expect(cardDesc?.gpuGlassEligible).toBeFalsy();
      expect(cardDesc?.disableSmoothHeight).toBe(true);
      expect(cardDesc?.radiusPx).toBe(12);
    });

    it('collects document.body-portaled floating comment-card with expected popover defaults', () => {
      const card = createCommentCard({
        inlineTransform: 'translate(300px, 120px)',
      });
      document.body.appendChild(card);

      const adapter = new HostAdapter(document);
      const desc = adapter
        .collectSoftGlassTargets('primary')
        .find((t) => t.element === card);

      expect(desc).toBeDefined();
      expect(desc?.role).toBe('popover');
      expect(desc?.mountMode).toBe('leaf-plate');
      expect(desc?.gpuGlassEligible).toBeFalsy();
      expect(desc?.disableSmoothHeight).toBe(true);
      expect(desc?.radiusPx).toBe(12);
    });

    it('detects opaque [contenteditable="true"].bg-secondary commentEditorElement on floating comment-box and omits non-opaque editors', () => {
      const { box: opaqueBox, editor: opaqueEditor } = createCommentBox({
        withOpaqueEditor: true,
      });
      document.body.appendChild(opaqueBox);

      const { box: plainBox } = createCommentBox({
        withOpaqueEditor: false,
        rect: { x: 500, y: 180, width: 320, height: 140 },
      });
      const transparentEditor = document.createElement('div');
      transparentEditor.setAttribute('contenteditable', 'true');
      transparentEditor.style.backgroundColor = 'transparent';
      setRect(transparentEditor, { x: 512, y: 192, width: 296, height: 64 });
      plainBox.appendChild(transparentEditor);
      document.body.appendChild(plainBox);

      const adapter = new HostAdapter(document);
      const targets = adapter.collectSoftGlassTargets('primary');
      const opaqueDesc = targets.find((t) => t.element === opaqueBox);
      const plainDesc = targets.find((t) => t.element === plainBox);

      expect(opaqueDesc?.commentEditorElement).toBe(opaqueEditor);
      expect(plainDesc?.commentEditorElement ?? null).toBeNull();
    });

    it('skips comment-box while visibility: hidden during Floating UI measuring pass and collects once visibility: visible', () => {
      const { box } = createCommentBox({ visibility: 'hidden' });
      document.body.appendChild(box);

      const adapter = new HostAdapter(document);
      expect(
        adapter.collectSoftGlassTargets('primary').find((t) => t.element === box)
      ).toBeUndefined();

      box.style.visibility = 'visible';
      expect(
        adapter.collectSoftGlassTargets('primary').find((t) => t.element === box)
      ).toBeDefined();
    });
  });

  describe('non-nesting and security/ownership exclusions', () => {
    it('rejects comment-box and comment-card inside [data-apogee-owned="1"]', () => {
      const owned = document.createElement('div');
      owned.setAttribute('data-apogee-owned', '1');
      const { box } = createCommentBox();
      const card = createCommentCard();
      owned.appendChild(box);
      owned.appendChild(card);
      document.body.appendChild(owned);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);
      expect(els).not.toContain(box);
      expect(els).not.toContain(card);
    });

    it('rejects comment-box and comment-card inside an active browser hole while allowing data-browser-hole="false"', () => {
      const activeHole = document.createElement('div');
      activeHole.setAttribute('data-browser-hole', 'true');
      const { box: blockedBox } = createCommentBox();
      const blockedCard = createCommentCard();
      activeHole.appendChild(blockedBox);
      activeHole.appendChild(blockedCard);
      document.body.appendChild(activeHole);

      const inactiveHole = document.createElement('div');
      inactiveHole.setAttribute('data-browser-hole', 'false');
      const { box: allowedBox } = createCommentBox({
        rect: { x: 500, y: 100, width: 320, height: 140 },
      });
      inactiveHole.appendChild(allowedBox);
      document.body.appendChild(inactiveHole);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);
      expect(els).not.toContain(blockedBox);
      expect(els).not.toContain(blockedCard);
      expect(els).toContain(allowedBox);
    });

    it('enforces strict non-nesting when comment-box sits inside Prompt Composer (.surface-composer-card)', () => {
      const composer = document.createElement('div');
      composer.className = 'surface-composer-card';
      setRect(composer, { x: 40, y: 500, width: 640, height: 180 });
      const { box: nestedInComposer } = createCommentBox({
        rect: { x: 60, y: 520, width: 300, height: 120 },
      });
      composer.appendChild(nestedInComposer);
      document.body.appendChild(composer);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);

      expect(els).toContain(composer);
      expect(els).not.toContain(nestedInComposer);
    });

    it('enforces strict non-nesting when comment-card sits inside Overview panel ([data-testid="overview-panel"])', () => {
      const host = document.createElement('div');
      host.setAttribute('data-testid', 'overview-panel-host-overlay');
      setRect(host, { x: 720, y: 60, width: 320, height: 400 });
      const overview = document.createElement('div');
      overview.setAttribute('data-testid', 'overview-panel');
      setRect(overview, { x: 720, y: 60, width: 320, height: 400 });
      const nestedInOverview = createCommentCard({
        rect: { x: 736, y: 120, width: 280, height: 100 },
      });
      overview.appendChild(nestedInOverview);
      host.appendChild(overview);
      document.body.appendChild(host);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);

      expect(els.some((el) => el === host || el === overview)).toBe(true);
      expect(els).not.toContain(nestedInOverview);
    });

    it('enforces strict non-nesting when comment-box sits inside comment-card (and vice versa)', () => {
      const outerCard = createCommentCard({
        rect: { x: 40, y: 60, width: 360, height: 220 },
      });
      const { box: innerReplyBox } = createCommentBox({
        rect: { x: 56, y: 140, width: 320, height: 120 },
      });
      outerCard.appendChild(innerReplyBox);
      document.body.appendChild(outerCard);

      const { box: outerBox } = createCommentBox({
        rect: { x: 460, y: 60, width: 360, height: 220 },
      });
      const innerCard = createCommentCard({
        rect: { x: 476, y: 140, width: 320, height: 90 },
      });
      outerBox.appendChild(innerCard);
      document.body.appendChild(outerBox);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);

      expect(els).toContain(outerCard);
      expect(els).not.toContain(innerReplyBox);
      expect(els).toContain(outerBox);
      expect(els).not.toContain(innerCard);
    });

    it('enforces strict non-nesting when comment-card sits inside user-message-bubble', () => {
      const bubble = document.createElement('div');
      bubble.setAttribute('data-testid', 'user-message-bubble');
      bubble.textContent = 'User prompt text';
      setRect(bubble, { x: 100, y: 100, width: 420, height: 180 });
      const nestedCard = createCommentCard({
        rect: { x: 120, y: 140, width: 320, height: 100 },
      });
      bubble.appendChild(nestedCard);
      document.body.appendChild(bubble);

      const adapter = new HostAdapter(document);
      const els = adapter.collectSoftGlassTargets('primary').map((t) => t.element);

      expect(els).toContain(bubble);
      expect(els).not.toContain(nestedCard);
    });
  });

  describe('collectPopupFadeHosts for floating vs virtualized inline comments', () => {
    it('includes floating comment-box and comment-card with enterOnMount: true and sets side: "left" inside [data-comment-bubble-popover="true"]', () => {
      // 1. Body-portaled floating comment-box
      const { box: bodyBox } = createCommentBox({
        inlineTransform: 'translate(100px, 160px)',
      });
      document.body.appendChild(bodyBox);

      // 2. Floating comment-card inside [data-testid="commentable-content"]
      const commentable = document.createElement('div');
      commentable.setAttribute('data-testid', 'commentable-content');
      const inlineFloatingCard = createCommentCard({
        inlineTransform: 'translate(24px, 80px)',
      });
      commentable.appendChild(inlineFloatingCard);
      document.body.appendChild(commentable);

      // 3. Bubble popover comment-box and comment-card
      const bubblePopover = document.createElement('div');
      bubblePopover.setAttribute('data-comment-bubble-popover', 'true');
      setRect(bubblePopover, { x: 420, y: 140, width: 320, height: 140 });
      const { box: bubbleBox } = createCommentBox();
      bubblePopover.appendChild(bubbleBox);
      document.body.appendChild(bubblePopover);

      const bubbleCardPopover = document.createElement('div');
      bubbleCardPopover.setAttribute('data-comment-bubble-popover', 'true');
      setRect(bubbleCardPopover, { x: 420, y: 310, width: 320, height: 120 });
      const bubbleCard = createCommentCard();
      bubbleCardPopover.appendChild(bubbleCard);
      document.body.appendChild(bubbleCardPopover);

      // 4. PDF selected annotation popover comment-box
      const pdfPopover = document.createElement('div');
      pdfPopover.setAttribute('data-testid', 'pdf-selected-annotation-popover');
      setRect(pdfPopover, { x: 60, y: 340, width: 320, height: 140 });
      const { box: pdfBox } = createCommentBox();
      pdfPopover.appendChild(pdfBox);
      document.body.appendChild(pdfPopover);

      const adapter = new HostAdapter(document);
      const fadeHosts = adapter.collectPopupFadeHosts();

      const bodyDesc = fadeHosts.find((h) => h.element === bodyBox);
      expect(bodyDesc).toBeDefined();
      expect(bodyDesc?.enterOnMount).toBe(true);
      expect(bodyDesc?.timing).toBe('overlay');
      expect(bodyDesc?.hasInlinePositionTransform).toBe(true);

      const cardDesc = fadeHosts.find((h) => h.element === inlineFloatingCard);
      expect(cardDesc).toBeDefined();
      expect(cardDesc?.enterOnMount).toBe(true);
      expect(cardDesc?.timing).toBe('overlay');
      expect(cardDesc?.hasInlinePositionTransform).toBe(true);

      const bubbleBoxDesc = fadeHosts.find(
        (h) => h.element === bubbleBox || h.element === bubblePopover
      );
      expect(bubbleBoxDesc).toBeDefined();
      expect(bubbleBoxDesc?.enterOnMount).toBe(true);
      expect(bubbleBoxDesc?.side).toBe('left');

      const bubbleCardDesc = fadeHosts.find(
        (h) => h.element === bubbleCard || h.element === bubbleCardPopover
      );
      expect(bubbleCardDesc).toBeDefined();
      expect(bubbleCardDesc?.enterOnMount).toBe(true);
      expect(bubbleCardDesc?.side).toBe('left');

      const pdfDesc = fadeHosts.find(
        (h) => h.element === pdfBox || h.element === pdfPopover
      );
      expect(pdfDesc).toBeDefined();
      expect(pdfDesc?.enterOnMount).toBe(true);
    });

    it('EXCLUDES virtualized inline [data-testid="comment-box-row"] and [data-testid="comment-thread-row"] hosts', () => {
      const boxRow = document.createElement('div');
      boxRow.setAttribute('data-testid', 'comment-box-row');
      setRect(boxRow, { x: 20, y: 100, width: 640, height: 150 });
      const { box: inlineBox } = createCommentBox();
      boxRow.appendChild(inlineBox);
      document.body.appendChild(boxRow);

      const threadRow = document.createElement('div');
      threadRow.setAttribute('data-testid', 'comment-thread-row');
      setRect(threadRow, { x: 20, y: 270, width: 640, height: 120 });
      const inlineCard = createCommentCard();
      threadRow.appendChild(inlineCard);
      document.body.appendChild(threadRow);

      const adapter = new HostAdapter(document);
      const fadeHostEls = adapter.collectPopupFadeHosts().map((h) => h.element);

      expect(fadeHostEls).not.toContain(inlineBox);
      expect(fadeHostEls).not.toContain(boxRow);
      expect(fadeHostEls).not.toContain(inlineCard);
      expect(fadeHostEls).not.toContain(threadRow);
    });
  });

  describe('isIgnorableStreamingMutationRecord for comment popovers', () => {
    it('returns false when comment-box or comment-card is added, removed, or changes style (visibility: hidden -> visible)', () => {
      // Place inside a conversation viewport / commentable-content to test streaming-mutation filtering
      const convViewport = document.createElement('div');
      convViewport.setAttribute('data-testid', 'autoscroll-viewport');
      const commentable = document.createElement('div');
      commentable.setAttribute('data-testid', 'commentable-content');
      convViewport.appendChild(commentable);
      document.body.appendChild(convViewport);

      const { box } = createCommentBox({ visibility: 'hidden' });
      const card = createCommentCard({ visibility: 'hidden' });
      const wrappedBox = document.createElement('div');
      wrappedBox.appendChild(box);
      const wrappedCard = document.createElement('div');
      wrappedCard.appendChild(card);

      commentable.appendChild(wrappedBox);
      commentable.appendChild(wrappedCard);

      const adapter = new HostAdapter(document);

      // 1. Direct add & wrapped subtree add
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            addedNodes: [box] as unknown as NodeList,
          })
        )
      ).toBe(false);

      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            addedNodes: [wrappedBox] as unknown as NodeList,
          })
        )
      ).toBe(false);

      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            addedNodes: [card] as unknown as NodeList,
          })
        )
      ).toBe(false);

      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            addedNodes: [wrappedCard] as unknown as NodeList,
          })
        )
      ).toBe(false);

      // 2. Direct removal & wrapped subtree removal
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            removedNodes: [box] as unknown as NodeList,
          })
        )
      ).toBe(false);

      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'childList',
            target: commentable,
            removedNodes: [wrappedCard] as unknown as NodeList,
          })
        )
      ).toBe(false);

      // 3. Floating UI style attribute change (visibility: hidden -> visible)
      box.style.visibility = 'visible';
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'attributes',
            target: box,
            attributeName: 'style',
          })
        )
      ).toBe(false);

      card.style.visibility = 'visible';
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'attributes',
            target: card,
            attributeName: 'style',
          })
        )
      ).toBe(false);

      // 4. Ancestor wrapper style reveal (e.g. Floating UI positioning container)
      wrappedBox.style.visibility = 'visible';
      expect(
        adapter.isIgnorableStreamingMutationRecord(
          makeMutationRecord({
            type: 'attributes',
            target: wrappedBox,
            attributeName: 'style',
          })
        )
      ).toBe(false);
    });
  });

  describe('collectCanvasBackdropClearTargets for inline comment rows', () => {
    it('includes [data-testid="comment-box-row"] in backdrop transparentization targets', () => {
      const boxRow = document.createElement('div');
      boxRow.setAttribute('data-testid', 'comment-box-row');
      boxRow.className = 'bg-background px-4 py-2';
      setRect(boxRow, { x: 20, y: 120, width: 640, height: 150 });
      document.body.appendChild(boxRow);

      // Owned or browser-hole rows must still be excluded
      const ownedWrap = document.createElement('div');
      ownedWrap.setAttribute('data-apogee-owned', '1');
      const ownedRow = document.createElement('div');
      ownedRow.setAttribute('data-testid', 'comment-box-row');
      ownedWrap.appendChild(ownedRow);
      document.body.appendChild(ownedWrap);

      const holeWrap = document.createElement('div');
      holeWrap.setAttribute('data-browser-hole', 'true');
      const holeRow = document.createElement('div');
      holeRow.setAttribute('data-testid', 'comment-box-row');
      holeWrap.appendChild(holeRow);
      document.body.appendChild(holeWrap);

      const adapter = new HostAdapter(document);
      const clearTargets = adapter.collectCanvasBackdropClearTargets('primary');

      expect(clearTargets).toContain(boxRow);
      expect(clearTargets).not.toContain(ownedRow);
      expect(clearTargets).not.toContain(holeRow);
    });
  });
});
