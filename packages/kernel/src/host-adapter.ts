import type { SurfaceRole } from '@apogee/protocol';

/**
 * HostAdapter — Single Source of Truth for Antigravity DOM selectors.
 * Architectural invariant: NO other file in Apogee may query raw Antigravity
 * `data-testid` or host-specific class names.
 */

export type HostSlotId =
  | 'shell'
  | 'titleBar'
  | 'activityBar'
  | 'sidebar'
  | 'auxiliaryBar'
  | 'panel'
  | 'statusBar'
  | 'tabBar'
  | 'conversationViewport'
  | 'composer'
  | 'composerFooter'
  | 'modelMenuAnchor'
  | 'modalLayer'
  | 'swarmRoot'
  | 'swarmBoard'
  | 'swarmSidebar';

export type HostRoleQuery = 'cardSurface' | 'codeBlock' | 'messageBubble';

export interface HostDiagnostics {
  readonly surfaceRole: SurfaceRole;
  readonly colorScheme: 'dark' | 'light';
  readonly urlScheme: string;
  readonly foundSlots: readonly HostSlotId[];
  readonly missingSlots: readonly HostSlotId[];
  readonly sameOriginFrames: number;
  readonly crossOriginFrames: number;
  readonly detectedTokenPrefixes: readonly string[];
}

const tid = (id: string): string => `[data-testid="${id}"]`;
const OWNED = '[data-apogee-owned="1"]';

const SLOT_SELECTORS: Record<HostSlotId, string> = {
  shell: `.agy-shell,.agy-inset-shell,.monaco-workbench,${tid('workbench-shell')},#root>div`,
  titleBar: `${tid('title-menu-bar')},.part.titlebar,header[role="banner"]`,
  activityBar: `${tid('activity-bar')},.part.activitybar`,
  sidebar: `${tid('sidebar-split')},aside[data-testid*="sidebar"],.part.sidebar,nav[aria-label*="sidebar" i]`,
  auxiliaryBar: `${tid('auxiliary-bar')},.part.auxiliarybar`,
  panel: `${tid('bottom-panel')},.part.panel`,
  statusBar: `${tid('status-bar')},.part.statusbar,footer[role="contentinfo"]`,
  tabBar: `${tid('editor-tabs')},.tabs-and-actions-container,[role="tablist"]`,
  conversationViewport: `${tid('autoscroll-viewport')},${tid('conversation-view')},${tid('chat-viewport')},.part.editor`,
  composer: `${tid('agent-input-box')},.surface-composer-card,${tid('chat-composer')}`,
  composerFooter: `.agy-composer-footer,${tid('agent-input-box')} footer,${tid('composer-toolbar')}`,
  modelMenuAnchor: `${tid('model-selector-panel')},${tid('model-picker-trigger')}`,
  modalLayer: `${tid('modal-root')},.monaco-dialog-modal-block,[role="dialog"]`,
  swarmRoot: `${tid('swarm-root')},${tid('swarm-overview')},[data-swarm-view],#swarm-root`,
  swarmBoard: `${tid('swarm-board')},${tid('swarm-timeline')},${tid('swarm-messages')}`,
  swarmSidebar: `${tid('swarm-roster')},${tid('swarm-sidebar')}`,
};

const ROLE_SELECTORS: Record<HostRoleQuery, string> = {
  cardSurface: `${tid('message-card')},${tid('artifact-card')},${tid('tool-call-card')},${tid('swarm-card')},.surface-card`,
  codeBlock: `${tid('code-block')},.rendered-markdown pre,.monaco-editor`,
  messageBubble: `${tid('chat-message')},${tid('user-message')},${tid('assistant-message')}`,
};

const STREAM_SEL = `${tid('input-cancel-button')},${tid('status-loading-spinner')},${tid('stop-generation-button')}`;
const PROTECTED_SEL =
  'pre,code,textarea,input,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.rendered-markdown,.prose';
const CHROME_SLOTS: readonly HostSlotId[] = [
  'titleBar',
  'activityBar',
  'sidebar',
  'auxiliaryBar',
  'statusBar',
  'tabBar',
  'composerFooter',
];
const SWARM_SLOTS: readonly HostSlotId[] = ['swarmRoot', 'swarmSidebar', 'swarmBoard'];

export class HostAdapter {
  private readonly doc: Document;
  private readonly cache = new Map<HostSlotId, WeakRef<HTMLElement>>();

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const hit = this.cache.get(slot)?.deref();
    if (hit?.isConnected) return hit;

    for (const sel of SLOT_SELECTORS[slot].split(',')) {
      for (const el of this.doc.querySelectorAll<HTMLElement>(sel)) {
        if (!el.closest(OWNED)) {
          this.cache.set(slot, new WeakRef(el));
          return el;
        }
      }
    }
    this.cache.delete(slot);
    return null;
  }

  invalidateCache(): void {
    this.cache.clear();
  }

  queryAllRole(role: HostRoleQuery, root: ParentNode = this.doc): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(ROLE_SELECTORS[role])) {
      if (!el.closest(OWNED)) out.push(el);
    }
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
    for (const el of this.doc.querySelectorAll(STREAM_SEL)) {
      if (!el.closest(OWNED)) return true;
    }
    return false;
  }

  isProtectedContentNode(node: Node): boolean {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    return !el || el.closest(OWNED) !== null || el.closest(PROTECTED_SEL) !== null;
  }

  detectHostColorScheme(): 'dark' | 'light' {
    const h = this.doc.documentElement;
    const b = this.doc.body;
    if (h.classList.contains('dark') || h.dataset.theme === 'dark' || b?.classList.contains('vscode-dark')) {
      return 'dark';
    }
    if (h.classList.contains('light') || h.dataset.theme === 'light' || b?.classList.contains('vscode-light')) {
      return 'light';
    }
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  inspectDiagnostics(surfaceRole: SurfaceRole = 'primary'): HostDiagnostics {
    const foundSlots: HostSlotId[] = [];
    const missingSlots: HostSlotId[] = [];
    for (const id of Object.keys(SLOT_SELECTORS) as HostSlotId[]) {
      (this.getSlot(id) ? foundSlots : missingSlots).push(id);
    }

    let sameOriginFrames = 0;
    let crossOriginFrames = 0;
    for (const f of this.doc.querySelectorAll('iframe')) {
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
      const st = getComputedStyle(this.doc.documentElement);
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
      colorScheme: this.detectHostColorScheme(),
      urlScheme: location?.protocol || 'unknown:',
      foundSlots,
      missingSlots,
      sameOriginFrames,
      crossOriginFrames,
      detectedTokenPrefixes: Array.from(prefixes).sort(),
    };
  }
}
