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
  Tooltip,
  applyHostGeometry,
  applyMotionTier,
  createPresence,
  mountShadowSolid,
} from '@apogee/ui-kit';
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { ApogeeTitlebarIcon, ApogeeWordmark, createTitlebarLogoSvg } from './brand-logo';
import consoleCss from './console.css?inline';
import { QUICK_LOCALE_OPTIONS, getConsoleMessages } from './i18n';
import { AppearanceTab } from './tabs/AppearanceTab';
import { StageTab } from './tabs/StageTab';
import { SystemTab } from './tabs/SystemTab';
import { WorkbenchTab } from './tabs/WorkbenchTab';
import {
  DEFAULT_AURORA_RIPPLE,
  extractWorkshopId,
  readRememberedSources,
  snapshotSourceIntoRemembered,
  type SelectableStageKind,
  type SoftGlassDiagnosticView,
  type TabId,
  type WallpaperEngineCaptureMode,
} from './tabs/types';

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
      glassVeilRelief: 0.0,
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
  cursor: pointer;
  user-select: none;
  outline: none;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition:
    background-color var(--ap-dur-micro, 110ms) var(--ap-ease-micro, cubic-bezier(0.2, 0, 0, 1)),
    color var(--ap-dur-micro, 110ms) var(--ap-ease-micro, cubic-bezier(0.2, 0, 0, 1));
}
[data-apogee-trigger='1'] [data-apogee-logo='icon'] {
  display: block;
  width: 17px;
  height: 17px;
  pointer-events: none;
}
[data-apogee-trigger='1'] [data-apogee-logo-orb='1'] {
  fill: currentColor;
  transition: fill var(--ap-dur-micro, 110ms) var(--ap-ease-micro, cubic-bezier(0.2, 0, 0, 1));
}
[data-apogee-trigger='1']:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
  color: var(--foreground, var(--apogee-ink, #ffffff));
}
[data-apogee-trigger='1']:hover [data-apogee-logo-orb='1'] {
  fill: var(--apogee-accent, #5b8cff);
}
[data-apogee-trigger='1'][aria-expanded='true'] {
  background: var(--apogee-accent-soft, rgba(91, 140, 255, 0.16));
  color: var(--apogee-accent, #5b8cff);
}
[data-apogee-trigger='1'][aria-expanded='true'] [data-apogee-logo-orb='1'] {
  fill: var(--apogee-accent, #5b8cff);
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
 * Apogee Console — Native-geometry-mirrored Shadow DOM Soft Glass rail
 * triggered by a native-embedded Apogee monogram titlebar button (`-webkit-app-region: no-drag`).
 * Exposes the unified Color Scheme grid, minimal Soft Glass controls
 * (Master Intensity + Pure White Light), and unified 5-source Stage selector.
 */
const consolePlugin: ApogeePlugin = {
  id: 'console',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    if (signal.aborted) return;
    const initialCfg = ctx.getConfig();
    const lifecycle = ctx.lifecycle;
    let lastSyncedSourceKind: WallpaperSource['kind'] = initialCfg.wallpaper.source.kind;
    let lastSyncedMediaPath = extractMediaPath(initialCfg.wallpaper.source);
    let mediaInputFocused = false;
    let lastSyncedWorkshopId = extractWorkshopId(initialCfg.wallpaper.source);
    let workshopInputFocused = false;
    let lastSyncedMonoFamily = initialCfg.typography.monoFamily;
    let monoInputFocused = false;
    const initialHostScheme: HostColorScheme = ctx.host.detectHostColorScheme();
    const initialHostTokens = ctx.host.readHostThemeTokens();
    let preferredWeMode: WallpaperEngineCaptureMode =
      initialCfg.wallpaper.source.kind === 'wallpaper-engine-live'
        ? 'wallpaper-engine-live'
        : 'wallpaper-engine-baked';

    const [open, setOpen] = createSignal(false);
    const [embeddedTriggerActive, setEmbeddedTriggerActive] = createSignal(false);
    const [tab, setTab] = createSignal<TabId>('appearance');
    const [cfg, setCfg] = createSignal<ApogeeConfig>(initialCfg);
    const [hostScheme, setHostScheme] = createSignal<HostColorScheme>(initialHostScheme);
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
    embeddedBtn.appendChild(createTitlebarLogoSvg());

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

    const activePopoverGlassCleanups = new Set<() => void>();

    const detachAllPopoverGlass = () => {
      for (const cleanup of Array.from(activePopoverGlassCleanups)) {
        try {
          cleanup();
        } catch {
          // Ignore already disposed handle.
        }
      }
      activePopoverGlassCleanups.clear();
    };

    const attachSelectMenuGlass = (menuHostEl: HTMLElement, plateEl: HTMLElement): (() => void) | void => {
      if (
        signal.aborted ||
        !railEngine ||
        railEngine.isDisposed() ||
        !menuHostEl.isConnected ||
        !plateEl.isConnected
      ) {
        return;
      }
      // Strict runtime anti-nesting guard: floating Select menu MUST be a non-nested sibling of .ap-rail
      if (menuHostEl.parentElement?.closest('[data-apogee-glass-host]')) {
        return;
      }
      menuHostEl.setAttribute('data-apogee-soft-glass', '1');
      menuHostEl.setAttribute('data-apogee-glass-host', 'leaf-plate');
      plateEl.setAttribute('data-apogee-glass-attached', '1');
      const handle = railEngine.attachSurface(plateEl, {
        shape: { kind: 'rect' },
        params: {
          cornerRadius: 12,
          squircleExponent: 2.0,
        },
        viewportCulling: false,
        pointLightLayer: 'local-underlay',
        label: 'console-select-menu',
      });
      railEngine.notifySurfaceOrderChanged();
      readSoftGlassDiagnostics();

      let disposed = false;
      const cleanup = () => {
        if (disposed) return;
        disposed = true;
        activePopoverGlassCleanups.delete(cleanup);
        try {
          handle.dispose();
        } catch {
          // Ignore already disposed handle.
        }
        plateEl.removeAttribute('data-apogee-glass-attached');
        menuHostEl.removeAttribute('data-apogee-glass-host');
        menuHostEl.removeAttribute('data-apogee-soft-glass');
        if (railEngine && !railEngine.isDisposed()) {
          railEngine.notifySurfaceOrderChanged();
        }
        readSoftGlassDiagnostics();
      };
      activePopoverGlassCleanups.add(cleanup);
      return cleanup;
    };

    const detachRailGlass = () => {
      detachAllPopoverGlass();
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
          ctx.host.readHostThemeTokens()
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
        } else if (
          anchor &&
          anchor !== document.body &&
          anchor !== document.documentElement &&
          !roots.some((r) => r === anchor || r.contains(anchor))
        ) {
          roots.push(anchor);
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
                    if (ctx.host.isIgnorableStreamingMutationRecord(rec)) {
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
      const hostTokens = ctx.host.readHostThemeTokens();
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
        if (e.defaultPrevented || hostEl?.shadowRoot?.querySelector('[role="listbox"]')) {
          return;
        }
        const activeInShadow = hostEl?.shadowRoot?.activeElement;
        if (
          activeInShadow instanceof HTMLInputElement ||
          activeInShadow instanceof HTMLSelectElement ||
          (activeInShadow instanceof HTMLElement && activeInShadow.getAttribute('role') === 'combobox')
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
        let popoverLayerEl: HTMLDivElement | null = null;
        let bodyScrollHideTimer: ReturnType<typeof setTimeout> | null = null;

        const clearBodyScrollTimer = () => {
          if (bodyScrollHideTimer !== null) {
            clearTimeout(bodyScrollHideTimer);
            bodyScrollHideTimer = null;
          }
        };

        createEffect(() => {
          if (canFollowBg()) {
            setFollowBgTooltipOpen(false);
            setFollowBgGuideOpen(false);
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
          ctx.host.setBrowserOccluder(hostEl, isMounted);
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
          clearBodyScrollTimer();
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
                <ApogeeTitlebarIcon />
              </button>
            </Show>

            <Show when={railPresence.mounted()}>
              <aside
                ref={(el) => {
                  railEl = el;
                  railPresence.bind(el);
                  onCleanup(() => {
                    clearBodyScrollTimer();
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
                  <div class="ap-brand" role="img" aria-label="Apogee">
                    <ApogeeWordmark />
                  </div>
                  <div class="ap-header-actions">
                    <Tooltip
                      label={
                        resetDefaultsDone() ? msg().resetDefaultsDone : msg().resetDefaultsTitle
                      }
                      placement="bottom-end"
                    >
                      <button
                        type="button"
                        class="ap-reset-btn"
                        data-apogee-reset-defaults="1"
                        data-apogee-reset-done={resetDefaultsDone() ? '1' : undefined}
                        aria-label={msg().resetDefaultsTitle}
                        onClick={handleRestoreDefaults}
                      >
                        <Show
                          when={resetDefaultsDone()}
                          fallback={
                            <svg
                              class="ap-header-icon"
                              viewBox="0 0 16 16"
                              width="14"
                              height="14"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.5"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M2.5 8a5.5 5.5 0 1 0 1.4-3.7L2.5 5.7" />
                              <path d="M2.5 2.7v3h3" />
                            </svg>
                          }
                        >
                          <svg
                            class="ap-header-icon"
                            viewBox="0 0 16 16"
                            width="14"
                            height="14"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3.2 8.4l3.1 3.1L12.8 5" />
                          </svg>
                        </Show>
                        <span class="ap-sr-only">
                          {resetDefaultsDone() ? msg().resetDefaultsDone : msg().resetDefaults}
                        </span>
                      </button>
                    </Tooltip>
                    <Tooltip label={msg().closeEsc} placement="bottom-end">
                      <button
                        type="button"
                        class="ap-close"
                        aria-label={msg().closeEsc}
                        onClick={() => setConsoleOpen(false)}
                      >
                        <svg
                          class="ap-close-icon"
                          viewBox="0 0 14 14"
                          width="13"
                          height="13"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.6"
                          stroke-linecap="round"
                          aria-hidden="true"
                        >
                          <path d="M3 3l8 8M11 3l-8 8" />
                        </svg>
                      </button>
                    </Tooltip>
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

                <div
                  class="ap-body"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    el.setAttribute('data-apogee-scrolling', '1');
                    clearBodyScrollTimer();
                    bodyScrollHideTimer = setTimeout(() => {
                      bodyScrollHideTimer = null;
                      if (!signal.aborted) {
                        el.removeAttribute('data-apogee-scrolling');
                      }
                    }, 700);
                  }}
                >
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
                      <AppearanceTab
                        ctx={ctx}
                        cfg={c}
                        msg={msg}
                        motionTier={motionTier}
                        colorPresetOptions={colorPresetOptions}
                        activeColorSelection={activeColorSelection}
                        followHostPreview={followHostPreview}
                        followBgPreview={followBgPreview}
                        canFollowBg={canFollowBg}
                        followBgTooltipOpen={followBgTooltipOpen}
                        followBgGuideOpen={followBgGuideOpen}
                        resolvedTheme={resolvedTheme}
                        monoFamilyDraft={monoFamilyDraft}
                        showFontSyncCard={showFontSyncCard}
                        fontSyncPhase={fontSyncPhase}
                        isFontSyncActive={isFontSyncActive}
                        missingFonts={missingFonts}
                        fontSyncStatusLabel={fontSyncStatusLabel}
                        fontSyncBytesLabel={fontSyncBytesLabel}
                        fontSyncProgressPct={fontSyncProgressPct}
                        fontSyncState={fontSyncState}
                        motionTierOptions={motionTierOptions}
                        onSelectPreset={(id) => {
                          setFollowBgTooltipOpen(false);
                          setFollowBgGuideOpen(false);
                          ctx.patchConfig({
                            theme: {
                              ...c().theme,
                              colorScheme: { mode: 'preset', preset: id },
                            },
                          });
                        }}
                        onSelectFollowHost={() => {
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
                        onFollowBgMouseEnter={() => {
                          if (canFollowBg()) return;
                          if (followBgTooltipTimer !== null) {
                            clearTimeout(followBgTooltipTimer);
                          }
                          followBgTooltipTimer = setTimeout(() => {
                            followBgTooltipTimer = null;
                            if (!canFollowBg()) setFollowBgTooltipOpen(true);
                          }, 180);
                        }}
                        onFollowBgMouseLeave={() => {
                          if (followBgTooltipTimer !== null) {
                            clearTimeout(followBgTooltipTimer);
                            followBgTooltipTimer = null;
                          }
                          setFollowBgTooltipOpen(false);
                        }}
                        onFollowBgFocus={() => {
                          if (!canFollowBg()) setFollowBgTooltipOpen(true);
                        }}
                        onFollowBgBlur={() => {
                          setFollowBgTooltipOpen(false);
                        }}
                        onFollowBgClick={() => {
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
                        onFollowBgGuideAction={() => {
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
                        onSelectMonoPreset={(monoFamily) => {
                          setMonoFamilyDraft(monoFamily);
                          lastSyncedMonoFamily = monoFamily;
                          ctx.patchConfig({
                            typography: { ...c().typography, monoFamily },
                          });
                        }}
                        onMonoInputRef={(el) => {
                          monoInputEl = el;
                          return () => {
                            if (monoInputEl === el) monoInputEl = null;
                          };
                        }}
                        onMonoFocusChange={(focused) => {
                          monoInputFocused = focused;
                        }}
                        onMonoDraftChange={(val) => setMonoFamilyDraft(val)}
                        onApplyMonoFamily={(rawOverride) => applyMonoFamily(rawOverride)}
                        onStopInputEvent={stopInputEvent}
                      />
                    </Match>

                    <Match when={tab() === 'background'}>
                      <StageTab
                        ctx={ctx}
                        cfg={c}
                        msg={msg}
                        motionTier={motionTier}
                        wpStatus={wpStatus}
                        stageSourceHighlight={stageSourceHighlight}
                        stageSourceOptions={stageSourceOptions}
                        weModeOptions={weModeOptions}
                        auroraFrameRateOptions={auroraFrameRateOptions}
                        isMacHost={isMacHost}
                        workshopIdDraft={workshopIdDraft}
                        mediaPathDraft={mediaPathDraft}
                        getPreferredWeMode={() => preferredWeMode}
                        setPreferredWeMode={(mode) => {
                          preferredWeMode = mode;
                        }}
                        onWorkshopInputRef={(el) => {
                          workshopInputEl = el;
                          return () => {
                            if (workshopInputEl === el) workshopInputEl = null;
                          };
                        }}
                        onWorkshopFocusChange={(focused) => {
                          workshopInputFocused = focused;
                        }}
                        onWorkshopDraftChange={(val) => setWorkshopIdDraft(val)}
                        onApplyWorkshopId={(rawOverride) => applyWorkshopId(rawOverride)}
                        onMediaInputRef={(el) => {
                          mediaInputEl = el;
                          return () => {
                            if (mediaInputEl === el) mediaInputEl = null;
                          };
                        }}
                        onMediaFocusChange={(focused) => {
                          mediaInputFocused = focused;
                        }}
                        onMediaDraftChange={(val) => setMediaPathDraft(val)}
                        onApplyMediaPath={(rawOverride) => applyMediaPath(rawOverride)}
                        onStopInputEvent={stopInputEvent}
                      />
                    </Match>

                    <Match when={tab() === 'workbench'}>
                      <WorkbenchTab
                        ctx={ctx}
                        cfg={c}
                        msg={msg}
                        hostLocale={hostLocale}
                        quickLocaleCodes={quickLocaleCodes}
                        allLocaleCodes={allLocaleCodes}
                        selectedLocaleValue={selectedLocaleValue}
                        onApplyLocaleSelection={applyLocaleSelection}
                        popoverHost={() => popoverLayerEl}
                        onSelectMenuMount={attachSelectMenuGlass}
                        onStopInputEvent={stopInputEvent}
                      />
                    </Match>

                    <Match when={tab() === 'system'}>
                      <SystemTab
                        ctx={ctx}
                        msg={msg}
                        activity={activity}
                        softGlassDiag={softGlassDiag}
                        telemetry={telemetry}
                        wpStatus={wpStatus}
                        diag={diag}
                        hostLocale={hostLocale}
                        regionALabel={regionALabel}
                      />
                    </Match>
                  </Switch>
                  </div>
                </div>
                </div>
              </aside>
              <div
                ref={(el) => {
                  popoverLayerEl = el;
                  onCleanup(() => {
                    if (popoverLayerEl === el) popoverLayerEl = null;
                  });
                }}
                class="ap-popover-layer"
              />
            </Show>
          </>
        );
      },
      signal,
      ctx.host.sampleHostGeometry()
    );

    applyTitlebarHeightVar(hostEl, initialRegionAFrame);
    syncPaletteAttr(ctx.getConfig());
    syncGeometry();
    syncEmbeddedTrigger();

    // Subscribe to unified kernel HostLifecycleStream (single root theme/token observer,
    // OS prefers-color-scheme & prefers-reduced-motion watchers, and #root shell-remount stream).
    lifecycle.onThemeChange((ev) => {
      if (signal.aborted) return;
      if (ev.hostThemeChanged || ev.apogeeRootAttrChanged) {
        syncPaletteAttr(ctx.getConfig());
        if (railMounted && railEl) syncRailGlass();
      }
    }, signal);

    lifecycle.onReducedMotionChange(() => {
      if (!signal.aborted) {
        syncPaletteAttr(ctx.getConfig());
      }
    }, signal);

    lifecycle.onShellRemount(() => {
      if (signal.aborted) return;
      const nextLocale = readHostLocaleState(ctx, ctx.getConfig());
      setHostLocale(nextLocale);
      syncTriggerLocalization(nextLocale);
      ctx.host.invalidateCache();
      syncEmbeddedTrigger();
      syncGeometry();
    }, signal);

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
        stopDiagPoll();
        detachRailGlass();
        detachTriggerObservers();
        ctx.host.setBrowserOccluder(hostEl, false);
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
