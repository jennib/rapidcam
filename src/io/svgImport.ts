/**
 * SVG import — parses an SVG string and returns entities for the document.
 *
 * Coordinate system:
 *   SVG uses Y-down. The document uses Y-up mm.
 *   One affine matrix carries the whole mapping: the viewBox origin shift, the
 *   unit scale, the Y-flip, and every enclosing transform= composed into it.
 *   Path data is read in SVG user units and mapped only as each point is
 *   emitted — under a rotation or a mirror a relative delta is not a scaled
 *   delta, it is the matrix's linear part applied to a vector, and the old
 *   “add dx*scaleX to the world point” shortcut has no general form.
 *
 * Supported elements: <path>, <line>, <rect>, <circle>, <polyline>, <polygon>
 * <g> is recursed into. transform= is honoured on every one of them.
 * <ellipse> imports EXACTLY as an EllipseEntity under a similarity; a non-uniform
 * transform still tessellates it to a polyline, with a warning.
 *
 * Supported path commands: M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z
 *
 * A/a lands as an ArcEntity only when it is circular AND the map is a
 * similarity — the one case this model can hold exactly. A genuine ellipse, or
 * a circle under a non-uniform scale or a skew, is flattened to a polyline
 * instead; a degenerate arc becomes the straight line the spec calls for.
 * See test/svgArcImport.test.ts, which drives all four.
 *
 * This paragraph used to say the segment was skipped with a warning, which was
 * true until arcs were implemented and false for a long time after. It is the
 * kind of line nothing reddens when it rots, so it is worth re-reading against
 * the code rather than trusting.
 */

import type { Vec2 } from "../core/vec2";
import {
  type Entity,
  ArcEntity,
  LineEntity,
  PolylineEntity,
  BezierEntity,
  PolyBezierEntity,
  CircleEntity,
  EllipseEntity,
  RectEntity,
} from "../model/entities";
import type { BezierNode } from "../model/polyBezier";

// ---------------------------------------------------------------------------
// Affine matrices
// ---------------------------------------------------------------------------

/**
 * A 2D affine map in SVG's own component order:
 *   x' = a·x + c·y + e
 *   y' = b·x + d·y + f
 * so `[a, b, c, d, e, f]` is literally the argument list of `matrix(...)`.
 */
export type Mat = readonly [number, number, number, number, number, number];

const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/**
 * World mm below which Z's closing line back to the sub-path start is treated
 * as already there. Far under any CAM tolerance, so the contour reads as closed
 * either way; the point is to not litter the document with sub-nanometre lines
 * when a curve lands on its own start with the usual float wobble.
 */
const CLOSE_EPS = 1e-6;

/**
 * Segments used when an ellipse has to become a polyline — a skewed `<circle>`
 * or an `<ellipse>`, neither of which this model can hold exactly.
 *
 * One constant for both, because they are the same approximation: the two were
 * about to be two hardcoded 64s, and a pair of literals that must agree is how
 * the sagitta of one quietly stops matching the other.
 *
 * 64 puts the chord error under 0.2% of the radius, which is inside CAM
 * tolerance for anything this is likely to be used for.
 */
const ELLIPSE_SEGMENTS = 64;

/** True when two world-mm points are the same point as far as {@link CLOSE_EPS} cares. */
function coincident(a: Vec2, b: Vec2): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= CLOSE_EPS;
}

/** `outer ∘ inner` — inner applies to the point first. */
function compose(outer: Mat, inner: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Map a position — translation included. */
function applyPt(m: Mat, x: number, y: number): Vec2 {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function det(m: Mat): number {
  return m[0] * m[3] - m[1] * m[2];
}

/**
 * True when the linear part takes circles to circles: a rotation, a uniform
 * scale, a mirror, or any composition of those. A mirror qualifies — its
 * determinant is negative but its two axes stay equal and perpendicular — and
 * that matters, because mirrored art is the case this parser was extended to
 * read. Rejecting it here would turn every hole in a mirrored drawing into a
 * 64-gon.
 */
function isSimilarity(m: Mat): boolean {
  const [a, b, c, d] = m;
  const sx = a * a + b * b;
  const sy = c * c + d * d;
  const tol = 1e-9 * Math.max(sx, sy, 1);
  return Math.abs(sx - sy) < tol && Math.abs(a * c + b * d) < tol;
}

/** The uniform length scale of a similarity (see {@link isSimilarity}). */
function scaleOf(m: Mat): number {
  return Math.hypot(m[0], m[1]);
}

/** True when the map keeps X on X and Y on Y, so an axis-aligned box stays one. */
function isAxisAligned(m: Mat): boolean {
  const s = Math.max(Math.abs(m[0]), Math.abs(m[3]), 1);
  return Math.abs(m[1]) < 1e-9 * s && Math.abs(m[2]) < 1e-9 * s;
}

/**
 * Parse a `transform` attribute into one matrix.
 *
 * The list applies left to right as nested coordinate systems, so
 * `translate(…) rotate(…)` is translate ∘ rotate: the rotation happens first,
 * in the translated frame.
 *
 * An unrecognised term is skipped with a warning instead of abandoning the
 * list. Dropping one term misplaces a shape; dropping the attribute — which is
 * what this importer used to do to every one of them — misplaces the drawing.
 */
export function parseTransform(attr: string, log?: WarningLog): Mat {
  let m: Mat = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match = re.exec(attr);
  while (match !== null) {
    const name = match[1].toLowerCase();
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    const term = transformTerm(name, args);
    if (term) m = compose(m, term);
    else if (log) log.warn(`transform ${name}(…) is not supported — term ignored`);
    else console.warn(`[svgImport] transform ${name}(…) is not supported — term ignored`);
    match = re.exec(attr);
  }
  return m;
}

function transformTerm(name: string, a: number[]): Mat | null {
  switch (name) {
    case "matrix":
      return a.length >= 6 ? [a[0], a[1], a[2], a[3], a[4], a[5]] : null;
    case "translate":
      return a.length >= 1 ? [1, 0, 0, 1, a[0], a[1] ?? 0] : null;
    case "scale":
      // scale(s) is uniform; scale(sx, sy) is not. scale(-1, 1) is the mirror.
      return a.length >= 1 ? [a[0], 0, 0, a[1] ?? a[0], 0, 0] : null;
    case "rotate": {
      if (a.length < 1) return null;
      const t = (a[0] * Math.PI) / 180;
      const cs = Math.cos(t);
      const sn = Math.sin(t);
      const rot: Mat = [cs, sn, -sn, cs, 0, 0];
      if (a.length < 3) return rot;
      // rotate(θ, cx, cy) = translate(cx, cy) rotate(θ) translate(−cx, −cy)
      return compose(compose([1, 0, 0, 1, a[1], a[2]], rot), [1, 0, 0, 1, -a[1], -a[2]]);
    }
    case "skewx":
      return a.length >= 1 ? [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0] : null;
    case "skewy":
      return a.length >= 1 ? [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0] : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Unit / scale helpers
// ---------------------------------------------------------------------------

function unitToMm(value: number, unit: string): number {
  switch (unit.toLowerCase()) {
    case "mm":
      return value;
    case "cm":
      return value * 10;
    case "in":
      return value * 25.4;
    case "pt":
      return value * (25.4 / 72);
    case "pc":
      return value * (25.4 / 6);
    default:
      return value * (25.4 / 96); // unitless = px at 96 dpi
  }
}

function parseDim(s: string): { value: number; unit: string } | null {
  const m = s.trim().match(/^([0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?)\s*(mm|cm|in|px|pt|pc)?$/i);
  if (!m) return null;
  return { value: parseFloat(m[1]), unit: (m[2] ?? "").toLowerCase() };
}

/**
 * How the file's coordinates reach the document. Named for what it used to
 * hold — a pair of scale factors and a height to flip about — which is no
 * longer enough on its own: a `transform=` can rotate or mirror, and those do
 * not decompose into an X scale and a Y scale. The matrix is the whole answer,
 * and it is deliberately the ONLY answer here, so nothing can read a stale
 * scale factor that leaves the element's own transform out.
 */
interface SvgScale {
  /**
   * SVG user space → world mm for the element currently being read: the
   * viewBox origin shift, the unit scale and the Y-flip, with every enclosing
   * `transform=` composed in.
   */
  m: Mat;
  /**
   * True when the file gave nothing to derive a physical size from, so the
   * scale below is a guess rather than a reading. The caller must ask before
   * trusting the geometry — see ui/importScaleDialog.
   */
  assumed: boolean;
  /**
   * How many user units a CSS pixel (1/96 inch) is, for a length that names its own unit
   * (`width="1in"`). One, as SVG says, unless the file gives no size at all and the scale is
   * a guess: an inch must still come out as an inch.
   */
  unitsPerPx: number;
  /** The drawing's size in user units, which is what a percentage is of. Null if unknown. */
  view: { w: number; h: number } | null;
}

function computeScale(svgEl: Element, mmPerUnitOverride?: number): SvgScale {
  const vbAttr = svgEl.getAttribute("viewBox") ?? "";
  const vbParts = vbAttr
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const hasVb = vbParts.length >= 4 && vbParts.every(Number.isFinite);
  const vbX = hasVb ? vbParts[0] : 0;
  const vbY = hasVb ? vbParts[1] : 0;
  const vbW = hasVb ? vbParts[2] : null;
  const vbH = hasVb ? vbParts[3] : null;

  const wDim = parseDim(svgEl.getAttribute("width") ?? "");
  const hDim = parseDim(svgEl.getAttribute("height") ?? "");
  const wMm = wDim ? unitToMm(wDim.value, wDim.unit) : null;
  const hMm = hDim ? unitToMm(hDim.value, hDim.unit) : null;

  // Derive scale from (physical_mm / viewBox_dimension).
  // With a size and no viewBox a user unit is a CSS pixel, as SVG says and a browser draws
  // it, whatever unit the size is in. With no size, 1 unit = 1 mm, and ask.
  // One direction is enough, and either will do: the height used to scale only itself, so a
  // file without a width came in stretched.
  let scaleX = 1,
    scaleY = 1;
  let assumed = false;
  if (wMm !== null && vbW) {
    scaleX = wMm / vbW;
  } else if (hMm !== null && vbH) {
    scaleX = hMm / vbH;
  } else if (wMm !== null || hMm !== null) {
    scaleX = 25.4 / 96;
  } else {
    // Nothing physical to go on. A viewBox alone is the responsive-SVG idiom
    // every modern exporter emits, so this is the common case, not a corner.
    assumed = true;
    scaleX = mmPerUnitOverride ?? 1;
  }

  if (hMm !== null && vbH) {
    scaleY = hMm / vbH;
  } else {
    scaleY = scaleX; // assume square pixels
  }

  const H = hMm ?? (vbH ? vbH * scaleY : 100);
  // Base map: slide the viewBox origin to (0,0), scale to mm, flip Y.
  //   x_mm = (x_svg − vbX)·scaleX
  //   y_mm = H − (y_svg − vbY)·scaleY
  // The origin shift used to be missing. It is invisible in the `0 0 w h`
  // viewBox that every test and most exporters use, and it slides the whole
  // drawing by (vbX, vbY) in any other — Inkscape and several CAD exporters
  // emit a non-zero origin routinely.
  const m: Mat = [scaleX, 0, 0, -scaleY, -vbX * scaleX, H + vbY * scaleY];
  const unitsPerPx = hasVb ? 1 : 25.4 / 96 / scaleX;
  const viewW = vbW ?? (wMm !== null ? wMm / scaleX : null);
  const viewH = vbH ?? (hMm !== null ? hMm / scaleY : null);
  const view = viewW !== null && viewH !== null ? { w: viewW, h: viewH } : null;
  return { m, assumed, unitsPerPx, view };
}

/**
 * The same reading with one element's `transform=` composed in. The element's
 * own transform applies first (it is the innermost frame), so it goes on the
 * right of the composition.
 */
function withTransform(sc: SvgScale, attr: string | null, log?: WarningLog): SvgScale {
  if (!attr) return sc;
  return { ...sc, m: compose(sc.m, parseTransform(attr, log)) };
}

// ---------------------------------------------------------------------------
// Coordinate transforms
// ---------------------------------------------------------------------------

function absXY(x: number, y: number, sc: SvgScale): Vec2 {
  return applyPt(sc.m, x, y);
}

/**
 * One SVG elliptical-arc segment, in world coordinates.
 *
 * A true circle becomes an ArcEntity; anything this model cannot hold — an
 * ellipse, or a circle squashed by a non-uniform viewBox — comes back as points
 * for the caller to fold into its polyline run. Returning null means the
 * segment is degenerate and the spec calls for a straight line.
 *
 * The maths is SVG 1.1 appendix F.6.5 (endpoint → centre parameterisation),
 * done in user space and then mapped out, because that is the space rx/ry and
 * the rotation are expressed in. The map reverses the sweep whenever it flips
 * handedness, which is why the sign work below is worth doing rather than
 * eyeballing — and the Y-flip alone already flips it once.
 */
function svgArcToWorld(
  p1: Vec2,
  p2: Vec2,
  rxIn: number,
  ryIn: number,
  xRotDeg: number,
  largeArc: boolean,
  sweep: boolean,
  sc: SvgScale,
):
  | { kind: "arc"; center: Vec2; radius: number; startAngle: number; endAngle: number }
  | { kind: "points"; points: Vec2[] }
  | null {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-12 || ry < 1e-12) return null;
  if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-12) return null;

  const phi = ((xRotDeg % 360) * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx = (p1.x - p2.x) / 2;
  const dy = (p1.y - p2.y) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;

  // Radii too small to span the endpoints are scaled up, per the spec.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = (coef * (rx * y1p)) / ry;
  const cyp = (coef * -(ry * x1p)) / rx;
  const cx = cosP * cxp - sinP * cyp + (p1.x + p2.x) / 2;
  const cy = sinP * cxp + cosP * cyp + (p1.y + p2.y) / 2;

  const ang = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const a = Math.acos(Math.max(-1, Math.min(1, len === 0 ? 1 : dot / len)));
    return ux * vy - uy * vx < 0 ? -a : a;
  };
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const theta1 = ang(1, 0, ux, uy);
  let delta = ang(ux, uy, vx, vy) % (Math.PI * 2);
  if (!sweep && delta > 0) delta -= Math.PI * 2;
  if (sweep && delta < 0) delta += Math.PI * 2;

  const circular = Math.abs(rx - ry) < 1e-9 * Math.max(rx, ry, 1);
  if (circular && isSimilarity(sc.m)) {
    // A circle survives a similarity as a circle. The start angle is read off
    // the mapped geometry rather than derived from theta1, because the map can
    // now carry a rotation or a mirror on top of the Y-flip; the sweep reverses
    // exactly when the map flips handedness, which is what the sign of the
    // determinant reports. A plain Y-flip is the det < 0 case, so this reduces
    // to the `start = −theta1` it replaces wherever that used to apply.
    const center = applyPt(sc.m, cx, cy);
    const startPt = applyPt(sc.m, p1.x, p1.y);
    const start = Math.atan2(startPt.y - center.y, startPt.x - center.x);
    const end = start + (det(sc.m) < 0 ? -delta : delta); // start + signed world sweep
    // ArcEntity is stored CCW from start to end and is undirected as geometry,
    // so a clockwise world sweep is the same arc with its ends swapped. Because
    // `end` is `start` plus the signed sweep (never renormalised), min/max is
    // exactly that swap — and never silently selects the other arc.
    return {
      kind: "arc",
      center,
      radius: rx * scaleOf(sc.m),
      startAngle: Math.min(start, end),
      endAngle: Math.max(start, end),
    };
  }

  const steps = Math.max(8, Math.ceil((Math.abs(delta) / (Math.PI * 2)) * 64));
  const points: Vec2[] = [];
  for (let k = 1; k <= steps; k++) {
    const t = theta1 + (delta * k) / steps;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    points.push(
      absXY(cx + rx * ct * cosP - ry * st * sinP, cy + rx * ct * sinP + ry * st * cosP, sc),
    );
  }
  return { kind: "points", points };
}

// ---------------------------------------------------------------------------
// Path tokenizer
// ---------------------------------------------------------------------------

// Produces an array of command letters (strings) and numeric arguments.
// Handles "10-5" → [10, -5] and "1e3" scientific notation.
function tokenizePath(d: string): Array<string | number> {
  const re = /([MmZzLlHhVvCcSsQqTtAa])|([+-]?(?:[0-9]*\.)?[0-9]+(?:[eE][+-]?[0-9]+)?)/g;
  const out: Array<string | number> = [];
  let m = re.exec(d);
  while (m !== null) {
    out.push(m[1] !== undefined ? m[1] : parseFloat(m[2]));
    m = re.exec(d);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Path parser
// ---------------------------------------------------------------------------

export function parsePath(d: string, sc: SvgScale): Entity[] {
  const entities: Entity[] = [];
  const tokens = tokenizePath(d);
  let i = 0;

  // Sub-path state. The pen is tracked in SVG user units (`curU`) with its
  // mapped twin (`cur`) kept alongside. Relative deltas, H and V are all
  // defined in user space, and once the map can carry a rotation or a mirror
  // there is no way to apply them to a world point directly — the old
  // `cur.x + dx * scaleX` was only ever right for an axis-aligned map.
  let curU: Vec2 = { x: 0, y: 0 }; // current pen (SVG user units)
  let cur: Vec2 = applyPt(sc.m, 0, 0); // the same point, in world mm
  let subStartU: Vec2 = { x: 0, y: 0 }; // last M position, user units (for Z)
  /**
   * Index into `entities` where the current sub-path began. If nothing has been
   * flushed since the last M then the pending `polyPts` run IS the whole
   * sub-path, which is the only case where Z may set the polyline's own
   * `closed` flag — see the Z handler.
   */
  let subStartIdx = 0;
  let lastCubicCtrl: Vec2 | null = null; // last cubic p2, world (for S)
  let lastQuadCtrl: Vec2 | null = null; // last quadratic q1, world (for T)
  let polyPts: Vec2[] = []; // pending line points, world
  /**
   * Pending CURVE run, world — the twin of `polyPts` (#257).
   *
   * A path's cubics used to arrive as one `BezierEntity` each, so a curve drawn
   * anywhere and exported here came back as a handful of unrelated objects:
   * impossible to select as one, and with nothing holding its joints together.
   * Consecutive cubics now accumulate here and flush as a single chain, the
   * same way consecutive lines accumulate in `polyPts` and flush as a polyline.
   *
   * Every site that emits a cubic appends here; every site that emits anything
   * else flushes first. That is the discipline `polyPts` already keeps, and the
   * reason the two can never interleave into one entity.
   */
  let curveNodes: BezierNode[] = [];
  let nextCurveNodeId = 1;

  const mapU = (u: Vec2): Vec2 => applyPt(sc.m, u.x, u.y);

  /** Move the pen to a user-space point, keeping the world twin in step. */
  function pen(u: Vec2): void {
    curU = { ...u };
    cur = mapU(u);
  }

  /**
   * The user-space point at argument `k` of `ns`. Every relative coordinate in
   * one command is relative to the point that command started from, so this
   * reads `curU` and callers must not advance the pen until they are done.
   */
  function target(ns: number[], k: number, rel: boolean): Vec2 {
    return rel ? { x: curU.x + ns[k], y: curU.y + ns[k + 1] } : { x: ns[k], y: ns[k + 1] };
  }

  function flushPoly(closed: boolean): void {
    // A closed polyline already joins its last point to its first, so a trailing
    // point sitting on the first one is a zero-length segment. Most exporters
    // write the return-to-start leg explicitly and then add `z` on top of it —
    // every path in the logo that prompted this does — so this is the common
    // case, not a corner one.
    if (closed) {
      while (polyPts.length > 2 && coincident(polyPts[polyPts.length - 1], polyPts[0]))
        polyPts.pop();
    }
    if (polyPts.length < 2) {
      polyPts = [];
      return;
    }
    if (polyPts.length === 2 && !closed) {
      entities.push(new LineEntity({ ...polyPts[0] }, { ...polyPts[1] }));
    } else {
      entities.push(new PolylineEntity([...polyPts], closed));
    }
    polyPts = [];
  }

  /**
   * Are this node's two handles collinear through it — i.e. does the curve
   * pass smoothly?
   *
   * Inferred rather than assumed. An `S` command guarantees it by definition
   * and most exporters write one; a `C` run may or may not, and calling every
   * joint smooth would make the flag disagree with the geometry it describes.
   * A handle sitting ON its knot is a corner: there is no direction to be
   * collinear with.
   */
  function joinsSmoothly(inH: Vec2, pos: Vec2, outH: Vec2): boolean {
    const ax = inH.x - pos.x;
    const ay = inH.y - pos.y;
    const bx = outH.x - pos.x;
    const by = outH.y - pos.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) return false;
    const cross = Math.abs(ax * by - ay * bx) / (la * lb);
    const dot = (ax * bx + ay * by) / (la * lb);
    return cross < 1e-3 && dot < 0; // near-parallel AND pointing opposite ways
  }

  /** Add one cubic to the pending run, starting it if there is none. */
  function pushCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2): void {
    const last = curveNodes[curveNodes.length - 1];
    if (!last || !coincident(last.pos, p0)) {
      // A gap means this cubic does not continue the run — start a new one.
      flushCurve(false);
      curveNodes.push({
        id: String(nextCurveNodeId++),
        pos: { ...p0 },
        inH: { ...p0 },
        outH: { ...p1 },
        smooth: false,
      });
    } else {
      last.outH = { ...p1 };
      last.smooth = joinsSmoothly(last.inH, last.pos, last.outH);
    }
    curveNodes.push({
      id: String(nextCurveNodeId++),
      pos: { ...p3 },
      inH: { ...p2 },
      outH: { ...p3 },
      smooth: false,
    });
  }

  /**
   * Emit the pending curve run.
   *
   * A run of ONE cubic still becomes a `BezierEntity`: that is what every file
   * written before this and every test expects, and a one-segment chain would
   * be a heavier way to say the same thing.
   */
  function flushCurve(closed: boolean): void {
    if (curveNodes.length < 2) {
      curveNodes = [];
      return;
    }
    if (closed) {
      // A final node sitting on the first is the return-to-start leg written
      // out explicitly, which most exporters do before adding `z` on top — the
      // same duplicate `flushPoly` drops. Its in-handle is the closing
      // segment's control and has to survive onto the node that remains.
      while (
        curveNodes.length > 2 &&
        coincident(curveNodes[curveNodes.length - 1].pos, curveNodes[0].pos)
      ) {
        const dropped = curveNodes.pop();
        if (!dropped) break;
        curveNodes[0].inH = dropped.inH;
        curveNodes[0].smooth = joinsSmoothly(
          curveNodes[0].inH,
          curveNodes[0].pos,
          curveNodes[0].outH,
        );
      }
    }
    if (curveNodes.length === 2 && !closed) {
      const [a, b] = curveNodes;
      entities.push(new BezierEntity(a.pos, a.outH, b.inH, b.pos));
    } else {
      entities.push(new PolyBezierEntity(curveNodes, closed));
    }
    curveNodes = [];
  }

  // Ensure polyline starts at cur if not already tracking points.
  function ensurePoly(): void {
    // A line run beginning ends any curve run — the two cannot share an
    // entity, so whichever was pending is emitted before the other starts.
    flushCurve(false);
    if (polyPts.length === 0) polyPts.push({ ...cur });
  }

  // Consume up to `count` numbers from token stream.
  function take(count: number): number[] {
    const out: number[] = [];
    while (out.length < count && i < tokens.length && typeof tokens[i] === "number") {
      out.push(tokens[i++] as number);
    }
    return out;
  }

  while (i < tokens.length) {
    if (typeof tokens[i] !== "string") {
      i++;
      continue;
    } // shouldn't happen; skip stray numbers

    const letter = tokens[i++] as string;
    const rel = letter !== letter.toUpperCase() && letter.toLowerCase() !== "z";
    const cmd = letter.toUpperCase();

    // After an M, implicit repetitions become L (SVG spec 9.3.3).
    let effectiveCmd = cmd;

    // Process one segment per iteration; repeat while next token is a number.
    do {
      switch (effectiveCmd) {
        case "M": {
          const ns = take(2);
          if (ns.length < 2) break;
          flushCurve(false);
          flushPoly(false);
          pen(target(ns, 0, rel));
          subStartU = { ...curU };
          subStartIdx = entities.length;
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          effectiveCmd = "L"; // subsequent pairs are implicit L
          break;
        }
        case "L": {
          const ns = take(2);
          if (ns.length < 2) break;
          ensurePoly();
          pen(target(ns, 0, rel));
          polyPts.push({ ...cur });
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          break;
        }
        case "H": {
          const ns = take(1);
          if (ns.length < 1) break;
          ensurePoly();
          pen({ x: rel ? curU.x + ns[0] : ns[0], y: curU.y });
          polyPts.push({ ...cur });
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          break;
        }
        case "V": {
          const ns = take(1);
          if (ns.length < 1) break;
          ensurePoly();
          pen({ x: curU.x, y: rel ? curU.y + ns[0] : ns[0] });
          polyPts.push({ ...cur });
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          break;
        }
        case "C": {
          const ns = take(6);
          if (ns.length < 6) break;
          flushPoly(false);
          const p0 = { ...cur };
          const p1 = mapU(target(ns, 0, rel));
          const p2 = mapU(target(ns, 2, rel));
          const endU = target(ns, 4, rel);
          const p3 = mapU(endU);
          pushCubic(p0, p1, p2, p3);
          lastCubicCtrl = { ...p2 };
          lastQuadCtrl = null;
          pen(endU);
          break;
        }
        case "S": {
          const ns = take(4);
          if (ns.length < 4) break;
          flushPoly(false);
          const p0 = { ...cur };
          // Reflect the last cubic control point around cur, or use cur if none.
          // Reflection is affine-invariant, so doing it in world space lands on
          // the same point as reflecting in user space and mapping afterwards.
          const p1 = lastCubicCtrl
            ? { x: 2 * cur.x - lastCubicCtrl.x, y: 2 * cur.y - lastCubicCtrl.y }
            : { ...cur };
          const p2 = mapU(target(ns, 0, rel));
          const endU = target(ns, 2, rel);
          const p3 = mapU(endU);
          pushCubic(p0, p1, p2, p3);
          lastCubicCtrl = { ...p2 };
          lastQuadCtrl = null;
          pen(endU);
          break;
        }
        case "Q": {
          const ns = take(4);
          if (ns.length < 4) break;
          flushPoly(false);
          const p0 = { ...cur };
          const q1 = mapU(target(ns, 0, rel));
          const endU = target(ns, 2, rel);
          const p3 = mapU(endU);
          // Degree elevation: Q(p0, q1, p3) -> cubic C(p0, p1c, p2c, p3).
          const p1c = { x: p0.x + (2 / 3) * (q1.x - p0.x), y: p0.y + (2 / 3) * (q1.y - p0.y) };
          const p2c = { x: p3.x + (2 / 3) * (q1.x - p3.x), y: p3.y + (2 / 3) * (q1.y - p3.y) };
          pushCubic(p0, p1c, p2c, p3);
          lastQuadCtrl = { ...q1 };
          lastCubicCtrl = null;
          pen(endU);
          break;
        }
        case "T": {
          // Smooth quadratic: reflect last quad ctrl point, then degree-elevate.
          const ns = take(2);
          if (ns.length < 2) break;
          flushPoly(false);
          const p0 = { ...cur };
          const q1: Vec2 = lastQuadCtrl
            ? { x: 2 * cur.x - lastQuadCtrl.x, y: 2 * cur.y - lastQuadCtrl.y }
            : { ...cur };
          const endU = target(ns, 0, rel);
          const p3 = mapU(endU);
          const p1c = { x: p0.x + (2 / 3) * (q1.x - p0.x), y: p0.y + (2 / 3) * (q1.y - p0.y) };
          const p2c = { x: p3.x + (2 / 3) * (q1.x - p3.x), y: p3.y + (2 / 3) * (q1.y - p3.y) };
          pushCubic(p0, p1c, p2c, p3);
          lastQuadCtrl = { ...q1 };
          lastCubicCtrl = null;
          pen(endU);
          break;
        }
        case "A": {
          // Elliptical arc. Used to be dropped on the floor — the segment was
          // skipped and the path silently closed straight across it, which is
          // how a rounded rectangle exported by this app came back square.
          const ns = take(7);
          if (ns.length < 7) break;
          const from = { ...cur };
          const fromU = { ...curU };
          const toU = target(ns, 5, rel);
          const to = mapU(toU);
          const arc = svgArcToWorld(fromU, toU, ns[0], ns[1], ns[2], ns[3] !== 0, ns[4] !== 0, sc);
          if (arc?.kind === "arc") {
            flushCurve(false);
            flushPoly(false);
            entities.push(new ArcEntity(arc.center, arc.radius, arc.startAngle, arc.endAngle));
          } else {
            // Either an ellipse — nothing in this model can hold one, so it
            // joins the polyline run rather than vanishing — or a degenerate
            // arc, which the spec says to treat as a straight line.
            // Seeded from `from`, NOT from cur: cur is the far end by now, and
            // starting the run there would drop the segment it is meant to keep.
            if (polyPts.length === 0) polyPts.push({ ...from });
            if (arc) for (const p of arc.points) polyPts.push(p);
            else polyPts.push({ ...to });
          }
          pen(toU);
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          break;
        }
        case "Z": {
          // Z closes the SUB-PATH, which is not the same thing as closing the
          // polyline run that happens to be pending.
          //
          // A run is only a fragment of its sub-path as soon as one curve or
          // arc has been flushed ahead of it, and `closed` on a fragment means
          // "join my last point back to MY first" — a chord straight across the
          // glyph. An imported logo came in with 58 of them, one slashed
          // through every letter that mixed a curve with a straight.
          const startW = mapU(subStartU);
          // A sub-path made ONLY of curves closes the chain itself, exactly as
          // a run of lines closes the polyline below — and for the same
          // reason: it IS the whole sub-path, so "join my last point to my
          // first" means what Z means. Closing the chain also supplies the leg
          // back to the start, with the handles at each end tucked on their
          // knots, which is a straight line drawn the honest way.
          if (curveNodes.length >= 2 && polyPts.length === 0 && entities.length === subStartIdx) {
            flushCurve(true);
          } else if (entities.length === subStartIdx && polyPts.length > 0) {
            // Nothing flushed since M: this run is the whole sub-path, so it can
            // carry the closure itself. Appending the start point as well would
            // leave a zero-length final segment (30 more of them in that logo).
            flushPoly(true);
          } else {
            // Otherwise Z is what it says on the tin: a straight line back to
            // the sub-path start, appended to an OPEN run. A sub-path made only
            // of curves has no pending run at all, and still needs that line
            // whenever the last curve did not land on the start — without it the
            // contour imports with a gap, which no offset or pocket can use.
            flushCurve(false);
            if (!coincident(cur, startW)) {
              ensurePoly();
              polyPts.push(startW);
            }
            flushPoly(false);
          }
          pen(subStartU);
          lastCubicCtrl = null;
          lastQuadCtrl = null;
          break;
        }
      }
    } while (typeof tokens[i] === "number" && effectiveCmd !== "Z");
  }

  flushCurve(false); // flush any trailing curve run
  flushPoly(false); // flush any trailing open polyline
  return entities;
}

// ---------------------------------------------------------------------------
// Simple element helpers
// ---------------------------------------------------------------------------

function parsePointsList(attr: string, sc: SvgScale): Vec2[] {
  const nums = attr
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter(Number.isFinite);
  const out: Vec2[] = [];
  for (let j = 0; j + 1 < nums.length; j += 2) {
    out.push(absXY(nums[j], nums[j + 1], sc));
  }
  return out;
}

const LENGTH = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*|%)\s*$/i;

/** CSS pixels per unit a length may name. A bare number and `px` are user units already. */
const PX_PER_UNIT: Record<string, number> = {
  mm: 96 / 25.4,
  cm: 960 / 25.4,
  q: 24 / 25.4,
  in: 96,
  pt: 96 / 72,
  pc: 16,
};

/**
 * A length attribute in user units, 0 when absent. It may name its own unit: the number
 * alone was read once, so a rectangle of `1in` came in 1 mm wide with nothing said.
 */
function lengthAttr(el: Element, name: string, sc: SvgScale, log: WarningLog): number {
  const text = el.getAttribute(name);
  if (text === null) return 0;
  const m = LENGTH.exec(text);
  if (!m) return parseFloat(text) || 0;
  const value = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "" || unit === "px") return value;
  if (unit === "%" && sc.view) {
    const { w, h } = sc.view;
    const whole = name === "r" ? Math.hypot(w, h) / Math.SQRT2 : /^(x|cx|rx|width)/.test(name) ? w : h;
    return (value / 100) * whole;
  }
  const px = PX_PER_UNIT[unit];
  if (px !== undefined) return value * px * sc.unitsPerPx;
  log.warn(`a length in "${unit}" was read as a plain number — check the size of the shape`);
  return value;
}

function processElement(el: Element, parentSc: SvgScale, out: Entity[], log: WarningLog): void {
  for (const child of Array.from(el.children)) {
    // Strip namespace prefix (e.g. "svg:path" -> "path")
    const tag = child.tagName.toLowerCase().replace(/^[^:]+:/, "");

    // Every one of these elements may carry its own transform, not just <g>.
    // The file that prompted this had `matrix(-1,0,0,1,...)` on each of its 104
    // <path> elements and no <g> at all, so warning only on the group — which
    // is what this did — printed nothing at all and imported the art mirrored.
    const sc = withTransform(parentSc, child.getAttribute("transform"), log);
    const len = (name: string): number => lengthAttr(child, name, sc, log);

    switch (tag) {
      case "g":
        processElement(child, sc, out, log);
        break;

      case "path": {
        const d = child.getAttribute("d") ?? "";
        // Push one at a time (not `out.push(...parsePath())`): a very long path
        // spread as function arguments would overflow the call stack.
        if (d) for (const e of parsePath(d, sc)) out.push(e);
        break;
      }

      case "line":
        out.push(
          new LineEntity(
            absXY(len("x1"), len("y1"), sc),
            absXY(len("x2"), len("y2"), sc),
          ),
        );
        break;

      case "circle": {
        const r = len("r");
        if (r <= 0) break;
        const c = { x: len("cx"), y: len("cy") };
        if (isSimilarity(sc.m)) {
          out.push(new CircleEntity(absXY(c.x, c.y, sc), r * scaleOf(sc.m)));
        } else {
          // A non-uniform scale or a skew turns the circle into an ellipse,
          // which this model cannot hold. Approximating beats the alternative:
          // dropping it would leave a hole uncut with nothing said.
          log.warn(
            "a circle under a non-uniform transform is an ellipse — approximated as a polygon",
          );
          const pts: Vec2[] = [];
          for (let k = 0; k < ELLIPSE_SEGMENTS; k++) {
            const t = (k / ELLIPSE_SEGMENTS) * Math.PI * 2;
            pts.push(absXY(c.x + r * Math.cos(t), c.y + r * Math.sin(t), sc));
          }
          out.push(new PolylineEntity(pts, true));
        }
        break;
      }

      case "rect": {
        if (len("rx") || len("ry")) {
          log.warn("rounded rect (rx/ry) — corner radii ignored, imported as a plain rect");
        }
        const rx = len("x"),
          ry = len("y");
        const rw = len("width"),
          rh = len("height");
        if (rw > 0 && rh > 0) {
          if (isAxisAligned(sc.m)) {
            // SVG rect: top-left = (rx, ry), bottom-right = (rx+rw, ry+rh) in Y-down.
            // After Y-flip: minPt (Y-up) = absXY of the bottom-right Y, maxPt = absXY of the top-left Y.
            // A mirror stays axis-aligned, so the two corners can arrive
            // swapped; RectEntity is built from min/max, not from which corner
            // came first.
            const a = absXY(rx, ry + rh, sc);
            const b = absXY(rx + rw, ry, sc);
            out.push(
              new RectEntity(
                { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
                { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
              ),
            );
          } else {
            // Rotated or skewed: RectEntity is axis-aligned by construction, so
            // holding this as one would silently square the corners back up.
            out.push(
              new PolylineEntity(
                [
                  absXY(rx, ry, sc),
                  absXY(rx + rw, ry, sc),
                  absXY(rx + rw, ry + rh, sc),
                  absXY(rx, ry + rh, sc),
                ],
                true,
              ),
            );
          }
        }
        break;
      }

      case "ellipse": {
        // Tessellated, NOT skipped. There is no ellipse entity to hold this
        // exactly (#243), but dropping it left a hole uncut with nothing said —
        // the same reasoning the skewed-<circle> branch above already applies,
        // and the DXF importer already applies to ELLIPSE. The warning says the
        // shape is an approximation; silence said the shape was never there.
        const erx = len("rx"),
          ery = len("ry");
        if (erx > 0 && ery > 0) {
          const ec = { x: len("cx"), y: len("cy") };
          if (isSimilarity(sc.m)) {
            // EXACT now. This branch used to tessellate and warn (#238, which
            // was itself an improvement on dropping the element); there is a
            // real ellipse entity to hold it, so nothing is lost and nothing
            // needs saying.
            //
            // The Y-flip in `sc.m` mirrors the shape, which negates its
            // orientation — read the angle off the mapped x-axis rather than
            // assuming zero, or a rotated ellipse lands mirrored.
            const k = scaleOf(sc.m);
            const o = absXY(ec.x, ec.y, sc);
            const ax = absXY(ec.x + 1, ec.y, sc);
            out.push(new EllipseEntity(o, erx * k, ery * k, Math.atan2(ax.y - o.y, ax.x - o.x)));
          } else {
            // A non-uniform scale or a skew turns it into something no ellipse
            // can hold, so this one still approximates — and still says so.
            const pts: Vec2[] = [];
            for (let k2 = 0; k2 < ELLIPSE_SEGMENTS; k2++) {
              const t = (k2 / ELLIPSE_SEGMENTS) * Math.PI * 2;
              pts.push(absXY(ec.x + erx * Math.cos(t), ec.y + ery * Math.sin(t), sc));
            }
            out.push(new PolylineEntity(pts, true));
            log.warn("ellipse under a non-uniform transform — approximated as a polyline");
          }
        }
        break;
      }

      case "polyline":
      case "polygon": {
        const pts = parsePointsList(child.getAttribute("points") ?? "", sc);
        if (pts.length >= 2) {
          out.push(new PolylineEntity(pts, tag === "polygon"));
        }
        break;
      }

      // Silently skip: defs, title, desc, metadata, use, symbol, gradients, etc.
    }
  }
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Parse an SVG string and return the equivalent document entities.
 * The caller is responsible for adding them to the CADDocument.
 */
/**
 * Collects what the parser had to approximate or drop, so the caller can tell
 * the user. See {@link SvgImportResult.warnings} for why this exists.
 *
 * Deduplicated with a count, because these fire per ELEMENT: one file arrived
 * with `matrix(-1,0,0,1,…)` on each of its 104 `<path>` elements, and 104
 * identical lines in a toast is the same as none.
 */
class WarningLog {
  private counts = new Map<string, number>();

  warn(msg: string): void {
    this.counts.set(msg, (this.counts.get(msg) ?? 0) + 1);
    // Kept alongside the collected list: the console line is for whoever is
    // debugging an import, the returned string is for the person cutting it.
    console.warn(`[svgImport] ${msg}`);
  }

  list(): string[] {
    return [...this.counts].map(([msg, n]) => (n > 1 ? `${msg} (×${n})` : msg));
  }
}

export interface SvgImportResult {
  entities: Entity[];
  /**
   * What was approximated or dropped on the way in, ready to show the user.
   *
   * This did not exist, and the cost was a part cut with a feature missing:
   * `<ellipse>` was skipped on a bare `console.warn` nobody sees, so an SVG
   * imported as a drawing that looked complete and was not (#238). The DXF
   * importer has always collected these and the SVG *exporter* reports its own
   * losses; this was the one path with nowhere to report to.
   *
   * Empty means nothing was lost — the caller can stay quiet.
   */
  warnings: string[];
  /**
   * The file declared no physical size, so the scale was guessed. The same
   * drawing imports at 100 mm or 26.46 mm depending on whether the root carries
   * `width="100px"` — a difference worth asking about rather than announcing to
   * the console, which is all this used to do.
   */
  unitsAssumed: boolean;
}

export function importSvg(svgText: string, opts: { mmPerUnit?: number } = {}): SvgImportResult {
  const domDoc = new DOMParser().parseFromString(svgText, "image/svg+xml");

  // DOMParser sets the root to <parsererror> on failure.
  const root = domDoc.documentElement;
  if (
    root.tagName === "parsererror" ||
    root.tagName.toLowerCase().replace(/^[^:]+:/, "") !== "svg"
  ) {
    console.warn("[svgImport] Failed to parse SVG — not a valid SVG document");
    return { entities: [], unitsAssumed: false, warnings: ["not a valid SVG document"] };
  }

  const sc = computeScale(root, opts.mmPerUnit);
  const entities: Entity[] = [];
  const log = new WarningLog();
  processElement(root, sc, entities, log);
  return { entities, unitsAssumed: sc.assumed, warnings: log.list() };
}
