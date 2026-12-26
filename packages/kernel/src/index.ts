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
  type AuxSplitOverlayDescriptor,
  type CodeBlockChromeTargets,
  type ComposerParts,
  type HostDiagnostics,
  type HostGeometryTokens,
  type HostRoleQuery,
  type HostSlotId,
  type HostTerminalHandle,
  type HostTerminalProcess,
  type HostThemeTokenSnapshot,
  type HostXtermCore,
  type HostXtermCoreRenderDimensions,
  type HostXtermOptions,
  type HostXtermTerminal,
  type ImmediateStageFastTargets,
  type ObservedHostAttributes,
  type PageScrollViewportDescriptor,
  type PluginThemeWallpaperTargets,
  type PopupFadeHostDescriptor,
  type PopupFadeHostMode,
  type PopupFadeRawPhase,
  type PopupFadeSide,
  type PopupFadeTiming,
  type PopupPhaseSnapshot,
  type RegionAFrame,
  type RegionBBorderTargets,
  type SegmentedControlDescriptor,
  type SegmentedControlKind,
  type SegmentedControlState,
  type SegmentedObservationRoots,
  type SidebarAccentTargets,
  type SidebarModifierScope,
  type SidebarRowFadeDescriptor,
  type SidebarStickyMutationKind,
  type SidePanelStickyHeaderTargets,
  type SoftGlassMountMode,
  type SoftGlassTargetDescriptor,
  type SoftGlassTargetRole,
  type SpotlightChromeTargets,
  type SubPanelIframeTarget,
  type SwarmHiveCellDescriptor,
  type SwarmHiveStageDescriptor,
  type SwarmStickyClipTargets,
  type SwarmToolbarDescriptor,
  type ViewerChromeTargets,
} from './host-adapter';
import {
  HostLifecycleStream,
  fingerprintHostThemeTokens,
  type HostColorScheme,
  type HostShellRemountEvent,
  type HostShellRemountListener,
  type HostShellRemountReason,
  type HostThemeChangeEvent,
  type HostThemeChangeListener,
  type ReducedMotionChangeListener,
} from './host-lifecycle';
import {
  isValidLocaleTag,
  readHostDocumentLocale,
  readHostLocaleState,
  resolveApogeeUiLocale,
  type ApogeeUiLocale,
  type HostLocaleState,
} from './host-locale';
import {
  HostPointerHub,
  SUBPANEL_POINTER_BRIDGE_TYPE,
  installSubPanelPointerBridgeListener,
  projectNativePointerToCss,
  type HostPointerListener,
  type HostPointerSnapshot,
  type HostPointerSource,
  type NativeHostPointerInput,
} from './host-pointer';
import { GatewayModuleLoader } from './module-loader';
import { PerfGovernor, matchesHostWindowTitle, type PerfGovernorOptions } from './perf-governor';
import { PluginRegistry, type ApogeePlugin, type PluginContext } from './plugin-registry';
import { RpcClient, type FontSyncStatusListener, type GatewayConfig } from './rpc-client';

export type {
  ApogeePlugin,
  ApogeeUiLocale,
  AuxSplitOverlayDescriptor,
  BoxRect,
  CodeBlockChromeTargets,
  ComposerParts,
  FontManifestItem,
  FontSyncStatusListener,
  GatewayConfig,
  HostColorScheme,
  HostDiagnostics,
  HostGeometryTokens,
  HostLocaleState,
  HostPointerListener,
  HostPointerSnapshot,
  HostPointerSource,
  HostRoleQuery,
  HostShellRemountEvent,
  HostShellRemountListener,
  HostShellRemountReason,
  HostSlotId,
  HostTerminalHandle,
  HostTerminalProcess,
  HostThemeChangeEvent,
  HostThemeChangeListener,
  HostThemeTokenSnapshot,
  HostXtermCore,
  HostXtermCoreRenderDimensions,
  HostXtermOptions,
  HostXtermTerminal,
  ImmediateStageFastTargets,
  LoadedFontRecord,
  LocalFontLoaderOptions,
  NativeHostPointerInput,
  ObservedHostAttributes,
  PageScrollViewportDescriptor,
  PerfGovernorOptions,
  PluginContext,
  PluginThemeWallpaperTargets,
  PopupFadeHostDescriptor,
  PopupFadeHostMode,
  PopupFadeRawPhase,
  PopupFadeSide,
  PopupFadeTiming,
  PopupPhaseSnapshot,
  ReducedMotionChangeListener,
  RegionAFrame,
  RegionBBorderTargets,
  SegmentedControlDescriptor,
  SegmentedControlKind,
  SegmentedControlState,
  SegmentedObservationRoots,
  SidebarAccentTargets,
  SidebarModifierScope,
  SidebarRowFadeDescriptor,
  SidebarStickyMutationKind,
  SidePanelStickyHeaderTargets,
  SoftGlassMountMode,
  SoftGlassTargetDescriptor,
  SoftGlassTargetRole,
  SpotlightChromeTargets,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
  SwarmHiveStageDescriptor,
  SwarmStickyClipTargets,
  SwarmToolbarDescriptor,
  ViewerChromeTargets,
};
export {
  DomEventHub,
  GatewayModuleLoader,
  HostAdapter,
  HostLifecycleStream,
  HostPointerHub,
  LocalFontLoader,
  PerfGovernor,
  PluginRegistry,
  RpcClient,
  SUBPANEL_POINTER_BRIDGE_TYPE,
  fingerprintHostThemeTokens,
  installSubPanelPointerBridgeListener,
  isMacPlatform,
  isValidLocaleTag,
  matchesHostWindowTitle,
  projectNativePointerToCss,
  readHostDocumentLocale,
  readHostLocaleState,
  resolveApogeeUiLocale,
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
  // satellite mode: unified architectural theme only.
  if (surfaceRole === 'sub-panel') {
    return new Set<PluginId>(['theme-optics']);
  }

  const enabled = new Set<PluginId>(['theme-optics', 'console']);
  if (cfg.wallpaper.source.kind !== 'none') enabled.add('wallpaper');
  if (cfg.mascot.enabled) enabled.add('mascot');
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
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const fontLoader = new LocalFontLoader(gateway);
  const perf = new PerfGovernor(host, { pollStreaming: surfaceRole !== 'sub-panel' });
  const pointer = new HostPointerHub(document);
  const rpc = new RpcClient({ ...gateway, role: surfaceRole });
  const loader = new GatewayModuleLoader(gateway);

  let currentConfig: ApogeeConfig | null = null;
  let capabilities: DaemonCapabilities | null = null;
  let wallpaperStatus: WallpaperStatus = { ...DEFAULT_WALLPAPER_STATUS };
  let adaptivePalette: AdaptivePalette | null = null;
  let telemetry: TelemetrySnapshot | null = null;
  let tornDown = false;
  const kernelAc = new AbortController();
  if (surfaceRole === 'sub-panel' && typeof window !== 'undefined') {
    installSubPanelPointerBridgeListener(pointer, window, kernelAc.signal);
  }
  const stateListeners = new Set<() => void>();

  let hostLocaleState: HostLocaleState = readHostLocaleState(document);

  const notifyState = () => {
    for (const fn of stateListeners) fn();
  };

  const recomputeHostLocale = (shouldNotify = true) => {
    const next = readHostLocaleState(document);
    if (
      hostLocaleState.effectiveLocale !== next.effectiveLocale ||
      hostLocaleState.uiLocale !== next.uiLocale
    ) {
      hostLocaleState = next;
      if (shouldNotify) notifyState();
    }
  };

  if (surfaceRole === 'primary') {
    lifecycle.onShellRemount(() => {
      if (!tornDown) recomputeHostLocale(true);
    }, kernelAc.signal);
  }

  const ctx: PluginContext = {
    host,
    domHub,
    fontLoader,
    perf,
    rpc,
    surfaceRole,
    pointer,
    lifecycle,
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
    getFontSyncState: () => rpc.getFontSyncState(),
    onFontSyncStatus: (fn, signal) => rpc.onFontSyncStatus(fn, signal),
    syncFonts: (mirror?: string) => rpc.syncFonts(mirror),
    getHostLocale: () => hostLocaleState,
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
  if (surfaceRole === 'primary') {
    registry.register('console', importPlugin('console'));
    registry.register('wallpaper', importPlugin('wallpaper'));
    registry.register('mascot', importPlugin('mascot'));
  }

  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    kernelAc.abort();
    registry.disposeAll();
    lifecycle.dispose();
    fontLoader.dispose();
    pointer?.dispose();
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
        recomputeHostLocale(false);
        void registry
          .reconcile(resolveEnabledPlugins(msg.config, surfaceRole), msg.config)
          .then(() => {
            recomputeHostLocale(false);
            notifyState();
          });
        break;
      case 'config_updated':
        currentConfig = msg.config;
        recomputeHostLocale(false);
        void registry
          .reconcile(resolveEnabledPlugins(msg.config, surfaceRole), msg.config)
          .then(() => {
            recomputeHostLocale(false);
            notifyState();
          });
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
      case 'adaptive_palette_cleared':
        adaptivePalette = null;
        registry.broadcastAdaptivePalette(null);
        notifyState();
        break;
      case 'telemetry_snapshot':
        telemetry = msg.snapshot;
        notifyState();
        break;
      case 'font_sync_status':
        if (capabilities && Array.isArray(msg.fonts)) {
          capabilities = {
            ...capabilities,
            recommendedFonts: msg.fonts,
          };
        }
        if (surfaceRole === 'primary' && msg.phase === 'completed') {
          void fontLoader.loadAll().then(() => {
            if (!tornDown) notifyState();
          });
        }
        notifyState();
        break;
      case 'host_focus_changed':
        if (surfaceRole === 'primary') {
          perf.setHostFocus(msg.focused, msg.foreground_title ?? null);
        }
        break;
      case 'host_pointer_moved':
        if (surfaceRole === 'primary') {
          pointer?.setNativePointer(msg);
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
