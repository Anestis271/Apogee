import fs from 'node:fs';
import path from 'node:path';
import { transform as lightningTransform } from 'lightningcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GPU_GLASS_CANVAS_ID,
  STAGE_ELEMENT_ID,
  SoftGlassEngine,
  clearSoftGlassModuleCaches,
  getSharedSoftGlassRefCount,
  type GpuGlassSurfaceDescriptor,
} from '@apogee/soft-glass';
import themeOpticsPlugin from '../index';
import {
  createThemeOpticsHarness,
  makeDefaultConfig,
  setViewportSize as setBaseViewportSize,
  stripCssComments,
} from './_harness';

const REAL_THEME_CSS = fs.readFileSync(path.resolve(import.meta.dirname, '../theme.css'), 'utf8');

// ============================================================================
// DETERMINISTIC BLACK-BOX HARNESSES
// ============================================================================

interface BoxSpec {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface ScrollState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const setViewportSize = (width: number, height: number, dpr = 1) =>
  setBaseViewportSize(width, height, dpr);

function el(tag: string, attrs: Record<string, string> = {}, text?: string): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, v);
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function attachScrollMetrics(vp: HTMLElement, initial: ScrollState): ScrollState {
  const state: ScrollState = { ...initial };
  Object.defineProperty(vp, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = v;
    },
  });
  Object.defineProperty(vp, 'scrollHeight', {
    configurable: true,
    get: () => state.scrollHeight,
  });
  Object.defineProperty(vp, 'clientHeight', {
    configurable: true,
    get: () => state.clientHeight,
  });
  return state;
}

interface RectRegistry {
  set(target: Element, box: BoxSpec | (() => BoxSpec)): void;
  restore(): void;
}

function installRectRegistry(): RectRegistry {
  const origGbcr = Element.prototype.getBoundingClientRect;
  const origOffsetW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  const origOffsetH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const byElement = new WeakMap<Element, () => BoxSpec>();

  const lookup = (node: Element): BoxSpec | null => {
    const fn = byElement.get(node);
    return fn ? fn() : null;
  };

  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const r = lookup(this);
    if (r) {
      return {
        top: r.top,
        left: r.left,
        width: r.width,
        height: r.height,
        right: r.left + r.width,
        bottom: r.top + r.height,
        x: r.left,
        y: r.top,
        toJSON: () => r,
      } as DOMRect;
    }
    return origGbcr.call(this);
  };

  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement): number {
      const r = lookup(this);
      if (r) return Math.round(r.width);
      return origOffsetW?.get ? origOffsetW.get.call(this) : 0;
    },
  });

  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement): number {
      const r = lookup(this);
      if (r) return Math.round(r.height);
      return origOffsetH?.get ? origOffsetH.get.call(this) : 0;
    },
  });

  return {
    set(target, box) {
      byElement.set(target, typeof box === 'function' ? box : () => box);
    },
    restore() {
      Element.prototype.getBoundingClientRect = origGbcr;
      if (origOffsetW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetW);
      if (origOffsetH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetH);
    },
  };
}

interface RafController {
  readonly pendingCount: () => number;
  flushNext(nowMs?: number): number;
  flushAll(maxSteps?: number, stepMs?: number): number;
  restore(): void;
}

function installManualRaf(initialNow = 100): RafController {
  const origWinRaf = window.requestAnimationFrame;
  const origWinCaf = window.cancelAnimationFrame;
  const origGlobalRaf = globalThis.requestAnimationFrame;
  const origGlobalCaf = globalThis.cancelAnimationFrame;

  let nextId = 1;
  let now = initialNow;
  const callbacks = new Map<number, FrameRequestCallback>();

  const rafImpl = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;

  const cafImpl = ((id: number) => {
    callbacks.delete(id);
  }) as typeof cancelAnimationFrame;

  window.requestAnimationFrame = rafImpl;
  window.cancelAnimationFrame = cafImpl;
  globalThis.requestAnimationFrame = rafImpl;
  globalThis.cancelAnimationFrame = cafImpl;

  const flushNext = (nowMs?: number): number => {
    if (callbacks.size === 0) return 0;
    now = nowMs ?? now + 16;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
    return batch.length;
  };

  return {
    pendingCount: () => callbacks.size,
    flushNext,
    flushAll(maxSteps = 24, stepMs = 16): number {
      let total = 0;
      for (let i = 0; i < maxSteps && callbacks.size > 0; i += 1) {
        total += flushNext(now + stepMs);
      }
      return total;
    },
    restore() {
      callbacks.clear();
      window.requestAnimationFrame = origWinRaf;
      window.cancelAnimationFrame = origWinCaf;
      globalThis.requestAnimationFrame = origGlobalRaf;
      globalThis.cancelAnimationFrame = origGlobalCaf;
    },
  };
}

interface FullGpuMock {
  setWebGL2Available(available: boolean): void;
  restore(): void;
}

function installFullGpuMock(initialWebGL2 = true): FullGpuMock {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;

  const glByCanvas = new WeakMap<HTMLCanvasElement, WebGL2RenderingContext>();
  const ctx2dByCanvas = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  let webgl2Available = initialWebGL2;
  let dataUrlSeq = 0;
  let nextSeq = 1;

  const makeGrad = () => ({ addColorStop: vi.fn() });

  HTMLCanvasElement.prototype.toDataURL = vi.fn(() => {
    dataUrlSeq += 1;
    return `data:image/png;base64,${btoa(`apogee-auto-plugins-${dataUrlSeq}`)}`;
  }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

  HTMLCanvasElement.prototype.getContext = vi.fn(function (
    this: HTMLCanvasElement,
    type: string
  ) {
    if (type === 'webgl2') {
      if (!webgl2Available) return null;
      const existing = glByCanvas.get(this);
      if (existing) return existing;

      const canvasRef = this;
      const loseContextExt = { loseContext: vi.fn() };
      const gl: Record<string, unknown> = {
        canvas: canvasRef,
        VERTEX_SHADER: 0x8b31,
        FRAGMENT_SHADER: 0x8b30,
        COMPILE_STATUS: 0x8b81,
        LINK_STATUS: 0x8b82,
        ARRAY_BUFFER: 0x8892,
        STATIC_DRAW: 0x88e4,
        FLOAT: 0x1406,
        HALF_FLOAT: 0x140b,
        UNSIGNED_BYTE: 0x1401,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        RGBA16F: 0x881a,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        NEAREST: 0x2600,
        LINEAR: 0x2601,
        REPEAT: 0x2901,
        CLAMP_TO_EDGE: 0x812f,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        UNPACK_ALIGNMENT: 0x0cf5,
        TEXTURE0: 0x84c0,
        TEXTURE1: 0x84c1,
        TEXTURE2: 0x84c2,
        TEXTURE3: 0x84c3,
        TEXTURE4: 0x84c4,
        TEXTURE5: 0x84c5,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        SCISSOR_TEST: 0x0c11,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0be2,
        ZERO: 0,
        ONE: 1,
        SRC_ALPHA: 0x0302,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        TRIANGLE_STRIP: 0x0005,
        TRIANGLES: 0x0004,
        MAX_TEXTURE_SIZE: 0x0d33,
        isContextLost: vi.fn(() => false),
        getExtension: vi.fn((name: string) =>
          name === 'WEBGL_lose_context' ? loseContextExt : null
        ),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? 4096 : 16)),
        createShader: vi.fn(() => ({ id: nextSeq++ })),
        shaderSource: vi.fn(),
        compileShader: vi.fn(),
        getShaderParameter: vi.fn(() => true),
        getShaderInfoLog: vi.fn(() => ''),
        deleteShader: vi.fn(),
        createProgram: vi.fn(() => ({ id: nextSeq++ })),
        attachShader: vi.fn(),
        bindAttribLocation: vi.fn(),
        linkProgram: vi.fn(),
        getProgramParameter: vi.fn(() => true),
        getProgramInfoLog: vi.fn(() => ''),
        deleteProgram: vi.fn(),
        useProgram: vi.fn(),
        createVertexArray: vi.fn(() => ({ id: nextSeq++ })),
        bindVertexArray: vi.fn(),
        deleteVertexArray: vi.fn(),
        createBuffer: vi.fn(() => ({ id: nextSeq++ })),
        bindBuffer: vi.fn(),
        bufferData: vi.fn(),
        deleteBuffer: vi.fn(),
        getAttribLocation: vi.fn(() => 0),
        enableVertexAttribArray: vi.fn(),
        vertexAttribPointer: vi.fn(),
        createTexture: vi.fn(() => ({ id: nextSeq++ })),
        bindTexture: vi.fn(),
        deleteTexture: vi.fn(),
        texParameteri: vi.fn(),
        pixelStorei: vi.fn(),
        activeTexture: vi.fn(),
        texImage2D: vi.fn(),
        createFramebuffer: vi.fn(() => ({ id: nextSeq++ })),
        bindFramebuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        checkFramebufferStatus: vi.fn(() => 0x8cd5),
        deleteFramebuffer: vi.fn(),
        getUniformLocation: vi.fn((_p: object, name: string) => ({ id: nextSeq++, name })),
        uniform1i: vi.fn(),
        uniform1f: vi.fn(),
        uniform2f: vi.fn(),
        uniform3f: vi.fn(),
        uniform4f: vi.fn(),
        uniform4fv: vi.fn(),
        uniform1fv: vi.fn(),
        viewport: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        scissor: vi.fn(),
        blendFunc: vi.fn(),
        blendFuncSeparate: vi.fn(),
        clearColor: vi.fn(),
        clear: vi.fn(),
        drawArrays: vi.fn(),
      };
      const typed = gl as unknown as WebGL2RenderingContext;
      glByCanvas.set(this, typed);
      return typed;
    }

    if (type === '2d') {
      if (glByCanvas.has(this)) return null;
      const existing = ctx2dByCanvas.get(this);
      if (existing) return existing;
      const ctx2d = {
        canvas: this,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        arc: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        drawImage: vi.fn(),
        createLinearGradient: vi.fn(makeGrad),
        createRadialGradient: vi.fn(makeGrad),
        createImageData: vi.fn((w: number, h: number) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4),
        })),
        putImageData: vi.fn(),
        getImageData: vi.fn(() => {
          throw new Error('getImageData is strictly forbidden on renderer main thread');
        }),
      } as unknown as CanvasRenderingContext2D;
      ctx2dByCanvas.set(this, ctx2d);
      return ctx2d;
    }

    return null;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  return {
    setWebGL2Available(available: boolean) {
      webgl2Available = available;
    },
    restore() {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    },
  };
}

interface GpuSurfaceTracker {
  getAllActive(): GpuGlassSurfaceDescriptor[];
  findByBlitHost(host: HTMLElement): GpuGlassSurfaceDescriptor | undefined;
  findByBlitCanvas(canvas: HTMLCanvasElement): GpuGlassSurfaceDescriptor | undefined;
  readonly scrollGroupCalls: Array<{
    groupId: string;
    offsetY: number;
    edgeFadeTopPx: number | undefined;
    edgeFadeBottomPx: number | undefined;
  }>;
  clearScrollCalls(): void;
  restore(): void;
}

function installGpuSurfaceTracker(): GpuSurfaceTracker {
  const byOwner = new Map<string, GpuGlassSurfaceDescriptor[]>();
  const directById = new Map<string, GpuGlassSurfaceDescriptor>();
  const scrollGroupCalls: GpuSurfaceTracker['scrollGroupCalls'] = [];

  const origReplace = SoftGlassEngine.prototype.replaceGpuOwnerSurfaces;
  const origClear = SoftGlassEngine.prototype.clearGpuOwnerSurfaces;
  const origUpsert = SoftGlassEngine.prototype.upsertGpuSurface;
  const origRemove = SoftGlassEngine.prototype.removeGpuSurface;
  const origScroll = SoftGlassEngine.prototype.setGpuScrollGroupState;

  const replaceSpy = vi
    .spyOn(SoftGlassEngine.prototype, 'replaceGpuOwnerSurfaces')
    .mockImplementation(function (this: SoftGlassEngine, owner, surfaces, boundsRect, immediate) {
      byOwner.set(owner, [...surfaces]);
      return origReplace.call(this, owner, surfaces, boundsRect, immediate);
    });

  const clearSpy = vi
    .spyOn(SoftGlassEngine.prototype, 'clearGpuOwnerSurfaces')
    .mockImplementation(function (this: SoftGlassEngine, owner) {
      byOwner.delete(owner);
      return origClear.call(this, owner);
    });

  const upsertSpy = vi
    .spyOn(SoftGlassEngine.prototype, 'upsertGpuSurface')
    .mockImplementation(function (this: SoftGlassEngine, descriptor) {
      directById.set(descriptor.id, descriptor);
      return origUpsert.call(this, descriptor);
    });

  const removeSpy = vi
    .spyOn(SoftGlassEngine.prototype, 'removeGpuSurface')
    .mockImplementation(function (this: SoftGlassEngine, id) {
      directById.delete(id);
      return origRemove.call(this, id);
    });

  const scrollSpy = vi
    .spyOn(SoftGlassEngine.prototype, 'setGpuScrollGroupState')
    .mockImplementation(function (
      this: SoftGlassEngine,
      groupId,
      offsetY,
      edgeFadeTopPx,
      edgeFadeBottomPx,
      options
    ) {
      scrollGroupCalls.push({ groupId, offsetY, edgeFadeTopPx, edgeFadeBottomPx });
      return origScroll.call(this, groupId, offsetY, edgeFadeTopPx, edgeFadeBottomPx, options);
    });

  const getAllActive = (): GpuGlassSurfaceDescriptor[] => {
    const out: GpuGlassSurfaceDescriptor[] = [];
    for (const list of byOwner.values()) out.push(...list);
    for (const d of directById.values()) out.push(d);
    return out;
  };

  return {
    getAllActive,
    findByBlitHost(host: HTMLElement) {
      return getAllActive().find((d) => d.blitCanvas?.parentElement === host);
    },
    findByBlitCanvas(canvas: HTMLCanvasElement) {
      return getAllActive().find((d) => d.blitCanvas === canvas);
    },
    scrollGroupCalls,
    clearScrollCalls() {
      scrollGroupCalls.length = 0;
    },
    restore() {
      replaceSpy.mockRestore();
      clearSpy.mockRestore();
      upsertSpy.mockRestore();
      removeSpy.mockRestore();
      scrollSpy.mockRestore();
    },
  };
}

function mountStageEl(rects: RectRegistry, width = 1440, height = 900) {
  const stage = el('div', {
    id: STAGE_ELEMENT_ID,
    'data-apogee-owned': '1',
    'data-apogee-stage-kind': 'aurora-ripple',
    'data-apogee-stage-opacity': '1',
  });
  rects.set(stage, { top: 0, left: 0, width, height });

  const stageCanvas = document.createElement('canvas');
  stageCanvas.width = width;
  stageCanvas.height = height;
  rects.set(stageCanvas, { top: 0, left: 0, width, height });
  stage.appendChild(stageCanvas);

  document.body.prepend(stage);
  return { stage, stageCanvas };
}

function mountShell(rects: RectRegistry) {
  const root = el('div', { id: 'root' });
  const shell = el('div', { class: 'agy-shell' });
  rects.set(shell, { top: 0, left: 0, width: 1440, height: 900 });

  const insetShell = el('div', { class: 'agy-inset-shell' });
  insetShell.style.setProperty('--card-radius', '12px');

  const nav = el('nav', { role: 'navigation', class: 'bg-sidebar' });
  rects.set(nav, { top: 0, left: 0, width: 260, height: 900 });

  const sheet = el('div', { class: 'agy-sheet' });
  rects.set(sheet, { top: 40, left: 260, width: 1180, height: 860 });

  insetShell.append(nav, sheet);
  shell.appendChild(insetShell);
  root.appendChild(shell);
  document.body.appendChild(root);

  return { root, shell, insetShell, nav, sheet };
}

function buildPluginsMarketplacePage(rects: RectRegistry, options?: { cardCount?: number }) {
  const pageRoot = el('div', { class: 'flex flex-col h-full bg-background' });
  rects.set(pageRoot, { top: 40, left: 260, width: 1180, height: 860 });

  const scroller = el('div', { class: 'flex-1 overflow-y-auto' });
  rects.set(scroller, { top: 40, left: 260, width: 1180, height: 860 });
  const scrollState = attachScrollMetrics(scroller, {
    scrollTop: 0,
    scrollHeight: 2400,
    clientHeight: 860,
  });

  const stickyHeader = el('div', { class: 'sticky top-0 z-10 bg-background border-b px-6 py-3' });
  rects.set(stickyHeader, { top: 40, left: 260, width: 1180, height: 96 });

  const tabs = el('div', { 'data-testid': 'plugins-tabs', class: 'inline-flex rounded-lg p-1' });
  tabs.style.borderRadius = '10px';
  rects.set(tabs, { top: 52, left: 284, width: 220, height: 34 });
  const activeTabLink = el('a', { 'aria-current': 'page' }, 'Marketplace');
  tabs.appendChild(activeTabLink);

  const envSwitcher = el(
    'button',
    { 'data-testid': 'customizations-environment-switcher', class: 'rounded-lg px-3 py-1.5' },
    'Local'
  );
  envSwitcher.style.borderRadius = '8px';
  rects.set(envSwitcher, { top: 52, left: 520, width: 140, height: 34 });

  const searchField = el('div', { class: 'agy-field rounded-lg px-3 py-1.5' });
  searchField.style.borderRadius = '10px';
  rects.set(searchField, { top: 92, left: 284, width: 320, height: 34 });
  const searchInput = el('input', { 'data-testid': 'customizations-search', type: 'search' });
  rects.set(searchInput, { top: 94, left: 292, width: 300, height: 30 });
  searchField.appendChild(searchInput);

  const filterBtn = el(
    'button',
    { 'data-testid': 'marketplace-filter-button', class: 'rounded-lg px-3 py-1.5' },
    'Filter'
  );
  filterBtn.style.borderRadius = '8px';
  rects.set(filterBtn, { top: 92, left: 620, width: 96, height: 34 });

  stickyHeader.append(tabs, envSwitcher, searchField, filterBtn);

  const marketplace = el('div', {
    'data-testid': 'customizations-marketplace',
    class: 'bg-background px-6 py-4 space-y-6',
  });
  rects.set(marketplace, () => ({
    top: 136 - scrollState.scrollTop,
    left: 260,
    width: 1180,
    height: 1800,
  }));

  const carousel = el('div', { 'data-testid': 'featured-carousel' });
  const spotlightHost = el('div', { class: 'agy-spotlight-host' });
  const spotlightCard = el('div', { class: 'agy-spotlight-card rounded-3xl relative p-6' });
  spotlightCard.style.borderRadius = '24px';
  rects.set(spotlightCard, () => ({
    top: 160 - scrollState.scrollTop,
    left: 284,
    width: 960,
    height: 240,
  }));

  const spotlightStage = el('div', { class: 'agy-spotlight-stage relative' });
  const spotlightBackdrop = el('div', { class: 'absolute inset-0 -z-10' });
  const spotlightTileA = el('div', { class: 'agy-spotlight-sway-shell rounded-xl' });
  const spotlightTileB = el('div', { class: 'agy-spotlight-sway-shell rounded-xl' });
  spotlightStage.append(spotlightBackdrop, spotlightTileA, spotlightTileB);
  spotlightCard.appendChild(spotlightStage);
  spotlightHost.appendChild(spotlightCard);
  carousel.appendChild(spotlightHost);

  const cards: HTMLElement[] = [];
  const cardCount = options?.cardCount ?? 8;
  for (let i = 0; i < cardCount; i += 1) {
    const card = el('div', { 'data-testid': 'customization-card', class: 'rounded-xl border p-4' });
    card.style.borderRadius = '12px';
    rects.set(card, () => ({
      top: 430 + Math.floor(i / 3) * 160 - scrollState.scrollTop,
      left: 284 + (i % 3) * 350,
      width: 330,
      height: 140,
    }));
    cards.push(card);
  }

  marketplace.append(carousel, ...cards);
  scroller.append(stickyHeader, marketplace);
  pageRoot.appendChild(scroller);

  return {
    pageRoot,
    scroller,
    scrollState,
    stickyHeader,
    tabs,
    envSwitcher,
    searchField,
    searchInput,
    filterBtn,
    marketplace,
    carousel,
    spotlightCard,
    spotlightStage,
    spotlightBackdrop,
    spotlightTileA,
    spotlightTileB,
    cards,
  };
}

function buildAutomationPage(rects: RectRegistry, options?: { withModal?: boolean }) {
  const view = el('div', {
    'data-testid': 'sidecars-view',
    class: 'flex flex-col h-full bg-background',
  });
  rects.set(view, { top: 40, left: 260, width: 1180, height: 860 });

  const listScroller = el('div', { class: 'flex-1 overflow-y-auto bg-background p-6' });
  rects.set(listScroller, { top: 40, left: 260, width: 1180, height: 860 });
  const listScroll = attachScrollMetrics(listScroller, {
    scrollTop: 0,
    scrollHeight: 1600,
    clientHeight: 860,
  });

  const nonStickyInner = el('div', { class: 'bg-background space-y-4' });
  rects.set(nonStickyInner, () => ({
    top: 64 - listScroll.scrollTop,
    left: 284,
    width: 960,
    height: 1000,
  }));

  const createWithPrompt = el(
    'button',
    { 'data-testid': 'sidecar-create-with-prompt', class: 'rounded-lg px-3 py-1.5' },
    'Create with prompt'
  );
  createWithPrompt.style.borderRadius = '8px';
  rects.set(createWithPrompt, () => ({
    top: 80 - listScroll.scrollTop,
    left: 284,
    width: 180,
    height: 36,
  }));

  const newBtn = el(
    'button',
    { 'data-testid': 'sidecar-new-button', class: 'rounded-lg px-3 py-1.5' },
    'New'
  );
  newBtn.style.borderRadius = '8px';
  rects.set(newBtn, () => ({
    top: 80 - listScroll.scrollTop,
    left: 480,
    width: 120,
    height: 36,
  }));

  const remoteCard = el('div', {
    'data-testid': 'remote-automation-chat-card',
    class: 'rounded-xl border p-4',
  });
  remoteCard.style.borderRadius = '12px';
  rects.set(remoteCard, () => ({
    top: 140 - listScroll.scrollTop,
    left: 284,
    width: 760,
    height: 120,
  }));

  const remoteSetupCta = el(
    'button',
    { 'data-testid': 'remote-automation-chat-setup', class: 'bg-primary rounded-lg px-3 py-1.5' },
    'Set up'
  );
  rects.set(remoteSetupCta, () => ({
    top: 190 - listScroll.scrollTop,
    left: 880,
    width: 130,
    height: 34,
  }));
  remoteCard.appendChild(remoteSetupCta);

  nonStickyInner.append(createWithPrompt, newBtn, remoteCard);
  listScroller.appendChild(nonStickyInner);
  view.appendChild(listScroller);

  let modalParts: {
    modal: HTMLElement;
    modalScroll: ScrollState;
    triggersCard: HTMLElement;
    selectTrigger: HTMLElement;
    promptWrapper: HTMLElement;
    promptTextarea: HTMLTextAreaElement;
    submitCta: HTMLElement;
  } | null = null;

  if (options?.withModal) {
    const modal = el('div', {
      'data-testid': 'new-sidecar-modal',
      class: 'flex-1 overflow-y-auto bg-background p-6',
    });
    rects.set(modal, { top: 40, left: 260, width: 1180, height: 860 });
    const modalScroll = attachScrollMetrics(modal, {
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 860,
    });

    const triggersCard = el('div', { class: 'rounded-xl border p-4' });
    triggersCard.style.borderRadius = '12px';
    rects.set(triggersCard, () => ({
      top: 100 - modalScroll.scrollTop,
      left: 320,
      width: 720,
      height: 160,
    }));
    const sched = el('div', { 'data-testid': 'automation-schedule-editor' });
    const selectTrigger = el('button', { class: 'agy-select-trigger rounded-md' }, 'Daily');
    rects.set(selectTrigger, () => ({
      top: 120 - modalScroll.scrollTop,
      left: 340,
      width: 140,
      height: 32,
    }));
    sched.appendChild(selectTrigger);
    triggersCard.appendChild(sched);

    const promptWrapper = el('div', { class: 'rounded-xl border' });
    promptWrapper.style.borderRadius = '12px';
    rects.set(promptWrapper, () => ({
      top: 290 - modalScroll.scrollTop,
      left: 320,
      width: 720,
      height: 180,
    }));
    const promptTextarea = el('textarea', {
      'data-testid': 'new-sidecar-prompt',
      class: 'w-full h-full bg-background p-3',
    }) as HTMLTextAreaElement;
    rects.set(promptTextarea, () => ({
      top: 292 - modalScroll.scrollTop,
      left: 322,
      width: 716,
      height: 176,
    }));
    promptWrapper.appendChild(promptTextarea);

    const submitCta = el(
      'button',
      { 'data-testid': 'new-sidecar-submit', class: 'bg-primary rounded-lg' },
      'Save'
    );
    rects.set(submitCta, () => ({
      top: 500 - modalScroll.scrollTop,
      left: 900,
      width: 140,
      height: 36,
    }));

    modal.append(triggersCard, promptWrapper, submitCta);
    view.appendChild(modal);

    modalParts = {
      modal,
      modalScroll,
      triggersCard,
      selectTrigger,
      promptWrapper,
      promptTextarea,
      submitCta,
    };
  }

  return {
    view,
    listScroller,
    listScroll,
    nonStickyInner,
    createWithPrompt,
    newBtn,
    remoteCard,
    remoteSetupCta,
    modalParts,
  };
}

function buildPluginDetailPage(rects: RectRegistry) {
  const detail = el('div', {
    'data-testid': 'plugin-detail',
    class: 'flex flex-col h-full bg-background',
  });
  rects.set(detail, { top: 40, left: 260, width: 1180, height: 860 });

  const scroller = el('div', {
    class: 'flex-1 overflow-y-auto p-6',
  });
  rects.set(scroller, { top: 40, left: 260, width: 1180, height: 860 });
  const scrollState = attachScrollMetrics(scroller, {
    scrollTop: 0,
    scrollHeight: 1700,
    clientHeight: 860,
  });

  const promptList = el('div', {
    'data-testid': 'plugin-suggested-prompt-list',
    class: 'rounded-xl border p-4 space-y-2',
  });
  promptList.style.borderRadius = '12px';
  rects.set(promptList, () => ({
    top: 220 - scrollState.scrollTop,
    left: 284,
    width: 760,
    height: 180,
  }));

  scroller.appendChild(promptList);
  detail.appendChild(scroller);
  return { detail, scroller, scrollState, promptList };
}

function buildCodeReviewSidePanel(rects: RectRegistry) {
  const sidePanelBody = el('div', { 'data-side-panel-body': 'true', class: 'relative' });
  rects.set(sidePanelBody, { top: 40, left: 900, width: 540, height: 860 });

  const createStickyFileHeader = (name: string) => {
    const wrap = el('div', { class: 'sticky top-0' });
    const header = el('div', { class: 'sticky top-0 z-10 bg-background border-b px-3 py-2' });
    rects.set(header, { top: 40, left: 900, width: 540, height: 36 });
    const inner = el('div', { class: 'bg-background flex items-center' }, name);
    header.appendChild(inner);
    wrap.appendChild(header);
    return { wrap, header, inner };
  };

  const fileA = createStickyFileHeader('src/alpha.ts');
  sidePanelBody.appendChild(fileA.wrap);
  return { sidePanelBody, fileA, createStickyFileHeader };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function collectNonStageApogeeAttributes(extraNodes: Element[] = []): Array<{
  tag: string;
  id: string;
  attr: string;
  value: string;
}> {
  const seen = new Set<Element>();
  const all: Element[] = [document.documentElement, ...Array.from(document.querySelectorAll('*'))];
  for (const n of extraNodes) {
    all.push(n, ...Array.from(n.querySelectorAll('*')));
  }
  const found: Array<{ tag: string; id: string; attr: string; value: string }> = [];
  for (const node of all) {
    if (seen.has(node)) continue;
    seen.add(node);
    if (node.id === STAGE_ELEMENT_ID || node.closest?.(`#${STAGE_ELEMENT_ID}`)) continue;
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        found.push({ tag: node.tagName, id: node.id, attr: attr.name, value: attr.value });
      }
    }
  }
  return found;
}

function assertZeroNestedGlassHosts(): void {
  const glassSelector = '[data-apogee-glass-host], [data-apogee-gpu-glass-host="1"]';
  const hosts = Array.from(document.querySelectorAll<HTMLElement>(glassSelector));
  for (let i = 0; i < hosts.length; i += 1) {
    for (let j = 0; j < hosts.length; j += 1) {
      if (i === j) continue;
      expect(
        hosts[i]!.contains(hosts[j]!),
        `Strict non-nesting violated: ${hosts[i]!.outerHTML.slice(0, 100)} contains ${hosts[j]!.outerHTML.slice(0, 100)}`
      ).toBe(false);
    }
  }
}

describe('Adversarial: theme-optics Automation & Plugins Stage Transparency, Sticky Header Passthrough, Scroll-Group Separation, Tier-2 Fallback, CSS & Zero-Residue Teardown', () => {
  let rects: RectRegistry;
  let raf: RafController;
  let gpuMock: FullGpuMock;
  let gpuTracker: GpuSurfaceTracker;
  const activeControllers: AbortController[] = [];
  const activeHarnesses: Array<{ dispose(): void }> = [];

  const trackAc = () => {
    const ac = new AbortController();
    activeControllers.push(ac);
    return ac;
  };

  const trackHarness = (opts?: Parameters<typeof createThemeOpticsHarness>[0]) => {
    const h = createThemeOpticsHarness({ withLocale: true, ...opts });
    activeHarnesses.push(h);
    return h;
  };

  beforeEach(() => {
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('style');
    for (const attr of Array.from(document.documentElement.attributes)) {
      if (attr.name.startsWith('data-apogee-')) {
        document.documentElement.removeAttribute(attr.name);
      }
    }
    setViewportSize(1440, 900, 1);
    rects = installRectRegistry();
    raf = installManualRaf(100);
    gpuMock = installFullGpuMock(true);
    gpuTracker = installGpuSurfaceTracker();
  });

  afterEach(() => {
    for (const ac of activeControllers.splice(0)) {
      if (!ac.signal.aborted) ac.abort();
    }
    for (const h of activeHarnesses.splice(0)) {
      h.dispose();
    }
    gpuTracker.restore();
    gpuMock.restore();
    raf.restore();
    rects.restore();
    clearSoftGlassModuleCaches();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  // ==========================================================================
  // 1. Stage = none Untouched
  // ==========================================================================

  describe('1. Stage = none leaves Automation & Plugins completely untouched', () => {
    it('stamps zero stage-clear, page-sticky, spotlight, or Soft Glass attributes/canvases when wallpaper.source.kind === "none"', async () => {
      const { sheet } = mountShell(rects);
      const plugins = buildPluginsMarketplacePage(rects);
      const auto = buildAutomationPage(rects, { withModal: true });
      const detail = buildPluginDetailPage(rects);
      sheet.append(plugins.pageRoot, auto.view, detail.detail);

      const h = trackHarness({
        config: makeDefaultConfig(undefined, { kind: 'none' }),
      });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      // Scroll Plugins page while Stage = none
      plugins.scrollState.scrollTop = 220;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      await flushMicrotasks();
      raf.flushAll();

      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-no-bg-transition]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-page-sticky]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-page-sticky-stuck]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-stage]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-backdrop]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-tile]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-inner-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-plate]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-review-sticky-canvas]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-conv-fade-vp]')).toHaveLength(0);
    });
  });

  // ==========================================================================
  // 2. Tier-1 GPU Active: Plugins Marketplace Sticky Header, Scroll-Stuck, Tab Reset & Scroll-Group Separation
  // ==========================================================================

  describe('2. Tier-1 GPU active — Plugins sticky header passthrough, scroll-stuck toggle, tab-switch shrink reset & scroll-group separation', () => {
    it('separates viewport-stationary sticky header controls (no scrollGroupId) from in-flow Spotlight card (scrollGroupId + clipRect.top >= stickyHeader.bottom), manages rawStagePassthrough sticky canvas & stuck toggle, and applies ZERO conv-fade-vp/mask-image', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const plugins = buildPluginsMarketplacePage(rects, { cardCount: 10 });
      sheet.appendChild(plugins.pageRoot);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).toBe('1');
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).not.toBeNull();

      // Page transparency & sticky header contract
      expect(plugins.pageRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(plugins.pageRoot.getAttribute('data-apogee-no-bg-transition')).toBe('1');
      expect(plugins.marketplace.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-stage-clear')).toBeNull();

      // Sticky header passthrough canvas backed by rawStagePassthrough: true
      const stickyCanvas = plugins.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(stickyCanvas, 'Plugins sticky header must mount passthrough canvas').not.toBeNull();
      const stickySurf = gpuTracker.findByBlitCanvas(stickyCanvas!);
      expect(stickySurf, 'Sticky header canvas must be backed by GPU surface').toBeDefined();
      expect(stickySurf!.rawStagePassthrough).toBe(true);

      // Zero conversation fade / mask-image on page scroller
      expect(plugins.scroller.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(plugins.scroller.style.maskImage).toBe('');
      expect(plugins.scroller.style.getPropertyValue('-webkit-mask-image')).toBe('');

      // CRITICAL SCROLL-GROUP SEPARATION INVARIANT:
      // 1) Sticky header controls -> blitted GPU glass plates WITHOUT scrollGroupId
      for (const ctrl of [
        plugins.tabs,
        plugins.envSwitcher,
        plugins.searchField,
        plugins.filterBtn,
      ]) {
        expect(ctrl.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(ctrl.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
        expect(ctrl.getAttribute('data-apogee-glass-role')).toBe('page-control');
        const plate = ctrl.querySelector<HTMLCanvasElement>(
          ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
        );
        expect(plate, `header control ${ctrl.getAttribute('data-testid') ?? ctrl.className} plate`).not.toBeNull();
        const surf = gpuTracker.findByBlitHost(ctrl);
        expect(surf, 'header control GPU surface descriptor').toBeDefined();
        expect(
          surf!.scrollGroupId,
          `header control ${ctrl.getAttribute('data-testid') ?? ctrl.className} MUST be viewport-stationary (no scrollGroupId)`
        ).toBeUndefined();
      }

      // 2) In-flow Spotlight card below sticky header -> blitted GPU glass plate WITH scrollGroupId + clipRect.top >= stickyHeader.bottom
      expect(plugins.spotlightCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(plugins.spotlightCard.getAttribute('data-apogee-gpu-glass-blitted')).toBe('1');
      expect(plugins.spotlightCard.getAttribute('data-apogee-glass-role')).toBe('page-card');
      const spotlightPlate = plugins.spotlightCard.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-gpu-glass-plate="1"]'
      );
      expect(spotlightPlate).not.toBeNull();
      const spotlightSurf = gpuTracker.findByBlitHost(plugins.spotlightCard);
      expect(spotlightSurf).toBeDefined();
      expect(typeof spotlightSurf!.scrollGroupId).toBe('string');
      expect(spotlightSurf!.scrollGroupId!.length).toBeGreaterThan(0);
      expect(spotlightSurf!.clipRect, 'Spotlight card must be clipped below sticky header').toBeDefined();
      const stickyBottom = plugins.stickyHeader.getBoundingClientRect().bottom; // 40 + 96 = 136
      expect(spotlightSurf!.clipRect!.top).toBeGreaterThanOrEqual(stickyBottom);

      // Unbounded customization-card items remain completely flat (zero glass)
      for (const card of plugins.cards) {
        expect(card.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        expect(card.getAttribute('data-apogee-glass-host')).toBeNull();
        expect(card.querySelector('canvas[data-apogee-gpu-glass-plate="1"]')).toBeNull();
      }

      // Stuck attribute threshold checks: 0 -> 0.4 (not stuck) -> 120 (stuck + scrollGroup update) -> 0 (unstuck)
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();

      plugins.scrollState.scrollTop = 0.4;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();

      gpuTracker.clearScrollCalls();
      plugins.scrollState.scrollTop = 120;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBe('1');
      expect(
        gpuTracker.scrollGroupCalls.some(
          (c) =>
            c.groupId === spotlightSurf!.scrollGroupId &&
            c.offsetY === 120 &&
            (c.edgeFadeTopPx ?? 0) === 0 &&
            (c.edgeFadeBottomPx ?? 0) === 0
        ),
        'scrolling Plugins scroller must update setGpuScrollGroupState(groupId, 120, 0, 0)'
      ).toBe(true);

      plugins.scrollState.scrollTop = 0;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();

      // Tab switch shrink reset WITHOUT a synthetic 'scroll' event:
      // Scroll down to 240 (stuck="1"), then host switches from Marketplace -> Installed resetting scrollTop=0
      plugins.scrollState.scrollTop = 240;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBe('1');

      plugins.scrollState.scrollTop = 0;
      plugins.marketplace.remove();
      const installed = el('div', {
        'data-testid': 'customizations-installed',
        class: 'bg-background px-6 py-4',
      });
      rects.set(installed, { top: 136, left: 260, width: 1180, height: 500 });
      plugins.scroller.appendChild(installed);

      await flushMicrotasks();
      raf.flushAll();

      expect(
        plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck'),
        'switching tab and shrinking scrollTop back to 0 must clear data-apogee-page-sticky-stuck'
      ).toBeNull();
      expect(installed.getAttribute('data-apogee-stage-clear')).toBe('1');
      assertZeroNestedGlassHosts();
    });
  });

  // ==========================================================================
  // 3. Automation (/sidecars + new-sidecar-modal) & Plugin Detail + innerClearElement Lifecycle
  // ==========================================================================

  describe('3. Tier-1 GPU active — Automation list, Create/Edit modal innerClearElement lifecycle, and Plugin Detail', () => {
    it('mounts scroll-grouped GPU glass on Automation list controls/card and Plugin Detail suggested prompts with zero conv-fade-vp', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const auto = buildAutomationPage(rects, { withModal: false });
      const detail = buildPluginDetailPage(rects);
      sheet.append(auto.view, detail.detail);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      expect(auto.view.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(auto.view.getAttribute('data-apogee-no-bg-transition')).toBe('1');
      expect(auto.listScroller.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      expect(detail.detail.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(detail.scroller.getAttribute('data-apogee-conv-fade-vp')).toBeNull();

      // Automation curated surfaces -> blitted GPU plates WITH scrollGroupId
      const autoGroupIds = new Set<string>();
      for (const hostEl of [auto.createWithPrompt, auto.newBtn, auto.remoteCard]) {
        expect(hostEl.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
        expect(hostEl.querySelector(':scope > canvas[data-apogee-gpu-glass-plate="1"]')).not.toBeNull();
        const surf = gpuTracker.findByBlitHost(hostEl);
        expect(surf).toBeDefined();
        expect(surf!.scrollGroupId).toBeTruthy();
        autoGroupIds.add(surf!.scrollGroupId!);
      }
      expect(autoGroupIds.size).toBe(1);
      const [autoGroupId] = Array.from(autoGroupIds);

      // Solid CTA untouched
      expect(auto.remoteSetupCta.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(auto.remoteSetupCta.getAttribute('data-apogee-glass-host')).toBeNull();

      // Scroll Automation list scroller
      gpuTracker.clearScrollCalls();
      auto.listScroll.scrollTop = 95;
      auto.listScroller.dispatchEvent(new Event('scroll'));
      expect(
        gpuTracker.scrollGroupCalls.some(
          (c) =>
            c.groupId === autoGroupId &&
            c.offsetY === 95 &&
            (c.edgeFadeTopPx ?? 0) === 0 &&
            (c.edgeFadeBottomPx ?? 0) === 0
        )
      ).toBe(true);

      // Plugin Detail suggested prompts -> blitted GPU plate WITH its own scrollGroupId
      expect(detail.promptList.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(detail.promptList.querySelector(':scope > canvas[data-apogee-gpu-glass-plate="1"]')).not.toBeNull();
      const detailSurf = gpuTracker.findByBlitHost(detail.promptList);
      expect(detailSurf).toBeDefined();
      expect(detailSurf!.scrollGroupId).toBeTruthy();
      expect(detailSurf!.scrollGroupId).not.toBe(autoGroupId);

      gpuTracker.clearScrollCalls();
      detail.scrollState.scrollTop = 180;
      detail.scroller.dispatchEvent(new Event('scroll'));
      expect(
        gpuTracker.scrollGroupCalls.some(
          (c) =>
            c.groupId === detailSurf!.scrollGroupId &&
            c.offsetY === 180 &&
            (c.edgeFadeTopPx ?? 0) === 0 &&
            (c.edgeFadeBottomPx ?? 0) === 0
        )
      ).toBe(true);
      assertZeroNestedGlassHosts();
    });

    it('manages GPU innerClearElement on textarea[data-testid="new-sidecar-prompt"] across sibling invalidation, modal close, Stage=none, and abort teardown', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const auto = buildAutomationPage(rects, { withModal: true });
      const modal = auto.modalParts!;
      sheet.appendChild(auto.view);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      // Triggers card & Instructions card mount scroll-grouped GPU glass; inner select & submit untouched
      expect(modal.triggersCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      const triggersSurf = gpuTracker.findByBlitHost(modal.triggersCard);
      expect(triggersSurf?.scrollGroupId).toBeTruthy();
      expect(modal.selectTrigger.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(modal.selectTrigger.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(modal.submitCta.getAttribute('data-apogee-gpu-glass-host')).toBeNull();

      expect(modal.promptWrapper.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(
        modal.promptWrapper.querySelector(':scope > canvas[data-apogee-gpu-glass-plate="1"]')
      ).not.toBeNull();
      expect(modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
      const promptSurf = gpuTracker.findByBlitHost(modal.promptWrapper);
      expect(promptSurf?.scrollGroupId).toBe(triggersSurf!.scrollGroupId);

      // Scrolling new-sidecar-modal updates its GPU scroll group with zero conv-fade-vp
      expect(modal.modal.getAttribute('data-apogee-conv-fade-vp')).toBeNull();
      gpuTracker.clearScrollCalls();
      modal.modalScroll.scrollTop = 110;
      modal.modal.dispatchEvent(new Event('scroll'));
      expect(
        gpuTracker.scrollGroupCalls.some(
          (c) =>
            c.groupId === triggersSurf!.scrollGroupId &&
            c.offsetY === 110 &&
            (c.edgeFadeTopPx ?? 0) === 0 &&
            (c.edgeFadeBottomPx ?? 0) === 0
        )
      ).toBe(true);

      // Path 1: Sibling helper/error element invalidates sole-child Instructions wrapper
      const errorMsg = el('p', { class: 'text-xs text-destructive' }, 'Invalid prompt');
      modal.promptWrapper.appendChild(errorMsg);
      await flushMicrotasks();
      raf.flushAll();

      expect(
        modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear'),
        'sibling invalidation must clean up data-apogee-glass-inner-clear'
      ).toBeNull();
      expect(modal.promptWrapper.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(
        modal.promptWrapper.querySelector('canvas[data-apogee-gpu-glass-plate="1"]')
      ).toBeNull();

      // Removing sibling restores glass + innerClear cleanly
      errorMsg.remove();
      await flushMicrotasks();
      raf.flushAll();
      expect(modal.promptWrapper.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBe('1');

      // Path 2: Modal closes (removed from DOM) -> cleans up detached textarea reference cleanly
      const detachedTextarea = modal.promptTextarea;
      modal.modal.remove();
      await flushMicrotasks();
      raf.flushAll();

      expect(
        detachedTextarea.getAttribute('data-apogee-glass-inner-clear'),
        'modal close must clear data-apogee-glass-inner-clear'
      ).toBeNull();

      // Path 3: Re-mount modal -> switch Stage to none -> cleans up innerClear
      auto.view.appendChild(modal.modal);
      await flushMicrotasks();
      raf.flushAll();
      expect(modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBe('1');

      const noneCfg = makeDefaultConfig(undefined, { kind: 'none' });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks();
      raf.flushAll();

      expect(
        modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear'),
        'Stage=none must clear data-apogee-glass-inner-clear'
      ).toBeNull();

      // Path 4: Re-enable Stage -> abort() teardown -> cleans up innerClear
      const activeCfg = makeDefaultConfig(undefined, { kind: 'aurora-ripple' });
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      await flushMicrotasks();
      raf.flushAll();
      expect(modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBe('1');

      ac.abort();
      await flushMicrotasks();
      raf.flushAll();

      expect(
        modal.promptTextarea.getAttribute('data-apogee-glass-inner-clear'),
        'abort() teardown must clear data-apogee-glass-inner-clear'
      ).toBeNull();
    });
  });

  // ==========================================================================
  // 4. Tier-2 SVG Fallback (WebGL2 unavailable)
  // ==========================================================================

  describe('4. Tier-2 SVG fallback — Automation & Plugins transparency, sticky stuck toggle & SVG leaf-plates', () => {
    it('falls back cleanly to Tier-2 SVG leaf-plates without GPU canvases while preserving sticky stuck toggle, innerClear lifecycle, and exclusions', async () => {
      gpuMock.setWebGL2Available(false);
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const plugins = buildPluginsMarketplacePage(rects);
      const auto = buildAutomationPage(rects, { withModal: true });
      const detail = buildPluginDetailPage(rects);
      sheet.append(plugins.pageRoot, auto.view, detail.detail);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      expect(document.documentElement.getAttribute('data-apogee-gpu-glass-active')).not.toBe('1');

      // Stage transparency + sticky header without GPU passthrough canvas
      expect(plugins.pageRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(
        plugins.stickyHeader.querySelector('canvas[data-apogee-review-sticky-canvas="1"]')
      ).toBeNull();

      // Sticky stuck toggle still works under Tier-2 fallback
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();
      plugins.scrollState.scrollTop = 100;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBe('1');
      plugins.scrollState.scrollTop = 0;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();

      // All curated Automation & Plugins controls/cards mount Tier-2 leaf-plate (zero GPU plates)
      const curatedTargets = [
        plugins.tabs,
        plugins.envSwitcher,
        plugins.searchField,
        plugins.filterBtn,
        plugins.spotlightCard,
        auto.createWithPrompt,
        auto.newBtn,
        auto.remoteCard,
        auto.modalParts!.triggersCard,
        auto.modalParts!.promptWrapper,
        detail.promptList,
      ];
      for (const node of curatedTargets) {
        expect(
          node.getAttribute('data-apogee-glass-host'),
          `Tier-2 leaf-plate expected on ${node.getAttribute('data-testid') ?? node.className}`
        ).toBe('leaf-plate');
        expect(node.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
        expect(node.querySelector('canvas[data-apogee-gpu-glass-plate="1"]')).toBeNull();
        expect(node.querySelector(':scope > [data-apogee-owned="1"]')).not.toBeNull();
      }

      // Instructions textarea gets innerClear under Tier-2 and cleans up on sibling insertion
      expect(auto.modalParts!.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBe('1');
      const helper = el('span', {}, 'Helper text');
      auto.modalParts!.promptWrapper.appendChild(helper);
      await flushMicrotasks();
      raf.flushAll();
      expect(auto.modalParts!.promptTextarea.getAttribute('data-apogee-glass-inner-clear')).toBeNull();

      // Exclusions remain untouched
      for (const card of plugins.cards) {
        expect(card.getAttribute('data-apogee-glass-host')).toBeNull();
      }
      expect(auto.remoteSetupCta.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(auto.modalParts!.submitCta.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(auto.modalParts!.selectTrigger.getAttribute('data-apogee-glass-host')).toBeNull();
      assertZeroNestedGlassHosts();
    });
  });

  // ==========================================================================
  // 5. Coexistence with Code Review Sticky Headers
  // ==========================================================================

  describe('5. Coexistence between Plugins sticky header and Code Review sticky headers', () => {
    it('never evicts Plugins sticky header passthrough canvas when Review sticky headers mount/mutate/unmount, and vice versa', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const plugins = buildPluginsMarketplacePage(rects);
      const review = buildCodeReviewSidePanel(rects);
      sheet.append(plugins.pageRoot, review.sidePanelBody);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      const pluginsCanvas = plugins.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      const reviewCanvasA = review.fileA.header.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(pluginsCanvas, 'Plugins sticky passthrough canvas mounted').not.toBeNull();
      expect(reviewCanvasA, 'Review sticky passthrough canvas mounted').not.toBeNull();
      expect(gpuTracker.findByBlitCanvas(pluginsCanvas!)?.rawStagePassthrough).toBe(true);
      expect(gpuTracker.findByBlitCanvas(reviewCanvasA!)?.rawStagePassthrough).toBe(true);

      // Mutate Code Review sticky headers: add fileB, remove fileA
      const fileB = review.createStickyFileHeader('src/beta.ts');
      review.sidePanelBody.appendChild(fileB.wrap);
      review.fileA.wrap.remove();
      await flushMicrotasks();
      raf.flushAll();

      const pluginsCanvasAfterReviewMut = plugins.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      const reviewCanvasB = fileB.header.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(
        pluginsCanvasAfterReviewMut,
        'Review sticky mutation MUST NOT evict Plugins sticky passthrough canvas'
      ).toBe(pluginsCanvas);
      expect(gpuTracker.findByBlitCanvas(pluginsCanvas!)?.rawStagePassthrough).toBe(true);
      expect(reviewCanvasB, 'New Review sticky header must mount its own passthrough canvas').not.toBeNull();
      expect(gpuTracker.findByBlitCanvas(reviewCanvasB!)?.rawStagePassthrough).toBe(true);

      // Unmount Plugins page: Code Review fileB sticky canvas MUST stay intact
      plugins.pageRoot.remove();
      await flushMicrotasks();
      raf.flushAll();

      const reviewCanvasBAfterPluginsUnmount = fileB.header.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(
        reviewCanvasBAfterPluginsUnmount,
        'Unmounting Plugins page MUST NOT evict Code Review sticky passthrough canvas'
      ).toBe(reviewCanvasB);
      expect(gpuTracker.findByBlitCanvas(reviewCanvasB!)?.rawStagePassthrough).toBe(true);

      // Re-mount Plugins page, then unmount Review side panel: Plugins sticky canvas MUST stay intact
      sheet.appendChild(plugins.pageRoot);
      await flushMicrotasks();
      raf.flushAll();
      const remountedPluginsCanvas = plugins.stickyHeader.querySelector<HTMLCanvasElement>(
        ':scope > canvas[data-apogee-review-sticky-canvas="1"]'
      );
      expect(remountedPluginsCanvas).not.toBeNull();

      review.sidePanelBody.remove();
      await flushMicrotasks();
      raf.flushAll();

      expect(
        plugins.stickyHeader.querySelector(':scope > canvas[data-apogee-review-sticky-canvas="1"]')
      ).toBe(remountedPluginsCanvas);
      expect(gpuTracker.findByBlitCanvas(remountedPluginsCanvas!)?.rawStagePassthrough).toBe(true);
    });
  });

  // ==========================================================================
  // 6. Spotlight Chrome Stamps (Synchronous Microtask Fast-Path & Cleanup)
  // ==========================================================================

  describe('6. Spotlight chrome stamps — microtask fast-path on mount & clean removal', () => {
    it('stamps Spotlight stage/backdrop/tiles, Plugins sticky header, and Automation/Plugins stage-clear synchronously in MutationObserver microtask BEFORE rAF, and cleans up on unmount/teardown', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      // Dynamically mount Plugins Marketplace + Automation views AFTER plugin mount
      const plugins = buildPluginsMarketplacePage(rects);
      const auto = buildAutomationPage(rects);
      sheet.append(plugins.pageRoot, auto.view);

      // Flush ONLY microtasks (do NOT flush rAF yet!) to test synchronous fast-path pre-stamping
      await flushMicrotasks();

      expect(plugins.pageRoot.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(plugins.pageRoot.getAttribute('data-apogee-no-bg-transition')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky')).toBe('1');
      expect(plugins.stickyHeader.getAttribute('data-apogee-stage-clear')).toBeNull();
      expect(auto.view.getAttribute('data-apogee-stage-clear')).toBe('1');
      expect(auto.view.getAttribute('data-apogee-no-bg-transition')).toBe('1');

      expect(plugins.spotlightStage.getAttribute('data-apogee-spotlight-stage')).toBe('1');
      expect(plugins.spotlightBackdrop.getAttribute('data-apogee-spotlight-backdrop')).toBe('1');
      expect(plugins.spotlightTileA.getAttribute('data-apogee-spotlight-tile')).toBe('1');
      expect(plugins.spotlightTileB.getAttribute('data-apogee-spotlight-tile')).toBe('1');

      // Full rAF sync keeps all stamps intact
      raf.flushAll();
      expect(plugins.spotlightStage.getAttribute('data-apogee-spotlight-stage')).toBe('1');
      expect(plugins.spotlightBackdrop.getAttribute('data-apogee-spotlight-backdrop')).toBe('1');
      expect(plugins.spotlightTileA.getAttribute('data-apogee-spotlight-tile')).toBe('1');
      expect(plugins.spotlightTileB.getAttribute('data-apogee-spotlight-tile')).toBe('1');

      // Removing carousel cleans up spotlight stamps cleanly on next sync
      plugins.carousel.remove();
      await flushMicrotasks();
      raf.flushAll();

      expect(plugins.spotlightStage.getAttribute('data-apogee-spotlight-stage')).toBeNull();
      expect(plugins.spotlightBackdrop.getAttribute('data-apogee-spotlight-backdrop')).toBeNull();
      expect(plugins.spotlightTileA.getAttribute('data-apogee-spotlight-tile')).toBeNull();
      expect(plugins.spotlightTileB.getAttribute('data-apogee-spotlight-tile')).toBeNull();
    });
  });

  // ==========================================================================
  // 7. theme.css Raw & LightningCSS-Minified Invariants
  // ==========================================================================

  describe('7. theme.css raw & LightningCSS-minified invariants', () => {
    const rawNoComments = stripCssComments(REAL_THEME_CSS);
    const minifiedCss = Buffer.from(
      lightningTransform({
        filename: 'theme.css',
        code: Buffer.from(REAL_THEME_CSS, 'utf8'),
        minify: true,
      }).code
    ).toString('utf8');

    it('contains ZERO border-radius declarations and ZERO raw data-testid= or .agy- selectors in both raw and LightningCSS-minified output', () => {
      for (const [label, css] of [
        ['raw', rawNoComments],
        ['minified', minifiedCss],
      ] as const) {
        expect(css, `${label} theme.css MUST NOT contain border-radius:`).not.toMatch(
          /border-radius\s*:/i
        );
        expect(css, `${label} theme.css MUST NOT contain raw data-testid=`).not.toMatch(
          /data-testid\s*=/i
        );
        expect(css, `${label} theme.css MUST NOT contain raw .agy-`).not.toMatch(/\.agy-/);
      }
    });

    it('defines valid active-stage rules for page-sticky, page-sticky-stuck, spotlight chrome, and page-control/page-card focus & active-tab styles in both raw and minified CSS', () => {
      // Raw rule-block audit: every rule mentioning these attributes must be active-stage gated
      const ruleBlocks = Array.from(rawNoComments.matchAll(/([^{}@]+)\{([^{}]+)\}/g)).map((m) => ({
        selector: m[1]!.replace(/\s+/g, ' ').trim(),
        body: m[2]!.trim(),
      }));

      const targetTokens = [
        'data-apogee-page-sticky',
        'data-apogee-spotlight-stage',
        'data-apogee-spotlight-backdrop',
        'data-apogee-spotlight-tile',
        "data-apogee-glass-role='page-control'",
        "data-apogee-glass-role='page-card'",
      ];

      for (const token of targetTokens) {
        const matching = ruleBlocks.filter((r) => r.selector.includes(token));
        expect(matching.length, `expected active-stage rules for ${token}`).toBeGreaterThan(0);
        for (const r of matching) {
          for (const sel of r.selector.split(',').map((s) => s.trim())) {
            if (!sel.includes(token)) continue;
            expect(
              sel.startsWith(":root[data-apogee-active='1'][data-apogee-stage-active='1']"),
              `rule for ${token} must be active-stage gated: ${sel}`
            ).toBe(true);
          }
        }
      }

      // Specific semantic rule checks in raw CSS
      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-page-sticky='1'") &&
            !r.selector.includes('data-apogee-page-sticky-stuck') &&
            /background-color:\s*transparent\s*!important/.test(r.body)
        ),
        'page-sticky base transparent rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-page-sticky-stuck='1'") &&
            r.selector.includes("data-apogee-review-sticky-canvas='1'") &&
            /display:\s*block\s*!important/.test(r.body)
        ),
        'page-sticky-stuck reveals GPU passthrough canvas'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-page-sticky-stuck='1'") &&
            r.selector.includes(":not([data-apogee-gpu-glass-active='1'])") &&
            /background-color:\s*color-mix\(/.test(r.body)
        ),
        'page-sticky-stuck non-GPU fallback background rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-spotlight-stage='1'") &&
            /clip-path:\s*inset\(/.test(r.body)
        ),
        'spotlight-stage clip-path curve rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-spotlight-backdrop='1'") &&
            /background-color:\s*transparent\s*!important/.test(r.body)
        ),
        'spotlight-backdrop transparent rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-spotlight-tile='1'") &&
            /background-color:/.test(r.body)
        ),
        'spotlight-tile harmonized background rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-glass-role='page-control'") &&
            r.selector.includes(':focus-visible') &&
            r.selector.includes("data-apogee-glass-role='page-card'") &&
            r.selector.includes("textarea[data-apogee-glass-inner-clear='1']:focus-visible") &&
            /outline:/.test(r.body)
        ),
        'page-control & page-card textarea focus-visible outline rule'
      ).toBe(true);

      expect(
        ruleBlocks.some(
          (r) =>
            r.selector.includes("data-apogee-glass-role='page-control'") &&
            r.selector.includes("a[aria-current='page']") &&
            /backdrop-filter:\s*none\s*!important/.test(r.body)
        ),
        'page-control active-tab rule with backdrop-filter: none (non-nesting)'
      ).toBe(true);

      // Minified output preserves all selectors/rules cleanly without LightningCSS syntax drops
      for (const snippet of [
        'data-apogee-page-sticky',
        'data-apogee-page-sticky-stuck',
        'data-apogee-spotlight-stage',
        'data-apogee-spotlight-backdrop',
        'data-apogee-spotlight-tile',
        'page-control',
        'page-card',
        'aria-current=page',
      ]) {
        expect(minifiedCss, `minified CSS must retain ${snippet}`).toContain(snippet);
      }
    });
  });

  // ==========================================================================
  // 8. Strict Anti-Nesting & Zero-Residue Teardown (Stage = none AND Abort)
  // ==========================================================================

  describe('8. Strict anti-nesting & zero-residue teardown across Stage=none and AbortController.abort()', () => {
    it('enforces zero nested Soft Glass hosts across all Automation & Plugins views and leaves ZERO attributes, canvases, or scroll listeners behind on Stage=none AND on abort()', async () => {
      mountStageEl(rects);
      const { sheet } = mountShell(rects);
      const plugins = buildPluginsMarketplacePage(rects);
      const auto = buildAutomationPage(rects, { withModal: true });
      const detail = buildPluginDetailPage(rects);

      // Adversarial nested controls placed inside accepted Soft Glass hosts
      const nestedFilter = el('button', { 'data-testid': 'marketplace-filter-button' });
      rects.set(nestedFilter, { top: 200, left: 320, width: 90, height: 32 });
      plugins.spotlightCard.appendChild(nestedFilter);

      const nestedNewBtn = el('button', { 'data-testid': 'sidecar-new-button' });
      rects.set(nestedNewBtn, { top: 180, left: 320, width: 100, height: 32 });
      auto.remoteCard.appendChild(nestedNewBtn);

      sheet.append(plugins.pageRoot, auto.view, detail.detail);

      const h = trackHarness({ config: makeDefaultConfig() });
      const ac = trackAc();
      themeOpticsPlugin.mount(h.ctx, ac.signal);
      await flushMicrotasks();
      raf.flushAll();

      // Scroll down so stuck states and scroll groups are active before teardown
      plugins.scrollState.scrollTop = 180;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      auto.listScroll.scrollTop = 75;
      auto.listScroller.dispatchEvent(new Event('scroll'));
      detail.scrollState.scrollTop = 60;
      detail.scroller.dispatchEvent(new Event('scroll'));
      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBe('1');
      // Outer cards must win over nested controls (strict non-nesting, outer-ancestor-first)
      expect(plugins.spotlightCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(auto.remoteCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      expect(nestedFilter.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(nestedFilter.getAttribute('data-apogee-glass-host')).toBeNull();
      expect(nestedNewBtn.getAttribute('data-apogee-gpu-glass-host')).toBeNull();
      expect(nestedNewBtn.getAttribute('data-apogee-glass-host')).toBeNull();
      assertZeroNestedGlassHosts();

      // Phase A: Switch to Stage = none -> zero Automation/Plugins stage/glass attributes, canvases, or active scroll listeners
      const noneCfg = makeDefaultConfig(undefined, { kind: 'none' });
      h.setConfig(noneCfg);
      themeOpticsPlugin.onConfig?.(noneCfg);
      await flushMicrotasks();
      raf.flushAll();

      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas[data-apogee-review-sticky-canvas="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-gpu-glass-host]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-stage-clear]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-page-sticky]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-page-sticky-stuck]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-stage]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-backdrop]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-spotlight-tile]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-apogee-glass-inner-clear]')).toHaveLength(0);

      // Dispatch scroll events AFTER Stage = none -> proves scroll listeners were detached
      gpuTracker.clearScrollCalls();
      plugins.scrollState.scrollTop = 320;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      auto.listScroll.scrollTop = 150;
      auto.listScroller.dispatchEvent(new Event('scroll'));
      detail.scrollState.scrollTop = 140;
      detail.scroller.dispatchEvent(new Event('scroll'));

      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky-stuck')).toBeNull();
      expect(gpuTracker.scrollGroupCalls).toHaveLength(0);

      // Phase B: Re-enable active Stage, then abort() -> total zero-residue teardown
      const activeCfg = makeDefaultConfig(undefined, { kind: 'aurora-ripple' });
      h.setConfig(activeCfg);
      themeOpticsPlugin.onConfig?.(activeCfg);
      await flushMicrotasks();
      raf.flushAll();

      expect(plugins.stickyHeader.getAttribute('data-apogee-page-sticky')).toBe('1');
      expect(plugins.spotlightCard.getAttribute('data-apogee-gpu-glass-host')).toBe('1');
      assertZeroNestedGlassHosts();

      ac.abort();
      await flushMicrotasks();
      raf.flushAll();

      expect(collectNonStageApogeeAttributes()).toEqual([]);
      expect(document.querySelectorAll('canvas[data-apogee-gpu-glass-plate="1"]')).toHaveLength(0);
      expect(document.querySelectorAll('canvas[data-apogee-review-sticky-canvas="1"]')).toHaveLength(0);
      expect(document.getElementById(GPU_GLASS_CANVAS_ID)).toBeNull();
      expect(getSharedSoftGlassRefCount(document)).toBe(0);

      // Dispatch scroll events AFTER abort() -> zero listener leaks / zero attribute mutations
      gpuTracker.clearScrollCalls();
      plugins.scrollState.scrollTop = 410;
      plugins.scroller.dispatchEvent(new Event('scroll'));
      auto.listScroll.scrollTop = 210;
      auto.listScroller.dispatchEvent(new Event('scroll'));
      detail.scrollState.scrollTop = 210;
      detail.scroller.dispatchEvent(new Event('scroll'));

      expect(collectNonStageApogeeAttributes()).toEqual([]);
      expect(gpuTracker.scrollGroupCalls).toHaveLength(0);
    });
  });
});
