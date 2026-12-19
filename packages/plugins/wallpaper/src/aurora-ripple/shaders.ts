/**
 * Clean-room GLSL ES 3.00 shaders for the unified Plane-0 `Aurora Ripple` stage:
 *  - Pass 1: Volumetric bottom-horizon aurora + anti-banded linear-light TPDF dither
 *  - Pass 2: 3D perspective dotted particle ocean with click-wave rings & hover wake
 *  - Pass 3: Single-pass HiDPI alphanumeric glyph atlas with horizon-coupled illumination
 */

export const FULLSCREEN_TRIANGLE_VS = `#version 300 es
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

export const AURORA_HORIZON_FS = `#version 300 es
precision highp float;

uniform vec2 uResolution;
uniform float uTime;
uniform float uAuroraIntensity;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uBgTop;
uniform vec3 uBgBottom;
uniform vec3 uAuroraPrimary;
uniform vec3 uAuroraSecondary;
uniform vec3 uAuroraCore;
uniform vec4 uImpulses[4];

out vec4 fragColor;

vec3 srgbToLin(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
  float t = uTime;
  float px = (uPointer.x - 0.5) * uPointerStrength;
  float py = (uPointer.y - 0.5) * uPointerStrength;

  vec3 bgTopLin = srgbToLin(uBgTop);
  vec3 bgBotLin = srgbToLin(uBgBottom);
  vec3 primLin = srgbToLin(uAuroraPrimary);
  vec3 secLin = srgbToLin(uAuroraSecondary);
  vec3 coreLin = srgbToLin(uAuroraCore);

  // Restrained atmospheric base gradient (quiet reading upper half, subtle optical depth)
  float baseMix = smoothstep(0.0, 0.78, uv.y);
  vec3 col = mix(bgBotLin, bgTopLin, baseMix);

  // Subtle upper-corner atmospheric depth veil (keeps top area alive without glare)
  vec2 topDelta = (uv - vec2(0.74, 0.92)) / vec2(0.65, 0.42);
  float topSheen = exp(-dot(topDelta, topDelta)) * (uIsLight > 0.5 ? 0.04 : 0.032);
  col += primLin * topSheen * clamp(uAuroraIntensity, 0.0, 1.5);

  if (uAuroraIntensity > 0.001) {
    // Primary volumetric lobe anchored lower-right of horizon (matches reference focal glow)
    vec2 p1 = vec2(
      0.78 + 0.05 * sin(t * 0.21) + 0.022 * cos(t * 0.37) + px * 0.06,
      -0.02 + 0.015 * cos(t * 0.17) + py * 0.018
    );
    vec2 d1 = (uv - p1) / vec2(0.34, 0.165);
    float lobe1 = exp(-dot(d1, d1) * 1.25);

    // Hot luminous caustic core right along the lower-right horizon edge
    vec2 dCore = (uv - vec2(p1.x + 0.025, 0.012)) / vec2(0.18, 0.072);
    float coreBloom = exp(-dot(dCore, dCore) * 1.55);

    // Broad secondary horizon swell beneath the 3D dot wave (lower-center & left)
    vec2 p2 = vec2(
      0.38 + 0.06 * cos(t * 0.16 + 1.1) + px * 0.045,
      0.005 + 0.014 * sin(t * 0.19 + 0.7)
    );
    vec2 d2 = (uv - p2) / vec2(0.48, 0.205);
    float lobe2 = exp(-dot(d2, d2) * 1.15);

    // Gentle mid-left atmospheric tail so horizon feels continuous across wide windows
    vec2 p3 = vec2(0.10 + 0.028 * sin(t * 0.13 + 2.2), 0.015);
    vec2 d3 = (uv - p3) / vec2(0.26, 0.15);
    float lobe3 = exp(-dot(d3, d3) * 1.30);

    // Soft sweeping horizon caustic ribbon hugging bottom 15%
    float waveY =
      0.040 +
      0.018 * sin(uv.x * 3.9 - t * 0.32) +
      0.010 * cos(uv.x * 7.4 + t * 0.21);
    float ribbon = exp(-abs(uv.y - waveY) * 16.5) * (0.32 + 0.68 * smoothstep(0.05, 0.88, uv.x));

    // Synchronized click atmospheric bloom
    float clickBloom = 0.0;
    for (int i = 0; i < 4; i++) {
      vec4 imp = uImpulses[i];
      if (imp.w > 0.001) {
        float age = imp.z;
        float decay = exp(-age * 1.65) * smoothstep(0.0, 0.08, age);
        float radius = 0.04 + age * 0.32;
        vec2 aspectDelta = (uv - imp.xy) * vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
        float dist = length(aspectDelta);
        float ring = exp(-pow((dist - radius) * 7.5, 2.0));
        float center = exp(-dist * 7.0) * exp(-age * 3.0);
        clickBloom += imp.w * decay * (ring * 0.14 + center * 0.10);
      }
    }

    float intensity = uAuroraIntensity;
    if (uIsLight > 0.5) {
      // Restrained archival pastel wash in light mode to protect dark ink readability
      float weight = clamp(
        (lobe1 * 0.24 + lobe2 * 0.18 + lobe3 * 0.10 + ribbon * 0.14 + clickBloom * 0.35) * intensity,
        0.0,
        0.42
      );
      vec3 tint = mix(secLin, primLin, clamp(lobe1 * 0.8 + ribbon * 0.5, 0.0, 1.0));
      tint = mix(tint, coreLin, clamp(coreBloom * 0.35, 0.0, 0.35));
      col = mix(col, tint, weight);
    } else {
      vec3 glow =
        primLin * (lobe1 * 0.48 + ribbon * 0.24 + clickBloom * 0.55) +
        secLin * (lobe2 * 0.29 + lobe3 * 0.16) +
        coreLin * (coreBloom * 0.30 + ribbon * 0.07 + clickBloom * 0.22);
      col += glow * intensity;
      // Soft shoulder prevents harsh clipping on bright horizon core
      col = col / (vec3(1.0) + col * 0.20);
    }
  }

  vec3 srgb = linToSrgb(col);

  // 3-channel TPDF dithering (+/- 0.5 LSB) eliminates 8-bit dark-mode gradient banding
  vec2 ditherCoord = gl_FragCoord.xy + fract(uTime * 0.13) * 17.0;
  vec3 n1 = vec3(
    hash12(ditherCoord + vec2(0.0, 0.0)),
    hash12(ditherCoord + vec2(19.19, 7.13)),
    hash12(ditherCoord + vec2(37.71, 23.41))
  );
  vec3 n2 = vec3(
    hash12(ditherCoord + vec2(53.11, 11.37)),
    hash12(ditherCoord + vec2(71.29, 41.83)),
    hash12(ditherCoord + vec2(97.53, 59.17))
  );
  srgb += (n1 - n2) / 255.0;

  fragColor = vec4(clamp(srgb, 0.0, 1.0), 1.0);
}`;

export const DOT_WAVE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aGrid;

uniform float uTime;
uniform float uAspect;
uniform float uDpr;
uniform float uDotWaveIntensity;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uDotShadow;
uniform vec3 uDotCrest;
uniform vec3 uAuroraCore;
uniform vec4 uImpulses[4];

out vec3 vColor;
out float vAlpha;
out float vCoreBoost;

void main() {
  float u = aGrid.x;
  float v = aGrid.y;

  // World-space ocean grid receding away from camera toward the horizon
  float wx = (u - 0.5) * 6.4;
  float wz = 0.72 + v * 5.0;

  // Multi-harmonic rolling ocean swells + gentle center crest dome (matches reference silhouette)
  float t = uTime;
  float w1 = 0.23 * sin(wx * 1.08 + wz * 0.84 - t * 0.50);
  float w2 = 0.145 * cos(wx * 1.72 - wz * 1.28 + t * 0.36);
  float w3 = 0.058 * sin(wx * 3.15 + wz * 2.30 - t * 0.82);
  float dome = 0.24 * exp(-pow(wx + 0.10, 2.0) * 0.24 - pow(wz - 2.35, 2.0) * 0.24);
  float wy = w1 + w2 + w3 + dome;

  // Synchronized click ring ripples propagating across the 3D dot ocean
  float pulse = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 imp = uImpulses[i];
    if (imp.w > 0.001) {
      float age = imp.z;
      float cx = (imp.x - 0.5) * 5.6;
      float cz = 1.05 + clamp(imp.y * 1.4, 0.0, 1.0) * 3.7;
      float d = length(vec2(wx - cx, wz - cz));
      float ringR = age * 2.45;
      float band = exp(-pow((d - ringR) * 2.1, 2.0));
      float decay = exp(-age * 1.35) * smoothstep(0.0, 0.06, age);
      float osc = sin((d - ringR) * 8.5);
      wy += imp.w * decay * band * osc * 0.17;
      pulse += imp.w * decay * band;
    }
  }

  // Gentle damped hover micro-wake on the 3D particle ocean
  float hoverLift = 0.0;
  if (uPointerStrength > 0.001) {
    float hx = (uPointer.x - 0.5) * 5.6;
    float hz = 1.05 + clamp(uPointer.y * 1.5, 0.0, 1.0) * 3.6;
    float hdSq = dot(vec2(wx - hx, wz - hz), vec2(wx - hx, wz - hz));
    hoverLift = uPointerStrength * exp(-hdSq * 0.95);
    wy += hoverLift * 0.10;
  }

  // Perspective camera slightly elevated above the ocean, rolling clearly across the lower ~36%
  float camY = 1.30;
  float fov = 1.32;
  float invAspect = 1.35 / max(uAspect, 0.55);
  float ndcX = (wx * fov * invAspect) / wz;
  float ndcY = ((wy - camY) * fov) / wz + 0.19;

  gl_Position = vec4(ndcX, ndcY, 0.0, 1.0);
  gl_PointSize = clamp((3.8 / wz) * uDpr, 1.25 * uDpr, 3.1 * uDpr);

  // Soft lateral & horizon depth fade (zero hard rectangular boundaries)
  float horizonFade = smoothstep(1.0, 0.32, v);
  float nearFade = smoothstep(0.0, 0.08, v);
  float sideFade = smoothstep(0.51, 0.14, abs(u - 0.5));

  float crestFactor = clamp((wy + 0.22) / 0.68, 0.0, 1.0);
  float glowBoost = clamp(pulse * 0.85 + hoverLift * 0.35, 0.0, 1.0);

  vec3 baseCol = mix(uDotShadow, uDotCrest, smoothstep(0.14, 0.84, crestFactor));
  vColor = mix(baseCol, uAuroraCore, clamp(crestFactor * 0.46 + glowBoost * 0.65, 0.0, 0.94));
  vCoreBoost = clamp(crestFactor * 0.62 + glowBoost * 0.65, 0.0, 1.0);

  float baseAlpha = (uIsLight > 0.5 ? 0.34 : 0.46) + crestFactor * (uIsLight > 0.5 ? 0.32 : 0.48);
  vAlpha = clamp(
    (baseAlpha + glowBoost * 0.40) * horizonFade * nearFade * sideFade * uDotWaveIntensity,
    0.0,
    1.0
  );
}`;

export const DOT_WAVE_FS = `#version 300 es
precision highp float;

uniform vec3 uAuroraCore;
uniform float uIsLight;

in vec3 vColor;
in float vAlpha;
in float vCoreBoost;

out vec4 fragColor;

void main() {
  if (vAlpha <= 0.002) discard;
  vec2 centered = gl_PointCoord - vec2(0.5);
  float r = length(centered);
  if (r > 0.5) discard;

  float disc = smoothstep(0.5, 0.14, r);
  float core = smoothstep(0.34, 0.0, r) * vCoreBoost;
  float alpha = vAlpha * disc;
  vec3 col = vColor + uAuroraCore * (core * (uIsLight > 0.5 ? 0.12 : 0.34));
  fragColor = vec4(col * alpha, alpha);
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
uniform float uTime;
uniform float uIsLight;
uniform vec2 uPointer;
uniform float uPointerStrength;
uniform vec3 uGlyphInk;
uniform vec3 uGlyphWave;
uniform vec3 uAuroraCore;

out vec4 fragColor;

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

  // Analytical horizon-aurora coupling: glyphs hovering above the bottom aurora catch cool light
  vec2 uv = gl_FragCoord.xy / max(uSize, vec2(1.0));
  float px = (uPointer.x - 0.5) * uPointerStrength;
  vec2 d1 = (uv - vec2(0.77 + 0.055 * sin(uTime * 0.21) + px * 0.065, 0.0)) / vec2(0.42, 0.26);
  vec2 d2 = (uv - vec2(0.38 + 0.065 * cos(uTime * 0.16 + 1.1) + px * 0.045, 0.02)) / vec2(0.55, 0.30);
  float horizonLit = clamp((exp(-dot(d1, d1)) * 0.85 + exp(-dot(d2, d2)) * 0.55) * uAuroraIntensity, 0.0, 1.0);

  float waveMix = data.b;
  float glint = data.a; // [0..1] subtle bright-fleck boost on sparse cells

  float colorBlend = clamp(waveMix + horizonLit * (uIsLight > 0.5 ? 0.38 : 0.58), 0.0, 1.0);
  vec3 col = mix(uGlyphInk, uGlyphWave, colorBlend);
  col = mix(col, uAuroraCore, clamp(waveMix * 0.38 + glint * 0.22 + horizonLit * 0.18, 0.0, 0.65));

  float liftedAlpha = clamp(
    baseAlpha * (1.0 + horizonLit * (uIsLight > 0.5 ? 0.20 : 0.42)),
    0.0,
    1.0
  );
  float alpha = liftedAlpha * coverage;
  fragColor = vec4(col * alpha, alpha);
}`;
