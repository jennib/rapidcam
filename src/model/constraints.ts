/**
 * Parametric constraints.
 *
 * Each constraint contributes one or more EQUATIONS that the solver drives to
 * zero (the residual). Constraints reference geometry two ways:
 *   - `points`   : specific point DOFs inside an entity (e.g. a line endpoint)
 *   - `entities` : whole entities (lines / circles)
 * which combination a constraint uses depends on its type (see RESIDUALS below).
 *
 * Residuals for direction-based constraints are normalised (divided by lengths)
 * so every equation is roughly in millimetres / unit scale — this keeps the
 * numerical solver well-conditioned across mixed constraint types.
 */

import { angleInArc, arcAngleDiff, clampAngleToArc } from "../core/geom";
import { add, cross, dot, len, mid, normalize, scale, sub, type Vec2 } from "../core/vec2";
import type { CADDocument } from "./document";
import {
  ArcEntity,
  CircleEntity,
  edgeEndsOf,
  type Entity,
  type EntityId,
  LineEntity,
  PolylineEntity,
} from "./entities";
import { uniqueId } from "./ids";

export type ConstraintType =
  | "coincident" // points[2]                     → the two points are equal
  | "horizontal" // entities[1] (line)             → endpoints share Y
  | "vertical" // entities[1] (line)             → endpoints share X
  | "parallel" // entities[2] (lines)
  | "perpendicular" // entities[2] (lines)
  | "equal" // entities[2] (lines→length, or circles/arcs→radius)
  | "concentric" // entities[2] (circles/arcs)     → centres coincide
  | "pointOnLine" // points[1] + entities[1] (line)
  | "tangent" // entities[2] (line+circle, line+arc, arc+arc, etc.)
  | "pointOnArc" // points[1] + entities[1] (arc)
  | "pointOnCircle" // points[1] + entities[1] (circle)
  | "symmetric" // points[2] + entities[1] (line) → symmetric about the line
  | "collinear" // entities[2] (lines)             → both on same infinite line
  | "midpoint" // points[1] + entities[1] (line) → point at midpoint of line; or points[3] → points[0] at midpoint of points[1]–points[2]
  | "angle" // entities[2] (lines) + params[0]=target radians → fixed angle
  | "fixedPoint" // points[1+] + params[0]=x, params[1]=y → pin point to world pos
  | "center" // points[0](+optional points[3] → their midpoint)=mover centre, points[1](+optional points[2] → their midpoint)=reference centre (+optional params[0] axis: 0=X-only, 1=Y-only) → mover FOLLOWS reference one-way
  | "fixed"; // entities[1+]                   → lock all its DOFs (no equation)

/** A reference to one specific point DOF inside an entity. */
export interface PointRef {
  entityId: EntityId;
  key: string;
}

/** A reference to one segment (vertex `index` → `index`+1) of a polyline. */
export interface SegmentRef {
  entityId: EntityId;
  index: number;
}
export const sameSegmentRef = (a: SegmentRef, b: SegmentRef): boolean =>
  a.entityId === b.entityId && a.index === b.index;

export interface Constraint {
  id: string;
  type: ConstraintType;
  points: PointRef[];
  entities: EntityId[];
  params?: number[]; // type-specific numeric parameters (e.g. target angle, target position)
}

export function makeConstraint(
  type: ConstraintType,
  opts: { points?: PointRef[]; entities?: EntityId[]; params?: number[] },
): Constraint {
  return {
    id: uniqueId("con"),
    type,
    points: opts.points ?? [],
    entities: opts.entities ?? [],
    params: opts.params,
  };
}

export const pointRefKey = (r: PointRef): string => `${r.entityId}:${r.key}`;
export const samePointRef = (a: PointRef, b: PointRef): boolean =>
  a.entityId === b.entityId && a.key === b.key;

/**
 * A polyline segment can stand in for a line in any line-type constraint. It is
 * encoded inside the constraint's `entities` array as `${polylineId}#${startId}`,
 * where `startId` is the segment's START vertex's stable id (the segment runs to
 * the next vertex). Using the stable id, not the index, keeps the ref pointing at
 * the same edge after an edit inserts/removes vertices ahead of it. Legacy files
 * encoded the index; since a loaded polyline's default ids are its indices, those
 * refs resolve unchanged. `lineRefEntityId` recovers the underlying entity id.
 */
export const SEGMENT_SEP = "#";
export function segmentRef(polylineId: EntityId, startVertexId: string): EntityId {
  return `${polylineId}${SEGMENT_SEP}${startVertexId}`;
}
export function lineRefEntityId(ref: EntityId): EntityId {
  const i = ref.indexOf(SEGMENT_SEP);
  return i >= 0 ? ref.slice(0, i) : ref;
}

/** Every entity id a constraint touches (used to prune on delete). */
export function constraintEntityIds(c: Constraint): EntityId[] {
  return [...c.entities.map(lineRefEntityId), ...c.points.map((p) => p.entityId)];
}

// ---------------------------------------------------------------------------
// Geometry access (live view over the document's entities)

export type Geo = (id: EntityId) => Entity | undefined;

function asLine(geo: Geo, id: EntityId): LineEntity | null {
  const e = geo(id);
  return e instanceof LineEntity ? e : null;
}

/** The two endpoints of a line. */
export interface LineGeom {
  a: Vec2;
  b: Vec2;
}

/**
 * Resolve a line reference to its live endpoints. Accepts a LineEntity id or a
 * polyline-segment ref (`polylineId#index`). Returns null for non-line refs
 * (circles, arcs, missing entities) so callers can fall through.
 */
function lineGeom(geo: Geo, ref: EntityId | undefined): LineGeom | null {
  if (!ref) return null; // entity-less constraint (e.g. point-pair horizontal/vertical) — let caller fall through
  const sep = ref.indexOf(SEGMENT_SEP);
  if (sep >= 0) {
    const base = geo(ref.slice(0, sep));
    const suffix = ref.slice(sep + 1);
    if (base instanceof PolylineEntity) {
      const seg = base.segmentByStartVertexId(suffix);
      return seg ? { a: seg[0], b: seg[1] } : null;
    }
    // "<id>#left" / "<id>#mid_l" — one named edge of a rectangle, image, or
    // the stock rect. Shared with dimensions so both resolve edges identically;
    // an unknown key yields null rather than defaulting to some edge, which
    // would silently constrain against the wrong side of the part.
    return edgeEndsOf(base, suffix);
  }
  const l = asLine(geo, ref);
  return l ? { a: l.a, b: l.b } : null;
}
function asCircle(geo: Geo, id: EntityId): CircleEntity | null {
  const e = geo(id);
  return e instanceof CircleEntity ? e : null;
}
function asArc(geo: Geo, id: EntityId): ArcEntity | null {
  const e = geo(id);
  return e instanceof ArcEntity ? e : null;
}
function circularGeom(geo: Geo, id: EntityId): { center: Vec2; radius: number } | null {
  const c = asCircle(geo, id);
  if (c) return { center: c.center, radius: c.radius };
  const a = asArc(geo, id);
  if (a) return { center: a.center, radius: a.radius };
  return null;
}
/**
 * The two places a `center` constraint wants to be one: the middle of what moves,
 * and of what it is centred in. Each is a centre point, or halfway between two
 * points of a shape that has none, such as a slot or a part drawn as lines.
 * Null for one that can't be read.
 */
export function centerPoints(
  c: Constraint,
  read: (ref: PointRef) => Vec2 | null,
): { mover: Vec2 | null; ref: Vec2 | null } {
  const half = (p?: PointRef, q?: PointRef): Vec2 | null => {
    const a = p ? read(p) : null;
    if (!a || !q) return a;
    const b = read(q);
    return b && { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const [m, r, r2, m2] = c.points ?? [];
  return { mover: half(m, m2), ref: half(r, r2) };
}

/** How far the mover is from where it should be, along each axis asked for. */
export function centerGap(c: Constraint, mover: Vec2, ref: Vec2): number[] {
  const axis = c.params?.[0];
  const gap: number[] = [];
  if (axis !== 1) gap.push(mover.x - ref.x);
  if (axis !== 0) gap.push(mover.y - ref.y);
  return gap;
}

function readPoint(geo: Geo, ref: PointRef | undefined): Vec2 | null {
  if (!ref) return null;
  const e = geo(ref.entityId);
  if (!e) return null;
  try {
    return e.getPoint(ref.key);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Residuals

/** Equations for one constraint, each of which the solver drives to 0. */
export function constraintResiduals(c: Constraint, geo: Geo): number[] {
  switch (c.type) {
    case "coincident": {
      const a = readPoint(geo, c.points[0]);
      const b = readPoint(geo, c.points[1]);
      if (!a || !b) return [];
      return [a.x - b.x, a.y - b.y];
    }
    case "horizontal": {
      const l = lineGeom(geo, c.entities[0]);
      if (l) return [l.a.y - l.b.y];
      const [p, q] = readPair(geo, c.points);
      return p && q ? [p.y - q.y] : [];
    }
    case "vertical": {
      const l = lineGeom(geo, c.entities[0]);
      if (l) return [l.a.x - l.b.x];
      const [p, q] = readPair(geo, c.points);
      return p && q ? [p.x - q.x] : [];
    }
    case "parallel": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (!l1 || !l2) return [];
      // sin(angle between) = cross of unit directions
      return [cross(unitDir(l1), unitDir(l2))];
    }
    case "perpendicular": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (!l1 || !l2) return [];
      // cos(angle between) = dot of unit directions
      return [dot(unitDir(l1), unitDir(l2))];
    }
    case "equal": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (l1 && l2) return [lineLen(l1) - lineLen(l2)];
      const r1 = (asCircle(geo, c.entities[0]) ?? asArc(geo, c.entities[0]))?.radius;
      const r2 = (asCircle(geo, c.entities[1]) ?? asArc(geo, c.entities[1]))?.radius;
      if (r1 !== undefined && r2 !== undefined) return [r1 - r2];
      return [];
    }
    case "concentric": {
      const cen1 = (asCircle(geo, c.entities[0]) ?? asArc(geo, c.entities[0]))?.center;
      const cen2 = (asCircle(geo, c.entities[1]) ?? asArc(geo, c.entities[1]))?.center;
      if (!cen1 || !cen2) return [];
      return [cen1.x - cen2.x, cen1.y - cen2.y];
    }
    case "pointOnLine": {
      const p = readPoint(geo, c.points[0]);
      const l = lineGeom(geo, c.entities[0]);
      if (!p || !l) return [];
      return [signedLineDistance(l, p)];
    }
    case "tangent": {
      const l = lineGeom(geo, c.entities[0]) ?? lineGeom(geo, c.entities[1]);
      if (l) {
        const corner = tangentCorner(c, geo);
        if (corner) return [dot(sub(corner.end, corner.arc.center), unitDir(l))];
        const circ = asCircle(geo, c.entities[1]) ?? asCircle(geo, c.entities[0]);
        if (circ) return [Math.abs(signedLineDistance(l, circ.center)) - circ.radius];
        const arc = asArc(geo, c.entities[1]) ?? asArc(geo, c.entities[0]);
        if (arc) return [Math.abs(signedLineDistance(l, arc.center)) - arc.radius];
        return [];
      }
      // Circular–circular tangency: covers arc+arc, arc+circle, circle+circle.
      // Returns a signed residual so the solver gradient is well-defined everywhere.
      const g1 = circularGeom(geo, c.entities[0]);
      const g2 = circularGeom(geo, c.entities[1]);
      if (g1 && g2) return [circularTangencyResidual(g1, g2)];
      return [];
    }
    case "pointOnArc": {
      const p = readPoint(geo, c.points[0]);
      const arc = asArc(geo, c.entities[0]);
      if (!p || !arc) return [];
      const radialRes = len(sub(p, arc.center)) - arc.radius;
      const angle = Math.atan2(p.y - arc.center.y, p.x - arc.center.x);
      if (angleInArc(angle, arc.startAngle, arc.endAngle)) {
        // Still two equations: one fewer inside the sweep than outside moved every
        // later row up by one as the point crossed the arc's end, mid-solve, and
        // the solver stopped short there.
        return [radialRes, 0];
      }
      const clamped = clampAngleToArc(angle, arc.startAngle, arc.endAngle);
      const angularRes = arc.radius * arcAngleDiff(angle, clamped);
      return [radialRes, angularRes];
    }
    case "symmetric": {
      // points[0] and points[1] are symmetric about the infinite line of entities[0].
      const p = readPoint(geo, c.points[0]);
      const q = readPoint(geo, c.points[1]);
      const l = lineGeom(geo, c.entities[0]);
      if (!p || !q || !l) return [];
      // The midpoint of p and q must lie on the line, and p-q must be perpendicular to the line.
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const pq = sub(q, p);
      const ld = sub(l.b, l.a);
      const lLen = len(ld);
      if (lLen < 1e-9) return [];
      const lu = { x: ld.x / lLen, y: ld.y / lLen };
      return [
        signedLineDistance(l, m), // midpoint on the line
        dot(pq, lu), // p-q perpendicular to line
      ];
    }
    case "collinear": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (!l1 || !l2) return [];
      // Both endpoints of l2 lie on the infinite line of l1.
      return [signedLineDistance(l1, l2.a), signedLineDistance(l1, l2.b)];
    }
    case "midpoint": {
      const p = readPoint(geo, c.points[0]);
      if (!p) return [];
      if (c.entities.length > 0) {
        const l = lineGeom(geo, c.entities[0]);
        if (!l) return [];
        const m = { x: (l.a.x + l.b.x) / 2, y: (l.a.y + l.b.y) / 2 };
        return [p.x - m.x, p.y - m.y];
      }
      // Two-point variant: points[0] is the midpoint of points[1]–points[2].
      const a = readPoint(geo, c.points[1]);
      const b = readPoint(geo, c.points[2]);
      if (!a || !b) return [];
      return [p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2];
    }
    case "pointOnCircle": {
      const p = readPoint(geo, c.points[0]);
      const circ = asCircle(geo, c.entities[0]);
      if (!p || !circ) return [];
      return [len(sub(p, circ.center)) - circ.radius];
    }
    case "angle": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (!l1 || !l2) return [];
      const alpha = c.params?.[0] ?? 0;
      const u1 = unitDir(l1),
        u2 = unitDir(l2);
      // sin(θ − α) = 0  where θ is the signed angle from l1 to l2
      return [cross(u1, u2) * Math.cos(alpha) - dot(u1, u2) * Math.sin(alpha)];
    }
    case "fixedPoint": {
      const p = readPoint(geo, c.points[0]);
      if (!p || !c.params) return [];
      return [p.x - c.params[0], p.y - c.params[1]];
    }
    case "center": {
      // Directional: the mover's centre (points[0]) follows the reference's
      // centre (points[1]) on an axis. This LIVE residual is what the rank/DOF
      // check reads. The SOLVER instead evaluates it against a per-solve SNAPSHOT
      // of the reference (see solve()), so the reference is never pushed — only
      // the mover moves, and there's no drift when the mover is edited. The two
      // agree at convergence (the reference doesn't move during a solve).
      const { mover, ref } = centerPoints(c, (p) => readPoint(geo, p));
      return mover && ref ? centerGap(c, mover, ref) : [];
    }
    case "fixed":
      return []; // enforced by removing DOFs, not by an equation
    // A type this build does not know — a hand- or AI-authored file with a
    // typo, or one from a later RapidCAM. `c.type` is typed, so this is
    // unreachable from our own code; runtime data is under no such obligation.
    // Without it the switch fell off the end and returned `undefined`, and the
    // solver's `for (const v of constraintResiduals(...))` THREW on it — one
    // bad word in a file and the whole document stopped solving. Contributing
    // nothing is what a dangling point reference already does above.
    default:
      return [];
  }
}

/**
 * Every constraint type this build can turn into equations.
 *
 * A `Record<ConstraintType, true>` so a new member of the union that nobody
 * adds here is a COMPILE error rather than a file reporting its own
 * constraints as unreadable.
 */
const KNOWN_CONSTRAINT_TYPES: ReadonlySet<string> = new Set(
  Object.keys({
    coincident: true,
    horizontal: true,
    vertical: true,
    parallel: true,
    perpendicular: true,
    equal: true,
    concentric: true,
    pointOnLine: true,
    tangent: true,
    pointOnArc: true,
    pointOnCircle: true,
    symmetric: true,
    collinear: true,
    midpoint: true,
    angle: true,
    fixedPoint: true,
    center: true,
    fixed: true,
  } satisfies Record<ConstraintType, true>),
);

/** Constraint types in `list` this build cannot read, by name. */
export function unreadableConstraintTypes(list: readonly { type?: string }[]): string[] {
  const bad = new Set<string>();
  for (const c of list) if (!KNOWN_CONSTRAINT_TYPES.has(String(c.type))) bad.add(String(c.type));
  return [...bad].sort();
}

/**
 * The arc, and its end, of a tangent that names the corner it holds:
 * `points` = [the line's end, the arc's end], which a coincident keeps together.
 *
 * Where a line meets an arc's END, "the centre is one radius from the line" does
 * not hold the angle: the distance is r·cos(φ), flat at φ = 0, so a cap can swing
 * a long way before the equation notices. How far the radius to that corner is
 * from square is r·sin(φ), as steep there as it can be. A reader that ignores
 * `points` still gets ordinary tangency, which is true of the same shape.
 */
function tangentCorner(c: Constraint, geo: Geo): { arc: ArcEntity; end: Vec2 } | null {
  if (c.type !== "tangent" || c.points?.length !== 2) return null;
  const ref = c.points.find((p) => p.key === "start" || p.key === "end");
  const arc = ref && asArc(geo, ref.entityId);
  return arc && c.entities.includes(arc.id) ? { arc, end: arc.getPoint(ref.key) } : null;
}

/** Signed angle (radians, range −π..π) from l1's direction to l2's direction. */
export function measureAngleBetweenLines(l1: LineGeom, l2: LineGeom): number {
  const u1 = unitDir(l1),
    u2 = unitDir(l2);
  return Math.atan2(cross(u1, u2), dot(u1, u2));
}

/** Public resolver so callers (e.g. the constraint bar) can read a line ref's endpoints. */
export function resolveLineGeom(geo: Geo, ref: EntityId): LineGeom | null {
  return lineGeom(geo, ref);
}

function readPair(geo: Geo, pts: PointRef[]): [Vec2 | null, Vec2 | null] {
  return [pts[0] ? readPoint(geo, pts[0]) : null, pts[1] ? readPoint(geo, pts[1]) : null];
}
function unitDir(l: LineGeom): Vec2 {
  return normalize(sub(l.b, l.a));
}
function lineLen(l: LineGeom): number {
  return len(sub(l.b, l.a));
}
/** Signed perpendicular distance from point `p` to the infinite line through l.a,l.b. */
function signedLineDistance(l: LineGeom, p: Vec2): number {
  const d = sub(l.b, l.a);
  const L = len(d);
  if (L < 1e-9) return len(sub(p, l.a));
  return cross(d, sub(p, l.a)) / L;
}
/**
 * Signed tangency residual for two circular entities (arc or circle).
 * Picks external (d = r1+r2) or internal (d = |r1−r2|) based on which is closer
 * to the current geometry, returning a smooth signed value the solver can zero.
 */
function circularTangencyResidual(
  g1: { center: Vec2; radius: number },
  g2: { center: Vec2; radius: number },
): number {
  const d = len(sub(g1.center, g2.center));
  const ext = d - g1.radius - g2.radius;
  const int_ = d - Math.abs(g1.radius - g2.radius);
  return Math.abs(ext) <= Math.abs(int_) ? ext : int_;
}

/**
 * For a line↔arc tangent constraint, report whether the point where the line
 * actually touches the underlying circle falls OUTSIDE the arc's angular sweep.
 * The constraint is still mathematically valid (tangency is defined against the
 * full circle, as in most CAD kernels), but in that case the visible arc segment
 * won't physically touch the line — worth warning the user about. Returns false
 * for non-line/arc tangents (arc–arc, circle, etc.) where there's no single
 * unambiguous contact direction to check.
 */
export function tangentContactOutsideArcSweep(c: Constraint, geo: Geo): boolean {
  if (c.type !== "tangent" || tangentCorner(c, geo)) return false;
  const l = lineGeom(geo, c.entities[0]) ?? lineGeom(geo, c.entities[1]);
  const arc = asArc(geo, c.entities[0]) ?? asArc(geo, c.entities[1]);
  if (!l || !arc) return false;
  // Foot of perpendicular from the arc centre to the infinite line; the tangent
  // point lies on the ray from the centre through that foot.
  const dx = l.b.x - l.a.x,
    dy = l.b.y - l.a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 < 1e-12) return false;
  const t = ((arc.center.x - l.a.x) * dx + (arc.center.y - l.a.y) * dy) / L2;
  const footX = l.a.x + t * dx,
    footY = l.a.y + t * dy;
  const ang = Math.atan2(footY - arc.center.y, footX - arc.center.x);
  return !angleInArc(ang, arc.startAngle, arc.endAngle);
}

// ---------------------------------------------------------------------------
// Rendering helpers

/**
 * Human name per constraint type. One source of truth, shared by the constraint
 * bar's buttons and the design tree's rows, so a rename can't leave the two
 * disagreeing about what the same constraint is called.
 */
export const CONSTRAINT_LABELS: Record<ConstraintType, string> = {
  coincident: "Coincident",
  horizontal: "Horizontal",
  vertical: "Vertical",
  parallel: "Parallel",
  perpendicular: "Perpendicular",
  equal: "Equal",
  concentric: "Concentric",
  pointOnLine: "Point on line",
  tangent: "Tangent",
  pointOnArc: "Point on arc",
  pointOnCircle: "Point on circle",
  symmetric: "Symmetric",
  collinear: "Collinear",
  midpoint: "Midpoint",
  angle: "Lock angle",
  fixedPoint: "Fix point",
  center: "Follow centre",
  fixed: "Fix",
};

export const CONSTRAINT_GLYPH: Record<ConstraintType, string> = {
  coincident: "+",
  horizontal: "H",
  vertical: "V",
  parallel: "∥",
  perpendicular: "⟂",
  equal: "=",
  concentric: "◎",
  pointOnLine: "—",
  tangent: "T",
  pointOnArc: "⌒",
  pointOnCircle: "○",
  symmetric: "↔",
  collinear: "◀▶",
  midpoint: "M",
  angle: "∠",
  fixedPoint: "⊕",
  center: "⌖",
  fixed: "⚓",
};

/** World-space anchors near which to draw the constraint's glyph badges. */
export function constraintAnchors(c: Constraint, geo: Geo): Vec2[] {
  const anchors: Vec2[] = [];

  switch (c.type) {
    case "coincident": {
      const pt = c.points[0] ? readPoint(geo, c.points[0]) : null;
      if (pt) anchors.push({ ...pt });
      break;
    }
    case "symmetric": {
      const p = readPoint(geo, c.points[0]);
      const q = readPoint(geo, c.points[1]);
      if (p && q) anchors.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
      break;
    }
    case "pointOnLine": {
      const p = readPoint(geo, c.points[0]);
      if (p) anchors.push({ ...p });
      const l = lineGeom(geo, c.entities[0]);
      if (l) anchors.push(mid(l.a, l.b));
      break;
    }
    case "pointOnArc": {
      const p = readPoint(geo, c.points[0]);
      if (p) anchors.push({ ...p });
      const arc = asArc(geo, c.entities[0]);
      if (arc) {
        let end = arc.endAngle;
        if (end < arc.startAngle) end += 2 * Math.PI;
        const midAngle = (arc.startAngle + end) / 2;
        anchors.push({
          x: arc.center.x + arc.radius * Math.cos(midAngle),
          y: arc.center.y + arc.radius * Math.sin(midAngle),
        });
      }
      break;
    }
    case "pointOnCircle": {
      const p = readPoint(geo, c.points[0]);
      if (p) anchors.push({ ...p });
      const circ = asCircle(geo, c.entities[0]);
      if (circ) {
        // Anchor at the point on the circle nearest to the constrained point
        if (p) {
          const dx = p.x - circ.center.x,
            dy = p.y - circ.center.y;
          const len = Math.hypot(dx, dy) || 1;
          anchors.push({
            x: circ.center.x + (dx / len) * circ.radius,
            y: circ.center.y + (dy / len) * circ.radius,
          });
        } else {
          anchors.push({ x: circ.center.x, y: circ.center.y + circ.radius });
        }
      }
      break;
    }
    case "center": {
      const { mover } = centerPoints(c, (p) => readPoint(geo, p));
      if (mover) anchors.push({ ...mover });
      break;
    }
    case "midpoint":
    case "fixedPoint": {
      const p = readPoint(geo, c.points[0]);
      if (p) anchors.push({ ...p });
      break;
    }
    case "horizontal":
    case "vertical": {
      const l = lineGeom(geo, c.entities[0]);
      if (l) {
        anchors.push(mid(l.a, l.b));
      } else {
        const p1 = readPoint(geo, c.points[0]);
        const p2 = readPoint(geo, c.points[1]);
        if (p1) anchors.push({ ...p1 });
        if (p2) anchors.push({ ...p2 });
      }
      break;
    }
    case "parallel":
    case "equal":
    case "collinear":
    case "tangent":
    case "angle": {
      const corner = tangentCorner(c, geo);
      if (corner) {
        // One badge beside its corner. A slot has four of these, and the usual
        // pair each would pile them on the two centres.
        const { arc, end } = corner;
        anchors.push({
          x: end.x * 0.7 + arc.center.x * 0.3,
          y: end.y * 0.7 + arc.center.y * 0.3,
        });
        break;
      }
      for (const eid of c.entities) {
        const lg = lineGeom(geo, eid);
        if (lg) {
          anchors.push(mid(lg.a, lg.b));
          continue;
        }
        const e = geo(eid);
        if (e instanceof CircleEntity) anchors.push({ ...e.center });
        else if (e instanceof ArcEntity) anchors.push({ ...e.center });
      }
      break;
    }
    case "concentric": {
      for (const eid of c.entities) {
        const circ = asCircle(geo, eid) ?? asArc(geo, eid);
        if (circ) anchors.push({ ...circ.center });
      }
      break;
    }
    case "perpendicular": {
      const l1 = lineGeom(geo, c.entities[0]);
      const l2 = lineGeom(geo, c.entities[1]);
      if (l1 && l2) {
        // Find closest endpoint to the other line to approximate the corner
        const cornerOnL1 =
          Math.abs(signedLineDistance(l2, l1.a)) < Math.abs(signedLineDistance(l2, l1.b))
            ? l1.a
            : l1.b;
        const cornerOnL2 =
          Math.abs(signedLineDistance(l1, l2.a)) < Math.abs(signedLineDistance(l1, l2.b))
            ? l2.a
            : l2.b;

        // Push slightly away from the exact endpoint towards the midpoint so it's not right on top of a point constraint
        const m1 = mid(l1.a, l1.b);
        const m2 = mid(l2.a, l2.b);
        anchors.push({ x: cornerOnL1.x * 0.8 + m1.x * 0.2, y: cornerOnL1.y * 0.8 + m1.y * 0.2 });
        anchors.push({ x: cornerOnL2.x * 0.8 + m2.x * 0.2, y: cornerOnL2.y * 0.8 + m2.y * 0.2 });
      }
      break;
    }
    case "fixed": {
      for (const eid of c.entities) {
        const e = geo(eid);
        if (e) {
          const b = e.bounds();
          anchors.push({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 });
        }
      }
      break;
    }
  }

  return anchors;
}

/**
 * Seed mover points of newly created constraints onto their target references
 * before solving so that the solver starts with a satisfied equation and
 * reference geometry doesn't drift or distort.
 */
export function seedConstraintPoints(doc: CADDocument, constraints: Constraint[]): void {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const geo: Geo = (id) => byId.get(id);

  for (const c of constraints) {
    if (c.type === "pointOnLine" && c.points.length > 0 && c.entities.length > 0) {
      const p = readPoint(geo, c.points[0]);
      const l = lineGeom(geo, c.entities[0]);
      if (p && l) {
        const dir = sub(l.b, l.a);
        const lenSq = dot(dir, dir);
        if (lenSq > 1e-12) {
          const t = Math.max(0, Math.min(1, dot(sub(p, l.a), dir) / lenSq));
          const proj = add(l.a, scale(dir, t));
          const ent = byId.get(c.points[0].entityId);
          if (ent) ent.setPoint(c.points[0].key, proj);
        }
      }
    } else if (c.type === "midpoint") {
      if (c.points.length === 1 && c.entities.length === 1) {
        const l = lineGeom(geo, c.entities[0]);
        if (l) {
          const m = mid(l.a, l.b);
          const ent = byId.get(c.points[0].entityId);
          if (ent) ent.setPoint(c.points[0].key, m);
        }
      } else if (c.points.length === 3) {
        const p1 = readPoint(geo, c.points[1]);
        const p2 = readPoint(geo, c.points[2]);
        if (p1 && p2) {
          const m = mid(p1, p2);
          const ent = byId.get(c.points[0].entityId);
          if (ent) ent.setPoint(c.points[0].key, m);
        }
      }
    } else if (c.type === "coincident" && c.points.length === 2) {
      const p2 = readPoint(geo, c.points[1]);
      if (p2) {
        const ent = byId.get(c.points[0].entityId);
        if (ent) ent.setPoint(c.points[0].key, p2);
      }
    } else if (c.type === "pointOnCircle" && c.points.length > 0 && c.entities.length > 0) {
      const p = readPoint(geo, c.points[0]);
      const circ = asCircle(geo, c.entities[0]);
      if (p && circ) {
        const v = sub(p, circ.center);
        const d = len(v);
        const dir = d > 1e-9 ? scale(v, 1 / d) : { x: 1, y: 0 };
        const proj = add(circ.center, scale(dir, circ.radius));
        const ent = byId.get(c.points[0].entityId);
        if (ent) ent.setPoint(c.points[0].key, proj);
      }
    }
  }
}
