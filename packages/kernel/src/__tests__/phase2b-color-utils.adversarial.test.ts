/**
 * Phase 2B Adversarial Verification (B-4 Kernel-Internal Color Parser):
 * - Proves `packages/kernel/src/host-adapter/color-utils.ts` uses a single canonical
 *   `parseCssColorRgba` parser feeding BOTH `parseCssColorLuma` and `parseCssColorAlpha`.
 * - Verifies boundary cases, alpha cutoffs, CSS Color 4 syntax, non-sRGB functional colors,
 *   and zero `@apogee/soft-glass` import in kernel (single-chunk CSP invariant).
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseCssColorAlpha,
  parseCssColorLuma,
  parseCssColorRgba,
} from '../host-adapter/color-utils';

describe('Phase 2B Adversarial: B-4 Kernel Canonical Color Parser (color-utils.ts)', () => {
  it('parses transparent, white, black, #rgb/#rgba/#rrggbb/#rrggbbaa, rgb/rgba, and hsl/hsla via unified parseCssColorRgba', () => {
    expect(parseCssColorRgba('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(parseCssColorRgba('WHITE')).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseCssColorRgba('  black ')).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(parseCssColorRgba('#f808')).toEqual({
      r: 1,
      g: 0x88 / 255,
      b: 0,
      a: 0x88 / 255,
    });
    expect(parseCssColorRgba('#10203080')).toEqual({
      r: 0x10 / 255,
      g: 0x20 / 255,
      b: 0x30 / 255,
      a: 0x80 / 255,
    });
    expect(parseCssColorRgba('rgb(100%, 0%, 50%, 50%)')).toEqual({
      r: 1,
      g: 0,
      b: 0.5,
      a: 0.5,
    });
    expect(parseCssColorRgba('rgb(51 102 153 / 0.25)')).toEqual({
      r: 51 / 255,
      g: 102 / 255,
      b: 153 / 255,
      a: 0.25,
    });

    const hslRed = parseCssColorRgba('hsl(0deg 100% 50% / 75%)');
    expect(hslRed).not.toBeNull();
    expect(hslRed!.r).toBeCloseTo(1, 6);
    expect(hslRed!.g).toBeCloseTo(0, 6);
    expect(hslRed!.b).toBeCloseTo(0, 6);
    expect(hslRed!.a).toBeCloseTo(0.75, 6);

    const hslTurn = parseCssColorRgba('hsla(0.5turn, 100%, 50%, 0.6)');
    expect(hslTurn).not.toBeNull();
    expect(hslTurn!.r).toBeCloseTo(0, 6);
    expect(hslTurn!.g).toBeCloseTo(1, 6);
    expect(hslTurn!.b).toBeCloseTo(1, 6);
    expect(hslTurn!.a).toBeCloseTo(0.6, 6);
  });

  it('keeps parseCssColorLuma and parseCssColorAlpha strictly consistent on alpha cutoffs, malformed hex/rgb, and CSS Color 4 spaces', () => {
    // Low-alpha (< 0.5) colors return null luma but exact alpha
    expect(parseCssColorLuma('rgba(255, 255, 255, 0.49)')).toBeNull();
    expect(parseCssColorAlpha('rgba(255, 255, 255, 0.49)')).toBeCloseTo(0.49, 6);

    expect(parseCssColorLuma('rgba(255, 255, 255, 0.5)')).toBeCloseTo(1, 6);
    expect(parseCssColorAlpha('rgba(255, 255, 255, 0.5)')).toBeCloseTo(0.5, 6);

    // 4-arg CSS4 rgb() alpha supported consistently
    expect(parseCssColorAlpha('rgb(10, 20, 30, 0.25)')).toBeCloseTo(0.25, 6);
    expect(parseCssColorAlpha('transparent')).toBe(0);
    expect(parseCssColorLuma('transparent')).toBeNull();

    // Non-sRGB CSS Color 4 functions and opaque named colors keep well-defined alpha
    expect(parseCssColorAlpha('oklch(0.62 0.14 240 / 0.8)')).toBeCloseTo(0.8, 6);
    expect(parseCssColorAlpha('oklch(0.62 0.14 240 / 40%)')).toBeCloseTo(0.4, 6);
    expect(parseCssColorAlpha('oklab(0.5 -0.1 0.1)')).toBe(1);
    expect(parseCssColorAlpha('color(display-p3 1 0.5 0 / 0.35)')).toBeCloseTo(0.35, 6);
    expect(parseCssColorAlpha('rebeccapurple')).toBe(1);

    // Malformed / smuggled / dynamic CSS expressions rejected cleanly (0 alpha, null luma)
    for (const bad of [
      '',
      null,
      undefined,
      'none',
      'inherit',
      'initial',
      'unset',
      '#',
      '#12',
      '#12g',
      '#123z',
      '#123456zz',
      'var(--background)',
      'calc(1 + 1)',
      'color-mix(in srgb, white 50%, black)',
      'rgb(10, 20, 30) trailing',
      'oklch(0.5 0.1 200) trailing',
      'oklch(var(--bg))',
      'oklch(calc(0.5 + 0.1) 0.1 200)',
      'oklch(0.5 0.1 200) + oklch(0.5 0.1 200)',
      'oklch(0.5 0.1 200 / 0.5 / 0.5)',
      'oklch(not valid color)',
      'color(srgb 1 2)',
      'rgb(bad, 0, 0)',
    ]) {
      expect(parseCssColorLuma(bad), `luma(${String(bad)})`).toBeNull();
      expect(parseCssColorAlpha(bad), `alpha(${String(bad)})`).toBe(0);
    }
  });

  it('preserves kernel single-chunk CSP boundary (zero @apogee/soft-glass import in color-utils.ts)', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../host-adapter/color-utils.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/@apogee\/(?:soft-glass|motion|ui-kit)/);
  });
});
