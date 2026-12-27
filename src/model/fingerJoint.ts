/**
 * Finger joints between two straight edges of two closed shapes — the geometry.
 *
 * The behaviour follows Vectric's V13 Finger Joint tool, which is the convention
 * a CNC user arrives with: click an edge, click its partner, and side A gets
 * fingers while side B gets the matching slots. Both sides share finger width,
 * gap width, border width and allowance, so they always line up.
 *
 * This module is pure maths: no document, no DOM. It turns one edge of length
 * `L` and the joint's settings into the run of straight lines and relief arcs
 * that REPLACES that edge in its shape's outline. The entity splices the result
 * into `outlineParts()` (see entities.ts), which is the one place a shape
 * becomes a boundary — so the joint reaches every toolpath, export and pixel at
 * once, and the panel's own points, constraints and dimensions never change.
 *
 * Coordinates. Profiles are built in EDGE-LOCAL coordinates: x runs along the
 * edge from its start (0) to its end (L), y points INTO the part. A positive y
 * therefore cuts material away; a negative y adds material outside the drawn
 * line. {@link profileToWorld} maps the result onto the real edge.
 *
 * Layout (Vectric's words, from its tutorial): "the tool fits as many whole
 * fingers as it can along the edge with a gap at each end and centres the
 * pattern, so the leftover length is split equally between the two ends."
 * Border width is kept clear at each end first. Because the pattern is
 * symmetric end-for-end, it does not matter which way round the two mating
 * edges run — the fingers on one land on the slots of the other either way.
 *
 * Allowance is the TOTAL clearance between a finger and its slot: half comes
 * off each finger and half is added to each slot (a quarter per wall). Reversed,
 * the spans that were notches stand out and the others are cut, so each wall
 * moves the other way.
 */

import type { Vec2 } from "../core/vec2";

/** How the inside corners a round cutter cannot reach are relieved. */
export type FingerFillet = "none" | "dogbone" | "tbone-base" | "tbone-finger";

export const FINGER_FILLETS: readonly FingerFillet[] = [
  "none",
  "dogbone",
  "tbone-base",
  "tbone-finger",
];

/**
 * Which size of the part the drawn edge keeps.
 *
 *   "outside" — the drawn line is the outside of the joint: finger tips end on
 *               it and everything else is cut in. The usual way to draw a box,
 *               and the default.
 *   "inside"  — the drawn line is the base of the joint: recesses end on it and
 *               the fingers stand proud of it by the joint depth.
 */
export type JointKeep = "outside" | "inside";

/** The settings both sides of one joint share. All lengths in mm. */
export interface FingerJointSettings {
  fingerW: number;
  gapW: number;
  /** Kept clear of fingers at each end, so a joint does not run into its neighbour. */
  borderW: number;
  /** Total clearance between a finger and its slot. */
  allowance: number;
  /** How far side A's fingers reach (A's recess depth) — normally B's thickness. */
  depthA: number;
  /** How far side B's slots reach — normally A's thickness. */
  depthB: number;
  /**
   * Depths follow the job's stock thickness. When set, `depthA`/`depthB` are a
   * resolved cache of it, rewritten whenever the stock changes — so a joint
   * never goes stale against the material it is cut from.
   */
  depthFromSheet: boolean;
  /**
   * The allowance follows the project's joint clearance (`doc.fitAllowance`).
   * When set, `allowance` is a resolved cache of it, rewritten whenever the
   * project's clearance changes. Absent (a joint from before the field) means
   * the typed allowance stands.
   */
  allowanceFromProject?: boolean;
  fillet: FingerFillet;
  filletR: number;
}

/** One side of a joint: which edge of which shape, and that side's own choices. */
export interface FingerJointEdgeRef {
  entityId: string;
  /**
   * The edge's key in the shape's own vocabulary: `mid_b`/`mid_r`/`mid_t`/`mid_l`
   * on a rectangle, `mid_<startVertexId>` on a polyline — the same keys
   * constraints and dimensions use, so the joint names an edge the way the rest
   * of the app already does.
   */
  edgeKey: string;
  /**
   * Polyline only: the id of the vertex the edge runs TO. A polyline edge is
   * named by its start vertex, and Flip reverses a polyline's vertex order — so
   * on its own `mid_<start>` would then name the NEIGHBOURING edge, and the
   * joint would silently move. With both ends known the edge is found whichever
   * way round the polyline now runs; if neither neighbour matches, the edge is
   * gone and the joint says so.
   */
  toVertexId?: string;
  /** Absent means "outside". */
  keep?: JointKeep;
  /** Mirror this side's comb across the drawn line (Vectric's "Reverse Direction"). */
  reversed?: boolean;
}

/** A finger joint as stored in the document. Side `a` gets fingers, `b` gets slots. */
export interface FingerJointDef extends FingerJointSettings {
  id: string;
  a: FingerJointEdgeRef;
  b: FingerJointEdgeRef;
}

export type JointRole = "fingers" | "slots";

/**
 * Why an edge cannot carry its joint. A joint that cannot be built draws the
 * plain edge and reports one of these — it never draws a joint that would not
 * go together.
 */
export type JointProblem =
  | "missing-edge"
  | "length-mismatch"
  | "too-short"
  | "finger-too-narrow"
  | "gap-too-narrow"
  | "fillet-too-big"
  | "too-shallow"
  | "shaped-corner"
  | "bad-settings";

/** Two edges count as the same length within this (mm). */
export const JOINT_LENGTH_TOL = 1e-3;

/** Where the fingers go along an edge of length `L`. */
export interface FingerLayout {
  count: number;
  /** x of the start of the first (nominal, pre-allowance) finger. */
  first: number;
  /** Centre-to-centre spacing: finger + gap. */
  pitch: number;
}

/**
 * Fit as many whole fingers as the edge holds between its borders, with a gap
 * at each end, and centre them. Null when not even one finger fits.
 *
 * `countFor` is the length that decides how many: the joint's, which is the same for
 * both of its edges. They may differ by up to {@link JOINT_LENGTH_TOL}, and counted each
 * by its own, 102 mm took seven fingers and 101.9995 mm took six slots.
 */
export function fingerLayout(L: number, s: FingerJointSettings, countFor = L): FingerLayout | null {
  const f = s.fingerW;
  const g = s.gapW;
  const b = s.borderW;
  if (!(f > 0) || !(g >= 0) || !(b >= 0) || !(L > 0)) return null;
  const usable = L - 2 * b;
  // usable = n·f + (n+1)·g  →  n = (usable − g) / (f + g)
  const count = Math.floor((countFor - 2 * b - g) / (f + g) + 1e-9);
  if (count < 1) return null;
  const leftover = usable - (count * f + (count + 1) * g);
  return { count, first: b + leftover / 2 + g, pitch: f + g };
}

/** A built profile in edge-local coordinates, or why it could not be built. */
export type ProfileResult =
  | { ok: true; parts: LocalPart[]; start: Vec2; end: Vec2 }
  | { ok: false; problem: JointProblem };

/** A straight run or arc in edge-local coordinates. Arcs are given by their ends. */
export type LocalPart =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | { kind: "arc"; a: Vec2; b: Vec2; center: Vec2; radius: number; ccw: boolean };

const EPS = 1e-9;

/**
 * The comb for one side of a joint, in edge-local coordinates (see the module
 * comment), with the inside corners relieved. `countFor` as in {@link fingerLayout}.
 */
export function jointProfile(
  L: number,
  s: FingerJointSettings,
  role: JointRole,
  keep: JointKeep = "outside",
  reversed = false,
  countFor = L,
): ProfileResult {
  if (![s.fingerW, s.gapW, s.borderW, s.allowance, s.depthA, s.depthB, s.filletR].every(Number.isFinite))
    return { ok: false, problem: "bad-settings" };
  if (s.allowance < 0 || s.filletR < 0) return { ok: false, problem: "bad-settings" };
  const depth = role === "fingers" ? s.depthA : s.depthB;
  if (!(depth > 0)) return { ok: false, problem: "bad-settings" };

  const lay = fingerLayout(L, s, countFor);
  if (!lay) return { ok: false, problem: "too-short" };

  const perWall = s.allowance / 4;
  // What stands out loses it at each wall and what is cut gains it. On the drawn side
  // of the line A's fingers stand and B's slots are cut; reversed, A is cut there and B
  // stands. What stands is a finger wide on one side of the joint and a gap wide on the
  // other, and something has to be left of it.
  const standsFinger = (role === "fingers") !== reversed;
  if ((standsFinger ? s.fingerW : s.gapW) - 2 * perWall <= EPS)
    return { ok: false, problem: standsFinger ? "finger-too-narrow" : "gap-too-narrow" };
  const q = reversed ? -perWall : perWall;

  // The intervals that stand on the drawn line ("high", y = 0); everything else
  // is recessed to y = depth.
  const high: [number, number][] = [];
  if (role === "fingers") {
    for (let i = 0; i < lay.count; i++) {
      const x0 = lay.first + i * lay.pitch;
      high.push([x0 + q, x0 + s.fingerW - q]);
    }
  } else {
    // Complement of the widened slots over [0, L].
    let x = 0;
    for (let i = 0; i < lay.count; i++) {
      const x0 = lay.first + i * lay.pitch - q;
      high.push([x, x0]);
      x = x0 + s.fingerW + 2 * q;
    }
    high.push([x, L]);
  }

  // The step polyline from x = 0 to x = L.
  const pts: Vec2[] = [];
  const push = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - x) < EPS && Math.abs(last.y - y) < EPS) return;
    pts.push({ x, y });
  };
  let cursor = 0;
  let level = depth; // what we are standing at between highs
  const firstHigh = high[0];
  if (firstHigh[0] <= EPS) {
    level = 0;
  }
  push(0, level);
  for (const [h0, h1] of high) {
    if (h1 - h0 <= EPS) continue;
    if (h0 > cursor + EPS) {
      // recess from cursor to h0
      push(cursor, depth);
      push(h0, depth);
    }
    push(h0, 0);
    push(h1, 0);
    cursor = h1;
  }
  if (cursor < L - EPS) {
    push(cursor, depth);
    push(L, depth);
  }

  // Drop collinear middles (a "high" ending exactly where the next begins).
  const clean = dropCollinear(pts);

  // Keep the inside size: shift the comb outward so the recesses sit on the line.
  const shift = keep === "inside" ? depth : 0;
  const sign = reversed ? -1 : 1;
  const placed = clean.map((p) => ({ x: p.x, y: sign * (p.y - shift) }));

  return relieve(placed, s.fillet, s.filletR);
}

function dropCollinear(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0 && i < pts.length - 1) {
      const a = out[out.length - 1];
      const b = pts[i + 1];
      const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
      if (Math.abs(cross) < EPS) continue;
    }
    out.push(p);
  }
  return out;
}

/** The least depth a corner relief fits in: how much of a finger's side it takes. */
export function reliefDepth(kind: FingerFillet, r: number): number {
  return kind === "dogbone" ? r * Math.SQRT2 : kind === "tbone-finger" ? 2 * r : 0;
}

/** How far a corner relief goes sideways into the finger beside it. */
export function reliefBite(kind: FingerFillet, r: number): number {
  return kind === "dogbone" ? r * (1 - Math.SQRT1_2) : kind === "tbone-finger" ? r : 0;
}

/**
 * Relieve every INSIDE corner of the step polyline. In edge-local coordinates
 * the part lies on the +y side, i.e. to the LEFT of travel, so an inside
 * (concave) corner is a RIGHT turn. Every corner of a comb is square.
 */
function relieve(pts: Vec2[], kind: FingerFillet, r: number): ProfileResult {
  const start = pts[0];
  const end = pts[pts.length - 1];
  if (kind === "none" || r <= EPS) {
    const parts: LocalPart[] = [];
    for (let i = 0; i + 1 < pts.length; i++) parts.push({ kind: "line", a: pts[i], b: pts[i + 1] });
    return { ok: true, parts, start, end };
  }

  // For each vertex: where the boundary leaves the incoming leg and rejoins the
  // outgoing one, and the arc between.
  type Cut = { inPt: Vec2; outPt: Vec2; arc: LocalPart };
  const cuts = new Map<number, Cut>();
  const used = new Array<number>(pts.length).fill(0); // length consumed from segment i (i → i+1)

  for (let i = 1; i + 1 < pts.length; i++) {
    const P = pts[i - 1];
    const V = pts[i];
    const Q = pts[i + 1];
    const e1 = unit(V, P, true); // incoming direction P→V
    const e2 = unit(V, Q); // outgoing V→Q
    const cross = e1.x * e2.y - e1.y * e2.x;
    if (cross >= -EPS) continue; // left turn or straight: an outside corner
    const u1 = { x: -e1.x, y: -e1.y }; // from V back along the incoming leg
    const u2 = e2; // from V along the outgoing leg
    // Which leg runs along the edge (the "floor") and which across it (the "side").
    const inIsFloor = Math.abs(e1.y) < Math.abs(e1.x);
    const uFloor = inIsFloor ? u1 : u2;
    const uSide = inIsFloor ? u2 : u1;

    let C: Vec2;
    let M: Vec2; // a point the arc must pass through: its deepest point into material
    if (kind === "dogbone") {
      const bx = u1.x + u2.x;
      const by = u1.y + u2.y;
      const bl = Math.hypot(bx, by);
      C = { x: V.x + (r * bx) / bl, y: V.y + (r * by) / bl };
      M = V;
    } else if (kind === "tbone-base") {
      // Centre on the floor line: the arc dips past the floor, the side is untouched.
      C = { x: V.x + r * uFloor.x, y: V.y + r * uFloor.y };
      M = { x: C.x - r * uSide.x, y: C.y - r * uSide.y };
    } else {
      // Centre on the side line: the arc bites sideways into the finger.
      C = { x: V.x + r * uSide.x, y: V.y + r * uSide.y };
      M = { x: C.x - r * uFloor.x, y: C.y - r * uFloor.y };
    }
    // Where the circle crosses each leg (other than at V itself, where it may touch).
    const inDist = chordAlong(V, u1, C, r);
    const outDist = chordAlong(V, u2, C, r);
    const inPt = { x: V.x + inDist * u1.x, y: V.y + inDist * u1.y };
    const outPt = { x: V.x + outDist * u2.x, y: V.y + outDist * u2.y };
    used[i - 1] += inDist;
    used[i] += outDist;
    const ccw = passesCcw(C, inPt, outPt, M);
    cuts.set(i, { inPt, outPt, arc: { kind: "arc", a: inPt, b: outPt, center: C, radius: r, ccw } });
  }

  let shallow = false;
  for (let i = 0; i + 1 < pts.length; i++) {
    const dx = Math.abs(pts[i + 1].x - pts[i].x);
    const dy = Math.abs(pts[i + 1].y - pts[i].y);
    if (used[i] <= Math.hypot(dx, dy) + 1e-7) continue;
    // Along the edge it is a finger or a gap; across it, the depth. The width is the
    // one to name when both are too small: more depth alone would not help.
    if (dx > dy) return { ok: false, problem: "fillet-too-big" };
    shallow = true;
  }
  if (shallow) return { ok: false, problem: "too-shallow" };

  // A finger has a relief at its root from each side. Where the two meet, it is cut off:
  // two 1.6 mm T-bones into a 3 mm finger leave nothing holding it.
  const bite = reliefBite(kind, r);
  for (let i = 1; i + 4 < pts.length; i++) {
    if (!cuts.has(i) || cuts.has(i + 1) || cuts.has(i + 2) || !cuts.has(i + 3)) continue;
    if (Math.abs(pts[i + 3].x - pts[i].x) - 2 * bite <= 1e-6) return { ok: false, problem: "fillet-too-big" };
  }

  const parts: LocalPart[] = [];
  let cur = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const c = cuts.get(i);
    const to = c ? c.inPt : pts[i];
    if (Math.hypot(to.x - cur.x, to.y - cur.y) > EPS) parts.push({ kind: "line", a: cur, b: to });
    if (c) {
      parts.push(c.arc);
      cur = c.outPt;
    } else {
      cur = pts[i];
    }
  }
  return { ok: true, parts, start, end };
}

/** Unit vector from `from` to `to`, or reversed (to → from) when `rev`. */
function unit(from: Vec2, to: Vec2, rev = false): Vec2 {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const l = Math.hypot(dx, dy) || 1;
  return rev ? { x: -dx / l, y: -dy / l } : { x: dx / l, y: dy / l };
}

/**
 * Distance t ≥ 0 along the ray V + t·u at which it leaves the circle (C, r),
 * given V is on or inside the circle. Zero when the ray only touches at V.
 */
function chordAlong(V: Vec2, u: Vec2, C: Vec2, r: number): number {
  // |V + t u − C|² = r²  →  t² + 2t (u·w) + |w|² − r² = 0, w = V − C
  const wx = V.x - C.x;
  const wy = V.y - C.y;
  const b = u.x * wx + u.y * wy;
  const c = wx * wx + wy * wy - r * r;
  const disc = b * b - c;
  if (disc <= 0) return 0;
  const t = -b + Math.sqrt(disc);
  return t > 1e-12 ? t : 0;
}

/** Whether the arc from `a` to `b` about `C` that passes through `m` runs CCW. */
function passesCcw(C: Vec2, a: Vec2, b: Vec2, m: Vec2): boolean {
  const TAU = Math.PI * 2;
  const ang = (p: Vec2) => Math.atan2(p.y - C.y, p.x - C.x);
  const norm = (x: number) => ((x % TAU) + TAU) % TAU;
  const sweep = norm(ang(b) - ang(a));
  const toM = norm(ang(m) - ang(a));
  return toM <= sweep + 1e-12;
}

/** A world-space outline part, the shape entities.ts uses. */
export type WorldPart =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | {
      kind: "arc";
      center: Vec2;
      radius: number;
      startAngle: number;
      endAngle: number;
      ccw: boolean;
      /** Drawn in straight lines, they lie outside the arc (`arcPoints` in entities.ts). */
      roomy?: boolean;
    };

/**
 * Map an edge-local profile onto the real edge from `p0` to `p1`. `insideLeft`
 * says which side of that edge the part lies on: true when the interior is to
 * the left of travel (a CCW ring), false for a CW ring.
 */
export function profileToWorld(parts: LocalPart[], p0: Vec2, p1: Vec2, insideLeft: boolean): WorldPart[] {
  const L = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
  const ux = (p1.x - p0.x) / L;
  const uy = (p1.y - p0.y) / L;
  // Inward normal: left of travel for a CCW ring, right for a CW one.
  const nx = insideLeft ? -uy : uy;
  const ny = insideLeft ? ux : -ux;
  const map = (p: Vec2): Vec2 => ({ x: p0.x + p.x * ux + p.y * nx, y: p0.y + p.x * uy + p.y * ny });
  return parts.map((p): WorldPart => {
    if (p.kind === "line") return { kind: "line", a: map(p.a), b: map(p.b) };
    const c = map(p.center);
    const a = map(p.a);
    const b = map(p.b);
    return {
      kind: "arc",
      center: c,
      radius: p.radius,
      startAngle: Math.atan2(a.y - c.y, a.x - c.x),
      endAngle: Math.atan2(b.y - c.y, b.x - c.x),
      // A CW ring mirrors the local frame, which reverses every arc's sense.
      ccw: insideLeft ? p.ccw : !p.ccw,
      roomy: true,
    };
  });
}

/** Map one edge-local point onto the edge, for the corner joins. */
export function localToWorld(p: Vec2, p0: Vec2, p1: Vec2, insideLeft: boolean): Vec2 {
  const L = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
  const ux = (p1.x - p0.x) / L;
  const uy = (p1.y - p0.y) / L;
  const nx = insideLeft ? -uy : uy;
  const ny = insideLeft ? ux : -ux;
  return { x: p0.x + p.x * ux + p.y * nx, y: p0.y + p.x * uy + p.y * ny };
}

/**
 * What a shape needs to draw one jointed edge: the shared settings plus this
 * side's own choices. Written onto the entity by the document's sync step and
 * never saved — the document's {@link FingerJointDef} list is the truth.
 */
export interface EdgeJointSpec {
  settings: FingerJointSettings;
  role: JointRole;
  keep: JointKeep;
  reversed: boolean;
  /** The length both sides of the joint count their fingers by ({@link fingerLayout}). */
  length: number;
}

/**
 * The world-space run that replaces the straight edge `p0`→`p1`, or null when
 * the joint cannot be built on it (the caller then draws the plain edge — the
 * sync step reports why).
 */
export function edgeJointParts(
  p0: Vec2,
  p1: Vec2,
  spec: EdgeJointSpec,
  insideLeft: boolean,
): WorldPart[] | null {
  const L = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  // An edge moved since the last sync is not that length any more, and counts by its own.
  const countFor = Math.abs(L - spec.length) <= JOINT_LENGTH_TOL ? spec.length : L;
  const prof = jointProfile(L, spec.settings, spec.role, spec.keep, spec.reversed, countFor);
  return prof.ok ? profileToWorld(prof.parts, p0, p1, insideLeft) : null;
}

/**
 * Make two consecutive edge runs meet at a square corner.
 *
 * A jointed edge whose border is recessed ends one joint-depth in from the
 * corner, not on it, so the neighbouring edge must stop there too — otherwise
 * the ring would bridge the two with a diagonal. The meeting point is where the
 * two end runs' LINES cross: on a rectangle that is exactly the inset corner,
 * and on a polyline at any angle it is still the corner of the material that is
 * left. Mutates the two end parts' endpoints (with fresh objects). A no-op when
 * they already meet, when either end is an arc, or when the lines are parallel.
 */
export function joinRuns(prev: WorldPart[], next: WorldPart[]): void {
  const p = prev[prev.length - 1];
  const n = next[0];
  if (!p || !n || p.kind !== "line" || n.kind !== "line") return;
  if (Math.hypot(p.b.x - n.a.x, p.b.y - n.a.y) < 1e-9) return;
  const d1x = p.b.x - p.a.x;
  const d1y = p.b.y - p.a.y;
  const d2x = n.b.x - n.a.x;
  const d2y = n.b.y - n.a.y;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-12) return;
  const t = ((n.a.x - p.a.x) * d2y - (n.a.y - p.a.y) * d2x) / den;
  const X = { x: p.a.x + t * d1x, y: p.a.y + t * d1y };
  prev[prev.length - 1] = { kind: "line", a: p.a, b: X };
  next[0] = { kind: "line", a: { ...X }, b: n.b };
}

/**
 * Vectric's defaults (¼" fingers, gaps and border; 0.005" allowance; 1/16"
 * dog-bones), in round numbers for a millimetre job. The relief rounds UP: it has
 * to let a 1/8" bit in, whatever unit the job is in, and 1.5 mm did not.
 */
export function defaultJointSettings(unit: "mm" | "in", stockThickness: number): FingerJointSettings {
  const inch = unit === "in";
  return {
    fingerW: inch ? 6.35 : 6,
    gapW: inch ? 6.35 : 6,
    borderW: inch ? 6.35 : 6,
    allowance: inch ? 0.127 : 0.1,
    depthA: stockThickness,
    depthB: stockThickness,
    depthFromSheet: true,
    fillet: "dogbone",
    filletR: inch ? 1.5875 : 1.6,
  };
}

/** Copy only the shared settings out of a joint (for "copy settings to all selected"). */
export function jointSettingsOf(j: FingerJointSettings): FingerJointSettings {
  return {
    fingerW: j.fingerW,
    gapW: j.gapW,
    borderW: j.borderW,
    allowance: j.allowance,
    depthA: j.depthA,
    depthB: j.depthB,
    depthFromSheet: j.depthFromSheet,
    ...(j.allowanceFromProject !== undefined ? { allowanceFromProject: j.allowanceFromProject } : {}),
    fillet: j.fillet,
    filletR: j.filletR,
  };
}

export function cloneFingerJoint(j: FingerJointDef): FingerJointDef {
  return { ...j, a: { ...j.a }, b: { ...j.b } };
}
