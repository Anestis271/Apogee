import type { HostDiagnostics, HostLocaleState, PluginContext } from '@apogee/kernel';
import type { ActivityState, TelemetrySnapshot, WallpaperStatus } from '@apogee/protocol';
import { HairlineSection } from '@apogee/ui-kit';
import type { Accessor } from 'solid-js';
import { formatHostI18nDiagnostic } from '../i18n';
import type { ConsoleMessages, SoftGlassDiagnosticView } from './types';

export interface SystemTabProps {
  readonly ctx: PluginContext;
  readonly msg: Accessor<ConsoleMessages>;
  readonly activity: Accessor<ActivityState>;
  readonly softGlassDiag: Accessor<SoftGlassDiagnosticView>;
  readonly telemetry: Accessor<TelemetrySnapshot | null>;
  readonly wpStatus: Accessor<WallpaperStatus>;
  readonly diag: Accessor<HostDiagnostics>;
  readonly hostLocale: Accessor<HostLocaleState>;
  readonly regionALabel: () => string;
}

export function SystemTab(props: SystemTabProps) {
  return (
    <>
      <HairlineSection title={props.msg().sections.runtimeTelemetry}>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.perfGovernor}</span>
          <span class="ap-kv-v ap-tabular-num">{props.activity()}</span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.softGlassSurfaces}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.softGlassDiag().surfaces} ({props.softGlassDiag().uniqueFilters}{' '}
            {props.msg().system.pooledSuffix})
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.pointLight}</span>
          <span class="ap-kv-v ap-tabular-num">{props.softGlassDiag().pointLight}</span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.daemonRss}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.telemetry() ? `${(props.telemetry()!.daemonRssKb / 1024).toFixed(1)} MiB` : '—'}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.wallpaperWorker}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.wpStatus().workerRunning
              ? `${props.wpStatus().backend} (${props.wpStatus().activeFps} fps)`
              : props.msg().system.workerStopped}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.mountedPlugins}</span>
          <span class="ap-kv-v ap-tabular-num">{props.ctx.getActivePlugins().length}</span>
        </div>
      </HairlineSection>

      <HairlineSection title={props.msg().sections.hostDiagnostics}>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.surfaceRole}</span>
          <span class="ap-kv-v ap-tabular-num">{props.diag().surfaceRole}</span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.regionAFrame}</span>
          <span class="ap-kv-v ap-tabular-num">{props.regionALabel()}</span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.matchedSlots}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.diag().foundSlots.length}/
            {props.diag().foundSlots.length + props.diag().missingSlots.length}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.frames}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.diag().sameOriginFrames} / {props.diag().crossOriginFrames}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.subPanelAttach}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.ctx.getCapabilities()?.subpanelAttachSupported
              ? props.msg().system.enabled
              : props.msg().system.off}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.hostI18n}</span>
          <span class="ap-kv-v ap-tabular-num">
            {formatHostI18nDiagnostic(
              props.hostLocale().mode,
              props.hostLocale().effectiveLocale,
              props.hostLocale().uiLocale
            )}
          </span>
        </div>
        <div class="ap-kv">
          <span class="ap-kv-k">{props.msg().system.hostTokenPrefixes}</span>
          <span class="ap-kv-v ap-tabular-num">
            {props.diag().detectedTokenPrefixes.slice(0, 3).join(', ') || props.msg().system.none}
          </span>
        </div>
      </HairlineSection>
    </>
  );
}
