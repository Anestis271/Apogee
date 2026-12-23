import type {
  ApogeeConfig,
  AuroraRippleConfig,
  RememberedStageSources,
  WallpaperSource,
} from '@apogee/protocol';
import type { getConsoleMessages } from '../i18n';

export type ConsoleMessages = ReturnType<typeof getConsoleMessages>;

export type TabId = 'appearance' | 'background' | 'workbench' | 'system';

export type SelectableStageKind =
  | 'none'
  | 'aurora-ripple'
  | 'static-image'
  | 'video-loop'
  | 'wallpaper-engine';

export type WallpaperEngineCaptureMode = 'wallpaper-engine-baked' | 'wallpaper-engine-live';

export interface SoftGlassDiagnosticView {
  readonly surfaces: number;
  readonly uniqueFilters: number;
  readonly pointLight: string;
}

export const MONO_PRESETS: readonly { value: string; label: string }[] = [
  { value: 'Maple Mono', label: 'Maple Mono' },
  { value: 'JetBrains Mono', label: 'JetBrains' },
  { value: 'Cascadia Code', label: 'Cascadia' },
];

export const DEFAULT_AURORA_RIPPLE: AuroraRippleConfig = {
  frameRate: 'native',
  auroraIntensity: 0.3,
  dotWaveIntensity: 0.35,
  matrixOpacity: 0.4,
  motionSpeed: 1.0,
  edgeAurora: false,
  clickRipple: true,
  interactiveHover: true,
};

export function readAuroraRippleConfig(cfg: ApogeeConfig): AuroraRippleConfig {
  const ar = cfg.wallpaper.auroraRipple;
  return ar ? { ...DEFAULT_AURORA_RIPPLE, ...ar } : DEFAULT_AURORA_RIPPLE;
}

export const DEFAULT_REMEMBERED_SOURCES: RememberedStageSources = {
  staticImagePath: '',
  videoLoopPath: '',
  weWorkshopId: '',
  weBakedVideoPath: '',
  weSceneTitle: '',
};

export function readRememberedSources(cfg: ApogeeConfig): RememberedStageSources {
  const rem = cfg.wallpaper.rememberedSources;
  return rem ? { ...DEFAULT_REMEMBERED_SOURCES, ...rem } : { ...DEFAULT_REMEMBERED_SOURCES };
}

export function snapshotSourceIntoRemembered(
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

export function isWallpaperEngineSource(source: WallpaperSource): boolean {
  return source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live';
}

export function toSelectableStageKind(source: WallpaperSource): SelectableStageKind {
  if (source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live') {
    return 'wallpaper-engine';
  }
  return source.kind;
}

export function extractWorkshopId(source: WallpaperSource): string {
  return source.kind === 'wallpaper-engine-baked' || source.kind === 'wallpaper-engine-live'
    ? source.workshop_id
    : '';
}

export function buildSourceForKind(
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
      if (isWallpaperEngineSource(current)) {
        return current;
      }
      if (preferredWeMode === 'wallpaper-engine-live') {
        return {
          kind: 'wallpaper-engine-live',
          workshop_id: remembered.weWorkshopId,
          scene_title: remembered.weSceneTitle,
        };
      }
      return {
        kind: 'wallpaper-engine-baked',
        workshop_id: remembered.weWorkshopId,
        baked_video_path: remembered.weBakedVideoPath,
      };
  }
}
