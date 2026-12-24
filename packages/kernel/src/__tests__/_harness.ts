import { vi } from 'vitest';
import type {
  AdaptivePalette,
  ApogeeConfig,
  DaemonCapabilities,
  PluginId,
  SurfaceRole,
  WallpaperStatus,
} from '@apogee/protocol';
import { DomEventHub } from '../dom-hub';
import { LocalFontLoader } from '../font-loader';
import { HostAdapter } from '../host-adapter';
import { HostLifecycleStream } from '../host-lifecycle';
import { HOST_LOCALE_API } from '../host-locale';
import type { HostPointerHub } from '../host-pointer';
import { PerfGovernor } from '../perf-governor';
import type { PluginContext } from '../plugin-registry';
import type { RpcClient } from '../rpc-client';

export interface RectLike {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function el(
  tag: string,
  attrs: Record<string, string> = {},
  text?: string
): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mockRect(
  target: HTMLElement,
  rect: RectLike,
  options?: { setOffsetSize?: boolean }
): void {
  Object.defineProperty(target, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
  if (options?.setOffsetSize) {
    Object.defineProperty(target, 'offsetWidth', { configurable: true, get: () => rect.width });
    Object.defineProperty(target, 'offsetHeight', { configurable: true, get: () => rect.height });
  }
}

export function setViewportSize(width: number, height: number, dpr?: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: width,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: height,
  });
  if (dpr !== undefined) {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  }
}

export async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

export function makeMutationRecord(init: {
  type?: MutationRecordType;
  target?: Node;
  attributeName?: string | null;
  attributeNamespace?: string | null;
  oldValue?: string | null;
  addedNodes?: readonly Node[] | NodeList;
  removedNodes?: readonly Node[] | NodeList;
  previousSibling?: Node | null;
  nextSibling?: Node | null;
}): MutationRecord {
  return {
    type: init.type ?? 'childList',
    target: init.target ?? document.body,
    addedNodes: (init.addedNodes ?? []) as unknown as NodeList,
    removedNodes: (init.removedNodes ?? []) as unknown as NodeList,
    previousSibling: init.previousSibling ?? null,
    nextSibling: init.nextSibling ?? null,
    attributeName: init.attributeName ?? null,
    attributeNamespace: init.attributeNamespace ?? null,
    oldValue: init.oldValue ?? null,
  } as MutationRecord;
}

export function makeDefaultV4Config(
  source: ApogeeConfig['wallpaper']['source'] = { kind: 'none' }
): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: { mode: 'follow-background', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: { masterIntensity: 1.65, pureWhiteLight: false },
    typography: { preferVfCjk: true, useLocalFonts: false, monoFamily: 'Maple Mono' },
    wallpaper: {
      source,
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: true,
      pauseOnStreaming: true,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: true,
        clickRipple: true,
        interactiveHover: true,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
    },
    mascot: { enabled: false, variant: 'deepy', stackable: true, pauseOnStreaming: true },
    i18n: { enabled: false, locale: 'auto', localizeSwarm: true },
    telemetry: { enabled: false, showHomeDashboard: false, showQuotaBar: false },
    workbench: {
      effortSlider: false,
      inlineDiff: false,
      omniViewer: false,
      chatMode: false,
      codeFolding: false,
      railOutline: false,
      contextMenuBtw: false,
      composerDraftGuard: false,
      projectPartitions: false,
    },
  };
}

export function makeAdaptivePalette(): AdaptivePalette {
  return {
    dark: {
      zoneA: '#101218',
      zoneB: '#181c26',
      elevated: '#222836',
      ink: '#eef2f7',
      inkMuted: '#9aa4b6',
      accent: '#6fa8ff',
      onAccent: '#090b10',
      accentSoft: 'rgba(111, 168, 255, 0.16)',
      hairline: 'rgba(255, 255, 255, 0.08)',
      hairlineStrong: 'rgba(255, 255, 255, 0.16)',
      gradientStart: '#6fa8ff',
      gradientEnd: '#a07cff',
      success: '#42d98e',
      warning: '#f5b041',
      error: '#f87171',
      link: '#7aa7ff',
      codeForeground: '#cfd9f0',
      uiGradientStops: ['#ff7a90', '#ffc45d', '#6be088', '#3ddfd4', '#6fa8ff', '#cf7dff'],
    },
    light: {
      zoneA: '#f7f9fc',
      zoneB: '#ebeff6',
      elevated: '#ffffff',
      ink: '#141822',
      inkMuted: '#566072',
      accent: '#2350d8',
      onAccent: '#ffffff',
      accentSoft: 'rgba(35, 80, 216, 0.12)',
      hairline: 'rgba(15, 23, 42, 0.09)',
      hairlineStrong: 'rgba(15, 23, 42, 0.16)',
      gradientStart: '#2350d8',
      gradientEnd: '#6838d6',
      success: '#169c5b',
      warning: '#b45309',
      error: '#dc2626',
      link: '#2563eb',
      codeForeground: '#243b6b',
      uiGradientStops: ['#b8334e', '#996400', '#187c42', '#007378', '#2350d8', '#7d2db8'],
    },
    lightStops: ['#ff7799', '#ffd166', '#80f58c', '#4eeae2', '#709eff', '#de7eff'],
    isMonochrome: false,
  };
}

export interface KernelTestHarness {
  readonly ctx: PluginContext;
  readonly host: HostAdapter;
  readonly domHub: DomEventHub;
  readonly lifecycle: HostLifecycleStream;
  readonly perf: PerfGovernor;
  readonly fontLoader: LocalFontLoader;
  setConfig(next: ApogeeConfig): void;
  setAdaptivePalette(next: AdaptivePalette | null): void;
  setWallpaperStatus(next: WallpaperStatus): void;
  dispose(): void;
}

export function createKernelTestHarness(options?: {
  config?: ApogeeConfig;
  adaptive?: AdaptivePalette | null;
  surfaceRole?: SurfaceRole;
  capabilities?: DaemonCapabilities | null;
  pointer?: HostPointerHub;
  activePlugins?: PluginId[];
}): KernelTestHarness {
  let cfg = options?.config ?? makeDefaultV4Config();
  let adaptive: AdaptivePalette | null = options?.adaptive ?? null;
  let wpStatus: WallpaperStatus = {
    workerRunning: false,
    paused: true,
    activeFps: 0,
    mediaUrl: null,
    backend: 'off',
    lastError: null,
  };
  const surfaceRole: SurfaceRole = options?.surfaceRole ?? 'primary';
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const perf = new PerfGovernor(host, { pollStreaming: surfaceRole !== 'sub-panel' });
  const fontLoader = new LocalFontLoader(
    { origin: 'http://127.0.0.1:45678', token: 'tok' },
    { doc: document, fetch: vi.fn() as unknown as typeof fetch }
  );
  const stateListeners = new Set<() => void>();

  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader,
    perf,
    rpc: {} as RpcClient,
    surfaceRole,
    locale: HOST_LOCALE_API,
    ...(options?.pointer ? { pointer: options.pointer } : {}),
    getConfig: () => cfg,
    patchConfig: vi.fn(),
    getCapabilities: () => options?.capabilities ?? null,
    getWallpaperStatus: () => wpStatus,
    getAdaptivePalette: () => adaptive,
    getTelemetry: () => null,
    getActivePlugins: () => options?.activePlugins ?? [],
    getDiagnostics: () => host.inspectDiagnostics(surfaceRole),
    onStateChange: (fn, signal) => {
      stateListeners.add(fn);
      signal.addEventListener('abort', () => stateListeners.delete(fn), { once: true });
    },
  };

  return {
    ctx,
    host,
    domHub,
    lifecycle,
    perf,
    fontLoader,
    setConfig(next) {
      cfg = next;
    },
    setAdaptivePalette(next) {
      adaptive = next;
    },
    setWallpaperStatus(next) {
      wpStatus = next;
    },
    dispose() {
      stateListeners.clear();
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
      fontLoader.dispose();
    },
  };
}
