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
  AuroraFrameRate,
  AuroraPalettePreset,
  AuroraRippleConfig,
  LightGradientPreset,
  MotionTier,
  PaletteId,
  PaletteTokenSet,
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
  AURORA_PRESET_LIGHT_STOPS,
  POINT_LIGHT_PRESETS,
  getSharedSoftGlassEngine,
  releaseSharedSoftGlassEngine,
  type AuroraStageMoodPreset,
  type PointLightColorStop,
  type PointLightPresetName,
  type SoftGlassEngine,
  type SoftGlassPointLightConfig,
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

const LIGHT_PRESET_MAP: Record<Exclude<LightGradientPreset, 'auto-stage'>, PointLightPresetName> = {
  'prism-sectoral': 'prism-sectoral',
  'aurora-sectoral': 'aurora-sectoral',
  'warm-gold-solid': 'warm-gold-solid',
  'ice-cyan-solid': 'ice-cyan-solid',
  'pure-white-soft-light': 'pure-white-soft',
};

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FALLBACK_AUTO_STOPS: readonly string[] = [
  '#6e9bff',
  '#5bb8ff',
  '#6de6dc',
  '#8cb8ff',
  '#a892ff',
  '#7ca4ff',
];

const MONO_PRESETS: readonly { value: string; label: string }[] = [
  { value: 'Maple Mono', label: 'Maple Mono' },
  { value: 'JetBrains Mono', label: 'JetBrains' },
  { value: 'Cascadia Code', label: 'Cascadia' },
];

type SelectableStageKind = 'none' | 'aurora-ripple' | 'static-image' | 'video-loop';

const DEFAULT_AURORA_RIPPLE: AuroraRippleConfig = {
  palette: 'follow-theme',
  frameRate: 'native',
  auroraIntensity: 1.0,
  dotWaveIntensity: 0.9,
  matrixOpacity: 0.38,
  motionSpeed: 1.0,
  clickRipple: true,
  interactiveHover: true,
};

function readAuroraRippleConfig(cfg: ApogeeConfig): AuroraRippleConfig {
  const ar = cfg.wallpaper.auroraRipple;
  return ar ? { ...DEFAULT_AURORA_RIPPLE, ...ar } : DEFAULT_AURORA_RIPPLE;
}

const ADAPTIVE_HOST_PROPS: readonly string[] = [
  '--ap-surface-0',
  '--ap-surface-1',
  '--ap-ink-primary',
  '--ap-ink-muted',
  '--ap-accent',
  '--ap-on-accent',
  '--ap-accent-muted',
  '--ap-hairline',
  '--ap-hairline-strong',
  '--ap-top-sheen',
];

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
  return source.kind === 'static-image' || source.kind === 'video-loop' ? source.path : '';
}

function buildSourceForKind(kind: SelectableStageKind, current: WallpaperSource): WallpaperSource {
  const existingPath = extractMediaPath(current);
  switch (kind) {
    case 'none':
      return { kind: 'none' };
    case 'aurora-ripple':
      return { kind: 'aurora-ripple' };
    case 'static-image':
      return { kind: 'static-image', path: existingPath };
    case 'video-loop':
      return { kind: 'video-loop', path: existingPath };
  }
}

function buildConsolePointLightPatch(
  cfg: ApogeeConfig,
  adaptive: AdaptivePalette | null
): Partial<SoftGlassPointLightConfig> {
  const rawIntensity = cfg.softGlass?.masterIntensity;
  const intensity =
    typeof rawIntensity === 'number' && Number.isFinite(rawIntensity)
      ? Math.max(0, Math.min(3, rawIntensity))
      : 1.08;
  const enabled = intensity > 0.001;
  const preset = cfg.softGlass?.lightPalette ?? 'prism-sectoral';

  if (preset === 'auto-stage') {
    const valid = (adaptive?.lightStops ?? [])
      .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
      .filter((s) => HEX_COLOR_RE.test(s));
    let list: readonly string[];
    if (valid.length >= 2) {
      list = valid;
    } else if (
      cfg.wallpaper?.enabled &&
      cfg.wallpaper?.source?.kind === 'aurora-ripple' &&
      cfg.wallpaper?.auroraRipple?.palette &&
      cfg.wallpaper.auroraRipple.palette !== 'follow-theme'
    ) {
      const mood = cfg.wallpaper.auroraRipple.palette as AuroraStageMoodPreset;
      list = AURORA_PRESET_LIGHT_STOPS[mood] ?? FALLBACK_AUTO_STOPS;
    } else {
      list = FALLBACK_AUTO_STOPS;
    }
    const count = Math.min(6, list.length);
    const step = 360 / count;
    const sectorStops: PointLightColorStop[] = [];
    for (let i = 0; i < count; i += 1) {
      sectorStops.push({ angleDeg: Math.round(i * step), color: list[i] });
    }
    return {
      ...POINT_LIGHT_PRESETS['prism-sectoral'],
      enabled,
      intensity,
      colorMode: 'sectoral',
      sectorStops,
    };
  }

  const mapped = LIGHT_PRESET_MAP[preset] ?? 'prism-sectoral';
  const base = POINT_LIGHT_PRESETS[mapped];
  return {
    ...base,
    enabled,
    intensity,
    sectorStops: base.sectorStops.map((s) => ({ ...s })),
  };
}

function applyAdaptiveHostTokens(
  hostEl: HTMLElement,
  tokens: PaletteTokenSet,
  scheme: 'dark' | 'light'
): void {
  hostEl.style.setProperty('--ap-surface-0', tokens.zoneA);
  hostEl.style.setProperty('--ap-surface-1', tokens.zoneB);
  hostEl.style.setProperty('--ap-ink-primary', tokens.ink);
  hostEl.style.setProperty('--ap-ink-muted', tokens.inkMuted);
  hostEl.style.setProperty('--ap-accent', tokens.accent);
  hostEl.style.setProperty('--ap-on-accent', tokens.onAccent);
  hostEl.style.setProperty('--ap-accent-muted', tokens.accentSoft);
  hostEl.style.setProperty('--ap-hairline', tokens.hairline);
  hostEl.style.setProperty('--ap-hairline-strong', tokens.hairlineStrong);
  hostEl.style.setProperty(
    '--ap-top-sheen',
    scheme === 'light' ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.06)'
  );
}

function clearAdaptiveHostTokens(hostEl: HTMLElement): void {
  for (const prop of ADAPTIVE_HOST_PROPS) {
    hostEl.style.removeProperty(prop);
  }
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
 * Exposes ONLY minimal Soft Glass controls (Master Intensity + Light Gradient Palette).
 */
const consolePlugin: ApogeePlugin = {
  id: 'console',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const initialCfg = ctx.getConfig();
    let lastSyncedMediaPath = extractMediaPath(initialCfg.wallpaper.source);
    let mediaInputFocused = false;
    let lastSyncedMonoFamily = initialCfg.typography.monoFamily;
    let monoInputFocused = false;

    const [open, setOpen] = createSignal(false);
    const [embeddedTriggerActive, setEmbeddedTriggerActive] = createSignal(false);
    const [tab, setTab] = createSignal<TabId>('appearance');
    const [cfg, setCfg] = createSignal<ApogeeConfig>(initialCfg);
    const [hostLocale, setHostLocale] = createSignal<HostLocaleState>(
      readHostLocaleState(ctx, initialCfg)
    );
    const [motionTier, setMotionTier] = createSignal<MotionTier>(
      resolveEffectiveMotionTier(initialCfg.theme.motion, window)
    );
    const [mediaPathDraft, setMediaPathDraft] = createSignal<string>(lastSyncedMediaPath);
    const [monoFamilyDraft, setMonoFamilyDraft] = createSignal<string>(lastSyncedMonoFamily);
    const [activity, setActivity] = createSignal(ctx.perf.state);
    const [wpStatus, setWpStatus] = createSignal(ctx.getWallpaperStatus());
    const [telemetry, setTelemetry] = createSignal(ctx.getTelemetry());
    const [diag, setDiag] = createSignal(ctx.getDiagnostics());
    const initialRegionAFrame = ctx.host.measureRegionAFrame();
    const [regionAFrame, setRegionAFrame] = createSignal<RegionAFrame | null>(initialRegionAFrame);
    const [softGlassDiag, setSoftGlassDiag] = createSignal<SoftGlassDiagnosticView>({
      surfaces: 0,
      uniqueFilters: 0,
      pointLight: 'off',
    });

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
      railEngine.updatePointLight(buildConsolePointLightPatch(cfg(), latestAdaptive));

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
                  for (const rec of records) {
                    if (
                      rec.target instanceof HTMLElement &&
                      rec.target.closest('[data-apogee-owned="1"]')
                    ) {
                      continue;
                    }
                    if (ctx.host.isStreamingTextMutationTarget(rec.target)) continue;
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
      const chosen = nextCfg.theme.palette;
      const effectiveTier = resolveEffectiveMotionTier(nextCfg.theme.motion, window);
      setMotionTier(effectiveTier);
      applyMotionTier(hostEl, effectiveTier);

      hostEl.style.setProperty('--ap-font-mono', buildConsoleMonoStack(nextCfg.typography.monoFamily));
      if (nextCfg.wallpaper.enabled) {
        hostEl.setAttribute('data-stage-active', '1');
      } else {
        hostEl.removeAttribute('data-stage-active');
      }

      if (chosen === 'auto') {
        if (latestAdaptive) {
          hostEl.setAttribute('data-palette', 'auto');
          applyAdaptiveHostTokens(
            hostEl,
            scheme === 'light' ? latestAdaptive.light : latestAdaptive.dark,
            scheme
          );
          return;
        }
        clearAdaptiveHostTokens(hostEl);
        hostEl.setAttribute('data-palette', scheme === 'light' ? 'porcelain-cool' : 'zenith-dark');
        return;
      }

      clearAdaptiveHostTokens(hostEl);
      let effective: Exclude<PaletteId, 'auto'> = chosen;
      if (nextCfg.theme.followHostScheme) {
        const isLight = chosen === 'alabaster-light' || chosen === 'porcelain-cool';
        if (scheme === 'light' && !isLight) {
          effective = chosen === 'graphite-warm' ? 'alabaster-light' : 'porcelain-cool';
        } else if (scheme === 'dark' && isLight) {
          effective = chosen === 'alabaster-light' ? 'graphite-warm' : 'zenith-dark';
        }
      }
      hostEl.setAttribute('data-palette', effective);
    };

    const syncDraftsFromConfig = (nextCfg: ApogeeConfig) => {
      const nextMediaPath = extractMediaPath(nextCfg.wallpaper.source);
      if (nextMediaPath !== lastSyncedMediaPath) {
        if (!mediaInputFocused) {
          setMediaPathDraft(nextMediaPath);
        }
        lastSyncedMediaPath = nextMediaPath;
      }

      const nextMonoFamily = nextCfg.typography.monoFamily;
      if (nextMonoFamily !== lastSyncedMonoFamily) {
        if (!monoInputFocused) {
          setMonoFamilyDraft(nextMonoFamily);
        }
        lastSyncedMonoFamily = nextMonoFamily;
      }
    };

    const syncAll = () => {
      const nextCfg = ctx.getConfig();
      const nextLocale = readHostLocaleState(ctx, nextCfg);
      latestAdaptive = ctx.getAdaptivePalette();
      setCfg(nextCfg);
      setHostLocale(nextLocale);
      syncTriggerLocalization(nextLocale);
      syncDraftsFromConfig(nextCfg);
      setActivity(ctx.perf.state);
      setWpStatus(ctx.getWallpaperStatus());
      setTelemetry(ctx.getTelemetry());
      setDiag(ctx.getDiagnostics());
      syncPaletteAttr(nextCfg);
      if (railMounted && railEl) {
        syncRailGlass();
      }
      syncGeometry();
      syncEmbeddedTrigger();
    };

    ctx.onStateChange(syncAll, signal);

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
        const paletteOptions = createMemo((): readonly { value: PaletteId; label: string }[] => {
          const m = msg().palettes;
          return [
            { value: 'zenith-dark', label: m.zenithDark },
            { value: 'graphite-warm', label: m.graphiteWarm },
            { value: 'alabaster-light', label: m.alabasterLight },
            { value: 'porcelain-cool', label: m.porcelainCool },
            { value: 'auto', label: m.auto },
          ];
        });
        const lightPaletteOptions = createMemo(
          (): readonly { value: LightGradientPreset; label: string }[] => {
            const m = msg().lightPalettes;
            return [
              { value: 'prism-sectoral', label: m.prismSectoral },
              { value: 'aurora-sectoral', label: m.auroraSectoral },
              { value: 'warm-gold-solid', label: m.warmGoldSolid },
              { value: 'ice-cyan-solid', label: m.iceCyanSolid },
              { value: 'pure-white-soft-light', label: m.pureWhiteSoftLight },
              { value: 'auto-stage', label: m.autoStage },
            ];
          }
        );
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
            ];
          }
        );
        const auroraPaletteOptions = createMemo(
          (): readonly { value: AuroraPalettePreset; label: string }[] => {
            const m = msg().auroraPalettes;
            return [
              { value: 'follow-theme', label: m.followTheme },
              { value: 'cobalt', label: m.cobalt },
              { value: 'aurora', label: m.aurora },
              { value: 'nebula', label: m.nebula },
              { value: 'amber', label: m.amber },
              { value: 'monochrome', label: m.monochrome },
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
        let monoInputEl: HTMLInputElement | null = null;
        let localeSelectEl: HTMLSelectElement | null = null;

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
          if (src.kind !== 'static-image' && src.kind !== 'video-loop') return;
          const raw = rawOverride ?? mediaInputEl?.value ?? mediaPathDraft();
          const normalized = normalizeMediaPathInput(raw);
          setMediaPathDraft(normalized);
          if (mediaInputEl && mediaInputEl.value !== normalized) {
            mediaInputEl.value = normalized;
          }
          const kind = inferMediaSourceKind(normalized, src.kind);
          ctx.patchConfig({
            wallpaper: {
              ...c().wallpaper,
              enabled: true,
              source: { kind, path: normalized },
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
                  <button type="button" class="ap-close" onClick={() => setConsoleOpen(false)}>
                    {msg().closeEsc}
                  </button>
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
                      <HairlineSection title={msg().sections.palette}>
                        <div class="ap-seg-wrap">
                          <Segmented
                            options={paletteOptions()}
                            value={c().theme.palette}
                            motionTier={motionTier()}
                            onChange={(palette) =>
                              ctx.patchConfig({ theme: { ...c().theme, palette } })
                            }
                          />
                        </div>
                        <ToggleRow
                          title={msg().optics.followHostScheme}
                          description={msg().optics.followHostSchemeDesc}
                          checked={c().theme.followHostScheme}
                          onChange={(followHostScheme) =>
                            ctx.patchConfig({ theme: { ...c().theme, followHostScheme } })
                          }
                        />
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

                        <div class="ap-subhead">{msg().optics.lightGradientPalette}</div>
                        <div
                          class="ap-light-grid"
                          role="group"
                          aria-label={msg().optics.lightGradientPalette}
                        >
                          <For each={lightPaletteOptions()}>
                            {(opt) => (
                              <button
                                type="button"
                                class="ap-light-chip"
                                aria-pressed={
                                  c().softGlass.lightPalette === opt.value ? 'true' : 'false'
                                }
                                onClick={() =>
                                  ctx.patchConfig({
                                    softGlass: { ...c().softGlass, lightPalette: opt.value },
                                  })
                                }
                              >
                                {opt.label}
                              </button>
                            )}
                          </For>
                        </div>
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
                        <ToggleRow
                          title={msg().stage.enableStage}
                          description={msg().stage.enableStageDesc}
                          checked={c().wallpaper.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, enabled } })
                          }
                        />
                        <div class="ap-subhead">{msg().stage.stageSource}</div>
                        <div
                          class="ap-source-grid"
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
                                aria-pressed={
                                  c().wallpaper.source.kind === opt.value ? 'true' : 'false'
                                }
                                onClick={() => {
                                  const source = buildSourceForKind(
                                    opt.value,
                                    c().wallpaper.source
                                  );
                                  ctx.patchConfig({
                                    wallpaper: {
                                      ...c().wallpaper,
                                      enabled:
                                        opt.value === 'none' ? c().wallpaper.enabled : true,
                                      source,
                                    },
                                  });
                                }}
                              >
                                {opt.label}
                              </button>
                            )}
                          </For>
                        </div>

                        <Show when={c().wallpaper.source.kind !== 'none'}>
                          <RangeRow
                            title={msg().stage.stageOpacity}
                            valueLabel={`${Math.round(c().wallpaper.opacity * 100)}%`}
                            min={0.1}
                            max={1.0}
                            step={0.05}
                            value={c().wallpaper.opacity}
                            onChange={(opacity) =>
                              ctx.patchConfig({ wallpaper: { ...c().wallpaper, opacity } })
                            }
                          />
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
                      </HairlineSection>

                      <Show when={c().wallpaper.source.kind === 'aurora-ripple'}>
                        <HairlineSection title={msg().sections.auroraRipple}>
                          <div class="ap-subhead">{msg().stage.horizonPalette}</div>
                          <div
                            class="ap-light-grid"
                            role="group"
                            aria-label={msg().stage.auroraPaletteAria}
                          >
                            <For each={auroraPaletteOptions()}>
                              {(opt) => (
                                <button
                                  type="button"
                                  class="ap-light-chip"
                                  aria-pressed={
                                    readAuroraRippleConfig(c()).palette === opt.value
                                      ? 'true'
                                      : 'false'
                                  }
                                  onClick={() => {
                                    const ar = readAuroraRippleConfig(c());
                                    ctx.patchConfig({
                                      wallpaper: {
                                        ...c().wallpaper,
                                        auroraRipple: { ...ar, palette: opt.value },
                                      },
                                    });
                                  }}
                                >
                                  {opt.label}
                                </button>
                              )}
                            </For>
                          </div>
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
      { attributes: true, attributeFilter: ['class', 'data-theme', 'data-apogee-palette', 'lang'] },
      (records) => {
        let paletteDirty = false;
        let langDirty = false;
        for (const r of records) {
          if (r.type !== 'attributes') continue;
          if (r.attributeName === 'lang') langDirty = true;
          else paletteDirty = true;
        }
        if (paletteDirty) syncPaletteAttr(ctx.getConfig());
        if (langDirty) handleLocaleRemount();
      },
      signal
    );
    if (document.body) {
      ctx.domHub.observeMutations(
        document.body,
        { attributes: true, attributeFilter: ['class'] },
        () => syncPaletteAttr(ctx.getConfig()),
        signal
      );
      ctx.domHub.observeMutations(
        document.body,
        { childList: true, subtree: false },
        () => syncEmbeddedTrigger(),
        signal
      );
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
