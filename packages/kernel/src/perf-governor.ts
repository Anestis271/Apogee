import type { ActivityState } from '@apogee/protocol';
import type { HostAdapter } from './host-adapter';

type ActivityListener = (state: ActivityState) => void;

export interface PerfGovernorOptions {
  /**
   * Whether to poll `host.isStreamingActive()` on the 350ms cadence.
   * Defaults to `true` for primary workbench windows; set `false` for `sub-panel` surfaces
   * while preserving `hidden` / `blurred` focus tracking.
   */
  readonly pollStreaming?: boolean;
}

const SCROLL_HYSTERESIS_MS = 260;
const TYPING_HYSTERESIS_MS = 320;
const IDLE_TIMEOUT_MS = 5000;
const STREAM_POLL_MS = 350;

/**
 * Matches a native OS foreground window title against `document.title`, accounting for
 * Electron/Antigravity's ellipsis truncation (e.g. `"WebGL2 vs WebGPU Comparis..."` matching
 * `"WebGL2 vs WebGPU Comparison - Apogee - Antigravity"`).
 */
export function matchesHostWindowTitle(
  foregroundTitle: string | null | undefined,
  docTitle: string | null | undefined
): boolean {
  const fg = (foregroundTitle ?? '').trim();
  const doc = (docTitle ?? '').trim();
  if (!fg || !doc) return true;
  if (fg === doc) return true;

  const stripEllipsis = (raw: string): string | null => {
    if (raw.endsWith('...')) return raw.slice(0, -3).trim();
    if (raw.endsWith('\u2026')) return raw.slice(0, -1).trim();
    return null;
  };

  const fgPrefix = stripEllipsis(fg);
  if (fgPrefix && fgPrefix.length >= 4 && doc.startsWith(fgPrefix)) {
    return true;
  }
  const docPrefix = stripEllipsis(doc);
  if (docPrefix && docPrefix.length >= 4 && fg.startsWith(docPrefix)) {
    return true;
  }
  return false;
}

/**
 * PerfGovernor — Explicit Activity FSM controlling frame budgets across all plugins
 * and relaying suspend/resume signals to out-of-process Rust workers (`apogee-wallpaper`).
 */
export class PerfGovernor {
  private current: ActivityState = 'active';
  private scrolling = false;
  private typing = false;
  private streaming = false;
  private blurred = false;
  private hidden = false;
  private idle = false;
  private hostProcessFocused: boolean | null = null;
  private hostForegroundTitle: string | null = null;

  private scrollTimer = 0;
  private typingTimer = 0;
  private idleTimer = 0;
  private streamTimer = 0;
  private blurVerifyTimer = 0;

  private readonly listeners = new Set<ActivityListener>();
  private readonly controller = new AbortController();
  private readonly host: HostAdapter;
  private readonly pollStreaming: boolean;

  constructor(host: HostAdapter, options?: PerfGovernorOptions) {
    this.host = host;
    this.pollStreaming = options?.pollStreaming !== false;
    this.hidden = document.hidden;
    this.blurred = !this.hasDocumentFocus(true);
    this.attachListeners();
    this.recompute();
  }

  get state(): ActivityState {
    return this.current;
  }

  shouldSuspendAmbient(): boolean {
    return (
      this.current === 'scrolling' ||
      this.current === 'streaming' ||
      this.current === 'blurred' ||
      this.current === 'hidden'
    );
  }

  /**
   * Feeds OS-level foreground host window focus telemetry from `apogee-daemon`.
   * Used exclusively to avoid false `blurred` suspension when the user clicks inside a sibling
   * Electron `WebContentsView` (e.g. Antigravity's Built-in Browser) inside the same OS window.
   */
  setHostFocus(focused: boolean | null, foregroundTitle?: string | null): void {
    if (this.controller.signal.aborted) return;
    if (focused === null) {
      this.hostProcessFocused = null;
      this.hostForegroundTitle = null;
    } else {
      this.hostProcessFocused = Boolean(focused);
      this.hostForegroundTitle = focused ? foregroundTitle?.trim() || null : null;
    }
    this.syncFocusState(false);
  }

  subscribe(fn: ActivityListener, signal?: AbortSignal): () => void {
    if (this.controller.signal.aborted || signal?.aborted) {
      return () => {};
    }
    this.listeners.add(fn);
    const unsub = () => {
      signal?.removeEventListener('abort', unsub);
      this.listeners.delete(fn);
    };
    signal?.addEventListener('abort', unsub, { once: true });
    try {
      fn(this.current);
    } finally {
      if (this.controller.signal.aborted || signal?.aborted) {
        unsub();
      }
    }
    return unsub;
  }

  private hasDocumentFocus(fallbackFocused: boolean): boolean {
    if (typeof document.hasFocus === 'function') {
      try {
        return Boolean(document.hasFocus());
      } catch {
        return fallbackFocused;
      }
    }
    return fallbackFocused;
  }

  private isHostWindowForeground(): boolean {
    if (this.hostProcessFocused !== true) return false;
    return matchesHostWindowTitle(this.hostForegroundTitle, document.title);
  }

  private isHostOwnedSurfaceFocused(fallbackFocused: boolean): boolean {
    if (this.hidden) return false;
    // Covers both direct primary document focus AND embedded child iframes (e.g. Swarm UI
    // cross-origin OOPIF), where `window.blur` fires even though `document.hasFocus()` stays true.
    if (this.hasDocumentFocus(fallbackFocused)) return true;
    // Sibling Electron `WebContentsView` (Built-in Browser) clears primary `document.hasFocus()`
    // while Antigravity remains the active foreground OS window.
    if (this.host.hasActiveBrowserHole() && this.isHostWindowForeground()) {
      return true;
    }
    return false;
  }

  private syncFocusState(fromBlurEvent = false, deferRecompute = false): void {
    if (this.controller.signal.aborted) return;
    const fallbackFocused = fromBlurEvent ? false : !this.blurred;
    const nextBlurred = this.hidden ? true : !this.isHostOwnedSurfaceFocused(fallbackFocused);
    const wasBlurred = this.blurred;
    this.blurred = nextBlurred;
    if (wasBlurred && !nextBlurred && !fromBlurEvent) {
      this.bumpIdle();
    }
    if (!deferRecompute) {
      this.recompute();
    }
  }

  private attachListeners(): void {
    const { signal } = this.controller;
    const passiveCap: AddEventListenerOptions = { capture: true, passive: true, signal };

    const onScroll = () => {
      this.scrolling = true;
      this.bumpIdle();
      clearTimeout(this.scrollTimer);
      this.scrollTimer = window.setTimeout(() => {
        this.scrolling = false;
        this.recompute();
      }, SCROLL_HYSTERESIS_MS);
      this.recompute();
    };

    const onKey = () => {
      this.typing = true;
      this.bumpIdle();
      clearTimeout(this.typingTimer);
      this.typingTimer = window.setTimeout(() => {
        this.typing = false;
        this.recompute();
      }, TYPING_HYSTERESIS_MS);
      this.recompute();
    };

    const onPointer = () => {
      if (this.blurred && !this.hidden && this.isHostOwnedSurfaceFocused(false)) {
        this.blurred = false;
      }
      this.bumpIdle();
      this.recompute();
    };

    window.addEventListener('wheel', onScroll, passiveCap);
    window.addEventListener('scroll', onScroll, passiveCap);
    window.addEventListener('keydown', onKey, passiveCap);
    window.addEventListener('pointermove', onPointer, passiveCap);
    window.addEventListener('pointerdown', onPointer, passiveCap);

    window.addEventListener(
      'blur',
      () => {
        // Do NOT blindly set `this.blurred = true`: clicking inside an embedded `<iframe>`
        // (Swarm UI / artifact view) fires `window.blur` while `document.hasFocus()` remains `true`.
        this.syncFocusState(true);
        clearTimeout(this.blurVerifyTimer);
        this.blurVerifyTimer = window.setTimeout(() => {
          this.blurVerifyTimer = 0;
          this.syncFocusState(true);
        }, 0);
      },
      { signal }
    );
    window.addEventListener(
      'focus',
      () => {
        clearTimeout(this.blurVerifyTimer);
        this.blurVerifyTimer = 0;
        this.blurred = false;
        this.bumpIdle();
        this.recompute();
      },
      { signal }
    );
    document.addEventListener(
      'visibilitychange',
      () => {
        this.hidden = document.hidden;
        this.syncFocusState(false);
      },
      { signal }
    );

    if (this.pollStreaming) {
      this.streamTimer = window.setInterval(() => {
        // Reconcile `document.hasFocus()` FIRST so OS Alt-Tab out of or straight back into an
        // embedded `<iframe>` updates `blurred` before polling, and hidden/blurred surfaces
        // skip `isStreamingActive()` DOM scans completely.
        this.syncFocusState(false, true);
        if (this.hidden || this.blurred) {
          this.streaming = false;
        } else {
          this.streaming = this.host.isStreamingActive();
        }
        this.recompute();
      }, STREAM_POLL_MS);
    }

    this.bumpIdle();
  }

  private bumpIdle(): void {
    this.idle = false;
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      this.idle = true;
      this.recompute();
    }, IDLE_TIMEOUT_MS);
  }

  private recompute(): void {
    let next: ActivityState;
    if (this.hidden) next = 'hidden';
    else if (this.blurred) next = 'blurred';
    else if (this.streaming) next = 'streaming';
    else if (this.scrolling) next = 'scrolling';
    else if (this.typing) next = 'typing';
    else if (this.idle) next = 'idle';
    else next = 'active';

    if (next === this.current) return;
    this.current = next;
    for (const fn of this.listeners) {
      try {
        fn(next);
      } catch (err) {
        console.error('[Apogee/PerfGovernor] listener error:', err);
      }
    }
  }

  dispose(): void {
    this.controller.abort();
    clearTimeout(this.scrollTimer);
    clearTimeout(this.typingTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.blurVerifyTimer);
    clearInterval(this.streamTimer);
    this.listeners.clear();
  }
}
