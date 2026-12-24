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
 *
 * Holes that belong to an edge (hinges, shelf pins) are drawn from the part's
 * corner instead (`Sketch.laidFromCorner`) and go where they are drawn. That
 * corner is held still, until the part itself has another size: then they are laid
 * along its edges as those are now.
 */

import { type DocPart, scanParts } from "../cam/nest/nestDoc";
import { mainDirection } from "../cam/parts";
import { applyRotate } from "../core/transform";
import type { Vec2 } from "../core/vec2";
import { type CADDocument, stockBox } from "../model/document";
import { type Bounds, CircleEntity, type Entity, type EntityId, RectEntity } from "../model/entities";
import { fitRigidMove, type RigidMove } from "./keepPlacement";
import type { Pt, Sketch } from "./sketch";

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
export function partToPutOn(doc: CADDocument): DocPart | null {
  const { parts } = scanParts(doc);
  const picked = doc.selected;
  if (picked.length === 0) return parts.length === 1 ? parts[0] : null;
  return parts.find((p) => picked.every((e) => p.entityIds.includes(e.id))) ?? null;
}

/** The part most of these shapes are in. */
function partHolding(doc: CADDocument, ids: readonly EntityId[]): DocPart | null {
  const mine = new Set(ids);
  const held = (p: DocPart): number => p.entityIds.filter((id) => mine.has(id)).length;
  const best = scanParts(doc).parts.reduce<DocPart | null>(
    (a, p) => (held(p) > (a ? held(a) : 0) ? p : a),
    null,
  );
  return best && held(best) * 2 > ids.length ? best : null;
}

const turnBy = (p: Pt, angle: number): Pt => ({
  x: p.x * Math.cos(angle) - p.y * Math.sin(angle),
  y: p.x * Math.sin(angle) + p.y * Math.cos(angle),
});

/** How far off square an edge may be and still be measured from, in radians. */
const SQUARE_TOL = 1e-3;

/** A part's box, measured square to the holes on it: they may have been turned with it. */
export interface PartFrame {
  /** How far the holes are turned. */
  angle: number;
  /** The part's box once turned back by that. */
  box: Bounds;
  /** Whether the part's edges run along the box. A tilted part's do not. */
  square: boolean;
}

function frameOf(doc: CADDocument, part: DocPart, angle: number): PartFrame {
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const quarter = Math.PI / 2;
  const offSquare = (a: number): number => Math.abs(a - Math.round(a / quarter) * quarter);
  // On the square the shapes' own boxes are exact; the outline's points cut a curve's bulge off.
  const points =
    offSquare(angle) < 1e-9
      ? part.outlineIds.flatMap((id) => {
          const b = byId.get(id)!.bounds();
          return [b.min, b.max];
        })
      : part.outline.flat();
  const back = points.map((p) => turnBy(p, -angle));
  const main = part.outline.length === 1 ? mainDirection(part.outline[0]) : null;
  return {
    angle,
    box: unionOf(back.map((p) => ({ min: p, max: p }))),
    square: main === null || offSquare(main - angle) < SQUARE_TOL,
  };
}

/** The part a fresh insert goes on, square to the sheet. Null when none is meant. */
export function frameToPutOn(doc: CADDocument): PartFrame | null {
  const part = partToPutOn(doc);
  return part && frameOf(doc, part, 0);
}

/** The blank, for holes with no part to be measured from. */
export function stockFrame(doc: CADDocument): PartFrame {
  const s = stockBox(doc);
  return {
    angle: 0,
    box: { min: { x: s.x, y: s.y }, max: { x: s.x + s.width, y: s.y + s.height } },
    square: true,
  };
}

/** The part a feature's holes are on now, seen the way they are turned. Null when they are on none. */
export function frameUnder(
  doc: CADDocument,
  now: readonly (Entity | undefined)[],
  move: RigidMove | null,
): PartFrame | null {
  const part = partHolding(doc, now.flatMap((e) => (e ? [e.id] : [])));
  return part && frameOf(doc, part, move?.angle ?? 0);
}

/** The move that takes `at`, in the frame, to where it is on the drawing. */
function moveIn(frame: PartFrame, at: Pt): RigidMove {
  const t = turnBy(at, frame.angle);
  return { angle: frame.angle, tx: t.x, ty: t.y };
}

const middleOf = (b: Bounds): Pt => ({ x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 });

/** The size of part a sketch laid its holes out on. */
const laidOn = (s: Sketch): string =>
  s.params
    .filter((p) => p.fromPart)
    .map((p) => p.value.toFixed(2))
    .join(" x ");

/**
 * Put `fresh`, a rebuild of holes last drawn as `last` and standing at `now`,
 * where it belongs. Returns the one move that took it there, or null when each
 * hole has gone back to where it was dragged on its own.
 */
export function putBackOnPart(
  doc: CADDocument,
  fresh: Sketch,
  last: Sketch,
  now: readonly (Entity | undefined)[],
  seat: Pt,
): RigidMove | null {
  const asOne = movedAsOne(last.entities, now);
  const go = (m: RigidMove): RigidMove => {
    applyMove(fresh.entities, m);
    return m;
  };
  // Holes for something else, which are not measured the way the old ones were.
  if (fresh.laidFromCorner !== last.laidFromCorner) {
    const frame = frameUnder(doc, now, asOne) ?? stockFrame(doc);
    return go(moveIn(frame, fresh.laidFromCorner ? frame.box.min : middleOf(frame.box)));
  }
  if (!asOne) {
    moveEach(fresh, last, now, seat);
    return null;
  }
  if (fresh.laidFromCorner && laidOn(fresh) !== laidOn(last)) {
    // The size differs, so it was measured, and `partParams` measures none that is not square.
    const frame = frameUnder(doc, now, asOne);
    if (frame) return go(moveIn(frame, frame.box.min));
  }
  return go(asOne);
}

/** Wood left between two holes that is likelier to break out than to stay, mm. */
const THIN_WALL = 2;

/** How much is left between a round hole at `c` and a hole or a rectangle that is there already. */
function wallTo(c: Pt, r: number, e: Entity): number {
  if (e instanceof CircleEntity) return Math.hypot(c.x - e.center.x, c.y - e.center.y) - r - e.radius;
  const b = e.bounds();
  const dx = Math.max(b.min.x - c.x, 0, c.x - b.max.x);
  const dy = Math.max(b.min.y - c.y, 0, c.y - b.max.y);
  return Math.hypot(dx, dy) - r;
}

/**
 * Where holes measured from the part's corner go, on a fresh insert. They are not
 * moved clear of what is there, as others are: 37 mm in is 37 mm in. `crowds` says
 * when they meet it, or leave next to nothing between.
 */
export function layOnPart(
  doc: CADDocument,
  entities: readonly Entity[],
): { offset: Pt; onPart: false | "on" | "past" | "turned"; crowds?: boolean } {
  const part = partToPutOn(doc);
  const frame = part && frameOf(doc, part, 0);
  const { box } = frame ?? stockFrame(doc);
  if (frame && !frame.square) {
    // No edge to measure from. In the middle they are at least on the part, and the dialog says why.
    const all = middleOf(unionOf(entities.map((e) => e.bounds())));
    const middle = middleOf(box);
    return { offset: { x: middle.x - all.x, y: middle.y - all.y }, onPart: "turned" };
  }
  const offset = { ...box.min };
  const inside = entities.every((e) => {
    const b = e.bounds();
    return (
      b.min.x + offset.x >= box.min.x - 1e-6 &&
      b.min.y + offset.y >= box.min.y - 1e-6 &&
      b.max.x + offset.x <= box.max.x + 1e-6 &&
      b.max.y + offset.y <= box.max.y + 1e-6
    );
  });
  if (!part) return { offset, onPart: false };
  const own = new Set(part.entityIds.filter((id) => !part.outlineIds.includes(id)));
  const there = doc.entities.filter(
    (e) => own.has(e.id) && !e.isConstruction && (e instanceof CircleEntity || e instanceof RectEntity),
  );
  const crowds = entities.some((e) => {
    if (!(e instanceof CircleEntity)) return false;
    const c = { x: e.center.x + offset.x, y: e.center.y + offset.y };
    return there.some((t) => wallTo(c, e.radius, t) < THIN_WALL);
  });
  return { offset, onPart: inside ? "on" : "past", crowds };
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
