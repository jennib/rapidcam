/**
 * Trim tool: click the portion of an entity you want removed; it snaps to the
 * nearest intersections with other entities and snips that segment away.
 *
 * Hover shows a preview (accent-coloured) of the piece that would be removed.
 * Click applies the trim.
 *
 * Lines:
 *   • Click is before all intersections  → shorten from endpoint a
 *   • Click is after  all intersections  → shorten from endpoint b
 *   • Click is between two intersections → split the line, removing the middle piece
 * Circles: removing the clicked span between two intersections converts the
 *   circle into an arc covering the rest.
 * Arcs: shortened from either end, or split into two arcs, like lines.
 * Polylines: shortened, split in two, or (when closed) opened up, walking the
 *   path to the nearest intersections.
 * Rectangles: converted to an equivalent closed polyline, then trimmed.
 * Beziers: shortened from either end or split in two via exact de Casteljau
 *   subdivision; intersection parameters are bracketed on a sampled polyline
 *   and refined by bisection on the true curve.
 * Entities with no intersections at all are erased whole (standard CAD trim
 *   behaviour — the hover preview highlights the entire entity).
 *
 * Everything acts as cutting geometry for everything else; beziers are
 * flattened for intersection purposes when they act as cutters.
 */

import {
  angleInArc,
  circleCircleIntersect,
  closestPointOnSegment,
  distToArc,
  distToCircle,
  distToSegment,
  evalBezier,
  flattenBezier,
  segCircleIntersect,
  segSegIntersect,
  splitBezier,
  TAU,
} from "../core/geom";
import { dist, type Vec2 } from "../core/vec2";
import { t, tPlural } from "../i18n";
import type { CADDocument } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  type EntityId,
  LineEntity,
  PointEntity,
  PolyBezierEntity,
  PolylineEntity,
  RectEntity,
  TextEntity,
  carryPartTags,
} from "../model/entities";
import {
  type BezierNode,
  closestOnChain,
  freshNodeId,
  insertNodeAt,
  parseNodeKey,
} from "../model/polyBezier";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

const HIT_PX = 12;
const EPS = 1e-9;
const EPS_ANG = 1e-7;
const EPS_LEN = 1e-6;
const BEZ_TOL = 0.05;

const normAngle = (a: number): number => ((a % TAU) + TAU) % TAU;
const angleOf = (p: Vec2, c: Vec2): number => Math.atan2(p.y - c.y, p.x - c.x);

interface Seg {
  a: Vec2;
  b: Vec2;
}

/**
 * The boundary of a PATH-shaped entity: its outline, and whether it closes.
 *
 * Four types answer to this — polyline, rectangle, ellipse and polybezier —
 * and from here on Trim treats them identically, which is why they share one
 * `Hit` kind. Everything type-specific about them ends at this function.
 *
 * `outlinePoints()` rather than the vertex or corner list, for every one of
 * them. That was already the choice `hit` made for a rectangle, with the reason
 * written out: a shaped rectangle is bounded by its corner ARCS, and presenting
 * the square corner let a rounded or coved rectangle cut at a corner it does
 * not have. The polyline branch here used to read raw `points` and so carried
 * exactly that bug for a polyline with corner radii — cutting against sharp
 * corners while the trim itself followed the rounds. An unshaped polyline or
 * rectangle yields exactly its vertices, so the plain case is unchanged.
 */
function pathOf(ent: Entity): { points: Vec2[]; closed: boolean } | null {
  if (ent instanceof PolylineEntity) return { points: ent.outlinePoints(), closed: ent.closed };
  if (ent instanceof RectEntity) return { points: ent.outlinePoints(), closed: true };
  if (ent instanceof EllipseEntity) return { points: ent.outlinePoints(), closed: true };
  if (ent instanceof PolyBezierEntity) return { points: ent.outlinePoints(), closed: ent.closed };
  return null;
}

/**
 * An entity as straight segments for intersection purposes. Exact for lines;
 * every path type comes through {@link pathOf}; beziers are flattened.
 * Circles/arcs are handled exactly by the callers and return [] here.
 *
 * An entity this does not know is INVISIBLE to the tool, not refused by it —
 * the hit loop skips an empty list — so a new entity type silently stops being
 * trimmable, and stops working as a cutting edge for anything else. That is how
 * `ellipse` and `polybezier` both shipped unreachable (#259).
 * `test/trimExtendCoverage.test.ts` drives every member of the union through
 * here so the next one cannot do the same.
 */
function entitySegments(ent: Entity): Seg[] {
  if (ent instanceof LineEntity) return [{ a: ent.a, b: ent.b }];
  const path = pathOf(ent);
  if (path) {
    const { points: pts, closed } = path;
    const m = closed ? pts.length : pts.length - 1;
    const segs: Seg[] = [];
    for (let i = 0; i < m; i++) segs.push({ a: pts[i], b: pts[(i + 1) % pts.length] });
    return segs;
  }
  if (ent instanceof BezierEntity) {
    const pts = flattenBezier(ent.p0, ent.p1, ent.p2, ent.p3, BEZ_TOL);
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < pts.length; i++) segs.push({ a: pts[i], b: pts[i + 1] });
    return segs;
  }
  return [];
}

/** Points where `cutter` crosses the full circle (center, r). */
function circleCutterPoints(center: Vec2, r: number, cutter: Entity): Vec2[] {
  if (cutter instanceof CircleEntity)
    return circleCircleIntersect(center, r, cutter.center, cutter.radius);
  if (cutter instanceof ArcEntity)
    return circleCircleIntersect(center, r, cutter.center, cutter.radius).filter((p) =>
      angleInArc(angleOf(p, cutter.center), cutter.startAngle, cutter.endAngle),
    );
  const pts: Vec2[] = [];
  for (const s of entitySegments(cutter))
    for (const h of segCircleIntersect(s.a, s.b, center, r)) pts.push(h.point);
  return pts;
}

/** Points (with param t) where `cutter` crosses segment a→b. */
function segCutterHits(a: Vec2, b: Vec2, cutter: Entity): { point: Vec2; t: number }[] {
  if (cutter instanceof CircleEntity)
    return segCircleIntersect(a, b, cutter.center, cutter.radius).map((h) => ({
      point: h.point,
      t: h.t,
    }));
  if (cutter instanceof ArcEntity)
    return segCircleIntersect(a, b, cutter.center, cutter.radius)
      .filter((h) => angleInArc(h.theta, cutter.startAngle, cutter.endAngle))
      .map((h) => ({ point: h.point, t: h.t }));
  const hits: { point: Vec2; t: number }[] = [];
  for (const s of entitySegments(cutter)) {
    const ix = segSegIntersect(a, b, s.a, s.b);
    if (ix) hits.push({ point: ix.point, t: ix.ta });
  }
  return hits;
}

// --- line target -----------------------------------------------------------

interface LineIx {
  point: Vec2;
  t: number;
}

function lineIntersections(line: LineEntity, doc: CADDocument): LineIx[] {
  const result: LineIx[] = [];
  for (const ent of doc.entities) {
    if (ent.id === line.id || ent.isConstruction) continue;
    for (const h of segCutterHits(line.a, line.b, ent)) result.push({ point: h.point, t: h.t });
  }
  // Only intersections that fall strictly inside the clicked line (not at endpoints).
  const inside = result.filter((x) => x.t > EPS && x.t < 1 - EPS).sort((a, b) => a.t - b.t);
  // Deduplicate overlapping intersections.
  return inside.filter((x, i) => i === 0 || x.t - inside[i - 1].t > EPS);
}

/** Work out which segment of `line` the given parameter falls in and return its endpoints. */
function segmentAt(line: LineEntity, clickT: number, ixs: LineIx[]): { a: Vec2; b: Vec2 } {
  const lo = ixs.filter((x) => x.t <= clickT);
  const hi = ixs.filter((x) => x.t > clickT);
  return {
    a: lo.length ? lo[lo.length - 1].point : line.a,
    b: hi.length ? hi[0].point : line.b,
  };
}

function removeCoincidentAt(doc: CADDocument, entityId: string, key: string): void {
  const here = (p: { entityId: string; key: string }) => p.entityId === entityId && p.key === key;
  doc.constraints = doc.constraints.filter((c) => c.type !== "coincident" || !c.points.some(here));
  // One that held a tangent at this corner is an ordinary tangent now.
  for (const c of doc.constraints) if (c.type === "tangent" && c.points.some(here)) c.points = [];
}

function applyLineTrim(line: LineEntity, clickT: number, ixs: LineIx[], doc: CADDocument): void {
  const loIxs = ixs.filter((x) => x.t <= clickT);
  const hiIxs = ixs.filter((x) => x.t > clickT);
  const P1 = loIxs.length ? loIxs[loIxs.length - 1].point : null;
  const P2 = hiIxs.length ? hiIxs[0].point : null;

  if (!P1 && P2) {
    // Trim from endpoint a → move a to P2.
    line.a = { ...P2 };
    removeCoincidentAt(doc, line.id, "a");
  } else if (P1 && !P2) {
    // Trim from endpoint b → move b to P1.
    line.b = { ...P1 };
    removeCoincidentAt(doc, line.id, "b");
  } else if (P1 && P2) {
    // Split: keep a→P1 as the original entity, add a new entity P2→b.
    const oldB = { ...line.b };

    // Remap anchors at endpoint b to the new entity.
    const line2 = new LineEntity({ ...P2 }, oldB);
    line2.isConstruction = line.isConstruction;
    line2.layerId = line.layerId;
    carryPartTags(line, line2);

    // BOTH collections, which this used to get half right: it remapped
    // constraints and left dimensions behind. A dimension does not go dangling
    // when that happens — `b` still resolves, on the stub the original line has
    // become — so it silently starts measuring something else. A 40mm width
    // across a line split at 15 quietly read 15, and a DRIVING one would then
    // have hauled the geometry to a value the user never asked for. Worse than
    // a prune, because nothing looks wrong.
    for (const refs of [
      ...doc.constraints.map((c) => c.points),
      ...doc.dimensions.map((d) => d.points),
    ]) {
      for (const p of refs ?? []) {
        if (p.entityId === line.id && p.key === "b") p.entityId = line2.id;
      }
    }
    // Remove body constraints on the original line (parallel, equal, collinear, etc.).
    doc.constraints = doc.constraints.filter((c) => !c.entities?.includes(line.id));

    line.b = { ...P1 };
    doc.addPiece(line2);
  }
}

// --- circle target ---------------------------------------------------------

/** Intersection angles (normalized to [0, 2π)) where other entities cross the circle. */
function circleIntersections(circle: CircleEntity, doc: CADDocument): number[] {
  const thetas: number[] = [];
  for (const ent of doc.entities) {
    if (ent.id === circle.id || ent.isConstruction) continue;
    for (const p of circleCutterPoints(circle.center, circle.radius, ent))
      thetas.push(normAngle(angleOf(p, circle.center)));
  }
  thetas.sort((a, b) => a - b);
  // Deduplicate, including the cyclic wrap between last and first.
  const out = thetas.filter((t, i) => i === 0 || t - thetas[i - 1] > EPS_ANG);
  if (out.length > 1 && out[0] + TAU - out[out.length - 1] < EPS_ANG) out.pop();
  return out;
}

/** The CCW span (start→end) of the circle containing the click, bounded by intersections. */
function circleRemovedSpan(clickTheta: number, thetas: number[]): { start: number; end: number } {
  let i = thetas.findIndex((t) => t > clickTheta);
  if (i < 0) i = 0; // click is past the last intersection → wraps around to the first
  return {
    start: thetas[(i - 1 + thetas.length) % thetas.length],
    end: thetas[i],
  };
}

/**
 * Move every reference from a shape being replaced onto what replaces it.
 *
 * Trim is the last of the operations that REPLACE geometry rather than edit it
 * (explode and join were the others), and all three lost their anchors the same
 * way: `doc.remove` prunes references to an id that is no longer in
 * `doc.entities`, which is right for a DELETE and wrong for a swap where the
 * geometry is still on screen.
 *
 * Two kinds of reference, because dimensions use both. A radius or diameter
 * dimension names its subject in `entities`; a linear one names points. Whole-
 * entity refs move wholesale — an arc cut from a circle has that circle's
 * centre and radius, so a radius dimension on it still measures the same thing.
 * Point refs move to whichever new piece has a point in the same place, the
 * same rule `joinCommand` uses and for the same reason: the pieces are rebuilt,
 * so there is no index to carry across, only a position.
 *
 * MUST be called after the replacements are in `doc.entities` and before the
 * original leaves it. Both halves are load-bearing, and getting either wrong
 * leaves this silently inert rather than failing.
 */
function repointOnto(doc: CADDocument, oldId: EntityId, pieces: Entity[]): void {
  const TOL = 1e-6;
  const pointAt = (p: Vec2): { entityId: EntityId; key: string } | null => {
    for (const e of pieces) {
      for (const dp of e.pickablePoints()) {
        if (dist(dp.pos, p) < TOL) return { entityId: e.id, key: dp.key };
      }
    }
    return null;
  };
  const movePoints = (refs: { entityId: EntityId; key: string }[] | undefined): void => {
    for (const ref of refs ?? []) {
      if (ref.entityId !== oldId) continue;
      const src = doc.entities.find((e) => e.id === oldId);
      if (!src) continue;
      let pos: Vec2;
      try {
        pos = src.getPoint(ref.key);
      } catch {
        continue;
      }
      const to = pointAt(pos);
      if (!to) continue;
      ref.entityId = to.entityId;
      ref.key = to.key;
    }
  };
  // A whole-entity reference can only follow when the swap is one-for-one;
  // split into pieces there is no single successor to name.
  const soleHeir = pieces.length === 1 ? pieces[0].id : null;
  const moveEntities = (ids: EntityId[] | undefined): void => {
    if (!soleHeir || !ids) return;
    for (let i = 0; i < ids.length; i++) if (ids[i] === oldId) ids[i] = soleHeir;
  };
  for (const d of doc.dimensions) {
    movePoints(d.points);
    moveEntities(d.entities);
  }
  for (const c of doc.constraints) {
    movePoints(c.points);
    moveEntities(c.entities);
  }
}

function applyCircleTrim(
  circle: CircleEntity,
  clickTheta: number,
  thetas: number[],
  doc: CADDocument,
): void {
  const { start, end } = circleRemovedSpan(clickTheta, thetas);
  // Keep the complement of the removed span as an arc.
  const arc = new ArcEntity(circle.center, circle.radius, end, start);
  arc.isConstruction = circle.isConstruction;
  arc.layerId = circle.layerId;
  carryPartTags(circle, arc);
  // Add, repoint, then remove — see repointOnto. The arc has the circle's
  // centre and radius, so a radius dimension on it still measures the same arc.
  doc.addPiece(arc);
  repointOnto(doc, circle.id, [arc]);
  doc.remove(circle);
}

// --- arc target ------------------------------------------------------------

interface ArcIx {
  off: number;
  theta: number;
} // off = CCW offset from startAngle

function arcIntersections(arc: ArcEntity, doc: CADDocument): ArcIx[] {
  const span = normAngle(arc.endAngle - arc.startAngle);
  const result: ArcIx[] = [];
  for (const ent of doc.entities) {
    if (ent.id === arc.id || ent.isConstruction) continue;
    for (const p of circleCutterPoints(arc.center, arc.radius, ent)) {
      const theta = angleOf(p, arc.center);
      const off = normAngle(theta - arc.startAngle);
      // Only intersections strictly inside the arc span (not at endpoints).
      if (off > EPS_ANG && off < span - EPS_ANG) result.push({ off, theta });
    }
  }
  result.sort((a, b) => a.off - b.off);
  return result.filter((x, i) => i === 0 || x.off - result[i - 1].off > EPS_ANG);
}

function applyArcTrim(arc: ArcEntity, clickOff: number, ixs: ArcIx[], doc: CADDocument): void {
  const loIxs = ixs.filter((x) => x.off <= clickOff);
  const hiIxs = ixs.filter((x) => x.off > clickOff);
  const P1 = loIxs.length ? loIxs[loIxs.length - 1] : null;
  const P2 = hiIxs.length ? hiIxs[0] : null;

  if (!P1 && P2) {
    // Trim from the start endpoint → advance startAngle to P2.
    arc.startAngle = P2.theta;
    removeCoincidentAt(doc, arc.id, "start");
  } else if (P1 && !P2) {
    // Trim from the end endpoint → pull endAngle back to P1.
    arc.endAngle = P1.theta;
    removeCoincidentAt(doc, arc.id, "end");
  } else if (P1 && P2) {
    // Split: keep start→P1 as the original entity, add a new arc P2→end.
    const arc2 = new ArcEntity(arc.center, arc.radius, P2.theta, arc.endAngle);
    arc2.isConstruction = arc.isConstruction;
    arc2.layerId = arc.layerId;
    carryPartTags(arc, arc2);

    // Remap what is anchored at the end point to the new entity: constraints and
    // dimensions, as for a line.
    for (const c of [...doc.constraints, ...doc.dimensions]) {
      for (const p of c.points ?? []) {
        if (p.entityId === arc.id && p.key === "end") p.entityId = arc2.id;
      }
    }
    // Remove body constraints on the original arc (tangent, equal, etc.).
    doc.constraints = doc.constraints.filter((c) => !c.entities?.includes(arc.id));

    arc.endAngle = P1.theta;
    doc.addPiece(arc2);
  }
}

// --- polyline target ---------------------------------------------------------

/** Cumulative arc length at each vertex; cum.length = segment count + 1. */
function pathCum(points: Vec2[], closed: boolean): number[] {
  const cum = [0];
  const m = closed ? points.length : points.length - 1;
  for (let i = 0; i < m; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    cum.push(cum[i] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  return cum;
}

function segIndexAt(cum: number[], s: number): number {
  let k = 0;
  while (k < cum.length - 2 && s >= cum[k + 1]) k++;
  return k;
}

function pointAtS(points: Vec2[], cum: number[], s: number): Vec2 {
  const k = segIndexAt(cum, s);
  const a = points[k],
    b = points[(k + 1) % points.length];
  const len = cum[k + 1] - cum[k];
  const t = len > EPS ? (s - cum[k]) / len : 0;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** Arc-length positions where other entities cross the polyline path. */
function polylinePathIntersections(
  points: Vec2[],
  closed: boolean,
  selfId: string,
  doc: CADDocument,
): number[] {
  const cum = pathCum(points, closed);
  const total = cum[cum.length - 1];
  const m = cum.length - 1;
  const out: number[] = [];
  for (const ent of doc.entities) {
    if (ent.id === selfId || ent.isConstruction) continue;
    for (let i = 0; i < m; i++) {
      const a = points[i],
        b = points[(i + 1) % points.length];
      for (const h of segCutterHits(a, b, ent)) out.push(cum[i] + h.t * (cum[i + 1] - cum[i]));
    }
  }
  let vals = out;
  if (!closed) vals = vals.filter((s) => s > EPS_LEN && s < total - EPS_LEN);
  vals.sort((x, y) => x - y);
  const dedup = vals.filter((s, i) => i === 0 || s - vals[i - 1] > EPS_LEN);
  if (closed && dedup.length > 1 && dedup[0] + total - dedup[dedup.length - 1] < EPS_LEN)
    dedup.pop();
  return dedup;
}

/** Walk the closed path CCW from sFrom to sTo, collecting passed vertices. */
function walkClosed(points: Vec2[], cum: number[], sFrom: number, sTo: number): Vec2[] {
  const n = points.length;
  const kFrom = segIndexAt(cum, sFrom);
  const kTo = segIndexAt(cum, sTo);
  const out = [pointAtS(points, cum, sFrom)];
  if (kFrom === kTo && sTo > sFrom) {
    out.push(pointAtS(points, cum, sTo));
    return out;
  }
  let idx = (kFrom + 1) % n;
  for (let guard = 0; guard <= n; guard++) {
    out.push({ ...points[idx] });
    if (idx === kTo) break;
    idx = (idx + 1) % n;
  }
  out.push(pointAtS(points, cum, sTo));
  return out;
}

/** The piece of an open path between sFrom and sTo (inclusive of passed vertices). */
function openPiece(points: Vec2[], cum: number[], sFrom: number, sTo: number): Vec2[] {
  const kFrom = segIndexAt(cum, sFrom);
  const kTo = segIndexAt(cum, sTo);
  return [
    pointAtS(points, cum, sFrom),
    ...points.slice(kFrom + 1, kTo + 1).map((p) => ({ ...p })),
    pointAtS(points, cum, sTo),
  ];
}

/** Drop consecutive duplicate vertices (within EPS_LEN). */
function cleanPath(pts: Vec2[]): Vec2[] {
  return pts.filter(
    (p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > EPS_LEN,
  );
}

interface PolyHit {
  points: Vec2[];
  closed: boolean;
  sClick: number;
  crossings: number[];
}

function polylineRemovedPiece(h: PolyHit): Vec2[] {
  const cum = pathCum(h.points, h.closed);
  const total = cum[cum.length - 1];
  if (h.closed) {
    const { start, end } = circleRemovedSpan(h.sClick, h.crossings); // same cyclic logic, s for θ
    return cleanPath(walkClosed(h.points, cum, start, end));
  }
  const lo = [...h.crossings].reverse().find((s) => s <= h.sClick);
  const hi = h.crossings.find((s) => s > h.sClick);
  return cleanPath(openPiece(h.points, cum, lo ?? 0, hi ?? total));
}

function applyPolylineTrim(target: Entity, h: PolyHit, doc: CADDocument): void {
  const cum = pathCum(h.points, h.closed);
  const total = cum[cum.length - 1];
  const mk = (pts: Vec2[]): PolylineEntity | LineEntity | null => {
    const clean = cleanPath(pts);
    if (clean.length < 2) return null;
    const e =
      clean.length === 2 ? new LineEntity(clean[0], clean[1]) : new PolylineEntity(clean, false);
    e.isConstruction = target.isConstruction;
    e.layerId = target.layerId;
    carryPartTags(target, e);
    return e;
  };

  const pieces: (PolylineEntity | LineEntity)[] = [];
  if (h.closed) {
    const { start, end } = circleRemovedSpan(h.sClick, h.crossings);
    const kept = mk(walkClosed(h.points, cum, end, start));
    if (kept) pieces.push(kept);
  } else {
    const lo = [...h.crossings].reverse().find((s) => s <= h.sClick);
    const hi = h.crossings.find((s) => s > h.sClick);
    if (lo !== undefined) {
      const p = mk(openPiece(h.points, cum, 0, lo));
      if (p) pieces.push(p);
    }
    if (hi !== undefined) {
      const p = mk(openPiece(h.points, cum, hi, total));
      if (p) pieces.push(p);
    }
  }
  for (const p of pieces) doc.addPiece(p);
  repointOnto(doc, target.id, pieces);
  doc.remove(target);
}

// --- bezier target -----------------------------------------------------------

const BEZ_SAMPLES = 64;
const EPS_T = 1e-4;

/** Sub-curve of a cubic over [t1, t2] as exact control points. */
function bezierSubCurve(b: BezierEntity, t1: number, t2: number): [Vec2, Vec2, Vec2, Vec2] {
  const { right } = splitBezier(b.p0, b.p1, b.p2, b.p3, t1);
  const tr = t1 >= 1 - EPS ? 1 : (t2 - t1) / (1 - t1);
  return splitBezier(right[0], right[1], right[2], right[3], tr).left;
}

/**
 * Curve parameters where other entities cross the bezier: sign changes of a
 * cutter-side function are bracketed on a sampled grid, then refined by
 * bisection on the exact curve.
 */
/**
 * Where one cubic crosses everything else in the document, as parameters in
 * (0,1).
 *
 * Takes control points and the id to ignore rather than an entity, so a chain
 * can ask the same question of each of its segments while still excluding
 * ITSELF — a chain passed segment by segment would otherwise find its own
 * neighbours and cut at every knot.
 */
function cubicIntersections(
  c0: Vec2,
  c1: Vec2,
  c2: Vec2,
  c3: Vec2,
  selfId: string,
  doc: CADDocument,
): number[] {
  const B = (t: number) => evalBezier(c0, c1, c2, c3, t);
  const N = BEZ_SAMPLES;
  const samples: Vec2[] = Array.from({ length: N + 1 }, (_, i) => B(i / N));

  const bisect = (g: (t: number) => number, lo: number, hi: number): number => {
    let glo = g(lo);
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const gm = g(mid);
      if (gm < 0 === glo < 0) {
        lo = mid;
        glo = gm;
      } else hi = mid;
    }
    return (lo + hi) / 2;
  };

  const ts: number[] = [];
  const collect = (g: (p: Vec2) => number, accept: (t: number) => boolean) => {
    for (let i = 0; i < N; i++) {
      const ga = g(samples[i]),
        gb = g(samples[i + 1]);
      if (ga < 0 === gb < 0) continue;
      const t = bisect((tt) => g(B(tt)), i / N, (i + 1) / N);
      if (accept(t)) ts.push(t);
    }
  };

  for (const ent of doc.entities) {
    if (ent.id === selfId || ent.isConstruction) continue;
    if (ent instanceof CircleEntity || ent instanceof ArcEntity) {
      const { center, radius } = ent;
      collect(
        (p) => Math.hypot(p.x - center.x, p.y - center.y) - radius,
        (t) =>
          !(ent instanceof ArcEntity) ||
          angleInArc(angleOf(B(t), center), ent.startAngle, ent.endAngle),
      );
      continue;
    }
    for (const s of entitySegments(ent)) {
      const dx = s.b.x - s.a.x,
        dy = s.b.y - s.a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-20) continue;
      collect(
        (p) => dx * (p.y - s.a.y) - dy * (p.x - s.a.x), // signed side of the cutter's line
        (t) => {
          const p = B(t);
          const u = ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / len2;
          return u >= -EPS && u <= 1 + EPS; // crossing lies within the cutter segment
        },
      );
    }
  }

  const inside = ts.filter((t) => t > EPS_T && t < 1 - EPS_T).sort((a, b) => a - b);
  return inside.filter((t, i) => i === 0 || t - inside[i - 1] > EPS_T);
}

/**
 * Trimming a CHAIN, keeping it a chain (#261).
 *
 * A chain position is one number: `segment + t`, so the whole curve runs
 * 0 — segmentCount and the crossings sort like any other parameter. Every
 * function below speaks that unit.
 *
 * The cut itself reuses `insertNodeAt`, which splits a segment by de Casteljau
 * and provably does not move the curve. So a trim is: put real nodes at the cut
 * points, then SLICE the node list. Nothing here re-derives a split, which is
 * the part that would otherwise drift from the node commands' version of it.
 */
function chainIntersections(pb: PolyBezierEntity, doc: CADDocument): number[] {
  const out: number[] = [];
  for (let i = 0; i < pb.segmentCount(); i++) {
    const s = pb.segment(i);
    if (!s) continue;
    for (const tt of cubicIntersections(s[0], s[1], s[2], s[3], pb.id, doc)) out.push(i + tt);
  }
  // Crossings AT a knot, which the per-segment search cannot see.
  //
  // `cubicIntersections` keeps only t strictly inside (0,1), which is right for
  // a lone bezier — a crossing at its endpoint has nothing beyond it to remove.
  // On a chain an interior knot has curve on both sides, so a cutter through one
  // is a perfectly good place to cut, and dropping it made Trim ERASE the whole
  // curve instead. Knots are exactly where this happens: you draw a curve
  // through a point, then trim against a line through the same point.
  const first = pb.closed ? 0 : 1;
  const last = pb.closed ? pb.nodes.length - 1 : pb.nodes.length - 2;
  for (let i = first; i <= last; i++) {
    if (touchesSomething(pb.nodes[i].pos, pb.id, doc)) out.push(i);
  }
  const sorted = out.sort((a, b) => a - b);
  return sorted.filter((u, i) => i === 0 || u - sorted[i - 1] > EPS_T);
}

/** Does any other entity pass through `p`? Used for a crossing at a knot. */
function touchesSomething(p: Vec2, selfId: string, doc: CADDocument): boolean {
  for (const ent of doc.entities) {
    if (ent.id === selfId || ent.isConstruction) continue;
    if (ent instanceof TextEntity || ent instanceof PointEntity) continue;
    if (ent instanceof CircleEntity) {
      if (Math.abs(distToCircle(p, ent.center, ent.radius)) < EPS_LEN) return true;
      continue;
    }
    if (ent instanceof ArcEntity) {
      if (distToArc(p, ent.center, ent.radius, ent.startAngle, ent.endAngle) < EPS_LEN) return true;
      continue;
    }
    for (const s of entitySegments(ent)) {
      if (distToSegment(p, s.a, s.b) < EPS_LEN) return true;
    }
  }
  return false;
}

/** Where along the chain the pointer is, in the same `segment + t` unit. */
function chainClickU(pb: PolyBezierEntity, worldPos: Vec2): number {
  const hit = closestOnChain(pb.liveNodes(), pb.closed, worldPos);
  return hit ? hit.segment + hit.t : 0;
}

/**
 * A copy of `nodes` with real nodes at each of `us`, and where they landed.
 *
 * Highest first, so inserting one cannot shift the position of another still to
 * come — the same hazard the multi-node delete has, and the same answer.
 */
function nodesCutAt(
  pb: PolyBezierEntity,
  us: number[],
): { nodes: BezierNode[]; indices: number[] } {
  const nodes = pb.liveNodes().map((n) => ({
    id: n.id,
    pos: { ...n.pos },
    inH: { ...n.inH },
    outH: { ...n.outH },
    smooth: n.smooth,
    symmetric: n.symmetric,
  }));
  const marks = new Map<number, number>();
  for (const u of [...us].sort((a, b) => b - a)) {
    const seg = Math.floor(u);
    const at = insertNodeAt(nodes, pb.closed, seg, u - seg, freshNodeId(nodes, "c"));
    if (at < 0) continue;
    marks.set(u, at);
    // Every mark already placed sits AFTER this one, so it shifted by one.
    for (const [k, v] of marks) if (k > u) marks.set(k, v + 1);
  }
  return {
    nodes,
    indices: [...us].sort((a, b) => a - b).map((u) => marks.get(u) ?? -1),
  };
}

/**
 * The span of the chain the click asks to remove, as a `[lo, hi]` pair.
 *
 * On an OPEN chain a click before every crossing trims back from the start and
 * a click after them all trims from the end, exactly as a line does. On a
 * CLOSED one the span is the arc between the two crossings that contains the
 * click, wrapping if it has to — the same shape of question `circleRemovedSpan`
 * answers for a circle, in chain units rather than radians.
 */
function chainRemovedSpan(
  pb: PolyBezierEntity,
  clickU: number,
  us: number[],
): { lo: number; hi: number } | null {
  const total = pb.segmentCount();
  if (!pb.closed) {
    const lo = [...us].reverse().find((u) => u <= clickU);
    const hi = us.find((u) => u > clickU);
    if (lo === undefined && hi === undefined) return null;
    return { lo: lo ?? 0, hi: hi ?? total };
  }
  // Closed: the crossings cut the ring into arcs; take the one holding the
  // click. The last arc wraps past the end and back to the first crossing.
  for (let i = 0; i < us.length; i++) {
    const a = us[i];
    const b = us[(i + 1) % us.length];
    const holds = b > a ? clickU >= a && clickU < b : clickU >= a || clickU < b;
    if (holds) return { lo: a, hi: b };
  }
  return null;
}

/** The removed span, flattened, for the hover highlight. */
function flattenChainSpan(pb: PolyBezierEntity, lo: number, hi: number): Vec2[] {
  const pts: Vec2[] = [];
  const total = pb.segmentCount();
  const wraps = hi < lo;
  const end = wraps ? hi + total : hi;
  const STEP = 0.04;
  for (let u = lo; u <= end + 1e-9; u += STEP) {
    const uu = u % total;
    const seg = pb.segment(Math.floor(uu));
    if (!seg) continue;
    pts.push(evalBezier(seg[0], seg[1], seg[2], seg[3], uu - Math.floor(uu)));
  }
  return pts;
}

/**
 * Remove the clicked span, leaving chains rather than a polyline.
 *
 * The original entity becomes the first surviving piece and a second entity is
 * added when the cut leaves two — the shape `applyBezierTrim` already has, so
 * constraints on the surviving START stay put and only the far piece needs
 * remapping.
 */
function applyChainTrim(
  pb: PolyBezierEntity,
  clickU: number,
  us: number[],
  doc: CADDocument,
): void {
  const span = chainRemovedSpan(pb, clickU, us);
  if (!span) return;
  const total = pb.segmentCount();

  // A FITTED curve stops fitting here, and its computed handles become its own.
  //
  // Its shape is a function of its knots, so a piece that kept fitting would
  // re-fair itself over the knots it had left — the user removes one end and
  // the rest of the curve MOVES. Measured at 1.3mm on a 260mm curve, silently.
  // Trim is not an edit to the point set; it is "remove this bit, leave the
  // rest", which is what every other trim in this file does and what the single
  // bezier has always done. `nodesCutAt` reads through `liveNodes`, so the
  // handles being frozen are the fitted ones.
  pb.fit = false;

  if (pb.closed) {
    // A ring loses the clicked arc and becomes ONE open chain: the complement,
    // running from the far cut round to the near one.
    const { nodes, indices } = nodesCutAt(pb, [span.lo, span.hi]);
    const [loAt, hiAt] = indices;
    if (loAt < 0 || hiAt < 0) return;
    const kept = [...nodes.slice(hiAt), ...nodes.slice(0, loAt + 1)];
    if (kept.length < 2) {
      doc.remove(pb);
      return;
    }
    pb.nodes = kept;
    pb.closed = false;
    return;
  }

  const fromStart = span.lo <= 0;
  const toEnd = span.hi >= total;

  if (fromStart && toEnd) {
    doc.remove(pb);
    return;
  }
  if (fromStart) {
    const { nodes, indices } = nodesCutAt(pb, [span.hi]);
    if (indices[0] < 0) return;
    pb.nodes = nodes.slice(indices[0]);
    return;
  }
  if (toEnd) {
    const { nodes, indices } = nodesCutAt(pb, [span.lo]);
    if (indices[0] < 0) return;
    pb.nodes = nodes.slice(0, indices[0] + 1);
    return;
  }

  // A cut in the middle: two pieces. The far one becomes a new entity, and any
  // constraint naming a node that went with it moves too.
  const { nodes, indices } = nodesCutAt(pb, [span.lo, span.hi]);
  const [loAt, hiAt] = indices;
  if (loAt < 0 || hiAt < 0) return;
  const near = nodes.slice(0, loAt + 1);
  const far = nodes.slice(hiAt);
  if (near.length < 2 || far.length < 2) {
    pb.nodes = near.length >= 2 ? near : far;
    return;
  }

  const second = new PolyBezierEntity(far, false, undefined, false);
  second.isConstruction = pb.isConstruction;
  second.layerId = pb.layerId;
  carryPartTags(pb, second);

  const movedIds = new Set(far.map((n) => n.id));
  for (const c of [...doc.constraints, ...doc.dimensions]) {
    for (const q of c.points ?? []) {
      if (q.entityId !== pb.id) continue;
      const k = parseNodeKey(q.key);
      if (k && movedIds.has(k.id)) q.entityId = second.id;
    }
  }
  // Body constraints named the whole curve, which is now two of them.
  doc.constraints = doc.constraints.filter((c) => !c.entities?.includes(pb.id));

  pb.nodes = near;
  doc.addPiece(second);
}

/** The single bezier's crossings — the same question about its one cubic. */
function bezierIntersections(bez: BezierEntity, doc: CADDocument): number[] {
  return cubicIntersections(bez.p0, bez.p1, bez.p2, bez.p3, bez.id, doc);
}

/** Curve parameter closest to a world position (sampled). */
function bezierClickT(bez: BezierEntity, worldPos: Vec2): number {
  const N = BEZ_SAMPLES;
  let bestT = 0,
    bestD = Infinity;
  let prev = evalBezier(bez.p0, bez.p1, bez.p2, bez.p3, 0);
  for (let i = 0; i < N; i++) {
    const next = evalBezier(bez.p0, bez.p1, bez.p2, bez.p3, (i + 1) / N);
    const cp = closestPointOnSegment(worldPos, prev, next);
    const d = Math.hypot(worldPos.x - cp.point.x, worldPos.y - cp.point.y);
    if (d < bestD) {
      bestD = d;
      bestT = (i + cp.t) / N;
    }
    prev = next;
  }
  return bestT;
}

function setBezier(bez: BezierEntity, cp: [Vec2, Vec2, Vec2, Vec2]): void {
  bez.p0 = { ...cp[0] };
  bez.p1 = { ...cp[1] };
  bez.p2 = { ...cp[2] };
  bez.p3 = { ...cp[3] };
}

function applyBezierTrim(bez: BezierEntity, clickT: number, ixs: number[], doc: CADDocument): void {
  const lo = [...ixs].reverse().find((t) => t <= clickT);
  const hi = ixs.find((t) => t > clickT);

  if (lo === undefined && hi !== undefined) {
    // Trim from the p0 end → keep [hi, 1].
    setBezier(bez, bezierSubCurve(bez, hi, 1));
    removeCoincidentAt(doc, bez.id, "p0");
  } else if (lo !== undefined && hi === undefined) {
    // Trim from the p3 end → keep [0, lo].
    setBezier(bez, bezierSubCurve(bez, 0, lo));
    removeCoincidentAt(doc, bez.id, "p3");
  } else if (lo !== undefined && hi !== undefined) {
    // Split: keep [0, lo] as the original entity, add a new bezier [hi, 1].
    const bez2 = new BezierEntity(...bezierSubCurve(bez, hi, 1));
    bez2.isConstruction = bez.isConstruction;
    bez2.layerId = bez.layerId;
    carryPartTags(bez, bez2);

    // Remap what is anchored at the p3 end to the new entity.
    for (const c of [...doc.constraints, ...doc.dimensions]) {
      for (const p of c.points ?? []) {
        if (p.entityId === bez.id && p.key === "p3") p.entityId = bez2.id;
      }
    }
    // Remove body constraints on the original bezier.
    doc.constraints = doc.constraints.filter((c) => !c.entities?.includes(bez.id));

    setBezier(bez, bezierSubCurve(bez, 0, lo));
    doc.addPiece(bez2);
  }
}

// ---------------------------------------------------------------------------

type Hit =
  | { kind: "line"; ent: LineEntity; clickT: number; ixs: LineIx[] }
  | { kind: "circle"; ent: CircleEntity; clickTheta: number; thetas: number[] }
  | { kind: "arc"; ent: ArcEntity; clickOff: number; ixs: ArcIx[] }
  | { kind: "poly"; ent: Entity; poly: PolyHit }
  | { kind: "bezier"; ent: BezierEntity; clickT: number; ixs: number[] }
  | { kind: "chain"; ent: PolyBezierEntity; clickU: number; us: number[] }
  | { kind: "erase"; ent: Entity };

/** Whole-entity preview for the erase case. */
function erasePreview(ent: Entity): PreviewShape | null {
  if (ent instanceof LineEntity) return { kind: "line", a: ent.a, b: ent.b };
  if (ent instanceof CircleEntity)
    return { kind: "circle", center: ent.center, radius: ent.radius };
  if (ent instanceof ArcEntity)
    return {
      kind: "arc",
      center: ent.center,
      radius: ent.radius,
      startAngle: ent.startAngle,
      endAngle: ent.endAngle,
    };
  if (ent instanceof PolylineEntity)
    return { kind: "polyline", points: ent.outlinePoints(), closed: ent.closed };
  if (ent instanceof RectEntity) return { kind: "rect", p0: ent.minPt, p1: ent.maxPt };
  if (ent instanceof BezierEntity)
    return { kind: "bezier", p0: ent.p0, p1: ent.p1, p2: ent.p2, p3: ent.p3 };
  // Ellipse and polybezier preview as their own outline. Without this the
  // erase case — an entity that crosses nothing is removed whole — highlights
  // NOTHING, and the click that follows deletes a shape the hover never marked.
  const path = pathOf(ent);
  if (path) return { kind: "polyline", points: path.points, closed: path.closed };
  return null;
}

/**
 * Say how much of the sketch's intent the trim took with it.
 *
 * Counted rather than inspected: `pruneReferences` drops constraints and
 * dimensions whose entity is gone, and the count before minus after is exactly
 * what the user lost. Nothing is reported when nothing was dropped, so the
 * ordinary trim of unconstrained geometry stays quiet.
 */
function reportDroppedRefs(before: number, ctx: ToolContext): void {
  const lost = before - (ctx.doc.constraints.length + ctx.doc.dimensions.length);
  if (lost <= 0) return;
  ctx.notify(tPlural("toolMsgs.trimLost", lost));
}

export class TrimTool implements Tool {
  readonly id = "trim";
  readonly label = "Trim";
  readonly icon = ICONS.trim;

  private hover: PreviewShape | null = null;

  /** What a click here would do; "one-crossing" for a closed shape cut at one point only. */
  private hit(worldPos: Vec2, doc: CADDocument, scale: number): Hit | "one-crossing" | null {
    const worldThresh = HIT_PX / scale;
    let best: { ent: Entity; d: number } | null = null;
    for (const ent of doc.entities) {
      if (ent.isConstruction || ent instanceof TextEntity || ent instanceof PointEntity) continue;
      let d: number;
      if (ent instanceof CircleEntity) d = distToCircle(worldPos, ent.center, ent.radius);
      else if (ent instanceof ArcEntity)
        d = distToArc(worldPos, ent.center, ent.radius, ent.startAngle, ent.endAngle);
      else {
        const segs = entitySegments(ent);
        if (segs.length === 0) continue;
        d = Infinity;
        for (const s of segs) d = Math.min(d, distToSegment(worldPos, s.a, s.b));
      }
      if (d < worldThresh && (!best || d < best.d)) best = { ent, d };
    }
    if (!best) return null;
    const ent = best.ent;

    if (ent instanceof LineEntity) {
      const ixs = lineIntersections(ent, doc);
      if (ixs.length === 0) return { kind: "erase", ent };
      return { kind: "line", ent, clickT: closestPointOnSegment(worldPos, ent.a, ent.b).t, ixs };
    }
    if (ent instanceof CircleEntity) {
      const thetas = circleIntersections(ent, doc);
      if (thetas.length === 0) return { kind: "erase", ent };
      // A single cut can't remove a span of a full circle.
      if (thetas.length < 2) return "one-crossing";
      return { kind: "circle", ent, clickTheta: normAngle(angleOf(worldPos, ent.center)), thetas };
    }
    if (ent instanceof ArcEntity) {
      const ixs = arcIntersections(ent, doc);
      if (ixs.length === 0) return { kind: "erase", ent };
      const span = normAngle(ent.endAngle - ent.startAngle);
      const clickOff = normAngle(angleOf(worldPos, ent.center) - ent.startAngle);
      if (clickOff <= 0 || clickOff >= span) return null; // hit the endpoint cap, not the body
      return { kind: "arc", ent, clickOff, ixs };
    }
    if (ent instanceof PolyBezierEntity) {
      // Before the generic path route below: a chain keeps its cubics, where
      // that route would flatten it to a polyline (#261). It still FLATTENS as
      // a cutter — `entitySegments` is unchanged — because approximating the
      // thing doing the cutting costs nothing.
      const us = chainIntersections(ent, doc);
      if (us.length === 0) return { kind: "erase", ent };
      if (ent.closed && us.length < 2) return "one-crossing"; // cannot open a ring span
      return { kind: "chain", ent, clickU: chainClickU(ent, worldPos), us };
    }
    const path = pathOf(ent);
    if (path) {
      // Polyline, rectangle, ellipse and polybezier all arrive here: once a
      // shape is "an outline plus a closed flag" there is nothing left for
      // Trim to tell apart. Trimming follows the boundary as DRAWN, so a cut
      // across a rounded corner lands on the round.
      const { points, closed } = path;
      const crossings = polylinePathIntersections(points, closed, ent.id, doc);
      if (crossings.length === 0) return { kind: "erase", ent };
      // A single cut can't remove a span of a closed loop.
      if (closed && crossings.length < 2) return "one-crossing";
      // Locate the click along the path.
      const cum = pathCum(points, closed);
      const m = cum.length - 1;
      let bestS = 0,
        bestD = Infinity;
      for (let i = 0; i < m; i++) {
        const a = points[i],
          b = points[(i + 1) % points.length];
        const cp = closestPointOnSegment(worldPos, a, b);
        const d = Math.hypot(worldPos.x - cp.point.x, worldPos.y - cp.point.y);
        if (d < bestD) {
          bestD = d;
          bestS = cum[i] + cp.t * (cum[i + 1] - cum[i]);
        }
      }
      return { kind: "poly", ent, poly: { points, closed, sClick: bestS, crossings } };
    }
    if (ent instanceof BezierEntity) {
      const ixs = bezierIntersections(ent, doc);
      if (ixs.length === 0) return { kind: "erase", ent };
      return { kind: "bezier", ent, clickT: bezierClickT(ent, worldPos), ixs };
    }
    return null;
  }

  private previewFor(h: Hit): PreviewShape | null {
    if (h.kind === "erase") return erasePreview(h.ent);
    if (h.kind === "line") {
      const seg = segmentAt(h.ent, h.clickT, h.ixs);
      return { kind: "line", a: seg.a, b: seg.b };
    }
    if (h.kind === "circle") {
      const { start, end } = circleRemovedSpan(h.clickTheta, h.thetas);
      return {
        kind: "arc",
        center: h.ent.center,
        radius: h.ent.radius,
        startAngle: start,
        endAngle: end,
      };
    }
    if (h.kind === "poly") {
      const piece = polylineRemovedPiece(h.poly);
      if (piece.length < 2) return null;
      return { kind: "polyline", points: piece, closed: false };
    }
    if (h.kind === "chain") {
      const span = chainRemovedSpan(h.ent, h.clickU, h.us);
      if (!span) return null;
      const pts = flattenChainSpan(h.ent, span.lo, span.hi);
      return pts.length < 2 ? null : { kind: "polyline", points: pts, closed: false };
    }
    if (h.kind === "bezier") {
      const lo = [...h.ixs].reverse().find((t) => t <= h.clickT) ?? 0;
      const hi = h.ixs.find((t) => t > h.clickT) ?? 1;
      const cp = bezierSubCurve(h.ent, lo, hi);
      return { kind: "bezier", p0: cp[0], p1: cp[1], p2: cp[2], p3: cp[3] };
    }
    const lo = h.ixs.filter((x) => x.off <= h.clickOff);
    const hi = h.ixs.filter((x) => x.off > h.clickOff);
    return {
      kind: "arc",
      center: h.ent.center,
      radius: h.ent.radius,
      startAngle: lo.length ? lo[lo.length - 1].theta : h.ent.startAngle,
      endAngle: hi.length ? hi[0].theta : h.ent.endAngle,
    };
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    const h = this.hit(e.worldRaw, ctx.doc, ctx.view.scale);
    this.hover = h && h !== "one-crossing" ? this.previewFor(h) : null;
    ctx.requestRender();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;
    const h = this.hit(e.worldRaw, ctx.doc, ctx.view.scale);
    if (h === "one-crossing") {
      ctx.notify(t("toolMsgs.trimOneCrossing"));
      return;
    }
    if (!h) return;
    ctx.pushHistory();
    // Trimming REPLACES the entity — the pieces are new objects with new ids —
    // so anything that referenced the original is pruned with it. That is
    // correct (a trimmed rectangle is no longer a rectangle, and a dimension on
    // its width has nothing left to measure), but it must not be silent: losing
    // a driving dimension without being told is how a sketch quietly stops being
    // parametric. Same reasoning as filleting a rectangle, which was fixed for
    // exactly this, and the same convention as the other modify tools, which say
    // why they did what they did.
    const before = ctx.doc.constraints.length + ctx.doc.dimensions.length;
    // A trimmed ellipse or polybezier comes back as a POLYLINE, and that is a
    // fidelity loss rather than only a type change: the pieces are chords off
    // the curve, at `outlinePoints`' tolerance. Neither has a partial form to
    // return to — there is no elliptical-arc entity, and a split chain is its
    // own piece of work (#261) — so the conversion is right, but it must be
    // said. Same reasoning as `reportDroppedRefs` below: a trim that quietly
    // costs something is the thing to avoid, not a trim that costs something.
    // Only the ellipse now: a chain keeps its cubics (#261), so the one type
    // left with no partial form to return to is the one with no elliptical-arc
    // entity to become.
    const faceted = h.kind === "poly" && h.ent instanceof EllipseEntity;
    // A fitted curve stops fitting when it is cut (see `applyChainTrim`). The
    // SHAPE is preserved, which is the thing that matters, but the curve no
    // longer re-fairs when a point moves and that is worth one line.
    const unfitted = h.kind === "chain" && h.ent.fit;
    if (h.kind === "erase") ctx.doc.remove(h.ent);
    else if (h.kind === "line") applyLineTrim(h.ent, h.clickT, h.ixs, ctx.doc);
    else if (h.kind === "circle") applyCircleTrim(h.ent, h.clickTheta, h.thetas, ctx.doc);
    else if (h.kind === "poly") applyPolylineTrim(h.ent, h.poly, ctx.doc);
    else if (h.kind === "bezier") applyBezierTrim(h.ent, h.clickT, h.ixs, ctx.doc);
    else if (h.kind === "chain") applyChainTrim(h.ent, h.clickU, h.us, ctx.doc);
    else applyArcTrim(h.ent, h.clickOff, h.ixs, ctx.doc);
    if (faceted) ctx.notify(t("toolMsgs.trimmedPolyline"));
    else if (unfitted) ctx.notify(t("toolMsgs.trimmedUnfitted"));
    reportDroppedRefs(before, ctx);
    ctx.solve();
    ctx.doc.emitChange();
    this.hover = null;
  }

  cancel(ctx: ToolContext): void {
    this.hover = null;
    ctx.requestRender();
  }

  getOverlay(): ToolOverlay {
    if (!this.hover) return { previews: [], selectionRect: null };
    return { previews: [this.hover], selectionRect: null };
  }
}
