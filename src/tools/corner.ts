/**
 * Corner picking and corner surgery — shared by the Fillet and Chamfer tools.
 *
 * The two tools do genuinely different geometry (an arc tangent to both legs
 * versus a straight bevel across them), but everything AROUND that geometry was
 * the same, and had been copied verbatim into both files: the hit constants,
 * the Corner union, `findCorner`, `getCornerDirs`, the degenerate-angle check,
 * trimming the legs back to the tangent points, dropping the coincidence that
 * held the corner together, re-linking the new entity to both legs, and the
 * poly/rect splice. ~150 lines with nothing keeping the copies in step.
 *
 * What stays in each tool is only what actually differs: its own `computeGeo`,
 * its own preview, and how it builds the entity it inserts.
 */

import { type Vec2, dist } from "../core/vec2";
import type { CADDocument } from "../model/document";
import {
  CORNER_TYPE_LABELS,
  type CornerType,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../model/entities";

/**
 * Shape a rectangle's corner by setting its radius, rather than by cutting the
 * geometry up.
 *
 * This is what retired a whole bug class. A rectangle used to be REPLACED by a
 * polyline on its first fillet, which is why "you can't edit a fillet — it
 * becomes a polyline", and why a rectangle pinned to the stock edge lost its pin
 * (#53 kept the id and remapped the keys, but the corner's own references still
 * had nowhere to go — one corner became forty-nine vertices). Now nothing is
 * replaced: the entity, its id, its `bl`/`br`/`tr`/`tl` keys and every
 * constraint naming them are untouched, and the radius stays editable in
 * Properties afterwards.
 *
 * Returns false when the radius will not fit beside its neighbour's — two
 * corners share an edge, so 30mm and 40mm corners cannot both sit on a 60mm
 * side. The caller says so rather than letting the clamp quietly draw something
 * smaller than was asked for.
 */
export function setRectCorner(corner: RectCorner, value: number, type: CornerType): boolean {
  const rect = corner.entity;
  if (value < 0) return false;
  // Zero CLEARS the corner — AutoCAD's FILLET with radius 0 — so it is a real
  // result rather than the non-answer the old `!(value > 0)` treated it as.
  // It skips the fits test (nothing has ever failed to fit), and it leaves
  // `cornerType` alone: a square corner has no shape to name, and the type is
  // whole-shape, so writing it would retype every other corner for nothing.
  if (value > 0) {
    if (!rect.fitsCornerRadius(corner.index, value)) return false;
    rect.cornerType = type;
  }
  rect.cornerRadii[corner.index] = value;
  return true;
}

/**
 * Shape a polyline's corner by setting its value, rather than by cutting the
 * vertex list up.
 *
 * The polyline half of the same retirement. A fillet used to splice ~90 vertices
 * in where one vertex had been, so the corner could never be adjusted again and
 * the shape stopped being the thing the user drew — "you can't edit a fillet",
 * on the shape a rectangle turns into the moment you rotate it off-axis. Now
 * nothing is spliced: the vertices, their ids and every constraint naming them
 * are untouched, and the corner stays editable in Properties.
 *
 * Note the value means what the TYPE says it means — a radius for round and
 * inverted, a setback for chamfer — which is the same thing each tool's own
 * field has always meant. They are only the same number at 90°, which is why a
 * rectangle never had to distinguish them.
 */
export function setPolyCorner(corner: PolyCorner, value: number, type: CornerType): boolean {
  const pl = corner.entity;
  if (value < 0) return false;
  // Zero clears it — see setRectCorner. No retype for the same reason: the type
  // is whole-shape, and squaring one corner says nothing about the others.
  if (value === 0) {
    pl.setCornerValue(corner.index, 0);
    return true;
  }
  // The type is whole-shape, so a value that fits must be judged against it.
  const prev = pl.cornerType;
  pl.cornerType = type;
  if (!pl.fitsCornerValue(corner.index, value)) {
    pl.cornerType = prev;
    return false;
  }
  pl.setCornerValue(corner.index, value);
  return true;
}

/**
 * Tell the user when shaping one corner re-typed the others.
 *
 * A rectangle has ONE corner type (as in Vectric), so filleting a corner of an
 * already-chamfered rectangle rounds all four. That is the right model — the
 * alternative is a preview that draws an arc and a tool that cuts a bevel — but
 * it is not guessable, so it is said out loud, and only when other corners were
 * actually shaped and therefore actually changed.
 */
export function reportRetype(
  corner: Corner,
  type: CornerType,
  ctx: { notify(msg: string): void },
): void {
  if (corner.kind === "rect") {
    const rect = corner.entity;
    if (rect.cornerType === type) return;
    if (!rect.cornerRadii.some((r, i) => i !== corner.index && r > 0)) return;
    ctx.notify(
      `All corners are now ${CORNER_TYPE_LABELS[type]} — a rectangle has one corner type.`,
    );
    return;
  }
  if (corner.kind !== "poly") return;
  const pl = corner.entity;
  if (pl.cornerType === type) return;
  const others = pl.points.some((_, i) => i !== corner.index && pl.cornerValueAt(i) > 0);
  if (!others) return;
  ctx.notify(`All corners are now ${CORNER_TYPE_LABELS[type]} — a polyline has one corner type.`);
}

/**
 * Whether `value` can be applied at this corner.
 *
 * Only rectangles can refuse: their two corners share an edge, so a radius that
 * is fine against its own legs still has to leave room for its neighbour. Used
 * by the previews as well as the commit, so a drag that has gone too far stops
 * drawing an arc that will not be created.
 */
/** True when a line-line corner's two ends already sit on top of each other. */
export function cornerLegsMeet(corner: Corner): boolean {
  if (corner.kind !== "line") return true; // a shape's corner is always joined
  return dist(corner.line1[corner.key1], corner.line2[corner.key2]) < CORNER_EPS;
}

export function cornerValueFits(corner: Corner, value: number): boolean {
  if (corner.kind === "rect") return corner.entity.fitsCornerRadius(corner.index, value);
  if (corner.kind === "poly") return corner.entity.fitsCornerValue(corner.index, value);
  return true; // a line-line corner has no neighbour to leave room for
}

/**
 * Every corner of the shape `corner` belongs to, highest index first.
 *
 * AutoCAD's `FILLET → Polyline` rounds every vertex of a polyline in one go, and
 * Illustrator's corner widgets round all corners together; doing a rectangle one
 * corner at a time is the friction that was reported. This is the corner list
 * that operation walks.
 *
 * The descending order used to be load-bearing: a polyline fillet spliced one
 * vertex into many, so every index above it shifted, and walking down kept the
 * indices still to come below the splice. Nothing splices any more — a corner is
 * a value on the entity — so no index can move and the order is now merely
 * stable. Kept because a stable order makes a partial result reproducible.
 *
 * A line-line corner has no enclosing shape, so it yields only itself.
 */
export function shapeCorners(corner: Corner, doc: CADDocument): Corner[] {
  if (corner.kind === "line") return [corner];
  const id = corner.entity.id;
  const live = doc.entities.find((e) => e.id === id);
  const out: Corner[] = [];
  if (live instanceof RectEntity) {
    const c = live.corners();
    for (let i = 3; i >= 0; i--) out.push({ kind: "rect", entity: live, index: i, pos: c[i] });
  } else if (live instanceof PolylineEntity) {
    const n = live.points.length;
    for (let i = n - 1; i >= 0; i--) {
      // An open polyline's ends are not corners — nothing on the far side.
      if (!live.closed && (i === 0 || i === n - 1)) continue;
      out.push({ kind: "poly", entity: live, index: i, pos: live.points[i] });
    }
  }
  return out;
}

/**
 * Re-read the corner at `index` from the live document.
 *
 * A descriptor from {@link shapeCorners} carries a position, and shaping one
 * corner of a polyline moves the indices (and therefore the positions) of the
 * ones after it. Re-reading by id keeps a whole-shape walk honest, and returns
 * null for an index that no longer exists so the caller can report a skip
 * rather than working on a stale point.
 */
export function refreshCorner(corner: Corner, doc: CADDocument): Corner | null {
  if (corner.kind === "line") return corner;
  const live = doc.entities.find((e) => e.id === corner.entity.id);
  if (live instanceof RectEntity) {
    const c = live.corners();
    if (corner.index > 3) return null;
    return { kind: "rect", entity: live, index: corner.index, pos: c[corner.index] };
  }
  if (live instanceof PolylineEntity) {
    if (corner.index >= live.points.length) return null;
    return { kind: "poly", entity: live, index: corner.index, pos: live.points[corner.index] };
  }
  return null;
}

/** Two points closer than this are the same corner. */
export const CORNER_EPS = 1e-4;
/** Corner pick radius, in SCREEN pixels — divided by the view scale to get world units. */
export const HIT_PX = 16;
/** Pointer travel past which a press-release is a drag (live preview) rather than a click. */
export const DRAG_THRESHOLD_PX = 4;

export interface LineCorner {
  kind: "line";
  line1: LineEntity;
  key1: "a" | "b";
  line2: LineEntity;
  key2: "a" | "b";
  pos: Vec2;
}

export interface PolyCorner {
  kind: "poly";
  entity: PolylineEntity;
  index: number;
  pos: Vec2;
}

export interface RectCorner {
  kind: "rect";
  entity: RectEntity;
  index: number; // 0–3 in corners() order
  pos: Vec2;
}

export type Corner = LineCorner | PolyCorner | RectCorner;

/**
 * Where the infinite lines through a1→a2 and b1→b2 cross, or null when they are
 * parallel. Unlike `segSegIntersect` this does NOT clamp to the segments —
 * finding the corner two lines would make IF extended is the whole point.
 */
function infiniteIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Vec2 | null {
  const rx = a2.x - a1.x;
  const ry = a2.y - a1.y;
  const sx = b2.x - b1.x;
  const sy = b2.y - b1.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-10) return null;
  const t = ((b1.x - a1.x) * sy - (b1.y - a1.y) * sx) / denom;
  return { x: a1.x + t * rx, y: a1.y + t * ry };
}

/**
 * A corner two lines WOULD have if they were extended (or trimmed back) to
 * meet — for the pair that does not already share an endpoint.
 *
 * AutoCAD's FILLET works on lines that fall short of each other: it extends
 * them to the arc, and with radius 0 extends them to a sharp corner, which is
 * how a great many corners get closed. RapidCAM only ever offered a corner
 * where two endpoints already coincided, so a pair of lines that nearly met
 * could not be filleted at all — the reported gap.
 *
 * Two guards, doing different jobs. The CURSOR must be within the pick radius
 * of the crossing — that is the ambiguity test, and it is what stops an
 * unrelated pair whose extensions happen to meet somewhere else from being
 * offered. Each line's near end must then be within a QUARTER OF ITS OWN
 * LENGTH of that crossing — the reach test, which asks "do these two nearly
 * meet?" in the only terms that make sense, their own.
 *
 * The reach was a screen distance first, and it was the wrong shape: the pick
 * radius is 16px, which at a normal working zoom is under 5mm of world, so a
 * gap you could plainly see did not qualify. Measured against the lines it
 * needs no zoom and no tuning — and it excludes two long lines crossing at
 * their middles for free, since each near end is then half a length away.
 *
 * It deliberately leaves out two long lines crossing in the middle. Which side
 * of each to keep is genuinely ambiguous from one cursor position, and AutoCAD
 * asks you to pick each line separately for exactly that reason.
 *
 * There is deliberately NO guard against a pair whose ends already coincide.
 * One was written and removed: it could not change the answer, because their
 * intersection IS that shared point, so it skipped work to produce the same
 * corner. Only reachable at all when the caller's coincident search missed the
 * pair, and correct when it happens.
 */
function findVirtualCorner(worldPos: Vec2, doc: CADDocument, thresh: number): LineCorner | null {
  const lines: LineEntity[] = [];
  for (const ent of doc.entities) {
    if (ent instanceof LineEntity && !ent.isConstruction) lines.push(ent);
  }

  /** The end of `l` nearest `P`, if `P` is within reach of it. */
  const reach = (l: LineEntity, P: Vec2): "a" | "b" | null => {
    const da = dist(P, l.a);
    const db = dist(P, l.b);
    const limit = dist(l.a, l.b) / 4;
    const d = Math.min(da, db);
    return d <= limit ? (da <= db ? "a" : "b") : null;
  };

  let best: { corner: LineCorner; d: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const l1 = lines[i];
      const l2 = lines[j];
      const P = infiniteIntersect(l1.a, l1.b, l2.a, l2.b);
      if (!P) continue; // parallel: no corner to make
      const d = dist(worldPos, P);
      if (d >= thresh) continue;
      const key1 = reach(l1, P);
      const key2 = reach(l2, P);
      if (!key1 || !key2) continue;
      const A = { line: l1, key: key1 };
      const B = { line: l2, key: key2 };
      if (!best || d < best.d) {
        best = {
          corner: {
            kind: "line",
            line1: A.line,
            key1: A.key,
            line2: B.line,
            key2: B.key,
            pos: P,
          },
          d,
        };
      }
    }
  }
  return best?.corner ?? null;
}

/** The corner point and the two unit directions leading away from it, with leg lengths. */
export interface CornerDirs {
  P: Vec2;
  d1: Vec2;
  len1: number;
  d2: Vec2;
  len2: number;
}

// ---------------------------------------------------------------------------
// Corner detection
// ---------------------------------------------------------------------------

export function findCorner(worldPos: Vec2, doc: CADDocument, scale: number): Corner | null {
  const thresh = HIT_PX / scale;
  let best: { corner: Corner; d: number } | null = null;

  // Line-line corners
  let nearestPt: { line: LineEntity; key: "a" | "b"; pos: Vec2; d: number } | null = null;
  for (const ent of doc.entities) {
    if (!(ent instanceof LineEntity) || ent.isConstruction) continue;
    for (const key of ["a", "b"] as const) {
      const d = dist(worldPos, ent[key]);
      if (d < thresh && (!nearestPt || d < nearestPt.d))
        nearestPt = { line: ent, key, pos: ent[key], d };
    }
  }
  if (nearestPt) {
    for (const ent of doc.entities) {
      if (!(ent instanceof LineEntity) || ent.isConstruction || ent.id === nearestPt.line.id)
        continue;
      for (const key of ["a", "b"] as const) {
        if (dist(ent[key], nearestPt.pos) < CORNER_EPS) {
          if (!best || nearestPt.d < best.d)
            best = {
              corner: {
                kind: "line",
                line1: nearestPt.line,
                key1: nearestPt.key,
                line2: ent,
                key2: key,
                pos: nearestPt.pos,
              },
              d: nearestPt.d,
            };
        }
      }
    }
  }

  // Lines that do not meet yet, but would if extended — see findVirtualCorner.
  // Only as a FALLBACK: two endpoints that already coincide are an unambiguous
  // corner, and a nearby pair of extensions must never outrank one.
  if (!best) {
    const virt = findVirtualCorner(worldPos, doc, thresh);
    if (virt) best = { corner: virt, d: dist(worldPos, virt.pos) };
  }

  // Polyline vertices
  for (const ent of doc.entities) {
    if (!(ent instanceof PolylineEntity) || ent.isConstruction) continue;
    const n = ent.points.length;
    for (let i = 0; i < n; i++) {
      if (!ent.closed && (i === 0 || i === n - 1)) continue;
      const d = dist(worldPos, ent.points[i]);
      if (d < thresh && (!best || d < best.d))
        best = { corner: { kind: "poly", entity: ent, index: i, pos: ent.points[i] }, d };
    }
  }

  // Rect corners
  for (const ent of doc.entities) {
    if (!(ent instanceof RectEntity) || ent.isConstruction) continue;
    const corners = ent.corners();
    for (let i = 0; i < 4; i++) {
      const d = dist(worldPos, corners[i]);
      if (d < thresh && (!best || d < best.d))
        best = { corner: { kind: "rect", entity: ent, index: i, pos: corners[i] }, d };
    }
  }

  return best?.corner ?? null;
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

export function getCornerDirs(corner: Corner): CornerDirs | null {
  if (corner.kind === "line") {
    const { line1, key1, line2, key2, pos: P } = corner;
    const o1 = key1 === "a" ? line1.b : line1.a;
    const o2 = key2 === "a" ? line2.b : line2.a;
    return dirsFrom(P, o1, o2);
  } else if (corner.kind === "poly") {
    const { entity: pl, index: i } = corner;
    const n = pl.points.length;
    if (!pl.closed && (i === 0 || i === n - 1)) return null;
    return dirsFrom(pl.points[i], pl.points[(i - 1 + n) % n], pl.points[(i + 1) % n]);
  } else {
    const { entity: rect, index: i } = corner;
    const c = rect.corners();
    return dirsFrom(c[i], c[(i + 3) % 4], c[(i + 1) % 4]);
  }
}

/** Unit directions from `P` toward its two neighbours; null if either leg is degenerate. */
function dirsFrom(P: Vec2, prev: Vec2, next: Vec2): CornerDirs | null {
  const len1 = dist(P, prev),
    len2 = dist(P, next);
  if (len1 < CORNER_EPS || len2 < CORNER_EPS) return null;
  return {
    P,
    d1: { x: (prev.x - P.x) / len1, y: (prev.y - P.y) / len1 },
    len1,
    d2: { x: (next.x - P.x) / len2, y: (next.y - P.y) / len2 },
    len2,
  };
}

/**
 * The included angle at the corner, or null when there is nothing to work on —
 * the legs are collinear (a straight run) or folded back on themselves, and
 * neither a fillet nor a chamfer is defined there.
 */
export function cornerAngle(dirs: CornerDirs): number | null {
  const cosA = dirs.d1.x * dirs.d2.x + dirs.d1.y * dirs.d2.y;
  const angle = Math.acos(Math.max(-1, Math.min(1, cosA)));
  if (angle < 1e-4 || Math.abs(angle - Math.PI) < 1e-4) return null;
  return angle;
}

// ---------------------------------------------------------------------------
// Surgery
// ---------------------------------------------------------------------------

/** Pull both legs back to their tangent points, so the new entity has room. */
export function trimCornerLegs(corner: LineCorner, T1: Vec2, T2: Vec2): void {
  const { line1, key1, line2, key2 } = corner;
  if (key1 === "a") line1.a = T1;
  else line1.b = T1;
  if (key2 === "a") line2.a = T2;
  else line2.b = T2;
}

/**
 * Drop the coincidence that held the two legs together. They no longer meet, so
 * leaving it would fight the solver.
 */
export function dropCornerJoin(doc: CADDocument, corner: LineCorner): void {
  const { line1, key1, line2, key2 } = corner;
  doc.constraints = doc.constraints.filter((c) => {
    if (c.type !== "coincident" || c.points.length !== 2) return true;
    const has1 = c.points.some((p) => p.entityId === line1.id && p.key === key1);
    const has2 = c.points.some((p) => p.entityId === line2.id && p.key === key2);
    return !(has1 && has2);
  });
}

/**
 * Constrain the inserted entity's two ends to the legs it bridges, so the
 * rounded/bevelled corner survives the next solve as one connected chain.
 */
/**
 * Bring both legs to the corner point and pin them together — AutoCAD's FILLET
 * with radius 0, which is how a great many corners get closed.
 *
 * There is no arc, so the corner point IS both tangent points, and the two ends
 * become one. The coincidence is what makes it a corner rather than two lines
 * that merely touch: drag either line afterwards and the join holds.
 */
export function closeCorner(doc: CADDocument, corner: LineCorner): void {
  trimCornerLegs(corner, corner.pos, corner.pos);
  doc.addConstraint({
    id: `corner-close-${corner.line1.id}-${corner.line2.id}`,
    type: "coincident",
    points: [
      { entityId: corner.line1.id, key: corner.key1 },
      { entityId: corner.line2.id, key: corner.key2 },
    ],
    entities: [],
    params: [],
  });
}

export function joinCornerEnds(
  doc: CADDocument,
  corner: LineCorner,
  newEntityId: string,
  startKey: string,
  endKey: string,
  idPrefix: string,
): void {
  const link = (n: 1 | 2, lineId: string, lineKey: string, newKey: string): void => {
    doc.addConstraint({
      id: `${idPrefix}-c${n}-${newEntityId}`,
      type: "coincident",
      points: [
        { entityId: lineId, key: lineKey },
        { entityId: newEntityId, key: newKey },
      ],
      entities: [],
      params: [],
    });
  };
  link(1, corner.line1.id, corner.key1, startKey);
  link(2, corner.line2.id, corner.key2, endKey);
}

// Corner surgery on a SHAPE is gone. `spliceCornerVertices` used to cut a
// tessellated arc into a polyline's vertex list — ~90 vertices where one had
// been — and before that a rectangle was converted to a polyline outright. Both
// are now a value on the entity (see setRectCorner / setPolyCorner), so no
// corner operation can drop a reference or produce a shape that cannot be edited
// again. Don't reintroduce a splice path for either: the only surgery left is on
// a pair of loose LINES, which have no shape to carry the corner.
