/**
 * Explode: breaks selected rectangles and polylines into individual line
 * segments so each edge can be selected, dimensioned, and constrained on its own.
 *
 * A RectEntity is the simple, whole-shape primitive the Rectangle tool now draws
 * (one editable Width/Height). Exploding it is the "unlock" into the flexible
 * form: four LineEntities wired with the SAME parallel + perpendicular +
 * coincident constraints the old Rectangle tool used to emit up front, so the
 * result is a fully-constrained, rotatable rectangle — nothing is lost versus
 * the four-line rectangle of before, you just start locked and unlock on demand.
 * (Join is a different operation — it chains lines into a closed polyline, not
 * back into a RectEntity.)
 *
 * A polyline explodes into plain, unconstrained segments (its edges carry no
 * implied parallelism). Arcs/circles/beziers are left untouched.
 *
 * Text explodes into its glyph outlines — the "convert text to curves" every
 * drawing program has, and which Fusion likewise puts on Explode. It is how you
 * edit a letterform, weld overlapping script, or make a design survive a font
 * you no longer have. The outlines are the same ones the cutter already uses
 * (textToContours), so what you get is exactly what would have been machined.
 */

import {
  ArcEntity,
  type Entity,
  type EntityId,
  LineEntity,
  PolylineEntity,
  type RectEntity,
  TextEntity,
} from "../model/entities";
import { textToContours } from "../cam/textOutlines";
import { type Constraint, makeConstraint } from "../model/constraints";
import type { CADDocument } from "../model/document";

/**
 * Four edge lines of `rect` plus the constraint set that makes them a rigid,
 * rotatable rectangle. Edge directions and endpoint keys match the historical
 * Rectangle tool exactly (bottom bl→br, right br→tr, top tl→tr, left bl→tl), so
 * the coincident corner links line up:
 *   bl: bottom.a = left.a   br: bottom.b = right.a
 *   tr: right.b  = top.b    tl: top.a    = left.b
 * plus bottom∥top, left∥right, bottom⊥left. Together: 4 lines with 5 DOF
 * (position + width + height + rotation), the same as a hand-drawn rectangle.
 */
function explodeRectangle(rect: RectEntity): { lines: Entity[]; constraints: Constraint[] } {
  // A shaped rectangle explodes into what it actually IS — straight runs plus a
  // true arc per rounded corner (a chamfer is already a straight run). It cannot
  // take the rigid-rectangle constraint set: those four lines no longer meet,
  // and a corner cut off is not a corner to make coincident. AutoCAD explodes a
  // polyline with bulges the same way, into lines and arcs.
  if (rect.hasShapedCorners()) {
    return {
      lines: rect.outlineParts().map((p) =>
        p.kind === "line"
          ? new LineEntity(p.a, p.b)
          : // ArcEntity is always CCW from start to end, so a cove — walked
            // clockwise round the ring — is stored with its ends swapped.
            new ArcEntity(
              p.center,
              p.radius,
              p.ccw ? p.startAngle : p.endAngle,
              p.ccw ? p.endAngle : p.startAngle,
            ),
      ),
      constraints: [],
    };
  }

  const [bl, br, tr, tl] = rect.corners();
  const bottom = new LineEntity(bl, br);
  const right = new LineEntity(br, tr);
  const top = new LineEntity(tl, tr);
  const left = new LineEntity(bl, tl);

  const coin = (e1: LineEntity, k1: string, e2: LineEntity, k2: string): Constraint =>
    makeConstraint("coincident", {
      points: [
        { entityId: e1.id, key: k1 },
        { entityId: e2.id, key: k2 },
      ],
    });

  const constraints: Constraint[] = [
    makeConstraint("parallel", { entities: [bottom.id, top.id] }),
    makeConstraint("parallel", { entities: [left.id, right.id] }),
    makeConstraint("perpendicular", { entities: [bottom.id, left.id] }),
    coin(bottom, "a", left, "a"), // bottom-left
    coin(bottom, "b", right, "a"), // bottom-right
    coin(right, "b", top, "b"), // top-right
    coin(top, "a", left, "b"), // top-left
  ];
  return { lines: [bottom, right, top, left], constraints };
}

/** Plain (unconstrained) segments of an open or closed polyline. */
function explodePolyline(pl: PolylineEntity): LineEntity[] {
  // The boundary, not the vertex list: exploding is meant to hand back what the
  // shape actually IS, which is how the rectangle branch above treats a shaped
  // corner (lines plus a true arc, as AutoCAD explodes a polyline with bulges).
  const pts = pl.outlinePoints();
  const out: LineEntity[] = [];
  const n = pts.length;
  const count = pl.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    out.push(new LineEntity(pts[i], pts[(i + 1) % n]));
  }
  return out;
}

/**
 * Explode selected rectangles/polylines into line segments. A rectangle also
 * gains the constraint set that keeps it a rectangle (see {@link explodeRectangle}).
 * Returns true if anything changed. Caller must pushHistory() before invoking and
 * re-solve afterwards (app.explodeSelectedEntities does both).
 */
/**
 * One closed polyline per glyph contour, in world mm.
 *
 * Deliberately not welded into one shape: the counter of an "O" is a separate
 * ring, and keeping the rings apart is what lets the cutter (and the user) tell
 * a hole from a boundary. Illustrator and Fusion both hand back the contours
 * this way.
 *
 * Empty when the font has not loaded, which the caller must report rather than
 * swallow — the text is on screen as a placeholder box and "nothing happened"
 * would be indistinguishable from a refusal.
 */
function explodeText(t: TextEntity): Entity[] {
  return textToContours(t).map((c) => new PolylineEntity(c.points, c.closed));
}

export interface ExplodeOutcome {
  /** How many entities were replaced by their parts. */
  exploded: number;
  /** Why nothing happened, when nothing did. Null when something exploded. */
  why: string | null;
}

export function explodeSelected(doc: CADDocument): ExplodeOutcome {
  const selected = doc.entities.filter((e) => e.selected);
  const toRemove: EntityId[] = [];
  const toAdd: Entity[] = [];
  const constraints: Constraint[] = [];
  let fontMissing = false;

  for (const e of selected) {
    let lines: Entity[];
    if (e.type === "rectangle") {
      const r = explodeRectangle(e as RectEntity);
      lines = r.lines;
      constraints.push(...r.constraints);
    } else if (e.type === "polyline") {
      lines = explodePolyline(e as PolylineEntity);
    } else if (e instanceof TextEntity) {
      lines = explodeText(e);
      // Distinguishable from "text explodes to nothing": no font, no outlines.
      if (lines.length === 0) fontMissing = true;
    } else {
      continue; // arcs/circles/beziers/points are left as-is
    }
    if (lines.length === 0) continue;
    for (const ln of lines) {
      ln.layerId = e.layerId;
      ln.isConstruction = e.isConstruction;
      ln.selected = true;
    }
    toRemove.push(e.id);
    toAdd.push(...lines);
  }

  if (toRemove.length === 0) {
    // Refusing in silence is the bug this shares with fillet, chamfer and
    // extend: the command runs, the drawing does not change, and nothing says
    // why. AutoCAD answers the same way ("1 was not able to be exploded").
    if (fontMissing) return { exploded: 0, why: "Load the font before exploding this text." };
    if (selected.length === 0) return { exploded: 0, why: "Select something to explode." };
    return {
      exploded: 0,
      why: "Nothing here can be exploded — lines, circles and arcs are already single objects.",
    };
  }
  for (const id of toRemove) doc.remove(id);
  // Lines must exist before their constraints reference them.
  for (const ln of toAdd) doc.add(ln);
  for (const c of constraints) doc.addConstraint(c);
  return { exploded: toRemove.length, why: null };
}
