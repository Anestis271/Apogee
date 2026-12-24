import type { HostGeometryTokens } from '@apogee/kernel';
import {
  SHADOW_DOM_MOTION_CSS,
  createAnimatedNumber,
  createGlidingIndicator,
  createPresenceController,
  resolveEffectiveMotionTier,
  type AnimatedNumberHandle,
  type GlidingIndicatorHandle,
  type PresencePhase,
  type PresenceTimingKind,
  type SpringPresetName,
} from '@apogee/motion';
import type { MotionTier } from '@apogee/protocol';
import type { Accessor, JSX } from 'solid-js';
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { Portal, render } from 'solid-js/web';
import tokensCss from './tokens.css?inline';

export type { HostGeometryTokens, PresencePhase, PresenceTimingKind };

function detectMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  return /mac/i.test(platform) || /\b(?:macintosh|mac\s?os\s?x|macos)\b/i.test(ua);
}

function readHostMotionTier(el: Element | null | undefined): MotionTier {
  if (!el) return resolveEffectiveMotionTier('precision');
  const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
  const host = root && 'host' in root ? (root as ShadowRoot).host : null;
  const raw =
    host?.getAttribute('data-apogee-motion') ??
    el.ownerDocument?.documentElement?.getAttribute('data-apogee-motion');
  if (raw === 'off' || raw === 'reduced' || raw === 'precision') {
    return raw;
  }
  return resolveEffectiveMotionTier('precision', el.ownerDocument?.defaultView);
}

const GEOMETRY_CSS_PROPS: readonly (readonly [keyof HostGeometryTokens, string])[] = [
  ['radiusPanel', '--ap-radius-panel'],
  ['radiusCard', '--ap-radius-card'],
  ['radiusControl', '--ap-radius-ctrl'],
  ['radiusComposer', '--ap-radius-composer'],
  ['fontSizeBase', '--ap-font-size'],
  ['lineHeightBase', '--ap-line-height'],
  ['controlHeight', '--ap-ctrl-height'],
];

/**
 * Stamps mirrored Antigravity native geometry tokens onto a Shadow DOM host element
 * while keeping Apogee's platform-aware VF font stacks intact.
 */
export function applyHostGeometry(
  hostEl: HTMLElement | null | undefined,
  geometry?: Partial<HostGeometryTokens> | null
): void {
  if (!hostEl || !geometry) return;
  for (const [key, cssProp] of GEOMETRY_CSS_PROPS) {
    const raw = geometry[key];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed) {
      hostEl.style.setProperty(cssProp, trimmed);
    }
  }
}

/**
 * Stamps the resolved effective `MotionTier` onto a Shadow DOM host element so all
 * `--ap-dur-*` / `--ap-ease-*` CSS tokens and reduced/off overrides update cleanly.
 */
export function applyMotionTier(
  hostEl: HTMLElement | null | undefined,
  tier: MotionTier
): void {
  if (!hostEl) return;
  if (hostEl.getAttribute('data-apogee-motion') !== tier) {
    hostEl.setAttribute('data-apogee-motion', tier);
  }
}

export function mountShadowSolid(
  hostId: string,
  extraCss: string,
  view: () => JSX.Element,
  signal: AbortSignal,
  geometry?: Partial<HostGeometryTokens> | null
): HTMLElement {
  const host = document.createElement('div');
  host.id = hostId;
  host.setAttribute('data-apogee-owned', '1');
  if (detectMacPlatform()) {
    host.setAttribute('data-platform', 'macos');
  }
  applyHostGeometry(host, geometry);
  applyMotionTier(host, resolveEffectiveMotionTier('precision', document.defaultView));
  const shadow = host.attachShadow({ mode: 'open' });

  const baseCss = `${SHADOW_DOM_MOTION_CSS}\n\n${tokensCss}`;
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
    const baseSheet = new CSSStyleSheet();
    baseSheet.replaceSync(baseCss);
    const sheets = [baseSheet];
    if (extraCss) {
      const extSheet = new CSSStyleSheet();
      extSheet.replaceSync(extraCss);
      sheets.push(extSheet);
    }
    shadow.adoptedStyleSheets = sheets;
  } else {
    const style = document.createElement('style');
    style.textContent = `${baseCss}\n${extraCss}`;
    shadow.appendChild(style);
  }

  const mountEl = document.createElement('div');
  shadow.appendChild(mountEl);
  document.documentElement.appendChild(host);

  const disposeSolid = render(view, mountEl);
  signal.addEventListener(
    'abort',
    () => {
      disposeSolid();
      host.remove();
    },
    { once: true }
  );
  return host;
}

export interface SolidPresenceOptions {
  timing?: PresenceTimingKind;
  motionTier?: Accessor<MotionTier>;
  enterDurationMs?: number;
  exitDurationMs?: number;
  onGeometrySync?: () => void;
}

export interface SolidPresenceState {
  readonly mounted: Accessor<boolean>;
  readonly phase: Accessor<PresencePhase>;
  readonly bind: (el: HTMLElement | null) => void;
}

/**
 * SolidJS reactive wrapper around `@apogee/motion`'s Soft-Glass-safe `createPresenceController`.
 * Keeps floating panels/drawers mounted through asymmetric exit transitions and supports
 * interruptible mid-flight reopen without rebuilding Soft Glass `<filter>` graphs.
 */
export function createPresence(
  open: Accessor<boolean>,
  options: SolidPresenceOptions = {}
): SolidPresenceState {
  const initialOpen = open();
  const [phase, setPhase] = createSignal<PresencePhase>(initialOpen ? 'steady' : 'unmounted');
  const [mounted, setMounted] = createSignal<boolean>(initialOpen);

  const controller = createPresenceController({
    initialOpen,
    timing: options.timing ?? 'panel',
    motionTier: options.motionTier ? options.motionTier() : resolveEffectiveMotionTier('precision'),
    enterDurationMs: options.enterDurationMs,
    exitDurationMs: options.exitDurationMs,
    onPhaseChange: (nextPhase, isMounted) => {
      setPhase(nextPhase);
      setMounted(isMounted);
    },
    onGeometrySync: options.onGeometrySync,
  });

  createEffect(() => {
    if (options.motionTier) {
      controller.setMotionTier(options.motionTier());
    }
  });

  createEffect(() => {
    controller.setOpen(open());
  });

  onCleanup(() => {
    controller.dispose();
  });

  return {
    mounted,
    phase,
    bind: (el: HTMLElement | null) => controller.bindElement(el),
  };
}

export function HairlineSection(props: { title: string; children: JSX.Element }) {
  return (
    <section class="ap-section">
      <h3 class="ap-eyebrow">{props.title}</h3>
      <div class="ap-card-group">{props.children}</div>
    </section>
  );
}

export function ToggleRow(props: {
  title: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div class="ap-row">
      <div class="ap-row-label">
        <span class="ap-row-title">{props.title}</span>
        {props.description ? <span class="ap-row-desc">{props.description}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        class="ap-switch"
        aria-checked={props.checked ? 'true' : 'false'}
        onClick={() => props.onChange(!props.checked)}
      />
    </div>
  );
}

export function Segmented<T extends string>(props: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  motionTier?: MotionTier;
}) {
  let containerEl: HTMLDivElement | undefined;
  let indicatorEl: HTMLSpanElement | undefined;
  let handle: GlidingIndicatorHandle | null = null;
  const btnByValue = new Map<T, HTMLButtonElement>();
  let indicatorReady = false;

  const syncIndicator = (instant: boolean) => {
    if (!containerEl || !indicatorEl) return;
    const tier = props.motionTier ?? readHostMotionTier(containerEl);
    if (!handle) {
      handle = createGlidingIndicator({
        container: containerEl,
        indicator: indicatorEl,
        axis: 'horizontal',
        preset: 'snappy',
        motionTier: tier,
      });
    } else {
      handle.setMotionTier(tier);
    }
    const activeBtn = btnByValue.get(props.value) ?? null;
    handle.moveTo(activeBtn, instant);
    const hasWidth = Boolean(activeBtn && (activeBtn.offsetWidth > 0 || activeBtn.getBoundingClientRect().width > 0));
    if (hasWidth && !indicatorReady) {
      indicatorReady = true;
      containerEl.setAttribute('data-has-indicator', '1');
    }
  };

  onMount(() => {
    syncIndicator(true);
    const raf = containerEl?.ownerDocument?.defaultView?.requestAnimationFrame;
    if (typeof raf === 'function') {
      raf(() => syncIndicator(true));
    }
  });

  let lastLabelsSig = props.options.map((o) => o.label).join('\u0000');

  createEffect(() => {
    void props.value;
    const labelsSig = props.options.map((o) => o.label).join('\u0000');
    void props.motionTier;
    const labelsChanged = labelsSig !== lastLabelsSig;
    lastLabelsSig = labelsSig;
    if (handle) {
      if (labelsChanged) {
        queueMicrotask(() => syncIndicator(true));
      } else {
        syncIndicator(false);
      }
    }
  });

  onCleanup(() => {
    handle?.dispose();
    handle = null;
    btnByValue.clear();
  });

  return (
    <div ref={containerEl} class="ap-seg" role="group">
      <span ref={indicatorEl} class="ap-seg-indicator" aria-hidden="true" />
      <For each={props.options}>
        {(opt) => (
          <button
            ref={(el) => {
              btnByValue.set(opt.value, el);
              onCleanup(() => {
                if (btnByValue.get(opt.value) === el) {
                  btnByValue.delete(opt.value);
                }
              });
            }}
            type="button"
            class="ap-seg-btn"
            aria-pressed={props.value === opt.value ? 'true' : 'false'}
            onClick={() => props.onChange(opt.value)}
          >
            {opt.label}
          </button>
        )}
      </For>
    </div>
  );
}

export function computeRangeFillPercent(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) return 0;
  if (max <= min) return 0;
  if (value <= min) return 0;
  if (value >= max) return 100;
  const span = max - min;
  const pct = Number.isFinite(span)
    ? ((value - min) / span) * 100
    : ((value / 2 - min / 2) / (max / 2 - min / 2)) * 100;
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, pct));
}

export function RangeRow(props: {
  title: string;
  description?: string;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
}) {
  const fillPct = () => `${computeRangeFillPercent(props.value, props.min, props.max).toFixed(2)}%`;
  return (
    <div class="ap-row ap-range-row">
      <div class="ap-range-head">
        <span class="ap-row-title">{props.title}</span>
        <span class="ap-range-value ap-tabular-num">{props.valueLabel}</span>
      </div>
      {props.description ? <span class="ap-row-desc">{props.description}</span> : null}
      <input
        type="range"
        class="ap-range"
        style={{ '--ap-range-pct': fillPct() }}
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onInput={(e) => {
          const next = Number(e.currentTarget.value);
          e.currentTarget.style.setProperty(
            '--ap-range-pct',
            `${computeRangeFillPercent(next, props.min, props.max).toFixed(2)}%`
          );
          props.onChange(next);
        }}
      />
    </div>
  );
}

/**
 * Tabular-nums zero-overshoot spring numeric display (`0 FPS` idle).
 * Ready for Milestone 3 Telemetry HUD counters and live numeric readouts.
 */
export function AnimatedNumber(props: {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  preset?: SpringPresetName;
  motionTier?: MotionTier;
  class?: string;
}) {
  const formatVal = (v: number): string => {
    const dec = props.decimals ?? 0;
    const core = dec > 0 ? v.toFixed(dec) : String(Math.round(v));
    return `${props.prefix ?? ''}${core}${props.suffix ?? ''}`;
  };

  const [display, setDisplay] = createSignal(formatVal(props.value));
  let spanEl: HTMLSpanElement | undefined;
  let driver: AnimatedNumberHandle | null = null;

  onMount(() => {
    driver = createAnimatedNumber({
      initial: props.value,
      decimals: props.decimals,
      preset: props.preset ?? 'snappy',
      motionTier: props.motionTier ?? readHostMotionTier(spanEl),
      format: formatVal,
      window: spanEl?.ownerDocument?.defaultView ?? undefined,
      onUpdate: (formatted) => setDisplay(formatted),
    });
  });

  createEffect(() => {
    const next = props.value;
    const tier = props.motionTier ?? readHostMotionTier(spanEl);
    if (driver) {
      driver.setMotionTier(tier);
      driver.setTarget(next);
    } else {
      setDisplay(formatVal(next));
    }
  });

  onCleanup(() => {
    driver?.dispose();
    driver = null;
  });

  return (
    <span ref={spanEl} class={props.class ? `ap-tabular-num ${props.class}` : 'ap-tabular-num'}>
      {display()}
    </span>
  );
}

/**
 * Reusable accessible collapsible disclosure section with zero-overshoot chevron rotation.
 */
export function Disclosure(props: {
  title: string;
  defaultOpen?: boolean;
  children: JSX.Element;
}) {
  const [expanded, setExpanded] = createSignal(Boolean(props.defaultOpen));
  return (
    <div class="ap-disclosure">
      <button
        type="button"
        class="ap-disclosure-trigger"
        aria-expanded={expanded() ? 'true' : 'false'}
        onClick={() => setExpanded((v) => !v)}
      >
        <span class="ap-row-title">{props.title}</span>
        <span class="ap-disclosure-chevron" aria-hidden="true">
          ▸
        </span>
      </button>
      <Show when={expanded()}>
        <div class="ap-disclosure-body">{props.children}</div>
      </Show>
    </div>
  );
}

let nextUiKitUid = 1;

/**
 * AGY-aligned compact pill tooltip (replaces unstyled native OS `title` tooltips).
 * Supports hover delay, immediate keyboard focus reveal, and zero stray timers on unmount.
 */
export function Tooltip(props: {
  label: string;
  id?: string;
  placement?: 'bottom-end' | 'bottom' | 'top-end' | 'top';
  delayMs?: number;
  children: JSX.Element;
}) {
  const tooltipId = props.id ?? `ap-tooltip-${nextUiKitUid++}`;
  const [open, setOpen] = createSignal(false);
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  };

  const showDelayed = () => {
    clearTimer();
    const delay = props.delayMs ?? 150;
    if (delay <= 0) {
      setOpen(true);
      return;
    }
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      setOpen(true);
    }, delay);
  };

  const hideNow = () => {
    clearTimer();
    setOpen(false);
  };

  onCleanup(() => {
    clearTimer();
  });

  const placement = () => props.placement ?? 'bottom-end';

  return (
    <span
      class="ap-tooltip-host"
      on:mouseenter={showDelayed}
      on:mouseleave={hideNow}
      on:focusin={() => {
        clearTimer();
        setOpen(true);
      }}
      on:focusout={hideNow}
      on:keydown={(e) => {
        if (e.key === 'Escape') hideNow();
      }}
    >
      {props.children}
      <Show when={open() && props.label.trim().length > 0}>
        <div
          id={tooltipId}
          class="ap-tooltip"
          role="tooltip"
          data-placement={placement()}
        >
          {props.label}
        </div>
      </Show>
    </span>
  );
}

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

/**
 * AGY-aligned custom pill combobox trigger + concentric 12px/7px floating listbox popup
 * (replaces unstyled OS-native `<select>` popups inside Shadow DOM).
 */
export function Select(props: {
  options: readonly SelectOption[];
  value: string;
  ariaLabel: string;
  onChange: (nextValue: string) => void;
  popoverHost?: () => HTMLElement | null;
  onMenuMount?: (hostEl: HTMLElement, plateEl: HTMLElement) => (() => void) | void;
  onStopKeyEvent?: (e: KeyboardEvent) => void;
}) {
  const listboxId = `ap-select-list-${nextUiKitUid++}`;
  const [open, setOpen] = createSignal(false);
  const [highlightedIdx, setHighlightedIdx] = createSignal(0);
  const [menuHostStyle, setMenuHostStyle] = createSignal<JSX.CSSProperties>({});
  const [menuScrollStyle, setMenuScrollStyle] = createSignal<JSX.CSSProperties>({});

  let triggerEl: HTMLButtonElement | undefined;
  let menuHostEl: HTMLDivElement | undefined;
  let menuPlateEl: HTMLDivElement | undefined;
  let menuEl: HTMLDivElement | undefined;
  let scrollHideTimer: ReturnType<typeof setTimeout> | null = null;

  const clearScrollTimer = () => {
    if (scrollHideTimer !== null) {
      clearTimeout(scrollHideTimer);
      scrollHideTimer = null;
    }
  };

  const selectedIndex = createMemo(() => {
    const idx = props.options.findIndex((o) => o.value === props.value);
    return idx >= 0 ? idx : 0;
  });

  const selectedLabel = createMemo(
    () => props.options[selectedIndex()]?.label ?? props.value
  );

  const computeMenuPosition = () => {
    if (!triggerEl) return;
    const host = props.popoverHost?.() ?? null;
    if (!host) {
      setMenuHostStyle({});
      setMenuScrollStyle({});
      return;
    }
    const tr = triggerEl.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    if (tr.width <= 0 || hr.width <= 0) {
      setMenuHostStyle({});
      setMenuScrollStyle({});
      return;
    }
    const gap = 6;
    const desiredMaxH = 232;
    const spaceBelow = hr.bottom - tr.bottom - gap - 8;
    const spaceAbove = tr.top - hr.top - gap - 8;
    const flipUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(96, Math.min(desiredMaxH, Math.floor(flipUp ? spaceAbove : spaceBelow)));
    const left = Math.max(8, Math.round(tr.left - hr.left));
    const width = Math.round(tr.width);
    setMenuScrollStyle({ 'max-height': `${maxHeight}px` });
    if (flipUp) {
      const bottom = Math.round(hr.bottom - tr.top + gap);
      setMenuHostStyle({
        position: 'absolute',
        top: 'auto',
        left: `${left}px`,
        bottom: `${bottom}px`,
        width: `${width}px`,
      });
    } else {
      const top = Math.round(tr.bottom - hr.top + gap);
      setMenuHostStyle({
        position: 'absolute',
        bottom: 'auto',
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
      });
    }
  };

  const closeMenu = (restoreFocus = false) => {
    if (!open()) return;
    clearScrollTimer();
    setOpen(false);
    if (restoreFocus) {
      triggerEl?.focus();
    }
  };

  const openMenu = () => {
    if (props.options.length === 0) return;
    setHighlightedIdx(selectedIndex());
    computeMenuPosition();
    setOpen(true);
    queueMicrotask(() => {
      if (!menuEl) return;
      const activeOpt = menuEl.querySelector<HTMLElement>('[aria-selected="true"]');
      if (activeOpt && typeof activeOpt.scrollIntoView === 'function') {
        activeOpt.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const selectByIndex = (idx: number) => {
    const opt = props.options[idx];
    if (!opt) return;
    closeMenu(true);
    if (opt.value !== props.value) {
      props.onChange(opt.value);
    }
  };

  createEffect(() => {
    if (!open()) return;
    let detachMenuGlass: (() => void) | void;
    if (props.onMenuMount && menuHostEl && menuPlateEl) {
      detachMenuGlass = props.onMenuMount(menuHostEl, menuPlateEl);
    }

    const win = triggerEl?.ownerDocument?.defaultView ?? window;
    const onPointerDown = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        (triggerEl && path.includes(triggerEl)) ||
        (menuHostEl && path.includes(menuHostEl)) ||
        (menuEl && path.includes(menuEl))
      ) {
        return;
      }
      closeMenu(false);
    };
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      }
    };
    const onResize = () => computeMenuPosition();
    const scrollParent = triggerEl?.closest('.ap-body') ?? null;
    const onAncestorScroll = () => closeMenu(false);

    win.addEventListener('pointerdown', onPointerDown, true);
    win.addEventListener('keydown', onWindowKeyDown, true);
    win.addEventListener('resize', onResize);
    scrollParent?.addEventListener('scroll', onAncestorScroll, { passive: true });
    onCleanup(() => {
      if (typeof detachMenuGlass === 'function') detachMenuGlass();
      win.removeEventListener('pointerdown', onPointerDown, true);
      win.removeEventListener('keydown', onWindowKeyDown, true);
      win.removeEventListener('resize', onResize);
      scrollParent?.removeEventListener('scroll', onAncestorScroll);
    });
  });

  onCleanup(() => {
    clearScrollTimer();
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    props.onStopKeyEvent?.(e);
    const count = props.options.length;
    if (count === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open()) {
        openMenu();
      } else {
        setHighlightedIdx((i) => (i + 1) % count);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open()) {
        openMenu();
      } else {
        setHighlightedIdx((i) => (i - 1 + count) % count);
      }
    } else if (e.key === 'Home' && open()) {
      e.preventDefault();
      setHighlightedIdx(0);
    } else if (e.key === 'End' && open()) {
      e.preventDefault();
      setHighlightedIdx(count - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open()) {
        openMenu();
      } else {
        selectByIndex(highlightedIdx());
      }
    } else if (e.key === 'Escape' && open()) {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === 'Tab' && open()) {
      closeMenu(false);
    }
  };

  const renderMenu = () => (
    <div
      ref={(el) => {
        menuHostEl = el;
        onCleanup(() => {
          if (menuHostEl === el) menuHostEl = undefined;
        });
      }}
      class="ap-select-menu-host"
      style={menuHostStyle()}
    >
      <div
        ref={(el) => {
          menuPlateEl = el;
          onCleanup(() => {
            if (menuPlateEl === el) menuPlateEl = undefined;
          });
        }}
        class="ap-select-menu-glass-plate"
        data-apogee-owned="1"
        data-apogee-glass-plate="1"
        aria-hidden="true"
      />
      <div
        ref={(el) => {
          menuEl = el;
          onCleanup(() => {
            if (menuEl === el) menuEl = undefined;
          });
        }}
        id={listboxId}
        class="ap-select-menu"
        role="listbox"
        aria-label={props.ariaLabel}
        style={menuScrollStyle()}
        onScroll={(e) => {
          const el = e.currentTarget;
          el.setAttribute('data-apogee-scrolling', '1');
          clearScrollTimer();
          scrollHideTimer = setTimeout(() => {
            scrollHideTimer = null;
            el.removeAttribute('data-apogee-scrolling');
          }, 700);
        }}
      >
        <For each={props.options}>
          {(opt, idx) => {
            const isSelected = () => opt.value === props.value;
            const isHighlighted = () => idx() === highlightedIdx();
            return (
              <button
                type="button"
                role="option"
                class="ap-select-option"
                data-value={opt.value}
                aria-selected={isSelected() ? 'true' : 'false'}
                data-highlighted={isHighlighted() ? '1' : undefined}
                on:mouseenter={() => setHighlightedIdx(idx())}
                on:mousedown={(e) => {
                  // Keep focus lifecycle clean and select immediately before blur
                  e.preventDefault();
                }}
                onClick={() => selectByIndex(idx())}
              >
                <span class="ap-select-option-label">{opt.label}</span>
                <Show when={isSelected()}>
                  <svg
                    class="ap-select-check"
                    viewBox="0 0 14 14"
                    width="13"
                    height="13"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2.8 7.4l2.8 2.8 5.6-6" />
                  </svg>
                </Show>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );

  return (
    <div class="ap-select-wrap">
      <button
        ref={(el) => {
          triggerEl = el;
          onCleanup(() => {
            if (triggerEl === el) triggerEl = undefined;
          });
        }}
        type="button"
        role="combobox"
        class="ap-select"
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={open() ? listboxId : undefined}
        aria-label={props.ariaLabel}
        data-value={props.value}
        onClick={() => {
          if (open()) closeMenu(false);
          else openMenu();
        }}
        on:keydown={handleKeyDown}
      >
        <span class="ap-select-label">{selectedLabel()}</span>
        <svg
          class="ap-select-chevron"
          viewBox="0 0 12 12"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5l3 3 3-3" />
        </svg>
      </button>
      <Show when={open()}>
        <Show when={props.popoverHost?.()} fallback={renderMenu()}>
          {(host) => <Portal mount={host()}>{renderMenu()}</Portal>}
        </Show>
      </Show>
    </div>
  );
}
