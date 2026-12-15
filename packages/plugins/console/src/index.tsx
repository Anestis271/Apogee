import type { ApogeePlugin, PluginContext } from '@apogee/kernel';
import type { ApogeeConfig, GlassStrategy, PaletteId } from '@apogee/protocol';
import { HairlineSection, RangeRow, Segmented, ToggleRow, mountShadowSolid } from '@apogee/ui-kit';
import { Show, Switch, Match, createSignal } from 'solid-js';
import consoleCss from './console.css?inline';

type TabId = 'appearance' | 'background' | 'workbench' | 'system';

const PALETTES: readonly { value: PaletteId; label: string }[] = [
  { value: 'zenith-dark', label: 'Zenith' },
  { value: 'graphite-warm', label: 'Graphite' },
  { value: 'alabaster-light', label: 'Alabaster' },
  { value: 'porcelain-cool', label: 'Porcelain' },
];

const GLASS_STRATEGIES: readonly { value: GlassStrategy; label: string }[] = [
  { value: 'prebaked', label: 'Prebaked' },
  { value: 'native-backdrop', label: 'Backdrop' },
  { value: 'flat', label: 'Flat' },
];

/**
 * Apogee Console (远地点控制中心) — Flush architectural right-hand inspector rail
 * rendered inside Shadow DOM. Zero nested rounded-card clutter.
 */
const consolePlugin: ApogeePlugin = {
  id: 'console',
  tier: 'workbench',

  mount(ctx: PluginContext, signal: AbortSignal): void {
    const [open, setOpen] = createSignal(false);
    const [tab, setTab] = createSignal<TabId>('appearance');
    const [cfg, setCfg] = createSignal<ApogeeConfig>(ctx.getConfig());
    const [activity, setActivity] = createSignal(ctx.perf.state);
    const [wpStatus, setWpStatus] = createSignal(ctx.getWallpaperStatus());
    const [telemetry, setTelemetry] = createSignal(ctx.getTelemetry());
    const [diag, setDiag] = createSignal(ctx.getDiagnostics());

    const syncAll = () => {
      setCfg(ctx.getConfig());
      setActivity(ctx.perf.state);
      setWpStatus(ctx.getWallpaperStatus());
      setTelemetry(ctx.getTelemetry());
      setDiag(ctx.getDiagnostics());
    };

    ctx.onStateChange(syncAll, signal);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open()) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, { signal });

    const hostEl = mountShadowSolid(
      'apogee-console-host',
      consoleCss,
      () => {
        const c = cfg;
        return (
          <>
            <Show when={!open()}>
              <button type="button" class="ap-trigger" onClick={() => setOpen(true)} title="Alt+Shift+A">
                <span>APOGEE</span>
              </button>
            </Show>

            <Show when={open()}>
              <aside class="ap-rail" role="dialog" aria-label="Apogee Console">
                <header class="ap-header">
                  <div class="ap-brand">
                    <span class="ap-brand-title">Apogee</span>
                    <span class="ap-brand-cn">远地点</span>
                  </div>
                  <button type="button" class="ap-close" onClick={() => setOpen(false)}>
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
                      onClick={() => setTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </nav>

                <div class="ap-body">
                  <Switch>
                    <Match when={tab() === 'appearance'}>
                      <HairlineSection title="Palette">
                        <Segmented
                          options={PALETTES}
                          value={c().theme.palette}
                          onChange={(palette) =>
                            ctx.patchConfig({ theme: { ...c().theme, palette } })
                          }
                        />
                      </HairlineSection>
                      <HairlineSection title="Optical Pipeline">
                        <ToggleRow
                          title="Horizon Aura"
                          description="Low-frequency bottom ambient glow (0 FPS on blur)"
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
                        <RangeRow
                          title="Canvas Scrim"
                          valueLabel={`${Math.round(c().theme.canvasScrimOpacity * 100)}%`}
                          min={0.3}
                          max={1}
                          step={0.02}
                          value={c().theme.canvasScrimOpacity}
                          onChange={(canvasScrimOpacity) =>
                            ctx.patchConfig({ theme: { ...c().theme, canvasScrimOpacity } })
                          }
                        />
                      </HairlineSection>
                    </Match>

                    <Match when={tab() === 'background'}>
                      <HairlineSection title="Full-Bleed Stage (Isolated Worker)">
                        <ToggleRow
                          title="Dynamic Background"
                          description="Spawns apogee-wallpaper worker; 0 B RAM when off"
                          checked={c().wallpaper.enabled}
                          onChange={(enabled) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, enabled } })
                          }
                        />
                        <ToggleRow
                          title="Auto-Pause on Stream & Scroll"
                          description="Hard-pauses capture/video to 0 FPS during activity"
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
                      <HairlineSection title="Sidebar Frosted Glass">
                        <Segmented
                          options={GLASS_STRATEGIES}
                          value={c().wallpaper.sidebarGlass}
                          onChange={(sidebarGlass) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, sidebarGlass } })
                          }
                        />
                        <RangeRow
                          title="Sidebar Blur Radius"
                          valueLabel={`${c().wallpaper.blurPx}px`}
                          min={4}
                          max={36}
                          step={2}
                          value={c().wallpaper.blurPx}
                          onChange={(blurPx) =>
                            ctx.patchConfig({ wallpaper: { ...c().wallpaper, blurPx } })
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
                          <span class="ap-kv-k">Matched Slots</span>
                          <span class="ap-kv-v ap-mono">
                            {diag().foundSlots.length}/{diag().foundSlots.length + diag().missingSlots.length}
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
      signal
    );

    const resolveEffectivePalette = (nextCfg: ApogeeConfig): PaletteId => {
      const chosen = nextCfg.theme.palette;
      if (!nextCfg.theme.followHostScheme) return chosen;
      const scheme = ctx.host.detectHostColorScheme();
      const isLight = chosen === 'alabaster-light' || chosen === 'porcelain-cool';
      if (scheme === 'light' && !isLight) {
        return chosen === 'graphite-warm' ? 'alabaster-light' : 'porcelain-cool';
      }
      if (scheme === 'dark' && isLight) {
        return chosen === 'alabaster-light' ? 'graphite-warm' : 'zenith-dark';
      }
      return chosen;
    };

    const syncPaletteAttr = (nextCfg: ApogeeConfig) => {
      hostEl.setAttribute('data-palette', resolveEffectivePalette(nextCfg));
    };
    syncPaletteAttr(ctx.getConfig());
    ctx.domHub.observeMutations(
      document.documentElement,
      { attributes: true },
      () => syncPaletteAttr(ctx.getConfig()),
      signal
    );
    this.onConfig = (nextCfg) => {
      syncPaletteAttr(nextCfg);
      setCfg(nextCfg);
    };
  },
};

export default consolePlugin;
