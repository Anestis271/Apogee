import type { PluginContext } from '@apogee/kernel';
import type { ApogeeConfig } from '@apogee/protocol';
import { HairlineSection, ToggleRow } from '@apogee/ui-kit';
import type { Accessor } from 'solid-js';
import type { ConsoleMessages } from './types';

export interface WorkbenchTabProps {
  readonly ctx: PluginContext;
  readonly cfg: Accessor<ApogeeConfig>;
  readonly msg: Accessor<ConsoleMessages>;
}

export function WorkbenchTab(props: WorkbenchTabProps) {
  return (
    <>
      <HairlineSection title={props.msg().sections.telemetry}>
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
