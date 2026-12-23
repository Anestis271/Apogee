/**
 * Single-Source GLSL ES 3.00 analytical SDFs, RGSS4 anti-aliasing, TPDF noise,
 * Plane-3 3D virtual point-light shading, and optical-transport shader snippets
 * shared across `GlassPointLightEngine` (`point-light.ts`) and
 * `GpuGlassCompositor` (`gpu-glass-compositor.ts`).
 */

import { OPTICAL_TRANSPORT_CONSTANTS } from './optical-transport';

/**
 * Shared numerical optics constants coupling JS culling/quad-padding and GLSL shaders
 * across both `GlassPointLightEngine` and `GpuGlassCompositor`.
 */
export const POINT_LIGHT_OPTICS_CONSTANTS = Object.freeze({
  /** Quad expansion in CSS px for outward 6px optical diffraction micro-bloom. */
  quadPadPx: 6,
  /** Maximum radial culling factor relative to `config.radius`. */
  maxRangeScale: 1.45,
  /** TPDF dither amplitude in normalized `[0..1]` 8-bit space (`0.65 / 255`). */
  tpdfDitherLsb: 0.65,
  /** Inner chamfer sheen exponential decay scale relative to `bevelWidth` (`max(4.0, bevel * 0.42)`). */
  chamferDecayScale: 0.42,
  /** Minimum chamfer sheen exponential decay length in CSS px. */
  chamferDecayMinPx: 4.0,
});

export function formatGlslFloat(n: number): string {
  if (n !== 0 && Math.abs(n) < 1e-4) {
    return n.toExponential();
  }
  const s = String(n);
  if (s.includes('.') || s.includes('e') || s.includes('E')) {
    return s;
  }
  return `${s}.0`;
}

const glslFloat = formatGlslFloat;

export const GLSL_SDF_STRUCT = `struct SdfRes {
  float dist;
  vec2 n;
};`;

export const GLSL_SAFE_POW = `float safePow(float x, float e) {
  return x <= 1e-7 ? 0.0 : pow(x, e);
}`;

export const GLSL_SDF_CORE_FUNCTIONS = `SdfRes evalSquircleSdf(vec2 p, vec2 size, float cornerSpan, float nExp) {
  vec2 h = size * 0.5;
  vec2 d = p - h;
  vec2 a = abs(d);
  vec2 s = vec2(d.x < 0.0 ? -1.0 : 1.0, d.y < 0.0 ? -1.0 : 1.0);

  if (cornerSpan <= 0.25) {
    vec2 e = a - h;
    if (e.x > 0.0 && e.y > 0.0) {
      float len = length(e);
      return SdfRes(len, s * (e / max(1e-6, len)));
    }
    if (e.x > e.y) {
      return SdfRes(e.x, vec2(s.x, 0.0));
    }
    return SdfRes(e.y, vec2(0.0, s.y));
  }

  vec2 b = max(vec2(0.0), h - vec2(cornerSpan));
  vec2 q = a - b;

  if (q.x > 0.0 && q.y > 0.0) {
    float n = clamp(nExp, 2.0, 8.0);
    if (n <= 2.001) {
      float len = length(q);
      float invLen = len > 1e-6 ? 1.0 / len : 0.0;
      return SdfRes(len - cornerSpan, s * q * invLen);
    }
    float qMax = max(q.x, q.y);
    if (qMax <= 1e-6) {
      return SdfRes(-cornerSpan, s * vec2(0.70710678));
    }
    vec2 qn = q / qMax;
    float sum = safePow(qn.x, n) + safePow(qn.y, n);
    float lp = qMax * pow(max(1e-12, sum), 1.0 / n);
    vec2 g = vec2(safePow(q.x / lp, n - 1.0), safePow(q.y / lp, n - 1.0));
    float gradLen = length(g);
    float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
    return SdfRes((lp - cornerSpan) * invGrad, s * g * invGrad);
  }

  if (q.x > 0.0) {
    return SdfRes(q.x - cornerSpan, vec2(s.x, 0.0));
  }
  if (q.y > 0.0) {
    return SdfRes(q.y - cornerSpan, vec2(0.0, s.y));
  }
  if (q.x > q.y) {
    return SdfRes(q.x - cornerSpan, vec2(s.x, 0.0));
  }
  return SdfRes(q.y - cornerSpan, vec2(0.0, s.y));
}

SdfRes evalOpenRectSdf(vec2 p, vec2 size, float cornerSpan, float nExp, vec4 openEdges) {
  SdfRes outRes = SdfRes(0.0, vec2(0.0));
  if (openEdges.x + openEdges.y + openEdges.z + openEdges.w < 0.5) {
    outRes = evalSquircleSdf(p, size, cornerSpan, nExp);
  } else {
    float OPEN_DIST = -1e6;
    float dLeft = openEdges.w > 0.5 ? OPEN_DIST : -p.x;
    float dRight = openEdges.y > 0.5 ? OPEN_DIST : (p.x - size.x);
    float dTop = openEdges.x > 0.5 ? OPEN_DIST : -p.y;
    float dBottom = openEdges.z > 0.5 ? OPEN_DIST : (p.y - size.y);

    float dx = dRight >= dLeft ? dRight : dLeft;
    float sx = dRight >= dLeft ? 1.0 : -1.0;
    float dy = dBottom >= dTop ? dBottom : dTop;
    float sy = dBottom >= dTop ? 1.0 : -1.0;

    if (dx > dy) {
      outRes = SdfRes(dx, vec2(sx, 0.0));
    } else {
      outRes = SdfRes(dy, vec2(0.0, sy));
    }

    if (cornerSpan <= 0.25) {
      if (dx > 0.0 && dy > 0.0) {
        float len = length(vec2(dx, dy));
        outRes = SdfRes(len, vec2(sx * dx, sy * dy) / max(1e-6, len));
      }
    } else {
      float qx = dx + cornerSpan;
      float qy = dy + cornerSpan;
      if (qx > 0.0 && qy > 0.0) {
        float n = clamp(nExp, 2.0, 8.0);
        if (n <= 2.001) {
          float len = length(vec2(qx, qy));
          float invLen = len > 1e-6 ? 1.0 / len : 0.0;
          outRes = SdfRes(len - cornerSpan, vec2(sx * qx, sy * qy) * invLen);
        } else {
          float qMax = max(qx, qy);
          if (qMax <= 1e-6) {
            outRes = SdfRes(-cornerSpan, vec2(sx, sy) * 0.70710678);
          } else {
            vec2 qn = vec2(qx, qy) / qMax;
            float sum = safePow(qn.x, n) + safePow(qn.y, n);
            float lp = qMax * pow(max(1e-12, sum), 1.0 / n);
            vec2 g = vec2(safePow(qx / lp, n - 1.0), safePow(qy / lp, n - 1.0));
            float gradLen = length(g);
            float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
            outRes = SdfRes((lp - cornerSpan) * invGrad, vec2(sx, sy) * g * invGrad);
          }
        }
      }
    }
  }
  return outRes;
}

SdfRes blendInteriorIntersection(SdfRes a, SdfRes b) {
  float dist = max(a.dist, b.dist);
  if (a.dist < -1.0 && b.dist < -1.0 && abs(a.dist - b.dist) < 2.5) {
    float t = clamp(0.5 + 0.5 * ((b.dist - a.dist) / 2.5), 0.0, 1.0);
    float sm = t * t * (3.0 - 2.0 * t);
    vec2 m = mix(a.n, b.n, sm);
    float len = length(m);
    if (len > 1e-4) {
      return SdfRes(dist, m / len);
    }
  }
  if (b.dist >= a.dist) {
    return b;
  }
  return a;
}

SdfRes evalHollowRectSdf(vec2 p, vec2 size) {
  float outSpan = uShapeParams1.x;
  float inSpan = uShapeParams1.y;
  float nExp = uShapeParams1.z;
  vec2 holeOrigin = uShapeParams0.xy;
  vec2 holeSize = uShapeParams0.zw;

  SdfRes dOut = evalSquircleSdf(p, size, outSpan, nExp);
  SdfRes dHoleRaw = evalSquircleSdf(p - holeOrigin, holeSize, inSpan, nExp);
  SdfRes dInner = SdfRes(-dHoleRaw.dist, -dHoleRaw.n);
  return blendInteriorIntersection(dOut, dInner);
}`;

/**
 * Single-Source analytical L-Panel SDF used by BOTH `GlassPointLightEngine` and
 * `GpuGlassCompositor`, unifying `max(1.0, armW)` and `max(1.0, armH)` clamping in the
 * closed-edge branch while keeping exact signed `armW` support in the `anyOpen` branch.
 */
export const GLSL_EVAL_LPANEL_SDF = `SdfRes evalLPanelSdf(vec2 p, vec2 size) {
  float armW = uShapeParams0.x;
  float armH = uShapeParams0.y;
  float notchH = uShapeParams0.z;
  float rIn = uShapeParams0.w;
  float armCornerSpan = uShapeParams1.x;
  float n = clamp(uShapeParams1.z, 2.0, 8.0);

  float u = uShapeFlip.x > 0.5 ? (size.x - p.x) : p.x;
  float v = uShapeFlip.y > 0.5 ? (size.y - p.y) : p.y;
  float cu = armW + rIn;
  float cv = notchH - rIn;

  SdfRes canonical;
  bool anyOpen = (uOpenEdges.x + uOpenEdges.y + uOpenEdges.z + uOpenEdges.w) > 0.5;
  bool allOpen = (uOpenEdges.x > 0.5 && uOpenEdges.y > 0.5 && uOpenEdges.z > 0.5 && uOpenEdges.w > 0.5);

  if (anyOpen) {
    SdfRes dInner;
    if (rIn > 0.25 && u <= cu && v >= cv) {
      float du = max(0.0, cu - u);
      float dv = max(0.0, v - cv);
      if (n <= 2.001) {
        float len = length(vec2(du, dv));
        if (len <= 1e-6) {
          dInner = SdfRes(rIn, vec2(0.70710678, -0.70710678));
        } else {
          dInner = SdfRes(rIn - len, vec2(du / len, -dv / len));
        }
      } else {
        float dMax = max(du, dv);
        if (dMax <= 1e-6) {
          dInner = SdfRes(rIn, vec2(0.70710678, -0.70710678));
        } else {
          float sum = safePow(du / dMax, n) + safePow(dv / dMax, n);
          float lp = dMax * pow(max(1e-12, sum), 1.0 / n);
          float gx = safePow(du / lp, n - 1.0);
          float gy = -safePow(dv / lp, n - 1.0);
          float gradLen = length(vec2(gx, gy));
          float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
          dInner = SdfRes((rIn - lp) * invGrad, vec2(gx * invGrad, gy * invGrad));
        }
      }
    } else if (u > cu && v >= cv) {
      dInner = SdfRes(notchH - v, vec2(0.0, -1.0));
    } else if (u <= cu && v < cv) {
      dInner = SdfRes(u - armW, vec2(1.0, 0.0));
    } else {
      float duWall = u - armW;
      float dvWall = notchH - v;
      if (duWall <= dvWall) {
        dInner = SdfRes(duWall, vec2(1.0, 0.0));
      } else {
        dInner = SdfRes(dvWall, vec2(0.0, -1.0));
      }
    }

    if (allOpen) {
      canonical = dInner;
    } else {
      vec4 cOe = vec4(
        uShapeFlip.y > 0.5 ? uOpenEdges.z : uOpenEdges.x,
        uShapeFlip.x > 0.5 ? uOpenEdges.w : uOpenEdges.y,
        uShapeFlip.y > 0.5 ? uOpenEdges.x : uOpenEdges.z,
        uShapeFlip.x > 0.5 ? uOpenEdges.y : uOpenEdges.w
      );
      SdfRes dOuter = evalOpenRectSdf(vec2(u, v), size, armCornerSpan, n, cOe);
      canonical = blendInteriorIntersection(dOuter, dInner);
    }
  } else if (rIn > 0.25 && u <= cu && v >= cv) {
    SdfRes dOuterLB = evalSquircleSdf(vec2(u, v + size.y), size * 2.0, armCornerSpan, n);
    float du = max(0.0, cu - u);
    float dv = max(0.0, v - cv);
    SdfRes dFillet;
    if (n <= 2.001) {
      float len = length(vec2(du, dv));
      if (len <= 1e-6) {
        dFillet = SdfRes(rIn, vec2(0.70710678, -0.70710678));
      } else {
        dFillet = SdfRes(rIn - len, vec2(du / len, -dv / len));
      }
    } else {
      float dMax = max(du, dv);
      if (dMax <= 1e-6) {
        dFillet = SdfRes(rIn, vec2(0.70710678, -0.70710678));
      } else {
        float sum = safePow(du / dMax, n) + safePow(dv / dMax, n);
        float lp = dMax * pow(max(1e-12, sum), 1.0 / n);
        float gx = safePow(du / lp, n - 1.0);
        float gy = -safePow(dv / lp, n - 1.0);
        float gradLen = length(vec2(gx, gy));
        float invGrad = gradLen > 1e-6 ? 1.0 / gradLen : 1.0;
        dFillet = SdfRes((rIn - lp) * invGrad, vec2(gx * invGrad, gy * invGrad));
      }
    }
    canonical = blendInteriorIntersection(dOuterLB, dFillet);
  } else {
    SdfRes dVert = evalSquircleSdf(vec2(u, v), vec2(max(1.0, armW), size.y), armCornerSpan, n);
    SdfRes dHoriz = evalSquircleSdf(vec2(u, v - notchH), vec2(size.x, max(1.0, armH)), armCornerSpan, n);
    if (dVert.dist <= dHoriz.dist) {
      canonical = dVert;
    } else {
      canonical = dHoriz;
    }
  }

  vec2 outN = vec2(
    uShapeFlip.x > 0.5 ? -canonical.n.x : canonical.n.x,
    uShapeFlip.y > 0.5 ? -canonical.n.y : canonical.n.y
  );
  return SdfRes(canonical.dist, outN);
}`;

export const GLSL_EVAL_HEXAGON_SDF = `SdfRes evalHexagonSdf(vec2 p) {
  vec2 center = uShapeParams0.xy;
  float inradius = uShapeParams0.z;
  float r = uShapeParams0.w;
  bool swapXY = uShapeParams1.x > 0.5;

  vec2 rawD = p - center;
  vec2 d = swapXY ? rawD.yx : rawD;
  vec2 s = vec2(d.x < 0.0 ? -1.0 : 1.0, d.y < 0.0 ? -1.0 : 1.0);
  vec2 q = abs(d);

  const vec2 k = vec2(-0.866025404, 0.5);
  const float invSqrt3 = 0.577350269;
  float dotK = dot(k, q);
  bool reflected = dotK < 0.0;
  if (reflected) {
    q -= 2.0 * dotK * k;
  }

  float rEff = max(0.5, inradius - r);
  float halfEdge = rEff * invSqrt3;
  vec2 seg = vec2(q.x - clamp(q.x, -halfEdge, halfEdge), q.y - rEff);

  float dist;
  vec2 fn = vec2(0.0, 1.0);
  if (seg.y <= 0.0 && abs(seg.x) <= 1e-5) {
    dist = seg.y - r;
  } else {
    float len = length(seg);
    if (len > 1e-5) {
      float signFlip = seg.y < 0.0 ? -1.0 : 1.0;
      dist = len * signFlip - r;
      fn = (seg / len) * signFlip;
    } else {
      dist = -r;
    }
  }

  if (reflected) {
    fn -= 2.0 * dot(k, fn) * k;
  }
  vec2 u = s * fn;
  return SdfRes(dist, swapXY ? u.yx : u);
}`;

export const GLSL_EVAL_SHAPE_AND_DEPTH = `SdfRes evalCurrentShapeSdf(vec2 localPos, vec2 localSize) {
  SdfRes outRes = SdfRes(0.0, vec2(0.0, 1.0));
  if (uShapeKind == 1) {
    outRes = evalHollowRectSdf(localPos, localSize);
  } else if (uShapeKind == 2) {
    outRes = evalLPanelSdf(localPos, localSize);
  } else if (uShapeKind == 4) {
    outRes = evalHexagonSdf(localPos);
  } else {
    outRes = evalOpenRectSdf(
      localPos,
      localSize,
      uShapeParams1.x,
      uShapeParams1.z,
      uOpenEdges
    );
  }
  return outRes;
}

float evalSignedDepth(vec2 localPos, vec2 localSize) {
  SdfRes res = evalCurrentShapeSdf(localPos, localSize);
  float d = -res.dist;
  if (uExcludeCount > 0 && d > -6.0) {
    for (int i = 0; i < 4; i++) {
      if (i >= uExcludeCount) break;
      vec4 ex = uExcludeRects[i];
      vec2 exSize = max(vec2(1.0), ex.zw);
      float exSpan = min(max(0.0, uExcludeRadii[i]), min(exSize.x, exSize.y) * 0.5);
      SdfRes dEx = evalSquircleSdf(localPos - ex.xy, exSize, exSpan, 2.0);
      if (dEx.dist < d) {
        d = dEx.dist;
      }
    }
  }
  return d;
}`;

export const GLSL_RIM_HAIRLINE_AND_OUTER_HALO = `float evalRimHairlineAt(float d, float peakD, float sigOut, float sigIn) {
  float rimSig = d < peakD ? sigOut : sigIn;
  float ratio = (d - peakD) / rimSig;
  return exp(-0.5 * ratio * ratio);
}

float evalOuterMicroHaloAt(float d, float cov) {
  if (d >= 1.5 || d <= -5.6) {
    return 0.0;
  }
  float outDist = max(0.0, -d);
  float fadeEnd = smoothstep(-5.5, -2.4, d);
  return (1.0 - cov) * exp(-outDist / 1.95) * fadeEnd * 0.34;
}`;

/**
 * Generates the single-source 4x Rotated Grid Analytic Supersampling (RGSS4) silhouette block
 * used inside `main()` of both fragment shaders (screen-space derivatives `dpx`, `dpy`, `fw`
 * are evaluated in uniform control flow prior to invoking this block).
 */
export function buildGlslRgss4Body(options: {
  peakDVar: string;
  sigOutVar: string;
  sigInVar: string;
  rimHairlineVar: string;
  outerHaloVar: string;
  outerHaloCondition?: string;
}): string {
  const { peakDVar, sigOutVar, sigInVar, rimHairlineVar, outerHaloVar, outerHaloCondition } =
    options;
  const outerLines = `float o0 = evalOuterMicroHaloAt(d0, c0);
    float o1 = evalOuterMicroHaloAt(d1, c1);
    float o2 = evalOuterMicroHaloAt(d2, c2);
    float o3 = evalOuterMicroHaloAt(d3, c3);
    ${outerHaloVar} = 0.25 * (o0 + o1 + o2 + o3) * edgeMask;`;
  const outerBlock = outerHaloCondition
    ? `if (${outerHaloCondition}) {
      ${outerLines}
    }`
    : outerLines;

  return `float aaSub = clamp(max(0.45, fw * 0.42), 0.45, 0.95);
    float d0 = evalSignedDepth(localPos + dpx * 0.125 + dpy * 0.375, localSize);
    float d1 = evalSignedDepth(localPos - dpx * 0.125 - dpy * 0.375, localSize);
    float d2 = evalSignedDepth(localPos + dpx * 0.375 - dpy * 0.125, localSize);
    float d3 = evalSignedDepth(localPos - dpx * 0.375 + dpy * 0.125, localSize);

    float c0 = smoothstep(-aaSub, aaSub, d0);
    float c1 = smoothstep(-aaSub, aaSub, d1);
    float c2 = smoothstep(-aaSub, aaSub, d2);
    float c3 = smoothstep(-aaSub, aaSub, d3);
    cleanMask = 0.25 * (c0 + c1 + c2 + c3);

    float h0 = evalRimHairlineAt(d0, ${peakDVar}, ${sigOutVar}, ${sigInVar}) * c0;
    float h1 = evalRimHairlineAt(d1, ${peakDVar}, ${sigOutVar}, ${sigInVar}) * c1;
    float h2 = evalRimHairlineAt(d2, ${peakDVar}, ${sigOutVar}, ${sigInVar}) * c2;
    float h3 = evalRimHairlineAt(d3, ${peakDVar}, ${sigOutVar}, ${sigInVar}) * c3;
    ${rimHairlineVar} = 0.25 * (h0 + h1 + h2 + h3) * edgeMask;

    ${outerBlock}`;
}

/**
 * Static spatial Triangular-PDF Interleaved Gradient Noise (`[-1, 1]`, 0 inter-frame flicker)
 * eliminating 8-bit concentric banding across low-intensity radial glows & glass frost.
 */
export const GLSL_TPDF_NOISE = `float evalTpdfUnitNoise(vec2 fragCoord) {
  float ign1 = fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
  float ign2 = fract(52.9829189 * fract(dot(fragCoord + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  return ign1 + ign2 - 1.0;
}`;

export const GLSL_TPDF_DITHER_SCALE = `(${glslFloat(POINT_LIGHT_OPTICS_CONSTANTS.tpdfDitherLsb)} / 255.0)`;
export const GLSL_MAX_RANGE_SCALE = glslFloat(POINT_LIGHT_OPTICS_CONSTANTS.maxRangeScale);

/**
 * Single-Source bevel chamfer sheen profile shared by `GlassPointLightEngine` and
 * `GpuGlassCompositor`.
 */
export const GLSL_EVAL_CHAMFER_SHEEN = `float evalChamferSheen(float glassDepth, float bevelWidth, bool nearExclude) {
  float chamferDecay = max(${glslFloat(POINT_LIGHT_OPTICS_CONSTANTS.chamferDecayMinPx)}, bevelWidth * ${glslFloat(POINT_LIGHT_OPTICS_CONSTANTS.chamferDecayScale)});
  return (!nearExclude && glassDepth >= -1.5 && bevelWidth > 0.1)
    ? exp(-max(0.0, glassDepth) / chamferDecay)
    : 0.0;
}`;

/**
 * Single-Source Plane-3 3D Virtual Point-Light collimation, corner wrap, overhead crest,
 * opposing dipole, 2D angular-convolved LUT lookup, additive soft-cap, and orthogonal rim
 * contrast dimming shared 1:1 between `GlassPointLightEngine` and `GpuGlassCompositor`.
 */
export const GLSL_POINT_LIGHT_SHADING = `struct PointLightField {
  float intEnv;
  float rimDrive;
  float rimEnergyIn;
  float ndotl;
  float dn;
  float rimFacing;
  vec3 lightColor;
};

PointLightField evalPointLightField(
  vec2 toLight2D,
  float dist2D,
  vec2 Nout,
  float cleanMask,
  float edgeMask,
  float rimHairline,
  float chamferSheen,
  float rimWidthParam
) {
  float dist3D = sqrt(dist2D * dist2D + uLightZ * uLightZ);
  float rEff = max(0.0, dist3D - uLightZ * 0.55);

  // 1. Silky volumetric frosted interior radiance
  float uInt = clamp(1.0 - rEff / max(1.0, uLightRadius * 0.78), 0.0, 1.0);
  float intEnv = pow(uInt, 2.65) * uFrostedScatter;

  // 2. Unified shape- & size-invariant local (dn, dt) 3D-elevated collimation
  float dn = dot(toLight2D, Nout);
  float dt = length(toLight2D - dn * Nout);
  float colLever = uCollimation * uLightZ * 0.85;
  float outRamp = dn > 0.0 ? (dn / (dn + 8.0)) : 0.0;
  float effDnOut = dn + colLever * outRamp;
  float effLenOut = length(vec2(effDnOut, dt));
  float ndotl = effLenOut > 1e-4 ? (effDnOut / effLenOut) : 0.0;

  // 3. Sub-pixel AA inner hairline profile + chamfer sheen (already pre-weighted by cleanMask)
  float rimProfileIn =
    rimHairline +
    chamferSheen * cleanMask * edgeMask * 0.075 * clamp(rimWidthParam / 2.2, 0.35, 1.35);

  float ndotlLocal = dist2D > 1e-4 ? (dn / dist2D) : 0.0;
  float inDist = max(0.0, -dn);
  float effDnIn = inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * exp(-inDist / 38.0);
  float effLenIn = length(vec2(effDnIn, dt));
  float ndotlIn = effLenIn > 1e-4 ? (effDnIn / effLenIn) : 0.0;

  // Smooth corner wrap controlled by roughness
  float rClamp = clamp(uRoughness, 0.04, 0.85);
  float wrap = mix(0.02, 0.30, rClamp);
  float wrapExp = mix(2.15, 1.05, rClamp);
  float rimFacingOut = pow(clamp((ndotl + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
  float rimFacingIn = pow(clamp((ndotlIn + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);
  float rimInTerm = rimFacingIn * 0.52 * uLightInside;

  float sigN = dn < 0.0 ? mix(8.0, max(10.0, uLightZ * 0.20), uLightInside) : max(12.0, uLightZ * 0.16);
  float sigT = max(16.0, mix(uLightZ * 0.22, uLightZ * 0.55, clamp(uCollimation / 0.8, 0.0, 1.0)));
  float rn = dn / sigN;
  float rt = dt / sigT;
  float rimCrest = exp(-0.5 * (rn * rn + rt * rt)) * mix(0.92, 0.52, uLightInside);
  float rimFacing = max(max(rimFacingOut, rimInTerm), rimCrest);

  float uRim = clamp(1.0 - rEff / max(1.0, uLightRadius * 1.28), 0.0, 1.0);
  float rimDist = pow(uRim, 1.20);

  // Faint opposing-edge dipole reflection (+2.5% physical glass internal bounce when cursor is outside)
  float rimOpp =
    pow(max(0.0, -ndotlLocal), 2.5) *
    0.025 *
    (1.0 - uLightInside) *
    clamp(1.0 - dist2D / max(1.0, uLightRadius * ${GLSL_MAX_RANGE_SCALE}), 0.0, 1.0);

  float rimDrive =
    (rimFacing * rimDist * 0.56 * uBevelSpecular + rimOpp * min(1.0, uBevelSpecular)) *
    uIntensity;
  float rimEnergyIn = rimProfileIn * rimDrive;

  // 2D angular-convolved LUT lookup (eliminates polar atan() pinwheel singularity at dist2D -> 0)
  float angle = atan(-toLight2D.y, -toLight2D.x) - uSectorRotRad;
  float lutU = fract(angle * 0.15915494309);
  float zCore = max(16.0, uLightZ * 1.15);
  float sinElev = dist2D / sqrt(dist2D * dist2D + zCore * zCore);
  float lutV = mix(0.5 / 16.0, 15.5 / 16.0, pow(sinElev, 0.92));
  vec3 lightColor = texture(uLutTex, vec2(lutU, lutV)).rgb;

  return PointLightField(
    intEnv,
    rimDrive,
    rimEnergyIn,
    ndotl,
    dn,
    rimFacing,
    lightColor
  );
}

vec3 evalPointLightAdditiveRgb(
  vec3 lightColor,
  float rimEnergyIn,
  float rimEnergyOut,
  float intEnv,
  float cleanMask,
  float rimCoreScale,
  float interiorScale,
  float tpdfUnit
) {
  vec3 rimTint = mix(lightColor, vec3(1.0, 0.996, 0.985), 0.24);
  vec3 addRaw =
    rimTint * (rimEnergyIn * rimCoreScale) +
    lightColor * (rimEnergyOut * 0.85) +
    lightColor * (intEnv * interiorScale * uIntensity * cleanMask);
  float addPeak = max(addRaw.r, max(addRaw.g, addRaw.b));
  float addCap = 0.98;
  float addScale = addPeak > 1e-4 ? (1.0 / sqrt(1.0 + (addPeak * addPeak) / (addCap * addCap))) : 1.0;
  float addGate = step(0.001, addPeak);
  return clamp(addRaw * addScale + vec3(tpdfUnit * ${GLSL_TPDF_DITHER_SCALE} * addGate), 0.0, 1.0);
}

float evalPointLightRimDim(
  PointLightField pl,
  float dist2D,
  float rimHairline,
  float orthogonalDim
) {
  float dn = pl.dn;
  float rimFacing = pl.rimFacing;
  float orthRatio = pl.ndotl / 0.34;
  float orthBell =
    exp(-0.5 * (orthRatio * orthRatio)) *
    (1.0 - clamp(rimFacing * 2.2, 0.0, 1.0)) *
    (1.0 - smoothstep(0.0, 12.0, dn)) *
    (1.0 - uLightInside * 0.75);
  float uOrth = clamp(1.0 - dist2D / max(1.0, uLightRadius * ${GLSL_MAX_RANGE_SCALE}), 0.0, 1.0);
  return rimHairline * orthBell * pow(uOrth, 0.85) * orthogonalDim * clamp(uIntensity, 0.0, 1.4);
}`;

// ============================================================================
// OPTICAL TRANSPORT GLSL COUPLED TO `OPTICAL_TRANSPORT_CONSTANTS` (ZERO DRIFT)
// ============================================================================

const OT = OPTICAL_TRANSPORT_CONSTANTS;

export const GLSL_APPLY_BEER_LAMBERT_GLASS_TINT = `vec3 applyBeerLambertGlassTint(
  vec3 bg,
  vec3 tintCol,
  float opacity,
  float depthScale,
  float scatterFloor
) {
  float tau = clamp(opacity, 0.0, 1.0) * clamp(depthScale, 0.0, 2.0);
  if (tau <= ${glslFloat(OT.beerLambertTauEps)}) {
    return bg;
  }
  vec3 safeTint = clamp(tintCol, vec3(${glslFloat(OT.beerLambertLogFloor)}), vec3(1.0));
  vec3 sigma = -log(safeTint);
  vec3 atten = exp(-sigma * (tau * ${glslFloat(OT.beerLambertAbsorptionGain)}));
  vec3 transmitted = bg * atten;
  float scatterEnv = (1.0 - exp(-tau * ${glslFloat(OT.beerLambertScatterRate)})) * clamp(scatterFloor, 0.0, 1.0);
  vec3 beerCol = clamp(transmitted + tintCol * scatterEnv, 0.0, 1.0);
  float cMax = max(tintCol.r, max(tintCol.g, tintCol.b));
  float cMin = min(tintCol.r, min(tintCol.g, tintCol.b));
  float chroma = cMax - cMin;
  float lum = dot(tintCol, vec3(${glslFloat(OT.beerLambertLumaR)}, ${glslFloat(OT.beerLambertLumaG)}, ${glslFloat(OT.beerLambertLumaB)}));
  float whiteLift = (1.0 - clamp(chroma * ${glslFloat(OT.beerLambertChromaScale)}, 0.0, 1.0)) * smoothstep(${glslFloat(OT.beerLambertWhiteLiftEdge0)}, ${glslFloat(OT.beerLambertWhiteLiftEdge1)}, lum);
  vec3 linearCol = mix(bg, tintCol, clamp(tau, 0.0, 1.0));
  return clamp(mix(beerCol, linearCol, whiteLift * ${glslFloat(OT.beerLambertWhiteLiftMix)}), 0.0, 1.0);
}`;

export const GLSL_BEVEL_REFRACT_CONE_LINES = `float u = depth <= 0.0 ? 0.0 : clamp(depth / uBevelWidth, 0.0, 1.0);
      float uEff = u <= ${glslFloat(OT.bevelRefractFlatU)} ? 0.0 : (u - ${glslFloat(OT.bevelRefractFlatU)}) / ${glslFloat(OT.bevelRefractSpanU)};
      float wRefract = exp(-${glslFloat(OT.bevelRefractExpK)} * uEff) * (1.0 - uEff * uEff);
      float bevelMask = u > 0.75 ? (1.0 - smoothstep(0.75, 1.0, u)) : 1.0;
      float coneClarity = (1.0 - smoothstep(0.0, ${glslFloat(OT.bevelConeTaperEndU)}, u)) * wRefract * ${glslFloat(OT.bevelConeMaxClarity)};`;

export const GLSL_BEVEL_SLAB_THICKNESS_EXPR =
  `${glslFloat(OT.bevelSlabMinThickness)} + ${glslFloat(OT.bevelSlabDeltaThickness)} * smoothstep(0.0, 1.0, clamp(max(0.0, depth) / uBevelWidth, 0.0, 1.0))`;

export const GLSL_BEER_LAMBERT_TINT_SCATTER_FLOOR = glslFloat(OT.beerLambertTintScatterFloor);
export const GLSL_BEER_LAMBERT_WASH_SCATTER_FLOOR = glslFloat(OT.beerLambertWashScatterFloor);
