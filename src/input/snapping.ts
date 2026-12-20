/**
 * Snap resolution.
 *
 * Given the raw cursor position, returns where the cursor should actually be
 * placed. Object snaps (endpoints, midpoints, centres, …) win when the cursor is
 * within a pixel tolerance; otherwise, if grid snapping is on, the cursor snaps
 * to the nearest minor grid intersection.
 */

import { type Vec2, dist, sub, dot, add, scale } from "../core/vec2";
import { angleInArc, flattenBezier } from "../core/geom";
import {
  type SnapPoint,
  type SnapKind,
  type EntityId,
  ArcEntity,
  BezierEntity,
  CircleEntity,
  EllipseEntity,
  PolyBezierEntity,
  LineEntity,
  PolylineEntity,
  RECT_EDGE_KEYS,
  RectEntity,
} from "../model/entities";
import { type CADDocument, STOCK_ENTITY_ID, resolveOrigin } from "../model/document";
import type { Viewport } from "../view/viewport";
import { computeGrid, snapToGridLine } from "../view/grid";
import { intersectionsNear } from "../core/intersect";

/**
 * The marker shape drawn for each kind of snap.
 *
 * These are AutoCAD's object-snap markers, and a CAD user reads them without
 * looking at any label — which is exactly why getting one wrong is worse than
 * having no marker: a diamond means QUADRANT to anyone who has used AutoCAD,
 * and RapidCAM was drawing a diamond for "somewhere along this line" while
 * drawing the actual quadrant as a square, indistinguishable from an endpoint.
 * Someone reaching for the top of a circle got a point on its rim near the top.
 *
 * A table rather than a switch in the renderer, so the convention is stated in
 * one place and can be tested without a canvas.
 */
export type SnapGlyph = "square" | "triangle" | "circle" | "diamond" | "cross" | "hourglass";

export const SNAP_GLYPHS: Record<SnapKind, SnapGlyph> = {
  endpoint: "square",
  vertex: "square", // a polyline's vertex IS an endpoint as far as the eye cares
  midpoint: "triangle",
  center: "circle",
  quadrant: "diamond",
  intersection: "cross",
  pointOnLine: "hourglass",
  nearest: "hourglass",
};

/**
 * The point on segment a→b closest to `p`, clamped to the segment's ends.
 *
 * This projection was written out three times — for a line, for each edge of a
 * rectangle, and for each edge of the stock rect — and adding polylines would
 * have made it five. One copy now; the callers differ only in which segments
 * they offer and what they name them.
 */
function projectOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dir = sub(b, a);
  const lenSq = dot(dir, dir);
  const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, dot(sub(p, a), dir) / lenSq)) : 0;
  return add(a, scale(dir, t));
}

/**
 * The point on a circle's rim closest to `p`, or on an arc's rim when the
 * bearing falls inside its sweep.
 *
 * **Null outside an arc's sweep, rather than clamped to an end.** The nearest
 * point on a clamped arc IS one of its endpoints, and those are already offered
 * as `endpoint` snaps at a higher priority with their own marker. Returning
 * them here would report an endpoint under the "somewhere along this" glyph.
 *
 * Null too at the exact centre, where every rim point is equidistant and there
 * is no nearest one to name.
 */
function projectOnRim(
  p: Vec2,
  center: Vec2,
  radius: number,
  sweep?: { startAngle: number; endAngle: number },
): Vec2 | null {
  const d = sub(p, center);
  const r = Math.hypot(d.x, d.y);
  if (r < 1e-9 || radius <= 0) return null;
  const theta = Math.atan2(d.y, d.x);
  if (sweep && !angleInArc(theta, sweep.startAngle, sweep.endAngle)) return null;
  return { x: center.x + (d.x / r) * radius, y: center.y + (d.y / r) * radius };
}

/** Clamp `raw` to the nearest cardinal axis (H or V) through `start`. */
export function orthoSnap(start: Vec2, raw: Vec2): Vec2 {
  const dx = raw.x - start.x;
  const dy = raw.y - start.y;
  return Math.abs(dx) >= Math.abs(dy) ? { x: raw.x, y: start.y } : { x: start.x, y: raw.y };
}

/**
 * Snap the vector from `origin` to `raw` onto the nearest multiple of `stepRad`,
 * keeping its length — a pen handle pulled with Shift held lands on a 45° step.
 *
 * NOT `orthoSnap`, which clamps to the nearer cardinal axis. A handle wants the
 * whole 45° lattice — 0°, 45°, 90°, … — the way Illustrator constrains a handle
 * drag with Shift, and `orthoSnap` cannot express a diagonal. Two different
 * questions, side by side on purpose.
 */
export function snapAngleSteps(origin: Vec2, raw: Vec2, stepRad: number): Vec2 {
  const dx = raw.x - origin.x;
  const dy = raw.y - origin.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9 || stepRad <= 0) return { x: raw.x, y: raw.y };
  const snapped = Math.round(Math.atan2(dy, dx) / stepRad) * stepRad;
  return {
    x: origin.x + len * Math.cos(snapped),
    y: origin.y + len * Math.sin(snapped),
  };
}

/**
 * Chord tolerance, in mm, when a bezier is flattened to answer a body snap.
 *
 * Matches what `core/intersect.ts` already flattens curves at for crossings, so
 * the point the cursor snaps to and the point a crossing reports are the same
 * approximation of the curve rather than two that disagree near the tolerance.
 */
const BEZIER_SNAP_TOLERANCE_MM = 0.1;

/** How near an axis counts as on it, in mm. */
const ORTHO_EPS = 1e-6;

/**
 * The horizontal/vertical constraint a freshly drawn segment earns, if any.
 *
 * Deliberately a hair's breadth and not a few degrees: a segment lands here
 * EXACTLY axial or not at all. Shift-drag runs through `orthoSnap` above, and a
 * typed 0°/90° is exact to within `cos(π/2) = 6e-17` times the length — so the
 * constraint is added precisely when the user asked for one, and a line dragged
 * freehand to *look* horizontal keeps the angle it was drawn at rather than
 * being silently straightened by the solver a moment later.
 *
 * (Fusion and SolidWorks go further and infer an axis while you drag, snapping
 * to it with a glyph at the cursor. That is a feature rather than a tolerance:
 * it needs the cursor-side feedback and a suppress modifier to be safe, or it
 * silently alters deliberately-tapered geometry.)
 *
 * Shared because the line tool and the polyline tool both draw segments, and
 * one rule written twice is a rule nothing keeps in agreement.
 */
export function orthoConstraintFor(a: Vec2, b: Vec2): "horizontal" | "vertical" | null {
  if (Math.abs(a.y - b.y) < ORTHO_EPS) return "horizontal";
  if (Math.abs(a.x - b.x) < ORTHO_EPS) return "vertical";
  return null;
}

export interface SnapResult {
  /** Final world position to use. */
  world: Vec2;
  /** Object snap that was hit, if any (for the on-screen marker). */
  snap: SnapPoint | null;
}

/**
 * How close two snap points must draw, in screen pixels, to count as one spot.
 * Half a pixel: closer than that they are one marker to the eye, and the solver's
 * own residue (~1e-4 mm) is far below it at any zoom a person works at.
 */
const COLOCATED_PX = 0.5;

export class SnapEngine {
  gridEnabled = true;
  objectSnapEnabled = true;
  /**
   * Object-snap pickup radius in screen pixels. Briefly raised to 12 alongside
   * the edge/body snap; that widened EVERY snap in the app, not just the new
   * one, which is a separate behaviour change from adding a new snap kind.
   * Back to 10 — give the body snap its own constant if it needs more reach.
   */
  pixelTolerance = 10;

  resolve(screen: Vec2, view: Viewport, doc: CADDocument, exclude?: Set<EntityId>): SnapResult {
    const rawWorld = view.screenToWorld(screen);

    // 1) Object snaps (highest priority).
    if (this.objectSnapEnabled) {
      let best: SnapPoint | null = null;
      let bestPx = this.pixelTolerance;
      let bestKeyed: SnapPoint | null = null;
      let bestKeyedPx = this.pixelTolerance;
      for (const sp of doc.snapPoints(exclude)) {
        const d = dist(view.worldToScreen(sp.pos), screen);
        if (d <= bestPx) {
          bestPx = d;
          best = sp;
        }
        if (sp.key && d <= bestKeyedPx) {
          bestKeyedPx = d;
          bestKeyed = sp;
        }
      }
      // Two snap points can sit on one spot — an arc's start is also its
      // quadrant when it begins on an axis; a corner is another arc's quadrant —
      // and the loop above lets whichever comes LAST win a tie. Quadrants,
      // midpoints and the like carry no `key`, so when one won, the cursor
      // showed a snap, the tool read "nothing to constrain to", and the point
      // landed on the corner attached to nothing: it looks joined and drifts
      // apart the moment anything moves. Where a point that CAN be constrained
      // is under the one that won, take it — at that spot they are the same
      // place to the eye, and only one of them can hold anything.
      if (
        best &&
        !best.key &&
        bestKeyed &&
        dist(view.worldToScreen(best.pos), view.worldToScreen(bestKeyed.pos)) < COLOCATED_PX
      ) {
        best = bestKeyed;
      }
      // Intersection snaps rank just below exact points: a real vertex on/near
      // the crossing keeps priority, but otherwise the crossing wins.
      //
      // "Keeps priority" used to be a strict `<` on distance, which is a tie-break
      // and not a rule: a crossing is solved numerically and a vertex is stored, so
      // where an arc runs through a corner the two differ by solver residue and the
      // crossing lands a hair NEARER the cursor. It won, an arc tool read "an
      // intersection, nothing to attach to", and the third arc of a Reuleaux
      // triangle was centred on its corner and joined to nothing. Now a crossing
      // that sits on a point that can be constrained defers to it.
      const tolWorld = view.toWorldLen(this.pixelTolerance);
      for (const h of intersectionsNear(this.snappableEntities(doc, exclude), rawWorld, tolWorld)) {
        const d = dist(view.worldToScreen(h.pos), screen);
        if (d < bestPx) {
          if (
            best?.key &&
            dist(view.worldToScreen(h.pos), view.worldToScreen(best.pos)) < COLOCATED_PX
          ) {
            continue;
          }
          bestPx = d;
          // `crossIds` is what lets a tool CONSTRAIN to the crossing rather than
          // merely land on it — see autoJoin in tools/lineTool.ts.
          best = { pos: { ...h.pos }, kind: "intersection", entityId: "", crossIds: h.ids };
        }
      }

      // Body snap: with no endpoint, midpoint, centre, quadrant, vertex or
      // intersection close by, land "somewhere along" whatever is under the
      // cursor. AutoCAD calls this NEArest, and it only worked on straight
      // lines and rectangle edges here — hovering a circle's rim, an arc, a
      // polyline segment or a bezier snapped to nothing at all (#240).
      //
      // Two kinds come out of this, naming the SHAPE of the body:
      //
      //   pointOnLine — a straight body: a line, a rectangle or stock edge, or
      //     a polyline segment. Segments carry the start-vertex id as `edgeKey`
      //     because that is what `segmentByStartVertexId` resolves and what
      //     survives a vertex insert; a bare polyline or rectangle id would
      //     resolve to nothing.
      //
      //   nearest — a curved body: a circle or arc rim, or a bezier.
      //
      // Both are CONSTRAINED, not merely landed on — `autoJoin`
      // (tools/lineTool.ts) picks the constraint from the ENTITY, so a rim gets
      // `pointOnCircle`/`pointOnArc` and a straight body gets `pointOnLine`.
      // The kind here is about what the user is pointing at, not about what the
      // tool is allowed to do with it. (A bezier still gets none: there is no
      // `pointOnBezier`, and an inert constraint is worse than none.)
      //
      // Shipping the curve snaps WITHOUT that wiring was a mistake worth
      // recording: before them a rim did not snap at all, so a loose point
      // looked loose. Snapping without constraining put the point exactly on
      // the rim and attached to nothing — "looked parametric and was not", the
      // report behind test/snapAutoConstrain.test.ts.
      if (!best) {
        /** Offer a candidate; keeps the nearest within the pickup radius. */
        const consider = (
          pos: Vec2,
          kind: SnapKind,
          entityId: EntityId,
          edgeKey?: string,
        ): void => {
          const px = dist(view.worldToScreen(pos), screen);
          if (px <= bestPx) {
            bestPx = px;
            best = edgeKey ? { pos, kind, entityId, edgeKey } : { pos, kind, entityId };
          }
        };

        for (const e of this.snappableEntities(doc, exclude)) {
          if (e instanceof LineEntity) {
            consider(projectOnSegment(rawWorld, e.a, e.b), "pointOnLine", e.id);
          } else if (e instanceof RectEntity) {
            // corners() runs bl, br, tr, tl — so edge i spans the same sides
            // RectEntity.snapPoints names mid_b, mid_r, mid_t, mid_l.
            const c = e.corners();
            for (let i = 0; i < 4; i++) {
              const pos = projectOnSegment(rawWorld, c[i], c[(i + 1) % 4]);
              consider(pos, "pointOnLine", e.id, RECT_EDGE_KEYS[i]);
            }
          } else if (e instanceof PolylineEntity) {
            // Keyed by the segment's START VERTEX id — what
            // `segmentByStartVertexId` resolves, and what survives a vertex
            // insert. `intersect.ts` keys its polyline segments the same way.
            for (let i = 0; i < e.segmentCount(); i++) {
              const [a, b] = e.segment(i);
              consider(projectOnSegment(rawWorld, a, b), "pointOnLine", e.id, e.vertexIds[i]);
            }
          } else if (e instanceof CircleEntity) {
            const pos = projectOnRim(rawWorld, e.center, e.radius);
            if (pos) consider(pos, "nearest", e.id);
          } else if (e instanceof ArcEntity) {
            const pos = projectOnRim(rawWorld, e.center, e.radius, e);
            if (pos) consider(pos, "nearest", e.id);
          } else if (e instanceof PolyBezierEntity) {
            // `nearest`, not `pointOnLine`: a cubic is a curved body, and no
            // constraint can hold a point on one — see the kinds note above.
            const pts = e.outlinePoints();
            const n = pts.length;
            const count = e.closed ? n : n - 1;
            for (let i = 0; i < count; i++) {
              consider(projectOnSegment(rawWorld, pts[i], pts[(i + 1) % n]), "nearest", e.id);
            }
          } else if (e instanceof EllipseEntity) {
            // Projected onto the OUTLINE rather than solved analytically: the
            // nearest point on an ellipse has no closed form, and this is the
            // same tessellation the canvas draws, so the snap lands on the
            // curve the user can see.
            const pts = e.outlinePoints();
            for (let i = 0; i < pts.length; i++) {
              consider(
                projectOnSegment(rawWorld, pts[i], pts[(i + 1) % pts.length]),
                "nearest",
                e.id,
              );
            }
          } else if (e instanceof BezierEntity) {
            // Flattened, as intersect.ts already flattens it for crossings.
            const pts = flattenBezier(e.p0, e.p1, e.p2, e.p3, BEZIER_SNAP_TOLERANCE_MM);
            for (let i = 0; i < pts.length - 1; i++) {
              consider(projectOnSegment(rawWorld, pts[i], pts[i + 1]), "nearest", e.id);
            }
          }
        }

        if (doc.stockRect && !doc.isRotary) {
          const r = doc.stockRect;
          const c = [
            { x: r.x, y: r.y },
            { x: r.x + r.width, y: r.y },
            { x: r.x + r.width, y: r.y + r.height },
            { x: r.x, y: r.y + r.height },
          ];
          for (let i = 0; i < 4; i++) {
            const pos = projectOnSegment(rawWorld, c[i], c[(i + 1) % 4]);
            consider(pos, "pointOnLine", STOCK_ENTITY_ID, RECT_EDGE_KEYS[i]);
          }
        }
      }

      if (best) return { world: { ...best.pos }, snap: best };
    }

    // 2) Grid snap to nearest minor intersection.
    if (this.gridEnabled) {
      const step = computeGrid(view.scale, doc.displayUnit).minorMM;
      // Guard the divisor: a zero/non-finite step would poison rawWorld with NaN
      // and corrupt the snap state. It shouldn't happen (scale is clamped > 0), but
      // rounding to an unusable grid is never worth a NaN — fall back to the raw point.
      // Counted from the work origin, like the drawn lines and the rulers
      // (gridTicks): a point that snaps must land on a line you can see.
      if (step > 0) {
        const { ox, oy } = resolveOrigin(doc);
        return {
          world: {
            x: snapToGridLine(rawWorld.x, step, ox),
            y: snapToGridLine(rawWorld.y, step, oy),
          },
          snap: null,
        };
      }
    }

    return { world: rawWorld, snap: null };
  }

  /**
   * Snap an entity-drag delta. `movedPoints` are the dragged selection's snap
   * points captured at drag start; each is tested at `point + delta` against
   * the other entities' snap points (same priority and pixel tolerance as
   * {@link resolve}), falling back to quantising the first moved point to the
   * grid. Returns the corrected delta plus the matched target for the marker.
   */
  resolveDrag(
    delta: Vec2,
    movedPoints: Vec2[],
    view: Viewport,
    doc: CADDocument,
    exclude: Set<EntityId>,
  ): { delta: Vec2; snap: SnapPoint | null } {
    let bestCorr: Vec2 | null = null;
    let bestPx = this.pixelTolerance;
    let bestSnap: SnapPoint | null = null;

    if (this.objectSnapEnabled) {
      const targets = doc.snapPoints(exclude);
      for (const mp of movedPoints) {
        const cx = mp.x + delta.x;
        const cy = mp.y + delta.y;
        for (const t of targets) {
          const px = Math.hypot(t.pos.x - cx, t.pos.y - cy) * view.scale;
          if (px <= bestPx) {
            bestPx = px;
            bestCorr = { x: t.pos.x - cx, y: t.pos.y - cy };
            bestSnap = t;
          }
        }
      }
    }

    if (!bestCorr && this.gridEnabled && movedPoints.length > 0) {
      const step = computeGrid(view.scale, doc.displayUnit).minorMM;
      const cx = movedPoints[0].x + delta.x;
      const cy = movedPoints[0].y + delta.y;
      const { ox, oy } = resolveOrigin(doc);
      bestCorr = {
        x: snapToGridLine(cx, step, ox) - cx,
        y: snapToGridLine(cy, step, oy) - cy,
      };
    }

    return bestCorr
      ? { delta: { x: delta.x + bestCorr.x, y: delta.y + bestCorr.y }, snap: bestSnap }
      : { delta, snap: null };
  }

  /** Entities eligible for intersection snapping: visible layers, not excluded. */
  private snappableEntities(doc: CADDocument, exclude?: Set<EntityId>) {
    return doc.entities.filter((e) => {
      if (exclude?.has(e.id)) return false;
      const layer = doc.layerFor(e);
      return layer.visible;
    });
  }
}
