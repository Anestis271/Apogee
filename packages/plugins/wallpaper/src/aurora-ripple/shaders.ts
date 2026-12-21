/**
 * Clean-room GLSL ES 3.00 shaders for the unified Plane-0 `Aurora Ripple` stage:
 *  - Pass 1: Fused Quintic rotated-fBm billowing bottom aurora (3-zone halo/mid/core ramp)
 *            + toggleable compact Left sidebar & 30%-height Top titlebar Region A perimeter
 *            auroras, driven by Apogee's 6 unified themes with multi-speed left-to-right
 *            horizontal spectral flow, click optical refraction, and 3-channel TPDF dithering
 *  - Pass 2: Conformal perspective fan-radial halftone dot matrix (`HALFTONE_DOT_FS`, zero VBO/GL_POINTS)
 *            concentrated strictly in the bottom aurora's billowing crest transition band
 *            (single-eval conformal perspective stretch, upward evaporation drift,
 *            `sqrt(auroraAlpha)` zero-orphan guarantee, and Nyquist anti-moire attenuation)
 *  - Pass 3: Single-pass HiDPI alphanumeric glyph atlas coupled to the live fBm bottom &
 *            toggleable perimeter aurora fields
 */

export const FULLSCREEN_TRIANGLE_VS = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const SPECTRUM_HELPER_GLSL = `
float safePow(float base, float expVal) {
  return base > 1e-6 ? pow(max(base, 1e-6), expVal) : 0.0;
}

vec3 srgbToLin(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 sampleSpectrumLin(float phase) {
  float p = fract(phase) * 6.0;
  int i0 = int(floor(p)) % 6;
  int i1 = (i0 + 1) % 6;
  float f = smoothstep(0.0, 1.0, fract(p));
  vec3 c0 = srgbToLin(uSpectrum[i0]);
  vec3 c1 = srgbToLin(uSpectrum[i1]);
  return mix(c0, c1, f);
}

vec3 sampleSpectrumSrgb(float phase) {
  return linToSrgb(sampleSpectrumLin(phase));
}
`;

const AURORA_FIELD_HELPER_GLSL = `
struct BottomAuroraField {
  float density;
  float radiance;
  float crestSignal;
  float curtainRibbon;
  float warp;
  float specPhase;
};

struct PerimeterAuroraField {
  float topMist;
  float topVeil;
  float topCaustic;
  float topSpecPhase;
  float leftMist;
  float leftVeil;
  float leftCaustic;
  float leftSpecPhase;
};

float wrapAuroraTime(float rawTime) {
  return mod(rawTime, 6283.18530718);
}

// Exact integer-cycle spectral clock (every drift velocity is an exact multiple of 0.005).
float wrapSpectrumTime(float rawTime) {
  return mod(rawTime, 1000.0);
}

// Artifact-free Dave Hoskins hash, C2-smooth Quintic value noise & rotated fBm
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

const mat2 OCTAVE_ROT = mat2(0.80, 0.60, -0.60, 0.80);

float fbm3(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * valueNoise(p);
    p = OCTAVE_ROT * p * 2.04 + vec2(11.37, 23.91);
    amp *= 0.5;
  }
  return sum;
}

float fbm4(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p = OCTAVE_ROT * p * 2.02 + vec2(17.13, 31.71);
    amp *= 0.5;
  }
  return sum;
}

vec2 evalPointerDraft(vec2 uv, vec2 pointer, float strength, float aspect) {
  if (strength <= 0.001) return vec2(0.0);
  vec2 delta = uv - pointer;
  vec2 aspectDelta = vec2(delta.x * aspect, delta.y);
  float distSq = dot(aspectDelta, aspectDelta);
  float localField = exp(-distSq * 3.8) * strength;
  vec2 globalShift = (pointer - vec2(0.5, 0.25)) * strength * vec2(0.45, 0.22);
  vec2 localPart = delta * localField * 0.18;
  return globalShift + localPart;
}

// Shared bottom billowing fBm aurora density field (D in [0, 1]) & signed crest surge.
// Calibrated for Apogee's workbench height (~0.245 base reach, cleanly 0 above ~0.38) so Region B's
// central reading canvas stays calm while halftone dots concentrate organically on surging crests.
BottomAuroraField evalBottomAuroraField(
  vec2 uv,
  float t,
  float tSpec,
  float aspect,
  vec2 ptrShift
) {
  BottomAuroraField f;
  float y = max(uv.y, 0.0);
  float xSpan = clamp(aspect, 0.85, 2.35);
  float xN = (uv.x - 0.5) * xSpan + ptrShift.x * 0.12;

  // Curated Frame-0 offset (+18.4s) guarantees sculpted billowing crests even in static reduced/off tiers
  float at = (t + 18.4) * 0.65;

  // Macro travelling waves with irrational frequency ratios (zero mechanical looping)
  float macroWave =
      0.40 * sin(xN * 2.15 + at * 0.34)
    + 0.32 * sin(xN * 3.62 - at * 0.23 + 1.35)
    + 0.28 * sin(xN * 1.18 + at * 0.16 - 0.90);

  // Domain-warped Quintic rotated fBm for organic billowing silk-curtain surges
  float warp = fbm3(vec2(xN * 0.95 + at * 0.07, at * 0.09)) * 2.0 - 1.0;
  float fbmEdge = fbm4(vec2(xN * 1.55 + warp * 0.65 - at * 0.055, at * 0.08 + 4.2));
  float fineCurl = fbm3(vec2(xN * 3.10 - warp * 0.40 + at * 0.09, y * 2.05 - at * 0.12));

  float crestSignal =
      macroWave * 0.44
    + (fbmEdge - 0.48) * 1.28
    + (fineCurl - 0.48) * 0.38;

  // Subtle horizon arch for organic edge framing across wide viewports
  float edgeNorm = clamp(abs(uv.x - 0.5) * 2.0, 0.0, 1.0);
  float horizonEnvelope = 1.0 - 0.12 * safePow(edgeNorm, 2.2);

  // Workbench-calibrated reach (~0.261 base, 0.32 crest modulation, 0.092 trough floor):
  // raises minimum trough height +20% while keeping peak surging crests unchanged at ~0.33.
  float reachScale = 0.261;
  float localReach = max(
    reachScale * horizonEnvelope + crestSignal * (reachScale * 0.32) + ptrShift.y * 0.015,
    0.092
  );

  // Internal vertical curtain drapery ripples
  float curtainRibbon = fbm3(vec2(xN * 2.75 + warp * 0.52 - at * 0.06, y * 1.35 - at * 0.10));
  float yWarped = max(y - (curtainRibbon - 0.48) * 0.048 * smoothstep(0.0, 0.25, y), 0.0);

  float h = yWarped / max(localReach, 0.05);
  float falloff = 1.0 - smoothstep(0.0, 1.35, h);
  float D = safePow(clamp(falloff, 0.0, 1.0), 1.42);

  // Unified Chapman atmospheric emission profile in normalized curtain altitude h = yWarped / localReach:
  // ONE continuous C-infinity volumetric radiance curve (zero pasted-on stripe, zero sharp edges).
  // Physical peak altitude (hPeak * localReach) and thickness (hSpread * localReach) scale natively
  // with local aurora height (~3.0x-3.3x wider under tall surging crests than in low troughs).
  float auroraHeightNorm = smoothstep(0.175, 0.305, localReach);
  float heightCurve = safePow(auroraHeightNorm, 1.20);
  float drapery = smoothstep(0.18, 0.82, curtainRibbon);
  float coreUndulate =
      (fbmEdge - 0.48) * 0.075
    + (curtainRibbon - 0.48) * 0.048
    + warp * 0.026;
  float hPeak = clamp(mix(0.14, 0.24, heightCurve) + coreUndulate, 0.10, 0.28);
  float hSpread = mix(0.17, 0.29, heightCurve) * mix(0.88, 1.12, drapery);
  float zChapman = clamp((h - hPeak) / max(hSpread, 0.08), -2.0, 8.0);
  float chapman = exp(1.38 * (1.0 - zChapman - exp(-zChapman)));
  float upperBoundary = 1.0 - smoothstep(0.70, 1.35, h);
  float crestBoost = mix(0.82, 1.06, clamp(heightCurve * 0.72 + drapery * 0.28, 0.0, 1.0));
  float radiance = clamp(chapman * upperBoundary * crestBoost, 0.0, 1.08);

  f.density = D;
  f.radiance = radiance;
  f.crestSignal = crestSignal;
  f.curtainRibbon = curtainRibbon;
  f.warp = warp;
  // Continuous left-to-right horizontal spectral phase (~11.8s cycle at 100% motion speed)
  f.specPhase = uv.x * 0.72
    - tSpec * 0.085
    + warp * 0.14
    + (curtainRibbon - 0.48) * 0.12
    + y * 0.14;

  return f;
}

// Theme-unified 3-zone volumetric color ramp (halo -> luminous drapery mid -> radiant saturated horizon)
// driven directly by Apogee's 6-stop horizontal spectrum (keeping Mono strictly achromatic).
vec3 evalAuroraColorLin(
  float D,
  float specPhase,
  float tSpec,
  float curtainRibbon,
  float flow,
  float isLight,
  vec3 primBaseLin,
  vec3 secBaseLin,
  vec3 coreLin
) {
  float flowDyn = clamp(flow * 1.15 + 0.15, 0.0, 1.0);
  // Phase-locked spectral sampling across halo / mid / core (zero inter-zone tSpec hue drift):
  // the luminous Chapman core and its surrounding aurora curtain share one exact local hue.
  float phaseLock = specPhase + tSpec * 0.0;
  vec3 specHalo = mix(secBaseLin, sampleSpectrumLin(phaseLock - 0.03), flowDyn);
  vec3 specMid = mix(primBaseLin, sampleSpectrumLin(phaseLock), flowDyn);
  vec3 specCore = mix(primBaseLin, sampleSpectrumLin(phaseLock + 0.02), flowDyn);
  // Pure-chroma boost strictly inside the active hue (0% white coreLin dilution; exact no-op on Mono)
  float coreLuma = dot(specCore, vec3(0.2126, 0.7152, 0.0722));
  vec3 vividCore = max(specCore + (specCore - vec3(coreLuma)) * 0.28, vec3(0.0)) * 1.14;

  if (isLight > 0.5) {
    // Light theme: airy upper mist -> rich chromatic curtain -> vivid pure-chroma Chapman core
    vec3 haloCol = mix(vec3(0.94, 0.96, 0.99), specHalo, 0.36);
    vec3 midCol = mix(specMid, haloCol, 0.22 * (1.0 - smoothstep(0.25, 0.80, curtainRibbon)));
    vec3 deepHorizonCol = mix(midCol, vividCore * 0.92, 0.30);
    vec3 col = mix(haloCol, midCol, smoothstep(0.06, 0.60, D));
    col = mix(col, deepHorizonCol, safePow(smoothstep(0.58, 1.00, D), 1.30));
    return col;
  } else {
    // Dark theme: deep ethereal upper mist -> shimmering mid curtain -> pure-chroma Chapman core
    // (0% white coreLin dilution so high radiance stays vivid & opaque rather than whitish)
    vec3 haloCol = specHalo * 0.28;
    vec3 midCol = specMid * 0.96 * mix(0.88, 1.14, smoothstep(0.20, 0.80, curtainRibbon));
    vec3 deepHorizonCol = mix(midCol * 1.16, vividCore, 0.36);
    vec3 col = mix(haloCol, midCol, smoothstep(0.06, 0.58, D));
    col = mix(col, deepHorizonCol, safePow(smoothstep(0.56, 1.00, D), 1.25));
    return col;
  }
}

// Compact Left & 30%-height Top Region A perimeter aurora curtains (dot-free silk & drapery)
// providing rich flowing gradients for Region A L-panel Soft Glass refraction when edgeAurora is enabled.
PerimeterAuroraField evalPerimeterAuroras(
  vec2 uv,
  float t,
  float tSpec,
  float aspect,
  float baseWarp,
  float curtainRibbon
) {
  PerimeterAuroraField p;
  float at = (t + 18.4) * 0.65;
  float drapery = mix(0.74, 1.22, smoothstep(0.18, 0.82, curtainRibbon));

  // Top edge compact aurora compressed vertically to 30% height (fades cleanly by 1 - uv.y = 0.057)
  float dTop = max(1.0 - uv.y, 0.0) / 0.30;
  float topNoise = fbm3(vec2(uv.x * 2.40 - at * 0.08, at * 0.10 + 7.3)) - 0.48;
  float topRidge = 0.024
    + 0.013 * sin((uv.x + baseWarp * 0.08) * 3.80 - t * 0.22 + 1.10)
    + topNoise * 0.024;
  float dyTop = dTop - topRidge;
  float topCornerEase = smoothstep(0.0, 0.14, uv.x) * 0.32 + 0.68;
  float topMistN = dTop / 0.085;
  p.topMist = exp(-topMistN * topMistN * 1.25) * topCornerEase;
  float dTopNorm = dyTop / (dyTop >= 0.0 ? 0.052 : 0.028);
  float dTopSq = dTopNorm * dTopNorm;
  p.topVeil = (exp(-dTopSq * 0.85) / (1.0 + dTopSq * 0.65))
    * smoothstep(0.19, 0.045, dTop)
    * drapery
    * topCornerEase;
  float dTopC = dyTop / (dyTop >= 0.0 ? 0.016 : 0.011);
  float topShimmer = 0.62 + 0.38 * sin((uv.x + baseWarp * 0.12) * 5.60 - t * 0.25 + 0.50);
  p.topCaustic = (1.0 / (1.0 + dTopC * dTopC * 1.65))
    * smoothstep(0.11, 0.02, dTop)
    * topShimmer
    * topCornerEase;
  p.topSpecPhase = uv.x * 0.68 - tSpec * 0.080 + 0.36 + baseWarp * 0.10;

  // Left edge compact vertical aurora hugging Region A left sidebar & 270-deg inner corner fillet
  float leftScale = clamp(aspect / 1.55, 0.72, 1.45);
  float dLeft = max(uv.x, 0.0) * leftScale;
  float leftNoise = fbm3(vec2(uv.y * 2.50 - at * 0.08, at * 0.09 + 13.7)) - 0.48;
  float leftRidge = 0.040
    + 0.018 * sin((uv.y + baseWarp * 0.08) * 3.90 - t * 0.20 + 0.65)
    + leftNoise * 0.028;
  float dxLeft = dLeft - leftRidge;
  float leftCornerEase = smoothstep(0.04, 0.24, uv.y) * smoothstep(0.99, 0.91, uv.y) * 0.44 + 0.56;
  float leftMistN = dLeft / 0.105;
  p.leftMist = exp(-leftMistN * leftMistN * 1.25) * leftCornerEase;
  float dLeftNorm = dxLeft / (dxLeft >= 0.0 ? 0.068 : 0.036);
  float dLeftSq = dLeftNorm * dLeftNorm;
  p.leftVeil = (exp(-dLeftSq * 0.82) / (1.0 + dLeftSq * 0.65))
    * smoothstep(0.22, 0.055, dLeft)
    * drapery
    * leftCornerEase;
  float dLeftC = dxLeft / (dxLeft >= 0.0 ? 0.020 : 0.013);
  float leftShimmer = 0.62 + 0.38 * sin((uv.y + baseWarp * 0.12) * 5.40 - t * 0.23 + 1.30);
  p.leftCaustic = (1.0 / (1.0 + dLeftC * dLeftC * 1.60))
    * smoothstep(0.14, 0.025, dLeft)
    * leftShimmer
    * leftCornerEase;
  p.leftSpecPhase = uv.y * 0.62 - tSpec * 0.075 + 0.14 + baseWarp * 0.10;

  return p;
}
`;

const AURORA_CLICK_HELPER_GLSL = `
struct ClickField {
  vec2 warp;
  float lead;
  float trail;
  float core;
  float energy;
};

ClickField evalClickRefraction(vec2 uv, float aspect) {
  ClickField cf;
  cf.warp = vec2(0.0);
  cf.lead = 0.0;
  cf.trail = 0.0;
  cf.core = 0.0;
  cf.energy = 0.0;

  for (int i = 0; i < 4; i++) {
    vec4 imp = uImpulses[i];
    if (imp.w > 0.001) {
      float age = max(imp.z, 0.0);
      float decay = exp(-age * 1.55) * smoothstep(0.0, 0.06, age);
      float radius = 0.032 + age * 0.34;
      vec2 aspectDelta = (uv - imp.xy) * vec2(aspect, 1.0);
      float dist = length(aspectDelta);
      vec2 dir = aspectDelta / max(dist, 0.0005);

      float ringOffset = dist - radius;
      float ringEnv = exp(-ringOffset * ringOffset * 62.0);
      float rippleSlope = sin(clamp(ringOffset * 38.0, -3.14159, 3.14159)) * ringEnv;
      cf.warp += dir * (imp.w * decay * rippleSlope * 0.024);

      float ringLocal = exp(-ringOffset * ringOffset * 18.0);
      float dLead = (ringOffset - 0.010) * 11.5;
      float dTrail = (ringOffset + 0.010) * 11.5;
      float leadRing = imp.w * decay * ringLocal / (1.0 + dLead * dLead * 1.8);
      float trailRing = imp.w * decay * ringLocal / (1.0 + dTrail * dTrail * 1.8);
      float corePulse = imp.w * exp(-dist * 7.5) * exp(-age * 3.2) * 0.22;

      cf.lead += leadRing;
      cf.trail += trailRing;
      cf.core += corePulse;
      cf.energy += leadRing * 0.65 + trailRing * 0.45 + corePulse * 0.6;
    }
  }
  return cf;
}
`;

export const AURORA_HORIZON_FS = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform float uAuroraIntensity;
uniform float uEdgeAurora;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uBgTop;
uniform vec3 uBgBottom;
uniform vec3 uAuroraPrimary;
uniform vec3 uAuroraSecondary;
uniform vec3 uAuroraCore;
uniform vec3 uSpectrum[6];
uniform float uSpectrumFlow;
uniform vec4 uImpulses[4];

out vec4 fragColor;
${SPECTRUM_HELPER_GLSL}
${AURORA_FIELD_HELPER_GLSL}
${AURORA_CLICK_HELPER_GLSL}
void main() {
  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / safeRes;
  float aspect = clamp(safeRes.x / safeRes.y, 0.55, 2.6);
  float t = wrapAuroraTime(uTime);
  float tSpec = wrapSpectrumTime(uTime);

  vec3 bgTopLin = srgbToLin(uBgTop);
  vec3 bgBotLin = srgbToLin(uBgBottom);
  vec3 primBaseLin = srgbToLin(uAuroraPrimary);
  vec3 secBaseLin = srgbToLin(uAuroraSecondary);
  vec3 coreLin = srgbToLin(uAuroraCore);

  // Perceptually curved atmospheric base gradient (grounded lower horizon, serene reading canopy)
  float yClamped = clamp(uv.y, 0.0, 1.0);
  float baseMix = smoothstep(0.0, 0.82, yClamped * (1.35 - 0.35 * yClamped));
  vec3 col = mix(bgBotLin, bgTopLin, baseMix);

  float intensity = clamp(uAuroraIntensity, 0.0, 1.5);
  if (intensity > 0.001) {
    float flow = clamp(uSpectrumFlow, 0.0, 1.0);
    float flowDyn = clamp(flow * 1.15 + 0.15, 0.0, 1.0);
    vec2 ptrShift = evalPointerDraft(uv, uPointer, uPointerStrength, aspect);

    ClickField click = evalClickRefraction(uv, aspect);
    vec2 refractedUv = uv + click.warp;
    BottomAuroraField field = evalBottomAuroraField(refractedUv, t, tSpec, aspect, ptrShift);

    float edgeMix = clamp(uEdgeAurora, 0.0, 1.0);
    PerimeterAuroraField perim;
    perim.topMist = 0.0;
    perim.topVeil = 0.0;
    perim.topCaustic = 0.0;
    perim.topSpecPhase = 0.0;
    perim.leftMist = 0.0;
    perim.leftVeil = 0.0;
    perim.leftCaustic = 0.0;
    perim.leftSpecPhase = 0.0;
    if (edgeMix > 0.001) {
      perim = evalPerimeterAuroras(
        refractedUv,
        t,
        tSpec,
        aspect,
        field.warp,
        field.curtainRibbon
      );
      perim.topMist *= edgeMix;
      perim.topVeil *= edgeMix;
      perim.topCaustic *= edgeMix;
      perim.leftMist *= edgeMix;
      perim.leftVeil *= edgeMix;
      perim.leftCaustic *= edgeMix;
    }

    float radNorm = clamp(field.radiance, 0.0, 1.0);
    vec3 bottomColLin = evalAuroraColorLin(
      radNorm,
      field.specPhase,
      tSpec,
      field.curtainRibbon,
      flow,
      uIsLight,
      primBaseLin,
      secBaseLin,
      coreLin
    );

    // Region A perimeter spectral colors (Top flows left-to-right; Left flows smoothly upward)
    vec3 specTopA = mix(primBaseLin, sampleSpectrumLin(perim.topSpecPhase), flowDyn);
    vec3 specTopB = mix(secBaseLin, sampleSpectrumLin(perim.topSpecPhase + 0.14), flowDyn);
    vec3 specLeftA = mix(secBaseLin, sampleSpectrumLin(perim.leftSpecPhase), flowDyn);
    vec3 specLeftB = mix(primBaseLin, sampleSpectrumLin(perim.leftSpecPhase + 0.14), flowDyn);

    if (uIsLight > 0.5) {
      // Light mode: unified Chapman dichroic wash protecting WCAG AAA ink (zero pasted overlay stripe)
      float bottomEnergy =
        field.radiance * 0.72 +
        (click.lead + click.trail) * 0.16 +
        click.core * 0.18;
      float topEnergy = perim.topMist * 0.10 + perim.topVeil * 0.15 + perim.topCaustic * 0.16;
      float leftEnergy = perim.leftMist * 0.10 + perim.leftVeil * 0.15 + perim.leftCaustic * 0.16;
      float totalEnergy = bottomEnergy + topEnergy + leftEnergy;
      float weight = clamp(totalEnergy * intensity, 0.0, 0.56);

      vec3 clickTint = mix(
        mix(primBaseLin, sampleSpectrumLin(field.specPhase + 0.06 * flow), flowDyn),
        coreLin,
        0.35
      );
      vec3 bottomTint = mix(
        bottomColLin,
        clickTint,
        clamp((click.lead + click.trail) * 0.35 + click.core * 0.25, 0.0, 0.45)
      );
      vec3 topTint = mix(specTopA, specTopB, clamp(perim.topCaustic * 0.7, 0.0, 0.7));
      vec3 leftTint = mix(specLeftA, specLeftB, clamp(perim.leftCaustic * 0.7, 0.0, 0.7));

      vec3 combinedTint =
        (bottomTint * bottomEnergy + topTint * topEnergy + leftTint * leftEnergy)
        / max(totalEnergy, 0.001);
      col = mix(col, combinedTint, weight);

      float perimSheen =
        max(perim.topCaustic * perim.topCaustic, perim.leftCaustic * perim.leftCaustic) * 0.10;
      col = mix(col, vec3(0.99, 0.995, 1.0), perimSheen * clamp(intensity, 0.0, 1.2));
    } else {
      // Dark mode: single unified Chapman volumetric aurora (+20% pure-chroma peak) + click refraction
      vec3 clickSpecLead = mix(
        primBaseLin,
        sampleSpectrumLin(field.specPhase + 0.06 * flow),
        flowDyn
      );
      vec3 clickSpecTrail = mix(
        secBaseLin,
        sampleSpectrumLin(field.specPhase - 0.06 * flow),
        flowDyn
      );
      vec3 clickCoreTint = mix(coreLin, clickSpecLead * 1.2, flow * 0.30);

      vec3 bottomGlow =
        bottomColLin * (field.radiance * 1.46) +
        clickSpecLead * (click.lead * 0.26) +
        clickSpecTrail * (click.trail * 0.22) +
        clickCoreTint * (click.core * 0.26);

      vec3 topGlow =
        specTopA * (perim.topMist * 0.16 + perim.topVeil * 0.26) +
        specTopB * (perim.topCaustic * 0.24) +
        mix(coreLin, specTopA * 1.2, flow * 0.30) * (perim.topCaustic * perim.topCaustic * 0.14);

      vec3 leftGlow =
        specLeftA * (perim.leftMist * 0.16 + perim.leftVeil * 0.26) +
        specLeftB * (perim.leftCaustic * 0.24) +
        mix(coreLin, specLeftA * 1.2, flow * 0.30) * (perim.leftCaustic * perim.leftCaustic * 0.14);

      col += (bottomGlow + topGlow + leftGlow) * intensity;

      // Luminance-preserving soft filmic shoulder + max-channel hue-lock rolloff (zero white clip)
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float mappedLuma = luma / (1.0 + luma * 0.22);
      col *= mappedLuma / max(luma, 1e-5);
      float maxCh = max(col.r, max(col.g, col.b));
      if (maxCh > 0.86) {
        float softMax = 0.86 + 0.14 * tanh((maxCh - 0.86) / 0.32);
        col *= softMax / max(maxCh, 1e-5);
      }
    }
  }

  vec3 srgb = linToSrgb(col);

  // 3-channel TPDF dithering (+/- 0.5 LSB) eliminates 8-bit dark-mode gradient banding
  vec2 ditherCoord = gl_FragCoord.xy + fract(t * 0.13) * 17.0;
  vec3 n1 = vec3(
    hash21(ditherCoord + vec2(0.0, 0.0)),
    hash21(ditherCoord + vec2(19.19, 7.13)),
    hash21(ditherCoord + vec2(37.71, 23.41))
  );
  vec3 n2 = vec3(
    hash21(ditherCoord + vec2(53.11, 11.37)),
    hash21(ditherCoord + vec2(71.29, 41.83)),
    hash21(ditherCoord + vec2(97.53, 59.17))
  );
  srgb += (n1 - n2) / 255.0;

  fragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
}`;

export const HALFTONE_DOT_FS = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uDpr;
uniform float uTime;
uniform float uDotWaveIntensity;
uniform float uAuroraIntensity;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uDotShadow;
uniform vec3 uDotCrest;
uniform vec3 uAuroraCore;
uniform vec3 uSpectrum[6];
uniform float uSpectrumFlow;
uniform vec4 uImpulses[4];

out vec4 fragColor;
${SPECTRUM_HELPER_GLSL}
${AURORA_FIELD_HELPER_GLSL}
${AURORA_CLICK_HELPER_GLSL}

void main() {
  float dotInt = clamp(uDotWaveIntensity, 0.0, 1.5);
  float auroraInt = clamp(uAuroraIntensity, 0.0, 1.5);
  if (dotInt <= 0.001 || auroraInt <= 0.001) discard;

  vec2 safeRes = max(uResolution, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / safeRes;
  // Strictly bottom hero aurora only (70% compact profile): zero halftone dots over Region B or Region A top/left
  if (uv.y > 0.45) discard;

  float safeDpr = max(uDpr, 1.0);
  vec2 cssSize = max(safeRes / safeDpr, vec2(1.0));
  vec2 px = uv * cssSize;
  float aspect = clamp(cssSize.x / cssSize.y, 0.55, 2.6);
  float t = wrapAuroraTime(uTime);
  float tSpec = wrapSpectrumTime(uTime);

  vec2 ptrShift = evalPointerDraft(uv, uPointer, uPointerStrength, aspect);
  ClickField click = evalClickRefraction(uv, aspect);
  vec2 refractedUv = uv + click.warp;
  vec2 refractedPx = refractedUv * cssSize;
  float y = max(refractedUv.y, 0.0);

  // Stage A: Evaluate shared billowing fBm bottom aurora density & crest protrusion field
  BottomAuroraField field = evalBottomAuroraField(refractedUv, t, tSpec, aspect, ptrShift);
  float D = field.density;
  float maxAuroraAlpha = uIsLight > 0.5 ? 0.80 : 1.0;
  float auroraAlpha = clamp(safePow(D, 0.82) * maxAuroraAlpha * auroraInt, 0.0, 1.0);

  // Stage B: Upper density cutoff + unclipped 2D-misted wavy lower dissolution + crest focus
  const float BAND_LOW = 0.07;
  float atLower = (t + 18.4) * 0.65;
  float xSpanLower = clamp(aspect, 0.85, 2.35);
  float xNLower = (refractedUv.x - 0.5) * xSpanLower + ptrShift.x * 0.12;
  float lowerMacro =
      0.44 * sin(xNLower * 2.15 - atLower * 0.26 + 0.85)
    + 0.34 * cos(xNLower * 3.75 + atLower * 0.19 + 2.10)
    + 0.22 * sin(xNLower * 1.15 - atLower * 0.14 + 3.40);
  float lowerFbm = fbm3(vec2(xNLower * 1.45 - atLower * 0.08, atLower * 0.07 + 9.4)) - 0.48;
  // Unclipped troughs (-0.038) prevent any ruler-straight horizontal floor near the bottom bezel
  float lowerEdgeY = clamp(0.020 + lowerMacro * 0.034 + lowerFbm * 0.055, -0.038, 0.088);
  // 2D rotated fBm + vertical aurora curtain breakup dissolves any 1D contour line into wisps
  float lowerMist =
      (fbm3(vec2(xNLower * 3.2 + atLower * 0.07, y * 10.5 - atLower * 0.15)) - 0.48) * 0.066
    + (field.curtainRibbon - 0.50) * 0.040;

  float bandRise = smoothstep(BAND_LOW, BAND_LOW + 0.22, D);
  float bandFall = smoothstep(lowerEdgeY, lowerEdgeY + 0.108, y + lowerMist);
  float bandPass = bandRise * bandFall;

  float crestWeight = smoothstep(-0.30, 0.48, field.crestSignal + (field.curtainRibbon - 0.48) * 0.36);
  float crestMod = mix(0.10, 1.0, safePow(crestWeight, 1.15));
  float dotMask = bandPass * crestMod;

  // Early-out short-circuit: skips conformal perspective lattice evaluation outside aurora crest band
  if (dotMask <= 0.004 || auroraAlpha <= 0.002) discard;

  // Stage C: Single-eval conformal perspective fan-radial lattice (10.8 CSS px pitch)
  //   d(gx)/d(px.x) = k / (d + y) = s
  //   d(gy0)/d(px.y) = H * k / (H * (d + y)) = s
  const float d = 0.42;
  const float cell = 10.8;
  const float Y_REF = 0.17;
  const float k = d + Y_REF;
  float denom = max(d + y, 0.05);
  float s = k / denom;

  float gx = (refractedPx.x - cssSize.x * 0.5) * s;
  float gy0 = cssSize.y * k * log(max(denom / k, 1e-4));

  // Counter-propagating transverse waves + exact-cell-periodic upward evaporation drift
  const float W_FREQ_1 = 0.0115;
  const float W_FREQ_2 = 0.0193;
  const float WAVE_AMP = 11.0;
  const float WAVE_SPEED = 0.68;
  const float RISE_SPEED = 8.5;

  float wave =
      sin(gx * W_FREQ_1 + t * WAVE_SPEED) * WAVE_AMP
    + sin(gx * W_FREQ_2 - t * WAVE_SPEED * 0.67 + 1.85) * (WAVE_AMP * 0.52);
  // Wrap rise drift modulo cell height for infinite precision with zero visual jump
  float riseMod = mod(t * RISE_SPEED, cell);
  float gy = gy0 + wave - riseMod;

  vec2 gridUv = vec2(gx, gy) / cell;
  // Micro-jewel conformal perspective dot scale with smooth pinpoint edge taper
  const float rMin = 0.038;
  const float rMax = 0.183;
  float r = mix(rMin, rMax, dotMask) * mix(0.32, 1.0, smoothstep(0.004, 0.22, dotMask));

  // Conformal perspective fan stretch & oblique wing shear (single eval)
  vec2 cellLocal = fract(gridUv) - 0.5;
  float dist = length(cellLocal);
  float fw = fwidth(dist);
  float aa = clamp(fw * 1.00 + 0.016, 0.016, 0.20);

  vec2 dgx = vec2(dFdx(gridUv.x), dFdy(gridUv.x));
  vec2 dgy = vec2(dFdx(gridUv.y), dFdy(gridUv.y));
  float cellFreq = max(length(dgx), length(dgy));
  float nyquistFade = smoothstep(0.70, 0.30, cellFreq);

  float dotShape = smoothstep(r + aa, max(r - aa, 0.0), dist);

  // Smooth entry above early-out threshold + concave lower melt eliminate mid-dot cutoff seams
  float edgeEntry = smoothstep(0.004, 0.18, dotMask);
  float lowerFade = safePow(bandFall, 1.25);
  float hoverBoost = 0.0;
  if (uPointerStrength > 0.001) {
    vec2 pDelta = (px - uPointer * cssSize) / max(cssSize.y, 1.0);
    hoverBoost = uPointerStrength * exp(-dot(pDelta, pDelta) * 5.2) * 0.24;
  }
  float energyBoost = clamp(click.energy * 0.55 + hoverBoost, 0.0, 0.65);

  // Strict sqrt(auroraAlpha) constraint guarantees zero orphan dots outside visible aurora
  float dotAlpha = clamp(
    dotShape * edgeEntry * lowerFade * nyquistFade * dotInt * (1.0 + energyBoost * 0.42) * sqrt(max(auroraAlpha, 0.0)),
    0.0,
    1.0
  );
  if (dotAlpha <= 0.002) discard;

  // Theme-unified dot coloring derived from live local flowing aurora hue
  float flow = clamp(uSpectrumFlow, 0.0, 1.0);
  vec3 primBaseLin = srgbToLin(uDotCrest);
  vec3 secBaseLin = srgbToLin(uDotShadow);
  vec3 coreLin = srgbToLin(uAuroraCore);
  vec3 localAuroraSrgb = linToSrgb(
    evalAuroraColorLin(
      clamp(field.radiance, 0.0, 1.0),
      field.specPhase,
      tSpec,
      field.curtainRibbon,
      flow,
      uIsLight,
      primBaseLin,
      secBaseLin,
      coreLin
    )
  );

  vec3 dotColor;
  if (uIsLight > 0.5) {
    // Light theme: invert contrast into crisp deep architectural ink harmonized with active theme
    vec3 inkTint = uDotShadow * 0.40;
    vec3 darkened = localAuroraSrgb * 0.36;
    dotColor = clamp(mix(darkened, inkTint, 0.56 + 0.22 * dotMask), 0.0, 1.0);
  } else {
    // Dark theme: brighten local flowing aurora hue + luminous accent for floating halftone glow
    vec3 neutralLift = mix(vec3(0.11), vec3(0.09, 0.13, 0.17), flow);
    vec3 lifted = localAuroraSrgb * 1.40 + neutralLift;
    vec3 accent = mix(uDotCrest, uAuroraCore, 0.38 + 0.24 * dotMask);
    dotColor = clamp(
      mix(lifted, accent, clamp(0.36 + 0.18 * dotMask + energyBoost * 0.38, 0.0, 0.85)),
      0.0,
      1.0
    );
  }

  // Optically melt dissolving lower-edge dots toward local aurora hue/luminance
  float lowerColorMelt = smoothstep(0.0, 0.55, bandFall);
  vec3 meltTarget =
    uIsLight > 0.5 ? localAuroraSrgb * 0.78 : clamp(localAuroraSrgb * 1.05, 0.0, 1.0);
  dotColor = mix(meltTarget, dotColor, lowerColorMelt);

  fragColor = vec4(dotColor * dotAlpha, dotAlpha);
}`;

export const MATRIX_GLYPH_FS = `#version 300 es
precision highp float;

uniform sampler2D uCells;
uniform sampler2D uAtlas;
uniform vec2 uSize;
uniform vec2 uGrid;
uniform vec2 uCellPixels;
uniform vec2 uAtlasCell;
uniform float uGlyphCount;
uniform float uAuroraIntensity;
uniform float uEdgeAurora;
uniform float uTime;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uGlyphInk;
uniform vec3 uGlyphWave;
uniform vec3 uAuroraCore;
uniform vec3 uSpectrum[6];
uniform float uSpectrumFlow;

out vec4 fragColor;
${SPECTRUM_HELPER_GLSL}
${AURORA_FIELD_HELPER_GLSL}
void main() {
  // Top-down pixel position matching CPU cell matrix layout
  vec2 posTopDown = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y);
  vec2 cell = min(floor(posTopDown / uCellPixels), uGrid - vec2(1.0));
  vec2 local = posTopDown - cell * uCellPixels;

  vec4 data = texelFetch(uCells, ivec2(cell), 0);
  float baseAlpha = data.g;
  if (baseAlpha <= 0.002) discard;

  float glyphIdx = floor(data.r * 255.0 + 0.5);
  vec2 inAtlas = vec2(
    glyphIdx * uAtlasCell.x + local.x * (uAtlasCell.x / uCellPixels.x),
    local.y * (uAtlasCell.y / uCellPixels.y)
  );
  float coverage = texture(uAtlas, inAtlas / vec2(uGlyphCount * uAtlasCell.x, uAtlasCell.y)).a;
  if (coverage <= 0.004) discard;

  // Analytical backlighting coupled directly to the live fBm bottom & optional perimeter auroras
  vec2 safeSize = max(uSize, vec2(1.0));
  vec2 uv = gl_FragCoord.xy / safeSize;
  float aspect = clamp(safeSize.x / safeSize.y, 0.55, 2.6);
  float t = wrapAuroraTime(uTime);
  float tSpec = wrapSpectrumTime(uTime);
  vec2 ptrShift = evalPointerDraft(uv, uPointer, uPointerStrength, aspect);
  BottomAuroraField field = evalBottomAuroraField(uv, t, tSpec, aspect, ptrShift);

  float edgeMix = clamp(uEdgeAurora, 0.0, 1.0);
  PerimeterAuroraField perim;
  perim.topMist = 0.0;
  perim.topVeil = 0.0;
  perim.topCaustic = 0.0;
  perim.topSpecPhase = field.specPhase;
  perim.leftMist = 0.0;
  perim.leftVeil = 0.0;
  perim.leftCaustic = 0.0;
  perim.leftSpecPhase = field.specPhase;
  if (edgeMix > 0.001) {
    perim = evalPerimeterAuroras(uv, t, tSpec, aspect, field.warp, field.curtainRibbon);
    perim.topMist *= edgeMix;
    perim.topVeil *= edgeMix;
    perim.topCaustic *= edgeMix;
    perim.leftMist *= edgeMix;
    perim.leftVeil *= edgeMix;
    perim.leftCaustic *= edgeMix;
  }

  float intensity = clamp(uAuroraIntensity, 0.0, 1.5);
  float radNorm = clamp(field.radiance, 0.0, 1.0);
  float bottomEnergy = safePow(radNorm, 0.82) * 1.25;
  float topEnergy = perim.topMist * 0.26 + perim.topVeil * 0.40 + perim.topCaustic * 0.52;
  float leftEnergy = perim.leftMist * 0.26 + perim.leftVeil * 0.40 + perim.leftCaustic * 0.52;
  float auroraEnergy = bottomEnergy + topEnergy + leftEnergy;

  float horizonLit = clamp(auroraEnergy * intensity, 0.0, 1.0);
  float coreLit = clamp(
    max(
      safePow(radNorm, 1.85),
      max(perim.topCaustic, perim.leftCaustic) * 0.72
    ) * intensity,
    0.0,
    1.0
  );

  float waveMix = data.b;
  float glint = data.a; // [0..1] subtle bright-fleck boost on sparse cells

  float flow = clamp(uSpectrumFlow, 0.0, 1.0);
  float flowDyn = clamp(flow * 1.15 + 0.15, 0.0, 1.0);
  float domPhase = field.specPhase;
  if (topEnergy > bottomEnergy && topEnergy >= leftEnergy) {
    domPhase = perim.topSpecPhase;
  } else if (leftEnergy > bottomEnergy && leftEnergy > topEnergy) {
    domPhase = perim.leftSpecPhase;
  }
  vec3 specSrgb = sampleSpectrumSrgb(domPhase + waveMix * 0.12);
  vec3 waveTint = mix(uGlyphWave, specSrgb, flowDyn * 0.92);

  float colorBlend = clamp(waveMix + horizonLit * (uIsLight > 0.5 ? 0.46 : 0.72), 0.0, 1.0);
  vec3 col = mix(uGlyphInk, waveTint, colorBlend);
  col = mix(
    col,
    uAuroraCore,
    clamp(waveMix * 0.34 + glint * 0.22 + coreLit * 0.28 + horizonLit * 0.10, 0.0, 0.66)
  );

  float liftedAlpha = clamp(
    baseAlpha * (1.0 + horizonLit * (uIsLight > 0.5 ? 0.16 : 0.34) + coreLit * 0.14),
    0.0,
    1.0
  );
  float alpha = liftedAlpha * coverage;
  fragColor = vec4(col * alpha, alpha);
}`;
