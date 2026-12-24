/**
 * Where a generator's output lands when it is inserted: on the stock.
 *
 * A generator draws its parts in one fixed layout, a finger box's four walls in
 * a column. Centred on the work area, that column ran off a sheet with plenty of
 * room beside it, and the app's own pre-flight then called the parts it had just
 * placed an error. So:
 *
 *  1. the layout as drawn, centred on the stock (or beside what is already
 *     there), when that fits;
 *  2. else each part on its own, in rows from the stock's lower-left corner,
 *     never turned: turning a part turns its grain, which is the user's call and
 *     has a switch in Nest;
 *  3. else as drawn, centred, running off the edge. `fits` is false and the app
 *     says so and offers Nest, which can turn parts and use more sheets.
 *
 * Parts are judged by their bounding boxes, not their outlines, so (2) can miss
 * a fit that Nest would find. It never reports one that is not there.
 */

import { sheetOf, sheetRects } from "../cam/nest/nestSheets";
import type { Board, CADDocument } from "../model/document";
import { stockBox } from "../model/document";
import type { Bounds, Entity } from "../model/entities";
import { layoutParts } from "./keepPlacement";
import type { Pt, Sketch } from "./sketch";

/**
 * Room between parts: two cuts of a 6 mm or 1/4" bit side by side. Less leaves a
 * sliver between them for the second cut to throw, which pre-flight warns about
 * (`profile-gap-nearly-shared`).
 */
export const PART_GAP = 13;

/** Room to the stock's edge: one such cut, so it stays on the material. */
export const EDGE_GAP = 8;

/** The same two on a laser, whose cut is a fraction of a millimetre wide. */
const LASER_GAP = 3;

/** Room to leave beside a part and at the stock's edge. */
export interface Gaps {
  part: number;
  edge: number;
}

export function gapsFor(doc: CADDocument): Gaps {
  return doc.isLaser ? { part: LASER_GAP, edge: LASER_GAP } : { part: PART_GAP, edge: EDGE_GAP };
}

/** More parts than this are not a layout to rearrange by hand-sized rules. */
const MAX_PARTS = 60;

const EPS = 1e-6;

export interface InsertPlacement {
  /** The feature's own offset: where the layout as a whole is centred. */
  offset: Pt;
  /** Each entity's whole move from where the generator drew it, `offset` included. */
  moves: Pt[];
  /** Everything ended up on the stock, or on the board it is cut from. */
  fits: boolean;
  /** The boards the parts go on that the job does not have yet, or not with that many sheets. */
  boards?: Board[];
  /** For what goes on a part: whether there was one, and whether it all lies on it. */
  onPart?: false | "on" | "past" | "turned";
  /** Whether it meets, or all but meets, a hole that part has already. */
  crowds?: boolean;
}

/** Whether the parts were placed one by one, rather than as the generator drew them. */
export function isArranged(p: InsertPlacement): boolean {
  return p.moves.some((m) => m !== p.offset);
}

/** Whether every entity in `now` is where `p` put its counterpart in `drawn`. */
export function stillWherePut(
  p: InsertPlacement,
  drawn: readonly Entity[],
  now: readonly (Entity | undefined)[],
): boolean {
  const TOL = 0.01;
  return drawn.every((e, i) => {
    const at = now[i];
    if (!at) return true; // deleted: says nothing about where the rest went
    const a = shift(e.bounds(), p.moves[i]);
    const b = at.bounds();
    return (
      Math.abs(a.min.x - b.min.x) < TOL &&
      Math.abs(a.min.y - b.min.y) < TOL &&
      Math.abs(a.max.x - b.max.x) < TOL &&
      Math.abs(a.max.y - b.max.y) < TOL
    );
  });
}

function unionOf(boxes: readonly Bounds[]): Bounds | null {
  if (boxes.length === 0) return null;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.min.x);
    minY = Math.min(minY, b.min.y);
    maxX = Math.max(maxX, b.max.x);
    maxY = Math.max(maxY, b.max.y);
  }
  return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
}

const shift = (b: Bounds, d: Pt): Bounds => ({
  min: { x: b.min.x + d.x, y: b.min.y + d.y },
  max: { x: b.max.x + d.x, y: b.max.y + d.y },
});

/** Closer than `gap` on both axes. Touching at exactly `gap` is clear. */
const crowds = (a: Bounds, b: Bounds, gap: number): boolean =>
  a.min.x < b.max.x + gap - EPS &&
  a.max.x > b.min.x - gap + EPS &&
  a.min.y < b.max.y + gap - EPS &&
  a.max.y > b.min.y - gap + EPS;

const inside = (b: Bounds, area: Bounds, margin: number): boolean =>
  b.min.x >= area.min.x + margin - EPS &&
  b.min.y >= area.min.y + margin - EPS &&
  b.max.x <= area.max.x - margin + EPS &&
  b.max.y <= area.max.y - margin + EPS;

/** On the stock and on top of nothing in `taken`. */
export const isClear = (b: Bounds, area: Bounds, taken: readonly Bounds[]): boolean =>
  inside(b, area, 0) && !taken.some((t) => crowds(b, t, 0));

/** The stock as bounds. */
export function stockArea(doc: CADDocument): Bounds {
  const s = stockBox(doc);
  return { min: { x: s.x, y: s.y }, max: { x: s.x + s.width, y: s.y + s.height } };
}

/**
 * The bounding box of each generated feature on the document, except `skipGroup`'s.
 * One for each sheet it has parts on: a box round a drawer's sides on one board and
 * its bottom on another would cover everything between the two.
 */
export function featureBoxes(doc: CADDocument, skipGroup?: string): Bounds[] {
  if (doc.features.length === 0) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const sheets = sheetRects(doc);
  const out: Bounds[] = [];
  for (const f of doc.features) {
    if (f.groupId === skipGroup) continue;
    const group = doc.groups.find((g) => g.id === f.groupId);
    if (!group) continue;
    const live = group.entityIds.map((id) => byId.get(id)).filter((e): e is Entity => !!e);
    const bySheet = new Map<number, Bounds[]>();
    for (const e of live) {
      const b = e.bounds();
      const k = sheetOf(sheets, b);
      bySheet.set(k, [...(bySheet.get(k) ?? []), b]);
    }
    for (const boxes of bySheet.values()) out.push(unionOf(boxes)!);
  }
  return out;
}

/**
 * The lowest, then leftmost, place for a `w` × `h` box in `area` that keeps
 * `gaps.edge` from the edge and `gaps.part` from every box in `taken`;
 * null when there is none. A box pushed down and left stops against the edge or
 * another box, so those are the only positions worth trying.
 */
export function findSpot(
  w: number,
  h: number,
  area: Bounds,
  taken: readonly Bounds[],
  gaps: Gaps = { part: PART_GAP, edge: EDGE_GAP },
): Pt | null {
  const xs = [area.min.x + gaps.edge, ...taken.map((b) => b.max.x + gaps.part)];
  const ys = [area.min.y + gaps.edge, ...taken.map((b) => b.max.y + gaps.part)];
  let best: Pt | null = null;
  for (const y of ys) {
    if (best && y > best.y - EPS) continue;
    for (const x of xs) {
      if (best && Math.abs(y - best.y) < EPS && x >= best.x) continue;
      const b: Bounds = { min: { x, y }, max: { x: x + w, y: y + h } };
      if (!inside(b, area, gaps.edge)) continue;
      if (taken.some((t) => crowds(b, t, gaps.part))) continue;
      best = { x, y };
    }
  }
  return best;
}

/**
 * The parts of a sketch that may be placed one by one: each outline is one the
 * generator says to cut out. Anything else (a lattice of slits, a coupon that is
 * one plate) only means something as drawn.
 */
function separateParts(sketch: Drawn): { members: number[] }[] | null {
  const cutOut = new Set<Entity>();
  for (const op of sketch.opSuggestions) {
    if (op.kind !== "profile-outside") continue;
    for (const h of op.targets) cutOut.add(h.entity);
  }
  if (cutOut.size < 2 || cutOut.size > MAX_PARTS) return null;
  const parts = layoutParts(sketch.entities);
  return parts.every((p) => cutOut.has(sketch.entities[p.outline])) ? parts : null;
}

/** What placing a sketch needs of it: the shapes, and which of them are cut out. */
export type Drawn = Pick<Sketch, "entities" | "opSuggestions">;

/** The box round the sketch's parts, as drawn. */
function wholeBox(sketch: Drawn): Bounds | null {
  const boxes = sketch.entities.map((e) => e.bounds());
  // A pocket that runs out through a part's edge (a T-track slot) is drawn past
  // it. That is where the cutter goes, not more part to find room for.
  const pockets = new Set<Entity>();
  for (const op of sketch.opSuggestions) {
    if (op.kind === "pocket") for (const h of op.targets) pockets.add(h.entity);
  }
  return unionOf(boxes.filter((_, i) => !pockets.has(sketch.entities[i]))) ?? unionOf(boxes);
}

/**
 * Whether a rebuild pushes parts off the stock, or closer to its edge than a cut:
 * they were all on it as the generator last drew them, `offset` from there, and
 * now they are not. An insert that never fitted has been said, and stays put.
 */
export function pushedOffStock(doc: CADDocument, last: Drawn, next: Drawn, offset: Pt): boolean {
  const on = (sketch: Drawn): boolean => {
    const b = wholeBox(sketch);
    return b !== null && inside(shift(b, offset), stockArea(doc), gapsFor(doc).edge);
  };
  return on(last) && !on(next);
}

/** Decide where `sketch`'s output goes on `doc`. Pure: moves nothing. */
export function placeOnStock(
  doc: CADDocument,
  sketch: Drawn,
  /** The offset for the whole layout, already nudged clear of other features. */
  offset: Pt,
  /** The group being rebuilt, so its own parts are not in its way. */
  skipGroup?: string,
): InsertPlacement {
  const asDrawn: InsertPlacement = {
    offset,
    moves: sketch.entities.map(() => offset),
    fits: true,
  };
  const boxes = sketch.entities.map((e) => e.bounds());
  const whole = wholeBox(sketch);
  if (!whole) return asDrawn;
  const gaps = gapsFor(doc);

  const area = stockArea(doc);
  const others = featureBoxes(doc, skipGroup);
  const placed = shift(whole, offset);
  if (inside(placed, area, gaps.edge) && !others.some((o) => crowds(placed, o, 0))) return asDrawn;

  const parts = separateParts(sketch);
  if (parts) {
    const taken = [...others];
    const moves = sketch.entities.map(() => offset);
    // Tallest first, so each row is as tall as its first part and no taller.
    const order = parts
      .map((p) => ({ members: p.members, box: unionOf(p.members.map((i) => boxes[i]))! }))
      .sort((a, b) => b.box.max.y - b.box.min.y - (a.box.max.y - a.box.min.y));
    const all = order.every(({ members, box }) => {
      const spot = findSpot(box.max.x - box.min.x, box.max.y - box.min.y, area, taken, gaps);
      if (!spot) return false;
      const d = { x: spot.x - box.min.x, y: spot.y - box.min.y };
      for (const i of members) moves[i] = d;
      taken.push(shift(box, d));
      return true;
    });
    if (all) return { offset, moves, fits: true };
  }
  // A table as big as the blank belongs here: it fits, with no room to spare.
  return { ...asDrawn, fits: inside(placed, area, 0) };
}
