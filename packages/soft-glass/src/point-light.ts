import {
  DEFAULT_POINT_LIGHT_CONFIG,
  POINT_LIGHT_PRESETS,
  clonePointLightConfig,
  isPointLightPresetName,
  mergePointLightConfig,
  type PointLightColorStop,
  type PointLightEngineOptions,
  type PointLightOccluderRect,
  type PointLightPresetName,
  type PointLightStats,
  type SoftGlassExcludeRect,
  type SoftGlassPointLightConfig,
  type SoftGlassPointLightLayer,
  type SoftGlassShape,
} from './types';
import {
  computeEffectiveBevelWidth,
  computeSquircleCornerSpan,
  evaluateShapeSdf,
  evaluateSquircleSdf,
  getPointLightNormalBuffer,
  resolveHexagonGeometry,
  resolveHollowGeometry,
  resolveLPanelGeometry,
  resolveOpenEdges,
  serializeExcludeRectsKey,
  serializeShapeKey,
} from './sdf-maps';

export const DEFAULT_POINT_LIGHT_DODGE_Z_INDEX = 2147483009;
export const DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX = 2147483010;
export const DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX = -1;
export const DEFAULT_POINT_LIGHT_LOCAL_UNDERLAY_Z_INDEX = -1;

const MAX_ANALYTICAL_EXCLUDE_RECTS = 4;
const MAX_TRANSITION_TRACK_MS = 900;
const OUTER_HALO_PAD = 6;
const MAX_LOCAL_GL_DIM = 4096;

const TRACKED_TRANSITION_EXACT_PROPS = new Set([
  'all',
  'width',
  'height',
  'left',
  'right',
  'top',
  'bottom',
  'margin',
  'padding',
  'inset',
  'transform',
  '-webkit-transform',
  'opacity',
  'visibility',
  'flex',
  'grid',
  'translate',
  'scale',
]);

function isTrackedTransitionProperty(propertyName: string | undefined): boolean {
  if (propertyName === undefined) {
    return true;
  }
  const prop = propertyName.trim().toLowerCase();
  if (!prop) {
    return false;
  }
  if (TRACKED_TRANSITION_EXACT_PROPS.has(prop)) {
    return true;
  }
  return (
    prop.startsWith('margin-') ||
    prop.startsWith('padding-') ||
    prop.startsWith('inset-') ||
    prop.startsWith('flex-') ||
    prop.startsWith('grid-') ||
    prop.startsWith('min-') ||
    prop.startsWith('max-')
  );
}

export interface PointLightSurfaceDescriptor {
  element: HTMLElement;
  enabled: boolean;
  pointLightLayer?: SoftGlassPointLightLayer;
  culledByViewport: boolean;
  localWidth: number;
  localHeight: number;
  quantizedWidth: number;
  quantizedHeight: number;
  cornerRadius: number;
  squircleExponent: number;
  bevelWidth: number;
  shape?: SoftGlassShape;
  excludeRects?: SoftGlassExcludeRect[];
}

interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface StackingPathEntry {
  el: Element;
  z: number;
}

interface ClipAncestorEntry {
  element: HTMLElement;
  clipX: boolean;
  clipY: boolean;
}

interface SurfaceTextureEntry {
  texture: WebGLTexture;
  normalKey: string;
}

interface ManagedLightSurface {
  readonly element: HTMLElement;
  descriptor: PointLightSurfaceDescriptor;
  normalKey: string;
  sdfRangePx: number;
  zeroLevel: number;
  ancestorsDirty: boolean;
  geometryDirty: boolean;
  clipAncestors: ClipAncestorEntry[];
  stackingPath: StackingPathEntry[];
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  layoutWidth: number;
  layoutHeight: number;
  clipLeft: number;
  clipTop: number;
  clipRight: number;
  clipBottom: number;
  ancClipLeft: number;
  ancClipTop: number;
  ancClipRight: number;
  ancClipBottom: number;
  ancestorOpacity: number;
  effectiveOpacity: number;
  shadowRoot: ShadowRoot | null;
  localCanvas: HTMLCanvasElement | null;
  localCtx2d: CanvasRenderingContext2D | null;
  localCleared: boolean;
  localVisible: boolean;
}

interface UniformLocations {
  uNormalTex: WebGLUniformLocation | null;
  uLutTex: WebGLUniformLocation | null;
  uQuadRect: WebGLUniformLocation | null;
  uQuadPad: WebGLUniformLocation | null;
  uViewportSize: WebGLUniformLocation | null;
  uLightPos: WebGLUniformLocation | null;
  uLightZ: WebGLUniformLocation | null;
  uLightRadius: WebGLUniformLocation | null;
  uIntensity: WebGLUniformLocation | null;
  uBevelSpecular: WebGLUniformLocation | null;
  uRoughness: WebGLUniformLocation | null;
  uFrostedScatter: WebGLUniformLocation | null;
  uRimWidth: WebGLUniformLocation | null;
  uCollimation: WebGLUniformLocation | null;
  uLightInside: WebGLUniformLocation | null;
  uOrthogonalDim: WebGLUniformLocation | null;
  uVolumetricDodge: WebGLUniformLocation | null;
  uSdfRangePx: WebGLUniformLocation | null;
  uZeroLevel: WebGLUniformLocation | null;
  uSectorRotRad: WebGLUniformLocation | null;
  uRenderRole: WebGLUniformLocation | null;
  uShapeKind: WebGLUniformLocation | null;
  uShapeParams0: WebGLUniformLocation | null;
  uShapeParams1: WebGLUniformLocation | null;
  uShapeFlip: WebGLUniformLocation | null;
  uOpenEdges: WebGLUniformLocation | null;
  uExcludeCount: WebGLUniformLocation | null;
  uExcludeRects: WebGLUniformLocation | null;
  uExcludeRadii: WebGLUniformLocation | null;
}

interface WebGL2LayerState {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  quadBuffer: WebGLBuffer;
  lutTexture: WebGLTexture;
  uniforms: UniformLocations;
  surfaceTextures: Map<HTMLElement, SurfaceTextureEntry>;
  lutDirty: boolean;
  cleared: boolean;
}

const LUT_WIDTH = 256;
const LUT_HEIGHT = 16;
const MAX_OVERLAY_DPR = 1.5;

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 aUv;
out vec2 vCssUv;
out vec2 vWorldPos;

uniform vec4 uQuadRect;
uniform vec2 uViewportSize;
uniform float uQuadPad;

void main() {
  vec2 pad = vec2(uQuadPad);
  vec2 drawOrigin = uQuadRect.xy - pad;
  vec2 drawSize = uQuadRect.zw + pad * 2.0;
  vec2 worldPos = drawOrigin + aUv * drawSize;
  vec2 ndc = vec2(
    (worldPos.x / max(1.0, uViewportSize.x)) * 2.0 - 1.0,
    1.0 - (worldPos.y / max(1.0, uViewportSize.y)) * 2.0
  );
  vCssUv = (worldPos - uQuadRect.xy) / max(vec2(1.0), uQuadRect.zw);
  vWorldPos = worldPos;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

/**
 * Soft Glass Virtual Point Light Shader (Valve-SDF Hairline Rim +
 * Analytical Non-Convex CSG SDF for 4K Alias-Free `l-panel` & `hollow-rect` +
 * Collimated Corner Wrap + Color-Dodge Volumetric Interior Glow + Orthogonal Rim Dim):
 *
 * uRenderRole:
 * - 0 (normal canvas):           razor-sharp hairline specular rim + neutral white scatter floor
 *                                in RGB (additive) & orthogonal rim contrast attenuation in Alpha.
 * - 1 (dodge canvas):            vibrant self-illuminating glass interior volumetric scatter &
 *                                color-preserving rim halo for CSS mix-blend-mode: color-dodge.
 * - 2 (normal canvas occlusion): upper-card SDF occlusion pass suppressing lower-card highlights.
 * - 3 (local-underlay canvas):   single-pass premultiplied hardware-additive rim + outward micro-bloom
 *                                + pure-chroma interior radiance & orthogonal rim dim, mounted behind
 *                                UI text/icons at z-index: -1 with mix-blend-mode: normal.
 *
 * uShapeKind:
 * - 0: Valve-SDF RGBA8 texture fallback (shapes with > 4 excludeRects)
 * - 1: Analytical `hollow-rect` evaluated directly at native CSS pixel coordinates
 * - 2: Analytical `l-panel` evaluated directly at native CSS pixel coordinates (with optional uOpenEdges)
 * - 3: Analytical `rect` / squircle evaluated directly at native CSS pixel coordinates (zero corner spike, optional uOpenEdges)
 * - 4: Analytical `hexagon` (flat-top or pointy-top regular hexagon with rounded vertices)
 */
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vCssUv;
in vec2 vWorldPos;
out vec4 outColor;

uniform sampler2D uNormalTex;
uniform sampler2D uLutTex;
uniform vec4 uQuadRect;
uniform vec2 uLightPos;
uniform float uLightZ;
uniform float uLightRadius;
uniform float uIntensity;
uniform float uBevelSpecular;
uniform float uRoughness;
uniform float uFrostedScatter;
uniform float uRimWidth;
uniform float uCollimation;
uniform float uLightInside;
uniform float uOrthogonalDim;
uniform float uVolumetricDodge;
uniform float uSdfRangePx;
uniform float uZeroLevel;
uniform float uSectorRotRad;
uniform int uRenderRole;

uniform int uShapeKind;
uniform vec4 uShapeParams0;
uniform vec4 uShapeParams1;
uniform vec2 uShapeFlip;
uniform vec4 uOpenEdges;
uniform int uExcludeCount;
uniform vec4 uExcludeRects[4];
uniform float uExcludeRadii[4];

struct SdfRes {
  float dist;
  vec2 n;
};

float safePow(float x, float e) {
  return x <= 1e-7 ? 0.0 : pow(x, e);
}

SdfRes evalSquircleSdf(vec2 p, vec2 size, float cornerSpan, float nExp) {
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
}

SdfRes evalLPanelSdf(vec2 p, vec2 size) {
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
    SdfRes dOuterLB = evalSquircleSdf(
      vec2(u, v + size.y),
      size * 2.0,
      armCornerSpan,
      n
    );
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
    SdfRes dVert = evalSquircleSdf(vec2(u, v), vec2(armW, size.y), armCornerSpan, n);
    SdfRes dHoriz = evalSquircleSdf(vec2(u, v - notchH), vec2(size.x, armH), armCornerSpan, n);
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
}

SdfRes evalHexagonSdf(vec2 p) {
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
}

float evalAnalyticalSignedDepth(vec2 localPos, vec2 localSize) {
  SdfRes res;
  if (uShapeKind == 1) {
    res = evalHollowRectSdf(localPos, localSize);
  } else if (uShapeKind == 2) {
    res = evalLPanelSdf(localPos, localSize);
  } else if (uShapeKind == 4) {
    res = evalHexagonSdf(localPos);
  } else {
    res = evalOpenRectSdf(
      localPos,
      localSize,
      uShapeParams1.x,
      uShapeParams1.z,
      uOpenEdges
    );
  }
  float d = -res.dist;
  if (uExcludeCount > 0 && d > -6.0) {
    for (int i = 0; i < 4; i++) {
      if (i >= uExcludeCount) {
        break;
      }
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
}

float evalRimHairlineAt(float d, float peakD, float sigOut, float sigIn) {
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
}

vec3 evalBackLitRefractedCaustic(
  float depth,
  float cleanMask,
  float edgeMask,
  float dn,
  float dt,
  float dist2D,
  float lightZ,
  float lightRadius,
  float roughness,
  float bevelSpecular,
  float intensity,
  float lightInside,
  vec3 lightColor
) {
  if (depth >= 0.0 || depth <= -5.5 || edgeMask <= 0.5 || cleanMask >= 0.999 || dn >= -0.5) {
    return vec3(0.0);
  }
  float outDist = -depth;
  float inDist = -dn;
  float safeZ = max(1.0, lightZ);
  float sinTheta = inDist / sqrt(inDist * inDist + dt * dt + safeZ * safeZ);
  float dFocus = clamp(0.75 + 3.6 * sinTheta, 0.75, 3.15);
  float disp = 0.38 * smoothstep(0.05, 0.55, sinTheta);
  float sigC = mix(0.78, 1.32, clamp(roughness, 0.04, 0.85));
  float fadeEnd = smoothstep(-5.5, -2.5, depth);

  float dR = (outDist - (dFocus + disp)) / sigC;
  float dG = (outDist - dFocus) / sigC;
  float dB = (outDist - max(0.35, dFocus - disp)) / sigC;
  vec3 profile =
    vec3(exp(-0.5 * dR * dR), exp(-0.5 * dG * dG), exp(-0.5 * dB * dB)) *
    (1.0 - cleanMask) *
    fadeEnd *
    edgeMask;

  float backAlign = pow(clamp(inDist / max(1.0, dist2D), 0.0, 1.0), 1.65);
  float distFalloff = pow(clamp(1.0 - dist2D / max(1.0, lightRadius * 1.15), 0.0, 1.0), 1.55);
  float insideGate = mix(0.42, 1.0, clamp(lightInside, 0.0, 1.0));
  float pathFocus = (1.0 - exp(-inDist / 14.0)) * exp(-inDist / 185.0);
  float gain =
    backAlign *
    distFalloff *
    pathFocus *
    insideGate *
    0.46 *
    min(1.6, max(0.0, bevelSpecular)) *
    max(0.0, intensity);

  vec3 tint = mix(lightColor, vec3(1.0, 0.995, 0.985), 0.18);
  return tint * profile * gain;
}

void main() {
  float depth;
  vec2 Nout;
  float edgeMask;
  float chamferSheen;
  vec2 localSize = max(vec2(1.0), uQuadRect.zw);
  vec2 localPos = vCssUv * localSize;

  if (uShapeKind == 0) {
    vec4 sampleN = texture(uNormalTex, clamp(vCssUv, vec2(0.0), vec2(1.0)));
    depth = (sampleN.a - uZeroLevel) * (2.0 * uSdfRangePx);
    vec2 n2d = (sampleN.rg * 255.0 - 127.5) / 127.5;
    float nLen = length(n2d);
    // edgeMask suppresses any spurious rim on interior excludeRect cutouts (where nLen == 0)
    edgeMask = smoothstep(0.25, 0.75, nLen);
    Nout = nLen > 0.05 ? (n2d / nLen) : vec2(0.0);
    chamferSheen = sampleN.b;
  } else {
    SdfRes res;
    if (uShapeKind == 1) {
      res = evalHollowRectSdf(localPos, localSize);
    } else if (uShapeKind == 2) {
      res = evalLPanelSdf(localPos, localSize);
    } else if (uShapeKind == 4) {
      res = evalHexagonSdf(localPos);
    } else {
      res = evalOpenRectSdf(
        localPos,
        localSize,
        uShapeParams1.x,
        uShapeParams1.z,
        uOpenEdges
      );
    }

    float glassDepth = -res.dist;
    depth = glassDepth;
    bool nearExclude = false;

    if (uExcludeCount > 0 && glassDepth > -6.0) {
      for (int i = 0; i < 4; i++) {
        if (i >= uExcludeCount) {
          break;
        }
        vec4 ex = uExcludeRects[i];
        vec2 exSize = max(vec2(1.0), ex.zw);
        float exSpan = min(max(0.0, uExcludeRadii[i]), min(exSize.x, exSize.y) * 0.5);
        SdfRes dEx = evalSquircleSdf(localPos - ex.xy, exSize, exSpan, 2.0);
        if (dEx.dist < depth) {
          depth = dEx.dist;
        }
        if (dEx.dist < 2.0) {
          nearExclude = true;
        }
      }
    }

    float nLen = length(res.n);
    Nout = (!nearExclude && nLen > 1e-4) ? (res.n / nLen) : vec2(0.0);
    edgeMask = (!nearExclude && nLen > 1e-4) ? 1.0 : 0.0;
    float bevel = uShapeParams1.w;
    float chamferDecay = max(4.0, bevel * 0.42);
    chamferSheen = (!nearExclude && glassDepth >= -1.5 && bevel > 0.1)
      ? exp(-max(0.0, glassDepth) / chamferDecay)
      : 0.0;
  }

  // Compute screen-space derivatives in uniform control flow BEFORE any early return
  vec2 dpx = dFdx(localPos);
  vec2 dpy = dFdy(localPos);
  float fw = fwidth(depth);
  float aaHalf = clamp(max(0.60, fw * 0.55), 0.60, 1.35);

  float peakD = 0.85;
  float sigOut = max(0.65, uRimWidth * 0.42);
  float sigIn = max(0.85, uRimWidth * 0.62);

  float cleanMask;
  float rimHairline;
  float rimOuterHalo = 0.0;

  if (uShapeKind != 0 && abs(depth) < 3.0) {
    // 4x Rotated Grid Analytic Supersampling (RGSS) strictly within +/-3px of the silhouette:
    // eliminates 1x-DPR 45-deg corner stair-steps with zero blur and zero interior cost.
    float aaSub = clamp(max(0.45, fw * 0.42), 0.45, 0.95);
    float d0 = evalAnalyticalSignedDepth(localPos + dpx * 0.125 + dpy * 0.375, localSize);
    float d1 = evalAnalyticalSignedDepth(localPos - dpx * 0.125 - dpy * 0.375, localSize);
    float d2 = evalAnalyticalSignedDepth(localPos + dpx * 0.375 - dpy * 0.125, localSize);
    float d3 = evalAnalyticalSignedDepth(localPos - dpx * 0.375 + dpy * 0.125, localSize);

    float c0 = smoothstep(-aaSub, aaSub, d0);
    float c1 = smoothstep(-aaSub, aaSub, d1);
    float c2 = smoothstep(-aaSub, aaSub, d2);
    float c3 = smoothstep(-aaSub, aaSub, d3);
    cleanMask = 0.25 * (c0 + c1 + c2 + c3);

    float h0 = evalRimHairlineAt(d0, peakD, sigOut, sigIn) * c0;
    float h1 = evalRimHairlineAt(d1, peakD, sigOut, sigIn) * c1;
    float h2 = evalRimHairlineAt(d2, peakD, sigOut, sigIn) * c2;
    float h3 = evalRimHairlineAt(d3, peakD, sigOut, sigIn) * c3;
    rimHairline = 0.25 * (h0 + h1 + h2 + h3) * edgeMask;

    if (uRenderRole == 0 || uRenderRole == 3) {
      float o0 = evalOuterMicroHaloAt(d0, c0);
      float o1 = evalOuterMicroHaloAt(d1, c1);
      float o2 = evalOuterMicroHaloAt(d2, c2);
      float o3 = evalOuterMicroHaloAt(d3, c3);
      rimOuterHalo = 0.25 * (o0 + o1 + o2 + o3) * edgeMask;
    }
  } else {
    cleanMask = smoothstep(-aaHalf, aaHalf, depth);
    rimHairline = evalRimHairlineAt(depth, peakD, sigOut, sigIn) * cleanMask * edgeMask;
    if (uShapeKind != 0 && (uRenderRole == 0 || uRenderRole == 3) && depth < 0.0) {
      rimOuterHalo = evalOuterMicroHaloAt(depth, cleanMask) * edgeMask;
    }
  }

  // Pass 2: Upper-card SDF occlusion on normal canvas (strictly inside glass silhouette, never blooms)
  if (uRenderRole == 2) {
    if (cleanMask <= 0.001) {
      outColor = vec4(0.0);
      return;
    }
    outColor = vec4(0.0, 0.0, 0.0, cleanMask * 0.96);
    return;
  }

  if (uRenderRole == 1) {
    if (cleanMask <= 0.001) {
      outColor = vec4(0.0);
      return;
    }
  } else if (cleanMask <= 0.001 && rimOuterHalo <= 0.001) {
    outColor = vec4(0.0);
    return;
  }

  if (uIntensity <= 0.0005) {
    outColor = vec4(0.0);
    return;
  }

  vec2 toLight2D = uLightPos - vWorldPos;
  float dist2D = length(toLight2D);
  float maxRange = uLightRadius * 1.45;
  if (dist2D >= maxRange) {
    // On color-dodge canvas, emit zero-dodge opaque coverage so an unlit upper card still cleanly
    // occludes any lit lower card beneath it (color-dodge with src=0 is exact identity: dst).
    outColor = uRenderRole == 1 ? vec4(0.0, 0.0, 0.0, cleanMask) : vec4(0.0);
    return;
  }

  // 3D zHeight-stabilized distance prevents overexposure directly under cursor while matching
  // Soft Glass smooth wide radial falloff when light approaches from outside the glass edge.
  float dist3D = sqrt(dist2D * dist2D + uLightZ * uLightZ);
  float rEff = max(0.0, dist3D - uLightZ * 0.55);

  // 1. Silky volumetric frosted interior radiance
  float uInt = clamp(1.0 - rEff / max(1.0, uLightRadius * 0.78), 0.0, 1.0);
  float intEnv = pow(uInt, 2.65) * uFrostedScatter;

  // 2. Unified shape- & size-invariant local (dn, dt) 3D-elevated collimation:
  //    Identical optical falloff across all shapes (l-panel, hollow-rect, openEdges, and any rect size),
  //    eliminating card-dimension asymmetry and 45-deg cut-locus pops while keeping hotspots locked
  //    directly beneath the cursor and bridging edge crossings smoothly via anisotropic overhead crest.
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
    chamferSheen * cleanMask * edgeMask * 0.075 * clamp(uRimWidth / 2.2, 0.35, 1.35);

  float ndotlLocal = dist2D > 1e-4 ? (dn / dist2D) : 0.0;
  float inDist = max(0.0, -dn);
  float effDnIn = inDist + colLever * 0.48 * (inDist / (inDist + 8.0)) * exp(-inDist / 38.0);
  float effLenIn = length(vec2(effDnIn, dt));
  float ndotlIn = effLenIn > 1e-4 ? (effDnIn / effLenIn) : 0.0;

  // Smooth corner wrap controlled by roughness (higher roughness -> broader wrap over 45-deg corners)
  float rClamp = clamp(uRoughness, 0.04, 0.85);
  float wrap = mix(0.02, 0.30, rClamp);
  float wrapExp = mix(2.15, 1.05, rClamp);
  float rimFacingOut = pow(clamp((ndotl + wrap) / (1.0 + wrap), 0.0, 1.0), wrapExp);

  // Physical internal glass-slab waveguide / TIR edge highlight when cursor hovers inside the panel:
  // - Strictly gated by uLightInside (0.0 outside -> 100% original external optics, zero false far-edge glow)
  // - Driven by local inward projection with compact near-edge collimation decay
  // - Bridged across edge crossings via an anisotropic 3D overhead crest (tight sigN blocks back-edge
  //   bleed even on narrow pills while tangential sigT prevents pinching as dn -> 0)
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
    clamp(1.0 - dist2D / max(1.0, uLightRadius * 1.45), 0.0, 1.0);

  float rimDrive = (rimFacing * rimDist * 0.56 * uBevelSpecular + rimOpp * min(1.0, uBevelSpecular)) * uIntensity;
  float rimEnergyIn = rimProfileIn * rimDrive;
  float rimEnergyOut = rimOuterHalo * rimDrive;

  // 2D angular-convolved LUT lookup:
  // U = azimuth angle (GL_REPEAT), V = radial elevation from light center (GL_CLAMP_TO_EDGE).
  // At dist2D -> 0, V aligns with row 0 center (exact 360-deg linear DC mean), mathematically
  // eliminating the polar atan() pinwheel singularity while blooming smoothly into crisp sectors.
  float angle = atan(-toLight2D.y, -toLight2D.x) - uSectorRotRad;
  float lutU = fract(angle * 0.15915494309);
  float zCore = max(16.0, uLightZ * 1.15);
  float sinElev = dist2D / sqrt(dist2D * dist2D + zCore * zCore);
  float lutV = mix(0.5 / 16.0, 15.5 / 16.0, pow(sinElev, 0.92));
  vec3 lightColor = texture(uLutTex, vec2(lutU, lutV)).rgb;

  // Static spatial Triangular-PDF Interleaved Gradient Noise (+/-0.5 LSB, 0 inter-frame flicker)
  // eliminates 8-bit concentric banding in wide low-intensity radial glows.
  float ign1 = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float ign2 = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  float tpdfDither = (ign1 + ign2 - 1.0) * (0.65 / 255.0);

  // Layer 1 (mix-blend-mode: color-dodge):
  // Vibrant self-illuminating glass transmittance strictly inside cleanMask (zero exterior dodge bleed).
  if (uRenderRole == 1) {
    float rimEnergyUnmasked =
      (evalRimHairlineAt(depth, peakD, sigOut, sigIn) +
        chamferSheen * 0.075 * clamp(uRimWidth / 2.2, 0.35, 1.35)) *
      edgeMask *
      rimDrive;
    float rawDodge = (intEnv * 0.58 * uIntensity + rimEnergyUnmasked * 0.26) * uVolumetricDodge;
    float dodgeCap = 0.74;
    float dodgeAmt = rawDodge / sqrt(1.0 + (rawDodge * rawDodge) / (dodgeCap * dodgeCap));
    vec3 dodgeRaw = lightColor * dodgeAmt;
    float ditherGate = step(0.001, dodgeAmt);
    vec3 dodgeRgb = clamp(dodgeRaw + vec3(tpdfDither * ditherGate), 0.0, 0.78);
    outColor = vec4(dodgeRgb * cleanMask, cleanMask);
    return;
  }

  // Layer 2 / Local Underlay (mix-blend-mode: normal premultiplied):
  // RGB = pure hardware-additive crystalline hairline specular (4x RGSS inner core + delicate
  //       pure-chroma outward optical diffraction halo) + interior radiance inside glass
  // A   = orthogonal rim contrast darkening strictly inside glass silhouette
  bool isLocalSinglePass = (uRenderRole == 3);
  vec3 rimTint = mix(lightColor, vec3(1.0, 0.996, 0.985), 0.24);
  float rimCoreScale = isLocalSinglePass ? 0.88 : 0.78;
  float interiorScale = isLocalSinglePass
    ? mix(0.30, 0.26, uVolumetricDodge)
    : mix(0.30, 0.065, uVolumetricDodge);
  vec3 causticRgb = uShapeKind != 0
    ? evalBackLitRefractedCaustic(
        depth,
        cleanMask,
        edgeMask,
        dn,
        dt,
        dist2D,
        uLightZ,
        uLightRadius,
        uRoughness,
        uBevelSpecular,
        uIntensity,
        uLightInside,
        lightColor
      )
    : vec3(0.0);
  vec3 addRaw =
    rimTint * (rimEnergyIn * rimCoreScale) +
    lightColor * (rimEnergyOut * 0.85) +
    lightColor * (intEnv * interiorScale * uIntensity * cleanMask) +
    causticRgb;
  float addPeak = max(addRaw.r, max(addRaw.g, addRaw.b));
  float addCap = 0.98;
  float addScale = addPeak > 1e-4 ? (1.0 / sqrt(1.0 + (addPeak * addPeak) / (addCap * addCap))) : 1.0;
  vec3 addSoft = addRaw * addScale;
  float addGate = step(0.001, addPeak);
  vec3 addRgb = clamp(addSoft + vec3(tpdfDither * addGate), 0.0, 1.0);

  float orthRatio = ndotl / 0.34;
  float orthBell =
    exp(-0.5 * (orthRatio * orthRatio)) *
    (1.0 - clamp(rimFacing * 2.2, 0.0, 1.0)) *
    (1.0 - smoothstep(0.0, 12.0, dn)) *
    (1.0 - uLightInside * 0.75);
  float uOrth = clamp(1.0 - dist2D / max(1.0, uLightRadius * 1.45), 0.0, 1.0);
  float rimDim =
    rimHairline * orthBell * pow(uOrth, 0.85) * uOrthogonalDim * clamp(uIntensity, 0.0, 1.4);

  outColor = vec4(addRgb, clamp(rimDim * cleanMask, 0.0, 0.35));
}
`;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (Math.abs(span) < 1e-6) {
    return x >= edge1 ? 1 : 0;
  }
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

function computeLightInsideFactor(
  lx: number,
  ly: number,
  managed: ManagedLightSurface
): number {
  const w = Math.max(1, managed.rectWidth);
  const h = Math.max(1, managed.rectHeight);
  const localX = lx - managed.rectLeft;
  const localY = ly - managed.rectTop;
  if (localX < -8 || localX > w + 8 || localY < -8 || localY > h + 8) {
    return 0;
  }
  const desc = managed.descriptor;
  const sdf = evaluateShapeSdf(
    localX,
    localY,
    w,
    h,
    desc.cornerRadius,
    desc.squircleExponent,
    desc.shape
  );
  let lightDist = sdf.distance;
  const excludeList = desc.excludeRects;
  if (excludeList && excludeList.length > 0) {
    const scaleX = w / Math.max(1, desc.localWidth);
    const scaleY = h / Math.max(1, desc.localHeight);
    const radScale = Math.min(scaleX, scaleY);
    for (let i = 0; i < excludeList.length; i++) {
      const ex = excludeList[i];
      const exW = Math.max(1, ex.width * scaleX);
      const exH = Math.max(1, ex.height * scaleY);
      const exSpan = Math.min(Math.max(0, (ex.radius ?? 0) * radScale), Math.min(exW, exH) * 0.5);
      const exSdf = evaluateSquircleSdf(
        localX - ex.x * scaleX,
        localY - ex.y * scaleY,
        exW,
        exH,
        exSpan,
        2.0
      );
      if (-exSdf.distance > lightDist) {
        lightDist = -exSdf.distance;
      }
    }
  }
  return smoothstep(8, -18, lightDist);
}

function parseHexColorRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  } else if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [255, 253, 247];
}

function srgbByteToLinear(b: number): number {
  const x = clamp(b / 255, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgbByte(l: number): number {
  const x = clamp(l, 0, 1);
  const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return clamp(Math.round(s * 255), 0, 255);
}

function fillSolidLut2D(lut: Uint8Array, r: number, g: number, b: number): Uint8Array {
  const total = LUT_WIDTH * LUT_HEIGHT;
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    lut[p] = r;
    lut[p + 1] = g;
    lut[p + 2] = b;
    lut[p + 3] = 255;
  }
  return lut;
}

/**
 * Builds a 256x16 RGBA8 2D angular-convolved color LUT in linear light space:
 * - Row 0 (V=0, directly under light center): exact 360-deg linear DC mean across all U bins
 *   (zero polar atan() singularity).
 * - Rows 1..14: circular Gaussian angular blur smoothly narrowing from ~140 deg to ~5 deg.
 * - Row 15 (V=1, outer radial sectors & rims): crisp interpolated 360-deg sectoral gradient.
 */
export function buildColorLutBytes(
  colorMode: 'sectoral' | 'solid',
  solidColor: string,
  sectorStops: ReadonlyArray<PointLightColorStop>
): Uint8Array {
  const lut = new Uint8Array(LUT_WIDTH * LUT_HEIGHT * 4);

  if (colorMode === 'solid' || sectorStops.length === 0) {
    const [r, g, b] = parseHexColorRgb(solidColor);
    return fillSolidLut2D(lut, r, g, b);
  }

  const normalized = sectorStops
    .map((s) => ({
      angle: ((s.angleDeg % 360) + 360) % 360,
      rgb: parseHexColorRgb(s.color),
    }))
    .sort((a, b) => a.angle - b.angle);

  if (normalized.length === 1) {
    const [r, g, b] = normalized[0].rgb;
    return fillSolidLut2D(lut, r, g, b);
  }

  const linStops = normalized.map((s) => ({
    angle: s.angle,
    lin: [
      srgbByteToLinear(s.rgb[0]),
      srgbByteToLinear(s.rgb[1]),
      srgbByteToLinear(s.rgb[2]),
    ] as const,
  }));

  const baseLin = new Float32Array(LUT_WIDTH * 3);
  let meanLinR = 0;
  let meanLinG = 0;
  let meanLinB = 0;

  for (let i = 0; i < LUT_WIDTH; i++) {
    const deg = ((i + 0.5) / LUT_WIDTH) * 360;
    let prev = linStops[linStops.length - 1];
    let next = linStops[0];
    let prevAngle = prev.angle - 360;
    let nextAngle = next.angle;

    for (let k = 0; k < linStops.length; k++) {
      if (deg >= linStops[k].angle) {
        prev = linStops[k];
        prevAngle = prev.angle;
        if (k + 1 < linStops.length) {
          next = linStops[k + 1];
          nextAngle = next.angle;
        } else {
          next = linStops[0];
          nextAngle = next.angle + 360;
        }
      }
    }

    const span = Math.max(1e-4, nextAngle - prevAngle);
    const t = clamp((deg - prevAngle) / span, 0, 1);
    const smooth = t * t * (3 - 2 * t);

    const lr = prev.lin[0] * (1 - smooth) + next.lin[0] * smooth;
    const lg = prev.lin[1] * (1 - smooth) + next.lin[1] * smooth;
    const lb = prev.lin[2] * (1 - smooth) + next.lin[2] * smooth;

    const bIdx = i * 3;
    baseLin[bIdx] = lr;
    baseLin[bIdx + 1] = lg;
    baseLin[bIdx + 2] = lb;
    meanLinR += lr;
    meanLinG += lg;
    meanLinB += lb;
  }

  const meanR = linearToSrgbByte(meanLinR / LUT_WIDTH);
  const meanG = linearToSrgbByte(meanLinG / LUT_WIDTH);
  const meanB = linearToSrgbByte(meanLinB / LUT_WIDTH);
  const maskU = LUT_WIDTH - 1;

  for (let row = 0; row < LUT_HEIGHT; row++) {
    const rowByteOff = row * LUT_WIDTH * 4;
    if (row === 0) {
      for (let i = 0; i < LUT_WIDTH; i++) {
        const p = rowByteOff + i * 4;
        lut[p] = meanR;
        lut[p + 1] = meanG;
        lut[p + 2] = meanB;
        lut[p + 3] = 255;
      }
      continue;
    }

    if (row === LUT_HEIGHT - 1) {
      for (let i = 0; i < LUT_WIDTH; i++) {
        const bIdx = i * 3;
        const p = rowByteOff + i * 4;
        lut[p] = linearToSrgbByte(baseLin[bIdx]);
        lut[p + 1] = linearToSrgbByte(baseLin[bIdx + 1]);
        lut[p + 2] = linearToSrgbByte(baseLin[bIdx + 2]);
        lut[p + 3] = 255;
      }
      continue;
    }

    const v = row / (LUT_HEIGHT - 1);
    const sigmaDeg = 140 * Math.pow(1 - v, 2.2) + 3.0;
    const sigmaBins = (sigmaDeg / 360) * LUT_WIDTH;
    const halfK = Math.min(LUT_WIDTH >> 1, Math.ceil(sigmaBins * 2.6));
    const weights = new Float32Array(halfK * 2 + 1);
    let wSum = 0;
    for (let k = -halfK; k <= halfK; k++) {
      const w = Math.exp(-0.5 * (k / sigmaBins) * (k / sigmaBins));
      weights[k + halfK] = w;
      wSum += w;
    }
    const invW = 1 / wSum;

    for (let i = 0; i < LUT_WIDTH; i++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let k = -halfK; k <= halfK; k++) {
        const j = (i + k + LUT_WIDTH) & maskU;
        const bIdx = j * 3;
        const w = weights[k + halfK];
        sr += baseLin[bIdx] * w;
        sg += baseLin[bIdx + 1] * w;
        sb += baseLin[bIdx + 2] * w;
      }
      const p = rowByteOff + i * 4;
      lut[p] = linearToSrgbByte(sr * invW);
      lut[p + 1] = linearToSrgbByte(sg * invW);
      lut[p + 2] = linearToSrgbByte(sb * invW);
      lut[p + 3] = 255;
    }
  }

  return lut;
}

function isSingleAxisClippingOverflow(val: string | undefined | null): boolean {
  if (!val) return false;
  const trimmed = val.trim().toLowerCase();
  return (
    trimmed === 'auto' ||
    trimmed === 'scroll' ||
    trimmed === 'hidden' ||
    trimmed === 'clip'
  );
}

function resolveOverflowClipAxes(cs: CSSStyleDeclaration): {
  clipX: boolean;
  clipY: boolean;
} {
  const rawX = (cs.overflowX || '').trim().toLowerCase();
  const rawY = (cs.overflowY || '').trim().toLowerCase();
  const rawBoth = (cs.overflow || '').trim().toLowerCase();

  let clipX = isSingleAxisClippingOverflow(rawX);
  let clipY = isSingleAxisClippingOverflow(rawY);

  if (rawBoth && (!rawX || !rawY)) {
    const tokens = rawBoth.split(/\s+/);
    if (!rawX) {
      clipX = isSingleAxisClippingOverflow(tokens[0]);
    }
    if (!rawY) {
      clipY = isSingleAxisClippingOverflow(tokens[1] ?? tokens[0]);
    }
  }

  return { clipX, clipY };
}

function isNonNoneCssValue(val: string | undefined | null): boolean {
  if (!val) {
    return false;
  }
  const trimmed = val.trim().toLowerCase();
  return trimmed !== '' && trimmed !== 'none' && trimmed !== 'auto';
}

function hasWillChangeToken(
  willChange: string | undefined | null,
  tokens: ReadonlySet<string>
): boolean {
  if (!willChange) {
    return false;
  }
  const lower = willChange.trim().toLowerCase();
  if (!lower || lower === 'auto') {
    return false;
  }
  const parts = lower.split(/[,\s]+/);
  for (let i = 0; i < parts.length; i++) {
    if (tokens.has(parts[i])) {
      return true;
    }
  }
  return false;
}

const FIXED_CB_WILL_CHANGE_TOKENS = new Set([
  'transform',
  'perspective',
  'filter',
  'backdrop-filter',
  '-webkit-backdrop-filter',
  'translate',
  'rotate',
  'scale',
  'contain',
]);

const STACKING_WILL_CHANGE_TOKENS = new Set([
  'transform',
  'opacity',
  'filter',
  'backdrop-filter',
  '-webkit-backdrop-filter',
  'z-index',
  'perspective',
  'translate',
  'rotate',
  'scale',
  'contain',
  'isolation',
  'mix-blend-mode',
  'clip-path',
]);

function boxesOverlap(a: ScreenBox, b: ScreenBox): boolean {
  return (
    a.left < b.right - 0.5 &&
    a.right > b.left + 0.5 &&
    a.top < b.bottom - 0.5 &&
    a.bottom > b.top + 0.5
  );
}

function isEngineOptionsObject(
  value: unknown
): value is PointLightEngineOptions {
  if (!value || typeof value !== 'object') {
    return false;
  }
  return (
    'config' in value ||
    'dodgeZIndex' in value ||
    'overlayZIndex' in value
  );
}

/**
 * Walks one step upward in the composed DOM tree, crossing `ShadowRoot` boundaries via `root.host`.
 */
function getComposedParentElement(node: Element): Element | null {
  if (node.parentElement) {
    return node.parentElement;
  }
  const parent = node.parentNode;
  if (
    parent &&
    ((typeof ShadowRoot !== 'undefined' && parent instanceof ShadowRoot) ||
      (parent.nodeType === 11 && 'host' in parent && Boolean((parent as ShadowRoot).host)))
  ) {
    return (parent as ShadowRoot).host;
  }
  return null;
}

function buildComposedChain(el: Element): Element[] {
  const reversed: Element[] = [];
  let cur: Element | null = el;
  while (cur) {
    reversed.push(cur);
    cur = getComposedParentElement(cur);
  }
  reversed.reverse();
  return reversed;
}

function compareComposedTreeOrder(a: Element, b: Element): number {
  if (a === b) {
    return 0;
  }
  const rootA = typeof a.getRootNode === 'function' ? a.getRootNode() : a.ownerDocument;
  const rootB = typeof b.getRootNode === 'function' ? b.getRootNode() : b.ownerDocument;
  if (rootA === rootB) {
    const pos = a.compareDocumentPosition(b);
    if (pos & 4) {
      return -1;
    }
    if (pos & 2) {
      return 1;
    }
  }

  const chainA = buildComposedChain(a);
  const chainB = buildComposedChain(b);
  const minLen = Math.min(chainA.length, chainB.length);
  let i = 0;
  while (i < minLen && chainA[i] === chainB[i]) {
    i += 1;
  }
  if (i === chainA.length) {
    return -1;
  }
  if (i === chainB.length) {
    return 1;
  }

  const branchA = chainA[i];
  const branchB = chainB[i];
  const bRootA =
    typeof branchA.getRootNode === 'function' ? branchA.getRootNode() : branchA.ownerDocument;
  const bRootB =
    typeof branchB.getRootNode === 'function' ? branchB.getRootNode() : branchB.ownerDocument;
  if (bRootA === bRootB) {
    const pos = branchA.compareDocumentPosition(branchB);
    if (pos & 4) {
      return -1;
    }
    if (pos & 2) {
      return 1;
    }
  }
  return 0;
}

function getIndividualTransformProp(
  cs: CSSStyleDeclaration,
  prop: 'translate' | 'rotate' | 'scale'
): string {
  const fromProp = typeof cs.getPropertyValue === 'function' ? cs.getPropertyValue(prop) : '';
  if (fromProp) {
    return fromProp;
  }
  const direct = (cs as unknown as Record<string, unknown>)[prop];
  return typeof direct === 'string' ? direct : '';
}

function isFixedContainingBlock(cs: CSSStyleDeclaration): boolean {
  if (isNonNoneCssValue(cs.transform)) {
    return true;
  }
  if (
    isNonNoneCssValue(getIndividualTransformProp(cs, 'translate')) ||
    isNonNoneCssValue(getIndividualTransformProp(cs, 'rotate')) ||
    isNonNoneCssValue(getIndividualTransformProp(cs, 'scale'))
  ) {
    return true;
  }
  if (isNonNoneCssValue(cs.filter)) {
    return true;
  }
  if (isNonNoneCssValue(cs.perspective)) {
    return true;
  }
  const backdrop =
    (typeof cs.getPropertyValue === 'function'
      ? cs.getPropertyValue('backdrop-filter') ||
        cs.getPropertyValue('-webkit-backdrop-filter')
      : '') ||
    (typeof (cs as unknown as { backdropFilter?: string }).backdropFilter === 'string'
      ? (cs as unknown as { backdropFilter: string }).backdropFilter
      : '');
  if (isNonNoneCssValue(backdrop)) {
    return true;
  }
  const contain = (
    typeof cs.getPropertyValue === 'function' ? cs.getPropertyValue('contain') : ''
  )
    .trim()
    .toLowerCase();
  if (
    contain &&
    (contain.includes('paint') ||
      contain.includes('layout') ||
      contain.includes('strict') ||
      contain.includes('content'))
  ) {
    return true;
  }
  if (hasWillChangeToken(cs.willChange, FIXED_CB_WILL_CHANGE_TOKENS)) {
    return true;
  }
  return false;
}

function createsStackingContext(
  el: Element,
  cs: CSSStyleDeclaration,
  parentCs: CSSStyleDeclaration | null,
  hasIntZ: boolean,
  docEl: Element | null
): boolean {
  if (el === docEl) {
    return true;
  }
  if ((cs.display || '').trim().toLowerCase() === 'contents') {
    return false;
  }
  const pos = cs.position;
  if (pos === 'fixed' || pos === 'sticky') {
    return true;
  }
  if (hasIntZ) {
    if (pos && pos !== 'static') {
      return true;
    }
    const parentDisplay = parentCs?.display ?? '';
    if (parentDisplay.includes('flex') || parentDisplay.includes('grid')) {
      return true;
    }
  }
  const opacity = Number.parseFloat(cs.opacity);
  if (Number.isFinite(opacity) && opacity < 1) {
    return true;
  }
  if (cs.isolation === 'isolate') {
    return true;
  }
  if (isFixedContainingBlock(cs)) {
    return true;
  }
  if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') {
    return true;
  }
  if (isNonNoneCssValue(cs.clipPath)) {
    return true;
  }
  if (hasWillChangeToken(cs.willChange, STACKING_WILL_CHANGE_TOKENS)) {
    return true;
  }
  return false;
}

function computeStackingPath(
  el: HTMLElement,
  doc: Document,
  view: Window | null,
  styleCache: Map<Element, CSSStyleDeclaration | null>
): StackingPathEntry[] {
  const chain = buildComposedChain(el);
  if (!view || typeof view.getComputedStyle !== 'function') {
    return [{ el, z: 0 }];
  }

  const getStyle = (node: Element): CSSStyleDeclaration | null => {
    if (styleCache.has(node)) {
      return styleCache.get(node) ?? null;
    }
    let cs: CSSStyleDeclaration | null = null;
    try {
      cs = view.getComputedStyle(node);
    } catch {
      cs = null;
    }
    styleCache.set(node, cs);
    return cs;
  };

  const docEl = doc.documentElement;
  const path: StackingPathEntry[] = [];
  let lastBoxParentCs: CSSStyleDeclaration | null = null;

  for (let i = 0; i < chain.length; i++) {
    const node = chain[i];
    const cs = getStyle(node);
    if (!cs) {
      if (node === el) {
        path.push({ el: node, z: 0 });
      }
      continue;
    }
    const isContents = (cs.display || '').trim().toLowerCase() === 'contents';
    const rawZ = cs.zIndex;
    const parsedZ = rawZ && rawZ !== 'auto' ? Number.parseInt(rawZ, 10) : Number.NaN;
    const hasIntZ = Number.isFinite(parsedZ);

    if (
      node === el ||
      createsStackingContext(node, cs, lastBoxParentCs, hasIntZ, docEl)
    ) {
      path.push({
        el: node,
        z: hasIntZ ? parsedZ : 0,
      });
    }
    if (!isContents) {
      lastBoxParentCs = cs;
    }
  }

  return path.length > 0 ? path : [{ el, z: 0 }];
}

function compareStackingPaths(
  pathA: ReadonlyArray<StackingPathEntry>,
  pathB: ReadonlyArray<StackingPathEntry>
): number {
  const minLen = Math.min(pathA.length, pathB.length);
  let k = 0;
  while (k < minLen && pathA[k].el === pathB[k].el) {
    k += 1;
  }

  if (k < pathA.length && k < pathB.length) {
    if (pathA[k].z !== pathB[k].z) {
      return pathA[k].z - pathB[k].z;
    }
    return compareComposedTreeOrder(pathA[k].el, pathB[k].el);
  }

  if (k === pathA.length && k < pathB.length) {
    // A is a stacking-context ancestor of B; negative z child paints behind parent
    return pathB[k].z < 0 ? 1 : -1;
  }
  if (k === pathB.length && k < pathA.length) {
    return pathA[k].z < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Decoupled Top-Level Dual-Layer WebGL2 3D Virtual Mouse Point Light engine calibrated to
 * Soft Glass optical behavior:
 *
 * - Layer 1 (`canvas.sg-point-light-dodge`, default `z-index: 2147483009`, `mix-blend-mode: color-dodge`,
 *   lazily mounted when `volumetricDodge > 0.001`): illuminates the translucent frosted interior from
 *   within without milky wash-out, preserving rich underlying backdrop chroma.
 * - Layer 2 (`canvas.sg-point-light-overlay`, default `z-index: 2147483010`, `mix-blend-mode: normal`):
 *   composites the razor-sharp Valve-SDF (or analytical 4K-crisp CSG SDF for `l-panel` / `hollow-rect`)
 *   outer hairline rim specular, soft white scatter floor, and subtle orthogonal rim contrast dimming
 *   via hardware DComp/Viz premultiplied blending.
 * - Both canvases are stamped `data-apogee-owned="1"` and live on `document.body` outside glass subtrees
 *   (`0` `backdrop-filter` RenderPass invalidations, `0` CPU readbacks, `0.000` light leak, `0-FPS` idle sleep).
 */
export class GlassPointLightEngine {
  private readonly doc: Document;
  private readonly surfaces = new Map<HTMLElement, ManagedLightSurface>();
  private orderedSurfaces: ManagedLightSurface[] = [];
  private occluderRects: ScreenBox[] = [];
  private orderDirty = true;
  private config: SoftGlassPointLightConfig;
  private dodgeZIndex: number;
  private overlayZIndex: number;

  private rimLayer: WebGL2LayerState | null = null;
  private dodgeLayer: WebGL2LayerState | null = null;
  private dodgeInitFailed = false;
  private overlayInitialized = false;
  private fallbackCanvas: HTMLCanvasElement | null = null;
  private ctx2dFallback: CanvasRenderingContext2D | null = null;

  private rootRimLayer: WebGL2LayerState | null = null;
  private rootUnderlayInitialized = false;
  private rootFallbackCanvas: HTMLCanvasElement | null = null;
  private rootCtx2dFallback: CanvasRenderingContext2D | null = null;
  private rootFallbackCleared = true;

  private localGlLayer: WebGL2LayerState | null = null;
  private localUnderlayInitialized = false;
  private localFallbackEnabled = false;

  private lutBytes: Uint8Array;
  private backend: 'webgl2' | 'canvas2d' | 'none' = 'none';

  private viewportDirty = true;
  private allGeometryDirty = true;
  private vpWidth = 1;
  private vpHeight = 1;
  private dpr = 1;
  private fbWidth = 1;
  private fbHeight = 1;
  private fallbackCleared = true;

  private hasCursor = false;
  private targetX = 0;
  private targetY = 0;
  private currentX = 0;
  private currentY = 0;
  private targetEnvelope = 0;
  private envelope = 0;

  private rafId: number | null = null;
  private deferredRenderRafId: number | null = null;
  private batchDepth = 0;
  private batchRenderPending = false;
  private batchFlushSyncPending = false;
  private lastFrameTs = 0;
  private loopHasPrevFrameTs = false;
  private smoothedFps = 0;
  private visibleLitSurfaces = 0;
  private activeTransitions = 0;
  private transitionTrackingActive = false;
  private transitionTrackUntilTs = 0;
  private transitionTrackRemainingMs = 0;
  private listenersAttached = false;
  private pointerListenersAttached = false;
  private externalPointerControlled = false;
  private readonly shadowRootListenerCounts = new Map<ShadowRoot, number>();
  private readonly attachedShadowRoots = new Set<ShadowRoot>();
  private suspended = false;
  private disposed = false;

  private readonly onPointerMove = (ev: PointerEvent): void => {
    if (this.disposed || this.suspended) {
      return;
    }
    this.setCursorInternal(ev.clientX, ev.clientY, true, false);
  };

  private readonly onPointerEnter = (ev: PointerEvent): void => {
    if (this.disposed || this.suspended) {
      return;
    }
    this.markAllAncestorsDirty();
    this.setCursorInternal(ev.clientX, ev.clientY, true, false);
  };

  private readonly onPointerLeave = (): void => {
    if (this.disposed || this.suspended) {
      return;
    }
    this.targetEnvelope = 0;
    this.ensureLoopRunning();
  };

  private readonly onWindowMouseOut = (ev: MouseEvent): void => {
    if (this.disposed || this.suspended) {
      return;
    }
    if (!ev.relatedTarget) {
      this.targetEnvelope = 0;
      this.ensureLoopRunning();
    }
  };

  private readonly onWindowResize = (): void => {
    if (this.disposed) {
      return;
    }
    this.viewportDirty = true;
    this.allGeometryDirty = true;
    if (!this.suspended && this.envelope > 0.001 && this.config.enabled) {
      this.ensureLoopRunning();
    }
  };

  private readonly onDocumentScroll = (ev?: Event): void => {
    if (this.disposed) {
      return;
    }
    const target = ev?.target ?? null;
    let anyDirty = false;
    if (
      target &&
      target !== this.doc &&
      target !== this.doc.documentElement &&
      target !== this.doc.body &&
      typeof (target as Node).contains === 'function'
    ) {
      const container = target as Node;
      for (const managed of this.surfaces.values()) {
        let affected = managed.element === container || container.contains(managed.element);
        if (!affected && managed.shadowRoot !== null) {
          let sr: ShadowRoot | null = managed.shadowRoot;
          while (sr) {
            const host: Element = sr.host;
            if (host === container || container.contains(host)) {
              affected = true;
              break;
            }
            const nextRoot: Node | null =
              typeof host.getRootNode === 'function' ? host.getRootNode() : null;
            sr =
              nextRoot && nextRoot !== sr && nextRoot.nodeType === 11 && 'host' in nextRoot
                ? (nextRoot as ShadowRoot)
                : null;
          }
        }
        if (affected) {
          managed.geometryDirty = true;
          anyDirty = true;
        }
      }
    } else {
      this.allGeometryDirty = true;
      anyDirty = this.surfaces.size > 0;
    }
    if (anyDirty && !this.suspended && this.envelope > 0.001 && this.config.enabled) {
      this.ensureLoopRunning();
    }
  };

  private readonly onTransitionRun = (ev: Event): void => {
    if (this.disposed) {
      return;
    }
    const prop = (ev as TransitionEvent).propertyName;
    if (!isTrackedTransitionProperty(prop)) {
      return;
    }
    this.beginTransitionTrack();
  };

  private readonly onTransitionFinish = (ev: Event): void => {
    if (this.disposed) {
      return;
    }
    const prop = (ev as TransitionEvent).propertyName;
    if (!isTrackedTransitionProperty(prop)) {
      return;
    }
    this.endTransitionTrack();
  };

  private readonly onAnimationStart = (): void => {
    if (this.disposed) {
      return;
    }
    this.beginTransitionTrack();
  };

  private readonly onAnimationFinish = (): void => {
    if (this.disposed) {
      return;
    }
    this.endTransitionTrack();
  };

  constructor(
    doc: Document,
    initialConfig?:
      | Partial<SoftGlassPointLightConfig>
      | PointLightPresetName
      | PointLightEngineOptions,
    layerOptions?: { dodgeZIndex?: number; overlayZIndex?: number }
  ) {
    this.doc = doc;

    let resolvedConfigInput:
      | Partial<SoftGlassPointLightConfig>
      | PointLightPresetName
      | undefined;
    let resolvedDodgeZ = layerOptions?.dodgeZIndex;
    let resolvedOverlayZ = layerOptions?.overlayZIndex;

    if (isEngineOptionsObject(initialConfig)) {
      resolvedConfigInput = initialConfig.config;
      if (initialConfig.dodgeZIndex !== undefined) {
        resolvedDodgeZ = initialConfig.dodgeZIndex;
      }
      if (initialConfig.overlayZIndex !== undefined) {
        resolvedOverlayZ = initialConfig.overlayZIndex;
      }
    } else {
      resolvedConfigInput = initialConfig;
    }

    this.overlayZIndex =
      typeof resolvedOverlayZ === 'number' && Number.isFinite(resolvedOverlayZ)
        ? Math.round(resolvedOverlayZ)
        : DEFAULT_POINT_LIGHT_OVERLAY_Z_INDEX;
    this.dodgeZIndex =
      typeof resolvedDodgeZ === 'number' && Number.isFinite(resolvedDodgeZ)
        ? Math.round(resolvedDodgeZ)
        : resolvedOverlayZ !== undefined
          ? this.overlayZIndex - 1
          : DEFAULT_POINT_LIGHT_DODGE_Z_INDEX;

    if (isPointLightPresetName(resolvedConfigInput)) {
      this.config = clonePointLightConfig(POINT_LIGHT_PRESETS[resolvedConfigInput]);
    } else {
      this.config = mergePointLightConfig(DEFAULT_POINT_LIGHT_CONFIG, resolvedConfigInput);
    }

    this.lutBytes = buildColorLutBytes(
      this.config.colorMode,
      this.config.solidColor,
      this.config.sectorStops
    );
  }

  setOverlayZIndex(overlayZIndex: number, dodgeZIndex?: number): void {
    if (this.disposed || !Number.isFinite(overlayZIndex)) {
      return;
    }
    this.overlayZIndex = Math.round(overlayZIndex);
    this.dodgeZIndex =
      typeof dodgeZIndex === 'number' && Number.isFinite(dodgeZIndex)
        ? Math.round(dodgeZIndex)
        : this.overlayZIndex - 1;

    if (this.rimLayer) {
      this.rimLayer.canvas.style.setProperty('z-index', String(this.overlayZIndex));
    }
    if (this.dodgeLayer) {
      this.dodgeLayer.canvas.style.setProperty('z-index', String(this.dodgeZIndex));
    }
    if (this.fallbackCanvas) {
      this.fallbackCanvas.style.setProperty('z-index', String(this.overlayZIndex));
    }
  }

  getOverlayZIndices(): { dodgeZIndex: number; overlayZIndex: number } {
    return {
      dodgeZIndex: this.dodgeZIndex,
      overlayZIndex: this.overlayZIndex,
    };
  }

  /**
   * Registers visible opaque non-glass host rects (dialogs, modals) that cleanly occlude
   * lower Soft Glass specular rims and volumetric dodge glows.
   */
  setOccluderRects(rects: readonly PointLightOccluderRect[]): void {
    if (this.disposed) {
      return;
    }
    const next: ScreenBox[] = [];
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (
        !r ||
        !Number.isFinite(r.left) ||
        !Number.isFinite(r.top) ||
        !Number.isFinite(r.width) ||
        !Number.isFinite(r.height) ||
        r.width <= 0 ||
        r.height <= 0
      ) {
        continue;
      }
      next.push({
        left: r.left,
        top: r.top,
        right: r.left + r.width,
        bottom: r.top + r.height,
      });
    }
    this.occluderRects = next;

    this.requestBatchedOrImmediateRender();
  }

  /**
   * Brackets multiple surface geometry updates (e.g. a batched ResizeObserver or IntersectionObserver
   * flush) so point-light rendering coalesces into at most one draw.
   */
  beginBatch(): void {
    if (this.disposed) {
      return;
    }
    this.batchDepth += 1;
  }

  /**
   * Closes a `beginBatch()` scope. By default (`flushSync = false`), pending draws coalesce
   * into a single deferred animation frame. Pass `flushSync = true` inside post-layout
   * ResizeObserver callbacks so local/root underlay point-light canvases stay 0-frame locked
   * to resized surfaces immediately before Blink paints.
   */
  endBatch(flushSync = false): void {
    if (this.disposed || this.batchDepth <= 0) {
      return;
    }
    if (flushSync) {
      this.batchFlushSyncPending = true;
    }
    this.batchDepth -= 1;
    if (this.batchDepth === 0) {
      const shouldRender = this.batchRenderPending;
      const shouldFlushSync = this.batchFlushSyncPending;
      this.batchRenderPending = false;
      this.batchFlushSyncPending = false;
      if (
        shouldRender &&
        !this.suspended &&
        this.config.enabled &&
        this.envelope > 0.002 &&
        this.surfaces.size > 0
      ) {
        if (shouldFlushSync) {
          this.allGeometryDirty = true;
          this.renderFrame();
        } else if (this.rafId === null) {
          this.scheduleDeferredRender();
        }
      }
    }
  }

  /**
   * Invalidates cached ancestor stacking-context order (e.g. when popovers, portals, or
   * Shadow DOM panels open, close, or change z-index).
   */
  notifyOrderChanged(): void {
    if (this.disposed) {
      return;
    }
    this.orderDirty = true;
    for (const s of this.surfaces.values()) {
      s.ancestorsDirty = true;
    }
    if (
      !this.suspended &&
      this.config.enabled &&
      this.envelope > 0.002 &&
      this.surfaces.size > 0
    ) {
      if (this.batchDepth > 0) {
        this.batchRenderPending = true;
      } else if (this.rafId === null) {
        this.renderFrame();
      } else {
        this.ensureLoopRunning();
      }
    }
  }

  /**
   * Returns managed surfaces sorted back-to-front by full composed CSS stacking-context order
   * (crossing ShadowRoot boundaries). Refreshes order lazily if dirty.
   */
  getOrderedSurfaceElements(): readonly HTMLElement[] {
    this.refreshOrderedSurfaces();
    return this.orderedSurfaces.map((s) => s.element);
  }

  setSuspended(suspended: boolean): void {
    if (this.disposed || this.suspended === suspended) {
      return;
    }
    this.suspended = suspended;
    if (suspended) {
      this.clearTransitionTracking();
      this.stopLoop();
      this.clearOverlay();
      return;
    }
    if (
      this.config.enabled &&
      this.hasCursor &&
      this.surfaces.size > 0 &&
      (this.envelope > 0.001 || this.targetEnvelope > 0)
    ) {
      this.allGeometryDirty = true;
      this.orderDirty = true;
      this.ensureLoopRunning();
    }
  }

  isSuspended(): boolean {
    return this.suspended;
  }

  syncSurface(descriptor: PointLightSurfaceDescriptor): void {
    if (this.disposed) {
      return;
    }

    let managed = this.surfaces.get(descriptor.element);
    const shouldActivate =
      descriptor.enabled &&
      !descriptor.culledByViewport &&
      this.config.enabled &&
      Number.isFinite(descriptor.localWidth) &&
      Number.isFinite(descriptor.localHeight) &&
      descriptor.localWidth >= 2 &&
      descriptor.localHeight >= 2;

    if (!managed) {
      if (!descriptor.enabled) {
        return;
      }
      managed = {
        element: descriptor.element,
        descriptor: { ...descriptor },
        normalKey: '',
        sdfRangePx: 6,
        zeroLevel: 128 / 255,
        ancestorsDirty: true,
        geometryDirty: true,
        clipAncestors: [],
        stackingPath: [],
        rectLeft: 0,
        rectTop: 0,
        rectWidth: 0,
        rectHeight: 0,
        layoutWidth: 0,
        layoutHeight: 0,
        clipLeft: 0,
        clipTop: 0,
        clipRight: 0,
        clipBottom: 0,
        ancClipLeft: 0,
        ancClipTop: 0,
        ancClipRight: 0,
        ancClipBottom: 0,
        ancestorOpacity: 1,
        effectiveOpacity: 1,
        shadowRoot: null,
        localCanvas: null,
        localCtx2d: null,
        localCleared: true,
        localVisible: false,
      };
      this.surfaces.set(descriptor.element, managed);
      this.syncSurfaceShadowRoot(managed);
      this.orderDirty = true;
      if (descriptor.culledByViewport) {
        return;
      }
    } else {
      const prevLayer = this.resolveSurfaceLayer(managed.descriptor);
      const nextLayer = this.resolveSurfaceLayer(descriptor);
      const prevCulled = managed.descriptor.culledByViewport;
      if (prevLayer === 'local-underlay' && nextLayer !== 'local-underlay') {
        this.disposeLocalCanvas(managed);
        this.deleteSurfaceTextureFromLayer(this.localGlLayer, descriptor.element);
      }
      managed.descriptor = { ...descriptor };
      this.syncSurfaceShadowRoot(managed);
      if (
        prevLayer === 'root-underlay' &&
        nextLayer !== 'root-underlay' &&
        !this.hasAnyLayerKind('root-underlay')
      ) {
        this.disposeRootUnderlayLayers();
      }
      if (
        prevLayer === 'overlay' &&
        nextLayer !== 'overlay' &&
        !this.hasAnyLayerKind('overlay')
      ) {
        this.disposeOverlayLayers();
      }
      managed.geometryDirty = true;
      if (prevLayer !== nextLayer) {
        managed.ancestorsDirty = true;
        this.orderDirty = true;
      }
      // Offscreen viewport-culled surfaces that remain culled incur zero render/order churn.
      if (descriptor.culledByViewport) {
        if (nextLayer === 'local-underlay') {
          this.clearLocalCanvas(managed);
        }
        if (!prevCulled) {
          this.requestBatchedOrImmediateRender();
        }
        return;
      }
    }

    if (shouldActivate) {
      this.ensureListeners();
      this.ensureBackend();
      this.requestBatchedOrImmediateRender();
    } else {
      if (managed && this.resolveSurfaceLayer(managed.descriptor) === 'local-underlay') {
        this.clearLocalCanvas(managed);
      }
      this.requestBatchedOrImmediateRender();
    }
  }

  notifyPositionChanged(el?: HTMLElement): void {
    if (this.disposed) {
      return;
    }
    if (el) {
      const managed = this.surfaces.get(el);
      if (managed) {
        managed.geometryDirty = true;
      } else {
        return;
      }
    } else {
      this.allGeometryDirty = true;
    }

    if (
      !this.suspended &&
      this.config.enabled &&
      this.surfaces.size > 0 &&
      (this.envelope > 0.001 || (this.hasCursor && this.targetEnvelope > 0))
    ) {
      if (this.batchDepth > 0) {
        this.batchRenderPending = true;
      } else if (this.rafId === null && this.envelope > 0.001) {
        this.renderFrame();
      } else {
        this.ensureLoopRunning();
      }
    }
  }

  /**
   * O(1) guard against Frame-0 point-light desync (for example when a pre-ResizeObserver rAF tick
   * sampled a transient un-intercepted natural height before SmoothHeight WAAPI snapped back).
   * No-op when last rendered box already matches `(expectedW, expectedH)`; triggers a coalesced
   * synchronous pre-paint re-render when diverged.
   */
  reconcileSurfaceBoxIfStale(
    el: HTMLElement,
    expectedW: number,
    expectedH: number
  ): void {
    if (
      this.disposed ||
      this.suspended ||
      !this.config.enabled ||
      this.envelope <= 0.002 ||
      !Number.isFinite(expectedW) ||
      !Number.isFinite(expectedH) ||
      expectedW < 2 ||
      expectedH < 2
    ) {
      return;
    }
    const managed = this.surfaces.get(el);
    if (!managed || !managed.descriptor.enabled || managed.descriptor.culledByViewport) {
      return;
    }
    const widthDiverged =
      managed.rectWidth > 0 && Math.abs(managed.rectWidth - expectedW) > 1.5;
    const heightDiverged =
      managed.rectHeight > 0 && Math.abs(managed.rectHeight - expectedH) > 1.5;
    if (!widthDiverged && !heightDiverged) {
      return;
    }
    managed.geometryDirty = true;
    this.allGeometryDirty = true;
    if (this.batchDepth > 0) {
      this.batchRenderPending = true;
      this.batchFlushSyncPending = true;
    } else {
      this.renderFrame();
    }
  }

  detachSurface(el: HTMLElement): void {
    const managed = this.surfaces.get(el);
    if (!managed) {
      return;
    }
    this.releaseSurfaceShadowRoot(managed);
    this.disposeLocalCanvas(managed);
    this.deleteSurfaceTextureFromLayer(this.rimLayer, el);
    this.deleteSurfaceTextureFromLayer(this.dodgeLayer, el);
    this.deleteSurfaceTextureFromLayer(this.rootRimLayer, el);
    this.deleteSurfaceTextureFromLayer(this.localGlLayer, el);
    this.surfaces.delete(el);
    this.orderDirty = true;

    if (!this.hasAnyLayerKind('root-underlay')) {
      this.disposeRootUnderlayLayers();
    }
    if (!this.hasAnyLayerKind('overlay')) {
      this.disposeOverlayLayers();
    }

    if (this.surfaces.size === 0) {
      this.clearTransitionTracking();
      this.stopLoop();
      this.clearOverlay();
    } else {
      this.requestBatchedOrImmediateRender();
    }
  }

  updateConfig(
    patch: Partial<SoftGlassPointLightConfig> | PointLightPresetName
  ): void {
    if (this.disposed) {
      return;
    }
    const resolvedPatch = isPointLightPresetName(patch)
      ? POINT_LIGHT_PRESETS[patch]
      : patch;
    this.config = mergePointLightConfig(this.config, resolvedPatch);

    this.lutBytes = buildColorLutBytes(
      this.config.colorMode,
      this.config.solidColor,
      this.config.sectorStops
    );
    if (this.rimLayer) {
      this.rimLayer.lutDirty = true;
    }
    if (this.dodgeLayer) {
      this.dodgeLayer.lutDirty = true;
    }
    if (this.rootRimLayer) {
      this.rootRimLayer.lutDirty = true;
    }
    if (this.localGlLayer) {
      this.localGlLayer.lutDirty = true;
    }

    if (!this.config.enabled) {
      this.clearTransitionTracking();
      this.stopLoop();
      this.envelope = 0;
      this.visibleLitSurfaces = 0;
      this.clearOverlay();
      return;
    }

    let hasEnabledSurface = false;
    for (const managed of this.surfaces.values()) {
      if (
        managed.descriptor.enabled &&
        managed.descriptor.localWidth >= 2 &&
        managed.descriptor.localHeight >= 2
      ) {
        hasEnabledSurface = true;
        break;
      }
    }

    if (hasEnabledSurface) {
      this.ensureListeners();
      this.ensureBackend();
    }

    if (this.config.volumetricDodge <= 0.001) {
      if (this.dodgeLayer) {
        this.clearWebGL2Layer(this.dodgeLayer);
      }
    }

    if (!this.suspended && this.hasCursor && this.targetEnvelope > 0) {
      if (this.envelope > 0.002) {
        this.renderFrame();
      }
      this.ensureLoopRunning();
    }
  }

  getConfig(): SoftGlassPointLightConfig {
    return clonePointLightConfig(this.config);
  }

  setCursor(
    x: number,
    y: number,
    insideViewport = true,
    immediate = false
  ): void {
    if (this.disposed) {
      return;
    }
    this.setCursorInternal(x, y, insideViewport, immediate);
  }

  /**
   * When driven by an external dual-source coordinator (such as `@apogee/kernel`'s `HostPointerHub`),
   * detaches redundant document-level pointer listeners so only geometry/scroll/transition listeners
   * remain active and external `setCursor(...)` calls have sole ownership of pointer state.
   */
  setExternalPointerControlled(controlled: boolean): void {
    if (this.disposed || this.externalPointerControlled === controlled) {
      return;
    }
    this.externalPointerControlled = controlled;
    if (controlled) {
      this.detachPointerListeners();
    } else if (this.listenersAttached) {
      this.attachPointerListeners();
    }
  }

  isExternalPointerControlled(): boolean {
    return this.externalPointerControlled;
  }

  getStats(): PointLightStats {
    return {
      active: this.rafId !== null,
      visibleLitSurfaces: this.visibleLitSurfaces,
      currentX: Math.round(this.currentX * 100) / 100,
      currentY: Math.round(this.currentY * 100) / 100,
      envelope: Math.round(this.envelope * 10000) / 10000,
      fps: this.rafId !== null ? Math.round(this.smoothedFps * 10) / 10 : 0,
      backend: this.backend,
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearTransitionTracking();
    this.stopLoop();
    this.removeListeners();

    for (const managed of this.surfaces.values()) {
      this.releaseSurfaceShadowRoot(managed);
      this.disposeLocalCanvas(managed);
      managed.clipAncestors = [];
      managed.stackingPath = [];
    }
    this.shadowRootListenerCounts.clear();
    this.attachedShadowRoots.clear();
    this.surfaces.clear();
    this.orderedSurfaces = [];
    this.occluderRects = [];

    this.disposeOverlayLayers();
    this.disposeRootUnderlayLayers();

    if (this.localGlLayer) {
      this.disposeWebGL2Layer(this.localGlLayer);
      this.localGlLayer = null;
    }
    this.localUnderlayInitialized = false;
    this.localFallbackEnabled = false;

    this.backend = 'none';
  }

  private nowMs(): number {
    const win = this.doc.defaultView ?? globalThis;
    return win.performance && typeof win.performance.now === 'function'
      ? win.performance.now()
      : Date.now();
  }

  private markAllAncestorsDirty(): void {
    for (const s of this.surfaces.values()) {
      s.ancestorsDirty = true;
    }
  }

  private clearTransitionTracking(): void {
    this.activeTransitions = 0;
    this.transitionTrackingActive = false;
    this.transitionTrackUntilTs = 0;
    this.transitionTrackRemainingMs = 0;
  }

  private beginTransitionTrack(): void {
    if (this.disposed) {
      return;
    }
    const now = this.nowMs();
    this.activeTransitions += 1;
    this.transitionTrackingActive = true;
    this.transitionTrackUntilTs = Math.max(
      this.transitionTrackUntilTs,
      now + MAX_TRANSITION_TRACK_MS
    );
    this.transitionTrackRemainingMs = MAX_TRANSITION_TRACK_MS;
    this.allGeometryDirty = true;
    this.markAllAncestorsDirty();

    if (
      !this.suspended &&
      this.config.enabled &&
      this.surfaces.size > 0 &&
      (this.envelope > 0.001 || (this.hasCursor && this.targetEnvelope > 0))
    ) {
      this.ensureLoopRunning();
    }
  }

  private endTransitionTrack(): void {
    if (this.disposed) {
      return;
    }
    if (this.activeTransitions > 0) {
      this.activeTransitions -= 1;
    }
    this.allGeometryDirty = true;
    this.markAllAncestorsDirty();

    if (this.activeTransitions === 0) {
      this.transitionTrackingActive = false;
      this.transitionTrackUntilTs = 0;
      this.transitionTrackRemainingMs = 0;
    }

    if (
      !this.suspended &&
      this.config.enabled &&
      this.surfaces.size > 0 &&
      this.envelope > 0.001 &&
      this.rafId === null
    ) {
      this.renderFrame();
    }
  }

  private setCursorInternal(
    x: number,
    y: number,
    insideViewport: boolean,
    immediate: boolean
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return;
    }

    if (
      insideViewport &&
      (!this.hasCursor ||
        this.targetEnvelope <= 0 ||
        x !== this.targetX ||
        y !== this.targetY)
    ) {
      if (this.rafId === null) {
        this.markAllAncestorsDirty();
      }
      this.allGeometryDirty = true;
    }

    this.targetX = x;
    this.targetY = y;
    this.targetEnvelope = insideViewport ? 1 : 0;

    if (!this.hasCursor || immediate) {
      this.hasCursor = true;
      this.currentX = x;
      this.currentY = y;
      if (immediate) {
        this.envelope = insideViewport && this.config.enabled ? 1 : 0;
        if (!this.suspended && this.config.enabled && this.surfaces.size > 0) {
          this.ensureBackend();
          if (this.envelope > 0.001) {
            this.renderFrame();
          } else {
            this.clearOverlay();
            this.stopLoop();
            return;
          }
        }
        if (!this.transitionTrackingActive) {
          this.stopLoop();
          return;
        }
      }
    }

    if (!this.suspended && this.config.enabled && this.surfaces.size > 0) {
      this.ensureLoopRunning();
    }
  }

  private resolveElementShadowRoot(el: HTMLElement): ShadowRoot | null {
    if (typeof el.getRootNode !== 'function') {
      return null;
    }
    const root = el.getRootNode();
    if (root && root !== this.doc && 'host' in root && typeof root.addEventListener === 'function') {
      return root as ShadowRoot;
    }
    return null;
  }

  private attachShadowRootListeners(sr: ShadowRoot): void {
    if (this.attachedShadowRoots.has(sr) || this.disposed) {
      return;
    }
    // CSS TransitionEvent / AnimationEvent / scroll are non-composed (event.composed === false)
    // and never cross a ShadowRoot boundary onto document; bind capture listeners per active ShadowRoot.
    sr.addEventListener('scroll', this.onDocumentScroll, { capture: true, passive: true });
    sr.addEventListener('transitionrun', this.onTransitionRun, { capture: true, passive: true });
    sr.addEventListener('transitionend', this.onTransitionFinish, { capture: true, passive: true });
    sr.addEventListener('transitioncancel', this.onTransitionFinish, { capture: true, passive: true });
    sr.addEventListener('animationstart', this.onAnimationStart, { capture: true, passive: true });
    sr.addEventListener('animationend', this.onAnimationFinish, { capture: true, passive: true });
    sr.addEventListener('animationcancel', this.onAnimationFinish, { capture: true, passive: true });
    this.attachedShadowRoots.add(sr);
  }

  private detachShadowRootListeners(sr: ShadowRoot): void {
    if (!this.attachedShadowRoots.has(sr)) {
      return;
    }
    sr.removeEventListener('scroll', this.onDocumentScroll, true);
    sr.removeEventListener('transitionrun', this.onTransitionRun, true);
    sr.removeEventListener('transitionend', this.onTransitionFinish, true);
    sr.removeEventListener('transitioncancel', this.onTransitionFinish, true);
    sr.removeEventListener('animationstart', this.onAnimationStart, true);
    sr.removeEventListener('animationend', this.onAnimationFinish, true);
    sr.removeEventListener('animationcancel', this.onAnimationFinish, true);
    this.attachedShadowRoots.delete(sr);
  }

  private retainShadowRoot(sr: ShadowRoot): void {
    const prev = this.shadowRootListenerCounts.get(sr) ?? 0;
    this.shadowRootListenerCounts.set(sr, prev + 1);
    if (prev === 0 && this.listenersAttached) {
      this.attachShadowRootListeners(sr);
    }
  }

  private releaseShadowRoot(sr: ShadowRoot): void {
    const prev = this.shadowRootListenerCounts.get(sr) ?? 0;
    if (prev <= 1) {
      this.shadowRootListenerCounts.delete(sr);
      this.detachShadowRootListeners(sr);
    } else {
      this.shadowRootListenerCounts.set(sr, prev - 1);
    }
  }

  private syncSurfaceShadowRoot(managed: ManagedLightSurface): void {
    const nextSr = this.resolveElementShadowRoot(managed.element);
    if (managed.shadowRoot === nextSr) {
      if (nextSr && this.listenersAttached) {
        this.attachShadowRootListeners(nextSr);
      }
      return;
    }
    if (managed.shadowRoot) {
      this.releaseShadowRoot(managed.shadowRoot);
    }
    managed.shadowRoot = nextSr;
    if (nextSr) {
      this.retainShadowRoot(nextSr);
    }
  }

  private releaseSurfaceShadowRoot(managed: ManagedLightSurface): void {
    if (!managed.shadowRoot) {
      return;
    }
    this.releaseShadowRoot(managed.shadowRoot);
    managed.shadowRoot = null;
  }

  private attachPointerListeners(): void {
    if (this.disposed || this.externalPointerControlled || this.pointerListenersAttached) {
      return;
    }
    const root = this.doc.documentElement;
    const win = this.doc.defaultView;
    if (!root) {
      return;
    }
    this.doc.addEventListener('pointermove', this.onPointerMove, {
      passive: true,
      capture: true,
    });
    root.addEventListener('pointerenter', this.onPointerEnter, { passive: true });
    root.addEventListener('pointerleave', this.onPointerLeave, { passive: true });
    if (win) {
      win.addEventListener('mouseout', this.onWindowMouseOut, { passive: true });
    }
    this.pointerListenersAttached = true;
  }

  private detachPointerListeners(): void {
    if (!this.pointerListenersAttached) {
      return;
    }
    const root = this.doc.documentElement;
    const win = this.doc.defaultView;
    this.doc.removeEventListener('pointermove', this.onPointerMove, true);
    if (root) {
      root.removeEventListener('pointerenter', this.onPointerEnter);
      root.removeEventListener('pointerleave', this.onPointerLeave);
    }
    if (win) {
      win.removeEventListener('mouseout', this.onWindowMouseOut);
    }
    this.pointerListenersAttached = false;
  }

  private ensureListeners(): void {
    if (this.disposed) {
      return;
    }
    if (this.listenersAttached) {
      if (!this.externalPointerControlled) {
        this.attachPointerListeners();
      }
      for (const sr of this.shadowRootListenerCounts.keys()) {
        this.attachShadowRootListeners(sr);
      }
      return;
    }
    const root = this.doc.documentElement;
    const win = this.doc.defaultView;
    if (!root) {
      return;
    }
    this.doc.addEventListener('scroll', this.onDocumentScroll, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('transitionrun', this.onTransitionRun, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('transitionend', this.onTransitionFinish, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('transitioncancel', this.onTransitionFinish, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('animationstart', this.onAnimationStart, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('animationend', this.onAnimationFinish, {
      capture: true,
      passive: true,
    });
    this.doc.addEventListener('animationcancel', this.onAnimationFinish, {
      capture: true,
      passive: true,
    });
    if (win) {
      win.addEventListener('resize', this.onWindowResize, { passive: true });
    }
    this.listenersAttached = true;
    if (!this.externalPointerControlled) {
      this.attachPointerListeners();
    }
    for (const sr of this.shadowRootListenerCounts.keys()) {
      this.attachShadowRootListeners(sr);
    }
  }

  private removeListeners(): void {
    for (const sr of Array.from(this.attachedShadowRoots)) {
      this.detachShadowRootListeners(sr);
    }
    this.detachPointerListeners();
    if (!this.listenersAttached) {
      return;
    }
    const win = this.doc.defaultView;
    this.doc.removeEventListener('scroll', this.onDocumentScroll, true);
    this.doc.removeEventListener('transitionrun', this.onTransitionRun, true);
    this.doc.removeEventListener('transitionend', this.onTransitionFinish, true);
    this.doc.removeEventListener('transitioncancel', this.onTransitionFinish, true);
    this.doc.removeEventListener('animationstart', this.onAnimationStart, true);
    this.doc.removeEventListener('animationend', this.onAnimationFinish, true);
    this.doc.removeEventListener('animationcancel', this.onAnimationFinish, true);
    if (win) {
      win.removeEventListener('resize', this.onWindowResize);
    }
    this.listenersAttached = false;
  }

  private resolveSurfaceLayer(
    desc: PointLightSurfaceDescriptor
  ): SoftGlassPointLightLayer {
    return desc.pointLightLayer ?? 'overlay';
  }

  private hasAnyLayerKind(kind: SoftGlassPointLightLayer): boolean {
    for (const managed of this.surfaces.values()) {
      if (this.resolveSurfaceLayer(managed.descriptor) === kind) {
        return true;
      }
    }
    return false;
  }

  private getFirstRootUnderlayAnchor(): HTMLElement | null {
    for (const managed of this.surfaces.values()) {
      if (
        this.resolveSurfaceLayer(managed.descriptor) === 'root-underlay' &&
        managed.element.isConnected
      ) {
        return managed.element;
      }
    }
    return null;
  }

  private updateBackendLabel(): void {
    if (this.rimLayer || this.rootRimLayer || this.localGlLayer) {
      this.backend = 'webgl2';
    } else if (
      this.ctx2dFallback ||
      this.rootCtx2dFallback ||
      this.localFallbackEnabled
    ) {
      this.backend = 'canvas2d';
    } else {
      this.backend = 'none';
    }
  }

  private disposeLocalCanvas(managed: ManagedLightSurface): void {
    if (managed.localCanvas && managed.localCanvas.parentNode) {
      managed.localCanvas.parentNode.removeChild(managed.localCanvas);
    }
    managed.localCanvas = null;
    managed.localCtx2d = null;
    managed.localCleared = true;
    managed.localVisible = false;
  }

  private clearLocalCanvas(managed: ManagedLightSurface): void {
    if (!managed.localCanvas) {
      return;
    }
    if (!managed.localCleared && managed.localCtx2d) {
      managed.localCtx2d.clearRect(
        0,
        0,
        managed.localCanvas.width,
        managed.localCanvas.height
      );
      managed.localCleared = true;
    }
    if (managed.localVisible) {
      managed.localCanvas.style.setProperty('display', 'none');
      managed.localVisible = false;
    }
  }

  private ensureLocalCanvasMounted(
    managed: ManagedLightSurface
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (this.disposed || !managed.element.isConnected || !managed.element.parentNode) {
      return null;
    }
    if (!managed.localCanvas) {
      const canvas = this.doc.createElement('canvas');
      canvas.className = 'sg-point-light-local';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.setAttribute('data-apogee-owned', '1');
      canvas.setAttribute('data-apogee-glass-light', '1');
      canvas.style.setProperty('position', 'absolute');
      canvas.style.setProperty('left', '0px');
      canvas.style.setProperty('top', '0px');
      canvas.style.setProperty('pointer-events', 'none');
      canvas.style.setProperty(
        'z-index',
        String(DEFAULT_POINT_LIGHT_LOCAL_UNDERLAY_Z_INDEX)
      );
      canvas.style.setProperty('background', 'transparent');
      canvas.style.setProperty('display', 'none');
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      if (!ctx) {
        return null;
      }
      managed.localCanvas = canvas;
      managed.localCtx2d = ctx;
      managed.localCleared = true;
      managed.localVisible = false;
    }
    const canvas = managed.localCanvas;
    const ctx = managed.localCtx2d;
    if (!ctx) {
      return null;
    }
    if (canvas.previousSibling !== managed.element) {
      managed.element.after(canvas);
    }
    return { canvas, ctx };
  }

  private disposeOverlayLayers(): void {
    if (this.dodgeLayer) {
      this.disposeWebGL2Layer(this.dodgeLayer);
      this.dodgeLayer = null;
    }
    if (this.rimLayer) {
      this.disposeWebGL2Layer(this.rimLayer);
      this.rimLayer = null;
    }
    if (this.fallbackCanvas && this.fallbackCanvas.parentNode) {
      this.fallbackCanvas.parentNode.removeChild(this.fallbackCanvas);
    }
    this.fallbackCanvas = null;
    this.ctx2dFallback = null;
    this.fallbackCleared = true;
    this.overlayInitialized = false;
    this.dodgeInitFailed = false;
    this.updateBackendLabel();
  }

  private disposeRootUnderlayLayers(): void {
    if (this.rootRimLayer) {
      this.disposeWebGL2Layer(this.rootRimLayer);
      this.rootRimLayer = null;
    }
    if (this.rootFallbackCanvas && this.rootFallbackCanvas.parentNode) {
      this.rootFallbackCanvas.parentNode.removeChild(this.rootFallbackCanvas);
    }
    this.rootFallbackCanvas = null;
    this.rootCtx2dFallback = null;
    this.rootFallbackCleared = true;
    this.rootUnderlayInitialized = false;
    this.updateBackendLabel();
  }

  private createOverlayCanvas(
    className: string,
    zIndex: number,
    blendMode: 'normal' | 'color-dodge'
  ): HTMLCanvasElement {
    const canvas = this.doc.createElement('canvas');
    canvas.className = className;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.setAttribute('data-apogee-owned', '1');
    canvas.style.setProperty('position', 'fixed');
    canvas.style.setProperty('left', '0');
    canvas.style.setProperty('top', '0');
    canvas.style.setProperty('width', '100%');
    canvas.style.setProperty('height', '100%');
    canvas.style.setProperty('pointer-events', 'none');
    canvas.style.setProperty('z-index', String(zIndex));
    canvas.style.setProperty('background', 'transparent');
    if (blendMode !== 'normal') {
      canvas.style.setProperty('mix-blend-mode', blendMode);
    }
    return canvas;
  }

  private mountCanvasIfDisconnected(canvas: HTMLCanvasElement | null): void {
    if (!canvas || this.disposed || canvas.isConnected) {
      return;
    }
    const target = this.doc.body ?? this.doc.documentElement;
    if (target) {
      target.appendChild(canvas);
      this.viewportDirty = true;
      this.allGeometryDirty = true;
    }
  }

  private ensureRootUnderlayMounted(anchorEl: HTMLElement | null): void {
    if (this.disposed) {
      return;
    }
    if (anchorEl && anchorEl.isConnected && anchorEl.parentNode) {
      if (this.rootRimLayer) {
        if (this.rootRimLayer.canvas.previousSibling !== anchorEl) {
          anchorEl.after(this.rootRimLayer.canvas);
          this.viewportDirty = true;
        }
      } else if (this.rootFallbackCanvas) {
        if (this.rootFallbackCanvas.previousSibling !== anchorEl) {
          anchorEl.after(this.rootFallbackCanvas);
          this.viewportDirty = true;
        }
      }
      return;
    }
    if (this.rootRimLayer) {
      this.mountCanvasIfDisconnected(this.rootRimLayer.canvas);
    }
    if (this.rootFallbackCanvas) {
      this.mountCanvasIfDisconnected(this.rootFallbackCanvas);
    }
  }

  private ensureOverlaysMounted(): void {
    if (this.dodgeLayer) {
      this.mountCanvasIfDisconnected(this.dodgeLayer.canvas);
    }
    if (this.rimLayer) {
      this.mountCanvasIfDisconnected(this.rimLayer.canvas);
    }
    if (this.fallbackCanvas) {
      this.mountCanvasIfDisconnected(this.fallbackCanvas);
    }
    if (this.rootRimLayer || this.rootFallbackCanvas) {
      this.ensureRootUnderlayMounted(this.getFirstRootUnderlayAnchor());
    }
  }

  private initWebGL2Layer(
    className: string,
    zIndex: number,
    blendMode: 'normal' | 'color-dodge',
    mountMode: 'body' | 'root-anchor' | 'offscreen' = 'body',
    anchorEl?: HTMLElement | null
  ): WebGL2LayerState | null {
    const canvas =
      mountMode === 'offscreen'
        ? this.doc.createElement('canvas')
        : this.createOverlayCanvas(className, zIndex, blendMode);

    if (mountMode === 'offscreen') {
      canvas.width = 512;
      canvas.height = 256;
    } else {
      if (mountMode === 'root-anchor' && anchorEl && anchorEl.isConnected && anchorEl.parentNode) {
        anchorEl.after(canvas);
        this.viewportDirty = true;
        this.allGeometryDirty = true;
      } else {
        this.mountCanvasIfDisconnected(canvas);
      }
      this.syncViewportMetrics();
      canvas.width = this.fbWidth;
      canvas.height = this.fbHeight;
    }

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }

    if (!gl) {
      if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      return null;
    }

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      return null;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      return null;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      return null;
    }

    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    const lutTex = gl.createTexture();
    if (!vao || !buf || !lutTex) {
      if (vao) gl.deleteVertexArray(vao);
      if (buf) gl.deleteBuffer(buf);
      if (lutTex) gl.deleteTexture(lutTex);
      gl.deleteProgram(prog);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      return null;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW
    );
    const uvLoc = gl.getAttribLocation(prog, 'aUv');
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    const uniforms: UniformLocations = {
      uNormalTex: gl.getUniformLocation(prog, 'uNormalTex'),
      uLutTex: gl.getUniformLocation(prog, 'uLutTex'),
      uQuadRect: gl.getUniformLocation(prog, 'uQuadRect'),
      uQuadPad: gl.getUniformLocation(prog, 'uQuadPad'),
      uViewportSize: gl.getUniformLocation(prog, 'uViewportSize'),
      uLightPos: gl.getUniformLocation(prog, 'uLightPos'),
      uLightZ: gl.getUniformLocation(prog, 'uLightZ'),
      uLightRadius: gl.getUniformLocation(prog, 'uLightRadius'),
      uIntensity: gl.getUniformLocation(prog, 'uIntensity'),
      uBevelSpecular: gl.getUniformLocation(prog, 'uBevelSpecular'),
      uRoughness: gl.getUniformLocation(prog, 'uRoughness'),
      uFrostedScatter: gl.getUniformLocation(prog, 'uFrostedScatter'),
      uRimWidth: gl.getUniformLocation(prog, 'uRimWidth'),
      uCollimation: gl.getUniformLocation(prog, 'uCollimation'),
      uLightInside: gl.getUniformLocation(prog, 'uLightInside'),
      uOrthogonalDim: gl.getUniformLocation(prog, 'uOrthogonalDim'),
      uVolumetricDodge: gl.getUniformLocation(prog, 'uVolumetricDodge'),
      uSdfRangePx: gl.getUniformLocation(prog, 'uSdfRangePx'),
      uZeroLevel: gl.getUniformLocation(prog, 'uZeroLevel'),
      uSectorRotRad: gl.getUniformLocation(prog, 'uSectorRotRad'),
      uRenderRole: gl.getUniformLocation(prog, 'uRenderRole'),
      uShapeKind: gl.getUniformLocation(prog, 'uShapeKind'),
      uShapeParams0: gl.getUniformLocation(prog, 'uShapeParams0'),
      uShapeParams1: gl.getUniformLocation(prog, 'uShapeParams1'),
      uShapeFlip: gl.getUniformLocation(prog, 'uShapeFlip'),
      uOpenEdges: gl.getUniformLocation(prog, 'uOpenEdges'),
      uExcludeCount: gl.getUniformLocation(prog, 'uExcludeCount'),
      uExcludeRects:
        gl.getUniformLocation(prog, 'uExcludeRects[0]') ??
        gl.getUniformLocation(prog, 'uExcludeRects'),
      uExcludeRadii:
        gl.getUniformLocation(prog, 'uExcludeRadii[0]') ??
        gl.getUniformLocation(prog, 'uExcludeRadii'),
    };

    return {
      canvas,
      gl,
      program: prog,
      vao,
      quadBuffer: buf,
      lutTexture: lutTex,
      uniforms,
      surfaceTextures: new Map<HTMLElement, SurfaceTextureEntry>(),
      lutDirty: true,
      cleared: true,
    };
  }

  private disposeWebGL2Layer(layer: WebGL2LayerState): void {
    const gl = layer.gl;
    for (const entry of layer.surfaceTextures.values()) {
      gl.deleteTexture(entry.texture);
    }
    layer.surfaceTextures.clear();
    gl.deleteTexture(layer.lutTexture);
    gl.deleteBuffer(layer.quadBuffer);
    gl.deleteVertexArray(layer.vao);
    gl.deleteProgram(layer.program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    if (layer.canvas.parentNode) {
      layer.canvas.parentNode.removeChild(layer.canvas);
    }
  }

  private deleteSurfaceTextureFromLayer(
    layer: WebGL2LayerState | null,
    el: HTMLElement
  ): void {
    if (!layer) {
      return;
    }
    const entry = layer.surfaceTextures.get(el);
    if (entry) {
      layer.gl.deleteTexture(entry.texture);
      layer.surfaceTextures.delete(el);
    }
  }

  private ensureBackend(): void {
    if (this.disposed) {
      return;
    }

    let hasOverlay = false;
    let hasRootUnderlay = false;
    let hasLocalUnderlay = false;
    let rootAnchor: HTMLElement | null = null;
    for (const managed of this.surfaces.values()) {
      if (!managed.descriptor.enabled) {
        continue;
      }
      const kind = this.resolveSurfaceLayer(managed.descriptor);
      if (kind === 'overlay') {
        hasOverlay = true;
      } else if (kind === 'root-underlay') {
        hasRootUnderlay = true;
        if (!rootAnchor && managed.element.isConnected) {
          rootAnchor = managed.element;
        }
      } else {
        hasLocalUnderlay = true;
      }
    }

    // 1. Legacy / standalone top-level overlay pipeline (strictly lazy — never mounted when unused)
    if (hasOverlay) {
      if (!this.overlayInitialized) {
        this.overlayInitialized = true;
        const rim = this.initWebGL2Layer(
          'sg-point-light-overlay',
          this.overlayZIndex,
          'normal',
          'body'
        );
        if (rim) {
          this.rimLayer = rim;
        } else {
          const fbCanvas = this.createOverlayCanvas(
            'sg-point-light-overlay',
            this.overlayZIndex,
            'normal'
          );
          fbCanvas.style.setProperty('mix-blend-mode', 'screen');
          this.mountCanvasIfDisconnected(fbCanvas);
          this.syncViewportMetrics();
          fbCanvas.width = this.fbWidth;
          fbCanvas.height = this.fbHeight;
          let ctx2d: CanvasRenderingContext2D | null = null;
          try {
            ctx2d = fbCanvas.getContext('2d');
          } catch {
            ctx2d = null;
          }
          if (ctx2d) {
            this.fallbackCanvas = fbCanvas;
            this.ctx2dFallback = ctx2d;
          } else {
            if (fbCanvas.parentNode) {
              fbCanvas.parentNode.removeChild(fbCanvas);
            }
            this.fallbackCanvas = null;
            this.ctx2dFallback = null;
          }
        }
      }
      if (
        this.rimLayer &&
        !this.dodgeLayer &&
        !this.dodgeInitFailed &&
        this.config.volumetricDodge > 0.001
      ) {
        const dodge = this.initWebGL2Layer(
          'sg-point-light-dodge',
          this.dodgeZIndex,
          'color-dodge',
          'body'
        );
        if (dodge) {
          this.dodgeLayer = dodge;
        } else {
          this.dodgeInitFailed = true;
        }
      }
    }

    // 2. Plane 1 Root-Underlay pipeline (single-pass uRenderRole=3 premultiplied hardware-additive
    //    at z-index: -1 immediately after Region A, matching Plane 2 & Console 1:1 across all backgrounds)
    if (hasRootUnderlay) {
      if (!this.rootUnderlayInitialized) {
        this.rootUnderlayInitialized = true;
        const rim = this.initWebGL2Layer(
          'sg-point-light-root-overlay',
          DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX,
          'normal',
          'root-anchor',
          rootAnchor
        );
        if (rim) {
          this.rootRimLayer = rim;
        } else {
          const fbCanvas = this.createOverlayCanvas(
            'sg-point-light-root-overlay',
            DEFAULT_POINT_LIGHT_ROOT_UNDERLAY_Z_INDEX,
            'normal'
          );
          fbCanvas.style.setProperty('mix-blend-mode', 'screen');
          if (rootAnchor && rootAnchor.isConnected && rootAnchor.parentNode) {
            rootAnchor.after(fbCanvas);
          } else {
            this.mountCanvasIfDisconnected(fbCanvas);
          }
          this.syncViewportMetrics();
          fbCanvas.width = this.fbWidth;
          fbCanvas.height = this.fbHeight;
          let ctx2d: CanvasRenderingContext2D | null = null;
          try {
            ctx2d = fbCanvas.getContext('2d');
          } catch {
            ctx2d = null;
          }
          if (ctx2d) {
            this.rootFallbackCanvas = fbCanvas;
            this.rootCtx2dFallback = ctx2d;
          } else {
            if (fbCanvas.parentNode) {
              fbCanvas.parentNode.removeChild(fbCanvas);
            }
            this.rootFallbackCanvas = null;
            this.rootCtx2dFallback = null;
          }
        }
      }
    }

    // 3. Plane 2 Local-Underlay pipeline (single shared detached offscreen WebGL2 renderer)
    if (hasLocalUnderlay && !this.localUnderlayInitialized) {
      this.localUnderlayInitialized = true;
      const localGl = this.initWebGL2Layer(
        'sg-point-light-local-offscreen',
        0,
        'normal',
        'offscreen'
      );
      if (localGl) {
        this.localGlLayer = localGl;
        this.localFallbackEnabled = false;
      } else {
        this.localGlLayer = null;
        this.localFallbackEnabled = true;
      }
    }

    this.updateBackendLabel();
    this.ensureOverlaysMounted();
  }

  private syncViewportMetrics(): void {
    if (!this.viewportDirty) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const root = this.doc.documentElement;
    const nextW = Math.max(1, root?.clientWidth || win.innerWidth || 1);
    const nextH = Math.max(1, root?.clientHeight || win.innerHeight || 1);
    const nextDpr = clamp(win.devicePixelRatio || 1, 1, MAX_OVERLAY_DPR);
    const nextFbW = Math.max(1, Math.round(nextW * nextDpr));
    const nextFbH = Math.max(1, Math.round(nextH * nextDpr));

    this.vpWidth = nextW;
    this.vpHeight = nextH;
    this.dpr = nextDpr;
    this.fbWidth = nextFbW;
    this.fbHeight = nextFbH;

    const resizeLayer = (layer: WebGL2LayerState | null): void => {
      if (!layer) {
        return;
      }
      if (layer.canvas.width !== nextFbW || layer.canvas.height !== nextFbH) {
        layer.canvas.width = nextFbW;
        layer.canvas.height = nextFbH;
        layer.cleared = true;
      }
    };

    resizeLayer(this.dodgeLayer);
    resizeLayer(this.rimLayer);
    resizeLayer(this.rootRimLayer);

    if (
      this.fallbackCanvas &&
      (this.fallbackCanvas.width !== nextFbW || this.fallbackCanvas.height !== nextFbH)
    ) {
      this.fallbackCanvas.width = nextFbW;
      this.fallbackCanvas.height = nextFbH;
      this.fallbackCleared = true;
    }
    if (
      this.rootFallbackCanvas &&
      (this.rootFallbackCanvas.width !== nextFbW || this.rootFallbackCanvas.height !== nextFbH)
    ) {
      this.rootFallbackCanvas.width = nextFbW;
      this.rootFallbackCanvas.height = nextFbH;
      this.rootFallbackCleared = true;
    }

    this.viewportDirty = false;
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    src: string
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) {
      return null;
    }
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private refreshOrderedSurfaces(): void {
    if (!this.orderDirty) {
      return;
    }
    const view = this.doc.defaultView;
    const styleCache = new Map<Element, CSSStyleDeclaration | null>();
    const list = Array.from(this.surfaces.values());
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      s.stackingPath = computeStackingPath(s.element, this.doc, view, styleCache);
    }
    list.sort((a, b) => compareStackingPaths(a.stackingPath, b.stackingPath));
    this.orderedSurfaces = list;
    this.orderDirty = false;
  }

  private refreshSurfaceGeometry(
    managed: ManagedLightSurface,
    styleCache: Map<Element, CSSStyleDeclaration | null>
  ): void {
    const el = managed.element;
    const view = this.doc.defaultView;
    const needClipAncestors = managed.ancestorsDirty;
    const ancestors: ClipAncestorEntry[] = needClipAncestors ? [] : managed.clipAncestors;
    let selfOpacity = 1;
    let ancOpacity = 1;

    const getCachedStyle = (node: Element): CSSStyleDeclaration | null => {
      if (styleCache.has(node)) {
        return styleCache.get(node) ?? null;
      }
      let cs: CSSStyleDeclaration | null = null;
      if (view && typeof view.getComputedStyle === 'function') {
        try {
          cs = view.getComputedStyle(node);
        } catch {
          cs = null;
        }
      }
      styleCache.set(node, cs);
      return cs;
    };

    if (view && typeof view.getComputedStyle === 'function') {
      const HtmlEl = view.HTMLElement ?? HTMLElement;
      const elCs = getCachedStyle(el);

      // Walk CSS containing-block chain for overflow clipping while keeping DOM-tree walk
      // for visibility/opacity inheritance:
      // - `position: fixed` escapes all intermediate overflow ancestors up to the nearest
      //   fixed containing block (transform/filter/backdrop-filter/perspective/contain/will-change)
      //   or the viewport (e.g. Base UI nested submenus inside scrollable parent menus).
      // - `position: absolute` escapes intermediate `position: static` non-CB overflow wrappers
      //   up to its nearest positioned or fixed-CB containing block.
      let clipSearch: 'in-flow' | 'absolute' | 'fixed' = 'in-flow';
      if (elCs) {
        const elPos = (elCs.position || '').trim().toLowerCase();
        if (elPos === 'fixed') {
          clipSearch = 'fixed';
        } else if (elPos === 'absolute') {
          clipSearch = 'absolute';
        }
        if (
          elCs.display === 'none' ||
          elCs.visibility === 'hidden' ||
          elCs.visibility === 'collapse'
        ) {
          selfOpacity = 0;
        } else if (elCs.opacity) {
          const op = Number.parseFloat(elCs.opacity);
          if (Number.isFinite(op)) {
            selfOpacity = clamp(op, 0, 1);
          }
        }
      }

      let cur: Element | null = getComposedParentElement(el);
      while (cur && cur !== this.doc.documentElement) {
        if (!needClipAncestors && selfOpacity * ancOpacity <= 0.005) {
          break;
        }
        const cs = getCachedStyle(cur);
        if (cs) {
          if (ancOpacity > 0.005) {
            if (
              cs.display === 'none' ||
              cs.visibility === 'hidden' ||
              cs.visibility === 'collapse'
            ) {
              ancOpacity = 0;
            } else if (cs.opacity) {
              const op = Number.parseFloat(cs.opacity);
              if (Number.isFinite(op)) {
                ancOpacity *= clamp(op, 0, 1);
              }
            }
          }
          if (needClipAncestors && cs.display !== 'contents') {
            const curPos = (cs.position || 'static').trim().toLowerCase();
            const fixedCB = isFixedContainingBlock(cs);
            const absCB = fixedCB || (curPos !== '' && curPos !== 'static');
            const reachedCB =
              clipSearch === 'in-flow' ||
              (clipSearch === 'absolute' && absCB) ||
              (clipSearch === 'fixed' && fixedCB);

            if (reachedCB) {
              if (cur !== this.doc.body && cur instanceof HtmlEl) {
                const { clipX, clipY } = resolveOverflowClipAxes(cs);
                if (clipX || clipY) {
                  ancestors.push({ element: cur, clipX, clipY });
                }
              }
              clipSearch =
                curPos === 'fixed'
                  ? 'fixed'
                  : curPos === 'absolute'
                    ? 'absolute'
                    : 'in-flow';
            }
          }
        }
        cur = getComposedParentElement(cur);
      }

      if (needClipAncestors) {
        managed.clipAncestors = ancestors;
        managed.ancestorsDirty = false;
      }
    } else if (needClipAncestors) {
      managed.clipAncestors = [];
      managed.ancestorsDirty = false;
    }

    managed.ancestorOpacity = ancOpacity <= 0.005 ? 0 : clamp(ancOpacity, 0, 1);
    const effOpacity = selfOpacity * ancOpacity;
    managed.effectiveOpacity = effOpacity <= 0.005 ? 0 : clamp(effOpacity, 0, 1);

    let r = el.getBoundingClientRect();
    let measureEl: HTMLElement = el;
    if (
      (r.width < 1 || r.height < 1) &&
      el.getAttribute('data-apogee-glass-plate') === '1' &&
      el.parentElement
    ) {
      measureEl = el.parentElement;
      r = measureEl.getBoundingClientRect();
    }
    managed.rectLeft = r.left;
    managed.rectTop = r.top;
    managed.rectWidth = r.width;
    managed.rectHeight = r.height;
    // Track untransformed CSS layout dimensions so local-underlay canvases mounted inside
    // hosts animating `transform: scale(...)` stay pixel-locked without double-scaling.
    let layW = measureEl.offsetWidth;
    let layH = measureEl.offsetHeight;
    if (
      (layW < 1 || layH < 1) &&
      measureEl.getAttribute('data-apogee-glass-plate') === '1' &&
      measureEl.parentElement
    ) {
      layW = measureEl.parentElement.offsetWidth;
      layH = measureEl.parentElement.offsetHeight;
    }
    managed.layoutWidth = layW >= 1 ? layW : r.width;
    managed.layoutHeight = layH >= 1 ? layH : r.height;

    let ancLeft = 0;
    let ancTop = 0;
    let ancRight = this.vpWidth;
    let ancBottom = this.vpHeight;

    for (let i = 0; i < managed.clipAncestors.length; i++) {
      const entry = managed.clipAncestors[i];
      const anc = entry.element;
      const ar = anc.getBoundingClientRect();
      const padL = anc.clientLeft || 0;
      const padT = anc.clientTop || 0;
      const innerL = ar.left + padL;
      const innerT = ar.top + padT;
      const innerR =
        anc.clientWidth > 0 ? innerL + anc.clientWidth : ar.right - padL;
      const innerB =
        anc.clientHeight > 0 ? innerT + anc.clientHeight : ar.bottom - padT;

      if (entry.clipX) {
        if (innerL > ancLeft) ancLeft = innerL;
        if (innerR < ancRight) ancRight = innerR;
      }
      if (entry.clipY) {
        if (innerT > ancTop) ancTop = innerT;
        if (innerB < ancBottom) ancBottom = innerB;
      }
    }

    managed.ancClipLeft = ancLeft;
    managed.ancClipTop = ancTop;
    managed.ancClipRight = ancRight;
    managed.ancClipBottom = ancBottom;
    managed.clipLeft = Math.max(ancLeft, r.left);
    managed.clipTop = Math.max(ancTop, r.top);
    managed.clipRight = Math.min(ancRight, r.right);
    managed.clipBottom = Math.min(ancBottom, r.bottom);
    managed.geometryDirty = false;
  }

  private ensureLoopRunning(): void {
    if (this.rafId !== null || this.disposed || this.suspended || !this.config.enabled) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      return;
    }
    this.cancelDeferredRender();
    this.lastFrameTs = this.nowMs();
    this.loopHasPrevFrameTs = false;

    const tick = (now: number): void => {
      if (this.disposed || this.suspended || !this.config.enabled) {
        this.rafId = null;
        this.smoothedFps = 0;
        return;
      }

      let frameElapsedMs: number;
      if (!this.loopHasPrevFrameTs) {
        this.loopHasPrevFrameTs = true;
        const diff = now - this.lastFrameTs;
        frameElapsedMs = diff >= 0 && diff <= 1000 ? diff : 16;
      } else {
        frameElapsedMs = Math.max(0, now - this.lastFrameTs);
      }
      const rawDt = Math.max(0.0005, frameElapsedMs / 1000);
      const dt = Math.min(rawDt, 0.1);
      this.lastFrameTs = now;

      const instFps = 1 / rawDt;
      this.smoothedFps =
        this.smoothedFps <= 0 ? instFps : this.smoothedFps * 0.85 + instFps * 0.15;

      const alpha = 1 - Math.exp(-Math.max(1, this.config.damping) * dt);
      this.currentX += (this.targetX - this.currentX) * alpha;
      this.currentY += (this.targetY - this.currentY) * alpha;

      const envRate = this.targetEnvelope > this.envelope ? 14 : 9;
      const envAlpha = 1 - Math.exp(-envRate * dt);
      this.envelope += (this.targetEnvelope - this.envelope) * envAlpha;

      if (this.envelope <= 0.002 && this.targetEnvelope === 0) {
        this.envelope = 0;
        this.clearTransitionTracking();
        this.allGeometryDirty = true;
        this.clearOverlay();
        this.rafId = null;
        this.smoothedFps = 0;
        return;
      }

      let stillTrackingTransitions = false;
      if (this.transitionTrackingActive) {
        this.transitionTrackRemainingMs = Math.max(
          0,
          this.transitionTrackRemainingMs - Math.min(frameElapsedMs, 100)
        );
        if (
          this.transitionTrackRemainingMs > 0 &&
          this.nowMs() < this.transitionTrackUntilTs
        ) {
          stillTrackingTransitions = true;
          this.allGeometryDirty = true;
        } else {
          this.clearTransitionTracking();
          this.allGeometryDirty = true;
          this.markAllAncestorsDirty();
        }
      }

      this.renderFrame();

      const posConverged =
        Math.hypot(this.targetX - this.currentX, this.targetY - this.currentY) < 0.08;
      const envConverged = Math.abs(this.targetEnvelope - this.envelope) < 0.002;

      if (posConverged && envConverged && !stillTrackingTransitions) {
        const needsSnapRender =
          this.currentX !== this.targetX ||
          this.currentY !== this.targetY ||
          this.envelope !== this.targetEnvelope;
        this.currentX = this.targetX;
        this.currentY = this.targetY;
        this.envelope = this.targetEnvelope;
        if (this.envelope <= 0.001) {
          this.clearOverlay();
        } else if (needsSnapRender) {
          this.renderFrame();
        }
        this.rafId = null;
        this.smoothedFps = 0;
        return;
      }

      this.rafId = raf.call(win, tick);
    };

    this.rafId = raf.call(win, tick);
  }

  private cancelDeferredRender(): void {
    if (this.deferredRenderRafId !== null) {
      const win = this.doc.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, this.deferredRenderRafId);
      }
      this.deferredRenderRafId = null;
    }
  }

  private scheduleDeferredRender(): void {
    if (
      this.disposed ||
      this.suspended ||
      !this.config.enabled ||
      this.rafId !== null ||
      this.deferredRenderRafId !== null
    ) {
      return;
    }
    const win = this.doc.defaultView ?? globalThis;
    const raf = win.requestAnimationFrame ?? globalThis.requestAnimationFrame;
    if (typeof raf !== 'function') {
      this.renderFrame();
      return;
    }
    this.deferredRenderRafId = raf.call(win, () => {
      this.deferredRenderRafId = null;
      if (!this.disposed && !this.suspended && this.rafId === null) {
        this.renderFrame();
      }
    });
  }

  private requestBatchedOrImmediateRender(): void {
    if (
      this.disposed ||
      this.suspended ||
      !this.config.enabled ||
      this.envelope <= 0.002 ||
      this.surfaces.size === 0
    ) {
      return;
    }
    if (this.batchDepth > 0) {
      this.batchRenderPending = true;
      return;
    }
    if (this.rafId !== null || this.deferredRenderRafId !== null) {
      return;
    }
    this.renderFrame();
  }

  private stopLoop(): void {
    this.cancelDeferredRender();
    this.batchRenderPending = false;
    this.batchFlushSyncPending = false;
    if (this.rafId !== null) {
      const win = this.doc.defaultView ?? globalThis;
      const caf = win.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;
      if (typeof caf === 'function') {
        caf.call(win, this.rafId);
      }
      this.rafId = null;
    }
    this.smoothedFps = 0;
  }

  private clearWebGL2Layer(layer: WebGL2LayerState | null): void {
    if (!layer || layer.cleared) {
      return;
    }
    const gl = layer.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.fbWidth, this.fbHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    layer.cleared = true;
  }

  private clearOverlay(): void {
    this.visibleLitSurfaces = 0;
    this.clearWebGL2Layer(this.dodgeLayer);
    this.clearWebGL2Layer(this.rimLayer);
    if (this.ctx2dFallback && !this.fallbackCleared) {
      this.ctx2dFallback.clearRect(0, 0, this.fbWidth, this.fbHeight);
      this.fallbackCleared = true;
    }
    this.clearWebGL2Layer(this.rootRimLayer);
    if (this.rootCtx2dFallback && !this.rootFallbackCleared) {
      this.rootCtx2dFallback.clearRect(0, 0, this.fbWidth, this.fbHeight);
      this.rootFallbackCleared = true;
    }
    for (const managed of this.surfaces.values()) {
      this.clearLocalCanvas(managed);
    }
  }

  private renderFrame(): void {
    this.cancelDeferredRender();
    if (
      this.suspended ||
      !this.config.enabled ||
      this.envelope <= 0.001 ||
      this.surfaces.size === 0
    ) {
      this.clearOverlay();
      return;
    }

    this.ensureBackend();
    this.syncViewportMetrics();
    this.refreshOrderedSurfaces();

    const forceRefreshAll = this.allGeometryDirty;
    this.allGeometryDirty = false;
    const frameStyleCache = new Map<Element, CSSStyleDeclaration | null>();

    const r = this.config.radius * 1.45;
    const lx = this.currentX;
    const ly = this.currentY;

    // Collect visible, in-range surfaces partitioned by compositing plane
    const overlayCandidates: ManagedLightSurface[] = [];
    const rootCandidates: ManagedLightSurface[] = [];
    const localCandidates: ManagedLightSurface[] = [];
    const litLocalSet = new Set<ManagedLightSurface>();

    for (let i = 0; i < this.orderedSurfaces.length; i++) {
      const managed = this.orderedSurfaces[i];
      const desc = managed.descriptor;
      if (
        !desc.enabled ||
        desc.culledByViewport ||
        !Number.isFinite(desc.localWidth) ||
        !Number.isFinite(desc.localHeight) ||
        desc.localWidth < 2 ||
        desc.localHeight < 2 ||
        !managed.element.isConnected
      ) {
        continue;
      }

      if (forceRefreshAll || managed.geometryDirty || managed.ancestorsDirty) {
        this.refreshSurfaceGeometry(managed, frameStyleCache);
      }

      if (
        !Number.isFinite(managed.effectiveOpacity) ||
        managed.effectiveOpacity <= 0.005 ||
        !Number.isFinite(managed.rectLeft) ||
        !Number.isFinite(managed.rectTop) ||
        !Number.isFinite(managed.rectWidth) ||
        !Number.isFinite(managed.rectHeight) ||
        !Number.isFinite(managed.clipLeft) ||
        !Number.isFinite(managed.clipTop) ||
        !Number.isFinite(managed.clipRight) ||
        !Number.isFinite(managed.clipBottom) ||
        managed.rectWidth < 1 ||
        managed.rectHeight < 1 ||
        managed.clipRight - managed.clipLeft < 1 ||
        managed.clipBottom - managed.clipTop < 1
      ) {
        continue;
      }

      if (
        !(lx >= managed.rectLeft - r) ||
        !(lx <= managed.rectLeft + managed.rectWidth + r) ||
        !(ly >= managed.rectTop - r) ||
        !(ly <= managed.rectTop + managed.rectHeight + r)
      ) {
        continue;
      }

      const kind = this.resolveSurfaceLayer(desc);
      if (kind === 'root-underlay') {
        rootCandidates.push(managed);
      } else if (kind === 'local-underlay') {
        localCandidates.push(managed);
        litLocalSet.add(managed);
      } else {
        overlayCandidates.push(managed);
      }
    }

    // Clear & hide any unlit local-underlay canvases immediately (0 compositor layer cost when unlit)
    for (const managed of this.surfaces.values()) {
      if (
        this.resolveSurfaceLayer(managed.descriptor) === 'local-underlay' &&
        !litLocalSet.has(managed)
      ) {
        this.clearLocalCanvas(managed);
      }
    }

    const totalLit =
      overlayCandidates.length + rootCandidates.length + localCandidates.length;
    if (totalLit === 0) {
      this.clearOverlay();
      return;
    }

    let renderedCount = 0;

    // 1. Legacy/standalone top-level overlay pipeline
    if (overlayCandidates.length > 0) {
      if (this.rimLayer) {
        const useDodge =
          this.config.volumetricDodge > 0.001 && this.dodgeLayer !== null;
        if (useDodge && this.dodgeLayer) {
          this.renderLayerWebGL2(this.dodgeLayer, overlayCandidates, 1, true, true);
        } else {
          this.clearWebGL2Layer(this.dodgeLayer);
        }
        this.renderLayerWebGL2(
          this.rimLayer,
          overlayCandidates,
          0,
          useDodge,
          true
        );
        renderedCount += overlayCandidates.length;
      } else if (this.ctx2dFallback) {
        this.renderCandidatesCanvas2D(
          this.ctx2dFallback,
          overlayCandidates,
          true
        );
        this.fallbackCleared = false;
        renderedCount += overlayCandidates.length;
      }
    } else {
      this.clearWebGL2Layer(this.dodgeLayer);
      this.clearWebGL2Layer(this.rimLayer);
      if (this.ctx2dFallback && !this.fallbackCleared) {
        this.ctx2dFallback.clearRect(0, 0, this.fbWidth, this.fbHeight);
        this.fallbackCleared = true;
      }
    }

    // 2. Plane 1 Root-Underlay pipeline (single-pass uRenderRole=3 premultiplied hardware-additive
    //    at z-index: -1 right after Region A, matching Plane 2 & Console 1:1 across all backgrounds)
    if (rootCandidates.length > 0) {
      this.ensureRootUnderlayMounted(rootCandidates[0].element);
      if (this.rootRimLayer) {
        this.renderLayerWebGL2(
          this.rootRimLayer,
          rootCandidates,
          3,
          true,
          false
        );
        renderedCount += rootCandidates.length;
      } else if (this.rootCtx2dFallback) {
        this.renderCandidatesCanvas2D(
          this.rootCtx2dFallback,
          rootCandidates,
          false
        );
        this.rootFallbackCleared = false;
        renderedCount += rootCandidates.length;
      }
    } else {
      this.clearWebGL2Layer(this.rootRimLayer);
      if (this.rootCtx2dFallback && !this.rootFallbackCleared) {
        this.rootCtx2dFallback.clearRect(0, 0, this.fbWidth, this.fbHeight);
        this.rootFallbackCleared = true;
      }
    }

    // 3. Plane 2 Local-Underlay pipeline (single shared offscreen WebGL2 -> per-surface z:-1 canvas)
    if (localCandidates.length > 0) {
      if (this.localGlLayer) {
        renderedCount += this.renderLocalCandidatesWebGL2(
          this.localGlLayer,
          localCandidates
        );
      } else if (this.localFallbackEnabled) {
        renderedCount += this.renderLocalCandidatesCanvas2D(localCandidates);
      }
    }

    this.visibleLitSurfaces = renderedCount;
  }

  private ensureSurfaceTextureOnLayer(
    layer: WebGL2LayerState,
    managed: ManagedLightSurface
  ): WebGLTexture | null {
    const desc = managed.descriptor;
    const key =
      `${desc.quantizedWidth}x${desc.quantizedHeight}` +
      `:r${desc.cornerRadius.toFixed(1)}:n${desc.squircleExponent.toFixed(2)}` +
      `:b${desc.bevelWidth.toFixed(1)}:${serializeShapeKey(desc.shape)}` +
      `:${serializeExcludeRectsKey(desc.excludeRects)}`;

    const existing = layer.surfaceTextures.get(managed.element);
    if (existing && existing.normalKey === key) {
      return existing.texture;
    }

    const buf = getPointLightNormalBuffer({
      width: desc.quantizedWidth,
      height: desc.quantizedHeight,
      cornerRadius: desc.cornerRadius,
      squircleExponent: desc.squircleExponent,
      bevelWidth: desc.bevelWidth,
      shape: desc.shape,
      excludeRects: desc.excludeRects,
    });
    managed.normalKey = key;
    managed.sdfRangePx = buf.sdfRangePx;
    managed.zeroLevel = buf.zeroLevel;

    const gl = layer.gl;
    let tex = existing?.texture ?? null;
    if (!tex) {
      tex = gl.createTexture();
      if (!tex) {
        return null;
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      buf.width,
      buf.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      buf.data
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    layer.surfaceTextures.set(managed.element, { texture: tex, normalKey: key });
    return tex;
  }

  private bindAnalyticalShapeUniforms(
    gl: WebGL2RenderingContext,
    uniforms: UniformLocations,
    managed: ManagedLightSurface,
    overrideWidth?: number,
    overrideHeight?: number
  ): boolean {
    const desc = managed.descriptor;
    const shape = desc.shape;
    const excludeList = desc.excludeRects ?? [];
    if (excludeList.length > MAX_ANALYTICAL_EXCLUDE_RECTS) {
      gl.uniform1i(uniforms.uShapeKind, 0);
      gl.uniform4f(uniforms.uOpenEdges, 0, 0, 0, 0);
      gl.uniform1i(uniforms.uExcludeCount, 0);
      return false;
    }

    const w = Math.max(1, overrideWidth ?? managed.rectWidth);
    const h = Math.max(1, overrideHeight ?? managed.rectHeight);
    const nExp = clamp(desc.squircleExponent, 2, 8);
    const effBevel = computeEffectiveBevelWidth(w, h, desc.bevelWidth, shape);
    const oe = resolveOpenEdges(shape);
    gl.uniform4f(
      uniforms.uOpenEdges,
      oe.top ? 1 : 0,
      oe.right ? 1 : 0,
      oe.bottom ? 1 : 0,
      oe.left ? 1 : 0
    );

    if (!shape || shape.kind === 'rect') {
      const cornerSpan = computeSquircleCornerSpan(w, h, desc.cornerRadius, nExp);
      gl.uniform1i(uniforms.uShapeKind, 3);
      gl.uniform4f(uniforms.uShapeParams0, 0, 0, 0, 0);
      gl.uniform4f(uniforms.uShapeParams1, cornerSpan, 0, nExp, effBevel);
      gl.uniform2f(uniforms.uShapeFlip, 0, 0);
    } else if (shape.kind === 'hollow-rect') {
      const g = resolveHollowGeometry(
        w,
        h,
        desc.cornerRadius,
        shape.inset,
        shape.innerCornerRadius
      );
      const outSpan = computeSquircleCornerSpan(w, h, desc.cornerRadius, nExp);
      const inSpan = computeSquircleCornerSpan(g.holeW, g.holeH, g.innerCornerRadius, nExp);

      gl.uniform1i(uniforms.uShapeKind, 1);
      gl.uniform4f(uniforms.uShapeParams0, g.holeX, g.holeY, g.holeW, g.holeH);
      gl.uniform4f(uniforms.uShapeParams1, outSpan, inSpan, nExp, effBevel);
      gl.uniform2f(uniforms.uShapeFlip, 0, 0);
    } else if (shape.kind === 'hexagon') {
      const g = resolveHexagonGeometry(w, h, desc.cornerRadius, shape.orientation);
      gl.uniform1i(uniforms.uShapeKind, 4);
      gl.uniform4f(uniforms.uShapeParams0, g.cx, g.cy, g.inradius, g.cornerRadius);
      gl.uniform4f(
        uniforms.uShapeParams1,
        g.orientation === 'pointy-top' ? 1 : 0,
        0,
        2,
        effBevel
      );
      gl.uniform2f(uniforms.uShapeFlip, 0, 0);
    } else {
      const g = resolveLPanelGeometry(
        w,
        h,
        desc.cornerRadius,
        nExp,
        shape.orientation,
        shape.armWidth,
        shape.armHeight,
        shape.innerCornerRadius,
        shape.openEdges,
        shape.armWidthPx
      );
      gl.uniform1i(uniforms.uShapeKind, 2);
      gl.uniform4f(uniforms.uShapeParams0, g.armW, g.armH, g.notchH, g.innerFilletSpan);
      gl.uniform4f(uniforms.uShapeParams1, g.armCornerSpan, 0, nExp, effBevel);
      gl.uniform2f(uniforms.uShapeFlip, g.flipX ? 1 : 0, g.flipY ? 1 : 0);
    }

    const exCount = excludeList.length;
    gl.uniform1i(uniforms.uExcludeCount, exCount);
    if (exCount > 0) {
      const scaleX = w / Math.max(1, desc.localWidth);
      const scaleY = h / Math.max(1, desc.localHeight);
      const rectsBuf = new Float32Array(MAX_ANALYTICAL_EXCLUDE_RECTS * 4);
      const radiiBuf = new Float32Array(MAX_ANALYTICAL_EXCLUDE_RECTS);
      for (let i = 0; i < exCount; i++) {
        const ex = excludeList[i];
        rectsBuf[i * 4] = ex.x * scaleX;
        rectsBuf[i * 4 + 1] = ex.y * scaleY;
        rectsBuf[i * 4 + 2] = Math.max(1, ex.width * scaleX);
        rectsBuf[i * 4 + 3] = Math.max(1, ex.height * scaleY);
        radiiBuf[i] = Math.max(0, (ex.radius ?? 0) * Math.min(scaleX, scaleY));
      }
      gl.uniform4fv(uniforms.uExcludeRects, rectsBuf);
      gl.uniform1fv(uniforms.uExcludeRadii, radiiBuf);
    }

    return true;
  }

  private renderLayerWebGL2(
    layer: WebGL2LayerState,
    candidates: ManagedLightSurface[],
    role: 0 | 1 | 3,
    hasDodgeLayer: boolean,
    applyOccluders: boolean
  ): void {
    const gl = layer.gl;
    const uniforms = layer.uniforms;

    if (layer.lutDirty) {
      gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        LUT_WIDTH,
        LUT_HEIGHT,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.lutBytes
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      layer.lutDirty = false;
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.fbWidth, this.fbHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(layer.program);
    gl.bindVertexArray(layer.vao);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
    gl.uniform1i(uniforms.uLutTex, 1);

    const effectiveDodge = role === 3 || hasDodgeLayer ? this.config.volumetricDodge : 0;

    const baseIntensity = this.config.intensity * this.envelope;

    gl.uniform2f(uniforms.uViewportSize, this.vpWidth, this.vpHeight);
    gl.uniform2f(uniforms.uLightPos, this.currentX, this.currentY);
    gl.uniform1f(uniforms.uLightZ, this.config.zHeight);
    gl.uniform1f(uniforms.uLightRadius, this.config.radius);
    gl.uniform1f(uniforms.uIntensity, baseIntensity);
    gl.uniform1f(uniforms.uBevelSpecular, this.config.bevelSpecular);
    gl.uniform1f(uniforms.uRoughness, this.config.bevelRoughness);
    gl.uniform1f(uniforms.uFrostedScatter, this.config.frostedScatter);
    gl.uniform1f(uniforms.uRimWidth, this.config.rimWidth);
    gl.uniform1f(uniforms.uOrthogonalDim, this.config.orthogonalDim);
    gl.uniform1f(uniforms.uVolumetricDodge, effectiveDodge);
    gl.uniform1f(
      uniforms.uSectorRotRad,
      (this.config.sectorRotationDeg * Math.PI) / 180
    );

    gl.enable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);

    const drawnBoxes: ScreenBox[] = [];
    const dpr = this.dpr;

    for (let i = 0; i < candidates.length; i++) {
      const managed = candidates[i];

      const scX = Math.max(0, Math.floor(managed.clipLeft * dpr));
      const scRight = Math.min(this.fbWidth, Math.ceil(managed.clipRight * dpr));
      const scTopCss = Math.max(0, Math.floor(managed.clipTop * dpr));
      const scBotCss = Math.min(this.fbHeight, Math.ceil(managed.clipBottom * dpr));
      const scW = scRight - scX;
      const scH = scBotCss - scTopCss;
      if (scW <= 0 || scH <= 0) {
        continue;
      }

      const useAnalytical = this.bindAnalyticalShapeUniforms(gl, uniforms, managed);
      if (useAnalytical) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
        gl.uniform1i(uniforms.uNormalTex, 0);
        gl.uniform1f(uniforms.uSdfRangePx, 6.0);
        gl.uniform1f(uniforms.uZeroLevel, 128 / 255);
      } else {
        const normalTex = this.ensureSurfaceTextureOnLayer(layer, managed);
        if (!normalTex) {
          continue;
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, normalTex);
        gl.uniform1i(uniforms.uNormalTex, 0);
        gl.uniform1f(uniforms.uSdfRangePx, managed.sdfRangePx);
        gl.uniform1f(uniforms.uZeroLevel, managed.zeroLevel);
      }

      // Unified local (dn, dt) 3D-elevated collimation applies identically to all shapes
      // (`l-panel`, `hollow-rect`, `openEdges`, and `rect`) for exact cross-plane optical symmetry.
      gl.uniform1f(uniforms.uCollimation, this.config.collimation);
      gl.uniform1f(
        uniforms.uLightInside,
        computeLightInsideFactor(this.currentX, this.currentY, managed)
      );
      gl.uniform1f(uniforms.uIntensity, baseIntensity * managed.effectiveOpacity);

      const scY = this.fbHeight - scBotCss;
      gl.scissor(scX, scY, scW, scH);

      gl.uniform4f(
        uniforms.uQuadRect,
        managed.rectLeft,
        managed.rectTop,
        managed.rectWidth,
        managed.rectHeight
      );

      const curBox: ScreenBox = {
        left: managed.clipLeft,
        top: managed.clipTop,
        right: managed.clipRight,
        bottom: managed.clipBottom,
      };

      if (role === 0 || role === 3) {
        let overlapsLower = false;
        for (let j = 0; j < drawnBoxes.length; j++) {
          if (boxesOverlap(curBox, drawnBoxes[j])) {
            overlapsLower = true;
            break;
          }
        }

        // Upper-card SDF occlusion pass on normal canvas: strictly inside glass silhouette (uQuadPad = 0)
        if (overlapsLower && managed.effectiveOpacity > 0.05) {
          gl.uniform1f(uniforms.uQuadPad, 0);
          gl.scissor(scX, scY, scW, scH);
          gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
          gl.uniform1i(uniforms.uRenderRole, 2);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        // Rim + delicate outward optical micro-bloom pass: expand quad & scissor by OUTER_HALO_PAD
        // clamped strictly to scroll/overflow ancestors so bloom never leaks past scroll viewports.
        const rimPad = useAnalytical ? OUTER_HALO_PAD : 0;
        if (rimPad > 0) {
          const haloLeft = Math.max(managed.ancClipLeft, managed.rectLeft - rimPad);
          const haloTop = Math.max(managed.ancClipTop, managed.rectTop - rimPad);
          const haloRight = Math.min(managed.ancClipRight, managed.rectLeft + managed.rectWidth + rimPad);
          const haloBottom = Math.min(managed.ancClipBottom, managed.rectTop + managed.rectHeight + rimPad);
          const hScX = Math.max(0, Math.floor(haloLeft * dpr));
          const hScRight = Math.min(this.fbWidth, Math.ceil(haloRight * dpr));
          const hScTopCss = Math.max(0, Math.floor(haloTop * dpr));
          const hScBotCss = Math.min(this.fbHeight, Math.ceil(haloBottom * dpr));
          const hScW = Math.max(0, hScRight - hScX);
          const hScH = Math.max(0, hScBotCss - hScTopCss);
          if (hScW > 0 && hScH > 0) {
            gl.scissor(hScX, this.fbHeight - hScBotCss, hScW, hScH);
          }
        }
        gl.uniform1f(uniforms.uQuadPad, rimPad);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1i(uniforms.uRenderRole, role);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        drawnBoxes.push(curBox);
      } else {
        // Color-dodge canvas: strictly inside glass silhouette (uQuadPad = 0)
        gl.uniform1f(uniforms.uQuadPad, 0);
        gl.scissor(scX, scY, scW, scH);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1i(uniforms.uRenderRole, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }

    // Clear opaque non-glass host occluder rects (dialogs/modals) on top-level overlay layers
    if (applyOccluders && this.occluderRects.length > 0) {
      gl.clearColor(0, 0, 0, 0);
      for (let i = 0; i < this.occluderRects.length; i++) {
        const occ = this.occluderRects[i];
        const ox = Math.max(0, Math.floor(occ.left * dpr));
        const oRight = Math.min(this.fbWidth, Math.ceil(occ.right * dpr));
        const oTopCss = Math.max(0, Math.floor(occ.top * dpr));
        const oBotCss = Math.min(this.fbHeight, Math.ceil(occ.bottom * dpr));
        const ow = oRight - ox;
        const oh = oBotCss - oTopCss;
        if (ow <= 0 || oh <= 0) {
          continue;
        }
        const oy = this.fbHeight - oBotCss;
        gl.scissor(ox, oy, ow, oh);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    layer.cleared = false;
  }

  private resolveLocalBoxMetrics(managed: ManagedLightSurface): {
    localW: number;
    localH: number;
    scaleX: number;
    scaleY: number;
  } {
    const localW = managed.layoutWidth > 1 ? managed.layoutWidth : managed.rectWidth;
    const localH = managed.layoutHeight > 1 ? managed.layoutHeight : managed.rectHeight;
    const rawScaleX =
      managed.rectWidth > 0.5 && localW > 0.5 ? managed.rectWidth / localW : 1;
    const rawScaleY =
      managed.rectHeight > 0.5 && localH > 0.5 ? managed.rectHeight / localH : 1;
    const scaleX = Math.abs(rawScaleX - 1) < 0.002 ? 1 : clamp(rawScaleX, 0.25, 4);
    const scaleY = Math.abs(rawScaleY - 1) < 0.002 ? 1 : clamp(rawScaleY, 0.25, 4);
    return { localW, localH, scaleX, scaleY };
  }

  /**
   * Compensates direct CSS `opacity < 1` applied onto a `local-underlay` canvas itself
   * (e.g. Console `.ap-rail` / Backdrop-Root-free popup direct-child fade forwarding where
   * both plate and sibling light canvas fade together at opacity `p`) so final on-screen light
   * opacity fades linearly (`p`, never `p^2`), while preserving ancestor/plate `effectiveOpacity`
   * proportionality when the local canvas itself has CSS `opacity: 1`.
   */
  private computeLocalShaderOpacity(
    managed: ManagedLightSurface,
    canvas: HTMLCanvasElement
  ): number {
    let canvasOp = 1;
    const view = this.doc.defaultView;
    if (view && typeof view.getComputedStyle === 'function') {
      try {
        const cs = view.getComputedStyle(canvas);
        if (
          cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.visibility === 'collapse'
        ) {
          return 0;
        }
        const parsed = Number.parseFloat(cs.opacity);
        if (Number.isFinite(parsed)) {
          canvasOp = clamp(parsed, 0, 1);
        }
      } catch {
        canvasOp = 1;
      }
    }
    if (canvasOp <= 0.005) {
      return 0;
    }
    if (canvasOp < 0.999) {
      return clamp(managed.effectiveOpacity / canvasOp, 0, 1);
    }
    return managed.effectiveOpacity;
  }

  private renderLocalCandidatesWebGL2(
    layer: WebGL2LayerState,
    candidates: ManagedLightSurface[]
  ): number {
    const gl = layer.gl;
    const uniforms = layer.uniforms;
    const dpr = this.dpr;

    // 1. Pre-compute tight monotonic high-water framebuffer dimensions BEFORE binding GL state
    let maxNeedW = layer.canvas.width;
    let maxNeedH = layer.canvas.height;
    for (let i = 0; i < candidates.length; i++) {
      const m = candidates[i];
      const { localW, localH } = this.resolveLocalBoxMetrics(m);
      const pad =
        (m.descriptor.excludeRects?.length ?? 0) <= MAX_ANALYTICAL_EXCLUDE_RECTS
          ? OUTER_HALO_PAD
          : 0;
      const needW = Math.min(
        MAX_LOCAL_GL_DIM,
        Math.max(1, Math.ceil((localW + pad * 2) * dpr))
      );
      const needH = Math.min(
        MAX_LOCAL_GL_DIM,
        Math.max(1, Math.ceil((localH + pad * 2) * dpr))
      );
      if (needW > maxNeedW) {
        maxNeedW = Math.min(MAX_LOCAL_GL_DIM, Math.ceil(needW / 64) * 64);
      }
      if (needH > maxNeedH) {
        maxNeedH = Math.min(MAX_LOCAL_GL_DIM, Math.ceil(needH / 64) * 64);
      }
    }

    if (layer.canvas.width !== maxNeedW || layer.canvas.height !== maxNeedH) {
      layer.canvas.width = maxNeedW;
      layer.canvas.height = maxNeedH;
      layer.cleared = true;
    }

    const glW = Math.max(1, layer.canvas.width);
    const glH = Math.max(1, layer.canvas.height);

    if (layer.lutDirty) {
      gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        LUT_WIDTH,
        LUT_HEIGHT,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.lutBytes
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      layer.lutDirty = false;
    }

    gl.viewport(0, 0, glW, glH);
    gl.useProgram(layer.program);
    gl.bindVertexArray(layer.vao);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
    gl.uniform1i(uniforms.uLutTex, 1);

    const baseIntensity = this.config.intensity * this.envelope;
    gl.uniform2f(uniforms.uViewportSize, glW / dpr, glH / dpr);
    gl.uniform1f(uniforms.uLightZ, this.config.zHeight);
    gl.uniform1f(uniforms.uLightRadius, this.config.radius);
    gl.uniform1f(uniforms.uBevelSpecular, this.config.bevelSpecular);
    gl.uniform1f(uniforms.uRoughness, this.config.bevelRoughness);
    gl.uniform1f(uniforms.uFrostedScatter, this.config.frostedScatter);
    gl.uniform1f(uniforms.uRimWidth, this.config.rimWidth);
    gl.uniform1f(uniforms.uOrthogonalDim, this.config.orthogonalDim);
    gl.uniform1f(uniforms.uVolumetricDodge, this.config.volumetricDodge);
    gl.uniform1f(
      uniforms.uSectorRotRad,
      (this.config.sectorRotationDeg * Math.PI) / 180
    );

    gl.enable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform1i(uniforms.uRenderRole, 3);

    let rendered = 0;

    for (let i = 0; i < candidates.length; i++) {
      const managed = candidates[i];
      const mounted = this.ensureLocalCanvasMounted(managed);
      if (!mounted) {
        continue;
      }

      const { canvas, ctx } = mounted;
      if (!managed.localVisible) {
        canvas.style.removeProperty('display');
        managed.localVisible = true;
      }
      const shaderOpacity = this.computeLocalShaderOpacity(managed, canvas);
      if (shaderOpacity <= 0.005) {
        this.clearLocalCanvas(managed);
        continue;
      }

      const { localW, localH, scaleX, scaleY } = this.resolveLocalBoxMetrics(managed);
      const useAnalytical = this.bindAnalyticalShapeUniforms(
        gl,
        uniforms,
        managed,
        localW,
        localH
      );
      if (useAnalytical) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, layer.lutTexture);
        gl.uniform1i(uniforms.uNormalTex, 0);
        gl.uniform1f(uniforms.uSdfRangePx, 6.0);
        gl.uniform1f(uniforms.uZeroLevel, 128 / 255);
      } else {
        const normalTex = this.ensureSurfaceTextureOnLayer(layer, managed);
        if (!normalTex) {
          this.clearLocalCanvas(managed);
          continue;
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, normalTex);
        gl.uniform1i(uniforms.uNormalTex, 0);
        gl.uniform1f(uniforms.uSdfRangePx, managed.sdfRangePx);
        gl.uniform1f(uniforms.uZeroLevel, managed.zeroLevel);
      }

      const pad = useAnalytical ? OUTER_HALO_PAD : 0;
      const needW = Math.min(
        glW,
        Math.max(1, Math.ceil((localW + pad * 2) * dpr))
      );
      const needH = Math.min(
        glH,
        Math.max(1, Math.ceil((localH + pad * 2) * dpr))
      );

      gl.uniform1f(uniforms.uCollimation, this.config.collimation);
      gl.uniform1f(
        uniforms.uLightInside,
        computeLightInsideFactor(this.currentX, this.currentY, managed)
      );
      gl.uniform1f(uniforms.uIntensity, baseIntensity * shaderOpacity);
      gl.uniform1f(uniforms.uQuadPad, pad);
      gl.uniform4f(uniforms.uQuadRect, pad, pad, localW, localH);
      gl.uniform2f(
        uniforms.uLightPos,
        (this.currentX - managed.rectLeft) / scaleX + pad,
        (this.currentY - managed.rectTop) / scaleY + pad
      );

      // Clear & draw exclusively into top-left (0, 0 .. needW, needH) in CSS-top coordinates
      gl.scissor(0, glH - needH, needW, needH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      if (canvas.width !== needW || canvas.height !== needH) {
        canvas.width = needW;
        canvas.height = needH;
      }
      const cssW = `${needW / dpr}px`;
      const cssH = `${needH / dpr}px`;
      const cssOff = `${-pad}px`;
      if (canvas.style.left !== cssOff) canvas.style.setProperty('left', cssOff);
      if (canvas.style.top !== cssOff) canvas.style.setProperty('top', cssOff);
      if (canvas.style.width !== cssW) canvas.style.setProperty('width', cssW);
      if (canvas.style.height !== cssH) canvas.style.setProperty('height', cssH);
      ctx.clearRect(0, 0, needW, needH);
      ctx.drawImage(layer.canvas, 0, 0, needW, needH, 0, 0, needW, needH);
      managed.localCleared = false;
      rendered += 1;
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    layer.cleared = false;
    return rendered;
  }

  private renderLocalCandidatesCanvas2D(candidates: ManagedLightSurface[]): number {
    const fallbackHex =
      this.config.colorMode === 'sectoral' && this.config.sectorStops.length > 0
        ? this.config.sectorStops[0].color
        : this.config.solidColor;
    const [cr, cg, cb] = parseHexColorRgb(fallbackHex);
    const peakAlpha = clamp(
      this.config.intensity * this.envelope * 0.26,
      0,
      0.85
    );
    const dpr = this.dpr;
    let rendered = 0;

    for (let i = 0; i < candidates.length; i++) {
      const managed = candidates[i];
      const mounted = this.ensureLocalCanvasMounted(managed);
      if (!mounted) {
        continue;
      }
      const { canvas, ctx } = mounted;
      if (!managed.localVisible) {
        canvas.style.removeProperty('display');
        managed.localVisible = true;
      }
      const shaderOpacity = this.computeLocalShaderOpacity(managed, canvas);
      if (shaderOpacity <= 0.005) {
        this.clearLocalCanvas(managed);
        continue;
      }
      const { localW, localH } = this.resolveLocalBoxMetrics(managed);
      const needW = Math.max(1, Math.ceil(localW * dpr));
      const needH = Math.max(1, Math.ceil(localH * dpr));
      if (canvas.width !== needW || canvas.height !== needH) {
        canvas.width = needW;
        canvas.height = needH;
      }
      canvas.style.setProperty('left', '0px');
      canvas.style.setProperty('top', '0px');
      canvas.style.setProperty('width', `${needW / dpr}px`);
      canvas.style.setProperty('height', `${needH / dpr}px`);

      const desc = managed.descriptor;
      const buf = getPointLightNormalBuffer({
        width: desc.quantizedWidth,
        height: desc.quantizedHeight,
        cornerRadius: desc.cornerRadius,
        squircleExponent: desc.squircleExponent,
        bevelWidth: desc.bevelWidth,
        shape: desc.shape,
        excludeRects: desc.excludeRects,
      });

      const temp = this.doc.createElement('canvas');
      temp.width = buf.width;
      temp.height = buf.height;
      let tctx: CanvasRenderingContext2D | null = null;
      try {
        tctx = temp.getContext('2d');
      } catch {
        tctx = null;
      }
      if (!tctx) {
        continue;
      }
      const img = tctx.createImageData(buf.width, buf.height);
      const span = 2 * buf.sdfRangePx;
      for (let p = 0; p < buf.data.length; p += 4) {
        const depth = (buf.data[p + 3] / 255 - buf.zeroLevel) * span;
        const mask = clamp(depth / 0.85 + 0.5, 0, 1);
        img.data[p] = 255;
        img.data[p + 1] = 255;
        img.data[p + 2] = 255;
        img.data[p + 3] = Math.round(mask * 255);
      }
      tctx.putImageData(img, 0, 0);

      const lx =
        ((this.currentX - managed.rectLeft) / Math.max(1, managed.rectWidth)) *
        buf.width;
      const ly =
        ((this.currentY - managed.rectTop) / Math.max(1, managed.rectHeight)) *
        buf.height;
      const rad =
        (this.config.radius /
          Math.max(1, Math.max(managed.rectWidth, managed.rectHeight))) *
        Math.max(buf.width, buf.height);

      tctx.globalCompositeOperation = 'source-in';
      const grad = tctx.createRadialGradient(lx, ly, 0, lx, ly, Math.max(4, rad));
      grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${peakAlpha.toFixed(3)})`);
      grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      tctx.fillStyle = grad;
      tctx.fillRect(0, 0, buf.width, buf.height);

      ctx.clearRect(0, 0, needW, needH);
      ctx.save();
      ctx.globalAlpha = shaderOpacity;
      ctx.drawImage(temp, 0, 0, needW, needH);
      ctx.restore();
      managed.localCleared = false;
      rendered += 1;
    }

    return rendered;
  }

  private renderCandidatesCanvas2D(
    ctx: CanvasRenderingContext2D,
    candidates: ManagedLightSurface[],
    applyOccluders: boolean
  ): void {
    ctx.clearRect(0, 0, this.fbWidth, this.fbHeight);

    const fallbackHex =
      this.config.colorMode === 'sectoral' && this.config.sectorStops.length > 0
        ? this.config.sectorStops[0].color
        : this.config.solidColor;
    const [cr, cg, cb] = parseHexColorRgb(fallbackHex);
    const peakAlpha = clamp(
      this.config.intensity * this.envelope * 0.26,
      0,
      0.85
    );
    const dpr = this.dpr;

    for (let i = 0; i < candidates.length; i++) {
      const managed = candidates[i];
      const desc = managed.descriptor;
      const buf = getPointLightNormalBuffer({
        width: desc.quantizedWidth,
        height: desc.quantizedHeight,
        cornerRadius: desc.cornerRadius,
        squircleExponent: desc.squircleExponent,
        bevelWidth: desc.bevelWidth,
        shape: desc.shape,
        excludeRects: desc.excludeRects,
      });

      const temp = this.doc.createElement('canvas');
      temp.width = buf.width;
      temp.height = buf.height;
      let tctx: CanvasRenderingContext2D | null = null;
      try {
        tctx = temp.getContext('2d');
      } catch {
        tctx = null;
      }
      if (!tctx) {
        continue;
      }
      const img = tctx.createImageData(buf.width, buf.height);
      const span = 2 * buf.sdfRangePx;
      for (let p = 0; p < buf.data.length; p += 4) {
        const depth = (buf.data[p + 3] / 255 - buf.zeroLevel) * span;
        const mask = clamp(depth / 0.85 + 0.5, 0, 1);
        img.data[p] = 255;
        img.data[p + 1] = 255;
        img.data[p + 2] = 255;
        img.data[p + 3] = Math.round(mask * 255);
      }
      tctx.putImageData(img, 0, 0);

      const lx =
        ((this.currentX - managed.rectLeft) / Math.max(1, managed.rectWidth)) *
        buf.width;
      const ly =
        ((this.currentY - managed.rectTop) / Math.max(1, managed.rectHeight)) *
        buf.height;
      const rad =
        (this.config.radius /
          Math.max(1, Math.max(managed.rectWidth, managed.rectHeight))) *
        Math.max(buf.width, buf.height);

      tctx.globalCompositeOperation = 'source-in';
      const grad = tctx.createRadialGradient(lx, ly, 0, lx, ly, Math.max(4, rad));
      grad.addColorStop(0, `rgba(${cr}, ${cg}, ${cb}, ${peakAlpha.toFixed(3)})`);
      grad.addColorStop(1, `rgba(${cr}, ${cg}, ${cb}, 0)`);
      tctx.fillStyle = grad;
      tctx.fillRect(0, 0, buf.width, buf.height);

      ctx.save();
      ctx.globalAlpha = managed.effectiveOpacity;
      ctx.beginPath();
      ctx.rect(
        managed.clipLeft * dpr,
        managed.clipTop * dpr,
        (managed.clipRight - managed.clipLeft) * dpr,
        (managed.clipBottom - managed.clipTop) * dpr
      );
      ctx.clip();
      ctx.drawImage(
        temp,
        managed.rectLeft * dpr,
        managed.rectTop * dpr,
        managed.rectWidth * dpr,
        managed.rectHeight * dpr
      );
      ctx.restore();
    }

    if (applyOccluders) {
      for (let i = 0; i < this.occluderRects.length; i++) {
        const occ = this.occluderRects[i];
        ctx.clearRect(
          occ.left * dpr,
          occ.top * dpr,
          (occ.right - occ.left) * dpr,
          (occ.bottom - occ.top) * dpr
        );
      }
    }
  }
}
