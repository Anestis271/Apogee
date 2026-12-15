import type { ActivityState } from '@apogee/protocol';
import type { HostAdapter } from './host-adapter';

type ActivityListener = (state: ActivityState) => void;

const SCROLL_HYSTERESIS_MS = 260;
const TYPING_HYSTERESIS_MS = 320;
const IDLE_TIMEOUT_MS = 5000;
const STREAM_POLL_MS = 350;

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

  private scrollTimer = 0;
  private typingTimer = 0;
  private idleTimer = 0;
  private streamTimer = 0;

  private readonly listeners = new Set<ActivityListener>();
  private readonly controller = new AbortController();
  private readonly host: HostAdapter;

  constructor(host: HostAdapter) {
    this.host = host;
    this.hidden = document.hidden;
    this.blurred = typeof document.hasFocus === 'function' ? !document.hasFocus() : false;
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

  subscribe(fn: ActivityListener, signal?: AbortSignal): () => void {
    this.listeners.add(fn);
    fn(this.current);
    const unsub = () => this.listeners.delete(fn);
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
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
        this.blurred = true;
        this.recompute();
      },
      { signal }
    );
    window.addEventListener(
      'focus',
      () => {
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
        this.recompute();
      },
      { signal }
    );

    this.streamTimer = window.setInterval(() => {
      const active = this.host.isStreamingActive();
      if (active !== this.streaming) {
        this.streaming = active;
        this.recompute();
      }
    }, STREAM_POLL_MS);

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
    clearInterval(this.streamTimer);
    this.listeners.clear();
  }
}
