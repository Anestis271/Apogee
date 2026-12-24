import type { PluginContext } from '@apogee/kernel';
import type {
  ApogeeConfig,
  AuroraFrameRate,
  MotionTier,
  WallpaperSource,
  WallpaperStatus,
} from '@apogee/protocol';
import { computeEffectiveGlassVeil, isMediaBackedStage } from '@apogee/soft-glass';
import { HairlineSection, RangeRow, Segmented, ToggleRow } from '@apogee/ui-kit';
import { For, Show, onCleanup, type Accessor } from 'solid-js';
import {
  buildSourceForKind,
  extractWorkshopId,
  isWallpaperEngineSource,
  readAuroraRippleConfig,
  readRememberedSources,
  snapshotSourceIntoRemembered,
  toSelectableStageKind,
  type ConsoleMessages,
  type SelectableStageKind,
  type WallpaperEngineCaptureMode,
} from './types';

export interface StageTabProps {
  readonly ctx: PluginContext;
  readonly cfg: Accessor<ApogeeConfig>;
  readonly msg: Accessor<ConsoleMessages>;
  readonly motionTier: Accessor<MotionTier>;
  readonly wpStatus: Accessor<WallpaperStatus>;
  readonly stageSourceHighlight: Accessor<boolean>;
  readonly stageSourceOptions: Accessor<
    readonly { value: SelectableStageKind; label: string; fullWidth?: boolean }[]
  >;
  readonly weModeOptions: Accessor<
    readonly { value: WallpaperEngineCaptureMode; label: string }[]
  >;
  readonly auroraFrameRateOptions: Accessor<
    readonly { value: AuroraFrameRate; label: string }[]
  >;
  readonly isMacHost: Accessor<boolean>;
  readonly workshopIdDraft: Accessor<string>;
  readonly mediaPathDraft: Accessor<string>;
  readonly getPreferredWeMode: () => WallpaperEngineCaptureMode;
  readonly setPreferredWeMode: (mode: WallpaperEngineCaptureMode) => void;
  readonly onWorkshopInputRef: (el: HTMLInputElement) => () => void;
  readonly onWorkshopFocusChange: (focused: boolean) => void;
  readonly onWorkshopDraftChange: (val: string) => void;
  readonly onApplyWorkshopId: (rawOverride?: string) => void;
  readonly onMediaInputRef: (el: HTMLInputElement) => () => void;
  readonly onMediaFocusChange: (focused: boolean) => void;
  readonly onMediaDraftChange: (val: string) => void;
  readonly onApplyMediaPath: (rawOverride?: string) => void;
  readonly onStopInputEvent: (e: Event) => void;
}

export function StageTab(props: StageTabProps) {
  return (
    <>
      <HairlineSection title={props.msg().sections.fullBleedStage}>
        <div class="ap-card-pad">
          <div class="ap-subhead">{props.msg().stage.stageSource}</div>
          <div
            class="ap-source-grid"
            data-apogee-highlight={props.stageSourceHighlight() ? '1' : undefined}
            role="group"
            aria-label={props.msg().stage.stageSource}
          >
          <For each={props.stageSourceOptions()}>
            {(opt) => (
              <button
                type="button"
                class={
                  opt.fullWidth ? 'ap-source-chip ap-source-chip-full' : 'ap-source-chip'
                }
                data-apogee-stage-option={opt.value}
                aria-pressed={
                  toSelectableStageKind(props.cfg().wallpaper.source) === opt.value
                    ? 'true'
                    : 'false'
                }
                onClick={() => {
                  const cur = props.cfg().wallpaper.source;
                  const nextRemembered = snapshotSourceIntoRemembered(
                    cur,
                    readRememberedSources(props.cfg())
                  );
                  const source = buildSourceForKind(
                    opt.value,
                    cur,
                    nextRemembered,
                    props.getPreferredWeMode()
                  );
                  props.ctx.patchConfig({
                    wallpaper: {
                      ...props.cfg().wallpaper,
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
        </div>

        <Show when={isWallpaperEngineSource(props.cfg().wallpaper.source)}>
          <div class="ap-we-panel">
            <div class="ap-field-row">
              <span class="ap-row-title">{props.msg().wallpaperEngine.modeLabel}</span>
              <div class="ap-seg-wrap">
                <Segmented
                  options={props.weModeOptions()}
                  value={
                    props.cfg().wallpaper.source.kind === 'wallpaper-engine-live'
                      ? 'wallpaper-engine-live'
                      : 'wallpaper-engine-baked'
                  }
                  motionTier={props.motionTier()}
                  onChange={(mode) => {
                    props.setPreferredWeMode(mode);
                    const cur = props.cfg().wallpaper.source;
                    const nextRemembered = snapshotSourceIntoRemembered(
                      cur,
                      readRememberedSources(props.cfg())
                    );
                    const workshopId = extractWorkshopId(cur) || nextRemembered.weWorkshopId;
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
                    props.ctx.patchConfig({
                      wallpaper: {
                        ...props.cfg().wallpaper,
                        source: nextSource,
                        rememberedSources: nextRemembered,
                      },
                    });
                  }}
                />
              </div>
            </div>

            <Show
              when={props.isMacHost()}
              fallback={
                <>
                  <Show when={!props.ctx.getCapabilities()?.weWorkshopSupported}>
                    <div class="ap-we-notice" role="status">
                      {props.msg().wallpaperEngine.m2Notice}
                    </div>
                  </Show>
                  <div class="ap-field-row">
                    <span class="ap-row-desc">{props.msg().wallpaperEngine.workshopIdLabel}</span>
                    <div class="ap-input-group">
                      <input
                        ref={(el) => {
                          const release = props.onWorkshopInputRef(el);
                          onCleanup(() => {
                            props.onWorkshopFocusChange(false);
                            release();
                          });
                        }}
                        type="text"
                        class="ap-input"
                        aria-label={props.msg().wallpaperEngine.workshopIdLabel}
                        placeholder={props.msg().wallpaperEngine.workshopIdPlaceholder}
                        value={props.workshopIdDraft()}
                        on:focus={() => {
                          props.onWorkshopFocusChange(true);
                        }}
                        on:blur={() => {
                          props.onWorkshopFocusChange(false);
                        }}
                        on:input={(e) => props.onWorkshopDraftChange(e.currentTarget.value)}
                        on:keydown={(e) => {
                          e.stopPropagation();
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            e.currentTarget.blur();
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            props.onApplyWorkshopId(e.currentTarget.value);
                          }
                        }}
                        on:keyup={props.onStopInputEvent}
                        on:keypress={props.onStopInputEvent}
                        on:paste={props.onStopInputEvent}
                        on:copy={props.onStopInputEvent}
                        on:cut={props.onStopInputEvent}
                      />
                      <button
                        type="button"
                        class="ap-apply-btn"
                        onClick={() => props.onApplyWorkshopId()}
                      >
                        {props.msg().stage.apply}
                      </button>
                    </div>
                  </div>
                  <Show when={props.cfg().wallpaper.source.kind === 'wallpaper-engine-baked'}>
                    <div class="ap-field-row">
                      <span class="ap-row-desc">{props.msg().wallpaperEngine.bakedPathLabel}</span>
                      <div class="ap-input-group">
                        <input
                          ref={(el) => {
                            const release = props.onMediaInputRef(el);
                            onCleanup(() => {
                              props.onMediaFocusChange(false);
                              release();
                            });
                          }}
                          type="text"
                          class="ap-input"
                          aria-label={props.msg().wallpaperEngine.bakedPathLabel}
                          placeholder={props.msg().wallpaperEngine.bakedPathPlaceholder}
                          value={props.mediaPathDraft()}
                          on:focus={() => {
                            props.onMediaFocusChange(true);
                          }}
                          on:blur={() => {
                            props.onMediaFocusChange(false);
                          }}
                          on:input={(e) => props.onMediaDraftChange(e.currentTarget.value)}
                          on:keydown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.currentTarget.blur();
                            } else if (e.key === 'Enter') {
                              e.preventDefault();
                              props.onApplyMediaPath(e.currentTarget.value);
                            }
                          }}
                          on:keyup={props.onStopInputEvent}
                          on:keypress={props.onStopInputEvent}
                          on:paste={props.onStopInputEvent}
                          on:copy={props.onStopInputEvent}
                          on:cut={props.onStopInputEvent}
                        />
                        <button
                          type="button"
                          class="ap-apply-btn"
                          onClick={() => props.onApplyMediaPath()}
                        >
                          {props.msg().stage.apply}
                        </button>
                      </div>
                    </div>
                  </Show>
                </>
              }
            >
              <div class="ap-we-notice" role="status">
                {props.msg().wallpaperEngine.macUnsupported}
              </div>
            </Show>
          </div>
        </Show>

        <Show
          when={
            props.cfg().wallpaper.source.kind === 'static-image' ||
            props.cfg().wallpaper.source.kind === 'video-loop'
          }
        >
          <div class="ap-field-row">
            <span class="ap-row-desc">{props.msg().stage.localMediaPath}</span>
            <div class="ap-input-group">
              <input
                ref={(el) => {
                  const release = props.onMediaInputRef(el);
                  onCleanup(() => {
                    props.onMediaFocusChange(false);
                    release();
                  });
                }}
                type="text"
                class="ap-input"
                aria-label={props.msg().stage.localMediaAria}
                placeholder={props.msg().stage.localMediaPlaceholder}
                value={props.mediaPathDraft()}
                on:focus={() => {
                  props.onMediaFocusChange(true);
                }}
                on:blur={() => {
                  props.onMediaFocusChange(false);
                }}
                on:input={(e) => props.onMediaDraftChange(e.currentTarget.value)}
                on:keydown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.currentTarget.blur();
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    props.onApplyMediaPath(e.currentTarget.value);
                  }
                }}
                on:keyup={props.onStopInputEvent}
                on:keypress={props.onStopInputEvent}
                on:paste={props.onStopInputEvent}
                on:copy={props.onStopInputEvent}
                on:cut={props.onStopInputEvent}
              />
              <button
                type="button"
                class="ap-apply-btn"
                onClick={() => props.onApplyMediaPath()}
              >
                {props.msg().stage.apply}
              </button>
            </div>
            <Show when={props.wpStatus().lastError?.trim()}>
              {(err) => (
                <span class="ap-field-error" role="alert">
                  {err()}
                </span>
              )}
            </Show>
          </div>
        </Show>

        <Show when={isMediaBackedStage(props.cfg().wallpaper.source)}>
          <RangeRow
            title={props.msg().stage.readabilityVeil}
            description={props.msg().stage.readabilityVeilDesc}
            valueLabel={`${Math.round(props.cfg().wallpaper.readabilityVeil * 100)}%`}
            min={0}
            max={0.85}
            step={0.05}
            value={props.cfg().wallpaper.readabilityVeil}
            onChange={(readabilityVeil) =>
              props.ctx.patchConfig({
                wallpaper: { ...props.cfg().wallpaper, readabilityVeil },
              })
            }
          />
          <RangeRow
            title={props.msg().stage.glassVeilRelief}
            description={props.msg().stage.glassVeilReliefDesc}
            valueLabel={(() => {
              const rawRelief = props.cfg().wallpaper.glassVeilRelief;
              const relief =
                typeof rawRelief === 'number' && Number.isFinite(rawRelief)
                  ? Math.max(0, Math.min(0.5, rawRelief))
                  : 0;
              const reliefPct = Math.round(relief * 100);
              if (reliefPct <= 0) return '0%';
              const glassVeilPct = Math.round(
                computeEffectiveGlassVeil(props.cfg().wallpaper) * 100
              );
              return props.msg().stage.glassVeilEffective(reliefPct, glassVeilPct);
            })()}
            min={0}
            max={0.5}
            step={0.05}
            value={(() => {
              const rawRelief = props.cfg().wallpaper.glassVeilRelief;
              return typeof rawRelief === 'number' && Number.isFinite(rawRelief)
                ? Math.max(0, Math.min(0.5, rawRelief))
                : 0;
            })()}
            onChange={(glassVeilRelief) =>
              props.ctx.patchConfig({
                wallpaper: { ...props.cfg().wallpaper, glassVeilRelief },
              })
            }
          />
          <ToggleRow
            title={props.msg().stage.pixelated}
            description={props.msg().stage.pixelatedDesc}
            checked={props.cfg().wallpaper.pixelated}
            onChange={(pixelated) =>
              props.ctx.patchConfig({ wallpaper: { ...props.cfg().wallpaper, pixelated } })
            }
          />
        </Show>

        <Show when={props.cfg().wallpaper.source.kind !== 'none'}>
          <ToggleRow
            title={props.msg().stage.pauseOnStreaming}
            description={props.msg().stage.pauseOnStreamingDesc}
            checked={props.cfg().wallpaper.pauseOnStreaming}
            onChange={(pauseOnStreaming) =>
              props.ctx.patchConfig({ wallpaper: { ...props.cfg().wallpaper, pauseOnStreaming } })
            }
          />
          <ToggleRow
            title={props.msg().stage.pauseOnBlur}
            description={props.msg().stage.pauseOnBlurDesc}
            checked={props.cfg().wallpaper.pauseOnBlur}
            onChange={(pauseOnBlur) =>
              props.ctx.patchConfig({ wallpaper: { ...props.cfg().wallpaper, pauseOnBlur } })
            }
          />
        </Show>
      </HairlineSection>

      <Show when={props.cfg().wallpaper.source.kind === 'aurora-ripple'}>
        <HairlineSection title={props.msg().sections.auroraRipple}>
          <div class="ap-field-row">
            <span class="ap-row-title">{props.msg().stage.frameRate}</span>
            <div class="ap-seg-wrap">
              <Segmented
                options={props.auroraFrameRateOptions()}
                value={readAuroraRippleConfig(props.cfg()).frameRate}
                motionTier={props.motionTier()}
                onChange={(frameRate) => {
                  const ar = readAuroraRippleConfig(props.cfg());
                  props.ctx.patchConfig({
                    wallpaper: {
                      ...props.cfg().wallpaper,
                      auroraRipple: { ...ar, frameRate },
                    },
                  });
                }}
              />
            </div>
          </div>
          <RangeRow
            title={props.msg().stage.auroraGlow}
            valueLabel={`${Math.round(readAuroraRippleConfig(props.cfg()).auroraIntensity * 100)}%`}
            min={0}
            max={1.5}
            step={0.05}
            value={readAuroraRippleConfig(props.cfg()).auroraIntensity}
            onChange={(auroraIntensity) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, auroraIntensity },
                },
              });
            }}
          />
          <RangeRow
            title={props.msg().stage.dotWave}
            valueLabel={`${Math.round(readAuroraRippleConfig(props.cfg()).dotWaveIntensity * 100)}%`}
            min={0}
            max={1.5}
            step={0.05}
            value={readAuroraRippleConfig(props.cfg()).dotWaveIntensity}
            onChange={(dotWaveIntensity) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, dotWaveIntensity },
                },
              });
            }}
          />
          <RangeRow
            title={props.msg().stage.matrixOpacity}
            valueLabel={`${Math.round(readAuroraRippleConfig(props.cfg()).matrixOpacity * 100)}%`}
            min={0}
            max={1.0}
            step={0.02}
            value={readAuroraRippleConfig(props.cfg()).matrixOpacity}
            onChange={(matrixOpacity) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, matrixOpacity },
                },
              });
            }}
          />
          <RangeRow
            title={props.msg().stage.motionSpeed}
            valueLabel={`${Math.round(readAuroraRippleConfig(props.cfg()).motionSpeed * 100)}%`}
            min={0}
            max={2.0}
            step={0.1}
            value={readAuroraRippleConfig(props.cfg()).motionSpeed}
            onChange={(motionSpeed) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, motionSpeed },
                },
              });
            }}
          />
          <ToggleRow
            title={props.msg().stage.edgeAurora}
            description={props.msg().stage.edgeAuroraDesc}
            checked={readAuroraRippleConfig(props.cfg()).edgeAurora}
            onChange={(edgeAurora) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, edgeAurora },
                },
              });
            }}
          />
          <ToggleRow
            title={props.msg().stage.clickRipples}
            description={props.msg().stage.clickRipplesDesc}
            checked={readAuroraRippleConfig(props.cfg()).clickRipple}
            onChange={(clickRipple) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, clickRipple },
                },
              });
            }}
          />
          <ToggleRow
            title={props.msg().stage.hoverParallax}
            description={props.msg().stage.hoverParallaxDesc}
            checked={readAuroraRippleConfig(props.cfg()).interactiveHover}
            onChange={(interactiveHover) => {
              const ar = readAuroraRippleConfig(props.cfg());
              props.ctx.patchConfig({
                wallpaper: {
                  ...props.cfg().wallpaper,
                  auroraRipple: { ...ar, interactiveHover },
                },
              });
            }}
          />
        </HairlineSection>
      </Show>

      <HairlineSection title={props.msg().sections.companionRig}>
        <ToggleRow
          title={props.msg().stage.pixelMascot}
          description={props.msg().stage.pixelMascotDesc}
          checked={props.cfg().mascot.enabled}
          onChange={(enabled) =>
            props.ctx.patchConfig({ mascot: { ...props.cfg().mascot, enabled } })
          }
        />
      </HairlineSection>
    </>
  );
}
