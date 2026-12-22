import type {
  ActivityState,
  AdaptivePalette,
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  FontSyncState,
  PluginId,
  PluginTier,
  SurfaceRole,
  TelemetrySnapshot,
  WallpaperStatus,
} from '@apogee/protocol';
import type { DomEventHub } from './dom-hub';
import type { LocalFontLoader } from './font-loader';
import type { HostAdapter, HostDiagnostics } from './host-adapter';
import type { HostLocaleApi, HostLocaleState } from './host-locale';
import type { HostPointerHub } from './host-pointer';
import type { PerfGovernor } from './perf-governor';
import type { FontSyncStatusListener, RpcClient } from './rpc-client';

export interface PluginContext {
  readonly host: HostAdapter;
  readonly domHub: DomEventHub;
  readonly fontLoader: LocalFontLoader;
  readonly perf: PerfGovernor;
  readonly rpc: RpcClient;
  readonly surfaceRole: SurfaceRole;
  readonly locale?: HostLocaleApi;
  readonly pointer?: HostPointerHub;
  getConfig(): ApogeeConfig;
  patchConfig(patch: ApogeeConfigPatch): void;
  getCapabilities(): DaemonCapabilities | null;
  getWallpaperStatus(): WallpaperStatus;
  getAdaptivePalette(): AdaptivePalette | null;
  getTelemetry(): TelemetrySnapshot | null;
  getFontSyncState?(): FontSyncState | null;
  onFontSyncStatus?(fn: FontSyncStatusListener, signal?: AbortSignal): () => void;
  syncFonts?(mirror?: string): void;
  getHostLocale?(): HostLocaleState;
  reportHostLocale?(patch: Partial<HostLocaleState>): void;
  getActivePlugins(): readonly PluginId[];
  getDiagnostics(): HostDiagnostics;
  onStateChange(fn: () => void, signal: AbortSignal): void;
}

/**
 * Uniform lifecycle contract implemented by every decoupled Apogee plugin.
 * Every subscription/DOM element/timer MUST bind to `signal` so unmount is 100% lossless.
 */
export interface ApogeePlugin {
  readonly id: PluginId;
  readonly tier: PluginTier;
  mount(ctx: PluginContext, signal: AbortSignal): void | Promise<void>;
  onConfig?(config: ApogeeConfig): void;
  onActivity?(state: ActivityState): void;
  onWallpaperStatus?(status: WallpaperStatus): void;
  onAdaptivePalette?(palette: AdaptivePalette | null): void;
}

export type PluginLoader = () => Promise<{ default: ApogeePlugin }>;

interface MountedEntry {
  readonly plugin: ApogeePlugin;
  readonly controller: AbortController;
}

/**
 * Lazy-loading plugin orchestrator.
 * Disabled plugins are never imported, parsed, or allocated (`0 B` when off).
 */
export class PluginRegistry {
  private readonly loaders = new Map<PluginId, PluginLoader>();
  private readonly mounted = new Map<PluginId, MountedEntry>();
  private readonly loading = new Set<PluginId>();
  private readonly ctx: PluginContext;

  constructor(ctx: PluginContext) {
    this.ctx = ctx;
  }

  register(id: PluginId, loader: PluginLoader): void {
    this.loaders.set(id, loader);
  }

  activeIds(): PluginId[] {
    return Array.from(this.mounted.keys());
  }

  async reconcile(enabledIds: ReadonlySet<PluginId>, config: ApogeeConfig): Promise<void> {
    // 1. Unmount disabled plugins immediately via AbortController.
    for (const [id, entry] of this.mounted) {
      if (!enabledIds.has(id)) {
        entry.controller.abort();
        this.mounted.delete(id);
      }
    }

    // 2. Update already-mounted plugins & lazily mount newly enabled ones.
    for (const id of enabledIds) {
      const existing = this.mounted.get(id);
      if (existing) {
        existing.plugin.onConfig?.(config);
        continue;
      }
      if (this.loading.has(id)) continue;
      const loader = this.loaders.get(id);
      if (!loader) continue;

      this.loading.add(id);
      try {
        const mod = await loader();
        const plugin = mod.default;
        const controller = new AbortController();
        await plugin.mount(this.ctx, controller.signal);
        plugin.onConfig?.(this.ctx.getConfig());
        plugin.onActivity?.(this.ctx.perf.state);
        plugin.onWallpaperStatus?.(this.ctx.getWallpaperStatus());
        const adaptivePalette = this.ctx.getAdaptivePalette();
        if (adaptivePalette) {
          plugin.onAdaptivePalette?.(adaptivePalette);
        }
        this.mounted.set(id, { plugin, controller });
      } catch (err) {
        console.error(`[Apogee/Registry] failed mounting plugin '${id}':`, err);
      } finally {
        this.loading.delete(id);
      }
    }
  }

  broadcastActivity(state: ActivityState): void {
    for (const { plugin } of this.mounted.values()) {
      try {
        plugin.onActivity?.(state);
      } catch (err) {
        console.error(`[Apogee/Registry] onActivity failed for '${plugin.id}':`, err);
      }
    }
  }

  broadcastWallpaperStatus(status: WallpaperStatus): void {
    for (const { plugin } of this.mounted.values()) {
      try {
        plugin.onWallpaperStatus?.(status);
      } catch (err) {
        console.error(`[Apogee/Registry] onWallpaperStatus failed for '${plugin.id}':`, err);
      }
    }
  }

  broadcastAdaptivePalette(palette: AdaptivePalette | null): void {
    for (const { plugin } of this.mounted.values()) {
      try {
        plugin.onAdaptivePalette?.(palette);
      } catch (err) {
        console.error(`[Apogee/Registry] onAdaptivePalette failed for '${plugin.id}':`, err);
      }
    }
  }

  disposeAll(): void {
    for (const entry of this.mounted.values()) {
      entry.controller.abort();
    }
    this.mounted.clear();
    this.loading.clear();
  }
}
