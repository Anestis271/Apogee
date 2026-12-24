import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostAdapter, type SegmentedControlDescriptor } from '@apogee/kernel';
import { el, makeMutationRecord, mockRect, setViewportSize, type RectLike } from './_harness';

function box(node: HTMLElement, rect: RectLike): void {
  mockRect(node, rect, { setOffsetSize: true });
}

function findSegmented(
  list: readonly SegmentedControlDescriptor[],
  container: HTMLElement
): SegmentedControlDescriptor | undefined {
  return list.find((d) => d.container === container);
}

/** Applies compact pill track styling so happy-dom getComputedStyle sees rounded visible track. */
function stylePillTrack(
  node: HTMLElement,
  opts?: { radius?: string; bg?: string; border?: string }
): void {
  node.style.borderRadius = opts?.radius ?? '8px';
  node.style.backgroundColor = opts?.bg ?? 'rgb(28, 32, 42)';
  if (opts?.border !== undefined) {
    node.style.border = opts.border;
  }
}

/** Applies active pill item appearance (bg / shadow / full border). */
function styleActivePill(
  node: HTMLElement,
  mode: 'bg' | 'shadow' | 'full-border' | 'underline-only' | 'transparent' = 'bg'
): void {
  node.style.borderRadius = '6px';
  if (mode === 'bg') {
    node.style.backgroundColor = 'rgb(52, 58, 74)';
  } else if (mode === 'shadow') {
    node.style.backgroundColor = 'transparent';
    node.style.boxShadow = '0 1px 2px rgba(0, 0, 0, 0.25)';
  } else if (mode === 'full-border') {
    node.style.backgroundColor = 'transparent';
    node.style.borderTop = '1px solid rgba(255, 255, 255, 0.25)';
    node.style.borderRight = '1px solid rgba(255, 255, 255, 0.25)';
    node.style.borderBottom = '1px solid rgba(255, 255, 255, 0.25)';
    node.style.borderLeft = '1px solid rgba(255, 255, 255, 0.25)';
  } else if (mode === 'underline-only') {
    node.style.backgroundColor = 'transparent';
    node.style.boxShadow = 'none';
    node.style.borderTop = '0px none transparent';
    node.style.borderRight = '0px none transparent';
    node.style.borderLeft = '0px none transparent';
    node.style.borderBottom = '2px solid rgb(91, 140, 255)';
  } else {
    node.style.backgroundColor = 'transparent';
    node.style.boxShadow = 'none';
    node.style.border = 'none';
  }
}

describe('Adversarial: HostAdapter Native Segmented Pill Controls (segmented-controls.ts)', () => {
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
  // 1. Tier A Explicit Segmented Controls
  // ==========================================================================

  describe('1. Tier A explicit controls', () => {
    it('collects horizontal & vertical [data-slot="toggle-group"] including real Base UI [ 排队 | 立即发送 ] wrapped tooltip <span><button> markup', () => {
      // Real Base UI markup: bordered toggle-group wrapping tooltip trigger <span><button>
      const horizGroup = el('div', {
        'data-slot': 'toggle-group',
        role: 'group',
        class: 'inline-flex items-center rounded-lg border p-0.5',
      });
      box(horizGroup, { top: 100, left: 200, width: 122, height: 32 });

      const wrap0 = el('span');
      const btnQueue = el(
        'button',
        { type: 'button', 'data-pressed': '', 'aria-pressed': 'true' },
        '排队'
      );
      box(btnQueue, { top: 103, left: 203, width: 44, height: 26 });
      wrap0.appendChild(btnQueue);

      const wrap1 = el('span');
      const btnSendNow = el('button', { type: 'button', 'aria-pressed': 'false' }, '立即发送');
      box(btnSendNow, { top: 103, left: 247, width: 72, height: 26 });
      wrap1.appendChild(btnSendNow);

      // Hidden button, owned marker, and input must be ignored cleanly
      const hiddenBtn = el('button', { hidden: '' }, 'Hidden');
      const ariaHiddenBtn = el('button', { 'aria-hidden': 'true' }, 'AriaHidden');
      const ownedSpan = el('span', { 'data-apogee-owned': '1' });
      const hiddenInput = el('input', { type: 'radio', 'aria-hidden': 'true' });
      horizGroup.append(wrap0, wrap1, hiddenBtn, ariaHiddenBtn, ownedSpan, hiddenInput);

      // Vertical toggle-group via data-orientation="vertical"
      const vertDataGroup = el('div', {
        'data-slot': 'toggle-group',
        'data-orientation': 'vertical',
      });
      box(vertDataGroup, { top: 200, left: 200, width: 120, height: 68 });
      const vBtn0 = el('button', { 'data-pressed': 'false', 'aria-pressed': 'false' }, 'Top');
      const vBtn1 = el('button', { 'data-pressed': 'true', 'aria-pressed': 'true' }, 'Bottom');
      box(vBtn0, { top: 202, left: 202, width: 116, height: 30 });
      box(vBtn1, { top: 234, left: 202, width: 116, height: 30 });
      vertDataGroup.append(vBtn0, vBtn1);

      // Vertical toggle-group via aria-orientation="vertical"
      const vertAriaGroup = el('div', {
        'data-slot': 'toggle-group',
        'aria-orientation': 'vertical',
      });
      box(vertAriaGroup, { top: 300, left: 200, width: 120, height: 68 });
      const va0 = el('button', { 'data-state': 'on' }, 'A');
      const va1 = el('button', { 'data-state': 'off' }, 'B');
      box(va0, { top: 302, left: 202, width: 116, height: 30 });
      box(va1, { top: 334, left: 202, width: 116, height: 30 });
      vertAriaGroup.append(va0, va1);

      document.body.append(horizGroup, vertDataGroup, vertAriaGroup);

      const controls = host.collectSegmentedControls();
      expect(controls).toHaveLength(3);

      const dHoriz = findSegmented(controls, horizGroup);
      expect(dHoriz).toBeDefined();
      expect(dHoriz!.kind).toBe('toggle-group');
      expect(dHoriz!.state.axis).toBe('horizontal');
      expect(dHoriz!.state.items).toEqual([btnQueue, btnSendNow]);
      expect(dHoriz!.state.activeItem).toBe(btnQueue);
      expect(dHoriz!.state.activeCount).toBe(1);

      const dVertData = findSegmented(controls, vertDataGroup);
      expect(dVertData).toBeDefined();
      expect(dVertData!.kind).toBe('toggle-group');
      expect(dVertData!.state.axis).toBe('vertical');
      expect(dVertData!.state.activeItem).toBe(vBtn1);
      expect(dVertData!.state.activeCount).toBe(1);

      const dVertAria = findSegmented(controls, vertAriaGroup);
      expect(dVertAria).toBeDefined();
      expect(dVertAria!.state.axis).toBe('vertical');
      expect(dVertAria!.state.activeItem).toBe(va0);
    });

    it('collects code-block-preview-toggle, plugins-tabs (<a> with aria-current="page"), and accepts customizations-environment-switcher with 2+ items while rejecting single-button dropdown trigger', () => {
      // 1. Code block Preview | Source toggle
      const codeToggle = el('div', { 'data-testid': 'code-block-preview-toggle' });
      box(codeToggle, { top: 100, left: 100, width: 116, height: 28 });
      const prevBtn = el('button', { 'aria-pressed': 'true' }, 'Preview');
      const srcBtn = el('button', { 'aria-pressed': 'false' }, 'Source');
      box(prevBtn, { top: 102, left: 102, width: 56, height: 24 });
      box(srcBtn, { top: 102, left: 158, width: 56, height: 24 });
      codeToggle.append(prevBtn, srcBtn);

      // 2. Plugins tabs (<a> links with aria-current="page")
      const pluginsTabs = el('div', { 'data-testid': 'plugins-tabs' });
      box(pluginsTabs, { top: 150, left: 100, width: 200, height: 34 });
      const tabMarket = el('a', { href: '#marketplace', 'aria-current': 'page' }, 'Marketplace');
      const tabInstalled = el('a', { href: '#installed' }, 'Installed');
      box(tabMarket, { top: 152, left: 102, width: 100, height: 30 });
      box(tabInstalled, { top: 152, left: 202, width: 96, height: 30 });
      pluginsTabs.append(tabMarket, tabInstalled);

      // 3. Environment switcher as 2-item segmented control -> ACCEPTED
      const envSeg = el('div', { 'data-testid': 'customizations-environment-switcher' });
      box(envSeg, { top: 200, left: 100, width: 140, height: 32 });
      const envLocal = el('button', { 'aria-pressed': 'true' }, 'Local');
      const envCloud = el('button', { 'aria-pressed': 'false' }, 'Cloud');
      box(envLocal, { top: 202, left: 102, width: 68, height: 28 });
      box(envCloud, { top: 202, left: 170, width: 68, height: 28 });
      envSeg.append(envLocal, envCloud);

      // 4. Environment switcher as single <button> dropdown trigger -> REJECTED
      const envDropdown = el(
        'button',
        { 'data-testid': 'customizations-environment-switcher' },
        'Local ▾'
      );
      box(envDropdown, { top: 250, left: 100, width: 110, height: 32 });

      // 5. Environment switcher div with only 1 button -> REJECTED
      const envSingleWrap = el('div', { 'data-testid': 'customizations-environment-switcher' });
      const singleChild = el('button', { 'aria-pressed': 'true' }, 'Only');
      box(singleChild, { top: 290, left: 102, width: 80, height: 28 });
      envSingleWrap.appendChild(singleChild);

      document.body.append(codeToggle, pluginsTabs, envSeg, envDropdown, envSingleWrap);

      const controls = host.collectSegmentedControls();
      expect(findSegmented(controls, codeToggle)?.kind).toBe('toggle-group');
      expect(findSegmented(controls, codeToggle)?.state.activeItem).toBe(prevBtn);

      const dTabs = findSegmented(controls, pluginsTabs);
      expect(dTabs?.kind).toBe('page-tabs');
      expect(dTabs?.state.items).toEqual([tabMarket, tabInstalled]);
      expect(dTabs?.state.activeItem).toBe(tabMarket);

      const dEnv = findSegmented(controls, envSeg);
      expect(dEnv?.kind).toBe('toggle-group');
      expect(dEnv?.state.activeItem).toBe(envLocal);

      expect(findSegmented(controls, envDropdown)).toBeUndefined();
      expect(findSegmented(controls, envSingleWrap)).toBeUndefined();
      expect(host.resolveSegmentedControlState(envDropdown)).toBeNull();
    });
  });

  // ==========================================================================
  // 2. Tier B Compact Pill Semantic Controls
  // ==========================================================================

  describe('2. Tier B compact pill semantic controls', () => {
    it('accepts [role="tablist"], [role="radiogroup"], and semantic [role="group"] when rounded visible track, compact <= 52px, single-axis, and active pill fill/shadow/full-border', () => {
      // 1. [role="tablist"] with active bg fill
      const tablist = el('div', { role: 'tablist' });
      stylePillTrack(tablist, { radius: '8px', bg: 'rgb(24, 27, 36)' });
      box(tablist, { top: 100, left: 100, width: 220, height: 36 });
      const t0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'Overview');
      const t1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'Board');
      styleActivePill(t0, 'bg');
      styleActivePill(t1, 'transparent');
      box(t0, { top: 102, left: 102, width: 108, height: 32 });
      box(t1, { top: 102, left: 210, width: 108, height: 32 });
      tablist.append(t0, t1);

      // 2. [role="tablist"] Swarm .tab-btn.active class fallback (no ARIA selected attr)
      const swarmTabs = el('div', { role: 'tablist' });
      stylePillTrack(swarmTabs, { radius: '9999px', bg: 'rgb(20, 22, 29)' });
      box(swarmTabs, { top: 150, left: 100, width: 220, height: 34 });
      const sw0 = el('button', { class: 'tab-btn active' }, 'Overview');
      const sw1 = el('button', { class: 'tab-btn' }, 'Graph');
      styleActivePill(sw0, 'shadow');
      styleActivePill(sw1, 'transparent');
      box(sw0, { top: 152, left: 102, width: 108, height: 30 });
      box(sw1, { top: 152, left: 210, width: 108, height: 30 });
      swarmTabs.append(sw0, sw1);

      // 3. [role="radiogroup"] with border-only rounded track & full 4-sided bordered active pill (exact 52px boundary)
      const radioGroup = el('div', { role: 'radiogroup' });
      radioGroup.style.borderRadius = '10px';
      radioGroup.style.backgroundColor = 'transparent';
      radioGroup.style.borderTop = '1px solid rgba(255, 255, 255, 0.14)';
      radioGroup.style.borderBottom = '1px solid rgba(255, 255, 255, 0.14)';
      box(radioGroup, { top: 200, left: 100, width: 220, height: 56 });
      const r0 = el('button', { role: 'radio', 'aria-checked': 'true' }, 'System');
      const r1 = el('button', { role: 'radio', 'aria-checked': 'false' }, 'Custom');
      styleActivePill(r0, 'full-border');
      styleActivePill(r1, 'transparent');
      box(r0, { top: 202, left: 102, width: 108, height: 52 });
      box(r1, { top: 202, left: 210, width: 108, height: 52 });
      radioGroup.append(r0, r1);

      // 4. [role="group"] with >= 2 items carrying explicit toggle/selection semantic attrs
      const semGroup = el('div', { role: 'group' });
      stylePillTrack(semGroup, { radius: '6px', bg: 'rgb(30, 34, 46)' });
      box(semGroup, { top: 270, left: 100, width: 180, height: 32 });
      const g0 = el('button', { 'aria-pressed': 'false' }, 'Day');
      const g1 = el('button', { 'aria-pressed': 'true' }, 'Week');
      styleActivePill(g0, 'transparent');
      styleActivePill(g1, 'bg');
      box(g0, { top: 272, left: 102, width: 88, height: 28 });
      box(g1, { top: 272, left: 190, width: 88, height: 28 });
      semGroup.append(g0, g1);

      // 5. Already-ready Tier B pill whose active item fill was transparentized onto ::before stays accepted
      const readyTabs = el('div', { role: 'tablist', 'data-apogee-seg-ready': '1' });
      stylePillTrack(readyTabs, { radius: '8px', bg: 'rgb(28, 32, 42)' });
      box(readyTabs, { top: 320, left: 100, width: 180, height: 32 });
      const rt0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'A');
      const rt1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'B');
      styleActivePill(rt0, 'transparent');
      styleActivePill(rt1, 'transparent');
      box(rt0, { top: 322, left: 102, width: 88, height: 28 });
      box(rt1, { top: 322, left: 190, width: 88, height: 28 });
      readyTabs.append(rt0, rt1);

      document.body.append(tablist, swarmTabs, radioGroup, semGroup, readyTabs);

      const controls = host.collectSegmentedControls();
      for (const [node, expectedActive] of [
        [tablist, t0],
        [swarmTabs, sw0],
        [radioGroup, r0],
        [semGroup, g1],
        [readyTabs, rt0],
      ] as const) {
        const desc = findSegmented(controls, node);
        expect(desc, `Expected Tier B semantic-pill acceptance`).toBeDefined();
        expect(desc!.kind).toBe('semantic-pill');
        expect(desc!.state.activeItem).toBe(expectedActive);
        expect(desc!.state.activeCount).toBe(1);
      }
    });
  });

  // ==========================================================================
  // 3. Strict Adversarial Rejections
  // ==========================================================================

  describe('3. Strict adversarial rejections', () => {
    it('rejects 96px-tall Settings [role="radiogroup"] 2-column card grid (with hidden radio inputs), single-row 96px radiogroup, and >60px Tier A controls', () => {
      // 2-column Settings card grid (96px tall cards + hidden <input type="radio" aria-hidden="true">)
      const cardGrid = el('div', { role: 'radiogroup', class: 'grid grid-cols-2 gap-3' });
      stylePillTrack(cardGrid, { radius: '12px', bg: 'rgb(22, 24, 30)' });
      box(cardGrid, { top: 100, left: 100, width: 520, height: 220 });
      const cardCoords = [
        { top: 104, left: 104 },
        { top: 104, left: 368 },
        { top: 212, left: 104 },
        { top: 212, left: 368 },
      ];
      cardCoords.forEach((pos, idx) => {
        const inp = el('input', { type: 'radio', 'aria-hidden': 'true' });
        const cardBtn = el(
          'button',
          { role: 'radio', 'aria-checked': idx === 0 ? 'true' : 'false' },
          `Card ${idx}`
        );
        styleActivePill(cardBtn, idx === 0 ? 'bg' : 'transparent');
        box(cardBtn, { top: pos.top, left: pos.left, width: 248, height: 96 });
        cardGrid.append(inp, cardBtn);
      });

      // Single-row 96px tall radiogroup (no cross-axis drift, rejected solely by >52px height)
      const tallRowRadio = el('div', { role: 'radiogroup' });
      stylePillTrack(tallRowRadio, { radius: '12px', bg: 'rgb(22, 24, 30)' });
      box(tallRowRadio, { top: 340, left: 100, width: 400, height: 104 });
      const tr0 = el('button', { role: 'radio', 'aria-checked': 'true' }, 'Big A');
      const tr1 = el('button', { role: 'radio', 'aria-checked': 'false' }, 'Big B');
      styleActivePill(tr0, 'bg');
      box(tr0, { top: 344, left: 104, width: 192, height: 96 });
      box(tr1, { top: 344, left: 300, width: 192, height: 96 });
      tallRowRadio.append(tr0, tr1);

      // Tier A toggle-group with 64px tall cards (>60px explicit limit)
      const tallExplicit = el('div', { 'data-slot': 'toggle-group' });
      box(tallExplicit, { top: 460, left: 100, width: 300, height: 68 });
      const te0 = el('button', { 'aria-pressed': 'true' }, 'Tall 1');
      const te1 = el('button', { 'aria-pressed': 'false' }, 'Tall 2');
      box(te0, { top: 462, left: 102, width: 140, height: 64 });
      box(te1, { top: 462, left: 244, width: 140, height: 64 });
      tallExplicit.append(te0, te1);

      document.body.append(cardGrid, tallRowRadio, tallExplicit);
      expect(host.collectSegmentedControls()).toHaveLength(0);
    });

    it('rejects bare underline-only [role="tablist"], sharp/invisible tracks, plain [role="group"] icon toolbars, and multi-row wrapped button clouds', () => {
      // 1. Bare underline-only tablist (border-bottom: 2px solid, transparent bg, no shadow)
      const underlineTabs = el('div', { role: 'tablist' });
      stylePillTrack(underlineTabs, { radius: '8px', bg: 'rgb(24, 27, 36)' });
      box(underlineTabs, { top: 50, left: 50, width: 240, height: 34 });
      const ut0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'Files');
      const ut1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'Changes');
      styleActivePill(ut0, 'underline-only');
      styleActivePill(ut1, 'transparent');
      box(ut0, { top: 52, left: 52, width: 110, height: 30 });
      box(ut1, { top: 52, left: 164, width: 110, height: 30 });
      underlineTabs.append(ut0, ut1);

      // 2. Sharp-cornered track (border-radius: 0px) & invisible transparent track
      const sharpTrack = el('div', { role: 'tablist' });
      stylePillTrack(sharpTrack, { radius: '0px', bg: 'rgb(24, 27, 36)' });
      box(sharpTrack, { top: 100, left: 50, width: 200, height: 32 });
      const st0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'A');
      const st1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'B');
      styleActivePill(st0, 'bg');
      box(st0, { top: 102, left: 52, width: 96, height: 28 });
      box(st1, { top: 102, left: 150, width: 96, height: 28 });
      sharpTrack.append(st0, st1);

      const invisibleTrack = el('div', { role: 'tablist' });
      invisibleTrack.style.borderRadius = '8px';
      invisibleTrack.style.backgroundColor = 'transparent';
      invisibleTrack.style.border = 'none';
      box(invisibleTrack, { top: 150, left: 50, width: 200, height: 32 });
      const it0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'A');
      const it1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'B');
      styleActivePill(it0, 'bg');
      box(it0, { top: 152, left: 52, width: 96, height: 28 });
      box(it1, { top: 152, left: 150, width: 96, height: 28 });
      invisibleTrack.append(it0, it1);

      // 3. Plain [role="group"] action icon toolbar without toggle ARIA/data attrs (and with only 1 semantic attr)
      const iconToolbar = el('div', { role: 'group' });
      stylePillTrack(iconToolbar, { radius: '8px', bg: 'rgb(28, 32, 42)' });
      box(iconToolbar, { top: 200, left: 50, width: 120, height: 32 });
      const backBtn = el('button', { 'aria-label': 'Back' }, '<');
      const fwdBtn = el('button', { 'aria-label': 'Forward' }, '>');
      styleActivePill(backBtn, 'bg');
      box(backBtn, { top: 202, left: 52, width: 32, height: 28 });
      box(fwdBtn, { top: 202, left: 86, width: 32, height: 28 });
      iconToolbar.append(backBtn, fwdBtn);

      const halfSemanticToolbar = el('div', { role: 'group' });
      stylePillTrack(halfSemanticToolbar, { radius: '8px', bg: 'rgb(28, 32, 42)' });
      box(halfSemanticToolbar, { top: 245, left: 50, width: 120, height: 32 });
      const hs0 = el('button', { 'aria-pressed': 'true' }, 'Pin');
      const hs1 = el('button', { 'aria-label': 'Close' }, 'X');
      styleActivePill(hs0, 'bg');
      box(hs0, { top: 247, left: 52, width: 36, height: 28 });
      box(hs1, { top: 247, left: 90, width: 36, height: 28 });
      halfSemanticToolbar.append(hs0, hs1);

      // 4. Multi-row wrapped button cloud (compact 28px pills wrapped onto 2 rows)
      const wrappedCloud = el('div', { role: 'group' });
      stylePillTrack(wrappedCloud, { radius: '10px', bg: 'rgb(28, 32, 42)' });
      box(wrappedCloud, { top: 300, left: 50, width: 180, height: 72 });
      const wc0 = el('button', { 'aria-pressed': 'true' }, 'Tag 1');
      const wc1 = el('button', { 'aria-pressed': 'false' }, 'Tag 2');
      const wc2 = el('button', { 'aria-pressed': 'false' }, 'Tag 3');
      styleActivePill(wc0, 'bg');
      box(wc0, { top: 304, left: 54, width: 80, height: 28 });
      box(wc1, { top: 304, left: 138, width: 80, height: 28 });
      box(wc2, { top: 340, left: 54, width: 80, height: 28 }); // Row 2: top drift 36px > 6px
      wrappedCloud.append(wc0, wc1, wc2);

      document.body.append(
        underlineTabs,
        sharpTrack,
        invisibleTrack,
        iconToolbar,
        halfSemanticToolbar,
        wrappedCloud
      );
      expect(host.collectSegmentedControls()).toHaveLength(0);
    });

    it('rejects editor-tabs, .tabs-and-actions-container, sidebar nav[role="navigation"], closed dialogs, and all excluded ancestor subtrees', () => {
      const makeValidExplicit = (): HTMLElement => {
        const g = el('div', { 'data-slot': 'toggle-group' });
        box(g, { top: 100, left: 100, width: 120, height: 30 });
        const b0 = el('button', { 'aria-pressed': 'true', 'data-pressed': '' }, 'A');
        const b1 = el('button', { 'aria-pressed': 'false' }, 'B');
        box(b0, { top: 102, left: 102, width: 58, height: 26 });
        box(b1, { top: 102, left: 160, width: 58, height: 26 });
        g.append(b0, b1);
        return g;
      };

      const makeValidSemantic = (): HTMLElement => {
        const g = el('div', { role: 'tablist' });
        stylePillTrack(g);
        box(g, { top: 100, left: 100, width: 140, height: 32 });
        const b0 = el('button', { role: 'tab', 'aria-selected': 'true' }, 'A');
        const b1 = el('button', { role: 'tab', 'aria-selected': 'false' }, 'B');
        styleActivePill(b0, 'bg');
        box(b0, { top: 102, left: 102, width: 68, height: 28 });
        box(b1, { top: 102, left: 170, width: 68, height: 28 });
        g.append(b0, b1);
        return g;
      };

      // Editor tabs containers (excluded directly)
      const editorTabs = makeValidSemantic();
      editorTabs.setAttribute('data-testid', 'editor-tabs');
      const tabsAndActions = makeValidSemantic();
      tabsAndActions.classList.add('tabs-and-actions-container');

      // Sidebar navigation (Tier B semantic pill inside nav[role="navigation"] rejected)
      const sidebarNav = el('nav', { role: 'navigation' });
      sidebarNav.appendChild(makeValidSemantic());
      const sidebarDiv = el('div', { role: 'navigation', class: 'bg-sidebar' });
      sidebarDiv.appendChild(makeValidSemantic());

      // Closed dialogs
      const closedDialogAttr = el('div', { role: 'dialog', 'data-closed': '' });
      closedDialogAttr.appendChild(makeValidExplicit());
      const closedDialogState = el('div', { role: 'dialog', 'data-state': 'closed' });
      closedDialogState.appendChild(makeValidExplicit());
      const hiddenDialog = el('div', { role: 'dialog', hidden: '' });
      hiddenDialog.appendChild(makeValidExplicit());
      const closedModalShell = el('div', { 'data-modal-shell': '', 'data-closed': 'true' });
      closedModalShell.appendChild(makeValidExplicit());

      // Excluded ancestor traps
      const excludedAncestors = [
        el('div', { 'data-apogee-owned': '1' }),
        el('div', { 'data-browser-hole': '' }),
        el('div', { 'data-browser-hole': 'true' }),
        el('div', { 'data-has-browser-hole': 'true' }),
        el('div', { role: 'menu' }),
        el('div', { role: 'listbox' }),
        el('div', { 'data-select-popup': '' }),
        el('div', { class: 'monaco-editor' }),
        el('div', { class: 'xterm' }),
        el('pre'),
        el('code'),
      ];
      for (const anc of excludedAncestors) {
        anc.appendChild(makeValidExplicit());
        document.body.appendChild(anc);
      }

      document.body.append(
        editorTabs,
        tabsAndActions,
        sidebarNav,
        sidebarDiv,
        closedDialogAttr,
        closedDialogState,
        hiddenDialog,
        closedModalShell
      );

      expect(host.collectSegmentedControls()).toHaveLength(0);

      // Control check: `[data-browser-hole="false"]` and open `[role="dialog"]` MUST NOT be rejected
      const nonHoleWrap = el('div', { 'data-browser-hole': 'false' });
      const openDialog = el('div', { role: 'dialog', 'data-open': '' });
      const validInsideOpenDialog = makeValidExplicit();
      openDialog.appendChild(validInsideOpenDialog);
      nonHoleWrap.appendChild(openDialog);
      document.body.appendChild(nonHoleWrap);

      const accepted = host.collectSegmentedControls();
      expect(accepted).toHaveLength(1);
      expect(accepted[0].container).toBe(validInsideOpenDialog);
    });

    it('rejects nested segmented controls (outer wins, inner rejected), preserves valid inner if outer is rejected, and enforces [2, 12] item bounds', () => {
      // Nested accepted outer -> inner rejected
      const outer = el('div', { 'data-slot': 'toggle-group' });
      box(outer, { top: 40, left: 40, width: 320, height: 34 });
      const o0 = el('button', { 'aria-pressed': 'true' }, 'Outer 1');
      const o1 = el('button', { 'aria-pressed': 'false' }, 'Outer 2');
      box(o0, { top: 42, left: 42, width: 80, height: 30 });
      box(o1, { top: 42, left: 124, width: 80, height: 30 });

      const inner = el('div', { 'data-slot': 'toggle-group' });
      box(inner, { top: 42, left: 210, width: 100, height: 28 });
      const i0 = el('button', { 'aria-pressed': 'true' }, 'In 1');
      const i1 = el('button', { 'aria-pressed': 'false' }, 'In 2');
      box(i0, { top: 44, left: 212, width: 48, height: 24 });
      box(i1, { top: 44, left: 260, width: 48, height: 24 });
      inner.append(i0, i1);
      outer.append(o0, o1, inner);

      // Rejected plain [role="group"] toolbar wrapper around valid inner [data-slot="toggle-group"] -> inner accepted!
      const plainOuterToolbar = el('div', { role: 'group' });
      const validInner = el('div', { 'data-slot': 'toggle-group' });
      box(validInner, { top: 100, left: 40, width: 120, height: 30 });
      const vi0 = el('button', { 'aria-pressed': 'true' }, 'Yes');
      const vi1 = el('button', { 'aria-pressed': 'false' }, 'No');
      box(vi0, { top: 102, left: 42, width: 58, height: 26 });
      box(vi1, { top: 102, left: 100, width: 58, height: 26 });
      validInner.append(vi0, vi1);
      plainOuterToolbar.appendChild(validInner);

      // Item count boundaries: 0, 1, 2 (min valid), 12 (max valid), 13 (rejected)
      const makeCountGroup = (count: number, top: number): HTMLElement => {
        const g = el('div', { 'data-slot': 'toggle-group' });
        box(g, { top, left: 40, width: Math.max(40, count * 30), height: 30 });
        for (let k = 0; k < count; k += 1) {
          const b = el('button', { 'aria-pressed': k === 0 ? 'true' : 'false' }, `${k}`);
          box(b, { top: top + 2, left: 42 + k * 28, width: 26, height: 26 });
          g.appendChild(b);
        }
        return g;
      };
      const g0 = makeCountGroup(0, 160);
      const g1 = makeCountGroup(1, 200);
      const g2 = makeCountGroup(2, 240);
      const g12 = makeCountGroup(12, 280);
      const g13 = makeCountGroup(13, 320);

      document.body.append(outer, plainOuterToolbar, g0, g1, g2, g12, g13);

      const controls = host.collectSegmentedControls();
      const containers = controls.map((d) => d.container);

      expect(containers).toContain(outer);
      expect(containers).not.toContain(inner);
      expect(containers).toContain(validInner);
      expect(containers).not.toContain(g0);
      expect(containers).not.toContain(g1);
      expect(containers).toContain(g2);
      expect(containers).toContain(g12);
      expect(containers).not.toContain(g13);
    });
  });

  // ==========================================================================
  // 4. Multi-Select & Empty State Reporting
  // ==========================================================================

  describe('4. Multi-select (activeCount > 1) & empty (activeCount === 0) state reporting', () => {
    it('reports activeItem: null and exact activeCount for multi-select and empty toggle-groups', () => {
      const multi = el('div', { 'data-slot': 'toggle-group' });
      box(multi, { top: 40, left: 40, width: 180, height: 30 });
      const m0 = el('button', { 'data-pressed': '', 'aria-pressed': 'true' }, 'Bold');
      const m1 = el('button', { 'data-pressed': 'true', 'aria-pressed': 'true' }, 'Italic');
      const m2 = el('button', { 'data-pressed': 'false', 'aria-pressed': 'false' }, 'Underline');
      box(m0, { top: 42, left: 42, width: 56, height: 26 });
      box(m1, { top: 42, left: 100, width: 56, height: 26 });
      box(m2, { top: 42, left: 158, width: 56, height: 26 });
      multi.append(m0, m1, m2);

      const empty = el('div', { 'data-slot': 'toggle-group' });
      box(empty, { top: 90, left: 40, width: 120, height: 30 });
      const e0 = el('button', { 'data-pressed': 'false', 'aria-pressed': 'false' }, 'Off 1');
      const e1 = el('button', { 'aria-pressed': 'false' }, 'Off 2');
      box(e0, { top: 92, left: 42, width: 56, height: 26 });
      box(e1, { top: 92, left: 100, width: 56, height: 26 });
      empty.append(e0, e1);

      document.body.append(multi, empty);

      const multiState = host.resolveSegmentedControlState(multi);
      expect(multiState).not.toBeNull();
      expect(multiState!.activeItem).toBeNull();
      expect(multiState!.activeCount).toBe(2);
      expect(multiState!.items).toEqual([m0, m1, m2]);

      const emptyState = host.resolveSegmentedControlState(empty);
      expect(emptyState).not.toBeNull();
      expect(emptyState!.activeItem).toBeNull();
      expect(emptyState!.activeCount).toBe(0);

      // collectSegmentedControls preserves both with accurate state
      const collected = host.collectSegmentedControls();
      expect(findSegmented(collected, multi)?.state.activeCount).toBe(2);
      expect(findSegmented(collected, multi)?.state.activeItem).toBeNull();
      expect(findSegmented(collected, empty)?.state.activeCount).toBe(0);
      expect(findSegmented(collected, empty)?.state.activeItem).toBeNull();

      // Turning on 3rd item reports activeCount === 3
      m2.setAttribute('aria-pressed', 'true');
      expect(host.resolveSegmentedControlState(multi)?.activeCount).toBe(3);
      expect(host.resolveSegmentedControlState(multi)?.activeItem).toBeNull();
    });
  });

  // ==========================================================================
  // 5. getSegmentedObservationRoots()
  // ==========================================================================

  describe('5. getSegmentedObservationRoots()', () => {
    it('deduplicates overlapping layout + portal roots on primary, includes #root and body in directChildRoots, and returns [document.body] on sub-panel', () => {
      const root = el('div', { id: 'root' });
      const shell = el('div', { class: 'agy-shell' });
      const sheet = el('div', { class: 'agy-sheet' });
      const auxSplit = el('div', { 'data-testid': 'aux-pane-split' });
      const nestedPortalInsideSheet = el('div', { 'data-base-ui-portal': '' });
      sheet.append(auxSplit, nestedPortalInsideSheet);

      const sidebar = el('div', { 'data-testid': 'sidebar-split' });
      const rootPortal = el('div', { 'data-base-ui-portal': '' });
      const bodyPortal = el('div', { 'data-base-ui-portal': '' });
      const ownedPortal = el('div', { 'data-base-ui-portal': '', 'data-apogee-owned': '1' });

      shell.append(sidebar, sheet);
      root.append(shell, rootPortal);
      document.body.append(root, bodyPortal, ownedPortal);

      const primaryRoots = host.getSegmentedObservationRoots('primary');

      // Zero ancestor/descendant overlap in subtreeRoots!
      for (const a of primaryRoots.subtreeRoots) {
        for (const b of primaryRoots.subtreeRoots) {
          if (a !== b) {
            expect(a.contains(b), 'subtreeRoots must not contain overlapping ancestor/descendant').toBe(false);
          }
        }
      }

      expect(primaryRoots.subtreeRoots).toContain(sheet);
      expect(primaryRoots.subtreeRoots).toContain(sidebar);
      expect(primaryRoots.subtreeRoots).toContain(rootPortal);
      expect(primaryRoots.subtreeRoots).toContain(bodyPortal);
      expect(primaryRoots.subtreeRoots).not.toContain(auxSplit); // deduplicated under sheet
      expect(primaryRoots.subtreeRoots).not.toContain(nestedPortalInsideSheet); // deduplicated under sheet
      expect(primaryRoots.subtreeRoots).not.toContain(ownedPortal);

      // #root and document.body MUST appear in directChildRoots for portal mount discovery (even on Stage = none)
      expect(primaryRoots.directChildRoots).toContain(root);
      expect(primaryRoots.directChildRoots).toContain(document.body);

      // Sub-panel returns strictly { subtreeRoots: [document.body], directChildRoots: [] }
      const subPanelRoots = host.getSegmentedObservationRoots('sub-panel');
      expect(subPanelRoots.subtreeRoots).toEqual([document.body]);
      expect(subPanelRoots.directChildRoots).toEqual([]);
    });
  });

  // ==========================================================================
  // 6. hasSegmentedControlMutation()
  // ==========================================================================

  describe('6. hasSegmentedControlMutation()', () => {
    it('returns false for streaming text churn and owned-only mutations, and true for segmented control / portal / dialog open-close mutations', () => {
      // Streaming text churn targets -> MUST return false
      const markdownRoot = el('div', { 'data-markdown-root': 'true' });
      const streamChunk = el('span', {}, 'Streaming token...');
      const elapsed = el('span', { 'data-testid': 'tool-group-elapsed' }, '1.2s');
      const ownedRoot = el('div', { 'data-apogee-owned': '1' });
      const ownedToggle = el('div', { 'data-slot': 'toggle-group', 'data-apogee-owned': '1' });
      const ordinaryBox = el('div');
      const ordinarySpan = el('span', {}, 'plain');
      document.body.append(markdownRoot, elapsed, ownedRoot, ordinaryBox);

      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'childList', target: markdownRoot, addedNodes: [streamChunk] }),
          makeMutationRecord({ type: 'characterData', target: elapsed }),
          makeMutationRecord({ type: 'childList', target: ownedRoot, addedNodes: [ownedToggle] }),
          makeMutationRecord({ type: 'childList', target: ordinaryBox, addedNodes: [ownedToggle] }),
          makeMutationRecord({ type: 'childList', target: ordinaryBox, addedNodes: [ordinarySpan] }),
          makeMutationRecord({ type: 'attributes', target: ordinaryBox, attributeName: 'class' }),
        ])
      ).toBe(false);

      // 1. Segmented control added directly or nested inside added wrapper -> true
      const wrapper = el('div');
      const toggle = el('div', { 'data-slot': 'toggle-group' });
      wrapper.appendChild(toggle);
      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'childList', target: ordinaryBox, addedNodes: [wrapper] }),
        ])
      ).toBe(true);

      // 2. Segmented control removed -> true
      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'childList', target: ordinaryBox, removedNodes: [toggle] }),
        ])
      ).toBe(true);

      // 3. Portal added or mutated -> true
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);
      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'childList', target: document.body, addedNodes: [portal] }),
        ])
      ).toBe(true);
      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'childList', target: portal, addedNodes: [el('div')] }),
        ])
      ).toBe(true);

      // 4. Dialog open / close / hidden attribute mutation -> true
      const dialog = el('div', { role: 'dialog' });
      document.body.appendChild(dialog);
      for (const attr of ['data-open', 'data-closed', 'hidden']) {
        expect(
          host.hasSegmentedControlMutation([
            makeMutationRecord({ type: 'attributes', target: dialog, attributeName: attr }),
          ]),
          `Expected true for dialog ${attr} mutation`
        ).toBe(true);
      }

      // 5. Ancestor containing segmented control toggling hidden -> true
      const section = el('section');
      section.appendChild(el('div', { 'data-slot': 'toggle-group' }));
      document.body.appendChild(section);
      expect(
        host.hasSegmentedControlMutation([
          makeMutationRecord({ type: 'attributes', target: section, attributeName: 'hidden' }),
        ])
      ).toBe(true);
    });
  });
});
