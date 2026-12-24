/**
 * Where a generator's output lands when it goes ON a part instead of being one:
 * holes for hardware (`placement: "part"`).
 *
 * Every other generator is kept clear of what is already drawn. This one belongs
 * on top of it, in the middle of the part the selection is in, and is then placed
 * by typing how far it is from the part's edges (tools/placeInPart.ts).
 *
 * It moves as one piece. The rows of a grid are not parts to be nested or carried
 * one by one (see keepPlacement.ts), and what is held still when a rebuild makes
 * the grid wider is its middle: a bigger motor's screws move out from its shaft.
 */

import { scanParts } from "../cam/nest/nestDoc";
import { applyRotate } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import { type CADDocument, stockBox } from "../model/document";
import { type Bounds, CircleEntity, type Entity, type EntityId } from "../model/entities";
import { fitRigidMove, type RigidMove } from "./keepPlacement";
import type { Pt } from "./sketch";

/** How much further out to look, at most, when the middle is taken: this many places each way. */
const MAX_STEPS = 6;
/** Space left between one set of holes and the next, mm. */
const GAP = 10;

const unionOf = (boxes: readonly Bounds[]): Bounds => ({
  min: { x: Math.min(...boxes.map((b) => b.min.x)), y: Math.min(...boxes.map((b) => b.min.y)) },
  max: { x: Math.max(...boxes.map((b) => b.max.x)), y: Math.max(...boxes.map((b) => b.max.y)) },
});

const overlap = (a: Bounds, b: Bounds): boolean =>
  a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;

/**
 * The part the selection is in, by its shapes: the outline or anything inside it.
 * With nothing selected, the only part there is. Null when neither says which.
 */
export function partToPutOn(
  doc: CADDocument,
): { outlineIds: EntityId[]; entityIds: EntityId[] } | null {
  const { parts } = scanParts(doc);
  const picked = doc.selected;
  if (picked.length === 0) return parts.length === 1 ? parts[0] : null;
  return parts.find((p) => picked.every((e) => p.entityIds.includes(e.id))) ?? null;
}

export interface PutOnPart {
  /** How far the drawn shapes move. */
  offset: Pt;
  /** Whether there was a part to go on; if not, they are in the middle of the stock. */
  onPart: boolean;
  /** Whether they all lie within that part. */
  fits: boolean;
}

/**
 * Where to put `entities`, drawn about the origin: the middle of the part, or as
 * near to it as leaves none of them on top of something already there. It is each
 * shape that has to be clear, not the box round them all: a motor's four screws
 * go round the hole in the middle, not beside it.
 */
export function putOnPart(doc: CADDocument, entities: readonly Entity[]): PutOnPart {
  const part = partToPutOn(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const s = stockBox(doc);
  const area = part
    ? unionOf(part.outlineIds.map((id) => byId.get(id)!.bounds()))
    : { min: { x: s.x, y: s.y }, max: { x: s.x + s.width, y: s.y + s.height } };
  const middle = { x: (area.min.x + area.max.x) / 2, y: (area.min.y + area.max.y) / 2 };
  const boxes = entities.map((e) => e.bounds());
  const all = unionOf(boxes);
  const inside = (d: Pt): boolean =>
    all.min.x + d.x >= area.min.x &&
    all.min.y + d.y >= area.min.y &&
    all.max.x + d.x <= area.max.x &&
    all.max.y + d.y <= area.max.y;
  if (!part || !inside(middle)) return { offset: middle, onPart: !!part, fits: !!part && inside(middle) };

  const outline = new Set(part.outlineIds);
  const taken = part.entityIds
    .filter((id) => !outline.has(id))
    .map((id) => byId.get(id))
    .filter((e): e is Entity => !!e && !e.isConstruction)
    .map((e) => e.bounds());
  const isFree = (d: Pt): boolean =>
    !boxes.some((b) =>
      taken.some((t) =>
        overlap(
          { min: { x: b.min.x + d.x, y: b.min.y + d.y }, max: { x: b.max.x + d.x, y: b.max.y + d.y } },
          t,
        ),
      ),
    );
  const step = { x: all.max.x - all.min.x + GAP, y: all.max.y - all.min.y + GAP };
  const spots: Pt[] = [];
  for (let i = -MAX_STEPS; i <= MAX_STEPS; i++)
    for (let j = -MAX_STEPS; j <= MAX_STEPS; j++) spots.push({ x: i * step.x, y: j * step.y });
  // Nearest first; of two as near, to the right before the left, up before down.
  spots.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y) || b.x - a.x || b.y - a.y);
  for (const d of spots) {
    const at = { x: middle.x + d.x, y: middle.y + d.y };
    if (inside(at) && isFree(at)) return { offset: at, onPart: true, fits: true };
  }
  return { offset: middle, onPart: true, fits: true };
}

/** One point for each shape that says where it is, whatever size it has come to be. */
const placeOf = (e: Entity): Vec2 =>
  e instanceof CircleEntity
    ? e.center
    : { x: (e.bounds().min.x + e.bounds().max.x) / 2, y: (e.bounds().min.y + e.bounds().max.y) / 2 };

/**
 * The one turn and shift from where `last` was drawn to where its shapes are
 * `now`. Null when they did not all move together: one hole was dragged on its own.
 */
export function movedAsOne(
  last: readonly Entity[],
  now: readonly (Entity | undefined)[],
): RigidMove | null {
  const pairs = last.flatMap((e, i) => (now[i] ? [[placeOf(e), placeOf(now[i])]] : []));
  return fitRigidMove(
    pairs.map((p) => p[0]),
    pairs.map((p) => p[1]),
  );
}

/** Do `m` to `ents`, in place; one a turn has to replace is swapped in the array. */
export function applyMove(ents: Entity[], m: RigidMove): void {
  if (m.angle !== 0) {
    applyRotate(ents, 0, 0, m.angle, (oldE, newE) => {
      const i = ents.indexOf(oldE);
      if (i >= 0) ents[i] = newE;
    });
  }
  for (const e of ents) e.translate({ x: m.tx, y: m.ty });
}

/**
 * Put `fresh` where the holes were left, when they were not all moved together:
 * each keeps its own shift, measured at its middle, so a hole dragged away on its
 * own stays there when it gets a bigger screw. A shape that is new goes with the
 * hole it is drawn round, or by `seat`, where the feature was put.
 */
export function moveEach(
  fresh: { entities: readonly Entity[]; entityKeys: readonly (string | undefined)[] },
  last: { entities: readonly Entity[]; entityKeys: readonly (string | undefined)[] },
  now: readonly (Entity | undefined)[],
  seat: Pt,
): void {
  const shift = new Map<string, Pt>();
  last.entities.forEach((e, i) => {
    const key = last.entityKeys[i];
    const there = now[i];
    if (!key || !there) return;
    const a = placeOf(e);
    const b = placeOf(there);
    shift.set(key, { x: b.x - a.x, y: b.y - a.y });
  });
  const known = fresh.entities.flatMap((e, i) => {
    const by = shift.get(fresh.entityKeys[i] ?? "");
    return by ? [{ at: { ...placeOf(e) }, by }] : [];
  });
  const moves = fresh.entities.map((e, i) => {
    const at = placeOf(e);
    return (
      shift.get(fresh.entityKeys[i] ?? "") ??
      known.find((k) => Math.hypot(k.at.x - at.x, k.at.y - at.y) < 1e-6)?.by ??
      seat
    );
  });
  fresh.entities.forEach((e, i) => {
    e.translate(moves[i]);
  });
}
