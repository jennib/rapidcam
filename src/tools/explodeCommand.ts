/**
 * Explode: breaks selected rectangles, polylines and curve chains into their
 * parts so each edge can be selected, dimensioned, and constrained on its own.
 *
 * A RectEntity is the simple, whole-shape primitive the Rectangle tool now draws
 * (one editable Width/Height). Exploding it is the "unlock" into the flexible
 * form: four LineEntities wired with the SAME parallel + perpendicular +
 * coincident constraints the old Rectangle tool used to emit up front, so the
 * result is a fully-constrained, rotatable rectangle — you just start locked and
 * unlock on demand.
 *
 * This used to claim "nothing is lost versus the four-line rectangle of before".
 * That was false: every dimension and every point constraint on the rectangle
 * was destroyed by the explode, because replacing the shape left its anchors
 * pointing at an id that no longer existed. They are moved onto the new edges
 * now — see {@link repoint}, which also lists the few anchors that still cannot
 * follow.
 * (Join is a different operation — it chains lines into a closed polyline, not
 * back into a RectEntity.)
 *
 * A polyline explodes into plain, unconstrained segments (its edges carry no
 * implied parallelism). A curve chain explodes into one line per straight run
 * and one BezierEntity per curved segment. Arcs/circles are left untouched.
 *
 * Text explodes into its glyph outlines — the "convert text to curves" every
 * drawing program has, and which Fusion likewise puts on Explode. It is how you
 * edit a letterform, weld overlapping script, or make a design survive a font
 * you no longer have. The outlines are the same ones the cutter already uses
 * (textToContours), so what you get is exactly what would have been machined.
 */

import { textToContours } from "../cam/textOutlines";
import { dist } from "../core/vec2";
import { t } from "../i18n";
import { type Constraint, makeConstraint, type PointRef } from "../model/constraints";
import type { CADDocument } from "../model/document";
import {
  ArcEntity,
  BezierEntity,
  type Entity,
  type EntityId,
  LineEntity,
  PolyBezierEntity,
  PolylineEntity,
  type RectEntity,
  TextEntity,
  carryPartTags,
} from "../model/entities";
import { nodeKey } from "../model/polyBezier";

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
function explodeRectangle(rect: RectEntity): {
  lines: Entity[];
  constraints: Constraint[];
  /** Where each of the rectangle's own point keys now lives. See {@link repoint}. */
  keyMap: Map<string, PointRef>;
} {
  // A shaped rectangle explodes into what it actually IS — straight runs plus a
  // true arc per rounded corner (a chamfer is already a straight run). It cannot
  // take the rigid-rectangle constraint set: those four lines no longer meet,
  // and a corner cut off is not a corner to make coincident. AutoCAD explodes a
  // polyline with bulges the same way, into lines and arcs.
  if (rect.hasShapedOutline()) {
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
      // A cut corner is not a corner any more, so `bl` and friends have nowhere
      // to point. Anything anchored to one is dropped, as it was before.
      keyMap: new Map(),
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
  // The same four corner identities the constraints above are built from, so
  // the two cannot disagree about which line owns which corner.
  const keyMap = new Map<string, PointRef>([
    ["bl", { entityId: bottom.id, key: "a" }],
    ["br", { entityId: bottom.id, key: "b" }],
    ["tr", { entityId: right.id, key: "b" }],
    ["tl", { entityId: top.id, key: "a" }],
    ["mid_b", { entityId: bottom.id, key: "mid" }],
    ["mid_r", { entityId: right.id, key: "mid" }],
    ["mid_t", { entityId: top.id, key: "mid" }],
    ["mid_l", { entityId: left.id, key: "mid" }],
  ]);
  return { lines: [bottom, right, top, left], constraints, keyMap };
}

/**
 * Move every dimension and constraint anchored to `oldId` onto the parts that
 * replaced it.
 *
 * Without this, exploding a rectangle silently destroyed every dimension on it.
 * `doc.remove` prunes references to an id that no longer exists — correctly,
 * that is what keeps a deleted shape from leaving dangling anchors — but the
 * geometry here is not deleted, it is replaced, and the corners are all still
 * there as endpoints of the new lines. The docblock at the top of this file
 * claimed "nothing is lost versus the four-line rectangle of before"; six
 * dimensions and a coincident constraint were, on a plain 40x20 rectangle.
 *
 * What still drops, said plainly rather than left to be discovered: `center`,
 * which no single line has; the `<key>@<t>` anchors a dimension picked partway
 * along an edge carries, since an edge on a line is spelled differently from an
 * edge on a rectangle; and constraints that name the rectangle as a whole
 * (`entities`, e.g. a `fixed`) rather than one of its points — a rectangle's
 * fixedness is not a property of any one of its four edges.
 */
function repoint(doc: CADDocument, oldId: EntityId, keyMap: Map<string, PointRef>): void {
  if (keyMap.size === 0) return;
  const move = (refs: PointRef[] | undefined): void => {
    for (const ref of refs ?? []) {
      if (ref.entityId !== oldId) continue;
      const to = keyMap.get(ref.key);
      if (!to) continue;
      ref.entityId = to.entityId;
      ref.key = to.key;
    }
  };
  for (const d of doc.dimensions) move(d.points);
  for (const c of doc.constraints) move(c.points);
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

/** Below this a handle sits on its knot, so the segment is a straight run. */
const CURVE_STRAIGHT_EPS = 1e-6;

/**
 * Break a curve chain into what it actually IS: one line per straight run
 * (both handles tucked on their knots), one BezierEntity per curved segment.
 *
 * The split is exact — each segment is read straight off the chain, so the
 * parts trace the original with no refit. `keyMap` records where each knot's
 * key (`n<id>`) now lives, so dimensions and point constraints anchored to the
 * curve move onto the parts instead of being pruned by `doc.remove`.
 *
 * What is lost, said plainly: the smooth invariant ACROSS a seam. Each part is
 * an independent entity, so dragging a handle at a former joint no longer turns
 * its partner on the other side.
 */
function explodeCurve(pb: PolyBezierEntity): { parts: Entity[]; keyMap: Map<string, PointRef> } {
  const nodes = pb.liveNodes(); // freeze a fitted curve's handles before reading segments
  const parts: Entity[] = [];
  const keyMap = new Map<string, PointRef>();
  const count = pb.segmentCount();
  for (let i = 0; i < count; i++) {
    const seg = pb.segment(i);
    if (!seg) continue;
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    const straight =
      dist(seg[1], seg[0]) < CURVE_STRAIGHT_EPS && dist(seg[2], seg[3]) < CURVE_STRAIGHT_EPS;
    const ent = straight
      ? new LineEntity(seg[0], seg[3])
      : new BezierEntity(seg[0], seg[1], seg[2], seg[3]);
    parts.push(ent);
    const aKey = straight ? "a" : "p0";
    const bKey = straight ? "b" : "p3";
    if (!keyMap.has(nodeKey(a.id))) keyMap.set(nodeKey(a.id), { entityId: ent.id, key: aKey });
    if (!keyMap.has(nodeKey(b.id))) keyMap.set(nodeKey(b.id), { entityId: ent.id, key: bKey });
  }
  return { parts, keyMap };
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
  const repoints: { oldId: EntityId; keyMap: Map<string, PointRef> }[] = [];
  let fontMissing = false;

  for (const e of selected) {
    let parts: Entity[];
    if (e.type === "rectangle") {
      const r = explodeRectangle(e as RectEntity);
      parts = r.lines;
      constraints.push(...r.constraints);
      if (r.keyMap.size > 0) repoints.push({ oldId: e.id, keyMap: r.keyMap });
    } else if (e.type === "polyline") {
      parts = explodePolyline(e as PolylineEntity);
    } else if (e instanceof PolyBezierEntity) {
      const r = explodeCurve(e);
      parts = r.parts;
      if (r.keyMap.size > 0) repoints.push({ oldId: e.id, keyMap: r.keyMap });
    } else if (e instanceof TextEntity) {
      parts = explodeText(e);
      // Distinguishable from "text explodes to nothing": no font, no outlines.
      if (parts.length === 0) fontMissing = true;
    } else {
      continue; // arcs/circles/points are left as-is
    }
    if (parts.length === 0) continue;
    for (const part of parts) {
      part.layerId = e.layerId;
      part.isConstruction = e.isConstruction;
      carryPartTags(e, part);
      part.selected = true;
    }
    toRemove.push(e.id);
    toAdd.push(...parts);
  }

  if (toRemove.length === 0) {
    // Refusing in silence is the bug this shares with fillet, chamfer and
    // extend: the command runs, the drawing does not change, and nothing says
    // why. AutoCAD answers the same way ("1 was not able to be exploded").
    if (fontMissing) return { exploded: 0, why: t("toolMsgs.explodeFont") };
    if (selected.length === 0) return { exploded: 0, why: t("toolMsgs.explodeSelect") };
    return {
      exploded: 0,
      why: t("toolMsgs.explodeNothing"),
    };
  }
  // Order is load-bearing, and getting it wrong makes `repoint` silently inert.
  // `doc.remove` prunes every reference to an id that is no longer in
  // `doc.entities` — so the new lines have to BE there before the anchors are
  // moved onto them, and the old shape can only go once they have moved. Add,
  // repoint, then remove.
  for (const ln of toAdd) doc.addPiece(ln);
  for (const r of repoints) repoint(doc, r.oldId, r.keyMap);
  for (const id of toRemove) doc.remove(id);
  for (const c of constraints) doc.addConstraint(c);
  return { exploded: toRemove.length, why: null };
}
