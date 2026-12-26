import { captureError } from "../analytics";
import { ICONS } from "../tools/icons";
import { MOUSE_NOTCH_ZOOM, WheelGesture } from "../view/wheelGesture";
import { type HeightMap, LASER_BURN_DEPTH_MM, type RasterEvent } from "./stockRasterizer";
import {
  gcodeToWorld,
  positionAt,
  type StockFrame,
  type ToolFrame,
  type ToolSample,
  toolpathLength,
} from "./toolpathAnimation";
import { TOOL_TYPE_LABELS, type ToolType } from "./types";

// ---------------------------------------------------------------------------
// GLSL sources
// ---------------------------------------------------------------------------

const VERT = `#version 300 es
precision highp float;

uniform sampler2D uHeightMap;
uniform vec2 uStockXZ;   // stock width (X) and depth (Z) in mm
uniform vec2 uGridSpan;  // world mm spanned by the grid (cell 0 → last cell)
uniform float uStockT;   // stock thickness in mm
uniform mat4 uMVP;

in vec2 aUV;

out vec2 vUV;
out float vHeight;
out vec3 vWorldPos;

void main() {
  float h = texture(uHeightMap, aUV).r;
  vUV = aUV;
  vHeight = h;
  // Cell 0 sits on the stock's front-left corner; each cell is uGridSpan/(grid-1)
  // mm wide, so a cell maps to its true physical position instead of being
  // stretched to fill the stock when the grid isn't an exact multiple of it.
  float wx = aUV.x * uGridSpan.x - uStockXZ.x * 0.5;
  // UV.y=0 = world Y=0 (canvas bottom) → near side; flip so canvas top = far side,
  // matching the Y-up 2D canvas orientation when viewed from the default camera.
  float wz = uStockXZ.y * 0.5 - aUV.y * uGridSpan.y;
  vec3 pos = vec3(wx, h, wz);
  vWorldPos = pos;
  gl_Position = uMVP * vec4(pos, 1.0);
}`;

/**
 * GLSL shared by the flat and cylinder surface shaders: the procedural wood
 * grain and the albedo ramp for removed material.
 *
 * Kept in one place so a laser burn looks the same on a board as it does on a
 * rod — the two shaders differ only in how they REACH the surface (a plane vs.
 * a wrapped cylinder), never in what that surface is made of. When the cylinder
 * shader carried its own copy it silently kept only the milled-wood ramp, so a
 * rotary laser rendered as a freshly machined dowel instead of a scorched one.
 */
const GLSL_SURFACE = `
// ---------------------------------------------------------------------------
// Procedural wood grain — surface-aligned (holds still while orbiting), subtle.
// Grain lines run along the stock's length and wander across it, like real wood.
// ---------------------------------------------------------------------------
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i),               b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.0; a *= 0.5; }
  return v;
}
float woodTone(vec2 mm) {
  float warp  = fbm(mm * 0.05) * 6.0;                                 // gentle wander
  float rings = sin((mm.y + warp) * 0.45) * 0.5 + 0.5;               // broad growth bands
  float fine  = sin((mm.y + fbm(mm * 0.2) * 2.0) * 2.6) * 0.5 + 0.5; // fine streaks
  float mott  = fbm(vec2(mm.x * 0.05, mm.y * 0.5));                  // soft mottling
  return clamp(rings * 0.55 + fine * 0.25 + mott * 0.20, 0.0, 1.0);
}

// Colour of a surface point, from how much material was removed there.
// \`grain\` is woodTone() sampled in that surface's own mm frame.
vec3 surfaceAlbedo(float cutDepth, float grain, float stockT, int laserMode, float burnDepth) {
  vec3 uncut = vec3(0.42, 0.28, 0.12);  // planed surface
  if (laserMode == 1) {
    // A laser SCORCHES the surface instead of gouging fresh wood: removed depth
    // is a proxy for burn intensity. Faint areas amber-scorch (grain still shows
    // through); dense areas char toward black. The near-flat relief + dark burn
    // reads as a laser engrave, not a milled pocket.
    float burn  = clamp(cutDepth / burnDepth, 0.0, 1.0);
    vec3 wood   = uncut * (0.86 + 0.22 * grain);
    vec3 scorch = vec3(0.14, 0.06, 0.028);   // light amber-brown burn
    vec3 charry = vec3(0.022, 0.016, 0.012); // deep char, near black
    vec3 burnt  = mix(scorch, charry, smoothstep(0.4, 1.0, burn));
    return mix(wood, burnt, smoothstep(0.03, 0.55, burn));
  }
  // Milled cuts read as fresh wood: deeper = lighter, then shadowed at the base.
  float depthFrac = clamp(cutDepth / stockT, 0.0, 1.0);
  vec3 machined = vec3(0.78, 0.60, 0.32);  // fresh-cut wood
  vec3 deep     = vec3(0.06, 0.03, 0.012); // shadow at the base of deep cuts
  vec3 albedo;
  if (depthFrac < 0.006) {
    albedo = uncut;
  } else if (depthFrac < 0.06) {
    albedo = mix(uncut, machined, depthFrac / 0.06);
  } else if (depthFrac < 0.82) {
    albedo = mix(machined, machined * 0.72, smoothstep(0.06, 0.82, depthFrac));
  } else {
    albedo = mix(machined * 0.72, deep, smoothstep(0.82, 1.0, depthFrac));
  }
  return albedo * (0.86 + 0.22 * grain);
}

// A charred surface is matte — drop most of the sheen in laser mode.
float surfaceSheenAmount(int laserMode) { return (laserMode == 1) ? 0.03 : 0.10; }

// ---------------------------------------------------------------------------
// Cuts narrower than a pixel.
//
// Zoomed out on a big sheet, one pixel covers many cells, and the surface is
// shaded from whichever cell lands on the pixel's centre. A 6 mm groove on a
// 2.4 m sheet is a cell or two wide, so it showed only where it happened to hit
// a pixel centre: a broken hairline lost in the grain, read as "the preview
// shows nothing".
//
// uCutMask is 1 where a cell was cut and 0 where not, with a full mip chain, so
// the level that matches this pixel's footprint holds the SHARE of the
// footprint that was cut. A cut one cell wide across a footprint \`span\` cells
// wide averages 1/span, so share × span is 1 for even the thinnest cut: the
// pixel takes the cut colour. Nothing changes where a pixel shows its own cell
// (span ≤ 1.5) or already sits on a cut.
// ---------------------------------------------------------------------------
uniform sampler2D uCutMask;

vec3 withSubPixelCuts(vec3 albedo, float cutDepth, vec2 uv, float grain, float stockT, int laserMode, float burnDepth) {
  if (cutDepth > 0.01) return albedo;
  vec2 cells = uv * vec2(textureSize(uCutMask, 0));
  float span = max(length(dFdx(cells)), length(dFdy(cells)));
  if (span <= 1.5) return albedo;
  float share = textureLod(uCutMask, uv, log2(span)).r;
  float k = clamp(share * span, 0.0, 1.0);
  // The colour of a typical cut: a milled one a little way in, or a burn.
  float shown = (laserMode == 1) ? burnDepth : stockT * 0.12;
  return mix(albedo, surfaceAlbedo(shown, grain, stockT, laserMode, burnDepth), k);
}
`;

const FRAG = `#version 300 es
precision highp float;

uniform sampler2D uHeightMap;
uniform vec2 uTexelSize;  // 1/gridW, 1/gridH
uniform vec2 uCellMM;     // mm per texel in X and Z
uniform float uStockT;
uniform vec2 uStockXZ;    // stock width (X) and depth (Z) in mm
uniform vec2 uGridSpan;   // world mm spanned by the grid (cell 0 → last cell)
uniform int uLaserMode;   // 1 = shade removed material as a laser burn, 0 = milled cut
uniform float uBurnDepth; // mm of removed depth mapped to a full-black char (laser mode)

in vec2 vUV;
in float vHeight;
in vec3 vWorldPos;

out vec4 fragColor;

float hAt(vec2 uv) { return texture(uHeightMap, clamp(uv, vec2(0.0), vec2(1.0))).r; }

${GLSL_SURFACE}

void main() {
  // --- Smoothed surface normal ---
  // The height field is a raster, so a per-texel central difference makes cut
  // walls stair-step into a bright zipper. A Sobel over a ~1.5-texel window
  // (with linear texture filtering) averages that staircase into a clean slope.
  vec2 e = uTexelSize * 1.5;
  float h00 = hAt(vUV + vec2(-e.x, -e.y)), h10 = hAt(vUV + vec2(0.0, -e.y)), h20 = hAt(vUV + vec2(e.x, -e.y));
  float h01 = hAt(vUV + vec2(-e.x,  0.0)),                                   h21 = hAt(vUV + vec2(e.x,  0.0));
  float h02 = hAt(vUV + vec2(-e.x,  e.y)), h12 = hAt(vUV + vec2(0.0,  e.y)), h22 = hAt(vUV + vec2(e.x,  e.y));

  float sobelX = (h00 + 2.0 * h01 + h02) - (h20 + 2.0 * h21 + h22);
  // Z axis is flipped (wz = (0.5-UV.y)*H), matching the +y/-y layout below.
  float sobelZ = (h02 + 2.0 * h12 + h22) - (h00 + 2.0 * h10 + h20);
  vec2 stepMM = 1.5 * uCellMM;                 // mm spanned by one Sobel step
  float gradX = sobelX / (8.0 * stepMM.x);     // Sobel side-weight = 4, central diff = 2Δ
  float gradZ = sobelZ / (8.0 * stepMM.y);
  vec3 normal = normalize(vec3(gradX, 1.0, gradZ));

  // --- Albedo from how much material was removed ---
  float cutDepth  = uStockT - vHeight;

  // Wood grain modulation — reconstruct world XZ (mm) from UV. Shared by both
  // surface modes so the grain reads through a light laser scorch too.
  float wx = vUV.x * uGridSpan.x - uStockXZ.x * 0.5;
  float wz = uStockXZ.y * 0.5 - vUV.y * uGridSpan.y;
  float grain = woodTone(vec2(wx, wz));

  vec3 albedo = surfaceAlbedo(cutDepth, grain, uStockT, uLaserMode, uBurnDepth);
  albedo = withSubPixelCuts(albedo, cutDepth, vUV, grain, uStockT, uLaserMode, uBurnDepth);

  // --- Lighting: hemisphere ambient + key + fill + a soft, tight sheen ---
  vec3 keyDir  = normalize(vec3( 0.5, 1.15,  0.75));
  vec3 fillDir = normalize(vec3(-0.7, 0.60, -0.40));
  float key  = max(dot(normal, keyDir),  0.0);
  float fill = max(dot(normal, fillDir), 0.0);
  // Sky above is brighter than the ground bounce below.
  float ambient = mix(0.22, 0.42, 0.5 + 0.5 * normal.y);

  vec3 viewDir = normalize(vec3(0.3, 1.0, 0.5));
  vec3 halfV   = normalize(keyDir + viewDir);
  float sheen  = pow(max(dot(normal, halfV), 0.0), 24.0) * surfaceSheenAmount(uLaserMode);

  float diffuse = ambient + key * 0.85 + fill * 0.25;
  vec3 col = albedo * diffuse + vec3(sheen);

  // Gamma correction: linear → sRGB.
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  fragColor = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------------------
// Mat4 helpers (column-major)
// ---------------------------------------------------------------------------

type Mat4 = Float32Array;

function mat4(): Mat4 {
  return new Float32Array(16);
}

function perspective(m: Mat4, fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  m.fill(0);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

function lookAt(m: Mat4, eye: number[], center: number[], up: number[]): Mat4 {
  const fx = center[0] - eye[0],
    fy = center[1] - eye[1],
    fz = center[2] - eye[2];
  const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  const f0 = fx / fl,
    f1 = fy / fl,
    f2 = fz / fl;

  const s0 = f1 * up[2] - f2 * up[1];
  const s1 = f2 * up[0] - f0 * up[2];
  const s2 = f0 * up[1] - f1 * up[0];
  const sl = Math.sqrt(s0 * s0 + s1 * s1 + s2 * s2);
  const sx = s0 / sl,
    sy = s1 / sl,
    sz = s2 / sl;

  const u0 = sy * f2 - sz * f1;
  const u1 = sz * f0 - sx * f2;
  const u2 = sx * f1 - sy * f0;

  m[0] = sx;
  m[4] = sy;
  m[8] = sz;
  m[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
  m[1] = u0;
  m[5] = u1;
  m[9] = u2;
  m[13] = -(u0 * eye[0] + u1 * eye[1] + u2 * eye[2]);
  m[2] = -f0;
  m[6] = -f1;
  m[10] = -f2;
  m[14] = f0 * eye[0] + f1 * eye[1] + f2 * eye[2];
  m[3] = 0;
  m[7] = 0;
  m[11] = 0;
  m[15] = 1;
  return m;
}

function mul4(out: Mat4, a: Mat4, b: Mat4): Mat4 {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + i] * b[j * 4 + k];
      out[j * 4 + i] = s;
    }
  }
  return out;
}

/** Invert a 4×4 matrix (column-major). Returns null if singular. */
function inv4(m: Mat4): Mat4 | null {
  const o = new Float32Array(16);
  const m00 = m[0],
    m10 = m[1],
    m20 = m[2],
    m30 = m[3];
  const m01 = m[4],
    m11 = m[5],
    m21 = m[6],
    m31 = m[7];
  const m02 = m[8],
    m12 = m[9],
    m22 = m[10],
    m32 = m[11];
  const m03 = m[12],
    m13 = m[13],
    m23 = m[14],
    m33 = m[15];
  const b00 = m00 * m11 - m10 * m01,
    b01 = m00 * m21 - m20 * m01,
    b02 = m00 * m31 - m30 * m01;
  const b03 = m10 * m21 - m20 * m11,
    b04 = m10 * m31 - m30 * m11,
    b05 = m20 * m31 - m30 * m21;
  const b06 = m02 * m13 - m12 * m03,
    b07 = m02 * m23 - m22 * m03,
    b08 = m02 * m33 - m32 * m03;
  const b09 = m12 * m23 - m22 * m13,
    b10 = m12 * m33 - m32 * m13,
    b11 = m22 * m33 - m32 * m23;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-14) return null;
  const id = 1 / det;
  o[0] = (m11 * b11 - m21 * b10 + m31 * b09) * id;
  o[1] = (-m10 * b11 + m20 * b10 - m30 * b09) * id;
  o[2] = (m13 * b05 - m23 * b04 + m33 * b03) * id;
  o[3] = (-m12 * b05 + m22 * b04 - m32 * b03) * id;
  o[4] = (-m01 * b11 + m21 * b08 - m31 * b07) * id;
  o[5] = (m00 * b11 - m20 * b08 + m30 * b07) * id;
  o[6] = (-m03 * b05 + m23 * b02 - m33 * b01) * id;
  o[7] = (m02 * b05 - m22 * b02 + m32 * b01) * id;
  o[8] = (m01 * b10 - m11 * b08 + m31 * b06) * id;
  o[9] = (-m00 * b10 + m10 * b08 - m30 * b06) * id;
  o[10] = (m03 * b04 - m13 * b02 + m33 * b00) * id;
  o[11] = (-m02 * b04 + m12 * b02 - m32 * b00) * id;
  o[12] = (-m01 * b09 + m11 * b07 - m21 * b06) * id;
  o[13] = (m00 * b09 - m10 * b07 + m20 * b06) * id;
  o[14] = (-m03 * b03 + m13 * b01 - m23 * b00) * id;
  o[15] = (m02 * b03 - m12 * b01 + m22 * b00) * id;
  return o;
}

/**
 * Unproject a screen pixel to a world-space point on the horizontal plane Y=targetY.
 * Returns null if the ray is nearly parallel to the plane.
 */
function unprojectToY(
  px: number,
  py: number, // pixel coords (CSS, not device)
  canvasW: number,
  canvasH: number, // CSS canvas size
  MVP: Mat4,
  targetY: number,
): [number, number, number] | null {
  const invMVP = inv4(MVP);
  if (!invMVP) return null;

  // Two NDC points on the ray (near and far)
  const ndcX = (px / canvasW) * 2 - 1;
  const ndcY = -(py / canvasH) * 2 + 1; // flip Y: CSS y=0 is top

  const unproj = (ndcZ: number): [number, number, number] => {
    const ix = invMVP[0] * ndcX + invMVP[4] * ndcY + invMVP[8] * ndcZ + invMVP[12];
    const iy = invMVP[1] * ndcX + invMVP[5] * ndcY + invMVP[9] * ndcZ + invMVP[13];
    const iz = invMVP[2] * ndcX + invMVP[6] * ndcY + invMVP[10] * ndcZ + invMVP[14];
    const iw = invMVP[3] * ndcX + invMVP[7] * ndcY + invMVP[11] * ndcZ + invMVP[15];
    return [ix / iw, iy / iw, iz / iw];
  };

  const near = unproj(-1);
  const far = unproj(1);
  const dy = far[1] - near[1];
  if (Math.abs(dy) < 1e-6) return null; // ray parallel to plane
  const t = (targetY - near[1]) / dy;
  return [near[0] + t * (far[0] - near[0]), targetY, near[2] + t * (far[2] - near[2])];
}

// ---------------------------------------------------------------------------
// WebGLPreview
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Box shader — renders stock sides + bottom as a closed solid
// ---------------------------------------------------------------------------

const VERT_BOX = `#version 300 es
precision highp float;
uniform mat4 uMVP;
uniform vec2 uStockXZ;
in vec3 aPos;
in vec3 aNorm;
out vec3 vNorm;
out vec2 vWorldXZ;
void main() {
  vNorm = aNorm;
  vWorldXZ = aPos.xz;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;

const FRAG_BOX = `#version 300 es
precision highp float;

uniform vec2 uStockXZ;

in vec3 vNorm;
in vec2 vWorldXZ;
out vec4 fragColor;

float hash21(vec2 p) {
  float h = dot(p, vec2(127.1, 311.7));
  return fract(sin(h) * 43758.5453123);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  vec2 shift = vec2(100.0);
  for (int i = 0; i < 5; i++) {
    v += a * noise2D(p);
    p = p * 2.0 + shift;
    a *= 0.5;
  }
  return v;
}

float woodGrain(vec2 worldXZ) {
  float x = worldXZ.x;
  float z = worldXZ.y;

  float ringFreq = 0.28;
  float ringWobble = fbm(vec2(x * 0.12, z * 0.35)) * 4.5;
  float rings = sin(z * ringFreq + ringWobble) * 0.5 + 0.5;

  float latewoodEdge = sin(z * ringFreq * 5.5 + ringWobble * 2.1) * 0.5 + 0.5;
  latewoodEdge = smoothstep(0.48, 0.52, latewoodEdge);

  float fineFreq = 2.8;
  float fineWobble = fbm(vec2(x * 0.3, z * 0.8)) * 1.8;
  float fineLines = sin(z * fineFreq + fineWobble) * 0.5 + 0.5;

  float figure = sin(x * 0.55 + fbm(worldXZ * 0.38) * 3.0) * 0.5 + 0.5;

  float rayNoise = fbm(vec2(x * 1.9, z * 0.22));
  float rays = smoothstep(0.72, 0.78, rayNoise) * 0.35;

  float arch = sin(z * 0.35 + abs(x) * 0.06 + fbm(vec2(x * 0.08, z * 0.15)) * 2.5) * 0.5 + 0.5;
  float archBlend = smoothstep(80.0, 200.0, abs(x));

  float ringPattern = mix(rings, arch, archBlend * 0.45);

  float result = ringPattern       * 0.44
               + latewoodEdge      * 0.18
               + fineLines         * 0.22
               + figure            * 0.10
               + rays              * 1.0;

  return clamp(result, 0.0, 1.0);
}

void main() {
  vec3 base = vec3(0.82, 0.68, 0.38);
  // Modulate with wood grain
  float grain = woodGrain(vWorldXZ);
  base = base * (0.68 + grain * 0.64);

  // Improved lighting matching the top-surface shader
  vec3 L1 = normalize(vec3(0.6, 1.0, 0.4));
  vec3 L2 = normalize(vec3(-0.8, 1.0, -0.5));
  vec3 n = normalize(vNorm);

  float d1 = max(dot(n, L1), 0.0);
  float d2 = max(dot(n, L2), 0.0);

  // Blinn-Phong specular
  vec3 viewDir = normalize(vec3(0.35, 1.0, 0.55));
  vec3 halfVec = normalize(L1 + viewDir);
  float spec = pow(max(dot(n, halfVec), 0.0), 48.0);

  float d = 0.22 + d1 * 0.75 + d2 * 0.22 + spec * 0.28;
  fragColor = vec4(pow(clamp(base * d, 0.0, 1.0), vec3(1.0/2.2)), 1.0);
}`;

// ---------------------------------------------------------------------------
// Cylinder shader — the SAME unrolled height-map grid, wrapped onto a cylinder
// for a rotary (4th-axis) job. The rasterizer already produces the surface over
// the unrolled cylinder (stockW = length, stockH = circumference = π·D), so this
// is purely a vertex remap + a radial-normal fragment; no CPU geometry change.
// ---------------------------------------------------------------------------

/** Cylinder-preview parameters for a rotary job (null/omitted = flat stock). */
export interface RotaryView {
  diameter: number; // mm
  wrapAxis: "x" | "y";
}

const VERT_CYL = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uHeightMap;
uniform float uStockT;    // radial wall / max cut depth (mm)
uniform float uRadius;    // cylinder radius R = D/2 (mm)
uniform float uAxialLen;  // stock length along the cylinder axis (mm)
uniform float uCirc;      // circumference span mapped around (= 2πR) (mm)
uniform int   uWrapX;     // 1 = X wraps (Y = length); 0 = Y wraps (X = length)
uniform mat4  uMVP;

layout(location = 0) in vec2 aUV;

out vec2  vUV;
out float vHeight;
out float vTheta;
out float vAxial;
out vec3  vWorldPos;

void main() {
  float h = texture(uHeightMap, aUV).r;
  vUV = aUV;
  vHeight = h;

  // Which UV axis runs along the length vs around the circumference. The wrap
  // param is flipped (1 - v) so the surface curls the same way the flat preview
  // lays it out (which uses 0.5 - v for Z) — otherwise the outer surface is a
  // mirror image and text reads reflected. See the flat VERT's wz mapping.
  float axialParam = (uWrapX == 1) ? aUV.y : aUV.x;
  float wrapParam  = 1.0 - ((uWrapX == 1) ? aUV.x : aUV.y);

  float axial  = (axialParam - 0.5) * uAxialLen;   // along world X
  float theta  = wrapParam * (uCirc / uRadius);     // = 2π·wrapParam
  float radius = uRadius - (uStockT - h);           // cut eats into the radius

  vTheta = theta;
  vAxial = axial;
  vec3 pos = vec3(axial, radius * cos(theta), radius * sin(theta));
  vWorldPos = pos;
  gl_Position = uMVP * vec4(pos, 1.0);
}`;

const FRAG_CYL = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uHeightMap;
uniform vec2  uTexelSize;  // 1/gridW, 1/gridH
uniform vec2  uCellMM;     // mm per texel in u and v
uniform float uStockT;
uniform float uRadius;
uniform int   uWrapX;
uniform int   uLaserMode;   // 1 = shade removed material as a laser burn, 0 = milled cut
uniform float uBurnDepth;   // mm of removed depth mapped to a full-black char (laser mode)
uniform vec3  uEye;
uniform vec3  uKeyDir;
uniform vec3  uFillDir;
uniform vec3  uCameraUp;

in vec2  vUV;
in float vHeight;
in float vTheta;
in float vAxial;
in vec3  vWorldPos;

out vec4 fragColor;

float hAt(vec2 uv) { return texture(uHeightMap, clamp(uv, vec2(0.0), vec2(1.0))).r; }

${GLSL_SURFACE}

void main() {
  // Height gradient (Sobel over a ~1.5-texel window), in mm, along u and v.
  vec2 e = uTexelSize * 1.5;
  float h00 = hAt(vUV + vec2(-e.x, -e.y)), h10 = hAt(vUV + vec2(0.0, -e.y)), h20 = hAt(vUV + vec2(e.x, -e.y));
  float h01 = hAt(vUV + vec2(-e.x,  0.0)),                                   h21 = hAt(vUV + vec2(e.x,  0.0));
  float h02 = hAt(vUV + vec2(-e.x,  e.y)), h12 = hAt(vUV + vec2(0.0,  e.y)), h22 = hAt(vUV + vec2(e.x,  e.y));
  float sobelU = (h20 + 2.0 * h21 + h22) - (h00 + 2.0 * h01 + h02); // +u
  float sobelV = (h02 + 2.0 * h12 + h22) - (h00 + 2.0 * h10 + h20); // +v
  vec2 stepMM = 1.5 * uCellMM;
  float dHdU = sobelU / (8.0 * stepMM.x);
  float dHdV = sobelV / (8.0 * stepMM.y);
  // radius = R - stockT + h, so dR/d… = dH/d… ; assign to axial vs arc by wrap.
  float dRdAxial = (uWrapX == 1) ? dHdV : dHdU;
  float dRdArc   = (uWrapX == 1) ? dHdU : dHdV;

  // Frame: radial base normal + axial/circumferential tangents (arc-length param).
  float ct = cos(vTheta), st = sin(vTheta);
  vec3 nRad   = vec3(0.0,  ct, st);
  vec3 tAxial = vec3(1.0, 0.0, 0.0);
  vec3 tCirc  = vec3(0.0, -st, ct);
  vec3 normal = normalize(nRad - dRdAxial * tAxial - dRdArc * tCirc);

  // Albedo from removed material — the SHARED ramp, so a rotary laser scorches
  // exactly as a flat one does. Grain runs along the rod: x = axial (length),
  // y = arc length (θ·R).
  float cutDepth = uStockT - vHeight;
  float grain    = woodTone(vec2(vAxial, vTheta * uRadius));
  vec3 albedo    = surfaceAlbedo(cutDepth, grain, uStockT, uLaserMode, uBurnDepth);
  albedo         = withSubPixelCuts(albedo, cutDepth, vUV, grain, uStockT, uLaserMode, uBurnDepth);

  // Lighting: hemisphere ambient + key + fill + soft sheen (same as flat).
  float key  = max(dot(normal, uKeyDir),  0.0);
  float fill = max(dot(normal, uFillDir), 0.0);
  float ambient = mix(0.22, 0.42, 0.5 + 0.5 * dot(normal, uCameraUp));
  vec3 viewDir = normalize(uEye - vWorldPos);
  vec3 halfV   = normalize(uKeyDir + viewDir);
  float sheen  = pow(max(dot(normal, halfV), 0.0), 24.0) * surfaceSheenAmount(uLaserMode);
  float diffuse = ambient + key * 0.85 + fill * 0.25;
  vec3 col = albedo * diffuse + vec3(sheen);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
  fragColor = vec4(col, 1.0);
}`;

const DEFAULT_YAW = Math.PI / 4;
const DEFAULT_PITCH = Math.atan(1 / Math.sqrt(2)); // ~35.26° isometric
const DEFAULT_ZOOM = 1.0;
/** The camera's vertical field of view, in radians. */
const FOV_Y = 0.6;

/**
 * How far back the camera has to stand to see a block of `size` (world x, y, z, about
 * the point it looks at) whole, from the direction of `yaw` and `pitch`, in a view
 * `aspect` times as wide as it is high, with a little room to spare at the sides.
 */
export function distanceToSee(
  size: readonly [number, number, number],
  yaw: number,
  pitch: number,
  aspect: number,
): number {
  const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  const halfHigh = Math.tan(FOV_Y / 2);
  const halfWide = halfHigh * aspect * 0.94;
  let dist = 0;
  for (const sx of [-0.5, 0.5])
    for (const sv of [-0.5, 0.5])
      for (const sz of [-0.5, 0.5]) {
        const [x, y, z] = [size[0] * sx, size[1] * sv, size[2] * sz];
        const right = x * cy - z * sy;
        const up = -x * sy * sp + y * cp - z * cy * sp;
        const nearer = x * cp * sy + y * sp + z * cp * cy;
        dist = Math.max(dist, nearer + Math.abs(right) / halfWide, nearer + Math.abs(up) / halfHigh);
      }
  return dist;
}
/**
 * The preview's zoom per wheel step is gentler than the design canvas's: one
 * mouse notch (a delta of 100) zoomed 0.92x here, 0.86x there. Raising the
 * canvas factor to this power keeps the notch at 0.92 while a pinch's small
 * deltas now zoom in proportion instead of a full step each.
 */
const PREVIEW_WHEEL_ZOOM_EXPONENT = Math.log(0.92) / Math.log(MOUSE_NOTCH_ZOOM);

/** Ceiling on the preview's device-pixel ratio. See {@link WebGLPreview.handleResize}. */
const MAX_PREVIEW_DPR = 2;

/**
 * How long the "restoring…" message may stand before it is replaced by one that
 * tells the user to reload. Long enough for a restore that is actually coming
 * (Chromium's is prompt), short enough that nobody sits watching a false claim.
 */
const RESTORE_GRACE_MS = 4000;

/**
 * The overlay message for the 3D preview, or null to show nothing. When the
 * block shows cuts, stay silent. When it doesn't, the message depends on WHY:
 * with no toolpaths this is the normal state for a geometry-only file (every
 * bundled example) — a friendly next step, not an error blaming the user's
 * "geometry selection"; with toolpaths present, point at the likely cause.
 * Pure, so the wording is unit-testable without a GL context.
 */
/**
 * Every word the preview draws, so a host can supply them in its reader's
 * language. cam/ is headless and imports no dictionaries; English is the default.
 */
export interface PreviewText {
  noMaterial: string;
  addToolpathLaser: string;
  addToolpathMill: string;
  resetView: string;
  noWebgl2: string;
  contextRestoring: string;
  contextLost: string;
  laser: string;
  toolType: (type: ToolType) => string;
}

export const PREVIEW_TEXT_EN: PreviewText = {
  noMaterial:
    "These toolpaths remove no material — check their cut depth and the geometry they target.",
  addToolpathLaser: "Add a toolpath in the CAM tab to see it lasered here.",
  addToolpathMill: "Add a toolpath in the CAM tab to see it carved here.",
  resetView: "Reset View",
  noWebgl2: "WebGL 2 not supported in this browser.",
  contextRestoring: "3D preview lost the graphics context — restoring…",
  contextLost:
    "3D preview lost the graphics context and could not get it back. Reload the page to restore it.",
  laser: "Laser",
  toolType: (type) => TOOL_TYPE_LABELS[type] ?? "End Mill",
};

/**
 * Did anything come off the block? Asked of the drawn field, for the amber "no
 * material" hint.
 *
 * Any removal counts, down to float noise. A mill threshold of 0.5mm stood here
 * with no reason recorded, and it told a drag knife's 0.2mm slit — or any
 * engrave shallower than half a millimetre — that it removed nothing, over a
 * picture showing the cut. (A laser burn is drawn a fixed shallow depth, so its
 * threshold was never the problem.)
 */
/**
 * Most vertices the 3-D surface mesh may have.
 *
 * The mesh used to have one vertex per height-map cell. A 48 x 98 in sheet at
 * the preview's 0.5 mm grid is 2,439 x 4,979 cells: 12 million vertices and 71
 * million indices in one draw. Firefox refuses any draw over 30 million indices
 * (`webgl.max-vert-ids-per-draw`), so on a sheet that size it drew no surface at
 * all — every cut invisible, while Chromium showed them. The index buffer alone
 * was 290 MB.
 *
 * Four million vertices is at most 24 million indices: under Firefox's cap with
 * room, and 96 MB. A mesh coarser than the grid loses only the relief of features
 * narrower than its spacing; colour, the shaded normal and the cut mask all read
 * the full-resolution texture per pixel, so a thin cut still shows.
 */
export const MAX_MESH_VERTS = 4_000_000;

/**
 * The surface mesh's vertex grid for a height map of `gridW` x `gridH` cells:
 * the grid itself when it fits {@link MAX_MESH_VERTS}, else the same aspect,
 * evenly thinned until it does.
 */
export function meshDims(gridW: number, gridH: number): { w: number; h: number } {
  if (gridW * gridH <= MAX_MESH_VERTS) return { w: gridW, h: gridH };
  let s = Math.sqrt((gridW * gridH) / MAX_MESH_VERTS);
  for (;;) {
    const w = Math.max(2, Math.floor((gridW - 1) / s) + 1);
    const h = Math.max(2, Math.floor((gridH - 1) / s) + 1);
    if (w * h <= MAX_MESH_VERTS) return { w, h };
    s *= 1.01;
  }
}

/**
 * Mark each cell the cutter reached: 255 where the surface sits more than
 * 0.01 mm below the stock top (the same "any removal" line `previewHasCuts`
 * draws for a mill), 0 elsewhere. The 3-D view mipmaps this so a pixel covering
 * many cells can tell a cut ran through it; see `withSubPixelCuts`.
 */
export function fillCutMask(heights: Float32Array, stockT: number, out: Uint8Array): Uint8Array {
  const below = stockT - 0.01;
  for (let i = 0; i < heights.length; i++) out[i] = heights[i] < below ? 255 : 0;
  return out;
}

export function previewHasCuts(hm: Pick<HeightMap, "data" | "stockT" | "laser">): boolean {
  let minH = hm.stockT;
  for (let i = 0; i < hm.data.length; i++) {
    if (hm.data[i] < minH) minH = hm.data[i];
  }
  return minH < hm.stockT - (hm.laser ? 0.05 : 0.01);
}

/** "not-drawn": there are toolpaths, and all of them cut what a height map cannot hold. */
export type PreviewToolpaths = boolean | "not-drawn";

export function previewStatusMessage(
  hasCuts: boolean,
  hasToolpaths: PreviewToolpaths,
  isLaser = false,
  text: PreviewText = PREVIEW_TEXT_EN,
): string | null {
  if (hasCuts || hasToolpaths === "not-drawn") return null;
  return hasToolpaths ? text.noMaterial : isLaser ? text.addToolpathLaser : text.addToolpathMill;
}

// Tool marker: a small solid cone drawn at the animated tool position. Kept
// deliberately simple — flat colour, no lighting — so it reads as a cursor on
// the carved surface rather than a rendered cutter. The cone is a unit shape
// (apex at the origin, body up +Y) that the draw pass scales and translates.
const VERT_MARKER = `#version 300 es
precision highp float;
uniform mat4 uMVP;
uniform mat4 uModel;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
out vec3 vNormal;
void main() {
  vNormal = mat3(uModel) * aNormal;
  gl_Position = uMVP * uModel * vec4(aPos, 1.0);
}`;

const FRAG_MARKER = `#version 300 es
precision highp float;
uniform vec4 uColor;
uniform vec3 uLightDir;
in vec3 vNormal;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal);
  float diff = max(dot(n, uLightDir), 0.0);
  // Cheap metal sheen: reflect the light about the normal and favour the part
  // pointing up toward the (roughly overhead) viewer.
  vec3 r = reflect(-uLightDir, n);
  float spec = pow(max(r.y, 0.0), 24.0) * 0.35;
  vec3 c = uColor.rgb * (0.35 + 0.65 * diff) + vec3(spec);
  fragColor = vec4(c, uColor.a);
}`;

/** The fields that determine a marker's shape (the tool geometry `markerProfile` reads). */
type MarkerTool = {
  toolType?: string;
  diameter?: number;
  vAngle?: number;
  tipDiameter?: number;
  tipAngle?: number;
  tipFlat?: number;
  neckDiameter?: number;
  reach?: number;
};

/** Machine-seconds of cutting the reveal plays per real second (10× real time). */
const REVEAL_TIME_SCALE = 10;

/**
 * Cumulative machine-time (s) up to and including each event, timed at that
 * event's own feed rate. A move's travel is its horizontal length plus the
 * vertical change in tool-tip height (a plunge — a sweep keeps a constant tip),
 * so a deep drill takes longer than a shallow one.
 */
export function revealTimeline(events: readonly RasterEvent[]): { cum: number[]; total: number } {
  const cum = new Array<number>(events.length);
  let acc = 0;
  let prevTip = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const dz = i > 0 ? Math.abs(ev.tip - prevTip) : 0;
    const len = Math.max(Math.hypot(ev.x1 - ev.x0, ev.y1 - ev.y0) + dz, 1e-3);
    const mmPerS = Math.max((ev.feedrate ?? 0) / 60, 1e-3);
    acc += len / mmPerS;
    cum[i] = acc;
    prevTip = ev.tip;
  }
  return { cum, total: events.length > 0 ? cum[events.length - 1] : 0 };
}

/** Radius (mm) of the beam head drawn for a laser job (the visible beam spot). */
const LASER_MARKER_RADIUS_MM = 0.6;
/** Length (mm) of the beam head drawn for a laser job. */
const LASER_MARKER_LENGTH_MM = 3;

/**
 * The revolved radius profile (y, r) for the reveal marker, bottom to top: the
 * actual cutter for a mill job, or a small beam head for a laser (whose op carries
 * diameter 0, so a mill profile would collapse to a point).
 */
export function markerProfile(tool: MarkerTool | undefined, laserMode: boolean): number[][] {
  if (laserMode) {
    return [
      [0, LASER_MARKER_RADIUS_MM],
      [LASER_MARKER_LENGTH_MM, LASER_MARKER_RADIUS_MM],
    ];
  }
  const R = (tool?.diameter ?? 6) / 2;
  // A real cutter has a short cutting head and a longer, slightly narrower
  // shank above it — that step is what makes the marker read as a tool.
  const shankR = R * 0.85;
  const shankH = Math.max(R * 6, 16);
  const withShank = (pts: number[][]): number[][] => {
    const top = pts[pts.length - 1][0];
    pts.push([top + R * 0.4, shankR], [top + R * 0.4 + shankH, shankR]);
    return pts;
  };

  switch (tool?.toolType) {
    case "ball-nose": {
      const pts: number[][] = [];
      for (let i = 0; i <= 8; i++) {
        const th = (i / 8) * (Math.PI / 2);
        pts.push([R * (1 - Math.cos(th)), R * Math.sin(th)]);
      }
      pts.push([R * 3, R]);
      return withShank(pts);
    }
    case "v-bit": {
      const tipR = Math.min(R, Math.max(0, tool.tipDiameter ?? 0) / 2);
      const halfTan = Math.tan(((tool.vAngle ?? 60) * Math.PI) / 360);
      const h = (R - tipR) / Math.max(halfTan, 0.05);
      const pts: number[][] =
        tipR > 1e-4
          ? [
              [0, tipR],
              [h, R],
            ]
          : [
              [0, 0],
              [h, R],
            ];
      return withShank(pts);
    }
    case "drill": {
      const tipH = R / Math.max(Math.tan(((tool.tipAngle ?? 118) * Math.PI) / 360), 0.05);
      const pts: number[][] = [
        [0, 0],
        [tipH, R],
        [tipH + R * 2, R],
      ];
      return withShank(pts);
    }
    case "tapered-ball-nose": {
      const tipR = Math.min(R, Math.max(0, tool.tipDiameter ?? 0) / 2);
      const halfTan = Math.tan(((tool.vAngle ?? 30) * Math.PI) / 360);
      const pts: number[][] = [];
      for (let i = 0; i <= 8; i++) {
        const th = (i / 8) * (Math.PI / 2);
        pts.push([tipR * (1 - Math.cos(th)), tipR * Math.sin(th)]);
      }
      const h = tipR + (R - tipR) / Math.max(halfTan, 0.05);
      pts.push([h, R]);
      return withShank(pts);
    }
    case "thread-mill": {
      // One 60° tooth on its neck, with the shank above: the neck is the part to watch.
      const flat = Math.max(0, tool.tipFlat ?? 0);
      const neckR = Math.min(R * 0.95, Math.max(0.1, (tool.neckDiameter || R * 1.2) / 2));
      const side = (R - neckR) * Math.tan(Math.PI / 6);
      const top = Math.max(tool.reach || R * 6, side * 2 + flat + R);
      return [
        [0, neckR],
        [side, R],
        [side + flat, R],
        [side * 2 + flat, neckR],
        [top, neckR],
        [top, shankR],
        [top + shankH, shankR],
      ];
    }
    default:
      // end-mill (and any unrecognised type): flat-bottomed flutes + shank.
      return withShank([
        [0, R],
        [R * 2, R],
      ]);
  }
}

/**
 * Human description of the cutter the reveal is currently driving, for the corner
 * label — e.g. "⌀6mm End Mill", "⌀12mm V-Bit 60°". A laser reads "Laser".
 */
export function toolDescription(
  tool: MarkerTool | undefined,
  laserMode: boolean,
  text: PreviewText = PREVIEW_TEXT_EN,
): string {
  if (laserMode) return text.laser;
  if (!tool) return "";
  const dia = Number((tool.diameter ?? 0).toFixed(2));
  const tt = (tool.toolType ?? "end-mill") as ToolType;
  const type =
    tt === "v-bit"
      ? `${text.toolType("v-bit")} ${tool.vAngle ?? 60}°`
      : tt === "drill"
        ? `${text.toolType("drill")} ${tool.tipAngle ?? 118}°`
        : text.toolType(tt);
  return `⌀${dia}mm ${type}`;
}

export class WebGLPreview {
  private canvas: HTMLCanvasElement;
  private resetBtn: HTMLButtonElement;
  private statusEl: HTMLElement;
  private gl!: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private ebo: WebGLBuffer | null = null;
  private heightTex!: WebGLTexture;
  /**
   * Dimensions the height texture's storage is allocated at. `texStorage2D` is
   * immutable, so a grid-size change means a new texture object — but only then,
   * never per frame. See {@link uploadHeightData}.
   */
  private texW = 0;
  private texH = 0;
  /** 1 byte per cell: cut or not, with mipmaps. See `withSubPixelCuts` in the shader. */
  private cutMaskTex!: WebGLTexture;
  /** CPU copy the mask is built in, reused while the grid size holds. */
  private cutMaskBuf: Uint8Array = new Uint8Array(1);
  /** True between `webglcontextlost` and `webglcontextrestored`; every GL call is a no-op then. */
  private contextLost = false;
  /** Swaps the "restoring…" message for a reload prompt if no restore arrives. */
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  private indexCount = 0;
  private boxProgram!: WebGLProgram;
  private boxVAO: WebGLVertexArrayObject | null = null;
  private boxVBO: WebGLBuffer | null = null;
  private boxEBO: WebGLBuffer | null = null;
  private boxIndexCount = 0;
  private markerProgram!: WebGLProgram;
  private markerVAO: WebGLVertexArrayObject | null = null;
  private markerVBO: WebGLBuffer | null = null;
  private markerEBO: WebGLBuffer | null = null;
  private markerIndexCount = 0;
  private toolSamples: ToolSample[] = [];
  private toolTotal = 0;
  private toolT = 0;
  private playing = false;
  private animFrame: number | null = null;
  private lastAnimAt = 0;
  private markerPos: ToolFrame | null = null;
  private revealEvents: RasterEvent[] = [];
  private revealData: Float32Array | null = null;
  /** Machine-time elapsed in the reveal, seconds (feed-rate driven, before scaling). */
  private revealTime = 0;
  private revealCum: number[] = [];
  private revealTotalTime = 0;
  private revealApplied = 0;
  private revealFrame: StockFrame | null = null;
  /** Key of the marker shape currently built, so it swaps only when the tool changes. */
  private revealToolKey = "";
  /** The caller's `tool` — the fallback shape when an event carries none. */
  private revealFallbackTool: MarkerTool | undefined;
  private scrubEl: HTMLInputElement | null = null;
  /** Corner label naming the cutter currently being simulated. */
  private toolLabelEl: HTMLDivElement | null = null;
  /** The orientation triad overlay; see {@link updateAxisGizmo}. */
  private axisEl: SVGSVGElement | null = null;
  /** Called when the reveal finishes (instead of looping). */
  onRevealEnd: (() => void) | null = null;

  // Cleanup and observer handles
  private abortController = new AbortController();
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  // Cylinder (rotary) preview: same grid VAO, wrapped by a dedicated program.
  // The box VAO is reused for the cylinder's end-cap disks in this mode.
  private cylProgram!: WebGLProgram;
  private rotary: RotaryView | null = null;
  private rotaryRadius = 0;
  /** Which solid the box VAO currently holds ("flat" box vs cylinder "caps"). */
  private builtMode: "flat" | "cyl" | null = null;
  /**
   * The last thing `render()` drew, kept so a context restore can rebuild from it.
   * A reference, not a copy — the caller owns this height map and the rasterizer
   * already holds it.
   */
  private lastHm: HeightMap | null = null;
  private lastRotary: RotaryView | null = null;
  private lastHasToolpaths: PreviewToolpaths = false;

  // Last rendered height map dimensions (for uniform upload)
  private gridW = 0;
  private gridH = 0;
  private stockW = 0;
  private stockH = 0;
  private stockT = 0;
  /** Shade the flat top surface as a laser burn rather than a milled cut. */
  private laserMode = false;
  /** World mm spanned by the grid (cell 0 → last cell), per axis — see render(). */
  private gridSpanX = 0;
  private gridSpanY = 0;

  // Orbit state
  private yaw = DEFAULT_YAW;
  private pitch = DEFAULT_PITCH;
  private zoom = DEFAULT_ZOOM;
  private dragging = false;
  private panning = false;
  private readonly wheelGesture = new WheelGesture();
  private lastMx = 0;
  private lastMy = 0;
  // Pan offset applied to the camera target (world-space)
  private panX = 0;
  private panY = 0;
  private panZ = 0;

  constructor(
    private host: HTMLElement,
    private text: () => PreviewText = () => PREVIEW_TEXT_EN,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.style.cssText = "display:block;width:100%;height:100%;";

    this.resetBtn = document.createElement("button");
    this.resetBtn.className = "webgl-reset-btn";
    this.resetBtn.innerHTML = ICONS.resetView;
    this.resetBtn.appendChild(document.createTextNode(this.text().resetView));
    this.resetBtn.addEventListener("click", () => this.resetView(), {
      signal: this.abortController.signal,
    });

    this.statusEl = document.createElement("div");
    this.statusEl.className = "webgl-status";
    this.statusEl.style.display = "none";

    this.scrubEl = document.createElement("input");
    this.scrubEl.type = "range";
    this.scrubEl.min = "0";
    this.scrubEl.max = "1000";
    this.scrubEl.value = "0";
    this.scrubEl.className = "webgl-scrub";
    this.scrubEl.style.display = "none";
    this.scrubEl.addEventListener(
      "input",
      () => this.scrubEl && this.seekReveal(Number(this.scrubEl.value) / 1000),
      { signal: this.abortController.signal },
    );

    this.toolLabelEl = document.createElement("div");
    this.toolLabelEl.className = "webgl-tool-label";
    this.toolLabelEl.style.display = "none";

    // Orientation triad — see `updateAxisGizmo`. 44×44 viewBox, origin at 22,22.
    this.axisEl = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.axisEl.setAttribute("viewBox", "0 0 44 44");
    this.axisEl.setAttribute("class", "webgl-axes");
    this.axisEl.setAttribute("aria-hidden", "true");

    host.appendChild(this.canvas);
    host.appendChild(this.resetBtn);
    host.appendChild(this.scrubEl);
    host.appendChild(this.statusEl);
    host.appendChild(this.toolLabelEl);
    host.appendChild(this.axisEl);

    // antialias:true → MSAA on the default framebuffer, which cleans up the
    // stepped silhouette where cut walls meet the floor.
    const gl = this.canvas.getContext("webgl2", { antialias: true, depth: true });
    if (!gl) {
      this.showError(this.text().noWebgl2);
      return;
    }
    this.gl = gl;

    // A driver can tear the context down under memory pressure — reported from a
    // 144 Hz Android tablet, where the canvas went white mid-simulation and stayed
    // white while the rest of the app kept working. The browser only *attempts* a
    // restore if the lost event is cancelled, so without these two listeners that
    // white rectangle is permanent for the life of the page.
    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, {
      signal: this.abortController.signal,
    });
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, {
      signal: this.abortController.signal,
    });

    this.buildGpuResources();
    this.bindOrbitControls();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(host);
    this.handleResize();
  }

  public get isDisposed(): boolean {
    return this.disposed;
  }

  /** True while the GPU context is gone. Exposed for tests and callers that poll. */
  public get isContextLost(): boolean {
    return this.contextLost;
  }

  /**
   * Create every GL object the preview owns. Runs once from the constructor, and
   * again from {@link handleContextRestored} — where none of the previous objects
   * exist any more, so this must not assume any of them do.
   */
  private buildGpuResources(): void {
    this.program = this.buildProgram(VERT, FRAG);
    this.boxProgram = this.buildProgram(VERT_BOX, FRAG_BOX);
    this.cylProgram = this.buildProgram(VERT_CYL, FRAG_CYL);
    this.markerProgram = this.buildProgram(VERT_MARKER, FRAG_MARKER);
    this.buildMarkerMesh([
      [0, 1],
      [3, 1],
    ]);
    this.heightTex = this.createHeightTexture(1, 1);
    this.cutMaskTex = this.createCutMaskTexture(1, 1);
    this.texW = 1;
    this.texH = 1;
    // texStorage2D leaves contents undefined, so zero the placeholder: a draw()
    // between construction and the first render() samples this.
    // Bound by name: creating the cut mask above left IT bound, and this float
    // upload into an R8 texture was rejected, so the placeholder stayed undefined.
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RED, gl.FLOAT, new Float32Array([0]));
    gl.bindTexture(gl.TEXTURE_2D, this.cutMaskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // a 1-byte row; see uploadHeightData
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  /**
   * The GPU context died. Cancelling the event is what makes the browser try to
   * give it back; without that the canvas is white for good. Stop the animation
   * first — its per-frame `draw()` would otherwise spin against a dead context.
   */
  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.pause();
    this.statusEl.textContent = this.text().contextRestoring;
    this.statusEl.style.display = "block";
    // Cancelling the event asks for a restore; it does not promise one, and a
    // driver that has run out of room may never give it back. Say "restoring" only
    // for as long as that can still be true — a message that sits there claiming
    // to be working is the UI telling the user something false, and it is also
    // the difference between "wait" and "reload", which is the only thing they can
    // act on. This message is the one diagnostic that survives a declined
    // analytics banner, so it is what a reporter can be asked about.
    if (this.lostTimer !== null) clearTimeout(this.lostTimer);
    this.lostTimer = setTimeout(() => {
      this.lostTimer = null;
      if (!this.contextLost || this.disposed) return;
      this.statusEl.textContent = this.text().contextLost;
    }, RESTORE_GRACE_MS);
    // Reported, not thrown: this is the only signal that says whether a white
    // preview on a given device is a context loss or something else. `captureError`
    // dedupes, so a device that loses the context repeatedly still sends one.
    // It is consent-gated, so it may send nothing at all — hence the message above.
    captureError(new Error("WebGL context lost"), {
      where: "WebGLPreview",
      gridW: this.gridW,
      gridH: this.gridH,
      canvasW: this.canvas.width,
      canvasH: this.canvas.height,
      dpr: window.devicePixelRatio,
    });
  };

  /**
   * The context came back. Every GL object from the old one is gone, so drop the
   * stale handles before rebuilding — the builders delete what they find, and
   * deleting an object from a dead context is at best a no-op.
   *
   * A loss mid-simulation lands on the finished part rather than resuming the
   * replay: `render()` is the path that has always rebuilt everything from a
   * height map, and reusing it beats a second, less-travelled restore path.
   */
  private handleContextRestored = (): void => {
    if (this.disposed) return;
    this.contextLost = false;
    if (this.lostTimer !== null) {
      clearTimeout(this.lostTimer);
      this.lostTimer = null;
    }

    this.vao = null;
    this.vbo = null;
    this.ebo = null;
    this.indexCount = 0;
    this.boxVAO = null;
    this.boxVBO = null;
    this.boxEBO = null;
    this.boxIndexCount = 0;
    this.markerVAO = null;
    this.markerVBO = null;
    this.markerEBO = null;
    this.markerIndexCount = 0;
    // Forces the solid to rebuild in `render()`; `indexCount = 0` does the same
    // for the surface mesh.
    this.builtMode = null;

    this.buildGpuResources();
    this.handleResize();

    this.statusEl.textContent = "";
    this.statusEl.style.display = "none";
    if (this.lastHm) this.render(this.lastHm, this.lastRotary, this.lastHasToolpaths);
    else this.draw();
  };

  /**
   * Release all GPU resources (programs, shaders, buffers, textures, VAOs),
   * disconnect observers, remove window/element event listeners, and detach DOM nodes.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.abortController.abort();

    if (this.animFrame !== null) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
    if (this.lostTimer !== null) {
      clearTimeout(this.lostTimer);
      this.lostTimer = null;
    }

    this.canvas.remove();
    this.resetBtn.remove();
    this.scrubEl?.remove();
    this.statusEl.remove();
    this.toolLabelEl?.remove();
    this.axisEl?.remove();

    const gl = this.gl;
    if (gl) {
      if (this.vao) {
        gl.deleteVertexArray(this.vao);
        this.vao = null;
      }
      if (this.vbo) {
        gl.deleteBuffer(this.vbo);
        this.vbo = null;
      }
      if (this.ebo) {
        gl.deleteBuffer(this.ebo);
        this.ebo = null;
      }

      if (this.boxVAO) {
        gl.deleteVertexArray(this.boxVAO);
        this.boxVAO = null;
      }
      if (this.boxVBO) {
        gl.deleteBuffer(this.boxVBO);
        this.boxVBO = null;
      }
      if (this.boxEBO) {
        gl.deleteBuffer(this.boxEBO);
        this.boxEBO = null;
      }

      if (this.markerVAO) {
        gl.deleteVertexArray(this.markerVAO);
        this.markerVAO = null;
      }
      if (this.markerVBO) {
        gl.deleteBuffer(this.markerVBO);
        this.markerVBO = null;
      }
      if (this.markerEBO) {
        gl.deleteBuffer(this.markerEBO);
        this.markerEBO = null;
      }

      if (this.heightTex) {
        gl.deleteTexture(this.heightTex);
      }
      if (this.cutMaskTex) {
        gl.deleteTexture(this.cutMaskTex);
      }

      this.deleteProgram(this.program);
      this.deleteProgram(this.boxProgram);
      this.deleteProgram(this.cylProgram);
      this.deleteProgram(this.markerProgram);

      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }

  render(hm: HeightMap, rotary: RotaryView | null = null, hasToolpaths: PreviewToolpaths = false): void {
    if (this.disposed) return;
    const gl = this.gl;
    if (!gl) return;

    // Retained even while the context is lost, so the restore has something to
    // rebuild from — and so a render() that arrives during the gap is not dropped.
    this.lastHm = hm;
    this.lastRotary = rotary;
    this.lastHasToolpaths = hasToolpaths;
    if (this.contextLost) return;

    const mode: "flat" | "cyl" = rotary ? "cyl" : "flat";
    const needsMesh = this.indexCount === 0 || this.gridW !== hm.gridW || this.gridH !== hm.gridH;
    // The box VAO holds either the flat box or the cylinder end-caps; rebuild it
    // when the solid kind, the stock size, or the cylinder radius changes.
    const solidChanged =
      this.builtMode !== mode ||
      this.boxVAO === null ||
      hm.stockW !== this.stockW ||
      hm.stockH !== this.stockH ||
      hm.stockT !== this.stockT ||
      (rotary ? rotary.diameter / 2 !== this.rotaryRadius : false);

    this.gridW = hm.gridW;
    this.gridH = hm.gridH;
    this.stockW = hm.stockW;
    this.stockH = hm.stockH;
    this.stockT = hm.stockT;
    // The rasterizer stamps cells at a uniform mm-per-cell size; use that exact
    // size so the surface matches the grid. Fall back to the legacy stockW/(gridW-1)
    // mapping only for synthetic height maps (tests) that don't carry cellMM.
    this.gridSpanX = hm.cellMM !== undefined ? (this.gridW - 1) * hm.cellMM : this.stockW;
    this.gridSpanY = hm.cellMM !== undefined ? (this.gridH - 1) * hm.cellMM : this.stockH;
    this.laserMode = hm.laser ?? false;
    this.rotary = rotary;
    this.rotaryRadius = rotary ? rotary.diameter / 2 : 0;

    if (needsMesh) this.buildMesh(hm.gridW, hm.gridH);
    if (solidChanged) {
      const modeChanged = this.builtMode !== mode;
      if (rotary) this.buildCapsMesh();
      else this.buildBoxMesh();
      this.builtMode = mode;
      if (modeChanged) this.resetView();
    }

    // A fresh render supersedes any in-flight animation: the new heightmap IS the
    // surface, not a progressive replay, and a stale marker would otherwise keep
    // drifting over it.
    this.pause();
    this.revealEvents = [];
    this.revealData = null;
    this.revealFrame = null;
    this.markerPos = null;
    this.toolSamples = [];
    if (this.scrubEl) this.scrubEl.style.display = "none";
    if (this.toolLabelEl) this.toolLabelEl.style.display = "none";

    // Upload height data as R32F texture
    this.uploadHeightData(hm.data);

    // Scan for any material removal so we can hint when the preview shows a bare
    // block. The message is context-aware: with no toolpaths this is the normal,
    // expected state (a geometry-only file — e.g. every bundled example), so it
    // reads as a friendly next step, not an error. Only when toolpaths exist but
    // remove nothing does it point at the likely cause.
    const msg = previewStatusMessage(previewHasCuts(hm), hasToolpaths, !!hm.laser, this.text());
    this.statusEl.textContent = msg ?? "";
    this.statusEl.style.display = msg ? "block" : "none";

    this.draw();
  }

  resetView(): void {
    this.yaw = this.rotary ? 0 : DEFAULT_YAW;
    this.pitch = this.rotary ? -Math.PI / 2 : DEFAULT_PITCH;
    this.zoom = DEFAULT_ZOOM;
    this.panX = 0;
    this.panY = 0;
    this.panZ = 0;
    this.draw();
  }

  // --- toolpath animation ---------------------------------------------------

  /**
   * Supply the ordered tool positions (already mapped to preview world coords,
   * see {@link ./toolpathAnimation}.walkToolpath). Replaces any current path and
   * parks the marker at the start; call {@link play} to begin.
   */
  setToolpath(samples: ToolSample[]): void {
    this.toolSamples = samples;
    this.toolTotal = toolpathLength(samples);
    this.toolT = 0;
    this.revealEvents = [];
    this.revealData = null;
    this.markerPos = samples.length > 0 ? samples[0].pos : null;
    this.pause();
    this.draw();
  }

  play(): void {
    if (this.playing || this.contextLost) return;
    if (this.revealEvents.length === 0 && this.toolSamples.length < 2) return;
    this.playing = true;
    this.lastAnimAt = 0;
    this.animFrame = requestAnimationFrame(this.tick);
  }

  pause(): void {
    this.playing = false;
    if (this.animFrame !== null) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
  }

  /** Move the playhead to `t` ∈ [0,1] and redraw (used by a scrubber). */
  seek(t: number): void {
    this.toolT = Math.max(0, Math.min(1, t));
    if (this.toolSamples.length > 0) this.markerPos = positionAt(this.toolSamples, this.toolT);
    this.draw();
  }

  /**
   * Start a progressive reveal: replay the rasterizer's recorded timeline a
   * batch at a time, moving the marker to the leading edge. Requires `render()`
   * to have run first — the mesh and grid dimensions come from there.
   */
  setReveal(
    events: RasterEvent[],
    frame: StockFrame,
    tool?: {
      toolType: string;
      diameter: number;
      vAngle?: number;
      tipDiameter?: number;
      tipAngle?: number;
      tipFlat?: number;
      neckDiameter?: number;
      reach?: number;
    },
    baseData?: Float32Array,
  ): void {
    this.revealEvents = events;
    this.revealFrame = frame;
    // Start from a supplied base (the stock left by earlier toolpaths) when one
    // is given; otherwise start from the uncut blank.
    this.revealData =
      baseData && baseData.length === this.gridW * this.gridH
        ? new Float32Array(baseData)
        : new Float32Array(this.gridW * this.gridH).fill(this.stockT);
    // Precompute cumulative machine time (each event at its own feed rate) so the
    // reveal advances by feed rate, not a flat speed — a slow plunge takes longer
    // than a fast cut, and a v-carve's thousands of short chords don't starve the
    // other toolpaths.
    const timeline = revealTimeline(events);
    this.revealCum = timeline.cum;
    this.revealTotalTime = timeline.total;
    this.revealTime = 0;
    this.revealApplied = 0;
    this.toolSamples = [];
    this.pause();

    // Shape the marker like the actual cutter, at its true diameter. Start from
    // the first event's own tool so a multi-tool job shows the right shape from
    // the first frame; the caller's `tool` is only the fallback.
    this.revealFallbackTool = tool;
    const firstTool = events[0]?.tool ?? tool;
    this.revealToolKey = WebGLPreview.markerToolKey(firstTool);
    this.buildMarkerFor(firstTool);
    this.setToolLabel(firstTool);

    this.markerPos = this.revealMarkerAt(0, 0);
    if (this.revealData) this.uploadHeightData(this.revealData);
    if (this.scrubEl) {
      this.scrubEl.value = "0";
      this.scrubEl.style.display = "block";
    }
    // The reveal is about to cut, so a "no material" warning (from an uncut base
    // when isolating the first toolpath) would be wrong — clear it.
    this.statusEl.textContent = "";
    this.statusEl.style.display = "none";
    this.draw();
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  /** Advance the animation one frame and redraw. */
  private tick = (now: number): void => {
    this.animFrame = null;
    if (!this.playing || this.disposed) return;
    if (this.lastAnimAt === 0) this.lastAnimAt = now;
    const dt = Math.max(0, now - this.lastAnimAt);
    this.lastAnimAt = now;

    if (this.revealEvents.length > 0 && this.revealData) this.advanceReveal(dt);
    else if (this.toolSamples.length > 1) this.advanceMarker(dt);

    this.draw();
    this.animFrame = requestAnimationFrame(this.tick);
  };

  /** Move the marker along the posted toolpath at a constant world speed. */
  private advanceMarker(dt: number): void {
    const SPEED_MM_S = 60;
    if (this.toolTotal > 0) {
      this.toolT += (SPEED_MM_S * dt) / 1000 / this.toolTotal;
      if (this.toolT >= 1) this.toolT -= Math.floor(this.toolT);
      this.markerPos = positionAt(this.toolSamples, this.toolT);
    }
  }

  /** Apply the next slice of the reveal and move the marker to its leading edge. */
  private advanceReveal(dt: number): void {
    // Play machine time at a fixed multiple of real time, so a minutes-long relief
    // is watchable while a slow plunge still takes proportionally longer than a
    // fast cut (the relative timing comes from each event's own feed rate).
    this.revealTime = Math.min(
      this.revealTotalTime,
      this.revealTime + (REVEAL_TIME_SCALE * dt) / 1000,
    );
    const { idx, frac } = this.revealProgressAt(this.revealTime);
    this.syncMarkerTool(this.revealEvents[idx]?.tool);
    // Apply up to and including the current event, so the final event lands when
    // the reveal completes.
    const applyUpTo = Math.min(this.revealEvents.length, idx + 1);
    while (this.revealApplied < applyUpTo) {
      this.revealEvents[this.revealApplied].apply(this.revealData!);
      this.revealApplied++;
    }
    this.uploadHeightData(this.revealData!);
    this.markerPos = this.revealMarkerAt(idx, frac);
    if (this.scrubEl && this.revealTotalTime > 0) {
      this.scrubEl.value = String(Math.round((this.revealTime / this.revealTotalTime) * 1000));
    }
    if (this.revealTime >= this.revealTotalTime) {
      this.pause();
      this.onRevealEnd?.();
    }
  }

  /** Which event (and fraction within it) a machine-time `time` reaches. */
  private revealProgressAt(time: number): { idx: number; frac: number } {
    const cum = this.revealCum;
    const total = cum.length;
    if (total === 0) return { idx: 0, frac: 0 };
    let lo = 0;
    let hi = total - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    const before = lo > 0 ? cum[lo - 1] : 0;
    const len = cum[lo] - before;
    return { idx: lo, frac: len > 1e-9 ? Math.max(0, Math.min(1, (time - before) / len)) : 0 };
  }

  /** Tool position part-way through the timeline (the fraction is within an event). */
  private revealMarkerAt(idx: number, frac: number): ToolFrame | null {
    const total = this.revealEvents.length;
    if (total === 0 || !this.revealFrame) return null;
    const i = Math.min(total - 1, Math.max(0, idx));
    const ev = this.revealEvents[i];
    const x = ev.x0 + (ev.x1 - ev.x0) * frac;
    const y = ev.y0 + (ev.y1 - ev.y0) * frac;
    return gcodeToWorld(x, y, ev.tip - this.revealFrame.stockT, this.revealFrame);
  }

  /** Jump the reveal to `t` ∈ [0,1] (driven by the scrubber). */
  seekReveal(t: number): void {
    const total = this.revealEvents.length;
    if (total === 0 || !this.revealData) return;
    const time = Math.max(0, Math.min(1, t)) * this.revealTotalTime;
    const { idx, frac } = this.revealProgressAt(time);
    this.syncMarkerTool(this.revealEvents[idx]?.tool);
    this.revealData.fill(this.stockT);
    for (let i = 0; i < idx; i++) this.revealEvents[i].apply(this.revealData);
    this.revealTime = time;
    this.revealApplied = idx;
    this.uploadHeightData(this.revealData);
    this.markerPos = this.revealMarkerAt(idx, frac);
    this.draw();
  }

  /** A stable identity for a marker shape — rebuild the mesh only when it changes. */
  private static markerToolKey(tool: MarkerTool | undefined): string {
    if (!tool) return "";
    return `${tool.toolType ?? ""}|${tool.diameter ?? ""}|${tool.vAngle ?? ""}|${tool.tipDiameter ?? ""}|${tool.tipAngle ?? ""}`;
  }

  /** Rebuild the marker mesh for `tool` (revolved radius profile + shank). */
  private buildMarkerFor(tool: MarkerTool | undefined): void {
    this.buildMarkerMesh(markerProfile(tool, this.laserMode));
  }

  /** Swap the marker shape when the reveal crosses into a different toolpath's tool. */
  private syncMarkerTool(tool: MarkerTool | undefined): void {
    // An event with no tool (a synthetic event, or one built before #4) falls back
    // to the caller's shape rather than resetting to the default cutter.
    const shape = tool ?? this.revealFallbackTool;
    const key = WebGLPreview.markerToolKey(shape);
    if (key === this.revealToolKey) return;
    this.revealToolKey = key;
    this.buildMarkerFor(shape);
    this.setToolLabel(shape);
  }

  /** Show the corner label naming the cutter, or hide it when there is none. */
  private setToolLabel(tool: MarkerTool | undefined): void {
    if (!this.toolLabelEl) return;
    const text = toolDescription(tool, this.laserMode, this.text());
    if (!text) {
      this.toolLabelEl.style.display = "none";
      return;
    }
    this.toolLabelEl.textContent = text;
    this.toolLabelEl.style.display = "block";
  }

  /**
   * Write the height field into the R32F texture.
   *
   * `texSubImage2D` into storage allocated once — NOT `texImage2D`, which
   * reallocates. The reveal calls this every animation frame, so `texImage2D` here
   * meant a fresh GPU allocation per frame (up to 16 MB at `MAX_CELLS`) while
   * earlier frames were still in flight. That churn is what a mobile driver
   * answers by dropping the context; see {@link handleContextLost}.
   */
  private uploadHeightData(data: Float32Array): void {
    const gl = this.gl;
    const w = this.gridW || 1;
    const h = this.gridH || 1;
    if (w !== this.texW || h !== this.texH) {
      // Immutable storage cannot be resized, so a new grid needs a new texture.
      // That happens on a `render()` with different stock, never inside the loop.
      gl.deleteTexture(this.heightTex);
      this.heightTex = this.createHeightTexture(w, h);
      gl.deleteTexture(this.cutMaskTex);
      this.cutMaskTex = this.createCutMaskTexture(w, h);
      this.texW = w;
      this.texH = h;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, data);

    // The mask follows the heights on every upload, the reveal's frames included,
    // so a cut the animation has not reached yet is not tinted early.
    if (this.cutMaskBuf.length !== w * h) this.cutMaskBuf = new Uint8Array(w * h);
    fillCutMask(data, this.stockT, this.cutMaskBuf);
    gl.bindTexture(gl.TEXTURE_2D, this.cutMaskTex);
    // One byte per cell, rows packed tight. WebGL's default UNPACK_ALIGNMENT is 4,
    // so any grid whose width is not a multiple of 4 — most of them — had the
    // upload REJECTED (INVALID_OPERATION), leaving an empty mask and no error a
    // user could see. The height upload never hit this: a float row is always a
    // multiple of 4 bytes.
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, this.cutMaskBuf);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Build the marker mesh by revolving a radius profile around the Y axis. */
  private buildMarkerMesh(profile: number[][], segments = 24): void {
    const gl = this.gl;
    if (this.markerVAO) {
      gl.deleteVertexArray(this.markerVAO);
      this.markerVAO = null;
    }
    if (this.markerVBO) {
      gl.deleteBuffer(this.markerVBO);
      this.markerVBO = null;
    }
    if (this.markerEBO) {
      gl.deleteBuffer(this.markerEBO);
      this.markerEBO = null;
    }

    const rows = profile.length;
    // Outward slope dr/dy at each profile row, for the surface normals.
    const slope: number[] = new Array(rows);
    for (let p = 0; p < rows; p++) {
      const p0 = Math.max(0, p - 1);
      const p1 = Math.min(rows - 1, p + 1);
      const dy = profile[p1][0] - profile[p0][0];
      slope[p] = dy > 1e-9 ? (profile[p1][1] - profile[p0][1]) / dy : 0;
    }

    const pos: number[] = [];
    const idx: number[] = [];
    const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
      pos.push(x, y, z, nx, ny, nz);
      return pos.length / 6 - 1;
    };

    for (let p = 0; p < rows; p++) {
      const y = profile[p][0];
      const r = profile[p][1];
      const m = slope[p];
      for (let s = 0; s < segments; s++) {
        const a = (s / segments) * Math.PI * 2;
        const cx = Math.cos(a);
        const sz = Math.sin(a);
        // Outward normal of a surface of revolution: (cos θ, -dr/dy, sin θ).
        const nx = cx;
        const ny = -m;
        const nz = sz;
        const len = Math.hypot(nx, ny, nz) || 1;
        push(r * cx, y, r * sz, nx / len, ny / len, nz / len);
      }
    }
    for (let p = 0; p < rows - 1; p++) {
      for (let s = 0; s < segments; s++) {
        const s2 = (s + 1) % segments;
        const a = p * segments + s;
        const b = p * segments + s2;
        const c = (p + 1) * segments + s;
        const d = (p + 1) * segments + s2;
        idx.push(a, c, d, a, d, b);
      }
    }
    // Cap any flat end (radius > 0) so the tool looks solid from above/below.
    if (profile[0][1] > 1e-4) {
      const c = push(0, profile[0][0], 0, 0, -1, 0);
      for (let s = 0; s < segments; s++) idx.push(c, (s + 1) % segments, s);
    }
    if (profile[rows - 1][1] > 1e-4) {
      const c = push(0, profile[rows - 1][0], 0, 0, 1, 0);
      const base = (rows - 1) * segments;
      for (let s = 0; s < segments; s++) idx.push(c, base + s, base + ((s + 1) % segments));
    }

    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);

    const ebo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bindVertexArray(null);

    this.markerVAO = vao;
    this.markerVBO = vbo;
    this.markerEBO = ebo;
    this.markerIndexCount = idx.length;
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    // Capped, not raw. `cssPx × dpr` IS the panel's physical pixel count, so an
    // uncapped buffer on a 2944×1840 tablet is ~40% larger than on a 2560×1536 one
    // — real, but a long way from the headline cause of a lost context (that was
    // per-frame texture churn, see uploadHeightData). Capping is cheap insurance
    // on a device already short of GPU memory: past 2 the extra samples buy
    // nothing visible on a smoothly shaded surface.
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_PREVIEW_DPR);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (this.gl) {
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.draw();
    }
  }

  private buildMesh(cellsW: number, cellsH: number): void {
    const gl = this.gl;
    // The mesh has its own size, capped below the grid's on a big sheet; see
    // meshDims. Vertices still read heights from the full-resolution texture.
    const { w: gridW, h: gridH } = meshDims(cellsW, cellsH);

    // Create UV vertices: one per grid cell corner
    const uvs = new Float32Array(gridW * gridH * 2);
    let vi = 0;
    for (let row = 0; row < gridH; row++) {
      for (let col = 0; col < gridW; col++) {
        uvs[vi++] = col / (gridW - 1);
        uvs[vi++] = row / (gridH - 1);
      }
    }

    // Create index buffer for GL_TRIANGLES
    const triCount = (gridW - 1) * (gridH - 1) * 2;
    const indices = new Uint32Array(triCount * 3);
    let ii = 0;
    for (let row = 0; row < gridH - 1; row++) {
      for (let col = 0; col < gridW - 1; col++) {
        const tl = row * gridW + col;
        const tr = tl + 1;
        const bl = tl + gridW;
        const br = bl + 1;
        indices[ii++] = tl;
        indices[ii++] = bl;
        indices[ii++] = tr;
        indices[ii++] = tr;
        indices[ii++] = bl;
        indices[ii++] = br;
      }
    }
    this.indexCount = indices.length;

    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.ebo) gl.deleteBuffer(this.ebo);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);

    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

    const aUV = gl.getAttribLocation(this.program, "aUV");
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 0, 0);

    this.ebo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);
  }

  private buildBoxMesh(): void {
    const gl = this.gl;
    const hw = this.stockW / 2;
    const hd = this.stockH / 2;
    const t = this.stockT;

    // Interleaved: [x,y,z, nx,ny,nz] per vertex; 5 faces (no top — height map is the top)
    const verts: number[] = [];
    const idx: number[] = [];

    const addFace = (corners: [number, number, number][], norm: [number, number, number]) => {
      const base = verts.length / 6;
      for (const [x, y, z] of corners) verts.push(x, y, z, ...norm);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    addFace(
      [
        [-hw, 0, -hd],
        [hw, 0, -hd],
        [hw, 0, hd],
        [-hw, 0, hd],
      ],
      [0, -1, 0],
    ); // bottom
    addFace(
      [
        [-hw, 0, hd],
        [hw, 0, hd],
        [hw, t, hd],
        [-hw, t, hd],
      ],
      [0, 0, 1],
    ); // front
    addFace(
      [
        [hw, 0, -hd],
        [-hw, 0, -hd],
        [-hw, t, -hd],
        [hw, t, -hd],
      ],
      [0, 0, -1],
    ); // back
    addFace(
      [
        [-hw, 0, -hd],
        [-hw, 0, hd],
        [-hw, t, hd],
        [-hw, t, -hd],
      ],
      [-1, 0, 0],
    ); // left
    addFace(
      [
        [hw, 0, hd],
        [hw, 0, -hd],
        [hw, t, -hd],
        [hw, t, hd],
      ],
      [1, 0, 0],
    ); // right

    if (this.boxVAO) gl.deleteVertexArray(this.boxVAO);
    if (this.boxVBO) gl.deleteBuffer(this.boxVBO);
    if (this.boxEBO) gl.deleteBuffer(this.boxEBO);

    this.boxVAO = gl.createVertexArray()!;
    gl.bindVertexArray(this.boxVAO);

    this.boxVBO = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

    this.boxEBO = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxEBO);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    const stride = 6 * 4;
    const aPos = gl.getAttribLocation(this.boxProgram, "aPos");
    const aNorm = gl.getAttribLocation(this.boxProgram, "aNorm");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aNorm);
    gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, stride, 3 * 4);

    gl.bindVertexArray(null);
    this.boxIndexCount = idx.length;
  }

  /**
   * Cylinder end caps: two disks (triangle fans) at the axial ends, radius R,
   * facing ±X, so the wrapped tube reads as a solid dowel. Rendered with the box
   * program (same interleaved pos+normal layout), so it reuses the box VAO — in
   * rotary mode the flat box is never drawn.
   */
  private buildCapsMesh(): void {
    const gl = this.gl;
    const R = this.rotaryRadius;
    const wrapX = this.rotary?.wrapAxis === "x";
    const half = (wrapX ? this.stockH : this.stockW) / 2;
    const SEG = 96;

    const verts: number[] = [];
    const idx: number[] = [];
    const addCap = (x: number, nx: number) => {
      const base = verts.length / 6;
      verts.push(x, 0, 0, nx, 0, 0); // fan centre
      for (let i = 0; i <= SEG; i++) {
        const th = (i / SEG) * Math.PI * 2;
        verts.push(x, R * Math.cos(th), R * Math.sin(th), nx, 0, 0);
      }
      for (let i = 1; i <= SEG; i++) {
        const a = base + i;
        const b = base + i + 1;
        // Wind so the outward (±x) face is front.
        if (nx > 0) idx.push(base, a, b);
        else idx.push(base, b, a);
      }
    };
    addCap(+half, +1);
    addCap(-half, -1);

    if (this.boxVAO) gl.deleteVertexArray(this.boxVAO);
    if (this.boxVBO) gl.deleteBuffer(this.boxVBO);
    if (this.boxEBO) gl.deleteBuffer(this.boxEBO);

    this.boxVAO = gl.createVertexArray()!;
    gl.bindVertexArray(this.boxVAO);

    this.boxVBO = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.boxVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);

    this.boxEBO = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.boxEBO);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    const stride = 6 * 4;
    const aPos = gl.getAttribLocation(this.boxProgram, "aPos");
    const aNorm = gl.getAttribLocation(this.boxProgram, "aNorm");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aNorm);
    gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, stride, 3 * 4);

    gl.bindVertexArray(null);
    this.boxIndexCount = idx.length;
  }

  /**
   * Allocate the height texture's storage at `w`×`h`.
   *
   * `texStorage2D` (WebGL 2) allocates once and immutably, which is what lets
   * {@link uploadHeightData} write with `texSubImage2D` instead of reallocating
   * the texture on every frame of the reveal. Contents are undefined until
   * written — every caller writes the full rect immediately after.
   */
  private createHeightTexture(w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, w, h);
    // Linear filtering smooths the raster's cell steps in BOTH the mesh vertex
    // heights and the shaded normals, so cut walls read as clean slopes instead
    // of a stair-stepped zipper. R32F linear needs OES_texture_float_linear;
    // fall back to NEAREST (still correct, just crisper steps) if unavailable.
    const linear = gl.getExtension("OES_texture_float_linear") != null;
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /**
   * The cut mask: R8 with a full mip chain, trilinear, so a level holds the
   * share of each footprint that was cut (see `withSubPixelCuts`). R8 is
   * filterable and mip-generable in core WebGL 2, unlike R32F.
   */
  private createCutMaskTexture(w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const levels = Math.floor(Math.log2(Math.max(w, h, 1))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /**
   * Camera framing: orbit distance basis (`diag`) and look-at target. Flat stock
   * frames on the block centre (Y = half thickness); a rotary cylinder frames on
   * the axis (origin) and sizes to its length × diameter. Shared by draw / zoom /
   * pan so they never drift.
   */
  private viewMetrics(): { diag: number; dist: number; target: [number, number, number] } {
    // A view higher than it is wide, as beside the drawing, shows less from side to side
    // than from top to bottom, and the ends of the stock fell outside it. Judged from the
    // angle the view opens at, so that turning the stock does not move the camera.
    const aspect = (this.canvas.width || 1) / (this.canvas.height || 1);
    const back = (diag: number, size: [number, number, number], yaw: number, pitch: number) =>
      Math.max(diag * 1.4, distanceToSee(size, yaw, pitch, aspect)) / this.zoom;
    if (this.rotary) {
      const axialLen = this.rotary.wrapAxis === "x" ? this.stockH : this.stockW;
      const dia = this.rotaryRadius * 2;
      const diag = Math.hypot(axialLen, dia);
      return {
        diag,
        dist: back(diag, [axialLen, dia, dia], 0, -Math.PI / 2),
        target: [this.panX, this.panY, this.panZ],
      };
    }
    const diag = Math.sqrt(this.stockW ** 2 + this.stockH ** 2 + this.stockT ** 2);
    return {
      diag,
      dist: back(diag, [this.stockW, this.stockT, this.stockH], DEFAULT_YAW, DEFAULT_PITCH),
      target: [this.panX, this.stockT * 0.5 + this.panY, this.panZ],
    };
  }

  /**
   * The axis triad, bottom-left: which way X, Y and Z point right now.
   *
   * The preview orbits freely and had nothing on it saying which way was
   * which. Two drags in and there is no way to tell the near edge of the stock
   * from the far one, or +X from −X — which matters here more than in a
   * modelling app, because the thing being looked at is a piece of stock whose
   * orientation on the machine bed is the whole question.
   *
   * Drawn as a flat SVG rather than a GL pass: it needs no depth buffer, no
   * pick handling and no shader, and it stays crisp at any DPR.
   *
   * The axes are named in the DOCUMENT's terms (Z up, Y away from the
   * operator), not the renderer's. GL space here is X = X, Y = height,
   * Z = −document Y (see the surface shader), so the mapping is applied below
   * rather than left for the reader to rediscover.
   */
  private updateAxisGizmo(): void {
    if (!this.axisEl) return;
    const sy = Math.sin(this.pitch);
    const cy = Math.cos(this.pitch);
    const sw = Math.sin(this.yaw);
    const cw = Math.cos(this.yaw);
    // Screen projection of a GL-space direction through the current view basis:
    //   right = ( cos yaw, 0, -sin yaw )
    //   up    = ( -sin pitch sin yaw, cos pitch, -sin pitch cos yaw )
    // Screen Y is inverted because SVG's Y grows downward.
    const project = (d: [number, number, number]): [number, number] => [
      d[0] * cw + d[2] * -sw,
      -(d[0] * -sy * sw + d[1] * cy + d[2] * -sy * cw),
    ];
    const AXES: { name: string; dir: [number, number, number]; color: string }[] = [
      { name: "X", dir: [1, 0, 0], color: "#ff6b6b" },
      { name: "Y", dir: [0, 0, -1], color: "#6bdc7f" },
      { name: "Z", dir: [0, 1, 0], color: "#6bb8ff" },
    ];
    const R = 17;
    // Farthest-first, so a near axis overlaps a far one rather than the reverse.
    // Depth is along the view direction: eye - target, i.e. the `up`/`right`
    // basis's third vector.
    const depth = (d: [number, number, number]) => d[0] * cy * sw + d[1] * sy + d[2] * cy * cw;
    const ordered = [...AXES].sort((a, b) => depth(a.dir) - depth(b.dir));
    this.axisEl.innerHTML = ordered
      .map(({ name, dir, color }) => {
        const [px, py] = project(dir);
        const x = 22 + px * R;
        const y = 22 + py * R;
        return (
          `<line x1="22" y1="22" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}" ` +
          `stroke="${color}" stroke-width="1.8" stroke-linecap="round"/>` +
          `<text x="${(22 + px * (R + 5)).toFixed(2)}" y="${(22 + py * (R + 5)).toFixed(2)}" ` +
          `fill="${color}" font-size="9" font-weight="700" text-anchor="middle" ` +
          `dominant-baseline="central">${name}</text>`
        );
      })
      .join("");
  }

  private draw(): void {
    if (this.disposed || this.contextLost) return;
    this.updateAxisGizmo();
    const gl = this.gl;
    if (!gl || this.indexCount === 0 || this.stockW === 0) return;

    gl.clearColor(0.12, 0.13, 0.14, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    // Camera
    const { diag, dist, target } = this.viewMetrics();
    const eye = [
      target[0] + dist * Math.cos(this.pitch) * Math.sin(this.yaw),
      target[1] + dist * Math.sin(this.pitch),
      target[2] + dist * Math.cos(this.pitch) * Math.cos(this.yaw),
    ];

    const V = mat4();
    const up = [
      -Math.sin(this.pitch) * Math.sin(this.yaw),
      Math.cos(this.pitch),
      -Math.sin(this.pitch) * Math.cos(this.yaw),
    ];
    lookAt(V, eye, target, up);
    const aspect = this.canvas.width / this.canvas.height;
    const P = mat4();
    perspective(P, FOV_Y, aspect, 0.1, dist + diag * 10);
    const MVP = mat4();
    mul4(MVP, P, V);

    // Draw the solid underneath first so the depth test closes it: the flat
    // stock box (bottom + 4 sides), or the cylinder's two end-cap disks.
    if (this.boxVAO && this.boxIndexCount > 0) {
      gl.useProgram(this.boxProgram);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.boxProgram, "uMVP"), false, MVP);
      const stockXZLoc = gl.getUniformLocation(this.boxProgram, "uStockXZ");
      if (stockXZLoc) gl.uniform2f(stockXZLoc, this.stockW, this.stockH);
      gl.bindVertexArray(this.boxVAO);
      gl.drawElements(gl.TRIANGLES, this.boxIndexCount, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    }

    // Draw the height-map surface: the flat grid, or the same grid wrapped onto
    // the cylinder for a rotary job.
    const surf = this.rotary ? this.cylProgram : this.program;
    gl.useProgram(surf);
    const set = (name: string, ...v: number[]) => {
      const loc = gl.getUniformLocation(surf, name);
      if (v.length === 1) gl.uniform1f(loc, v[0]);
      else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    };
    gl.uniformMatrix4fv(gl.getUniformLocation(surf, "uMVP"), false, MVP);
    set("uStockT", this.stockT);
    set("uTexelSize", 1 / this.gridW, 1 / this.gridH);
    set("uCellMM", this.gridSpanX / (this.gridW - 1), this.gridSpanY / (this.gridH - 1));
    set("uGridSpan", this.gridSpanX, this.gridSpanY);
    if (this.rotary) {
      const wrapX = this.rotary.wrapAxis === "x";
      set("uRadius", this.rotaryRadius);
      set("uAxialLen", wrapX ? this.stockH : this.stockW);
      set("uCirc", wrapX ? this.stockW : this.stockH);
      gl.uniform1i(gl.getUniformLocation(surf, "uWrapX"), wrapX ? 1 : 0);
    } else {
      set("uStockXZ", this.stockW, this.stockH);
    }
    // Beam-vs-spindle shading applies to both surfaces: a rotary laser is still
    // a laser, so it must scorch rather than look freshly machined.
    gl.uniform1i(gl.getUniformLocation(surf, "uLaserMode"), this.laserMode ? 1 : 0);
    set("uBurnDepth", LASER_BURN_DEPTH_MM);

    // Upload camera-relative lighting uniforms (only used by cylProgram now)
    if (this.rotary) {
      gl.uniform3f(gl.getUniformLocation(surf, "uEye"), eye[0], eye[1], eye[2]);
      gl.uniform3f(gl.getUniformLocation(surf, "uCameraUp"), up[0], up[1], up[2]);

      const viewDir = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
      const len = Math.hypot(viewDir[0], viewDir[1], viewDir[2]);
      const fwd = [viewDir[0] / len, viewDir[1] / len, viewDir[2] / len];
      const right = [V[0], V[4], V[8]];

      const kx = -fwd[0] * 0.75 + right[0] * 0.5 + up[0] * 1.15;
      const ky = -fwd[1] * 0.75 + right[1] * 0.5 + up[1] * 1.15;
      const kz = -fwd[2] * 0.75 + right[2] * 0.5 + up[2] * 1.15;
      const kLen = Math.hypot(kx, ky, kz);
      gl.uniform3f(gl.getUniformLocation(surf, "uKeyDir"), kx / kLen, ky / kLen, kz / kLen);

      const fx = -fwd[0] * -0.4 + right[0] * -0.7 + up[0] * 0.6;
      const fy = -fwd[1] * -0.4 + right[1] * -0.7 + up[1] * 0.6;
      const fz = -fwd[2] * -0.4 + right[2] * -0.7 + up[2] * 0.6;
      const fLen = Math.hypot(fx, fy, fz);
      gl.uniform3f(gl.getUniformLocation(surf, "uFillDir"), fx / fLen, fy / fLen, fz / fLen);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.uniform1i(gl.getUniformLocation(surf, "uHeightMap"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.cutMaskTex);
    gl.uniform1i(gl.getUniformLocation(surf, "uCutMask"), 1);
    gl.activeTexture(gl.TEXTURE0);

    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);

    // Draw the tool marker on top when a position is known.
    if (this.markerPos && this.markerVAO && this.markerIndexCount > 0) {
      const pos = this.markerPos;
      const model = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, pos.x, pos.y, pos.z, 1];
      gl.useProgram(this.markerProgram);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.markerProgram, "uMVP"), false, MVP);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.markerProgram, "uModel"), false, model);
      gl.uniform4f(gl.getUniformLocation(this.markerProgram, "uColor"), 0.75, 0.79, 0.86, 1.0);
      gl.uniform3f(gl.getUniformLocation(this.markerProgram, "uLightDir"), 0.4, 0.85, 0.3);
      gl.bindVertexArray(this.markerVAO);
      gl.drawElements(gl.TRIANGLES, this.markerIndexCount, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(null);
    }
  }

  /**
   * Move the scene by a screen delta: translate the target along the camera's
   * right/up directions, so what is under the pointer follows it.
   *   right = (cos(yaw), 0, -sin(yaw))
   *   up    = (-sin(yaw)*sin(pitch), cos(pitch), -cos(yaw)*sin(pitch))
   */
  private panScreen(dx: number, dy: number): void {
    const { dist } = this.viewMetrics();
    const speed = dist / (this.canvas.height || 1);
    const ry = this.yaw,
      rp = this.pitch;
    const rightX = Math.cos(ry),
      rightZ = -Math.sin(ry);
    const upX = -Math.sin(ry) * Math.sin(rp),
      upY = Math.cos(rp),
      upZ = -Math.cos(ry) * Math.sin(rp);
    this.panX -= dx * speed * rightX;
    this.panZ -= dx * speed * rightZ;
    this.panX += dy * speed * upX;
    this.panY += dy * speed * upY;
    this.panZ += dy * speed * upZ;
  }

  private bindOrbitControls(): void {
    const c = this.canvas;
    const signal = this.abortController.signal;

    c.addEventListener(
      "mousedown",
      (e) => {
        if (e.button === 0) {
          this.dragging = true;
          this.lastMx = e.clientX;
          this.lastMy = e.clientY;
          c.style.cursor = "grabbing";
        } else if (e.button === 1) {
          e.preventDefault(); // stop browser auto-scroll mode
          this.panning = true;
          this.lastMx = e.clientX;
          this.lastMy = e.clientY;
          c.style.cursor = "move";
        }
      },
      { signal },
    );

    window.addEventListener(
      "mousemove",
      (e) => {
        if (!this.dragging && !this.panning) return;
        const dx = e.clientX - this.lastMx;
        const dy = e.clientY - this.lastMy;
        this.lastMx = e.clientX;
        this.lastMy = e.clientY;

        if (this.dragging) {
          this.yaw -= dx * 0.006;
          // Flat stock is machined from the top, so orbit stays in the upper
          // hemisphere. A cylinder is cut all the way around, so let the camera go
          // completely around it.
          if (this.rotary) {
            this.pitch += dy * 0.006;
          } else {
            const limit = Math.PI / 2 - 0.05;
            this.pitch = Math.max(0.08, Math.min(limit, this.pitch + dy * 0.006));
          }
        } else {
          this.panScreen(dx, dy);
        }
        this.draw();
      },
      { signal },
    );

    window.addEventListener(
      "mouseup",
      (e) => {
        if (e.button === 0 && this.dragging) {
          this.dragging = false;
          c.style.cursor = "grab";
        } else if (e.button === 1 && this.panning) {
          this.panning = false;
          c.style.cursor = "grab";
        }
      },
      { signal },
    );

    c.style.cursor = "grab";

    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        // Touchpad two-finger scroll pans, pinch and the mouse wheel zoom: the
        // same rules as the design canvas.
        const action = this.wheelGesture.interpret(e);
        if (action.kind === "pan") {
          this.panScreen(action.dx, action.dy);
          this.draw();
          return;
        }
        const factor = action.factor ** PREVIEW_WHEEL_ZOOM_EXPONENT;
        const newZoom = Math.max(0.15, Math.min(8, this.zoom * factor));
        if (newZoom === this.zoom) return;

        // A cylinder has no flat top plane to unproject onto, so just zoom
        // (centred) rather than toward the cursor.
        if (this.rotary) {
          this.zoom = newZoom;
          this.draw();
          return;
        }

        // Zoom toward the point under the cursor on the stock top face (Y = stockT).
        // Build the current MVP before applying the zoom change.
        const { diag, dist, target } = this.viewMetrics();
        const eye = [
          target[0] + dist * Math.cos(this.pitch) * Math.sin(this.yaw),
          target[1] + dist * Math.sin(this.pitch),
          target[2] + dist * Math.cos(this.pitch) * Math.cos(this.yaw),
        ];
        const cssW = this.host.clientWidth || 1;
        const cssH = this.host.clientHeight || 1;
        const V = mat4();
        const up = [
          -Math.sin(this.pitch) * Math.sin(this.yaw),
          Math.cos(this.pitch),
          -Math.sin(this.pitch) * Math.cos(this.yaw),
        ];
        lookAt(V, eye, target, up);
        const P = mat4();
        perspective(P, FOV_Y, cssW / cssH, 0.1, dist + diag * 10);
        const MVP = mat4();
        mul4(MVP, P, V);

        const hit = unprojectToY(e.offsetX, e.offsetY, cssW, cssH, MVP, this.stockT);
        if (hit) {
          // Shift pan target toward the hit point proportional to the zoom change.
          const blend = 1 - this.zoom / newZoom; // positive when zooming in
          this.panX += (hit[0] - target[0]) * blend;
          this.panY += (hit[1] - (this.stockT * 0.5 + this.panY)) * blend;
          this.panZ += (hit[2] - target[2]) * blend;
        }

        this.zoom = newZoom;
        this.draw();
      },
      { passive: false, signal },
    );
  }

  private buildProgram(vertSrc: string, fragSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vertSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fragSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
      throw new Error(`WebGL link error: ${gl.getProgramInfoLog(prog)}`);
    return prog;
  }

  private deleteProgram(prog: WebGLProgram | null | undefined): void {
    if (!prog || !this.gl) return;
    const gl = this.gl;
    const shaders = gl.getAttachedShaders(prog);
    if (shaders) {
      for (const sh of shaders) {
        gl.detachShader(prog, sh);
        gl.deleteShader(sh);
      }
    }
    gl.deleteProgram(prog);
  }

  private compileShader(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw new Error(`WebGL shader error: ${gl.getShaderInfoLog(sh)}`);
    return sh;
  }

  private showError(msg: string): void {
    const d = document.createElement("div");
    d.style.cssText = "color:#ff5d5d;padding:16px;font-size:13px;";
    d.textContent = msg;
    this.host.appendChild(d);
  }
}
