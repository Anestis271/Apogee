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
import { For, Show, createEffect, createSignal, onCleanup, onMount } from 'solid-js';
import { render } from 'solid-js/web';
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
      {props.children}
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
  return (
    <div class="ap-row">
      <div class="ap-row-label">
        <span class="ap-row-title">{props.title}</span>
        <span class="ap-row-desc ap-mono">{props.valueLabel}</span>
        {props.description ? <span class="ap-row-desc">{props.description}</span> : null}
      </div>
      <input
        type="range"
        class="ap-range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onInput={(e) => props.onChange(Number(e.currentTarget.value))}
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
    <span ref={spanEl} class={props.class ? `ap-mono ap-tabular-num ${props.class}` : 'ap-mono ap-tabular-num'}>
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
