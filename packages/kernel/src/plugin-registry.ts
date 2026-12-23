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
import type { HostLifecycleStream } from './host-lifecycle';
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
  readonly lifecycle: HostLifecycleStream;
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

interface InflightMount {
  readonly token: number;
  readonly controller: AbortController;
  promise: Promise<void>;
}

/**
 * Lazy-loading plugin orchestrator.
 * Disabled plugins are never imported, parsed, or allocated (`0 B` when off).
 * Concurrency-safe: tracks `desiredEnabled` and a monotonic `generation` counter so
 * mid-await disable/re-enable/dispose transitions abort immediately and never leave zombie mounts.
 */
export class PluginRegistry {
  private readonly loaders = new Map<PluginId, PluginLoader>();
  private readonly mounted = new Map<PluginId, MountedEntry>();
  private readonly inflight = new Map<PluginId, InflightMount>();
  private readonly activeMounts = new Map<PluginId, Promise<void>>();
  private desiredEnabled = new Set<PluginId>();
  private generation = 0;
  private reconcileEpoch = 0;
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

  private async loadAndMount(
    id: PluginId,
    loader: PluginLoader,
    token: number,
    controller: AbortController
  ): Promise<void> {
    const isCurrent = (): boolean => {
      const active = this.inflight.get(id);
      return (
        active !== undefined &&
        active.token === token &&
        this.desiredEnabled.has(id) &&
        !controller.signal.aborted
      );
    };

    try {
      const mod = await loader();
      if (!isCurrent()) {
        controller.abort();
        return;
      }

      // Serialize actual `plugin.mount()` invocations per plugin ID so a rapid
      // disable -> re-enable while an earlier async `mount()` is still unwinding
      // never runs two overlapping `mount()` calls against the same plugin singleton.
      while (this.activeMounts.has(id)) {
        const prevMount = this.activeMounts.get(id);
        await prevMount?.catch(() => {});
        if (!isCurrent()) {
          controller.abort();
          return;
        }
      }

      const plugin = mod.default;
      const mountPromise = Promise.resolve().then(() => {
        if (!isCurrent()) return;
        return plugin.mount(this.ctx, controller.signal);
      });
      this.activeMounts.set(id, mountPromise);
      try {
        await mountPromise;
      } finally {
        if (this.activeMounts.get(id) === mountPromise) {
          this.activeMounts.delete(id);
        }
      }

      if (!isCurrent()) {
        controller.abort();
        return;
      }

      plugin.onConfig?.(this.ctx.getConfig());
      if (!isCurrent()) {
        controller.abort();
        return;
      }
      plugin.onActivity?.(this.ctx.perf.state);
      if (!isCurrent()) {
        controller.abort();
        return;
      }
      plugin.onWallpaperStatus?.(this.ctx.getWallpaperStatus());
      if (!isCurrent()) {
        controller.abort();
        return;
      }
      const adaptivePalette = this.ctx.getAdaptivePalette();
      if (adaptivePalette) {
        plugin.onAdaptivePalette?.(adaptivePalette);
      }

      if (!isCurrent()) {
        controller.abort();
        return;
      }

      this.inflight.delete(id);
      this.mounted.set(id, { plugin, controller });
    } catch (err) {
      controller.abort();
      console.error(`[Apogee/Registry] failed mounting plugin '${id}':`, err);
    } finally {
      const active = this.inflight.get(id);
      if (active && active.token === token) {
        this.inflight.delete(id);
      }
    }
  }

  async reconcile(enabledIds: ReadonlySet<PluginId>, config: ApogeeConfig): Promise<void> {
    const epoch = ++this.reconcileEpoch;
    this.desiredEnabled = new Set(enabledIds);

    // 1. Unmount disabled plugins and abort stale in-flight mounts immediately.
    for (const [id, entry] of Array.from(this.mounted.entries())) {
      if (this.reconcileEpoch !== epoch) return;
      if (!enabledIds.has(id)) {
        this.generation += 1;
        this.mounted.delete(id);
        entry.controller.abort();
      }
    }
    for (const [id, flight] of Array.from(this.inflight.entries())) {
      if (this.reconcileEpoch !== epoch) return;
      if (!enabledIds.has(id)) {
        this.generation += 1;
        this.inflight.delete(id);
        flight.controller.abort();
      }
    }

    if (this.reconcileEpoch !== epoch) return;

    // 2. Update already-mounted plugins & lazily mount newly enabled ones concurrently.
    const tasks: Promise<void>[] = [];
    for (const id of enabledIds) {
      if (this.reconcileEpoch !== epoch || !this.desiredEnabled.has(id)) break;
      const existing = this.mounted.get(id);
      if (existing) {
        try {
          existing.plugin.onConfig?.(config);
        } catch (err) {
          console.error(`[Apogee/Registry] onConfig failed for '${id}':`, err);
        }
        continue;
      }
      const existingFlight = this.inflight.get(id);
      if (existingFlight) {
        tasks.push(existingFlight.promise);
        continue;
      }
      const loader = this.loaders.get(id);
      if (!loader) continue;

      const token = ++this.generation;
      const controller = new AbortController();
      // Register flight BEFORE calling `loadAndMount` so a synchronous throw inside `loader()`
      // is cleanly removed by `loadAndMount`'s `finally` block instead of wedging `this.inflight`.
      const flight: InflightMount = { token, controller, promise: Promise.resolve() };
      this.inflight.set(id, flight);
      const promise = this.loadAndMount(id, loader, token, controller);
      flight.promise = promise;
      tasks.push(promise);
    }

    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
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
    this.generation += 1;
    this.reconcileEpoch += 1;
    this.desiredEnabled.clear();

    const mountedEntries = Array.from(this.mounted.values());
    this.mounted.clear();
    for (const entry of mountedEntries) {
      entry.controller.abort();
    }

    const inflightEntries = Array.from(this.inflight.values());
    this.inflight.clear();
    for (const flight of inflightEntries) {
      flight.controller.abort();
    }
  }
}
