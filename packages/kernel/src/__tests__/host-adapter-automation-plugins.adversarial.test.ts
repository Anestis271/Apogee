import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostAdapter,
  type PageScrollViewportDescriptor,
  type SoftGlassTargetDescriptor,
  type SoftGlassTargetRole,
} from '@apogee/kernel';
import { el, makeMutationRecord, mockRect, setViewportSize, type RectLike } from './_harness';

function findGlassTarget(
  targets: readonly SoftGlassTargetDescriptor[],
  node: HTMLElement
): SoftGlassTargetDescriptor | undefined {
  return targets.find((t) => t.element === node);
}

function box(node: HTMLElement, rect: RectLike): void {
  mockRect(node, rect, { setOffsetSize: true });
}

function buildAutomationListSubtree(options?: { withStickyHeader?: boolean }) {
  const view = el('div', {
    'data-testid': 'sidecars-view',
    class: 'flex flex-col h-full bg-background',
  });
  box(view, { top: 40, left: 260, width: 1180, height: 860 });

  const stickyClassHeader =
    options?.withStickyHeader === false
      ? null
      : el('div', { class: 'sticky top-0 z-10 bg-background border-b px-6 py-3' });
  if (stickyClassHeader) {
    box(stickyClassHeader, { top: 40, left: 260, width: 1180, height: 52 });
  }

  const stickyStyleHeader =
    options?.withStickyHeader === false
      ? null
      : el('div', {
          class: 'bg-background px-6 py-2',
          style: 'position: sticky; top: 52px; z-index: 9;',
        });
  if (stickyStyleHeader) {
    box(stickyStyleHeader, { top: 92, left: 260, width: 1180, height: 40 });
  }

  const listScroller = el('div', {
    class: 'flex-1 overflow-y-auto bg-background px-6 py-4',
  });
  box(listScroller, { top: 132, left: 260, width: 1180, height: 728 });

  const nonStickyPanel = el('div', { class: 'bg-background rounded-lg p-4' });
  box(nonStickyPanel, { top: 140, left: 284, width: 900, height: 400 });

  const createWithPrompt = el(
    'button',
    { 'data-testid': 'sidecar-create-with-prompt', class: 'rounded-lg px-3 py-1.5' },
    'Create with prompt'
  );
  createWithPrompt.style.borderRadius = '8px';
  box(createWithPrompt, { top: 150, left: 300, width: 180, height: 34 });

  const newButton = el(
    'button',
    { 'data-testid': 'sidecar-new-button', class: 'rounded-lg px-3 py-1.5' },
    'New automation'
  );
  newButton.style.borderRadius = '8px';
  box(newButton, { top: 150, left: 496, width: 150, height: 34 });

  const remoteCard = el('div', {
    'data-testid': 'remote-automation-chat-card',
    class: 'rounded-xl border p-4',
  });
  remoteCard.style.borderRadius = '12px';
  box(remoteCard, { top: 210, left: 300, width: 760, height: 120 });

  const remoteSetupCta = el(
    'button',
    { 'data-testid': 'remote-automation-chat-setup', class: 'bg-primary text-primary-foreground' },
    'Set up remote chat'
  );
  remoteSetupCta.style.borderRadius = '8px';
  box(remoteSetupCta, { top: 260, left: 860, width: 160, height: 34 });
  remoteCard.appendChild(remoteSetupCta);

  // Deeply nested scroller inside card (must NOT be collected as a page scroll viewport)
  const nestedInnerScroller = el('div', { class: 'overflow-y-auto max-h-24' });
  box(nestedInnerScroller, { top: 220, left: 320, width: 400, height: 60 });
  remoteCard.appendChild(nestedInnerScroller);

  nonStickyPanel.append(createWithPrompt, newButton, remoteCard);
  listScroller.appendChild(nonStickyPanel);

  if (stickyClassHeader) view.appendChild(stickyClassHeader);
  if (stickyStyleHeader) view.appendChild(stickyStyleHeader);
  view.appendChild(listScroller);

  return {
    view,
    stickyClassHeader,
    stickyStyleHeader,
    listScroller,
    nonStickyPanel,
    createWithPrompt,
    newButton,
    remoteCard,
    remoteSetupCta,
    nestedInnerScroller,
  };
}

function buildNewSidecarModalSubtree(options?: {
  triggerMode?: 'local' | 'cloud' | 'both';
  promptSibling?: HTMLElement | null;
  promptWrapperTag?: 'div' | 'section' | 'label';
  promptTag?: 'textarea' | 'input';
}) {
  const modal = el('div', {
    'data-testid': 'new-sidecar-modal',
    class: 'flex-1 overflow-y-auto bg-background p-6',
  });
  box(modal, { top: 40, left: 260, width: 1180, height: 860 });

  const formOuter = el('div', { class: 'max-w-3xl mx-auto space-y-6 bg-background' });
  box(formOuter, { top: 60, left: 360, width: 768, height: 780 });

  const triggersCard = el('div', { class: 'rounded-xl border p-4 space-y-3' });
  triggersCard.style.borderRadius = '12px';
  box(triggersCard, { top: 100, left: 360, width: 768, height: 180 });

  const mode = options?.triggerMode ?? 'local';
  let scheduleEditor: HTMLElement | null = null;
  let addTriggerBtn: HTMLElement | null = null;

  if (mode === 'local' || mode === 'both') {
    scheduleEditor = el('div', { 'data-testid': 'automation-schedule-editor' });
    box(scheduleEditor, { top: 120, left: 376, width: 700, height: 90 });
    const innerSelect = el('button', { class: 'agy-select-trigger rounded-md px-2 py-1' }, 'Daily');
    innerSelect.style.borderRadius = '6px';
    box(innerSelect, { top: 130, left: 384, width: 140, height: 32 });
    scheduleEditor.appendChild(innerSelect);
    triggersCard.appendChild(scheduleEditor);
  }

  if (mode === 'cloud' || mode === 'both') {
    addTriggerBtn = el(
      'button',
      { 'data-testid': 'new-sidecar-add-trigger', class: 'rounded-md px-3 py-1.5' },
      'Add trigger'
    );
    box(addTriggerBtn, { top: 220, left: 376, width: 140, height: 32 });
    triggersCard.appendChild(addTriggerBtn);
  }

  const standaloneSelectTrigger = el(
    'button',
    { class: 'agy-select-trigger rounded-md px-2 py-1' },
    'Timezone'
  );
  box(standaloneSelectTrigger, { top: 220, left: 530, width: 160, height: 32 });
  triggersCard.appendChild(standaloneSelectTrigger);

  const promptWrapper = el(options?.promptWrapperTag ?? 'div', {
    class: 'rounded-xl border overflow-hidden',
  });
  promptWrapper.style.borderRadius = '12px';
  box(promptWrapper, { top: 310, left: 360, width: 768, height: 180 });

  const promptEl = el(options?.promptTag ?? 'textarea', {
    'data-testid': 'new-sidecar-prompt',
    class: 'w-full min-h-[140px] bg-transparent p-3 overflow-y-auto',
  });
  box(promptEl, { top: 312, left: 362, width: 764, height: 176 });
  promptWrapper.appendChild(promptEl);
  if (options?.promptSibling) {
    promptWrapper.appendChild(options.promptSibling);
  }

  const submitCta = el(
    'button',
    { 'data-testid': 'new-sidecar-submit', class: 'bg-primary text-primary-foreground rounded-lg' },
    'Create'
  );
  submitCta.style.borderRadius = '8px';
  box(submitCta, { top: 520, left: 980, width: 140, height: 36 });

  formOuter.append(triggersCard, promptWrapper, submitCta);
  modal.appendChild(formOuter);

  return {
    modal,
    formOuter,
    triggersCard,
    scheduleEditor,
    addTriggerBtn,
    standaloneSelectTrigger,
    promptWrapper,
    promptEl,
    submitCta,
  };
}

function buildSpotlightSubtree(options?: {
  container?: 'featured-carousel' | 'spotlight-host' | 'both' | 'none';
}) {
  const card = el('div', { class: 'agy-spotlight-card rounded-3xl relative p-6' });
  card.style.borderRadius = '24px';
  box(card, { top: 150, left: 300, width: 960, height: 240 });

  const stage = el('div', { class: 'agy-spotlight-stage relative' });
  box(stage, { top: 150, left: 300, width: 420, height: 240 });

  const backdropA = el('div', { class: 'absolute inset-0 -z-10 bg-background' });
  box(backdropA, { top: 150, left: 300, width: 420, height: 240 });
  const backdropB = el('div', { class: 'absolute inset-0 -z-10' });
  box(backdropB, { top: 150, left: 300, width: 420, height: 240 });

  // Non-div decoy inside stage + outside-stage div decoy
  const spanDecoy = el('span', { class: 'absolute inset-0 -z-10' });
  const tileA = el('div', { class: 'agy-spotlight-sway-shell rounded-xl' });
  box(tileA, { top: 190, left: 340, width: 64, height: 64 });
  const tileB = el('div', { class: 'agy-spotlight-sway-shell rounded-xl' });
  box(tileB, { top: 220, left: 430, width: 64, height: 64 });

  stage.append(backdropA, backdropB, spanDecoy, tileA, tileB);

  const outsideStageBackdropDecoy = el('div', { class: 'absolute inset-0 -z-10' });
  card.append(stage, outsideStageBackdropDecoy);

  const mode = options?.container ?? 'both';
  let root: HTMLElement = card;
  let hostEl: HTMLElement | null = null;
  let carouselEl: HTMLElement | null = null;

  if (mode === 'spotlight-host' || mode === 'both') {
    hostEl = el('div', { class: 'agy-spotlight-host' });
    box(hostEl, { top: 150, left: 300, width: 960, height: 240 });
    hostEl.appendChild(root);
    root = hostEl;
  }
  if (mode === 'featured-carousel' || mode === 'both') {
    carouselEl = el('div', { 'data-testid': 'featured-carousel' });
    box(carouselEl, { top: 150, left: 300, width: 960, height: 240 });
    carouselEl.appendChild(root);
    root = carouselEl;
  }

  return {
    root,
    carouselEl,
    hostEl,
    card,
    stage,
    backdropA,
    backdropB,
    spanDecoy,
    outsideStageBackdropDecoy,
    tileA,
    tileB,
  };
}

function buildPluginsPageSubtree(options?: {
  tab?: 'marketplace' | 'installed';
  withStickyHeader?: boolean;
  stickyStyleOnly?: boolean;
  cardCount?: number;
}) {
  const pageRoot = el('div', {
    class: 'flex flex-col h-full bg-background',
  });
  box(pageRoot, { top: 40, left: 260, width: 1180, height: 860 });

  const scroller = el('div', {
    class: 'flex-1 overflow-y-auto',
  });
  box(scroller, { top: 40, left: 260, width: 1180, height: 860 });

  let stickyHeader: HTMLElement | null = null;
  if (options?.withStickyHeader !== false) {
    stickyHeader = options?.stickyStyleOnly
      ? el('div', {
          class: 'top-0 z-10 bg-background border-b px-6 py-3',
          style: 'position: sticky; top: 0;',
        })
      : el('div', { class: 'sticky top-0 z-10 bg-background border-b px-6 py-3' });
    box(stickyHeader, { top: 40, left: 260, width: 1180, height: 92 });
  }

  const tabs = el('div', { 'data-testid': 'plugins-tabs', class: 'inline-flex rounded-lg p-1' });
  tabs.style.borderRadius = '10px';
  box(tabs, { top: 52, left: 284, width: 220, height: 34 });

  const envSwitcher = el('button', {
    'data-testid': 'customizations-environment-switcher',
    class: 'rounded-lg px-3 py-1.5',
  });
  envSwitcher.style.borderRadius = '8px';
  box(envSwitcher, { top: 52, left: 520, width: 140, height: 34 });

  const searchField = el('div', { class: 'agy-field rounded-lg px-3 py-1.5' });
  searchField.style.borderRadius = '10px';
  box(searchField, { top: 92, left: 284, width: 320, height: 34 });
  const searchInput = el('input', {
    'data-testid': 'customizations-search',
    type: 'search',
    placeholder: 'Search plugins',
  });
  box(searchInput, { top: 94, left: 292, width: 300, height: 30 });
  searchField.appendChild(searchInput);

  const filterBtn = el(
    'button',
    { 'data-testid': 'marketplace-filter-button', class: 'rounded-lg px-3 py-1.5' },
    'Filter'
  );
  filterBtn.style.borderRadius = '8px';
  box(filterBtn, { top: 92, left: 620, width: 96, height: 34 });

  if (stickyHeader) {
    stickyHeader.append(tabs, envSwitcher, searchField, filterBtn);
    scroller.appendChild(stickyHeader);
  } else {
    scroller.append(tabs, envSwitcher, searchField, filterBtn);
  }

  const tab = options?.tab ?? 'marketplace';
  const body = el('div', {
    'data-testid': tab === 'marketplace' ? 'customizations-marketplace' : 'customizations-installed',
    class: 'bg-background px-6 py-4 space-y-6',
  });
  box(body, { top: 140, left: 260, width: 1180, height: 760 });

  const spotlight = tab === 'marketplace' ? buildSpotlightSubtree({ container: 'both' }) : null;
  if (spotlight) {
    body.appendChild(spotlight.root);
  }

  const grid = el('div', { class: 'grid grid-cols-3 gap-4 bg-background' });
  const cards: HTMLElement[] = [];
  const cardCount = options?.cardCount ?? 6;
  for (let i = 0; i < cardCount; i += 1) {
    const c = el('div', {
      'data-testid': 'customization-card',
      class: 'rounded-xl border p-4',
    });
    c.style.borderRadius = '12px';
    box(c, { top: 420 + Math.floor(i / 3) * 160, left: 284 + (i % 3) * 360, width: 340, height: 140 });
    cards.push(c);
    grid.appendChild(c);
  }

  body.appendChild(grid);
  scroller.appendChild(body);
  pageRoot.appendChild(scroller);

  return {
    pageRoot,
    scroller,
    stickyHeader,
    tabs,
    envSwitcher,
    searchField,
    searchInput,
    filterBtn,
    body,
    spotlight,
    grid,
    cards,
  };
}

function buildPluginDetailSubtree() {
  const detail = el('div', {
    'data-testid': 'plugin-detail',
    class: 'flex flex-col h-full bg-background',
  });
  box(detail, { top: 40, left: 260, width: 1180, height: 860 });

  const scroller = el('div', {
    class: 'flex-1 overflow-y-auto p-6',
  });
  box(scroller, { top: 40, left: 260, width: 1180, height: 860 });

  const nonStickySection = el('div', { class: 'bg-background space-y-4' });
  box(nonStickySection, { top: 64, left: 284, width: 960, height: 500 });

  const stickyHeaderDecoy = el('div', { class: 'sticky top-0 bg-background py-2' });
  box(stickyHeaderDecoy, { top: 40, left: 284, width: 960, height: 48 });

  const stickyStyleDecoy = el('div', {
    class: 'bg-background py-2',
    style: 'position: sticky; top: 48px;',
  });
  box(stickyStyleDecoy, { top: 88, left: 284, width: 960, height: 40 });

  const promptList = el('div', {
    'data-testid': 'plugin-suggested-prompt-list',
    class: 'rounded-xl border p-4 space-y-2',
  });
  promptList.style.borderRadius = '12px';
  box(promptList, { top: 200, left: 284, width: 760, height: 180 });

  nonStickySection.append(stickyHeaderDecoy, stickyStyleDecoy, promptList);
  scroller.appendChild(nonStickySection);
  detail.appendChild(scroller);

  return { detail, scroller, nonStickySection, stickyHeaderDecoy, stickyStyleDecoy, promptList };
}

describe('Adversarial: HostAdapter Automation (/sidecars) & Plugins (/customizations) Stage Transparency, Scroll Viewports, Spotlight & Curated Soft Glass', () => {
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
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ==========================================================================
  // 1. SoftGlassTargetRole Contract + Backdrop Clear & No-Bg-Transition
  // ==========================================================================

  describe('1. collectCanvasBackdropClearTargets("primary") & collectStageNoBgTransitionTargets()', () => {
    it('supports page-card and page-control in SoftGlassTargetRole type contract', () => {
      const roles: SoftGlassTargetRole[] = ['page-card', 'page-control'];
      expect(roles).toEqual(['page-card', 'page-control']);
    });

    it('clears [data-testid="sidecars-view"] and non-sticky .bg-background descendants while NEVER clearing .sticky or inline position:sticky headers', () => {
      const auto = buildAutomationListSubtree();
      const modal = buildNewSidecarModalSubtree();
      auto.view.appendChild(modal.modal);
      document.body.appendChild(auto.view);

      const clearTargets = host.collectCanvasBackdropClearTargets('primary');
      const noBgTargets = host.collectStageNoBgTransitionTargets();

      for (const expected of [auto.view, auto.listScroller, auto.nonStickyPanel, modal.modal, modal.formOuter]) {
        expect(clearTargets, `stageClear must include ${expected.getAttribute('data-testid') ?? expected.className}`).toContain(expected);
        expect(noBgTargets, `noBgTransition must include ${expected.getAttribute('data-testid') ?? expected.className}`).toContain(expected);
      }

      expect(clearTargets).not.toContain(auto.stickyClassHeader);
      expect(clearTargets).not.toContain(auto.stickyStyleHeader);
      expect(noBgTargets).not.toContain(auto.stickyClassHeader);
      expect(noBgTargets).not.toContain(auto.stickyStyleHeader);
    });

    it('clears [data-testid="plugin-detail"] and non-sticky .bg-background descendants while NEVER clearing sticky headers inside it', () => {
      const detail = buildPluginDetailSubtree();
      document.body.appendChild(detail.detail);

      const clearTargets = host.collectCanvasBackdropClearTargets('primary');
      const noBgTargets = host.collectStageNoBgTransitionTargets();

      expect(clearTargets).toContain(detail.detail);
      expect(clearTargets).toContain(detail.nonStickySection);
      expect(noBgTargets).toContain(detail.detail);
      expect(noBgTargets).toContain(detail.nonStickySection);

      expect(clearTargets).not.toContain(detail.stickyHeaderDecoy);
      expect(clearTargets).not.toContain(detail.stickyStyleDecoy);
      expect(noBgTargets).not.toContain(detail.stickyHeaderDecoy);
      expect(noBgTargets).not.toContain(detail.stickyStyleDecoy);
    });

    it('clears Plugins Marketplace/Installed outer .bg-background root and non-sticky descendants for EACH of the 4 anchors independently (even when anchor lives inside sticky header) without clearing sticky headers or duplicating entries', () => {
      const anchorBuilders: Array<{
        name: string;
        build: () => { pageRoot: HTMLElement; stickyHeader: HTMLElement; nonStickyDesc: HTMLElement };
      }> = [
        {
          name: 'plugins-tabs inside direct-child .sticky.bg-background header',
          build: () => {
            const pageRoot = el('div', { class: 'flex-1 overflow-y-auto bg-background' });
            const stickyHeader = el('div', { class: 'sticky top-0 bg-background' });
            stickyHeader.appendChild(el('div', { 'data-testid': 'plugins-tabs' }));
            const nonStickyDesc = el('div', { class: 'bg-background p-4' });
            pageRoot.append(stickyHeader, nonStickyDesc);
            return { pageRoot, stickyHeader, nonStickyDesc };
          },
        },
        {
          name: 'customizations-search inside inline style="position: sticky" .bg-background header',
          build: () => {
            const pageRoot = el('div', { class: 'flex-1 overflow-y-auto bg-background' });
            const stickyHeader = el('div', {
              class: 'bg-background',
              style: 'position: sticky; top: 0;',
            });
            const field = el('div', { class: 'agy-field' });
            field.appendChild(el('input', { 'data-testid': 'customizations-search' }));
            stickyHeader.appendChild(field);
            const nonStickyDesc = el('div', { class: 'bg-background p-4' });
            pageRoot.append(stickyHeader, nonStickyDesc);
            return { pageRoot, stickyHeader, nonStickyDesc };
          },
        },
        {
          name: 'customizations-marketplace alone',
          build: () => {
            const pageRoot = el('div', { class: 'flex-1 overflow-y-auto bg-background' });
            const stickyHeader = el('div', { class: 'sticky top-0 bg-background' });
            const nonStickyDesc = el('div', {
              'data-testid': 'customizations-marketplace',
              class: 'bg-background p-4',
            });
            pageRoot.append(stickyHeader, nonStickyDesc);
            return { pageRoot, stickyHeader, nonStickyDesc };
          },
        },
        {
          name: 'customizations-installed alone',
          build: () => {
            const pageRoot = el('div', { class: 'flex-1 overflow-y-auto bg-background' });
            const stickyHeader = el('div', { class: 'sticky top-0 bg-background' });
            const nonStickyDesc = el('div', {
              'data-testid': 'customizations-installed',
              class: 'bg-background p-4',
            });
            pageRoot.append(stickyHeader, nonStickyDesc);
            return { pageRoot, stickyHeader, nonStickyDesc };
          },
        },
      ];

      for (const tc of anchorBuilders) {
        document.body.replaceChildren();
        const { pageRoot, stickyHeader, nonStickyDesc } = tc.build();
        document.body.appendChild(pageRoot);

        const clearTargets = host.collectCanvasBackdropClearTargets('primary');
        const noBgTargets = host.collectStageNoBgTransitionTargets();

        expect(clearTargets, `${tc.name}: outer pageRoot cleared`).toContain(pageRoot);
        expect(clearTargets, `${tc.name}: non-sticky descendant cleared`).toContain(nonStickyDesc);
        expect(clearTargets, `${tc.name}: stickyHeader NEVER cleared`).not.toContain(stickyHeader);
        expect(clearTargets.filter((n) => n === pageRoot), `${tc.name}: no duplicate pageRoot`).toHaveLength(1);

        expect(noBgTargets, `${tc.name}: noBgTransition outer pageRoot`).toContain(pageRoot);
        expect(noBgTargets, `${tc.name}: noBgTransition nonStickyDesc`).toContain(nonStickyDesc);
        expect(noBgTargets, `${tc.name}: stickyHeader NEVER in noBgTransition`).not.toContain(stickyHeader);
      }

      // Combined full page deduplication check
      document.body.replaceChildren();
      const full = buildPluginsPageSubtree({ tab: 'marketplace' });
      document.body.appendChild(full.pageRoot);
      const combinedClear = host.collectCanvasBackdropClearTargets('primary');
      expect(combinedClear.filter((n) => n === full.pageRoot)).toHaveLength(1);
      expect(combinedClear).toContain(full.body);
      expect(combinedClear).toContain(full.grid);
      expect(combinedClear).not.toContain(full.stickyHeader);
    });

    it('strictly refuses to clear Automation/Plugins/generic .bg-background inside .settings-modal-container, [role="dialog"], [role="alertdialog"], [data-browser-hole], [data-apogee-owned="1"], or unrelated page surfaces', () => {
      const protectedWrappers: Array<{ label: string; wrap: HTMLElement }> = [
        { label: '.settings-modal-container', wrap: el('div', { class: 'settings-modal-container' }) },
        { label: '[role="dialog"]', wrap: el('div', { role: 'dialog' }) },
        { label: '[role="alertdialog"]', wrap: el('div', { role: 'alertdialog' }) },
        { label: '[data-browser-hole="true"]', wrap: el('div', { 'data-browser-hole': 'true' }) },
        { label: '[data-apogee-owned="1"]', wrap: el('div', { 'data-apogee-owned': '1' }) },
      ];

      const forbiddenNodes: HTMLElement[] = [];
      for (const { wrap } of protectedWrappers) {
        const auto = buildAutomationListSubtree();
        const plugins = buildPluginsPageSubtree({ tab: 'marketplace' });
        const detail = buildPluginDetailSubtree();
        wrap.append(auto.view, plugins.pageRoot, detail.detail);
        document.body.appendChild(wrap);
        forbiddenNodes.push(
          auto.view,
          auto.listScroller,
          auto.nonStickyPanel,
          plugins.pageRoot,
          plugins.body,
          detail.detail,
          detail.nonStickySection
        );
      }

      // Unrelated .bg-background outside Automation/Plugins/Conversation/SidePanel
      const unrelatedRoot = el('div', { class: 'bg-background p-6' });
      const unrelatedChild = el('div', { class: 'bg-background p-2' });
      unrelatedRoot.appendChild(unrelatedChild);
      document.body.appendChild(unrelatedRoot);
      forbiddenNodes.push(unrelatedRoot, unrelatedChild);

      const clearTargets = host.collectCanvasBackdropClearTargets('primary');
      const noBgTargets = host.collectStageNoBgTransitionTargets();

      for (const node of forbiddenNodes) {
        expect(clearTargets).not.toContain(node);
        expect(noBgTargets).not.toContain(node);
      }
    });
  });

  // ==========================================================================
  // 2. collectPageScrollViewports()
  // ==========================================================================

  describe('2. collectPageScrollViewports()', () => {
    it('collects direct vertical scroll containers in [data-testid="sidecars-view"] (list scroller + new-sidecar-modal), Plugins page root with direct-child .sticky.bg-background, and [data-testid="plugin-detail"] (stickyHeader: null)', () => {
      const auto = buildAutomationListSubtree();
      const modal = buildNewSidecarModalSubtree();
      auto.view.appendChild(modal.modal);

      // Horizontal-only direct child inside sidecars-view must NOT be collected
      const horizontalOnly = el('div', { class: 'overflow-x-auto overflow-y-hidden' });
      box(horizontalOnly, { top: 40, left: 260, width: 1180, height: 48 });
      auto.view.appendChild(horizontalOnly);

      // Non-scrolling direct child inside sidecars-view must NOT be collected
      const staticDiv = el('div', { class: 'flex items-center' });
      box(staticDiv, { top: 40, left: 260, width: 1180, height: 48 });
      auto.view.appendChild(staticDiv);

      const plugins = buildPluginsPageSubtree({ tab: 'marketplace' });
      const detail = buildPluginDetailSubtree();

      document.body.append(auto.view, plugins.pageRoot, detail.detail);

      const viewports = host.collectPageScrollViewports();
      const byScroller = new Map<HTMLElement, PageScrollViewportDescriptor>(
        viewports.map((v) => [v.scroller, v])
      );

      // 1. Automation list scroller + new-sidecar-modal
      expect(byScroller.has(auto.listScroller)).toBe(true);
      expect(byScroller.has(modal.modal)).toBe(true);
      expect(byScroller.has(auto.nestedInnerScroller)).toBe(false);
      expect(byScroller.has(horizontalOnly)).toBe(false);
      expect(byScroller.has(staticDiv)).toBe(false);
      expect(byScroller.has(modal.promptEl)).toBe(false);

      // 2. Plugins Marketplace/Installed page root vertical scroller with direct child stickyHeader
      const pluginsDesc = byScroller.get(plugins.scroller);
      expect(pluginsDesc).toBeDefined();
      expect(pluginsDesc!.stickyHeader).toBe(plugins.stickyHeader);

      // 3. Plugin Detail vertical scroller with stickyHeader strictly null
      const detailDesc = byScroller.get(detail.scroller);
      expect(detailDesc).toBeDefined();
      expect(detailDesc!.stickyHeader).toBeNull();

      // Zero duplicates across all descriptors
      expect(viewports.length).toBe(byScroller.size);
    });

    it('detects inline style="overflow-y: auto|scroll" viewports and returns stickyHeader: null when .sticky.bg-background is nested non-directly or Apogee-owned', () => {
      const pageRoot = el('div', {
        class: 'flex flex-col h-full bg-background',
      });
      box(pageRoot, { top: 40, left: 260, width: 1180, height: 860 });

      const scroller = el('div', {
        style: 'overflow-y: auto;',
      });
      box(scroller, { top: 40, left: 260, width: 1180, height: 860 });

      // Trap 1: .sticky.bg-background wrapped inside a non-direct wrapper
      const wrapper = el('div');
      const nestedSticky = el('div', { class: 'sticky top-0 bg-background' });
      wrapper.appendChild(nestedSticky);

      // Trap 2: direct child .sticky.bg-background marked data-apogee-owned="1"
      const ownedSticky = el('div', {
        class: 'sticky top-0 bg-background',
        'data-apogee-owned': '1',
      });

      const installed = el('div', { 'data-testid': 'customizations-installed' });
      scroller.append(wrapper, ownedSticky, installed);
      pageRoot.appendChild(scroller);
      document.body.appendChild(pageRoot);

      const viewports = host.collectPageScrollViewports();
      const found = viewports.find((v) => v.scroller === scroller);
      expect(found).toBeDefined();
      expect(found!.stickyHeader).toBeNull();
    });

    it('ignores Automation/Plugins/Plugin Detail scroll viewports inside owned, browser-hole, dialog, alertdialog, and settings-modal-container subtrees', () => {
      const traps = [
        el('div', { 'data-apogee-owned': '1' }),
        el('div', { 'data-browser-hole': 'true' }),
        el('div', { role: 'dialog' }),
        el('div', { role: 'alertdialog' }),
        el('div', { class: 'settings-modal-container' }),
      ];

      for (const trap of traps) {
        const auto = buildAutomationListSubtree();
        const modal = buildNewSidecarModalSubtree();
        auto.view.appendChild(modal.modal);
        const plugins = buildPluginsPageSubtree({ tab: 'installed' });
        const detail = buildPluginDetailSubtree();
        trap.append(auto.view, plugins.pageRoot, detail.detail);
        document.body.appendChild(trap);
      }

      expect(host.collectPageScrollViewports()).toHaveLength(0);
    });
  });

  // ==========================================================================
  // 3. collectSpotlightChrome()
  // ==========================================================================

  describe('3. collectSpotlightChrome()', () => {
    it('collects stages, div backdrops inside stages, and sway-shell tiles for .agy-spotlight-card inside [data-testid="featured-carousel"] or .agy-spotlight-host and deduplicates when both wrap it', () => {
      const viaCarouselOnly = buildSpotlightSubtree({ container: 'featured-carousel' });
      const viaHostOnly = buildSpotlightSubtree({ container: 'spotlight-host' });
      const viaBoth = buildSpotlightSubtree({ container: 'both' });
      const uncontainedDecoy = buildSpotlightSubtree({ container: 'none' });

      document.body.append(
        viaCarouselOnly.root,
        viaHostOnly.root,
        viaBoth.root,
        uncontainedDecoy.root
      );

      const chrome = host.collectSpotlightChrome();

      expect(chrome.stages).toHaveLength(3);
      expect(chrome.stages).toContain(viaCarouselOnly.stage);
      expect(chrome.stages).toContain(viaHostOnly.stage);
      expect(chrome.stages).toContain(viaBoth.stage);
      expect(chrome.stages).not.toContain(uncontainedDecoy.stage);

      expect(chrome.backdrops).toHaveLength(6);
      for (const s of [viaCarouselOnly, viaHostOnly, viaBoth]) {
        expect(chrome.backdrops).toContain(s.backdropA);
        expect(chrome.backdrops).toContain(s.backdropB);
        // Non-div span and outside-stage div decoys MUST be rejected
        expect(chrome.backdrops).not.toContain(s.spanDecoy);
        expect(chrome.backdrops).not.toContain(s.outsideStageBackdropDecoy);
      }
      expect(chrome.backdrops).not.toContain(uncontainedDecoy.backdropA);

      expect(chrome.tiles).toHaveLength(6);
      for (const s of [viaCarouselOnly, viaHostOnly, viaBoth]) {
        expect(chrome.tiles).toContain(s.tileA);
        expect(chrome.tiles).toContain(s.tileB);
      }
      expect(chrome.tiles).not.toContain(uncontainedDecoy.tileA);
    });

    it('excludes Spotlight chrome inside owned, browser-hole, dialog, alertdialog, and .settings-modal-container subtrees (both ancestor-level and child-level)', () => {
      const ancestorTraps = [
        el('div', { 'data-apogee-owned': '1' }),
        el('div', { 'data-browser-hole': 'true' }),
        el('div', { role: 'dialog' }),
        el('div', { role: 'alertdialog' }),
        el('div', { class: 'settings-modal-container' }),
      ];

      for (const trap of ancestorTraps) {
        trap.appendChild(buildSpotlightSubtree({ container: 'both' }).root);
        document.body.appendChild(trap);
      }

      // Valid spotlight with individually owned/browser-hole children
      const valid = buildSpotlightSubtree({ container: 'featured-carousel' });
      valid.backdropB.setAttribute('data-apogee-owned', '1');
      const backdropHoleDecoy = el('div', {
        class: 'absolute inset-0 -z-10',
        'data-browser-hole': 'true',
      });
      valid.stage.appendChild(backdropHoleDecoy);
      valid.tileB.setAttribute('data-browser-hole', 'true');
      document.body.appendChild(valid.root);

      const chrome = host.collectSpotlightChrome();
      expect(chrome.stages).toEqual([valid.stage]);
      expect(chrome.backdrops).toEqual([valid.backdropA]);
      expect(chrome.tiles).toEqual([valid.tileA]);
    });
  });

  // ==========================================================================
  // 4. collectImmediateStageFastTargets(records)
  // ==========================================================================

  describe('4. collectImmediateStageFastTargets(records) — zero-reflow synchronous fast-path', () => {
    it('pre-stamps newly added Automation, Plugin Detail, Plugins roots, sticky headers, and Spotlight chrome with ZERO layout reflows (0 getBoundingClientRect / offsetWidth / offsetHeight calls)', () => {
      const auto = buildAutomationListSubtree();
      const plugins = buildPluginsPageSubtree({ tab: 'marketplace' });
      const detail = buildPluginDetailSubtree();

      document.body.append(auto.view, plugins.pageRoot, detail.detail);

      const gbcrSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const offsetWSpy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get');
      const offsetHSpy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get');

      const records: MutationRecord[] = [
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [auto.view, plugins.pageRoot, detail.detail],
        }),
      ];

      const fast = host.collectImmediateStageFastTargets(records);

      expect(gbcrSpy, 'fast-path MUST NOT call getBoundingClientRect').not.toHaveBeenCalled();
      expect(offsetWSpy, 'fast-path MUST NOT read offsetWidth').not.toHaveBeenCalled();
      expect(offsetHSpy, 'fast-path MUST NOT read offsetHeight').not.toHaveBeenCalled();

      // Stage clear + noBgTransition inclusions
      for (const node of [
        auto.view,
        auto.listScroller,
        auto.nonStickyPanel,
        plugins.pageRoot,
        plugins.body,
        plugins.grid,
        detail.detail,
        detail.nonStickySection,
      ]) {
        expect(fast.stageClear).toContain(node);
        expect(fast.noBgTransition).toContain(node);
      }

      // Sticky headers MUST NEVER leak into stageClear or noBgTransition
      for (const sticky of [
        auto.stickyClassHeader!,
        auto.stickyStyleHeader!,
        plugins.stickyHeader!,
        detail.stickyHeaderDecoy,
        detail.stickyStyleDecoy,
      ]) {
        expect(fast.stageClear).not.toContain(sticky);
        expect(fast.noBgTransition).not.toContain(sticky);
      }

      // Plugins sticky header MUST be pre-stamped via pageStickyHeaders
      expect(fast.pageStickyHeaders ?? []).toContain(plugins.stickyHeader);

      // Spotlight chrome fast targets
      expect(fast.spotlightStages ?? []).toContain(plugins.spotlight!.stage);
      expect(fast.spotlightBackdrops ?? []).toContain(plugins.spotlight!.backdropA);
      expect(fast.spotlightBackdrops ?? []).toContain(plugins.spotlight!.backdropB);
      expect(fast.spotlightBackdrops ?? []).not.toContain(plugins.spotlight!.spanDecoy);
      expect(fast.spotlightBackdrops ?? []).not.toContain(
        plugins.spotlight!.outsideStageBackdropDecoy
      );
      expect(fast.spotlightTiles ?? []).toContain(plugins.spotlight!.tileA);
      expect(fast.spotlightTiles ?? []).toContain(plugins.spotlight!.tileB);
    });

    it('handles incremental subtree additions into an existing Plugins page root (e.g. tab switch or late spotlight mount)', () => {
      const pageRoot = el('div', { class: 'flex-1 overflow-y-auto bg-background' });
      const stickyHeader = el('div', { class: 'sticky top-0 bg-background' });
      stickyHeader.appendChild(el('div', { 'data-testid': 'plugins-tabs' }));
      pageRoot.appendChild(stickyHeader);
      document.body.appendChild(pageRoot);

      // Incremental addition: spotlight + installed section added later into existing pageRoot
      const marketplace = el('div', {
        'data-testid': 'customizations-marketplace',
        class: 'bg-background',
      });
      const spotlight = buildSpotlightSubtree({ container: 'featured-carousel' });
      marketplace.appendChild(spotlight.root);
      pageRoot.appendChild(marketplace);

      const fast = host.collectImmediateStageFastTargets([
        makeMutationRecord({
          type: 'childList',
          target: pageRoot,
          addedNodes: [marketplace],
        }),
      ]);

      expect(fast.stageClear).toContain(marketplace);
      expect(fast.noBgTransition).toContain(marketplace);
      expect(fast.spotlightStages ?? []).toContain(spotlight.stage);
      expect(fast.spotlightBackdrops ?? []).toContain(spotlight.backdropA);
      expect(fast.spotlightTiles ?? []).toContain(spotlight.tileA);
    });

    it('rejects newly added Automation/Plugins/Spotlight subtrees inside owned, browser-hole, dialog, alertdialog, and .settings-modal-container nodes and survives text/empty records', () => {
      const protectedWraps = [
        el('div', { 'data-apogee-owned': '1' }),
        el('div', { 'data-browser-hole': 'true' }),
        el('div', { role: 'dialog' }),
        el('div', { role: 'alertdialog' }),
        el('div', { class: 'settings-modal-container' }),
      ];

      const records: MutationRecord[] = [
        makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [] }),
        makeMutationRecord({
          type: 'childList',
          target: document.body,
          addedNodes: [document.createTextNode('plain text')],
        }),
      ];

      for (const wrap of protectedWraps) {
        const auto = buildAutomationListSubtree();
        const plugins = buildPluginsPageSubtree({ tab: 'marketplace' });
        const detail = buildPluginDetailSubtree();
        wrap.append(auto.view, plugins.pageRoot, detail.detail);
        document.body.appendChild(wrap);

        // Both adding the wrapper itself AND adding child nodes inside the protected wrapper
        records.push(
          makeMutationRecord({
            type: 'childList',
            target: document.body,
            addedNodes: [wrap],
          }),
          makeMutationRecord({
            type: 'childList',
            target: wrap,
            addedNodes: [auto.view, plugins.pageRoot, detail.detail],
          })
        );
      }

      const fast = host.collectImmediateStageFastTargets(records);
      expect(fast.stageClear).toHaveLength(0);
      expect(fast.noBgTransition).toHaveLength(0);
      expect(fast.pageStickyHeaders ?? []).toHaveLength(0);
      expect(fast.spotlightStages ?? []).toHaveLength(0);
      expect(fast.spotlightBackdrops ?? []).toHaveLength(0);
      expect(fast.spotlightTiles ?? []).toHaveLength(0);
    });
  });

  // ==========================================================================
  // 5. collectSidebarAccentHighlights()
  // ==========================================================================

  describe('5. collectSidebarAccentHighlights()', () => {
    it('includes active [data-testid="automations-button"].bg-sidebar-secondary and [data-testid="plugins-button"].bg-sidebar-secondary while excluding inactive, hover-only, and owned buttons', () => {
      const nav = el('nav', { role: 'navigation', class: 'bg-sidebar' });

      const activeAuto = el('button', {
        'data-testid': 'automations-button',
        class: 'flex items-center rounded-md bg-sidebar-secondary',
      });
      const activePlugins = el('button', {
        'data-testid': 'plugins-button',
        class: 'flex items-center rounded-md bg-sidebar-secondary',
      });

      const inactiveAuto = el('button', {
        'data-testid': 'automations-button',
        class: 'flex items-center rounded-md bg-transparent',
      });
      const hoverOnlyPlugins = el('button', {
        'data-testid': 'plugins-button',
        class: 'flex items-center rounded-md hover:bg-sidebar-secondary',
      });

      const selfOwnedAuto = el('button', {
        'data-testid': 'automations-button',
        class: 'bg-sidebar-secondary',
        'data-apogee-owned': '1',
      });
      const ownedWrap = el('div', { 'data-apogee-owned': '1' });
      const nestedOwnedPlugins = el('button', {
        'data-testid': 'plugins-button',
        class: 'bg-sidebar-secondary',
      });
      ownedWrap.appendChild(nestedOwnedPlugins);

      nav.append(
        activeAuto,
        activePlugins,
        inactiveAuto,
        hoverOnlyPlugins,
        selfOwnedAuto,
        ownedWrap
      );
      document.body.appendChild(nav);

      const { accents } = host.collectSidebarAccentHighlights();
      expect(accents).toContain(activeAuto);
      expect(accents).toContain(activePlugins);
      expect(accents).not.toContain(inactiveAuto);
      expect(accents).not.toContain(hoverOnlyPlugins);
      expect(accents).not.toContain(selfOwnedAuto);
      expect(accents).not.toContain(nestedOwnedPlugins);
    });
  });

  // ==========================================================================
  // 6. collectSoftGlassTargets('primary')
  // ==========================================================================

  describe('6. collectSoftGlassTargets("primary") — curated Automation & Plugins controls, scoping & hard exclusions', () => {
    it('collects Automation list curated controls strictly inside [data-testid="sidecars-view"] and excludes out-of-scope decoys and solid CTA buttons', () => {
      const auto = buildAutomationListSubtree();
      document.body.appendChild(auto.view);

      // Out-of-scope decoys placed directly in document.body (outside sidecars-view)
      const strayCreatePrompt = el('button', { 'data-testid': 'sidecar-create-with-prompt' });
      box(strayCreatePrompt, { top: 60, left: 60, width: 180, height: 34 });
      const strayNewBtn = el('button', { 'data-testid': 'sidecar-new-button' });
      box(strayNewBtn, { top: 110, left: 60, width: 150, height: 34 });
      const strayRemoteCard = el('div', { 'data-testid': 'remote-automation-chat-card' });
      box(strayRemoteCard, { top: 160, left: 60, width: 400, height: 100 });
      const directCta = el('button', { 'data-testid': 'remote-automation-chat-setup' });
      box(directCta, { top: 400, left: 300, width: 150, height: 34 });
      auto.listScroller.appendChild(directCta);

      document.body.append(strayCreatePrompt, strayNewBtn, strayRemoteCard);

      const targets = host.collectSoftGlassTargets('primary');

      const tPromptBtn = findGlassTarget(targets, auto.createWithPrompt);
      expect(tPromptBtn).toBeDefined();
      expect(tPromptBtn!.role).toBe('page-control');
      expect(tPromptBtn!.gpuGlassEligible).toBe(true);
      expect(tPromptBtn!.disableSmoothHeight).toBe(true);
      expect(tPromptBtn!.mountMode).toBe('leaf-plate');

      const tNewBtn = findGlassTarget(targets, auto.newButton);
      expect(tNewBtn).toBeDefined();
      expect(tNewBtn!.role).toBe('page-control');
      expect(tNewBtn!.gpuGlassEligible).toBe(true);
      expect(tNewBtn!.disableSmoothHeight).toBe(true);
      expect(tNewBtn!.mountMode).toBe('leaf-plate');

      const tRemoteCard = findGlassTarget(targets, auto.remoteCard);
      expect(tRemoteCard).toBeDefined();
      expect(tRemoteCard!.role).toBe('page-card');
      expect(tRemoteCard!.gpuGlassEligible).toBe(true);
      expect(tRemoteCard!.disableSmoothHeight).toBe(true);
      expect(tRemoteCard!.mountMode).toBe('leaf-plate');

      // Out-of-scope decoys & solid-accent CTAs MUST NEVER be selected
      expect(findGlassTarget(targets, strayCreatePrompt)).toBeUndefined();
      expect(findGlassTarget(targets, strayNewBtn)).toBeUndefined();
      expect(findGlassTarget(targets, strayRemoteCard)).toBeUndefined();
      expect(findGlassTarget(targets, auto.remoteSetupCta)).toBeUndefined();
      expect(findGlassTarget(targets, directCta)).toBeUndefined();
    });

    it('collects Automation Create/Edit Triggers card in Local, Cloud, and Both modes (deduplicated, disableSmoothHeight: false), rejects inner .agy-select-trigger and solid submit CTA', () => {
      for (const triggerMode of ['local', 'cloud', 'both'] as const) {
        document.body.replaceChildren();
        const sidecarsView = el('div', { 'data-testid': 'sidecars-view' });
        box(sidecarsView, { top: 40, left: 260, width: 1180, height: 860 });

        // Outer ancestor div.rounded-xl.border wrapping the form to verify nearest-enclosing selection
        const outerCardDecoy = el('div', { class: 'rounded-xl border p-6' });
        box(outerCardDecoy, { top: 40, left: 260, width: 1000, height: 800 });

        const modal = buildNewSidecarModalSubtree({ triggerMode });
        outerCardDecoy.appendChild(modal.triggersCard);
        modal.formOuter.prepend(outerCardDecoy);
        sidecarsView.appendChild(modal.modal);
        document.body.appendChild(sidecarsView);

        const targets = host.collectSoftGlassTargets('primary');
        const triggerMatches = targets.filter((t) => t.element === modal.triggersCard);

        expect(triggerMatches, `mode=${triggerMode}: Triggers card selected once`).toHaveLength(1);
        expect(triggerMatches[0]!.role).toBe('page-card');
        expect(triggerMatches[0]!.gpuGlassEligible).toBe(true);
        expect(triggerMatches[0]!.disableSmoothHeight).toBe(false);

        // Outer wrapper decoy MUST NOT be selected
        expect(findGlassTarget(targets, outerCardDecoy)).toBeUndefined();

        // Inner .agy-select-trigger buttons & solid submit CTA MUST NOT be selected
        const selectTriggers = Array.from(
          modal.triggersCard.querySelectorAll<HTMLElement>('.agy-select-trigger')
        );
        expect(selectTriggers.length).toBeGreaterThan(0);
        for (const st of selectTriggers) {
          expect(findGlassTarget(targets, st)).toBeUndefined();
        }
        expect(findGlassTarget(targets, modal.submitCta)).toBeUndefined();
      }

      // Out-of-modal Triggers card decoy MUST NOT be selected
      document.body.replaceChildren();
      const strayCard = el('div', { class: 'rounded-xl border p-4' });
      box(strayCard, { top: 100, left: 100, width: 500, height: 150 });
      strayCard.appendChild(el('div', { 'data-testid': 'automation-schedule-editor' }));
      strayCard.appendChild(el('button', { 'data-testid': 'new-sidecar-add-trigger' }));
      document.body.appendChild(strayCard);
      expect(findGlassTarget(host.collectSoftGlassTargets('primary'), strayCard)).toBeUndefined();
    });

    it('collects Automation Create/Edit Instructions card ONLY when immediate parent is a div whose sole non-owned element child is textarea[data-testid="new-sidecar-prompt"] (tolerating Apogee-owned siblings, rejecting non-owned siblings & wrong tags)', () => {
      const sidecarsView = el('div', { 'data-testid': 'sidecars-view' });
      box(sidecarsView, { top: 40, left: 260, width: 1180, height: 860 });
      const modal = buildNewSidecarModalSubtree();
      sidecarsView.appendChild(modal.modal);
      document.body.appendChild(sidecarsView);

      // Case 1: Clean sole textarea child
      let targets = host.collectSoftGlassTargets('primary');
      let instTarget = findGlassTarget(targets, modal.promptWrapper);
      expect(instTarget).toBeDefined();
      expect(instTarget!.role).toBe('page-card');
      expect(instTarget!.gpuGlassEligible).toBe(true);
      expect(instTarget!.disableSmoothHeight).toBe(true);
      expect(instTarget!.innerClearElement).toBe(modal.promptEl);

      // Case 2: Apogee-owned sibling canvas/plate + text node MUST NOT invalidate sole-child check!
      const ownedCanvas = el('canvas', {
        'data-apogee-owned': '1',
        'data-apogee-gpu-glass-plate': '1',
      });
      const ownedOverlay = el('div', { 'data-apogee-owned': '1' });
      modal.promptWrapper.prepend(ownedCanvas);
      modal.promptWrapper.append(ownedOverlay, document.createTextNode('   '));

      targets = host.collectSoftGlassTargets('primary');
      instTarget = findGlassTarget(targets, modal.promptWrapper);
      expect(instTarget, 'owned siblings must not break Instructions card stability').toBeDefined();
      expect(instTarget!.innerClearElement).toBe(modal.promptEl);

      // Case 3: Appending a non-owned sibling (helper/error element) MUST reject the parent!
      const helperError = el('p', { class: 'text-destructive text-xs' }, 'Prompt is required');
      modal.promptWrapper.appendChild(helperError);

      targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, modal.promptWrapper)).toBeUndefined();
      expect(findGlassTarget(targets, modal.promptEl)).toBeUndefined();

      // Case 4: Non-div parent (<section>) or <input> instead of <textarea> -> rejected
      document.body.replaceChildren();
      const view2 = el('div', { 'data-testid': 'sidecars-view' });
      const modalSection = buildNewSidecarModalSubtree({ promptWrapperTag: 'section' });
      const modalInput = buildNewSidecarModalSubtree({ promptTag: 'input' });
      view2.append(modalSection.modal, modalInput.modal);
      document.body.appendChild(view2);

      targets = host.collectSoftGlassTargets('primary');
      expect(findGlassTarget(targets, modalSection.promptWrapper)).toBeUndefined();
      expect(findGlassTarget(targets, modalInput.promptWrapper)).toBeUndefined();

      // Case 5: Out-of-modal textarea wrapper -> rejected
      document.body.replaceChildren();
      const strayWrap = el('div', { class: 'rounded-xl border' });
      box(strayWrap, { top: 100, left: 100, width: 600, height: 150 });
      const strayTa = el('textarea', { 'data-testid': 'new-sidecar-prompt' });
      box(strayTa, { top: 100, left: 100, width: 600, height: 150 });
      strayWrap.appendChild(strayTa);
      document.body.appendChild(strayWrap);
      expect(findGlassTarget(host.collectSoftGlassTargets('primary'), strayWrap)).toBeUndefined();
    });

    it('collects Plugins header controls, Marketplace Spotlight card, and Plugin Detail suggested prompts while rejecting bare search inputs, unrelated .agy-field, out-of-scope cards, and unbounded customization-card grids', () => {
      const plugins = buildPluginsPageSubtree({ tab: 'marketplace', cardCount: 24 });
      const detail = buildPluginDetailSubtree();

      // Decoys
      const unrelatedField = el('div', { class: 'agy-field rounded-lg' });
      box(unrelatedField, { top: 60, left: 800, width: 200, height: 34 });
      unrelatedField.appendChild(el('input', { type: 'text' }));

      const bareSearchInput = el('input', { 'data-testid': 'customizations-search' });
      box(bareSearchInput, { top: 60, left: 1020, width: 200, height: 34 });

      const straySpotlight = buildSpotlightSubtree({ container: 'none' });
      const straySuggestedPrompts = el('div', {
        'data-testid': 'plugin-suggested-prompt-list',
        class: 'rounded-xl border',
      });
      box(straySuggestedPrompts, { top: 500, left: 100, width: 500, height: 120 });

      document.body.append(
        plugins.pageRoot,
        detail.detail,
        unrelatedField,
        bareSearchInput,
        straySpotlight.root,
        straySuggestedPrompts
      );

      const targets = host.collectSoftGlassTargets('primary');

      // Plugins header controls
      for (const ctrl of [
        plugins.tabs,
        plugins.envSwitcher,
        plugins.searchField,
        plugins.filterBtn,
      ]) {
        const found = findGlassTarget(targets, ctrl);
        expect(found, `header control ${ctrl.getAttribute('data-testid') ?? ctrl.className}`).toBeDefined();
        expect(found!.role).toBe('page-control');
        expect(found!.gpuGlassEligible).toBe(true);
        expect(found!.disableSmoothHeight).toBe(true);
      }
      // Search input itself is NOT the glass target (its .agy-field wrapper is)
      expect(findGlassTarget(targets, plugins.searchInput)).toBeUndefined();
      expect(findGlassTarget(targets, bareSearchInput)).toBeUndefined();
      expect(findGlassTarget(targets, unrelatedField)).toBeUndefined();

      // Spotlight card
      const spotlightTarget = findGlassTarget(targets, plugins.spotlight!.card);
      expect(spotlightTarget).toBeDefined();
      expect(spotlightTarget!.role).toBe('page-card');
      expect(spotlightTarget!.gpuGlassEligible).toBe(true);
      expect(spotlightTarget!.disableSmoothHeight).toBe(true);
      expect(findGlassTarget(targets, straySpotlight.card)).toBeUndefined();

      // Spotlight card via .agy-spotlight-host alone (without featured-carousel)
      const hostOnlySpotlight = buildSpotlightSubtree({ container: 'spotlight-host' });
      document.body.appendChild(hostOnlySpotlight.root);
      const targetsWithHostOnly = host.collectSoftGlassTargets('primary');
      const hostOnlyTarget = findGlassTarget(targetsWithHostOnly, hostOnlySpotlight.card);
      expect(hostOnlyTarget).toBeDefined();
      expect(hostOnlyTarget!.role).toBe('page-card');
      expect(hostOnlyTarget!.gpuGlassEligible).toBe(true);
      expect(hostOnlyTarget!.disableSmoothHeight).toBe(true);

      // Plugin Detail suggested prompts
      const promptListTarget = findGlassTarget(targets, detail.promptList);
      expect(promptListTarget).toBeDefined();
      expect(promptListTarget!.role).toBe('page-card');
      expect(promptListTarget!.gpuGlassEligible).toBe(true);
      expect(promptListTarget!.disableSmoothHeight).toBe(true);
      expect(findGlassTarget(targets, straySuggestedPrompts)).toBeUndefined();

      // Unbounded customization-card grid items MUST NEVER be selected
      for (const card of plugins.cards) {
        expect(findGlassTarget(targets, card)).toBeUndefined();
      }
    });

    it('strictly excludes all Automation/Plugins Soft Glass targets inside dialogs, settings modal, browser-hole, owned nodes, hidden/zero-size nodes, sub-panel role, and enforces strict non-nesting across all accepted hosts', () => {
      const protectedRoots = [
        el('div', { role: 'dialog', class: 'agy-dialog' }),
        el('div', { role: 'alertdialog', class: 'agy-dialog' }),
        el('div', { class: 'settings-modal-container' }),
        el('div', { 'data-browser-hole': 'true' }),
        el('div', { 'data-apogee-owned': '1' }),
      ];

      const trappedTargets: HTMLElement[] = [];
      for (const root of protectedRoots) {
        box(root, { top: 80, left: 200, width: 900, height: 700 });
        const auto = buildAutomationListSubtree();
        const modal = buildNewSidecarModalSubtree();
        auto.view.appendChild(modal.modal);
        const plugins = buildPluginsPageSubtree({ tab: 'marketplace' });
        const detail = buildPluginDetailSubtree();
        root.append(auto.view, plugins.pageRoot, detail.detail);
        document.body.appendChild(root);

        trappedTargets.push(
          auto.createWithPrompt,
          auto.newButton,
          auto.remoteCard,
          modal.triggersCard,
          modal.promptWrapper,
          plugins.tabs,
          plugins.envSwitcher,
          plugins.searchField,
          plugins.filterBtn,
          plugins.spotlight!.card,
          detail.promptList
        );
      }

      // Adversarial nesting traps inside valid accepted Soft Glass hosts
      const validAuto = buildAutomationListSubtree();
      const nestedBtnInCard = el('button', { 'data-testid': 'sidecar-new-button' });
      box(nestedBtnInCard, { top: 230, left: 320, width: 120, height: 32 });
      validAuto.remoteCard.appendChild(nestedBtnInCard);

      const validPlugins = buildPluginsPageSubtree({ tab: 'marketplace' });
      const nestedFilterInSpotlight = el('button', { 'data-testid': 'marketplace-filter-button' });
      box(nestedFilterInSpotlight, { top: 200, left: 340, width: 100, height: 32 });
      const nestedSearchFieldInSpotlight = el('div', { class: 'agy-field' });
      box(nestedSearchFieldInSpotlight, { top: 200, left: 460, width: 180, height: 32 });
      nestedSearchFieldInSpotlight.appendChild(
        el('input', { 'data-testid': 'customizations-search' })
      );
      validPlugins.spotlight!.card.append(nestedFilterInSpotlight, nestedSearchFieldInSpotlight);

      // Zero-size & display:none hidden traps
      const zeroBtn = el('button', { 'data-testid': 'sidecar-create-with-prompt' });
      box(zeroBtn, { top: 0, left: 0, width: 0, height: 0 });
      const hiddenFilter = el('button', {
        'data-testid': 'marketplace-filter-button',
        style: 'display: none;',
      });
      box(hiddenFilter, { top: 50, left: 50, width: 100, height: 32 });
      validAuto.listScroller.append(zeroBtn, hiddenFilter);

      document.body.append(validAuto.view, validPlugins.pageRoot);

      const primaryTargets = host.collectSoftGlassTargets('primary');

      for (const trapped of trappedTargets) {
        expect(findGlassTarget(primaryTargets, trapped)).toBeUndefined();
      }
      expect(findGlassTarget(primaryTargets, nestedBtnInCard)).toBeUndefined();
      expect(findGlassTarget(primaryTargets, nestedFilterInSpotlight)).toBeUndefined();
      expect(findGlassTarget(primaryTargets, nestedSearchFieldInSpotlight)).toBeUndefined();
      expect(findGlassTarget(primaryTargets, zeroBtn)).toBeUndefined();
      expect(findGlassTarget(primaryTargets, hiddenFilter)).toBeUndefined();

      // Outer accepted hosts remain present
      expect(findGlassTarget(primaryTargets, validAuto.remoteCard)).toBeDefined();
      expect(findGlassTarget(primaryTargets, validPlugins.spotlight!.card)).toBeDefined();

      // Global strict non-nesting invariant across ALL returned descriptors
      for (let i = 0; i < primaryTargets.length; i += 1) {
        for (let j = 0; j < primaryTargets.length; j += 1) {
          if (i === j) continue;
          const a = primaryTargets[i]!;
          const b = primaryTargets[j]!;
          expect(
            a.element.contains(b.element),
            `Nested Soft Glass forbidden: ${a.role} must never contain ${b.role}`
          ).toBe(false);
        }
      }

      // sub-panel role must NEVER collect primary Automation/Plugins controls
      const subPanelTargets = host.collectSoftGlassTargets('sub-panel');
      expect(
        subPanelTargets.filter((t) => t.role === 'page-card' || t.role === 'page-control')
      ).toHaveLength(0);
    });
  });
});
