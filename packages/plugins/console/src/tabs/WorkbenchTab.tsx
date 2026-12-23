import type { HostLocaleState, PluginContext } from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import { HairlineSection, ToggleRow } from '@apogee/ui-kit';
import { For, Show, onCleanup, type Accessor } from 'solid-js';
import { formatLocaleNativeName } from '../i18n';
import type { ConsoleMessages } from './types';

export interface WorkbenchTabProps {
  readonly ctx: PluginContext;
  readonly cfg: Accessor<ApogeeConfig>;
  readonly msg: Accessor<ConsoleMessages>;
  readonly hostLocale: Accessor<HostLocaleState>;
  readonly quickLocaleCodes: Accessor<readonly string[]>;
  readonly allLocaleCodes: Accessor<readonly string[]>;
  readonly selectedLocaleValue: Accessor<string>;
  readonly onApplyLocaleSelection: (nextLocale: string) => void;
  readonly onLocaleSelectRef: (el: HTMLSelectElement) => () => void;
  readonly onStopInputEvent: (e: Event) => void;
}

export function WorkbenchTab(props: WorkbenchTabProps) {
  return (
    <>
      <HairlineSection title={props.msg().sections.localizationTelemetry}>
        <Show when={!props.hostLocale().officialEnabled}>
          <ToggleRow
            title={props.msg().tools.hostLocalization}
            description={props.msg().tools.hostLocalizationDesc}
            checked={props.cfg().i18n.enabled}
            onChange={(enabled) =>
              props.ctx.patchConfig({ i18n: { ...props.cfg().i18n, enabled } })
            }
          />
          <Show when={props.cfg().i18n.enabled}>
            <div class="ap-field-row" data-apogee-i18n-controls="1">
              <span class="ap-row-title">{props.msg().tools.interfaceLanguage}</span>
              <div
                class="ap-light-grid"
                role="group"
                aria-label={props.msg().tools.interfaceLanguageAria}
              >
                <For each={props.quickLocaleCodes()}>
                  {(code) => (
                    <button
                      type="button"
                      class="ap-light-chip"
                      aria-pressed={props.selectedLocaleValue() === code ? 'true' : 'false'}
                      onClick={() => props.onApplyLocaleSelection(code)}
                    >
                      {formatLocaleNativeName(code, props.hostLocale().uiLocale)}
                    </button>
                  )}
                </For>
              </div>
              <select
                ref={(el) => {
                  const release = props.onLocaleSelectRef(el);
                  onCleanup(release);
                }}
                class="ap-select"
                aria-label={props.msg().tools.allLanguagesAria}
                value={props.selectedLocaleValue()}
                on:change={(e) => {
                  const nextVal = e.currentTarget.value;
                  if (nextVal) props.onApplyLocaleSelection(nextVal);
                }}
                on:keydown={props.onStopInputEvent}
              >
                <For each={props.allLocaleCodes()}>
                  {(code) => (
                    <option value={code} selected={props.selectedLocaleValue() === code}>
                      {formatLocaleNativeName(code, props.hostLocale().uiLocale)}
                    </option>
                  )}
                </For>
              </select>
            </div>
            <ToggleRow
              title={props.msg().tools.localizeSwarm}
              description={props.msg().tools.localizeSwarmDesc}
              checked={props.cfg().i18n.localizeSwarm}
              onChange={(localizeSwarm) =>
                props.ctx.patchConfig({ i18n: { ...props.cfg().i18n, localizeSwarm } })
              }
            />
          </Show>
        </Show>
        <ToggleRow
          title={props.msg().tools.telemetryHud}
          description={props.msg().tools.telemetryHudDesc}
          checked={props.cfg().telemetry.enabled}
          onChange={(enabled) =>
            props.ctx.patchConfig({ telemetry: { ...props.cfg().telemetry, enabled } })
          }
        />
      </HairlineSection>
      <HairlineSection title={props.msg().sections.workbenchModules}>
        <ToggleRow
          title={props.msg().tools.effortSlider}
          checked={props.cfg().workbench.effortSlider}
          onChange={(effortSlider) =>
            props.ctx.patchConfig({ workbench: { ...props.cfg().workbench, effortSlider } })
          }
        />
        <ToggleRow
          title={props.msg().tools.inlineDiff}
          checked={props.cfg().workbench.inlineDiff}
          onChange={(inlineDiff) =>
            props.ctx.patchConfig({ workbench: { ...props.cfg().workbench, inlineDiff } })
          }
        />
        <ToggleRow
          title={props.msg().tools.omniViewer}
          checked={props.cfg().workbench.omniViewer}
          onChange={(omniViewer) =>
            props.ctx.patchConfig({ workbench: { ...props.cfg().workbench, omniViewer } })
          }
        />
        <ToggleRow
          title={props.msg().tools.chatMode}
          checked={props.cfg().workbench.chatMode}
          onChange={(chatMode) =>
            props.ctx.patchConfig({ workbench: { ...props.cfg().workbench, chatMode } })
          }
        />
      </HairlineSection>
    </>
  );
}
