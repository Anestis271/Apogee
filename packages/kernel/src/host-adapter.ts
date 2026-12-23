import type { SurfaceRole } from '@apogee/protocol';
import type { BoxRect } from './dom-hub';
import { isMacPlatform } from './font-loader';

/**
 * HostAdapter — Single Source of Truth for Antigravity DOM selectors.
 * Architectural invariant: NO other file in Apogee may query raw Antigravity
 * `data-testid` or host-specific class names.
 */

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
}

export interface CodeBlockChromeTargets {
  readonly headers: HTMLElement[];
  readonly nestedSurfaces: HTMLElement[];
  readonly toggleGroups: HTMLElement[];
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
  | 'swarm-card';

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
}

export type PopupFadeTiming = 'overview' | 'overlay';
export type PopupFadeHostMode = 'self' | 'ancestor';
export type PopupFadeRawPhase = 'starting' | 'ending' | 'steady';
export type PopupFadeSide = 'bottom' | 'top' | 'left' | 'right' | 'top-right';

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
}

const tid = (id: string): string => `[data-testid="${id}"]`;
const OWNED =
  '[data-apogee-owned="1"],#apogee-stage-root,#apogee-bg-stage,#apogee-region-a-glass,[data-apogee-glass-plate="1"],[data-apogee-glass-light="1"],#apogee-console-root,#apogee-console-host';

const SLOT_SELECTORS: Record<HostSlotId, string> = {
  shell: `.agy-shell,.agy-inset-shell,.monaco-workbench,${tid('workbench-shell')},#root>div`,
  titleBar: `[data-main-content-header="true"],[data-main-content-header],${tid('title-menu-bar')},.part.titlebar,header[role="banner"]`,
  activityBar: `${tid('activity-bar')},.part.activitybar`,
  sidebar: `${tid('sidebar-split')},aside[data-testid*="sidebar"],.part.sidebar,nav[aria-label*="sidebar" i]`,
  auxiliaryBar: `${tid('sidecar-iframe-slot')},${tid('auxiliary-bar')},.part.auxiliarybar`,
  panel: `${tid('bottom-panel')},.part.panel`,
  statusBar: `${tid('status-bar')},.part.statusbar,footer[role="contentinfo"]`,
  tabBar: `${tid('editor-tabs')},.tabs-and-actions-container,[role="tablist"]`,
  conversationViewport: `${tid('conversation-view')},${tid('autoscroll-viewport')},${tid('chat-viewport')},.part.editor`,
  composer: `.surface-composer-card,${tid('agent-input-box')},${tid('chat-composer')}`,
  composerFooter: `.agy-composer-footer,${tid('agent-input-box')} footer,${tid('composer-toolbar')}`,
  modelMenuAnchor: `${tid('model-selector-panel')},${tid('model-picker-trigger')}`,
  modalLayer: `${tid('modal-root')},.monaco-dialog-modal-block,[role="dialog"]`,
  swarmRoot: `${tid('swarm-root')},${tid('swarm-overview')},[data-swarm-view],#swarm-root`,
  swarmBoard: `${tid('swarm-board')},${tid('swarm-timeline')},${tid('swarm-messages')}`,
  swarmSidebar: `${tid('swarm-roster')},${tid('swarm-sidebar')}`,
};

const ROLE_SELECTORS: Record<HostRoleQuery, string> = {
  cardSurface: `${tid('message-card')},${tid('artifact-card')},${tid('tool-call-card')},${tid('swarm-card')},.surface-card`,
  codeBlock: `${tid('code-block')},.rendered-markdown pre,.monaco-editor`,
  messageBubble: `${tid('user-message-bubble')},.agy-user-bubble,${tid('chat-message')},${tid('user-message')},${tid('assistant-message')}`,
};

const SHEET_SEL = '.agy-sheet';
const INSET_SHELL_SEL = '.agy-inset-shell';
const MAIN_HEADER_SEL = '[data-main-content-header="true"],[data-main-content-header]';
const MAIN_BODY_SEL = '[data-main-content-body="true"],[data-main-content-body]';
const SIDE_PANEL_BODY_SEL = '[data-side-panel-body]';
const SIDE_PANEL_STRIP_SEL = '[data-side-panel-strip]';
const TILING_PANE_SEL = '[data-tiling-pane]';
const PANE_ID_SEL = '[data-pane-id]';
const SPLIT_SASH_SEL = '[data-split-sash]';
const HOISTED_SLOT_RIM_SEL = '[data-hoisted-slot-rim="side"]';
const BROWSER_HOLE_ACTIVE_SEL = '[data-browser-hole]:not([data-browser-hole="false"])';
const BROWSER_HOLE_ANCESTOR_SIBLING_SEL =
  '.browser-hole-ancestor[data-has-browser-hole="true"] > :not([data-has-browser-hole="true"]):not(.absolute):not(.fixed)';
const BOTTOM_TERMINAL_PANEL_SEL = tid('bottom-terminal-panel');
const SPLIT_PANES_TERMINAL_SEL = `[data-split-panes] ${SHEET_SEL}[data-sheet-inset] [data-main-content-body] > ${BOTTOM_TERMINAL_PANEL_SEL}`;
const REGION_B_BODY_SEL = `${MAIN_BODY_SEL},${SIDE_PANEL_BODY_SEL},${TILING_PANE_SEL},${HOISTED_SLOT_RIM_SEL},${SIDE_PANEL_STRIP_SEL},${BOTTOM_TERMINAL_PANEL_SEL}`;
const SIDEBAR_NAV_SEL = 'div[role="navigation"].bg-sidebar,nav.bg-sidebar,[role="navigation"].bg-sidebar';
const SIDEBAR_SPLIT_SEL = tid('sidebar-split');
const AUX_SPLIT_SEL = tid('aux-pane-split');
const AUX_SPLIT_THREE_LAYER_SEL = `${AUX_SPLIT_SEL}[data-split-three-layer-slide="true"]`;
const AUX_SPLIT_CANVAS_WRAPPER_SEL = `${AUX_SPLIT_SEL} [data-split-sized] > .browser-hole-ancestor`;
const SIDE_PANEL_STICKY_HEADER_LOCAL_SEL = '.bg-background.sticky,.bg-background[style*="sticky"]';
const SIDE_PANEL_STICKY_HEADER_SEL = `${SIDE_PANEL_BODY_SEL} .bg-background.sticky,${SIDE_PANEL_BODY_SEL} .bg-background[style*="sticky"]`;
const SIDE_PANEL_STICKY_PROTECTED_SEL = `${SIDE_PANEL_BODY_SEL} .sticky,${SIDE_PANEL_BODY_SEL} [style*="sticky"]`;
const TITLEBAR_MORE_SEL = tid('titlebar-more-actions');
const TITLEBAR_TOOLBAR_SEL = tid('pane-titlebar-toolbar');
const TOP_RIGHT_ACTION_BTN_SEL = `${tid('toggle-aux-sidebar')},${tid('toggle-maximize-pane')}`;
const WINDOW_CONTROLS_CHROME_SEL = `${tid('window-controls-reserve')},${tid('custom-window-controls')}`;
const BACKDROP_UNLOCK_SCROLLER_SEL = `${tid('conversation-view')},${tid('autoscroll-viewport')}`;
const CONVERSATION_TOP_FADE_VIEWPORT_SEL = tid('autoscroll-viewport');
const COMPOSER_OUTER_SEL = '.surface-composer';
const COMPOSER_CARD_SEL = '.surface-composer-card';
const COMPOSER_FLOATING_PILL_SEL = '.agy-floating-composer-pill';
const COMPOSER_FLOATING_WRAPPER_SEL = `${tid('aux-pane-floating-composer')},.agy-floating-composer-expanded`;
const COMPOSER_FLOATING_SHELF_SEL = `${tid('aux-pane-floating-composer-shelf')},.agy-floating-composer-shelf-wrap`;
const COMPOSER_FLOATING_PRESENCE_SEL = `${tid('aux-pane-floating-composer-presence')},.agy-floating-composer-presence`;
const COMPOSER_FLOATING_ANY_SEL = `${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL},${COMPOSER_FLOATING_PILL_SEL},${COMPOSER_OUTER_SEL}[data-mode="collapsed"]`;
const COMPOSER_CONTEXT_BAR_SEL = tid('input-box-bottom-toolbar');
const COMPOSER_SNOW_SEL = tid('holiday-snow-overlay');
const COMPOSER_SNOW_DISMISS_SEL = tid('holiday-frost-dismiss-button');
const COMPOSER_FROST_SEL = tid('holiday-frost-overlay');
const PLUGIN_THEME_WALLPAPER_SEL =
  '[data-plugin-theme-wallpaper="home"],[data-plugin-theme-wallpaper="chat"]';
const PLUGIN_THEME_HOME_FROSTED_SEL = '.home-greeting-title.home-greeting-frosted';
const PLUGIN_THEME_HOME_GLOW_SHEET_SEL = 'body[data-agy-home-glow] .agy-sheet';
const PLUGIN_THEME_HOME_MARKER_SEL = '.agy-home';
const TAKEOVER_FRAME_SEL = '.agy-takeover-frame';
const TAKEOVER_CARD_SEL = '.agy-takeover-card';
const ARCHIVED_CHAT_BANNER_SEL = tid('archived-chat-banner');
const COMPOSER_TRAY_CARD_EXPLICIT_SEL = [
  tid('queued-messages-card'),
  tid('input-box-notification-card'),
  tid('dictation-native-audio-prompt'),
  tid('remote-agents-admin-disabled-banner'),
  tid('local-agents-admin-disabled-banner'),
  tid('workflow-deprecation-banner'),
  tid('location-composer-banner'),
  tid('feature-banner'),
].join(',');
const COMPOSER_TRAY_CARD_SCOPED_SEL = `${tid('agent-input-box')} > .hidden-if-empty > .rounded-2xl.bg-card`;
const COMPOSER_TRAY_CARD_SEL = `${COMPOSER_TRAY_CARD_EXPLICIT_SEL},${COMPOSER_TRAY_CARD_SCOPED_SEL}`;
const TERMINAL_ACTIVE_SEL = tid('terminal-active');
const TERMINAL_XTERM_SEL = '.xterm';
const TERMINAL_SCREEN_SEL = '.xterm-screen';
const TERMINAL_ANY_SEL = `${TERMINAL_ACTIVE_SEL},${TERMINAL_XTERM_SEL}`;
const USER_BUBBLE_SEL = `${tid('user-message-bubble')},.agy-user-bubble`;
const CHANGED_FILES_CARD_SEL = tid('changed-files-card');
const CHANGED_FILES_CARD_HEADER_SEL = tid('changed-files-card-header');
const ARTIFACT_CARD_SEL = `${tid('artifact-card')},${tid('bubble-artifact-card')}`;
const STEP_PLAN_SEL = tid('step-plan');
const CODE_BLOCK_SURFACE_SEL = '.md-code-surface,.mermaid-wrapper';
const CODE_BLOCK_EXCLUDED_ANCESTOR_SEL =
  '[role="dialog"],[role="alertdialog"],.settings-modal-container,[data-select-popup],[role="listbox"],[data-hover-card-popup],[data-popover-popup],[role="menu"]';
const TOGGLE_GROUP_SEL = `[data-slot="toggle-group"],${tid('code-block-preview-toggle')}`;
const MEDIA_VIEWPORT_TOOLBAR_SEL = tid('media-viewport-toolbar');
const AGENT_BROWSER_BANNER_SEL = tid('agent-browser-cross-window-banner');
const TOOLBAR_CLEAR_SEL = `${MEDIA_VIEWPORT_TOOLBAR_SEL},${AGENT_BROWSER_BANNER_SEL}`;
const MEDIA_ZOOM_CONTROLS_SEL = tid('media-zoom-controls');
const FILE_VIEWER_RECONNECTING_BANNER_SEL = tid('file-viewer-reconnecting-banner');
const OVERVIEW_HOST_SEL = [
  tid('overview-panel-host-sibling'),
  tid('overview-panel-host-gutter'),
  tid('overview-panel-host-overlay'),
].join(',');
const OVERVIEW_PANEL_SEL = tid('overview-panel');
const OVERVIEW_CARD_SEL = `${tid('overview-panel-overview-card')},${tid('overview-panel-host-header')}`;
const MENU_POPUP_SEL = [
  '[role="menu"].agy-overlay',
  `[role="menu"]${tid('permissions-menu')}`,
  '[data-base-ui-portal] [role="menu"]',
  '[data-radix-portal] [role="menu"]',
  '[data-floating-ui-portal] [role="menu"]',
].join(',');
const SELECT_POPUP_SEL = '[data-select-popup]';
const MENTION_MENU_SEL = '[role="listbox"][data-mention-menu]';
const CHAT_MENTION_MENU_SEL = '[role="listbox"][data-chat-mention-menu]';
const COMMENT_BOX_SEL = tid('comment-box');
const COMMENT_CARD_SEL = tid('comment-card');
const COMMENT_SURFACE_SEL = `${COMMENT_BOX_SEL},${COMMENT_CARD_SEL}`;
const COMMENT_BOX_ROW_SEL = tid('comment-box-row');
const COMMENT_INLINE_ROW_SEL = `${COMMENT_BOX_ROW_SEL},${tid('comment-thread-row')}`;
const COMMENT_BUBBLE_POPOVER_SEL = '[data-comment-bubble-popover="true"]';
const COMMENT_PDF_POPOVER_SEL = tid('pdf-selected-annotation-popover');
const COMMENTABLE_CONTENT_SEL = tid('commentable-content');
const POPOVER_POPUP_SEL = [
  '[data-popover-popup].agy-overlay',
  '[data-popover-popup]',
  '[data-hover-card-popup].agy-overlay',
  '[data-hover-card-popup]',
  `${SELECT_POPUP_SEL}.agy-overlay`,
  SELECT_POPUP_SEL,
  MENTION_MENU_SEL,
  CHAT_MENTION_MENU_SEL,
  COMMENT_BOX_SEL,
  COMMENT_CARD_SEL,
].join(',');
const RUNNING_ITEMS_CARD_SEL = tid('running-items-card');
const FASTPICK_POPUP_SEL = [
  `${tid('fastpick')}:not(.settings-modal-container):not([class*="rounded-none"])`,
  '.agy-fastpick:not(.settings-modal-container):not([class*="rounded-none"])',
].join(',');
const QUICK_INPUT_POPUP_SEL =
  '.quick-input-widget:not(.settings-modal-container):not([class*="rounded-none"])';
const DIALOG_POPUP_SEL = [
  '[role="dialog"].agy-dialog:not(.settings-modal-container):not([class*="rounded-none"])',
  '[role="alertdialog"].agy-dialog:not(.settings-modal-container):not([class*="rounded-none"])',
  '[data-modal-shell].agy-dialog:not(.settings-modal-container):not([class*="rounded-none"])',
  FASTPICK_POPUP_SEL,
  QUICK_INPUT_POPUP_SEL,
].join(',');
const PORTAL_ROOT_SEL = `[data-base-ui-portal],[data-radix-portal],[data-floating-ui-portal],${tid('modal-root')}`;
const POPUP_ANY_SEL = `${OVERVIEW_HOST_SEL},${OVERVIEW_CARD_SEL},${MENU_POPUP_SEL},${POPOVER_POPUP_SEL},${DIALOG_POPUP_SEL},${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL}`;
const DETACHED_POPUP_SEL = `${OVERVIEW_HOST_SEL},${OVERVIEW_CARD_SEL},[role="menu"],${POPOVER_POPUP_SEL},${DIALOG_POPUP_SEL},${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL},[data-apogee-popup-fade-host],[data-apogee-glass-host="leaf-plate"]`;
const GLASS_PROTECTED_SURFACE_SEL = [
  COMPOSER_OUTER_SEL,
  COMPOSER_CARD_SEL,
  TAKEOVER_FRAME_SEL,
  TAKEOVER_CARD_SEL,
  ARCHIVED_CHAT_BANNER_SEL,
  COMPOSER_TRAY_CARD_SEL,
  USER_BUBBLE_SEL,
  CHANGED_FILES_CARD_SEL,
  ARTIFACT_CARD_SEL,
  STEP_PLAN_SEL,
  CODE_BLOCK_SURFACE_SEL,
  OVERVIEW_HOST_SEL,
  DIALOG_POPUP_SEL,
  COMMENT_SURFACE_SEL,
].join(',');
const POPUP_ANIM_WRAPPER_SEL =
  '[data-starting-style],[data-ending-style],[data-apogee-popup-fade-host="ancestor"],.animate-slideIn,.animate-overview-panel';
const PORTAL_CHILD_POPUP_SEL = `[role="menu"],[data-popover-popup],[data-hover-card-popup],${SELECT_POPUP_SEL},${MENTION_MENU_SEL},${CHAT_MENTION_MENU_SEL},${COMMENT_SURFACE_SEL},[role="dialog"],[role="alertdialog"],${tid('fastpick')},.agy-fastpick,.quick-input-widget,${OVERVIEW_HOST_SEL}`;
const POPUP_MUTATION_ATTRS = new Set([
  'data-starting-style',
  'data-ending-style',
  'data-instant',
  'data-open',
  'data-closed',
  'data-state',
  'data-layout',
  'data-cards-overlay',
  'data-visible',
  'data-mode',
  'data-has-status',
  'hidden',
  'style',
]);
const SIDEBAR_ACCENT_SEL = [
  `${tid('conversation-row-sidebar')}[data-selected="true"]`,
  `${tid('conversation-row-sidebar')}[data-active="true"]`,
  `${tid('conversation-row-sidebar')}[aria-current="page"]`,
  tid('new-conversation-button'),
].join(',');
const ROW_MASK_OVERLAY_SEL = [
  `${tid('conversation-row-sidebar')} .agy-row-actions`,
  `${tid('conversation-row-sidebar')} .agy-row-shortcut-badge`,
  `${tid('conversation-row-sidebar')} ${tid('sidebar-row-shortcut-badge')}`,
  '.agy-sidebar-row .agy-status-overflow',
  `${tid('conversation-row-history')} .agy-row-actions`,
  `${tid('conversation-row-history')} .agy-status-overflow`,
].join(',');
const ROW_FADE_ROW_SEL = `${tid('conversation-row-sidebar')},${tid('conversation-row-history')}`;
const ROW_FADE_ACTIONS_SEL = '.agy-row-actions:not([data-flow-actions="true"])';
const ROW_FADE_SHORTCUT_SEL = `.agy-row-shortcut-badge,${tid('sidebar-row-shortcut-badge')}`;
const ROW_FADE_TITLE_WRAP_SEL = '.grow.min-w-0';
const ROW_FADE_TITLE_TEXT_SEL = '.truncate';
const CHANGED_FILE_ROW_SEL = tid('changed-file-row');
const CHANGED_FILE_ACTION_SEL = tid('vcs-file-action');
const CHANGED_FILE_NAME_SEL = tid('file-title-name');
const SIDEBAR_MODIFIER_HELD_ATTR = 'data-sidebar-modifier-held';
const SIDEBAR_MODIFIER_SCOPE_SEL = `[${SIDEBAR_MODIFIER_HELD_ATTR}]`;
const SIDEBAR_STICKY_HEADER_SEL = '.bg-sidebar';
const SWARM_BOARD_SEL = '#board';
const SWARM_HEADER_SEL = '#board > header,#board > .header';
const SWARM_HEADER_CLIP_PANE_SEL = '#tab-overview,#tab-members,#tab-graph,#tab-raw';
const SWARM_TAB_PANE_SEL = '.tab-body';
const SWARM_TOOLBAR_CLIP_FEED_SEL = '#feed';
const SWARM_TOOLBAR_SEL = '.toolbar';
const SWARM_MAIN_SEL = 'main.main,main';
const SWARM_CARD_SEL = [
  '.o2-goal',
  '.o2-prog',
  '.o2-run',
  '.o2-stall',
  '.o2-th',
  '.o2-lead',
  '.o2-card',
  '.o2-reel',
  '.hv-card:not([hidden])',
  '.gif-modal-card',
  '.toast:not(.hidden)',
].join(',');
const SWARM_JUMP_BTN_SEL = '#jump-latest:not(.hidden)';
const SWARM_HIVE_STAGE_SEL = '#hive .hv-stage,.hv .hv-stage';
const FLOATING_SCROLL_BTN_SEL = '.agy-scroll-bottom';
const SUBPANEL_IFRAME_SEL = [
  `${tid('sidecar-iframe-slot')} iframe`,
  `${tid('auxiliary-bar')} iframe`,
  '.part.auxiliarybar iframe',
  'iframe[src^="plugin://"]',
  'iframe[src^="vscode-webview://"]',
  'iframe[src^="webview://"]',
].join(',');
const LOCAL_SUBPANEL_SCHEME_RE = /^(?:plugin|vscode-webview|webview):\/\//i;
const SWARM_HIVE_MAX_GLASS_CELLS = 19;
const SWARM_HIVE_MIN_GLASS_RADIUS_PX = 36;
const DEFAULT_SWARM_HEADER_GAP_PX = 12;
const DEFAULT_SWARM_MAIN_PAD_BOTTOM_PX = 32;
const DEFAULT_ROW_HOVER_FADE_END_PX = 24;
const DEFAULT_ROW_SHORTCUT_FADE_END_PX = 12;
const CANVAS_BACKDROP_STATIC_SEL = [
  '.agy-shell',
  '.agy-inset-shell',
  '.agy-sheet',
  '.browser-hole-opaque',
  MAIN_BODY_SEL,
  SIDE_PANEL_BODY_SEL,
  SIDE_PANEL_STRIP_SEL,
  TILING_PANE_SEL,
  PANE_ID_SEL,
  `${TILING_PANE_SEL} > ${PANE_ID_SEL} > :first-child`,
  `${tid('tiling-splitter')} > [data-splitter-band]`,
  AUX_SPLIT_CANVAS_WRAPPER_SEL,
  SPLIT_SASH_SEL,
  MAIN_HEADER_SEL,
  SIDEBAR_NAV_SEL,
  tid('sidecar-iframe-slot'),
  tid('layout-status-bar'),
  tid('bottom-terminal-panel'),
  tid('bottom-terminal-panel-sidebar'),
  tid('conversation-view'),
  `${tid('conversation-view')} .bg-background`,
  `${SIDE_PANEL_BODY_SEL} .bg-background`,
  COMMENT_BOX_ROW_SEL,
  tid('fork-banner-deleted-parent'),
  tid('autoscroll-viewport'),
  tid('overview-panel-host'),
].join(',');
const STAGE_PROTECTED_OVERLAY_SEL =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-popover-popup],[data-hover-card-popup],[data-select-popup],[role="tooltip"],.surface-opaque';
const PROJECT_HEADER_SEL = tid('project-header');
const SIDEBAR_BG_PATCH_SEL = `.bg-sidebar,${PROJECT_HEADER_SEL}`;
const STAGE_BG_UTILITY_SEL = [
  `${tid('conversation-view')} .bg-background`,
  `${SIDE_PANEL_BODY_SEL} .bg-background`,
  COMMENT_BOX_ROW_SEL,
  tid('fork-banner-deleted-parent'),
  SIDEBAR_BG_PATCH_SEL,
].join(',');
const MODAL_OCCLUDER_SEL = '[role="dialog"],[role="alertdialog"]';
const AGENT_RESPONSE_SEL = tid('agent-response');
const AGENT_RESPONSE_STRUCTURAL_SEL = [
  STEP_PLAN_SEL,
  CHANGED_FILES_CARD_SEL,
  ARTIFACT_CARD_SEL,
  CODE_BLOCK_SURFACE_SEL,
  TOGGLE_GROUP_SEL,
  USER_BUBBLE_SEL,
  COMPOSER_TRAY_CARD_SEL,
  COMMENT_SURFACE_SEL,
  TERMINAL_ANY_SEL,
  '.bg-background',
  'iframe',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-popover-popup]',
  '[data-hover-card-popup]',
  '[data-select-popup]',
  '[data-apogee-glass-role]',
  '[data-apogee-gpu-glass-host]',
  '[data-apogee-stage-clear]',
  '[data-apogee-glass-overflow-unlock]',
].join(',');
const STREAMING_TEXT_SEL = [
  tid('planner-response-text'),
  '[data-markdown-root]',
  tid('tool-group-elapsed'),
  '.rendered-markdown',
  '.prose',
  'pre',
  'code',
  '.monaco-editor',
].join(',');
const STREAM_SEL = `${tid('input-cancel-button')},${tid('status-loading-spinner')},${tid('stop-generation-button')}`;
const PROTECTED_SEL =
  'pre,code,textarea,input,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.rendered-markdown,.prose,.msg-body,.md';
const PROTECTED_CONTROL_TAGS = new Set([
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'PRE',
  'CODE',
  'IMG',
  'SVG',
  'CANVAS',
  'VIDEO',
  'IFRAME',
]);
const SCRIM_PROTECTED_ANCESTOR_SEL =
  'button,input,textarea,select,pre,code,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-popover-popup],[data-hover-card-popup],[data-select-popup],[role="tooltip"],[role="button"],[contenteditable]:not([contenteditable="false"])';
const CHROME_SLOTS: readonly HostSlotId[] = [
  'titleBar',
  'activityBar',
  'sidebar',
  'auxiliaryBar',
  'statusBar',
  'tabBar',
  'composerFooter',
];
const SWARM_SLOTS: readonly HostSlotId[] = ['swarmRoot', 'swarmSidebar', 'swarmBoard'];

const DEFAULT_FONT_SANS_WIN =
  "'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif";
const DEFAULT_FONT_SANS_MAC =
  "'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif";
const DEFAULT_FONT_MONO =
  "'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace";

const FALLBACK_GEOMETRY_BASE = {
  radiusPanel: '12px',
  radiusCard: '10px',
  radiusControl: '6px',
  radiusComposer: '12px',
  fontSizeBase: '13px',
  lineHeightBase: '1.45',
  controlHeight: '28px',
} as const;

const CSS_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const UA_DEFAULT_FONT_RE = /^(?:["']?times(?:\s+new\s+roman)?["']?|serif|default)$/i;
const PX_RE = /^(-?\d+(?:\.\d+)?)px$/i;
const UNITLESS_NUM_RE = /^(\d+(?:\.\d+)?)$/;

function formatPx(value: number): string {
  return `${Number(value.toFixed(2))}px`;
}

function parsePxValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === '0') return 0;
  const m = PX_RE.exec(trimmed);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function parseFirstCornerPx(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const first = raw.trim().split(/[\s/]+/)[0];
  const parsed = parsePxValue(first);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function parseRadiusValues(style: CSSStyleDeclaration | null): number[] {
  if (!style) return [];
  const out: number[] = [];
  const corners = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ];
  for (const raw of corners) {
    if (!raw) continue;
    const first = raw.trim().split(/[\s/]+/)[0];
    const parsed = parsePxValue(first);
    if (parsed !== null && parsed >= 0) out.push(parsed);
  }
  if (style.borderRadius) {
    const horiz = style.borderRadius.split('/')[0] ?? '';
    for (const token of horiz.trim().split(/\s+/)) {
      const parsed = parsePxValue(token);
      if (parsed !== null && parsed >= 0) out.push(parsed);
    }
  }
  return out;
}

function samplePositiveRadius(
  style: CSSStyleDeclaration | null,
  minPx: number,
  maxPx: number,
  controlHeightPx?: number
): number | null {
  const vals = parseRadiusValues(style);
  let best = -1;
  for (const v of vals) {
    if (v < minPx || v > maxPx) continue;
    if (controlHeightPx && controlHeightPx > 0 && v >= controlHeightPx / 2 - 1) continue;
    if (v > best) best = v;
  }
  return best >= minPx ? best : null;
}

function sampleLineHeight(style: CSSStyleDeclaration | null, fallbackFontSizePx: number): string | null {
  if (!style?.lineHeight) return null;
  const raw = style.lineHeight.trim().toLowerCase();
  if (!raw || raw === 'normal' || CSS_KEYWORDS.has(raw)) return null;

  const unitless = UNITLESS_NUM_RE.exec(raw);
  if (unitless) {
    const ratio = Number(unitless[1]);
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
    return null;
  }

  const lhPx = parsePxValue(raw);
  if (lhPx !== null && lhPx > 0) {
    const selfFs = parsePxValue(style.fontSize);
    const baseFs = selfFs !== null && selfFs >= 10 && selfFs <= 22 ? selfFs : fallbackFontSizePx;
    const ratio = lhPx / baseFs;
    if (Number.isFinite(ratio) && ratio >= 1.0 && ratio <= 2.5) {
      return String(Number(ratio.toFixed(2)));
    }
  }
  return null;
}

function isUaDefaultFont(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.trim();
  return !trimmed || UA_DEFAULT_FONT_RE.test(trimmed);
}

function sampleFontFamily(style: CSSStyleDeclaration | null): string | null {
  if (!style?.fontFamily) return null;
  const raw = style.fontFamily.trim();
  if (!raw || CSS_KEYWORDS.has(raw.toLowerCase()) || UA_DEFAULT_FONT_RE.test(raw)) return null;
  return raw;
}

const INLINE_SURFACE_BG_PROPS = [
  '--background',
  '--vscode-editor-background',
  '--content',
] as const;
const INLINE_SURFACE_FG_PROPS = ['--foreground', '--vscode-foreground'] as const;
const LIGHT_LUMA_THRESHOLD = 0.6;
const DARK_LUMA_THRESHOLD = 0.4;
const MIN_SCHEME_COLOR_ALPHA = 0.5;
const CSS_NUM_OR_PCT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))(%?)$/;
const CSS_PCT_ONLY_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/;
const CSS_HUE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function parseAlphaToken(raw: string): number | null {
  const m = CSS_NUM_OR_PCT_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(m[2] === '%' ? n / 100 : n);
}

function parseRgbChannel(raw: string): number | null {
  const m = CSS_NUM_OR_PCT_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(m[2] === '%' ? n / 100 : n / 255);
}

function parseHueDegrees(raw: string): number | null {
  const m = CSS_HUE_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  let deg = n;
  if (m[2] === 'rad') deg = (n * 180) / Math.PI;
  else if (m[2] === 'grad') deg = n * 0.9;
  else if (m[2] === 'turn') deg = n * 360;
  return ((deg % 360) + 360) % 360;
}

function parsePercent01(raw: string): number | null {
  const m = CSS_PCT_ONLY_RE.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return clamp01(n / 100);
}

function splitCssColorArgs(inner: string): { channels: string[]; alpha: string | null } | null {
  const hasComma = inner.includes(',');
  const hasSlash = inner.includes('/');
  if (hasComma && hasSlash) return null;
  if (hasComma) {
    const parts = inner.split(',').map((p) => p.trim());
    if (parts.some((p) => !p)) return null;
    if (parts.length === 3) return { channels: parts, alpha: null };
    if (parts.length === 4) return { channels: parts.slice(0, 3), alpha: parts[3] };
    return null;
  }
  if (hasSlash) {
    const slashParts = inner.split('/');
    if (slashParts.length !== 2) return null;
    const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
    const alphaTokens = slashParts[1].trim().split(/\s+/).filter(Boolean);
    if (channels.length !== 3 || alphaTokens.length !== 1) return null;
    return { channels, alpha: alphaTokens[0] };
  }
  const channels = inner.trim().split(/\s+/).filter(Boolean);
  if (channels.length !== 3) return null;
  return { channels, alpha: null };
}

function parseCssColorLuma(raw: string | null | undefined): number | null {
  const s = raw?.trim().toLowerCase() ?? '';
  if (!s) return null;
  if (s === 'white') return 1;
  if (s === 'black') return 0;
  if (
    s.includes('var(') ||
    s.includes('calc(') ||
    s.includes('color-mix(') ||
    s.includes('env(')
  ) {
    return null;
  }

  const hexMatch = /^#([0-9a-f]+)$/.exec(s);
  if (hexMatch) {
    const hex = hexMatch[1];
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0] + hex[0], 16) / 255;
      g = parseInt(hex[1] + hex[1], 16) / 255;
      b = parseInt(hex[2] + hex[2], 16) / 255;
      if (hex.length === 4) a = parseInt(hex[3] + hex[3], 16) / 255;
    } else if (hex.length === 6 || hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16) / 255;
      g = parseInt(hex.slice(2, 4), 16) / 255;
      b = parseInt(hex.slice(4, 6), 16) / 255;
      if (hex.length === 8) a = parseInt(hex.slice(6, 8), 16) / 255;
    } else {
      return null;
    }
    if (a < MIN_SCHEME_COLOR_ALPHA) return null;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const rgbMatch = /^rgba?\(\s*([^)]+?)\s*\)$/.exec(s);
  if (rgbMatch) {
    const parsed = splitCssColorArgs(rgbMatch[1]);
    if (!parsed) return null;
    const r = parseRgbChannel(parsed.channels[0]);
    const g = parseRgbChannel(parsed.channels[1]);
    const b = parseRgbChannel(parsed.channels[2]);
    if (r === null || g === null || b === null) return null;
    if (parsed.alpha !== null) {
      const a = parseAlphaToken(parsed.alpha);
      if (a === null || a < MIN_SCHEME_COLOR_ALPHA) return null;
    }
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const hslMatch = /^hsla?\(\s*([^)]+?)\s*\)$/.exec(s);
  if (hslMatch) {
    const parsed = splitCssColorArgs(hslMatch[1]);
    if (!parsed) return null;
    const hDeg = parseHueDegrees(parsed.channels[0]);
    const sat = parsePercent01(parsed.channels[1]);
    const lig = parsePercent01(parsed.channels[2]);
    if (hDeg === null || sat === null || lig === null) return null;
    if (parsed.alpha !== null) {
      const a = parseAlphaToken(parsed.alpha);
      if (a === null || a < MIN_SCHEME_COLOR_ALPHA) return null;
    }
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((hDeg / 60) % 2) - 1));
    const m = lig - c / 2;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hDeg < 60) {
      r1 = c;
      g1 = x;
    } else if (hDeg < 120) {
      r1 = x;
      g1 = c;
    } else if (hDeg < 180) {
      g1 = c;
      b1 = x;
    } else if (hDeg < 240) {
      g1 = x;
      b1 = c;
    } else if (hDeg < 300) {
      r1 = x;
      b1 = c;
    } else {
      r1 = c;
      b1 = x;
    }
    return 0.2126 * (r1 + m) + 0.7152 * (g1 + m) + 0.0722 * (b1 + m);
  }

  return null;
}

function detectSchemeFromInlineTokens(
  style: CSSStyleDeclaration | null | undefined
): 'dark' | 'light' | null {
  if (!style) return null;
  for (const prop of INLINE_SURFACE_BG_PROPS) {
    const luma = parseCssColorLuma(style.getPropertyValue(prop));
    if (luma === null) continue;
    if (luma >= LIGHT_LUMA_THRESHOLD) return 'light';
    if (luma <= DARK_LUMA_THRESHOLD) return 'dark';
  }
  for (const prop of INLINE_SURFACE_FG_PROPS) {
    const luma = parseCssColorLuma(style.getPropertyValue(prop));
    if (luma === null) continue;
    if (luma <= DARK_LUMA_THRESHOLD) return 'light';
    if (luma >= LIGHT_LUMA_THRESHOLD) return 'dark';
  }
  return null;
}

function safeRect(el: HTMLElement): BoxRect | null {
  try {
    const r = el.getBoundingClientRect();
    if (
      !Number.isFinite(r.top) ||
      !Number.isFinite(r.left) ||
      !Number.isFinite(r.width) ||
      !Number.isFinite(r.height) ||
      r.width <= 0 ||
      r.height <= 0
    ) {
      return null;
    }
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

function isElementVisible(
  el: HTMLElement,
  style: CSSStyleDeclaration | null,
  allowZeroOpacity = false,
  allowHiddenVisibility = false
): boolean {
  if (!el.isConnected || el.hidden) return false;
  if (!style) return true;
  if (style.display === 'none') return false;
  if (!allowHiddenVisibility && (style.visibility === 'hidden' || style.visibility === 'collapse')) {
    return false;
  }
  if (!allowZeroOpacity && style.opacity === '0') return false;
  return true;
}

function parseAlphaComponent(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function parseCssColorAlpha(raw: string | null | undefined): number {
  if (!raw) return 0;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'transparent' || s === 'none' || CSS_KEYWORDS.has(s)) return 0;

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 6) return 1;
    if (hex.length === 4) {
      const v = parseInt(hex[3] + hex[3], 16);
      return Number.isFinite(v) ? v / 255 : 0;
    }
    if (hex.length === 8) {
      const v = parseInt(hex.slice(6, 8), 16);
      return Number.isFinite(v) ? v / 255 : 0;
    }
    return 0;
  }

  const parenOpen = s.indexOf('(');
  const parenClose = s.lastIndexOf(')');
  if (parenOpen > 0 && parenClose > parenOpen) {
    const fn = s.slice(0, parenOpen).trim();
    const inner = s.slice(parenOpen + 1, parenClose).trim();
    if (!inner) return 0;
    const slashIdx = inner.lastIndexOf('/');
    if (slashIdx >= 0) {
      return parseAlphaComponent(inner.slice(slashIdx + 1));
    }
    if (fn === 'rgba' || fn === 'hsla') {
      const parts = inner.split(',');
      if (parts.length >= 4) {
        return parseAlphaComponent(parts[3]);
      }
    }
    if (
      fn === 'rgb' ||
      fn === 'rgba' ||
      fn === 'hsl' ||
      fn === 'hsla' ||
      fn === 'oklch' ||
      fn === 'oklab' ||
      fn === 'lab' ||
      fn === 'lch' ||
      fn === 'color'
    ) {
      return 1;
    }
    return 0;
  }

  return /^[a-z]+$/.test(s) ? 1 : 0;
}

function isOpaqueOrNearOpaque(style: CSSStyleDeclaration | null): boolean {
  if (!style) return false;
  return parseCssColorAlpha(style.backgroundColor) >= 0.7;
}

function hasPositiveTransitionDuration(raw: string | null | undefined): boolean {
  if (!raw) return false;
  for (const part of raw.split(',')) {
    const n = Number.parseFloat(part.trim());
    if (Number.isFinite(n) && n > 0) {
      return true;
    }
  }
  return false;
}

export class HostAdapter {
  private readonly doc: Document;
  private readonly cache = new Map<HostSlotId, WeakRef<HTMLElement>>();
  private readonly nativeRadiusCache = new WeakMap<HTMLElement, number>();
  private auxSplitCache: WeakRef<HTMLElement>[] | null = null;

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  getSlot(slot: HostSlotId): HTMLElement | null {
    const hit = this.cache.get(slot)?.deref();
    if (hit?.isConnected && !hit.closest(OWNED)) return hit;

    for (const sel of SLOT_SELECTORS[slot].split(',')) {
      for (const el of this.doc.querySelectorAll<HTMLElement>(sel)) {
        if (!el.closest(OWNED)) {
          this.cache.set(slot, new WeakRef(el));
          return el;
        }
      }
    }
    this.cache.delete(slot);
    return null;
  }

  /**
   * Returns all deduplicated, non-owned host elements matching a slot selector.
   * Essential for multi-instance host slots (`auxiliaryBar` / `sidecar-iframe-slot` across
   * multiple conversations, `composer` across main + subagent panes, `conversationViewport`).
   */
  getAllSlots(slot: HostSlotId): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const sel of SLOT_SELECTORS[slot].split(',')) {
        for (const el of this.doc.querySelectorAll<HTMLElement>(sel)) {
          if (!el.closest(OWNED)) out.add(el);
        }
      }
    } catch {
      // Ignore query failures on detached documents.
    }
    return Array.from(out);
  }

  getAppRoot(): HTMLElement | null {
    return this.doc.getElementById('root');
  }

  invalidateCache(): void {
    this.cache.clear();
    this.auxSplitCache = null;
  }

  queryAllRole(role: HostRoleQuery, root: ParentNode = this.doc): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(ROLE_SELECTORS[role])) {
      if (!el.closest(OWNED)) out.push(el);
    }
    return out;
  }

  getChromeContainers(includeSwarm: boolean, surfaceRole: SurfaceRole = 'primary'): HTMLElement[] {
    const found = new Set<HTMLElement>();
    for (const id of includeSwarm ? [...CHROME_SLOTS, ...SWARM_SLOTS] : CHROME_SLOTS) {
      const el = this.getSlot(id);
      if (el) found.add(el);
    }
    if (found.size === 0 && surfaceRole === 'sub-panel' && this.doc.body) {
      found.add(this.doc.body);
    }
    return Array.from(found);
  }

  discoverSameOriginFrames(): Document[] {
    const docs: Document[] = [];
    for (const f of this.doc.querySelectorAll('iframe')) {
      if (f.closest(OWNED)) continue;
      try {
        const d = f.contentDocument;
        if (d?.documentElement && d !== this.doc) docs.push(d);
      } catch {
        // Cross-origin OOPIF handled via CDP multi-target attach.
      }
    }
    return docs;
  }

  isStreamingActive(): boolean {
    for (const el of this.doc.querySelectorAll(STREAM_SEL)) {
      if (!el.closest(OWNED)) return true;
    }
    return false;
  }

  isProtectedContentNode(node: Node): boolean {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    return !el || el.closest(OWNED) !== null || el.closest(PROTECTED_SEL) !== null;
  }

  detectHostColorScheme(): 'dark' | 'light' {
    const h = this.doc.documentElement;
    const b = this.doc.body;

    const classifyThemeAttr = (raw: string | undefined): 'dark' | 'light' | null => {
      const normalized = raw?.trim().toLowerCase() ?? '';
      if (!normalized) return null;
      const hasLight = /(?:^|[\s_-])light(?:$|[\s_+-])/.test(normalized);
      const hasDark = /(?:^|[\s_-])dark(?:$|[\s_+-])/.test(normalized);
      if (hasLight && !hasDark) return 'light';
      if (hasDark && !hasLight) return 'dark';
      return null;
    };

    const classifyColorSchemeKeyword = (raw: string | undefined): 'dark' | 'light' | null => {
      const normalized = raw?.trim().toLowerCase().replace(/\s+/g, ' ') ?? '';
      if (normalized === 'light' || normalized === 'only light') return 'light';
      if (normalized === 'dark' || normalized === 'only dark') return 'dark';
      return null;
    };

    const hasExplicitClass = (el: Element | null | undefined): 'dark' | 'light' | null => {
      if (!el) return null;
      const isDark =
        el.classList.contains('dark') ||
        el.classList.contains('dark-theme') ||
        el.classList.contains('theme-dark') ||
        el.classList.contains('vscode-dark');
      const isLight =
        el.classList.contains('light') ||
        el.classList.contains('light-theme') ||
        el.classList.contains('theme-light') ||
        el.classList.contains('vscode-light');
      if (isLight && !isDark) return 'light';
      if (isDark && !isLight) return 'dark';
      return null;
    };

    // 1–2. Explicit scheme classes on <html> then <body> (e.g. Primary `body.theme-light`).
    const htmlClassScheme = hasExplicitClass(h);
    if (htmlClassScheme) return htmlClassScheme;

    const bodyClassScheme = hasExplicitClass(b);
    if (bodyClassScheme) return bodyClassScheme;

    // 3. Explicit host inline `html.style.colorScheme`.
    const inlineScheme = classifyColorSchemeKeyword(h.style?.colorScheme);
    if (inlineScheme) return inlineScheme;

    // 4. Live host-injected inline surface CSS tokens (`--background`, `--vscode-editor-background`,
    // `--content`, inverted `--foreground` / `--vscode-foreground`). Outranks stale static
    // `<html data-theme="dark">` shipped by embedded sidecar/plugin iframes (e.g. Swarm UI) when
    // Antigravity's theme bridge injects Light Mode tokens inline without updating `data-theme`.
    // Apogee never writes these host custom properties inline, so this reads strictly host state.
    const inlineTokenScheme = detectSchemeFromInlineTokens(h.style) ??
      (b ? detectSchemeFromInlineTokens(b.style) : null);
    if (inlineTokenScheme) return inlineTokenScheme;

    // 5. `data-theme` attributes on <html> then <body> (fallback when no live inline tokens exist).
    const htmlAttrScheme = classifyThemeAttr(h.dataset.theme);
    if (htmlAttrScheme) return htmlAttrScheme;

    const bodyAttrScheme = classifyThemeAttr(b?.dataset.theme);
    if (bodyAttrScheme) return bodyAttrScheme;

    // 6. Computed `color-scheme` on <html>, skipped when Apogee is actively synchronizing
    // `sub-panel` `:root { color-scheme: ... !important }` so our own rule never latches.
    const isApogeeManagedSubPanel =
      h.getAttribute('data-apogee-active') === '1' &&
      h.getAttribute('data-apogee-surface-role') === 'sub-panel';
    if (!isApogeeManagedSubPanel) {
      const computedScheme = classifyColorSchemeKeyword(this.safeComputedStyle(h)?.colorScheme);
      if (computedScheme) return computedScheme;
    }

    try {
      return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }

  /**
   * Reads Antigravity's live inline theme CSS variables (`html.style`) injected by built-in
   * presets or official `/theme` plugins so `FollowHost` can derive harmonious OKLCH optics
   * without mutating host inline styles or reading pixels.
   */
  readHostThemeTokens(): HostThemeTokenSnapshot {
    const h = this.doc.documentElement;
    const st = h?.style;
    const read = (prop: string): string | null => {
      if (!st) return null;
      const raw = st.getPropertyValue(prop)?.trim();
      return raw && raw.length > 0 ? raw : null;
    };
    return {
      background: read('--background'),
      foreground: read('--foreground'),
      primary: read('--primary'),
      primaryForeground: read('--primary-foreground'),
      link: read('--link'),
      success: read('--success'),
      warning: read('--warning'),
      error: read('--error'),
      codeForeground: read('--code-foreground'),
    };
  }

  /**
   * Collects official `/theme` wallpaper containers (`[data-plugin-theme-wallpaper="home"|"chat"]`,
   * including their inner `Strong contrast` 55% veil), Home frosted greeting pills, and Home top
   * radial glow sheets so `theme-optics` suppresses them cleanly ONLY when Apogee's Stage is active.
   */
  collectPluginThemeWallpaperTargets(): PluginThemeWallpaperTargets {
    const wallpapers: HTMLElement[] = [];
    const homeFrostedPills: HTMLElement[] = [];
    const homeGlowSheets: HTMLElement[] = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_WALLPAPER_SEL)) {
        if (!el.closest(OWNED)) {
          wallpapers.push(el);
        }
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_HOME_FROSTED_SEL)) {
        if (!el.closest(OWNED)) {
          homeFrostedPills.push(el);
        }
      }
      for (const sheet of this.doc.querySelectorAll<HTMLElement>(PLUGIN_THEME_HOME_GLOW_SHEET_SEL)) {
        if (!sheet.closest(OWNED) && sheet.querySelector(PLUGIN_THEME_HOME_MARKER_SEL)) {
          homeGlowSheets.push(sheet);
        }
      }
    } catch {
      // Ignore query failures.
    }
    return { wallpapers, homeFrostedPills, homeGlowSheets };
  }

  private safeComputedStyle(el: Element | null): CSSStyleDeclaration | null {
    if (!el || !el.isConnected) return null;
    try {
      const view = this.doc.defaultView;
      if (view && typeof view.getComputedStyle === 'function') {
        return view.getComputedStyle(el);
      }
      if (typeof getComputedStyle === 'function') {
        return getComputedStyle(el);
      }
      return null;
    } catch {
      return null;
    }
  }

  private isVisibleInTree(
    el: HTMLElement,
    maxAncestorCheck = 5,
    allowSelfZeroOpacity = false,
    allowAnimatingAncestorZeroOpacity = false
  ): boolean {
    if (!el.isConnected) return false;

    // Detect exempt ancestors upfront so inherited CSS `visibility: hidden` from an actively
    // revealing floating presence (`data-visible="true"`) or an Apogee-occluded split pane
    // (`data-apogee-split-overlaid="1"`) does not cause an early rejection at `depth === 0`.
    const rawPresenceAnc = allowAnimatingAncestorZeroOpacity
      ? el.parentElement?.closest<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL) ?? null
      : null;
    const revealingPresenceAnc =
      rawPresenceAnc && rawPresenceAnc.getAttribute('data-visible') === 'true'
        ? rawPresenceAnc
        : null;
    const splitOverlaidAnc =
      el.parentElement?.closest<HTMLElement>('[data-apogee-split-overlaid="1"]') ?? null;
    const splitOverlaidStyle = splitOverlaidAnc ? this.safeComputedStyle(splitOverlaidAnc) : null;
    if (splitOverlaidAnc && (splitOverlaidAnc.hidden || splitOverlaidStyle?.display === 'none')) {
      return false;
    }
    const splitOverlaidInheritsHidden =
      splitOverlaidAnc !== null &&
      (splitOverlaidStyle?.visibility === 'hidden' ||
        splitOverlaidStyle?.visibility === 'collapse');
    const presenceStyle = revealingPresenceAnc ? this.safeComputedStyle(revealingPresenceAnc) : null;
    if (revealingPresenceAnc && (revealingPresenceAnc.hidden || presenceStyle?.display === 'none')) {
      return false;
    }
    const presenceInheritsHidden =
      revealingPresenceAnc !== null &&
      (presenceStyle?.visibility === 'hidden' || presenceStyle?.visibility === 'collapse');

    // Verify no non-exempt ancestor above an exempt ancestor sets `display: none` or `visibility: hidden`.
    const checkAboveExempt = (exemptAnc: HTMLElement | null): boolean => {
      if (!exemptAnc) return true;
      let above = exemptAnc.parentElement;
      for (let d = 0; d < maxAncestorCheck && above; d += 1) {
        if (above === this.doc.body || above === this.doc.documentElement) break;
        const ast = this.safeComputedStyle(above);
        if (!isElementVisible(above, ast, false, false)) return false;
        above = above.parentElement;
      }
      return true;
    };
    if (!checkAboveExempt(revealingPresenceAnc) || !checkAboveExempt(splitOverlaidAnc)) {
      return false;
    }

    let cur: HTMLElement | null = el;
    let passedPresence = revealingPresenceAnc === null;
    let passedSplitOverlaid = splitOverlaidAnc === null;
    for (let depth = 0; depth <= maxAncestorCheck && cur; depth += 1) {
      if (cur === this.doc.body || cur === this.doc.documentElement) break;
      const st = this.safeComputedStyle(cur);
      const isCurPresence = revealingPresenceAnc !== null && cur === revealingPresenceAnc;
      const isCurSplitOverlaid = splitOverlaidAnc !== null && cur === splitOverlaidAnc;
      const hasExplicitHiddenSelf =
        !isCurPresence &&
        !isCurSplitOverlaid &&
        (cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse');
      const allowInheritedHidden =
        !hasExplicitHiddenSelf &&
        ((presenceInheritsHidden && !passedPresence) ||
          (splitOverlaidInheritsHidden && !passedSplitOverlaid));
      const allowZeroOpacity =
        (depth === 0 && allowSelfZeroOpacity) ||
        isCurSplitOverlaid ||
        (depth > 0 &&
          allowAnimatingAncestorZeroOpacity &&
          ((cur.hasAttribute('data-starting-style') &&
            cur.getAttribute('data-starting-style') !== 'false') ||
            (cur.hasAttribute('data-ending-style') &&
              cur.getAttribute('data-ending-style') !== 'false') ||
            cur.hasAttribute('data-apogee-popup-fade-host') ||
            cur.hasAttribute('data-apogee-modal-wrapper') ||
            cur.hasAttribute('data-apogee-floating-presence') ||
            isCurPresence ||
            cur.classList.contains('animate-modalFadeIn') ||
            (cur.classList.contains('active') && cur.classList.contains('tab-body')) ||
            (cur.getAttribute('role') === 'presentation' &&
              cur.hasAttribute('data-open') &&
              cur.getAttribute('data-open') !== 'false' &&
              (!cur.hasAttribute('data-closed') || cur.getAttribute('data-closed') === 'false') &&
              cur.getAttribute('data-state') !== 'closed')));
      const allowHiddenVisibility = isCurPresence || isCurSplitOverlaid || allowInheritedHidden;
      if (!isElementVisible(cur, st, allowZeroOpacity, allowHiddenVisibility)) return false;
      if (isCurPresence) passedPresence = true;
      if (isCurSplitOverlaid) passedSplitOverlaid = true;
      cur = cur.parentElement;
    }
    return true;
  }

  private hasActiveLayoutEngine(): boolean {
    if (this.doc.body && safeRect(this.doc.body) !== null) return true;
    const shell = this.getSlot('shell');
    return shell !== null && safeRect(shell) !== null;
  }

  private sampleNativeRadiusPx(
    el: HTMLElement,
    fallbackPx: number,
    rect: BoxRect | null,
    bypassCache = false
  ): number {
    if (!bypassCache) {
      const cached = this.nativeRadiusCache.get(el);
      if (cached !== undefined) {
        if (rect) {
          const maxR = Math.max(0, Math.min(rect.width / 2, rect.height / 2));
          return Number(Math.min(cached, maxR).toFixed(2));
        }
        return cached;
      }
    }

    const st = this.safeComputedStyle(el);
    let sampled: number | null = null;
    if (st) {
      sampled =
        parseFirstCornerPx(st.borderTopLeftRadius) ??
        parseFirstCornerPx(st.borderTopRightRadius) ??
        parseFirstCornerPx(st.borderRadius);
    }

    // Avoid mistaking Soft Glass's temporary inline `border-radius: 0px` for native radius.
    const isAlreadyGlass =
      el.getAttribute('data-apogee-glass-attached') === '1' ||
      el.hasAttribute('data-apogee-glass-role');
    if ((sampled === null || (sampled === 0 && isAlreadyGlass)) && fallbackPx > 0) {
      sampled = fallbackPx;
    }

    const raw = sampled !== null && Number.isFinite(sampled) ? Math.max(0, sampled) : fallbackPx;
    const clamped = Math.min(raw, 48);
    if (!bypassCache && (!isAlreadyGlass || raw > 0)) {
      this.nativeRadiusCache.set(el, clamped);
    }
    if (rect) {
      const maxR = Math.max(0, Math.min(rect.width / 2, rect.height / 2));
      return Number(Math.min(clamped, maxR).toFixed(2));
    }
    return Number(clamped.toFixed(2));
  }

  private findFirstCodeElement(): HTMLElement | null {
    try {
      const roleHit = this.queryAllRole('codeBlock')[0];
      if (roleHit) return roleHit;
      for (const el of this.doc.querySelectorAll<HTMLElement>('pre, code')) {
        if (!el.closest(OWNED)) return el;
      }
      return null;
    } catch {
      return null;
    }
  }

  private findSheetElement(): HTMLElement | null {
    for (const el of this.doc.querySelectorAll<HTMLElement>(SHEET_SEL)) {
      if (!el.closest(OWNED)) return el;
    }
    return null;
  }

  private findAuxSplitElements(): HTMLElement[] {
    if (this.auxSplitCache !== null) {
      const live: HTMLElement[] = [];
      let allAlive = true;
      for (let i = 0; i < this.auxSplitCache.length; i += 1) {
        const el = this.auxSplitCache[i].deref();
        if (el?.isConnected && !el.closest(OWNED)) {
          live.push(el);
        } else {
          allAlive = false;
        }
      }
      if (allAlive) return live;
    }
    const found: HTMLElement[] = [];
    for (const el of this.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
      if (!el.closest(OWNED)) found.push(el);
    }
    this.auxSplitCache = found.length > 0 ? found.map((el) => new WeakRef(el)) : null;
    return found;
  }

  private findAuxSplitElement(): HTMLElement | null {
    return this.findAuxSplitElements()[0] ?? null;
  }

  private findLeftSidebarPane(): HTMLElement | null {
    for (const split of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_SPLIT_SEL)) {
      if (split.closest(OWNED)) continue;
      const first = split.firstElementChild;
      if (first instanceof HTMLElement && !first.closest(OWNED)) {
        return first;
      }
    }
    return null;
  }

  /**
   * Samples native Antigravity geometry & typography tokens from matched host slots
   * with calibrated fallbacks. Never throws on detached or restricted documents.
   */
  sampleHostGeometry(): HostGeometryTokens {
    const fallbackSans = isMacPlatform() ? DEFAULT_FONT_SANS_MAC : DEFAULT_FONT_SANS_WIN;
    const fallback: HostGeometryTokens = {
      ...FALLBACK_GEOMETRY_BASE,
      fontSans: fallbackSans,
      fontMono: DEFAULT_FONT_MONO,
    };

    try {
      const sidebar = this.getSlot('sidebar');
      const composer = this.getSlot('composer');
      const composerFooter = this.getSlot('composerFooter');
      const titleBar = this.getSlot('titleBar');
      const viewport = this.getSlot('conversationViewport');
      const modalLayer = this.getSlot('modalLayer');
      const body = this.doc.body;
      const rootEl = this.doc.documentElement;

      const sidebarStyle = this.safeComputedStyle(sidebar);
      const composerStyle = this.safeComputedStyle(composer);
      const viewportStyle = this.safeComputedStyle(viewport);
      const modalStyle = this.safeComputedStyle(modalLayer);
      const bodyStyle = this.safeComputedStyle(body);
      const rootStyle = this.safeComputedStyle(rootEl);

      // 1. Panel radius: sidebar -> native inset-shell `--card-radius` / main-content-body -> modalLayer -> conversationViewport -> composer
      let radiusPanelPx: number | null = samplePositiveRadius(sidebarStyle, 1, 32);
      if (radiusPanelPx === null) {
        for (const insetShell of this.doc.querySelectorAll<HTMLElement>(INSET_SHELL_SEL)) {
          if (insetShell.closest(OWNED)) continue;
          const cardRadius = parsePxValue(
            this.safeComputedStyle(insetShell)?.getPropertyValue('--card-radius')
          );
          if (cardRadius !== null && cardRadius >= 1 && cardRadius <= 32) {
            radiusPanelPx = cardRadius;
            break;
          }
        }
      }
      if (radiusPanelPx === null) {
        for (const mainBody of this.doc.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
          if (mainBody.closest(OWNED)) continue;
          const r = samplePositiveRadius(this.safeComputedStyle(mainBody), 1, 32);
          if (r !== null) {
            radiusPanelPx = r;
            break;
          }
        }
      }
      if (radiusPanelPx === null) {
        for (const st of [modalStyle, viewportStyle, composerStyle]) {
          const r = samplePositiveRadius(st, 1, 32);
          if (r !== null) {
            radiusPanelPx = r;
            break;
          }
        }
      }

      // 2. Composer radius
      const radiusComposerPx = samplePositiveRadius(composerStyle, 1, 32);

      // 3. Card radius from non-owned cardSurface elements
      let radiusCardPx: number | null = null;
      const cards = this.queryAllRole('cardSurface');
      for (let i = 0; i < Math.min(cards.length, 6); i += 1) {
        const r = samplePositiveRadius(this.safeComputedStyle(cards[i]), 1, 28);
        if (r !== null) {
          radiusCardPx = r;
          break;
        }
      }

      // 4. Control radius & height from native buttons/inputs inside matched chrome slots
      let radiusControlPx: number | null = null;
      let controlHeightPx: number | null = null;
      const controlRoots = [composer, composerFooter, sidebar, titleBar];
      for (const container of controlRoots) {
        if (!container || (radiusControlPx !== null && controlHeightPx !== null)) continue;
        const controls = container.querySelectorAll<HTMLElement>(
          'button, input:not([type="hidden"]), [role="button"]'
        );
        const limit = Math.min(controls.length, 12);
        for (let i = 0; i < limit; i += 1) {
          const ctrl = controls[i];
          if (!ctrl || ctrl.closest(OWNED)) continue;
          const st = this.safeComputedStyle(ctrl);
          if (!isElementVisible(ctrl, st)) continue;

          const hStyle = parsePxValue(st?.height) ?? parsePxValue(st?.minHeight);
          const hRect = safeRect(ctrl)?.height ?? null;
          const measuredH =
            hStyle !== null && hStyle >= 20 && hStyle <= 48
              ? hStyle
              : hRect !== null && hRect >= 20 && hRect <= 48
                ? hRect
                : null;

          if (controlHeightPx === null && measuredH !== null) {
            controlHeightPx = measuredH;
          }
          if (radiusControlPx === null) {
            const r = samplePositiveRadius(st, 1, 16, measuredH ?? undefined);
            if (r !== null) radiusControlPx = r;
          }
          if (radiusControlPx !== null && controlHeightPx !== null) break;
        }
      }

      // 5. Base font size, line height, and font stacks
      const typoEntries: readonly (readonly [HTMLElement | null, CSSStyleDeclaration | null])[] = [
        [sidebar, sidebarStyle],
        [viewport, viewportStyle],
        [composer, composerStyle],
        [body, bodyStyle],
        [rootEl, rootStyle],
      ];
      let fontSizePx: number | null = null;
      for (const [el, st] of typoEntries) {
        const fs = parsePxValue(st?.fontSize);
        if (fs === null || fs < 10 || fs > 22) continue;
        if (fs === 16 && !el?.style.fontSize && isUaDefaultFont(st?.fontFamily)) continue;
        fontSizePx = fs;
        break;
      }

      const resolvedFsPx = fontSizePx ?? 13;
      let lineHeightBase: string | null = null;
      for (const [, st] of typoEntries) {
        const lh = sampleLineHeight(st, resolvedFsPx);
        if (lh !== null) {
          lineHeightBase = lh;
          break;
        }
      }

      let fontSans: string | null = null;
      for (const st of [sidebarStyle, viewportStyle, bodyStyle, rootStyle]) {
        const ff = sampleFontFamily(st);
        if (ff !== null) {
          fontSans = ff;
          break;
        }
      }

      const codeEl = this.findFirstCodeElement();
      const fontMono = sampleFontFamily(this.safeComputedStyle(codeEl)) ?? fallback.fontMono;

      return {
        radiusPanel: radiusPanelPx !== null ? formatPx(radiusPanelPx) : fallback.radiusPanel,
        radiusCard: radiusCardPx !== null ? formatPx(radiusCardPx) : fallback.radiusCard,
        radiusControl: radiusControlPx !== null ? formatPx(radiusControlPx) : fallback.radiusControl,
        radiusComposer: radiusComposerPx !== null ? formatPx(radiusComposerPx) : fallback.radiusComposer,
        fontSizeBase: fontSizePx !== null ? formatPx(fontSizePx) : fallback.fontSizeBase,
        lineHeightBase: lineHeightBase ?? fallback.lineHeightBase,
        controlHeight: controlHeightPx !== null ? formatPx(controlHeightPx) : fallback.controlHeight,
        fontSans: fontSans ?? fallback.fontSans,
        fontMono,
      };
    } catch {
      return fallback;
    }
  }

  /**
   * Measures exact Region A L-panel frame dimensions for Plane 1 (`#apogee-region-a-glass`):
   * viewport width/height, left sidebar arm width (`0` when closed), top titlebar arm height,
   * and native inner corner fillet radius (`--card-radius`, default `12px`).
   */
  measureRegionAFrame(): RegionAFrame | null {
    try {
      const view = this.doc.defaultView ?? window;
      const viewportWidth = Math.max(
        view?.innerWidth || 0,
        this.doc.documentElement?.clientWidth || 0
      );
      const viewportHeight = Math.max(
        view?.innerHeight || 0,
        this.doc.documentElement?.clientHeight || 0
      );
      if (viewportWidth <= 0 || viewportHeight <= 0) return null;

      const sheet = this.findSheetElement();
      const sheetRect = sheet && this.isVisibleInTree(sheet) ? safeRect(sheet) : null;
      const sidebarClosedAttr = sheet?.getAttribute('data-sidebar-closed');
      const isSidebarExplicitlyClosed =
        sheet !== null &&
        sheet.hasAttribute('data-sidebar-closed') &&
        sidebarClosedAttr !== 'false';

      // Inspect animated left sidebar pane (`sidebar-split > :first-child`) for active CSS slide transition.
      const leftPane = this.findLeftSidebarPane();
      const leftPaneStyle = leftPane ? this.safeComputedStyle(leftPane) : null;
      const leftPaneHasTransition =
        leftPaneStyle !== null &&
        leftPaneStyle.display !== 'none' &&
        leftPaneStyle.transitionProperty !== 'none' &&
        hasPositiveTransitionDuration(leftPaneStyle.transitionDuration);
      let leftPaneRawWidth: number | null = null;
      if (leftPane && leftPaneHasTransition) {
        try {
          const pr = leftPane.getBoundingClientRect();
          if (
            Number.isFinite(pr.width) &&
            pr.width >= 0 &&
            Number.isFinite(pr.height) &&
            pr.height > 0
          ) {
            leftPaneRawWidth = pr.width;
          }
        } catch {
          leftPaneRawWidth = null;
        }
      }

      // 1. Measure the live left sidebar edge (`rawEdge`, float CSS px incl. the 1px sash meeting
      //    `.agy-sheet`) continuously across the native 500ms slide, plus the legacy integer
      //    `sidebarWidth` (0 below 2px) kept verbatim for Console diagnostics.
      let rawEdge = 0;
      let sidebarWidth = 0;
      if (isSidebarExplicitlyClosed) {
        if (
          leftPaneHasTransition &&
          leftPaneRawWidth !== null &&
          sheetRect &&
          sheetRect.left > 0 &&
          sheetRect.left < viewportWidth * 0.65 &&
          Math.abs(sheetRect.left - leftPaneRawWidth) <= 4
        ) {
          rawEdge = sheetRect.left;
          if (sheetRect.left >= 2) {
            sidebarWidth = Math.round(sheetRect.left);
          }
        }
      } else if (
        leftPaneHasTransition &&
        leftPaneRawWidth !== null &&
        sheetRect &&
        sheetRect.left < viewportWidth * 0.65 &&
        Math.abs(sheetRect.left - leftPaneRawWidth) <= 4
      ) {
        rawEdge = Math.max(0, sheetRect.left);
        sidebarWidth = sheetRect.left >= 2 ? Math.round(sheetRect.left) : 0;
      } else {
        for (const nav of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_NAV_SEL)) {
          if (nav.closest(OWNED)) continue;
          if (!this.isVisibleInTree(nav)) continue;
          const r = safeRect(nav);
          if (!r || r.width < 16 || r.left + r.width <= 4 || r.width >= viewportWidth * 0.65) {
            continue;
          }
          const navRight = r.left + r.width;
          if (
            sheetRect &&
            sheetRect.left >= navRight &&
            sheetRect.left <= navRight + 6
          ) {
            rawEdge = sheetRect.left;
          } else {
            rawEdge = navRight;
          }
          sidebarWidth = Math.round(rawEdge);
          break;
        }

        if (sidebarWidth === 0 && sheetRect && sheetRect.left > 16 && sheetRect.left < viewportWidth * 0.65) {
          rawEdge = sheetRect.left;
          sidebarWidth = Math.round(sheetRect.left);
        }

        if (sidebarWidth === 0) {
          const sidebarSlot = this.getSlot('sidebar');
          if (sidebarSlot && this.isVisibleInTree(sidebarSlot)) {
            const sr = safeRect(sidebarSlot);
            if (sr && sr.width >= 16 && sr.width < viewportWidth * 0.65 && sr.left <= 4) {
              rawEdge = sr.left + sr.width;
              sidebarWidth = Math.round(rawEdge);
            }
          }
        }
      }

      // 1b. Native slide state: any running animation (CSS width transition) on the left pane.
      let leftPaneAnimationsKnown = false;
      let leftPaneHasRunningAnimation = false;
      if (leftPane && typeof leftPane.getAnimations === 'function') {
        try {
          leftPaneHasRunningAnimation = leftPane
            .getAnimations()
            .some((a) => a.playState === 'running');
          leftPaneAnimationsKnown = true;
        } catch {
          leftPaneAnimationsKnown = false;
          leftPaneHasRunningAnimation = false;
        }
      }

      const rawDpr = Number(view?.devicePixelRatio);
      const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
      const clampedEdge = Number.isFinite(rawEdge)
        ? Math.max(0, Math.min(viewportWidth, rawEdge))
        : 0;
      let sidebarEdge = Math.round(clampedEdge * dpr) / dpr;
      // Settled explicit close: drop sub-2px residue (e.g. sash) once no native slide is running.
      if (
        isSidebarExplicitlyClosed &&
        leftPaneAnimationsKnown &&
        !leftPaneHasRunningAnimation &&
        sidebarEdge < 2
      ) {
        sidebarEdge = 0;
      }
      if (!Number.isFinite(sidebarEdge) || sidebarEdge < 0) sidebarEdge = 0;
      // `data-sidebar-closed` removal (expand click) makes this `false` immediately, even on frame 0
      // while the live edge is still 0/1px. Without any sheet there is no sidebar to slide at all.
      const sidebarSettledClosed =
        (isSidebarExplicitlyClosed || sheet === null) &&
        sidebarEdge <= 0.01 &&
        !leftPaneHasRunningAnimation;

      // 2. Measure top titlebar arm height from [data-main-content-header], [data-main-content-body], or titleBar slot.
      let titlebarHeight = 0;
      for (const header of this.doc.querySelectorAll<HTMLElement>(MAIN_HEADER_SEL)) {
        if (header.closest(OWNED)) continue;
        if (!this.isVisibleInTree(header)) continue;
        const r = safeRect(header);
        if (r && r.height > 0 && r.top + r.height <= viewportHeight * 0.35) {
          titlebarHeight = Math.round(r.top + r.height);
          break;
        }
      }

      if (titlebarHeight === 0) {
        for (const bodyEl of this.doc.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
          if (bodyEl.closest(OWNED)) continue;
          if (!this.isVisibleInTree(bodyEl)) continue;
          const r = safeRect(bodyEl);
          if (r && r.top > 0 && r.top <= viewportHeight * 0.35) {
            titlebarHeight = Math.round(r.top);
            break;
          }
        }
      }

      if (titlebarHeight === 0) {
        const titleBarSlot = this.getSlot('titleBar');
        if (titleBarSlot && this.isVisibleInTree(titleBarSlot)) {
          const r = safeRect(titleBarSlot);
          if (r && r.height > 0 && r.top + r.height <= viewportHeight * 0.35) {
            titlebarHeight = Math.round(r.top + r.height);
          }
        }
      }

      // 3. Measure native Region B inner corner fillet radius (`--card-radius`, default 12px).
      let innerCornerRadius = 12;
      const insetShell = this.doc.querySelector<HTMLElement>(INSET_SHELL_SEL);
      if (insetShell && !insetShell.closest(OWNED)) {
        const st = this.safeComputedStyle(insetShell);
        const cardRadius = parsePxValue(st?.getPropertyValue('--card-radius'));
        if (cardRadius !== null && cardRadius >= 0 && cardRadius <= 32) {
          innerCornerRadius = Number(cardRadius.toFixed(2));
        }
      } else {
        const mainBody = this.doc.querySelector<HTMLElement>(MAIN_BODY_SEL);
        if (mainBody && !mainBody.closest(OWNED)) {
          const st = this.safeComputedStyle(mainBody);
          const br = parseFirstCornerPx(st?.borderTopLeftRadius);
          if (br !== null && br >= 0 && br <= 32) {
            innerCornerRadius = Number(br.toFixed(2));
          }
        }
      }

      return {
        viewportWidth: Math.round(viewportWidth),
        viewportHeight: Math.round(viewportHeight),
        sidebarWidth: Math.max(0, Math.min(Math.round(viewportWidth), sidebarWidth)),
        sidebarEdge,
        sidebarSettledClosed,
        titlebarHeight: Math.max(0, Math.min(Math.round(viewportHeight), titlebarHeight)),
        innerCornerRadius,
      };
    } catch {
      return null;
    }
  }

  /**
   * Collects the deterministic minimal set of host containers whose opaque backgrounds must be
   * cleared so Plane 0 (`#apogee-bg-stage`) and Plane 1 (`#apogee-region-a-glass`) shine cleanly
   * without scanning hundreds of DOM nodes.
   */
  collectCanvasBackdropClearTargets(surfaceRole: SurfaceRole = 'primary'): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const body = this.doc.body;
      const docEl = this.doc.documentElement;
      if (!body) return [];

      const isStructurallyProtected = (el: HTMLElement): boolean => {
        if (el === body || el === docEl) return true;
        if (el.closest(OWNED) !== null) return true;
        if (el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return true;
        if (el.closest(STAGE_PROTECTED_OVERLAY_SEL) !== null) {
          return true;
        }
        if (el.closest(GLASS_PROTECTED_SURFACE_SEL) !== null) {
          return true;
        }
        return false;
      };

      const isProtected = (el: HTMLElement): boolean =>
        isStructurallyProtected(el) || PROTECTED_CONTROL_TAGS.has(el.tagName);

      const addSafe = (el: HTMLElement | null | undefined) => {
        if (!el || isProtected(el)) return;
        out.add(el);
      };

      const addAncestorsToBody = (el: HTMLElement | null) => {
        let cur: HTMLElement | null = el;
        while (cur && cur !== body && cur !== docEl) {
          addSafe(cur);
          cur = cur.parentElement;
        }
      };

      if (surfaceRole === 'sub-panel') {
        for (const slotId of [...SWARM_SLOTS, 'shell', 'conversationViewport'] as const) {
          addAncestorsToBody(this.getSlot(slotId));
        }
        const swarmRoot = this.getSlot('swarmRoot');
        if (swarmRoot) {
          for (const child of Array.from(swarmRoot.children)) {
            if (!(child instanceof HTMLElement) || isProtected(child)) continue;
            const st = this.safeComputedStyle(child);
            if (isElementVisible(child, st) && isOpaqueOrNearOpaque(st)) {
              out.add(child);
            }
          }
        }
        return Array.from(out);
      }

      // 1. Primary static structural canvas & Region A chrome selectors
      for (const el of this.doc.querySelectorAll<HTMLElement>(CANVAS_BACKDROP_STATIC_SEL)) {
        if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) continue;
        addSafe(el);
      }

      // 1b. Non-absolute/non-fixed direct siblings inside active `.browser-hole-ancestor` (e.g. URL toolbar)
      for (const el of this.doc.querySelectorAll<HTMLElement>(BROWSER_HOLE_ANCESTOR_SIBLING_SEL)) {
        const inlinePos = el.style.position;
        if (inlinePos === 'absolute' || inlinePos === 'fixed') continue;
        const st = this.safeComputedStyle(el);
        if (st && (st.position === 'absolute' || st.position === 'fixed')) continue;
        addSafe(el);
      }

      // 2. Shell ancestor chain up to document.body (e.g. #root wrapper) + ALL multi-instance slots
      addAncestorsToBody(this.getSlot('shell'));
      addSafe(this.getSlot('sidebar'));
      for (const el of this.getAllSlots('titleBar')) addSafe(el);
      for (const el of this.getAllSlots('conversationViewport')) addSafe(el);
      for (const el of this.getAllSlots('auxiliaryBar')) addSafe(el);

      // 3. Sticky .bg-sidebar headers and [data-testid="project-header"] buttons/wrappers inside sidebar
      for (const el of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_BG_PATCH_SEL)) {
        if (isStructurallyProtected(el)) continue;
        if (
          PROTECTED_CONTROL_TAGS.has(el.tagName) &&
          !(el.tagName === 'BUTTON' && el.matches(PROJECT_HEADER_SEL))
        ) {
          continue;
        }
        if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL)) continue;
        out.add(el);
        const parent = el.parentElement;
        if (parent && !isProtected(parent)) {
          const pSt = this.safeComputedStyle(parent);
          const alreadyCleared = parent.getAttribute('data-apogee-stage-clear') === '1';
          if (isElementVisible(parent, pSt) && (alreadyCleared || isOpaqueOrNearOpaque(pSt))) {
            out.add(parent);
          }
        }
      }

      // 4. Floating top-right titlebar corner wrapper (`bg-[var(--shell-canvas)]` behind aux/maximize buttons)
      for (const btn of this.doc.querySelectorAll<HTMLElement>(TOP_RIGHT_ACTION_BTN_SEL)) {
        if (btn.closest(OWNED)) continue;
        let cur = btn.parentElement;
        for (let depth = 0; depth < 2 && cur; depth += 1) {
          if (cur === body || cur === docEl || cur.closest(OWNED)) break;
          if (!cur.matches('.agy-inset-shell,.agy-shell')) {
            addSafe(cur);
          }
          cur = cur.parentElement;
        }
      }

      // 5. Window controls reserve & custom-window-controls container (never the control <button>s themselves!)
      for (const el of this.doc.querySelectorAll<HTMLElement>(WINDOW_CONTROLS_CHROME_SEL)) {
        if (isProtected(el)) continue;
        out.add(el);
        for (const child of Array.from(el.children)) {
          if (!(child instanceof HTMLElement) || child.tagName === 'BUTTON' || isProtected(child)) {
            continue;
          }
          out.add(child);
        }
      }

      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Collects Region B outer border & inset-gap targets so Region B sits flush to the right & bottom
   * edges (`--card-gap: 0px`) with its native `0.5px` `--card-edge` hairline suppressed.
   */
  collectRegionBBorderTargets(): RegionBBorderTargets {
    const insetShells = new Set<HTMLElement>();
    const bodies = new Set<HTMLElement>();
    const sidePanelDividers = new Set<HTMLElement>();
    const terminalTopDividers = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(`${INSET_SHELL_SEL},${SHEET_SEL}`)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) insetShells.add(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(REGION_B_BODY_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) bodies.add(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(SPLIT_PANES_TERMINAL_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL) && bodies.has(el)) {
          terminalTopDividers.add(el);
        }
      }

      const hasLayout = this.hasActiveLayoutEngine();
      const hasVisibleMainBodyIn = (scope: ParentNode): boolean => {
        for (const mainEl of scope.querySelectorAll<HTMLElement>(MAIN_BODY_SEL)) {
          if (mainEl.getAttribute('data-main-content-body') === 'false') continue;
          if (mainEl.closest(OWNED) || mainEl.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
          if (!this.isVisibleInTree(mainEl)) continue;
          if (hasLayout) {
            const mr = safeRect(mainEl);
            if (!mr || mr.width < 8 || mr.height < 8) continue;
          }
          return true;
        }
        return false;
      };
      let docHasVisibleMainBody: boolean | null = null;

      for (const el of this.doc.querySelectorAll<HTMLElement>(SIDE_PANEL_BODY_SEL)) {
        if (el.getAttribute('data-side-panel-body') === 'false') continue;
        if (el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        if (!this.isVisibleInTree(el)) continue;
        if (hasLayout) {
          const sr = safeRect(el);
          if (!sr || sr.width < 8 || sr.height < 8) continue;
        }
        const sheet = el.closest(SHEET_SEL);
        if (sheet) {
          const maxAttr = sheet.getAttribute('data-side-panel-maximized');
          if (sheet.hasAttribute('data-side-panel-maximized') && maxAttr !== 'false') {
            continue;
          }
          if (sheet.hasAttribute('data-side-panel-docked')) {
            const dockedAttr = sheet.getAttribute('data-side-panel-docked');
            if (dockedAttr === 'false') {
              continue;
            }
          } else if (!hasVisibleMainBodyIn(sheet)) {
            continue;
          }
        } else {
          if (docHasVisibleMainBody === null) {
            docHasVisibleMainBody = hasVisibleMainBodyIn(this.doc);
          }
          if (!docHasVisibleMainBody) {
            continue;
          }
        }
        sidePanelDividers.add(el);
      }
    } catch {
      // Ignore DOM query errors on detached docs.
    }
    return {
      insetShells: Array.from(insetShells),
      bodies: Array.from(bodies),
      sidePanelDividers: Array.from(sidePanelDividers),
      terminalTopDividers: Array.from(terminalTopDividers),
    };
  }

  /**
   * Collects conversation scroll containers (`conversation-view`, `autoscroll-viewport`) whose
   * Tailwind `isolation: isolate` creates Chromium Backdrop Roots blocking User Message Bubbles
   * from refracting Plane 0 (`#apogee-bg-stage`).
   */
  collectBackdropUnlockScrollers(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(BACKDROP_UNLOCK_SCROLLER_SEL)) {
        if (!el.closest(OWNED)) out.add(el);
      }
    } catch {
      // Ignore query failures.
    }
    return Array.from(out);
  }

  /**
   * Collects scrolling conversation viewports (`[data-testid="autoscroll-viewport"]`) whose
   * native top-edge `mask-image` was cleared by `[data-apogee-backdrop-unlock="1"]` so
   * `theme-optics` can restore a Backdrop-Root-free 28px top fade strictly on straddling
   * leaf content blocks without blinding User Message Bubble Soft Glass refraction.
   */
  collectConversationTopFadeViewports(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(CONVERSATION_TOP_FADE_VIEWPORT_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        out.add(el);
      }
    } catch {
      // Ignore query failures.
    }
    return Array.from(out);
  }

  /**
   * Collects cleared Tailwind `.bg-background` / `.bg-sidebar` utility strips (such as the
   * `Forked from` banner with `transition-colors`) whose `background-color` transition must be
   * excluded so React's synchronous `useLayoutEffect` style recalc cannot trigger a 150ms
   * black-to-transparent fade when switching conversations.
   */
  collectStageNoBgTransitionTargets(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    const body = this.doc.body;
    const docEl = this.doc.documentElement;
    if (!body) return [];
    const isProtected = (el: HTMLElement): boolean => {
      if (el === body || el === docEl) return true;
      if (el.closest(OWNED) !== null) return true;
      if (el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return true;
      if (el.closest(STAGE_PROTECTED_OVERLAY_SEL) !== null) return true;
      if (el.closest(GLASS_PROTECTED_SURFACE_SEL) !== null) {
        return true;
      }
      if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL) !== null) return true;
      if (
        PROTECTED_CONTROL_TAGS.has(el.tagName) &&
        !(el.tagName === 'BUTTON' && el.matches(PROJECT_HEADER_SEL))
      ) {
        return true;
      }
      return false;
    };
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(STAGE_BG_UTILITY_SEL)) {
        if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) continue;
        if (!isProtected(el)) out.add(el);
      }
    } catch {
      // Ignore query failures.
    }
    return Array.from(out);
  }

  /**
   * Zero-reflow synchronous microtask collector for newly mounted host structural containers
   * (conversation switch, Forked banner, sidecar-iframe-slot, subagent panels, composers).
   * Calls ZERO `getComputedStyle` or `getBoundingClientRect` so `theme-optics` can stamp
   * transparentization attributes strictly BEFORE Chromium's First Paint (eliminating black
   * flashes and 150ms `transition-colors` black-to-transparent fades).
   */
  collectImmediateStageFastTargets(
    records: readonly MutationRecord[]
  ): ImmediateStageFastTargets {
    const stageClear = new Set<HTMLElement>();
    const noBgTransition = new Set<HTMLElement>();
    const backdropUnlock = new Set<HTMLElement>();
    const convViewports = new Set<HTMLElement>();
    const regionBBodies = new Set<HTMLElement>();
    const composerOuters = new Set<HTMLElement>();
    const composerSnows = new Set<HTMLElement>();
    const composerSnowDismisses = new Set<HTMLElement>();
    const composerFrosts = new Set<HTMLElement>();
    const floatingPresences = new Set<HTMLElement>();
    const reviewStickyWraps = new Set<HTMLElement>();
    const reviewStickyHeaders = new Set<HTMLElement>();
    const reviewStickyInners = new Set<HTMLElement>();
    const toolbarClears = new Set<HTMLElement>();
    const floatingWells = new Set<HTMLElement>();
    const stickyBanners = new Set<HTMLElement>();
    const toggleGroups = new Set<HTMLElement>();

    const body = this.doc.body;
    const docEl = this.doc.documentElement;
    if (!body) {
      return {
        stageClear: [],
        noBgTransition: [],
        backdropUnlock: [],
        convViewports: [],
        regionBBodies: [],
        composerOuters: [],
      };
    }

    const isStructurallyProtected = (el: HTMLElement): boolean => {
      if (el === body || el === docEl) return true;
      if (el.closest(OWNED) !== null) return true;
      if (el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return true;
      if (el.closest(STAGE_PROTECTED_OVERLAY_SEL) !== null) return true;
      if (el.closest(GLASS_PROTECTED_SURFACE_SEL) !== null) {
        return true;
      }
      return false;
    };

    const inspectElement = (root: HTMLElement) => {
      if (!root.isConnected || root.closest(OWNED) !== null) return;
      if (root.closest(BROWSER_HOLE_ACTIVE_SEL) !== null) return;

      const addToggleGroup = (el: HTMLElement) => {
        if (
          el.closest(OWNED) !== null ||
          el.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
          el.closest('.settings-modal-container') !== null
        ) {
          return;
        }
        toggleGroups.add(el);
      };
      if (root.matches(TOGGLE_GROUP_SEL)) addToggleGroup(root);
      for (const el of root.querySelectorAll<HTMLElement>(TOGGLE_GROUP_SEL)) {
        addToggleGroup(el);
      }

      if (this.isStreamingTextMutationTarget(root)) return;

      if (root.matches(TOOLBAR_CLEAR_SEL)) toolbarClears.add(root);
      for (const el of root.querySelectorAll<HTMLElement>(TOOLBAR_CLEAR_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) toolbarClears.add(el);
      }
      if (root.matches(MEDIA_ZOOM_CONTROLS_SEL)) floatingWells.add(root);
      for (const el of root.querySelectorAll<HTMLElement>(MEDIA_ZOOM_CONTROLS_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) floatingWells.add(el);
      }
      if (root.matches(FILE_VIEWER_RECONNECTING_BANNER_SEL)) stickyBanners.add(root);
      for (const el of root.querySelectorAll<HTMLElement>(FILE_VIEWER_RECONNECTING_BANNER_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) stickyBanners.add(el);
      }

      const addStaticClear = (el: HTMLElement) => {
        if (el.closest(SIDE_PANEL_STICKY_PROTECTED_SEL) !== null) return;
        if (!isStructurallyProtected(el) && !PROTECTED_CONTROL_TAGS.has(el.tagName)) {
          stageClear.add(el);
          if (el.matches(STAGE_BG_UTILITY_SEL)) {
            noBgTransition.add(el);
          }
        }
      };

      const addSidePanelSticky = (header: HTMLElement) => {
        if (
          header.closest(OWNED) !== null ||
          header.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
          header.matches(FILE_VIEWER_RECONNECTING_BANNER_SEL) ||
          header.closest(FILE_VIEWER_RECONNECTING_BANNER_SEL) !== null
        ) {
          return;
        }
        const parent = header.parentElement;
        const hasStickyParent =
          parent !== null &&
          parent !== body &&
          parent !== docEl &&
          parent.closest(OWNED) === null &&
          (parent.style.position === 'sticky' || parent.classList.contains('sticky'));
        if (hasStickyParent && parent) {
          reviewStickyWraps.add(parent);
          reviewStickyHeaders.add(header);
          for (const child of Array.from(header.children)) {
            if (
              child instanceof HTMLElement &&
              child.classList.contains('bg-background') &&
              child.closest(OWNED) === null
            ) {
              reviewStickyInners.add(child);
            }
          }
        } else if (
          header.firstElementChild instanceof HTMLElement &&
          header.firstElementChild.closest(OWNED) === null
        ) {
          reviewStickyWraps.add(header);
          reviewStickyHeaders.add(header.firstElementChild);
        } else {
          reviewStickyHeaders.add(header);
        }
      };

      const addBrowserHoleSibling = (el: HTMLElement) => {
        const inlinePos = el.style.position;
        if (inlinePos === 'absolute' || inlinePos === 'fixed') return;
        addStaticClear(el);
      };

      const addSidebarPatch = (el: HTMLElement) => {
        if (isStructurallyProtected(el)) return;
        if (
          PROTECTED_CONTROL_TAGS.has(el.tagName) &&
          !(el.tagName === 'BUTTON' && el.matches(PROJECT_HEADER_SEL))
        ) {
          return;
        }
        if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL) !== null) return;
        stageClear.add(el);
        noBgTransition.add(el);
      };

      const inSidePanelBody = root.closest(SIDE_PANEL_BODY_SEL) !== null;
      const inAuxSplit = root.closest(AUX_SPLIT_SEL) !== null;

      if (root.matches(CANVAS_BACKDROP_STATIC_SEL)) addStaticClear(root);
      for (const el of root.querySelectorAll<HTMLElement>(CANVAS_BACKDROP_STATIC_SEL)) {
        addStaticClear(el);
      }
      // Scoped ancestor-independent checks when `root` is mounted inside an existing `aux-pane-split`
      // or `[data-side-panel-body]` (where `root.querySelectorAll('ancestor descendant')` would miss).
      if (inAuxSplit) {
        if (
          root.classList.contains('browser-hole-ancestor') &&
          root.parentElement?.hasAttribute('data-split-sized')
        ) {
          addStaticClear(root);
        }
        if (root.hasAttribute('data-split-sized')) {
          for (const child of Array.from(root.children)) {
            if (child instanceof HTMLElement && child.classList.contains('browser-hole-ancestor')) {
              addStaticClear(child);
            }
          }
        }
        for (const sized of root.querySelectorAll<HTMLElement>('[data-split-sized]')) {
          for (const child of Array.from(sized.children)) {
            if (child instanceof HTMLElement && child.classList.contains('browser-hole-ancestor')) {
              addStaticClear(child);
            }
          }
        }
      }
      if (inSidePanelBody) {
        if (root.classList.contains('bg-background')) addStaticClear(root);
        for (const el of root.querySelectorAll<HTMLElement>('.bg-background')) {
          addStaticClear(el);
        }
      }

      if (root.matches(BROWSER_HOLE_ANCESTOR_SIBLING_SEL)) addBrowserHoleSibling(root);
      for (const el of root.querySelectorAll<HTMLElement>(BROWSER_HOLE_ANCESTOR_SIBLING_SEL)) {
        addBrowserHoleSibling(el);
      }

      if (root.matches(SIDEBAR_BG_PATCH_SEL)) addSidebarPatch(root);
      for (const el of root.querySelectorAll<HTMLElement>(SIDEBAR_BG_PATCH_SEL)) {
        addSidebarPatch(el);
      }

      if (root.matches(BACKDROP_UNLOCK_SCROLLER_SEL) && !root.closest(BROWSER_HOLE_ACTIVE_SEL)) {
        backdropUnlock.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(BACKDROP_UNLOCK_SCROLLER_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) backdropUnlock.add(el);
      }

      if (root.matches(CONVERSATION_TOP_FADE_VIEWPORT_SEL) && !root.closest(BROWSER_HOLE_ACTIVE_SEL)) {
        convViewports.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(CONVERSATION_TOP_FADE_VIEWPORT_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) convViewports.add(el);
      }

      if (root.matches(REGION_B_BODY_SEL) && !root.closest(BROWSER_HOLE_ACTIVE_SEL)) {
        regionBBodies.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(REGION_B_BODY_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) regionBBodies.add(el);
      }

      if (
        root.matches(COMPOSER_OUTER_SEL) &&
        !root.closest(BROWSER_HOLE_ACTIVE_SEL) &&
        !root.matches(COMPOSER_FLOATING_WRAPPER_SEL) &&
        root.closest(COMPOSER_FLOATING_WRAPPER_SEL) === null
      ) {
        composerOuters.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(COMPOSER_OUTER_SEL)) {
        if (
          !el.closest(OWNED) &&
          !el.closest(BROWSER_HOLE_ACTIVE_SEL) &&
          !el.matches(COMPOSER_FLOATING_WRAPPER_SEL) &&
          el.closest(COMPOSER_FLOATING_WRAPPER_SEL) === null
        ) {
          composerOuters.add(el);
        }
      }

      const isEligibleComposerAccessory = (el: HTMLElement): boolean =>
        !el.closest(OWNED) &&
        !el.closest(BROWSER_HOLE_ACTIVE_SEL) &&
        !el.matches(COMPOSER_FLOATING_ANY_SEL) &&
        el.closest(COMPOSER_FLOATING_ANY_SEL) === null;

      if (root.matches(COMPOSER_SNOW_SEL) && isEligibleComposerAccessory(root)) {
        composerSnows.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(COMPOSER_SNOW_SEL)) {
        if (isEligibleComposerAccessory(el)) {
          composerSnows.add(el);
        }
      }

      if (root.matches(COMPOSER_SNOW_DISMISS_SEL) && isEligibleComposerAccessory(root)) {
        composerSnowDismisses.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(COMPOSER_SNOW_DISMISS_SEL)) {
        if (isEligibleComposerAccessory(el)) {
          composerSnowDismisses.add(el);
        }
      }

      if (root.matches(COMPOSER_FROST_SEL) && isEligibleComposerAccessory(root)) {
        composerFrosts.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(COMPOSER_FROST_SEL)) {
        if (isEligibleComposerAccessory(el)) {
          composerFrosts.add(el);
        }
      }

      if (root.matches(COMPOSER_FLOATING_PRESENCE_SEL) && !root.closest(BROWSER_HOLE_ACTIVE_SEL)) {
        floatingPresences.add(root);
      }
      for (const el of root.querySelectorAll<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL)) {
        if (!el.closest(OWNED) && !el.closest(BROWSER_HOLE_ACTIVE_SEL)) {
          floatingPresences.add(el);
        }
      }

      if (inSidePanelBody) {
        if (root.matches(SIDE_PANEL_STICKY_HEADER_LOCAL_SEL)) addSidePanelSticky(root);
        for (const el of root.querySelectorAll<HTMLElement>(SIDE_PANEL_STICKY_HEADER_LOCAL_SEL)) {
          addSidePanelSticky(el);
        }
      } else {
        if (root.matches(SIDE_PANEL_STICKY_HEADER_SEL)) addSidePanelSticky(root);
        for (const el of root.querySelectorAll<HTMLElement>(SIDE_PANEL_STICKY_HEADER_SEL)) {
          addSidePanelSticky(el);
        }
      }
    };

    try {
      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        if (rec.type === 'childList') {
          for (let j = 0; j < rec.addedNodes.length; j += 1) {
            const node = rec.addedNodes[j];
            if (node instanceof HTMLElement) {
              inspectElement(node);
            }
          }
        } else if (rec.type === 'attributes' && rec.target instanceof HTMLElement) {
          if (rec.target.isConnected && !rec.target.closest(OWNED)) {
            if (
              rec.attributeName === 'data-has-browser-hole' ||
              rec.attributeName === 'data-browser-hole' ||
              rec.attributeName === 'data-split-sized' ||
              rec.target.hasAttribute('data-split-sized')
            ) {
              inspectElement(rec.target);
            } else if (
              rec.target.matches(CANVAS_BACKDROP_STATIC_SEL) ||
              rec.target.matches(BROWSER_HOLE_ANCESTOR_SIBLING_SEL) ||
              rec.target.matches(REGION_B_BODY_SEL)
            ) {
              inspectElement(rec.target);
            }
          }
        }
      }
    } catch {
      // Ignore DOM query errors on detached subtrees.
    }

    return {
      stageClear: Array.from(stageClear),
      noBgTransition: Array.from(noBgTransition),
      backdropUnlock: Array.from(backdropUnlock),
      convViewports: Array.from(convViewports),
      regionBBodies: Array.from(regionBBodies),
      composerOuters: Array.from(composerOuters),
      ...(composerSnows.size > 0 ? { composerSnows: Array.from(composerSnows) } : {}),
      ...(composerSnowDismisses.size > 0
        ? { composerSnowDismisses: Array.from(composerSnowDismisses) }
        : {}),
      ...(composerFrosts.size > 0 ? { composerFrosts: Array.from(composerFrosts) } : {}),
      ...(floatingPresences.size > 0
        ? { floatingPresences: Array.from(floatingPresences) }
        : {}),
      ...(reviewStickyWraps.size > 0
        ? { reviewStickyWraps: Array.from(reviewStickyWraps) }
        : {}),
      ...(reviewStickyHeaders.size > 0
        ? { reviewStickyHeaders: Array.from(reviewStickyHeaders) }
        : {}),
      ...(reviewStickyInners.size > 0
        ? { reviewStickyInners: Array.from(reviewStickyInners) }
        : {}),
      ...(toolbarClears.size > 0 ? { toolbarClears: Array.from(toolbarClears) } : {}),
      ...(floatingWells.size > 0 ? { floatingWells: Array.from(floatingWells) } : {}),
      ...(stickyBanners.size > 0 ? { stickyBanners: Array.from(stickyBanners) } : {}),
      ...(toggleGroups.size > 0 ? { toggleGroups: Array.from(toggleGroups) } : {}),
    };
  }

  /**
   * Collects inline code-block chrome (`headers` inside accepted conversation code blocks,
   * rejected `nestedSurfaces` rendered inside another Soft Glass host such as a markdown preview
   * or user bubble, and `[data-slot="toggle-group"]` segmented pills over Stage/Soft Glass).
   */
  collectCodeBlockChrome(): CodeBlockChromeTargets {
    const headers = new Set<HTMLElement>();
    const nestedSurfaces = new Set<HTMLElement>();
    const toggleGroups = new Set<HTMLElement>();
    try {
      for (const block of this.doc.querySelectorAll<HTMLElement>(CODE_BLOCK_SURFACE_SEL)) {
        if (!block.isConnected || block.closest(OWNED) || block.closest(BROWSER_HOLE_ACTIVE_SEL)) {
          continue;
        }
        const insideOtherGlass = block.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null;
        if (insideOtherGlass) {
          nestedSurfaces.add(block);
          continue;
        }
        if (
          block.closest(CONVERSATION_TOP_FADE_VIEWPORT_SEL) === null ||
          block.closest(SIDE_PANEL_BODY_SEL) !== null ||
          block.closest(CODE_BLOCK_EXCLUDED_ANCESTOR_SEL) !== null
        ) {
          continue;
        }
        for (const child of Array.from(block.children)) {
          if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
          if (
            child.tagName === 'DIV' &&
            (child.classList.contains('border-b') ||
              child.classList.contains('rounded-t') ||
              child.querySelector(TOGGLE_GROUP_SEL) !== null)
          ) {
            headers.add(child);
            break;
          }
        }
      }

      for (const tg of this.doc.querySelectorAll<HTMLElement>(TOGGLE_GROUP_SEL)) {
        if (
          !tg.isConnected ||
          tg.closest(OWNED) !== null ||
          tg.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
          tg.closest('.settings-modal-container') !== null
        ) {
          continue;
        }
        toggleGroups.add(tg);
      }
    } catch {
      // Ignore query failures.
    }
    return {
      headers: Array.from(headers),
      nestedSurfaces: Array.from(nestedSurfaces),
      toggleGroups: Array.from(toggleGroups),
    };
  }

  /**
   * Collects viewer toolbars, floating zoom wells, and sticky reconnecting banners whose opaque
   * Tailwind opacity-modifier (`bg-background/95`, `bg-muted/80`, `bg-card`, sticky `bg-background`)
   * surfaces must harmonize cleanly with Plane 0 while preserving safe exclusions.
   */
  collectViewerChromeTargets(): ViewerChromeTargets {
    const toolbarClears = new Set<HTMLElement>();
    const floatingWells = new Set<HTMLElement>();
    const stickyBanners = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(TOOLBAR_CLEAR_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        toolbarClears.add(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(MEDIA_ZOOM_CONTROLS_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        floatingWells.add(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(FILE_VIEWER_RECONNECTING_BANNER_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        stickyBanners.add(el);
      }
    } catch {
      // Ignore query failures.
    }
    return {
      toolbarClears: Array.from(toolbarClears),
      floatingWells: Array.from(floatingWells),
      stickyBanners: Array.from(stickyBanners),
    };
  }

  /**
   * Collects decorative bottom/top empty gradient scrim overlays inside ALL conversation &
   * side-panel columns (main conversation, subagent panes, tiling panes) so solid dark fade
   * bands do not smear across Plane 0 wallpaper above flattened composers.
   */
  collectStageScrimOverlays(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const roots = new Set<HTMLElement>();
      for (const vp of this.getAllSlots('conversationViewport')) {
        if (!vp.closest(OWNED)) roots.add(vp);
      }
      for (const bodyEl of this.doc.querySelectorAll<HTMLElement>(
        `${MAIN_BODY_SEL},${SIDE_PANEL_BODY_SEL},${TILING_PANE_SEL}`
      )) {
        if (!bodyEl.closest(OWNED)) roots.add(bodyEl);
      }
      if (roots.size === 0) return [];

      const modalLayer = this.getSlot('modalLayer');
      const isPrunedSubtree = (el: HTMLElement): boolean =>
        el === modalLayer ||
        el.matches(OWNED) ||
        el.matches(BROWSER_HOLE_ACTIVE_SEL) ||
        el.matches(COMPOSER_OUTER_SEL) ||
        el.matches(MODAL_OCCLUDER_SEL) ||
        el.matches(SCRIM_PROTECTED_ANCESTOR_SEL) ||
        el.matches(PROTECTED_SEL) ||
        el.matches(GLASS_PROTECTED_SURFACE_SEL);

      for (const root of roots) {
        if (
          root.closest(OWNED) !== null ||
          root.closest(BROWSER_HOLE_ACTIVE_SEL) !== null ||
          root.closest(COMPOSER_OUTER_SEL) !== null ||
          root.closest(MODAL_OCCLUDER_SEL) !== null ||
          (modalLayer && (root === modalLayer || modalLayer.contains(root))) ||
          root.closest(SCRIM_PROTECTED_ANCESTOR_SEL) !== null ||
          root.closest(PROTECTED_SEL) !== null ||
          root.closest(GLASS_PROTECTED_SURFACE_SEL) !== null
        ) {
          continue;
        }
        const rootRect = safeRect(root);
        // Iterative subtree-pruning DFS skips entire code/diff/editor/markdown/composer/modal
        // subtrees in O(1) instead of scanning thousands of syntax-highlighted spans.
        const stack: HTMLElement[] = [];
        for (let i = root.children.length - 1; i >= 0; i -= 1) {
          const child = root.children[i];
          if (child instanceof HTMLElement) stack.push(child);
        }
        while (stack.length > 0) {
          const el = stack.pop()!;
          if (isPrunedSubtree(el)) continue;

          if (el.children.length > 0) {
            for (let i = el.children.length - 1; i >= 0; i -= 1) {
              const child = el.children[i];
              if (child instanceof HTMLElement) stack.push(child);
            }
            continue;
          }

          if (el.tagName !== 'DIV' && el.tagName !== 'SPAN') continue;
          if (el.textContent && el.textContent.trim().length > 0) continue;

          const style = this.safeComputedStyle(el);
          if (!isElementVisible(el, style) || !style) continue;
          if (style.pointerEvents !== 'none') continue;
          if (style.position !== 'absolute' && style.position !== 'sticky') continue;

          const alreadyCleared = el.getAttribute('data-apogee-scrim-clear') === '1';
          const hasGradient =
            style.backgroundImage.includes('gradient') ||
            el.style.backgroundImage.includes('gradient');
          if (!alreadyCleared && !hasGradient) continue;

          if (rootRect) {
            const rect = safeRect(el);
            if (!rect) continue;
            if (rect.width < rootRect.width * 0.4 || rect.height < 8 || rect.height > 140) continue;
          }
          out.add(el);
        }
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Resolves ALL visible Prompt Composer instances in the document (main conversation,
   * side-panel Subagent views, tiling panes, and maximized-pane floating composers)
   * without mutating DOM or leaking scoped overlays across sibling composers.
   */
  collectComposerParts(): ComposerParts[] {
    const results: ComposerParts[] = [];
    const seenOuters = new Set<HTMLElement>();
    const seenCards = new Set<HTMLElement>();

    const buildParts = (outer: HTMLElement | null, card: HTMLElement | null): ComposerParts => {
      const searchRoot: ParentNode | null = outer ?? card;
      let deviceProjectBar: HTMLElement | null = null;
      if (searchRoot) {
        for (const bar of searchRoot.querySelectorAll<HTMLElement>(COMPOSER_CONTEXT_BAR_SEL)) {
          if (!bar.closest(OWNED)) {
            deviceProjectBar = bar;
            break;
          }
        }
      }

      let deviceProjectWrapper: HTMLElement | null = null;
      if (deviceProjectBar && outer && outer.contains(deviceProjectBar)) {
        let cur: HTMLElement | null = deviceProjectBar;
        while (cur && cur.parentElement && cur.parentElement !== outer) {
          cur = cur.parentElement;
        }
        deviceProjectWrapper = cur;
      } else if (deviceProjectBar) {
        deviceProjectWrapper = deviceProjectBar;
      }

      let deviceProjectBarVisible = false;
      if (deviceProjectBar && this.isVisibleInTree(deviceProjectBar)) {
        const wrapperStyle = this.safeComputedStyle(deviceProjectWrapper);
        const gridRows = wrapperStyle?.gridTemplateRows?.trim() ?? '';
        const collapsedByGrid = gridRows === '0px' || gridRows === '0fr';
        if (!collapsedByGrid) {
          const barRect = safeRect(deviceProjectBar);
          const wrapperRect = deviceProjectWrapper ? safeRect(deviceProjectWrapper) : barRect;
          if (barRect && barRect.width >= 24 && barRect.height >= 12) {
            if (!wrapperRect || wrapperRect.height >= 12) {
              deviceProjectBarVisible = true;
            }
          }
        }
      }

      let snowOverlay: HTMLElement | null = null;
      if (searchRoot) {
        for (const snow of searchRoot.querySelectorAll<HTMLElement>(COMPOSER_SNOW_SEL)) {
          if (!snow.closest(OWNED)) {
            snowOverlay = snow;
            break;
          }
        }
      }

      let snowDismissButton: HTMLElement | null = null;
      const dismissSearchRoots: ParentNode[] = [];
      if (snowOverlay) dismissSearchRoots.push(snowOverlay);
      if (searchRoot && searchRoot !== snowOverlay) dismissSearchRoots.push(searchRoot);
      for (const root of dismissSearchRoots) {
        for (const btn of root.querySelectorAll<HTMLElement>(COMPOSER_SNOW_DISMISS_SEL)) {
          if (!btn.closest(OWNED) && !btn.closest(BROWSER_HOLE_ACTIVE_SEL)) {
            snowDismissButton = btn;
            break;
          }
        }
        if (snowDismissButton) break;
      }

      let frostOverlay: HTMLElement | null = null;
      const frostRoot: ParentNode | null = card ?? searchRoot;
      if (frostRoot) {
        for (const frost of frostRoot.querySelectorAll<HTMLElement>(COMPOSER_FROST_SEL)) {
          if (!frost.closest(OWNED)) {
            frostOverlay = frost;
            break;
          }
        }
      }

      const isFloatingPill = Boolean(
        outer &&
          (outer.matches(COMPOSER_FLOATING_PILL_SEL) ||
            outer.getAttribute('data-mode') === 'collapsed')
      );
      const floatingWrapper = outer?.closest<HTMLElement>(COMPOSER_FLOATING_WRAPPER_SEL) ?? null;
      const isFloatingWrapperValid = Boolean(
        floatingWrapper &&
          !floatingWrapper.closest(OWNED) &&
          !floatingWrapper.closest(BROWSER_HOLE_ACTIVE_SEL)
      );
      const floatingShelfRaw =
        outer?.querySelector<HTMLElement>(COMPOSER_FLOATING_SHELF_SEL) ?? null;
      const floatingShelf =
        floatingShelfRaw && !floatingShelfRaw.closest(OWNED) ? floatingShelfRaw : null;
      const floatingPresenceRaw =
        (isFloatingWrapperValid ? floatingWrapper : outer)?.closest<HTMLElement>(
          COMPOSER_FLOATING_PRESENCE_SEL
        ) ?? null;
      const floatingPresence =
        floatingPresenceRaw &&
        !floatingPresenceRaw.closest(OWNED) &&
        !floatingPresenceRaw.closest(BROWSER_HOLE_ACTIVE_SEL)
          ? floatingPresenceRaw
          : null;
      const floatingShell = Boolean(
        outer && (floatingShelf !== null || isFloatingWrapperValid)
      );

      return {
        outer,
        card,
        deviceProjectWrapper,
        deviceProjectBar,
        deviceProjectBarVisible,
        snowOverlay,
        ...(snowDismissButton ? { snowDismissButton } : {}),
        frostOverlay,
        isFloatingPill,
        ...(floatingShell ? { floatingShell: true } : {}),
        ...(floatingShelf ? { floatingShelf } : {}),
        ...(floatingPresence ? { floatingPresence } : {}),
      };
    };

    const allowFloatingPresenceOpacity = (el: HTMLElement): boolean => {
      const presence = el.closest<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL);
      return Boolean(
        presence &&
          !presence.closest(OWNED) &&
          (presence.getAttribute('data-visible') === 'true' ||
            presence.hasAttribute('data-apogee-floating-presence'))
      );
    };

    try {
      for (const candidate of this.doc.querySelectorAll<HTMLElement>(COMPOSER_CARD_SEL)) {
        if (
          candidate.closest(OWNED) ||
          candidate.closest(BROWSER_HOLE_ACTIVE_SEL) ||
          seenCards.has(candidate)
        ) {
          continue;
        }
        const allowAnimatingAnc = allowFloatingPresenceOpacity(candidate);
        if (!this.isVisibleInTree(candidate, 5, false, allowAnimatingAnc)) continue;
        seenCards.add(candidate);
        const closestOuter = candidate.closest<HTMLElement>(COMPOSER_OUTER_SEL);
        const outer =
          closestOuter &&
          !closestOuter.closest(OWNED) &&
          !closestOuter.closest(BROWSER_HOLE_ACTIVE_SEL)
            ? closestOuter
            : null;
        if (outer) seenOuters.add(outer);
        results.push(buildParts(outer, candidate));
      }

      for (const candidate of this.doc.querySelectorAll<HTMLElement>(COMPOSER_OUTER_SEL)) {
        if (
          candidate.closest(OWNED) ||
          candidate.closest(BROWSER_HOLE_ACTIVE_SEL) ||
          seenOuters.has(candidate)
        ) {
          continue;
        }
        const allowAnimatingAnc = allowFloatingPresenceOpacity(candidate);
        if (!this.isVisibleInTree(candidate, 5, false, allowAnimatingAnc)) continue;
        seenOuters.add(candidate);
        results.push(buildParts(candidate, null));
      }
    } catch {
      // Ignore query failures on detached documents.
    }

    return results;
  }

  /**
   * Resolves the primary Prompt Composer's structural parts (compatibility shim over
   * `collectComposerParts()`).
   */
  getComposerParts(): ComposerParts {
    const first = this.collectComposerParts()[0];
    if (first) return first;
    return {
      outer: null,
      card: null,
      deviceProjectWrapper: null,
      deviceProjectBar: null,
      deviceProjectBarVisible: false,
      snowOverlay: null,
      frostOverlay: null,
      isFloatingPill: false,
    };
  }

  /**
   * Collects all Plane-2 Soft Glass target surfaces with strict structural non-nesting.
   * Every Plane-2 surface uses `leaf-plate` so both the SVG `backdrop-filter` glass plate (`z-index: -2`)
   * and the local under-content point-light canvas (`z-index: -1`) sit strictly behind native UI text,
   * icons, carets, and upper host controls while obeying Chromium's native DOM stacking order:
   * - `'composer'` (`.surface-composer-card`)
   * - `'composer-context-bar'` (standalone visible Device/Project pill)
   * - `'user-bubble'` (`[data-testid="user-message-bubble"]`)
   * - `'overview'` (mutually exclusive outer host on `data-layout="single"` OR inner cards on `cards`)
   * - `'menu'` (Model Picker, DOM-child Level-2/Level-3 submenus, Permissions menu)
   * - `'popover'` (Context Viewer popup)
   */
  collectSoftGlassTargets(surfaceRole: SurfaceRole = 'primary'): SoftGlassTargetDescriptor[] {
    const out: SoftGlassTargetDescriptor[] = [];
    const seen = new Set<HTMLElement>();
    const hasLayout = this.hasActiveLayoutEngine();

    const canAccept = (
      el: HTMLElement,
      requireNonZeroRect: boolean,
      allowSelfZeroOpacity = false,
      allowAnimatingAncestorZeroOpacity = false
    ): BoxRect | null | false => {
      if (seen.has(el) || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) return false;
      if (!this.isVisibleInTree(el, 5, allowSelfZeroOpacity, allowAnimatingAncestorZeroOpacity)) {
        return false;
      }
      const rect = safeRect(el);
      if ((requireNonZeroRect || hasLayout) && (!rect || rect.width < 8 || rect.height < 8)) {
        return false;
      }
      return rect;
    };

    if (surfaceRole === 'sub-panel') {
      try {
        const isInsideAccepted = (el: HTMLElement): boolean => {
          let cur = el.parentElement;
          while (cur) {
            if (seen.has(cur)) return true;
            cur = cur.parentElement;
          }
          return false;
        };

        // 1. Bounded Swarm Overview / Graph detail / Modal / Toast cards (NEVER unbounded .feed .msg or .o2-mrow!)
        let threadFallbackIdx = 0;
        for (const card of this.doc.querySelectorAll<HTMLElement>(SWARM_CARD_SEL)) {
          const isTopOverlay =
            card.classList.contains('gif-modal-card') || card.classList.contains('toast');
          if (!isTopOverlay && !card.closest(SWARM_BOARD_SEL)) continue;
          if (card.closest('.feed .msg, .o2-mrow')) continue;
          if (isInsideAccepted(card)) continue;
          const rect = canAccept(card, false, false, true);
          if (rect === false) continue;

          let smoothHeightKey: string | undefined;
          let disableSmoothHeight = true;
          if (card.classList.contains('o2-prog')) {
            smoothHeightKey = 'o2-prog';
            disableSmoothHeight = false;
          } else if (card.classList.contains('o2-th')) {
            const tidAttr = card.querySelector<HTMLElement>('[data-o2t]')?.getAttribute('data-o2t')?.trim();
            smoothHeightKey = tidAttr ? `o2-th:${tidAttr}` : `o2-th:#${threadFallbackIdx}`;
            threadFallbackIdx += 1;
            disableSmoothHeight = false;
          } else if (card.classList.contains('o2-run')) {
            smoothHeightKey = 'o2-run';
            disableSmoothHeight = false;
          } else if (card.classList.contains('hv-card')) {
            smoothHeightKey = 'hv-card';
            disableSmoothHeight = false;
          }

          const fallbackRadius =
            card.classList.contains('o2-goal') ||
            card.classList.contains('o2-run') ||
            card.classList.contains('o2-reel') ||
            card.classList.contains('hv-card') ||
            card.classList.contains('gif-modal-card')
              ? 12
              : 10;

          const isFloatingOverlayCard =
            isTopOverlay || card.classList.contains('hv-card');

          seen.add(card);
          out.push({
            element: card,
            role: 'swarm-card',
            mountMode: 'leaf-plate',
            radiusPx: this.sampleNativeRadiusPx(card, fallbackRadius, rect),
            disableSmoothHeight,
            smoothHeightKey,
            gpuGlassEligible: !isFloatingOverlayCard,
          });
        }

        // 2. Swarm floating `#jump-latest` (`↓ Latest`) pill button (native `.jump` plays an
        // opacity: 0 `rise` entrance animation when `.hidden` is removed, so allow Frame-0 opacity).
        for (const btn of this.doc.querySelectorAll<HTMLElement>(SWARM_JUMP_BTN_SEL)) {
          if (!btn.closest(SWARM_BOARD_SEL) || isInsideAccepted(btn)) continue;
          const rect = canAccept(btn, false, true, true);
          if (rect === false) continue;
          const pillFallback =
            rect && rect.height >= 8 ? Math.min(rect.width, rect.height) * 0.5 : 14;
          seen.add(btn);
          out.push({
            element: btn,
            role: 'floating-button',
            mountMode: 'leaf-plate',
            radiusPx: this.sampleNativeRadiusPx(btn, pillFallback, rect),
            disableSmoothHeight: true,
          });
        }

        return out;
      } catch {
        return out;
      }
    }

    const hasTruthyAttr = (el: Element, attr: string): boolean =>
      el.hasAttribute(attr) && el.getAttribute(attr) !== 'false';

    const isAlreadyGlassPopup = (el: HTMLElement): boolean =>
      el.getAttribute('data-apogee-glass-host') === 'leaf-plate' ||
      el.getAttribute('data-apogee-glass-attached') === '1' ||
      el.hasAttribute('data-apogee-popup-fade-host');

    const isEndingAttachedPopup = (el: HTMLElement): boolean =>
      hasTruthyAttr(el, 'data-ending-style') && isAlreadyGlassPopup(el);

    // Base UI can mount a rapidly re-opened submenu/popover with BOTH `data-open` and
    // `data-ending-style` (no `data-closed`) as its initial frame before removing `data-ending-style`
    // to animate in; treat this as actively opening, never as closed.
    const isReopeningWithEndingStyle = (el: HTMLElement): boolean =>
      hasTruthyAttr(el, 'data-open') &&
      !hasTruthyAttr(el, 'data-closed') &&
      hasTruthyAttr(el, 'data-ending-style') &&
      el.getAttribute('data-state') !== 'closed';

    const isClosedPopup = (el: HTMLElement): boolean => {
      if (isReopeningWithEndingStyle(el)) return false;
      // Keep an already-attached popup mounted while its exit fade-out (`data-ending-style`) plays
      // so it fades out smoothly with Soft Glass rather than flashing back to opaque native fill.
      if (isEndingAttachedPopup(el)) return false;
      if (hasTruthyAttr(el, 'data-closed') || hasTruthyAttr(el, 'data-ending-style')) return true;
      if (el.getAttribute('data-state') === 'closed') return true;
      const closedAnc = el.closest<HTMLElement>(
        '[role="menu"][data-closed]:not([data-closed="false"]),[data-popover-popup][data-closed]:not([data-closed="false"]),[data-hover-card-popup][data-closed]:not([data-closed="false"]),[data-select-popup][data-closed]:not([data-closed="false"]),[role="menu"][data-state="closed"],[data-popover-popup][data-state="closed"],[data-hover-card-popup][data-state="closed"],[data-select-popup][data-state="closed"]'
      );
      if (closedAnc && !isEndingAttachedPopup(closedAnc)) return true;
      return false;
    };

    const isOpenPresentationPositioner = (parent: HTMLElement | null): boolean =>
      parent !== null &&
      parent.getAttribute('role') === 'presentation' &&
      hasTruthyAttr(parent, 'data-open') &&
      !hasTruthyAttr(parent, 'data-closed') &&
      parent.getAttribute('data-state') !== 'closed';

    const isActivelyAnimatingPopup = (el: HTMLElement): boolean =>
      !el.hidden &&
      !isClosedPopup(el) &&
      (el.hasAttribute('data-open') ||
        hasTruthyAttr(el, 'data-starting-style') ||
        isAlreadyGlassPopup(el) ||
        el.getAttribute('data-state') === 'open' ||
        (el.getAttribute('data-open') !== 'false' &&
          isOpenPresentationPositioner(el.parentElement)));

    const isOverviewAlreadyAttached = (host: HTMLElement): boolean =>
      isAlreadyGlassPopup(host) ||
      host.querySelector('[data-apogee-glass-host="leaf-plate"]') !== null;

    const isOverviewClosed = (host: HTMLElement): boolean => {
      if (isReopeningWithEndingStyle(host)) return false;
      if (hasTruthyAttr(host, 'data-ending-style') && isOverviewAlreadyAttached(host)) {
        return false;
      }
      if (hasTruthyAttr(host, 'data-closed') || hasTruthyAttr(host, 'data-ending-style')) {
        return true;
      }
      return host.getAttribute('data-state') === 'closed';
    };

    const isOverviewHostAnimating = (host: HTMLElement): boolean =>
      !host.hidden &&
      !isOverviewClosed(host) &&
      (hasTruthyAttr(host, 'data-open') ||
        hasTruthyAttr(host, 'data-starting-style') ||
        isOverviewAlreadyAttached(host));

    try {
      // 1. ALL Flattened Prompt Composer cards (main + subagent + maximized-pane floating composer) & standalone Device/Project pills
      for (const composer of this.collectComposerParts()) {
        if (composer.floatingShell && composer.outer) {
          const rect = canAccept(composer.outer, false, false, true);
          if (rect !== false) {
            seen.add(composer.outer);
            if (composer.card) seen.add(composer.card);
            const fallbackRadius = composer.isFloatingPill
              ? composer.outer.getAttribute('data-has-status') === 'true'
                ? 18
                : 22
              : 16;
            out.push({
              element: composer.outer,
              role: 'composer',
              mountMode: 'leaf-plate',
              radiusPx: this.sampleNativeRadiusPx(composer.outer, fallbackRadius, rect, true),
              disableSmoothHeight: true,
              innerClearElement: composer.card,
              isFloatingComposer: true,
              ...(composer.floatingShelf ? { floatingShelfElement: composer.floatingShelf } : {}),
              ...(composer.floatingPresence
                ? { floatingPresenceElement: composer.floatingPresence }
                : {}),
            });
          }
        } else if (composer.card) {
          const rect = canAccept(composer.card, false);
          if (rect !== false) {
            seen.add(composer.card);
            out.push({
              element: composer.card,
              role: 'composer',
              mountMode: 'leaf-plate',
              radiusPx: this.sampleNativeRadiusPx(composer.card, 20, rect),
              disableSmoothHeight: composer.isFloatingPill,
            });
          }
        }

        if (composer.deviceProjectBar && composer.deviceProjectBarVisible) {
          const rect = canAccept(composer.deviceProjectBar, true);
          if (rect !== false && rect) {
            seen.add(composer.deviceProjectBar);
            const pillRadius = Number(Math.max(12, Math.min(24, rect.height / 2)).toFixed(2));
            out.push({
              element: composer.deviceProjectBar,
              role: 'composer-context-bar',
              mountMode: 'leaf-plate',
              radiusPx: pillRadius,
              gpuGlassEligible: true,
            });
          }
        }
      }

      // 1b. Composer Takeover & Status Banners (terminated subagent banner, interaction takeover cards, archived chat banner)
      for (const frame of this.doc.querySelectorAll<HTMLElement>(TAKEOVER_FRAME_SEL)) {
        if (frame.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        const rect = canAccept(frame, false);
        if (rect === false) continue;
        let innerCard: HTMLElement | null = null;
        for (const child of Array.from(frame.children)) {
          if (child instanceof HTMLElement && child.matches(TAKEOVER_CARD_SEL) && !child.closest(OWNED)) {
            innerCard = child;
            break;
          }
        }
        seen.add(frame);
        out.push({
          element: frame,
          role: 'takeover-card',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(innerCard ?? frame, 20, rect),
          innerClearElement: innerCard,
        });
      }

      for (const banner of this.doc.querySelectorAll<HTMLElement>(ARCHIVED_CHAT_BANNER_SEL)) {
        const enclosingFrame = banner.closest<HTMLElement>(TAKEOVER_FRAME_SEL);
        if (enclosingFrame && seen.has(enclosingFrame)) continue;
        const rect = canAccept(banner, false);
        if (rect === false) continue;
        seen.add(banner);
        out.push({
          element: banner,
          role: 'takeover-card',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(banner, 16, rect),
          disableSmoothHeight: true,
        });
      }

      // 1c. Composer Tray Cards (Queued Messages, notification/error cards, dictation prompt, admin/feature banners)
      for (const card of this.doc.querySelectorAll<HTMLElement>(COMPOSER_TRAY_CARD_SEL)) {
        let nestedInSeen = false;
        let curAnc = card.parentElement;
        while (curAnc) {
          if (seen.has(curAnc)) {
            nestedInSeen = true;
            break;
          }
          curAnc = curAnc.parentElement;
        }
        if (nestedInSeen) continue;
        const hasFadeInAnim =
          card.classList.contains('animate-in') || card.classList.contains('fade-in');
        const rect = canAccept(card, false, hasFadeInAnim, true);
        if (rect === false) continue;
        let scrollBodyElement: HTMLElement | null = null;
        const st = this.safeComputedStyle(card);
        const hasScrollableOverflow =
          card.classList.contains('overflow-y-auto') ||
          card.classList.contains('overflow-auto') ||
          card.style.overflowY === 'auto' ||
          card.style.overflowY === 'scroll' ||
          st?.overflowY === 'auto' ||
          st?.overflowY === 'scroll';
        if (hasScrollableOverflow) {
          const directChildren = Array.from(card.children).filter(
            (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
          );
          const textFg =
            directChildren.find(
              (c) => c.tagName === 'DIV' && c.classList.contains('text-foreground')
            ) ?? directChildren.find((c) => c.classList.contains('text-foreground'));
          if (textFg) {
            scrollBodyElement = textFg;
          }
        }
        seen.add(card);
        out.push({
          element: card,
          role: 'composer-tray-card',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(card, 16, rect),
          disableSmoothHeight: true,
          ...(scrollBodyElement ? { scrollBodyElement } : {}),
        });
      }

      const hasNonOwnedContent = (el: HTMLElement): boolean => {
        for (let node = el.firstChild; node; node = node.nextSibling) {
          if (node.nodeType === 1) {
            if ((node as Element).getAttribute('data-apogee-owned') !== '1') return true;
          } else if (node.nodeType === 3 && (node.nodeValue?.trim().length ?? 0) > 0) {
            return true;
          }
        }
        return false;
      };

      // 2. User Message Bubbles (regular user messages, Proceeded/Auto-Proceeded pills, Rewind request bubbles)
      for (const bubble of this.doc.querySelectorAll<HTMLElement>(USER_BUBBLE_SEL)) {
        // Never inject a leaf-plate into Antigravity's empty `.agy-user-bubble` placeholder
        // inside `.agy-user-bubble-frame` (which Tailwind hides via `&:has(>.agy-user-bubble-frame>:empty)`).
        if (
          bubble.parentElement?.classList.contains('agy-user-bubble-frame') &&
          !hasNonOwnedContent(bubble)
        ) {
          continue;
        }
        const rect = canAccept(bubble, false);
        if (rect === false) continue;
        seen.add(bubble);
        out.push({
          element: bubble,
          role: 'user-bubble',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(bubble, 20, rect),
          gpuGlassEligible: true,
        });
      }

      // 2b. Inline Changed Files Cards (collapsed summary bar & expanded file list)
      for (const card of this.doc.querySelectorAll<HTMLElement>(CHANGED_FILES_CARD_SEL)) {
        if (card.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        const rect = canAccept(card, false);
        if (rect === false) continue;
        const header = card.querySelector<HTMLElement>(CHANGED_FILES_CARD_HEADER_SEL);
        const radiusSource = header && !header.closest(OWNED) ? header : card;
        const overflowUnlock = this.findInlineCardOverflowContainer(card);
        seen.add(card);
        out.push({
          element: card,
          role: 'changed-files-card',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(radiusSource, 12, rect),
          gpuGlassEligible: true,
          ...(overflowUnlock
            ? {
                overflowUnlockElement: overflowUnlock.element,
                overflowUnlockMode: overflowUnlock.mode,
              }
            : {}),
        });
      }

      // 2c. Inline Artifact / Implementation Plan Cards (with or without Proceed action button)
      for (const card of this.doc.querySelectorAll<HTMLElement>(ARTIFACT_CARD_SEL)) {
        if (card.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        const rect = canAccept(card, false);
        if (rect === false) continue;
        const overflowUnlock = this.findInlineCardOverflowContainer(card);
        seen.add(card);
        out.push({
          element: card,
          role: 'artifact-card',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(card, 16, rect),
          gpuGlassEligible: true,
          ...(overflowUnlock
            ? {
                overflowUnlockElement: overflowUnlock.element,
                overflowUnlockMode: overflowUnlock.mode,
              }
            : {}),
        });
      }

      // 2d. Inline Step Plan / Checklist Cards (`update_steps` live & expanded checklist panels)
      for (const card of this.doc.querySelectorAll<HTMLElement>(STEP_PLAN_SEL)) {
        if (card.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        const rect = canAccept(card, false);
        if (rect === false) continue;
        const overflowUnlock = this.findInlineCardOverflowContainer(card);
        seen.add(card);
        out.push({
          element: card,
          role: 'step-plan',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(card, 12, rect),
          gpuGlassEligible: true,
          ...(overflowUnlock
            ? {
                overflowUnlockElement: overflowUnlock.element,
                overflowUnlockMode: overflowUnlock.mode,
              }
            : {}),
        });
      }

      // 2e. Inline Conversation Code Blocks & Mermaid Diagrams (`.md-code-surface`, `.mermaid-wrapper`)
      // Strictly scoped to `autoscroll-viewport` (never side-panel viewers without scroll groups)
      // and strictly non-nested (excludes nested `.md-code-surface` inside markdown preview, user
      // bubbles, dialogs, overview, popovers, comments, or other accepted Soft Glass hosts).
      for (const block of this.doc.querySelectorAll<HTMLElement>(CODE_BLOCK_SURFACE_SEL)) {
        if (block.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        if (block.closest(CONVERSATION_TOP_FADE_VIEWPORT_SEL) === null) continue;
        if (block.closest(SIDE_PANEL_BODY_SEL) !== null) continue;
        if (
          block.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null ||
          block.closest(CODE_BLOCK_EXCLUDED_ANCESTOR_SEL) !== null
        ) {
          continue;
        }
        let insideAcceptedBlock = false;
        let anc: HTMLElement | null = block.parentElement;
        while (anc) {
          if (seen.has(anc)) {
            insideAcceptedBlock = true;
            break;
          }
          anc = anc.parentElement;
        }
        if (insideAcceptedBlock) continue;
        const rect = canAccept(block, false);
        if (rect === false) continue;
        const overflowUnlock = this.findInlineCardOverflowContainer(block);
        seen.add(block);
        out.push({
          element: block,
          role: 'code-block',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(block, 12, rect),
          gpuGlassEligible: true,
          ...(overflowUnlock
            ? {
                overflowUnlockElement: overflowUnlock.element,
                overflowUnlockMode: overflowUnlock.mode,
              }
            : {}),
        });
      }

      // 3. Overview Panel (`single` vs `cards` strictly mutually exclusive)
      for (const host of this.doc.querySelectorAll<HTMLElement>(OVERVIEW_HOST_SEL)) {
        if (host.closest(OWNED) || host.closest(BROWSER_HOLE_ACTIVE_SEL) || isOverviewClosed(host)) {
          continue;
        }
        const overviewAnimating = isOverviewHostAnimating(host);
        if (!this.isVisibleInTree(host, 5, overviewAnimating, overviewAnimating)) continue;
        const panel = host.querySelector<HTMLElement>(OVERVIEW_PANEL_SEL);
        const layout = panel?.getAttribute('data-layout');
        const isCardsLayout =
          layout === 'cards' || host.getAttribute('data-cards-overlay') === 'true';

        if (isCardsLayout) {
          for (const card of host.querySelectorAll<HTMLElement>(OVERVIEW_CARD_SEL)) {
            const cardAnimating = overviewAnimating || hasTruthyAttr(card, 'data-starting-style');
            const rect = canAccept(card, false, cardAnimating, cardAnimating);
            if (rect === false) continue;
            seen.add(card);
            out.push({
              element: card,
              role: 'overview',
              mountMode: 'leaf-plate',
              radiusPx: this.sampleNativeRadiusPx(card, 16, rect),
            });
          }
        } else if (layout === 'single' || panel !== null || !isCardsLayout) {
          const rect = canAccept(host, false, overviewAnimating, overviewAnimating);
          if (rect !== false) {
            seen.add(host);
            out.push({
              element: host,
              role: 'overview',
              mountMode: 'leaf-plate',
              radiusPx: this.sampleNativeRadiusPx(host, 12, rect),
            });
          }
        }
      }

      // 4. Menus (Model Picker, DOM-child Level-2/Level-3 submenus, Permissions menu — ALWAYS leaf-plate)
      for (const menu of this.doc.querySelectorAll<HTMLElement>(MENU_POPUP_SEL)) {
        if (isClosedPopup(menu)) continue;
        const anim = isActivelyAnimatingPopup(menu);
        const rect = canAccept(menu, false, anim, anim);
        if (rect === false) continue;
        seen.add(menu);
        out.push({
          element: menu,
          role: 'menu',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(menu, 10, rect),
        });
      }

      // 5. Popovers, Select Dropdowns, Hover Cards, Composer Typeahead Mention Menus & Comment Boxes/Cards
      const isInsideAccepted = (el: HTMLElement): boolean => {
        let cur = el.parentElement;
        while (cur) {
          if (seen.has(cur)) return true;
          cur = cur.parentElement;
        }
        return false;
      };
      for (const popover of this.doc.querySelectorAll<HTMLElement>(POPOVER_POPUP_SEL)) {
        if (isClosedPopup(popover)) continue;
        const isCommentBox = popover.matches(COMMENT_BOX_SEL);
        const isCommentCard = !isCommentBox && popover.matches(COMMENT_CARD_SEL);
        const isCommentSurface = isCommentBox || isCommentCard;
        if (
          isCommentSurface &&
          (isInsideAccepted(popover) || popover.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null)
        ) {
          continue;
        }
        const anim = !isCommentSurface && isActivelyAnimatingPopup(popover);
        const rect = canAccept(popover, false, anim, anim);
        if (rect === false) continue;
        const isHoverCard = !isCommentSurface && popover.hasAttribute('data-hover-card-popup');
        const isMentionMenu = !isCommentSurface && popover.matches(MENTION_MENU_SEL);
        const isChatMentionMenu = !isCommentSurface && popover.matches(CHAT_MENTION_MENU_SEL);
        let scrollBodyElement: HTMLElement | null = null;
        let commentEditorElement: HTMLElement | null = null;
        let commentContainerElement: HTMLElement | null = null;
        if (isCommentSurface) {
          if (isCommentBox) {
            const editor = popover.querySelector<HTMLElement>('[contenteditable="true"].bg-secondary');
            if (editor && !editor.closest(OWNED)) {
              commentEditorElement = editor;
            }
          }
          const commentable = popover.closest<HTMLElement>(COMMENTABLE_CONTENT_SEL);
          if (commentable && !commentable.closest(OWNED)) {
            commentContainerElement = commentable;
          }
        } else if (isHoverCard) {
          const st = this.safeComputedStyle(popover);
          const hasScrollableOverflow =
            popover.classList.contains('overflow-y-auto') ||
            popover.classList.contains('overflow-auto') ||
            st?.overflowY === 'auto' ||
            st?.overflowY === 'scroll';
          if (hasScrollableOverflow) {
            const directChildren = Array.from(popover.children).filter(
              (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
            );
            const runningCard = directChildren.find((c) => c.matches(RUNNING_ITEMS_CARD_SEL));
            if (runningCard) {
              scrollBodyElement = runningCard;
            } else if (directChildren.length === 1 && directChildren[0].tagName === 'DIV') {
              scrollBodyElement = directChildren[0];
            }
          }
        } else if (isMentionMenu) {
          const directChildren = Array.from(popover.children).filter(
            (c): c is HTMLElement => c instanceof HTMLElement && !c.closest(OWNED)
          );
          if (directChildren.length === 1 && directChildren[0].tagName === 'DIV') {
            scrollBodyElement = directChildren[0];
          }
        }
        const fallbackPopoverRadius = isCommentSurface
          ? 12
          : isMentionMenu
            ? 16
            : isHoverCard || isChatMentionMenu
              ? 12
              : 8;
        seen.add(popover);
        out.push({
          element: popover,
          role: 'popover',
          mountMode: isChatMentionMenu ? 'direct' : 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(popover, fallbackPopoverRadius, rect),
          ...(isChatMentionMenu || isCommentSurface ? { disableSmoothHeight: true } : {}),
          ...(scrollBodyElement ? { scrollBodyElement } : {}),
          ...(commentEditorElement ? { commentEditorElement } : {}),
          ...(commentContainerElement ? { commentContainerElement } : {}),
        });
      }

      // 5b. Floating Modal Dialogs & FastPick / Quick Input palettes (excludes fullscreen Settings)
      const isDialogTreeClosed = (el: HTMLElement): boolean => {
        let cur: HTMLElement | null = el;
        while (cur && cur !== this.doc.body && cur !== this.doc.documentElement) {
          if (
            cur === el ||
            cur.matches('[role="dialog"],[role="alertdialog"],[data-modal-shell]')
          ) {
            if (
              cur.hidden ||
              hasTruthyAttr(cur, 'data-closed') ||
              cur.getAttribute('data-state') === 'closed'
            ) {
              return true;
            }
          }
          cur = cur.parentElement;
        }
        return false;
      };
      for (const dialog of this.doc.querySelectorAll<HTMLElement>(DIALOG_POPUP_SEL)) {
        if (dialog.closest('.settings-modal-container') !== null || isDialogTreeClosed(dialog)) {
          continue;
        }
        const rect = canAccept(dialog, false, true, true);
        if (rect === false) continue;
        let modalWrapper: HTMLElement | null = null;
        let anc = dialog.parentElement;
        for (let depth = 0; depth < 3 && anc; depth += 1) {
          if (anc === this.doc.body || anc === this.doc.documentElement || anc.closest(OWNED)) {
            break;
          }
          if (
            anc.classList.contains('animate-modalFadeIn') ||
            anc.hasAttribute('data-apogee-modal-wrapper')
          ) {
            modalWrapper = anc;
            break;
          }
          anc = anc.parentElement;
        }
        const fallbackDialogRadius = dialog.matches(FASTPICK_POPUP_SEL)
          ? 12
          : dialog.matches(QUICK_INPUT_POPUP_SEL)
            ? 6
            : 24;
        seen.add(dialog);
        out.push({
          element: dialog,
          role: 'dialog',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(dialog, fallbackDialogRadius, rect),
          modalWrapper,
        });
      }

      // 6. Floating circular scroll-jump buttons (`.agy-scroll-bottom`: both `↑` top & `↓` bottom)
      for (const btn of this.doc.querySelectorAll<HTMLElement>(FLOATING_SCROLL_BTN_SEL)) {
        if (btn.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        let insideAccepted = false;
        let anc = btn.parentElement;
        while (anc) {
          if (seen.has(anc)) {
            insideAccepted = true;
            break;
          }
          anc = anc.parentElement;
        }
        if (insideAccepted) continue;
        const rect = canAccept(btn, false, true, false);
        if (rect === false) continue;
        const hiddenByOpacity = this.isFloatingButtonHidden(btn);
        const circleRadius =
          rect && rect.width >= 8 && rect.height >= 8
            ? Math.min(rect.width, rect.height) * 0.5
            : 16;
        seen.add(btn);
        out.push({
          element: btn,
          role: 'floating-button',
          mountMode: 'leaf-plate',
          radiusPx: this.sampleNativeRadiusPx(btn, circleRadius, rect),
          disableSmoothHeight: true,
          hiddenByOpacity,
        });
      }

      return out;
    } catch {
      return out;
    }
  }

  /**
   * Finds an immediate `overflow-y-auto` collapsible/wrapper ancestor (e.g. Antigravity's
   * `worked-for-collapsible` body) whose implicit `overflow-x: auto` would spawn a phantom
   * horizontal scrollbar from an inline Soft Glass card's `+6px` outward local point-light bloom.
   * Never touches primary scroll viewports (`autoscroll-viewport`, `conversation-view`) or
   * containers that already clip horizontal overflow.
   */
  private findInlineCardOverflowContainer(
    card: HTMLElement
  ): { element: HTMLElement; mode: 'visible' | 'clip-x' } | null {
    let cur = card.parentElement;
    for (let depth = 0; depth < 4 && cur; depth += 1) {
      if (
        cur === this.doc.body ||
        cur === this.doc.documentElement ||
        cur.closest(OWNED) ||
        cur.closest(BROWSER_HOLE_ACTIVE_SEL) ||
        cur.matches(CONVERSATION_TOP_FADE_VIEWPORT_SEL) ||
        cur.matches(BACKDROP_UNLOCK_SCROLLER_SEL) ||
        cur.matches(GLASS_PROTECTED_SURFACE_SEL) ||
        cur.matches(STAGE_PROTECTED_OVERLAY_SEL)
      ) {
        break;
      }
      const prevMode = cur.getAttribute('data-apogee-glass-overflow-unlock');
      const st = this.safeComputedStyle(cur);
      const hasAutoY =
        cur.classList.contains('overflow-y-auto') ||
        cur.classList.contains('overflow-auto') ||
        cur.style.overflowY === 'auto' ||
        cur.style.overflowY === 'scroll' ||
        cur.style.overflow === 'auto' ||
        cur.style.overflow === 'scroll' ||
        prevMode === 'visible' ||
        prevMode === 'clip-x' ||
        st?.overflowY === 'auto' ||
        st?.overflowY === 'scroll';
      if (!hasAutoY) {
        cur = cur.parentElement;
        continue;
      }
      const hidesX =
        cur.classList.contains('overflow-x-hidden') ||
        cur.classList.contains('overflow-x-clip') ||
        cur.style.overflowX === 'hidden' ||
        cur.style.overflowX === 'clip' ||
        (prevMode !== 'clip-x' && (st?.overflowX === 'hidden' || st?.overflowX === 'clip'));
      if (hidesX) return null;

      const hasMaxHClass = Array.from(cur.classList).some(
        (cls) =>
          (cls.startsWith('max-h-') && cls !== 'max-h-none') ||
          (cls.startsWith('h-') &&
            cls !== 'h-auto' &&
            cls !== 'h-fit' &&
            cls !== 'h-max' &&
            cls !== 'h-min')
      );
      const maxHInline = cur.style.maxHeight?.trim() ?? '';
      const maxHComputed = st?.maxHeight?.trim() ?? '';
      const heightInline = cur.style.height?.trim() ?? '';
      const hasBoundedHeight =
        hasMaxHClass ||
        (maxHInline.length > 0 && maxHInline !== 'none') ||
        (maxHComputed.length > 0 && maxHComputed !== 'none') ||
        (heightInline.length > 0 && heightInline !== 'auto');
      return {
        element: cur,
        mode: hasBoundedHeight ? 'clip-x' : 'visible',
      };
    }
    return null;
  }

  /**
   * Returns `true` when a floating circular/pill scroll button (e.g. `.agy-scroll-bottom` or
   * `#jump-latest`) is currently hidden via Tailwind `opacity-0` / `pointer-events-none`,
   * `.hidden`, `[hidden]`, or zero computed opacity.
   */
  isFloatingButtonHidden(el: Element | null | undefined): boolean {
    if (!(el instanceof HTMLElement) || !el.isConnected) return true;
    if (el.hidden) return true;
    if (
      el.classList.contains('opacity-0') ||
      el.classList.contains('pointer-events-none') ||
      el.classList.contains('hidden')
    ) {
      return true;
    }
    const inlineOp = el.style.opacity?.trim();
    if (inlineOp) {
      const parsed = Number.parseFloat(inlineOp);
      if (Number.isFinite(parsed) && parsed < 0.05) return true;
    }
    // Only inspect computed opacity when Apogee has not locked host opacity to 1 for
    // Backdrop-Root-free child fade forwarding.
    if (el.getAttribute('data-apogee-glass-role') !== 'floating-button') {
      const cs = this.safeComputedStyle(el);
      const rawOp = cs ? Number.parseFloat(cs.opacity) : 1;
      if (Number.isFinite(rawOp) && rawOp < 0.05) return true;
    }
    return false;
  }

  /**
   * Collects active popup animation hosts whose native `opacity: 0 <-> 1` enter/exit transitions
   * would otherwise create a Chromium Backdrop Root blinding child `leaf-plate` Soft Glass filters
   * for the entire 150ms–400ms transition duration.
   *
   * - `mode: 'self'`: the element is itself a `leaf-plate` host (Overview `single`, Menus, Popovers).
   * - `mode: 'ancestor'`: the element wraps inner `leaf-plate` hosts (Overview `cards` outer wrapper
   *   or a portal animation wrapper carrying `data-starting-style` / `.animate-slideIn`).
   */
  collectPopupFadeHosts(): PopupFadeHostDescriptor[] {
    const out: PopupFadeHostDescriptor[] = [];
    const seen = new Set<HTMLElement>();

    const hasTruthyAttr = (el: Element, attr: string): boolean =>
      el.hasAttribute(attr) && el.getAttribute(attr) !== 'false';

    const isReopeningWithEndingStyle = (el: Element): boolean =>
      hasTruthyAttr(el, 'data-open') &&
      !hasTruthyAttr(el, 'data-closed') &&
      hasTruthyAttr(el, 'data-ending-style') &&
      el.getAttribute('data-state') !== 'closed';

    const isOpenPresentationPositioner = (parent: HTMLElement | null): boolean =>
      parent !== null &&
      parent.getAttribute('role') === 'presentation' &&
      hasTruthyAttr(parent, 'data-open') &&
      !hasTruthyAttr(parent, 'data-closed') &&
      parent.getAttribute('data-state') !== 'closed';

    // Floating UI / Base UI `<Positioner role="presentation">` mounts newly opened popups &
    // rapidly switched submenus with inline `opacity: 0` until coordinates resolve — sometimes
    // omitting `data-starting-style` on the inner popup. Hold `'starting'` until positioner
    // reveals so every submenu switch plays its full spring enter animation instead of snapping.
    const isFloatingUiPrePosition = (el: Element): boolean => {
      if (
        el.getAttribute('data-open') === 'false' ||
        hasTruthyAttr(el, 'data-closed') ||
        el.getAttribute('data-state') === 'closed'
      ) {
        return false;
      }
      const parent = el.parentElement;
      if (!isOpenPresentationPositioner(parent)) return false;
      const rawOp = parent!.style.opacity?.trim() ?? '';
      if (!rawOp) return false;
      const op = Number.parseFloat(rawOp);
      return Number.isFinite(op) && op <= 0.005;
    };

    const resolvePhase = (el: HTMLElement): PopupFadeRawPhase => {
      if (
        hasTruthyAttr(el, 'data-starting-style') ||
        isReopeningWithEndingStyle(el) ||
        isFloatingUiPrePosition(el)
      ) {
        return 'starting';
      }
      if (hasTruthyAttr(el, 'data-ending-style')) return 'ending';
      return 'steady';
    };

    const resolveSide = (el: HTMLElement, timing: PopupFadeTiming): PopupFadeSide => {
      const raw = (
        el.getAttribute('data-side') ??
        el.parentElement?.getAttribute('data-side') ??
        el.getAttribute('data-placement') ??
        ''
      )
        .trim()
        .toLowerCase();
      if (
        raw === 'top' ||
        raw === 'bottom' ||
        raw === 'left' ||
        raw === 'right' ||
        raw === 'top-right'
      ) {
        return raw;
      }
      if (el.classList.contains('bottom-full')) {
        return 'top';
      }
      if (el.closest(COMMENT_BUBBLE_POPOVER_SEL) !== null) {
        return 'left';
      }
      return timing === 'overview' ? 'top-right' : 'bottom';
    };

    const hasInlinePositionTransform = (el: HTMLElement): boolean => {
      const tf = el.style.transform?.trim() ?? '';
      const tr = el.style.translate?.trim() ?? '';
      return (tf.length > 0 && tf !== 'none') || (tr.length > 0 && tr !== 'none');
    };

    const addHost = (
      el: HTMLElement,
      timing: PopupFadeTiming,
      mode: PopupFadeHostMode,
      enterOnMount = false
    ): void => {
      if (seen.has(el) || !el.isConnected || el.closest(OWNED)) return;
      if (el === this.doc.body || el === this.doc.documentElement) return;
      seen.add(el);
      out.push({
        element: el,
        timing,
        mode,
        phase: resolvePhase(el),
        instant: hasTruthyAttr(el, 'data-instant'),
        side: resolveSide(el, timing),
        hasInlinePositionTransform: hasInlinePositionTransform(el),
        ...(enterOnMount ? { enterOnMount: true } : {}),
      });
    };

    const isAlreadyGlassPopup = (el: HTMLElement): boolean =>
      el.getAttribute('data-apogee-glass-host') === 'leaf-plate' ||
      el.getAttribute('data-apogee-glass-attached') === '1' ||
      el.hasAttribute('data-apogee-popup-fade-host');

    const isEndingAttachedPopup = (el: HTMLElement): boolean =>
      hasTruthyAttr(el, 'data-ending-style') && isAlreadyGlassPopup(el);

    const isClosedWithoutEnding = (el: HTMLElement): boolean => {
      if (isReopeningWithEndingStyle(el)) return false;
      if (isEndingAttachedPopup(el)) return false;
      if (hasTruthyAttr(el, 'data-closed') || hasTruthyAttr(el, 'data-ending-style')) return true;
      if (el.getAttribute('data-state') === 'closed') return true;
      const closedAnc = el.closest<HTMLElement>(
        '[role="menu"][data-closed]:not([data-closed="false"]),[data-popover-popup][data-closed]:not([data-closed="false"]),[data-hover-card-popup][data-closed]:not([data-closed="false"]),[data-select-popup][data-closed]:not([data-closed="false"]),[role="menu"][data-state="closed"],[data-popover-popup][data-state="closed"],[data-hover-card-popup][data-state="closed"],[data-select-popup][data-state="closed"]'
      );
      if (closedAnc && !isEndingAttachedPopup(closedAnc)) return true;
      return false;
    };

    const isOverviewAlreadyAttached = (host: HTMLElement): boolean =>
      isAlreadyGlassPopup(host) ||
      host.querySelector('[data-apogee-glass-host="leaf-plate"]') !== null;

    const isOverviewClosed = (host: HTMLElement): boolean => {
      if (isReopeningWithEndingStyle(host)) return false;
      if (hasTruthyAttr(host, 'data-ending-style') && isOverviewAlreadyAttached(host)) {
        return false;
      }
      if (hasTruthyAttr(host, 'data-closed') || hasTruthyAttr(host, 'data-ending-style')) {
        return true;
      }
      return host.getAttribute('data-state') === 'closed';
    };

    try {
      // 1. Overview Panel hosts (`single` = self, `cards` = ancestor)
      const hasLayout = this.hasActiveLayoutEngine();
      for (const host of this.doc.querySelectorAll<HTMLElement>(OVERVIEW_HOST_SEL)) {
        if (host.closest(OWNED) || host.closest(BROWSER_HOLE_ACTIVE_SEL) || isOverviewClosed(host)) {
          continue;
        }
        const anim =
          !host.hidden &&
          (hasTruthyAttr(host, 'data-open') ||
            hasTruthyAttr(host, 'data-starting-style') ||
            isOverviewAlreadyAttached(host));
        if (!this.isVisibleInTree(host, 5, anim, anim)) continue;
        if (hasLayout) {
          const rect = safeRect(host);
          if (!rect || rect.width < 8 || rect.height < 8) continue;
        }
        const panel = host.querySelector<HTMLElement>(OVERVIEW_PANEL_SEL);
        const layout = panel?.getAttribute('data-layout');
        const isCardsLayout =
          layout === 'cards' || host.getAttribute('data-cards-overlay') === 'true';
        addHost(host, 'overview', isCardsLayout ? 'ancestor' : 'self');
      }

      // 2. Menus & Popovers (and any immediate portal animation wrapper above them)
      for (const popup of this.doc.querySelectorAll<HTMLElement>(
        `${MENU_POPUP_SEL},${POPOVER_POPUP_SEL}`
      )) {
        if (
          popup.closest(OWNED) ||
          popup.closest(BROWSER_HOLE_ACTIVE_SEL) ||
          isClosedWithoutEnding(popup)
        ) {
          continue;
        }
        const isCommentSurface = popup.matches(COMMENT_SURFACE_SEL);
        if (
          isCommentSurface &&
          (popup.closest(COMMENT_INLINE_ROW_SEL) !== null ||
            popup.parentElement?.closest(GLASS_PROTECTED_SURFACE_SEL) !== null)
        ) {
          continue;
        }
        const anim =
          !isCommentSurface &&
          !popup.hidden &&
          (popup.hasAttribute('data-open') ||
            hasTruthyAttr(popup, 'data-starting-style') ||
            isAlreadyGlassPopup(popup) ||
            popup.getAttribute('data-state') === 'open' ||
            (popup.getAttribute('data-open') !== 'false' &&
              isOpenPresentationPositioner(popup.parentElement)));
        if (!this.isVisibleInTree(popup, 5, anim, anim)) continue;
        if (hasLayout) {
          const rect = safeRect(popup);
          if (!rect || rect.width < 8 || rect.height < 8) continue;
        }

        const isReactMountOnlyPopup =
          isCommentSurface || popup.matches(`${MENTION_MENU_SEL},${CHAT_MENTION_MENU_SEL}`);
        addHost(popup, 'overlay', 'self', isReactMountOnlyPopup);

        // Also neutralize any near non-popup wrapper (up to 2 ancestors inside portal) carrying
        // `data-starting-style` / `data-ending-style` / `.animate-slideIn` so it never forms a Backdrop Root.
        let anc = popup.parentElement;
        for (let depth = 0; depth < 2 && anc; depth += 1) {
          if (anc === this.doc.body || anc === this.doc.documentElement || anc.closest(OWNED)) {
            break;
          }
          if (
            !anc.matches(`${MENU_POPUP_SEL},${POPOVER_POPUP_SEL},${OVERVIEW_HOST_SEL}`) &&
            anc.matches(POPUP_ANIM_WRAPPER_SEL)
          ) {
            addHost(anc, 'overlay', 'ancestor');
          }
          anc = anc.parentElement;
        }
      }

      return out;
    } catch {
      return out;
    }
  }

  /**
   * Fast, zero-reflow check determining whether a batch of MutationRecords touches an Overview
   * panel, Base UI / Radix / Floating UI menu, or popover lifecycle (mount/unmount/transition attr)
   * so `theme-optics` can reconcile Soft Glass synchronously in the microtask before first paint.
   */
  hasPopupMutation(records: readonly MutationRecord[]): boolean {
    try {
      const nodeTouchesPopup = (
        node: Node,
        allowDetachedMatch: boolean,
        targetInsidePortal: boolean
      ): boolean => {
        if (!(node instanceof Element)) return false;
        if (node.getAttribute('data-apogee-owned') === '1') return false;
        if (node.closest(OWNED)) return false;
        if (node.matches(`${POPUP_ANY_SEL},${PORTAL_ROOT_SEL}`)) return true;
        if (allowDetachedMatch || targetInsidePortal) {
          if (node.matches(DETACHED_POPUP_SEL)) return true;
          if (node.querySelector(DETACHED_POPUP_SEL) !== null) return true;
        }
        return node.querySelector(POPUP_ANY_SEL) !== null;
      };

      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        if (rec.target instanceof Element && rec.target.closest(OWNED)) continue;
        if (rec.type === 'attributes') {
          if (!rec.attributeName || !POPUP_MUTATION_ATTRS.has(rec.attributeName)) continue;
          if (rec.target instanceof Element) {
            if (
              rec.target.matches(POPUP_ANY_SEL) ||
              rec.target.closest(POPUP_ANY_SEL) !== null ||
              rec.target.querySelector(POPUP_ANY_SEL) !== null ||
              rec.target.hasAttribute('data-apogee-popup-fade-host') ||
              rec.target.querySelector('[data-apogee-popup-fade-host]') !== null ||
              (rec.target.closest(PORTAL_ROOT_SEL) !== null &&
                rec.target.querySelector(DETACHED_POPUP_SEL) !== null)
            ) {
              return true;
            }
          }
          continue;
        }
        if (rec.type === 'childList') {
          const targetInsidePortal =
            rec.target instanceof Element && rec.target.closest(PORTAL_ROOT_SEL) !== null;
          for (let j = 0; j < rec.addedNodes.length; j += 1) {
            if (nodeTouchesPopup(rec.addedNodes[j], false, targetInsidePortal)) return true;
          }
          for (let j = 0; j < rec.removedNodes.length; j += 1) {
            if (nodeTouchesPopup(rec.removedNodes[j], true, targetInsidePortal)) return true;
          }
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Collects sidebar controls sitting inside Region A Soft Glass that MUST stay flat translucent
   * accents (active conversation row, `+ New Conversation`), plus opaque hover row-action masks
   * that must be neutralized over Region A glass.
   */
  collectSidebarAccentHighlights(): SidebarAccentTargets {
    const accents = new Set<HTMLElement>();
    const rowMasks = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_ACCENT_SEL)) {
        if (el.closest(OWNED)) continue;
        if (!this.isVisibleInTree(el)) continue;
        accents.add(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(ROW_MASK_OVERLAY_SEL)) {
        if (el.closest(OWNED) || !el.isConnected) continue;
        rowMasks.add(el);
      }
      for (const row of this.doc.querySelectorAll<HTMLElement>(CHANGED_FILE_ROW_SEL)) {
        if (!row.isConnected || row.closest(OWNED) || row.closest(BROWSER_HOLE_ACTIVE_SEL)) {
          continue;
        }
        const overlay = this.findChangedFileRowOverlay(row);
        if (overlay && overlay.isConnected && !overlay.closest(OWNED)) {
          rowMasks.add(overlay);
        }
      }
    } catch {
      // Ignore query failures.
    }
    return {
      accents: Array.from(accents),
      rowMasks: Array.from(rowMasks),
    };
  }

  /**
   * Collects Sidebar + History conversation rows and Review Changes file rows carrying absolutely
   * positioned (non-flow) hover actions or a Ctrl/Cmd shortcut badge, with the exact px overlap
   * between each overlapping text/path wrapper's right edge and the leftmost action button /
   * shortcut keycap (Stage replacement for opaque native row backdrops neutralized by
   * `data-apogee-row-mask-clear`).
   */
  collectSidebarRowFades(): SidebarRowFadeDescriptor[] {
    const out: SidebarRowFadeDescriptor[] = [];
    try {
      for (const row of this.doc.querySelectorAll<HTMLElement>(ROW_FADE_ROW_SEL)) {
        if (!row.isConnected || row.closest(OWNED)) continue;
        const actions = this.findOwnRowPart(row, ROW_FADE_ACTIONS_SEL);
        const badge = this.findOwnRowPart(row, ROW_FADE_SHORTCUT_SEL);
        if (!actions && !badge) continue;
        const titleEl = this.findRowTitleElement(row, actions, badge);
        if (!titleEl) continue;

        const titleRect = safeRect(titleEl);
        const titleRight = titleRect ? titleRect.left + titleRect.width : null;

        let hoverFadeEndPx = 0;
        if (actions) {
          const anchorLeft = this.measureRowFadeAnchorLeft(actions, 'button');
          hoverFadeEndPx =
            titleRight !== null && anchorLeft !== null
              ? Math.max(0, Math.ceil(titleRight - anchorLeft) + 2)
              : DEFAULT_ROW_HOVER_FADE_END_PX;
        }

        let shortcutFadeEndPx = 0;
        if (badge) {
          const anchorLeft = this.measureRowFadeAnchorLeft(badge, 'kbd');
          shortcutFadeEndPx =
            titleRight !== null && anchorLeft !== null
              ? Math.max(0, Math.ceil(titleRight - anchorLeft) + 2)
              : DEFAULT_ROW_SHORTCUT_FADE_END_PX;
        }

        out.push({
          row,
          titleEl,
          hoverFadeEndPx: Number.isFinite(hoverFadeEndPx) ? hoverFadeEndPx : 0,
          hasShortcut: badge !== null,
          shortcutFadeEndPx: Number.isFinite(shortcutFadeEndPx) ? shortcutFadeEndPx : 0,
        });
      }

      for (const row of this.doc.querySelectorAll<HTMLElement>(CHANGED_FILE_ROW_SEL)) {
        if (!row.isConnected || row.closest(OWNED) || row.closest(BROWSER_HOLE_ACTIVE_SEL)) {
          continue;
        }
        const overlay = this.findChangedFileRowOverlay(row);
        if (!overlay) continue;

        const actionButtons = Array.from(
          overlay.querySelectorAll<HTMLElement>(`${CHANGED_FILE_ACTION_SEL},button`)
        ).filter(
          (btn) =>
            btn.isConnected &&
            !btn.closest(OWNED) &&
            btn.closest(CHANGED_FILE_ROW_SEL) === row &&
            !this.isDisplayHiddenUpTo(btn, row)
        );
        // Empty hover-action wrapper (e.g. Review `agentEdits` view): background mask is cleared
        // via `rowMasks`, and text/path stays 100% un-faded because no buttons appear on hover.
        if (actionButtons.length === 0) continue;

        const targets = this.findChangedFileRowFadeTargets(row, overlay);
        if (targets.length === 0) continue;

        const anchorLeft = this.measureChangedFileAnchorLeft(overlay, actionButtons);
        let measuredAnyTarget = false;
        const rowDescriptors: SidebarRowFadeDescriptor[] = [];

        if (anchorLeft !== null) {
          for (const targetEl of targets) {
            const rect = safeRect(targetEl);
            if (!rect) continue;
            measuredAnyTarget = true;
            const targetRight = rect.left + rect.width;
            if (targetRight > anchorLeft) {
              const hoverFadeEndPx = Math.max(0, Math.ceil(targetRight - anchorLeft) + 2);
              rowDescriptors.push({
                row,
                titleEl: targetEl,
                hoverFadeEndPx: Number.isFinite(hoverFadeEndPx) ? hoverFadeEndPx : 0,
                hasShortcut: false,
                shortcutFadeEndPx: 0,
                fadeOnFocusWithin: true,
              });
            }
          }
        }

        if (anchorLeft === null || !measuredAnyTarget) {
          const fallbackEl =
            targets.find((el) => el.classList.contains('flex-1')) ?? targets[targets.length - 1];
          if (fallbackEl) {
            rowDescriptors.push({
              row,
              titleEl: fallbackEl,
              hoverFadeEndPx: DEFAULT_ROW_HOVER_FADE_END_PX,
              hasShortcut: false,
              shortcutFadeEndPx: 0,
              fadeOnFocusWithin: true,
            });
          }
        }

        for (const desc of rowDescriptors) {
          out.push(desc);
        }
      }
    } catch {
      // Ignore query failures on detached documents.
    }
    return out;
  }

  private isAbsoluteOverlay(el: HTMLElement): boolean {
    if (el.classList.contains('absolute')) return true;
    if (el.style.position === 'absolute') return true;
    return this.safeComputedStyle(el)?.position === 'absolute';
  }

  private hasBgGradientMask(el: HTMLElement): boolean {
    const bg = el.style.background || el.style.backgroundImage || '';
    if (/linear-gradient\s*\(/i.test(bg)) return true;
    const rawStyle = el.getAttribute('style') ?? '';
    if (/background(?:-image)?\s*:[^;]*linear-gradient\s*\(/i.test(rawStyle)) return true;
    return el.classList.contains('bg-gradient-to-r') || el.classList.contains('bg-linear-to-r');
  }

  private findChangedFileRowOverlay(row: HTMLElement): HTMLElement | null {
    // 1. Button-anchored match: `[data-testid="vcs-file-action"]` inside an absolute/gradient overlay.
    for (const btn of row.querySelectorAll<HTMLElement>(CHANGED_FILE_ACTION_SEL)) {
      if (!btn.isConnected || btn.closest(OWNED)) continue;
      if (btn.closest(CHANGED_FILE_ROW_SEL) !== row) continue;
      let cur = btn.parentElement;
      for (let depth = 0; depth < 2 && cur && cur !== row; depth += 1) {
        if (cur.closest(OWNED)) break;
        if (
          cur.tagName === 'DIV' &&
          !cur.matches(CHANGED_FILE_NAME_SEL) &&
          cur.querySelector(CHANGED_FILE_NAME_SEL) === null &&
          (this.isAbsoluteOverlay(cur) ||
            this.hasBgGradientMask(cur) ||
            cur.classList.contains('right-full'))
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }

    // 2. Empty hover-action wrapper (e.g. `agentEdits` view renders an empty `pl-3` absolute div
    //    with `linear-gradient(to right, transparent 0%, var(--background) 25%)`).
    for (const el of row.querySelectorAll<HTMLElement>('div')) {
      if (!el.isConnected || el.closest(OWNED)) continue;
      if (el.closest(CHANGED_FILE_ROW_SEL) !== row) continue;
      if (el.matches(CHANGED_FILE_NAME_SEL) || el.querySelector(CHANGED_FILE_NAME_SEL) !== null) {
        continue;
      }
      if (!this.isAbsoluteOverlay(el)) continue;
      if (
        this.hasBgGradientMask(el) ||
        (el.classList.contains('right-full') &&
          (el.classList.contains('group-hover/file-title:visible') ||
            el.classList.contains('can-hover:invisible') ||
            el.classList.contains('group-focus-within/file-title:visible')))
      ) {
        return el;
      }
    }
    return null;
  }

  private isDisplayHiddenUpTo(el: HTMLElement, stopAt: HTMLElement): boolean {
    let cur: HTMLElement | null = el;
    while (cur && cur !== stopAt) {
      if (cur.hidden || cur.style.display === 'none') return true;
      if (this.safeComputedStyle(cur)?.display === 'none') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  private findChangedFileRowFadeTargets(
    row: HTMLElement,
    overlay: HTMLElement
  ): HTMLElement[] {
    const directChildren = Array.from(row.children).filter(
      (c): c is HTMLElement =>
        c instanceof HTMLElement &&
        !c.closest(OWNED) &&
        c !== overlay &&
        !c.contains(overlay) &&
        !this.isDisplayHiddenUpTo(c, row)
    );
    if (directChildren.length === 0) return [];

    const nameIdx = directChildren.findIndex(
      (c) => c.matches(CHANGED_FILE_NAME_SEL) || c.querySelector(CHANGED_FILE_NAME_SEL) !== null
    );
    if (nameIdx >= 0) {
      return directChildren.slice(nameIdx);
    }
    return directChildren.filter(
      (c) =>
        c.tagName !== 'SVG' &&
        (c.matches('.truncate,.flex-1') || c.querySelector('.truncate') !== null)
    );
  }

  private measureChangedFileAnchorLeft(
    overlay: HTMLElement,
    buttons: readonly HTMLElement[]
  ): number | null {
    let minLeft = Infinity;
    for (const btn of buttons) {
      const r = safeRect(btn);
      if (r && r.left < minLeft) {
        minLeft = r.left;
      }
    }
    if (Number.isFinite(minLeft)) return minLeft;
    const r = safeRect(overlay);
    if (!r) return null;
    const pad = parsePxValue(this.safeComputedStyle(overlay)?.paddingLeft);
    return r.left + (pad !== null && pad > 0 ? pad : 0);
  }

  private findOwnRowPart(row: HTMLElement, selector: string): HTMLElement | null {
    for (const el of row.querySelectorAll<HTMLElement>(selector)) {
      if (el.closest(OWNED)) continue;
      if (el.closest(ROW_FADE_ROW_SEL) !== row) continue;
      return el;
    }
    return null;
  }

  private findRowTitleElement(
    row: HTMLElement,
    actions: HTMLElement | null,
    badge: HTMLElement | null
  ): HTMLElement | null {
    const isOverlayBranch = (el: HTMLElement): boolean =>
      (actions !== null && (el === actions || el.contains(actions))) ||
      (badge !== null && (el === badge || el.contains(badge)));
    const children = Array.from(row.children).filter(
      (c): c is HTMLElement =>
        c instanceof HTMLElement && c.tagName === 'DIV' && !c.closest(OWNED) && !isOverlayBranch(c)
    );
    for (const child of children) {
      if (child.matches(ROW_FADE_TITLE_WRAP_SEL)) return child;
    }
    for (const child of children) {
      if (child.matches(ROW_FADE_TITLE_TEXT_SEL) || child.querySelector(ROW_FADE_TITLE_TEXT_SEL)) {
        return child;
      }
    }
    return null;
  }

  private measureRowFadeAnchorLeft(container: HTMLElement, innerSel: string): number | null {
    const inner = container.querySelector<HTMLElement>(innerSel);
    if (inner) {
      const r = safeRect(inner);
      if (r) return r.left;
    }
    const r = safeRect(container);
    if (!r) return null;
    const pad = parsePxValue(this.safeComputedStyle(container)?.paddingLeft);
    return r.left + (pad !== null && pad > 0 ? pad : 0);
  }

  /** Native host attribute toggled on a sidebar ancestor while Ctrl/Cmd is held. */
  getSidebarModifierHeldAttribute(): string {
    return SIDEBAR_MODIFIER_HELD_ATTR;
  }

  /** `true` iff `el` is a sidebar modifier scope currently reporting Ctrl/Cmd held. */
  isSidebarModifierHeld(el: Element | null | undefined): boolean {
    return el instanceof HTMLElement && el.getAttribute(SIDEBAR_MODIFIER_HELD_ATTR) === 'true';
  }

  /** Collects every non-owned sidebar modifier-held scope element and its native held state. */
  collectSidebarModifierScopes(): SidebarModifierScope[] {
    const out: SidebarModifierScope[] = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_MODIFIER_SCOPE_SEL)) {
        if (el.closest(OWNED)) continue;
        out.push({ element: el, held: this.isSidebarModifierHeld(el) });
      }
    } catch {
      // Ignore query failures.
    }
    return out;
  }

  /**
   * Subtree root to observe for sidebar modifier-held scopes that may mount lazily
   * (left sidebar pane, falling back to the sidebar slot).
   */
  getSidebarModifierObservationRoot(): HTMLElement | null {
    const leftPane = this.findLeftSidebarPane();
    if (leftPane && leftPane.isConnected) return leftPane;
    const slot = this.getSlot('sidebar');
    return slot && !slot.closest(OWNED) ? slot : null;
  }

  /**
   * Collects sticky `.bg-sidebar` section headers (e.g. `"项目"`) inside the left sidebar scroll
   * container. Already stamped headers (`data-apogee-sidebar-sticky-clear`) stay included so the
   * stage `position: static` override never flip-flops on the next scan.
   */
  collectSidebarStickyHeaders(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      const scope = this.findLeftSidebarPane() ?? this.getSlot('sidebar');
      if (!scope || scope.closest(OWNED)) return [];
      for (const el of scope.querySelectorAll<HTMLElement>(SIDEBAR_STICKY_HEADER_SEL)) {
        if (el.closest(OWNED)) continue;
        if (el.matches(SIDEBAR_ACCENT_SEL) || el.closest(SIDEBAR_ACCENT_SEL)) continue;
        if (el.getAttribute('data-apogee-sidebar-sticky-clear') === '1') {
          out.add(el);
          continue;
        }
        const st = this.safeComputedStyle(el);
        if (st && st.position === 'sticky') {
          out.add(el);
        }
      }
    } catch {
      // Ignore query failures.
    }
    return Array.from(out);
  }

  /**
   * Swarm board (sub-panel) sticky header / toolbar bleed-through clip targets:
   * tab panes beneath the sticky header (never the Board feed tab or `main`, so its
   * `position: fixed` jump button is never trapped) and the Board feed list beneath the toolbar.
   */
  collectSwarmStickyClipTargets(): SwarmStickyClipTargets {
    const headerClipTargets: HTMLElement[] = [];
    const toolbarClipTargets: HTMLElement[] = [];
    const tabPanes: HTMLElement[] = [];
    let headerGapPx = DEFAULT_SWARM_HEADER_GAP_PX;
    let mainPaddingBottomPx = DEFAULT_SWARM_MAIN_PAD_BOTTOM_PX;
    let headerEl: HTMLElement | null = null;
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(SWARM_HEADER_SEL)) {
        if (!el.isConnected || el.closest(OWNED)) continue;
        headerEl = el;
        break;
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(SWARM_HEADER_CLIP_PANE_SEL)) {
        if (el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) continue;
        headerClipTargets.push(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(SWARM_TOOLBAR_CLIP_FEED_SEL)) {
        if (el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) continue;
        toolbarClipTargets.push(el);
      }
      for (const el of this.doc.querySelectorAll<HTMLElement>(SWARM_TAB_PANE_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) continue;
        tabPanes.push(el);
      }
      const anchor = headerClipTargets[0] ?? toolbarClipTargets[0] ?? null;
      const main =
        anchor?.closest<HTMLElement>(SWARM_MAIN_SEL) ??
        this.doc.querySelector<HTMLElement>(`${SWARM_BOARD_SEL} > ${SWARM_MAIN_SEL}`) ??
        null;
      if (main) {
        const st = this.safeComputedStyle(main);
        const padTop = Number.parseFloat(st?.paddingTop ?? '');
        if (Number.isFinite(padTop) && padTop >= 0) {
          headerGapPx = padTop;
        }
        const padBottom = Number.parseFloat(st?.paddingBottom ?? '');
        if (Number.isFinite(padBottom) && padBottom >= 0) {
          mainPaddingBottomPx = padBottom;
        }
      }
    } catch {
      // Ignore query failures.
    }
    return {
      headerClipTargets,
      toolbarClipTargets,
      headerGapPx,
      headerEl,
      mainPaddingBottomPx,
      tabPanes,
    };
  }

  /**
   * Collects sticky Swarm board toolbars (`.toolbar` inside `#board`) and their `.stuck` state
   * so `theme-optics` can neutralize the opaque-background `100vmax` spread `box-shadow` trick
   * (which otherwise exposes gray side margins beside the Search bar over transparent Stage) and
   * render only the intended `1px` full-width bottom hairline when stuck.
   */
  collectSwarmToolbars(): SwarmToolbarDescriptor[] {
    const out: SwarmToolbarDescriptor[] = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(SWARM_TOOLBAR_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || !el.closest(SWARM_BOARD_SEL)) continue;
        out.push({ element: el, stuck: el.classList.contains('stuck') });
      }
    } catch {
      // Ignore query failures.
    }
    return out;
  }

  /**
   * Collects visible Swarm Honeycomb Hive stages (`.hv-stage` inside `#board`) and parses exact
   * flat-top hexagon geometry + task completion progress from `.hv-svg > path.hv-cell[data-c]`.
   * Enforces a hard performance cap (`mode !== 'tiny'`, `1 <= cells <= 19`, `R >= 36px`).
   */
  collectSwarmHiveStages(): SwarmHiveStageDescriptor[] {
    const out: SwarmHiveStageDescriptor[] = [];
    const coordPairRe = /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g;

    const parseHexFromPath = (
      d: string
    ): { cx: number; cy: number; circumradius: number; width: number; height: number } | null => {
      if (!d) return null;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let count = 0;
      coordPairRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = coordPairRe.exec(d)) !== null) {
        const x = Number.parseFloat(m[1]);
        const y = Number.parseFloat(m[2]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        count += 1;
      }
      if (count < 6) return null;
      const width = maxX - minX;
      const height = maxY - minY;
      if (width < 12 || height < 10) return null;
      return {
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
        circumradius: width * 0.5,
        width,
        height,
      };
    };

    const parseProgress = (progEl: SVGElement | null): number => {
      if (!progEl) return 0;
      const raw = progEl.getAttribute('stroke-dasharray') ?? '';
      const first = Number.parseFloat(raw.trim().split(/[\s,]+/)[0] ?? '');
      if (!Number.isFinite(first)) return 0;
      return Math.max(0, Math.min(1, first));
    };

    try {
      for (const stageEl of this.doc.querySelectorAll<HTMLElement>(SWARM_HIVE_STAGE_SEL)) {
        if (!stageEl.isConnected || stageEl.closest(OWNED) || !stageEl.closest(SWARM_BOARD_SEL)) {
          continue;
        }
        if (!this.isVisibleInTree(stageEl, 8, false, true)) continue;
        const rootEl = stageEl.closest<HTMLElement>('.hv');
        const svgEl = stageEl.querySelector<SVGElement>(':scope > svg.hv-svg, :scope > .hv-svg');
        if (!rootEl || !svgEl) continue;

        const viewEl = stageEl.closest<HTMLElement>('.hv-view');
        const beesEl = stageEl.querySelector<HTMLElement>(':scope > .hv-bees');
        const selRingEl = svgEl.querySelector<SVGElement>('path.hv-selring, .hv-selring');

        const rawSize = rootEl.getAttribute('data-size') ?? 'full';
        const sizeMode: 'full' | 'mid' | 'tiny' =
          rawSize === 'tiny' ? 'tiny' : rawSize === 'mid' ? 'mid' : 'full';

        const vbParts = (svgEl.getAttribute('viewBox') ?? '')
          .trim()
          .split(/[\s,]+/)
          .map((v) => Number.parseFloat(v));
        const stageWidth =
          vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0
            ? vbParts[2]
            : Number.parseFloat(stageEl.style.width) || stageEl.offsetWidth || 0;
        const stageHeight =
          vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0
            ? vbParts[3]
            : Number.parseFloat(stageEl.style.height) || stageEl.offsetHeight || 0;

        const cells: SwarmHiveCellDescriptor[] = [];
        let minRadius = Infinity;
        for (const cellEl of svgEl.querySelectorAll<SVGElement>('path.hv-cell[data-c]')) {
          const cellKey = cellEl.getAttribute('data-c') ?? '';
          if (!cellKey) continue;
          const geom = parseHexFromPath(cellEl.getAttribute('d') ?? '');
          if (!geom) continue;
          const nextSib = cellEl.nextElementSibling;
          const progEl =
            nextSib instanceof SVGElement && nextSib.classList.contains('hv-prog') ? nextSib : null;
          const progress = parseProgress(progEl);
          const status: SwarmHiveCellDescriptor['status'] = cellEl.classList.contains('bad')
            ? 'bad'
            : cellEl.classList.contains('warn')
              ? 'warn'
              : cellEl.classList.contains('busy')
                ? 'busy'
                : cellEl.classList.contains('full')
                  ? 'full'
                  : 'default';
          if (geom.circumradius < minRadius) minRadius = geom.circumradius;
          cells.push({
            cellKey,
            cellEl,
            progEl,
            cx: geom.cx,
            cy: geom.cy,
            circumradius: geom.circumradius,
            width: geom.width,
            height: geom.height,
            progress,
            status,
            selected: cellEl.classList.contains('sel'),
          });
        }

        const eligible =
          sizeMode !== 'tiny' &&
          cells.length > 0 &&
          cells.length <= SWARM_HIVE_MAX_GLASS_CELLS &&
          minRadius >= SWARM_HIVE_MIN_GLASS_RADIUS_PX;

        out.push({
          rootEl,
          viewEl,
          stageEl,
          svgEl,
          beesEl,
          selRingEl,
          stageWidth,
          stageHeight,
          sizeMode,
          eligible,
          cells,
        });
      }
    } catch {
      // Ignore query failures.
    }
    return out;
  }

  /**
   * Collects visible local cross-origin sub-panel `<iframe>` targets (`plugin://`, `vscode-webview://`,
   * `webview://`) inside the primary workbench so `theme-optics` can project OS-derived pointer
   * coordinates into each sub-panel's local viewport across the divider seamlessly.
   */
  collectSubPanelIframes(): SubPanelIframeTarget[] {
    const out: SubPanelIframeTarget[] = [];
    const seen = new Set<HTMLIFrameElement>();
    try {
      for (const iframe of this.doc.querySelectorAll<HTMLIFrameElement>(SUBPANEL_IFRAME_SEL)) {
        if (seen.has(iframe) || !iframe.isConnected || iframe.closest(OWNED)) continue;
        const src = (iframe.getAttribute('src') ?? iframe.src ?? '').trim();
        if (!LOCAL_SUBPANEL_SCHEME_RE.test(src)) continue;
        if (!this.isVisibleInTree(iframe, 8)) continue;
        const rect = safeRect(iframe);
        if (!rect || rect.width < 8 || rect.height < 8) continue;

        let targetOrigin = '*';
        try {
          const parsed = new URL(src);
          if (parsed.origin && parsed.origin !== 'null') {
            targetOrigin = parsed.origin;
          } else if (parsed.protocol && parsed.host) {
            targetOrigin = `${parsed.protocol}//${parsed.host}`;
          } else {
            const m = /^((?:plugin|vscode-webview|webview):\/\/[^/?#\s]+)/i.exec(src);
            if (m?.[1]) {
              targetOrigin = m[1];
            }
          }
        } catch {
          const m = /^((?:plugin|vscode-webview|webview):\/\/[^/?#\s]+)/i.exec(src);
          targetOrigin = m?.[1] ?? '*';
        }
        seen.add(iframe);
        out.push({ iframe, targetOrigin, rect });
      }
    } catch {
      // Ignore query failures.
    }
    return out;
  }

  /**
   * Collects all active, visible native browser-hole elements (`[data-browser-hole]`
   * excluding `"false"`) where Electron composites a native `WebContentsView` behind or
   * over the renderer window.
   */
  collectBrowserHoleElements(): HTMLElement[] {
    const candidates: HTMLElement[] = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(BROWSER_HOLE_ACTIVE_SEL)) {
        if (el.closest(OWNED)) continue;
        if (!this.isVisibleInTree(el)) continue;
        candidates.push(el);
      }
    } catch {
      // Ignore query errors on detached documents.
    }
    if (candidates.length <= 1) return candidates;
    return candidates.filter(
      (el) => !candidates.some((other) => other !== el && other.contains(el))
    );
  }

  /**
   * Returns viewport bounding rectangles of all active visible browser-hole regions so
   * Plane 0 (`#apogee-bg-stage`) can punch exact `evenodd` cutouts allowing native Electron
   * `WebContentsView` pages to remain visible even when overlays drop them to `zOrder === 0`.
   */
  collectBrowserHoleRects(): BoxRect[] {
    const rects: BoxRect[] = [];
    for (const el of this.collectBrowserHoleElements()) {
      const rect = safeRect(el);
      if (rect && rect.width >= 8 && rect.height >= 8) {
        rects.push(rect);
      }
    }
    return rects;
  }

  /**
   * Returns `true` whenever a native Electron browser hole is active in the document.
   */
  hasActiveBrowserHole(): boolean {
    if (this.doc.body?.getAttribute('data-has-browser-hole') === 'true') {
      return true;
    }
    return this.collectBrowserHoleElements().length > 0;
  }

  /**
   * Collects visible non-glass `[role="dialog"]` / `[role="alertdialog"]` viewport rects so
   * Plane-3 `GlassPointLightEngine` cleanly masks out highlights behind opaque host modals.
   */
  collectNonGlassModalOccluders(): BoxRect[] {
    const out: BoxRect[] = [];
    const hasTruthyAttr = (el: Element, attr: string): boolean =>
      el.hasAttribute(attr) && el.getAttribute(attr) !== 'false';
    const isDialogTreeClosed = (el: HTMLElement): boolean => {
      let cur: HTMLElement | null = el;
      while (cur && cur !== this.doc.body && cur !== this.doc.documentElement) {
        if (
          cur === el ||
          cur.matches('[role="dialog"],[role="alertdialog"],[data-modal-shell]')
        ) {
          if (
            cur.hidden ||
            hasTruthyAttr(cur, 'data-closed') ||
            cur.getAttribute('data-state') === 'closed'
          ) {
            return true;
          }
        }
        cur = cur.parentElement;
      }
      return false;
    };
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(MODAL_OCCLUDER_SEL)) {
        if (el.closest(OWNED)) continue;
        if (isDialogTreeClosed(el)) continue;
        const hasEligibleGlassDialogChild =
          el.closest('.settings-modal-container') === null &&
          Array.from(el.querySelectorAll<HTMLElement>(DIALOG_POPUP_SEL)).some(
            (child) =>
              !child.closest(OWNED) &&
              child.closest('.settings-modal-container') === null &&
              !isDialogTreeClosed(child) &&
              this.isVisibleInTree(child, 5, true, true)
          );
        if (
          (el.matches(DIALOG_POPUP_SEL) && el.closest('.settings-modal-container') === null) ||
          el.matches(POPOVER_POPUP_SEL) ||
          el.getAttribute('data-apogee-glass-attached') === '1' ||
          el.hasAttribute('data-apogee-glass-host') ||
          el.hasAttribute('data-apogee-glass-role') ||
          el.querySelector('[data-apogee-glass-plate="1"]') !== null ||
          hasEligibleGlassDialogChild
        ) {
          continue;
        }
        const allowAnimatingZeroOpacity =
          hasTruthyAttr(el, 'data-open') || el.closest('.animate-modalFadeIn') !== null;
        if (!this.isVisibleInTree(el, 5, allowAnimatingZeroOpacity, allowAnimatingZeroOpacity)) {
          continue;
        }
        const rect = safeRect(el);
        if (!rect || rect.width < 8 || rect.height < 8) continue;
        out.push(rect);
      }
      return out;
    } catch {
      return out;
    }
  }

  /**
   * Returns active dynamic portal host roots under `document.body` so `theme-optics` can attach
   * lightweight scoped observers for popovers and DOM-child submenus without observing all of body.
   */
  getPortalObservationRoots(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(PORTAL_ROOT_SEL)) {
        if (el.closest(OWNED) || !el.isConnected) continue;
        out.add(el);
      }
      if (this.doc.body) {
        for (const child of Array.from(this.doc.body.children)) {
          if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
          if (child.id === 'root' || child.classList.contains('agy-shell')) continue;
          if (
            child.matches(PORTAL_CHILD_POPUP_SEL) ||
            child.querySelector(PORTAL_CHILD_POPUP_SEL) !== null
          ) {
            out.add(child);
          }
        }
      }
      // Also attach scoped `style` observers onto in-pane Floating UI comment popovers (e.g. PDF
      // annotation & selection comments that start with `visibility: hidden` until positioned).
      const isContainedInOut = (el: HTMLElement): boolean => {
        for (const root of out) {
          if (root === el || root.contains(el)) return true;
        }
        return false;
      };
      for (const el of this.doc.querySelectorAll<HTMLElement>(
        `${COMMENT_PDF_POPOVER_SEL},${COMMENT_BOX_SEL}`
      )) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        if (el.matches(COMMENT_BOX_SEL) && el.closest(COMMENT_INLINE_ROW_SEL) !== null) continue;
        if (isContainedInOut(el)) continue;
        out.add(el);
      }
      return Array.from(out);
    } catch {
      return Array.from(out);
    }
  }

  /**
   * Returns the React-safe outer `justify-end` titlebar action container
   * (`[data-testid="pane-titlebar-toolbar"]`) wrapping `[data-testid="titlebar-more-actions"]`
   * so Apogee Console can embed a native-styled single-letter `A` button cleanly at the
   * rightmost edge (`⋮ [≡] A` in conversations, `⋮ A` on New Conversation).
   */
  getTitleBarActionAnchor(): HTMLElement | null {
    try {
      for (const moreBtn of this.doc.querySelectorAll<HTMLElement>(TITLEBAR_MORE_SEL)) {
        if (moreBtn.closest(OWNED)) continue;
        const st = this.safeComputedStyle(moreBtn);
        if (!isElementVisible(moreBtn, st)) continue;

        const toolbar = moreBtn.closest<HTMLElement>(TITLEBAR_TOOLBAR_SEL);
        if (toolbar && !toolbar.closest(OWNED) && isElementVisible(toolbar, this.safeComputedStyle(toolbar))) {
          return toolbar;
        }
        const grand = moreBtn.parentElement?.parentElement;
        if (grand && !grand.closest(OWNED)) {
          const gst = this.safeComputedStyle(grand);
          if (
            isElementVisible(grand, gst) &&
            (gst?.justifyContent === 'flex-end' || grand.classList.contains('justify-end'))
          ) {
            return grand;
          }
        }
        if (moreBtn.parentElement && !moreBtn.parentElement.closest(OWNED)) {
          return moreBtn.parentElement;
        }
      }

      for (const toolbar of this.doc.querySelectorAll<HTMLElement>(TITLEBAR_TOOLBAR_SEL)) {
        if (toolbar.closest(OWNED)) continue;
        if (isElementVisible(toolbar, this.safeComputedStyle(toolbar))) {
          return toolbar;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Returns deduplicated, non-owned chrome/sidebar split elements whose resizes change
   * Region A (`#apogee-region-a-glass`) geometry (excluding right auxiliary split resizes).
   */
  getRegionAResizeTargets(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    const addSafe = (el: Element | null | undefined) => {
      if (!(el instanceof HTMLElement)) return;
      if (!el.isConnected || el.closest(OWNED)) return;
      out.add(el);
    };
    try {
      let foundSidebarSplit = false;
      for (const split of this.doc.querySelectorAll<HTMLElement>(SIDEBAR_SPLIT_SEL)) {
        if (split.closest(OWNED)) continue;
        foundSidebarSplit = true;
        addSafe(split.firstElementChild);
        addSafe(split.lastElementChild);
      }
      if (!foundSidebarSplit) {
        addSafe(this.getSlot('sidebar'));
      }
      addSafe(this.findSheetElement());
      const titleBar = this.getSlot('titleBar');
      if (titleBar && !titleBar.closest(AUX_SPLIT_SEL)) {
        addSafe(titleBar);
      }
      addSafe(this.getSlot('shell'));
    } catch {
      // Ignore query errors on detached documents.
    }
    return Array.from(out);
  }

  /**
   * Returns deduplicated, non-owned right auxiliary split children (`aux-pane-split`) whose
   * resizes shift Plane 2 surface positions without altering Region A or DOM topology.
   */
  getAuxSplitResizeTargets(): HTMLElement[] {
    const out = new Set<HTMLElement>();
    const addSafe = (el: Element | null | undefined) => {
      if (!(el instanceof HTMLElement)) return;
      if (!el.isConnected || el.closest(OWNED)) return;
      out.add(el);
    };
    try {
      for (const auxSplit of this.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_SEL)) {
        if (auxSplit.closest(OWNED)) continue;
        addSafe(auxSplit.firstElementChild);
        addSafe(auxSplit.lastElementChild);
      }
    } catch {
      // Ignore query errors on detached documents.
    }
    return Array.from(out);
  }

  /**
   * Returns deduplicated, non-owned animated split-pane and chrome elements whose resizes shift
   * Region A (`#apogee-region-a-glass`) and Plane 2 Soft Glass surfaces across the viewport.
   */
  getLayoutResizeTargets(): HTMLElement[] {
    const out = new Set<HTMLElement>(this.getRegionAResizeTargets());
    for (const el of this.getAuxSplitResizeTargets()) {
      out.add(el);
    }
    return Array.from(out);
  }

  /**
   * Returns structural host layout containers to observe for route transitions,
   * sidecar tab switches, sidebar toggle/selection updates, Overview mounts, and titlebar remounts.
   */
  getLayoutObservationRoots(): HTMLElement[] {
    const roots = new Set<HTMLElement>();
    const split = this.findAuxSplitElement();
    if (split) roots.add(split);
    const sheet = this.findSheetElement();
    if (sheet && !roots.has(sheet)) roots.add(sheet);
    const titleBar = this.getSlot('titleBar');
    if (titleBar) roots.add(titleBar);
    const sidebar = this.getSlot('sidebar');
    if (sidebar) roots.add(sidebar);
    try {
      const bottomPanel = this.doc.querySelector<HTMLElement>(BOTTOM_TERMINAL_PANEL_SEL);
      if (bottomPanel && bottomPanel.isConnected && !bottomPanel.closest(OWNED)) {
        roots.add(bottomPanel);
      }
    } catch {
      // Ignore query failures on detached documents.
    }
    const shell = this.getSlot('shell');
    if (shell && roots.size === 0) roots.add(shell);
    // Deduplicate ancestor/descendant overlap (e.g. `.agy-sheet` containing `aux-pane-split`)
    // so subtree MutationObservers never receive and reconcile every mutation twice.
    const list = Array.from(roots);
    return list.filter((el) => !list.some((other) => other !== el && other.contains(el)));
  }

  /**
   * Returns `true` while Antigravity's auxiliary split pane (`[data-testid="aux-pane-split"]`)
   * is actively running a native maximize, restore, open, or close width/height transition.
   */
  isAuxSplitTransitioning(): boolean {
    try {
      const splits = this.findAuxSplitElements();
      for (let i = 0; i < splits.length; i += 1) {
        const val = splits[i].getAttribute('data-split-transition');
        if (val && val !== 'false') return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Collects virtualized sticky `.bg-background` file headers inside `[data-side-panel-body]`
   * (e.g. Code Review diff file headers) so they stay transparent over Plane 0 when in-flow and
   * activate a frosted backdrop strictly on the single stuck top header via `@container scroll-state`.
   */
  collectSidePanelStickyHeaders(): SidePanelStickyHeaderTargets {
    const wraps = new Set<HTMLElement>();
    const headers = new Set<HTMLElement>();
    const inners = new Set<HTMLElement>();
    const body = this.doc.body;
    const docEl = this.doc.documentElement;
    try {
      for (const header of this.doc.querySelectorAll<HTMLElement>(SIDE_PANEL_STICKY_HEADER_SEL)) {
        if (
          !header.isConnected ||
          header.closest(OWNED) ||
          header.closest(BROWSER_HOLE_ACTIVE_SEL) ||
          header.matches(FILE_VIEWER_RECONNECTING_BANNER_SEL) ||
          header.closest(FILE_VIEWER_RECONNECTING_BANNER_SEL) !== null
        ) {
          continue;
        }
        const parent = header.parentElement;
        const hasStickyParent =
          parent !== null &&
          parent !== body &&
          parent !== docEl &&
          parent.closest(OWNED) === null &&
          (parent.style.position === 'sticky' ||
            parent.classList.contains('sticky') ||
            this.safeComputedStyle(parent)?.position === 'sticky');
        if (hasStickyParent && parent) {
          wraps.add(parent);
          headers.add(header);
          for (const child of Array.from(header.children)) {
            if (
              child instanceof HTMLElement &&
              child.classList.contains('bg-background') &&
              child.closest(OWNED) === null
            ) {
              inners.add(child);
            }
          }
        } else if (
          header.firstElementChild instanceof HTMLElement &&
          header.firstElementChild.closest(OWNED) === null
        ) {
          wraps.add(header);
          headers.add(header.firstElementChild);
        } else {
          headers.add(header);
        }
      }
    } catch {
      // Ignore query failures on detached documents.
    }
    return {
      wraps: Array.from(wraps),
      headers: Array.from(headers),
      inners: Array.from(inners),
    };
  }

  /**
   * Collects three-layer auxiliary split panes (`aux-pane-split[data-split-three-layer-slide="true"]`)
   * and their overlaid main pane (`[data-split-fill-edge]`) + sliding side pane so `theme-optics`
   * can clip/hide the covered main pane cleanly behind a transparent maximized side panel.
   */
  collectAuxSplitOverlayPanes(): AuxSplitOverlayDescriptor[] {
    const out: AuxSplitOverlayDescriptor[] = [];
    try {
      for (const splitRoot of this.doc.querySelectorAll<HTMLElement>(AUX_SPLIT_THREE_LAYER_SEL)) {
        if (!splitRoot.isConnected || splitRoot.closest(OWNED)) continue;
        let overlaidPane: HTMLElement | null = null;
        let slidingPane: HTMLElement | null = null;
        for (const child of Array.from(splitRoot.children)) {
          if (!(child instanceof HTMLElement) || child.closest(OWNED)) continue;
          if (child.hasAttribute('data-split-sash')) continue;
          if (!overlaidPane && child.hasAttribute('data-split-fill-edge')) {
            overlaidPane = child;
          } else if (!slidingPane) {
            slidingPane = child;
          }
        }
        if (!overlaidPane || overlaidPane.getAttribute('data-has-browser-hole') === 'true') {
          continue;
        }
        const rawEdge = (overlaidPane.getAttribute('data-split-fill-edge') ?? '').trim().toLowerCase();
        const fillEdge: AuxSplitOverlayDescriptor['fillEdge'] =
          rawEdge === 'left' || rawEdge === 'top' || rawEdge === 'bottom' ? rawEdge : 'right';
        const rawTrans = (splitRoot.getAttribute('data-split-transition') ?? '').trim().toLowerCase();
        const transition: AuxSplitOverlayDescriptor['transition'] =
          rawTrans === 'maximizing' || rawTrans === 'restoring' ? rawTrans : null;
        const overlaid = overlaidPane.getAttribute('data-split-overlaid') === 'true';
        out.push({
          splitRoot,
          overlaidPane,
          slidingPane,
          fillEdge,
          transition,
          overlaid,
        });
      }
    } catch {
      // Ignore query failures on detached documents.
    }
    return out;
  }

  /**
   * Collects all connected `.agy-floating-composer-presence` wrappers so `theme-optics` can
   * neutralize their native `opacity: 0 -> 1` Backdrop Root prior to reveal.
   */
  collectFloatingComposerPresences(): HTMLElement[] {
    const out: HTMLElement[] = [];
    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(COMPOSER_FLOATING_PRESENCE_SEL)) {
        if (!el.isConnected || el.closest(OWNED) || el.closest(BROWSER_HOLE_ACTIVE_SEL)) continue;
        out.push(el);
      }
    } catch {
      // Ignore query errors on detached documents.
    }
    return out;
  }

  /**
   * Discovers live Antigravity xterm.js terminal instances across both right side-panel terminal
   * tabs and bottom terminal panels (including split terminal panes) by walking React's live
   * `__reactFiber$*` tree and duck-typing the public xterm `Terminal` contract + PTY `process`.
   */
  collectTerminalHandles(): HostTerminalHandle[] {
    const out: HostTerminalHandle[] = [];
    const seenTerminals = new Set<HostXtermTerminal>();
    const viewElCtor = this.doc.defaultView?.HTMLElement ?? HTMLElement;

    const isXtermTerminal = (val: unknown, containerEl: HTMLElement): val is HostXtermTerminal => {
      if (!val || typeof val !== 'object') return false;
      const t = val as Record<string, unknown>;
      if (
        typeof t.open !== 'function' ||
        typeof t.resize !== 'function' ||
        typeof t.refresh !== 'function' ||
        typeof t.dispose !== 'function'
      ) {
        return false;
      }
      if (typeof t.cols !== 'number' || typeof t.rows !== 'number') return false;
      if (!t.options || typeof t.options !== 'object' || !('fontFamily' in t.options)) {
        return false;
      }
      const termEl = t.element;
      if (!(termEl instanceof viewElCtor || termEl instanceof HTMLElement)) {
        return false;
      }
      return containerEl.contains(termEl);
    };

    try {
      for (const el of this.doc.querySelectorAll<HTMLElement>(TERMINAL_ACTIVE_SEL)) {
        if (!el.isConnected || el.closest(OWNED)) continue;
        const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
        if (!fiberKey) continue;

        let fiber: Record<string, unknown> | null =
          ((el as unknown as Record<string, unknown>)[fiberKey] as Record<string, unknown> | null) ??
          null;
        let componentFiber: Record<string, unknown> | null = null;
        let processObj: HostTerminalProcess | null = null;

        for (let hop = 0; hop <= 6 && fiber && typeof fiber === 'object'; hop += 1) {
          const props = fiber.memoizedProps as Record<string, unknown> | null | undefined;
          const proc = props?.process as Record<string, unknown> | null | undefined;
          if (proc && typeof proc === 'object' && typeof proc.resize === 'function') {
            componentFiber = fiber;
            processObj = proc as unknown as HostTerminalProcess;
            break;
          }
          const next = fiber.return;
          fiber = next && typeof next === 'object' ? (next as Record<string, unknown>) : null;
        }
        if (!componentFiber || !processObj) continue;

        let hookNode: Record<string, unknown> | null =
          (componentFiber.memoizedState as Record<string, unknown> | null | undefined) ?? null;
        const visitedHooks = new Set<object>();
        let matchedTerminal: HostXtermTerminal | null = null;

        for (let i = 0; i < 40 && hookNode && typeof hookNode === 'object'; i += 1) {
          if (visitedHooks.has(hookNode)) break;
          visitedHooks.add(hookNode);
          const stateVal = hookNode.memoizedState;
          if (isXtermTerminal(stateVal, el)) {
            matchedTerminal = stateVal;
            break;
          }
          if (stateVal && typeof stateVal === 'object' && 'current' in stateVal) {
            const curVal = (stateVal as { current?: unknown }).current;
            if (isXtermTerminal(curVal, el)) {
              matchedTerminal = curVal;
              break;
            }
          }
          const nextHook = hookNode.next;
          hookNode =
            nextHook && typeof nextHook === 'object'
              ? (nextHook as Record<string, unknown>)
              : null;
        }

        if (!matchedTerminal || seenTerminals.has(matchedTerminal)) continue;
        seenTerminals.add(matchedTerminal);
        out.push({
          containerEl: el,
          terminal: matchedTerminal,
          process: processObj,
        });
      }
    } catch {
      // Ignore DOM/React fiber inspection errors on detached documents.
    }

    return out;
  }

  /**
   * Measures a terminal's single-cell CSS width & height from `.xterm-screen` as a public-DOM
   * fallback when `terminal._core._renderService.dimensions.css.cell` is unavailable.
   */
  measureTerminalScreenCellSize(
    terminal: HostXtermTerminal
  ): { width: number; height: number } | null {
    const termEl = terminal.element;
    if (!termEl || !termEl.isConnected) return null;
    if (!Number.isFinite(terminal.cols) || terminal.cols <= 0) return null;
    if (!Number.isFinite(terminal.rows) || terminal.rows <= 0) return null;
    try {
      const screenEl = termEl.querySelector<HTMLElement>(TERMINAL_SCREEN_SEL);
      if (!screenEl) return null;
      const rect = safeRect(screenEl);
      if (!rect || rect.width <= 0 || rect.height <= 0) return null;
      const width = rect.width / terminal.cols;
      const height = rect.height / terminal.rows;
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
        return null;
      }
      return { width, height };
    } catch {
      return null;
    }
  }

  /**
   * Returns `true` when any `childList` mutation adds a terminal mount container or `.xterm` root
   * (strictly ignoring high-frequency row/text churn inside an already-mounted terminal).
   */
  hasTerminalMutation(records: readonly MutationRecord[]): boolean {
    try {
      for (const rec of records) {
        if (rec.type !== 'childList' || rec.addedNodes.length === 0) continue;
        for (let i = 0; i < rec.addedNodes.length; i += 1) {
          const node = rec.addedNodes[i];
          if (!(node instanceof Element)) continue;
          if (node.getAttribute('data-apogee-owned') === '1') continue;
          if (node.matches(TERMINAL_ANY_SEL) || node.querySelector(TERMINAL_ANY_SEL) !== null) {
            return true;
          }
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * Identifies high-frequency streaming assistant prose / markdown / code / elapsed timer /
   * Monaco editor nodes so layout observers can skip redundant Soft Glass rescans during token
   * streaming or diff resizing.
   */
  isStreamingTextMutationTarget(node: Node | null): boolean {
    if (!node) return false;
    const el = node instanceof HTMLElement ? node : node.parentElement;
    if (!el) return false;
    return el.closest(STREAMING_TEXT_SEL) !== null;
  }

  /**
   * Identifies high-frequency streaming mutation records that cannot affect Apogee's Soft Glass
   * surfaces, stage-clear backdrops, or popups:
   * 1. Any mutation inside `STREAMING_TEXT_SEL` (`[data-markdown-root]`, `pre`, `code`, `.monaco-editor`,
   *    `tool-group-elapsed`, etc.).
   * 2. Pure non-structural `childList` churn inside `[data-testid="agent-response"]` (e.g. streamed
   *    prose/thinking/focus/tool-status rows whose added/removed nodes contain zero Soft Glass cards,
   *    `.bg-background` backdrops, `iframe`s, popups, or already-managed Apogee elements).
   */
  isIgnorableStreamingMutationRecord(rec: MutationRecord | null | undefined): boolean {
    if (!rec) return false;
    const isStreamingTarget = this.isStreamingTextMutationTarget(rec.target);
    if (rec.type !== 'childList') {
      if (
        isStreamingTarget &&
        rec.type === 'attributes' &&
        rec.attributeName &&
        POPUP_MUTATION_ATTRS.has(rec.attributeName) &&
        rec.target instanceof Element &&
        (rec.target.matches(COMMENT_SURFACE_SEL) ||
          rec.target.closest(COMMENT_SURFACE_SEL) !== null)
      ) {
        return false;
      }
      return isStreamingTarget;
    }
    const targetEl =
      rec.target instanceof HTMLElement ? rec.target : (rec.target?.parentElement ?? null);
    if (!isStreamingTarget && (!targetEl || targetEl.closest(AGENT_RESPONSE_SEL) === null)) {
      return false;
    }
    const hasStructuralNode = (nodes: NodeList | readonly Node[] | null | undefined): boolean => {
      if (!nodes || typeof nodes.length !== 'number') return false;
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!(node instanceof Element)) continue;
        if (
          node.matches(AGENT_RESPONSE_STRUCTURAL_SEL) ||
          node.querySelector(AGENT_RESPONSE_STRUCTURAL_SEL) !== null
        ) {
          return true;
        }
      }
      return false;
    };
    return !hasStructuralNode(rec.addedNodes) && !hasStructuralNode(rec.removedNodes);
  }

  inspectDiagnostics(surfaceRole: SurfaceRole = 'primary'): HostDiagnostics {
    const foundSlots: HostSlotId[] = [];
    const missingSlots: HostSlotId[] = [];
    for (const id of Object.keys(SLOT_SELECTORS) as HostSlotId[]) {
      (this.getSlot(id) ? foundSlots : missingSlots).push(id);
    }

    let sameOriginFrames = 0;
    let crossOriginFrames = 0;
    for (const f of this.doc.querySelectorAll('iframe')) {
      if (f.closest(OWNED)) continue;
      try {
        if (f.contentDocument) sameOriginFrames += 1;
        else crossOriginFrames += 1;
      } catch {
        crossOriginFrames += 1;
      }
    }

    const prefixes = new Set<string>();
    try {
      const st = getComputedStyle(this.doc.documentElement);
      for (let i = 0; i < st.length && prefixes.size < 12; i += 1) {
        const p = st.item(i);
        if (!p.startsWith('--') || p.startsWith('--apogee-')) continue;
        const m = /^(--[a-z0-9]+)-/i.exec(p);
        if (m?.[1]) prefixes.add(m[1]);
      }
    } catch {
      // Ignore restricted computed style inspection.
    }

    return {
      surfaceRole,
      colorScheme: this.detectHostColorScheme(),
      urlScheme: location?.protocol || 'unknown:',
      foundSlots,
      missingSlots,
      sameOriginFrames,
      crossOriginFrames,
      detectedTokenPrefixes: Array.from(prefixes).sort(),
    };
  }
}
