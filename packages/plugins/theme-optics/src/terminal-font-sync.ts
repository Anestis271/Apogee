import type {
  HostTerminalHandle,
  HostTerminalProcess,
  HostXtermTerminal,
} from '@apogee/kernel';
import { buildTerminalFontStack } from './fonts-and-tokens';
import type { ThemeOpticsRuntime } from './runtime-context';

interface TrackedTerminalEntry {
  readonly deref: () => HostXtermTerminal | undefined;
  containerEl: HTMLElement;
  process: HostTerminalProcess;
  pendingRefit: boolean;
  rafId: number | null;
  resizeAc: AbortController | null;
}

export interface TerminalFontSyncController {
  scheduleTerminalFontSync(forceRemeasure?: boolean): void;
  hasPendingTerminalRefit(): boolean;
  restoreAllTrackedTerminalFonts(): void;
  syncCapabilitySnapshot(): void;
  bindExternalWatchers(): void;
}

/**
 * Seamless automatic system terminal font synchronization for live xterm.js instances
 * (side-panel terminal tabs + bottom terminal panels + split terminal panes).
 */
export function createTerminalFontSyncController(
  rt: ThemeOpticsRuntime
): TerminalFontSyncController {
  const { ctx, signal, doc } = rt;
  const originalTerminalFonts = new WeakMap<HostXtermTerminal, string>();
  const trackedByTerminal = new WeakMap<HostXtermTerminal, TrackedTerminalEntry>();
  const trackedTerminals = new Set<TrackedTerminalEntry>();
  const initialCaps = ctx.getCapabilities?.() ?? null;
  let lastCapsTerminalFont: string | null = initialCaps?.systemTerminalFont ?? null;
  let lastCapsPlatform: string | null = initialCaps?.platform ?? null;
  let terminalSyncQueued = false;
  let terminalSyncForceRemeasure = false;

  const cancelTrackedTerminalAsync = (entry: TrackedTerminalEntry) => {
    if (entry.rafId !== null) {
      const view = doc.defaultView ?? window;
      const caf = view.cancelAnimationFrame ?? cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(view, entry.rafId);
      }
      entry.rafId = null;
    }
    if (entry.resizeAc) {
      entry.resizeAc.abort();
      entry.resizeAc = null;
    }
  };

  const resolveActiveTerminalFontStack = (): string => {
    const caps = ctx.getCapabilities?.() ?? null;
    return buildTerminalFontStack(
      rt.latestCfg.typography.terminalFontFamily,
      caps?.systemTerminalFont,
      caps?.platform
    );
  };

  const proposeTerminalDimensions = (
    terminal: HostXtermTerminal,
    parentEl: HTMLElement,
    parentRect: DOMRect
  ): { cols: number; rows: number } | null => {
    const termEl = terminal.element;
    if (!termEl || !termEl.isConnected) return null;

    let cellW = 0;
    let cellH = 0;
    const coreCell = terminal._core?._renderService?.dimensions?.css?.cell;
    if (
      coreCell &&
      Number.isFinite(coreCell.width) &&
      coreCell.width > 0 &&
      Number.isFinite(coreCell.height) &&
      coreCell.height > 0
    ) {
      cellW = coreCell.width;
      cellH = coreCell.height;
    } else {
      const fallbackCell = ctx.host.measureTerminalScreenCellSize(terminal);
      if (fallbackCell) {
        cellW = fallbackCell.width;
        cellH = fallbackCell.height;
      }
    }
    if (!Number.isFinite(cellW) || cellW <= 0 || !Number.isFinite(cellH) || cellH <= 0) {
      return null;
    }

    const view = doc.defaultView ?? window;
    let padH = 0;
    let padV = 0;
    try {
      const parentCs = view.getComputedStyle(parentEl);
      const termCs = view.getComputedStyle(termEl);
      padH =
        (Number.parseFloat(parentCs.getPropertyValue('padding-left')) || 0) +
        (Number.parseFloat(parentCs.getPropertyValue('padding-right')) || 0) +
        (Number.parseFloat(termCs.getPropertyValue('padding-left')) || 0) +
        (Number.parseFloat(termCs.getPropertyValue('padding-right')) || 0);
      padV =
        (Number.parseFloat(parentCs.getPropertyValue('padding-top')) || 0) +
        (Number.parseFloat(parentCs.getPropertyValue('padding-bottom')) || 0) +
        (Number.parseFloat(termCs.getPropertyValue('padding-top')) || 0) +
        (Number.parseFloat(termCs.getPropertyValue('padding-bottom')) || 0);
    } catch {
      // Ignore restricted style reads.
    }

    const scrollback = terminal.options.scrollback;
    const rulerWidth = terminal.options.overviewRuler?.width;
    const scrollbarW =
      scrollback === 0
        ? 0
        : typeof rulerWidth === 'number' && Number.isFinite(rulerWidth) && rulerWidth > 0
          ? rulerWidth
          : 14;

    const availW = parentRect.width - padH - scrollbarW;
    const availH = parentRect.height - padV;
    if (!Number.isFinite(availW) || !Number.isFinite(availH)) return null;

    const cols = Math.max(2, Math.floor(availW / cellW));
    const rows = Math.max(1, Math.floor(availH / cellH));
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
    return { cols, rows };
  };

  const runGuardedTerminalRefit = (
    entry: TrackedTerminalEntry,
    terminal: HostXtermTerminal,
    allowPendingObserve: boolean
  ): void => {
    const termEl = terminal.element;
    const parentEl = termEl?.parentElement ?? null;
    if (!termEl || !termEl.isConnected || !parentEl || !parentEl.isConnected) {
      return;
    }

    let parentRect: DOMRect | null = null;
    try {
      parentRect = parentEl.getBoundingClientRect();
    } catch {
      parentRect = null;
    }

    const isVisible =
      parentEl.offsetParent !== null &&
      parentRect !== null &&
      Number.isFinite(parentRect.width) &&
      Number.isFinite(parentRect.height) &&
      parentRect.width >= 32 &&
      parentRect.height >= 24;

    if (!isVisible || !parentRect) {
      entry.pendingRefit = true;
      if (allowPendingObserve && !signal.aborted && !entry.resizeAc) {
        const ac = new AbortController();
        entry.resizeAc = ac;
        signal.addEventListener('abort', () => ac.abort(), { once: true });
        ctx.domHub.observeResize(
          parentEl,
          () => {
            if (signal.aborted || !entry.pendingRefit) return;
            const live = entry.deref();
            if (!live) {
              ac.abort();
              if (entry.resizeAc === ac) entry.resizeAc = null;
              return;
            }
            runGuardedTerminalRefit(entry, live, true);
          },
          ac.signal
        );
      }
      return;
    }

    entry.pendingRefit = false;
    if (entry.resizeAc) {
      entry.resizeAc.abort();
      entry.resizeAc = null;
    }

    const proposed = proposeTerminalDimensions(terminal, parentEl, parentRect);
    if (!proposed) return;
    if (proposed.cols === terminal.cols && proposed.rows === terminal.rows) return;

    try {
      terminal._core?._renderService?.clear?.();
    } catch {
      // Ignore internal render service errors.
    }
    try {
      terminal.resize(proposed.cols, proposed.rows);
    } catch {
      // Ignore disposed terminal resize errors.
    }
    try {
      entry.process.resize(proposed.cols, proposed.rows);
    } catch {
      // Ignore closed PTY process resize errors.
    }
  };

  const forceTerminalFontRemeasure = (terminal: HostXtermTerminal, resolvedStack: string) => {
    const measureFn = terminal._core?._charSizeService?.measure;
    if (typeof measureFn === 'function') {
      try {
        measureFn.call(terminal._core?._charSizeService);
      } catch {
        // Ignore internal char-size service errors.
      }
      try {
        terminal._core?._renderService?.handleCharSizeChanged?.();
      } catch {
        // Ignore internal render service errors.
      }
    } else {
      // Public-API fallback when `_core` is unavailable: nudge OptionsService via trailing space
      // so identical-value suppression (`rawOptions[k] !== next`) does not drop the re-measure.
      try {
        terminal.options.fontFamily = `${resolvedStack} `;
        terminal.options.fontFamily = resolvedStack;
      } catch {
        // Ignore disposed terminal option writes.
      }
    }
  };

  const syncTerminalFonts = (forceRemeasure: boolean) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary') return;

    // Prune GC'd or detached entries so disposed terminals never leak.
    for (const entry of Array.from(trackedTerminals)) {
      const live = entry.deref();
      if (!live || !entry.containerEl.isConnected) {
        cancelTrackedTerminalAsync(entry);
        trackedTerminals.delete(entry);
      }
    }

    const handles: HostTerminalHandle[] = ctx.host.collectTerminalHandles();
    if (handles.length === 0) return;

    const resolvedStack = resolveActiveTerminalFontStack();
    const view = doc.defaultView ?? window;
    const raf = view.requestAnimationFrame ?? requestAnimationFrame;

    for (const handle of handles) {
      const { terminal, process, containerEl } = handle;
      let entry = trackedByTerminal.get(terminal);
      const isNewlyTracked = !entry;

      if (!originalTerminalFonts.has(terminal)) {
        const orig =
          typeof terminal.options.fontFamily === 'string' && terminal.options.fontFamily.length > 0
            ? terminal.options.fontFamily
            : 'monospace';
        originalTerminalFonts.set(terminal, orig);
      }

      if (!entry) {
        const ref = typeof WeakRef === 'function' ? new WeakRef(terminal) : null;
        entry = {
          deref: () => (ref ? ref.deref() : terminal),
          containerEl,
          process,
          pendingRefit: false,
          rafId: null,
          resizeAc: null,
        };
        trackedByTerminal.set(terminal, entry);
        trackedTerminals.add(entry);
      } else {
        entry.containerEl = containerEl;
        entry.process = process;
      }

      const fontChanged = terminal.options.fontFamily !== resolvedStack;
      if (fontChanged) {
        try {
          terminal.options.fontFamily = resolvedStack;
        } catch {
          continue;
        }
        try {
          terminal.refresh(0, Math.max(0, terminal.rows - 1));
        } catch {
          // Ignore refresh failures on disposed terminals.
        }
      } else if (forceRemeasure) {
        forceTerminalFontRemeasure(terminal, resolvedStack);
        try {
          terminal.refresh(0, Math.max(0, terminal.rows - 1));
        } catch {
          // Ignore refresh failures on disposed terminals.
        }
      } else if (!entry.pendingRefit) {
        continue;
      }

      if (isNewlyTracked && typeof raf === 'function') {
        if (entry.rafId === null) {
          const targetEntry = entry;
          targetEntry.rafId = raf.call(view, () => {
            targetEntry.rafId = null;
            if (signal.aborted) return;
            const live = targetEntry.deref();
            if (!live || !targetEntry.containerEl.isConnected) return;
            runGuardedTerminalRefit(targetEntry, live, true);
          });
        }
      } else if (entry.rafId === null) {
        runGuardedTerminalRefit(entry, terminal, true);
      }
    }
  };

  const scheduleTerminalFontSync = (forceRemeasure = false) => {
    if (signal.aborted || ctx.surfaceRole !== 'primary') return;
    if (forceRemeasure) terminalSyncForceRemeasure = true;
    if (terminalSyncQueued) return;
    terminalSyncQueued = true;
    queueMicrotask(() => {
      const force = terminalSyncForceRemeasure;
      terminalSyncQueued = false;
      terminalSyncForceRemeasure = false;
      syncTerminalFonts(force);
    });
  };

  const hasPendingTerminalRefit = (): boolean => {
    for (const entry of trackedTerminals) {
      if (entry.pendingRefit) return true;
    }
    return false;
  };

  const restoreAllTrackedTerminalFonts = () => {
    terminalSyncQueued = false;
    terminalSyncForceRemeasure = false;
    for (const entry of Array.from(trackedTerminals)) {
      cancelTrackedTerminalAsync(entry);
      const terminal = entry.deref();
      if (terminal && entry.containerEl.isConnected) {
        const orig = originalTerminalFonts.get(terminal);
        if (typeof orig === 'string') {
          try {
            if (terminal.options.fontFamily !== orig) {
              terminal.options.fontFamily = orig;
            }
          } catch {
            // Ignore disposed terminal option writes.
          }
          try {
            terminal.refresh(0, Math.max(0, terminal.rows - 1));
          } catch {
            // Ignore refresh errors on teardown.
          }
          runGuardedTerminalRefit(entry, terminal, false);
        }
      }
    }
    trackedTerminals.clear();
  };

  const syncCapabilitySnapshot = () => {
    const caps = ctx.getCapabilities?.() ?? null;
    lastCapsTerminalFont = caps?.systemTerminalFont ?? null;
    lastCapsPlatform = caps?.platform ?? null;
  };

  const bindExternalWatchers = () => {
    if (ctx.surfaceRole !== 'primary') return;
    if (typeof ctx.onStateChange === 'function') {
      ctx.onStateChange(() => {
        if (signal.aborted) return;
        const caps = ctx.getCapabilities?.() ?? null;
        const nextSysFont = caps?.systemTerminalFont ?? null;
        const nextPlat = caps?.platform ?? null;
        if (nextSysFont !== lastCapsTerminalFont || nextPlat !== lastCapsPlatform) {
          lastCapsTerminalFont = nextSysFont;
          lastCapsPlatform = nextPlat;
          scheduleTerminalFontSync(false);
        }
      }, signal);
    }

    if (typeof ctx.onFontSyncStatus === 'function') {
      ctx.onFontSyncStatus((syncState) => {
        if (signal.aborted || syncState.phase !== 'completed') return;
        if (!rt.latestCfg.typography.useLocalFonts) return;
        void Promise.resolve(ctx.fontLoader.loadAll()).then((loaded) => {
          if (!signal.aborted && Array.isArray(loaded) && loaded.length > 0) {
            scheduleTerminalFontSync(true);
          }
        });
      }, signal);
    }

    const fontSet = doc.fonts;
    if (fontSet) {
      if (typeof fontSet.addEventListener === 'function') {
        try {
          fontSet.addEventListener(
            'loadingdone',
            () => {
              if (!signal.aborted) {
                scheduleTerminalFontSync(true);
              }
            },
            { signal }
          );
        } catch {
          // Ignore environments where FontFaceSet lacks EventTarget listener options.
        }
      }
      if (fontSet.ready && typeof fontSet.ready.then === 'function') {
        void fontSet.ready.then(() => {
          if (!signal.aborted) {
            scheduleTerminalFontSync(true);
          }
        });
      }
    }
  };

  return {
    scheduleTerminalFontSync,
    hasPendingTerminalRefit,
    restoreAllTrackedTerminalFonts,
    syncCapabilitySnapshot,
    bindExternalWatchers,
  };
}
