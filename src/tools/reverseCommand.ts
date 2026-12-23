/**
 * Reverse: flip the traversal direction of selected entities, in place.
 *
 * For an OPEN path this is the only control over where a cut starts and which
 * way it runs: `cutDirection` (`climb`/`conventional`) applies to CLOSED
 * profiles and re-orients them by winding (`orientForCut`), but an open curve
 * is machined in the order its points are stored, and there is no other lever.
 * For a CLOSED polyline or curve, reversing moves the start vertex — where a
 * profile lead-in and its tabs land.
 *
 * Circles, ellipses and rectangles are refused: their direction is not stored
 * as a point order (a circle has none, a rectangle derives its winding from two
 * opposite corners), and the CAM side already normalises them by winding, so a
 * Reverse would change nothing anyone can see or cut.
 *
 * Arcs are refused too, for a different reason: an arc is always read
 * counter-clockwise from `startAngle` to `endAngle`, by the canvas, the CAM code
 * and the file format alike, so there is nowhere to store a reversed one.
 * Swapping the angles does not turn it round, it selects the REST of the circle
 * (a 90° arc became 270°). In a mixed selection the arcs are left as they are
 * and counted, so the caller can say so.
 *
 * Reversal preserves point identity where the model has stable ids — a
 * polyline's {@link PolylineEntity.reverse} keeps `vertexIds` in lock-step with
 * `points`, and `reverseNodes` keeps each curve node's id on its own knot — so
 * constraints and dimensions follow the geometry they were attached to. A line
 * and a single cubic have no such ids; reversing one swaps its named endpoints,
 * which is the only way to flip a direction that IS the endpoint order.
 */

import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  type Entity,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
} from "../model/entities";
import { reverseNodes } from "../model/polyBezier";

export interface ReverseOutcome {
  /** How many entities were reversed. */
  reversed: number;
  /** How many selected arcs were left as they are. */
  arcsLeft: number;
  /** Why nothing happened, when nothing did. Null when something reversed. */
  why: string | null;
}

/** Whether this entity stores a meaningful traversal direction. */
export function isReversibleEntity(e: Entity): boolean {
  return (
    e instanceof LineEntity ||
    e instanceof BezierEntity ||
    e instanceof PolylineEntity ||
    e instanceof PolyBezierEntity
  );
}

function reverseEntity(e: Entity): void {
  if (e instanceof LineEntity) {
    const t = e.a;
    e.a = e.b;
    e.b = t;
  } else if (e instanceof BezierEntity) {
    const p0 = e.p0;
    const p1 = e.p1;
    e.p0 = e.p3;
    e.p1 = e.p2;
    e.p2 = p1;
    e.p3 = p0;
  } else if (e instanceof PolylineEntity) {
    e.reverse();
  } else if (e instanceof PolyBezierEntity) {
    reverseNodes(e.nodes);
  }
}

/** The point names a reversal swaps, on the kinds that name them by position. */
function swappedKeys(e: Entity): Record<string, string> | null {
  if (e instanceof LineEntity) return { a: "b", b: "a" };
  if (e instanceof BezierEntity) return { p0: "p3", p3: "p0", p1: "p2", p2: "p1" };
  return null;
}

export function reverseSelected(doc: CADDocument): ReverseOutcome {
  const targets = doc.selected.filter(isReversibleEntity);
  const arcsLeft = doc.selected.filter((e) => e instanceof ArcEntity).length;
  if (targets.length === 0) {
    const why = arcsLeft > 0 ? t("toolMsgs.reverseArc") : t("toolMsgs.reverseSelect");
    return { reversed: 0, arcsLeft, why };
  }
  const swaps = new Map<string, Record<string, string>>();
  for (const e of targets) {
    reverseEntity(e);
    const keys = swappedKeys(e);
    if (keys) swaps.set(e.id, keys);
  }
  // What was attached to an end stays on that end, which now has the other name.
  // Left alone, a joined corner came to mean "this end is at the other corner",
  // and the next solve folded the outline up to make it so.
  for (const { points } of [...doc.constraints, ...doc.dimensions])
    for (const p of points ?? []) p.key = swaps.get(p.entityId)?.[p.key] ?? p.key;
  return { reversed: targets.length, arcsLeft, why: null };
}
