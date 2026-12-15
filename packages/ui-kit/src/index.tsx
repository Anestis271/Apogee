import type { JSX } from 'solid-js';
import { For } from 'solid-js';
import { render } from 'solid-js/web';
import tokensCss from './tokens.css?inline';

export function mountShadowSolid(
  hostId: string,
  extraCss: string,
  view: () => JSX.Element,
  signal: AbortSignal
): HTMLElement {
  const host = document.createElement('div');
  host.id = hostId;
  host.setAttribute('data-apogee-owned', '1');
  const shadow = host.attachShadow({ mode: 'open' });

  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
    const baseSheet = new CSSStyleSheet();
    baseSheet.replaceSync(tokensCss);
    const sheets = [baseSheet];
    if (extraCss) {
      const extSheet = new CSSStyleSheet();
      extSheet.replaceSync(extraCss);
      sheets.push(extSheet);
    }
    shadow.adoptedStyleSheets = sheets;
  } else {
    const style = document.createElement('style');
    style.textContent = `${tokensCss}\n${extraCss}`;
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
}) {
  return (
    <div class="ap-seg" role="group">
      <For each={props.options}>
        {(opt) => (
          <button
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
