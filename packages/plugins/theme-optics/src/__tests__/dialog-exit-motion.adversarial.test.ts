import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassEngine,
  getSharedSoftGlassRefCount,
  releaseSharedSoftGlassEngine,
  type SurfaceOptions,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import {
  createThemeOpticsHarness as createHarness,
  flushMicrotasks,
  installManualRaf,
  installMockCanvasContexts,
  makeDefaultConfig,
  mockRect,
  setViewportSize,
  stripCssComments,
  type RafController,
  type RectLike,
} from './_harness';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function getOwnLeafPlate(hostEl: HTMLElement): HTMLElement | null {
  return hostEl.querySelector<HTMLElement>(':scope > [data-apogee-glass-plate="1"]');
}

function makeTransitionEvent(type: 'transitionend' | 'transitioncancel', propertyName: string): Event {
  const ev = new Event(type, { bubbles: true });
  Object.defineProperty(ev, 'propertyName', { value: propertyName });
  return ev;
}

function collectAllApogeeAttributes(): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const node of all) {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: node.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

function collectApogeeAttrsInSubtree(root: Element): Array<{ tag: string; attr: string; value: string }> {
  const found: Array<{ tag: string; attr: string; value: string }> = [];
  const all: Element[] = [root, ...Array.from(root.querySelectorAll('*'))];
  for (const node of all) {
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: node.tagName, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

function mountBaseWorkbench() {
  const shell = el('div', { class: 'agy-shell' });
  const insetShell = el('div', { class: 'agy-inset-shell' });
  insetShell.style.setProperty('--card-radius', '12px');

  const sidebarNav = el('div', { role: 'navigation', class: 'bg-sidebar' });
  mockRect(sidebarNav, { top: 0, left: 0, width: 280, height: 960 });

  const sheet = el('div', { class: 'agy-sheet' });
  mockRect(sheet, { top: 0, left: 281, width: 1319, height: 960 });

  const header = el('div', { 'data-main-content-header': 'true' });
  mockRect(header, { top: 0, left: 281, width: 1319, height: 46 });

  const mainBody = el('div', { 'data-main-content-body': 'true' });
  mockRect(mainBody, { top: 46, left: 281, width: 1319, height: 914 });

  const convView = el('div', { 'data-testid': 'conversation-view' });
  const autoScroll = el('div', { 'data-testid': 'autoscroll-viewport' });
  convView.appendChild(autoScroll);

  const composerOuter = el('div', { class: 'surface-composer' });
  const composerCard = el('div', { class: 'surface-composer-card' });
  composerCard.style.borderRadius = '20px';
  mockRect(composerCard, { top: 820, left: 420, width: 880, height: 84 });
  composerOuter.appendChild(composerCard);

  mainBody.append(convView, composerOuter);
  sheet.append(header, mainBody);
  insetShell.append(sidebarNav, sheet);
  shell.appendChild(insetShell);
  document.body.appendChild(shell);

  return { shell, insetShell, sidebarNav, sheet, header, mainBody, convView, autoScroll, composerOuter, composerCard };
}

interface BuildSettingsFixtureOpts {
  withEnclosingDialog?: boolean;
  withCenterWrapper?: boolean;
  dimmedWrapper?: boolean;
  withBackdropSibling?: boolean;
  zIndex?: string;
  rect?: RectLike;
  radius?: string;
  borderLeftWidth?: string;
}

function buildSettingsFixture(opts?: BuildSettingsFixtureOpts) {
  const rect = opts?.rect ?? { top: 80, left: 260, width: 1024, height: 740 };
  const dialog = el('div', {
    id: 'settings-dialog-root',
    role: 'dialog',
    'aria-modal': 'true',
    tabindex: '-1',
    'data-open': '',
    class: 'agy-dialog settings-modal-container rounded-2xl',
  });
  dialog.style.borderRadius = opts?.radius ?? '24px';
  dialog.style.borderLeftWidth = opts?.borderLeftWidth ?? '1px';
  dialog.style.borderLeftStyle = 'solid';
  if (opts?.zIndex && !opts?.withCenterWrapper && !opts?.withEnclosingDialog) {
    dialog.style.zIndex = opts.zIndex;
  }
  mockRect(dialog, rect);

  const body = el('div', { id: 'settings-body', class: 'flex h-full w-full bg-background' });
  mockRect(body, { top: rect.top + 1, left: rect.left + 1, width: rect.width - 2, height: rect.height - 2 });

  const sidebar = el('div', {
    id: 'settings-nav',
    'data-testid': 'settings-sidebar',
    class: 'w-60 shrink-0 overflow-y-auto bg-sidebar',
  });
  mockRect(sidebar, { top: rect.top + 1, left: rect.left + 1, width: 240, height: rect.height - 2 });

  const sidebarSticky = el('div', { class: 'sticky top-0 z-10 bg-sidebar px-3 py-2' });
  const searchInput = el('input', {
    id: 'settings-search',
    type: 'text',
    value: 'initial',
    tabindex: '0',
  }) as HTMLInputElement;
  sidebarSticky.appendChild(searchInput);
  sidebar.appendChild(sidebarSticky);

  const contentPane = el('div', {
    id: 'settings-content',
    class: 'flex-1 overflow-y-auto p-6',
  });
  mockRect(contentPane, {
    top: rect.top + 1,
    left: rect.left + 241,
    width: rect.width - 242,
    height: rect.height - 2,
  });

  const toggleGroup = el('div', { 'data-slot': 'toggle-group', role: 'group', class: 'inline-flex rounded-lg' });
  toggleGroup.append(
    el('button', { type: 'button', 'aria-pressed': 'true' }, 'System'),
    el('button', { type: 'button', 'aria-pressed': 'false' }, 'Dark')
  );
  contentPane.appendChild(toggleGroup);

  body.append(sidebar, contentPane);
  dialog.appendChild(body);

  let enclosingDialog: HTMLElement | null = null;
  let core: HTMLElement = dialog;
  if (opts?.withEnclosingDialog) {
    enclosingDialog = el('div', {
      role: 'dialog',
      'aria-modal': 'true',
      'data-open': '',
      class: 'fixed inset-0 flex items-center justify-center',
    });
    if (opts?.zIndex && !opts?.withCenterWrapper) {
      enclosingDialog.style.zIndex = opts.zIndex;
    }
    mockRect(enclosingDialog, { top: 0, left: 0, width: 1600, height: 960 });
    enclosingDialog.appendChild(dialog);
    core = enclosingDialog;
  }

  let backdropSibling: HTMLElement | null = null;
  if (opts?.withBackdropSibling) {
    backdropSibling = el('div', {
      'data-backdrop': '',
      class: 'fixed inset-0 bg-black/50',
    });
    backdropSibling.style.position = 'fixed';
    backdropSibling.style.inset = '0px';
    backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    if (opts?.zIndex) backdropSibling.style.zIndex = opts.zIndex;
    mockRect(backdropSibling, { top: 0, left: 0, width: 1600, height: 960 });
  }

  let centerWrapper: HTMLElement | null = null;
  let root: HTMLElement = core;
  if (opts?.withCenterWrapper) {
    const dimmed = opts.dimmedWrapper !== false;
    centerWrapper = el('div', {
      class: dimmed
        ? 'fixed inset-0 flex items-center justify-center animate-modalFadeIn bg-black/50'
        : 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
    });
    centerWrapper.style.position = 'fixed';
    centerWrapper.style.inset = '0px';
    centerWrapper.style.backgroundColor = dimmed ? 'rgba(0, 0, 0, 0.5)' : 'transparent';
    if (opts?.zIndex) centerWrapper.style.zIndex = opts.zIndex;
    mockRect(centerWrapper, { top: 0, left: 0, width: 1600, height: 960 });
    centerWrapper.appendChild(core);
    root = centerWrapper;
  } else if (backdropSibling) {
    const wrap = el('div', { 'data-base-ui-portal': '' });
    wrap.append(backdropSibling, core);
    root = wrap;
  }

  return {
    root,
    centerWrapper,
    enclosingDialog,
    backdropSibling,
    dialog,
    body,
    sidebar,
    sidebarSticky,
    searchInput,
    contentPane,
    toggleGroup,
  };
}

function buildStandardDialogFixture(opts?: {
  withEnclosingShell?: boolean;
  dimmedWrapper?: boolean;
  withBackdropSibling?: boolean;
  zIndex?: string;
  rect?: RectLike;
}) {
  const rect = opts?.rect ?? { top: 240, left: 520, width: 480, height: 220 };
  const dialog = el('div', {
    id: 'confirm-dialog',
    role: 'alertdialog',
    'aria-modal': 'true',
    tabindex: '-1',
    'data-open': '',
    class: 'agy-dialog rounded-2xl',
  });
  dialog.style.borderRadius = '16px';
  dialog.textContent = 'Discard draft changes?';
  if (opts?.zIndex && !opts?.withEnclosingShell && !opts?.dimmedWrapper) {
    dialog.style.zIndex = opts.zIndex;
  }
  mockRect(dialog, rect);

  let enclosingShell: HTMLElement | null = null;
  let core: HTMLElement = dialog;
  if (opts?.withEnclosingShell) {
    enclosingShell = el('div', {
      role: 'dialog',
      'data-modal-shell': '',
      'data-open': '',
    });
    if (opts?.zIndex && !opts?.dimmedWrapper) enclosingShell.style.zIndex = opts.zIndex;
    mockRect(enclosingShell, rect);
    enclosingShell.appendChild(dialog);
    core = enclosingShell;
  }

  let backdropSibling: HTMLElement | null = null;
  if (opts?.withBackdropSibling) {
    backdropSibling = el('div', { class: 'fixed inset-0 bg-black/40' });
    backdropSibling.style.position = 'fixed';
    backdropSibling.style.inset = '0px';
    backdropSibling.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
    mockRect(backdropSibling, { top: 0, left: 0, width: 1600, height: 960 });
  }

  let modalWrapper: HTMLElement | null = null;
  let root: HTMLElement = core;
  if (opts?.dimmedWrapper !== undefined) {
    modalWrapper = el('div', {
      class: opts.dimmedWrapper
        ? 'fixed inset-0 flex items-center justify-center animate-modalFadeIn bg-black/50'
        : 'fixed inset-0 flex items-center justify-center animate-modalFadeIn',
    });
    modalWrapper.style.position = 'fixed';
    modalWrapper.style.inset = '0px';
    modalWrapper.style.backgroundColor = opts.dimmedWrapper ? 'rgba(0, 0, 0, 0.5)' : 'transparent';
    if (opts?.zIndex) modalWrapper.style.zIndex = opts.zIndex;
    mockRect(modalWrapper, { top: 0, left: 0, width: 1600, height: 960 });
    modalWrapper.appendChild(core);
    root = modalWrapper;
  } else if (backdropSibling) {
    const wrap = el('div', { 'data-base-ui-portal': '' });
    wrap.append(backdropSibling, core);
    root = wrap;
  }

  return { root, modalWrapper, enclosingShell, backdropSibling, dialog };
}

function buildFastPickFixture(opts?: {
  dimmedWrapper?: boolean;
  zIndex?: string;
  rect?: RectLike;
}) {
  const rect = opts?.rect ?? { top: 96, left: 500, width: 600, height: 380 };
  const wrapper = el('div', {
    class:
      opts?.dimmedWrapper === false
        ? 'fixed inset-0 flex items-start justify-center animate-modalFadeIn'
        : 'fixed inset-0 flex items-start justify-center animate-modalFadeIn bg-black/45',
  });
  wrapper.style.position = 'fixed';
  wrapper.style.inset = '0px';
  wrapper.style.backgroundColor = opts?.dimmedWrapper === false ? 'transparent' : 'rgba(0, 0, 0, 0.45)';
  if (opts?.zIndex) wrapper.style.zIndex = opts.zIndex;
  mockRect(wrapper, { top: 0, left: 0, width: 1600, height: 960 });

  const modalShell = el('div', {
    role: 'dialog',
    'data-modal-shell': '',
    'data-open': '',
  });
  mockRect(modalShell, rect);

  const panel = el('div', {
    'data-testid': 'fastpick',
    class: 'agy-fastpick rounded-xl',
    tabindex: '0',
  });
  panel.style.borderRadius = '12px';
  mockRect(panel, rect);

  const input = el('input', { type: 'text' }) as HTMLInputElement;
  const listbox = el('div', { role: 'listbox', class: 'overflow-y-auto' });
  mockRect(listbox, { top: rect.top + 44, left: rect.left + 8, width: rect.width - 16, height: rect.height - 52 });
  for (let i = 0; i < 4; i += 1) {
    listbox.appendChild(el('div', { role: 'option' }, `File ${i + 1}.ts`));
  }
  panel.append(input, listbox);
  modalShell.appendChild(panel);
  wrapper.appendChild(modalShell);

  return { root: wrapper, wrapper, modalShell, panel, input, listbox };
}

// ============================================================================
// W3C Selectors Level 4 specificity & CSS cascade verifier for static tests
// ============================================================================

interface ParsedCssRule {
  selector: string;
  declarations: Array<{ prop: string; value: string; important: boolean }>;
  order: number;
}

function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depthParen += 1;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
    } else if (ch === '[') {
      depthBracket += 1;
    } else if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
    } else if (ch === sep && depthParen === 0 && depthBracket === 0) {
      out.push(input.slice(start, i));
      start = i + 1;
    }
  }
  out.push(input.slice(start));
  return out;
}

function parseTopLevelCssRules(css: string): ParsedCssRule[] {
  const clean = stripCssComments(css);
  const rules: ParsedCssRule[] = [];
  let order = 0;
  let i = 0;
  const n = clean.length;

  while (i < n) {
    while (i < n && /\s/.test(clean[i])) i += 1;
    if (i >= n) break;

    if (clean[i] === '@') {
      // Skip at-rule block or statement (dialog exit rules are all top-level)
      let brace = -1;
      let semi = -1;
      let j = i;
      while (j < n) {
        if (clean[j] === '{') {
          brace = j;
          break;
        }
        if (clean[j] === ';') {
          semi = j;
          break;
        }
        j += 1;
      }
      if (semi !== -1 && (brace === -1 || semi < brace)) {
        i = semi + 1;
      } else if (brace !== -1) {
        let depth = 1;
        j = brace + 1;
        while (j < n && depth > 0) {
          if (clean[j] === '{') depth += 1;
          else if (clean[j] === '}') depth -= 1;
          j += 1;
        }
        i = j;
      } else {
        break;
      }
      continue;
    }

    const openBrace = clean.indexOf('{', i);
    if (openBrace === -1) break;
    const selectorText = clean.slice(i, openBrace).trim();
    let depth = 1;
    let j = openBrace + 1;
    while (j < n && depth > 0) {
      if (clean[j] === '{') depth += 1;
      else if (clean[j] === '}') depth -= 1;
      j += 1;
    }
    const bodyText = clean.slice(openBrace + 1, j - 1);
    const declarations: Array<{ prop: string; value: string; important: boolean }> = [];
    for (const rawDecl of splitTopLevel(bodyText, ';')) {
      const trimmed = rawDecl.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(':');
      if (colon === -1) continue;
      const prop = trimmed.slice(0, colon).trim().toLowerCase();
      let val = trimmed.slice(colon + 1).trim();
      const important = /!important\s*$/i.test(val);
      if (important) val = val.replace(/!important\s*$/i, '').trim();
      declarations.push({ prop, value: val, important });
    }
    for (const sel of splitTopLevel(selectorText, ',')) {
      const trimmedSel = sel.trim();
      if (!trimmedSel) continue;
      rules.push({ selector: trimmedSel, declarations, order: order++ });
    }
    i = j;
  }
  return rules;
}

type Specificity = readonly [number, number, number];

function compareSpecificity(a: Specificity, b: Specificity): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function computeSelectorSpecificity(selector: string): Specificity {
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  const s = selector.trim();
  const n = s.length;

  while (i < n) {
    const ch = s[i];
    if (/\s|>|\+|~/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '*') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      a += 1;
      i += 1;
      while (i < n && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '.') {
      b += 1;
      i += 1;
      while (i < n && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    if (ch === '[') {
      b += 1;
      i += 1;
      let quote: string | null = null;
      while (i < n) {
        if (quote) {
          if (s[i] === '\\') i += 1;
          else if (s[i] === quote) quote = null;
        } else if (s[i] === '"' || s[i] === "'") {
          quote = s[i];
        } else if (s[i] === ']') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === ':') {
      const isPseudoEl = s[i + 1] === ':';
      i += isPseudoEl ? 2 : 1;
      const nameStart = i;
      while (i < n && /[\w-]/.test(s[i])) i += 1;
      const name = s.slice(nameStart, i).toLowerCase();
      if (s[i] === '(') {
        const argStart = i + 1;
        let depth = 1;
        i += 1;
        let quote: string | null = null;
        while (i < n && depth > 0) {
          if (quote) {
            if (s[i] === '\\') i += 1;
            else if (s[i] === quote) quote = null;
          } else if (s[i] === '"' || s[i] === "'") {
            quote = s[i];
          } else if (s[i] === '(') {
            depth += 1;
          } else if (s[i] === ')') {
            depth -= 1;
          }
          i += 1;
        }
        const arg = s.slice(argStart, i - 1);
        if (name === 'where') {
          // :where() always has 0 specificity
        } else if (name === 'not' || name === 'is' || name === 'has') {
          let maxSpec: Specificity = [0, 0, 0];
          for (const part of splitTopLevel(arg, ',')) {
            const spec = computeSelectorSpecificity(part);
            if (compareSpecificity(spec, maxSpec) > 0) maxSpec = spec;
          }
          a += maxSpec[0];
          b += maxSpec[1];
          c += maxSpec[2];
        } else {
          b += 1;
        }
      } else if (isPseudoEl) {
        c += 1;
      } else {
        b += 1;
      }
      continue;
    }
    if (/[a-zA-Z_-]/.test(ch)) {
      c += 1;
      while (i < n && /[\w-]/.test(s[i])) i += 1;
      continue;
    }
    i += 1;
  }

  return [a, b, c];
}

function expandTransitionShorthand(val: string): Record<string, string> {
  if (val.trim().toLowerCase() === 'none') {
    return {
      'transition-property': 'none',
      'transition-duration': '0s',
      'transition-timing-function': 'ease',
    };
  }
  const firstLayer = splitTopLevel(val, ',')[0].trim();
  const tokens: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= firstLayer.length; i += 1) {
    const ch = firstLayer[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if ((ch === undefined || /\s/.test(ch)) && depth === 0) {
      const tok = firstLayer.slice(start, i).trim();
      if (tok) tokens.push(tok);
      start = i + 1;
    }
  }
  const prop = tokens[0] ?? 'all';
  const duration = tokens[1] ?? '0s';
  const timing = tokens[2] ?? 'ease';
  return {
    'transition-property': prop,
    'transition-duration': duration,
    'transition-timing-function': timing,
  };
}

function resolveCascadedProps(
  rules: readonly ParsedCssRule[],
  target: Element
): Map<string, { value: string; selector: string; specificity: Specificity }> {
  const winners = new Map<
    string,
    { value: string; important: boolean; specificity: Specificity; order: number; selector: string }
  >();

  for (const rule of rules) {
    if (rule.selector.includes('::')) continue;
    let matched = false;
    try {
      matched = target.matches(rule.selector);
    } catch {
      matched = false;
    }
    if (!matched) continue;
    const specificity = computeSelectorSpecificity(rule.selector);

    for (const decl of rule.declarations) {
      const expanded: Array<[string, string]> =
        decl.prop === 'transition'
          ? [['transition', decl.value], ...Object.entries(expandTransitionShorthand(decl.value))]
          : [[decl.prop, decl.value]];

      for (const [prop, value] of expanded) {
        const cur = winners.get(prop);
        const beats =
          !cur ||
          (decl.important && !cur.important) ||
          (decl.important === cur.important &&
            (compareSpecificity(specificity, cur.specificity) > 0 ||
              (compareSpecificity(specificity, cur.specificity) === 0 &&
                rule.order >= cur.order)));
        if (beats) {
          winners.set(prop, {
            value,
            important: decl.important,
            specificity,
            order: rule.order,
            selector: rule.selector,
          });
        }
      }
    }
  }

  const out = new Map<string, { value: string; selector: string; specificity: Specificity }>();
  for (const [k, v] of winners) {
    out.set(k, { value: v.value, selector: v.selector, specificity: v.specificity });
  }
  return out;
}

describe('theme-optics Dialog Exit Motion (Path 1 Base UI + Path 2 Ghost + Static CSS) — adversarial black-box', () => {
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<ReturnType<typeof createHarness>> = [];
  let raf: RafController | null = null;

  beforeEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    document.documentElement.className = '';
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1600, 960);
    mockRect(document.body, { top: 0, left: 0, width: 1600, height: 960 });
    raf = installManualRaf();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    while (getSharedSoftGlassRefCount(document) > 0) {
      releaseSharedSoftGlassEngine(document);
    }
    clearSoftGlassModuleCaches();
    vi.useRealTimers();
    raf?.restore();
    raf = null;
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  function trackAc(): AbortController {
    const ac = new AbortController();
    activeControllers.push(ac);
    return ac;
  }

  function trackHarness(opts?: Parameters<typeof createHarness>[0]) {
    const h = createHarness(opts);
    activeHarnesses.push(h);
    return h;
  }

  // ==========================================================================
  // 1. Path 1 — Base UI [data-ending-style] on dialog & enclosing shell
  // ==========================================================================

  describe('1. Path 1 — Base UI [data-ending-style] (Settings, standard .agy-dialog, FastPick)', () => {
    it('stamps data-apogee-dialog-shell="1" from mount, stays glass-attached with phase="exiting" across self and enclosing-shell [data-ending-style], preserves Settings body/sidebar/concentric radius & modalWrapper with zero opaque flash, and spawns zero double-exit ghost on unmount', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const occluderSpy = vi.spyOn(SoftGlassEngine.prototype, 'setPointLightOccluderRects');

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // A. Floating rounded Settings modal inside enclosing [role="dialog"] + dimming modalWrapper
      const settings = buildSettingsFixture({
        withEnclosingDialog: true,
        withCenterWrapper: true,
        dimmedWrapper: true,
        radius: '24px',
        borderLeftWidth: '1px',
      });
      portal.appendChild(settings.root);

      // Frame-0 (0 rAFs): enclosing shell MUST already be stamped BEFORE ending!
      await flushMicrotasks();
      expect(settings.enclosingDialog!.getAttribute('data-apogee-dialog-shell')).toBe('1');
      expect(settings.dialog.getAttribute('data-apogee-dialog-shell')).toBeNull();
      expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(settings.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      const settingsPlate = getOwnLeafPlate(settings.dialog);
      expect(settingsPlate).not.toBeNull();

      // Settle into steady state
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();

      // Trigger Base UI exit on enclosing [role="dialog"] shell
      settings.enclosingDialog!.removeAttribute('data-open');
      settings.enclosingDialog!.setAttribute('data-closed', '');
      settings.enclosingDialog!.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();

      // MUST stay glass-attached on exact same leaf plate with phase="exiting" and zero opaque flash
      expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(settings.dialog.getAttribute('data-apogee-glass-role')).toBe('dialog');
      expect(getOwnLeafPlate(settings.dialog)).toBe(settingsPlate);
      expect(settingsPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(settings.enclosingDialog!.getAttribute('data-apogee-dialog-shell')).toBe('1');
      expect(settings.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(settings.centerWrapper!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(settings.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(settings.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
      expect(settings.sidebar.getAttribute('data-apogee-settings-sidebar')).toBe('1');
      expect(settings.sidebarSticky.getAttribute('data-apogee-settings-sidebar-sticky')).toBe('1');
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Enclosing shell MUST stay excluded from point-light occluders while exiting
      const lastOccluders = occluderSpy.mock.calls.at(-1)?.[0] ?? [];
      expect(lastOccluders).not.toContainEqual({ top: 0, left: 0, width: 1600, height: 960 });

      // Base UI finishes exit and removes the dialog tree -> zero residue AND zero double-exit ghost!
      settings.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(collectApogeeAttrsInSubtree(settings.root)).toEqual([]);
      expect(settings.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
      expect(getOwnLeafPlate(settings.dialog)).toBeNull();
      expect(
        document.querySelectorAll('[data-apogee-dialog-exit-layer="1"], [data-apogee-dialog-exit-ghost="1"]'),
        'Path 1 exit followed by DOM removal must NOT spawn a double-exit ghost'
      ).toHaveLength(0);

      // B. Standard .agy-dialog with [data-ending-style] directly on self + FastPick with [data-ending-style] on enclosing modalShell
      const std = buildStandardDialogFixture({ dimmedWrapper: true });
      const fp = buildFastPickFixture({ dimmedWrapper: true });
      portal.append(std.root, fp.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      expect(std.dialog.getAttribute('data-apogee-dialog-shell')).toBeNull();
      expect(fp.modalShell.getAttribute('data-apogee-dialog-shell')).toBe('1');
      const stdPlate = getOwnLeafPlate(std.dialog);
      const fpPlate = getOwnLeafPlate(fp.panel);

      // Exit both via Path 1
      std.dialog.removeAttribute('data-open');
      std.dialog.setAttribute('data-closed', '');
      std.dialog.setAttribute('data-ending-style', '');

      fp.modalShell.removeAttribute('data-open');
      fp.modalShell.setAttribute('data-closed', '');
      fp.modalShell.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(std.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(getOwnLeafPlate(std.dialog)).toBe(stdPlate);
      expect(std.modalWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(std.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(getOwnLeafPlate(fp.panel)).toBe(fpPlate);
      expect(fp.modalShell.getAttribute('data-apogee-dialog-shell')).toBe('1');
      expect(fp.wrapper.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(fp.wrapper.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Remove both after Path 1 -> zero double-exit ghosts!
      std.root.remove();
      fp.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(collectApogeeAttrsInSubtree(std.root)).toEqual([]);
      expect(collectApogeeAttrsInSubtree(fp.root)).toEqual([]);
    });

    it('preserves Settings interior [data-apogee-toggle-group="1"] without opaque flash during Path 1 [data-ending-style] exit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const settings = buildSettingsFixture({
        withEnclosingDialog: true,
        withCenterWrapper: true,
        dimmedWrapper: true,
        radius: '24px',
        borderLeftWidth: '1px',
      });
      portal.appendChild(settings.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(settings.toggleGroup.getAttribute('data-apogee-toggle-group')).toBe('1');

      settings.enclosingDialog!.removeAttribute('data-open');
      settings.enclosingDialog!.setAttribute('data-closed', '');
      settings.enclosingDialog!.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(
        settings.toggleGroup.getAttribute('data-apogee-toggle-group'),
        'Settings toggle-group must stay styled during Path 1 exit to avoid opaque flash'
      ).toBe('1');
    });

    it('supports interruptible mid-flight reopen (removing data-ending-style/data-closed OR restoring data-open) smoothly into entering -> steady without unmounting/rebuilding leaf-plate', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Case 1: Settings modal exiting on self, reopened by removing data-ending-style & data-closed + restoring data-open
      const settings = buildSettingsFixture({
        withCenterWrapper: true,
        dimmedWrapper: true,
        radius: '24px',
        borderLeftWidth: '1px',
      });
      portal.appendChild(settings.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      const originalSettingsPlate = getOwnLeafPlate(settings.dialog);
      expect(originalSettingsPlate).not.toBeNull();

      settings.dialog.removeAttribute('data-open');
      settings.dialog.setAttribute('data-closed', '');
      settings.dialog.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Mid-flight reopen!
      settings.dialog.removeAttribute('data-ending-style');
      settings.dialog.removeAttribute('data-closed');
      settings.dialog.setAttribute('data-open', '');
      await flushMicrotasks();

      expect(getOwnLeafPlate(settings.dialog)).toBe(originalSettingsPlate);
      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBe('entering');
      expect(settings.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(settings.centerWrapper!.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(settings.body.getAttribute('data-apogee-settings-body')).toBe('1');
      expect(settings.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');

      // Settles into steady (null phase) keeping exact same plate
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(settings.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(settings.dialog)).toBe(originalSettingsPlate);

      // Case 2: FastPick exiting on enclosing modalShell, reopened by restoring data-open & removing data-closed while data-ending-style lingers momentarily
      const fp = buildFastPickFixture({ dimmedWrapper: true });
      portal.appendChild(fp.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      const originalFpPlate = getOwnLeafPlate(fp.panel);
      expect(originalFpPlate).not.toBeNull();

      fp.modalShell.removeAttribute('data-open');
      fp.modalShell.setAttribute('data-closed', '');
      fp.modalShell.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Rapid reopen while data-ending-style is still present
      fp.modalShell.removeAttribute('data-closed');
      fp.modalShell.setAttribute('data-open', '');
      await flushMicrotasks();

      expect(getOwnLeafPlate(fp.panel)).toBe(originalFpPlate);
      expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('entering');
      expect(fp.wrapper.getAttribute('data-apogee-dialog-phase')).toBeNull();

      fp.modalShell.removeAttribute('data-ending-style');
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(fp.panel)).toBe(originalFpPlate);
    });

    it('detaches immediately in 0ms (0 rAFs, 0 ghosts) on bare [data-closed], [data-ending-style][data-instant], motion="off", and closing while still in unpainted starting phase', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // 1. Bare [data-closed] (no [data-ending-style]) -> immediate 0ms detach
      const bareClose = buildSettingsFixture({ withCenterWrapper: true, dimmedWrapper: true });
      portal.appendChild(bareClose.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      bareClose.dialog.removeAttribute('data-open');
      bareClose.dialog.setAttribute('data-closed', '');
      await flushMicrotasks(); // ZERO rAFs!
      expect(bareClose.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(bareClose.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(bareClose.dialog)).toBeNull();
      expect(bareClose.centerWrapper!.getAttribute('data-apogee-modal-wrapper')).toBeNull();
      expect(bareClose.body.getAttribute('data-apogee-settings-body')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      bareClose.root.remove();
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 2. [data-ending-style][data-instant] -> immediate 0ms detach (while data-instant="false" stays exiting)
      const instantFp = buildFastPickFixture({ dimmedWrapper: true });
      portal.appendChild(instantFp.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      instantFp.modalShell.removeAttribute('data-open');
      instantFp.modalShell.setAttribute('data-closed', '');
      instantFp.modalShell.setAttribute('data-ending-style', '');
      instantFp.modalShell.setAttribute('data-instant', 'false');
      await flushMicrotasks();
      expect(instantFp.panel.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(instantFp.panel.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Flip data-instant="escape" -> immediate 0ms detach!
      instantFp.modalShell.setAttribute('data-instant', 'escape');
      await flushMicrotasks(); // ZERO rAFs!
      expect(instantFp.panel.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(instantFp.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(instantFp.modalShell.getAttribute('data-apogee-dialog-shell')).toBeNull();
      expect(getOwnLeafPlate(instantFp.panel)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      instantFp.root.remove();
      await flushMicrotasks();

      // 3. Closing while still in unpainted 'starting' phase (0 rAFs after mount!) -> immediate 0ms detach, NEVER enters 'exiting'
      const unpainted = buildStandardDialogFixture({ withEnclosingShell: true, dimmedWrapper: true });
      portal.appendChild(unpainted.root);
      await flushMicrotasks(); // 0 rAFs!
      expect(unpainted.dialog.getAttribute('data-apogee-dialog-phase')).toBe('starting');

      unpainted.enclosingShell!.removeAttribute('data-open');
      unpainted.enclosingShell!.setAttribute('data-closed', '');
      unpainted.enclosingShell!.setAttribute('data-ending-style', '');
      await flushMicrotasks(); // 0 rAFs!
      expect(unpainted.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(unpainted.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(unpainted.dialog)).toBeNull();
      expect(unpainted.enclosingShell!.getAttribute('data-apogee-dialog-shell')).toBeNull();
      expect(unpainted.modalWrapper!.getAttribute('data-apogee-modal-wrapper')).toBeNull();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(unpainted.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      unpainted.root.remove();

      // 4. motion='off' -> immediate 0ms detach on [data-closed][data-ending-style]
      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();

      const offDlg = buildStandardDialogFixture({ dimmedWrapper: true });
      portal.appendChild(offDlg.root);
      await flushMicrotasks();
      raf!.flushAll();
      expect(offDlg.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(offDlg.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();

      offDlg.dialog.removeAttribute('data-open');
      offDlg.dialog.setAttribute('data-closed', '');
      offDlg.dialog.setAttribute('data-ending-style', '');
      await flushMicrotasks(); // 0 rAFs!
      expect(offDlg.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(offDlg.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(getOwnLeafPlate(offDlg.dialog)).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
    });

    it('suppresses SmoothHeight during data-apogee-dialog-phase="exiting" and resumes after mid-flight reopen', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const origWinRO = window.ResizeObserver;
      const origGlobalRO = globalThis.ResizeObserver;
      const origAnimate = HTMLElement.prototype.animate;

      const roInstances: Array<{ cb: ResizeObserverCallback; targets: Set<Element> }> = [];
      class ControlledRO {
        private readonly rec: { cb: ResizeObserverCallback; targets: Set<Element> };
        constructor(cb: ResizeObserverCallback) {
          this.rec = { cb, targets: new Set<Element>() };
          roInstances.push(this.rec);
        }
        observe(target: Element): void {
          this.rec.targets.add(target);
        }
        unobserve(target: Element): void {
          this.rec.targets.delete(target);
        }
        disconnect(): void {
          this.rec.targets.clear();
        }
      }

      const animCalls = new Map<HTMLElement, number>();
      HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement) {
        animCalls.set(this, (animCalls.get(this) ?? 0) + 1);
        return {
          playState: 'running',
          currentTime: 0,
          cancel: vi.fn(),
          finish: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        } as unknown as Animation;
      });
      window.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;
      globalThis.ResizeObserver = ControlledRO as unknown as typeof ResizeObserver;

      const fireResize = (target: HTMLElement, width: number, height: number) => {
        mockRect(target, { top: 200, left: 500, width, height });
        const entry = {
          target,
          borderBoxSize: [{ inlineSize: width, blockSize: height }],
          contentBoxSize: [{ inlineSize: width, blockSize: height }],
          contentRect: { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 },
        } as unknown as ResizeObserverEntry;
        for (const inst of roInstances) {
          if (inst.targets.has(target)) inst.cb([entry], {} as ResizeObserver);
        }
      };

      try {
        mountBaseWorkbench();
        const portal = el('div', { 'data-base-ui-portal': '' });
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        const fp = buildFastPickFixture({ rect: { top: 200, left: 500, width: 600, height: 320 } });
        portal.appendChild(fp.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Positive control: SmoothHeight runs when steady
        fireResize(fp.panel, 600, 320);
        animCalls.clear();
        fireResize(fp.panel, 600, 220);
        expect(animCalls.get(fp.panel) ?? 0).toBeGreaterThanOrEqual(1);

        // Enter Base UI exit -> SmoothHeight MUST be suppressed!
        fp.modalShell.removeAttribute('data-open');
        fp.modalShell.setAttribute('data-closed', '');
        fp.modalShell.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        animCalls.clear();
        fireResize(fp.panel, 600, 140);
        fireResize(fp.panel, 600, 280);
        expect(
          animCalls.get(fp.panel) ?? 0,
          'SmoothHeight must be suppressed while dialog is exiting'
        ).toBe(0);

        // Reopen mid-flight & settle -> SmoothHeight resumes!
        fp.modalShell.removeAttribute('data-ending-style');
        fp.modalShell.removeAttribute('data-closed');
        fp.modalShell.setAttribute('data-open', '');
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fp.panel.getAttribute('data-apogee-dialog-phase')).toBeNull();

        fireResize(fp.panel, 600, 280);
        animCalls.clear();
        fireResize(fp.panel, 600, 180);
        expect(animCalls.get(fp.panel) ?? 0).toBeGreaterThanOrEqual(1);
      } finally {
        window.ResizeObserver = origWinRO;
        globalThis.ResizeObserver = origGlobalRO;
        HTMLElement.prototype.animate = origAnimate;
      }
    });
  });

  // ==========================================================================
  // 2. Path 2 — Synchronous React DOM removal (owned Backdrop-Root-free exit ghost)
  // ==========================================================================

  describe('2. Path 2 — Synchronous React DOM removal exit ghost (Settings, .agy-dialog, FastPick)', () => {
    it('immediately cleans detached Settings host tree, spawns owned Backdrop-Root-free ghost at exact rect & z-index with sibling backdrop scrim and hot Soft Glass plate (pointLight: false), transitions to exiting on rAF, and self-cleans on transitionend & safety timer', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();
        const portal = el('div', { 'data-base-ui-portal': '' });
        document.body.appendChild(portal);

        const attachCalls: Array<{ el: HTMLElement; opts: SurfaceOptions | undefined }> = [];
        const origAttach = SoftGlassEngine.prototype.attachSurface;
        vi.spyOn(SoftGlassEngine.prototype, 'attachSurface').mockImplementation(function (
          this: SoftGlassEngine,
          targetEl: HTMLElement,
          opts?: SurfaceOptions
        ) {
          attachCalls.push({ el: targetEl, opts });
          return origAttach.call(this, targetEl, opts);
        });

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // 1. Mount & settle Settings modal with dimmed wrapper + explicit z-index
        const settings = buildSettingsFixture({
          withCenterWrapper: true,
          dimmedWrapper: true,
          zIndex: '75',
          rect: { top: 88, left: 244, width: 1024, height: 736 },
          radius: '24px',
          borderLeftWidth: '1px',
        });
        portal.appendChild(settings.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(settings.body.getAttribute('data-apogee-settings-body')).toBe('1');
        expect(settings.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');

        attachCalls.length = 0;

        // Synchronous React unmount (no [data-ending-style]!)
        settings.root.remove();
        await flushMicrotasks(); // ZERO rAFs yet!

        // Original detached Settings subtree MUST be 100% clean immediately!
        expect(collectApogeeAttrsInSubtree(settings.root)).toEqual([]);
        expect(settings.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
        expect(getOwnLeafPlate(settings.dialog)).toBeNull();
        expect(settings.dialog.querySelector('[data-apogee-owned="1"]')).toBeNull();

        // Owned exit layer + sibling backdrop scrim + ghost MUST be mounted in document.body!
        const layers = document.querySelectorAll<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layers).toHaveLength(1);
        const layer = layers[0];
        expect(layer.getAttribute('data-apogee-owned')).toBe('1');
        expect(layer.style.zIndex).toBe('75');

        const backdrop = layer.querySelector<HTMLElement>(':scope > [data-apogee-dialog-exit-backdrop="1"]');
        expect(backdrop).not.toBeNull();

        const ghost = layer.querySelector<HTMLElement>(':scope > [data-apogee-dialog-exit-ghost="1"]');
        expect(ghost).not.toBeNull();
        expect(backdrop!.contains(ghost!)).toBe(false);
        expect(ghost!.getAttribute('data-apogee-glass-role')).toBe('dialog');
        expect(ghost!.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(ghost!.style.left).toBe('244px');
        expect(ghost!.style.top).toBe('88px');
        expect(ghost!.style.width).toBe('1024px');
        expect(ghost!.style.height).toBe('736px');

        // Hot Soft Glass plate attached with pointLight: false
        const ghostPlate = getOwnLeafPlate(ghost!);
        expect(ghostPlate).not.toBeNull();
        expect(ghostPlate!.getAttribute('data-apogee-glass-attached')).toBe('1');
        const ghostAttachCall = attachCalls.find((c) => c.el === ghostPlate);
        expect(ghostAttachCall, 'ghost plate must be attached via SoftGlassEngine').toBeDefined();
        expect(ghostAttachCall?.opts?.pointLight).toBe(false);
        expect(ghost!.querySelector('canvas.sg-point-light-local')).toBeNull();

        // Settings interior preserved inside ghost for zero opaque flash
        const ghostBody = ghost!.querySelector<HTMLElement>('[data-apogee-settings-body="1"]');
        expect(ghostBody).not.toBeNull();
        expect(ghostBody!.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
        expect(ghost!.querySelector('[data-apogee-settings-sidebar="1"]')).not.toBeNull();
        expect(ghost!.querySelector('[data-apogee-settings-sidebar-sticky="1"]')).not.toBeNull();

        // Before rAF: Frame-0 starting pose (not yet 'exiting')
        expect(ghost!.getAttribute('data-apogee-dialog-phase')).toBeNull();

        // Flush rAF -> transitions to data-apogee-dialog-phase="exiting"
        raf!.flushNext();
        if (ghost!.getAttribute('data-apogee-dialog-phase') !== 'exiting') {
          raf!.flushNext();
        }
        expect(ghost!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
        expect(layer.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        // Unrelated transitionend on child MUST NOT prematurely destroy ghost
        ghostBody!.dispatchEvent(makeTransitionEvent('transitionend', 'color'));
        await flushMicrotasks();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(1);

        // Real transform transitionend on ghost -> immediate clean self-removal!
        ghost!.dispatchEvent(makeTransitionEvent('transitionend', 'transform'));
        await flushMicrotasks();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-dialog-exit-ghost="1"]')).toHaveLength(0);

        // 2. Undimmed standard dialog -> NO backdrop scrim created, and self-cleans via bounded safety timer when transitionend never fires!
        const undimmedStd = buildStandardDialogFixture({
          dimmedWrapper: false,
          rect: { top: 260, left: 540, width: 460, height: 210 },
        });
        portal.appendChild(undimmedStd.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        undimmedStd.root.remove();
        await flushMicrotasks();
        const layer2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layer2).not.toBeNull();
        expect(layer2!.querySelector('[data-apogee-dialog-exit-backdrop="1"]')).toBeNull();
        const ghost2 = layer2!.querySelector<HTMLElement>('[data-apogee-dialog-exit-ghost="1"]');
        expect(ghost2).not.toBeNull();
        expect(ghost2!.style.left).toBe('540px');
        expect(ghost2!.style.top).toBe('260px');

        raf!.flushAll();
        expect(ghost2!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        // Mid-flight (50ms) still present; after bounded safety timer (<= 600ms) cleaned up with 0 residue!
        vi.advanceTimersByTime(50);
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(1);

        vi.advanceTimersByTime(550);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
        expect(document.querySelectorAll('[data-apogee-dialog-exit-ghost="1"]')).toHaveLength(0);
      } finally {
        restoreCanvas();
      }
    });

    it('cleans up reduced-motion Path 2 exit ghost on visibility transitionend (matching theme.css reduced exit transition)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();
        const portal = el('div', { 'data-base-ui-portal': '' });
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'reduced' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        const fp = buildFastPickFixture({
          dimmedWrapper: true,
          zIndex: '90',
          rect: { top: 96, left: 500, width: 600, height: 380 },
        });
        portal.appendChild(fp.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        fp.root.remove();
        await flushMicrotasks();
        const layer = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layer).not.toBeNull();
        expect(layer!.style.zIndex).toBe('90');
        expect(layer!.querySelector('[data-apogee-dialog-exit-backdrop="1"]')).not.toBeNull();
        const ghost = layer!.querySelector<HTMLElement>('[data-apogee-dialog-exit-ghost="1"]');
        expect(ghost).not.toBeNull();

        raf!.flushAll();
        expect(ghost!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        // Reduced mode transitions `visibility` on the ghost host (transform is `none`),
        // so `transitionend` for `visibility` on the ghost MUST clean it up without waiting for the safety timer!
        ghost!.dispatchEvent(makeTransitionEvent('transitionend', 'visibility'));
        await flushMicrotasks();
        expect(
          document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]'),
          'reduced-motion exit ghost must clean up on visibility transitionend'
        ).toHaveLength(0);
      } finally {
        restoreCanvas();
      }
    });

    it('preserves scrolled descendant scrollTop/scrollLeft (captured via non-bubbling scroll event) and live input/textarea/select/checkbox/radio values while stripping non-SVG ids, radio names, role/aria-modal/tabindex, local point-light canvas, and host portal attrs', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();
        const portal = el('div', { 'data-base-ui-portal': '' });
        document.body.appendChild(portal);

        // Real host radio outside the dialog sharing the same group name — cloning ghost MUST NOT steal its checked state!
        const hostRadio = el('input', { type: 'radio', name: 'shared-theme-radio', value: 'host' }) as HTMLInputElement;
        hostRadio.checked = true;
        document.body.appendChild(hostRadio);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        const settings = buildSettingsFixture({
          withCenterWrapper: true,
          dimmedWrapper: true,
          rect: { top: 80, left: 260, width: 1024, height: 740 },
        });

        // Build rich stateful controls + SVG with <defs id="..."> + nested portal/a11y attrs inside Settings
        const checkbox = el('input', {
          id: 'live-checkbox',
          type: 'checkbox',
          tabindex: '0',
        }) as HTMLInputElement;
        const radioA = el('input', {
          id: 'radio-a',
          type: 'radio',
          name: 'shared-theme-radio',
          value: 'a',
        }) as HTMLInputElement;
        const radioB = el('input', {
          id: 'radio-b',
          type: 'radio',
          name: 'shared-theme-radio',
          value: 'b',
        }) as HTMLInputElement;
        const textarea = el('textarea', { id: 'live-textarea', tabindex: '0' }, 'initial text') as HTMLTextAreaElement;
        const select = el('select', { id: 'live-select', tabindex: '0' }) as HTMLSelectElement;
        const opt1 = el('option', { value: 'alpha' }, 'Alpha') as HTMLOptionElement;
        const opt2 = el('option', { value: 'beta' }, 'Beta') as HTMLOptionElement;
        const opt3 = el('option', { value: 'gamma' }, 'Gamma') as HTMLOptionElement;
        select.append(opt1, opt2, opt3);

        // SVG with gradient id that MUST survive sanitization
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        const defs = document.createElementNS(svgNS, 'defs');
        const grad = document.createElementNS(svgNS, 'linearGradient');
        grad.setAttribute('id', 'preserve-svg-grad');
        defs.appendChild(grad);
        const pathEl = document.createElementNS(svgNS, 'path');
        pathEl.setAttribute('fill', 'url(#preserve-svg-grad)');
        svg.append(defs, pathEl);

        // Host portal/shell decoy attrs on an inner node
        const innerMeta = el('div', {
          id: 'inner-portal-node',
          role: 'region',
          'aria-modal': 'true',
          tabindex: '0',
          'data-base-ui-portal': '',
          'data-modal-shell': '',
          'data-open': '',
        });

        settings.contentPane.append(checkbox, radioA, radioB, textarea, select, svg, innerMeta);
        portal.appendChild(settings.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Sweep pointer over Settings dialog so a real local point-light <canvas class="sg-point-light-local"> mounts!
        const engine = getSharedSoftGlassEngine(document);
        try {
          engine.setPointLightCursor(500, 300, true, true);
        } finally {
          releaseSharedSoftGlassEngine(document);
        }
        raf!.flushAll();
        expect(settings.dialog.querySelector('canvas.sg-point-light-local')).not.toBeNull();

        // Mutate live JS form state (diverging from HTML attributes) and scroll descendants via real non-bubbling scroll events!
        settings.searchInput.value = 'live search query';
        checkbox.checked = true;
        radioB.checked = true;
        // Re-check hostRadio? Wait: radioB sharing name='shared-theme-radio' unchecked hostRadio in live DOM,
        // so test a separate live host radio that checks right after or check radioB's name stripping!
        textarea.value = 'unsaved\nmulti-line draft';
        select.value = 'gamma';

        settings.sidebar.scrollTop = 148;
        settings.sidebar.dispatchEvent(new Event('scroll', { bubbles: false }));

        settings.contentPane.scrollTop = 312;
        settings.contentPane.scrollLeft = 24;
        settings.contentPane.dispatchEvent(new Event('scroll', { bubbles: false }));

        // Now remove Settings synchronously (Path 2) and restore hostRadio checked state to verify ghost doesn't steal it!
        settings.root.remove();
        hostRadio.checked = true;
        await flushMicrotasks();

        const ghost = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-ghost="1"]');
        expect(ghost).not.toBeNull();

        // 1. Live scroll offsets preserved on cloned descendants
        const ghostSidebar = ghost!.querySelector<HTMLElement>('[data-apogee-settings-sidebar="1"]');
        expect(ghostSidebar).not.toBeNull();
        expect(ghostSidebar!.scrollTop).toBe(148);

        const ghostContent = ghostSidebar!.nextElementSibling as HTMLElement | null;
        expect(ghostContent).not.toBeNull();
        expect(ghostContent!.scrollTop).toBe(312);
        expect(ghostContent!.scrollLeft).toBe(24);

        // 2. Live form control values preserved
        const ghostSearch = ghost!.querySelector<HTMLInputElement>('input[type="text"]');
        const ghostCheckbox = ghost!.querySelector<HTMLInputElement>('input[type="checkbox"]');
        const ghostRadios = Array.from(ghost!.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
        const ghostTextarea = ghost!.querySelector<HTMLTextAreaElement>('textarea');
        const ghostSelect = ghost!.querySelector<HTMLSelectElement>('select');

        expect(ghostSearch?.value).toBe('live search query');
        expect(ghostCheckbox?.checked).toBe(true);
        expect(ghostRadios).toHaveLength(2);
        expect(ghostRadios.find((r) => r.value === 'b')?.checked).toBe(true);
        expect(ghostTextarea?.value).toBe('unsaved\nmulti-line draft');
        expect(ghostSelect?.value).toBe('gamma');

        // 3. Radio names stripped AND live hostRadio unaffected!
        for (const r of ghostRadios) {
          expect(r.hasAttribute('name'), 'ghost radio name must be stripped').toBe(false);
        }
        expect(hostRadio.checked).toBe(true);

        // 4. Non-SVG ids stripped, SVG <defs> id PRESERVED!
        const nonSvgIds = Array.from(ghost!.querySelectorAll('[id]')).filter(
          (node) => node.namespaceURI !== svgNS
        );
        expect(nonSvgIds, 'zero non-SVG ids in ghost').toEqual([]);
        expect(ghost!.hasAttribute('id')).toBe(false);
        expect(ghost!.querySelector('linearGradient#preserve-svg-grad')).not.toBeNull();

        // 5. Local point-light <canvas> stripped & only 1 fresh hot Soft Glass plate exists
        expect(ghost!.querySelector('canvas.sg-point-light-local')).toBeNull();
        expect(ghost!.querySelectorAll('[data-apogee-glass-plate="1"]')).toHaveLength(1);

        // 6 & 7. Host portal attrs and role/aria-modal/tabindex stripped on BOTH ghost root AND descendants
        const leakedAttrs: string[] = [];
        for (const attr of [
          'role',
          'aria-modal',
          'tabindex',
          'data-base-ui-portal',
          'data-modal-shell',
          'data-open',
          'data-closed',
          'data-starting-style',
          'data-ending-style',
        ]) {
          if (ghost!.hasAttribute(attr)) {
            leakedAttrs.push(`root:${attr}`);
          }
          const badDesc = ghost!.querySelector(`[${attr}]`);
          if (badDesc) {
            leakedAttrs.push(`descendant:${badDesc.tagName.toLowerCase()}[${attr}]`);
          }
        }
        expect(
          leakedAttrs,
          'ghost root and descendants must strip role/aria-modal/tabindex and host portal attrs'
        ).toEqual([]);
      } finally {
        restoreCanvas();
      }
    });

    it('immediately cancels active exit ghost with 0 residue & 0 refCount on rapid reopen, Stage=none, motion="off", and ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const spawnMidExitGhost = async () => {
        const dlg = buildStandardDialogFixture({ dimmedWrapper: true });
        portal.appendChild(dlg.root);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        dlg.root.remove();
        await flushMicrotasks();
        raf!.flushNext();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(1);
      };

      // 1. Rapid reopen: new dialog mounts mid-exit -> active ghost immediately cancelled!
      await spawnMidExitGhost();
      const reopened = buildStandardDialogFixture({ dimmedWrapper: true });
      portal.appendChild(reopened.root);
      await flushMicrotasks();
      expect(
        document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]'),
        'rapid reopen must immediately cancel active exit ghost'
      ).toHaveLength(0);
      expect(reopened.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      reopened.dialog.setAttribute('data-closed', '');
      await flushMicrotasks();
      reopened.root.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 2. motion='off' mid-exit -> active ghost immediately cancelled!
      await spawnMidExitGhost();
      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Restore precision
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      // 3. Stage = none mid-exit -> active ghost immediately cancelled & 0 refCount!
      await spawnMidExitGhost();
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]:not(style)')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Restore active stage
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      // 4. ac.abort() mid-exit -> SYNCHRONOUS immediate cancel, 0 residue, 0 refCount, zero post-abort resurrection!
      await spawnMidExitGhost();
      ac.abort();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-owned="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
    });

    it('NEVER spawns an exit ghost on connected rounded-none switch, bare [data-closed], motion="off", unpainted starting removal, or after Path 1 [data-ending-style] exit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // 1. Connected rounded-none switch on floating Settings modal -> zero ghost
      const settings = buildSettingsFixture({ withCenterWrapper: true, dimmedWrapper: true });
      portal.appendChild(settings.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      settings.dialog.classList.add('rounded-none');
      window.dispatchEvent(new Event('resize'));
      await flushMicrotasks();
      raf!.flushAll();
      expect(settings.dialog.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      settings.root.remove();
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 2. Connected bare [data-closed] (followed by removal) -> zero ghost
      const bare = buildStandardDialogFixture({ dimmedWrapper: true });
      portal.appendChild(bare.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      bare.dialog.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      bare.root.remove();
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 3. Unpainted 'starting' removal (0 rAFs after mount!) -> zero ghost
      const unpainted = buildFastPickFixture({ dimmedWrapper: true });
      portal.appendChild(unpainted.root);
      await flushMicrotasks(); // 0 rAFs!
      expect(unpainted.panel.getAttribute('data-apogee-dialog-phase')).toBe('starting');

      unpainted.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 4. After Path 1 [data-ending-style] exit (both self removal and post-ending bare closed removal) -> zero ghost
      const path1Self = buildStandardDialogFixture({ dimmedWrapper: true });
      portal.appendChild(path1Self.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      path1Self.dialog.removeAttribute('data-open');
      path1Self.dialog.setAttribute('data-closed', '');
      path1Self.dialog.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(path1Self.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      path1Self.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 5. motion='off' synchronous removal -> zero ghost
      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();

      const offDlg = buildSettingsFixture({ withCenterWrapper: true, dimmedWrapper: true });
      portal.appendChild(offDlg.root);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      offDlg.root.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
    });
  });

  // ==========================================================================
  // 3. Static CSS invariants (raw & LightningCSS-minified) + exact W3C cascade
  // ==========================================================================

  describe('3. Static CSS invariants & W3C cascade precedence on theme.css (raw & LightningCSS-minified)', () => {
    it('enforces clean-room static boundaries (zero raw host selectors, zero @keyframes, zero border-radius:) and active-stage scoping across raw & minified theme.css', () => {
      const rawNoComments = stripCssComments(REAL_THEME_CSS);
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minified],
      ] as const) {
        expect(css.length, label).toBeGreaterThan(500);
        expect(css, `${label}: zero .agy-`).not.toMatch(/(?:^|[^\w-])\.agy-/);
        expect(css, `${label}: zero data-testid=`).not.toMatch(/data-testid\s*=/i);
        expect(css, `${label}: zero .settings-modal-container`).not.toMatch(
          /\.settings-modal-container\b/
        );
        expect(css, `${label}: zero @keyframes`).not.toMatch(/@keyframes\b/i);
        expect(css, `${label}: zero @property`).not.toMatch(/@property\b/i);
        expect(css, `${label}: zero border-radius:`).not.toMatch(/border-radius\s*:/i);
        expect(css, `${label}: zero backdrop-filter: blur(`).not.toMatch(
          /backdrop-filter\s*:\s*blur\(/i
        );

        const rules = parseTopLevelCssRules(css);
        const dialogExitRules = rules.filter(
          (r) =>
            r.selector.includes('data-apogee-dialog-phase') ||
            r.selector.includes('data-apogee-dialog-shell') ||
            r.selector.includes('data-apogee-dialog-exit-') ||
            r.selector.includes('data-apogee-modal-wrapper')
        );
        expect(dialogExitRules.length, `${label}: dialog exit rules present`).toBeGreaterThan(10);
        for (const r of dialogExitRules) {
          expect(r.selector, `${label}: active-scoped (${r.selector})`).toMatch(
            /data-apogee-active=['"]?1['"]?/
          );
          expect(r.selector, `${label}: stage-active-scoped (${r.selector})`).toMatch(
            /data-apogee-stage-active=['"]?1['"]?/
          );
        }
      }
    });

    it('enforces exact W3C cascade invariants for Backdrop-Root-free opacity:1, precision 165ms exit, reduced 120ms zero-scale exit, [data-instant] precedence, motion="off", and bare [data-closed] across raw & minified theme.css', () => {
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      const ruleSets = [
        ['raw', parseTopLevelCssRules(REAL_THEME_CSS)],
        ['minified', parseTopLevelCssRules(minified)],
      ] as const;

      for (const [label, rules] of ruleSets) {
        const html = document.documentElement;
        html.setAttribute('data-apogee-active', '1');
        html.setAttribute('data-apogee-stage-active', '1');

        const fmt = (
          map: Map<string, { value: string; selector: string; specificity: Specificity }>,
          prop: string
        ) => {
          const hit = map.get(prop);
          return hit ? `${hit.value} (via ${hit.selector} [${hit.specificity.join(',')}])` : '<unset>';
        };

        // Helper builds fresh DOM nodes per state so happy-dom never serves a stale selector-match cache
        // after `html` attributes mutate.
        const buildExitingTree = (opts: {
          motion: 'precision' | 'reduced' | 'off';
          instantOnShell?: boolean;
          instantOnSelf?: boolean;
          withShell?: boolean;
        }) => {
          html.setAttribute('data-apogee-motion', opts.motion);
          const wrapper = el('div', { 'data-apogee-modal-wrapper': '1', 'data-apogee-dialog-phase': 'exiting' });
          const shell =
            opts.withShell !== false
              ? el('div', {
                  role: 'dialog',
                  'data-apogee-dialog-shell': '1',
                  'data-ending-style': '',
                  'data-open': 'false',
                  ...(opts.instantOnShell ? { 'data-instant': '' } : {}),
                })
              : null;
          const dialog = el('div', {
            'data-apogee-glass-role': 'dialog',
            'data-apogee-glass-host': 'leaf-plate',
            ...(opts.withShell === false
              ? {
                  'data-ending-style': '',
                  'data-open': 'false',
                  ...(opts.instantOnSelf ? { 'data-instant': '' } : {}),
                }
              : { 'data-apogee-dialog-phase': 'exiting' }),
          });
          const child = el('div', { class: 'content' });
          dialog.appendChild(child);
          if (shell) {
            shell.appendChild(dialog);
            wrapper.appendChild(shell);
          } else {
            wrapper.appendChild(dialog);
          }
          const exitLayer = el('div', {
            'data-apogee-dialog-exit-layer': '1',
            'data-apogee-dialog-phase': 'exiting',
          });
          const exitBackdrop = el('div', { 'data-apogee-dialog-exit-backdrop': '1' });
          exitLayer.appendChild(exitBackdrop);
          document.body.append(wrapper, exitLayer);
          const cleanup = () => {
            wrapper.remove();
            exitLayer.remove();
          };
          return { wrapper, shell, dialog, child, exitLayer, exitBackdrop, cleanup };
        };

        // 1 & 2. Precision exit: Backdrop-Root-free opacity:1, 165ms --ap-dur-exit-panel + --ap-ease-exit, scale(0.975)
        const prec = buildExitingTree({ motion: 'precision', withShell: true });
        try {
          const pWrapper = resolveCascadedProps(rules, prec.wrapper);
          const pShell = resolveCascadedProps(rules, prec.shell!);
          const pDialog = resolveCascadedProps(rules, prec.dialog);
          const pChild = resolveCascadedProps(rules, prec.child);
          const pExitBackdrop = resolveCascadedProps(rules, prec.exitBackdrop);

          expect(pWrapper.get('opacity')?.value, `${label}: modalWrapper opacity: 1`).toBe('1');
          expect(pShell.get('opacity')?.value, `${label}: dialogShell opacity: 1`).toBe('1');
          expect(pDialog.get('opacity')?.value, `${label}: dialog host opacity: 1`).toBe('1');

          expect(pDialog.get('transform')?.value, `${label}: precision exit 0.975`).toMatch(/scale\(0?\.975\)/);
          expect(pDialog.get('transition-duration')?.value, `${label}: precision dialog dur`).toMatch(
            /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
          );
          expect(pDialog.get('transition-timing-function')?.value, `${label}: precision dialog ease`).toContain(
            '--ap-ease-exit'
          );
          expect(pDialog.get('pointer-events')?.value, `${label}: precision dialog pointer-events`).toBe('none');

          expect(pChild.get('opacity')?.value, `${label}: precision child opacity: 0`).toBe('0');
          expect(pChild.get('transition-duration')?.value, `${label}: precision child dur`).toMatch(
            /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
          );
          expect(pChild.get('transition-timing-function')?.value, `${label}: precision child ease`).toContain(
            '--ap-ease-exit'
          );

          expect(pWrapper.get('background-color')?.value, `${label}: precision wrapper transparent`).toMatch(
            /^(?:transparent|#0000|rgba\(0,\s*0,\s*0,\s*0\))$/i
          );
          expect(pWrapper.get('transition-duration')?.value, `${label}: precision wrapper dur`).toMatch(
            /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
          );
          expect(pShell.get('visibility')?.value, `${label}: precision shell visibility`).toBe('hidden');
          expect(pShell.get('transition-duration')?.value, `${label}: precision shell dur`).toMatch(
            /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
          );
          expect(pExitBackdrop.get('opacity')?.value, `${label}: precision exit-backdrop opacity: 0`).toBe('0');
          expect(pExitBackdrop.get('transition-duration')?.value, `${label}: precision exit-backdrop dur`).toMatch(
            /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
          );
        } finally {
          prec.cleanup();
        }

        // 3. Reduced motion exit: transform: none, visibility: hidden, --ap-dur-reduced-fade (120ms)
        const red = buildExitingTree({ motion: 'reduced', withShell: true });
        try {
          const rShell = resolveCascadedProps(rules, red.shell!);
          const rDialog = resolveCascadedProps(rules, red.dialog);
          const rChild = resolveCascadedProps(rules, red.child);
          const rWrapper = resolveCascadedProps(rules, red.wrapper);
          const rBackdrop = resolveCascadedProps(rules, red.exitBackdrop);

          expect(rDialog.get('opacity')?.value, `${label}: reduced dialog opacity: 1`).toBe('1');
          expect(
            rDialog.get('transform')?.value,
            `${label}: reduced dialog transform: none (got ${fmt(rDialog, 'transform')})`
          ).toBe('none');
          expect(rDialog.get('visibility')?.value, `${label}: reduced dialog visibility: hidden`).toBe('hidden');
          expect(rDialog.get('transition-property')?.value, `${label}: reduced dialog transition visibility`).toBe(
            'visibility'
          );
          expect(rDialog.get('transition-duration')?.value, `${label}: reduced dialog 120ms`).toMatch(
            /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
          );
          expect(rChild.get('opacity')?.value, `${label}: reduced child opacity: 0`).toBe('0');
          expect(rChild.get('transition-duration')?.value, `${label}: reduced child 120ms`).toMatch(
            /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
          );
          expect(rShell.get('transition-duration')?.value, `${label}: reduced shell 120ms`).toMatch(
            /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
          );
          expect(rWrapper.get('transition-duration')?.value, `${label}: reduced wrapper 120ms`).toMatch(
            /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
          );
          expect(rBackdrop.get('transition-duration')?.value, `${label}: reduced exit-backdrop 120ms`).toMatch(
            /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
          );
        } finally {
          red.cleanup();
        }

        // 4a. [data-instant] MUST outrank reduced exit rules (transition: none)!
        const redInstShell = buildExitingTree({ motion: 'reduced', withShell: true, instantOnShell: true });
        try {
          const riShell = resolveCascadedProps(rules, redInstShell.shell!);
          const riDialog = resolveCascadedProps(rules, redInstShell.dialog);
          const riChild = resolveCascadedProps(rules, redInstShell.child);
          expect(
            riShell.get('transition-property')?.value,
            `${label}: reduced + shell[data-instant] (${fmt(riShell, 'transition-property')})`
          ).toBe('none');
          expect(
            riDialog.get('transition-property')?.value,
            `${label}: reduced + shell[data-instant] dialog (${fmt(riDialog, 'transition-property')})`
          ).toBe('none');
          expect(
            riChild.get('transition-property')?.value,
            `${label}: reduced + shell[data-instant] child (${fmt(riChild, 'transition-property')})`
          ).toBe('none');
        } finally {
          redInstShell.cleanup();
        }

        const redInstSelf = buildExitingTree({ motion: 'reduced', withShell: false, instantOnSelf: true });
        try {
          const riSelfDialog = resolveCascadedProps(rules, redInstSelf.dialog);
          const riSelfChild = resolveCascadedProps(rules, redInstSelf.child);
          expect(
            riSelfDialog.get('transition-property')?.value,
            `${label}: reduced + self[data-instant] (${fmt(riSelfDialog, 'transition-property')})`
          ).toBe('none');
          expect(
            riSelfChild.get('transition-property')?.value,
            `${label}: reduced + self[data-instant] child (${fmt(riSelfChild, 'transition-property')})`
          ).toBe('none');
        } finally {
          redInstSelf.cleanup();
        }

        // 6. Bare [data-closed] (without [data-ending-style]) MUST yield transition: none!
        html.setAttribute('data-apogee-motion', 'precision');
        const bareClosedSelf = el('div', {
          'data-apogee-glass-role': 'dialog',
          'data-apogee-glass-host': 'leaf-plate',
          'data-apogee-dialog-phase': 'entering',
          'data-closed': '',
        });
        const bareClosedSelfChild = el('div');
        bareClosedSelf.appendChild(bareClosedSelfChild);

        const bareClosedOuter = el('div', { role: 'dialog', 'data-closed': '' });
        const bareClosedInner = el('div', {
          'data-apogee-glass-role': 'dialog',
          'data-apogee-glass-host': 'leaf-plate',
          'data-apogee-dialog-phase': 'entering',
        });
        const bareClosedInnerChild = el('div');
        bareClosedInner.appendChild(bareClosedInnerChild);
        bareClosedOuter.appendChild(bareClosedInner);
        document.body.append(bareClosedSelf, bareClosedOuter);

        try {
          expect(
            resolveCascadedProps(rules, bareClosedSelf).get('transition-property')?.value,
            `${label}: bare [data-closed] self`
          ).toBe('none');
          expect(
            resolveCascadedProps(rules, bareClosedSelfChild).get('transition-property')?.value,
            `${label}: bare [data-closed] self child`
          ).toBe('none');
          expect(
            resolveCascadedProps(rules, bareClosedInner).get('transition-property')?.value,
            `${label}: bare [data-closed] enclosing shell -> inner dialog`
          ).toBe('none');
          expect(
            resolveCascadedProps(rules, bareClosedInnerChild).get('transition-property')?.value,
            `${label}: bare [data-closed] enclosing shell -> inner child`
          ).toBe('none');
        } finally {
          bareClosedSelf.remove();
          bareClosedOuter.remove();
        }
      }
    });

    it('enforces W3C cascade precedence of [data-instant] over precision [data-ending-style] AND motion="off" over [data-ending-style] across raw & minified theme.css', () => {
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      const ruleSets = [
        ['raw', parseTopLevelCssRules(REAL_THEME_CSS)],
        ['minified', parseTopLevelCssRules(minified)],
      ] as const;

      const fmt = (
        map: Map<string, { value: string; selector: string; specificity: Specificity }>,
        prop: string
      ) => {
        const hit = map.get(prop);
        return hit ? `${hit.value} (via ${hit.selector} [${hit.specificity.join(',')}])` : '<unset>';
      };

      const failures: string[] = [];

      for (const [label, rules] of ruleSets) {
        const html = document.documentElement;
        html.setAttribute('data-apogee-active', '1');
        html.setAttribute('data-apogee-stage-active', '1');

        const checkNone = (desc: string, map: Map<string, { value: string; selector: string; specificity: Specificity }>) => {
          const val = map.get('transition-property')?.value;
          if (val !== 'none') {
            failures.push(`${label} ${desc}: expected transition-property=none, got ${fmt(map, 'transition-property')}`);
          }
        };

        // 1. precision + shell[data-ending-style][data-open="false"][data-instant]
        html.setAttribute('data-apogee-motion', 'precision');
        const shell1 = el('div', {
          role: 'dialog',
          'data-apogee-dialog-shell': '1',
          'data-ending-style': '',
          'data-open': 'false',
          'data-instant': '',
        });
        const dlg1 = el('div', {
          'data-apogee-glass-role': 'dialog',
          'data-apogee-glass-host': 'leaf-plate',
        });
        const child1 = el('div');
        dlg1.appendChild(child1);
        shell1.appendChild(dlg1);
        document.body.appendChild(shell1);
        checkNone('precision + shell[data-instant] shell', resolveCascadedProps(rules, shell1));
        checkNone('precision + shell[data-instant] dialog', resolveCascadedProps(rules, dlg1));
        checkNone('precision + shell[data-instant] child', resolveCascadedProps(rules, child1));
        shell1.remove();

        // 2. precision + self[data-ending-style][data-open="false"][data-instant]
        const dlg2 = el('div', {
          'data-apogee-glass-role': 'dialog',
          'data-apogee-glass-host': 'leaf-plate',
          'data-ending-style': '',
          'data-open': 'false',
          'data-instant': '',
        });
        const child2 = el('div');
        dlg2.appendChild(child2);
        document.body.appendChild(dlg2);
        checkNone('precision + self[data-instant] dialog', resolveCascadedProps(rules, dlg2));
        checkNone('precision + self[data-instant] child', resolveCascadedProps(rules, child2));
        dlg2.remove();

        // 3. motion='off' + shell[data-ending-style][data-open="false"]
        html.setAttribute('data-apogee-motion', 'off');
        const wrap3 = el('div', { 'data-apogee-modal-wrapper': '1', 'data-apogee-dialog-phase': 'exiting' });
        const shell3 = el('div', {
          role: 'dialog',
          'data-apogee-dialog-shell': '1',
          'data-ending-style': '',
          'data-open': 'false',
        });
        const dlg3 = el('div', {
          'data-apogee-glass-role': 'dialog',
          'data-apogee-glass-host': 'leaf-plate',
          'data-apogee-dialog-phase': 'exiting',
        });
        const child3 = el('div');
        dlg3.appendChild(child3);
        shell3.appendChild(dlg3);
        wrap3.appendChild(shell3);
        document.body.appendChild(wrap3);
        checkNone('motion=off wrapper', resolveCascadedProps(rules, wrap3));
        checkNone('motion=off shell[data-ending-style]', resolveCascadedProps(rules, shell3));
        checkNone('motion=off dialog inside shell[data-ending-style]', resolveCascadedProps(rules, dlg3));
        checkNone('motion=off child inside shell[data-ending-style]', resolveCascadedProps(rules, child3));
        wrap3.remove();
      }

      expect(failures).toEqual([]);
    });
  });

  // ==========================================================================
  // 4. Unified Modal Dimming-Backdrop Lifecycle, Hybrid Backdrop-Only Ghost,
  //    Path 2 Appearance Fidelity, Double-Darkening Guard & Backdrop W3C Cascade
  // ==========================================================================

  describe('4. Unified Modal Dimming-Backdrop Lifecycle & Exit-Fade Contract', () => {
    function stubComputedStyles(
      resolver: (el: Element) => Partial<Record<keyof CSSStyleDeclaration, string>> | null
    ): () => void {
      const orig = window.getComputedStyle.bind(window);
      const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) => {
        const base = orig(target, pseudo);
        const patch = resolver(target);
        if (!patch) return base;
        return new Proxy(base, {
          get(obj, prop, receiver) {
            if (typeof prop === 'string' && prop in patch) {
              return patch[prop as keyof CSSStyleDeclaration];
            }
            if (prop === 'getPropertyValue') {
              return (name: string) => {
                const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
                if (camel in patch) return patch[camel as keyof CSSStyleDeclaration] ?? '';
                return obj.getPropertyValue(name);
              };
            }
            const val = Reflect.get(obj, prop, receiver);
            return typeof val === 'function' ? val.bind(obj) : val;
          },
        });
      });
      return () => spy.mockRestore();
    }

    it('stamps data-apogee-dialog-backdrop="ancestor" from mount on BOTH dimmed modalWrapper and non-animate-modalFadeIn full-viewport dimming ancestor, keeps opacity:1, cycles starting -> cleared on rAF -> exiting on Path 1 -> cleared on reopen, and leaves zero residue on detach, Stage=none, and ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();
      const portal = el('div', { 'data-base-ui-portal': '' });
      document.body.appendChild(portal);

      const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Fixture A: dimmed .animate-modalFadeIn modalWrapper
      const dimmedModal = buildStandardDialogFixture({ dimmedWrapper: true });

      // Fixture B: non-.animate-modalFadeIn full-viewport dimming ancestor
      const plainAncestor = el('div', { class: 'fixed inset-0 flex items-center justify-center bg-black/50' });
      plainAncestor.style.position = 'fixed';
      plainAncestor.style.inset = '0px';
      plainAncestor.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      mockRect(plainAncestor, { top: 0, left: 0, width: 1600, height: 960 });
      const plainDlg = el('div', {
        role: 'dialog',
        'data-open': '',
        class: 'agy-dialog rounded-2xl',
      }, 'Plain ancestor dialog');
      plainDlg.style.borderRadius = '16px';
      mockRect(plainDlg, { top: 200, left: 500, width: 500, height: 240 });
      plainAncestor.appendChild(plainDlg);

      const portalB = el('div', { 'data-base-ui-portal': '' });
      portalB.appendChild(plainAncestor);

      portal.appendChild(dimmedModal.root);
      document.body.appendChild(portalB);

      // Frame 0 (0 rAFs): BOTH ancestors stamped with "ancestor" & "starting", zero inline opacity < 1!
      await flushMicrotasks();
      for (const [label, anc] of [
        ['dimmed modalWrapper', dimmedModal.modalWrapper!],
        ['non-animate-modalFadeIn full-viewport ancestor', plainAncestor],
      ] as const) {
        expect(anc.getAttribute('data-apogee-dialog-backdrop'), `${label}: backdrop=ancestor on mount`).toBe('ancestor');
        expect(anc.getAttribute('data-apogee-dialog-phase'), `${label}: phase=starting on Frame 0`).toBe('starting');
        expect(anc.style.opacity, `${label}: never sets inline opacity < 1`).toBe('');
      }
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(plainAncestor.getAttribute('data-apogee-modal-wrapper')).toBeNull();

      // After rAF flush: phase clears while data-apogee-dialog-backdrop="ancestor" persists
      raf!.flushAll();
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');
      expect(plainAncestor.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');

      vi.advanceTimersByTime(600);
      raf!.flushAll();

      // Path 1 [data-ending-style] -> BOTH ancestors transition to phase="exiting"
      dimmedModal.dialog.removeAttribute('data-open');
      dimmedModal.dialog.setAttribute('data-closed', '');
      dimmedModal.dialog.setAttribute('data-ending-style', '');

      plainDlg.removeAttribute('data-open');
      plainDlg.setAttribute('data-closed', '');
      plainDlg.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');
      expect(plainAncestor.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Mid-flight reopen -> clears phase cleanly while retaining backdrop="ancestor"
      dimmedModal.dialog.removeAttribute('data-ending-style');
      dimmedModal.dialog.removeAttribute('data-closed');
      dimmedModal.dialog.setAttribute('data-open', '');

      plainDlg.removeAttribute('data-ending-style');
      plainDlg.removeAttribute('data-closed');
      plainDlg.setAttribute('data-open', '');
      await flushMicrotasks();

      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');
      expect(plainAncestor.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');

      // Bare [data-closed] detach on Fixture A -> zero backdrop/phase residue
      dimmedModal.dialog.removeAttribute('data-open');
      dimmedModal.dialog.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(dimmedModal.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBeNull();
      dimmedModal.root.remove();

      // Stage = none while Fixture B is mounted -> zero residue on plainAncestor
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(plainAncestor.getAttribute('data-apogee-dialog-phase')).toBeNull();

      // Restore stage -> re-stamps ancestor backdrop, then remove ONLY child dialog while plainAncestor stays connected -> zero stale attributes on plainAncestor!
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');

      const childRemovedAncestor = el('div', { class: 'fixed inset-0 flex items-center justify-center bg-black/50' });
      childRemovedAncestor.style.position = 'fixed';
      childRemovedAncestor.style.inset = '0px';
      childRemovedAncestor.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      mockRect(childRemovedAncestor, { top: 0, left: 0, width: 1600, height: 960 });
      const childOnlyDlg = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Child removed');
      childOnlyDlg.style.borderRadius = '16px';
      mockRect(childOnlyDlg, { top: 200, left: 500, width: 480, height: 220 });
      childRemovedAncestor.appendChild(childOnlyDlg);
      document.body.appendChild(childRemovedAncestor);
      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(childRemovedAncestor.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');

      childOnlyDlg.setAttribute('data-closed', '');
      childOnlyDlg.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(
        childRemovedAncestor.getAttribute('data-apogee-dialog-backdrop'),
        'connected ancestor must clear data-apogee-dialog-backdrop when inner dialog detaches'
      ).toBeNull();
      expect(
        childRemovedAncestor.getAttribute('data-apogee-dialog-phase'),
        'connected ancestor must clear data-apogee-dialog-phase when inner dialog detaches'
      ).toBeNull();
      childRemovedAncestor.remove();

      ac.abort();
      expect(plainAncestor.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(plainAncestor.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(collectAllApogeeAttributes()).toEqual([]);
    });

    it('stamps data-apogee-dialog-backdrop="sibling" across Base UI focus-guard + viewport wrapper and transparent modalWrapper, drives phase="exiting" when [data-ending-style] is ONLY on the dialog, clears on reopen, and leaves zero residue on teardown', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      // Fixture A: [data-base-ui-portal] > [data-base-ui-backdrop] + focus-guard + intermediate viewport wrapper > .agy-dialog
      const portalA = el('div', { 'data-base-ui-portal': '' });
      const sibBackdropA = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/50' });
      sibBackdropA.style.position = 'fixed';
      sibBackdropA.style.inset = '0px';
      sibBackdropA.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
      mockRect(sibBackdropA, { top: 0, left: 0, width: 1600, height: 960 });

      const guardA = el('span', { 'data-base-ui-focus-guard': '', tabindex: '0', 'aria-hidden': 'true' });
      const viewportA = el('div', { class: 'fixed inset-0 flex items-center justify-center' });
      viewportA.style.position = 'fixed';
      viewportA.style.inset = '0px';
      viewportA.style.backgroundColor = 'transparent';
      mockRect(viewportA, { top: 0, left: 0, width: 1600, height: 960 });

      const dlgA = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Base UI dialog');
      dlgA.style.borderRadius = '16px';
      mockRect(dlgA, { top: 160, left: 480, width: 520, height: 260 });
      viewportA.appendChild(dlgA);
      portalA.append(sibBackdropA, guardA, viewportA);

      // Fixture B: transparent .animate-modalFadeIn wrapping child absolute inset-0 scrim + .agy-dialog
      const portalB = el('div', { 'data-base-ui-portal': '' });
      const transWrapB = el('div', { class: 'fixed inset-0 flex items-center justify-center animate-modalFadeIn' });
      transWrapB.style.position = 'fixed';
      transWrapB.style.inset = '0px';
      transWrapB.style.backgroundColor = 'transparent';
      mockRect(transWrapB, { top: 0, left: 0, width: 1600, height: 960 });

      const sibBackdropB = el('div', { class: 'absolute inset-0 bg-black/45' });
      sibBackdropB.style.position = 'absolute';
      sibBackdropB.style.inset = '0px';
      sibBackdropB.style.backgroundColor = 'rgba(0, 0, 0, 0.45)';
      mockRect(sibBackdropB, { top: 0, left: 0, width: 1600, height: 960 });

      const dlgB = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Inner scrim dialog');
      dlgB.style.borderRadius = '16px';
      mockRect(dlgB, { top: 460, left: 480, width: 520, height: 220 });
      transWrapB.append(sibBackdropB, dlgB);
      portalB.appendChild(transWrapB);

      document.body.append(portalA, portalB);

      // Frame-0 mount: sibling backdrops stamped from mount
      await flushMicrotasks();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(transWrapB.getAttribute('data-apogee-modal-wrapper')).toBe('1');
      expect(transWrapB.getAttribute('data-apogee-dialog-backdrop')).toBeNull();

      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      // Path 1: set [data-ending-style] ONLY on the dialogs (NOT on sibBackdropA or sibBackdropB!)
      dlgA.removeAttribute('data-open');
      dlgA.setAttribute('data-closed', '');
      dlgA.setAttribute('data-ending-style', '');

      dlgB.removeAttribute('data-open');
      dlgB.setAttribute('data-closed', '');
      dlgB.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();

      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(sibBackdropA.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(sibBackdropB.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      // Zero double-darkening ghost since both sibling backdrops remain connected!
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Mid-flight reopen -> clears phase on both sibling backdrops while preserving backdrop="sibling"
      dlgA.removeAttribute('data-ending-style');
      dlgA.removeAttribute('data-closed');
      dlgA.setAttribute('data-open', '');

      dlgB.removeAttribute('data-ending-style');
      dlgB.removeAttribute('data-closed');
      dlgB.setAttribute('data-open', '');
      await flushMicrotasks();

      expect(sibBackdropA.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(sibBackdropB.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

      // Bare [data-closed] on dlgA -> immediately detaches dlgA AND clears sibBackdropA with 0 residue & 0 ghosts
      dlgA.removeAttribute('data-open');
      dlgA.setAttribute('data-closed', '');
      await flushMicrotasks();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Reopen dlgA so both fixtures are active for Stage = none & ac.abort() checks
      dlgA.removeAttribute('data-closed');
      dlgA.setAttribute('data-open', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

      // Stage = none clears both; restoring stage re-stamps; ac.abort() leaves 0 residue
      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBeNull();

      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

      ac.abort();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(sibBackdropA.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(sibBackdropB.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
      expect(sibBackdropB.getAttribute('data-apogee-dialog-phase')).toBeNull();
      expect(collectAllApogeeAttributes()).toEqual([]);
    });

    it('Hybrid Path 1 backdrop-only exit ghost: spawns strictly BEFORE live dialog body root when sibling backdrop unmounts synchronously while dialog plays [data-ending-style], transitions to exiting on rAF, self-cleans on opacity transitionend & safety timer, and immediately cancels on reopen, motion="off", Stage=none, and ac.abort()', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      mountBaseWorkbench();

      const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
      const h = trackHarness({ config: activeCfg });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      raf!.flushAll();

      const mountHybridPortal = async (zIndex = '65') => {
        const portal = el('div', { 'data-base-ui-portal': '' });
        const backdrop = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/50' });
        backdrop.style.position = 'fixed';
        backdrop.style.inset = '0px';
        backdrop.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        backdrop.style.zIndex = zIndex;
        mockRect(backdrop, { top: 0, left: 0, width: 1600, height: 960 });

        const guard = el('span', { 'data-base-ui-focus-guard': '' });
        const dialog = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Hybrid modal');
        dialog.style.borderRadius = '16px';
        mockRect(dialog, { top: 200, left: 520, width: 480, height: 240 });

        portal.append(backdrop, guard, dialog);
        document.body.appendChild(portal);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        expect(backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        return { portal, backdrop, dialog };
      };

      // 1. Sibling backdrop unmounts synchronously while live dialog plays [data-ending-style] ->
      //    backdrop-only exit layer mounted strictly BEFORE portal in document.body, transitions on rAF, cleans on opacity transitionend!
      const fx1 = await mountHybridPortal('65');
      fx1.dialog.removeAttribute('data-open');
      fx1.dialog.setAttribute('data-closed', '');
      fx1.dialog.setAttribute('data-ending-style', '');
      fx1.backdrop.remove();
      await flushMicrotasks();

      const layers1 = document.querySelectorAll<HTMLElement>(
        '[data-apogee-dialog-exit-layer="1"][data-apogee-dialog-exit-backdrop-only="1"]'
      );
      expect(layers1, 'hybrid backdrop-only exit layer must be mounted').toHaveLength(1);
      const layer1 = layers1[0];
      expect(layer1.getAttribute('data-apogee-owned')).toBe('1');
      expect(layer1.querySelector('[data-apogee-dialog-exit-ghost="1"]')).toBeNull();
      const exitBd1 = layer1.querySelector<HTMLElement>(':scope > [data-apogee-dialog-exit-backdrop="1"]');
      expect(exitBd1).not.toBeNull();
      expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // DOM stacking invariant: layer1 MUST appear strictly BEFORE fx1.portal in document.body!
      expect(
        Boolean(layer1.compareDocumentPosition(fx1.portal) & Node.DOCUMENT_POSITION_FOLLOWING),
        'backdrop-only exit layer must be mounted strictly BEFORE live dialog body root so it paints behind the live dialog'
      ).toBe(true);

      // Transitions to exiting on rAF
      expect(layer1.getAttribute('data-apogee-dialog-phase')).toBeNull();
      raf!.flushNext();
      if (layer1.getAttribute('data-apogee-dialog-phase') !== 'exiting') {
        raf!.flushNext();
      }
      expect(layer1.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      // Unrelated transitionend does NOT destroy it; opacity transitionend immediately cleans it up!
      exitBd1!.dispatchEvent(makeTransitionEvent('transitionend', 'color'));
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(1);

      exitBd1!.dispatchEvent(makeTransitionEvent('transitionend', 'opacity'));
      await flushMicrotasks();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Live dialog finishes Path 1 and removes -> zero double-exit ghost!
      fx1.portal.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // 2. Staggered-turn hybrid Path 1: dialog enters [data-ending-style] first (sibling backdrop
      //    gets phase="exiting"), then sibling backdrop unmounts synchronously mid-exit -> STILL spawns
      //    backdrop-only exit ghost behind live dialog and self-cleans via safety timer!
      const fx2 = await mountHybridPortal('70');
      fx2.dialog.removeAttribute('data-open');
      fx2.dialog.setAttribute('data-closed', '');
      fx2.dialog.setAttribute('data-ending-style', '');
      await flushMicrotasks();
      raf!.flushAll();
      expect(fx2.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

      // Now backdrop unmounts mid-exit while live dialog stays connected playing [data-ending-style]
      fx2.backdrop.remove();
      await flushMicrotasks();
      const layer2 = document.querySelector<HTMLElement>(
        '[data-apogee-dialog-exit-layer="1"][data-apogee-dialog-exit-backdrop-only="1"]'
      );
      expect(layer2, 'staggered mid-exit backdrop removal must still spawn backdrop-only exit ghost').not.toBeNull();
      expect(
        Boolean(layer2!.compareDocumentPosition(fx2.portal) & Node.DOCUMENT_POSITION_FOLLOWING),
        'staggered backdrop-only layer must also mount strictly BEFORE live dialog body root'
      ).toBe(true);
      raf!.flushAll();
      expect(layer2!.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

      vi.advanceTimersByTime(50);
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(1);
      vi.advanceTimersByTime(550);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      fx2.portal.remove();
      await flushMicrotasks();
      raf!.flushAll();

        // 2b. [data-ending-style][data-instant] + backdrop removal MUST NOT spawn a hybrid exit ghost
      const fxInstant = await mountHybridPortal('71');
      fxInstant.dialog.removeAttribute('data-open');
      fxInstant.dialog.setAttribute('data-closed', '');
      fxInstant.dialog.setAttribute('data-ending-style', '');
      fxInstant.dialog.setAttribute('data-instant', 'escape');
      fxInstant.backdrop.remove();
      await flushMicrotasks();
      raf!.flushAll();
      expect(
        document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]'),
        'instant dismiss must NOT spawn hybrid backdrop-only exit ghost'
      ).toHaveLength(0);
      fxInstant.portal.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 2c. Live dialog nested inside a deeper body container (#modal-portal-host > [data-base-ui-portal]) ->
      //     backdrop-only exit layer MUST mount strictly BEFORE #modal-portal-host (the document.body root)!
      const bodyPortalHost = el('div', { id: 'modal-portal-host' });
      const nestedPortal = el('div', { 'data-base-ui-portal': '' });
      const nestedBd = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black' });
      nestedBd.style.position = 'fixed';
      nestedBd.style.inset = '0px';
      nestedBd.style.backgroundColor = 'rgb(0, 0, 0)';
      nestedBd.style.opacity = '0.45';
      mockRect(nestedBd, { top: 0, left: 0, width: 1600, height: 960 });
      const nestedDlg = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Nested portal modal');
      nestedDlg.style.borderRadius = '16px';
      mockRect(nestedDlg, { top: 200, left: 520, width: 480, height: 240 });
      nestedPortal.append(nestedBd, nestedDlg);
      bodyPortalHost.appendChild(nestedPortal);
      document.body.appendChild(bodyPortalHost);

      await flushMicrotasks();
      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();

      nestedDlg.removeAttribute('data-open');
      nestedDlg.setAttribute('data-closed', '');
      nestedDlg.setAttribute('data-ending-style', '');
      nestedBd.remove();
      await flushMicrotasks();

      const nestedLayer = document.querySelector<HTMLElement>(
        '[data-apogee-dialog-exit-layer="1"][data-apogee-dialog-exit-backdrop-only="1"]'
      );
      expect(nestedLayer, 'nested portal hybrid layer must spawn').not.toBeNull();
      expect(nestedLayer!.parentElement).toBe(document.body);
      expect(
        Boolean(nestedLayer!.compareDocumentPosition(bodyPortalHost) & Node.DOCUMENT_POSITION_FOLLOWING),
        'backdrop-only exit layer must mount strictly BEFORE live dialog document.body root (#modal-portal-host)'
      ).toBe(true);
      const nestedExitBd = nestedLayer!.querySelector<HTMLElement>(':scope > [data-apogee-dialog-exit-backdrop="1"]');
      expect(nestedExitBd).not.toBeNull();
      expect(Number(nestedExitBd!.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.45, 4);

      raf!.flushAll();
      vi.advanceTimersByTime(600);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      bodyPortalHost.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 3. Immediate cancellation on mid-flight reopen!
      const fx3 = await mountHybridPortal('72');
      fx3.dialog.removeAttribute('data-open');
      fx3.dialog.setAttribute('data-closed', '');
      fx3.dialog.setAttribute('data-ending-style', '');
      fx3.backdrop.remove();
      await flushMicrotasks();
      raf!.flushNext();
      expect(
        document.querySelectorAll('[data-apogee-dialog-exit-layer="1"][data-apogee-dialog-exit-backdrop-only="1"]')
      ).toHaveLength(1);

      fx3.dialog.removeAttribute('data-ending-style');
      fx3.dialog.removeAttribute('data-closed');
      fx3.dialog.setAttribute('data-open', '');
      await flushMicrotasks();
      expect(
        document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]'),
        'mid-flight reopen must immediately cancel hybrid backdrop-only exit ghost'
      ).toHaveLength(0);
      fx3.dialog.setAttribute('data-closed', '');
      await flushMicrotasks();
      fx3.portal.remove();
      await flushMicrotasks();
      raf!.flushAll();

      // 4. Immediate cancellation on motion="off"
      const fx4 = await mountHybridPortal('74');
      fx4.dialog.removeAttribute('data-open');
      fx4.dialog.setAttribute('data-closed', '');
      fx4.dialog.setAttribute('data-ending-style', '');
      fx4.backdrop.remove();
      await flushMicrotasks();
      raf!.flushNext();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-backdrop-only="1"]')).toHaveLength(1);

      const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
      h.setConfig(offCfg);
      themeOpticsPlugin.onConfig?.(offCfg);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      fx4.portal.remove();
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      // 5. Immediate cancellation on Stage = none
      const fx5 = await mountHybridPortal('76');
      fx5.dialog.removeAttribute('data-open');
      fx5.dialog.setAttribute('data-closed', '');
      fx5.dialog.setAttribute('data-ending-style', '');
      fx5.backdrop.remove();
      await flushMicrotasks();
      raf!.flushNext();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-backdrop-only="1"]')).toHaveLength(1);

      const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);
      fx5.portal.remove();
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      raf!.flushAll();

      // 6. Immediate synchronous cancellation on ac.abort() with zero post-abort resurrection
      const fx6 = await mountHybridPortal('78');
      fx6.dialog.removeAttribute('data-open');
      fx6.dialog.setAttribute('data-closed', '');
      fx6.dialog.setAttribute('data-ending-style', '');
      fx6.backdrop.remove();
      await flushMicrotasks();
      raf!.flushNext();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-backdrop-only="1"]')).toHaveLength(1);

      ac.abort();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      expect(collectAllApogeeAttributes()).toEqual([]);
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      raf!.flushAll();
      vi.advanceTimersByTime(2000);
      raf!.flushAll();
      expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
    });

    it('Path 2 ghost backdrop mirrors backgroundColor (including CSS Color 4 oklab/rgb), backgroundImage, backdropFilter, and --apogee-dialog-backdrop-opacity (bg-black + opacity:0.5 never flashes at opacity:1)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      const styleMap = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const restoreStyles = stubComputedStyles((node) => styleMap.get(node) ?? null);

      try {
        mountBaseWorkbench();
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Case 1: bg-black (rgb(0, 0, 0)) + opacity: 0.5 -> MUST set --apogee-dialog-backdrop-opacity: 0.5!
        const portal1 = el('div', { 'data-base-ui-portal': '' });
        const bd1 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black opacity-50' });
        bd1.style.position = 'fixed';
        bd1.style.inset = '0px';
        bd1.style.backgroundColor = 'rgb(0, 0, 0)';
        bd1.style.opacity = '0.5';
        mockRect(bd1, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(bd1, {
          position: 'fixed',
          backgroundColor: 'rgb(0, 0, 0)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '0.5',
        });

        const dlg1 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Opacity 0.5 modal');
        dlg1.style.borderRadius = '16px';
        mockRect(dlg1, { top: 200, left: 500, width: 480, height: 220 });
        portal1.append(bd1, dlg1);
        document.body.appendChild(portal1);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        portal1.remove();
        await flushMicrotasks();

        const exitBd1 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(exitBd1, 'exit backdrop must mount for bg-black + opacity:0.5').not.toBeNull();
        expect(exitBd1!.style.backgroundColor).toMatch(/rgb\(\s*0,\s*0,\s*0\s*\)|#000/i);
        const capturedOpacity = exitBd1!.style.getPropertyValue('--apogee-dialog-backdrop-opacity').trim();
        expect(capturedOpacity, 'must capture --apogee-dialog-backdrop-opacity so bg-black + opacity:0.5 never flashes at 1').not.toBe('');
        expect(Number(capturedOpacity)).toBeCloseTo(0.5, 4);

        // Clean up ghost 1 (must advance rAF to start exit transition before safety timer fires)
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // Case 2: CSS Color 4 oklab(0 0 0 / 0.5) + radial-gradient backgroundImage + backdrop-filter: blur(6px)
        const portal2 = el('div', { 'data-base-ui-portal': '' });
        const bd2 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0' });
        bd2.style.position = 'fixed';
        bd2.style.inset = '0px';
        mockRect(bd2, { top: 0, left: 0, width: 1600, height: 960 });
        const grad = 'radial-gradient(circle, rgba(0, 0, 0, 0.5), rgba(0, 0, 0, 0.2))';
        styleMap.set(bd2, {
          position: 'fixed',
          backgroundColor: 'oklab(0 0 0 / 0.5)',
          backgroundImage: grad,
          backdropFilter: 'blur(6px)',
          opacity: '0.85',
        });

        const dlg2 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Color 4 modal');
        dlg2.style.borderRadius = '16px';
        mockRect(dlg2, { top: 200, left: 500, width: 480, height: 220 });
        portal2.append(bd2, dlg2);
        document.body.appendChild(portal2);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Capture setProperty / style writes on exit backdrop in case happy-dom rejects oklab on el.style.backgroundColor
        const styleWrites = new Map<string, string>();
        const origSetProp = CSSStyleDeclaration.prototype.setProperty;
        const setPropSpy = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function (
          this: CSSStyleDeclaration,
          prop: string,
          val: string | null,
          priority?: string
        ) {
          if (val !== null) styleWrites.set(prop.toLowerCase(), val);
          return origSetProp.call(this, prop, val, priority);
        });

        let bgColorAssigned: string | null = null;
        const origBgDesc = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'backgroundColor');
        if (origBgDesc?.set && origBgDesc?.get) {
          Object.defineProperty(CSSStyleDeclaration.prototype, 'backgroundColor', {
            configurable: true,
            get() {
              return origBgDesc.get!.call(this);
            },
            set(v: string) {
              if (v && v.includes('oklab')) bgColorAssigned = v;
              origBgDesc.set!.call(this, v);
            },
          });
        }

        try {
          portal2.remove();
          await flushMicrotasks();
        } finally {
          setPropSpy.mockRestore();
          if (origBgDesc) {
            Object.defineProperty(CSSStyleDeclaration.prototype, 'backgroundColor', origBgDesc);
          }
        }

        const exitBd2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(exitBd2, 'exit backdrop must mount for Color 4 oklab + gradient + backdrop-filter').not.toBeNull();
        const mirroredBg =
          exitBd2!.style.backgroundColor || styleWrites.get('background-color') || bgColorAssigned || '';
        expect(mirroredBg, 'must mirror oklab(0 0 0 / 0.5) backgroundColor').toContain('oklab(0 0 0 / 0.5)');
        expect(exitBd2!.style.backgroundImage, 'must mirror radial-gradient backgroundImage').toContain(
          'radial-gradient'
        );
        expect(exitBd2!.style.backdropFilter, 'must mirror backdrop-filter: blur(6px)').toContain('blur(6px)');
        expect(Number(exitBd2!.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.85, 4);

        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // Case 3: CSS Color 4 rgb(0 0 0 / 0.5)
        const portal3 = el('div', { 'data-base-ui-portal': '' });
        const bd3 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0' });
        bd3.style.position = 'fixed';
        bd3.style.inset = '0px';
        mockRect(bd3, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(bd3, {
          position: 'fixed',
          backgroundColor: 'rgb(0 0 0 / 0.5)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '1',
        });

        const dlg3 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Color 4 rgb modal');
        dlg3.style.borderRadius = '16px';
        mockRect(dlg3, { top: 200, left: 500, width: 480, height: 220 });
        portal3.append(bd3, dlg3);
        document.body.appendChild(portal3);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        portal3.remove();
        await flushMicrotasks();

        const exitBd3 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(exitBd3, 'exit backdrop must mount for CSS Color 4 rgb(0 0 0 / 0.5)').not.toBeNull();
        expect(exitBd3!.style.backgroundColor).toMatch(/rgba?\(\s*0[,\s]+0[,\s]+0[,/\s]+0?\.5\s*\)/i);

        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // Case 4: Blur-only backdrop (transparent backgroundColor + backdrop-filter: blur(8px)) AND clone-stripping of data-base-ui-backdrop / data-radix-dialog-overlay
        const portal4 = el('div', { 'data-base-ui-portal': '' });
        const bd4 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0' });
        bd4.style.position = 'fixed';
        bd4.style.inset = '0px';
        mockRect(bd4, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(bd4, {
          position: 'fixed',
          backgroundColor: 'rgba(0, 0, 0, 0)',
          backgroundImage: 'none',
          backdropFilter: 'blur(8px)',
          opacity: '1',
        });

        const dlg4 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Blur-only modal');
        dlg4.style.borderRadius = '16px';
        dlg4.appendChild(el('div', { 'data-base-ui-backdrop': '', 'data-radix-dialog-overlay': '' }));
        mockRect(dlg4, { top: 200, left: 500, width: 480, height: 220 });
        portal4.append(bd4, dlg4);
        document.body.appendChild(portal4);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        portal4.remove();
        await flushMicrotasks();

        const exitBd4 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(
          exitBd4,
          'blur-only backdrop (transparent bg + backdrop-filter: blur(8px)) must STILL spawn exit backdrop'
        ).not.toBeNull();
        expect(exitBd4!.style.backdropFilter).toContain('blur(8px)');
        const ghost4 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-ghost="1"]');
        expect(ghost4).not.toBeNull();
        expect(
          ghost4!.querySelector('[data-base-ui-backdrop], [data-radix-dialog-overlay]'),
          'Path 2 clone sanitization must strip data-base-ui-backdrop and data-radix-dialog-overlay'
        ).toBeNull();
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });

    it('refreshes settled sibling backdrop opacity/color after enter transitionend AND animationend (starting at opacity:0 -> settling to 0.5 before Path 2 close)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      const styleMap = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const restoreStyles = stubComputedStyles((node) => styleMap.get(node) ?? null);

      try {
        mountBaseWorkbench();
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        for (const settleEvent of ['transitionend', 'animationend'] as const) {
          const portal = el('div', { 'data-base-ui-portal': '' });
          const bd = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black' });
          bd.style.position = 'fixed';
          bd.style.inset = '0px';
          bd.style.backgroundColor = 'rgb(0, 0, 0)';
          bd.style.opacity = '0';
          mockRect(bd, { top: 0, left: 0, width: 1600, height: 960 });

          // Initially opacity: 0 on Frame-0 mount (enter fade-in start!)
          styleMap.set(bd, {
            position: 'fixed',
            backgroundColor: 'rgb(0, 0, 0)',
            backgroundImage: 'none',
            backdropFilter: 'none',
            opacity: '0',
          });

          const dlg = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, `Enter ${settleEvent}`);
          dlg.style.borderRadius = '16px';
          mockRect(dlg, { top: 200, left: 500, width: 480, height: 220 });
          portal.append(bd, dlg);
          document.body.appendChild(portal);

          await flushMicrotasks();
          raf!.flushAll();
          vi.advanceTimersByTime(600);
          raf!.flushAll();
          expect(bd.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

          // Enter fade completes: settled opacity becomes 0.5 and color updates, firing transitionend / animationend
          bd.style.opacity = '0.5';
          bd.style.backgroundColor = 'rgba(10, 12, 16, 0.9)';
          styleMap.set(bd, {
            position: 'fixed',
            backgroundColor: 'rgba(10, 12, 16, 0.9)',
            backgroundImage: 'none',
            backdropFilter: 'none',
            opacity: '0.5',
          });
          if (settleEvent === 'transitionend') {
            bd.dispatchEvent(makeTransitionEvent('transitionend', 'opacity'));
          } else {
            bd.dispatchEvent(new Event('animationend', { bubbles: true }));
          }

          // Immediately close via synchronous React removal (Path 2) with NO extra mutations
          portal.remove();
          await flushMicrotasks();

          const exitBd = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
          expect(exitBd, `${settleEvent}: settled backdrop must spawn on Path 2 close`).not.toBeNull();
          expect(
            Number(exitBd!.style.getPropertyValue('--apogee-dialog-backdrop-opacity')),
            `${settleEvent}: must mirror refreshed settled opacity 0.5 (not initial 0)`
          ).toBeCloseTo(0.5, 4);
          expect(
            exitBd!.style.backgroundColor,
            `${settleEvent}: must mirror refreshed settled backgroundColor`
          ).toMatch(/rgba\(\s*10,\s*12,\s*16,\s*0?\.9\s*\)/i);

          raf!.flushAll();
          vi.advanceTimersByTime(600);
          raf!.flushAll();
          expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
        }
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });

    it('preserves ancestor dimming snapshot across Frame-0 starting -> entering even when DOM mutations run mid-enter while CSS sets background-color: transparent', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();

      const fx = buildStandardDialogFixture({ dimmedWrapper: true });
      fx.modalWrapper!.style.backgroundColor = 'rgba(12, 15, 22, 0.55)';

      // Simulate real Chromium CSS cascade: while data-apogee-dialog-backdrop="ancestor" has
      // data-apogee-dialog-phase="starting", computed backgroundColor is temporarily transparent!
      const restoreStyles = stubComputedStyles((node) => {
        if (node !== fx.modalWrapper) return null;
        const inStarting = node.getAttribute('data-apogee-dialog-phase') === 'starting';
        return {
          position: 'fixed',
          backgroundColor: inStarting ? 'rgba(0, 0, 0, 0)' : 'rgba(12, 15, 22, 0.55)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '1',
        };
      });

      try {
        mountBaseWorkbench();
        const portal = el('div', { 'data-base-ui-portal': '' });
        document.body.appendChild(portal);

        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        portal.appendChild(fx.root);
        await flushMicrotasks(); // Frame 0: ancestor is stamped 'starting' -> computed bg now reads transparent!
        expect(fx.modalWrapper!.getAttribute('data-apogee-dialog-backdrop')).toBe('ancestor');
        expect(fx.modalWrapper!.getAttribute('data-apogee-dialog-phase')).toBe('starting');

        // Trigger DOM mutations inside the modal WHILE still in Frame-0 'starting' (when computed bg is transparent)!
        fx.dialog.appendChild(el('span', {}, 'hydrated content'));
        await flushMicrotasks();

        // Advance rAF into 'entering' and trigger another mutation mid-enter
        raf!.flushNext();
        fx.dialog.appendChild(el('span', {}, 'mid-enter update'));
        await flushMicrotasks();
        raf!.flushAll();

        // Synchronous Path 2 removal mid-enter -> MUST preserve original rgba(12, 15, 22, 0.55) dimming snapshot!
        fx.root.remove();
        await flushMicrotasks();

        const exitBd = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(
          exitBd,
          'ancestor dimming snapshot must NOT be clobbered to transparent by Frame-0 starting phase'
        ).not.toBeNull();
        expect(exitBd!.style.backgroundColor).toMatch(/rgba\(\s*12,\s*15,\s*22,\s*0?\.55\s*\)/i);
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });

    it('Path 2 double-darkening guard: skips spawning [data-apogee-dialog-exit-backdrop="1"] if a distinct host sibling backdrop remains connected in DOM, while spawning it when both unmount together', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      try {
        mountBaseWorkbench();
        const h = trackHarness({ config: makeDefaultConfig({ theme: { motion: 'precision' } }) });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // Case 1: Only dialog unmounts; distinct sibling backdrop stays connected -> ZERO exit backdrop!
        const portal1 = el('div', { 'data-base-ui-portal': '' });
        const sibBd1 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/50' });
        sibBd1.style.position = 'fixed';
        sibBd1.style.inset = '0px';
        sibBd1.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        mockRect(sibBd1, { top: 0, left: 0, width: 1600, height: 960 });

        const dlg1 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Only dialog removed');
        dlg1.style.borderRadius = '16px';
        mockRect(dlg1, { top: 200, left: 500, width: 480, height: 220 });
        portal1.append(sibBd1, dlg1);
        document.body.appendChild(portal1);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(sibBd1.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

        // Remove ONLY dlg1 — sibBd1 remains connected in DOM!
        dlg1.remove();
        await flushMicrotasks();

        const layer1 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layer1, 'Path 2 dialog ghost layer must still spawn').not.toBeNull();
        expect(layer1!.querySelector('[data-apogee-dialog-exit-ghost="1"]')).not.toBeNull();
        expect(
          layer1!.querySelector('[data-apogee-dialog-exit-backdrop="1"]'),
          'MUST skip exit backdrop when distinct host sibling backdrop remains connected (zero double-darkening)'
        ).toBeNull();

        // Clean up Case 1
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        portal1.remove();
        await flushMicrotasks();

        // Case 2 (Positive contrast): Whole portal removes (both dialog & sibling backdrop unmount together) -> exit backdrop IS spawned!
        const portal2 = el('div', { 'data-base-ui-portal': '' });
        const sibBd2 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/50' });
        sibBd2.style.position = 'fixed';
        sibBd2.style.inset = '0px';
        sibBd2.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        mockRect(sibBd2, { top: 0, left: 0, width: 1600, height: 960 });

        const dlg2 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Whole portal removed');
        dlg2.style.borderRadius = '16px';
        mockRect(dlg2, { top: 200, left: 500, width: 480, height: 220 });
        portal2.append(sibBd2, dlg2);
        document.body.appendChild(portal2);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        portal2.remove();
        await flushMicrotasks();

        const layer2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layer2).not.toBeNull();
        expect(layer2!.querySelector('[data-apogee-dialog-exit-ghost="1"]')).not.toBeNull();
        expect(
          layer2!.querySelector('[data-apogee-dialog-exit-backdrop="1"]'),
          'exit backdrop MUST spawn when both dialog and sibling backdrop unmount together'
        ).not.toBeNull();

        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        // Case 3 (Stacked modals): Modal 1 stays open with its own backdrop1; Modal 2 opens on top
        // with its own backdrop2 and unmounts synchronously (portalM2.remove()) ->
        // Modal 2 MUST STILL spawn its exit backdrop (Modal 1's unrelated backdrop1 MUST NOT suppress Modal 2's backdrop!)
        const portalM1 = el('div', { 'data-base-ui-portal': '' });
        const bdM1 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/50' });
        bdM1.style.position = 'fixed';
        bdM1.style.inset = '0px';
        bdM1.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
        mockRect(bdM1, { top: 0, left: 0, width: 1600, height: 960 });
        const dlgM1 = el('div', { role: 'dialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Lower modal');
        dlgM1.style.borderRadius = '16px';
        mockRect(dlgM1, { top: 120, left: 320, width: 760, height: 520 });
        portalM1.append(bdM1, dlgM1);
        document.body.appendChild(portalM1);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        const portalM2 = el('div', { 'data-base-ui-portal': '' });
        const bdM2 = el('div', { 'data-base-ui-backdrop': '', class: 'fixed inset-0 bg-black/40' });
        bdM2.style.position = 'fixed';
        bdM2.style.inset = '0px';
        bdM2.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
        mockRect(bdM2, { top: 0, left: 0, width: 1600, height: 960 });
        const dlgM2 = el('div', { role: 'alertdialog', 'data-open': '', class: 'agy-dialog rounded-2xl' }, 'Confirm modal');
        dlgM2.style.borderRadius = '16px';
        mockRect(dlgM2, { top: 260, left: 540, width: 420, height: 190 });
        portalM2.append(bdM2, dlgM2);
        document.body.appendChild(portalM2);

        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();

        expect(bdM1.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(bdM2.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');

        // Unmount top Modal 2 while Modal 1 remains open
        portalM2.remove();
        await flushMicrotasks();

        const layerM2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-layer="1"]');
        expect(layerM2, 'top stacked modal must spawn Path 2 exit layer').not.toBeNull();
        expect(
          layerM2!.querySelector('[data-apogee-dialog-exit-backdrop="1"]'),
          'top stacked modal must spawn exit backdrop when its OWN backdrop unmounts (lower modal backdrop is unrelated)'
        ).not.toBeNull();
        expect(bdM1.getAttribute('data-apogee-dialog-backdrop'), 'lower modal backdrop stays intact').toBe('sibling');
        expect(bdM1.getAttribute('data-apogee-dialog-phase'), 'lower modal backdrop stays steady').toBeNull();
      } finally {
        restoreCanvas();
      }
    });

    it('W3C CSS cascade invariants (raw + LightningCSS-minified theme.css) for [data-apogee-dialog-backdrop="ancestor"|"sibling"], [data-apogee-dialog-exit-backdrop="1"], [data-instant], motion="off", and bare [data-closed]', () => {
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      const ruleSets = [
        ['raw', parseTopLevelCssRules(REAL_THEME_CSS)],
        ['minified', parseTopLevelCssRules(minified)],
      ] as const;

      const fmt = (
        map: Map<string, { value: string; selector: string; specificity: Specificity }>,
        prop: string
      ) => {
        const hit = map.get(prop);
        return hit ? `${hit.value} (via ${hit.selector} [${hit.specificity.join(',')}])` : '<unset>';
      };

      for (const [label, rules] of ruleSets) {
        // Active-stage scoping for every [data-apogee-dialog-backdrop] rule
        const backdropRules = rules.filter((r) => r.selector.includes('data-apogee-dialog-backdrop'));
        expect(backdropRules.length, `${label}: backdrop rules exist`).toBeGreaterThanOrEqual(6);
        for (const r of backdropRules) {
          expect(r.selector, `${label}: active-scoped (${r.selector})`).toMatch(/data-apogee-active=['"]?1['"]?/);
          expect(r.selector, `${label}: stage-active-scoped (${r.selector})`).toMatch(
            /data-apogee-stage-active=['"]?1['"]?/
          );
        }

        const html = document.documentElement;
        html.setAttribute('data-apogee-active', '1');
        html.setAttribute('data-apogee-stage-active', '1');

        const evalNode = (
          motion: 'precision' | 'reduced' | 'off',
          attrs: Record<string, string>,
          parentAttrs?: Record<string, string>
        ) => {
          html.setAttribute('data-apogee-motion', motion);
          const node = el('div', attrs);
          const root = parentAttrs ? el('div', parentAttrs) : node;
          if (parentAttrs) root.appendChild(node);
          document.body.appendChild(root);
          try {
            return resolveCascadedProps(rules, node);
          } finally {
            root.remove();
          }
        };

        // 1. [data-apogee-dialog-backdrop="ancestor"]: opacity: 1 ALWAYS, background-color enter (150ms precision / 120ms reduced) & exit (165ms precision / 120ms reduced)
        const ancStartPrec = evalNode('precision', {
          'data-apogee-dialog-backdrop': 'ancestor',
          'data-apogee-dialog-phase': 'starting',
        });
        expect(ancStartPrec.get('opacity')?.value, `${label}: ancestor starting opacity:1`).toBe('1');
        expect(ancStartPrec.get('background-color')?.value, `${label}: ancestor starting bg transparent`).toMatch(
          /^(?:transparent|#0000|rgba\(0,\s*0,\s*0,\s*0\))$/i
        );
        expect(ancStartPrec.get('transition-property')?.value, `${label}: ancestor starting instant`).toBe('none');

        const ancEnterPrec = evalNode('precision', { 'data-apogee-dialog-backdrop': 'ancestor' });
        expect(ancEnterPrec.get('opacity')?.value, `${label}: ancestor enter precision opacity:1`).toBe('1');
        expect(ancEnterPrec.get('transition-property')?.value, `${label}: ancestor enter prop`).toBe(
          'background-color'
        );
        expect(
          ancEnterPrec.get('transition-duration')?.value,
          `${label}: ancestor enter precision 150ms (got ${fmt(ancEnterPrec, 'transition-duration')})`
        ).toMatch(/(?:^|,\s*)(?:150ms|0?\.15s)\b/);

        const ancEnterRed = evalNode('reduced', { 'data-apogee-dialog-backdrop': 'ancestor' });
        expect(ancEnterRed.get('opacity')?.value, `${label}: ancestor enter reduced opacity:1`).toBe('1');
        expect(ancEnterRed.get('transition-property')?.value, `${label}: ancestor enter reduced prop`).toBe(
          'background-color'
        );
        expect(
          ancEnterRed.get('transition-duration')?.value,
          `${label}: ancestor enter reduced 120ms (got ${fmt(ancEnterRed, 'transition-duration')})`
        ).toMatch(/--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/);

        for (const [exitKind, exitAttrs] of [
          ['phase=exiting', { 'data-apogee-dialog-backdrop': 'ancestor', 'data-apogee-dialog-phase': 'exiting' }],
          ['[data-ending-style]', { 'data-apogee-dialog-backdrop': 'ancestor', 'data-ending-style': '' }],
          [
            '[data-closed][data-ending-style]',
            { 'data-apogee-dialog-backdrop': 'ancestor', 'data-closed': '', 'data-ending-style': '' },
          ],
        ] as const) {
          const pExit = evalNode('precision', exitAttrs);
          expect(pExit.get('opacity')?.value, `${label}: ancestor ${exitKind} precision opacity:1`).toBe('1');
          expect(pExit.get('background-color')?.value, `${label}: ancestor ${exitKind} bg transparent`).toMatch(
            /^(?:transparent|#0000|rgba\(0,\s*0,\s*0,\s*0\))$/i
          );
          expect(pExit.get('transition-property')?.value, `${label}: ancestor ${exitKind} prop`).toBe(
            'background-color'
          );
          expect(
            pExit.get('transition-duration')?.value,
            `${label}: ancestor ${exitKind} precision 165ms (got ${fmt(pExit, 'transition-duration')})`
          ).toMatch(/--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/);

          const rExit = evalNode('reduced', exitAttrs);
          expect(rExit.get('opacity')?.value, `${label}: ancestor ${exitKind} reduced opacity:1`).toBe('1');
          expect(rExit.get('background-color')?.value, `${label}: ancestor ${exitKind} reduced bg transparent`).toMatch(
            /^(?:transparent|#0000|rgba\(0,\s*0,\s*0,\s*0\))$/i
          );
          expect(rExit.get('transition-property')?.value, `${label}: ancestor ${exitKind} reduced prop`).toBe(
            'background-color'
          );
          expect(
            rExit.get('transition-duration')?.value,
            `${label}: ancestor ${exitKind} reduced 120ms (got ${fmt(rExit, 'transition-duration')})`
          ).toMatch(/--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/);
        }

        // 2. [data-apogee-dialog-backdrop="sibling"]: synchronous Frame-0 [data-ending-style] AND phase="exiting" -> opacity: 0 (165ms precision / 120ms reduced)
        for (const [exitKind, exitAttrs] of [
          ['phase=exiting', { 'data-apogee-dialog-backdrop': 'sibling', 'data-apogee-dialog-phase': 'exiting' }],
          ['[data-ending-style]', { 'data-apogee-dialog-backdrop': 'sibling', 'data-ending-style': '' }],
          [
            '[data-closed][data-ending-style]',
            { 'data-apogee-dialog-backdrop': 'sibling', 'data-closed': '', 'data-ending-style': '' },
          ],
        ] as const) {
          const pSib = evalNode('precision', exitAttrs);
          expect(pSib.get('opacity')?.value, `${label}: sibling ${exitKind} precision opacity:0`).toBe('0');
          expect(pSib.get('transition-property')?.value, `${label}: sibling ${exitKind} prop`).toBe('opacity');
          expect(
            pSib.get('transition-duration')?.value,
            `${label}: sibling ${exitKind} precision 165ms (got ${fmt(pSib, 'transition-duration')})`
          ).toMatch(/--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/);

          const rSib = evalNode('reduced', exitAttrs);
          expect(rSib.get('opacity')?.value, `${label}: sibling ${exitKind} reduced opacity:0`).toBe('0');
          expect(rSib.get('transition-property')?.value, `${label}: sibling ${exitKind} reduced prop`).toBe('opacity');
          expect(
            rSib.get('transition-duration')?.value,
            `${label}: sibling ${exitKind} reduced 120ms (got ${fmt(rSib, 'transition-duration')})`
          ).toMatch(/--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/);
        }

        // 3. [data-apogee-dialog-exit-backdrop="1"]: var(--apogee-dialog-backdrop-opacity, 1) at rest & opacity: 0 on exiting (165ms precision / 120ms reduced)
        const exitBdRest = evalNode(
          'precision',
          { 'data-apogee-dialog-exit-backdrop': '1' },
          { 'data-apogee-dialog-exit-layer': '1' }
        );
        expect(
          exitBdRest.get('opacity')?.value,
          `${label}: exit-backdrop rest uses var(--apogee-dialog-backdrop-opacity, 1)`
        ).toMatch(/^var\(--apogee-dialog-backdrop-opacity\s*,\s*1\)$/);

        const exitBdPrec = evalNode(
          'precision',
          { 'data-apogee-dialog-exit-backdrop': '1' },
          { 'data-apogee-dialog-exit-layer': '1', 'data-apogee-dialog-phase': 'exiting' }
        );
        expect(exitBdPrec.get('opacity')?.value, `${label}: exit-backdrop precision exiting opacity:0`).toBe('0');
        expect(exitBdPrec.get('transition-duration')?.value, `${label}: exit-backdrop precision 165ms`).toMatch(
          /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
        );

        const exitBdRed = evalNode(
          'reduced',
          { 'data-apogee-dialog-exit-backdrop': '1' },
          { 'data-apogee-dialog-exit-layer': '1', 'data-apogee-dialog-phase': 'exiting' }
        );
        expect(exitBdRed.get('opacity')?.value, `${label}: exit-backdrop reduced exiting opacity:0`).toBe('0');
        expect(exitBdRed.get('transition-duration')?.value, `${label}: exit-backdrop reduced 120ms`).toMatch(
          /--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/
        );

        // 4. [data-instant] outranks BOTH precision and reduced [data-ending-style] AND [data-apogee-dialog-phase] on BOTH ancestor & sibling!
        const instantCombos: Array<Record<string, string>> = [
          { 'data-ending-style': '', 'data-instant': '' },
          { 'data-apogee-dialog-phase': 'exiting', 'data-instant': '' },
          { 'data-ending-style': '', 'data-apogee-dialog-phase': 'exiting', 'data-instant': '' },
        ];
        for (const motion of ['precision', 'reduced'] as const) {
          for (const kind of ['ancestor', 'sibling'] as const) {
            for (const extra of instantCombos) {
              const res = evalNode(motion, { 'data-apogee-dialog-backdrop': kind, ...extra });
              expect(
                res.get('transition-property')?.value,
                `${label}: ${motion} ${kind} + [data-instant] (${Object.keys(extra).join('+')}) -> ${fmt(res, 'transition-property')}`
              ).toBe('none');
            }
          }
        }

        // 5. motion="off" cancels immediately (transition: none) on ancestor, sibling, and exit-backdrop!
        for (const [desc, attrs, parentAttrs] of [
          ['ancestor rest', { 'data-apogee-dialog-backdrop': 'ancestor' }, undefined],
          [
            'ancestor exiting',
            { 'data-apogee-dialog-backdrop': 'ancestor', 'data-apogee-dialog-phase': 'exiting' },
            undefined,
          ],
          ['ancestor ending-style', { 'data-apogee-dialog-backdrop': 'ancestor', 'data-ending-style': '' }, undefined],
          [
            'sibling exiting',
            { 'data-apogee-dialog-backdrop': 'sibling', 'data-apogee-dialog-phase': 'exiting' },
            undefined,
          ],
          ['sibling ending-style', { 'data-apogee-dialog-backdrop': 'sibling', 'data-ending-style': '' }, undefined],
          [
            'exit-backdrop exiting',
            { 'data-apogee-dialog-exit-backdrop': '1' },
            { 'data-apogee-dialog-exit-layer': '1', 'data-apogee-dialog-phase': 'exiting' },
          ],
        ] as const) {
          const res = evalNode('off', attrs, parentAttrs);
          expect(
            res.get('transition-property')?.value,
            `${label}: motion=off ${desc} -> ${fmt(res, 'transition-property')}`
          ).toBe('none');
        }

        // 6. Bare [data-closed] (without [data-ending-style] and without [data-apogee-dialog-phase="exiting"]) cancels immediately (transition: none) on BOTH ancestor & sibling!
        for (const motion of ['precision', 'reduced'] as const) {
          for (const kind of ['ancestor', 'sibling'] as const) {
            const res = evalNode(motion, { 'data-apogee-dialog-backdrop': kind, 'data-closed': '' });
            expect(
              res.get('transition-property')?.value,
              `${label}: ${motion} ${kind} bare [data-closed] -> ${fmt(res, 'transition-property')}`
            ).toBe('none');
          }
        }

        // 7. Combined [data-apogee-modal-wrapper="1"][data-apogee-dialog-backdrop="ancestor"] (dimmed .animate-modalFadeIn runtime state):
        //    preserves opacity:1, 150ms/120ms enter, 165ms/120ms exit, and [data-instant] / motion="off" / bare [data-closed] cancellation!
        const comboEnterPrec = evalNode('precision', {
          'data-apogee-modal-wrapper': '1',
          'data-apogee-dialog-backdrop': 'ancestor',
        });
        expect(comboEnterPrec.get('opacity')?.value, `${label}: combo modal-wrapper+ancestor enter opacity:1`).toBe('1');
        expect(comboEnterPrec.get('transition-property')?.value, `${label}: combo enter prop`).toBe('background-color');
        expect(comboEnterPrec.get('transition-duration')?.value, `${label}: combo enter 150ms`).toMatch(
          /(?:^|,\s*)(?:150ms|0?\.15s)\b/
        );

        const comboExitPrec = evalNode('precision', {
          'data-apogee-modal-wrapper': '1',
          'data-apogee-dialog-backdrop': 'ancestor',
          'data-apogee-dialog-phase': 'exiting',
        });
        expect(comboExitPrec.get('opacity')?.value, `${label}: combo exiting opacity:1`).toBe('1');
        expect(comboExitPrec.get('transition-duration')?.value, `${label}: combo exiting 165ms`).toMatch(
          /--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/
        );

        const comboInstantRed = evalNode('reduced', {
          'data-apogee-modal-wrapper': '1',
          'data-apogee-dialog-backdrop': 'ancestor',
          'data-apogee-dialog-phase': 'exiting',
          'data-ending-style': '',
          'data-instant': '',
        });
        expect(
          comboInstantRed.get('transition-property')?.value,
          `${label}: combo reduced + [data-instant] -> ${fmt(comboInstantRed, 'transition-property')}`
        ).toBe('none');

        // 8. Combined [data-apogee-dialog-shell="1"][data-apogee-dialog-backdrop="ancestor"][data-ending-style]
        //    (full-viewport dimmed [role="dialog"] enclosing .agy-dialog):
        //    MUST transition BOTH visibility (if visibility:hidden is applied!) AND background-color so the
        //    entire dialog does not snap invisible on Frame 0 AND the dimming scrim does not snap transparent!
        for (const motion of ['precision', 'reduced'] as const) {
          const shellAnc = evalNode(motion, {
            role: 'dialog',
            'data-apogee-dialog-shell': '1',
            'data-apogee-dialog-backdrop': 'ancestor',
            'data-ending-style': '',
            'data-open': 'false',
          });
          const rawTransition = shellAnc.get('transition')?.value ?? shellAnc.get('transition-property')?.value ?? '';
          expect(
            shellAnc.get('opacity')?.value,
            `${label}: ${motion} shell+ancestor opacity:1`
          ).toBe('1');
          expect(
            rawTransition,
            `${label}: ${motion} shell+ancestor[data-ending-style] must transition background-color (got ${fmt(shellAnc, 'transition')})`
          ).toContain('background-color');
          if (shellAnc.get('visibility')?.value === 'hidden') {
            expect(
              rawTransition,
              `${label}: ${motion} shell+ancestor[data-ending-style] sets visibility:hidden so transition MUST also include visibility to prevent Frame-0 instant vanish (got ${fmt(shellAnc, 'transition')})`
            ).toContain('visibility');
          }

          const shellAncInstant = evalNode(motion, {
            role: 'dialog',
            'data-apogee-dialog-shell': '1',
            'data-apogee-dialog-backdrop': 'ancestor',
            'data-ending-style': '',
            'data-open': 'false',
            'data-instant': '',
          });
          expect(
            shellAncInstant.get('transition-property')?.value,
            `${label}: ${motion} shell+ancestor[data-instant] must cancel transition (got ${fmt(shellAncInstant, 'transition-property')})`
          ).toBe('none');
        }

        const shellAncOff = evalNode('off', {
          role: 'dialog',
          'data-apogee-dialog-shell': '1',
          'data-apogee-dialog-backdrop': 'ancestor',
          'data-ending-style': '',
          'data-open': 'false',
        });
        expect(
          shellAncOff.get('transition-property')?.value,
          `${label}: motion=off shell+ancestor must cancel transition (got ${fmt(shellAncOff, 'transition-property')})`
        ).toBe('none');
      }
    });

    it('Full Base UI Settings portal lifecycle ([data-testid="modal-backdrop"][role="presentation"][data-modal-shell][data-open][data-base-ui-inert] + transparent centering wrapper + .agy-dialog.settings-modal-container): runs zero-@keyframes Frame-0 starting -> rAF clear -> Path 1 exiting -> reopen clear on both dialog & backdrop, leaves zero residue on unmount/Stage=none/ac.abort(), and strips data-base-ui-inert in Path 2 clone sanitizer', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      const styleMap = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const restoreStyles = stubComputedStyles((node) => styleMap.get(node) ?? null);

      const buildBaseUiSettingsPortal = (withInertDialogAttrs = false) => {
        const portal = el('div', { 'data-base-ui-portal': '' });

        const backdrop = el('div', {
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
          'data-open': '',
          'data-base-ui-inert': '',
          class: 'fixed inset-0',
        });
        backdrop.style.position = 'fixed';
        backdrop.style.inset = '0px';
        mockRect(backdrop, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(backdrop, {
          position: 'fixed',
          backgroundColor: 'oklab(0.14 -1.49e-8 0.002 / 0.3)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '1',
          animationName: 'none',
        });

        const centerWrapper = el('div', {
          class: 'fixed inset-0 flex items-center justify-center',
        });
        centerWrapper.style.position = 'fixed';
        centerWrapper.style.inset = '0px';
        centerWrapper.style.backgroundColor = 'transparent';
        mockRect(centerWrapper, { top: 0, left: 0, width: 1600, height: 960 });

        const dialog = el('div', {
          id: 'base-ui-settings-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          tabindex: '-1',
          'data-open': '',
          ...(withInertDialogAttrs ? { 'data-base-ui-inert': '' } : {}),
          class: 'agy-dialog settings-modal-container rounded-2xl',
        });
        dialog.style.borderRadius = '24px';
        dialog.style.borderLeftWidth = '1px';
        dialog.style.borderLeftStyle = 'solid';
        mockRect(dialog, { top: 80, left: 260, width: 1024, height: 740 });

        const body = el('div', { class: 'flex h-full w-full bg-background' });
        mockRect(body, { top: 81, left: 261, width: 1022, height: 738 });

        const sidebar = el('div', {
          'data-testid': 'settings-sidebar',
          class: 'w-60 shrink-0 overflow-y-auto bg-sidebar',
        });
        mockRect(sidebar, { top: 81, left: 261, width: 240, height: 738 });

        const sidebarSticky = el('div', { class: 'sticky top-0 z-10 bg-sidebar px-3 py-2' });
        sidebar.appendChild(sidebarSticky);

        const contentPane = el('div', { class: 'flex-1 overflow-y-auto p-6' });
        const inertDescendant = el('div', { 'data-base-ui-inert': 'true', class: 'settings-section' }, 'Appearance');
        const nestedInertChild = el('span', { 'data-base-ui-inert': '' }, 'Nested inert');
        inertDescendant.appendChild(nestedInertChild);
        contentPane.appendChild(inertDescendant);

        body.append(sidebar, contentPane);
        dialog.appendChild(body);
        centerWrapper.appendChild(dialog);
        portal.append(backdrop, centerWrapper);

        return { portal, backdrop, centerWrapper, dialog, body, sidebar, sidebarSticky, contentPane };
      };

      try {
        mountBaseWorkbench();
        const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
        const h = trackHarness({ config: activeCfg });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // 1. Mount Base UI Settings portal: stamps sibling backdrop AND Frame-0 phase="starting"
        const fx1 = buildBaseUiSettingsPortal();
        document.body.appendChild(fx1.portal);

        await flushMicrotasks(); // Frame 0 (0 rAFs)
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(
          fx1.backdrop.getAttribute('data-apogee-dialog-phase'),
          'Frame-0 sibling backdrop must stamp phase="starting" under precision motion'
        ).toBe('starting');
        expect(
          fx1.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
          'translucent oklab scrim at opacity:1 must not set --apogee-dialog-backdrop-opacity'
        ).toBe('');
        expect(fx1.centerWrapper.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
        expect(fx1.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(fx1.dialog.getAttribute('data-apogee-glass-role')).toBe('dialog');
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBe('starting');
        expect(fx1.body.getAttribute('data-apogee-settings-body')).toBe('1');
        expect(fx1.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
        expect(fx1.sidebar.getAttribute('data-apogee-settings-sidebar')).toBe('1');
        const plate1 = getOwnLeafPlate(fx1.dialog);
        expect(plate1).not.toBeNull();

        // Release Frame-0 starting on rAF -> clears sibling phase so opacity transitions 0 -> rest
        raf!.flushAll();
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(
          fx1.backdrop.getAttribute('data-apogee-dialog-phase'),
          'sibling starting phase must clear on rAF to run enter transition'
        ).toBeNull();

        // Settle open state
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();

        // 2. Path 1 close: remove data-open, add data-closed="" & data-ending-style="" on BOTH dialog and backdrop
        fx1.dialog.removeAttribute('data-open');
        fx1.dialog.setAttribute('data-closed', '');
        fx1.dialog.setAttribute('data-ending-style', '');
        fx1.backdrop.removeAttribute('data-open');
        fx1.backdrop.setAttribute('data-closed', '');
        fx1.backdrop.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();

        expect(fx1.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
        expect(getOwnLeafPlate(fx1.dialog)).toBe(plate1);
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
        expect(fx1.body.getAttribute('data-apogee-settings-body')).toBe('1');
        expect(fx1.body.style.getPropertyValue('--apogee-settings-radius')).toBe('23px');
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // 3. Mid-flight reopen: clears phase cleanly on backdrop and transitions dialog without rebuilding leaf-plate
        fx1.dialog.removeAttribute('data-ending-style');
        fx1.dialog.removeAttribute('data-closed');
        fx1.dialog.setAttribute('data-open', '');
        fx1.backdrop.removeAttribute('data-ending-style');
        fx1.backdrop.removeAttribute('data-closed');
        fx1.backdrop.setAttribute('data-open', '');
        await flushMicrotasks();

        expect(getOwnLeafPlate(fx1.dialog)).toBe(plate1);
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBe('entering');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();

        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();

        // 4. Path 1 close followed by unmount -> zero Apogee residue and zero double-exit ghost
        fx1.dialog.removeAttribute('data-open');
        fx1.dialog.setAttribute('data-closed', '');
        fx1.dialog.setAttribute('data-ending-style', '');
        fx1.backdrop.removeAttribute('data-open');
        fx1.backdrop.setAttribute('data-closed', '');
        fx1.backdrop.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(fx1.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
        expect(fx1.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        fx1.portal.remove();
        await flushMicrotasks();
        raf!.flushAll();
        expect(collectApogeeAttrsInSubtree(fx1.portal)).toEqual([]);
        expect(fx1.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')).toBe('');
        expect(fx1.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
        expect(getOwnLeafPlate(fx1.dialog)).toBeNull();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // 5. Path 2 clone sanitizer strips data-base-ui-inert from BOTH cloned dialog root AND descendants
        const fx2 = buildBaseUiSettingsPortal(true);
        document.body.appendChild(fx2.portal);
        await flushMicrotasks();
        expect(fx2.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('starting');
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fx2.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx2.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fx2.dialog.hasAttribute('data-base-ui-inert')).toBe(true);

        fx2.portal.remove();
        await flushMicrotasks();

        const ghost2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-ghost="1"]');
        const exitBd2 = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(ghost2, 'Path 2 Settings ghost must mount').not.toBeNull();
        expect(exitBd2, 'Path 2 exit backdrop must mount for scientific-notation oklab scrim').not.toBeNull();
        expect(
          ghost2!.hasAttribute('data-base-ui-inert'),
          'Path 2 clone sanitizer must strip data-base-ui-inert from cloned dialog root'
        ).toBe(false);
        expect(
          ghost2!.querySelector('[data-base-ui-inert]'),
          'Path 2 clone sanitizer must strip data-base-ui-inert from all cloned descendants'
        ).toBeNull();
        expect(collectApogeeAttrsInSubtree(fx2.portal)).toEqual([]);

        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // 6. Stage = none and ac.abort() leave zero Apogee residue on Base UI Settings portal & backdrop
        const fx3 = buildBaseUiSettingsPortal();
        document.body.appendChild(fx3.portal);
        await flushMicrotasks();
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(fx3.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx3.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

        const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        h.setConfig(noneCfg);
        themeOpticsPlugin.onConfig?.(noneCfg);
        raf!.flushAll();
        expect(collectApogeeAttrsInSubtree(fx3.backdrop)).toEqual([]);
        expect(
          collectApogeeAttrsInSubtree(fx3.portal).filter((a) => a.attr !== 'data-apogee-surface'),
          'Stage=none must clear all dialog/backdrop/glass/settings attributes while plugin remains mounted'
        ).toEqual([]);
        expect(fx3.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')).toBe('');
        expect(fx3.body.style.getPropertyValue('--apogee-settings-radius')).toBe('');
        expect(getOwnLeafPlate(fx3.dialog)).toBeNull();
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        // Restore stage -> re-stamps, enter Path 1 exiting -> ac.abort() clears synchronously with zero residue
        h.setConfig(activeCfg);
        themeOpticsPlugin.onConfig?.(activeCfg);
        raf!.flushAll();
        expect(fx3.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(fx3.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(fx3.dialog.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

        fx3.dialog.removeAttribute('data-open');
        fx3.dialog.setAttribute('data-closed', '');
        fx3.dialog.setAttribute('data-ending-style', '');
        fx3.backdrop.removeAttribute('data-open');
        fx3.backdrop.setAttribute('data-closed', '');
        fx3.backdrop.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(fx3.dialog.getAttribute('data-apogee-dialog-phase')).toBe('exiting');
        expect(fx3.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        ac.abort();
        expect(collectApogeeAttrsInSubtree(fx3.portal)).toEqual([]);
        expect(fx3.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')).toBe('');
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        raf!.flushAll();
        vi.advanceTimersByTime(2000);
        raf!.flushAll();
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });

    it('W3C CSS cascade invariants (raw + LightningCSS-minified theme.css) for zero-@keyframes [data-apogee-dialog-backdrop="sibling"]: enforces animation:none everywhere, starting (opacity:0, transition:none), rest/open/reopening (opacity:var(--apogee-dialog-backdrop-opacity,1) + 150ms/120ms), exiting (opacity:0, pointer-events:none, 165ms/120ms), and 0ms instant cancel on [data-instant], motion="off", and bare [data-closed]', () => {
      const { code } = lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      });
      const minified = Buffer.from(code).toString('utf8');

      const ruleSets = [
        ['raw', parseTopLevelCssRules(REAL_THEME_CSS)],
        ['minified', parseTopLevelCssRules(minified)],
      ] as const;

      const fmt = (
        map: Map<string, { value: string; selector: string; specificity: Specificity }>,
        prop: string
      ) => {
        const hit = map.get(prop);
        return hit ? `${hit.value} (via ${hit.selector} [${hit.specificity.join(',')}])` : '<unset>';
      };

      for (const [label, rules] of ruleSets) {
        const html = document.documentElement;
        html.setAttribute('data-apogee-active', '1');
        html.setAttribute('data-apogee-stage-active', '1');

        const evalSibling = (motion: 'precision' | 'reduced' | 'off', attrs: Record<string, string>) => {
          html.setAttribute('data-apogee-motion', motion);
          const node = el('div', { 'data-apogee-dialog-backdrop': 'sibling', ...attrs });
          document.body.appendChild(node);
          try {
            return resolveCascadedProps(rules, node);
          } finally {
            node.remove();
          }
        };

        // 1. Frame-0 starting ([data-apogee-dialog-phase="starting"], even alongside [data-open] / Base UI attrs):
        //    animation: none, opacity: 0, transition: none (0ms instant start before rAF clears phase)
        const startingStates: Array<[string, Record<string, string>]> = [
          ['starting bare', { 'data-apogee-dialog-phase': 'starting' }],
          ['starting [data-open]', { 'data-open': '', 'data-apogee-dialog-phase': 'starting' }],
          [
            'starting [data-open][data-starting-style]',
            { 'data-open': '', 'data-starting-style': '', 'data-apogee-dialog-phase': 'starting' },
          ],
          [
            'starting full Base UI Settings backdrop',
            {
              role: 'presentation',
              'data-modal-shell': '',
              'data-open': '',
              'data-base-ui-inert': '',
              'data-apogee-dialog-phase': 'starting',
            },
          ],
        ];
        for (const motion of ['precision', 'reduced'] as const) {
          for (const [desc, attrs] of startingStates) {
            const res = evalSibling(motion, attrs);
            expect(
              res.get('animation')?.value,
              `${label}: ${motion} sibling ${desc} must enforce animation:none (got ${fmt(res, 'animation')})`
            ).toBe('none');
            expect(
              res.get('opacity')?.value,
              `${label}: ${motion} sibling ${desc} must start at opacity:0 (got ${fmt(res, 'opacity')})`
            ).toBe('0');
            expect(
              res.get('transition-property')?.value,
              `${label}: ${motion} sibling ${desc} must set transition:none on Frame 0 (got ${fmt(res, 'transition-property')})`
            ).toBe('none');
          }
        }

        // 2. Rest / open / reopening ([data-open], [data-open][data-ending-style], [data-ending-style="false"]):
        //    strictly enforces animation: none AND opacity: var(--apogee-dialog-backdrop-opacity, 1),
        //    paired with opacity transition (150ms precision / 120ms reduced) and interactive pointer-events
        const restAndReopenStates: Array<[string, Record<string, string>]> = [
          ['rest bare', {}],
          ['rest [data-open]', { 'data-open': '' }],
          [
            'rest full Base UI Settings backdrop',
            {
              role: 'presentation',
              'data-modal-shell': '',
              'data-open': '',
              'data-base-ui-inert': '',
            },
          ],
          ['enter [data-open][data-starting-style]', { 'data-open': '', 'data-starting-style': '' }],
          ['reopening [data-open=""][data-ending-style]', { 'data-open': '', 'data-ending-style': '' }],
          ['reopening [data-open="true"][data-ending-style]', { 'data-open': 'true', 'data-ending-style': '' }],
          ['false ending [data-ending-style="false"]', { 'data-ending-style': 'false' }],
        ];

        for (const [desc, attrs] of restAndReopenStates) {
          const pRes = evalSibling('precision', attrs);
          expect(
            pRes.get('animation')?.value,
            `${label}: precision sibling ${desc} must enforce animation:none (got ${fmt(pRes, 'animation')})`
          ).toBe('none');
          expect(
            pRes.get('opacity')?.value,
            `${label}: precision sibling ${desc} must enforce opacity:var(--apogee-dialog-backdrop-opacity, 1) (got ${fmt(pRes, 'opacity')})`
          ).toMatch(/^var\(--apogee-dialog-backdrop-opacity\s*,\s*1\)$/);
          expect(
            pRes.get('pointer-events')?.value,
            `${label}: precision sibling ${desc} must NOT disable pointer-events while open`
          ).not.toBe('none');
          expect(
            pRes.get('transition-property')?.value,
            `${label}: precision sibling ${desc} must transition opacity (got ${fmt(pRes, 'transition-property')})`
          ).toBe('opacity');
          expect(
            pRes.get('transition-duration')?.value,
            `${label}: precision sibling ${desc} enter duration 150ms (got ${fmt(pRes, 'transition-duration')})`
          ).toMatch(/(?:^|,\s*)(?:150ms|0?\.15s)\b/);

          const rRes = evalSibling('reduced', attrs);
          expect(
            rRes.get('animation')?.value,
            `${label}: reduced sibling ${desc} must enforce animation:none (got ${fmt(rRes, 'animation')})`
          ).toBe('none');
          expect(
            rRes.get('opacity')?.value,
            `${label}: reduced sibling ${desc} must enforce opacity:var(--apogee-dialog-backdrop-opacity, 1) (got ${fmt(rRes, 'opacity')})`
          ).toMatch(/^var\(--apogee-dialog-backdrop-opacity\s*,\s*1\)$/);
          expect(
            rRes.get('pointer-events')?.value,
            `${label}: reduced sibling ${desc} must NOT disable pointer-events while open`
          ).not.toBe('none');
          expect(
            rRes.get('transition-property')?.value,
            `${label}: reduced sibling ${desc} must transition opacity (got ${fmt(rRes, 'transition-property')})`
          ).toBe('opacity');
          expect(
            rRes.get('transition-duration')?.value,
            `${label}: reduced sibling ${desc} enter duration 120ms (got ${fmt(rRes, 'transition-duration')})`
          ).toMatch(/--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/);
        }

        // 3. Exiting states: [data-ending-style] without truthy data-open, [data-ending-style][data-open="false"],
        //    and [data-apogee-dialog-phase="exiting"] (even if data-open lingers on the sibling while the dialog exits!)
        //    MUST enforce animation: none, opacity: 0, pointer-events: none, and 165ms (precision) / 120ms (reduced) opacity transition
        const exitingStates: Array<[string, Record<string, string>]> = [
          ['[data-ending-style] alone', { 'data-ending-style': '' }],
          ['[data-closed][data-ending-style]', { 'data-closed': '', 'data-ending-style': '' }],
          ['[data-open="false"][data-ending-style]', { 'data-open': 'false', 'data-ending-style': '' }],
          [
            '[data-open="false"][data-closed][data-ending-style]',
            { 'data-open': 'false', 'data-closed': '', 'data-ending-style': '' },
          ],
          ['[data-apogee-dialog-phase="exiting"]', { 'data-apogee-dialog-phase': 'exiting' }],
          [
            '[data-open][data-apogee-dialog-phase="exiting"] (dialog-only ending-style)',
            { 'data-open': '', 'data-apogee-dialog-phase': 'exiting' },
          ],
          [
            'full Base UI Settings backdrop exiting',
            {
              role: 'presentation',
              'data-modal-shell': '',
              'data-closed': '',
              'data-ending-style': '',
              'data-base-ui-inert': '',
              'data-apogee-dialog-phase': 'exiting',
            },
          ],
        ];

        for (const [desc, attrs] of exitingStates) {
          const pRes = evalSibling('precision', attrs);
          expect(
            pRes.get('animation')?.value,
            `${label}: precision sibling ${desc} must enforce animation:none (got ${fmt(pRes, 'animation')})`
          ).toBe('none');
          expect(
            pRes.get('opacity')?.value,
            `${label}: precision sibling ${desc} opacity:0 (got ${fmt(pRes, 'opacity')})`
          ).toBe('0');
          expect(
            pRes.get('pointer-events')?.value,
            `${label}: precision sibling ${desc} pointer-events:none (got ${fmt(pRes, 'pointer-events')})`
          ).toBe('none');
          expect(
            pRes.get('transition-property')?.value,
            `${label}: precision sibling ${desc} transition-property:opacity`
          ).toBe('opacity');
          expect(
            pRes.get('transition-duration')?.value,
            `${label}: precision sibling ${desc} 165ms (got ${fmt(pRes, 'transition-duration')})`
          ).toMatch(/--ap-dur-exit-panel\s*,\s*(?:165ms|0?\.165s)/);

          const rRes = evalSibling('reduced', attrs);
          expect(
            rRes.get('animation')?.value,
            `${label}: reduced sibling ${desc} must enforce animation:none (got ${fmt(rRes, 'animation')})`
          ).toBe('none');
          expect(
            rRes.get('opacity')?.value,
            `${label}: reduced sibling ${desc} opacity:0 (got ${fmt(rRes, 'opacity')})`
          ).toBe('0');
          expect(
            rRes.get('pointer-events')?.value,
            `${label}: reduced sibling ${desc} pointer-events:none (got ${fmt(rRes, 'pointer-events')})`
          ).toBe('none');
          expect(
            rRes.get('transition-property')?.value,
            `${label}: reduced sibling ${desc} transition-property:opacity`
          ).toBe('opacity');
          expect(
            rRes.get('transition-duration')?.value,
            `${label}: reduced sibling ${desc} 120ms (got ${fmt(rRes, 'transition-duration')})`
          ).toMatch(/--ap-dur-reduced-fade\s*,\s*(?:120ms|0?\.12s)/);
        }

        // 4. [data-instant], motion="off", and bare [data-closed] (without [data-ending-style] or phase="exiting"):
        //    MUST enforce animation: none AND transition: none (0ms instant cancel) across BOTH precision and reduced!
        const instantStates: Array<[string, Record<string, string>]> = [
          ['[data-instant] bare', { 'data-instant': '' }],
          ['[data-open][data-instant]', { 'data-open': '', 'data-instant': '' }],
          ['starting + [data-instant]', { 'data-apogee-dialog-phase': 'starting', 'data-instant': '' }],
          ['[data-ending-style][data-instant]', { 'data-ending-style': '', 'data-instant': '' }],
          [
            '[data-open="false"][data-closed][data-ending-style][data-instant]',
            { 'data-open': 'false', 'data-closed': '', 'data-ending-style': '', 'data-instant': '' },
          ],
          ['phase="exiting" + [data-instant]', { 'data-apogee-dialog-phase': 'exiting', 'data-instant': '' }],
          [
            '[data-ending-style] + phase="exiting" + [data-instant]',
            { 'data-ending-style': '', 'data-apogee-dialog-phase': 'exiting', 'data-instant': '' },
          ],
          ['bare [data-closed]', { 'data-closed': '' }],
          ['bare [data-open="false"][data-closed]', { 'data-open': 'false', 'data-closed': '' }],
          [
            'bare Base UI Settings [data-closed]',
            {
              role: 'presentation',
              'data-modal-shell': '',
              'data-closed': '',
              'data-base-ui-inert': '',
            },
          ],
        ];
        for (const motion of ['precision', 'reduced'] as const) {
          for (const [desc, attrs] of instantStates) {
            const res = evalSibling(motion, attrs);
            expect(
              res.get('animation')?.value,
              `${label}: ${motion} sibling ${desc} must enforce animation:none (got ${fmt(res, 'animation')})`
            ).toBe('none');
            expect(
              res.get('transition-property')?.value,
              `${label}: ${motion} sibling ${desc} must enforce transition:none (got ${fmt(res, 'transition-property')})`
            ).toBe('none');
          }
        }

        const motionOffStates: Array<[string, Record<string, string>]> = [
          ['rest bare', {}],
          ['rest [data-open]', { 'data-open': '' }],
          ['starting', { 'data-apogee-dialog-phase': 'starting' }],
          ['[data-ending-style]', { 'data-ending-style': '' }],
          ['[data-closed][data-ending-style]', { 'data-closed': '', 'data-ending-style': '' }],
          ['[data-open="false"][data-closed][data-ending-style]', { 'data-open': 'false', 'data-closed': '', 'data-ending-style': '' }],
          ['phase="exiting"', { 'data-apogee-dialog-phase': 'exiting' }],
          ['bare [data-closed]', { 'data-closed': '' }],
        ];
        for (const [desc, attrs] of motionOffStates) {
          const res = evalSibling('off', attrs);
          expect(
            res.get('animation')?.value,
            `${label}: motion=off sibling ${desc} must enforce animation:none (got ${fmt(res, 'animation')})`
          ).toBe('none');
          expect(
            res.get('transition-property')?.value,
            `${label}: motion=off sibling ${desc} must enforce transition:none (got ${fmt(res, 'transition-property')})`
          ).toBe('none');
        }
      }
    });

    it('preserves --apogee-dialog-backdrop-opacity on opaque-fill sub-1 sibling scrims (bg-black + opacity:0.5, animationName:"none") with zero residue on detach/Stage=none/ac.abort(), while NEVER pinning transient 0 or mid-animation opacity on translucent fills (oklab/rgba)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      const styleMap = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const dynamicStartingOpacity = new Set<Element>();
      const restoreStyles = stubComputedStyles((node) => {
        const entry = styleMap.get(node);
        if (!entry) return null;
        if (dynamicStartingOpacity.has(node) && node.getAttribute('data-apogee-dialog-phase') === 'starting') {
          // Simulate real Chromium CSS cascade: while phase="starting", computed opacity is 0!
          return { ...entry, opacity: '0' };
        }
        return entry;
      });

      const makeSiblingPortal = (
        id: string,
        backdropStyles: Partial<Record<keyof CSSStyleDeclaration, string>>,
        opts?: { className?: string; inlineOpacity?: string; simulateStartingCascade?: boolean }
      ) => {
        const portal = el('div', { 'data-base-ui-portal': '', 'data-portal-id': id });
        const backdrop = el('div', {
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
          'data-open': '',
          class: opts?.className ?? 'fixed inset-0',
        });
        backdrop.style.position = 'fixed';
        backdrop.style.inset = '0px';
        backdrop.style.zIndex = '60';
        if (opts?.inlineOpacity !== undefined) {
          backdrop.style.opacity = opts.inlineOpacity;
        }
        mockRect(backdrop, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(backdrop, {
          position: 'fixed',
          backgroundImage: 'none',
          backdropFilter: 'none',
          ...backdropStyles,
        });
        if (opts?.simulateStartingCascade) {
          dynamicStartingOpacity.add(backdrop);
        }

        const dialog = el('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'data-open': '',
          class: 'agy-dialog rounded-2xl',
        }, `Dialog ${id}`);
        dialog.style.borderRadius = '16px';
        mockRect(dialog, { top: 200, left: 500, width: 480, height: 220 });
        portal.append(backdrop, dialog);
        return { portal, backdrop, dialog };
      };

      try {
        mountBaseWorkbench();
        const activeCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
        const h = trackHarness({ config: activeCfg });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        // 1. Opaque bg-black (rgb(0, 0, 0)) + resting opacity: 0.5 + animationName: 'none':
        //    MUST preserve --apogee-dialog-backdrop-opacity: 0.5 even when Frame-0 starting drops computed opacity to 0!
        const opaqueFx = makeSiblingPortal(
          'opaque-half',
          {
            backgroundColor: 'rgb(0, 0, 0)',
            opacity: '0.5',
            animationName: 'none',
          },
          { className: 'fixed inset-0 bg-black opacity-50', inlineOpacity: '0.5', simulateStartingCascade: true }
        );
        document.body.appendChild(opaqueFx.portal);
        await flushMicrotasks(); // Frame 0 (0 rAFs)

        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('starting');
        const pinned0 = opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity').trim();
        expect(pinned0, 'opaque bg-black + opacity:0.5 must pin --apogee-dialog-backdrop-opacity on Frame 0').not.toBe('');
        expect(Number(pinned0)).toBeCloseTo(0.5, 4);

        // DOM mutation while STILL in Frame-0 starting (computed opacity = 0) must NOT clobber pinned 0.5!
        opaqueFx.dialog.appendChild(el('span', {}, 'hydrated'));
        await flushMicrotasks();
        expect(
          Number(opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')),
          'mid-starting mutation must not clobber pinned --apogee-dialog-backdrop-opacity to 0'
        ).toBeCloseTo(0.5, 4);

        // rAF clears starting -> --apogee-dialog-backdrop-opacity: 0.5 remains intact!
        raf!.flushAll();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(Number(opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.5, 4);

        // 1a. Detach via bare [data-closed] -> removes --apogee-dialog-backdrop-opacity cleanly while keeping host inline styles intact
        opaqueFx.dialog.removeAttribute('data-open');
        opaqueFx.dialog.setAttribute('data-closed', '');
        await flushMicrotasks();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(
          opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
          'bare [data-closed] detach must remove --apogee-dialog-backdrop-opacity'
        ).toBe('');
        expect(opaqueFx.backdrop.style.zIndex, 'host inline zIndex must remain untouched').toBe('60');
        expect(opaqueFx.backdrop.style.opacity, 'host inline opacity must remain untouched').toBe('0.5');

        // 1b. Reopen -> re-pins 0.5; Stage = none -> removes --apogee-dialog-backdrop-opacity cleanly
        opaqueFx.dialog.removeAttribute('data-closed');
        opaqueFx.dialog.setAttribute('data-open', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(Number(opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.5, 4);

        const noneCfg = makeDefaultConfig({ wallpaper: { source: { kind: 'none' } } });
        h.setConfig(noneCfg);
        themeOpticsPlugin.onConfig?.(noneCfg);
        raf!.flushAll();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
        expect(
          opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
          'Stage=none must remove --apogee-dialog-backdrop-opacity'
        ).toBe('');
        expect(getSharedSoftGlassRefCount(document)).toBe(0);

        // 1c. Restore stage -> re-pins 0.5; settle, then synchronous portal unmount ->
        //     host backdrop clears --apogee-dialog-backdrop-opacity cleanly while Path 2 exit backdrop preserves 0.5!
        h.setConfig(activeCfg);
        themeOpticsPlugin.onConfig?.(activeCfg);
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(Number(opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.5, 4);

        opaqueFx.portal.remove();
        await flushMicrotasks();
        expect(opaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
        expect(
          opaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
          'portal unmount detach must remove --apogee-dialog-backdrop-opacity'
        ).toBe('');
        const exitBdOpaque = document.querySelector<HTMLElement>('[data-apogee-dialog-exit-backdrop="1"]');
        expect(exitBdOpaque, 'Path 2 exit backdrop must still mount for opaque 0.5 scrim').not.toBeNull();
        expect(
          Number(exitBdOpaque!.style.getPropertyValue('--apogee-dialog-backdrop-opacity')),
          'Path 2 exit backdrop must inherit 0.5 opacity'
        ).toBeCloseTo(0.5, 4);
        raf!.flushAll();
        vi.advanceTimersByTime(600);
        raf!.flushAll();
        expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);

        // 1d. Opaque CSS Color 4 fills (rgb(0 0 0 / 1), oklab(0 0 0)) with sub-1 resting opacity: 0.45 also preserve --apogee-dialog-backdrop-opacity,
        //     and closing during unpainted Frame-0 starting clears everything with 0 ghosts!
        for (const [idx, color4] of ['rgb(0 0 0 / 1)', 'oklab(0 0 0)'].entries()) {
          const c4Fx = makeSiblingPortal(`opaque-c4-${idx}`, {
            backgroundColor: color4,
            opacity: '0.45',
            animationName: 'none',
          });
          document.body.appendChild(c4Fx.portal);
          await flushMicrotasks(); // Frame 0 (unpainted starting)
          expect(c4Fx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
          expect(c4Fx.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('starting');
          expect(
            Number(c4Fx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')),
            `${color4} + opacity:0.45 must pin --apogee-dialog-backdrop-opacity: 0.45`
          ).toBeCloseTo(0.45, 4);

          // Unmount immediately while still in unpainted Frame-0 starting -> 0 residue & 0 ghosts
          c4Fx.portal.remove();
          await flushMicrotasks();
          expect(c4Fx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
          expect(c4Fx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
          expect(c4Fx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')).toBe('');
          expect(document.querySelectorAll('[data-apogee-dialog-exit-layer="1"]')).toHaveLength(0);
          raf!.flushAll();
        }

        // 2. Negative contrasts: translucent fills & transient/mid-animation opacities MUST NOT pin bogus --apogee-dialog-backdrop-opacity!
        const negativeCases: Array<[string, Partial<Record<keyof CSSStyleDeclaration, string>>]> = [
          [
            'translucent oklab(0 0 0 / 0.3) mid-animation modalFadeIn opacity:0.2',
            { backgroundColor: 'oklab(0 0 0 / 0.3)', opacity: '0.2', animationName: 'modalFadeIn' },
          ],
          [
            'translucent oklab(0 0 0 / 0.3) animation-start modalFadeIn opacity:0',
            { backgroundColor: 'oklab(0 0 0 / 0.3)', opacity: '0', animationName: 'modalFadeIn' },
          ],
          [
            'translucent rgba(0, 0, 0, 0.3) mid-animation modalFadeIn opacity:0.25',
            { backgroundColor: 'rgba(0, 0, 0, 0.3)', opacity: '0.25', animationName: 'modalFadeIn' },
          ],
          [
            'translucent oklab(0 0 0 / 0.3) mid-transition animationName:none opacity:0.2',
            { backgroundColor: 'oklab(0 0 0 / 0.3)', opacity: '0.2', animationName: 'none' },
          ],
          [
            'translucent rgba(0, 0, 0, 0.3) mid-transition animationName:none opacity:0.35',
            { backgroundColor: 'rgba(0, 0, 0, 0.3)', opacity: '0.35', animationName: 'none' },
          ],
          [
            'opaque rgb(0, 0, 0) transient opacity:0 animationName:none',
            { backgroundColor: 'rgb(0, 0, 0)', opacity: '0', animationName: 'none' },
          ],
          [
            'opaque rgb(0, 0, 0) mid-animation modalFadeIn opacity:0.25',
            { backgroundColor: 'rgb(0, 0, 0)', opacity: '0.25', animationName: 'modalFadeIn' },
          ],
          [
            'opaque rgb(0, 0, 0) multi-list animationName:"none, modalFadeIn" opacity:0.25',
            { backgroundColor: 'rgb(0, 0, 0)', opacity: '0.25', animationName: 'none, modalFadeIn' },
          ],
          [
            'opaque rgb(0, 0, 0) resting opacity:1 animationName:none',
            { backgroundColor: 'rgb(0, 0, 0)', opacity: '1', animationName: 'none' },
          ],
        ];

        for (let i = 0; i < negativeCases.length; i += 1) {
          const [desc, styles] = negativeCases[i];
          const fx = makeSiblingPortal(`neg-${i}`, styles);
          document.body.appendChild(fx.portal);
          await flushMicrotasks();
          expect(fx.backdrop.getAttribute('data-apogee-dialog-backdrop'), `${desc}: stamped sibling`).toBe('sibling');
          expect(
            fx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
            `${desc}: MUST NOT pin bogus --apogee-dialog-backdrop-opacity on Frame 0`
          ).toBe('');
          raf!.flushAll();
          expect(
            fx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
            `${desc}: MUST NOT pin bogus --apogee-dialog-backdrop-opacity after rAF`
          ).toBe('');
          fx.dialog.setAttribute('data-closed', '');
          await flushMicrotasks();
          fx.portal.remove();
          await flushMicrotasks();
          raf!.flushAll();
        }

        // 3. ac.abort() teardown while opaque bg-black + opacity:0.5 scrim is mid-Path-1 exiting -> synchronous zero residue!
        const abortFx = makeSiblingPortal(
          'opaque-abort',
          {
            backgroundColor: 'rgb(0, 0, 0)',
            opacity: '0.5',
            animationName: 'none',
          },
          { className: 'fixed inset-0 bg-black opacity-50', inlineOpacity: '0.5' }
        );
        document.body.appendChild(abortFx.portal);
        await flushMicrotasks();
        raf!.flushAll();
        expect(abortFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(Number(abortFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'))).toBeCloseTo(0.5, 4);

        abortFx.dialog.removeAttribute('data-open');
        abortFx.dialog.setAttribute('data-closed', '');
        abortFx.dialog.setAttribute('data-ending-style', '');
        abortFx.backdrop.removeAttribute('data-open');
        abortFx.backdrop.setAttribute('data-closed', '');
        abortFx.backdrop.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(abortFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        ac.abort();
        expect(abortFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBeNull();
        expect(abortFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(
          abortFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity'),
          'ac.abort() must synchronously remove --apogee-dialog-backdrop-opacity'
        ).toBe('');
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });

    it('sibling backdrop mount respects all 3 MotionTiers: stamps starting -> clears on rAF in precision & reduced, skips starting (0ms instant mount) in motion="off" while still preserving opaque --apogee-dialog-backdrop-opacity', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const restoreCanvas = installMockCanvasContexts();
      const styleMap = new Map<Element, Partial<Record<keyof CSSStyleDeclaration, string>>>();
      const restoreStyles = stubComputedStyles((node) => styleMap.get(node) ?? null);

      const mountPortal = (
        id: string,
        backdropStyles: Partial<Record<keyof CSSStyleDeclaration, string>> = {
          position: 'fixed',
          backgroundColor: 'oklab(0 0 0 / 0.3)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '1',
          animationName: 'none',
        }
      ) => {
        const portal = el('div', { 'data-base-ui-portal': '', 'data-portal-id': id });
        const backdrop = el('div', {
          'data-testid': 'modal-backdrop',
          role: 'presentation',
          'data-modal-shell': '',
          'data-open': '',
          class: 'fixed inset-0',
        });
        backdrop.style.position = 'fixed';
        backdrop.style.inset = '0px';
        mockRect(backdrop, { top: 0, left: 0, width: 1600, height: 960 });
        styleMap.set(backdrop, backdropStyles);

        const dialog = el('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'data-open': '',
          class: 'agy-dialog rounded-2xl',
        }, `Motion ${id}`);
        dialog.style.borderRadius = '16px';
        mockRect(dialog, { top: 200, left: 500, width: 480, height: 220 });
        portal.append(backdrop, dialog);
        document.body.appendChild(portal);
        return { portal, backdrop, dialog };
      };

      try {
        mountBaseWorkbench();

        // 1. motion="off": mount MUST skip data-apogee-dialog-phase="starting" (0ms instant mount)
        const offCfg = makeDefaultConfig({ theme: { motion: 'off' } });
        const h = trackHarness({ config: offCfg });
        const ac = trackAc();
        themeOpticsPlugin.mount(h.ctx, ac.signal);
        raf!.flushAll();

        const offFx = mountPortal('off-translucent');
        await flushMicrotasks(); // Frame 0 (0 rAFs)
        expect(offFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(
          offFx.backdrop.getAttribute('data-apogee-dialog-phase'),
          'motion="off" mount MUST skip data-apogee-dialog-phase="starting" on sibling backdrop'
        ).toBeNull();
        expect(
          offFx.dialog.getAttribute('data-apogee-dialog-phase'),
          'motion="off" mount MUST skip data-apogee-dialog-phase="starting" on dialog'
        ).toBeNull();
        raf!.flushAll();
        expect(offFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(offFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        offFx.portal.remove();
        await flushMicrotasks();
        raf!.flushAll();

        // 1b. motion="off" with opaque bg-black + opacity:0.5 MUST still preserve --apogee-dialog-backdrop-opacity: 0.5
        //     (since theme.css sets opacity: var(--apogee-dialog-backdrop-opacity, 1) on all sibling backdrops!)
        const offOpaqueFx = mountPortal('off-opaque', {
          position: 'fixed',
          backgroundColor: 'rgb(0, 0, 0)',
          backgroundImage: 'none',
          backdropFilter: 'none',
          opacity: '0.5',
          animationName: 'none',
        });
        await flushMicrotasks();
        expect(offOpaqueFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(offOpaqueFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();
        expect(
          Number(offOpaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')),
          'motion="off" opaque bg-black + opacity:0.5 must still preserve --apogee-dialog-backdrop-opacity: 0.5'
        ).toBeCloseTo(0.5, 4);
        offOpaqueFx.portal.remove();
        await flushMicrotasks();
        expect(offOpaqueFx.backdrop.style.getPropertyValue('--apogee-dialog-backdrop-opacity')).toBe('');
        raf!.flushAll();

        // 2. motion="reduced": Frame 0 stamps starting -> rAF clears -> Path 1 close sets exiting -> reopen clears
        const reducedCfg = makeDefaultConfig({ theme: { motion: 'reduced' } });
        h.setConfig(reducedCfg);
        themeOpticsPlugin.onConfig?.(reducedCfg);
        raf!.flushAll();

        const redFx = mountPortal('reduced');
        await flushMicrotasks(); // Frame 0 (0 rAFs)
        expect(redFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(
          redFx.backdrop.getAttribute('data-apogee-dialog-phase'),
          'motion="reduced" Frame-0 mount must stamp phase="starting" on sibling backdrop'
        ).toBe('starting');
        raf!.flushAll();
        expect(
          redFx.backdrop.getAttribute('data-apogee-dialog-phase'),
          'motion="reduced" rAF must clear phase="starting" on sibling backdrop'
        ).toBeNull();

        redFx.dialog.removeAttribute('data-open');
        redFx.dialog.setAttribute('data-closed', '');
        redFx.dialog.setAttribute('data-ending-style', '');
        redFx.backdrop.removeAttribute('data-open');
        redFx.backdrop.setAttribute('data-closed', '');
        redFx.backdrop.setAttribute('data-ending-style', '');
        await flushMicrotasks();
        raf!.flushAll();
        expect(redFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('exiting');

        redFx.dialog.removeAttribute('data-ending-style');
        redFx.dialog.removeAttribute('data-closed');
        redFx.dialog.setAttribute('data-open', '');
        redFx.backdrop.removeAttribute('data-ending-style');
        redFx.backdrop.removeAttribute('data-closed');
        redFx.backdrop.setAttribute('data-open', '');
        await flushMicrotasks();
        expect(redFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBeNull();

        redFx.dialog.removeAttribute('data-open');
        redFx.dialog.setAttribute('data-closed', '');
        await flushMicrotasks();
        redFx.portal.remove();
        await flushMicrotasks();
        raf!.flushAll();

        // 3. Live downgrade from precision (mid-Frame-0 starting) -> motion="off" clears starting phase immediately
        const precCfg = makeDefaultConfig({ theme: { motion: 'precision' } });
        h.setConfig(precCfg);
        themeOpticsPlugin.onConfig?.(precCfg);
        raf!.flushAll();

        const liveFx = mountPortal('precision-to-off');
        await flushMicrotasks(); // Frame 0: starting
        expect(liveFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(liveFx.backdrop.getAttribute('data-apogee-dialog-phase')).toBe('starting');

        h.setConfig(offCfg);
        themeOpticsPlugin.onConfig?.(offCfg);
        raf!.flushAll();
        expect(liveFx.backdrop.getAttribute('data-apogee-dialog-backdrop')).toBe('sibling');
        expect(
          liveFx.backdrop.getAttribute('data-apogee-dialog-phase'),
          'live switch to motion="off" must clear Frame-0 starting phase'
        ).toBeNull();

        ac.abort();
        expect(collectAllApogeeAttributes()).toEqual([]);
        expect(getSharedSoftGlassRefCount(document)).toBe(0);
      } finally {
        restoreStyles();
        restoreCanvas();
      }
    });
  });
});
