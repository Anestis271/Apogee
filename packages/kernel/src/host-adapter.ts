/**
 * HostAdapter — Single Source of Truth for Antigravity DOM selectors.
 *
 * Architectural invariant: NO other file in Apogee may query raw Antigravity
 * `data-testid` or host-specific class names. When Antigravity ships a DOM update,
 * ONLY this file needs updating.
 */

export type HostSlotId =
  | 'shell'
  | 'sidebar'
  | 'conversationViewport'
  | 'composer'
  | 'composerFooter'
  | 'modelMenuAnchor'
  | 'titleBar';

const SLOT_SELECTORS: Record<HostSlotId, readonly string[]> = {
  shell: ['.agy-shell', '.agy-inset-shell', '#root > div'],
  sidebar: ['[data-testid="sidebar-split"]', 'aside[data-testid*="sidebar"]', 'nav[aria-label*="sidebar" i]'],
  conversationViewport: ['[data-testid="autoscroll-viewport"]', '[data-testid="conversation-view"]'],
  composer: ['[data-testid="agent-input-box"]', '.surface-composer-card'],
  composerFooter: ['.agy-composer-footer', '[data-testid="agent-input-box"] footer'],
  modelMenuAnchor: ['[data-testid="model-selector-panel"]'],
  titleBar: ['[data-testid="title-menu-bar"]'],
};

const STREAMING_SELECTORS = [
  '[data-testid="input-cancel-button"]',
  '[data-testid="status-loading-spinner"]',
] as const;

const PROTECTED_CHAT_CONTENT_SELECTOR =
  'pre, code, textarea, input, [contenteditable="true"], .monaco-editor, .rendered-markdown, .prose';

export class HostAdapter {
  private readonly doc: Document;
  private readonly slotCache = new Map<HostSlotId, WeakRef<HTMLElement>>();

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const cached = this.slotCache.get(slot)?.deref();
    if (cached && cached.isConnected) return cached;

    for (const selector of SLOT_SELECTORS[slot]) {
      const el = this.doc.querySelector<HTMLElement>(selector);
      if (el) {
        this.slotCache.set(slot, new WeakRef(el));
        return el;
      }
    }
    this.slotCache.delete(slot);
    return null;
  }

  /** Detect whether Antigravity is currently streaming tokens or running an agent turn. */
  isStreamingActive(): boolean {
    for (const sel of STREAMING_SELECTORS) {
      if (this.doc.querySelector(sel) !== null) return true;
    }
    return false;
  }

  /** Used by `host-i18n` to physically skip conversation content, code blocks, and inputs. */
  isProtectedContentNode(node: Node): boolean {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    if (!el) return true;
    if (el.closest('[data-apogee-owned="1"]')) return true;
    return el.closest(PROTECTED_CHAT_CONTENT_SELECTOR) !== null;
  }

  /** Resolve host color scheme preference (`dark` | `light`). */
  detectHostColorScheme(): 'dark' | 'light' {
    const html = this.doc.documentElement;
    if (html.classList.contains('dark') || html.dataset.theme === 'dark') return 'dark';
    if (html.classList.contains('light') || html.dataset.theme === 'light') return 'light';
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
}
