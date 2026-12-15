import type {
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  PluginId,
  ServerMessage,
  TelemetrySnapshot,
  WallpaperStatus,
} from '@apogee/protocol';
import { DomEventHub } from './dom-hub';
import { HostAdapter } from './host-adapter';
import { PerfGovernor } from './perf-governor';
import { PluginRegistry, type ApogeePlugin, type PluginContext } from './plugin-registry';
import { RpcClient, type GatewayConfig } from './rpc-client';

export type { ApogeePlugin, PluginContext, GatewayConfig };
export { DomEventHub, HostAdapter, PerfGovernor, PluginRegistry, RpcClient };

const DEFAULT_WALLPAPER_STATUS: WallpaperStatus = {
  workerRunning: false,
  paused: true,
  activeFps: 0,
  mediaUrl: null,
  preblurUrl: null,
  backend: 'off',
  lastError: null,
};

function resolveEnabledPlugins(cfg: ApogeeConfig): Set<PluginId> {
  const enabled = new Set<PluginId>(['theme-optics', 'console']);
  if (cfg.wallpaper.enabled) enabled.add('wallpaper');
  if (cfg.mascot.enabled) enabled.add('mascot');
  if (cfg.i18n.enabled) enabled.add('host-i18n');
  if (cfg.telemetry.enabled) enabled.add('telemetry-hud');
  if (cfg.workbench.effortSlider) enabled.add('effort-slider');
  if (cfg.workbench.inlineDiff || cfg.workbench.codeFolding || cfg.workbench.railOutline) {
    enabled.add('workbench');
  }
  if (cfg.workbench.omniViewer) enabled.add('omni-viewer');
  if (cfg.workbench.chatMode) enabled.add('chat-mode');
  return enabled;
}

export function bootApogee(gateway: GatewayConfig): void {
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const rpc = new RpcClient(gateway);

  let currentConfig: ApogeeConfig | null = null;
  let capabilities: DaemonCapabilities | null = null;
  let wallpaperStatus: WallpaperStatus = { ...DEFAULT_WALLPAPER_STATUS };
  let telemetry: TelemetrySnapshot | null = null;
  const stateListeners = new Set<() => void>();

  const notifyState = () => {
    for (const fn of stateListeners) fn();
  };

  const ctx: PluginContext = {
    host,
    domHub,
    perf,
    rpc,
    getConfig: () => {
      if (!currentConfig) throw new Error('Apogee config not yet hydrated');
      return currentConfig;
    },
    patchConfig: (patch: ApogeeConfigPatch) => {
      rpc.send({ type: 'patch_config', patch });
    },
    getCapabilities: () => capabilities,
    getWallpaperStatus: () => wallpaperStatus,
    getTelemetry: () => telemetry,
    getActivePlugins: () => registry.activeIds(),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  const registry = new PluginRegistry(ctx);

  const importPlugin = (name: string) => () =>
    import(
      /* @vite-ignore */ `${gateway.origin}/assets/plugins/${name}.js?token=${encodeURIComponent(gateway.token)}&v=${gateway.epoch}`
    ) as Promise<{ default: ApogeePlugin }>;

  registry.register('theme-optics', importPlugin('theme-optics'));
  registry.register('console', importPlugin('console'));
  registry.register('wallpaper', importPlugin('wallpaper'));
  registry.register('mascot', importPlugin('mascot'));
  registry.register('host-i18n', importPlugin('host-i18n'));

  // Relay PerfGovernor state transitions to mounted plugins + out-of-process Rust worker.
  perf.subscribe((activity) => {
    registry.broadcastActivity(activity);
    rpc.send({ type: 'activity_changed', state: activity });
    notifyState();
  });

  rpc.subscribe((msg: ServerMessage) => {
    switch (msg.type) {
      case 'welcome':
        currentConfig = msg.config;
        capabilities = msg.capabilities;
        wallpaperStatus = msg.wallpaper;
        void registry.reconcile(resolveEnabledPlugins(msg.config), msg.config).then(notifyState);
        break;
      case 'config_updated':
        currentConfig = msg.config;
        void registry.reconcile(resolveEnabledPlugins(msg.config), msg.config).then(notifyState);
        break;
      case 'wallpaper_state':
        wallpaperStatus = msg.status;
        registry.broadcastWallpaperStatus(msg.status);
        notifyState();
        break;
      case 'telemetry_snapshot':
        telemetry = msg.snapshot;
        notifyState();
        break;
      default:
        break;
    }
  });

  rpc.connect();

  // Register idempotent teardown hook invoked automatically on daemon restart / hot reload.
  (globalThis as Record<string, unknown>).__apogeeTeardown = () => {
    registry.disposeAll();
    perf.dispose();
    domHub.dispose();
    rpc.dispose();
    stateListeners.clear();
  };
}
