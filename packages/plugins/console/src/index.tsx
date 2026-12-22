import type {
  ApogeePlugin,
  ApogeeUiLocale,
  HostLocaleState,
  PluginContext,
  RegionAFrame,
} from '@apogee/kernel';
import type {
  AdaptivePalette,
  ApogeeConfig,
  ApogeeConfigPatch,
  AuroraFrameRate,
  AuroraRippleConfig,
  ColorThemePreset,
  FontSyncPhase,
  FontSyncState,
  MotionTier,
  RecommendedFontStatus,
  RememberedStageSources,
  WallpaperSource,
} from '@apogee/protocol';
import {
  REDUCED_FADE_MS,
  SPRING_PRESETS,
  createGlidingIndicator,
  observeReducedMotion,
  resolveEffectiveMotionTier,
  type GlidingIndicatorHandle,
} from '@apogee/motion';
import {
  COLOR_THEME_PRESETS,
  COLOR_THEME_PRESET_ORDER,
  buildLinearGradientCss,
  buildUnifiedPointLightPatch,
  canFollowBackground,
  getSharedSoftGlassEngine,
  isMediaBackedStage,
  isStageActive,
  releaseSharedSoftGlassEngine,
  resolveColorTheme,
  type HostColorScheme,
  type HostThemeTokens,
  type ResolvedColorTheme,
  type SoftGlassEngine,
  type SurfaceHandle,
} from '@apogee/soft-glass';
import {
  HairlineSection,
  RangeRow,
  Segmented,
  ToggleRow,
  applyHostGeometry,
  applyMotionTier,
  createPresence,
  mountShadowSolid,
} from '@apogee/ui-kit';
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import consoleCss from './console.css?inline';
import {
  QUICK_LOCALE_OPTIONS,
  formatHostI18nDiagnostic,
  formatLocaleNativeName,
  getConsoleMessages,
} from './i18n';

type TabId = 'appearance' | 'background' | 'workbench' | 'system';

const TAB_ORDER: readonly TabId[] = ['appearance', 'background', 'workbench', 'system'];

const FALLBACK_SUPPORTED_LOCALES: readonly string[] = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko'];

function fallbackResolveUiLocale(locale: string | null | undefined): ApogeeUiLocale {
  if (!locale) return 'en';
  const trimmed = locale.trim();
  if (!trimmed || trimmed.length > 64 || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(trimmed)) {
    return 'en';
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'zh' || lower.startsWith('zh-')) {
    return /-(?:tw|hk|mo|hant)(?:$|-)/.test(lower) ? 'zh-TW' : 'zh-CN';
  }
  return 'en';
}

function readHostLocaleState(ctx: PluginContext, cfg: ApogeeConfig): HostLocaleState {
  if (typeof ctx.getHostLocale === 'function') {
    return ctx.getHostLocale();
  }
  const localeApi = ctx.locale;
  const supported = localeApi?.defaultSupportedLocales ?? FALLBACK_SUPPORTED_LOCALES;
  const effectiveLocale = cfg.i18n.enabled
    ? (localeApi
        ? localeApi.resolveEffectiveLocale(cfg.i18n.locale, supported)
        : cfg.i18n.locale && cfg.i18n.locale.toLowerCase() !== 'auto'
          ? cfg.i18n.locale
          : 'en')
    : ((localeApi
        ? localeApi.normalizeHostLocale(document.documentElement?.lang, supported)
        : document.documentElement?.lang) || 'en');
  return {
    effectiveLocale,
    uiLocale: localeApi
      ? localeApi.resolveApogeeUiLocale(effectiveLocale)
      : fallbackResolveUiLocale(effectiveLocale),
    officialEnabled: false,
    mode: cfg.i18n.enabled ? 'official-bridge' : 'off',
    supportedLocales: supported,
  };
}

function normalizeSelectedLocaleValue(
  ctx: PluginContext,
  rawLocale: string | undefined,
  supported: readonly string[]
): string {
  const trimmed = (rawLocale ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return 'auto';
  if (ctx.locale) {
    return ctx.locale.normalizeHostLocale(trimmed, supported) ?? 'auto';
  }
  const exact = supported.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return exact ?? 'auto';
}

const MONO_PRESETS: readonly { value: string; label: string }[] = [
  { value: 'Maple Mono', label: 'Maple Mono' },
  { value: 'JetBrains Mono', label: 'JetBrains' },
  { value: 'Cascadia Code', label: 'Cascadia' },
];

type SelectableStageKind =
  | 'none'
  | 'aurora-ripple'
  | 'static-image'
  | 'video-loop'
  | 'wallpaper-engine';

type WallpaperEngineCaptureMode = 'wallpaper-engine-baked' | 'wallpaper-engine-live';

const DEFAULT_AURORA_RIPPLE: AuroraRippleConfig = {
  frameRate: 'native',
  auroraIntensity: 0.3,
  dotWaveIntensity: 0.35,
  matrixOpacity: 0.4,
  motionSpeed: 1.0,
  edgeAurora: false,
  clickRipple: true,
  interactiveHover: true,
};

function readAuroraRippleConfig(cfg: ApogeeConfig): AuroraRippleConfig {
  const ar = cfg.wallpaper.auroraRipple;
  return ar ? { ...DEFAULT_AURORA_RIPPLE, ...ar } : DEFAULT_AURORA_RIPPLE;
}

/**
 * Builds an atomic protocol-aligned patch restoring every Apogee tuning parameter
 * to factory defaults while preserving the active `wallpaper.source` and saved
 * `rememberedSources` paths so resetting parameters never blanks the user's stage.
 */
export function buildDefaultConfigResetPatch(current: ApogeeConfig): ApogeeConfigPatch {
  return {
    theme: {
      colorScheme: { mode: 'preset', preset: 'prism' },
      motion: 'precision',
      smoothCaret: true,
      streamingInkFade: true,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: true,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: current.wallpaper.source,
      readabilityVeil: 0.0,
      pixelated: false,
      maxFps: 30,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: { ...DEFAULT_AURORA_RIPPLE },
      rememberedSources: readRememberedSources(current),
    },
    mascot: {
      enabled: false,
      variant: 'deepy',
      stackable: true,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: true,
      locale: 'auto',
      localizeSwarm: true,
    },
    telemetry: {
      enabled: true,
      showHomeDashboard: true,
      showQuotaBar: true,
    },
    workbench: {
      effortSlider: true,
      inlineDiff: true,
      omniViewer: true,
      chatMode: false,
      codeFolding: true,
      railOutline: true,
      contextMenuBtw: true,
      composerDraftGuard: true,
      projectPartitions: false,
    },
  };
}

const DEFAULT_REMEMBERED_SOURCES: RememberedStageSources = {
  staticImagePath: '',
  videoLoopPath: '',
  weWorkshopId: '',
  weBakedVideoPath: '',
  weSceneTitle: '',
};

function readRememberedSources(cfg: ApogeeConfig): RememberedStageSources {
  const rem = cfg.wallpaper.rememberedSources;
  return rem ? { ...DEFAULT_REMEMBERED_SOURCES, ...rem } : { ...DEFAULT_REMEMBERED_SOURCES };
}

function snapshotSourceIntoRemembered(
  source: WallpaperSource,
  remembered: RememberedStageSources
): RememberedStageSources {
  const next: RememberedStageSources = { ...DEFAULT_REMEMBERED_SOURCES, ...remembered };
  switch (source.kind) {
    case 'static-image': {
      const p = source.path.trim();
      if (p) next.staticImagePath = p;
      break;
    }
    case 'video-loop': {
      const p = source.path.trim();
      if (p) next.videoLoopPath = p;
      break;
    }
    case 'wallpaper-engine-baked': {
      const wid = source.workshop_id.trim();
      if (wid) next.weWorkshopId = wid;
      const baked = source.baked_video_path.trim();
      if (baked) next.weBakedVideoPath = baked;
      break;
    }
    case 'wallpaper-engine-live': {
      const wid = source.workshop_id.trim();
      if (wid) next.weWorkshopId = wid;
      const title = source.scene_title.trim();
      if (title) next.weSceneTitle = title;
      break;
    }
    case 'none':
    case 'aurora-ripple':
      break;
  }
  return next;
}

function isWallpaperEngineSource(source: WallpaperSource): boolean {
  return source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live';
}

function toSelectableStageKind(source: WallpaperSource): SelectableStageKind {
  if (source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live') {
    return 'wallpaper-engine';
  }
  return source.kind;
}

interface SoftGlassDiagnosticView {
  readonly surfaces: number;
  readonly uniqueFilters: number;
  readonly pointLight: string;
}

function parseRadiusPx(raw: string | null | undefined, fallback = 12): number {
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(32, parsed);
}

function buildConsoleMonoStack(primaryRaw: string): string {
  const clean = primaryRaw.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono';
  const quoted = /^[a-z0-9-]+$/i.test(clean) ? clean : `'${clean.replace(/'/g, "\\'")}'`;
  return `${quoted}, 'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace`;
}

const VIDEO_MEDIA_EXT_RE = /(?:^|[\\/])[^\\/]+\.(?:mp4|webm|mov|mkv|m4v)$/i;
const IMAGE_MEDIA_EXT_RE = /(?:^|[\\/])[^\\/]+\.(?:png|jpe?g|webp|avif|jxl|gif|bmp)$/i;

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/%[0-9a-fA-F]{2}/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

export function normalizeMediaPathInput(raw: string): string {
  let out = raw.trim();
  while (
    out.length >= 2 &&
    ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'")))
  ) {
    out = out.slice(1, -1).trim();
  }
  if (!out) return '';

  if (/^file:\/\//i.test(out)) {
    let rest = out.replace(/^file:\/\//i, '');
    if (/^localhost(?=\/)/i.test(rest)) {
      rest = rest.slice('localhost'.length);
    }
    const decoded = safeDecodeUriComponent(rest);
    if (!decoded) return '';

    const winDriveMatch = /^\/?([A-Za-z]:)([\\/].*)?$/.exec(decoded);
    if (winDriveMatch) {
      const drive = winDriveMatch[1];
      const tail = (winDriveMatch[2] ?? '').replace(/\//g, '\\');
      return `${drive}${tail}`;
    }

    if (!decoded.startsWith('/')) {
      return `\\\\${decoded.replace(/\//g, '\\')}`;
    }

    return decoded;
  }

  return out;
}

export function inferMediaSourceKind(
  mediaPath: string,
  fallbackKind: 'static-image' | 'video-loop'
): 'static-image' | 'video-loop' {
  if (VIDEO_MEDIA_EXT_RE.test(mediaPath)) return 'video-loop';
  if (IMAGE_MEDIA_EXT_RE.test(mediaPath)) return 'static-image';
  return fallbackKind;
}

function extractMediaPath(source: WallpaperSource): string {
  if (source.kind === 'static-image' || source.kind === 'video-loop') return source.path;
  if (source.kind === 'wallpaper-engine-baked') return source.baked_video_path;
  return '';
}

function extractWorkshopId(source: WallpaperSource): string {
  if (source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live') {
    return source.workshop_id;
  }
  return '';
}

function buildSourceForKind(
  kind: SelectableStageKind,
  current: WallpaperSource,
  remembered: RememberedStageSources,
  preferredWeMode: WallpaperEngineCaptureMode = 'wallpaper-engine-baked'
): WallpaperSource {
  switch (kind) {
    case 'none':
      return { kind: 'none' };
    case 'aurora-ripple':
      return { kind: 'aurora-ripple' };
    case 'static-image':
      return {
        kind: 'static-image',
        path: current.kind === 'static-image' ? current.path : remembered.staticImagePath,
      };
    case 'video-loop':
      return {
        kind: 'video-loop',
        path: current.kind === 'video-loop' ? current.path : remembered.videoLoopPath,
      };
    case 'wallpaper-engine':
      if (current.kind === 'wallpaper-engine-baked' || current.kind === 'wallpaper-engine-live') {
        return current;
      }
      return preferredWeMode === 'wallpaper-engine-live'
        ? {
            kind: 'wallpaper-engine-live',
            workshop_id: remembered.weWorkshopId,
            scene_title: remembered.weSceneTitle,
          }
        : {
            kind: 'wallpaper-engine-baked',
            workshop_id: remembered.weWorkshopId,
            baked_video_path: remembered.weBakedVideoPath,
          };
  }
}

function readSafeHostTokens(ctx: PluginContext): HostThemeTokens | null {
  return typeof ctx.host.readHostThemeTokens === 'function'
    ? ctx.host.readHostThemeTokens()
    : null;
}

function hostTokensSignature(tokens: HostThemeTokens | null): string {
  if (!tokens) return '';
  return [
    tokens.background ?? '',
    tokens.foreground ?? '',
    tokens.primary ?? '',
    tokens.primaryForeground ?? '',
    tokens.link ?? '',
    tokens.success ?? '',
    tokens.warning ?? '',
    tokens.error ?? '',
    tokens.codeForeground ?? '',
  ].join('|');
}

function applyResolvedHostTokens(hostEl: HTMLElement, resolved: ResolvedColorTheme): void {
  hostEl.setAttribute('data-scheme', resolved.scheme);
  hostEl.setAttribute(
    'data-color-theme',
    resolved.source === 'preset' ? resolved.preset : resolved.source
  );
  hostEl.style.setProperty('--ap-surface-0', resolved.zoneA);
  hostEl.style.setProperty('--ap-surface-1', resolved.zoneB);
  hostEl.style.setProperty('--ap-ink-primary', resolved.ink);
  hostEl.style.setProperty('--ap-ink-muted', resolved.inkMuted);
  hostEl.style.setProperty('--ap-accent', resolved.accent);
  hostEl.style.setProperty('--ap-on-accent', resolved.onAccent);
  hostEl.style.setProperty('--ap-accent-muted', resolved.accentSoft);
  hostEl.style.setProperty('--ap-hairline', resolved.hairline);
  hostEl.style.setProperty('--ap-hairline-strong', resolved.hairlineStrong);
  hostEl.style.setProperty('--ap-top-sheen', resolved.topSheen);
  hostEl.style.setProperty('--ap-success', resolved.success);
  hostEl.style.setProperty('--ap-warning', resolved.warning);
  hostEl.style.setProperty('--ap-error', resolved.error);
  hostEl.style.setProperty('--ap-link', resolved.link);
}

const TRIGGER_STYLE_ID = 'apogee-console-trigger-css';

const EMBEDDED_TRIGGER_CSS = `
[data-apogee-trigger='1'] {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  margin: 0 0 0 4px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: transparent;
  color: var(--secondary-foreground, var(--apogee-ink-muted, #bcbdc6));
  font-family: var(--apogee-font-sans, system-ui, sans-serif);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0;
  cursor: pointer;
  user-select: none;
  outline: none;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition:
    background-color var(--ap-dur-micro, 110ms) var(--ap-ease-micro, cubic-bezier(0.2, 0, 0, 1)),
    color var(--ap-dur-micro, 110ms) var(--ap-ease-micro, cubic-bezier(0.2, 0, 0, 1));
}
[data-apogee-trigger='1']:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: var(--foreground, var(--apogee-ink, #ffffff));
}
[data-apogee-trigger='1'][aria-expanded='true'] {
  background: var(--apogee-accent-soft, rgba(91, 140, 255, 0.16));
  color: var(--apogee-accent, #5b8cff);
}
[data-apogee-trigger='1']:focus-visible {
  outline: 2px solid var(--apogee-accent, #5b8cff);
  outline-offset: 1px;
}
`.trim();

function ensureTriggerStyle(): HTMLStyleElement {
  let styleEl = document.getElementById(TRIGGER_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = TRIGGER_STYLE_ID;
    styleEl.setAttribute('data-apogee-owned', '1');
    styleEl.textContent = EMBEDDED_TRIGGER_CSS;
    (document.head ?? document.documentElement).appendChild(styleEl);
  }
  return styleEl;
}

/**
 * Apogee Console (远地点控制中心) — Native-geometry-mirrored Shadow DOM Soft Glass rail
 * triggered by a native-embedded `A` titlebar button (`-webkit-app-region: no-drag`).
 * Exposes the unified Color Scheme grid, minimal Soft Glass controls
 * (Master Intensity + Pure White Light), and unified 5-source Stage selector.
 */
const consolePlugin: ApogeePlugin = {
  id: 'console',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const initialCfg = ctx.getConfig();
    let lastSyncedSourceKind: WallpaperSource['kind'] = initialCfg.wallpaper.source.kind;
    let lastSyncedMediaPath = extractMediaPath(initialCfg.wallpaper.source);
    let mediaInputFocused = false;
    let lastSyncedWorkshopId = extractWorkshopId(initialCfg.wallpaper.source);
    let workshopInputFocused = false;
    let lastSyncedMonoFamily = initialCfg.typography.monoFamily;
    let monoInputFocused = false;
    let lastObservedHostScheme: HostColorScheme = ctx.host.detectHostColorScheme();
    const initialHostTokens = readSafeHostTokens(ctx);
    let lastObservedHostTokensSig = hostTokensSignature(initialHostTokens);
    let preferredWeMode: WallpaperEngineCaptureMode =
      initialCfg.wallpaper.source.kind === 'wallpaper-engine-live'
        ? 'wallpaper-engine-live'
        : 'wallpaper-engine-baked';

    const [open, setOpen] = createSignal(false);
    const [embeddedTriggerActive, setEmbeddedTriggerActive] = createSignal(false);
    const [tab, setTab] = createSignal<TabId>('appearance');
    const [cfg, setCfg] = createSignal<ApogeeConfig>(initialCfg);
    const [hostScheme, setHostScheme] = createSignal<HostColorScheme>(lastObservedHostScheme);
    const [hostTokensSig, setHostTokensSig] = createSignal<HostThemeTokens | null>(
      initialHostTokens
    );
    const [adaptiveSig, setAdaptiveSig] = createSignal<AdaptivePalette | null>(
      ctx.getAdaptivePalette()
    );
    const [hostLocale, setHostLocale] = createSignal<HostLocaleState>(
      readHostLocaleState(ctx, initialCfg)
    );
    const [motionTier, setMotionTier] = createSignal<MotionTier>(
      resolveEffectiveMotionTier(initialCfg.theme.motion, window)
    );
    const [mediaPathDraft, setMediaPathDraft] = createSignal<string>(lastSyncedMediaPath);
    const [workshopIdDraft, setWorkshopIdDraft] = createSignal<string>(lastSyncedWorkshopId);
    const [monoFamilyDraft, setMonoFamilyDraft] = createSignal<string>(lastSyncedMonoFamily);
    const [followBgTooltipOpen, setFollowBgTooltipOpen] = createSignal(false);
    const [followBgGuideOpen, setFollowBgGuideOpen] = createSignal(false);
    const [stageSourceHighlight, setStageSourceHighlight] = createSignal(false);
    const [resetDefaultsDone, setResetDefaultsDone] = createSignal(false);
    const [activity, setActivity] = createSignal(ctx.perf.state);
    const [wpStatus, setWpStatus] = createSignal(ctx.getWallpaperStatus());
    const [telemetry, setTelemetry] = createSignal(ctx.getTelemetry());
    const [fontSyncState, setFontSyncState] = createSignal<FontSyncState | null>(
      ctx.getFontSyncState?.() ?? null
    );
    const [recommendedFonts, setRecommendedFonts] = createSignal<readonly RecommendedFontStatus[]>(
      (() => {
        const synced = ctx.getFontSyncState?.()?.fonts;
        if (synced && synced.length > 0) return synced;
        return ctx.getCapabilities()?.recommendedFonts ?? [];
      })()
    );
    const [diag, setDiag] = createSignal(ctx.getDiagnostics());
    const initialRegionAFrame = ctx.host.measureRegionAFrame();
    const [regionAFrame, setRegionAFrame] = createSignal<RegionAFrame | null>(initialRegionAFrame);
    const [softGlassDiag, setSoftGlassDiag] = createSignal<SoftGlassDiagnosticView>({
      surfaces: 0,
      uniqueFilters: 0,
      pointLight: 'off',
    });

    let followBgTooltipTimer: ReturnType<typeof setTimeout> | null = null;
    let followBgGuideTimer: ReturnType<typeof setTimeout> | null = null;
    let stageHighlightTimer: ReturnType<typeof setTimeout> | null = null;
    let resetDefaultsTimer: ReturnType<typeof setTimeout> | null = null;

    const clearFollowBgTimers = () => {
      if (followBgTooltipTimer !== null) {
        clearTimeout(followBgTooltipTimer);
        followBgTooltipTimer = null;
      }
      if (followBgGuideTimer !== null) {
        clearTimeout(followBgGuideTimer);
        followBgGuideTimer = null;
      }
      if (stageHighlightTimer !== null) {
        clearTimeout(stageHighlightTimer);
        stageHighlightTimer = null;
      }
      if (resetDefaultsTimer !== null) {
        clearTimeout(resetDefaultsTimer);
        resetDefaultsTimer = null;
      }
    };

    const initialMsg = getConsoleMessages(hostLocale().uiLocale);
    const triggerStyleEl = ensureTriggerStyle();
    const embeddedBtn = document.createElement('button');
    embeddedBtn.type = 'button';
    embeddedBtn.setAttribute('data-apogee-owned', '1');
    embeddedBtn.setAttribute('data-apogee-trigger', '1');
    embeddedBtn.setAttribute('aria-label', initialMsg.triggerAria);
    embeddedBtn.setAttribute('aria-expanded', 'false');
    embeddedBtn.title = initialMsg.triggerTitle;
    embeddedBtn.textContent = 'A';

    const syncTriggerLocalization = (nextLocale: HostLocaleState) => {
      const m = getConsoleMessages(nextLocale.uiLocale);
      embeddedBtn.setAttribute('aria-label', m.triggerAria);
      embeddedBtn.title = m.triggerTitle;
    };

    let hostEl: HTMLElement | null = null;
    let railEl: HTMLElement | null = null;
    let railPlateEl: HTMLDivElement | null = null;
    let railMounted = false;
    let railEngine: SoftGlassEngine | null = null;
    let ownsEngineRef = false;
    let railHandle: SurfaceHandle | null = null;
    let panelRadiusPx = parseRadiusPx(ctx.host.sampleHostGeometry().radiusPanel, 12);
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();
    let triggerSyncQueued = false;
    let observedTriggerRoots: HTMLElement[] = [];
    let triggerObserverAc: AbortController | null = null;
    let diagPollId: ReturnType<typeof setInterval> | null = null;
    let localeRemountTimer: ReturnType<typeof setTimeout> | null = null;
    let geometrySyncQueued = false;

    const readSoftGlassDiagnostics = () => {
      const m = getConsoleMessages(hostLocale().uiLocale);
      if (!railEngine || railEngine.isDisposed()) {
        setSoftGlassDiag({ surfaces: 0, uniqueFilters: 0, pointLight: m.system.off });
        return;
      }
      const pool = railEngine.getFilterPoolStats();
      const pl = railEngine.getPointLightStats();
      let plLabel: string;
      if (railEngine.isSuspended()) {
        plLabel = `${pl.backend} · ${m.system.pointLightSuspended}`;
      } else if (!pl.active && pl.fps <= 0.1) {
        plLabel = `${pl.backend} · ${m.system.pointLightIdle}`;
      } else {
        plLabel = `${pl.backend} · ${Math.round(pl.fps)} fps`;
      }
      setSoftGlassDiag({
        surfaces: railEngine.getSurfaceCount(),
        uniqueFilters: pool.uniqueFilters,
        pointLight: plLabel,
      });
    };

    const stopDiagPoll = () => {
      if (diagPollId !== null) {
        clearInterval(diagPollId);
        diagPollId = null;
      }
    };

    const syncDiagPoll = () => {
      stopDiagPoll();
      if (!signal.aborted && open() && tab() === 'system') {
        readSoftGlassDiagnostics();
        diagPollId = setInterval(() => {
          if (signal.aborted || !open() || tab() !== 'system') {
            stopDiagPoll();
            return;
          }
          readSoftGlassDiagnostics();
        }, 500);
      }
    };

    const detachRailGlass = () => {
      if (railHandle) {
        try {
          railHandle.dispose();
        } catch {
          // Ignore already disposed handle.
        }
        railHandle = null;
      }
      if (railPlateEl) {
        railPlateEl.removeAttribute('data-apogee-glass-attached');
      }
      if (railEl) {
        railEl.removeAttribute('data-apogee-glass-host');
        railEl.removeAttribute('data-apogee-glass-attached');
        railEl.removeAttribute('data-apogee-soft-glass');
      }
      if (railEngine && !railEngine.isDisposed()) {
        railEngine.notifySurfaceOrderChanged();
      }
      if (ownsEngineRef) {
        ownsEngineRef = false;
        railEngine = null;
        releaseSharedSoftGlassEngine(document);
      } else {
        railEngine = null;
      }
      readSoftGlassDiagnostics();
    };

    const syncRailGlass = () => {
      if (
        signal.aborted ||
        !railMounted ||
        !railEl ||
        !railEl.isConnected ||
        !railPlateEl ||
        !railPlateEl.isConnected
      ) {
        detachRailGlass();
        return;
      }
      if (!railEngine || railEngine.isDisposed()) {
        railEngine = getSharedSoftGlassEngine(document);
        ownsEngineRef = true;
      }
      railEngine.updatePointLight(
        buildUnifiedPointLightPatch(
          cfg(),
          ctx.host.detectHostColorScheme(),
          latestAdaptive,
          readSafeHostTokens(ctx)
        )
      );

      if (!railHandle) {
        railEl.setAttribute('data-apogee-soft-glass', '1');
        railEl.setAttribute('data-apogee-glass-host', 'leaf-plate');
        railPlateEl.setAttribute('data-apogee-glass-attached', '1');
        railHandle = railEngine.attachSurface(railPlateEl, {
          shape: { kind: 'rect' },
          params: {
            cornerRadius: panelRadiusPx,
            squircleExponent: 2.0,
          },
          viewportCulling: false,
          pointLightLayer: 'local-underlay',
          label: 'console-rail',
        });
        railEngine.notifySurfaceOrderChanged();
      } else {
        railHandle.updateParams({ cornerRadius: panelRadiusPx });
      }
      readSoftGlassDiagnostics();
    };

    const setConsoleOpen = (nextOrUpdater: boolean | ((prev: boolean) => boolean)) => {
      setOpen((prev) => {
        const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        embeddedBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
        if (next) {
          syncGeometry();
        } else {
          stopDiagPoll();
        }
        return next;
      });
      syncDiagPoll();
    };

    embeddedBtn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        setConsoleOpen((v) => !v);
      },
      { signal }
    );

    const detachTriggerObservers = () => {
      triggerObserverAc?.abort();
      triggerObserverAc = null;
      observedTriggerRoots = [];
    };

    const syncEmbeddedTrigger = () => {
      if (signal.aborted || triggerSyncQueued) return;
      triggerSyncQueued = true;
      ctx.domHub.scheduleRead(() => {
        triggerSyncQueued = false;
        if (signal.aborted) return;
        const anchor = ctx.host.getTitleBarActionAnchor();
        const roots = [...ctx.host.getLayoutObservationRoots()];
        const anchorParent = anchor?.parentElement;
        const shellEl = ctx.host.getSlot('shell');
        if (
          anchorParent &&
          anchorParent !== document.body &&
          anchorParent !== document.documentElement &&
          anchorParent !== shellEl &&
          !roots.some((r) => r === anchorParent || r.contains(anchorParent))
        ) {
          roots.push(anchorParent);
        }
        const rootsChanged =
          roots.length !== observedTriggerRoots.length ||
          roots.some((r, idx) => r !== observedTriggerRoots[idx]);

        if (rootsChanged) {
          detachTriggerObservers();
          if (roots.length > 0 && !signal.aborted) {
            const ac = new AbortController();
            triggerObserverAc = ac;
            observedTriggerRoots = [...roots];
            for (const rootEl of roots) {
              ctx.domHub.observeMutations(
                rootEl,
                { childList: true, subtree: true },
                (records) => {
                  if (signal.aborted) return;
                  const anchorParent = embeddedBtn.parentElement;
                  if (
                    embeddedBtn.isConnected &&
                    anchorParent &&
                    anchorParent.isConnected &&
                    typeof ctx.host.isAuxSplitTransitioning === 'function' &&
                    ctx.host.isAuxSplitTransitioning()
                  ) {
                    return;
                  }
                  for (const rec of records) {
                    if (
                      rec.target instanceof HTMLElement &&
                      rec.target.closest('[data-apogee-owned="1"]')
                    ) {
                      continue;
                    }
                    if (
                      typeof ctx.host.isIgnorableStreamingMutationRecord === 'function'
                        ? ctx.host.isIgnorableStreamingMutationRecord(rec)
                        : ctx.host.isStreamingTextMutationTarget(rec.target)
                    ) {
                      continue;
                    }
                    // When the embedded trigger is already mounted in a live titlebar toolbar,
                    // ignore unrelated deep content mutations (e.g. diff virtualizer line swaps)
                    // that neither contain nor descend from the trigger's toolbar container.
                    if (
                      embeddedBtn.isConnected &&
                      anchorParent &&
                      anchorParent.isConnected &&
                      rec.target instanceof Node &&
                      rec.target !== anchorParent &&
                      !rec.target.contains(embeddedBtn) &&
                      !anchorParent.contains(rec.target)
                    ) {
                      continue;
                    }
                    syncEmbeddedTrigger();
                    break;
                  }
                },
                ac.signal
              );
            }
          }
        }

        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted) return;
          if (anchor && anchor.isConnected) {
            if (embeddedBtn.parentElement !== anchor || anchor.lastElementChild !== embeddedBtn) {
              anchor.appendChild(embeddedBtn);
            }
            embeddedBtn.setAttribute('aria-expanded', open() ? 'true' : 'false');
            setEmbeddedTriggerActive(true);
          } else {
            if (embeddedBtn.isConnected) {
              embeddedBtn.remove();
            }
            setEmbeddedTriggerActive(false);
          }
        });
      });
    };

    let lastTitlebarHeightPx =
      initialRegionAFrame && Number.isFinite(initialRegionAFrame.titlebarHeight)
        ? Math.max(0, Math.round(initialRegionAFrame.titlebarHeight))
        : 46;

    const applyTitlebarHeightVar = (el: HTMLElement, frame: RegionAFrame | null): boolean => {
      const nextPx =
        frame && Number.isFinite(frame.titlebarHeight)
          ? Math.max(0, Math.round(frame.titlebarHeight))
          : 46;
      const changed = nextPx !== lastTitlebarHeightPx;
      lastTitlebarHeightPx = nextPx;
      el.style.setProperty('--ap-titlebar-height', `${nextPx}px`);
      return changed;
    };

    const syncGeometry = () => {
      if (!hostEl || signal.aborted || geometrySyncQueued) return;
      geometrySyncQueued = true;
      ctx.domHub.scheduleRead(() => {
        geometrySyncQueued = false;
        if (signal.aborted) return;
        const geom = ctx.host.sampleHostGeometry();
        const frame = ctx.host.measureRegionAFrame();
        const nextRadius = parseRadiusPx(geom.radiusPanel, 12);
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !hostEl) return;
          applyHostGeometry(hostEl, geom);
          hostEl.style.setProperty('--ap-trigger-right', '176px');
          const titlebarChanged = applyTitlebarHeightVar(hostEl, frame);
          setRegionAFrame(frame);
          if (Math.abs(nextRadius - panelRadiusPx) >= 0.5) {
            panelRadiusPx = nextRadius;
            if (railHandle) {
              railHandle.updateParams({ cornerRadius: panelRadiusPx });
            }
          }
          if (titlebarChanged && railEngine && !railEngine.isDisposed()) {
            railEngine.notifySurfacePositionChanged();
          }
          readSoftGlassDiagnostics();
        });
      });
    };

    const syncPaletteAttr = (nextCfg: ApogeeConfig) => {
      if (!hostEl) return;
      const scheme = ctx.host.detectHostColorScheme();
      const hostTokens = readSafeHostTokens(ctx);
      lastObservedHostScheme = scheme;
      lastObservedHostTokensSig = hostTokensSignature(hostTokens);
      setHostScheme(scheme);
      setHostTokensSig(hostTokens);
      const effectiveTier = resolveEffectiveMotionTier(nextCfg.theme.motion, window);
      setMotionTier(effectiveTier);
      applyMotionTier(hostEl, effectiveTier);

      hostEl.style.setProperty('--ap-font-mono', buildConsoleMonoStack(nextCfg.typography.monoFamily));
      if (isStageActive(nextCfg.wallpaper.source)) {
        hostEl.setAttribute('data-stage-active', '1');
      } else {
        hostEl.removeAttribute('data-stage-active');
      }

      const resolved = resolveColorTheme(nextCfg, scheme, latestAdaptive, hostTokens);
      applyResolvedHostTokens(hostEl, resolved);
    };

    const syncDraftsFromConfig = (nextCfg: ApogeeConfig) => {
      const nextSourceKind = nextCfg.wallpaper.source.kind;
      const sourceKindChanged = nextSourceKind !== lastSyncedSourceKind;
      lastSyncedSourceKind = nextSourceKind;

      const nextMediaPath = extractMediaPath(nextCfg.wallpaper.source);
      if (nextMediaPath !== lastSyncedMediaPath || sourceKindChanged) {
        if (!mediaInputFocused) {
          setMediaPathDraft(nextMediaPath);
        }
        lastSyncedMediaPath = nextMediaPath;
      }

      const nextWorkshopId = extractWorkshopId(nextCfg.wallpaper.source);
      if (nextWorkshopId !== lastSyncedWorkshopId || sourceKindChanged) {
        if (!workshopInputFocused) {
          setWorkshopIdDraft(nextWorkshopId);
        }
        lastSyncedWorkshopId = nextWorkshopId;
      }

      if (
        nextCfg.wallpaper.source.kind === 'wallpaper-engine-baked' ||
        nextCfg.wallpaper.source.kind === 'wallpaper-engine-live'
      ) {
        preferredWeMode = nextCfg.wallpaper.source.kind;
      }

      const nextMonoFamily = nextCfg.typography.monoFamily;
      if (nextMonoFamily !== lastSyncedMonoFamily) {
        if (!monoInputFocused) {
          setMonoFamilyDraft(nextMonoFamily);
        }
        lastSyncedMonoFamily = nextMonoFamily;
      }
    };

    const syncFontStatus = (nextState?: FontSyncState | null) => {
      const state = nextState !== undefined ? nextState : (ctx.getFontSyncState?.() ?? null);
      setFontSyncState(state);
      const nextFonts =
        state && state.fonts.length > 0
          ? state.fonts
          : (ctx.getCapabilities()?.recommendedFonts ?? []);
      setRecommendedFonts(nextFonts);
    };

    const syncAll = () => {
      const nextCfg = ctx.getConfig();
      const nextLocale = readHostLocaleState(ctx, nextCfg);
      latestAdaptive = ctx.getAdaptivePalette();
      setAdaptiveSig(latestAdaptive);
      setCfg(nextCfg);
      setHostLocale(nextLocale);
      syncTriggerLocalization(nextLocale);
      syncDraftsFromConfig(nextCfg);
      setActivity(ctx.perf.state);
      setWpStatus(ctx.getWallpaperStatus());
      setTelemetry(ctx.getTelemetry());
      syncFontStatus();
      setDiag(ctx.getDiagnostics());
      syncPaletteAttr(nextCfg);
      if (railMounted && railEl) {
        syncRailGlass();
      }
      syncGeometry();
      syncEmbeddedTrigger();
    };

    ctx.onStateChange(syncAll, signal);
    ctx.onFontSyncStatus?.((nextState) => {
      if (signal.aborted) return;
      syncFontStatus(nextState);
    }, signal);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setConsoleOpen((v) => !v);
      } else if (e.key === 'Escape' && open()) {
        const activeInShadow = hostEl?.shadowRoot?.activeElement;
        if (
          activeInShadow instanceof HTMLInputElement ||
          activeInShadow instanceof HTMLSelectElement
        ) {
          e.preventDefault();
          activeInShadow.blur();
          return;
        }
        setConsoleOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener(
      'resize',
      () => {
        if (open()) {
          syncGeometry();
        }
        syncEmbeddedTrigger();
      },
      { passive: true, signal }
    );

    hostEl = mountShadowSolid(
      'apogee-console-host',
      consoleCss,
      () => {
        const c = cfg;
        const msg = createMemo(() => getConsoleMessages(hostLocale().uiLocale));
        const resolvedTheme = createMemo(() =>
          resolveColorTheme(c(), hostScheme(), adaptiveSig(), hostTokensSig())
        );
        const canFollowBg = createMemo(() => canFollowBackground(c().wallpaper.source));
        const activeColorSelection = createMemo(
          (): ColorThemePreset | 'follow-host' | 'follow-background' => {
            const cs = c().theme.colorScheme;
            if (cs.mode === 'follow-host') {
              return 'follow-host';
            }
            if (cs.mode === 'follow-background' && canFollowBg()) {
              return 'follow-background';
            }
            return cs.preset;
          }
        );

        const colorPresetOptions = createMemo(() => {
          const labels = msg().colorThemes;
          const scheme = hostScheme();
          return COLOR_THEME_PRESET_ORDER.map((id) => {
            const tokens = COLOR_THEME_PRESETS[id][scheme];
            return {
              id,
              label: labels[id],
              accent: tokens.accent,
              gradient: buildLinearGradientCss(tokens.uiGradientStops),
            };
          });
        });

        const followHostPreview = createMemo(() => {
          const preview = resolveColorTheme(
            {
              ...c(),
              theme: {
                ...c().theme,
                colorScheme: { mode: 'follow-host', preset: c().theme.colorScheme.preset },
              },
            },
            hostScheme(),
            null,
            hostTokensSig()
          );
          return {
            accent: preview.accent,
            gradient: buildLinearGradientCss(preview.uiGradientStops),
          };
        });

        const followBgPreview = createMemo(() => {
          const scheme = hostScheme();
          const adaptive = adaptiveSig();
          if (adaptive) {
            const tok = scheme === 'light' ? adaptive.light : adaptive.dark;
            const stops =
              tok.uiGradientStops && tok.uiGradientStops.length >= 2
                ? tok.uiGradientStops
                : adaptive.lightStops && adaptive.lightStops.length >= 2
                  ? adaptive.lightStops
                  : [tok.accent, tok.gradientEnd];
            return {
              accent: tok.accent,
              gradient: buildLinearGradientCss(stops),
            };
          }
          const fallback = COLOR_THEME_PRESETS[c().theme.colorScheme.preset][scheme];
          return {
            accent: fallback.accent,
            gradient: buildLinearGradientCss(fallback.uiGradientStops),
          };
        });

        const motionTierOptions = createMemo(
          (): readonly { value: MotionTier; label: string }[] => {
            const m = msg().motionTiers;
            return [
              { value: 'precision', label: m.precision },
              { value: 'reduced', label: m.reduced },
              { value: 'off', label: m.off },
            ];
          }
        );
        const stageSourceOptions = createMemo(
          (): readonly { value: SelectableStageKind; label: string; fullWidth?: boolean }[] => {
            const m = msg().stageSources;
            return [
              { value: 'none', label: m.none },
              { value: 'aurora-ripple', label: m.auroraRipple },
              { value: 'static-image', label: m.staticImage },
              { value: 'video-loop', label: m.videoLoop },
              { value: 'wallpaper-engine', label: m.wallpaperEngine, fullWidth: true },
            ];
          }
        );
        const weModeOptions = createMemo(
          (): readonly { value: WallpaperEngineCaptureMode; label: string }[] => {
            const w = msg().wallpaperEngine;
            return [
              { value: 'wallpaper-engine-baked', label: w.baked },
              { value: 'wallpaper-engine-live', label: w.live },
            ];
          }
        );
        const auroraFrameRateOptions = createMemo(
          (): readonly { value: AuroraFrameRate; label: string }[] => {
            const m = msg().frameRates;
            return [
              { value: 'native', label: m.native },
              { value: '60', label: m.fps60 },
              { value: '30', label: m.fps30 },
            ];
          }
        );
        const handleRestoreDefaults = () => {
          clearFollowBgTimers();
          setFollowBgTooltipOpen(false);
          setFollowBgGuideOpen(false);
          setStageSourceHighlight(false);
          setMonoFamilyDraft('Maple Mono');
          lastSyncedMonoFamily = 'Maple Mono';
          if (monoInputEl && monoInputEl.value !== 'Maple Mono') {
            monoInputEl.value = 'Maple Mono';
          }
          ctx.patchConfig(buildDefaultConfigResetPatch(c()));
          setResetDefaultsDone(true);
          resetDefaultsTimer = setTimeout(() => {
            resetDefaultsTimer = null;
            if (!signal.aborted) {
              setResetDefaultsDone(false);
            }
          }, 1400);
        };
        const isMacHost = createMemo(() => {
          const capPlatform = ctx.getCapabilities()?.platform;
          if (capPlatform) return capPlatform === 'macos';
          return /mac/i.test(navigator.platform || navigator.userAgent || '');
        });
        const effectiveRecommendedFonts = createMemo((): readonly RecommendedFontStatus[] => {
          const st = fontSyncState();
          if (st && st.fonts.length > 0) return st.fonts;
          return recommendedFonts();
        });
        const missingFonts = createMemo(() =>
          effectiveRecommendedFonts().filter((f) => f.source === 'missing')
        );
        const fontSyncPhase = createMemo((): FontSyncPhase => fontSyncState()?.phase ?? 'idle');
        const isFontSyncActive = createMemo(() => {
          const p = fontSyncPhase();
          return p === 'downloading' || p === 'verifying' || p === 'extracting';
        });
        const showFontSyncCard = createMemo(() => {
          const p = fontSyncPhase();
          if (p === 'downloading' || p === 'verifying' || p === 'extracting' || p === 'failed') {
            return true;
          }
          return missingFonts().length > 0;
        });
        const fontSyncProgressPct = createMemo(() => {
          const st = fontSyncState();
          if (!st) return 0;
          if (st.phase === 'verifying' || st.phase === 'extracting') return 100;
          if (st.bytesTotal > 0) {
            return Math.max(0, Math.min(100, Math.round((st.bytesDownloaded / st.bytesTotal) * 100)));
          }
          return 0;
        });
        const fontSyncStatusLabel = createMemo(() => {
          const st = fontSyncState();
          const fs = msg().fontSync;
          if (!st) return '';
          const phaseText =
            st.phase === 'verifying'
              ? fs.phaseVerifying
              : st.phase === 'extracting'
                ? fs.phaseExtracting
                : fs.phaseDownloading;
          const activeFont = st.activeFontId
            ? (effectiveRecommendedFonts().find((f) => f.id === st.activeFontId)?.family ??
              st.activeFontId)
            : '';
          return activeFont ? `${phaseText} · ${activeFont}` : phaseText;
        });
        const fontSyncBytesLabel = createMemo(() => {
          const st = fontSyncState();
          if (!st) return '';
          if (st.phase === 'verifying' || st.phase === 'extracting') return '100%';
          if (st.bytesTotal > 0) {
            const dlMb = (st.bytesDownloaded / (1024 * 1024)).toFixed(1);
            const totalMb = (st.bytesTotal / (1024 * 1024)).toFixed(1);
            return `${dlMb} / ${totalMb} MB (${fontSyncProgressPct()}%)`;
          }
          if (st.bytesDownloaded > 0) {
            return `${(st.bytesDownloaded / (1024 * 1024)).toFixed(1)} MB`;
          }
          return `${fontSyncProgressPct()}%`;
        });
        const tabItems = createMemo((): readonly (readonly [TabId, string])[] => {
          const t = msg().tabs;
          return [
            ['appearance', t.appearance],
            ['background', t.background],
            ['workbench', t.workbench],
            ['system', t.system],
          ];
        });
        const allLocaleCodes = createMemo((): readonly string[] => [
          'auto',
          ...hostLocale().supportedLocales,
        ]);
        const quickLocaleCodes = createMemo((): readonly string[] => {
          const supported = new Set(hostLocale().supportedLocales.map((s) => s.toLowerCase()));
          return QUICK_LOCALE_OPTIONS.filter(
            (code) => code === 'auto' || supported.has(code.toLowerCase())
          );
        });
        const selectedLocaleValue = createMemo(() =>
          normalizeSelectedLocaleValue(ctx, c().i18n.locale, hostLocale().supportedLocales)
        );
        const applyLocaleSelection = (nextLocale: string) => {
          ctx.patchConfig({
            i18n: {
              ...c().i18n,
              enabled: true,
              locale: nextLocale,
            },
          });
        };

        let mediaInputEl: HTMLInputElement | null = null;
        let workshopInputEl: HTMLInputElement | null = null;
        let monoInputEl: HTMLInputElement | null = null;
        let localeSelectEl: HTMLSelectElement | null = null;

        createEffect(() => {
          if (canFollowBg()) {
            setFollowBgTooltipOpen(false);
            setFollowBgGuideOpen(false);
          }
        });

        createEffect(() => {
          const targetVal = selectedLocaleValue();
          void allLocaleCodes();
          if (localeSelectEl && localeSelectEl.value !== targetVal) {
            localeSelectEl.value = targetVal;
          }
        });
        const stopInputEvent = (e: Event) => {
          e.stopPropagation();
        };
        const applyMediaPath = (rawOverride?: string) => {
          const src = c().wallpaper.source;
          if (
            src.kind !== 'static-image' &&
            src.kind !== 'video-loop' &&
            src.kind !== 'wallpaper-engine-baked'
          ) {
            return;
          }
          const raw = rawOverride ?? mediaInputEl?.value ?? mediaPathDraft();
          const normalized = normalizeMediaPathInput(raw);
          setMediaPathDraft(normalized);
          if (mediaInputEl && mediaInputEl.value !== normalized) {
            mediaInputEl.value = normalized;
          }
          const baseRemembered = snapshotSourceIntoRemembered(src, readRememberedSources(c()));
          if (src.kind === 'wallpaper-engine-baked') {
            const nextRemembered: RememberedStageSources = {
              ...baseRemembered,
              weBakedVideoPath: normalized,
            };
            ctx.patchConfig({
              wallpaper: {
                ...c().wallpaper,
                source: {
                  kind: 'wallpaper-engine-baked',
                  workshop_id: src.workshop_id,
                  baked_video_path: normalized,
                },
                rememberedSources: nextRemembered,
              },
            });
            return;
          }
          const kind = inferMediaSourceKind(normalized, src.kind);
          const nextRemembered: RememberedStageSources =
            kind === 'static-image'
              ? { ...baseRemembered, staticImagePath: normalized }
              : { ...baseRemembered, videoLoopPath: normalized };
          ctx.patchConfig({
            wallpaper: {
              ...c().wallpaper,
              source: { kind, path: normalized },
              rememberedSources: nextRemembered,
            },
          });
        };
        const applyWorkshopId = (rawOverride?: string) => {
          const src = c().wallpaper.source;
          if (src.kind !== 'wallpaper-engine-baked' && src.kind !== 'wallpaper-engine-live') {
            return;
          }
          const nextId = (rawOverride ?? workshopInputEl?.value ?? workshopIdDraft()).trim();
          setWorkshopIdDraft(nextId);
          if (workshopInputEl && workshopInputEl.value !== nextId) {
            workshopInputEl.value = nextId;
          }
          const baseRemembered = snapshotSourceIntoRemembered(src, readRememberedSources(c()));
          const nextRemembered: RememberedStageSources = {
            ...baseRemembered,
            weWorkshopId: nextId,
          };
          const nextSource: WallpaperSource =
            src.kind === 'wallpaper-engine-baked'
              ? {
                  kind: 'wallpaper-engine-baked',
                  workshop_id: nextId,
                  baked_video_path: src.baked_video_path,
                }
              : {
                  kind: 'wallpaper-engine-live',
                  workshop_id: nextId,
                  scene_title: src.scene_title,
                };
          ctx.patchConfig({
            wallpaper: {
              ...c().wallpaper,
              source: nextSource,
              rememberedSources: nextRemembered,
            },
          });
        };
        const applyMonoFamily = (rawOverride?: string) => {
          const raw = rawOverride ?? monoInputEl?.value ?? monoFamilyDraft();
          const next = raw.trim();
          if (!next) return;
          setMonoFamilyDraft(next);
          if (monoInputEl && monoInputEl.value !== next) {
            monoInputEl.value = next;
          }
          ctx.patchConfig({
            typography: { ...c().typography, monoFamily: next },
          });
        };
        const regionALabel = () => {
          const f = regionAFrame();
          if (!f || (f.sidebarWidth <= 0 && f.titlebarHeight <= 0)) return msg().system.regionANone;
          if (f.sidebarWidth > 0 && f.titlebarHeight > 0) {
            return `L-panel ${f.sidebarWidth}×${f.titlebarHeight} (r=${f.innerCornerRadius})`;
          }
          if (f.titlebarHeight > 0) {
            return `top-bar ${f.titlebarHeight}px`;
          }
          return `sidebar ${f.sidebarWidth}px`;
        };

        const railPresence = createPresence(open, {
          timing: 'panel',
          motionTier,
          onGeometrySync: () => {
            if (railEngine && !railEngine.isDisposed()) {
              railEngine.notifySurfacePositionChanged();
            }
          },
        });

        let tabsNavEl: HTMLElement | null = null;
        let tabsIndicatorEl: HTMLSpanElement | null = null;
        let tabsIndicatorHandle: GlidingIndicatorHandle | null = null;
        const tabBtnById = new Map<TabId, HTMLButtonElement>();
        let tabsIndicatorReady = false;

        let bodyContentEl: HTMLDivElement | null = null;
        let bodyAnim: Animation | null = null;
        let lastTabIdx = TAB_ORDER.indexOf(tab());

        const syncTabsIndicator = (instant: boolean) => {
          if (!tabsNavEl || !tabsIndicatorEl) return;
          const tier = motionTier();
          if (!tabsIndicatorHandle) {
            tabsIndicatorHandle = createGlidingIndicator({
              container: tabsNavEl,
              indicator: tabsIndicatorEl,
              axis: 'horizontal',
              preset: 'snappy',
              motionTier: tier,
            });
          } else {
            tabsIndicatorHandle.setMotionTier(tier);
          }
          const activeBtn = tabBtnById.get(tab()) ?? null;
          tabsIndicatorHandle.moveTo(activeBtn, instant);
          const hasWidth = Boolean(
            activeBtn && (activeBtn.offsetWidth > 0 || activeBtn.getBoundingClientRect().width > 0)
          );
          if (hasWidth && !tabsIndicatorReady) {
            tabsIndicatorReady = true;
            tabsNavEl.setAttribute('data-has-indicator', '1');
          }
        };

        const playTabBodyTransition = (nextTab: TabId) => {
          const nextIdx = TAB_ORDER.indexOf(nextTab);
          const direction = nextIdx >= lastTabIdx ? 1 : -1;
          lastTabIdx = nextIdx;
          if (!bodyContentEl || typeof bodyContentEl.animate !== 'function') return;
          if (bodyAnim) {
            try {
              bodyAnim.cancel();
            } catch {
              // Ignore already-finished tab animation.
            }
            bodyAnim = null;
          }
          const tier = motionTier();
          if (tier === 'off') return;
          try {
            if (tier === 'reduced') {
              bodyAnim = bodyContentEl.animate([{ opacity: 0.45 }, { opacity: 1 }], {
                duration: REDUCED_FADE_MS,
                easing: 'cubic-bezier(0.2, 0, 0, 1)',
              });
            } else {
              bodyAnim = bodyContentEl.animate(
                [
                  { opacity: 0.35, transform: `translate3d(${direction * 6}px, 0, 0)` },
                  { opacity: 1, transform: 'translate3d(0, 0, 0)' },
                ],
                {
                  duration: SPRING_PRESETS.snappy.durationMs,
                  easing: SPRING_PRESETS.snappy.easing,
                }
              );
            }
            bodyAnim.finished?.catch(() => {});
          } catch {
            bodyAnim = null;
          }
        };

        createEffect(() => {
          const isMounted = railPresence.mounted();
          railMounted = isMounted;
          if (isMounted) {
            hostEl?.setAttribute('data-browser-occluder', 'true');
          } else {
            hostEl?.removeAttribute('data-browser-occluder');
          }
          // Track cfg changes so point-light updates immediately while rail is mounted (including exit)
          void cfg();
          if (isMounted && railEl) {
            syncRailGlass();
            syncDiagPoll();
          } else if (!isMounted) {
            stopDiagPoll();
            detachRailGlass();
          }
        });

        createEffect(() => {
          const currentTab = tab();
          const tier = motionTier();
          const isMounted = railPresence.mounted();
          void currentTab;
          void tier;
          if (isMounted && tabsIndicatorHandle) {
            syncTabsIndicator(false);
          }
        });

        createEffect(() => {
          void hostLocale().uiLocale;
          const isMounted = railPresence.mounted();
          if (isMounted && tabsIndicatorHandle) {
            queueMicrotask(() => syncTabsIndicator(true));
          }
        });

        onCleanup(() => {
          tabsIndicatorHandle?.dispose();
          tabsIndicatorHandle = null;
          tabBtnById.clear();
          try {
            bodyAnim?.cancel();
          } catch {
            // Ignore cancel failure.
          }
          bodyAnim = null;
        });

        return (
          <>
            <Show when={!embeddedTriggerActive() && !open()}>
              <button
                type="button"
                class="ap-trigger"
                aria-label={msg().triggerAria}
                onClick={() => setConsoleOpen(true)}
                title={msg().triggerTitle}
              >
                <span>A</span>
              </button>
            </Show>

            <Show when={railPresence.mounted()}>
              <aside
                ref={(el) => {
                  railEl = el;
                  railPresence.bind(el);
                  onCleanup(() => {
                    railPresence.bind(null);
                    if (railEl === el) {
                      stopDiagPoll();
                      detachRailGlass();
                      railEl = null;
                    }
                  });
                }}
                class="ap-rail"
                role="dialog"
                aria-label={msg().triggerAria}
              >
                <div
                  ref={(el) => {
                    railPlateEl = el;
                    onCleanup(() => {
                      if (railPlateEl === el) {
                        railPlateEl = null;
                      }
                    });
                  }}
                  class="ap-rail-glass-plate"
                  data-apogee-owned="1"
                  data-apogee-glass-plate="1"
                  aria-hidden="true"
                />
                <div class="ap-rail-inner">
                <header class="ap-header">
                  <div class="ap-brand">
                    <span class="ap-brand-title">Apogee</span>
                    <span class="ap-brand-cn">{msg().brandSub}</span>
                  </div>
                  <div class="ap-header-actions">
                    <button
                      type="button"
                      class="ap-reset-btn"
                      data-apogee-reset-defaults="1"
                      data-apogee-reset-done={resetDefaultsDone() ? '1' : undefined}
                      title={msg().resetDefaultsTitle}
                      aria-label={msg().resetDefaultsTitle}
                      onClick={handleRestoreDefaults}
                    >
                      {resetDefaultsDone() ? msg().resetDefaultsDone : msg().resetDefaults}
                    </button>
                    <button type="button" class="ap-close" onClick={() => setConsoleOpen(false)}>
                      {msg().closeEsc}
                    </button>
                  </div>
                </header>

                <nav
                  ref={(el) => {
                    tabsNavEl = el;
                    tabsIndicatorReady = false;
                    queueMicrotask(() => syncTabsIndicator(true));
                    if (typeof window.requestAnimationFrame === 'function') {
                      window.requestAnimationFrame(() => syncTabsIndicator(true));
                    }
                    onCleanup(() => {
                      tabsIndicatorHandle?.dispose();
                      tabsIndicatorHandle = null;
                      tabsIndicatorReady = false;
                      if (tabsNavEl === el) tabsNavEl = null;
                    });
                  }}
                  class="ap-tabs"
                  role="tablist"
                >
                  <span
                    ref={(el) => {
                      tabsIndicatorEl = el;
                      onCleanup(() => {
                        if (tabsIndicatorEl === el) tabsIndicatorEl = null;
                      });
                    }}
                    class="ap-tabs-indicator"
                    aria-hidden="true"
                  />
                  <For each={tabItems()}>
                    {([id, label]) => (
                      <button
                        ref={(el) => {
                          tabBtnById.set(id, el);
                          onCleanup(() => {
                            if (tabBtnById.get(id) === el) tabBtnById.delete(id);
                          });
                        }}
                        type="button"
                        role="tab"
                        class="ap-tab"
                        aria-selected={tab() === id ? 'true' : 'false'}
                        onClick={() => {
                          if (tab() === id) return;
                          setFollowBgTooltipOpen(false);
                          setFollowBgGuideOpen(false);
                          setTab(id);
                          playTabBodyTransition(id);
                          if (id === 'system') syncGeometry();
                          syncDiagPoll();
                        }}
                      >
                        {label}
                      </button>
                    )}
                  </For>
                </nav>

                <div class="ap-body">
                  <div
                    ref={(el) => {
                      bodyContentEl = el;
                      onCleanup(() => {
                        if (bodyContentEl === el) bodyContentEl = null;
                      });
                    }}
                    class="ap-body-content"
                  >
                  <Switch>
                    <Match when={tab() === 'appearance'}>
                      <HairlineSection title={msg().sections.colorScheme}>
                        <div
                          class="ap-color-grid"
                          role="group"
                          aria-label={msg().colorThemes.schemeAria}
                        >
                          <For each={colorPresetOptions()}>
                            {(opt) => (
                              <button
                                type="button"
                                class="ap-color-chip"
                                data-apogee-color-option={opt.id}
                                aria-pressed={activeColorSelection() === opt.id ? 'true' : 'false'}
                                onClick={() => {
                                  setFollowBgTooltipOpen(false);
                                  setFollowBgGuideOpen(false);
                                  ctx.patchConfig({
                                    theme: {
                                      ...c().theme,
                                      colorScheme: { mode: 'preset', preset: opt.id },
                                    },
                                  });
                                }}
                              >
                                <span class="ap-color-chip-head">
                                  <span
                                    class="ap-color-dot"
                                    style={{ background: opt.accent }}
                                    aria-hidden="true"
                                  />
                                  <span class="ap-color-label">{opt.label}</span>
                                </span>
                                <span
                                  class="ap-color-bar"
                                  style={{ background: opt.gradient }}
                                  aria-hidden="true"
                                />
                              </button>
                            )}
                          </For>

                          <button
                            type="button"
                            class="ap-color-chip"
                            data-apogee-color-option="follow-host"
                            aria-pressed={activeColorSelection() === 'follow-host' ? 'true' : 'false'}
                            onClick={() => {
                              setFollowBgTooltipOpen(false);
                              setFollowBgGuideOpen(false);
                              ctx.patchConfig({
                                theme: {
                                  ...c().theme,
                                  colorScheme: {
                                    mode: 'follow-host',
                                    preset: c().theme.colorScheme.preset,
                                  },
                                },
                              });
                            }}
                          >
                            <span class="ap-color-chip-head">
                              <span
                                class="ap-color-dot"
                                style={{ background: followHostPreview().accent }}
                                aria-hidden="true"
                              />
                              <span class="ap-color-label">{msg().colorThemes.followHost}</span>
                            </span>
                            <span
                              class="ap-color-bar"
                              style={{ background: followHostPreview().gradient }}
                              aria-hidden="true"
                            />
                          </button>

                          <div class="ap-tooltip-wrap">
                            <Show when={!canFollowBg() && followBgTooltipOpen()}>
                              <div
                                id="ap-follow-bg-tooltip"
                                class="ap-tooltip"
                                role="tooltip"
                              >
                                {msg().colorThemes.followBgDisabledTooltip}
                              </div>
                            </Show>
                            <button
                              type="button"
                              class="ap-color-chip"
                              data-apogee-color-option="follow-background"
                              aria-pressed={
                                activeColorSelection() === 'follow-background' ? 'true' : 'false'
                              }
                              aria-disabled={canFollowBg() ? undefined : 'true'}
                              aria-describedby={
                                !canFollowBg() && followBgTooltipOpen()
                                  ? 'ap-follow-bg-tooltip'
                                  : undefined
                              }
                              onMouseEnter={() => {
                                if (canFollowBg()) return;
                                if (followBgTooltipTimer !== null) {
                                  clearTimeout(followBgTooltipTimer);
                                }
                                followBgTooltipTimer = setTimeout(() => {
                                  followBgTooltipTimer = null;
                                  if (!canFollowBg()) setFollowBgTooltipOpen(true);
                                }, 180);
                              }}
                              onMouseLeave={() => {
                                if (followBgTooltipTimer !== null) {
                                  clearTimeout(followBgTooltipTimer);
                                  followBgTooltipTimer = null;
                                }
                                setFollowBgTooltipOpen(false);
                              }}
                              onFocus={() => {
                                if (!canFollowBg()) setFollowBgTooltipOpen(true);
                              }}
                              onBlur={() => {
                                setFollowBgTooltipOpen(false);
                              }}
                              onClick={() => {
                                if (!canFollowBg()) {
                                  setFollowBgGuideOpen(true);
                                  if (followBgGuideTimer !== null) {
                                    clearTimeout(followBgGuideTimer);
                                  }
                                  followBgGuideTimer = setTimeout(() => {
                                    followBgGuideTimer = null;
                                    setFollowBgGuideOpen(false);
                                  }, 6000);
                                  return;
                                }
                                setFollowBgTooltipOpen(false);
                                setFollowBgGuideOpen(false);
                                ctx.patchConfig({
                                  theme: {
                                    ...c().theme,
                                    colorScheme: {
                                      mode: 'follow-background',
                                      preset: c().theme.colorScheme.preset,
                                    },
                                  },
                                });
                              }}
                            >
                              <span class="ap-color-chip-head">
                                <span
                                  class="ap-color-dot"
                                  style={{ background: followBgPreview().accent }}
                                  aria-hidden="true"
                                />
                                <span class="ap-color-label">
                                  {msg().colorThemes.followBackground}
                                </span>
                                <Show when={!canFollowBg()}>
                                  <span class="ap-color-lock" aria-hidden="true">
                                    ⊘
                                  </span>
                                </Show>
                              </span>
                              <span
                                class="ap-color-bar"
                                style={{ background: followBgPreview().gradient }}
                                aria-hidden="true"
                              />
                            </button>
                          </div>
                        </div>

                        <Show when={!canFollowBg() && followBgGuideOpen()}>
                          <div class="ap-inline-guide" role="status">
                            <span>{msg().colorThemes.followBgGuideDesc}</span>
                            <button
                              type="button"
                              class="ap-inline-guide-btn"
                              onClick={() => {
                                clearFollowBgTimers();
                                setFollowBgTooltipOpen(false);
                                setFollowBgGuideOpen(false);
                                setTab('background');
                                playTabBodyTransition('background');
                                setStageSourceHighlight(true);
                                stageHighlightTimer = setTimeout(() => {
                                  stageHighlightTimer = null;
                                  setStageSourceHighlight(false);
                                }, 1400);
                              }}
                            >
                              {msg().colorThemes.followBgGuideAction}
                            </button>
                          </div>
                        </Show>

                        <Show when={resolvedTheme().source === 'follow-host'}>
                          <div class="ap-hint-note" role="status">
                            {msg().colorThemes.followHostHint}
                          </div>
                        </Show>

                        <Show when={resolvedTheme().awaitingAdaptive}>
                          <div class="ap-hint-note" role="status">
                            {msg().colorThemes.followBgAwaitingHint.replace(
                              '{preset}',
                              msg().colorThemes[resolvedTheme().preset]
                            )}
                          </div>
                        </Show>

                        <Show
                          when={
                            resolvedTheme().source === 'follow-background' &&
                            resolvedTheme().isMonochromeAdaptive
                          }
                        >
                          <div class="ap-hint-note" role="status">
                            {msg().colorThemes.followBgMonoHint}
                          </div>
                        </Show>
                      </HairlineSection>

                      <HairlineSection title={msg().sections.softGlass}>
                        <RangeRow
                          title={msg().optics.masterIntensity}
                          valueLabel={c().softGlass.masterIntensity.toFixed(2)}
                          min={0}
                          max={3}
                          step={0.05}
                          value={c().softGlass.masterIntensity}
                          onChange={(masterIntensity) =>
                            ctx.patchConfig({
                              softGlass: { ...c().softGlass, masterIntensity },
                            })
                          }
                        />
                        <ToggleRow
                          title={msg().optics.pureWhiteLight}
                          description={msg().optics.pureWhiteLightDesc}
                          checked={c().softGlass.pureWhiteLight}
                          onChange={(pureWhiteLight) =>
                            ctx.patchConfig({
                              softGlass: { ...c().softGlass, pureWhiteLight },
                            })
                          }
                        />
                      </HairlineSection>

                      <HairlineSection title={msg().sections.typography}>
                        <div class="ap-field-row">
                          <span class="ap-row-title">{msg().optics.monospaceFamily}</span>
                          <div class="ap-seg-wrap">
                            <Segmented
                              options={MONO_PRESETS}
                              value={c().typography.monoFamily}
                              motionTier={motionTier()}
                              onChange={(monoFamily) => {
                                setMonoFamilyDraft(monoFamily);
                                lastSyncedMonoFamily = monoFamily;
                                ctx.patchConfig({
                                  typography: { ...c().typography, monoFamily },
                                });
                              }}
                            />
                          </div>
                          <input
                            ref={(el) => {
                              monoInputEl = el;
                              onCleanup(() => {
                                monoInputFocused = false;
                                if (monoInputEl === el) monoInputEl = null;
                              });
                            }}
                            type="text"
                            class="ap-input"
                            aria-label={msg().optics.customMonoAria}
                            placeholder="Maple Mono"
                            value={monoFamilyDraft()}
                            on:focus={() => {
                              monoInputFocused = true;
                            }}
                            on:blur={() => {
                              monoInputFocused = false;
                            }}
                            on:input={(e) => {
                              setMonoFamilyDraft(e.currentTarget.value);
                            }}
                            on:change={(e) => {
                              const raw = e.currentTarget.value;
                              setMonoFamilyDraft(raw);
                              const next = raw.trim();
                              if (next && next !== c().typography.monoFamily) {
                                applyMonoFamily(next);
                              }
                            }}
                            on:keydown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                e.currentTarget.blur();
                              } else if (e.key === 'Enter') {
                                e.preventDefault();
                                applyMonoFamily(e.currentTarget.value);
                              }
                            }}
                            on:keyup={stopInputEvent}
                            on:keypress={stopInputEvent}
                            on:paste={stopInputEvent}
                            on:copy={stopInputEvent}
                            on:cut={stopInputEvent}
                          />
                        </div>
                        <ToggleRow
                          title={msg().optics.preferVfCjk}
                          description={msg().optics.preferVfCjkDesc}
                          checked={c().typography.preferVfCjk}
                          onChange={(preferVfCjk) =>
                            ctx.patchConfig({
                              typography: { ...c().typography, preferVfCjk },
                            })
                          }
                        />
                        <ToggleRow
                          title={msg().optics.localFonts}
                          description={msg().optics.localFontsDesc}
                          checked={c().typography.useLocalFonts}
                          onChange={(useLocalFonts) =>
                            ctx.patchConfig({
                              typography: { ...c().typography, useLocalFonts },
                            })
                          }
                        />
                        <Show when={showFontSyncCard()}>
                          <div
                            class="ap-font-sync-card"
                            data-apogee-font-sync-card="1"
                            data-apogee-font-sync-phase={fontSyncPhase()}
                            role="region"
                            aria-label={msg().fontSync.title}
                          >
                            <div class="ap-font-sync-head">
                              <span class="ap-font-sync-title">
                                {fontSyncPhase() === 'failed'
                                  ? msg().fontSync.failedTitle
                                  : isFontSyncActive()
                                    ? msg().fontSync.syncingTitle
                                    : msg().fontSync.title}
                              </span>
                            </div>

                            <Show when={missingFonts().length > 0}>
                              <ul class="ap-font-sync-list">
                                <For each={missingFonts()}>
                                  {(font) => (
                                    <li class="ap-font-sync-pill" data-apogee-missing-font={font.id}>
                                      <span>{font.family}</span>
                                      <span class="ap-font-sync-size">(~{font.downloadMb} MB)</span>
                                    </li>
                                  )}
                                </For>
                              </ul>
                            </Show>

                            <Show when={!isFontSyncActive() && fontSyncPhase() !== 'failed'}>
                              <span>{msg().fontSync.desc}</span>
                            </Show>

                            <Show when={isFontSyncActive()}>
                              <div class="ap-font-sync-status" role="status">
                                <span>{fontSyncStatusLabel()}</span>
                                <span>{fontSyncBytesLabel()}</span>
                              </div>
                              <div
                                class="ap-font-sync-track"
                                data-apogee-font-sync-progress="1"
                                role="progressbar"
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={fontSyncProgressPct()}
                              >
                                <div
                                  class="ap-font-sync-fill"
                                  style={{ width: `${fontSyncProgressPct()}%` }}
                                />
                              </div>
                            </Show>

                            <Show when={fontSyncPhase() === 'failed'}>
                              <span class="ap-field-error" role="alert">
                                {fontSyncState()?.error?.trim() || msg().fontSync.unknownError}
                              </span>
                              <span class="ap-font-sync-mirror">{msg().fontSync.mirrorHint}</span>
                            </Show>

                            <div class="ap-font-sync-actions">
                              <button
                                type="button"
                                class="ap-font-sync-btn"
                                data-apogee-font-sync-action="1"
                                disabled={isFontSyncActive()}
                                onClick={() => ctx.syncFonts?.()}
                              >
                                {isFontSyncActive()
                                  ? msg().fontSync.downloadingAction
                                  : fontSyncPhase() === 'failed'
                                    ? msg().fontSync.retryAction
                                    : msg().fontSync.downloadAction}
                              </button>
                            </div>
                          </div>
                        </Show>
                      </HairlineSection>

                      <HairlineSection title={msg().sections.opticalPipeline}>
                        <div class="ap-field-row">
                          <span class="ap-row-title">{msg().optics.motion}</span>
                          <div class="ap-seg-wrap">
                            <Segmented
                              options={motionTierOptions()}
                              value={c().theme.motion}
                              motionTier={motionTier()}
                              onChange={(motion) =>
                                ctx.patchConfig({ theme: { ...c().theme, motion } })
                              }
                            />
                          </div>
                        </div>
                        <ToggleRow
                          title={msg().optics.smoothCaret}
                          description={msg().optics.smoothCaretDesc}
                          checked={c().theme.smoothCaret}
                          onChange={(smoothCaret) =>
                            ctx.patchConfig({ theme: { ...c().theme, smoothCaret } })
                          }
                        />
                        <ToggleRow
                          title={msg().optics.streamingInkFade}
                          description={msg().optics.streamingInkFadeDesc}
                          checked={c().theme.streamingInkFade}
                          onChange={(streamingInkFade) =>
                            ctx.patchConfig({ theme: { ...c().theme, streamingInkFade } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'background'}>
                      <HairlineSection title={msg().sections.fullBleedStage}>
                        <div class="ap-subhead">{msg().stage.stageSource}</div>
                        <div
                          class="ap-source-grid"
                          data-apogee-highlight={stageSourceHighlight() ? '1' : undefined}
                          role="group"
                          aria-label={msg().stage.stageSource}
                        >
                          <For each={stageSourceOptions()}>
                            {(opt) => (
                              <button
                                type="button"
                                class={
                                  opt.fullWidth
                                    ? 'ap-source-chip ap-source-chip-full'
                                    : 'ap-source-chip'
                                }
                                data-apogee-stage-option={opt.value}
                                aria-pressed={
                                  toSelectableStageKind(c().wallpaper.source) === opt.value
                                    ? 'true'
                                    : 'false'
                                }
                                onClick={() => {
                                  const cur = c().wallpaper.source;
                                  const nextRemembered = snapshotSourceIntoRemembered(
                                    cur,
                                    readRememberedSources(c())
                                  );
                                  const source = buildSourceForKind(
                                    opt.value,
                                    cur,
                                    nextRemembered,
                                    preferredWeMode
                                  );
                                  ctx.patchConfig({
                                    wallpaper: {
                                      ...c().wallpaper,
                                      source,
                                      rememberedSources: nextRemembered,
                                    },
                                  });
                                }}
                              >
                                {opt.label}
                              </button>
                            )}
                          </For>
                        </div>

                        <Show when={isWallpaperEngineSource(c().wallpaper.source)}>
                          <div class="ap-we-panel">
                            <div class="ap-field-row">
                              <span class="ap-row-title">{msg().wallpaperEngine.modeLabel}</span>
                              <div class="ap-seg-wrap">
                                <Segmented
                                  options={weModeOptions()}
                                  value={
                                    c().wallpaper.source.kind === 'wallpaper-engine-live'
                                      ? 'wallpaper-engine-live'
                                      : 'wallpaper-engine-baked'
                                  }
                                  motionTier={motionTier()}
                                  onChange={(mode) => {
                                    preferredWeMode = mode;
                                    const cur = c().wallpaper.source;
                                    const nextRemembered = snapshotSourceIntoRemembered(
                                      cur,
                                      readRememberedSources(c())
                                    );
                                    const workshopId =
                                      extractWorkshopId(cur) || nextRemembered.weWorkshopId;
                                    const nextSource: WallpaperSource =
                                      mode === 'wallpaper-engine-live'
                                        ? {
                                            kind: 'wallpaper-engine-live',
                                            workshop_id: workshopId,
                                            scene_title:
                                              cur.kind === 'wallpaper-engine-live'
                                                ? cur.scene_title
                                                : nextRemembered.weSceneTitle,
                                          }
                                        : {
                                            kind: 'wallpaper-engine-baked',
                                            workshop_id: workshopId,
                                            baked_video_path:
                                              cur.kind === 'wallpaper-engine-baked'
                                                ? cur.baked_video_path
                                                : nextRemembered.weBakedVideoPath,
                                          };
                                    ctx.patchConfig({
                                      wallpaper: {
                                        ...c().wallpaper,
                                        source: nextSource,
                                        rememberedSources: nextRemembered,
                                      },
                                    });
                                  }}
                                />
                              </div>
                            </div>

                            <Show
                              when={isMacHost()}
                              fallback={
                                <>
                                  <Show when={!ctx.getCapabilities()?.weWorkshopSupported}>
                                    <div class="ap-we-notice" role="status">
                                      {msg().wallpaperEngine.m2Notice}
                                    </div>
                                  </Show>
                                  <div class="ap-field-row">
                                    <span class="ap-row-desc">
                                      {msg().wallpaperEngine.workshopIdLabel}
                                    </span>
                                    <div class="ap-input-group">
                                      <input
                                        ref={(el) => {
                                          workshopInputEl = el;
                                          onCleanup(() => {
                                            workshopInputFocused = false;
                                            if (workshopInputEl === el) workshopInputEl = null;
                                          });
                                        }}
                                        type="text"
                                        class="ap-input"
                                        aria-label={msg().wallpaperEngine.workshopIdLabel}
                                        placeholder={msg().wallpaperEngine.workshopIdPlaceholder}
                                        value={workshopIdDraft()}
                                        on:focus={() => {
                                          workshopInputFocused = true;
                                        }}
                                        on:blur={() => {
                                          workshopInputFocused = false;
                                        }}
                                        on:input={(e) => setWorkshopIdDraft(e.currentTarget.value)}
                                        on:keydown={(e) => {
                                          e.stopPropagation();
                                          if (e.key === 'Escape') {
                                            e.preventDefault();
                                            e.currentTarget.blur();
                                          } else if (e.key === 'Enter') {
                                            e.preventDefault();
                                            applyWorkshopId(e.currentTarget.value);
                                          }
                                        }}
                                        on:keyup={stopInputEvent}
                                        on:keypress={stopInputEvent}
                                        on:paste={stopInputEvent}
                                        on:copy={stopInputEvent}
                                        on:cut={stopInputEvent}
                                      />
                                      <button
                                        type="button"
                                        class="ap-apply-btn"
                                        onClick={() => applyWorkshopId()}
                                      >
                                        {msg().stage.apply}
                                      </button>
                                    </div>
                                  </div>
                                  <Show
                                    when={
                                      c().wallpaper.source.kind === 'wallpaper-engine-baked'
                                    }
                                  >
                                    <div class="ap-field-row">
                                      <span class="ap-row-desc">
                                        {msg().wallpaperEngine.bakedPathLabel}
                                      </span>
                                      <div class="ap-input-group">
                                        <input
                                          ref={(el) => {
                                            mediaInputEl = el;
                                            onCleanup(() => {
                                              mediaInputFocused = false;
                                              if (mediaInputEl === el) mediaInputEl = null;
                                            });
                                          }}
                                          type="text"
                                          class="ap-input"
                                          aria-label={msg().wallpaperEngine.bakedPathLabel}
                                          placeholder={msg().wallpaperEngine.bakedPathPlaceholder}
                                          value={mediaPathDraft()}
                                          on:focus={() => {
                                            mediaInputFocused = true;
                                          }}
                                          on:blur={() => {
                                            mediaInputFocused = false;
                                          }}
                                          on:input={(e) =>
                                            setMediaPathDraft(e.currentTarget.value)
                                          }
                                          on:keydown={(e) => {
                                            e.stopPropagation();
                                            if (e.key === 'Escape') {
                                              e.preventDefault();
                                              e.currentTarget.blur();
                                            } else if (e.key === 'Enter') {
                                              e.preventDefault();
                                              applyMediaPath(e.currentTarget.value);
                                            }
                                          }}
                                          on:keyup={stopInputEvent}
                                          on:keypress={stopInputEvent}
                                          on:paste={stopInputEvent}
                                          on:copy={stopInputEvent}
                                          on:cut={stopInputEvent}
                                        />
                                        <button
                                          type="button"
                                          class="ap-apply-btn"
                                          onClick={() => applyMediaPath()}
                                        >
                                          {msg().stage.apply}
                                        </button>
                                      </div>
                                    </div>
                                  </Show>
                                </>
                              }
                            >
                              <div class="ap-we-notice" role="status">
                                {msg().wallpaperEngine.macUnsupported}
                              </div>
                            </Show>
                          </div>
                        </Show>

                        <Show
                          when={
                            c().wallpaper.source.kind === 'static-image' ||
                            c().wallpaper.source.kind === 'video-loop'
                          }
                        >
                          <div class="ap-field-row">
                            <span class="ap-row-desc">{msg().stage.localMediaPath}</span>
                            <div class="ap-input-group">
                              <input
                                ref={(el) => {
                                  mediaInputEl = el;
                                  onCleanup(() => {
                                    mediaInputFocused = false;
                                    if (mediaInputEl === el) mediaInputEl = null;
                                  });
                                }}
                                type="text"
                                class="ap-input"
                                aria-label={msg().stage.localMediaAria}
                                placeholder={msg().stage.localMediaPlaceholder}
                                value={mediaPathDraft()}
                                on:focus={() => {
                                  mediaInputFocused = true;
                                }}
                                on:blur={() => {
                                  mediaInputFocused = false;
                                }}
                                on:input={(e) => setMediaPathDraft(e.currentTarget.value)}
                                on:keydown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.currentTarget.blur();
                                  } else if (e.key === 'Enter') {
                                    e.preventDefault();
                                    applyMediaPath(e.currentTarget.value);
                                  }
                                }}
                                on:keyup={stopInputEvent}
                                on:keypress={stopInputEvent}
                                on:paste={stopInputEvent}
                                on:copy={stopInputEvent}
                                on:cut={stopInputEvent}
                              />
                              <button
                                type="button"
                                class="ap-apply-btn"
                                onClick={() => applyMediaPath()}
                              >
                                {msg().stage.apply}
                              </button>
                            </div>
                            <Show when={wpStatus().lastError?.trim()}>
                              {(err) => (
                                <span class="ap-field-error" role="alert">
                                  {err()}
                                </span>
                              )}
                            </Show>
                          </div>
                        </Show>

                        <Show when={isMediaBackedStage(c().wallpaper.source)}>
                          <RangeRow
                            title={msg().stage.readabilityVeil}
                            description={msg().stage.readabilityVeilDesc}
                            valueLabel={`${Math.round(c().wallpaper.readabilityVeil * 100)}%`}
                            min={0}
                            max={0.85}
                            step={0.05}
                            value={c().wallpaper.readabilityVeil}
                            onChange={(readabilityVeil) =>
                              ctx.patchConfig({
                                wallpaper: { ...c().wallpaper, readabilityVeil },
                              })
                            }
                          />
                          <ToggleRow
                            title={msg().stage.pixelated}
                            description={msg().stage.pixelatedDesc}
                            checked={c().wallpaper.pixelated}
                            onChange={(pixelated) =>
                              ctx.patchConfig({ wallpaper: { ...c().wallpaper, pixelated } })
                            }
                          />
                        </Show>

                        <Show when={c().wallpaper.source.kind !== 'none'}>
                          <ToggleRow
                            title={msg().stage.pauseOnStreaming}
                            description={msg().stage.pauseOnStreamingDesc}
                            checked={c().wallpaper.pauseOnStreaming}
                            onChange={(pauseOnStreaming) =>
                              ctx.patchConfig({ wallpaper: { ...c().wallpaper, pauseOnStreaming } })
                            }
                          />
                          <ToggleRow
                            title={msg().stage.pauseOnBlur}
                            description={msg().stage.pauseOnBlurDesc}
                            checked={c().wallpaper.pauseOnBlur}
                            onChange={(pauseOnBlur) =>
                              ctx.patchConfig({ wallpaper: { ...c().wallpaper, pauseOnBlur } })
                            }
                          />
                        </Show>
                      </HairlineSection>

                      <Show when={c().wallpaper.source.kind === 'aurora-ripple'}>
                        <HairlineSection title={msg().sections.auroraRipple}>
                          <div class="ap-field-row">
                            <span class="ap-row-title">{msg().stage.frameRate}</span>
                            <div class="ap-seg-wrap">
                              <Segmented
                                options={auroraFrameRateOptions()}
                                value={readAuroraRippleConfig(c()).frameRate}
                                motionTier={motionTier()}
                                onChange={(frameRate) => {
                                  const ar = readAuroraRippleConfig(c());
                                  ctx.patchConfig({
                                    wallpaper: {
                                      ...c().wallpaper,
                                      auroraRipple: { ...ar, frameRate },
                                    },
                                  });
                                }}
                              />
                            </div>
                          </div>
                          <RangeRow
                            title={msg().stage.auroraGlow}
                            valueLabel={`${Math.round(readAuroraRippleConfig(c()).auroraIntensity * 100)}%`}
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={readAuroraRippleConfig(c()).auroraIntensity}
                            onChange={(auroraIntensity) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, auroraIntensity },
                                },
                              });
                            }}
                          />
                          <RangeRow
                            title={msg().stage.dotWave}
                            valueLabel={`${Math.round(readAuroraRippleConfig(c()).dotWaveIntensity * 100)}%`}
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={readAuroraRippleConfig(c()).dotWaveIntensity}
                            onChange={(dotWaveIntensity) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, dotWaveIntensity },
                                },
                              });
                            }}
                          />
                          <RangeRow
                            title={msg().stage.matrixOpacity}
                            valueLabel={`${Math.round(readAuroraRippleConfig(c()).matrixOpacity * 100)}%`}
                            min={0}
                            max={1.0}
                            step={0.02}
                            value={readAuroraRippleConfig(c()).matrixOpacity}
                            onChange={(matrixOpacity) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, matrixOpacity },
                                },
                              });
                            }}
                          />
                          <RangeRow
                            title={msg().stage.motionSpeed}
                            valueLabel={`${Math.round(readAuroraRippleConfig(c()).motionSpeed * 100)}%`}
                            min={0}
                            max={2.0}
                            step={0.1}
                            value={readAuroraRippleConfig(c()).motionSpeed}
                            onChange={(motionSpeed) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, motionSpeed },
                                },
                              });
                            }}
                          />
                          <ToggleRow
                            title={msg().stage.edgeAurora}
                            description={msg().stage.edgeAuroraDesc}
                            checked={readAuroraRippleConfig(c()).edgeAurora}
                            onChange={(edgeAurora) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, edgeAurora },
                                },
                              });
                            }}
                          />
                          <ToggleRow
                            title={msg().stage.clickRipples}
                            description={msg().stage.clickRipplesDesc}
                            checked={readAuroraRippleConfig(c()).clickRipple}
                            onChange={(clickRipple) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, clickRipple },
                                },
                              });
                            }}
                          />
                          <ToggleRow
                            title={msg().stage.hoverParallax}
                            description={msg().stage.hoverParallaxDesc}
                            checked={readAuroraRippleConfig(c()).interactiveHover}
                            onChange={(interactiveHover) => {
                              const ar = readAuroraRippleConfig(c());
                              ctx.patchConfig({
                                wallpaper: {
                                  ...c().wallpaper,
                                  auroraRipple: { ...ar, interactiveHover },
                                },
                              });
                            }}
                          />
                        </HairlineSection>
                      </Show>

                      <HairlineSection title={msg().sections.companionRig}>
                        <ToggleRow
                          title={msg().stage.pixelMascot}
                          description={msg().stage.pixelMascotDesc}
                          checked={c().mascot.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ mascot: { ...c().mascot, enabled } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'workbench'}>
                      <HairlineSection title={msg().sections.localizationTelemetry}>
                        <Show when={!hostLocale().officialEnabled}>
                          <ToggleRow
                            title={msg().tools.hostLocalization}
                            description={msg().tools.hostLocalizationDesc}
                            checked={c().i18n.enabled}
                            onChange={(enabled) =>
                              ctx.patchConfig({ i18n: { ...c().i18n, enabled } })
                            }
                          />
                          <Show when={c().i18n.enabled}>
                            <div class="ap-field-row" data-apogee-i18n-controls="1">
                              <span class="ap-row-title">{msg().tools.interfaceLanguage}</span>
                              <div
                                class="ap-light-grid"
                                role="group"
                                aria-label={msg().tools.interfaceLanguageAria}
                              >
                                <For each={quickLocaleCodes()}>
                                  {(code) => (
                                    <button
                                      type="button"
                                      class="ap-light-chip"
                                      aria-pressed={
                                        selectedLocaleValue() === code ? 'true' : 'false'
                                      }
                                      onClick={() => applyLocaleSelection(code)}
                                    >
                                      {formatLocaleNativeName(code, hostLocale().uiLocale)}
                                    </button>
                                  )}
                                </For>
                              </div>
                              <select
                                ref={(el) => {
                                  localeSelectEl = el;
                                  queueMicrotask(() => {
                                    if (localeSelectEl === el) {
                                      el.value = selectedLocaleValue();
                                    }
                                  });
                                  onCleanup(() => {
                                    if (localeSelectEl === el) localeSelectEl = null;
                                  });
                                }}
                                class="ap-select"
                                aria-label={msg().tools.allLanguagesAria}
                                value={selectedLocaleValue()}
                                on:change={(e) => {
                                  const nextVal = e.currentTarget.value;
                                  if (nextVal) applyLocaleSelection(nextVal);
                                }}
                                on:keydown={stopInputEvent}
                              >
                                <For each={allLocaleCodes()}>
                                  {(code) => (
                                    <option
                                      value={code}
                                      selected={selectedLocaleValue() === code}
                                    >
                                      {formatLocaleNativeName(code, hostLocale().uiLocale)}
                                    </option>
                                  )}
                                </For>
                              </select>
                            </div>
                            <ToggleRow
                              title={msg().tools.localizeSwarm}
                              description={msg().tools.localizeSwarmDesc}
                              checked={c().i18n.localizeSwarm}
                              onChange={(localizeSwarm) =>
                                ctx.patchConfig({ i18n: { ...c().i18n, localizeSwarm } })
                              }
                            />
                          </Show>
                        </Show>
                        <ToggleRow
                          title={msg().tools.telemetryHud}
                          description={msg().tools.telemetryHudDesc}
                          checked={c().telemetry.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ telemetry: { ...c().telemetry, enabled } })
                          }
                        />
                      </HairlineSection>
                      <HairlineSection title={msg().sections.workbenchModules}>
                        <ToggleRow
                          title={msg().tools.effortSlider}
                          checked={c().workbench.effortSlider}
                          onChange={(effortSlider) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, effortSlider } })
                          }
                        />
                        <ToggleRow
                          title={msg().tools.inlineDiff}
                          checked={c().workbench.inlineDiff}
                          onChange={(inlineDiff) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, inlineDiff } })
                          }
                        />
                        <ToggleRow
                          title={msg().tools.omniViewer}
                          checked={c().workbench.omniViewer}
                          onChange={(omniViewer) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, omniViewer } })
                          }
                        />
                        <ToggleRow
                          title={msg().tools.chatMode}
                          checked={c().workbench.chatMode}
                          onChange={(chatMode) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, chatMode } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'system'}>
                      <HairlineSection title={msg().sections.runtimeTelemetry}>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.perfGovernor}</span>
                          <span class="ap-kv-v ap-mono">{activity()}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.softGlassSurfaces}</span>
                          <span class="ap-kv-v ap-mono">
                            {softGlassDiag().surfaces} ({softGlassDiag().uniqueFilters}{' '}
                            {msg().system.pooledSuffix})
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.pointLight}</span>
                          <span class="ap-kv-v ap-mono">{softGlassDiag().pointLight}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.daemonRss}</span>
                          <span class="ap-kv-v ap-mono">
                            {telemetry()
                              ? `${(telemetry()!.daemonRssKb / 1024).toFixed(1)} MiB`
                              : '—'}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.wallpaperWorker}</span>
                          <span class="ap-kv-v ap-mono">
                            {wpStatus().workerRunning
                              ? `${wpStatus().backend} (${wpStatus().activeFps} fps)`
                              : msg().system.workerStopped}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.mountedPlugins}</span>
                          <span class="ap-kv-v ap-mono">{ctx.getActivePlugins().length}</span>
                        </div>
                      </HairlineSection>

                      <HairlineSection title={msg().sections.hostDiagnostics}>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.surfaceRole}</span>
                          <span class="ap-kv-v ap-mono">{diag().surfaceRole}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.regionAFrame}</span>
                          <span class="ap-kv-v ap-mono">{regionALabel()}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.matchedSlots}</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().foundSlots.length}/
                            {diag().foundSlots.length + diag().missingSlots.length}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.frames}</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().sameOriginFrames} / {diag().crossOriginFrames}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.subPanelAttach}</span>
                          <span class="ap-kv-v ap-mono">
                            {ctx.getCapabilities()?.subpanelAttachSupported
                              ? msg().system.enabled
                              : msg().system.off}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.hostI18n}</span>
                          <span class="ap-kv-v ap-mono">
                            {formatHostI18nDiagnostic(
                              hostLocale().mode,
                              hostLocale().effectiveLocale,
                              hostLocale().uiLocale
                            )}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">{msg().system.hostTokenPrefixes}</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().detectedTokenPrefixes.slice(0, 3).join(', ') ||
                              msg().system.none}
                          </span>
                        </div>
                      </HairlineSection>
                    </Match>
                  </Switch>
                  </div>
                </div>

                <footer class="ap-statusbar ap-mono">
                  <span>GOV:{activity().toUpperCase()}</span>
                  <span>{msg().system.footerLocalBadge}</span>
                </footer>
                </div>
              </aside>
            </Show>
          </>
        );
      },
      signal,
      ctx.host.sampleHostGeometry()
    );

    const handleLocaleRemount = () => {
      if (signal.aborted) return;
      const nextLocale = readHostLocaleState(ctx, ctx.getConfig());
      setHostLocale(nextLocale);
      syncTriggerLocalization(nextLocale);
      const rebind = () => {
        if (signal.aborted) return;
        ctx.host.invalidateCache();
        syncEmbeddedTrigger();
        syncGeometry();
      };
      rebind();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => rebind());
      }
      if (localeRemountTimer !== null) {
        clearTimeout(localeRemountTimer);
      }
      localeRemountTimer = setTimeout(() => {
        localeRemountTimer = null;
        rebind();
      }, 80);
    };

    applyTitlebarHeightVar(hostEl, initialRegionAFrame);
    syncPaletteAttr(ctx.getConfig());
    syncGeometry();
    syncEmbeddedTrigger();
    ctx.domHub.observeMutations(
      document.documentElement,
      {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-apogee-color-theme', 'data-apogee-scheme', 'lang', 'style'],
      },
      (records) => {
        let paletteDirty = false;
        let styleDirty = false;
        let langDirty = false;
        for (const r of records) {
          if (r.type !== 'attributes') continue;
          if (r.attributeName === 'lang') langDirty = true;
          else if (r.attributeName === 'style') styleDirty = true;
          else paletteDirty = true;
        }
        if (
          paletteDirty ||
          (styleDirty &&
            (ctx.host.detectHostColorScheme() !== lastObservedHostScheme ||
              hostTokensSignature(readSafeHostTokens(ctx)) !== lastObservedHostTokensSig))
        ) {
          syncPaletteAttr(ctx.getConfig());
          if (railMounted && railEl) syncRailGlass();
        }
        if (langDirty) handleLocaleRemount();
      },
      signal
    );
    if (document.body) {
      ctx.domHub.observeMutations(
        document.body,
        { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] },
        (records) => {
          let themeAttrChanged = false;
          let styleChanged = false;
          for (const r of records) {
            if (r.type !== 'attributes') continue;
            if (r.attributeName === 'class' || r.attributeName === 'data-theme') {
              themeAttrChanged = true;
            } else if (r.attributeName === 'style') {
              styleChanged = true;
            }
          }
          if (
            themeAttrChanged ||
            (styleChanged && ctx.host.detectHostColorScheme() !== lastObservedHostScheme)
          ) {
            syncPaletteAttr(ctx.getConfig());
            if (railMounted && railEl) syncRailGlass();
          }
        },
        signal
      );
      ctx.domHub.observeMutations(
        document.body,
        { childList: true, subtree: false },
        () => syncEmbeddedTrigger(),
        signal
      );
    }

    try {
      const mql = window.matchMedia?.('(prefers-color-scheme: light)');
      if (mql && typeof mql.addEventListener === 'function') {
        mql.addEventListener(
          'change',
          () => {
            if (!signal.aborted) {
              syncPaletteAttr(ctx.getConfig());
              if (railMounted && railEl) syncRailGlass();
            }
          },
          { signal }
        );
      }
    } catch {
      // Ignore environments without matchMedia listener support.
    }

    const stopReducedMotionWatch = observeReducedMotion(() => {
      if (!signal.aborted) {
        syncPaletteAttr(ctx.getConfig());
      }
    }, window);

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      const nextLocale = readHostLocaleState(ctx, nextCfg);
      syncPaletteAttr(nextCfg);
      setCfg(nextCfg);
      setHostLocale(nextLocale);
      syncTriggerLocalization(nextLocale);
      syncDraftsFromConfig(nextCfg);
      if (railMounted && railEl) {
        syncRailGlass();
      }
      syncGeometry();
      syncEmbeddedTrigger();
    };
    this.onWallpaperStatus = (status) => {
      if (signal.aborted) return;
      setWpStatus(status);
    };
    this.onAdaptivePalette = (palette) => {
      if (signal.aborted) return;
      latestAdaptive = palette;
      setAdaptiveSig(palette);
      syncPaletteAttr(ctx.getConfig());
      if (railMounted && railEl) {
        syncRailGlass();
      }
      syncGeometry();
    };

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onWallpaperStatus = undefined;
        this.onAdaptivePalette = undefined;
        clearFollowBgTimers();
        if (localeRemountTimer !== null) {
          clearTimeout(localeRemountTimer);
          localeRemountTimer = null;
        }
        stopReducedMotionWatch();
        stopDiagPoll();
        detachRailGlass();
        detachTriggerObservers();
        hostEl?.removeAttribute('data-browser-occluder');
        embeddedBtn.remove();
        triggerStyleEl.remove();
        hostEl = null;
        railEl = null;
        railPlateEl = null;
      },
      { once: true }
    );
  },
};

export default consolePlugin;
