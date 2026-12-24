import type {
  BoxRect,
  HostSlotId,
  PluginContext,
  RegionAFrame,
  SoftGlassTargetRole,
  SubPanelIframeTarget,
  SwarmHiveCellDescriptor,
} from '@apogee/kernel';
import type { ActivityState, AdaptivePalette, ApogeeConfig } from '@apogee/protocol';
import type {
  GpuGlassClipRect,
  GpuGlassEdgeAccent,
  SmoothHeightHandle,
  SoftGlassEngine,
  SoftGlassShape,
  SurfaceHandle,
} from '@apogee/soft-glass';
import type { AttrStampManager } from './attr-registry';

export const STYLE_ID = 'apogee-theme-optics-css';
export const MOTION_STYLE_ID = 'apogee-motion-tokens-css';
export const STAGE_ID = 'apogee-bg-stage';
export const REGION_A_GLASS_ID = 'apogee-region-a-glass';

export const SURFACE_BINDINGS: readonly (readonly [HostSlotId, string])[] = [
  ['shell', 'shell'],
  ['titleBar', 'titlebar'],
  ['activityBar', 'activitybar'],
  ['sidebar', 'sidebar'],
  ['auxiliaryBar', 'auxiliarybar'],
  ['panel', 'panel'],
  ['statusBar', 'statusbar'],
  ['tabBar', 'tabbar'],
  ['conversationViewport', 'well'],
  ['composer', 'composer'],
  ['modalLayer', 'modal'],
  ['swarmRoot', 'swarm-root'],
  ['swarmBoard', 'swarm-board'],
  ['swarmSidebar', 'swarm-sidebar'],
];

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const SUBPANEL_BRIDGE_FALLBACK_TYPE = 'apogee:subpanel-pointer';
export const SUBPANEL_GLASS_READY_TYPE = 'apogee:subpanel-glass-ready';
export const SUBPANEL_GPU_MODE_TYPE = 'apogee:subpanel-gpu-glass-mode';
export const SUBPANEL_GLASS_SURFACES_TYPE = 'apogee:subpanel-glass-surfaces';
export const SUBPANEL_BRIDGE_PROXIMITY_PX = 520;
export const REGION_A_GPU_SURFACE_ID = 'primary:region-a';
export const AGY_NATIVE_CIRCULAR_SQUIRCLE = 2.0;

export type DialogMotionPhase = 'starting' | 'entering' | 'steady' | 'exiting';

export interface ManagedPlane2Surface {
  readonly hostEl: HTMLElement;
  readonly glassEl: HTMLElement;
  readonly plateEl: HTMLDivElement | null;
  readonly role: SoftGlassTargetRole;
  readonly mountMode: 'direct' | 'leaf-plate';
  readonly smoothHeightAllowed: boolean;
  readonly smoothHeightKey?: string;
  radiusPx: number;
  hiddenByOpacity: boolean;
  suspendTimerId: ReturnType<typeof setTimeout> | null;
  suspendAc: AbortController | null;
  innerClearEl: HTMLElement | null;
  modalWrapperEl: HTMLElement | null;
  dialogShellEl: HTMLElement | null;
  dialogBackdropEl: HTMLElement | null;
  dialogBackdropIsAncestor: boolean;
  scrollBodyEl: HTMLElement | null;
  overflowUnlockEl: HTMLElement | null;
  overflowUnlockMode: 'visible' | 'clip-x' | null;
  floatingShelfEl: HTMLElement | null;
  floatingPresenceEl: HTMLElement | null;
  commentEditorEl: HTMLElement | null;
  commentContainerEl: HTMLElement | null;
  settingsBodyEl: HTMLElement | null;
  settingsSidebarEl: HTMLElement | null;
  settingsSidebarStickyEl: HTMLElement | null;
  isFloatingComposer: boolean;
  mountedWithInlineRelative: boolean;
  dialogPhase: DialogMotionPhase;
  dialogEnteredOnce: boolean;
  dialogEnterRafId: number | null;
  dialogEnterTimerId: ReturnType<typeof setTimeout> | null;
  dialogEnterAc: AbortController | null;
  lastLayoutW: number;
  lastLayoutH: number;
  lastViewportInnerW: number;
  lastDocClientW: number;
  readonly handle: SurfaceHandle;
  readonly smoothHeight: SmoothHeightHandle | null;
}

export interface ManagedConvFadeViewport {
  readonly vp: HTMLElement;
  readonly groupId: string;
  targetFadePx: number;
  gpuIsolated: boolean;
  mode: '' | 'top' | 'bottom' | 'both';
  topVal: string;
  bottomVal: string;
  effTopPx: number;
  effBottomPx: number;
  scrollTop: number;
  contentEl: HTMLElement | null;
}

export interface ManagedPageScrollViewport {
  readonly scroller: HTMLElement;
  stickyHeader: HTMLElement | null;
  readonly groupId: string;
  scrollTop: number;
  contentEl: HTMLElement | null;
  stuck: boolean;
}

export interface ManagedGpuCard {
  readonly id: string;
  readonly hostEl: HTMLElement;
  readonly role: SoftGlassTargetRole;
  readonly blitCanvas: HTMLCanvasElement | null;
  readonly borderLeftPx: number;
  readonly borderTopPx: number;
  innerClearEl: HTMLElement | null;
  overflowUnlockEl: HTMLElement | null;
  overflowUnlockMode: 'visible' | 'clip-x' | null;
  readonly smoothHeightAllowed: boolean;
  readonly smoothHeightKey?: string;
  radiusPx: number;
  lastLayoutW: number;
  lastLayoutH: number;
  lastObservedW: number;
  lastObservedH: number;
  lastViewportInnerW: number;
  lastDocClientW: number;
  readonly smoothHeight: SmoothHeightHandle | null;
  readonly unobserveResize: () => void;
}

export interface SubPanelPublishedSurface {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  cornerRadius: number;
  squircleExponent: number;
  shape?: SoftGlassShape;
  clipRect?: GpuGlassClipRect | null;
  zOrder?: number;
  edgeAccent?: GpuGlassEdgeAccent | null;
}

export interface ManagedHiveCell {
  readonly cellKey: string;
  readonly hostEl: HTMLDivElement;
  readonly plateEl: HTMLDivElement;
  readonly handle: SurfaceHandle;
  geomKey: string;
  cornerRadius: number;
  width: number;
  height: number;
}

export interface ManagedHiveStage {
  readonly stageEl: HTMLElement;
  svgEl: SVGElement;
  beesEl: HTMLElement | null;
  viewEl: HTMLElement | null;
  readonly glassLayerEl: HTMLDivElement;
  readonly progOverlayEl: SVGSVGElement;
  readonly cells: Map<string, ManagedHiveCell>;
  readonly stampedClearCells: Set<SVGElement>;
  readonly stampedHiddenProgs: Set<SVGElement>;
  stampedSelRing: SVGElement | null;
  scrollAc: AbortController | null;
  overlayKey: string;
  gpuDelegated: boolean;
  lastCells: readonly SwarmHiveCellDescriptor[];
}

export type PopupFadeAppliedPhase = 'starting' | 'entering' | 'ending' | 'steady';

export interface ManagedPopupFadeHost {
  readonly element: HTMLElement;
  phase: PopupFadeAppliedPhase;
  enterRafId: number | null;
  timerId: ReturnType<typeof setTimeout> | null;
  settleAc: AbortController | null;
}

export type SwarmClipKind = 'header' | 'toolbar';

export interface ManagedSwarmClip {
  readonly el: HTMLElement;
  readonly kind: SwarmClipKind;
  track: HTMLDivElement | null;
  viewport: HTMLDivElement | null;
  animation: Animation | null;
  key: string;
}

export interface ManagedReviewStickyCanvas {
  readonly id: string;
  readonly headerEl: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  lastObservedW: number;
  lastObservedH: number;
  readonly unobserveResize: () => void;
}

export interface ActiveSplitClipAnim {
  anim: Animation | null;
  mode: 'maximizing' | 'restoring';
  axis: 'x' | 'y';
  fillEdge: 'right' | 'left' | 'top' | 'bottom';
  fullSizePx: number;
  frozenChildren: HTMLElement[];
  completed: boolean;
}

/**
 * Shared mutable state and cross-controller hooks for a single `theme-optics` plugin mount.
 * Keeps every extracted controller modular without changing runtime behavior.
 */
export interface ThemeOpticsRuntime {
  readonly ctx: PluginContext;
  readonly signal: AbortSignal;
  readonly doc: Document;
  readonly html: HTMLElement;
  readonly stamps: AttrStampManager;
  readonly sidebarModifierAttr: string;

  // Managed collections shared across controllers
  readonly managedPlane2: Map<HTMLElement, ManagedPlane2Surface>;
  readonly managedGpuCards: Map<HTMLElement, ManagedGpuCard>;
  readonly managedHiveStages: Map<HTMLElement, ManagedHiveStage>;
  readonly managedPopupFadeHosts: Map<HTMLElement, ManagedPopupFadeHost>;
  readonly managedConvViewports: Map<HTMLElement, ManagedConvFadeViewport>;
  readonly managedPageViewports: Map<HTMLElement, ManagedPageScrollViewport>;
  readonly managedReviewStickyCanvases: Map<HTMLElement, ManagedReviewStickyCanvas>;
  readonly managedSwarmClips: Map<HTMLElement, ManagedSwarmClip>;
  readonly activeSplitClipAnims: Map<HTMLElement, ActiveSplitClipAnim>;
  readonly mirroredDocs: Set<Document>;
  readonly cachedSubPanelPayloads: WeakMap<
    HTMLIFrameElement,
    { clipTopPx: number; surfaces: SubPanelPublishedSurface[] }
  >;

  // Live reactive runtime state
  latestCfg: ApogeeConfig;
  latestActivity: ActivityState;
  latestAdaptive: AdaptivePalette | null;
  lastObservedHostScheme: 'dark' | 'light';

  softGlassEngine: SoftGlassEngine | null;
  ownsEngineRef: boolean;
  lastPointLightPatchKey: string | null;

  cachedSubPanelIframes: SubPanelIframeTarget[];
  subPanelGpuDelegated: boolean;
  lastPublishedSubPanelSig: string;
  swarmLastHeaderEl: HTMLElement | null;
  swarmHeaderGapPx: number;

  browserHoleActive: boolean;

  gpuCardResizeDirty: boolean;
  reviewStickyResizeDirty: boolean;

  // Shared helpers & cross-controller dispatchers (wired during mount)
  stageEnabled(cfg?: ApogeeConfig): boolean;
  ensureSoftGlassEngine(): SoftGlassEngine | null;
  schedulePrimarySync(): void;
  scheduleSubPanelSync(): void;
  notifyAuxSplitTransitionSettled(): void;
  syncSidePanelDividersImmediate(): void;
  refreshSubPanelIframes(): void;
  syncPrimaryGpuCardGeometry(immediate?: boolean): void;
  syncPrimaryReviewStickyCanvases(immediate?: boolean): void;
  ensureGpuResizeBatchHook(): void;
  releaseGpuResizeBatchHook(): void;
  applyBrowserHoleCutout(
    hasHole: boolean,
    holeEls: readonly HTMLElement[],
    holeRects: readonly BoxRect[]
  ): void;
  scheduleBrowserHoleCutoutSync(): void;
  scheduleSubPanelGlassPublish(): void;
  publishSubPanelGlassSurfaces(force?: boolean): void;
  ensureConvFadeViewportMeta(vp: HTMLElement): ManagedConvFadeViewport;
  syncConversationTopFades(
    viewports?: readonly HTMLElement[],
    refreshGlassCache?: boolean
  ): void;
  getObservedTopFadeViewports(): readonly HTMLElement[];
  getObservedPageViewports(): readonly ManagedPageScrollViewport[];
  cancelSubPanelPublishRaf(): void;
  clearFloatingButtonSuspendTimer(entry: ManagedPlane2Surface): void;
  syncFloatingButtonHiddenAttr(entry: ManagedPlane2Surface, hidden: boolean): void;
  detachFloatingButtonObservers(): void;
  bindFloatingButtonObservers(): void;
  bindOverflowUnlockObservers(): void;
  bindPortalObservers(): void;
  reconcilePlane2SoftGlass(
    targets: readonly import('@apogee/kernel').SoftGlassTargetDescriptor[],
    options?: { deferUnchangedGpuGeom?: boolean }
  ): boolean;
  clearDialogExitGhosts(): void;
  syncPopupFadeHosts(descriptors: readonly import('@apogee/kernel').PopupFadeHostDescriptor[]): void;
  syncPopupsNow(): void;
  schedulePortalSync(): void;
  applyImmediateFastTargets(records: readonly MutationRecord[]): boolean;
  syncBrowserHoleActiveAttrImmediate(): void;
  scheduleTerminalFontSync(forceRemeasure?: boolean): void;
  hasPendingTerminalRefit(): boolean;
  syncRegionAGlass(frame: RegionAFrame | null): void;
  ensureRegionAElement(): HTMLDivElement | null;
  scheduleRegionAGeometrySync(): void;
  reconcileSegmentedControls(): void;
}
