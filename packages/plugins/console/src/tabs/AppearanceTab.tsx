import type { PluginContext } from '@apogee/kernel';
import type {
  ApogeeConfig,
  ColorThemePreset,
  FontSyncPhase,
  FontSyncState,
  MotionTier,
  RecommendedFontStatus,
} from '@apogee/protocol';
import type { ResolvedColorTheme } from '@apogee/soft-glass';
import { HairlineSection, RangeRow, Segmented, ToggleRow } from '@apogee/ui-kit';
import { For, Show, onCleanup, type Accessor } from 'solid-js';
import { MONO_PRESETS, type ConsoleMessages } from './types';

export interface AppearanceTabProps {
  readonly ctx: PluginContext;
  readonly cfg: Accessor<ApogeeConfig>;
  readonly msg: Accessor<ConsoleMessages>;
  readonly motionTier: Accessor<MotionTier>;
  readonly colorPresetOptions: Accessor<
    readonly { id: ColorThemePreset; label: string; accent: string; gradient: string }[]
  >;
  readonly activeColorSelection: Accessor<string>;
  readonly followHostPreview: Accessor<{ accent: string; gradient: string }>;
  readonly followBgPreview: Accessor<{ accent: string; gradient: string }>;
  readonly canFollowBg: Accessor<boolean>;
  readonly followBgTooltipOpen: Accessor<boolean>;
  readonly followBgGuideOpen: Accessor<boolean>;
  readonly resolvedTheme: Accessor<ResolvedColorTheme>;
  readonly monoFamilyDraft: Accessor<string>;
  readonly showFontSyncCard: Accessor<boolean>;
  readonly fontSyncPhase: Accessor<FontSyncPhase>;
  readonly isFontSyncActive: Accessor<boolean>;
  readonly missingFonts: Accessor<readonly RecommendedFontStatus[]>;
  readonly fontSyncStatusLabel: Accessor<string>;
  readonly fontSyncBytesLabel: Accessor<string>;
  readonly fontSyncProgressPct: Accessor<number>;
  readonly fontSyncState: Accessor<FontSyncState | null>;
  readonly motionTierOptions: Accessor<readonly { value: MotionTier; label: string }[]>;
  readonly onSelectPreset: (id: ColorThemePreset) => void;
  readonly onSelectFollowHost: () => void;
  readonly onFollowBgMouseEnter: () => void;
  readonly onFollowBgMouseLeave: () => void;
  readonly onFollowBgFocus: () => void;
  readonly onFollowBgBlur: () => void;
  readonly onFollowBgClick: () => void;
  readonly onFollowBgGuideAction: () => void;
  readonly onSelectMonoPreset: (monoFamily: string) => void;
  readonly onMonoInputRef: (el: HTMLInputElement) => () => void;
  readonly onMonoFocusChange: (focused: boolean) => void;
  readonly onMonoDraftChange: (value: string) => void;
  readonly onApplyMonoFamily: (rawOverride?: string) => void;
  readonly onStopInputEvent: (e: Event) => void;
}

export function AppearanceTab(props: AppearanceTabProps) {
  return (
    <>
      <HairlineSection title={props.msg().sections.colorScheme}>
        <div class="ap-card-pad">
          <div
            class="ap-color-grid"
            role="group"
            aria-label={props.msg().colorThemes.schemeAria}
          >
          <For each={props.colorPresetOptions()}>
            {(opt) => (
              <button
                type="button"
                class="ap-color-chip"
                data-apogee-color-option={opt.id}
                aria-pressed={props.activeColorSelection() === opt.id ? 'true' : 'false'}
                onClick={() => props.onSelectPreset(opt.id)}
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
            aria-pressed={props.activeColorSelection() === 'follow-host' ? 'true' : 'false'}
            onClick={() => props.onSelectFollowHost()}
          >
            <span class="ap-color-chip-head">
              <span
                class="ap-color-dot"
                style={{ background: props.followHostPreview().accent }}
                aria-hidden="true"
              />
              <span class="ap-color-label">{props.msg().colorThemes.followHost}</span>
            </span>
            <span
              class="ap-color-bar"
              style={{ background: props.followHostPreview().gradient }}
              aria-hidden="true"
            />
          </button>

          <div class="ap-tooltip-wrap">
            <Show when={!props.canFollowBg() && props.followBgTooltipOpen()}>
              <div id="ap-follow-bg-tooltip" class="ap-tooltip" role="tooltip">
                {props.msg().colorThemes.followBgDisabledTooltip}
              </div>
            </Show>
            <button
              type="button"
              class="ap-color-chip"
              data-apogee-color-option="follow-background"
              aria-pressed={
                props.activeColorSelection() === 'follow-background' ? 'true' : 'false'
              }
              aria-disabled={props.canFollowBg() ? undefined : 'true'}
              aria-describedby={
                !props.canFollowBg() && props.followBgTooltipOpen()
                  ? 'ap-follow-bg-tooltip'
                  : undefined
              }
              onMouseEnter={() => props.onFollowBgMouseEnter()}
              onMouseLeave={() => props.onFollowBgMouseLeave()}
              onFocus={() => props.onFollowBgFocus()}
              onBlur={() => props.onFollowBgBlur()}
              onClick={() => props.onFollowBgClick()}
            >
              <span class="ap-color-chip-head">
                <span
                  class="ap-color-dot"
                  style={{ background: props.followBgPreview().accent }}
                  aria-hidden="true"
                />
                <span class="ap-color-label">{props.msg().colorThemes.followBackground}</span>
                <Show when={!props.canFollowBg()}>
                  <span class="ap-color-lock" aria-hidden="true">
                    ⊘
                  </span>
                </Show>
              </span>
              <span
                class="ap-color-bar"
                style={{ background: props.followBgPreview().gradient }}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <Show when={!props.canFollowBg() && props.followBgGuideOpen()}>
          <div class="ap-inline-guide" role="status">
            <span>{props.msg().colorThemes.followBgGuideDesc}</span>
            <button
              type="button"
              class="ap-inline-guide-btn"
              onClick={() => props.onFollowBgGuideAction()}
            >
              {props.msg().colorThemes.followBgGuideAction}
            </button>
          </div>
        </Show>

        <Show when={props.resolvedTheme().source === 'follow-host'}>
          <div class="ap-hint-note" role="status">
            {props.msg().colorThemes.followHostHint}
          </div>
        </Show>

        <Show when={props.resolvedTheme().awaitingAdaptive}>
          <div class="ap-hint-note" role="status">
            {props.msg().colorThemes.followBgAwaitingHint.replace(
              '{preset}',
              props.msg().colorThemes[props.resolvedTheme().preset]
            )}
          </div>
        </Show>

        <Show
          when={
            props.resolvedTheme().source === 'follow-background' &&
            props.resolvedTheme().isMonochromeAdaptive
          }
        >
          <div class="ap-hint-note" role="status">
            {props.msg().colorThemes.followBgMonoHint}
          </div>
        </Show>
        </div>
      </HairlineSection>

      <HairlineSection title={props.msg().sections.softGlass}>
        <RangeRow
          title={props.msg().optics.masterIntensity}
          valueLabel={props.cfg().softGlass.masterIntensity.toFixed(2)}
          min={0}
          max={3}
          step={0.05}
          value={props.cfg().softGlass.masterIntensity}
          onChange={(masterIntensity) =>
            props.ctx.patchConfig({
              softGlass: { ...props.cfg().softGlass, masterIntensity },
            })
          }
        />
        <ToggleRow
          title={props.msg().optics.pureWhiteLight}
          description={props.msg().optics.pureWhiteLightDesc}
          checked={props.cfg().softGlass.pureWhiteLight}
          onChange={(pureWhiteLight) =>
            props.ctx.patchConfig({
              softGlass: { ...props.cfg().softGlass, pureWhiteLight },
            })
          }
        />
      </HairlineSection>

      <HairlineSection title={props.msg().sections.typography}>
        <div class="ap-field-row">
          <span class="ap-row-title">{props.msg().optics.monospaceFamily}</span>
          <div class="ap-seg-wrap">
            <Segmented
              options={MONO_PRESETS}
              value={props.cfg().typography.monoFamily}
              motionTier={props.motionTier()}
              onChange={(monoFamily) => props.onSelectMonoPreset(monoFamily)}
            />
          </div>
          <input
            ref={(el) => {
              const release = props.onMonoInputRef(el);
              onCleanup(() => {
                props.onMonoFocusChange(false);
                release();
              });
            }}
            type="text"
            class="ap-input"
            aria-label={props.msg().optics.customMonoAria}
            placeholder="Maple Mono"
            value={props.monoFamilyDraft()}
            on:focus={() => {
              props.onMonoFocusChange(true);
            }}
            on:blur={() => {
              props.onMonoFocusChange(false);
            }}
            on:input={(e) => {
              props.onMonoDraftChange(e.currentTarget.value);
            }}
            on:change={(e) => {
              const raw = e.currentTarget.value;
              props.onMonoDraftChange(raw);
              const next = raw.trim();
              if (next && next !== props.cfg().typography.monoFamily) {
                props.onApplyMonoFamily(next);
              }
            }}
            on:keydown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                props.onApplyMonoFamily(e.currentTarget.value);
              }
            }}
            on:keyup={props.onStopInputEvent}
            on:keypress={props.onStopInputEvent}
            on:paste={props.onStopInputEvent}
            on:copy={props.onStopInputEvent}
            on:cut={props.onStopInputEvent}
          />
        </div>
        <ToggleRow
          title={props.msg().optics.preferVfCjk}
          description={props.msg().optics.preferVfCjkDesc}
          checked={props.cfg().typography.preferVfCjk}
          onChange={(preferVfCjk) =>
            props.ctx.patchConfig({
              typography: { ...props.cfg().typography, preferVfCjk },
            })
          }
        />
        <ToggleRow
          title={props.msg().optics.localFonts}
          description={props.msg().optics.localFontsDesc}
          checked={props.cfg().typography.useLocalFonts}
          onChange={(useLocalFonts) =>
            props.ctx.patchConfig({
              typography: { ...props.cfg().typography, useLocalFonts },
            })
          }
        />
        <Show when={props.showFontSyncCard()}>
          <div class="ap-card-pad">
          <div
            class="ap-font-sync-card"
            data-apogee-font-sync-card="1"
            data-apogee-font-sync-phase={props.fontSyncPhase()}
            role="region"
            aria-label={props.msg().fontSync.title}
          >
            <div class="ap-font-sync-head">
              <span class="ap-font-sync-title">
                {props.fontSyncPhase() === 'failed'
                  ? props.msg().fontSync.failedTitle
                  : props.isFontSyncActive()
                    ? props.msg().fontSync.syncingTitle
                    : props.msg().fontSync.title}
              </span>
            </div>

            <Show when={props.missingFonts().length > 0}>
              <ul class="ap-font-sync-list">
                <For each={props.missingFonts()}>
                  {(font) => (
                    <li class="ap-font-sync-pill" data-apogee-missing-font={font.id}>
                      <span>{font.family}</span>
                      <span class="ap-font-sync-size">(~{font.downloadMb} MB)</span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>

            <Show when={!props.isFontSyncActive() && props.fontSyncPhase() !== 'failed'}>
              <span>{props.msg().fontSync.desc}</span>
            </Show>

            <Show when={props.isFontSyncActive()}>
              <div class="ap-font-sync-status" role="status">
                <span>{props.fontSyncStatusLabel()}</span>
                <span>{props.fontSyncBytesLabel()}</span>
              </div>
              <div
                class="ap-font-sync-track"
                data-apogee-font-sync-progress="1"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={props.fontSyncProgressPct()}
              >
                <div
                  class="ap-font-sync-fill"
                  style={{ width: `${props.fontSyncProgressPct()}%` }}
                />
              </div>
            </Show>

            <Show when={props.fontSyncPhase() === 'failed'}>
              <span class="ap-field-error" role="alert">
                {props.fontSyncState()?.error?.trim() || props.msg().fontSync.unknownError}
              </span>
              <span class="ap-font-sync-mirror">{props.msg().fontSync.mirrorHint}</span>
            </Show>

            <div class="ap-font-sync-actions">
              <button
                type="button"
                class="ap-font-sync-btn"
                data-apogee-font-sync-action="1"
                disabled={props.isFontSyncActive()}
                onClick={() => props.ctx.syncFonts?.()}
              >
                {props.isFontSyncActive()
                  ? props.msg().fontSync.downloadingAction
                  : props.fontSyncPhase() === 'failed'
                    ? props.msg().fontSync.retryAction
                    : props.msg().fontSync.downloadAction}
              </button>
            </div>
          </div>
          </div>
        </Show>
      </HairlineSection>

      <HairlineSection title={props.msg().sections.opticalPipeline}>
        <div class="ap-field-row">
          <span class="ap-row-title">{props.msg().optics.motion}</span>
          <div class="ap-seg-wrap">
            <Segmented
              options={props.motionTierOptions()}
              value={props.cfg().theme.motion}
              motionTier={props.motionTier()}
              onChange={(motion) =>
                props.ctx.patchConfig({ theme: { ...props.cfg().theme, motion } })
              }
            />
          </div>
        </div>
        <ToggleRow
          title={props.msg().optics.smoothCaret}
          description={props.msg().optics.smoothCaretDesc}
          checked={props.cfg().theme.smoothCaret}
          onChange={(smoothCaret) =>
            props.ctx.patchConfig({ theme: { ...props.cfg().theme, smoothCaret } })
          }
        />
        <ToggleRow
          title={props.msg().optics.streamingInkFade}
          description={props.msg().optics.streamingInkFadeDesc}
          checked={props.cfg().theme.streamingInkFade}
          onChange={(streamingInkFade) =>
            props.ctx.patchConfig({ theme: { ...props.cfg().theme, streamingInkFade } })
          }
        />
      </HairlineSection>
    </>
  );
}
