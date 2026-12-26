import type { SurfaceRole } from '@apogee/protocol';
import type { BoxRect } from '../dom-hub';

export type HostSlotId =
  | 'shell'
  | 'titleBar'
  | 'activityBar'
  | 'sidebar'
  | 'auxiliaryBar'
  | 'panel'
  | 'statusBar'
  | 'tabBar'
  | 'conversationViewport'
  | 'composer'
  | 'composerFooter'
  | 'modelMenuAnchor'
  | 'modalLayer'
  | 'swarmRoot'
  | 'swarmBoard'
  | 'swarmSidebar';

export type HostRoleQuery = 'cardSurface' | 'codeBlock' | 'messageBubble';

export interface HostGeometryTokens {
  readonly radiusPanel: string;
  readonly radiusCard: string;
  readonly radiusControl: string;
  readonly radiusComposer: string;
  readonly fontSizeBase: string;
  readonly lineHeightBase: string;
  readonly controlHeight: string;
  readonly fontSans: string;
  readonly fontMono: string;
}

/**
 * Snapshot of live Antigravity host CSS variables injected inline onto `html.style`
 * by native presets and official `/theme` plugins (never reading Apogee's own `--apogee-*` vars).
 */
export interface HostThemeTokenSnapshot {
  readonly background: string | null;
  readonly foreground: string | null;
  readonly primary: string | null;
  readonly primaryForeground: string | null;
  readonly link: string | null;
  readonly success: string | null;
  readonly warning: string | null;
  readonly error: string | null;
  readonly codeForeground: string | null;
}

/**
 * Official `/theme` wallpaper & decorative chrome nodes suppressed ONLY while Apogee's own
 * Plane-0 stage is active (restored untouched whenever Apogee stage is `none`).
 */
export interface PluginThemeWallpaperTargets {
  readonly wallpapers: HTMLElement[];
  readonly homeFrostedPills: HTMLElement[];
  readonly homeGlowSheets: HTMLElement[];
}

export interface RegionAFrame {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  /** Legacy integer sidebar arm width (`0` below 2px / when closed) kept for Console diagnostics. */
  readonly sidebarWidth: number;
  /**
   * Live native left sidebar edge (`.agy-sheet` left) in CSS px, rounded to device pixels
   * (`Math.round(raw * dpr) / dpr`), clamped to `[0, viewportWidth]`. No integer rounding and
   * no `>= 2px` cutoff, so the full native collapse/expand transition is tracked continuously.
   */
  readonly sidebarEdge: number;
  /**
   * `true` only when the sidebar is explicitly closed (`data-sidebar-closed`), the live edge has
   * reached `0`, and the animated left pane has no running animation (native slide settled).
   */
  readonly sidebarSettledClosed: boolean;
  readonly titlebarHeight: number;
  readonly innerCornerRadius: number;
}

export interface RegionBBorderTargets {
  readonly insetShells: HTMLElement[];
  readonly bodies: HTMLElement[];
  readonly sidePanelDividers: HTMLElement[];
  /**
   * Bottom terminal panels (stamped as Region B bodies) that natively draw a 4-sided
   * `0.5px` card hairline in split-panes mode; only their top divider edge is restored.
   */
  readonly terminalTopDividers?: HTMLElement[];
}

/**
 * Sidebar / History / Review file row whose text/path must fade out (alpha mask) where absolutely
 * positioned hover actions or the Ctrl/Cmd shortcut badge overlap it over transparent canvas/glass.
 */
export interface SidebarRowFadeDescriptor {
  readonly row: HTMLElement;
  readonly titleEl: HTMLElement;
  /** Px from the title wrapper's right edge where the hover fade must reach full transparency. */
  readonly hoverFadeEndPx: number;
  readonly hasShortcut: boolean;
  /** Px from the title wrapper's right edge where the modifier-held fade must reach transparency. */
  readonly shortcutFadeEndPx: number;
  /**
   * When `true`, also activate the hover fade on `:focus-within` (matching host rows whose
   * hover actions reveal via `group-focus-within/*:visible`, such as Review `changed-file-row`).
   */
  readonly fadeOnFocusWithin?: boolean;
}

/** Sidebar modifier-held (Ctrl/Cmd) scope element and its current native held state. */
export interface SidebarModifierScope {
  readonly element: HTMLElement;
  readonly held: boolean;
}

/** Zero-reflow classification of a `class`/`style` mutation target inside a sidebar sticky scope. */
export type SidebarStickyMutationKind = 'sticky' | 'candidate' | 'ignore';

/** Swarm board sticky toolbar element and its current `.stuck` scroll state (sub-panel only). */
export interface SwarmToolbarDescriptor {
  readonly element: HTMLElement;
  readonly stuck: boolean;
}

/** Swarm board sticky header / toolbar bleed-through clip targets (sub-panel only). */
export interface SwarmStickyClipTargets {
  /** Tab panes scrolling beneath the sticky board header. */
  readonly headerClipTargets: HTMLElement[];
  /** Feed list scrolling beneath the sticky Board toolbar. */
  readonly toolbarClipTargets: HTMLElement[];
  /** Gap between the sticky header bottom and the tab panes (main padding-top, default `12`). */
  readonly headerGapPx: number;
  /** Sticky `#board` top header element (`#board > header`), used for live clip-top measurement. */
  readonly headerEl?: HTMLElement | null;
  /** Bottom padding of Swarm `main` (default `32`), so sticky clip tracks reach the viewport floor. */
  readonly mainPaddingBottomPx?: number;
  /** All Swarm tab panes (`#board .tab-body`) whose CSS opacity fade-in would form a Backdrop Root. */
  readonly tabPanes?: HTMLElement[];
}

export interface ComposerParts {
  readonly outer: HTMLElement | null;
  readonly card: HTMLElement | null;
  readonly deviceProjectWrapper: HTMLElement | null;
  readonly deviceProjectBar: HTMLElement | null;
  readonly deviceProjectBarVisible: boolean;
  readonly snowOverlay: HTMLElement | null;
  readonly snowDismissButton?: HTMLElement | null;
  readonly frostOverlay: HTMLElement | null;
  readonly isFloatingPill?: boolean;
  /** True when the floating composer carries a unified shell (status shelf / expanded frame). */
  readonly floatingShell?: boolean;
  readonly floatingShelf?: HTMLElement | null;
  readonly floatingPresence?: HTMLElement | null;
}

export interface ImmediateStageFastTargets {
  readonly stageClear: HTMLElement[];
  readonly noBgTransition: HTMLElement[];
  readonly backdropUnlock: HTMLElement[];
  readonly convViewports: HTMLElement[];
  readonly regionBBodies: HTMLElement[];
  readonly composerOuters: HTMLElement[];
  readonly composerSnows?: HTMLElement[];
  readonly composerSnowDismisses?: HTMLElement[];
  readonly composerFrosts?: HTMLElement[];
  readonly floatingPresences?: HTMLElement[];
  readonly reviewStickyWraps?: HTMLElement[];
  readonly reviewStickyHeaders?: HTMLElement[];
  readonly reviewStickyInners?: HTMLElement[];
  readonly toolbarClears?: HTMLElement[];
  readonly floatingWells?: HTMLElement[];
  readonly stickyBanners?: HTMLElement[];
  readonly toggleGroups?: HTMLElement[];
  readonly pageStickyHeaders?: HTMLElement[];
  readonly sidebarStickyClears?: HTMLElement[];
  readonly spotlightStages?: HTMLElement[];
  readonly spotlightBackdrops?: HTMLElement[];
  readonly spotlightTiles?: HTMLElement[];
}

export interface PageScrollViewportDescriptor {
  readonly scroller: HTMLElement;
  readonly stickyHeader: HTMLElement | null;
}

export interface SpotlightChromeTargets {
  readonly stages: HTMLElement[];
  readonly backdrops: HTMLElement[];
  readonly tiles: HTMLElement[];
}

export interface CodeBlockChromeTargets {
  readonly headers: HTMLElement[];
  readonly nestedSurfaces: HTMLElement[];
  readonly toggleGroups: HTMLElement[];
}

export type SegmentedControlKind = 'toggle-group' | 'page-tabs' | 'semantic-pill';

export interface SegmentedControlState {
  readonly items: HTMLElement[];
  readonly activeItem: HTMLElement | null;
  readonly activeCount: number;
  readonly axis: 'horizontal' | 'vertical';
}

export interface SegmentedControlDescriptor {
  readonly container: HTMLElement;
  readonly kind: SegmentedControlKind;
  readonly state: SegmentedControlState;
}

export interface SegmentedObservationRoots {
  readonly subtreeRoots: HTMLElement[];
  readonly directChildRoots: HTMLElement[];
}

export interface ViewerChromeTargets {
  readonly toolbarClears: HTMLElement[];
  readonly floatingWells: HTMLElement[];
  readonly stickyBanners: HTMLElement[];
}

export interface SidePanelStickyHeaderTargets {
  readonly wraps: HTMLElement[];
  readonly headers: HTMLElement[];
  readonly inners: HTMLElement[];
}

export interface AuxSplitOverlayDescriptor {
  readonly splitRoot: HTMLElement;
  readonly overlaidPane: HTMLElement;
  readonly slidingPane: HTMLElement | null;
  readonly fillEdge: 'right' | 'left' | 'top' | 'bottom';
  readonly transition: 'maximizing' | 'restoring' | null;
  readonly overlaid: boolean;
}

/** Swarm Honeycomb Hive cell geometry parsed from `.hv-svg > path.hv-cell[data-c]`. */
export interface SwarmHiveCellDescriptor {
  readonly cellKey: string;
  readonly cellEl: SVGElement;
  readonly progEl: SVGElement | null;
  readonly cx: number;
  readonly cy: number;
  readonly circumradius: number;
  readonly width: number;
  readonly height: number;
  /** Completion progress in `[0, 1]` parsed from paired `.hv-prog` `stroke-dasharray`, or `0`. */
  readonly progress: number;
  readonly status: 'default' | 'full' | 'busy' | 'warn' | 'bad';
  readonly selected: boolean;
}

/** Swarm Honeycomb Hive stage descriptor (`sub-panel` only). */
export interface SwarmHiveStageDescriptor {
  readonly rootEl: HTMLElement;
  readonly viewEl: HTMLElement | null;
  readonly stageEl: HTMLElement;
  readonly svgEl: SVGElement;
  readonly beesEl: HTMLElement | null;
  readonly selRingEl: SVGElement | null;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly sizeMode: 'full' | 'mid' | 'tiny';
  /** True only when `sizeMode !== 'tiny'`, `1 <= cells.length <= 19`, and `minRadius >= 36px`. */
  readonly eligible: boolean;
  readonly cells: SwarmHiveCellDescriptor[];
}

/** Local cross-origin sub-panel `<iframe>` target for parent-to-child pointer bridging (`primary` only). */
export interface SubPanelIframeTarget {
  readonly iframe: HTMLIFrameElement;
  /** Validated `postMessage` targetOrigin (`plugin://...`, `vscode-webview://...`, or `'*'` fallback for non-HTTP local schemes). */
  readonly targetOrigin: string;
  readonly rect: BoxRect;
}

export type SoftGlassTargetRole =
  | 'composer'
  | 'composer-context-bar'
  | 'composer-tray-card'
  | 'takeover-card'
  | 'user-bubble'
  | 'changed-files-card'
  | 'artifact-card'
  | 'step-plan'
  | 'code-block'
  | 'overview'
  | 'menu'
  | 'popover'
  | 'dialog'
  | 'floating-button'
  | 'swarm-card'
  | 'page-card'
  | 'page-control';

export type SoftGlassMountMode = 'direct' | 'leaf-plate';

export interface SoftGlassTargetDescriptor {
  readonly element: HTMLElement;
  readonly role: SoftGlassTargetRole;
  readonly mountMode: SoftGlassMountMode;
  readonly radiusPx: number;
  readonly disableSmoothHeight?: boolean;
  /** Optional stable semantic key enabling SmoothHeight continuity across host subtree replacements. */
  readonly smoothHeightKey?: string;
  /** True when a persistent floating button (e.g. `.agy-scroll-bottom`) is currently hidden via `opacity-0`. */
  readonly hiddenByOpacity?: boolean;
  /**
   * True when this surface rests exclusively over Plane-0 stage (`#apogee-bg-stage`) with zero
   * live DOM content behind it (eligible for Tier-1 Unified WebGL2 GPU Glass instead of SVG
   * `backdrop-filter`: e.g. New Conversation Context Pill and Swarm Overview cards).
   */
  readonly gpuGlassEligible?: boolean;
  /**
   * Optional direct inner surface element (e.g. `.agy-takeover-card` inside `.agy-takeover-frame`)
   * whose native opaque background/border/shadow must clear while preserving inner scrolling.
   */
  readonly innerClearElement?: HTMLElement | null;
  /**
   * Optional modal centering wrapper (e.g. `.animate-modalFadeIn` parent of `.agy-dialog`)
   * whose opacity keyframe must be neutralized so no Chromium Backdrop Root blinds the dialog.
   */
  readonly modalWrapper?: HTMLElement | null;
  /**
   * Optional direct scrollable content container inside an `overflow-y-auto` floating popover /
   * hover card (e.g. `[data-testid="running-items-card"]` inside `[data-hover-card-popup]`) so
   * bounded vertical scrolling stays intact while the outer `leaf-plate` host remains
   * `overflow: visible` for unclipped 6px local point-light micro-bloom.
   */
  readonly scrollBodyElement?: HTMLElement | null;
  /**
   * Optional immediate `overflow-y-auto` collapsible/wrapper ancestor of an inline conversation
   * Soft Glass card (`step-plan`, `changed-files-card`, `artifact-card`) whose implicit
   * `overflow-x: auto` would otherwise spawn a phantom horizontal scrollbar from the card's
   * `+6px` outward local point-light bloom canvas.
   */
  readonly overflowUnlockElement?: HTMLElement | null;
  readonly overflowUnlockMode?: 'visible' | 'clip-x';
  /** True when this composer target is a unified maximized-pane floating composer shell. */
  readonly isFloatingComposer?: boolean;
  /** Optional status shelf child inside a unified floating composer shell. */
  readonly floatingShelfElement?: HTMLElement | null;
  /** Optional presence wrapper (`.agy-floating-composer-presence`) around a floating composer. */
  readonly floatingPresenceElement?: HTMLElement | null;
  /**
   * Optional opaque inner Lexical textbox (`[contenteditable="true"].bg-secondary`) inside a
   * floating `[data-testid="comment-box"]` softened to a translucent glass well while preserving
   * native focus, caret, selection, and inner scrolling.
   */
  readonly commentEditorElement?: HTMLElement | null;
  /**
   * Optional enclosing `[data-testid="commentable-content"]` container whose Tailwind
   * `isolation: isolate` would establish a Chromium Backdrop Root blinding floating inline comment
   * popovers; unlocked to `isolation: auto; z-index: 0` while preserving its stacking context.
   */
  readonly commentContainerElement?: HTMLElement | null;
  /**
   * Optional inner full-size `.bg-background` body inside a floating rounded Settings modal
   * (`.settings-modal-container`), cleared to a translucent readability veil and clipped
   * concentrically via `clip-path` so the outer `leaf-plate` host keeps `overflow: visible`.
   */
  readonly settingsBodyElement?: HTMLElement | null;
  /** Optional left navigation sidebar (`[data-testid="settings-sidebar"]`) inside a glass Settings sidebar. */
  readonly settingsSidebarElement?: HTMLElement | null;
  /** Optional sticky search header (`.sticky.bg-sidebar`) inside a glass Settings sidebar. */
  readonly settingsSidebarStickyElement?: HTMLElement | null;
  /**
   * True when an already-attached glass dialog (or its enclosing `[role="dialog"]` /
   * `[data-modal-shell]`) is actively playing a Base UI `[data-ending-style]` exit transition
   * (excluding `[data-instant]` dismisses, `hidden` trees, and rapid re-opens).
   */
  readonly dialogEnding?: boolean;
  /**
   * Optional enclosing `[role="dialog"]` / `[data-modal-shell]` ancestor (distinct from `element`),
   * stamped with `data-apogee-dialog-shell="1"` from mount so Base UI's synchronous Frame-0
   * `[data-ending-style]` `getAnimations()` check immediately observes Apogee's Backdrop-Root-free exit.
   */
  readonly dialogShellElement?: HTMLElement | null;
  /** Optional dimming backdrop element associated with a floating dialog (for smooth exit fade). */
  readonly dialogBackdropElement?: HTMLElement | null;
}

export type PopupFadeTiming = 'overview' | 'overlay';
export type PopupFadeHostMode = 'self' | 'ancestor';
export type PopupFadeRawPhase = 'starting' | 'ending' | 'steady';
export type PopupFadeSide = 'bottom' | 'top' | 'left' | 'right' | 'top-right';

export interface PopupPhaseSnapshot {
  readonly phase: PopupFadeRawPhase;
  readonly instant: boolean;
  readonly reopening: boolean;
  readonly prePosition: boolean;
}

export interface ObservedHostAttributes {
  readonly layout: readonly string[];
  readonly portal: readonly string[];
  readonly html: readonly string[];
  readonly body: readonly string[];
  readonly theme: readonly string[];
  readonly subPanelBody: readonly string[];
  readonly floatingButton: readonly string[];
  readonly browserHole: readonly string[];
  readonly splitTransition: readonly string[];
  readonly sidePanelState: readonly string[];
  /** Item & container attributes observed on tracked segmented pill controls. */
  readonly segmentedItem?: readonly string[];
  /** Dialog/visibility attributes observed on segmented discovery subtree roots. */
  readonly segmentedDiscovery?: readonly string[];
  /** Host portal/dialog state attributes stripped from cloned detached dialog exit ghosts. */
  readonly dialogCloneStrip?: readonly string[];
}

export interface PopupFadeHostDescriptor {
  readonly element: HTMLElement;
  readonly timing: PopupFadeTiming;
  readonly mode: PopupFadeHostMode;
  readonly phase: PopupFadeRawPhase;
  readonly instant: boolean;
  readonly side: PopupFadeSide;
  readonly hasInlinePositionTransform: boolean;
  /** True for React conditional mount-only popovers without native `data-starting-style` lifecycle. */
  readonly enterOnMount?: boolean;
}

export interface SidebarAccentTargets {
  readonly accents: HTMLElement[];
  readonly rowMasks: HTMLElement[];
}

export interface HostTerminalProcess {
  readonly terminalId?: string;
  resize(cols: number, rows: number): void;
}

export interface HostXtermCoreRenderDimensions {
  readonly css?: {
    readonly cell?: {
      readonly width: number;
      readonly height: number;
    };
  };
}

export interface HostXtermCore {
  readonly _charSizeService?: {
    measure?(): void;
  };
  readonly _renderService?: {
    readonly dimensions?: HostXtermCoreRenderDimensions;
    clear?(): void;
    handleCharSizeChanged?(): void;
  };
}

export interface HostXtermOptions {
  fontFamily?: string;
  fontSize?: number;
  scrollback?: number;
  overviewRuler?: { width?: number } | null;
  [key: string]: unknown;
}

export interface HostXtermTerminal {
  readonly element?: HTMLElement | null;
  readonly cols: number;
  readonly rows: number;
  readonly options: HostXtermOptions;
  readonly _core?: HostXtermCore;
  open(parent: HTMLElement): void;
  resize(cols: number, rows: number): void;
  refresh(start: number, end: number): void;
  dispose(): void;
}

export interface HostTerminalHandle {
  readonly containerEl: HTMLElement;
  readonly terminal: HostXtermTerminal;
  readonly process: HostTerminalProcess;
}

export interface HostDiagnostics {
  readonly surfaceRole: SurfaceRole;
  readonly colorScheme: 'dark' | 'light';
  readonly urlScheme: string;
  readonly foundSlots: readonly HostSlotId[];
  readonly missingSlots: readonly HostSlotId[];
  readonly sameOriginFrames: number;
  readonly crossOriginFrames: number;
  readonly detectedTokenPrefixes: readonly string[];
  readonly collectorErrorCount?: number;
}
