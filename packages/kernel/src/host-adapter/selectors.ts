import type { HostRoleQuery, HostSlotId, ObservedHostAttributes } from './types';

export const tid = (id: string): string => `[data-testid="${id}"]`;
export const OWNED =
  '[data-apogee-owned="1"],#apogee-stage-root,#apogee-bg-stage,#apogee-region-a-glass,[data-apogee-glass-plate="1"],[data-apogee-glass-light="1"],#apogee-console-root,#apogee-console-host';

export const SLOT_SELECTORS: Record<HostSlotId, string> = {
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

export const ROLE_SELECTORS: Record<HostRoleQuery, string> = {
  cardSurface: `${tid('message-card')},${tid('artifact-card')},${tid('tool-call-card')},${tid('swarm-card')},.surface-card`,
  codeBlock: `${tid('code-block')},.rendered-markdown pre,.monaco-editor`,
  messageBubble: `${tid('user-message-bubble')},.agy-user-bubble,${tid('chat-message')},${tid('user-message')},${tid('assistant-message')}`,
};

export const SHEET_SEL = '.agy-sheet';
export const INSET_SHELL_SEL = '.agy-inset-shell';
export const MAIN_HEADER_SEL = '[data-main-content-header="true"],[data-main-content-header]';
export const MAIN_BODY_SEL = '[data-main-content-body="true"],[data-main-content-body]';
export const SIDE_PANEL_BODY_SEL = '[data-side-panel-body]';
export const SIDE_PANEL_STRIP_SEL = '[data-side-panel-strip]';
export const TILING_PANE_SEL = '[data-tiling-pane]';
export const PANE_ID_SEL = '[data-pane-id]';
export const SPLIT_SASH_SEL = '[data-split-sash]';
export const HOISTED_SLOT_RIM_SEL = '[data-hoisted-slot-rim="side"]';
export const BROWSER_HOLE_ACTIVE_SEL = '[data-browser-hole]:not([data-browser-hole="false"])';
export const BROWSER_OCCLUDER_ATTR = 'data-browser-occluder';
export const BROWSER_HOLE_ANCESTOR_SIBLING_SEL =
  '.browser-hole-ancestor[data-has-browser-hole="true"] > :not([data-has-browser-hole="true"]):not(.absolute):not(.fixed)';
export const BOTTOM_TERMINAL_PANEL_SEL = tid('bottom-terminal-panel');
export const SPLIT_PANES_TERMINAL_SEL = `[data-split-panes] ${SHEET_SEL}[data-sheet-inset] [data-main-content-body] > ${BOTTOM_TERMINAL_PANEL_SEL}`;
export const REGION_B_BODY_SEL = `${MAIN_BODY_SEL},${SIDE_PANEL_BODY_SEL},${TILING_PANE_SEL},${HOISTED_SLOT_RIM_SEL},${SIDE_PANEL_STRIP_SEL},${BOTTOM_TERMINAL_PANEL_SEL}`;
export const SIDEBAR_NAV_SEL = 'div[role="navigation"].bg-sidebar,nav.bg-sidebar,[role="navigation"].bg-sidebar';
export const SIDEBAR_SPLIT_SEL = tid('sidebar-split');
export const AUX_SPLIT_SEL = tid('aux-pane-split');
export const AUX_SPLIT_THREE_LAYER_SEL = `${AUX_SPLIT_SEL}[data-split-three-layer-slide="true"]`;
export const AUX_SPLIT_CANVAS_WRAPPER_SEL = `${AUX_SPLIT_SEL} [data-split-sized] > .browser-hole-ancestor`;
export const SIDE_PANEL_STICKY_HEADER_LOCAL_SEL = '.bg-background.sticky,.bg-background[style*="sticky"]';
export const SIDE_PANEL_STICKY_HEADER_SEL = `${SIDE_PANEL_BODY_SEL} .bg-background.sticky,${SIDE_PANEL_BODY_SEL} .bg-background[style*="sticky"]`;
export const SIDE_PANEL_STICKY_PROTECTED_SEL = `${SIDE_PANEL_BODY_SEL} .sticky,${SIDE_PANEL_BODY_SEL} [style*="sticky"]`;
export const TITLEBAR_MORE_SEL = tid('titlebar-more-actions');
export const TITLEBAR_TOOLBAR_SEL = tid('pane-titlebar-toolbar');
export const TOP_RIGHT_ACTION_BTN_SEL = `${tid('toggle-aux-sidebar')},${tid('toggle-maximize-pane')}`;
export const WINDOW_CONTROLS_CHROME_SEL = `${tid('window-controls-reserve')},${tid('custom-window-controls')}`;
export const BACKDROP_UNLOCK_SCROLLER_SEL = `${tid('conversation-view')},${tid('autoscroll-viewport')}`;
export const CONVERSATION_TOP_FADE_VIEWPORT_SEL = tid('autoscroll-viewport');
export const COMPOSER_OUTER_SEL = '.surface-composer';
export const COMPOSER_CARD_SEL = '.surface-composer-card';
export const COMPOSER_FLOATING_PILL_SEL = '.agy-floating-composer-pill';
export const COMPOSER_FLOATING_WRAPPER_SEL = `${tid('aux-pane-floating-composer')},.agy-floating-composer-expanded`;
export const COMPOSER_FLOATING_SHELF_SEL = `${tid('aux-pane-floating-composer-shelf')},.agy-floating-composer-shelf-wrap`;
export const COMPOSER_FLOATING_PRESENCE_SEL = `${tid('aux-pane-floating-composer-presence')},.agy-floating-composer-presence`;
export const COMPOSER_FLOATING_ANY_SEL = `${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL},${COMPOSER_FLOATING_PILL_SEL},${COMPOSER_OUTER_SEL}[data-mode="collapsed"]`;
export const COMPOSER_CONTEXT_BAR_SEL = tid('input-box-bottom-toolbar');
export const COMPOSER_SNOW_SEL = tid('holiday-snow-overlay');
export const COMPOSER_SNOW_DISMISS_SEL = tid('holiday-frost-dismiss-button');
export const COMPOSER_FROST_SEL = tid('holiday-frost-overlay');
export const PLUGIN_THEME_WALLPAPER_SEL =
  '[data-plugin-theme-wallpaper="home"],[data-plugin-theme-wallpaper="chat"]';
export const PLUGIN_THEME_HOME_FROSTED_SEL = '.home-greeting-title.home-greeting-frosted';
export const PLUGIN_THEME_HOME_GLOW_SHEET_SEL = 'body[data-agy-home-glow] .agy-sheet';
export const PLUGIN_THEME_HOME_MARKER_SEL = '.agy-home';
export const TAKEOVER_FRAME_SEL = '.agy-takeover-frame';
export const TAKEOVER_CARD_SEL = '.agy-takeover-card';
export const ARCHIVED_CHAT_BANNER_SEL = tid('archived-chat-banner');
export const COMPOSER_TRAY_CARD_EXPLICIT_SEL = [
  tid('queued-messages-card'),
  tid('input-box-notification-card'),
  tid('dictation-native-audio-prompt'),
  tid('remote-agents-admin-disabled-banner'),
  tid('local-agents-admin-disabled-banner'),
  tid('workflow-deprecation-banner'),
  tid('location-composer-banner'),
  tid('feature-banner'),
].join(',');
export const COMPOSER_TRAY_CARD_SCOPED_SEL = `${tid('agent-input-box')} > .hidden-if-empty > .rounded-2xl.bg-card`;
export const COMPOSER_TRAY_CARD_SEL = `${COMPOSER_TRAY_CARD_EXPLICIT_SEL},${COMPOSER_TRAY_CARD_SCOPED_SEL}`;
export const TERMINAL_ACTIVE_SEL = tid('terminal-active');
export const TERMINAL_XTERM_SEL = '.xterm';
export const TERMINAL_SCREEN_SEL = '.xterm-screen';
export const TERMINAL_ANY_SEL = `${TERMINAL_ACTIVE_SEL},${TERMINAL_XTERM_SEL}`;
export const USER_BUBBLE_SEL = `${tid('user-message-bubble')},.agy-user-bubble`;
export const CHANGED_FILES_CARD_SEL = tid('changed-files-card');
export const CHANGED_FILES_CARD_HEADER_SEL = tid('changed-files-card-header');
export const ARTIFACT_CARD_SEL = `${tid('artifact-card')},${tid('bubble-artifact-card')}`;
export const STEP_PLAN_SEL = tid('step-plan');
export const CODE_BLOCK_SURFACE_SEL = '.md-code-surface,.mermaid-wrapper';
export const CODE_BLOCK_EXCLUDED_ANCESTOR_SEL =
  '[role="dialog"],[role="alertdialog"],.settings-modal-container,[data-select-popup],[role="listbox"],[data-hover-card-popup],[data-popover-popup],[role="menu"]';
export const TOGGLE_GROUP_SEL = `[data-slot="toggle-group"],${tid('code-block-preview-toggle')}`;
export const SEGMENTED_EXPLICIT_SEL = [
  '[data-slot="toggle-group"]',
  tid('code-block-preview-toggle'),
  tid('plugins-tabs'),
  tid('customizations-environment-switcher'),
].join(',');
export const SEGMENTED_SEMANTIC_SEL = '[role="tablist"],[role="radiogroup"],[role="group"]';
export const SEGMENTED_ALL_CANDIDATE_SEL = `${SEGMENTED_EXPLICIT_SEL},${SEGMENTED_SEMANTIC_SEL}`;
export const SEGMENTED_EXCLUDED_CONTAINER_SEL = `${tid('editor-tabs')},.tabs-and-actions-container`;
export const SEGMENTED_EXCLUDED_ANCESTOR_SEL = [
  OWNED,
  BROWSER_HOLE_ACTIVE_SEL,
  '[data-has-browser-hole="true"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-select-popup]',
  '.monaco-editor',
  '.xterm',
  'pre',
  'code',
].join(',');
export const SEGMENTED_ITEM_TAG_SEL = 'button,a,[role="tab"],[role="radio"]';
export const MEDIA_VIEWPORT_TOOLBAR_SEL = tid('media-viewport-toolbar');
export const AGENT_BROWSER_BANNER_SEL = tid('agent-browser-cross-window-banner');
export const TOOLBAR_CLEAR_SEL = `${MEDIA_VIEWPORT_TOOLBAR_SEL},${AGENT_BROWSER_BANNER_SEL}`;
export const MEDIA_ZOOM_CONTROLS_SEL = tid('media-zoom-controls');
export const FILE_VIEWER_RECONNECTING_BANNER_SEL = tid('file-viewer-reconnecting-banner');
export const SIDECARS_VIEW_SEL = tid('sidecars-view');
export const NEW_SIDECAR_MODAL_SEL = tid('new-sidecar-modal');
export const REMOTE_AUTOMATION_CARD_SEL = tid('remote-automation-chat-card');
export const AUTOMATION_HEADER_CONTROL_SEL = `${tid('sidecar-create-with-prompt')},${tid('sidecar-new-button')}`;
export const AUTOMATION_TRIGGER_ANCHOR_SEL = `${tid('automation-schedule-editor')},${tid('new-sidecar-add-trigger')}`;
export const AUTOMATION_PROMPT_TEXTAREA_SEL = `textarea${tid('new-sidecar-prompt')}`;
export const PLUGIN_DETAIL_SEL = tid('plugin-detail');
export const PLUGINS_TABS_SEL = tid('plugins-tabs');
export const PLUGINS_ENV_SWITCHER_SEL = tid('customizations-environment-switcher');
export const PLUGINS_SEARCH_INPUT_SEL = tid('customizations-search');
export const PLUGINS_SEARCH_FIELD_SEL = '.agy-field';
export const PLUGINS_FILTER_BTN_SEL = tid('marketplace-filter-button');
export const PLUGINS_MARKETPLACE_SEL = tid('customizations-marketplace');
export const PLUGINS_INSTALLED_SEL = tid('customizations-installed');
export const PLUGINS_PAGE_MARKER_SEL = [
  PLUGIN_DETAIL_SEL,
  PLUGINS_TABS_SEL,
  PLUGINS_MARKETPLACE_SEL,
  PLUGINS_INSTALLED_SEL,
  PLUGINS_SEARCH_INPUT_SEL,
].join(',');
export const PLUGINS_SPOTLIGHT_CARD_SEL = `${tid('featured-carousel')} .agy-spotlight-card,.agy-spotlight-host > .agy-spotlight-card`;
export const PLUGINS_SPOTLIGHT_STAGE_SEL = '.agy-spotlight-stage';
export const PLUGINS_SPOTLIGHT_TILE_SEL = '.agy-spotlight-sway-shell';
export const PLUGIN_SUGGESTED_PROMPT_LIST_SEL = tid('plugin-suggested-prompt-list');
export const PAGE_GLASS_EXCLUDED_ANCESTOR_SEL =
  '[role="dialog"],[role="alertdialog"],.settings-modal-container';
export const OVERVIEW_HOST_SEL = [
  tid('overview-panel-host-sibling'),
  tid('overview-panel-host-gutter'),
  tid('overview-panel-host-overlay'),
].join(',');
export const OVERVIEW_PANEL_SEL = tid('overview-panel');
export const OVERVIEW_CARD_SEL = `${tid('overview-panel-overview-card')},${tid('overview-panel-host-header')}`;
export const MENU_POPUP_SEL = [
  '[role="menu"].agy-overlay',
  `[role="menu"]${tid('permissions-menu')}`,
  '[data-base-ui-portal] [role="menu"]',
  '[data-radix-portal] [role="menu"]',
  '[data-floating-ui-portal] [role="menu"]',
].join(',');
export const SELECT_POPUP_SEL = '[data-select-popup]';
export const MENTION_MENU_SEL = '[role="listbox"][data-mention-menu]';
export const CHAT_MENTION_MENU_SEL = '[role="listbox"][data-chat-mention-menu]';
export const COMMENT_BOX_SEL = tid('comment-box');
export const COMMENT_CARD_SEL = tid('comment-card');
export const COMMENT_SURFACE_SEL = `${COMMENT_BOX_SEL},${COMMENT_CARD_SEL}`;
export const COMMENT_BOX_ROW_SEL = tid('comment-box-row');
export const COMMENT_INLINE_ROW_SEL = `${COMMENT_BOX_ROW_SEL},${tid('comment-thread-row')}`;
export const COMMENT_BUBBLE_POPOVER_SEL = '[data-comment-bubble-popover="true"]';
export const COMMENT_PDF_POPOVER_SEL = tid('pdf-selected-annotation-popover');
export const COMMENTABLE_CONTENT_SEL = tid('commentable-content');
export const POPOVER_POPUP_SEL = [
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
export const RUNNING_ITEMS_CARD_SEL = tid('running-items-card');
export const SETTINGS_MODAL_SEL = '.settings-modal-container';
export const SETTINGS_SIDEBAR_SEL = tid('settings-sidebar');
export const SETTINGS_EXCLUDED_SUBTREE_SEL = `${OWNED},${BROWSER_HOLE_ACTIVE_SEL},[data-has-browser-hole="true"]`;
export const FASTPICK_OR_QUICK_INPUT_RAW_SEL = `${tid('fastpick')},.agy-fastpick,.quick-input-widget`;
export const SETTINGS_GLASS_DIALOG_SEL = [
  '[role="dialog"].agy-dialog.settings-modal-container:not([class*="rounded-none"])',
  '[role="alertdialog"].agy-dialog.settings-modal-container:not([class*="rounded-none"])',
  '[data-modal-shell].agy-dialog.settings-modal-container:not([class*="rounded-none"])',
].join(',');
export const FASTPICK_POPUP_SEL = [
  `${tid('fastpick')}:not(.settings-modal-container):not([class*="rounded-none"])`,
  '.agy-fastpick:not(.settings-modal-container):not([class*="rounded-none"])',
].join(',');
export const QUICK_INPUT_POPUP_SEL =
  '.quick-input-widget:not(.settings-modal-container):not([class*="rounded-none"])';
export const DIALOG_BACKDROP_EXPLICIT_SEL = `${tid('modal-backdrop')},[data-backdrop],[data-base-ui-backdrop],[data-radix-dialog-overlay]`;
export const DIALOG_POPUP_SEL = [
  '[role="dialog"].agy-dialog:not([class*="rounded-none"])',
  '[role="alertdialog"].agy-dialog:not([class*="rounded-none"])',
  '[data-modal-shell].agy-dialog:not([class*="rounded-none"])',
  FASTPICK_POPUP_SEL,
  QUICK_INPUT_POPUP_SEL,
].join(',');
export const PORTAL_ROOT_SEL = `[data-base-ui-portal],[data-radix-portal],[data-floating-ui-portal],${tid('modal-root')}`;
export const POPUP_ANY_SEL = `${OVERVIEW_HOST_SEL},${OVERVIEW_CARD_SEL},${MENU_POPUP_SEL},${POPOVER_POPUP_SEL},${DIALOG_POPUP_SEL},${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL}`;
export const DETACHED_POPUP_SEL = `${OVERVIEW_HOST_SEL},${OVERVIEW_CARD_SEL},[role="menu"],${POPOVER_POPUP_SEL},${DIALOG_POPUP_SEL},${COMPOSER_FLOATING_WRAPPER_SEL},${COMPOSER_FLOATING_PRESENCE_SEL},[data-apogee-popup-fade-host],[data-apogee-glass-host="leaf-plate"],[data-apogee-dialog-backdrop]`;
export const GLASS_PROTECTED_SURFACE_SEL = [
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
  REMOTE_AUTOMATION_CARD_SEL,
  AUTOMATION_HEADER_CONTROL_SEL,
  PLUGINS_TABS_SEL,
  PLUGINS_ENV_SWITCHER_SEL,
  PLUGINS_FILTER_BTN_SEL,
  PLUGINS_SPOTLIGHT_CARD_SEL,
  PLUGIN_SUGGESTED_PROMPT_LIST_SEL,
].join(',');
export const POPUP_ANIM_WRAPPER_SEL =
  '[data-starting-style],[data-ending-style],[data-apogee-popup-fade-host="ancestor"],.animate-slideIn,.animate-overview-panel';
export const PORTAL_CHILD_POPUP_SEL = `[role="menu"],[data-popover-popup],[data-hover-card-popup],${SELECT_POPUP_SEL},${MENTION_MENU_SEL},${CHAT_MENTION_MENU_SEL},${COMMENT_SURFACE_SEL},[role="dialog"],[role="alertdialog"],${tid('fastpick')},.agy-fastpick,.quick-input-widget,${OVERVIEW_HOST_SEL}`;
export const POPUP_MUTATION_ATTRS = new Set([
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
export const DIALOG_ROLE_SEL = '[role="dialog"],[role="alertdialog"]';
export const DIALOG_SURFACE_ANY_SEL = `${DIALOG_ROLE_SEL},.agy-dialog`;
export const DIALOG_TREE_ANCESTOR_SEL = `${DIALOG_ROLE_SEL},[data-modal-shell]`;
export const CLOSED_POPUP_ANCESTOR_SEL = [
  '[role="menu"][data-closed]:not([data-closed="false"])',
  '[data-popover-popup][data-closed]:not([data-closed="false"])',
  '[data-hover-card-popup][data-closed]:not([data-closed="false"])',
  '[data-select-popup][data-closed]:not([data-closed="false"])',
  '[role="menu"][data-state="closed"]',
  '[data-popover-popup][data-state="closed"]',
  '[data-hover-card-popup][data-state="closed"]',
  '[data-select-popup][data-state="closed"]',
].join(',');
export const OBSERVED_HOST_ATTRIBUTES: ObservedHostAttributes = {
  layout: [
    'data-sidebar-closed',
    'data-side-panel-docked',
    'data-side-panel-maximized',
    'data-split-transition',
    'data-split-overlaid',
    'data-has-browser-hole',
    'data-browser-hole',
    'data-layout',
    'data-cards-overlay',
    'data-starting-style',
    'data-ending-style',
    'data-instant',
    'data-open',
    'data-closed',
    'data-selected',
    'data-active',
    'data-visible',
    'data-mode',
    'data-has-status',
    'aria-current',
    'aria-selected',
    'hidden',
    'data-state',
  ],
  portal: [
    'data-open',
    'data-closed',
    'data-starting-style',
    'data-ending-style',
    'data-instant',
    'data-layout',
    'data-cards-overlay',
    'data-state',
    'hidden',
    'aria-expanded',
    'style',
  ],
  html: ['class', 'data-theme', 'lang', 'style'],
  body: ['class', 'data-theme', 'style', 'data-has-browser-hole'],
  theme: ['class', 'data-theme'],
  subPanelBody: ['class', 'hidden', 'style', 'data-state', 'data-size'],
  floatingButton: ['class', 'style', 'hidden'],
  browserHole: ['data-has-browser-hole', 'data-browser-hole'],
  splitTransition: ['data-split-transition', 'data-split-overlaid'],
  sidePanelState: ['data-side-panel-maximized', 'data-side-panel-docked'],
  segmentedItem: [
    'aria-pressed',
    'data-pressed',
    'aria-selected',
    'aria-checked',
    'data-checked',
    'aria-current',
    'data-state',
    'data-active',
    'data-selected',
    'data-orientation',
    'aria-orientation',
    'class',
  ],
  segmentedDiscovery: ['data-open', 'data-closed', 'hidden'],
  dialogCloneStrip: [
    'data-base-ui-portal',
    'data-radix-portal',
    'data-floating-ui-portal',
    'data-modal-shell',
    'data-open',
    'data-closed',
    'data-starting-style',
    'data-ending-style',
    'data-instant',
    'data-state',
    'data-backdrop',
    'data-base-ui-backdrop',
    'data-base-ui-inert',
    'data-radix-dialog-overlay',
    'hidden',
  ],
};
export const SIDEBAR_ACCENT_SEL = [
  `${tid('conversation-row-sidebar')}[data-selected="true"]`,
  `${tid('conversation-row-sidebar')}[data-active="true"]`,
  `${tid('conversation-row-sidebar')}[aria-current="page"]`,
  tid('new-conversation-button'),
  `${tid('automations-button')}.bg-sidebar-secondary`,
  `${tid('plugins-button')}.bg-sidebar-secondary`,
].join(',');
export const ROW_MASK_OVERLAY_SEL = [
  `${tid('conversation-row-sidebar')} .agy-row-actions`,
  `${tid('conversation-row-sidebar')} .agy-row-shortcut-badge`,
  `${tid('conversation-row-sidebar')} ${tid('sidebar-row-shortcut-badge')}`,
  '.agy-sidebar-row .agy-status-overflow',
  `${tid('conversation-row-history')} .agy-row-actions`,
  `${tid('conversation-row-history')} .agy-status-overflow`,
].join(',');
export const ROW_FADE_ROW_SEL = `${tid('conversation-row-sidebar')},${tid('conversation-row-history')}`;
export const ROW_FADE_ACTIONS_SEL = '.agy-row-actions:not([data-flow-actions="true"])';
export const ROW_FADE_SHORTCUT_SEL = `.agy-row-shortcut-badge,${tid('sidebar-row-shortcut-badge')}`;
export const ROW_FADE_TITLE_WRAP_SEL = '.grow.min-w-0';
export const ROW_FADE_TITLE_TEXT_SEL = '.truncate';
export const CHANGED_FILE_ROW_SEL = tid('changed-file-row');
export const CHANGED_FILE_ACTION_SEL = tid('vcs-file-action');
export const CHANGED_FILE_NAME_SEL = tid('file-title-name');
export const SIDEBAR_MODIFIER_HELD_ATTR = 'data-sidebar-modifier-held';
export const SIDEBAR_MODIFIER_SCOPE_SEL = `[${SIDEBAR_MODIFIER_HELD_ATTR}]`;
export const PROJECT_HEADER_SEL = tid('project-header');
export const SIDEBAR_EXPLICIT_CONTAINER_SEL =
  'aside[data-testid*="sidebar"],.part.sidebar,nav[aria-label*="sidebar" i]';
export const SIDEBAR_SCOPE_ROOT_SEL = `${SIDEBAR_SPLIT_SEL},${SIDEBAR_NAV_SEL},${SIDEBAR_EXPLICIT_CONTAINER_SEL}`;
export const SIDEBAR_STICKY_EXCLUDED_ANCESTOR_SEL = `${OWNED},${BROWSER_HOLE_ACTIVE_SEL},${SHEET_SEL},${DIALOG_TREE_ANCESTOR_SEL},${SETTINGS_MODAL_SEL}`;
export const SIDEBAR_STICKY_FAST_SEL = '.sticky,[style*="sticky"]';
export const SIDEBAR_STICKY_HEADER_SEL = `.bg-sidebar,.sticky,[style*="sticky"],${PROJECT_HEADER_SEL},[data-apogee-sidebar-sticky-clear="1"]`;
export const SWARM_BOARD_SEL = '#board';
export const SWARM_HEADER_SEL = '#board > header,#board > .header';
export const SWARM_HEADER_CLIP_PANE_SEL = '#tab-overview,#tab-members,#tab-graph,#tab-raw';
export const SWARM_TAB_PANE_SEL = '.tab-body';
export const SWARM_TOOLBAR_CLIP_FEED_SEL = '#feed';
export const SWARM_TOOLBAR_SEL = '.toolbar';
export const SWARM_MAIN_SEL = 'main.main,main';
export const SWARM_CARD_SEL = [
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
export const SWARM_JUMP_BTN_SEL = '#jump-latest:not(.hidden)';
export const SWARM_HIVE_STAGE_SEL = '#hive .hv-stage,.hv .hv-stage';
export const FLOATING_SCROLL_BTN_SEL = '.agy-scroll-bottom';
export const SUBPANEL_IFRAME_SEL = [
  `${tid('sidecar-iframe-slot')} iframe`,
  `${tid('auxiliary-bar')} iframe`,
  '.part.auxiliarybar iframe',
  'iframe[src^="plugin://"]',
  'iframe[src^="vscode-webview://"]',
  'iframe[src^="webview://"]',
].join(',');
export const LOCAL_SUBPANEL_SCHEME_RE = /^(?:plugin|vscode-webview|webview):\/\//i;
export const SWARM_HIVE_MAX_GLASS_CELLS = 19;
export const SWARM_HIVE_MIN_GLASS_RADIUS_PX = 36;
export const DEFAULT_SWARM_HEADER_GAP_PX = 12;
export const DEFAULT_SWARM_MAIN_PAD_BOTTOM_PX = 32;
export const DEFAULT_ROW_HOVER_FADE_END_PX = 24;
export const DEFAULT_ROW_SHORTCUT_FADE_END_PX = 12;
export const CANVAS_BACKDROP_STATIC_SEL = [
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
  SIDECARS_VIEW_SEL,
  `${SIDECARS_VIEW_SEL} .bg-background`,
  PLUGIN_DETAIL_SEL,
  `${PLUGIN_DETAIL_SEL} .bg-background`,
  `${SIDE_PANEL_BODY_SEL} .bg-background`,
  COMMENT_BOX_ROW_SEL,
  tid('fork-banner-deleted-parent'),
  tid('autoscroll-viewport'),
  tid('overview-panel-host'),
].join(',');
export const STAGE_PROTECTED_OVERLAY_SEL =
  '[role="dialog"],[role="alertdialog"],.settings-modal-container,[role="menu"],[role="listbox"],[data-popover-popup],[data-hover-card-popup],[data-select-popup],[role="tooltip"],.surface-opaque';
export const SIDEBAR_BG_PATCH_SEL = `.bg-sidebar,${PROJECT_HEADER_SEL}`;
export const STAGE_BG_UTILITY_SEL = [
  `${tid('conversation-view')} .bg-background`,
  SIDECARS_VIEW_SEL,
  `${SIDECARS_VIEW_SEL} .bg-background`,
  PLUGIN_DETAIL_SEL,
  `${PLUGIN_DETAIL_SEL} .bg-background`,
  `${SIDE_PANEL_BODY_SEL} .bg-background`,
  COMMENT_BOX_ROW_SEL,
  tid('fork-banner-deleted-parent'),
  SIDEBAR_BG_PATCH_SEL,
].join(',');
export const MODAL_OCCLUDER_SEL = '[role="dialog"],[role="alertdialog"]';
export const AGENT_RESPONSE_SEL = tid('agent-response');
export const AGENT_RESPONSE_STRUCTURAL_SEL = [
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
export const STREAMING_TEXT_SEL = [
  tid('planner-response-text'),
  '[data-markdown-root]',
  tid('tool-group-elapsed'),
  '.rendered-markdown',
  '.prose',
  'pre',
  'code',
  '.monaco-editor',
].join(',');
export const STREAM_SEL = `${tid('input-cancel-button')},${tid('status-loading-spinner')},${tid('stop-generation-button')}`;
export const PROTECTED_SEL =
  'pre,code,textarea,input,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.rendered-markdown,.prose,.msg-body,.md';
export const PROTECTED_CONTROL_TAGS = new Set([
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
export const SCRIM_PROTECTED_ANCESTOR_SEL =
  'button,input,textarea,select,pre,code,[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-popover-popup],[data-hover-card-popup],[data-select-popup],[role="tooltip"],[role="button"],[contenteditable]:not([contenteditable="false"])';
export const SWARM_SLOTS: readonly HostSlotId[] = ['swarmRoot', 'swarmSidebar', 'swarmBoard'];

export const DEFAULT_FONT_SANS_WIN =
  "'Google Sans', 'Google Sans Text', 'Noto Sans SC', 'Noto Sans CJK SC', system-ui, sans-serif";
export const DEFAULT_FONT_SANS_MAC =
  "'Google Sans', 'Google Sans Text', -apple-system, 'PingFang SC', system-ui, sans-serif";
export const DEFAULT_FONT_MONO =
  "'Maple Mono', 'Maple Mono NF CN', 'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, monospace";

export const FALLBACK_GEOMETRY_BASE = {
  radiusPanel: '12px',
  radiusCard: '10px',
  radiusControl: '6px',
  radiusComposer: '12px',
  fontSizeBase: '13px',
  lineHeightBase: '1.45',
  controlHeight: '28px',
} as const;
