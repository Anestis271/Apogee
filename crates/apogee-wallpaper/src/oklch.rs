//! Clean-room pure-Rust sRGB <-> Linear RGB <-> OKLab/OKLCH color science and
//! out-of-process dominant color extraction for `apogee-wallpaper`.
//!
//! Matrices follow Björn Ottosson's Oklab specification (public domain / MIT).

use apogee_platform::is_safe_media_path;
use apogee_protocol::{AdaptivePalette, PaletteTokenSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// Downsampled thumbnail dimensions decoded by `ffmpeg` for palette extraction.
pub const SAMPLE_WIDTH: usize = 64;
pub const SAMPLE_HEIGHT: usize = 36;
pub const SAMPLE_RGB24_BYTES: usize = SAMPLE_WIDTH * SAMPLE_HEIGHT * 3;

const HUE_BINS: usize = 36;
const MIN_LIGHTNESS: f64 = 0.08;
const MAX_LIGHTNESS: f64 = 0.96;
const MIN_CHROMA: f64 = 0.025;
/// Baseline Zenith accent hue (`#5B8CFF`) used for deterministic monochrome fallbacks.
const FALLBACK_HUE_DEG: f64 = 262.0;
const FFMPEG_TIMEOUT_SECS: u64 = 10;

/// Perceptual OKLab coordinates (`L` in `[0, 1]`, `a` and `b` unbounded chromaticity axes).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Oklab {
    pub l: f64,
    pub a: f64,
    pub b: f64,
}

/// Polar OKLCH coordinates (`l` in `[0, 1]`, `c >= 0`, `h_deg` in `[0, 360)`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Oklch {
    pub l: f64,
    pub c: f64,
    pub h_deg: f64,
}

/// Convert sRGB component (`0.0..=1.0`) to linear-light sRGB.
#[inline]
pub fn srgb_to_linear(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// Convert linear-light sRGB component (`0.0..=1.0`) to sRGB transfer curve.
#[inline]
pub fn linear_to_srgb(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        12.92 * c
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

/// Exact Björn Ottosson linear sRGB -> OKLab forward transform.
#[inline]
pub fn linear_srgb_to_oklab(r: f64, g: f64, b: f64) -> Oklab {
    let l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
    let m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
    let s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

    let l_ = l.cbrt();
    let m_ = m.cbrt();
    let s_ = s.cbrt();

    Oklab {
        l: 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
        a: 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
        b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
    }
}

/// Exact Björn Ottosson OKLab -> linear sRGB inverse transform.
#[inline]
pub fn oklab_to_linear_srgb(lab: Oklab) -> [f64; 3] {
    let l_ = lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
    let m_ = lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
    let s_ = lab.l - 0.0894841775 * lab.a - 1.2914855480 * lab.b;

    let l = l_ * l_ * l_;
    let m = m_ * m_ * m_;
    let s = s_ * s_ * s_;

    [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ]
}

/// Convert Cartesian OKLab to polar OKLCH (`h_deg` normalized to `[0, 360)`).
#[inline]
pub fn oklab_to_oklch(lab: Oklab) -> Oklch {
    let c = (lab.a * lab.a + lab.b * lab.b).sqrt();
    let h_deg = if c <= 1e-12 {
        0.0
    } else {
        lab.b.atan2(lab.a).to_degrees().rem_euclid(360.0)
    };
    Oklch { l: lab.l, c, h_deg }
}

/// Convert polar OKLCH to Cartesian OKLab.
#[inline]
pub fn oklch_to_oklab(lch: Oklch) -> Oklab {
    let rad = lch.h_deg.to_radians();
    Oklab {
        l: lch.l,
        a: lch.c * rad.cos(),
        b: lch.c * rad.sin(),
    }
}

/// Convert 8-bit sRGB pixel directly to OKLCH.
#[inline]
pub fn srgb_u8_to_oklch(r: u8, g: u8, b: u8) -> Oklch {
    let lab = linear_srgb_to_oklab(
        srgb_to_linear(f64::from(r) / 255.0),
        srgb_to_linear(f64::from(g) / 255.0),
        srgb_to_linear(f64::from(b) / 255.0),
    );
    oklab_to_oklch(lab)
}

#[inline]
fn linear_in_srgb_gamut(rgb: [f64; 3]) -> bool {
    const EPS: f64 = 1e-6;
    rgb[0] >= -EPS
        && rgb[0] <= 1.0 + EPS
        && rgb[1] >= -EPS
        && rgb[1] <= 1.0 + EPS
        && rgb[2] >= -EPS
        && rgb[2] <= 1.0 + EPS
}

/// Gamut-map an OKLCH color into 8-bit sRGB by reducing chroma `C <= C_max(L, H)` while
/// strictly preserving perceptual lightness `L` and hue `H`.
pub fn oklch_to_srgb_gamut_mapped(l: f64, c: f64, h_deg: f64) -> [u8; 3] {
    let l = if l.is_finite() { l.clamp(0.0, 1.0) } else { 0.0 };
    let c = if c.is_finite() { c.max(0.0) } else { 0.0 };
    let h = if h_deg.is_finite() {
        h_deg.rem_euclid(360.0)
    } else {
        0.0
    };

    let candidate = oklab_to_linear_srgb(oklch_to_oklab(Oklch { l, c, h_deg: h }));
    let mapped_linear = if c <= 1e-9 || linear_in_srgb_gamut(candidate) {
        candidate
    } else {
        let mut lo = 0.0_f64;
        let mut hi = c;
        for _ in 0..24 {
            let mid = 0.5 * (lo + hi);
            let test = oklab_to_linear_srgb(oklch_to_oklab(Oklch { l, c: mid, h_deg: h }));
            if linear_in_srgb_gamut(test) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        oklab_to_linear_srgb(oklch_to_oklab(Oklch { l, c: lo, h_deg: h }))
    };

    [
        (linear_to_srgb(mapped_linear[0]) * 255.0)
            .round()
            .clamp(0.0, 255.0) as u8,
        (linear_to_srgb(mapped_linear[1]) * 255.0)
            .round()
            .clamp(0.0, 255.0) as u8,
        (linear_to_srgb(mapped_linear[2]) * 255.0)
            .round()
            .clamp(0.0, 255.0) as u8,
    ]
}

/// Format an 8-bit sRGB triple as lowercase `#rrggbb`.
pub fn rgb_to_hex(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

/// Parse a `#rrggbb` hex string into an 8-bit sRGB triple.
pub fn parse_hex_rgb(hex: &str) -> Option<[u8; 3]> {
    let body = hex.strip_prefix('#')?;
    if body.len() != 6 || !body.is_ascii() {
        return None;
    }
    let r = u8::from_str_radix(&body[0..2], 16).ok()?;
    let g = u8::from_str_radix(&body[2..4], 16).ok()?;
    let b = u8::from_str_radix(&body[4..6], 16).ok()?;
    Some([r, g, b])
}

/// WCAG 2.1 relative luminance for 8-bit sRGB.
pub fn relative_luminance(rgb: [u8; 3]) -> f64 {
    let r = srgb_to_linear(f64::from(rgb[0]) / 255.0);
    let g = srgb_to_linear(f64::from(rgb[1]) / 255.0);
    let b = srgb_to_linear(f64::from(rgb[2]) / 255.0);
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// WCAG 2.1 contrast ratio (`1.0..=21.0`) between two 8-bit sRGB colors.
pub fn wcag_contrast_ratio(a: [u8; 3], b: [u8; 3]) -> f64 {
    let la = relative_luminance(a);
    let lb = relative_luminance(b);
    let (hi, lo) = if la >= lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

#[inline]
fn hue_distance_deg(a: f64, b: f64) -> f64 {
    let d = (a - b).rem_euclid(360.0);
    d.min(360.0 - d)
}

#[derive(Debug, Clone, Copy)]
struct HueCluster {
    hue_deg: f64,
    mean_l: f64,
    mean_c: f64,
}

fn extract_chromatic_clusters(rgb24: &[u8]) -> (bool, Vec<HueCluster>) {
    let total_pixels = rgb24.len() / 3;
    if total_pixels == 0 {
        return (true, Vec::new());
    }

    let mut bin_weight = [0.0_f64; HUE_BINS];
    let mut bin_a = [0.0_f64; HUE_BINS];
    let mut bin_b = [0.0_f64; HUE_BINS];
    let mut bin_l = [0.0_f64; HUE_BINS];
    let mut bin_c = [0.0_f64; HUE_BINS];
    let mut total_chroma_weight = 0.0_f64;
    let mut chromatic_pixels = 0usize;

    for px in rgb24.chunks_exact(3) {
        let lab = linear_srgb_to_oklab(
            srgb_to_linear(f64::from(px[0]) / 255.0),
            srgb_to_linear(f64::from(px[1]) / 255.0),
            srgb_to_linear(f64::from(px[2]) / 255.0),
        );
        let lch = oklab_to_oklch(lab);
        if lch.l < MIN_LIGHTNESS || (lch.l > MAX_LIGHTNESS && lch.c < 0.08) || lch.c < MIN_CHROMA {
            continue;
        }
        let l_weight = (1.0 - ((lch.l - 0.52) / 0.48).powi(2)).clamp(0.15, 1.0);
        let weight = lch.c.powf(1.6) * l_weight;
        let bin = ((lch.h_deg / 10.0).floor() as usize) % HUE_BINS;
        bin_weight[bin] += weight;
        bin_a[bin] += weight * lab.a;
        bin_b[bin] += weight * lab.b;
        bin_l[bin] += weight * lch.l;
        bin_c[bin] += weight * lch.c;
        total_chroma_weight += weight;
        chromatic_pixels += 1;
    }

    let min_chromatic_pixels = ((total_pixels as f64) * 0.005).max(1.0);
    if total_chroma_weight < 1e-6 || (chromatic_pixels as f64) < min_chromatic_pixels {
        return (true, Vec::new());
    }

    let mut smoothed = [0.0_f64; HUE_BINS];
    for i in 0..HUE_BINS {
        let prev = (i + HUE_BINS - 1) % HUE_BINS;
        let next = (i + 1) % HUE_BINS;
        smoothed[i] = 0.25 * bin_weight[prev] + 0.50 * bin_weight[i] + 0.25 * bin_weight[next];
    }

    let mut local_maxima: Vec<usize> = Vec::with_capacity(HUE_BINS);
    let mut other_bins: Vec<usize> = Vec::with_capacity(HUE_BINS);
    for i in 0..HUE_BINS {
        if smoothed[i] <= 0.0 {
            continue;
        }
        let prev = (i + HUE_BINS - 1) % HUE_BINS;
        let next = (i + 1) % HUE_BINS;
        if smoothed[i] >= smoothed[prev] && smoothed[i] >= smoothed[next] {
            local_maxima.push(i);
        } else {
            other_bins.push(i);
        }
    }

    let by_weight_desc = |a: &usize, b: &usize| smoothed[*b].total_cmp(&smoothed[*a]);
    local_maxima.sort_by(by_weight_desc);
    other_bins.sort_by(by_weight_desc);

    let top_weight = local_maxima
        .first()
        .or_else(|| other_bins.first())
        .map(|&idx| smoothed[idx])
        .unwrap_or(0.0);
    if top_weight <= 1e-9 {
        return (true, Vec::new());
    }

    let mut clusters: Vec<HueCluster> = Vec::with_capacity(6);
    for idx in local_maxima.into_iter().chain(other_bins) {
        if clusters.len() == 6 {
            break;
        }
        if !clusters.is_empty() && smoothed[idx] < top_weight * 0.03 {
            continue;
        }
        let prev = (idx + HUE_BINS - 1) % HUE_BINS;
        let next = (idx + 1) % HUE_BINS;
        let w_sum = 0.5 * bin_weight[prev] + bin_weight[idx] + 0.5 * bin_weight[next];
        if w_sum <= 1e-9 {
            continue;
        }
        let a_sum = 0.5 * bin_a[prev] + bin_a[idx] + 0.5 * bin_a[next];
        let b_sum = 0.5 * bin_b[prev] + bin_b[idx] + 0.5 * bin_b[next];
        let l_sum = 0.5 * bin_l[prev] + bin_l[idx] + 0.5 * bin_l[next];
        let c_sum = 0.5 * bin_c[prev] + bin_c[idx] + 0.5 * bin_c[next];

        let hue_deg = b_sum.atan2(a_sum).to_degrees().rem_euclid(360.0);
        if clusters
            .iter()
            .any(|c| hue_distance_deg(c.hue_deg, hue_deg) < 28.0)
        {
            continue;
        }
        clusters.push(HueCluster {
            hue_deg,
            mean_l: (l_sum / w_sum).clamp(0.15, 0.90),
            mean_c: (c_sum / w_sum).clamp(MIN_CHROMA, 0.32),
        });
    }

    (clusters.is_empty(), clusters)
}

fn stop_rgb_for_seed(hue_deg: f64, source_l: f64, source_c: f64) -> [u8; 3] {
    let h = hue_deg.rem_euclid(360.0);
    let hue_l_bias = if (55.0..=155.0).contains(&h) {
        0.025
    } else if (235.0..=305.0).contains(&h) {
        -0.020
    } else {
        0.0
    };
    let l = (0.785 + hue_l_bias + (source_l - 0.55) * 0.05).clamp(0.74, 0.84);
    let c = (0.15 + (source_c - 0.08).clamp(0.0, 0.16) * 0.30).clamp(0.14, 0.20);
    oklch_to_srgb_gamut_mapped(l, c, h)
}

fn build_seed_hues(is_mono: bool, clusters: &[HueCluster]) -> Vec<(f64, f64, f64)> {
    let mut seeds: Vec<(f64, f64, f64)> = Vec::with_capacity(6);

    if is_mono || clusters.is_empty() {
        for i in 0..6 {
            let h = (FALLBACK_HUE_DEG + f64::from(i) * 60.0).rem_euclid(360.0);
            seeds.push((h, 0.60, 0.10));
        }
    } else if clusters.len() == 1 {
        let base = clusters[0];
        for offset in [-65.0, -39.0, -13.0, 13.0, 39.0, 65.0] {
            let h = (base.hue_deg + offset).rem_euclid(360.0);
            seeds.push((h, base.mean_l, base.mean_c));
        }
    } else {
        for cl in clusters.iter().take(6) {
            seeds.push((cl.hue_deg, cl.mean_l, cl.mean_c));
        }
        let mut anchor_cursor = 0usize;
        while seeds.len() < 6 {
            let base = clusters[anchor_cursor % clusters.len()];
            anchor_cursor += 1;

            let mut best_h = None;
            let mut best_min_dist = -1.0_f64;
            for offset in [26.0, -26.0, 48.0, -48.0, 72.0, -72.0] {
                let cand = (base.hue_deg + offset).rem_euclid(360.0);
                let min_dist = seeds
                    .iter()
                    .map(|(h, _, _)| hue_distance_deg(*h, cand))
                    .fold(360.0_f64, f64::min);
                if min_dist >= 18.0 && min_dist > best_min_dist {
                    best_min_dist = min_dist;
                    best_h = Some(cand);
                }
            }

            let chosen_h = best_h.unwrap_or_else(|| {
                // Fallback: bisect the largest circular angular gap among current seeds.
                let mut sorted: Vec<f64> = seeds.iter().map(|(h, _, _)| *h).collect();
                sorted.sort_by(f64::total_cmp);
                let mut max_gap = -1.0_f64;
                let mut midpoint = 0.0_f64;
                for i in 0..sorted.len() {
                    let cur = sorted[i];
                    let next = if i + 1 < sorted.len() {
                        sorted[i + 1]
                    } else {
                        sorted[0] + 360.0
                    };
                    let gap = next - cur;
                    if gap > max_gap {
                        max_gap = gap;
                        midpoint = (cur + 0.5 * gap).rem_euclid(360.0);
                    }
                }
                midpoint
            });

            seeds.push((chosen_h, base.mean_l, base.mean_c));
        }
    }

    seeds
}

fn build_light_stops(is_mono: bool, clusters: &[HueCluster]) -> Vec<String> {
    let seeds = build_seed_hues(is_mono, clusters);
    let mut stops: Vec<(f64, [u8; 3])> = seeds
        .into_iter()
        .enumerate()
        .map(|(idx, (h, l, c))| {
            let rgb = if is_mono {
                // Neutral luminous pearl-silver stops (C <= 0.035, L in [0.76, 0.83])
                let mono_l = 0.76 + (idx as f64) * 0.014;
                oklch_to_srgb_gamut_mapped(mono_l, 0.014, h.rem_euclid(360.0))
            } else {
                stop_rgb_for_seed(h, l, c)
            };
            let actual_h = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]).h_deg;
            (actual_h, rgb)
        })
        .collect();

    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    stops.into_iter().map(|(_, rgb)| rgb_to_hex(rgb)).collect()
}

fn build_ui_gradient_stops(is_mono: bool, clusters: &[HueCluster], is_dark: bool) -> Vec<String> {
    let seeds = build_seed_hues(is_mono, clusters);
    let mut stops: Vec<(f64, [u8; 3])> = seeds
        .into_iter()
        .enumerate()
        .map(|(idx, (h, source_l, source_c))| {
            let h_norm = h.rem_euclid(360.0);
            let (l, c) = if is_mono {
                // Neutral low-chroma slate/silver ramp (C <= 0.035) with dark L > light L
                if is_dark {
                    (0.65 + (idx as f64) * 0.016, 0.012)
                } else {
                    (0.43 + (idx as f64) * 0.016, 0.012)
                }
            } else if is_dark {
                let l = (0.68 + (source_l - 0.52) * 0.06).clamp(0.63, 0.75);
                let c = (0.14 + (source_c - 0.08).clamp(0.0, 0.16) * 0.20).clamp(0.13, 0.175);
                (l, c)
            } else {
                // Keep light-mode UI gradient stops legible on light canvases (e.g. Effort Slider track)
                let yellow_drop = if (55.0..=140.0).contains(&h_norm) {
                    -0.045
                } else {
                    0.0
                };
                let l = (0.49 + yellow_drop + (source_l - 0.52) * 0.04).clamp(0.41, 0.55);
                let c = (0.145 + (source_c - 0.08).clamp(0.0, 0.16) * 0.20).clamp(0.13, 0.18);
                (l, c)
            };
            let rgb = oklch_to_srgb_gamut_mapped(l, c, h_norm);
            let actual_h = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]).h_deg;
            (actual_h, rgb)
        })
        .collect();

    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    stops.into_iter().map(|(_, rgb)| rgb_to_hex(rgb)).collect()
}

fn resolve_accessible_accent(
    target_l: f64,
    max_c: f64,
    hue_deg: f64,
    zone_a: [u8; 3],
    dark_ink: [u8; 3],
    is_dark: bool,
) -> ([u8; 3], [u8; 3], f64) {
    const WHITE: [u8; 3] = [255, 255, 255];
    let step = if is_dark { 0.015 } else { -0.015 };
    let mut l = target_l;

    for _ in 0..36 {
        let acc = oklch_to_srgb_gamut_mapped(l, max_c, hue_deg);
        let c_zone = wcag_contrast_ratio(acc, zone_a);
        let c_dark = wcag_contrast_ratio(dark_ink, acc);
        let c_white = wcag_contrast_ratio(WHITE, acc);
        let (on_acc, c_on) = if c_dark >= c_white {
            (dark_ink, c_dark)
        } else {
            (WHITE, c_white)
        };
        if c_zone >= 4.5 && c_on >= 4.5 {
            return (acc, on_acc, l);
        }
        l = (l + step).clamp(0.20, 0.90);
    }

    let fallback_l = if is_dark { 0.78 } else { 0.36 };
    let acc = oklch_to_srgb_gamut_mapped(fallback_l, max_c * 0.8, hue_deg);
    let on_acc = if wcag_contrast_ratio(dark_ink, acc) >= wcag_contrast_ratio(WHITE, acc) {
        dark_ink
    } else {
        WHITE
    };
    (acc, on_acc, fallback_l)
}

fn resolve_accessible_semantic(
    target_l: f64,
    max_c: f64,
    hue_deg: f64,
    bg_a: [u8; 3],
    bg_b: [u8; 3],
    is_dark: bool,
    min_contrast: f64,
) -> [u8; 3] {
    let step = if is_dark { 0.015 } else { -0.015 };
    let mut l = target_l;
    for _ in 0..44 {
        let cand = oklch_to_srgb_gamut_mapped(l, max_c, hue_deg);
        if wcag_contrast_ratio(cand, bg_a) >= min_contrast
            && wcag_contrast_ratio(cand, bg_b) >= min_contrast
        {
            return cand;
        }
        l = (l + step).clamp(0.18, 0.94);
    }
    oklch_to_srgb_gamut_mapped(if is_dark { 0.84 } else { 0.32 }, max_c * 0.75, hue_deg)
}

fn build_dark_tokens(h1: f64, h2: f64, is_mono: bool, ui_gradient_stops: Vec<String>) -> PaletteTokenSet {
    let zone_a = oklch_to_srgb_gamut_mapped(0.138, if is_mono { 0.0 } else { 0.010 }, h1);
    let zone_b = oklch_to_srgb_gamut_mapped(0.192, if is_mono { 0.0 } else { 0.014 }, h1);
    let elevated = oklch_to_srgb_gamut_mapped(0.235, if is_mono { 0.0 } else { 0.016 }, h1);
    let ink = oklch_to_srgb_gamut_mapped(0.945, if is_mono { 0.0 } else { 0.006 }, h1);
    let ink_muted = oklch_to_srgb_gamut_mapped(0.705, if is_mono { 0.0 } else { 0.012 }, h1);

    let acc_c = if is_mono { 0.012 } else { 0.15 };
    let grad_c = if is_mono { 0.012 } else { 0.145 };
    let (accent, on_accent, acc_l) =
        resolve_accessible_accent(0.68, acc_c, h1, zone_a, zone_a, true);
    let gradient_end = oklch_to_srgb_gamut_mapped(acc_l.clamp(0.64, 0.78), grad_c, h2);

    let success = resolve_accessible_semantic(0.76, 0.145, 154.0, zone_a, zone_b, true, 3.2);
    let warning = resolve_accessible_semantic(0.80, 0.145, 80.0, zone_a, zone_b, true, 3.2);
    let error = resolve_accessible_semantic(0.70, 0.165, 24.0, zone_a, zone_b, true, 3.2);
    let link_hue = if is_mono { FALLBACK_HUE_DEG } else { h1 };
    let link = resolve_accessible_semantic(
        0.74,
        if is_mono { 0.04 } else { 0.135 },
        link_hue,
        zone_a,
        zone_b,
        true,
        4.5,
    );
    let code_foreground = resolve_accessible_semantic(
        0.82,
        if is_mono { 0.01 } else { 0.06 },
        h1,
        zone_a,
        zone_b,
        true,
        4.5,
    );

    PaletteTokenSet {
        zone_a: rgb_to_hex(zone_a),
        zone_b: rgb_to_hex(zone_b),
        elevated: rgb_to_hex(elevated),
        ink: rgb_to_hex(ink),
        ink_muted: rgb_to_hex(ink_muted),
        accent: rgb_to_hex(accent),
        on_accent: rgb_to_hex(on_accent),
        accent_soft: format!("rgba({}, {}, {}, 0.16)", accent[0], accent[1], accent[2]),
        hairline: "rgba(255, 255, 255, 0.08)".to_string(),
        hairline_strong: "rgba(255, 255, 255, 0.16)".to_string(),
        gradient_start: rgb_to_hex(accent),
        gradient_end: rgb_to_hex(gradient_end),
        success: rgb_to_hex(success),
        warning: rgb_to_hex(warning),
        error: rgb_to_hex(error),
        link: rgb_to_hex(link),
        code_foreground: rgb_to_hex(code_foreground),
        ui_gradient_stops,
    }
}

fn build_light_tokens(h1: f64, h2: f64, is_mono: bool, ui_gradient_stops: Vec<String>) -> PaletteTokenSet {
    let zone_a = oklch_to_srgb_gamut_mapped(0.976, if is_mono { 0.0 } else { 0.006 }, h1);
    let zone_b = oklch_to_srgb_gamut_mapped(0.944, if is_mono { 0.0 } else { 0.010 }, h1);
    let elevated = oklch_to_srgb_gamut_mapped(0.992, if is_mono { 0.0 } else { 0.004 }, h1);
    let ink = oklch_to_srgb_gamut_mapped(0.195, if is_mono { 0.0 } else { 0.012 }, h1);
    let ink_muted = oklch_to_srgb_gamut_mapped(0.440, if is_mono { 0.0 } else { 0.015 }, h1);

    let acc_c = if is_mono { 0.012 } else { 0.15 };
    let grad_c = if is_mono { 0.012 } else { 0.145 };
    let (accent, on_accent, acc_l) = resolve_accessible_accent(0.50, acc_c, h1, zone_a, ink, false);
    let gradient_end = oklch_to_srgb_gamut_mapped(acc_l.clamp(0.36, 0.56), grad_c, h2);

    let success = resolve_accessible_semantic(0.54, 0.145, 154.0, zone_a, zone_b, false, 3.2);
    let warning = resolve_accessible_semantic(0.58, 0.15, 76.0, zone_a, zone_b, false, 3.2);
    let error = resolve_accessible_semantic(0.54, 0.185, 25.0, zone_a, zone_b, false, 3.2);
    let link_hue = if is_mono { FALLBACK_HUE_DEG } else { h1 };
    let link = resolve_accessible_semantic(
        0.48,
        if is_mono { 0.04 } else { 0.15 },
        link_hue,
        zone_a,
        zone_b,
        false,
        4.5,
    );
    let code_foreground = resolve_accessible_semantic(
        0.38,
        if is_mono { 0.01 } else { 0.075 },
        h1,
        zone_a,
        zone_b,
        false,
        4.5,
    );

    PaletteTokenSet {
        zone_a: rgb_to_hex(zone_a),
        zone_b: rgb_to_hex(zone_b),
        elevated: rgb_to_hex(elevated),
        ink: rgb_to_hex(ink),
        ink_muted: rgb_to_hex(ink_muted),
        accent: rgb_to_hex(accent),
        on_accent: rgb_to_hex(on_accent),
        accent_soft: format!("rgba({}, {}, {}, 0.12)", accent[0], accent[1], accent[2]),
        hairline: "rgba(18, 20, 24, 0.09)".to_string(),
        hairline_strong: "rgba(18, 20, 24, 0.16)".to_string(),
        gradient_start: rgb_to_hex(accent),
        gradient_end: rgb_to_hex(gradient_end),
        success: rgb_to_hex(success),
        warning: rgb_to_hex(warning),
        error: rgb_to_hex(error),
        link: rgb_to_hex(link),
        code_foreground: rgb_to_hex(code_foreground),
        ui_gradient_stops,
    }
}

/// Extract dual-scheme `dark` / `light` token sets (including scheme-calibrated `ui_gradient_stops`)
/// and 6 luminous hue-ordered `light_stops` from a raw RGB24 buffer (typically `64×36×3 = 6912` bytes).
pub fn extract_adaptive_palette(rgb24: &[u8]) -> AdaptivePalette {
    let (is_mono, clusters) = extract_chromatic_clusters(rgb24);
    let (h1, h2) = if is_mono || clusters.is_empty() {
        (FALLBACK_HUE_DEG, (FALLBACK_HUE_DEG + 28.0).rem_euclid(360.0))
    } else {
        let primary = clusters[0].hue_deg;
        let companion = clusters
            .get(1)
            .map(|c| c.hue_deg)
            .unwrap_or_else(|| (primary + 28.0).rem_euclid(360.0));
        (primary, companion)
    };

    let dark_ui_stops = build_ui_gradient_stops(is_mono, &clusters, true);
    let light_ui_stops = build_ui_gradient_stops(is_mono, &clusters, false);

    AdaptivePalette {
        dark: build_dark_tokens(h1, h2, is_mono, dark_ui_stops),
        light: build_light_tokens(h1, h2, is_mono, light_ui_stops),
        light_stops: build_light_stops(is_mono, &clusters),
        is_monochrome: is_mono,
    }
}

#[cfg(target_os = "windows")]
fn find_windows_fallback_ffmpeg() -> Option<PathBuf> {
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA")?);
    let winget_link = local
        .join("Microsoft")
        .join("WinGet")
        .join("Links")
        .join("ffmpeg.exe");
    if winget_link.is_file() {
        return Some(winget_link);
    }
    let packages = local.join("Microsoft").join("WinGet").join("Packages");
    if let Ok(entries) = std::fs::read_dir(&packages) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if !name.contains("ffmpeg") {
                continue;
            }
            let direct = entry.path().join("bin").join("ffmpeg.exe");
            if direct.is_file() {
                return Some(direct);
            }
            if let Ok(sub_entries) = std::fs::read_dir(entry.path()) {
                for sub in sub_entries.flatten() {
                    let candidate = sub.path().join("bin").join("ffmpeg.exe");
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn find_windows_fallback_ffmpeg() -> Option<PathBuf> {
    None
}

fn spawn_ffmpeg_rgb24(bin: &Path, media_path: &Path) -> std::io::Result<tokio::process::Child> {
    let mut cmd = Command::new(bin);
    cmd.args(["-v", "error", "-protocol_whitelist", "file,pipe", "-i"])
        .arg(media_path)
        .args([
            "-vf",
            "scale=64:36:flags=area",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
}

const ALLOWED_MEDIA_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "jxl", "bmp", "gif", "tif", "tiff", "heic", "heif",
    "ico", "mp4", "webm", "mkv", "mov", "avi", "m4v", "ogv", "ts", "flv", "wmv",
];

fn has_allowed_media_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    ALLOWED_MEDIA_EXTENSIONS
        .iter()
        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
}

fn validate_extractable_media_path(path: &Path) -> Result<PathBuf, String> {
    use std::path::Component;

    let raw = path
        .to_str()
        .ok_or_else(|| "media path rejected: non-UTF-8 path".to_string())?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() != raw.len() {
        return Err("media path rejected: empty or padded path".to_string());
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("media path rejected: control character in path".to_string());
    }
    if raw.contains("://") {
        return Err("media path rejected: URLs are not allowed".to_string());
    }

    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                return Err("media path rejected: parent-dir traversal ('..') is forbidden".to_string());
            }
            Component::Normal(seg) => {
                if seg.to_string_lossy().contains(':') {
                    return Err("media path rejected: protocol/stream colons are forbidden".to_string());
                }
            }
            Component::CurDir | Component::RootDir | Component::Prefix(_) => {}
        }
    }

    if !has_allowed_media_extension(path) {
        return Err("media path rejected: disallowed or missing media extension".to_string());
    }
    if !is_safe_media_path(path) {
        return Err("media path rejected by safety guard".to_string());
    }
    let canon = std::fs::canonicalize(path)
        .map_err(|e| format!("failed to canonicalize media path: {e}"))?;
    if !canon.is_file() {
        return Err("media path rejected: target is not a regular file".to_string());
    }
    if !has_allowed_media_extension(&canon) || !is_safe_media_path(&canon) {
        return Err("media path rejected: resolved target violates extension or safety guard".to_string());
    }
    Ok(canon)
}

/// Out-of-process media frame decode (`ffmpeg` -> `64×36` RGB24 -> OKLCH extraction).
/// Rejects path traversal, arbitrary URLs/protocols, disallowed extensions, and unsafe/missing paths,
/// failing gracefully without panicking if `ffmpeg` is absent.
pub async fn extract_adaptive_palette_from_file(path: &Path) -> Result<AdaptivePalette, String> {
    let canon = validate_extractable_media_path(path)?;

    let child = if let Some(custom) = std::env::var_os("APOGEE_FFMPEG_PATH")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
    {
        spawn_ffmpeg_rgb24(&custom, &canon).map_err(|e| format!("ffmpeg spawn failed: {e}"))?
    } else {
        match spawn_ffmpeg_rgb24(Path::new("ffmpeg"), &canon) {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if let Some(fallback) = find_windows_fallback_ffmpeg() {
                    spawn_ffmpeg_rgb24(&fallback, &canon)
                        .map_err(|err| format!("ffmpeg fallback spawn failed: {err}"))?
                } else {
                    return Err(format!("ffmpeg unavailable: {e}"));
                }
            }
            Err(e) => return Err(format!("ffmpeg spawn failed: {e}")),
        }
    };

    let output = tokio::time::timeout(
        Duration::from_secs(FFMPEG_TIMEOUT_SECS),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| "ffmpeg decode timed out".to_string())?
    .map_err(|e| format!("ffmpeg wait failed: {e}"))?;

    if !output.status.success() {
        return Err(format!("ffmpeg exited with status {}", output.status));
    }
    if output.stdout.len() < 3 {
        return Err("ffmpeg produced empty RGB24 frame".to_string());
    }

    let sample_slice = if output.stdout.len() >= SAMPLE_RGB24_BYTES {
        &output.stdout[..SAMPLE_RGB24_BYTES]
    } else {
        let usable = output.stdout.len() - (output.stdout.len() % 3);
        &output.stdout[..usable]
    };

    Ok(extract_adaptive_palette(sample_slice))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_valid_hex(hex: &str) -> [u8; 3] {
        assert_eq!(hex.len(), 7, "expected #rrggbb hex, got {hex:?}");
        assert!(hex.starts_with('#'), "missing # prefix: {hex:?}");
        assert!(
            hex[1..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
            "expected lowercase hex digits, got {hex:?}"
        );
        parse_hex_rgb(hex).expect("parse valid hex")
    }

    fn assert_palette_invariants(pal: &AdaptivePalette) {
        // Light stops: exactly 6 vivid, gamut-mapped #rrggbb stops sorted ascending around OKLCH hue wheel
        assert_eq!(pal.light_stops.len(), 6, "must emit exactly 6 light stops");
        let mut prev_h = -1.0_f64;
        for stop in &pal.light_stops {
            let rgb = assert_valid_hex(stop);
            let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
            assert!(
                (0.72..=0.86).contains(&lch.l),
                "light_stop {stop} L={} outside expected [0.72, 0.86]",
                lch.l
            );
            if pal.is_monochrome {
                assert!(
                    lch.c <= 0.035,
                    "monochrome light_stop {stop} chroma C={} must stay neutral (<= 0.035)",
                    lch.c
                );
            } else {
                assert!(
                    lch.c >= 0.07,
                    "light_stop {stop} chroma C={} too dull",
                    lch.c
                );
            }
            assert!(
                lch.h_deg >= prev_h,
                "light_stops must be sorted ascending around hue wheel: prev={prev_h}, cur={} ({:?})",
                lch.h_deg,
                pal.light_stops
            );
            prev_h = lch.h_deg;
        }

        // Dark token corridor + WCAG AA (>= 4.5:1)
        let d_za = assert_valid_hex(&pal.dark.zone_a);
        let d_zb = assert_valid_hex(&pal.dark.zone_b);
        let d_acc = assert_valid_hex(&pal.dark.accent);
        let d_on = assert_valid_hex(&pal.dark.on_accent);
        assert_valid_hex(&pal.dark.elevated);
        assert_valid_hex(&pal.dark.ink);
        assert_valid_hex(&pal.dark.ink_muted);
        assert_valid_hex(&pal.dark.gradient_start);
        assert_valid_hex(&pal.dark.gradient_end);

        let d_za_lch = srgb_u8_to_oklch(d_za[0], d_za[1], d_za[2]);
        let d_zb_lch = srgb_u8_to_oklch(d_zb[0], d_zb[1], d_zb[2]);
        assert!(
            (0.11..=0.16).contains(&d_za_lch.l) && d_za_lch.c <= 0.015,
            "dark zone_a out of corridor: {d_za_lch:?}"
        );
        assert!(
            (0.16..=0.22).contains(&d_zb_lch.l) && d_zb_lch.c <= 0.019,
            "dark zone_b out of corridor: {d_zb_lch:?}"
        );
        assert!(
            wcag_contrast_ratio(d_acc, d_za) >= 4.5,
            "dark accent on zone_a failed WCAG AA: {}",
            wcag_contrast_ratio(d_acc, d_za)
        );
        assert!(
            wcag_contrast_ratio(d_on, d_acc) >= 4.5,
            "dark on_accent on accent failed WCAG AA: {}",
            wcag_contrast_ratio(d_on, d_acc)
        );

        assert_eq!(pal.dark.ui_gradient_stops.len(), 6, "dark must emit 6 ui_gradient_stops");
        for stop in &pal.dark.ui_gradient_stops {
            let rgb = assert_valid_hex(stop);
            let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
            assert!(
                (0.60..=0.78).contains(&lch.l),
                "dark ui_gradient_stop {stop} L={} outside [0.60, 0.78]",
                lch.l
            );
        }

        // Light token corridor + WCAG AA (>= 4.5:1)
        let l_za = assert_valid_hex(&pal.light.zone_a);
        let l_zb = assert_valid_hex(&pal.light.zone_b);
        let l_acc = assert_valid_hex(&pal.light.accent);
        let l_on = assert_valid_hex(&pal.light.on_accent);
        assert_valid_hex(&pal.light.elevated);
        assert_valid_hex(&pal.light.ink);
        assert_valid_hex(&pal.light.ink_muted);
        assert_valid_hex(&pal.light.gradient_start);
        assert_valid_hex(&pal.light.gradient_end);

        let l_za_lch = srgb_u8_to_oklch(l_za[0], l_za[1], l_za[2]);
        let l_zb_lch = srgb_u8_to_oklch(l_zb[0], l_zb[1], l_zb[2]);
        assert!(
            (0.955..=0.99).contains(&l_za_lch.l) && l_za_lch.c <= 0.011,
            "light zone_a out of corridor: {l_za_lch:?}"
        );
        assert!(
            (0.925..=0.96).contains(&l_zb_lch.l) && l_zb_lch.c <= 0.015,
            "light zone_b out of corridor: {l_zb_lch:?}"
        );
        assert!(
            wcag_contrast_ratio(l_acc, l_za) >= 4.5,
            "light accent on zone_a failed WCAG AA: {}",
            wcag_contrast_ratio(l_acc, l_za)
        );
        assert!(
            wcag_contrast_ratio(l_on, l_acc) >= 4.5,
            "light on_accent on accent failed WCAG AA: {}",
            wcag_contrast_ratio(l_on, l_acc)
        );
        assert_eq!(pal.light.ui_gradient_stops.len(), 6, "light must emit 6 ui_gradient_stops");
        for stop in &pal.light.ui_gradient_stops {
            let rgb = assert_valid_hex(stop);
            let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
            assert!(
                (0.39..=0.58).contains(&lch.l),
                "light ui_gradient_stop {stop} L={} outside [0.39, 0.58]",
                lch.l
            );
        }
    }

    #[test]
    fn oklch_roundtrip_and_gamut_mapping_accuracy() {
        let samples = [
            [0u8, 0, 0],
            [255, 255, 255],
            [255, 0, 0],
            [0, 255, 0],
            [0, 0, 255],
            [91, 140, 255],
            [217, 155, 82],
            [77, 232, 224],
        ];
        for rgb in samples {
            let lch = srgb_u8_to_oklch(rgb[0], rgb[1], rgb[2]);
            let back = oklch_to_srgb_gamut_mapped(lch.l, lch.c, lch.h_deg);
            for ch in 0..3 {
                assert!(
                    rgb[ch].abs_diff(back[ch]) <= 1,
                    "roundtrip drift for {rgb:?} -> {lch:?} -> {back:?}"
                );
            }
        }

        // Out-of-gamut high chroma must map inside sRGB while preserving L and H
        for hue_step in 0..36 {
            let h = f64::from(hue_step) * 10.0;
            let mapped = oklch_to_srgb_gamut_mapped(0.76, 0.45, h);
            let actual = srgb_u8_to_oklch(mapped[0], mapped[1], mapped[2]);
            assert!(
                (actual.l - 0.76).abs() < 0.02,
                "gamut map drifted L at h={h}: got {}",
                actual.l
            );
            assert!(
                hue_distance_deg(actual.h_deg, h) < 4.0,
                "gamut map drifted hue at h={h}: got {}",
                actual.h_deg
            );
        }
    }

    #[test]
    fn wcag_contrast_passes_for_all_360_hues_dark_and_light() {
        for deg in 0..360 {
            let h = f64::from(deg);
            let cluster = [HueCluster {
                hue_deg: h,
                mean_l: 0.60,
                mean_c: 0.16,
            }];
            let dark = build_dark_tokens(
                h,
                (h + 30.0) % 360.0,
                false,
                build_ui_gradient_stops(false, &cluster, true),
            );
            let light = build_light_tokens(
                h,
                (h + 30.0) % 360.0,
                false,
                build_ui_gradient_stops(false, &cluster, false),
            );
            let pal = AdaptivePalette {
                dark,
                light,
                light_stops: build_light_stops(false, &cluster),
                is_monochrome: false,
            };
            assert_palette_invariants(&pal);
        }
    }

    #[test]
    fn extract_palette_from_synthetic_rgb24_buffers() {
        // 1. Sunset orange + deep ocean cyan two-tone buffer (64x36)
        let mut two_tone = vec![0u8; SAMPLE_RGB24_BYTES];
        for y in 0..SAMPLE_HEIGHT {
            for x in 0..SAMPLE_WIDTH {
                let idx = (y * SAMPLE_WIDTH + x) * 3;
                if y < SAMPLE_HEIGHT / 2 {
                    two_tone[idx] = 242;
                    two_tone[idx + 1] = 122;
                    two_tone[idx + 2] = 56;
                } else {
                    two_tone[idx] = 24;
                    two_tone[idx + 1] = 178;
                    two_tone[idx + 2] = 214;
                }
            }
        }
        let pal_two = extract_adaptive_palette(&two_tone);
        assert_palette_invariants(&pal_two);

        // 2. Monochrome grayscale buffer -> neutral Zone A/B (C == 0) + valid 6 light_stops
        let mut gray = vec![0u8; SAMPLE_RGB24_BYTES];
        for (i, px) in gray.chunks_exact_mut(3).enumerate() {
            let v = ((i * 17) % 220 + 16) as u8;
            px[0] = v;
            px[1] = v;
            px[2] = v;
        }
        let pal_gray = extract_adaptive_palette(&gray);
        assert_palette_invariants(&pal_gray);
        let d_za = parse_hex_rgb(&pal_gray.dark.zone_a).unwrap();
        assert_eq!(d_za[0], d_za[1]);
        assert_eq!(d_za[1], d_za[2]);

        // 3. Near-black backdrop (92%) + salient warm gold cluster (8%) must resist neutral collapse
        let mut dark_with_gold = vec![8u8; SAMPLE_RGB24_BYTES];
        let gold_pixels = (SAMPLE_WIDTH * SAMPLE_HEIGHT) * 8 / 100;
        for i in 0..gold_pixels {
            let idx = i * 3;
            dark_with_gold[idx] = 240;
            dark_with_gold[idx + 1] = 178;
            dark_with_gold[idx + 2] = 52;
        }
        let pal_gold = extract_adaptive_palette(&dark_with_gold);
        assert_palette_invariants(&pal_gold);
        let gold_acc_rgb = parse_hex_rgb(&pal_gold.dark.accent).unwrap();
        let gold_acc_lch = srgb_u8_to_oklch(gold_acc_rgb[0], gold_acc_rgb[1], gold_acc_rgb[2]);
        let expected_gold_h = srgb_u8_to_oklch(240, 178, 52).h_deg;
        assert!(
            hue_distance_deg(gold_acc_lch.h_deg, expected_gold_h) < 15.0,
            "expected gold accent hue near {expected_gold_h}, got {}",
            gold_acc_lch.h_deg
        );

        // 4. Multi-hue 6-band chromatic buffer produces 6 distinct hue-ordered stops
        let mut six_band = vec![0u8; SAMPLE_RGB24_BYTES];
        let band_colors: [[u8; 3]; 6] = [
            [235, 70, 95],
            [245, 180, 60],
            [90, 215, 110],
            [50, 210, 215],
            [80, 130, 245],
            [205, 95, 240],
        ];
        for y in 0..SAMPLE_HEIGHT {
            let color = band_colors[y * 6 / SAMPLE_HEIGHT];
            for x in 0..SAMPLE_WIDTH {
                let idx = (y * SAMPLE_WIDTH + x) * 3;
                six_band[idx..idx + 3].copy_from_slice(&color);
            }
        }
        let pal_six = extract_adaptive_palette(&six_band);
        assert_palette_invariants(&pal_six);

        // 5. Empty / truncated buffer degrades gracefully without panic
        let pal_empty = extract_adaptive_palette(&[]);
        assert_palette_invariants(&pal_empty);
        let pal_short = extract_adaptive_palette(&[255, 80]);
        assert_palette_invariants(&pal_short);
    }

    #[tokio::test]
    async fn extract_from_missing_or_blocked_path_fails_gracefully() {
        let missing = std::env::temp_dir().join("apogee-definitely-missing-wallpaper-12345.avif");
        assert!(extract_adaptive_palette_from_file(&missing).await.is_err());

        // Blocked sensitive filename (.env) must be rejected before invoking ffmpeg
        let temp_dir =
            std::env::temp_dir().join(format!("apogee-oklch-guard-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let blocked = temp_dir.join(".env");
        let _ = std::fs::write(&blocked, b"SECRET=1");
        assert!(extract_adaptive_palette_from_file(&blocked).await.is_err());
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[tokio::test]
    async fn live_smoke_test_avif_wallpaper_if_present() {
        let sample = Path::new(r"C:\Users\Anestis\AppData\Roaming\Apogee\wallpapers\wallhaven-q6821q.avif");
        if !sample.is_file() {
            return;
        }
        let pal = extract_adaptive_palette_from_file(sample)
            .await
            .expect("ffmpeg should decode sample AVIF wallpaper");
        assert_palette_invariants(&pal);
        println!(
            "AVIF extracted: dark.accent={} on_accent={} light.accent={} on_accent={} light_stops={:?}",
            pal.dark.accent,
            pal.dark.on_accent,
            pal.light.accent,
            pal.light.on_accent,
            pal.light_stops
        );
    }
}
