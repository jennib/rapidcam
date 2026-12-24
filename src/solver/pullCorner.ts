/**
 * Pulling a corner of an outline that has level and upright lines in it.
 *
 * In a drag, what isn't dragged is held in place far harder than the dragged point
 * is pulled, so that the far end of a line of fixed length stays put. The corner of
 * an outline drawn with straight lines was held twice over: the upright line's
 * other end would not move sideways, nor the level line's up or down. So where those
 * two met it could not be moved at all, by any distance, and nothing said why.
 *
 * What has to come along is known beforehand: everything as far to the right as the
 * corner by an upright line, everything as high by a level one. Those points start
 * where the corner is going, and the solver only has to agree. If it doesn't, because
 * a dimension holds the width, that direction is left alone and the other still moves.
 */

import type { Vec2 } from "../core/vec2";
import { type Constraint, lineRefEntityId, type PointRef, SEGMENT_SEP } from "../model/constraints";
import { type CADDocument, ORIGIN_ENTITY_ID, STOCK_ENTITY_ID } from "../model/document";
import { type Entity, LineEntity, PolylineEntity } from "../model/entities";
import { unmet } from "./placeFirst";
import { remember } from "./turnFirst";

/** Points, as `id:key`, that start at a new x or y. */
export type Pull = ReadonlyMap<string, Partial<Vec2>>;

type Axis = "x" | "y";
/** How near to where it should be, in mm, a point of the outline has to end up. */
const THERE = 1e-2;
/** What makes two points equally far right, and equally high. */
const LOCKS: Record<Axis, Constraint["type"]> = { x: "vertical", y: "horizontal" };

const nameOf = (p: PointRef) => `${p.entityId}:${p.key}`;

/** The two ends of a line, or of one segment of a polyline. */
function endsOf(ref: string, byId: Map<string, Entity>): string[] {
  const id = lineRefEntityId(ref);
  const ent = byId.get(id);
  if (ent instanceof LineEntity) return [`${id}:a`, `${id}:b`];
  if (!(ent instanceof PolylineEntity) || !ref.includes(SEGMENT_SEP)) return [];
  const i = ent.vertexIds.indexOf(ref.slice(id.length + SEGMENT_SEP.length));
  if (i < 0 || (i === ent.vertexIds.length - 1 && !ent.closed)) return [];
  return [i, (i + 1) % ent.vertexIds.length].map((n) => `${id}:v${ent.vertexIds[n]}`);
}

interface Corner {
  /** Per direction, the points that go with it, or null if one of them can't. */
  along: Record<Axis, Set<string> | null>;
  /** Every point of the outline it is a corner of. */
  outline: Set<string>;
}

/** How many lines end at a point. */
function linesAt(at: string, byId: Map<string, Entity>): number {
  const i = at.indexOf(":");
  const ent = byId.get(at.slice(0, i));
  if (ent instanceof LineEntity) return 1;
  if (!(ent instanceof PolylineEntity)) return 0;
  const n = ent.vertexIds.indexOf(at.slice(i + 2));
  return ent.closed || (n > 0 && n < ent.vertexIds.length - 1) ? 2 : 1;
}

/** `corner` as one where lines meet and one is level or upright; null if it isn't. */
function cornerAt(doc: CADDocument, corner: string): Corner | null {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const joins = new Map<string, string[]>();
  const link = (map: Map<string, string[]>, from: string, to: string) => {
    const known = map.get(from);
    if (known) known.push(to);
    else map.set(from, [to]);
  };
  const locks: Record<Axis, Map<string, string[]>> = { x: new Map(), y: new Map() };
  /** Points that lie on a line that isn't theirs: they can't take that line along. */
  const guest: Record<Axis, Set<string>> = { x: new Set(), y: new Set() };
  const guests = new Map<string, string[]>();
  for (const c of doc.constraints)
    if (c.type === "pointOnLine" && c.points[0]) link(guests, c.entities[0], nameOf(c.points[0]));
  for (const c of doc.constraints) {
    if (c.type === "coincident" && c.points.length === 2) {
      const [p, q] = c.points.map(nameOf);
      link(joins, p, q);
      link(joins, q, p);
    }
    for (const axis of ["x", "y"] as const) {
      if (c.type !== LOCKS[axis]) continue;
      const ends = c.points.length === 2 ? c.points.map(nameOf) : endsOf(c.entities[0] ?? "", byId);
      if (ends.length !== 2) continue;
      link(locks[axis], ends[0], ends[1]);
      link(locks[axis], ends[1], ends[0]);
      for (const on of guests.get(c.entities[0]) ?? []) guest[axis].add(on);
    }
  }

  const here = reach([corner], (at) => joins.get(at) ?? []);
  if (![...here].some((p) => locks.x.has(p) || locks.y.has(p))) return null;
  // The free end of a line is left to slide: it is being made longer, not moved.
  if ([...here].reduce((n, p) => n + linesAt(p, byId), 0) < 2) return null;

  const canGo = (at: string) => {
    const ent = byId.get(at.slice(0, at.indexOf(":")));
    const drawn = ent instanceof LineEntity || ent instanceof PolylineEntity;
    return drawn && doc.isMovable(ent);
  };
  const along = (axis: Axis) => {
    if ([...here].some((p) => guest[axis].has(p))) return null;
    const all = reach(here, (at) => [...(joins.get(at) ?? []), ...(locks[axis].get(at) ?? [])]);
    return [...all].every(canGo) ? all : null;
  };
  const seen = new Set<string>();
  const outline = reach(here, (at) => {
    const id = at.slice(0, at.indexOf(":"));
    const ent = byId.get(id);
    const drawn = ent instanceof LineEntity || ent instanceof PolylineEntity;
    const own = drawn && !seen.has(id) ? ent.dofPoints() : [];
    seen.add(id);
    return [...(joins.get(at) ?? []), ...own.map((p) => `${id}:${p.key}`)];
  });
  return { along: { x: along("x"), y: along("y") }, outline };
}

function reach(from: Iterable<string>, next: (at: string) => string[]): Set<string> {
  const seen = new Set(from);
  for (const at of seen) for (const n of next(at)) seen.add(n);
  return seen;
}

/**
 * Drag `pins`, taking along what a level and an upright line keep in line with a
 * pulled corner. `drag` does the solve, given the points that start elsewhere.
 */
export function pullCorner<R extends { converged: boolean }>(
  doc: CADDocument,
  pins: ReadonlyMap<string, Vec2>,
  drag: (pull?: Pull) => R,
): R {
  // More than one point is a whole line or shape on the move, and that works.
  if (pins.size !== 1) return drag();
  const [[name, to]] = pins;
  const corner = cornerAt(doc, name);
  if (!corner) return drag();

  const { along, outline } = corner;
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const place = (at: string) => {
    const i = at.indexOf(":");
    return byId.get(at.slice(0, i))?.getPoint(at.slice(i + 1)) ?? to;
  };
  const before = new Map([...outline].map((at) => [at, { ...place(at) }]));
  const undo = remember(doc);
  const own = new Set([...outline].map((at) => at.slice(0, at.indexOf(":"))));
  own.add(ORIGIN_ENTITY_ID).add(STOCK_ENTITY_ID);
  // Both ways at once, or else the one that nothing holds.
  for (const axes of [["x", "y"], ["x"], ["y"]] as Axis[][]) {
    if (!axes.every((axis) => along[axis])) continue;
    const wanted = (at: string, axis: Axis) =>
      axes.includes(axis) && along[axis]?.has(at) ? to[axis] : (before.get(at) ?? to)[axis];
    // The outline has to come out like this, whatever else moves. So if its own sizes
    // don't allow it there is nothing to solve, and a drag asks at every frame.
    for (const at of outline) {
      const i = at.indexOf(":");
      const goes = { x: wanted(at, "x"), y: wanted(at, "y") };
      byId.get(at.slice(0, i))?.setPoint(at.slice(i + 1), goes);
    }
    const refused = unmet(doc).some((asked) => asked.refs.every((id) => own.has(id)));
    undo();
    if (refused) continue;

    const pull = new Map<string, Partial<Vec2>>();
    for (const axis of axes)
      for (const p of along[axis] ?? []) pull.set(p, { ...pull.get(p), [axis]: to[axis] });
    const result = drag(pull);
    // The corner is there, and the far side of the outline is where it was: a width
    // that is given would otherwise be kept by moving all of it.
    const right = [...outline].every((at) =>
      axes.every((axis) => Math.abs(place(at)[axis] - wanted(at, axis)) < THERE),
    );
    if (result.converged && right) return result;
    undo();
  }
  return drag();
}
