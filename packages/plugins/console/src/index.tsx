import type { ApogeePlugin, PluginContext, ZoneABounds } from '@apogee/kernel';
import type {
  AdaptivePalette,
  ApogeeConfig,
  BlurStrategy,
  PaletteId,
  PaletteTokenSet,
  WallpaperSource,
} from '@apogee/protocol';
import {
  HairlineSection,
  RangeRow,
  Segmented,
  ToggleRow,
  applyHostGeometry,
  mountShadowSolid,
} from '@apogee/ui-kit';
import { For, Match, Show, Switch, createSignal } from 'solid-js';
import consoleCss from './console.css?inline';

type TabId = 'appearance' | 'background' | 'workbench' | 'system';

const PALETTES: readonly { value: PaletteId; label: string }[] = [
  { value: 'zenith-dark', label: 'Zenith' },
  { value: 'graphite-warm', label: 'Graphite' },
  { value: 'alabaster-light', label: 'Alabaster' },
  { value: 'porcelain-cool', label: 'Porcelain' },
  { value: 'auto', label: 'Auto' },
];

const BLUR_STRATEGIES: readonly { value: BlurStrategy; label: string }[] = [
  { value: 'gpu-downsampled-blur', label: 'GPU Blur' },
  { value: 'decoupled-backdrop', label: 'Backdrop' },
  { value: 'flat', label: 'Flat' },
];

const MONO_PRESETS: readonly { value: string; label: string }[] = [
  { value: 'Maple Mono', label: 'Maple Mono' },
  { value: 'JetBrains Mono', label: 'JetBrains' },
  { value: 'Cascadia Code', label: 'Cascadia' },
];

type SelectableStageKind =
  | 'none'
  | 'onboarding-ambient-glow'
  | 'character-sea-ripple'
  | 'static-image'
  | 'video-loop';

const STAGE_SOURCES: readonly { value: SelectableStageKind; label: string; fullWidth?: boolean }[] = [
  { value: 'none', label: 'None (Solid)' },
  { value: 'onboarding-ambient-glow', label: 'Onboarding Glow' },
  { value: 'character-sea-ripple', label: 'Char Sea Ripple' },
  { value: 'static-image', label: 'Static Image' },
  { value: 'video-loop', label: 'Video Loop', fullWidth: true },
];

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

function buildConsoleMonoStack(primaryRaw: string): string {
  const clean = primaryRaw.trim().replace(/^["']+|["']+$/g, '') || 'Maple Mono';
  const quoted = /^[a-z0-9-]+$/i.test(clean) ? clean : `'${clean.replace(/'/g, "\\'")}'`;
  return `${quoted}, 'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace`;
}

function extractMediaPath(source: WallpaperSource): string {
  return source.kind === 'static-image' || source.kind === 'video-loop' ? source.path : '';
}

function buildSourceForKind(kind: SelectableStageKind, current: WallpaperSource): WallpaperSource {
  const existingPath = extractMediaPath(current);
  switch (kind) {
    case 'none':
      return { kind: 'none' };
    case 'onboarding-ambient-glow':
      return { kind: 'onboarding-ambient-glow' };
    case 'character-sea-ripple':
      return { kind: 'character-sea-ripple' };
    case 'static-image':
      return { kind: 'static-image', path: existingPath };
    case 'video-loop':
      return { kind: 'video-loop', path: existingPath };
  }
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
  transition: background-color 120ms ease, color 120ms ease;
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
 * Apogee Console (远地点控制中心) — Native-geometry-mirrored inspector rail
 * rendered inside Shadow DOM, triggered by a native-embedded `A` titlebar button.
 */
const consolePlugin: ApogeePlugin = {
  id: 'console',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const [open, setOpen] = createSignal(false);
    const [embeddedTriggerActive, setEmbeddedTriggerActive] = createSignal(false);
    const [tab, setTab] = createSignal<TabId>('appearance');
    const [cfg, setCfg] = createSignal<ApogeeConfig>(ctx.getConfig());
    const [mediaPathDraft, setMediaPathDraft] = createSignal<string>(
      extractMediaPath(ctx.getConfig().wallpaper.source)
    );
    const [activity, setActivity] = createSignal(ctx.perf.state);
    const [wpStatus, setWpStatus] = createSignal(ctx.getWallpaperStatus());
    const [telemetry, setTelemetry] = createSignal(ctx.getTelemetry());
    const [diag, setDiag] = createSignal(ctx.getDiagnostics());
    const [zoneABounds, setZoneABounds] = createSignal<ZoneABounds | null>(
      ctx.host.measureZoneABounds()
    );

    const triggerStyleEl = ensureTriggerStyle();
    const embeddedBtn = document.createElement('button');
    embeddedBtn.type = 'button';
    embeddedBtn.setAttribute('data-apogee-owned', '1');
    embeddedBtn.setAttribute('data-apogee-trigger', '1');
    embeddedBtn.setAttribute('aria-label', 'Apogee Console');
    embeddedBtn.setAttribute('aria-expanded', 'false');
    embeddedBtn.title = 'Apogee Console (Alt+Shift+A)';
    embeddedBtn.textContent = 'A';

    let hostEl: HTMLElement | null = null;
    let latestAdaptive: AdaptivePalette | null = ctx.getAdaptivePalette();
    let triggerSyncQueued = false;
    let observedTriggerRoots: HTMLElement[] = [];
    let triggerObserverAc: AbortController | null = null;

    const setConsoleOpen = (nextOrUpdater: boolean | ((prev: boolean) => boolean)) => {
      setOpen((prev) => {
        const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        embeddedBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
        if (next) syncGeometry();
        return next;
      });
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

    const syncGeometry = () => {
      if (!hostEl || signal.aborted) return;
      ctx.domHub.scheduleRead(() => {
        if (signal.aborted) return;
        const geom = ctx.host.sampleHostGeometry();
        const bounds = ctx.host.measureZoneABounds();
        const vw = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0);
        // Keep the trigger pill clear of native Windows (- □ ×) + right-side pane buttons (176px),
        // and when a right sidecar/Swarm pane is open, dock it cleanly in the open conversation
        // titlebar gap just to the left of the conversation header's right-aligned action icons.
        let triggerRightPx = 176;
        if (vw > 0 && bounds && bounds.rects.length >= 2) {
          const primaryRect = bounds.rects[0];
          const primaryRight = primaryRect.left + primaryRect.width;
          const candidateRight = Math.round(vw - primaryRight + 76);
          if (candidateRight >= 176 && vw - candidateRight >= primaryRect.left + 140) {
            triggerRightPx = candidateRight;
          }
        }
        ctx.domHub.scheduleWrite(() => {
          if (signal.aborted || !hostEl) return;
          applyHostGeometry(hostEl, geom);
          hostEl.style.setProperty('--ap-trigger-right', `${triggerRightPx}px`);
          setZoneABounds(bounds);
        });
      });
    };

    const syncPaletteAttr = (nextCfg: ApogeeConfig) => {
      if (!hostEl) return;
      const scheme = ctx.host.detectHostColorScheme();
      const chosen = nextCfg.theme.palette;

      hostEl.style.setProperty('--ap-font-mono', buildConsoleMonoStack(nextCfg.typography.monoFamily));
      hostEl.style.setProperty('--ap-surface-opacity', String(nextCfg.material.surfaceOpacity));
      hostEl.style.setProperty('--ap-surface-blur', `${nextCfg.material.surfaceBlurPx}px`);
      if (nextCfg.wallpaper.enabled) {
        hostEl.setAttribute('data-stage-active', '1');
      } else {
        hostEl.removeAttribute('data-stage-active');
      }
      if (nextCfg.material.surfaceBlurPx > 0 && nextCfg.material.blurStrategy !== 'flat') {
        hostEl.setAttribute('data-surface-blur-active', '1');
      } else {
        hostEl.removeAttribute('data-surface-blur-active');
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

    const syncAll = () => {
      const nextCfg = ctx.getConfig();
      latestAdaptive = ctx.getAdaptivePalette();
      setCfg(nextCfg);
      setMediaPathDraft(extractMediaPath(nextCfg.wallpaper.source));
      setActivity(ctx.perf.state);
      setWpStatus(ctx.getWallpaperStatus());
      setTelemetry(ctx.getTelemetry());
      setDiag(ctx.getDiagnostics());
      syncPaletteAttr(nextCfg);
      syncGeometry();
      syncEmbeddedTrigger();
    };

    ctx.onStateChange(syncAll, signal);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setConsoleOpen((v) => !v);
      } else if (e.key === 'Escape' && open()) {
        setConsoleOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener(
      'resize',
      () => {
        syncGeometry();
        syncEmbeddedTrigger();
      },
      { passive: true, signal }
    );

    hostEl = mountShadowSolid(
      'apogee-console-host',
      consoleCss,
      () => {
        const c = cfg;
        const applyMediaPath = () => {
          const src = c().wallpaper.source;
          if (src.kind !== 'static-image' && src.kind !== 'video-loop') return;
          ctx.patchConfig({
            wallpaper: {
              ...c().wallpaper,
              enabled: true,
              source: { kind: src.kind, path: mediaPathDraft().trim() },
            },
          });
        };
        const zoneAStatusLabel = () => {
          const z = zoneABounds();
          if (!z || z.rects.length === 0) return 'fallback';
          return `matched (${z.rects.length} ${z.rects.length === 1 ? 'rect' : 'rects'})`;
        };
        const floatingComposerLabel = () => {
          const z = zoneABounds();
          if (!z || z.rects.length === 0) return 'n/a';
          return z.composerFloatsOverWell ? 'floating' : 'docked';
        };

        return (
          <>
            <Show when={!embeddedTriggerActive() && !open()}>
              <button
                type="button"
                class="ap-trigger"
                aria-label="Apogee Console"
                onClick={() => setConsoleOpen(true)}
                title="Apogee Console (Alt+Shift+A)"
              >
                <span>A</span>
              </button>
            </Show>

            <Show when={open()}>
              <aside class="ap-rail" role="dialog" aria-label="Apogee Console">
                <header class="ap-header">
                  <div class="ap-brand">
                    <span class="ap-brand-title">Apogee</span>
                    <span class="ap-brand-cn">远地点</span>
                  </div>
                  <button type="button" class="ap-close" onClick={() => setConsoleOpen(false)}>
                    ESC
                  </button>
                </header>

                <nav class="ap-tabs" role="tablist">
                  {(
                    [
                      ['appearance', 'Optics'],
                      ['background', 'Stage'],
                      ['workbench', 'Tools'],
                      ['system', 'Core'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      type="button"
                      role="tab"
                      class="ap-tab"
                      aria-selected={tab() === id ? 'true' : 'false'}
                      onClick={() => {
                        setTab(id);
                        if (id === 'system') syncGeometry();
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </nav>

                <div class="ap-body">
                  <Switch>
                    <Match when={tab() === 'appearance'}>
                      <HairlineSection title="Palette">
                        <div class="ap-seg-wrap">
                          <Segmented
                            options={PALETTES}
                            value={c().theme.palette}
                            onChange={(palette) =>
                              ctx.patchConfig({ theme: { ...c().theme, palette } })
                            }
                          />
                        </div>
                        <ToggleRow
                          title="Follow Host Scheme"
                          description="Auto-pair curated dark/light preset with Antigravity"
                          checked={c().theme.followHostScheme}
                          onChange={(followHostScheme) =>
                            ctx.patchConfig({ theme: { ...c().theme, followHostScheme } })
                          }
                        />
                      </HairlineSection>

                      <HairlineSection title="Three-Tier Materiality">
                        <Segmented
                          options={BLUR_STRATEGIES}
                          value={c().material.blurStrategy}
                          onChange={(blurStrategy) =>
                            ctx.patchConfig({
                              material: { ...c().material, blurStrategy },
                            })
                          }
                        />

                        <div class="ap-subhead">Zone A — Canvas Well</div>
                        <RangeRow
                          title="Well Opacity"
                          valueLabel={`${Math.round(c().material.wellOpacity * 100)}%`}
                          min={0}
                          max={1}
                          step={0.02}
                          value={c().material.wellOpacity}
                          onChange={(wellOpacity) =>
                            ctx.patchConfig({
                              material: { ...c().material, wellOpacity },
                            })
                          }
                        />
                        <RangeRow
                          title="Well Blur"
                          valueLabel={`${c().material.wellBlurPx}px`}
                          min={0}
                          max={48}
                          step={1}
                          value={c().material.wellBlurPx}
                          onChange={(wellBlurPx) =>
                            ctx.patchConfig({
                              material: { ...c().material, wellBlurPx },
                            })
                          }
                        />

                        <div class="ap-subhead">Zone B — Chrome Shell</div>
                        <RangeRow
                          title="Shell Opacity"
                          valueLabel={`${Math.round(c().material.shellOpacity * 100)}%`}
                          min={0}
                          max={1}
                          step={0.02}
                          value={c().material.shellOpacity}
                          onChange={(shellOpacity) =>
                            ctx.patchConfig({
                              material: { ...c().material, shellOpacity },
                            })
                          }
                        />
                        <RangeRow
                          title="Shell Blur"
                          valueLabel={`${c().material.shellBlurPx}px`}
                          min={0}
                          max={48}
                          step={1}
                          value={c().material.shellBlurPx}
                          onChange={(shellBlurPx) =>
                            ctx.patchConfig({
                              material: { ...c().material, shellBlurPx },
                            })
                          }
                        />

                        <div class="ap-subhead">Zone C — Elevated Surfaces</div>
                        <RangeRow
                          title="Surface Opacity"
                          valueLabel={`${Math.round(c().material.surfaceOpacity * 100)}%`}
                          min={0}
                          max={1}
                          step={0.02}
                          value={c().material.surfaceOpacity}
                          onChange={(surfaceOpacity) =>
                            ctx.patchConfig({
                              material: { ...c().material, surfaceOpacity },
                            })
                          }
                        />
                        <RangeRow
                          title="Surface Blur"
                          valueLabel={`${c().material.surfaceBlurPx}px`}
                          min={0}
                          max={48}
                          step={1}
                          value={c().material.surfaceBlurPx}
                          onChange={(surfaceBlurPx) =>
                            ctx.patchConfig({
                              material: { ...c().material, surfaceBlurPx },
                            })
                          }
                        />
                      </HairlineSection>

                      <HairlineSection title="Typography">
                        <div class="ap-field-row">
                          <span class="ap-row-title">Monospace Family</span>
                          <div class="ap-seg-wrap">
                            <Segmented
                              options={MONO_PRESETS}
                              value={c().typography.monoFamily}
                              onChange={(monoFamily) =>
                                ctx.patchConfig({
                                  typography: { ...c().typography, monoFamily },
                                })
                              }
                            />
                          </div>
                          <input
                            type="text"
                            class="ap-input"
                            aria-label="Custom monospace font family"
                            placeholder="Maple Mono"
                            value={c().typography.monoFamily}
                            onChange={(e) => {
                              const next = e.currentTarget.value.trim();
                              if (next) {
                                ctx.patchConfig({
                                  typography: { ...c().typography, monoFamily: next },
                                });
                              }
                            }}
                          />
                        </div>
                        <ToggleRow
                          title="Prefer VF CJK"
                          description="Noto Sans SC VF on Win/Linux; preserves PingFang SC on macOS"
                          checked={c().typography.preferVfCjk}
                          onChange={(preferVfCjk) =>
                            ctx.patchConfig({
                              typography: { ...c().typography, preferVfCjk },
                            })
                          }
                        />
                        <ToggleRow
                          title="Local Fonts"
                          description="Load offline WOFF2 bundles from daemon /fonts/*"
                          checked={c().typography.useLocalFonts}
                          onChange={(useLocalFonts) =>
                            ctx.patchConfig({
                              typography: { ...c().typography, useLocalFonts },
                            })
                          }
                        />
                      </HairlineSection>

                      <HairlineSection title="Optical Pipeline">
                        <ToggleRow
                          title="Horizon Aura"
                          description="Subtle bottom hairline accent (0 FPS when paused)"
                          checked={c().theme.horizonAura}
                          onChange={(horizonAura) =>
                            ctx.patchConfig({ theme: { ...c().theme, horizonAura } })
                          }
                        />
                        <ToggleRow
                          title="Smooth Caret"
                          description="GPU transform caret tracking"
                          checked={c().theme.smoothCaret}
                          onChange={(smoothCaret) =>
                            ctx.patchConfig({ theme: { ...c().theme, smoothCaret } })
                          }
                        />
                        <ToggleRow
                          title="Streaming Ink Fade"
                          description="CSS.highlights zero-DOM-mutation text fade"
                          checked={c().theme.streamingInkFade}
                          onChange={(streamingInkFade) =>
                            ctx.patchConfig({ theme: { ...c().theme, streamingInkFade } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'background'}>
                      <HairlineSection title="Full-Bleed Stage">
                        <ToggleRow
                          title="Enable Stage"
                          description="Full-bleed Plane 0 stage & dual-zone backdrop planes"
                          checked={c().wallpaper.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, enabled } })
                          }
                        />
                        <div class="ap-subhead">Stage Source</div>
                        <div class="ap-source-grid" role="group" aria-label="Stage Source">
                          <For each={STAGE_SOURCES}>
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

                        <Show
                          when={
                            c().wallpaper.source.kind === 'static-image' ||
                            c().wallpaper.source.kind === 'video-loop'
                          }
                        >
                          <div class="ap-field-row">
                            <span class="ap-row-desc">Local Media Path</span>
                            <div class="ap-input-group">
                              <input
                                type="text"
                                class="ap-input"
                                aria-label="Local media path"
                                placeholder="C:\path\to\wallpaper.avif or .mp4"
                                value={mediaPathDraft()}
                                onInput={(e) => setMediaPathDraft(e.currentTarget.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    applyMediaPath();
                                  }
                                }}
                              />
                              <button
                                type="button"
                                class="ap-apply-btn"
                                onClick={applyMediaPath}
                              >
                                Apply
                              </button>
                            </div>
                          </div>
                        </Show>

                        <ToggleRow
                          title="Auto-Pause on Stream & Scroll"
                          description="Hard-pauses stage rendering to 0 FPS during activity"
                          checked={c().wallpaper.pauseOnStreaming}
                          onChange={(pauseOnStreaming) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, pauseOnStreaming } })
                          }
                        />
                        <ToggleRow
                          title="Pause on Window Blur"
                          description="Zero GPU draw while Antigravity is unfocused"
                          checked={c().wallpaper.pauseOnBlur}
                          onChange={(pauseOnBlur) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, pauseOnBlur } })
                          }
                        />
                      </HairlineSection>

                      <HairlineSection title="Companion Rig">
                        <ToggleRow
                          title="Pixel Mascot"
                          description="OffscreenCanvas worker above composer (0 FPS when busy)"
                          checked={c().mascot.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ mascot: { ...c().mascot, enabled } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'workbench'}>
                      <HairlineSection title="Localization & Telemetry">
                        <ToggleRow
                          title="Host Localization (汉化)"
                          description="Container-pruned chrome translation (0 ms on chat stream)"
                          checked={c().i18n.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ i18n: { ...c().i18n, enabled } })
                          }
                        />
                        <ToggleRow
                          title="Quota & Context Telemetry HUD"
                          description="Precision numeric & bar telemetry (no vial)"
                          checked={c().telemetry.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ telemetry: { ...c().telemetry, enabled } })
                          }
                        />
                      </HairlineSection>
                      <HairlineSection title="Workbench Modules">
                        <ToggleRow
                          title="Reasoning Effort Slider"
                          checked={c().workbench.effortSlider}
                          onChange={(effortSlider) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, effortSlider } })
                          }
                        />
                        <ToggleRow
                          title="Pure-Rust Inline Diff"
                          checked={c().workbench.inlineDiff}
                          onChange={(inlineDiff) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, inlineDiff } })
                          }
                        />
                        <ToggleRow
                          title="Omni Range File Viewer"
                          checked={c().workbench.omniViewer}
                          onChange={(omniViewer) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, omniViewer } })
                          }
                        />
                        <ToggleRow
                          title="Chat Mode Workspace"
                          checked={c().workbench.chatMode}
                          onChange={(chatMode) =>
                            ctx.patchConfig({ workbench: { ...c().workbench, chatMode } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'system'}>
                      <HairlineSection title="Runtime Telemetry">
                        <div class="ap-kv">
                          <span class="ap-kv-k">PerfGovernor</span>
                          <span class="ap-kv-v ap-mono">{activity()}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Daemon RSS</span>
                          <span class="ap-kv-v ap-mono">
                            {telemetry()
                              ? `${(telemetry()!.daemonRssKb / 1024).toFixed(1)} MiB`
                              : '—'}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Wallpaper Worker</span>
                          <span class="ap-kv-v ap-mono">
                            {wpStatus().workerRunning
                              ? `${wpStatus().backend} (${wpStatus().activeFps} fps)`
                              : 'stopped (0 B)'}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Mounted Plugins</span>
                          <span class="ap-kv-v ap-mono">{ctx.getActivePlugins().length}</span>
                        </div>
                      </HairlineSection>

                      <HairlineSection title="Host Surface Diagnostics">
                        <div class="ap-kv">
                          <span class="ap-kv-k">Surface Role</span>
                          <span class="ap-kv-v ap-mono">{diag().surfaceRole}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Zone A</span>
                          <span class="ap-kv-v ap-mono">{zoneAStatusLabel()}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Floating Composer</span>
                          <span class="ap-kv-v ap-mono">{floatingComposerLabel()}</span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Matched Slots</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().foundSlots.length}/
                            {diag().foundSlots.length + diag().missingSlots.length}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Frames (Same / X-Origin)</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().sameOriginFrames} / {diag().crossOriginFrames}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Sub-Panel Attach</span>
                          <span class="ap-kv-v ap-mono">
                            {ctx.getCapabilities()?.subpanelAttachSupported ? 'enabled' : 'off'}
                          </span>
                        </div>
                        <div class="ap-kv">
                          <span class="ap-kv-k">Host Token Prefixes</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().detectedTokenPrefixes.slice(0, 3).join(', ') || 'none'}
                          </span>
                        </div>
                      </HairlineSection>
                    </Match>
                  </Switch>
                </div>

                <footer class="ap-statusbar ap-mono">
                  <span>GOV:{activity().toUpperCase()}</span>
                  <span>MIT · PURE LOCAL</span>
                </footer>
              </aside>
            </Show>
          </>
        );
      },
      signal,
      ctx.host.sampleHostGeometry()
    );

    syncPaletteAttr(ctx.getConfig());
    syncGeometry();
    syncEmbeddedTrigger();
    ctx.domHub.observeMutations(
      document.documentElement,
      { attributes: true, attributeFilter: ['class', 'data-theme', 'data-apogee-palette'] },
      () => syncPaletteAttr(ctx.getConfig()),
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

    this.onConfig = (nextCfg) => {
      if (signal.aborted) return;
      syncPaletteAttr(nextCfg);
      setCfg(nextCfg);
      setMediaPathDraft(extractMediaPath(nextCfg.wallpaper.source));
      syncGeometry();
      syncEmbeddedTrigger();
    };
    this.onAdaptivePalette = (palette) => {
      if (signal.aborted) return;
      latestAdaptive = palette;
      syncPaletteAttr(ctx.getConfig());
      syncGeometry();
    };

    signal.addEventListener(
      'abort',
      () => {
        this.onConfig = undefined;
        this.onAdaptivePalette = undefined;
        detachTriggerObservers();
        embeddedBtn.remove();
        triggerStyleEl.remove();
        hostEl = null;
      },
      { once: true }
    );
  },
};

export default consolePlugin;
