import type { ClientMessage, FontSyncState, ServerMessage, SurfaceRole } from '@apogee/protocol';

type ServerListener = (msg: ServerMessage) => void;
export type FontSyncStatusListener = (state: FontSyncState) => void;

export interface GatewayConfig {
  readonly origin: string;
  readonly token: string;
  readonly epoch: number;
  readonly role?: SurfaceRole;
}

/**
 * Authenticated loopback WebSocket RPC client to `apogee-daemon`.
 * Keeps CDP completely free of runtime business traffic.
 */
export class RpcClient {
  private readonly cfg: GatewayConfig;
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectAttempts = 0;
  private reconnectTimer = 0;
  private readonly listeners = new Set<ServerListener>();
  private readonly fontSyncListeners = new Set<FontSyncStatusListener>();
  private fontSyncState: FontSyncState | null = null;
  private readonly outbox: ClientMessage[] = [];
  private readonly fallbackWindowId: string;

  constructor(cfg: GatewayConfig) {
    this.cfg = cfg;
    const role: SurfaceRole = cfg.role ?? 'primary';
    const rand = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    this.fallbackWindowId = `${role}-${cfg.epoch}-${rand}`;
  }

  connect(): void {
    if (this.disposed) return;
    const wsOrigin = this.cfg.origin.replace(/^http/i, 'ws');
    const url = `${wsOrigin}/ws?token=${encodeURIComponent(this.cfg.token)}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.reconnectAttempts = 0;
      const role: SurfaceRole = this.cfg.role ?? 'primary';
      this.send({
        type: 'hello',
        window_id: window.name || this.fallbackWindowId,
        kernel_version: '0.1.0',
        surface_role: role,
      });
      while (this.outbox.length > 0 && ws.readyState === WebSocket.OPEN) {
        const queued = this.outbox.shift();
        if (queued) ws.send(JSON.stringify(queued));
      }
    });

    ws.addEventListener('message', (evt) => {
      if (typeof evt.data !== 'string') return;
      try {
        const msg = JSON.parse(evt.data) as ServerMessage;
        if (msg.type === 'font_sync_status') {
          const { type: _type, ...state } = msg;
          this.fontSyncState = state;
          for (const fn of this.fontSyncListeners) fn(state);
        }
        for (const fn of this.listeners) fn(msg);
      } catch (err) {
        console.warn('[Apogee/RPC] malformed server message:', err);
      }
    });

    ws.addEventListener('close', () => {
      if (this.disposed) return;
      const delayMs = Math.min(1000 * 2 ** Math.min(this.reconnectAttempts, 4), 15_000);
      this.reconnectAttempts += 1;
      this.reconnectTimer = window.setTimeout(() => this.connect(), delayMs);
    });
  }

  send(msg: ClientMessage): void {
    if (this.disposed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.outbox.length < 64) {
      this.outbox.push(msg);
    }
  }

  subscribe(fn: ServerListener, signal?: AbortSignal): () => void {
    this.listeners.add(fn);
    const unsub = () => this.listeners.delete(fn);
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  getFontSyncState(): FontSyncState | null {
    return this.fontSyncState;
  }

  onFontSyncStatus(fn: FontSyncStatusListener, signal?: AbortSignal): () => void {
    this.fontSyncListeners.add(fn);
    const unsub = () => this.fontSyncListeners.delete(fn);
    signal?.addEventListener('abort', unsub, { once: true });
    return unsub;
  }

  syncFonts(mirror?: string): void {
    const trimmed = mirror?.trim();
    this.send(trimmed ? { type: 'sync_fonts', mirror: trimmed } : { type: 'sync_fonts' });
  }

  buildMediaUrl(relativePath: string): string {
    const sep = relativePath.includes('?') ? '&' : '?';
    return `${this.cfg.origin}${relativePath}${sep}token=${encodeURIComponent(this.cfg.token)}`;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
    this.listeners.clear();
    this.fontSyncListeners.clear();
    this.fontSyncState = null;
    this.outbox.length = 0;
  }
}
