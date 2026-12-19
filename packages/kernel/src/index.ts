import type {
  AdaptivePalette,
  ApogeeConfig,
  ApogeeConfigPatch,
  DaemonCapabilities,
  PluginId,
  ServerMessage,
  SurfaceRole,
  TelemetrySnapshot,
  WallpaperStatus,
} from '@apogee/protocol';
import { DomEventHub, type BoxRect } from './dom-hub';
import {
  LocalFontLoader,
  isMacPlatform,
  type FontManifestItem,
  type LoadedFontRecord,
  type LocalFontLoaderOptions,
} from './font-loader';
import {
  HostAdapter,
  type ComposerParts,
  type HostDiagnostics,
  type HostGeometryTokens,
  type HostRoleQuery,
  type HostSlotId,
  type ImmediateStageFastTargets,
  type PopupFadeHostDescriptor,
  type PopupFadeHostMode,
  type PopupFadeRawPhase,
  type PopupFadeSide,
  type PopupFadeTiming,
  type RegionAFrame,
  type RegionBBorderTargets,
  type SidebarAccentTargets,
  type SoftGlassMountMode,
  type SoftGlassTargetDescriptor,
  type SoftGlassTargetRole,
} from './host-adapter';
import { GatewayModuleLoader } from './module-loader';
import { PerfGovernor, matchesHostWindowTitle } from './perf-governor';
import { PluginRegistry, type ApogeePlugin, type PluginContext } from './plugin-registry';
import { RpcClient, type GatewayConfig } from './rpc-client';

export type {
  ApogeePlugin,
  BoxRect,
  ComposerParts,
  FontManifestItem,
  GatewayConfig,
  HostDiagnostics,
  HostGeometryTokens,
  HostRoleQuery,
  HostSlotId,
  ImmediateStageFastTargets,
  LoadedFontRecord,
  LocalFontLoaderOptions,
  PluginContext,
  PopupFadeHostDescriptor,
  PopupFadeHostMode,
  PopupFadeRawPhase,
  PopupFadeSide,
  PopupFadeTiming,
  RegionAFrame,
  RegionBBorderTargets,
  SidebarAccentTargets,
  SoftGlassMountMode,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
};
export {
  DomEventHub,
  GatewayModuleLoader,
  HostAdapter,
  LocalFontLoader,
  PerfGovernor,
  PluginRegistry,
  RpcClient,
  isMacPlatform,
  matchesHostWindowTitle,
};

const DEFAULT_WALLPAPER_STATUS: WallpaperStatus = {
  workerRunning: false,
  paused: true,
  activeFps: 0,
  mediaUrl: null,
  backend: 'off',
  lastError: null,
};

function resolveEnabledPlugins(cfg: ApogeeConfig, surfaceRole: SurfaceRole): Set<PluginId> {
  // Isolated sub-panels (Swarm UI / artifact webviews / OOPIFs) run strictly in lightweight
  // satellite mode: unified architectural theme + optional Swarm chrome localization only.
  if (surfaceRole === 'sub-panel') {
    const sub = new Set<PluginId>(['theme-optics']);
    if (cfg.i18n.enabled && cfg.i18n.localizeSwarm) {
      sub.add('host-i18n');
    }
    return sub;
  }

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
  const surfaceRole: SurfaceRole = gateway.role === 'sub-panel' ? 'sub-panel' : 'primary';
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const fontLoader = new LocalFontLoader(gateway);
  const perf = new PerfGovernor(host);
  const rpc = new RpcClient({ ...gateway, role: surfaceRole });
  const loader = new GatewayModuleLoader(gateway);

  let currentConfig: ApogeeConfig | null = null;
  let capabilities: DaemonCapabilities | null = null;
  let wallpaperStatus: WallpaperStatus = { ...DEFAULT_WALLPAPER_STATUS };
  let adaptivePalette: AdaptivePalette | null = null;
  let telemetry: TelemetrySnapshot | null = null;
  let tornDown = false;
  const stateListeners = new Set<() => void>();

  const notifyState = () => {
    for (const fn of stateListeners) fn();
  };

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole,
    getConfig: () => {
      if (!currentConfig) throw new Error('Apogee config not yet hydrated');
      return currentConfig;
    },
    patchConfig: (patch: ApogeeConfigPatch) => {
      rpc.send({ type: 'patch_config', patch });
    },
    getCapabilities: () => capabilities,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => adaptivePalette,
    getTelemetry: () => telemetry,
    getActivePlugins: () => registry.activeIds(),
    getDiagnostics: () => host.inspectDiagnostics(surfaceRole),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  const registry = new PluginRegistry(ctx);

  const importPlugin = (name: string) => () =>
    loader.load<{ default: ApogeePlugin }>(`plugins/${name}.js`);

  registry.register('theme-optics', importPlugin('theme-optics'));
  registry.register('host-i18n', importPlugin('host-i18n'));
  if (surfaceRole === 'primary') {
    registry.register('console', importPlugin('console'));
    registry.register('wallpaper', importPlugin('wallpaper'));
    registry.register('mascot', importPlugin('mascot'));
  }

  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    registry.disposeAll();
    fontLoader.dispose();
    perf.dispose();
    domHub.dispose();
    rpc.dispose();
    loader.dispose();
    stateListeners.clear();
    const g = globalThis as Record<string, unknown>;
    delete g.__apogeeBootEpoch;
    delete g.__apogeeDiagnostics;
  };

  // Relay PerfGovernor state transitions to mounted plugins + out-of-process Rust worker.
  perf.subscribe((activity) => {
    registry.broadcastActivity(activity);
    if (surfaceRole === 'primary') {
      rpc.send({ type: 'activity_changed', state: activity });
    }
    notifyState();
  });

  rpc.subscribe((msg: ServerMessage) => {
    switch (msg.type) {
      case 'welcome':
        currentConfig = msg.config;
        capabilities = msg.capabilities;
        wallpaperStatus = msg.wallpaper;
        void registry
          .reconcile(resolveEnabledPlugins(msg.config, surfaceRole), msg.config)
          .then(notifyState);
        break;
      case 'config_updated':
        currentConfig = msg.config;
        void registry
          .reconcile(resolveEnabledPlugins(msg.config, surfaceRole), msg.config)
          .then(notifyState);
        break;
      case 'wallpaper_state':
        wallpaperStatus = msg.status;
        registry.broadcastWallpaperStatus(msg.status);
        notifyState();
        break;
      case 'adaptive_palette_updated':
        adaptivePalette = msg.palette;
        registry.broadcastAdaptivePalette(msg.palette);
        notifyState();
        break;
      case 'telemetry_snapshot':
        telemetry = msg.snapshot;
        notifyState();
        break;
      case 'host_focus_changed':
        if (surfaceRole === 'primary') {
          perf.setHostFocus(msg.focused, msg.foreground_title ?? null);
        }
        break;
      case 'shutdown':
        teardown();
        break;
      default:
        break;
    }
  });

  if (surfaceRole === 'primary') {
    void fontLoader.loadAll();
  }

  rpc.connect();

  // Register idempotent teardown & diagnostics hooks on globalThis.
  const g = globalThis as Record<string, unknown>;
  g.__apogeeTeardown = teardown;
  g.__apogeeDiagnostics = () => host.inspectDiagnostics(surfaceRole);
}
