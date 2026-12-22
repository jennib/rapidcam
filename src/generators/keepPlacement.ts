/**
 * Parts keep where they were put when their generator rebuilds.
 *
 * A generator draws all its parts in one layout (a finger box's four walls and
 * bottom in a column) and a feature remembers ONE offset for the lot. Nesting
 * then moves and turns each part on its own, and so does a drag of one part, and
 * neither records anything on the feature. So the next rebuild, from Edit… or
 * from a formula such as `stock` changing, drew every part back in the
 * generator's column, half of it off the stock (benchmark F2). Binding a
 * generator's thickness to the stock made that worse: a new board thickness
 * would undo the nest without anyone touching the generator.
 *
 * Nothing new is stored. The rebuild already knows two things: where each part
 * is NOW, and where the generator drew it LAST time (the same build, run again
 * with the old parameters). The rigid move between the two, a turn and a shift,
 * is the move the user (or the nester) made.
 *
 * The rebuilt part gets the TURN, and keeps the lower-left corner of its
 * bounding box where the placed part's is. Not the whole shift: that would
 * carry the generator's layout along, and the layout reflows with the
 * parameters (a thinner board packs the generator's column tighter), so parts
 * drifted by those layout changes, one of them off the stock. A corner held
 * still means a part that shrinks stays inside the space it was nested in and
 * cannot run into its neighbours. One that grows can: a thinner board makes a
 * finger box's bottom bigger. Such a part is reported as OUTGROWN, and the app
 * asks whether it now crowds a neighbour or runs past the stock, and if it does
 * offers to nest again (cam/nest/outgrown.ts, ui/renestNotice.ts). Pre-flight's
 * `profile-collision` error is the net under that prompt
 * (test/generatorKeepsPlacement.test.ts drives both).
 *
 * A part whose old shape no longer matches what the generator drew (an edited
 * vertex, a mirror) has no rigid move to carry, and is rebuilt in the
 * generator's layout as before. That is the old behaviour, not a new failure.
 */

import { runsThrough } from "../core/polygon";
import { applyRotate } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import type { Bounds, Entity } from "../model/entities";

/** How far a point may land from where the fitted move puts it (mm). */
const RIGID_TOL = 0.01;

/** A turn about the origin, then a shift: p' = R(angle)·p + t. */
export interface RigidMove {
  angle: number;
  tx: number;
  ty: number;
}

/** Union of the entities' bounding boxes, or null for none. */
function boundsOf(ents: readonly Entity[]): Bounds | null {
  if (ents.length === 0) return null;
  const b = ents.map((e) => e.bounds());
  return {
    min: { x: Math.min(...b.map((x) => x.min.x)), y: Math.min(...b.map((x) => x.min.y)) },
    max: { x: Math.max(...b.map((x) => x.max.x)), y: Math.max(...b.map((x) => x.max.y)) },
  };
}

/** One part of a layout: its outermost entity and everything drawn inside it. */
export interface LayoutPart {
  outline: number;
  members: number[];
}

/** Points that fix an entity's position and turn, in a stable order. */
function anchors(e: Entity): Vec2[] {
  const pts = e.pickablePoints().map((p) => p.pos);
  return pts.length ? pts : e.snapPoints().map((s) => s.pos);
}

const contains = (a: Bounds, b: Bounds): boolean =>
  a.min.x <= b.min.x + 1e-6 &&
  a.min.y <= b.min.y + 1e-6 &&
  a.max.x >= b.max.x - 1e-6 &&
  a.max.y >= b.max.y - 1e-6;

/** Whether `b` belongs to the part `a` outlines: drawn inside it, or a slot that runs out through its edges. */
const holds = (a: Bounds, b: Bounds): boolean => contains(a, b) || runsThrough(a, b);

/**
 * Split a generator's output into parts: an entity that no other entity holds
 * is a part's outline, and every entity belongs to the first outline that
 * holds it. A generator lays its parts out apart from each
 * other, so bounds are enough to tell them apart.
 */
export function layoutParts(entities: readonly Entity[]): LayoutPart[] {
  const boxes = entities.map((e) => e.bounds());
  const outlines: number[] = [];
  boxes.forEach((b, i) => {
    const inside = boxes.some(
      (o, j) => j !== i && holds(o, b) && (!holds(b, o) || j < i),
    );
    if (!inside) outlines.push(i);
  });
  const parts = outlines.map((outline) => ({ outline, members: [] as number[] }));
  boxes.forEach((b, i) => {
    const part = parts.find((p) => holds(boxes[p.outline], b));
    part?.members.push(i);
  });
  return parts;
}

/**
 * The turn and shift taking `from` onto `to` (paired points), or null when no
 * rigid move does it within {@link RIGID_TOL}. 2-D Kabsch: the angle that best
 * lines up the two point clouds about their centroids.
 */
export function fitRigidMove(from: readonly Vec2[], to: readonly Vec2[]): RigidMove | null {
  const n = from.length;
  if (n === 0 || n !== to.length) return null;
  let fx = 0,
    fy = 0,
    gx = 0,
    gy = 0;
  for (let i = 0; i < n; i++) {
    fx += from[i].x;
    fy += from[i].y;
    gx += to[i].x;
    gy += to[i].y;
  }
  fx /= n;
  fy /= n;
  gx /= n;
  gy /= n;
  let dot = 0,
    cross = 0;
  for (let i = 0; i < n; i++) {
    const ax = from[i].x - fx,
      ay = from[i].y - fy,
      bx = to[i].x - gx,
      by = to[i].y - gy;
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
  }
  const angle = n === 1 || (dot === 0 && cross === 0) ? 0 : Math.atan2(cross, dot);
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const tx = gx - (c * fx - s * fy);
  const ty = gy - (s * fx + c * fy);
  for (let i = 0; i < n; i++) {
    const x = c * from[i].x - s * from[i].y + tx;
    const y = s * from[i].x + c * from[i].y + ty;
    if (Math.hypot(x - to[i].x, y - to[i].y) > RIGID_TOL) return null;
  }
  return { angle, tx, ty };
}

const isStill = (m: RigidMove): boolean =>
  Math.abs(m.angle) < 1e-12 && Math.abs(m.tx) < 1e-9 && Math.abs(m.ty) < 1e-9;

/** What {@link keepPartPlacements} did. */
export interface KeptPlacements {
  /** How many parts were carried to where they had been put. */
  carried: number;
  /**
   * The carried parts that came out bigger than the box they were put in, each
   * as indices into `fresh`. Held at their corner, they grew up and to the right,
   * into whatever was nested there.
   */
  outgrown: number[][];
  /** Parts with no counterpart in the last layout, each as indices into `fresh`. */
  added: number[][];
  /**
   * Parts nobody had moved, which are where the rebuilt layout draws them, and
   * the box each was in before. The generator reflows round the parts it drew,
   * not round where the moved ones are now.
   */
  reflowed: { part: number[]; was: Bounds }[];
  /** Every part of the rebuilt layout, likewise. The others' are the same arrays. */
  parts: number[][];
}

/** How far past its old box a part must reach to count as grown (mm). */
const GROW_TOL = 1e-6;

/**
 * Move each part of the rebuilt layout `fresh` the way the user moved the same
 * part of the last layout.
 *
 * @param last     the generator's previous output, already placed by the
 *                 feature's offset (where it drew each part last time)
 * @param now      the document entity each `last` entity became, by index
 *                 (undefined where it has none any more)
 * @param fresh    the rebuilt output, placed by the same offset; moved in place
 *                 (an entity a turn has to replace is swapped in the array)
 * @param lastKeys / freshKeys  the generators' identity keys, which pair a part
 *                 with its rebuilt self; parts pair by order when unkeyed
 * @returns how many parts were carried, and which of them outgrew their place
 */
export function keepPartPlacements(
  last: readonly Entity[],
  now: readonly (Entity | undefined)[],
  fresh: Entity[],
  lastKeys: readonly (string | undefined)[],
  freshKeys: readonly (string | undefined)[],
): KeptPlacements {
  const lastParts = layoutParts(last);
  const freshParts = layoutParts(fresh);

  const moves = lastParts.map((part) => {
    const from: Vec2[] = [];
    const to: Vec2[] = [];
    const placed: Entity[] = [];
    for (const i of part.members) {
      const doc = now[i];
      if (!doc || doc.type !== last[i].type) continue;
      const a = anchors(last[i]);
      const b = anchors(doc);
      if (a.length !== b.length) return null;
      from.push(...a);
      to.push(...b);
      placed.push(doc);
    }
    const move = fitRigidMove(from, to);
    const box = boundsOf(placed);
    return move && box ? { move, box } : null;
  });

  const byKey = new Map<string, number>();
  lastParts.forEach((p, k) => {
    const key = lastKeys[p.outline];
    if (key) byKey.set(key, k);
  });
  const sameCount = lastParts.length === freshParts.length;

  let carried = 0;
  const outgrown: number[][] = [];
  const added: number[][] = [];
  const reflowed: KeptPlacements["reflowed"] = [];
  freshParts.forEach((part, k) => {
    const key = freshKeys[part.outline];
    const from = key !== undefined && byKey.has(key) ? byKey.get(key) : sameCount ? k : undefined;
    if (from === undefined) added.push(part.members);
    const placed = from === undefined ? null : moves[from];
    if (placed && isStill(placed.move)) reflowed.push({ part: part.members, was: placed.box });
    if (!placed || isStill(placed.move)) return;
    const { move, box } = placed;
    const corner = box.min;
    const ents = part.members.map((i) => fresh[i]);
    if (move.angle !== 0) {
      applyRotate(ents, 0, 0, move.angle, (oldE, newE) => {
        // A rectangle turned off-square comes back as a polyline, which knows
        // nothing of the layer the rebuild just gave the rectangle.
        newE.layerId = oldE.layerId;
        const i = fresh.indexOf(oldE);
        if (i >= 0) fresh[i] = newE;
      });
    }
    const turned = boundsOf(part.members.map((i) => fresh[i]))!;
    const d = { x: corner.x - turned.min.x, y: corner.y - turned.min.y };
    for (const i of part.members) fresh[i].translate(d);
    carried++;
    const w = turned.max.x - turned.min.x;
    const h = turned.max.y - turned.min.y;
    if (corner.x + w > box.max.x + GROW_TOL || corner.y + h > box.max.y + GROW_TOL) {
      outgrown.push([...part.members]);
    }
  });
  return { carried, outgrown, added, reflowed, parts: freshParts.map((p) => p.members) };
}
