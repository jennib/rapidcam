/**
 * Offset tool: click an entity, move cursor to one side, click to commit a
 * parallel copy at that distance.  Works on lines, circles, arcs, polylines,
 * and rectangles.  Key: O.
 */

import { closedChainFrom, type RegionLoop } from "../cam/loops";
import { offsetPolygon } from "../cam/offset";
import { distToSegment } from "../core/geom";
import { typedLength } from "../core/inchFormula";
import { formatLengthWithUnit } from "../core/units";
import { dist, type Vec2 } from "../core/vec2";
import {
  ArcEntity,
  CircleEntity,
  type EllipseEntity,
  type Entity,
  type EntityId,
  type EntityType,
  LineEntity,
  type PolyBezierEntity,
  PolylineEntity,
  RectEntity,
} from "../model/entities";
import type { PreviewShape } from "../view/overlay";
import { ICONS } from "./icons";
import type { Tool, ToolContext, ToolOverlay, ToolPointerEvent } from "./tool";

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Signed perpendicular distance from p to the infinite line through a→b.
 *  Positive = left of the direction vector (a→b), i.e. CCW / inward for a
 *  CCW-wound closed polygon. */
function signedDistToLine(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-10) return 0;
  return (-dy * (p.x - a.x) + dx * (p.y - a.y)) / len;
}

/** Ray-casting point-in-polygon test. */
function pointInPolygon(p: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i].x,
      yi = pts[i].y;
    const xj = pts[j].x,
      yj = pts[j].y;
    if (yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Shortest distance from p to any edge of a path. */
function distToEdges(p: Vec2, pts: Vec2[], closed: boolean): number {
  const segs = closed ? pts.length : pts.length - 1;
  let min = Infinity;
  for (let i = 0; i < segs; i++) {
    min = Math.min(min, distToSegment(p, pts[i], pts[(i + 1) % pts.length]));
  }
  return min;
}

/** Signed distance from the nearest segment of an open polyline.
 *  Positive = left side of the nearest segment direction. */
function signedDistToOpenPolyline(p: Vec2, pts: Vec2[]): number {
  let min = Infinity;
  let signed = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = distToSegment(p, pts[i], pts[i + 1]);
    if (d < min) {
      min = d;
      signed = signedDistToLine(p, pts[i], pts[i + 1]);
    }
  }
  return signed;
}

/**
 * Compute signed offset distance from entity to cursor.
 * Convention:
 *   lines / open polylines: + = left of direction
 *   circles / arcs:         + = outside (cursor beyond radius)
 *   closed polylines / rect: + = outside (cursor outside boundary)
 */
function computeSignedOffset(entity: Entity, cursor: Vec2): number | null {
  switch (entity.type) {
    case "line": {
      const l = entity as LineEntity;
      return signedDistToLine(cursor, l.a, l.b);
    }
    case "circle": {
      const c = entity as CircleEntity;
      return dist(cursor, c.center) - c.radius;
    }
    case "arc": {
      const a = entity as ArcEntity;
      return dist(cursor, a.center) - a.radius;
    }
    case "polybezier": {
      const pb = entity as PolyBezierEntity;
      const pts = pb.outlinePoints();
      if (pts.length < 2) return null;
      // An OPEN chain has no inside, so the sign is which side of it you are
      // on — the same convention an open polyline uses.
      if (!pb.closed) return signedDistToOpenPolyline(cursor, pts);
      const dd = distToEdges(cursor, pts, true);
      return pointInPolygon(cursor, pts) ? -dd : dd;
    }
    case "ellipse": {
      // Inside/outside against the OUTLINE, not against a radius: an ellipse has
      // no single radius to compare, and the sign is all this is for. Same
      // in/out convention as the closed polyline below.
      const el = entity as EllipseEntity;
      const pts = el.outlinePoints();
      const d = distToEdges(cursor, pts, true);
      return pointInPolygon(cursor, pts) ? -d : d;
    }
    case "polyline": {
      const pl = entity as PolylineEntity;
      if (pl.points.length < 2) return null;
      const pts = pl.outlinePoints();
      if (pl.closed) {
        const inside = pointInPolygon(cursor, pts);
        const d = distToEdges(cursor, pts, true);
        return inside ? -d : d;
      }
      return signedDistToOpenPolyline(cursor, pts);
    }
    case "rectangle": {
      const r = entity as RectEntity;
      // The offset distance is measured to the BOUNDARY, so it follows the
      // corner shape. The inside test below stays a bounding-box test, which is
      // exact today and will be very slightly generous inside a rounded corner —
      // it only picks the sign of a cursor-following preview, so that is fine.
      const corners = r.outlinePoints();
      const inside =
        cursor.x >= r.minPt.x &&
        cursor.x <= r.maxPt.x &&
        cursor.y >= r.minPt.y &&
        cursor.y <= r.maxPt.y;
      const d = distToEdges(cursor, corners, true);
      return inside ? -d : d;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Offset preview geometry
// ---------------------------------------------------------------------------

/** Miter-join offset of an open polyline. */
function offsetOpenPolyline(pts: Vec2[], d: number): Vec2[] {
  if (pts.length < 2) return [];
  const n = pts.length;

  const norms: Vec2[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x,
      dy = pts[i + 1].y - pts[i].y;
    const len = Math.sqrt(dx * dx + dy * dy);
    norms.push(len < 1e-10 ? { x: 0, y: 1 } : { x: -dy / len, y: dx / len });
  }

  const result: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    let ox: number, oy: number;
    if (i === 0) {
      ox = norms[0].x * d;
      oy = norms[0].y * d;
    } else if (i === n - 1) {
      ox = norms[n - 2].x * d;
      oy = norms[n - 2].y * d;
    } else {
      const na = norms[i - 1],
        nb = norms[i];
      const bx = na.x + nb.x,
        by = na.y + nb.y;
      const bl = Math.sqrt(bx * bx + by * by);
      if (bl < 1e-10) {
        ox = na.x * d;
        oy = na.y * d;
      } else {
        const bu = { x: bx / bl, y: by / bl };
        const dotVal = bu.x * na.x + bu.y * na.y;
        // Cap miter at 4× to avoid spikes at very acute joints.
        const scale = (d / Math.max(Math.abs(dotVal), 0.25)) * Math.sign(dotVal || 1);
        ox = bu.x * scale;
        oy = bu.y * scale;
      }
    }
    result.push({ x: pts[i].x + ox, y: pts[i].y + oy });
  }
  return result;
}

/**
 * The rectangle that offsetting `r` by `d` produces, or null when the offset
 * collapses it to nothing.
 *
 * A rectangle stays a RECTANGLE through an offset — corner treatments intact
 * and still editable — because both the round and the chamfer offset to the
 * same treatment at a new setback, exactly:
 *
 * - **round** — the fillet's centre sits `r` in from both edges, and the offset
 *   moves both of those edges by `d`, so the centre does not move at all and
 *   the radius becomes `r + d`.
 * - **chamfer** — the 45° bevel lies `r/√2` from the corner, while the corner
 *   itself moves `d` along BOTH axes. Holding the bevel parallel at distance
 *   `d` therefore costs `(2 − √2)·d` of setback, not `d`. Offsetting a 10mm
 *   chamfer outward by 5 gives 12.93mm, and `r + d` would leave the bevel only
 *   0.707·d out — an offset that is not the distance the user asked for.
 *
 * A SQUARE corner stays square rather than picking up a radius of `d`: that is
 * the miter join {@link offsetPolygon} uses everywhere else here, and it is
 * what keeps a plain rectangle's offset the plain rectangle it always was.
 *
 * The radii are read from {@link RectEntity.effectiveCornerRadii}, not from
 * `cornerRadii`, because an offset must follow the boundary as DRAWN — a radius
 * clamped down to fit the current size is the shape you are offsetting.
 *
 * The inverted (cove) corner is not on this path; see {@link commitOffset}.
 */
function offsetRect(r: RectEntity, d: number): RectEntity | null {
  const newMin = { x: r.minPt.x - d, y: r.minPt.y - d };
  const newMax = { x: r.maxPt.x + d, y: r.maxPt.y + d };
  if (newMax.x <= newMin.x || newMax.y <= newMin.y) return null;

  const out = new RectEntity(newMin, newMax);
  out.cornerTypes = [...r.cornerTypes];
  // Per corner: the treatments are independent, so a chamfer and a fillet on
  // one rectangle each grow by their own rule.
  out.cornerRadii = r.effectiveCornerRadii().map((v, i) => {
    if (!(v > 0)) return 0;
    const grow = r.cornerTypeAt(i) === "chamfer" ? d * (2 - Math.SQRT2) : d;
    return Math.max(0, v + grow);
  }) as [number, number, number, number];
  return out;
}

/**
 * True when this rectangle's corners cannot survive the offset as corners.
 *
 * A cove's arc is centred ON the corner point, so offsetting it keeps that
 * centre and changes the radius to `r − d` — but the offset rectangle's corner
 * has MOVED, and a `RectEntity` can only centre a cove on its own corner. There
 * is no radius that makes it come out right, so the honest answer is the
 * general polygon offset and a polyline, the same result a filleted polyline
 * has always given. Approximating it as a rectangle would put the cove in the
 * wrong place, silently, all the way through to the G-code.
 */
function needsPolygonOffset(r: RectEntity): boolean {
  return r.effectiveCornerRadii().some((v, i) => v > 0 && r.cornerTypeAt(i) === "inverted");
}

/** Build preview shapes for the given entity offset by d mm. */
function buildPreviews(entity: Entity, d: number): PreviewShape[] {
  if (Math.abs(d) < 1e-4) return [];

  switch (entity.type) {
    case "line": {
      const l = entity as LineEntity;
      const dx = l.b.x - l.a.x,
        dy = l.b.y - l.a.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-10) return [];
      const nx = (-dy / len) * d,
        ny = (dx / len) * d;
      return [
        { kind: "line", a: { x: l.a.x + nx, y: l.a.y + ny }, b: { x: l.b.x + nx, y: l.b.y + ny } },
      ];
    }
    case "circle": {
      const c = entity as CircleEntity;
      const newR = c.radius + d;
      if (newR <= 0) return [];
      return [{ kind: "circle", center: { ...c.center }, radius: newR }];
    }
    case "polybezier": {
      const pb = entity as PolyBezierEntity;
      const pts = pb.outlinePoints();
      if (pts.length < 2) return [];
      if (!pb.closed) {
        return [{ kind: "polyline" as const, points: offsetOpenPolyline(pts, d), closed: false }];
      }
      return offsetPolygon(pts, d).map((ring) => ({
        kind: "polyline" as const,
        points: ring,
        closed: true,
      }));
    }
    case "ellipse": {
      // Previewed as the polylines it will actually become — NOT as an ellipse
      // with rx+d/ry+d, which is a different and wrong shape (the offset of an
      // ellipse is not an ellipse). What is shown is what commitOffset adds.
      const el = entity as EllipseEntity;
      return offsetPolygon(el.outlinePoints(), d).map((pts) => ({
        kind: "polyline" as const,
        points: pts,
        closed: true,
      }));
    }
    case "arc": {
      const a = entity as ArcEntity;
      const newR = a.radius + d;
      if (newR <= 0) return [];
      return [
        {
          kind: "arc",
          center: { ...a.center },
          radius: newR,
          startAngle: a.startAngle,
          endAngle: a.endAngle,
        },
      ];
    }
    case "polyline": {
      const pl = entity as PolylineEntity;
      if (pl.closed) {
        return offsetPolygon(pl.outlinePoints(), d).map((pts) => ({
          kind: "polyline" as const,
          points: pts,
          closed: true,
        }));
      }
      return [
        { kind: "polyline", points: offsetOpenPolyline(pl.outlinePoints(), d), closed: false },
      ];
    }
    case "rectangle": {
      const r = entity as RectEntity;
      if (needsPolygonOffset(r)) {
        return offsetPolygon(r.outlinePoints(), d).map((pts) => ({
          kind: "polyline" as const,
          points: pts,
          closed: true,
        }));
      }
      // The preview is the committed rectangle's own boundary, so the two
      // cannot drift apart: an unshaped rectangle still previews as exactly its
      // four corners, and a shaped one previews the corners it will get.
      const out = offsetRect(r, d);
      return out ? [{ kind: "polyline", points: out.outlinePoints(), closed: true }] : [];
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Commit: create the offset entity in the document
// ---------------------------------------------------------------------------

import {
  type CADDocument,
  STOCK_EDGES,
  STOCK_ENTITY_ID,
  stockEdgeSegments,
  stockRefEntity,
} from "../model/document";
import { edgeEndsOf } from "../model/entities";
import { uniqueId } from "../model/ids";

function distToInfiniteLine(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-10) return dist(p, a);
  return Math.abs(-dy * (p.x - a.x) + dx * (p.y - a.y)) / len;
}

import { t } from "../i18n";
import { lineRefEntityId, SEGMENT_SEP } from "../model/constraints";

/**
 * The stock's four edges as world segments, keyed the way `edgeEndsOf` resolves
 * them. Works whether the stock is an explicit `stockRect` or fills the sheet.
 *
 * One definition: this geometry was written out four times in
 * inheritOffsetConstraints (twice as a key mapping, twice as a segment table),
 * which is the same drift hazard the CAM clamp tables had.
 */
function stockEdges(doc: CADDocument): { key: string; a: Vec2; b: Vec2 }[] {
  return (stockEdgeSegments(doc) ?? []).map((s) => ({ key: s.edge.name, a: s.a, b: s.b }));
}

/**
 * Qualify a bare stock point-key ("mid_b", "bl", "top", ...) into the edge ref a
 * `pointOnLine` can actually resolve. A CORNER touches two edges, so this picks
 * the horizontal one — arbitrary, but it has to choose, and bottom/top is the
 * convention the offset inheritance shipped with.
 *
 * Mostly belt-and-braces: for a flat job the `stockEdges` sweep below finds the
 * same edge geometrically, because a point named by a stock key is by definition
 * sitting on that edge. It earns its keep on a ROTARY document, where that sweep
 * is skipped entirely. Worth knowing before "simplifying" it away — and worth
 * knowing that the offset test named for this path actually passes through the
 * geometric sweep (stubbing this function out does not fail it).
 */
function stockEdgeRefForKey(key: string): string | null {
  for (const e of STOCK_EDGES) {
    if (key === e.mid || key === e.name) return `${STOCK_ENTITY_ID}#${e.name}`;
    // A CORNER touches two edges; the first match in canonical winding order
    // wins, which makes bl/br resolve to "bottom" and tl/tr to "top" — the
    // convention the offset inheritance shipped with.
    if (e.corners.includes(key as never)) return `${STOCK_ENTITY_ID}#${e.name}`;
  }
  return null;
}

function inheritOffsetConstraints(parent: Entity, child: Entity, ctx: ToolContext): void {
  if (parent.type !== "line" || child.type !== "line") return;
  const parentLine = parent as LineEntity;
  const childLine = child as LineEntity;

  // 1. Inherit horizontal / vertical constraints
  for (const c of ctx.doc.constraints) {
    if (c.entities?.some((id) => lineRefEntityId(id) === parent.id)) {
      if (c.type === "horizontal" || c.type === "vertical") {
        ctx.doc.addConstraint({
          id: uniqueId("con"),
          type: c.type,
          points: [],
          entities: [child.id],
        });
      }
    }
  }

  // 2. Inherit endpoint boundary/line constraints (pointOnLine or coincident)
  for (const key of ["a", "b"] as const) {
    const parentPt = parentLine[key];
    const childPt = childLine[key];
    const targetIds = new Set<string>();

    for (const c of ctx.doc.constraints) {
      if (c.type === "pointOnLine" && c.points.length === 1) {
        const pRef = c.points[0];
        if (pRef.entityId === parent.id && pRef.key === key) {
          targetIds.add(c.entities[0]);
        }
      } else if (c.type === "coincident" && c.points.length === 2) {
        const p1 = c.points[0];
        const p2 = c.points[1];
        if (p1.entityId === parent.id && p1.key === key) {
          targetIds.add(
            (p2.entityId === STOCK_ENTITY_ID ? stockEdgeRefForKey(p2.key) : null) ?? p2.entityId,
          );
        } else if (p2.entityId === parent.id && p2.key === key) {
          targetIds.add(
            (p1.entityId === STOCK_ENTITY_ID ? stockEdgeRefForKey(p1.key) : null) ?? p1.entityId,
          );
        }
      }
    }

    // Also check stock edges if parentPt touched a stock edge (works whether stockRect is set or fills sheet)
    if (!ctx.doc.isRotary) {
      for (const e of stockEdges(ctx.doc)) {
        if (distToInfiniteLine(parentPt, e.a, e.b) < 1e-3) {
          targetIds.add(`${STOCK_ENTITY_ID}${SEGMENT_SEP}${e.key}`);
        }
      }
    }

    for (const target of targetIds) {
      const sep = target.indexOf("#");
      let targetGeom: { a: Vec2; b: Vec2 } | null = null;
      let effectiveTarget = target;
      if (sep >= 0) {
        const baseId = target.slice(0, sep);
        const suffix = target.slice(sep + 1);
        const base =
          baseId === STOCK_ENTITY_ID
            ? stockRefEntity(ctx.doc)
            : ctx.doc.entities.find((e) => e.id === baseId);
        targetGeom = edgeEndsOf(base, suffix);
      } else if (target === STOCK_ENTITY_ID) {
        if (!ctx.doc.isRotary) {
          const edges = stockEdges(ctx.doc);
          let bestEdge = edges[0];
          let minDist = Infinity;
          for (const e of edges) {
            const d = distToInfiniteLine(parentPt, e.a, e.b);
            if (d < minDist) {
              minDist = d;
              bestEdge = e;
            }
          }
          if (minDist < 1e-3) {
            targetGeom = { a: bestEdge.a, b: bestEdge.b };
            effectiveTarget = `${STOCK_ENTITY_ID}#${bestEdge.key}`;
          }
        }
      } else {
        const e = ctx.doc.entities.find((x) => x.id === target);
        if (e instanceof LineEntity) targetGeom = { a: e.a, b: e.b };
      }

      if (targetGeom) {
        const dLine = distToInfiniteLine(childPt, targetGeom.a, targetGeom.b);
        if (dLine < 1e-3) {
          ctx.doc.addConstraint({
            id: uniqueId("con"),
            type: "pointOnLine",
            points: [{ entityId: child.id, key }],
            entities: [effectiveTarget],
          });
        }
      }
    }
  }
}

/**
 * Why this entity type cannot be offset, or `null` when it can.
 *
 * **One table, not two.** `commitOffset`'s switch below is the fact "these
 * types can be offset"; the tool needs the same fact before the pick, to refuse
 * out loud instead of leading the user through a gesture that commits nothing.
 * Writing that as a separate list of ids is exactly the duplicated-table drift
 * this codebase keeps paying for, so the two are the same record: a `null` here
 * promises a case down there, and a string is the refusal.
 *
 * `Record<EntityType, …>` so adding an entity type is a COMPILE ERROR here
 * until somebody decides whether it offsets — the same trick `ENTITY_TYPES` and
 * `CONSTRAINT_GLYPH` use.
 *
 * This is the silent-refusal class #89 fixed in fillet, chamfer and extend, and
 * it survived here: `commitOffset` had no `default`, while `doc.hitTest` picks
 * any entity with a `distanceTo` — so a bezier or a text object entered the
 * placing phase, opened the Type to Draw field, drew no preview, and committed
 * nothing without a word (#239).
 *
 * The messages name a way forward where there is one — text has a real one,
 * since Explode already converts it to the glyph outlines offset accepts.
 *
 * And they are SHORT on purpose. The status bar carries cursor, zoom, the solve
 * state, the notify and the active tool's hint on one row; the first draft of
 * the bezier line ran to 95 characters and wrapped the whole bar to two lines,
 * which is the trap `tools/shortcuts.ts` already warns about for hints.
 */
// Dictionary keys, looked up when shown so a language switch takes effect.
const OFFSET_REFUSAL: Record<EntityType, string | null> = {
  line: null,
  circle: null,
  ellipse: null,
  polybezier: null,
  arc: null,
  polyline: null,
  rectangle: null,
  bezier: "toolMsgs.offsetBezier",
  text: "toolMsgs.offsetText",
  point: "toolMsgs.offsetPoint",
  image: "toolMsgs.offsetImage",
};

/** Whether Offset can act on this entity at all; the reason when it cannot. */
export function offsetRefusal(entity: Entity): string | null {
  const key = OFFSET_REFUSAL[entity.type];
  return key ? t(key) : null;
}

export function commitOffset(entity: Entity, d: number, ctx: ToolContext): void {
  for (const e of ctx.doc.entities) e.selected = false;

  switch (entity.type) {
    case "line": {
      const l = entity as LineEntity;
      const dx = l.b.x - l.a.x,
        dy = l.b.y - l.a.y;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-10) return;
      const nx = (-dy / len) * d,
        ny = (dx / len) * d;
      const e = new LineEntity({ x: l.a.x + nx, y: l.a.y + ny }, { x: l.b.x + nx, y: l.b.y + ny });
      e.selected = true;
      ctx.doc.add(e);
      inheritOffsetConstraints(l, e, ctx);
      break;
    }
    case "circle": {
      const c = entity as CircleEntity;
      const newR = c.radius + d;
      if (newR <= 0) return;
      const e = new CircleEntity({ ...c.center }, newR);
      e.selected = true;
      ctx.doc.add(e);
      break;
    }
    case "arc": {
      const a = entity as ArcEntity;
      const newR = a.radius + d;
      if (newR <= 0) return;
      const e = new ArcEntity({ ...a.center }, newR, a.startAngle, a.endAngle);
      e.selected = true;
      ctx.doc.add(e);
      break;
    }
    case "polybezier": {
      // Same story as the ellipse: the offset of a cubic is not a cubic, so it
      // comes back as polylines. An OPEN chain gives one open polyline; a
      // closed one can split into several rings or vanish entirely.
      const pb = entity as PolyBezierEntity;
      const pts = pb.outlinePoints();
      if (pts.length < 2) return;
      if (pb.closed) {
        for (const ring of offsetPolygon(pts, d)) {
          const e = new PolylineEntity(ring, true);
          e.selected = true;
          ctx.doc.add(e);
        }
      } else {
        const e = new PolylineEntity(offsetOpenPolyline(pts, d), false);
        e.selected = true;
        ctx.doc.add(e);
      }
      break;
    }
    case "ellipse": {
      // The offset of an ellipse is NOT an ellipse — it is a higher-order curve
      // this model cannot hold — so it comes back as closed polylines, exactly
      // as a shaped rectangle does. One per ring, because a large inward offset
      // can split the shape or erase it.
      const el = entity as EllipseEntity;
      for (const pts of offsetPolygon(el.outlinePoints(), d)) {
        const e = new PolylineEntity(pts, true);
        e.selected = true;
        ctx.doc.add(e);
      }
      break;
    }
    case "polyline": {
      const pl = entity as PolylineEntity;
      if (pl.closed) {
        for (const pts of offsetPolygon(pl.outlinePoints(), d)) {
          const e = new PolylineEntity(pts, true);
          e.selected = true;
          ctx.doc.add(e);
        }
      } else {
        const pts = offsetOpenPolyline(pl.outlinePoints(), d);
        const e = new PolylineEntity(pts, false);
        e.selected = true;
        ctx.doc.add(e);
      }
      break;
    }
    case "rectangle": {
      const r = entity as RectEntity;
      if (needsPolygonOffset(r)) {
        for (const pts of offsetPolygon(r.outlinePoints(), d)) {
          const e = new PolylineEntity(pts, true);
          e.selected = true;
          ctx.doc.add(e);
        }
        break;
      }
      const e = offsetRect(r, d);
      if (!e) return;
      e.selected = true;
      ctx.doc.add(e);
      break;
    }
    default:
      // Unreachable through the tool — `onPointerDown` refuses these at the
      // pick. Kept so this function is safe for any caller and so the switch
      // cannot go back to falling through in silence, which is the whole bug.
      ctx.notify(offsetRefusal(entity) ?? t("toolMsgs.offsetOther"));
      return;
  }

  ctx.doc.emitChange();
}

// ---------------------------------------------------------------------------
// Closed chains
// ---------------------------------------------------------------------------

/**
 * The closed chain the picked entity belongs to, or null when it is not in one.
 *
 * A rectangle drawn as four lines, or one whose corners were filleted into a
 * line/arc ring, is a closed shape to the eye and to CAM — `collectClosedLoops`
 * has always cut it as one — but to this tool it was four unrelated entities,
 * so offsetting it gave one parallel line. This is the same chaining CAM uses,
 * so what the offset follows and what the toolpath cuts are the same ring by
 * construction rather than by two implementations agreeing.
 *
 * Construction geometry is excluded, exactly as `collectClosedLoops` excludes
 * it: it is reference, not part. A construction line therefore always takes the
 * single-entity path, which is what it did before.
 *
 * A loop of ONE entity is not a chain — a self-closing open polyline is its own
 * shape, and its own branch already handles it.
 */
function closedChainOf(doc: CADDocument, entity: Entity): RegionLoop | null {
  // Only an open curve can be part of a chain; a rectangle, circle or closed
  // polyline is already a loop on its own.
  if (
    !(
      entity instanceof LineEntity ||
      entity instanceof ArcEntity ||
      entity instanceof PolylineEntity
    )
  )
    return null;
  if (entity instanceof PolylineEntity && entity.closed) return null;

  const loop = closedChainFrom(
    doc.entities.filter((e) => !e.isConstruction),
    entity.id,
  );
  return loop && loop.ids.length > 1 ? loop : null;
}

/**
 * Signed distance from a closed chain: positive outside, matching the closed
 * polyline and rectangle convention so the cursor picks the side the same way
 * whatever it is over.
 */
function signedOffsetFromChain(chain: RegionLoop, cursor: Vec2): number {
  const d = distToEdges(cursor, chain.verts, true);
  return pointInPolygon(cursor, chain.verts) ? -d : d;
}

/**
 * The chain's offset, as the rings it actually produces.
 *
 * One polyline per ring, because that is what the result IS: a chain of four
 * lines offset inward far enough splits into nothing, and a concave one can
 * split into several — which `offsetPolygon` already models and four
 * independently offset lines could never express.
 */
function offsetChainRings(chain: RegionLoop, d: number): Vec2[][] {
  if (Math.abs(d) < 1e-4) return []; // same dead band buildPreviews uses
  return offsetPolygon(chain.verts, d);
}

/** Add a closed chain's offset to the document, selected. */
export function commitChainOffset(chain: RegionLoop, d: number, ctx: ToolContext): void {
  for (const e of ctx.doc.entities) e.selected = false;
  for (const pts of offsetChainRings(chain, d)) {
    const e = new PolylineEntity(pts, true);
    e.selected = true;
    ctx.doc.add(e);
  }
  ctx.doc.emitChange();
}

/**
 * The distance typed into the Type to Draw field, in mm, or null when the field
 * holds nothing usable.
 *
 * Through `parseLength` with the document's display unit, so a value typed in a
 * document showing inches means inches — the conversion every dialog in this
 * app has had to be fixed for more than once.
 */
function readDistance(raws: string[], ctx: ToolContext): number | null {
  const v = typedLength((raws[0] ?? "").trim(), ctx.doc.displayUnit);
  return v !== null && Number.isFinite(v) && v > 0 ? v : null;
}

// ---------------------------------------------------------------------------
// Tool
// ---------------------------------------------------------------------------

type Phase = "idle" | "placing";

export class OffsetTool implements Tool {
  readonly id = "offset";
  readonly label = "Offset";
  readonly icon = ICONS.offset;

  private phase: Phase = "idle";
  private pickedId: EntityId | null = null;
  private previews: PreviewShape[] = [];
  private lastD = 0;
  /**
   * The closed chain the pick belongs to, found ONCE when it is picked.
   *
   * Chaining walks every entity and tessellates each one, so asking per pointer
   * move would put that on every frame of a drag — the O(n) question asked to
   * make a per-frame decision that has bitten the corner code twice. The shape
   * cannot change between the two clicks of this gesture, so once is enough.
   */
  private chain: RegionLoop | null = null;
  /**
   * An exact distance typed into the Type to Draw field, or null while the
   * distance is whatever the cursor says.
   *
   * A MAGNITUDE, never signed. Which side the copy goes on stays the cursor's
   * job — that is AutoCAD's OFFSET too, where the distance is typed and the
   * side is then picked — so typing 5 and moving across the shape flips the
   * copy from one side to the other without retyping it.
   */
  private typedD: number | null = null;
  /** Last cursor position, so a keystroke can rebuild the preview without one. */
  private cursor: Vec2 | null = null;
  /**
   * Whether Shift was held at the last POINTER event — which is also the last
   * time the preview was drawn.
   *
   * Enter arrives through the Type to Draw field, which has the keyboard and
   * reports no modifiers, so the whole-chain decision cannot be re-read at that
   * moment. Taking the pointer's answer is not a compromise: the preview on
   * screen was built from this same flag, so Enter commits the thing that is
   * being shown. Releasing Shift without moving leaves both unchanged
   * together, which is why they cannot disagree.
   */
  private shift = false;

  onActivate(_ctx: ToolContext): void {
    this.phase = "idle";
    this.pickedId = null;
    this.chain = null;
    this.typedD = null;
    this.cursor = null;
    this.previews = [];
  }

  cancel(ctx: ToolContext): void {
    this.phase = "idle";
    this.pickedId = null;
    this.chain = null;
    this.typedD = null;
    this.cursor = null;
    this.previews = [];
    ctx.closeTypeToDraw();
    ctx.setHint(null);
    ctx.requestRender();
  }

  onPointerDown(e: ToolPointerEvent, ctx: ToolContext): void {
    if (e.button !== 0) return;

    if (this.phase === "idle") {
      const tol = ctx.view.toWorldLen(8);
      const ent = ctx.doc.hitTest(e.worldRaw, tol);
      if (ent) {
        // Refuse HERE, not at the commit click. The whole symptom was being led
        // through the gesture — field open, hint showing, no preview — only for
        // the second click to do nothing. Staying idle leaves the tool ready
        // for another pick, which is what AutoCAD's OFFSET does too.
        //
        // A click on empty space stays silent: that is a miss, not a refusal.
        const why = offsetRefusal(ent);
        if (why) {
          ctx.notify(why);
          return;
        }
        this.pickedId = ent.id;
        this.chain = closedChainOf(ctx.doc, ent);
        this.phase = "placing";
        this.typedD = null;
        this.cursor = e.worldRaw;
        ctx.openTypeToDraw(
          e.world,
          [{ placeholder: t("toolMsgs.distanceUnit", { unit: ctx.doc.displayUnit }) }],
          {
            onCommit: (raws) => this.commitTyped(raws, ctx),
            onCancel: () => this.cancel(ctx),
            onChange: (raws) => {
              this.typedD = readDistance(raws, ctx);
              this.refresh(ctx);
            },
          },
        );
        // Only when there IS one: the table hint already advertises Shift, and
        // this replaces it mid-gesture to confirm a chain was actually found
        // and how much it takes in. A pick with no chain leaves the table hint
        // standing rather than promising something this pick cannot do.
        if (this.chain) ctx.setHint(t("toolMsgs.offsetSide", { n: this.chain.ids.length }));
      }
    } else {
      ctx.closeTypeToDraw();
      // Shift read at the COMMIT click, not the pick: the decision is what this
      // gesture meant, and the preview is what tells the user the modifier is
      // there. Same rule as the Fillet tool's whole-shape Shift.
      //
      // Recomputed here rather than committing the standing `lastD`, because
      // that was measured under the LAST MOVE's modifiers. Pressing Shift
      // between the last move and the click would otherwise offset the whole
      // ring by a distance measured to the single entity — and on a box that
      // often agrees, which is exactly how it would have survived.
      this.cursor = e.worldRaw;
      this.shift = e.shiftKey;
      this.refresh(ctx);

      const ent = ctx.doc.entities.find((en) => en.id === this.pickedId);
      if (ent && Math.abs(this.lastD) > 1e-4) {
        ctx.pushHistory();
        if (this.chain && this.shift) commitChainOffset(this.chain, this.lastD, ctx);
        else commitOffset(ent, this.lastD, ctx);
      }
      this.phase = "idle";
      this.pickedId = null;
      this.chain = null;
      this.typedD = null;
      this.cursor = null;
      this.previews = [];
      ctx.setHint(null);
    }
  }

  onPointerMove(e: ToolPointerEvent, ctx: ToolContext): void {
    if (this.phase !== "placing") return;
    this.cursor = e.worldRaw;
    this.shift = e.shiftKey;
    this.refresh(ctx);
  }

  /**
   * Rebuild `lastD` and the preview from the last known cursor and the typed
   * distance. Called from BOTH the pointer move and a keystroke, so a value
   * typed without moving the mouse redraws — and so the two can never compute
   * the distance differently.
   */
  private refresh(ctx: ToolContext): void {
    const ent = ctx.doc.entities.find((en) => en.id === this.pickedId);
    if (!ent || !this.cursor) {
      if (!ent) this.cancel(ctx);
      return;
    }
    const chained = this.chain && this.shift ? this.chain : null;
    const raw = chained
      ? signedOffsetFromChain(chained, this.cursor)
      : computeSignedOffset(ent, this.cursor);
    // A typed value sets the SIZE; the cursor still chooses the side. With the
    // cursor exactly on the boundary there is no side yet, so it goes outward —
    // which is the answer for a closed shape and a deterministic one for a line.
    const d = this.typedD !== null ? (raw !== null && raw < 0 ? -this.typedD : this.typedD) : raw;
    this.lastD = d ?? 0;

    const shapes: PreviewShape[] =
      d === null
        ? []
        : chained
          ? offsetChainRings(chained, d).map((pts) => ({
              kind: "polyline" as const,
              points: pts,
              closed: true,
            }))
          : buildPreviews(ent, d);
    // The distance, beside the cursor. Without it the only way to know what
    // this offset will be is to make it and measure it — Fillet and Chamfer
    // have both shown their value while dragging all along.
    if (shapes.length > 0 && Math.abs(this.lastD) > 1e-4)
      shapes.push({
        kind: "text",
        pos: this.cursor,
        text: formatLengthWithUnit(Math.abs(this.lastD), ctx.doc.displayUnit),
        dx: 12,
        dy: -12,
      });
    this.previews = shapes;
    ctx.requestRender();
  }

  /** Enter in the Type to Draw field: commit at the typed distance. */
  private commitTyped(raws: string[], ctx: ToolContext): boolean {
    const v = readDistance(raws, ctx);
    if (v === null || v <= 0) return false;
    this.typedD = v;
    this.refresh(ctx);
    const ent = ctx.doc.entities.find((en) => en.id === this.pickedId);
    if (!ent || Math.abs(this.lastD) < 1e-4) return false;
    ctx.pushHistory();
    if (this.chain && this.shift) commitChainOffset(this.chain, this.lastD, ctx);
    else commitOffset(ent, this.lastD, ctx);
    this.cancel(ctx);
    return true;
  }

  getOverlay(): ToolOverlay {
    return { previews: this.previews, selectionRect: null };
  }

  onKeyDown(e: KeyboardEvent, ctx: ToolContext): void {
    if (e.key === "Escape") this.cancel(ctx);
  }
}
