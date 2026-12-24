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
  DEFAULT_SUPPORTED_HOST_LOCALES,
  HOST_LOCALE_API,
  discoverOfficialHostI18n,
  filterSupportedLocales,
  formatChromeI18nMessage,
  isRtlLocale,
  isValidLocaleTag,
  normalizeHostLocale,
  readOriginalHostI18nSnapshot,
  resolveApogeeUiLocale,
  resolveEffectiveLocale,
  resolveHostI18nCatalogUrl,
  type ApogeeUiLocale,
  type BridgeableControllerProp,
  type ChromeI18nFormatOptions,
  type ChromeI18nMessageEntry,
  type ChromeI18nPlaceholder,
  type HostI18nMode,
  type HostI18nSnapshot,
  type HostLocaleApi,
  type HostLocaleState,
  type OfficialHostI18nController,
  type OfficialHostI18nDiscovery,
  type OriginalHostI18nCapture,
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
  BridgeableControllerProp,
  ChromeI18nFormatOptions,
  ChromeI18nMessageEntry,
  ChromeI18nPlaceholder,
  CodeBlockChromeTargets,
  ComposerParts,
  FontManifestItem,
  FontSyncStatusListener,
  GatewayConfig,
  HostColorScheme,
  HostDiagnostics,
  HostGeometryTokens,
  HostI18nMode,
  HostI18nSnapshot,
  HostLocaleApi,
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
  OfficialHostI18nController,
  OfficialHostI18nDiscovery,
  OriginalHostI18nCapture,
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
  DEFAULT_SUPPORTED_HOST_LOCALES,
  DomEventHub,
  GatewayModuleLoader,
  HOST_LOCALE_API,
  HostAdapter,
  HostLifecycleStream,
  HostPointerHub,
  LocalFontLoader,
  PerfGovernor,
  PluginRegistry,
  RpcClient,
  SUBPANEL_POINTER_BRIDGE_TYPE,
  discoverOfficialHostI18n,
  filterSupportedLocales,
  fingerprintHostThemeTokens,
  formatChromeI18nMessage,
  installSubPanelPointerBridgeListener,
  isMacPlatform,
  isRtlLocale,
  isValidLocaleTag,
  matchesHostWindowTitle,
  normalizeHostLocale,
  projectNativePointerToCss,
  readOriginalHostI18nSnapshot,
  resolveApogeeUiLocale,
  resolveEffectiveLocale,
  resolveHostI18nCatalogUrl,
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
  if (cfg.wallpaper.source.kind !== 'none') enabled.add('wallpaper');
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

  let officialUnsub: (() => void) | null = null;
  let officialCapture: OriginalHostI18nCapture | null = null;
  let reportedHostLocale: Partial<HostLocaleState> | null = null;
  let hostLocaleState: HostLocaleState = {
    effectiveLocale: 'en',
    uiLocale: 'en',
    officialEnabled: false,
    mode: 'off',
    supportedLocales: DEFAULT_SUPPORTED_HOST_LOCALES,
  };

  const notifyState = () => {
    for (const fn of stateListeners) fn();
  };

  const recomputeHostLocale = (shouldNotify = true) => {
    if (surfaceRole === 'primary' && !officialCapture) {
      const discovery = discoverOfficialHostI18n(document);
      if (discovery) {
        officialCapture = discovery.capture;
        try {
          officialUnsub = discovery.capture.origSubscribe(() => {
            if (!tornDown) recomputeHostLocale(true);
          });
        } catch {
          officialUnsub = null;
        }
      }
    }

    const supported = officialCapture?.supportedLocales ?? DEFAULT_SUPPORTED_HOST_LOCALES;
    const origSnap = officialCapture ? readOriginalHostI18nSnapshot(officialCapture) : null;
    const officialEnabled = Boolean(origSnap?.enabled);
    let effectiveLocale: string;
    let mode: HostI18nMode;

    if (surfaceRole === 'primary' && officialEnabled) {
      effectiveLocale = origSnap?.locale ?? 'en';
      mode = 'official-native';
    } else if (
      reportedHostLocale &&
      reportedHostLocale.mode &&
      reportedHostLocale.mode !== 'off' &&
      currentConfig?.i18n.enabled
    ) {
      effectiveLocale =
        reportedHostLocale.effectiveLocale ??
        resolveEffectiveLocale(currentConfig.i18n.locale, supported);
      mode = reportedHostLocale.mode;
    } else if (currentConfig?.i18n.enabled) {
      effectiveLocale = resolveEffectiveLocale(currentConfig.i18n.locale, supported);
      mode = 'off';
    } else {
      const docLang = normalizeHostLocale(document.documentElement?.lang, supported);
      effectiveLocale = docLang ?? 'en';
      mode = 'off';
    }

    const uiLocale = resolveApogeeUiLocale(effectiveLocale);
    const changed =
      hostLocaleState.effectiveLocale !== effectiveLocale ||
      hostLocaleState.uiLocale !== uiLocale ||
      hostLocaleState.officialEnabled !== officialEnabled ||
      hostLocaleState.mode !== mode ||
      hostLocaleState.supportedLocales.length !== supported.length;

    if (changed) {
      hostLocaleState = {
        effectiveLocale,
        uiLocale,
        officialEnabled,
        mode,
        supportedLocales: supported,
      };
      if (shouldNotify) notifyState();
    }
  };

  if (surfaceRole === 'primary') {
    recomputeHostLocale(false);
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
    locale: HOST_LOCALE_API,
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
    reportHostLocale: (patch: Partial<HostLocaleState>) => {
      if (patch.mode === 'off') {
        reportedHostLocale = null;
      } else {
        reportedHostLocale = { ...(reportedHostLocale ?? {}), ...patch };
      }
      recomputeHostLocale(true);
    },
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
    kernelAc.abort();
    try {
      officialUnsub?.();
    } catch {
      // Ignore unsubscribe failure on teardown.
    }
    officialUnsub = null;
    officialCapture = null;
    reportedHostLocale = null;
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
