import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DomEventHub,
  HostAdapter,
  HostLifecycleStream,
  PerfGovernor,
  type LocalFontLoader,
  type PluginContext,
  type RpcClient,
} from '@apogee/kernel';
import type { ApogeeConfig, WallpaperStatus } from '@apogee/protocol';
import { clearSoftGlassModuleCaches } from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';

function createConfig(stageActive: boolean): ApogeeConfig {
  return {
    schemaVersion: 4,
    theme: {
      colorScheme: {
        mode: 'preset',
        preset: 'prism',
      },
      motion: 'precision',
      smoothCaret: false,
      streamingInkFade: false,
    },
    softGlass: {
      masterIntensity: 1.65,
      pureWhiteLight: false,
    },
    typography: {
      preferVfCjk: true,
      useLocalFonts: false,
      monoFamily: 'Maple Mono',
    },
    wallpaper: {
      source: stageActive ? { kind: 'aurora-ripple' } : { kind: 'none' },
      readabilityVeil: 0,
      glassVeilRelief: 0,
      pixelated: false,
      maxFps: 60,
      pauseOnBlur: false,
      pauseOnStreaming: false,
      auroraRipple: {
        frameRate: 'native',
        auroraIntensity: 0.3,
        dotWaveIntensity: 0.35,
        matrixOpacity: 0.4,
        motionSpeed: 1.0,
        edgeAurora: false,
        clickRipple: true,
        interactiveHover: true,
      },
      rememberedSources: {
        staticImagePath: '',
        videoLoopPath: '',
        weWorkshopId: '',
        weBakedVideoPath: '',
        weSceneTitle: '',
      },
    },
    mascot: {
      enabled: false,
      variant: 'pixel-cat',
      stackable: false,
      pauseOnStreaming: true,
    },
    i18n: {
      enabled: false,
      locale: 'auto',
      localizeSwarm: false,
    },
    telemetry: {
      enabled: false,
      showHomeDashboard: false,
      showQuotaBar: false,
    },
    workbench: {
      effortSlider: false,
      inlineDiff: false,
      omniViewer: false,
      chatMode: false,
      codeFolding: false,
      railOutline: false,
      contextMenuBtw: false,
      composerDraftGuard: false,
      projectPartitions: false,
    },
  };
}

function setRect(el: HTMLElement, rect: Partial<DOMRect>): void {
  const full: DOMRect = {
    x: rect.x ?? rect.left ?? 100,
    y: rect.y ?? rect.top ?? 100,
    width: rect.width ?? 320,
    height: rect.height ?? 140,
    top: rect.top ?? rect.y ?? 100,
    left: rect.left ?? rect.x ?? 100,
    right: (rect.left ?? rect.x ?? 100) + (rect.width ?? 320),
    bottom: (rect.top ?? rect.y ?? 100) + (rect.height ?? 140),
    toJSON: () => ({}),
  };
  el.getBoundingClientRect = () => full;
}

function createPluginHarness(initialCfg: ApogeeConfig): {
  ctx: PluginContext;
  controller: AbortController;
  setConfig: (next: ApogeeConfig) => void;
  cleanup: () => void;
} {
  let cfg = initialCfg;
  const host = new HostAdapter(document);
  const domHub = new DomEventHub();
  const perf = new PerfGovernor(host);
  const controller = new AbortController();

  const wallpaperStatus: WallpaperStatus = {
    workerRunning: false,
    paused: false,
    activeFps: 0,
    mediaUrl: null,
    backend: 'none',
    lastError: null,
  };

  const mockFontLoader = {
    loadAll: vi.fn(async () => []),
    dispose: vi.fn(),
  } as unknown as LocalFontLoader;

  const mockRpc = {
    send: vi.fn(),
    dispose: vi.fn(),
  } as unknown as RpcClient;

  const lifecycle = new HostLifecycleStream(host, domHub, document);
  const ctx: PluginContext = {
    host,
    domHub,
    lifecycle,
    fontLoader: mockFontLoader,
    perf,
    rpc: mockRpc,
    surfaceRole: 'primary',
    getConfig: () => cfg,
    patchConfig: vi.fn(),
    getCapabilities: () => null,
    getWallpaperStatus: () => wallpaperStatus,
    getAdaptivePalette: () => null,
    getTelemetry: () => null,
    getActivePlugins: () => ['theme-optics'],
    getDiagnostics: () => host.inspectDiagnostics('primary'),
    onStateChange: () => {},
  };

  return {
    ctx,
    controller,
    setConfig: (next) => {
      cfg = next;
      themeOpticsPlugin.onConfig?.(next);
    },
    cleanup: () => {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      lifecycle.dispose();
      domHub.dispose();
      perf.dispose();
    },
  };
}

async function flushRuntime(): Promise<void> {
  // Flush Promise microtasks, MutationObserver delivery, and rAF/setTimeout scheduling.
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await new Promise<void>((r) => setTimeout(r, 20));
  }
}

function buildWorkbenchShell(): HTMLDivElement {
  const root = document.createElement('div');
  root.id = 'root';
  const shell = document.createElement('div');
  shell.className = 'agy-shell';
  setRect(shell, { x: 0, y: 0, width: 1280, height: 800 });
  root.appendChild(shell);
  document.body.appendChild(root);
  return shell;
}

describe('theme-optics — Comment Popover Soft Glass Runtime & Teardown Adversarial Spec', () => {
  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-apogee-active');
    document.documentElement.removeAttribute('data-apogee-stage-active');
    document.documentElement.removeAttribute('data-apogee-surface-role');
    document.documentElement.removeAttribute('data-apogee-scheme');
    document.documentElement.removeAttribute('data-apogee-motion');
    document.documentElement.removeAttribute('style');
  });

  afterEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('mounts leaf-plate, stamps comment-editor & comment-container, and preserves Floating UI transform across visibility: hidden -> visible style mutation', async () => {
    const shell = buildWorkbenchShell();
    const container = document.createElement('div');
    container.setAttribute('data-testid', 'commentable-content');
    container.className = 'relative isolate';
    setRect(container, { x: 40, y: 60, width: 760, height: 520 });
    shell.appendChild(container);

    const harness = createPluginHarness(createConfig(true));
    try {
      await themeOpticsPlugin.mount(harness.ctx, harness.controller.signal);
      await flushRuntime();

      // Simulate Floating UI initial measuring pass (`visibility: hidden` + inline `translate(...)`)
      const box = document.createElement('div');
      box.setAttribute('data-testid', 'comment-box');
      box.style.position = 'fixed';
      box.style.transform = 'translate(148px, 236px)';
      box.style.visibility = 'hidden';
      setRect(box, { x: 148, y: 236, width: 320, height: 144 });

      const editor = document.createElement('div');
      editor.setAttribute('contenteditable', 'true');
      editor.setAttribute('role', 'textbox');
      editor.className = 'bg-secondary rounded-md p-2';
      setRect(editor, { x: 160, y: 248, width: 296, height: 64 });
      box.appendChild(editor);

      container.appendChild(box);
      await flushRuntime();

      // While hidden during Floating UI measuring pass, inline transform must be untouched
      // and leaf-plate should not be stamped yet.
      expect(box.style.transform).toBe('translate(148px, 236px)');
      expect(box.getAttribute('data-apogee-glass-host')).toBeNull();

      // Floating UI finishes measuring pass and reveals via style mutation
      box.style.visibility = 'visible';
      await flushRuntime();

      expect(box.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(box.getAttribute('data-apogee-glass-role')).toBe('popover');
      expect(box.querySelector('[data-apogee-glass-plate="1"]')).not.toBeNull();
      expect(editor.getAttribute('data-apogee-comment-editor')).toBe('1');
      expect(container.getAttribute('data-apogee-comment-container')).toBe('1');

      // Floating UI inline position transform MUST be preserved verbatim
      expect(box.style.transform).toBe('translate(148px, 236px)');
      // Inline-transform host must NOT get CSS popup-motion transform override
      expect(box.getAttribute('data-apogee-popup-motion')).not.toBe('1');
      // Floating comment popover must still receive Backdrop-Root-free popup fade host stamping
      expect(box.getAttribute('data-apogee-popup-fade-host')).not.toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it('verifies theme.css softens [data-apogee-comment-editor="1"] (dark & light), unlocks [data-apogee-comment-container="1"], and contains zero raw host selectors', () => {
    const cssPath = resolve(import.meta.dirname, '../theme.css');
    const css = readFileSync(cssPath, 'utf8');

    // Softens comment editor in dark mode and light mode
    expect(css).toMatch(
      /\[data-apogee-comment-editor=['"]1['"]\]\s*\{[^}]*background-color\s*:\s*color-mix\(/s
    );
    expect(css).toMatch(
      /\[data-apogee-scheme=['"]light['"]\][\s\S]*?\[data-apogee-comment-editor=['"]1['"]\]\s*\{[^}]*background-color\s*:\s*color-mix\(/s
    );

    // Unlocks Backdrop Root isolation on commentable container
    expect(css).toMatch(
      /\[data-apogee-comment-container=['"]1['"]\]\s*\{[^}]*isolation\s*:\s*auto\s*!important/s
    );

    // Architectural boundary: ZERO raw Antigravity host selectors in theme.css
    expect(css).not.toMatch(/data-testid\s*=/);
    expect(css).not.toMatch(/\.agy-/);
    expect(css).not.toMatch(/data-comment-bubble-popover/);
  });

  it('mounts leaf-plate on inline [data-testid="comment-box-row"] > [data-testid="comment-box"] without floating entrance animation or double-nesting', async () => {
    const shell = buildWorkbenchShell();

    const row = document.createElement('div');
    row.setAttribute('data-testid', 'comment-box-row');
    row.className = 'bg-background px-4 py-2';
    setRect(row, { x: 24, y: 120, width: 680, height: 156 });

    const box = document.createElement('div');
    box.setAttribute('data-testid', 'comment-box');
    setRect(box, { x: 40, y: 130, width: 648, height: 136 });

    // Adversarial nested comment-card inside the inline comment-box to verify zero double-nesting
    const nestedCard = document.createElement('div');
    nestedCard.setAttribute('data-testid', 'comment-card');
    setRect(nestedCard, { x: 52, y: 150, width: 600, height: 80 });
    box.appendChild(nestedCard);

    row.appendChild(box);
    shell.appendChild(row);

    const harness = createPluginHarness(createConfig(true));
    try {
      await themeOpticsPlugin.mount(harness.ctx, harness.controller.signal);
      await flushRuntime();

      // Row wrapper is transparentized over Plane 0
      expect(row.getAttribute('data-apogee-stage-clear')).toBe('1');

      // Inline comment-box mounts leaf-plate
      expect(box.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(box.getAttribute('data-apogee-glass-role')).toBe('popover');
      expect(box.querySelectorAll('[data-apogee-glass-plate="1"]').length).toBe(1);

      // Must NOT trigger floating entrance animation on virtualized inline rows
      expect(box.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(box.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(box.getAttribute('data-apogee-popup-motion')).toBeNull();
      expect(row.getAttribute('data-apogee-popup-fade-host')).toBeNull();

      // Strict non-nesting: nested comment-card inside comment-box MUST NOT mount Soft Glass
      expect(nestedCard.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(nestedCard.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it('performs zero-residue teardown when stage switches to none', async () => {
    const shell = buildWorkbenchShell();
    const container = document.createElement('div');
    container.setAttribute('data-testid', 'commentable-content');
    container.className = 'relative isolate';
    setRect(container, { x: 40, y: 60, width: 760, height: 520 });

    const box = document.createElement('div');
    box.setAttribute('data-testid', 'comment-box');
    box.style.transform = 'translate(90px, 140px)';
    setRect(box, { x: 90, y: 140, width: 320, height: 140 });

    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.className = 'bg-secondary';
    setRect(editor, { x: 102, y: 152, width: 296, height: 64 });
    box.appendChild(editor);
    container.appendChild(box);
    shell.appendChild(container);

    const row = document.createElement('div');
    row.setAttribute('data-testid', 'comment-box-row');
    setRect(row, { x: 24, y: 600, width: 640, height: 140 });
    const inlineBox = document.createElement('div');
    inlineBox.setAttribute('data-testid', 'comment-box');
    setRect(inlineBox, { x: 36, y: 610, width: 616, height: 120 });
    row.appendChild(inlineBox);
    shell.appendChild(row);

    const harness = createPluginHarness(createConfig(true));
    try {
      await themeOpticsPlugin.mount(harness.ctx, harness.controller.signal);
      await flushRuntime();

      // Confirm active state before teardown
      expect(box.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
      expect(editor.getAttribute('data-apogee-comment-editor')).toBe('1');
      expect(container.getAttribute('data-apogee-comment-container')).toBe('1');
      expect(box.querySelector('[data-apogee-glass-plate="1"]')).not.toBeNull();
      expect(row.getAttribute('data-apogee-stage-clear')).toBe('1');

      // Switch stage -> none
      harness.setConfig(createConfig(false));
      await flushRuntime();

      expect(editor.getAttribute('data-apogee-comment-editor')).toBeNull();
      expect(container.getAttribute('data-apogee-comment-container')).toBeNull();
      expect(box.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(box.getAttribute('data-apogee-glass-role')).toBeNull();
      expect(box.getAttribute('data-apogee-popup-fade-host')).toBeNull();
      expect(box.getAttribute('data-apogee-popup-phase')).toBeNull();
      expect(box.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      expect(box.querySelector('[data-apogee-glass-light="1"]')).toBeNull();
      expect(box.querySelector('canvas')).toBeNull();
      expect(box.style.transform).toBe('translate(90px, 140px)');

      expect(inlineBox.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(inlineBox.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
      expect(row.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(document.querySelector('[data-apogee-glass-light="1"]')).toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  it('performs zero-residue teardown when plugin AbortController aborts', async () => {
    const shell = buildWorkbenchShell();
    const container = document.createElement('div');
    container.setAttribute('data-testid', 'commentable-content');
    container.className = 'relative isolate';
    setRect(container, { x: 40, y: 60, width: 760, height: 520 });

    const box = document.createElement('div');
    box.setAttribute('data-testid', 'comment-box');
    box.style.transform = 'translate(64px, 112px)';
    setRect(box, { x: 64, y: 112, width: 320, height: 140 });

    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.className = 'bg-secondary';
    setRect(editor, { x: 76, y: 124, width: 296, height: 64 });
    box.appendChild(editor);
    container.appendChild(box);
    shell.appendChild(container);

    const harness = createPluginHarness(createConfig(true));
    await themeOpticsPlugin.mount(harness.ctx, harness.controller.signal);
    await flushRuntime();

    expect(box.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');
    expect(editor.getAttribute('data-apogee-comment-editor')).toBe('1');
    expect(container.getAttribute('data-apogee-comment-container')).toBe('1');
    expect(box.querySelector('[data-apogee-glass-plate="1"]')).not.toBeNull();

    // Abort plugin completely
    harness.cleanup();
    await flushRuntime();

    expect(editor.getAttribute('data-apogee-comment-editor')).toBeNull();
    expect(container.getAttribute('data-apogee-comment-container')).toBeNull();
    expect(box.getAttribute('data-apogee-glass-host')).toBeNull();
    expect(box.getAttribute('data-apogee-glass-role')).toBeNull();
    expect(box.getAttribute('data-apogee-popup-fade-host')).toBeNull();
    expect(box.querySelector('[data-apogee-glass-plate="1"]')).toBeNull();
    expect(box.querySelector('[data-apogee-glass-light="1"]')).toBeNull();
    expect(box.querySelector('canvas')).toBeNull();
    expect(box.style.transform).toBe('translate(64px, 112px)');
    expect(document.querySelectorAll('[data-apogee-owned="1"]').length).toBe(0);
    expect(document.getElementById('apogee-theme-optics-css')).toBeNull();
  });

  it('cleans up comment-container attribute when the floating comment-box unmounts while stage remains active', async () => {
    const shell = buildWorkbenchShell();
    const container = document.createElement('div');
    container.setAttribute('data-testid', 'commentable-content');
    container.className = 'relative isolate';
    setRect(container, { x: 40, y: 60, width: 760, height: 520 });

    const box = document.createElement('div');
    box.setAttribute('data-testid', 'comment-box');
    setRect(box, { x: 80, y: 120, width: 320, height: 140 });

    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.className = 'bg-secondary';
    setRect(editor, { x: 92, y: 132, width: 296, height: 64 });
    box.appendChild(editor);
    container.appendChild(box);
    shell.appendChild(container);

    const harness = createPluginHarness(createConfig(true));
    try {
      await themeOpticsPlugin.mount(harness.ctx, harness.controller.signal);
      await flushRuntime();

      expect(container.getAttribute('data-apogee-comment-container')).toBe('1');
      expect(editor.getAttribute('data-apogee-comment-editor')).toBe('1');
      expect(box.getAttribute('data-apogee-glass-host')).toBe('leaf-plate');

      // Remove the floating comment popover from DOM while stage stays active
      box.remove();
      await flushRuntime();

      expect(container.getAttribute('data-apogee-comment-container')).toBeNull();
    } finally {
      harness.cleanup();
    }
  });
});
