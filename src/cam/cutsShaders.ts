/** The material under the drawing (cutsLayer.ts): the programs the graphics card runs. */

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
`;

/**
 * Where a point of the material lands on screen. The top of the stock is the drawing's
 * plane, so a cut lies exactly under the line it was made from, at any angle.
 *
 * Round stock is drawn flat on the drawing, unrolled, and rolls up into the bar it is
 * as the view turns: `uRoll.x` is 1 / the radius it is rolled to now, 0 while flat.
 */
const PLACE = `
uniform sampler2D uHeightMap;  // how deep each cell is cut, mm
uniform vec4 uRect;     // the sheet's corner and size, mm
uniform vec2 uCells;    // cells across and up
uniform float uCell;    // mm per cell
uniform float uStockT;
uniform vec3 uView;     // px per mm, tx, ty
uniform vec2 uCanvas;   // CSS px
uniform vec2 uSlide;    // how far a turned view is moved, px
uniform vec4 uTurn;     // cos yaw, sin yaw, cos pitch, sin pitch
uniform vec2 uDepth;    // middle of the job toward the viewer, and 1 / how far it reaches
uniform vec4 uOver;     // being turned over: about this x, y, and how wide and high it looks
uniform vec4 uRoll;     // 1 / radius now, how far it is raised, the middle of the wrap, 1 = X wraps

// How far round the bar a point is, radians from its top.
float roundBar(vec2 mm) { return ((uRoll.w > 0.5 ? mm.x : mm.y) - uRoll.z) * uRoll.x; }

vec4 place(vec2 mm, float h) {
  float up = h - uStockT;
  if (uRoll.x > 0.0) {
    float a = roundBar(mm);
    float r = 1.0 / uRoll.x;
    float across = uRoll.z + (r + up) * sin(a);
    up = (r + up) * cos(a) - r + uRoll.y;
    mm = uRoll.w > 0.5 ? vec2(across, mm.y) : vec2(mm.x, across);
  }
  mm = uOver.xy + (mm - uOver.xy) * uOver.zw;
  vec2 plane = vec2(mm.x * uView.x + uView.y, uView.z - mm.y * uView.x) - uCanvas * 0.5;
  vec2 px = uSlide + vec2(
    uTurn.x * plane.x - uTurn.y * plane.y,
    uTurn.w * (uTurn.y * plane.x + uTurn.x * plane.y) - uTurn.z * uView.x * up
  );
  float toward = uTurn.z * (uTurn.y * mm.x - uTurn.x * mm.y) + uTurn.w * up;
  vec2 half2 = uCanvas * 0.5;
  return vec4(px.x / half2.x, -px.y / half2.y, (uDepth.x - toward) * uDepth.y, 1.0);
}
// Cell i is sampled i cells from the corner; its texel's middle is half a texel in.
vec2 uvOf(vec2 mm) { return (mm / uCell + 0.5) / uCells; }
float heightAt(vec2 uv) { return uStockT - textureLod(uHeightMap, uv, 0.0).r; }
`;

/** One strip per row of cells: `gl_InstanceID` is the row, `gl_VertexID` zigzags along it. */
export const VERT_TOP = `${HEAD}${PLACE}
uniform ivec3 uMesh;    // first column, first row, cells per step
out vec2 vUV;
void main() {
  ivec2 at = ivec2(gl_VertexID >> 1, gl_InstanceID + (gl_VertexID & 1));
  vec2 mm = min(vec2(uMesh.xy + at * uMesh.z) * uCell, uRect.zw);
  vUV = uvOf(mm);
  gl_Position = place(uRect.xy + mm, heightAt(vUV));
}`;

/** One wall of the stock, as high as the surface stands along its edge. */
export const VERT_SIDE = `${HEAD}${PLACE}
uniform ivec3 uSide;    // 0 = front/back, 1 = left/right; 1 = the far one; cells per step
uniform float uBase;    // the height it starts from: the table, or the middle of a bar
out vec2 vMM;
void main() {
  float along = float((gl_VertexID >> 1) * uSide.z) * uCell;
  vec2 mm = uSide.x == 0
    ? vec2(min(along, uRect.z), uSide.y == 1 ? uRect.w : 0.0)
    : vec2(uSide.y == 1 ? uRect.z : 0.0, min(along, uRect.w));
  float h = (gl_VertexID & 1) == 1 ? heightAt(uvOf(mm)) : uBase;
  vMM = vec2(uSide.x == 0 ? mm.x : mm.y, h);
  gl_Position = place(uRect.xy + mm, h);
}`;

/** The most points a cutter's outline may have. */
export const MAX_OUTLINE = 16;
/** How many flat faces its round body is drawn with. */
export const TOOL_FACES = 24;

/** The cutter: its outline turned about the spindle. `gl_InstanceID` is the step up the outline. */
export const VERT_TOOL = `${HEAD}${PLACE}
uniform vec3 uTip;                        // its point: x, y, and height over the table
uniform vec2 uOutline[${MAX_OUTLINE}];    // height over the point, radius
out vec3 vNormal;
void main() {
  vec2 p = uOutline[gl_InstanceID];
  vec2 q = uOutline[gl_InstanceID + 1];
  vec2 at = (gl_VertexID & 1) == 1 ? q : p;
  float a = float(gl_VertexID >> 1) * 6.2831853 / ${TOOL_FACES}.0;
  vec2 dir = vec2(cos(a), sin(a));
  vNormal = vec3(dir * (q.x - p.x), p.y - q.y);
  gl_Position = place(uTip.xy + dir * at.y, uTip.z + at.x);
}`;

export const FRAG_TOOL = `${HEAD}
in vec3 vNormal;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal + vec3(0.0, 0.0, 1e-6));
  vec3 light = normalize(vec3(0.5, -0.75, 1.15));
  float sheen = pow(max(reflect(-light, n).z, 0.0), 24.0) * 0.35;
  fragColor = vec4(vec3(0.75, 0.79, 0.86) * (0.35 + 0.65 * max(dot(n, light), 0.0)) + sheen, 1.0);
}`;

/** The banana (banana.ts), or the shadow it throws on the material. */
export const VERT_BANANA = `${HEAD}${PLACE}
layout(location = 0) in vec3 aAt;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aSkin;
uniform vec2 uAt;         // where it lies, mm
uniform float uShadow;    // 1 = flat on the material, away from the light
out vec3 vNormal;
out vec3 vSkin;
void main() {
  vNormal = aNormal;
  vSkin = aSkin;
  vec2 mm = uAt + aAt.xy + uShadow * vec2(-0.43, 0.65) * aAt.z;
  gl_Position = place(mm, uStockT + mix(aAt.z, 0.2, uShadow));
}`;

export const FRAG_BANANA = `${HEAD}
uniform float uShadow;
in vec3 vNormal;
in vec3 vSkin;
out vec4 fragColor;
void main() {
  if (uShadow > 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 0.38);
    return;
  }
  vec3 n = normalize(vNormal);
  float key = max(dot(n, normalize(vec3(0.5, -0.75, 1.15))), 0.0);
  float fill = max(dot(n, normalize(vec3(-0.7, 0.4, 0.6))), 0.0);
  vec3 col = vSkin * (mix(0.2, 0.42, 0.5 + 0.5 * n.z) + key * 0.75 + fill * 0.2);
  fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

/** What the material is made of: its grain, and its colour by how much was taken off. */
const SURFACE = `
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
// a pixel centre: a broken hairline lost in the grain, read as "it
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

export const FRAG_SIDE = `${HEAD}
uniform float uLight;
in vec2 vMM;
out vec4 fragColor;
${SURFACE}
void main() {
  vec3 wood = vec3(0.42, 0.28, 0.12) * (0.86 + 0.22 * woodTone(vMM));
  fragColor = vec4(pow(clamp(wood * uLight, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;

export const FRAG_TOP = `${HEAD}${PLACE}
uniform int uLaserMode;   // 1 = shade removed material as a laser burn, 0 = milled cut
uniform float uBurnDepth; // mm of removed depth mapped to a full-black char (laser mode)

in vec2 vUV;
out vec4 fragColor;

float cutAt(vec2 uv) { return texture(uHeightMap, clamp(uv, vec2(0.0), vec2(1.0))).r; }
${SURFACE}
void main() {
  // --- Smoothed surface normal ---
  // The height field is a raster, so a per-texel central difference makes cut
  // walls stair-step into a bright zipper. A Sobel over a ~1.5-texel window
  // (with linear texture filtering) averages that staircase into a clean slope.
  vec2 e = 1.5 / uCells;
  float c00 = cutAt(vUV + vec2(-e.x, -e.y)), c10 = cutAt(vUV + vec2(0.0, -e.y)), c20 = cutAt(vUV + vec2(e.x, -e.y));
  float c01 = cutAt(vUV + vec2(-e.x,  0.0)),                                     c21 = cutAt(vUV + vec2(e.x,  0.0));
  float c02 = cutAt(vUV + vec2(-e.x,  e.y)), c12 = cutAt(vUV + vec2(0.0,  e.y)), c22 = cutAt(vUV + vec2(e.x,  e.y));
  vec2 slope = vec2(
    (c20 + 2.0 * c21 + c22) - (c00 + 2.0 * c01 + c02),
    (c02 + 2.0 * c12 + c22) - (c00 + 2.0 * c10 + c20)
  ) / (8.0 * 1.5 * uCell);                    // Sobel side-weight = 4, central diff = 2 steps
  vec3 normal = normalize(vec3(slope, 1.0));  // x, y, up

  // --- Colour, from how much material was removed ---
  // Read here, not between vertices: straight down there are only four of those.
  float cut = cutAt(vUV);
  vec2 mm = (vUV * uCells - 0.5) * uCell;
  float grain = woodTone(vec2(mm.x - uRect.z * 0.5, uRect.w * 0.5 - mm.y));
  vec3 albedo = surfaceAlbedo(cut, grain, uStockT, uLaserMode, uBurnDepth);
  albedo = withSubPixelCuts(albedo, cut, vUV, grain, uStockT, uLaserMode, uBurnDepth);

  if (uRoll.x > 0.0) {
    float a = roundBar(uRect.xy + mm);
    vec2 n = uRoll.w > 0.5 ? normal.xz : normal.yz;
    n = vec2(n.x * cos(a) + n.y * sin(a), n.y * cos(a) - n.x * sin(a));
    normal = uRoll.w > 0.5 ? vec3(n.x, normal.y, n.y) : vec3(normal.x, n);
    // A bar is looked at from every side, so its light comes along with the viewer.
    vec3 seen = vec3(
      uTurn.x * normal.x + uTurn.y * normal.y,
      uTurn.w * (uTurn.x * normal.y - uTurn.y * normal.x) + uTurn.z * normal.z,
      uTurn.z * (uTurn.y * normal.x - uTurn.x * normal.y) + uTurn.w * normal.z
    );
    normal = normalize(mix(normal, seen, uRoll.x * uRoll.y));
  }

  // --- Lighting: hemisphere ambient + key + fill + a soft, tight sheen ---
  vec3 keyDir  = normalize(vec3( 0.5, -0.75, 1.15));
  vec3 fillDir = normalize(vec3(-0.7,  0.40, 0.60));
  float key  = max(dot(normal, keyDir),  0.0);
  float fill = max(dot(normal, fillDir), 0.0);
  // Sky above is brighter than the ground bounce below.
  float ambient = mix(0.22, 0.42, 0.5 + 0.5 * normal.z);

  vec3 viewDir = normalize(vec3(0.3, -0.5, 1.0));
  vec3 halfV   = normalize(keyDir + viewDir);
  float sheen  = pow(max(dot(normal, halfV), 0.0), 24.0) * surfaceSheenAmount(uLaserMode);

  vec3 col = albedo * (ambient + key * 0.85 + fill * 0.25) + vec3(sheen);
  fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
}`;
