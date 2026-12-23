import type { BoxRect } from '../dom-hub';
import { queryAllIsolated, runIsolated, safeRect } from './color-utils';
import type { HostAdapterContext } from './context';
import {
  AGENT_RESPONSE_SEL,
  AGENT_RESPONSE_STRUCTURAL_SEL,
  BROWSER_HOLE_ACTIVE_SEL,
  BROWSER_OCCLUDER_ATTR,
  COMMENT_SURFACE_SEL,
  OWNED,
  POPUP_MUTATION_ATTRS,
  STREAMING_TEXT_SEL,
  TERMINAL_ACTIVE_SEL,
  TERMINAL_ANY_SEL,
  TERMINAL_SCREEN_SEL,
} from './selectors';
import type { HostTerminalHandle, HostTerminalProcess, HostXtermTerminal } from './types';

export function collectBrowserHoleElements(ctx: HostAdapterContext): HTMLElement[] {
  const candidates: HTMLElement[] = [];
  queryAllIsolated(ctx, ctx.doc, BROWSER_HOLE_ACTIVE_SEL, (el) => {
    if (el.closest(OWNED)) return;
    if (!ctx.isVisibleInTree(el)) return;
    candidates.push(el);
  });
  if (candidates.length <= 1) return candidates;
  return candidates.filter(
    (el) => !candidates.some((other) => other !== el && other.contains(el))
  );
}

export function collectBrowserHoleRects(ctx: HostAdapterContext): BoxRect[] {
  const rects: BoxRect[] = [];
  for (const el of ctx.collectBrowserHoleElements()) {
    const rect = safeRect(el);
    if (rect && rect.width >= 8 && rect.height >= 8) {
      rects.push(rect);
    }
  }
  return rects;
}

export function hasActiveBrowserHole(ctx: HostAdapterContext): boolean {
  if (ctx.doc.body?.getAttribute('data-has-browser-hole') === 'true') {
    return true;
  }
  return ctx.collectBrowserHoleElements().length > 0;
}

export function setBrowserOccluder(
  el: HTMLElement | null | undefined,
  active: boolean
): void {
  if (!el) return;
  if (active) {
    if (el.getAttribute(BROWSER_OCCLUDER_ATTR) !== 'true') {
      el.setAttribute(BROWSER_OCCLUDER_ATTR, 'true');
    }
  } else if (el.hasAttribute(BROWSER_OCCLUDER_ATTR)) {
    el.removeAttribute(BROWSER_OCCLUDER_ATTR);
  }
}

export function collectTerminalHandles(ctx: HostAdapterContext): HostTerminalHandle[] {
  const out: HostTerminalHandle[] = [];
  const seenTerminals = new Set<HostXtermTerminal>();
  const viewElCtor = ctx.doc.defaultView?.HTMLElement ?? HTMLElement;

  const isXtermTerminal = (val: unknown, containerEl: HTMLElement): val is HostXtermTerminal => {
    if (!val || typeof val !== 'object') return false;
    const t = val as Record<string, unknown>;
    if (
      typeof t.open !== 'function' ||
      typeof t.resize !== 'function' ||
      typeof t.refresh !== 'function' ||
      typeof t.dispose !== 'function'
    ) {
      return false;
    }
    if (typeof t.cols !== 'number' || typeof t.rows !== 'number') return false;
    if (!t.options || typeof t.options !== 'object' || !('fontFamily' in t.options)) {
      return false;
    }
    const termEl = t.element;
    if (!(termEl instanceof viewElCtor || termEl instanceof HTMLElement)) {
      return false;
    }
    return containerEl.contains(termEl);
  };

  queryAllIsolated(ctx, ctx.doc, TERMINAL_ACTIVE_SEL, (el) => {
    if (!el.isConnected || el.closest(OWNED)) return;
    const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    if (!fiberKey) return;

    let fiber: Record<string, unknown> | null =
      ((el as unknown as Record<string, unknown>)[fiberKey] as Record<string, unknown> | null) ??
      null;
    let componentFiber: Record<string, unknown> | null = null;
    let processObj: HostTerminalProcess | null = null;

    for (let hop = 0; hop <= 6 && fiber && typeof fiber === 'object'; hop += 1) {
      const props = fiber.memoizedProps as Record<string, unknown> | null | undefined;
      const proc = props?.process as Record<string, unknown> | null | undefined;
      if (proc && typeof proc === 'object' && typeof proc.resize === 'function') {
        componentFiber = fiber;
        processObj = proc as unknown as HostTerminalProcess;
        break;
      }
      const next = fiber.return;
      fiber = next && typeof next === 'object' ? (next as Record<string, unknown>) : null;
    }
    if (!componentFiber || !processObj) return;

    let hookNode: Record<string, unknown> | null =
      (componentFiber.memoizedState as Record<string, unknown> | null | undefined) ?? null;
    const visitedHooks = new Set<object>();
    let matchedTerminal: HostXtermTerminal | null = null;

    for (let i = 0; i < 40 && hookNode && typeof hookNode === 'object'; i += 1) {
      if (visitedHooks.has(hookNode)) break;
      visitedHooks.add(hookNode);
      const stateVal = hookNode.memoizedState;
      if (isXtermTerminal(stateVal, el)) {
        matchedTerminal = stateVal;
        break;
      }
      if (stateVal && typeof stateVal === 'object' && 'current' in stateVal) {
        const curVal = (stateVal as { current?: unknown }).current;
        if (isXtermTerminal(curVal, el)) {
          matchedTerminal = curVal;
          break;
        }
      }
      const nextHook = hookNode.next;
      hookNode =
        nextHook && typeof nextHook === 'object' ? (nextHook as Record<string, unknown>) : null;
    }

    if (!matchedTerminal || seenTerminals.has(matchedTerminal)) return;
    seenTerminals.add(matchedTerminal);
    out.push({
      containerEl: el,
      terminal: matchedTerminal,
      process: processObj,
    });
  });

  return out;
}

export function measureTerminalScreenCellSize(
  terminal: HostXtermTerminal
): { width: number; height: number } | null {
  const termEl = terminal.element;
  if (!termEl || !termEl.isConnected) return null;
  if (!Number.isFinite(terminal.cols) || terminal.cols <= 0) return null;
  if (!Number.isFinite(terminal.rows) || terminal.rows <= 0) return null;
  try {
    const screenEl = termEl.querySelector<HTMLElement>(TERMINAL_SCREEN_SEL);
    if (!screenEl) return null;
    const rect = safeRect(screenEl);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const width = rect.width / terminal.cols;
    const height = rect.height / terminal.rows;
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      return null;
    }
    return { width, height };
  } catch {
    return null;
  }
}

export function hasTerminalMutation(
  ctx: HostAdapterContext,
  records: readonly MutationRecord[]
): boolean {
  for (let r = 0; r < records.length; r += 1) {
    let found = false;
    runIsolated(ctx, () => {
      const rec = records[r];
      if (!rec || rec.type !== 'childList' || rec.addedNodes.length === 0) return;
      for (let i = 0; i < rec.addedNodes.length; i += 1) {
        runIsolated(ctx, () => {
          const node = rec.addedNodes[i];
          if (!(node instanceof Element)) return;
          if (node.getAttribute('data-apogee-owned') === '1') return;
          if (node.matches(TERMINAL_ANY_SEL) || node.querySelector(TERMINAL_ANY_SEL) !== null) {
            found = true;
          }
        });
        if (found) return;
      }
    });
    if (found) return true;
  }
  return false;
}

export function isStreamingTextMutationTarget(node: Node | null): boolean {
  if (!node) return false;
  const el = node instanceof HTMLElement ? node : node.parentElement;
  if (!el) return false;
  return el.closest(STREAMING_TEXT_SEL) !== null;
}

export function isIgnorableStreamingMutationRecord(
  ctx: HostAdapterContext,
  rec: MutationRecord | null | undefined
): boolean {
  if (!rec) return false;
  const isStreamingTarget = ctx.isStreamingTextMutationTarget(rec.target);
  if (rec.type !== 'childList') {
    if (
      isStreamingTarget &&
      rec.type === 'attributes' &&
      rec.attributeName &&
      POPUP_MUTATION_ATTRS.has(rec.attributeName) &&
      rec.target instanceof Element &&
      (rec.target.matches(COMMENT_SURFACE_SEL) ||
        rec.target.closest(COMMENT_SURFACE_SEL) !== null)
    ) {
      return false;
    }
    return isStreamingTarget;
  }
  const targetEl =
    rec.target instanceof HTMLElement ? rec.target : (rec.target?.parentElement ?? null);
  if (!isStreamingTarget && (!targetEl || targetEl.closest(AGENT_RESPONSE_SEL) === null)) {
    return false;
  }
  const hasStructuralNode = (nodes: NodeList | readonly Node[] | null | undefined): boolean => {
    if (!nodes || typeof nodes.length !== 'number') return false;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!(node instanceof Element)) continue;
      if (
        node.matches(AGENT_RESPONSE_STRUCTURAL_SEL) ||
        node.querySelector(AGENT_RESPONSE_STRUCTURAL_SEL) !== null
      ) {
        return true;
      }
    }
    return false;
  };
  return !hasStructuralNode(rec.addedNodes) && !hasStructuralNode(rec.removedNodes);
}
