/**
 * Where the selection lies in its part: how far from each edge, and putting it
 * somewhere else by saying how far.
 *
 * "The hole goes 37 from the left edge" is how a drawing says it. The panel had
 * only Cx and Cy, from the origin, so placing one meant adding the part's own
 * position to it first.
 *
 * What is measured is what a drawing would dimension: a round hole and a slot to
 * their centre, anything else to the side that faces the edge. Of several holes,
 * the outermost. A slot can be measured to its sides instead, for the wall left
 * between it and the edge. One click on a slot picks one of the lines it is drawn with; it is the slot that
 * is measured, and moved.
 *
 * A number only moves things, as it does in every other position field. A formula
 * stays, in a hidden dimension like those the other fields keep theirs in, and a
 * dimension on the drawing that said something else is brought up to date.
 */

import { collectClosedLoops } from "../cam/loops";
import { scanParts } from "../cam/nest/nestDoc";
import { boardFrame } from "../cam/parts";
import { selectionBounds } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import type { PointRef } from "../model/constraints";
import { type Dimension, dimensionMeasure, makeDimension } from "../model/dimensions";
import { type CADDocument, docGeo } from "../model/document";
import {
  ArcEntity,
  type Bounds,
  CircleEntity,
  type Entity,
  type EntityId,
  LineEntity,
} from "../model/entities";
import { refsOf } from "../solver/turnFirst";
import { moveSelectionBy } from "./stockPlacement";

export type PartEdge = "left" | "right" | "bottom" | "top";

/** In the order the panel shows them. */
export const PART_EDGES: readonly PartEdge[] = ["left", "right", "bottom", "top"];

export interface InPart {
  outlineIds: EntityId[];
  moverIds: EntityId[];
  /** Whether it is centres that are measured to, not sides. */
  toCentre: boolean;
  /** Whether there is a slot in it, which can be measured to its centre or its sides. */
  hasSlot: boolean;
  part: Bounds;
  /** The box of what is measured to. */
  box: Bounds;
}

/** As close as two points are the same place. */
const SAME = 1e-4;

/**
 * The middle of a slot: two round ends of one size and the two sides between
 * them, as the Slot tool draws it. Null for any other shape.
 */
function slotCentre(loop: readonly Entity[]): Vec2 | null {
  const ends = loop.filter((e) => e instanceof ArcEntity);
  const sides = loop.filter((e) => e instanceof LineEntity);
  if (loop.length !== 4 || ends.length !== 2 || sides.length !== 2) return null;
  const [a, b] = ends.map((e) => e.center);
  const r = ends[0].radius;
  if (Math.abs(ends[1].radius - r) > SAME) return null;
  const long = Math.hypot(b.x - a.x, b.y - a.y);
  if (long < SAME) return null;
  // Both sides run a radius away from the line through the ends' middles, one each side of it.
  const off = (p: Vec2): number => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / long;
  const [s, u] = sides.map((l) => [off(l.a), off(l.b)]);
  if (![...s, ...u].every((d) => Math.abs(Math.abs(d) - r) < 1e-3)) return null;
  if (s[0] * s[1] < 0 || u[0] * u[1] < 0 || s[0] * u[0] > 0) return null;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * The part the whole selection lies in. Null when there is none, when the
 * selection can't be moved in it, or when the part lies at a slant or is round:
 * it has no left edge then. `slotSides` measures a slot to its sides.
 */
export function inPart(doc: CADDocument, slotSides = false): InPart | null {
  const picked = doc.selected;
  if (picked.length === 0) return null;
  const part = scanParts(doc).parts.find((p) => p.entityIds.includes(picked[0].id));
  if (!part) return null;
  const inIt = new Set(part.entityIds.filter((id) => !part.outlineIds.includes(id)));
  if (!picked.every((e) => inIt.has(e.id))) return null;
  const inside = doc.entities.filter((e) => inIt.has(e.id));
  const ids = new Set(picked.map((e) => e.id));
  const loops = collectClosedLoops(inside).filter((l) => l.ids.some((id) => ids.has(id)));
  for (const loop of loops) for (const id of loop.ids) ids.add(id);
  const movers = inside.filter((e) => ids.has(e.id));
  if (!movers.every((e) => doc.isMovable(e))) return null;
  // A block moves as one: what is in it can't be moved against its own outline.
  const outline = new Set(part.outlineIds);
  if (
    doc.groups.some(
      (g) =>
        g.rigid && g.entityIds.some((id) => ids.has(id)) && g.entityIds.some((id) => outline.has(id)),
    )
  )
    return null;

  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const frame = boardFrame(part, byId);
  if (!frame.directed || Math.abs(Math.sin(2 * frame.angle)) > 1e-6) return null;
  const partBox = selectionBounds(part.outlineIds.map((id) => byId.get(id)!));
  const centres = movers.filter((e) => e instanceof CircleEntity).map((c) => c.center);
  const measured = new Set(movers.filter((e) => e instanceof CircleEntity).map((e) => e.id));
  let slots = 0;
  for (const loop of loops) {
    const c = slotCentre(loop.ids.map((id) => byId.get(id)!));
    if (!c) continue;
    slots++;
    centres.push(c);
    for (const id of loop.ids) measured.add(id);
  }
  const allCentres = movers.every((e) => measured.has(e.id));
  const hasSlot = slots > 0 && allCentres;
  const toCentre = allCentres && !(hasSlot && slotSides);
  const box = toCentre ? boxOfPoints(centres) : selectionBounds(movers);
  if (!partBox || !box) return null;
  return {
    outlineIds: part.outlineIds,
    moverIds: [...ids],
    toCentre,
    hasSlot,
    part: partBox,
    box,
  };
}

function boxOfPoints(pts: Vec2[]): Bounds {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    min: { x: Math.min(...xs), y: Math.min(...ys) },
    max: { x: Math.max(...xs), y: Math.max(...ys) },
  };
}

const axisOf = (edge: PartEdge): "x" | "y" => (edge === "left" || edge === "right" ? "x" : "y");
const typeFor = (edge: PartEdge) => (axisOf(edge) === "x" ? "horizontal" : "vertical");
const lowSide = (edge: PartEdge): boolean => edge === "left" || edge === "bottom";
const sideOf = (b: Bounds, edge: PartEdge): number => b[lowSide(edge) ? "min" : "max"][axisOf(edge)];

/** How far the selection is from `edge`. Less than nothing when it sticks out. */
export function distanceFrom(at: InPart, edge: PartEdge): number {
  const d = sideOf(at.box, edge) - sideOf(at.part, edge);
  return lowSide(edge) ? d : -d;
}

const find = (doc: CADDocument, ids: readonly EntityId[]): Entity[] =>
  doc.entities.filter((e) => ids.includes(e.id));

/** Driving dimensions between the selection and its part, and nothing else. */
function between(doc: CADDocument, at: InPart): Dimension[] {
  return doc.dimensions.filter((d) => {
    if (!d.driving) return false;
    const refs = refsOf(d);
    return (
      refs.some((id) => at.moverIds.includes(id)) &&
      refs.some((id) => at.outlineIds.includes(id)) &&
      refs.every((id) => at.moverIds.includes(id) || at.outlineIds.includes(id))
    );
  });
}

/** The dimension that says how far the selection is from `edge`, if one does. */
export function dimensionFrom(doc: CADDocument, at: InPart, edge: PartEdge): Dimension | null {
  const stands = (ref: PointRef | undefined, side: number): boolean => {
    const ent = doc.entities.find((e) => e.id === ref?.entityId);
    if (!ent || !ref) return false;
    try {
      return Math.abs(ent.getPoint(ref.key)[axisOf(edge)] - side) < SAME;
    } catch {
      return false; // a point that is gone
    }
  };
  return (
    between(doc, at).find(
      (d) =>
        d.type === typeFor(edge) &&
        d.points.length === 2 &&
        stands(
          d.points.find((p) => at.moverIds.includes(p.entityId)),
          sideOf(at.box, edge),
        ) &&
        stands(
          d.points.find((p) => at.outlineIds.includes(p.entityId)),
          sideOf(at.part, edge),
        ),
    ) ?? null
  );
}

/** A point of `ents` that stands on `edge` of `box`, to dimension it by. */
function pointOn(ents: Entity[], box: Bounds, edge: PartEdge, centres = false): PointRef | null {
  for (const e of ents)
    for (const p of e.pickablePoints()) {
      // A slot's middle has no name, but the middle of its side is level with it
      // one way and the centre of its end the other. A corner that happens to be
      // level with it would not stay so.
      if (centres && p.key !== "c" && p.key !== "mid") continue;
      if (Math.abs(p.pos[axisOf(edge)] - sideOf(box, edge)) < SAME)
        return { entityId: e.id, key: p.key };
    }
  return null;
}

/**
 * The points a formula for `edge` would hold apart, two by two, or null when there
 * are none: the end of a slot is round, and nothing on it can be named. One pair
 * for each shape that would not come along with another: a hole and the recess
 * round it, or a column of holes. Null too when one of them stands further in than
 * the rest, since the formula does not say how much further.
 */
export function formulaPoints(doc: CADDocument, at: InPart, edge: PartEdge): PointRef[][] | null {
  const part = pointOn(find(doc, at.outlineIds), at.part, edge);
  if (!part) return null;
  const pairs: PointRef[][] = [];
  let left = find(doc, at.moverIds);
  while (left.length > 0) {
    const own = pointOn(left, at.box, edge, at.toCentre);
    if (!own) return null;
    pairs.push([part, own]);
    const led = left.filter((e) => e.id === own.entityId);
    const along = new Set([...led, ...doc.carriedBy(led)].map((e) => e.id));
    left = left.filter((e) => !along.has(e.id));
  }
  return pairs;
}

/** Let go of the formula that keeps the selection its distance from `edge`. */
export function dropFormula(doc: CADDocument, at: InPart, edge: PartEdge): void {
  const d = dimensionFrom(doc, at, edge);
  if (!d) return;
  if (!d.hidden) {
    d.expr = undefined;
    return;
  }
  const ours = between(doc, at).filter((x) => x.hidden && x.type === d.type);
  doc.dimensions = doc.dimensions.filter((x) => !ours.includes(x));
}

/** One way to do it: what to change, and whether that worked once it is solved. */
export interface PlaceAttempt {
  edit: () => void;
  reached: () => boolean;
}

/**
 * Ways to put the selection `value` from `edge`, to be tried in order, each on the
 * drawing as it was. The part never moves for it. With `expr` it stays there as the
 * formula says; `formulaPoints` has to have found something to hold it by.
 */
export function placeAttempts(
  doc: CADDocument,
  at: InPart,
  edge: PartEdge,
  value: number,
  expr?: string,
): PlaceAttempt[] {
  const d = { x: 0, y: 0 };
  d[axisOf(edge)] = (value - distanceFrom(at, edge)) * (lowSide(edge) ? 1 : -1);
  const said = dimensionFrom(doc, at, edge);
  const pairs = (expr && formulaPoints(doc, at, edge)) || [];

  const move = (): void => {
    // Our own formula for this direction, from whichever edge, is what is replaced.
    const old = between(doc, at).filter((x) => x.hidden && x.type === typeFor(edge));
    doc.dimensions = doc.dimensions.filter((x) => !old.includes(x));
    for (const e of find(doc, at.moverIds)) e.selected = true;
    moveSelectionBy(doc, d);
    if (!expr) return;
    const own = doc.dimensions.find((x) => x.id === said?.id);
    if (own) {
      Object.assign(own, { expr, value });
      return;
    }
    for (const points of pairs) {
      doc.dimensions.push(
        makeDimension(typeFor(edge), {
          points,
          value,
          offset: 0,
          driving: true,
          expr,
          hidden: true,
        }),
      );
    }
  };
  /** What a dimension on the drawing says about it is what was just changed. */
  const moveAndUpdate = (): void => {
    move();
    const geo = docGeo(doc);
    for (const x of between(doc, at)) {
      // One that follows a formula stays as it is: nobody said it could go.
      const now = x.expr ? null : dimensionMeasure(x, geo);
      if (now !== null) x.value = now;
    }
  };

  // Nothing is held for the solve. What is small and tied to the selection follows
  // it; anything that would pull it back, or move the part, has a say and is asked.
  const reached = (): boolean => {
    const now = inPart(doc, at.hasSlot && !at.toCentre);
    return (
      now !== null &&
      Math.abs(distanceFrom(now, edge) - value) < 1e-3 &&
      PART_EDGES.every((e) => Math.abs(sideOf(now.part, e) - sideOf(at.part, e)) < 1e-3)
    );
  };
  const edits = expr ? [move] : [move, moveAndUpdate];
  return edits.map((edit) => ({ edit, reached }));
}
