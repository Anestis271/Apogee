import { matchesHostWindowTitle } from './perf-governor';

export type HostPointerSource = 'dom' | 'native' | 'none';

export interface HostPointerSnapshot {
  readonly x: number;
  readonly y: number;
  readonly inside: boolean;
  readonly source: HostPointerSource;
  readonly nativeActive: boolean;
}

export interface NativeHostPointerInput {
  readonly inside: boolean;
  readonly client_x_phys: number;
  readonly client_y_phys: number;
  readonly client_w_phys: number;
  readonly client_h_phys: number;
  readonly window_title?: string | null;
}

export type HostPointerListener = (snap: HostPointerSnapshot) => void;

/** Message `type` posted from primary workbench to local sub-panel `<iframe>` for cross-boundary point-light continuity. */
export const SUBPANEL_POINTER_BRIDGE_TYPE = 'apogee:subpanel-pointer';

const DOM_DOMINANCE_MS = 24;
const COORD_EPSILON = 0.01;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure physical-client -> CSS-viewport coordinate projection.
 * Automatically accounts for OS mixed-DPI scaling AND Electron page zoom
 * (`client_w_phys / innerWidth === effectiveDpr`) without drift.
 */
export function projectNativePointerToCss(
  input: NativeHostPointerInput,
  viewportWidth: number,
  viewportHeight: number
): { readonly x: number; readonly y: number; readonly inside: boolean } {
  if (!input.inside) {
    return { x: 0, y: 0, inside: false };
  }
  if (
    !Number.isFinite(input.client_x_phys) ||
    !Number.isFinite(input.client_y_phys) ||
    !Number.isFinite(input.client_w_phys) ||
    !Number.isFinite(input.client_h_phys) ||
    !Number.isFinite(viewportWidth) ||
    !Number.isFinite(viewportHeight) ||
    input.client_w_phys <= 0 ||
    input.client_h_phys <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return { x: 0, y: 0, inside: false };
  }
  if (
    input.client_x_phys < 0 ||
    input.client_y_phys < 0 ||
    input.client_x_phys >= input.client_w_phys ||
    input.client_y_phys >= input.client_h_phys
  ) {
    return { x: 0, y: 0, inside: false };
  }
  const x = clamp((input.client_x_phys / input.client_w_phys) * viewportWidth, 0, viewportWidth);
  const y = clamp((input.client_y_phys / input.client_h_phys) * viewportHeight, 0, viewportHeight);
  return { x, y, inside: true };
}

/**
 * Unified Dual-Source Pointer Bus (`@apogee/kernel`).
 *
 * Arbitrates between:
 * 1. Capture-phase DOM `pointermove` (`0ms` main-thread latency over normal DOM, immune to
 *    widget-level `stopPropagation()`), and
 * 2. Out-of-process OS native window pointer stream (`ServerMessage::HostPointerMoved` from
 *    `apogee-daemon`), which eliminates ALL Chromium/Electron renderer blind spots:
 *    - `-webkit-app-region: drag` (`HTCAPTION` titlebar drag zones),
 *    - cross-origin OOPIF `<iframe>` panels (e.g. Swarm UI),
 *    - native Electron `WebContentsView` overlays (e.g. Built-in Browser),
 *    - unfocused (yet unoccluded) Antigravity windows.
 *
 * Never extinguishes hover on `window.blur`, and suppresses false DOM `pointerleave`/`mouseout`
 * when the OS stream confirms the cursor merely crossed into a renderer blind spot.
 */
export class HostPointerHub {
  readonly bridgeMessageType = SUBPANEL_POINTER_BRIDGE_TYPE;
  private readonly doc: Document;
  private readonly listeners = new Set<HostPointerListener>();
  private current: HostPointerSnapshot = {
    x: 0,
    y: 0,
    inside: false,
    source: 'none',
    nativeActive: false,
  };
  private lastDomMoveAt = -Infinity;
  private domInBlindSpot = false;
  private nativeActive = false;
  private lastNativeInside = false;
  private disposed = false;

  private readonly onDomPointerMove = (ev: PointerEvent): void => {
    if (this.disposed) return;
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    this.lastDomMoveAt = this.nowMs();
    this.domInBlindSpot = false;
    this.publish(ev.clientX, ev.clientY, true, 'dom');
  };

  private readonly onDomPointerEnter = (ev: PointerEvent): void => {
    if (this.disposed) return;
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    this.lastDomMoveAt = this.nowMs();
    this.domInBlindSpot = false;
    this.publish(ev.clientX, ev.clientY, true, 'dom');
  };

  private readonly onDomPointerLeave = (): void => {
    if (this.disposed) return;
    if (this.nativeActive && this.lastNativeInside) {
      // Cursor crossed into a Chromium DOM blind spot (`-webkit-app-region: drag`, OOPIF iframe,
      // or WebContentsView) while still inside this host window; hand off immediately to native.
      this.domInBlindSpot = true;
      return;
    }
    this.publish(this.current.x, this.current.y, false, 'dom');
  };

  private readonly onWindowMouseOut = (ev: MouseEvent): void => {
    if (this.disposed) return;
    if (ev.relatedTarget !== null) return;
    if (this.nativeActive && this.lastNativeInside) {
      this.domInBlindSpot = true;
      return;
    }
    this.publish(this.current.x, this.current.y, false, 'dom');
  };

  constructor(doc: Document = document) {
    this.doc = doc;
    this.attachListeners();
  }

  get state(): HostPointerSnapshot {
    return this.current;
  }

  subscribe(fn: HostPointerListener, signal?: AbortSignal): () => void {
    if (this.disposed || signal?.aborted) {
      return () => {};
    }
    this.listeners.add(fn);
    const unsub = () => {
      this.listeners.delete(fn);
    };
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  /**
   * Ingest an OS-level native window pointer update from `apogee-daemon`.
   */
  setNativePointer(input: NativeHostPointerInput): void {
    if (this.disposed) return;
    this.nativeActive = true;

    const win = this.doc.defaultView;
    const root = this.doc.documentElement;
    const vw = Math.max(win?.innerWidth || 0, root?.clientWidth || 0);
    const vh = Math.max(win?.innerHeight || 0, root?.clientHeight || 0);

    // Multi-window isolation: reject samples belonging to a different Antigravity window
    // (or detached DevTools window) when both window title and document.title are non-empty.
    const sampleTitle = typeof input.window_title === 'string' ? input.window_title.trim() : '';
    const docTitle = typeof this.doc.title === 'string' ? this.doc.title.trim() : '';
    const titleMatches =
      !sampleTitle || !docTitle || matchesHostWindowTitle(sampleTitle, docTitle);

    const projected = titleMatches
      ? projectNativePointerToCss(input, vw, vh)
      : { x: 0, y: 0, inside: false };

    if (!projected.inside) {
      this.lastNativeInside = false;
      this.domInBlindSpot = false;
      this.publish(this.current.x, this.current.y, false, 'native');
      return;
    }

    this.lastNativeInside = true;
    const now = this.nowMs();
    const domQuiet = now - this.lastDomMoveAt >= DOM_DOMINANCE_MS;
    if (!this.current.inside || this.domInBlindSpot || domQuiet) {
      this.publish(projected.x, projected.y, true, 'native');
    } else if (!this.current.nativeActive) {
      this.current = { ...this.current, nativeActive: true };
    }
  }

  /**
   * Ingest an already iframe-local pointer coordinate bridged from the parent primary workbench
   * (derived from the OS-level `HostPointerMoved` stream minus `iframe.getBoundingClientRect()`).
   * Supports negative/beyond-edge coordinates so Soft Glass cards near the panel divider glow
   * seamlessly as the cursor approaches from the primary workbench.
   */
  setBridgedPointer(x: number, y: number, inside: boolean): void {
    if (this.disposed) return;
    this.nativeActive = true;

    const valid = inside === true && Number.isFinite(x) && Number.isFinite(y);
    if (!valid) {
      this.lastNativeInside = false;
      this.domInBlindSpot = false;
      this.publish(this.current.x, this.current.y, false, 'native');
      return;
    }

    this.lastNativeInside = true;
    const now = this.nowMs();
    const domQuiet = now - this.lastDomMoveAt >= DOM_DOMINANCE_MS;
    if (!this.current.inside || this.domInBlindSpot || domQuiet) {
      this.publish(x, y, true, 'native');
    } else if (!this.current.nativeActive) {
      this.current = { ...this.current, nativeActive: true };
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachListeners();
    this.listeners.clear();
  }

  private nowMs(): number {
    const win = this.doc.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  }

  private attachListeners(): void {
    const root = this.doc.documentElement;
    const win = this.doc.defaultView;
    this.doc.addEventListener('pointermove', this.onDomPointerMove, {
      passive: true,
      capture: true,
    });
    if (root) {
      root.addEventListener('pointerenter', this.onDomPointerEnter, { passive: true });
      root.addEventListener('pointerleave', this.onDomPointerLeave, { passive: true });
    }
    if (win) {
      win.addEventListener('mouseout', this.onWindowMouseOut, { passive: true });
    }
  }

  private detachListeners(): void {
    const root = this.doc.documentElement;
    const win = this.doc.defaultView;
    this.doc.removeEventListener('pointermove', this.onDomPointerMove, true);
    if (root) {
      root.removeEventListener('pointerenter', this.onDomPointerEnter);
      root.removeEventListener('pointerleave', this.onDomPointerLeave);
    }
    if (win) {
      win.removeEventListener('mouseout', this.onWindowMouseOut);
    }
  }

  private publish(x: number, y: number, inside: boolean, source: HostPointerSource): void {
    const prev = this.current;
    if (!inside && !prev.inside) {
      if (prev.nativeActive !== this.nativeActive) {
        this.current = { ...prev, nativeActive: this.nativeActive };
      }
      return;
    }
    if (
      inside === prev.inside &&
      Math.abs(x - prev.x) < COORD_EPSILON &&
      Math.abs(y - prev.y) < COORD_EPSILON
    ) {
      if (prev.source !== source || prev.nativeActive !== this.nativeActive) {
        this.current = { x: prev.x, y: prev.y, inside, source, nativeActive: this.nativeActive };
      }
      return;
    }

    const next: HostPointerSnapshot = {
      x,
      y,
      inside,
      source,
      nativeActive: this.nativeActive,
    };
    this.current = next;
    for (const fn of this.listeners) {
      try {
        fn(next);
      } catch {
        // Isolate subscriber errors so one plugin cannot break pointer fanout.
      }
    }
  }
}

/**
 * Installs a strictly parent-authenticated `message` listener inside an isolated sub-panel
 * `<iframe>` (`ev.source === win.parent`) to feed cross-boundary pointer coordinates into
 * the sub-panel's `HostPointerHub`.
 */
export function installSubPanelPointerBridgeListener(
  hub: HostPointerHub,
  win: Window | null = typeof window !== 'undefined' ? window : null,
  signal?: AbortSignal
): () => void {
  if (!win || signal?.aborted) {
    return () => {};
  }
  const onMessage = (ev: MessageEvent): void => {
    if (signal?.aborted) return;
    // Strict parent-window authentication: reject messages from self, unrelated windows, or subframes.
    if (!win.parent || win.parent === win || ev.source !== win.parent) return;
    const data = ev.data;
    if (!data || typeof data !== 'object') return;
    const rec = data as Record<string, unknown>;
    if (rec.type !== SUBPANEL_POINTER_BRIDGE_TYPE) return;
    if (
      typeof rec.inside !== 'boolean' ||
      typeof rec.x !== 'number' ||
      !Number.isFinite(rec.x) ||
      typeof rec.y !== 'number' ||
      !Number.isFinite(rec.y)
    ) {
      return;
    }
    hub.setBridgedPointer(rec.x, rec.y, rec.inside);
  };
  win.addEventListener('message', onMessage, signal ? { signal } : undefined);
  return () => {
    win.removeEventListener('message', onMessage);
  };
}
