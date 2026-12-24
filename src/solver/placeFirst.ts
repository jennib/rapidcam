/**
 * Placing a shape moves it; it does not stretch it.
 *
 * To the solver a rectangle is two corners, and a dimension names one edge. So a
 * slot sent 30 mm from a part's edge had that edge of it pulled over and the
 * other left behind, and half of the way was made up by the part: a 40 x 20 slot
 * in a 200 x 120 part came out 75 wide in one 165 wide, with nothing said.
 *
 * So the first thing tried is to move the shapes whole. The largest one that is
 * tied to the others stays where it is, as the part does when a hole is placed in
 * it. If that can't be done everything may move, and only then may a shape change
 * size: those that what is asked cannot be had without, and no others.
 *
 * An angle comes first (turnFirst.ts), and a size asked for is never held here.
 *
 * A drag is the same question asked every frame (`dragWhole`): the slot goes along
 * with the part, or stays where its dimensions put it, but in one piece. Only what
 * is drawn as separate lines joined at the corners still gives: pulling at a corner
 * is how such an outline is reshaped.
 */

import { selectionBounds } from "../core/transform";
import { dist, type Vec2 } from "../core/vec2";
import { bindingResiduals } from "../model/bindings";
import { type Constraint, constraintResiduals } from "../model/constraints";
import { type Dimension, dimensionResiduals } from "../model/dimensions";
import {
  builtinContext,
  type CADDocument,
  docGeo,
  ORIGIN_ENTITY_ID,
  STOCK_ENTITY_ID,
} from "../model/document";
import { type Entity, PolylineEntity } from "../model/entities";
import { varMap } from "../model/variables";
import type { Pull } from "./pullCorner";
import { refsOf, remember } from "./turnFirst";

/** What a solve must leave alone. */
export interface Keep {
  /** Shapes that stay where they are, or the id of a rigid block that does. */
  still?: ReadonlySet<string>;
  /** Shapes that may move, but not turn or change size. */
  whole?: ReadonlySet<string>;
  /** Shapes, of either kind, whose radius or other single number may change. */
  sized?: ReadonlySet<string>;
  /** Points that start somewhere else, to go along with a pulled corner. */
  pull?: Pull;
}

/** As close as the solver itself calls satisfied. */
const MET = 1e-4;
/** How many rounds of letting go of what can't be kept whole, before giving up. */
const LET_GO = 3;

/** What asks for a direction or a length, and so is not met by moving anything. */
const RESHAPES = new Set<string>([
  "parallel",
  "perpendicular",
  "tangent",
  "collinear",
  "angle",
  "angle-x",
  "equal",
]);
/** What asks for one number of a shape, and leaves it in place. */
const SIZES = new Set<string>(["radius", "diameter", "formula"]);

/**
 * Settle the drawing by moving shapes whole, with `settle`. Null when nothing
 * calls for it, or when it can't be done: the drawing is then as it was.
 */
export function placeFirst<R>(
  doc: CADDocument,
  /** Shapes already held still, by whoever calls. */
  held: ReadonlySet<string>,
  settle: (keep: Keep) => R,
): R | null {
  const asked = unmet(doc);
  if (asked.length === 0) return null;

  const links = new Links(doc, new Set(asked.map((a) => a.source)));
  const sized = new Set<string>();
  const reshaped = new Set<string>();
  for (const { type, refs } of asked) {
    const own = new Set(refs.filter((id) => !links.ground.has(id)));
    const toGround = refs.some((id) => links.ground.has(id)) || type === "fixedPoint";
    if (SIZES.has(type)) for (const id of own) sized.add(id);
    else if (RESHAPES.has(type) || (own.size === 1 && !toGround))
      for (const id of own) reshaped.add(id);
  }

  const whole = new Set<string>();
  const still = new Set(held);
  for (const piece of links.pieces(asked.flatMap((a) => a.refs))) {
    for (const id of piece) if (!reshaped.has(id)) whole.add(id);
    if (piece.some((id) => held.has(id))) continue;
    const largest = links.largest(piece);
    if (!largest.some((id) => reshaped.has(id))) for (const id of largest) still.add(id);
  }
  if (whole.size === 0) return null;

  const undo = remember(doc);
  /** Settle once. Returns what that leaves unmet, with the drawing put back. */
  const attempt = (stay: ReadonlySet<string>, keep: ReadonlySet<string>) => {
    const result = settle({ still: stay, whole: keep, sized });
    const left = unmet(doc);
    if (left.length === 0) return { result };
    undo();
    return { failed: left.flatMap((a) => a.refs) };
  };

  // Every way of changing no size comes before the first way that changes one.
  const ways = (still.size > held.size ? [still, held] : [held]).map((stay) => ({
    stay,
    keep: whole as ReadonlySet<string>,
    failed: [] as string[],
  }));
  for (let round = 0; round <= LET_GO; round++)
    for (const way of ways) {
      if (round > 0) {
        const failed = new Set(way.failed.filter((id) => !way.stay.has(id)));
        const keep = new Set([...way.keep].filter((id) => !failed.has(id)));
        // Nothing left to let go of, or nothing left to keep: not this way.
        if (keep.size === way.keep.size || keep.size === 0) continue;
        way.keep = keep;
      }
      const got = attempt(way.stay, way.keep);
      if (got.failed === undefined) return got.result;
      way.failed = got.failed;
    }
  return null;
}

/** How far off a drag may be from what is asked. Letting go settles it exactly. */
const DRAG_MET = 1e-2;

/** Constraints that hold two shapes together at a point, so that one pulls the other. */
const JOINS = new Set<string>(["coincident", "pointOnLine", "pointOnCircle", "midpoint", "tangent"]);

/**
 * Settle one frame of a drag with the shapes tied to the dragged ones kept whole,
 * and the dragged ones too where all of them is dragged. Null when nothing is tied
 * to them, or when it can't be done: the drawing is then as it was.
 */
export function dragWhole<R>(
  doc: CADDocument,
  /** The points that are dragged, as `id:key`, and where to. */
  pins: ReadonlyMap<string, Vec2>,
  held: ReadonlySet<string>,
  settle: (keep: Keep) => R,
): R | null {
  const dragged = new Set([...pins.keys()].map((k) => k.slice(0, k.indexOf(":"))));
  const links = new Links(doc, new Set());
  const pieces = links
    .pieces([...dragged])
    .filter((piece) => piece.length > 1 || links.toGround(piece[0]));
  if (pieces.length === 0) return null;
  const tied = new Set(pieces.flat());

  const pulled = new Set(doc.constraints.flatMap((c) => (JOINS.has(c.type) ? refsOf(c) : [])));
  let whole = new Set<string>();
  for (const ent of doc.entities) {
    if (!tied.has(ent.id)) continue;
    if (dragged.has(ent.id) && !ent.dofPoints().every((p) => pins.has(`${ent.id}:${p.key}`))) continue;
    const closed = ent.type === "rectangle" || (ent instanceof PolylineEntity && ent.closed);
    if (closed || !pulled.has(ent.id)) whole.add(ent.id);
  }
  // Lines joined end to end and nothing else: the solver has always done those.
  if (whole.size === 0) return null;

  const undo = remember(doc);
  // What is in a part goes with the part: that is put where the pointer has it, and
  // the rest comes after. The other way round, the part stays exactly where it is.
  const stay = new Set(held);
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  for (const piece of pieces) {
    const largest = links.largest(piece);
    const leads = largest.some((id) => dragged.has(id));
    for (const id of leads ? piece.filter((x) => dragged.has(x)) : largest) stay.add(id);
  }
  for (const [at, to] of pins) {
    const i = at.indexOf(":");
    if (stay.has(at.slice(0, i))) byId.get(at.slice(0, i))?.setPoint(at.slice(i + 1), to);
  }
  const result = settle({ still: stay, whole });
  if (unmet(doc).length === 0) return result;
  undo();
  for (let round = 0; round < 2 && whole.size > 0; round++) {
    const result = settle({ still: held, whole });
    const left = unmet(doc, DRAG_MET);
    if (left.length === 0) return result;
    undo();
    const failed = new Set(left.flatMap((a) => a.refs).filter((id) => !dragged.has(id)));
    const keep = new Set([...whole].filter((id) => !failed.has(id)));
    if (keep.size === whole.size) return null;
    whole = keep;
  }
  return null;
}

/**
 * What goes along when `moving` is moved: what a constraint ties to it
 * (`CADDocument.carriedBy`), and what is placed in it by a dimension.
 *
 * A dimension says how far apart, not on which side. Left behind by a quick move, a
 * slot 30 mm inside a part's left edge came out 30 mm outside it. So it is taken
 * along first, and the solve that follows only has to agree.
 */
export function carriedAlong(doc: CADDocument, moving: Entity[]): Entity[] {
  const carried = doc.carriedBy(moving);
  const ids = new Set(moving.map((e) => e.id));
  const taken = new Set([...ids, ...carried.map((e) => e.id)]);
  const links = new Links(doc, new Set());
  // A generated part is rebuilt from where its feature says it is, and a block is
  // where its own origin is: moving their shapes alone would leave those behind.
  const ofFeature = new Set(doc.features.map((f) => f.groupId));
  const notAlone = new Set(
    doc.groups.filter((g) => g.rigid || ofFeature.has(g.id)).flatMap((g) => g.entityIds),
  );
  const along = new Set(
    links
      .pieces([...ids])
      .filter((piece) => links.largest(piece).some((id) => ids.has(id)))
      .flatMap((piece) => piece.filter((id) => !taken.has(id) && !notAlone.has(id))),
  );
  if (along.size === 0) return carried;
  return [...carried, ...doc.entities.filter((e) => along.has(e.id) && doc.isMovable(e))];
}

type Asked = { source: unknown; type: string; refs: string[] };

/** Every constraint, dimension and formula that the drawing does not meet as it lies. */
export function unmet(doc: CADDocument, met = MET): Asked[] {
  const geo = docGeo(doc);
  const vars = varMap(doc.variables, builtinContext(doc));
  const off = (r: number[]) => r.some((v) => !(Math.abs(v) < met));
  const of = (c: Constraint | Dimension): Asked => ({ source: c, type: c.type, refs: refsOf(c) });
  return [
    ...doc.constraints.filter((c) => off(constraintResiduals(c, geo))).map(of),
    ...doc.dimensions.filter((d) => d.driving && off(dimensionResiduals(d, geo))).map(of),
    ...doc.bindings
      .filter((b) => off(bindingResiduals(b, geo, vars)))
      .map((b) => ({ source: b, type: "formula", refs: [b.entityId] })),
  ];
}

/** What is tied to what. Nothing is tied through what can't move. */
class Links {
  /** The stock, the origin, and every shape that is fixed. */
  readonly ground = new Set<string>([STOCK_ENTITY_ID, ORIGIN_ENTITY_ID]);
  private readonly byId: Map<string, Entity>;
  private readonly tied = new Map<string, string[][]>();
  private readonly joined = new Map<string, string[][]>();

  constructor(doc: CADDocument, asked: ReadonlySet<unknown>) {
    this.byId = new Map(doc.entities.map((e) => [e.id, e]));
    for (const c of doc.constraints)
      if (c.type === "fixed") for (const id of c.entities) this.ground.add(id);
    // A block is one body, whichever of its shapes something names.
    for (const g of doc.groups)
      if (g.rigid) for (const map of [this.tied, this.joined]) this.add(map, [g.id, ...g.entityIds]);
    for (const c of doc.constraints) {
      this.add(this.tied, refsOf(c));
      // Two shapes asked to meet are not joined until they do.
      if (c.type === "coincident" && !asked.has(c)) this.add(this.joined, refsOf(c));
    }
    for (const d of doc.dimensions) if (d.driving) this.add(this.tied, refsOf(d));
  }

  private add(map: Map<string, string[][]>, link: string[]): void {
    for (const id of link) {
      const list = map.get(id);
      if (list) list.push(link);
      else map.set(id, [link]);
    }
  }

  private reach(map: Map<string, string[][]>, from: string): string[] {
    const found = new Set([from]);
    // A Set grows under its own iterator, so this walks what it finds.
    for (const id of found)
      for (const link of map.get(id) ?? [])
        for (const x of link) if (!this.ground.has(x)) found.add(x);
    return [...found];
  }

  /** Whether something ties `id` to what can't move. */
  toGround(id: string): boolean {
    return (this.tied.get(id) ?? []).some((link) => link.some((x) => this.ground.has(x)));
  }

  /** The separate pieces of the drawing that `ids` are in. */
  pieces(ids: string[]): string[][] {
    const seen = new Set(this.ground);
    const pieces: string[][] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      const piece = this.reach(this.tied, id);
      for (const x of piece) seen.add(x);
      pieces.push(piece);
    }
    return pieces;
  }

  /**
   * The largest thing in `piece`: one shape, or an outline drawn as several that
   * are joined. Of two alike, the one that was picked first.
   */
  largest(piece: string[]): string[] {
    const seen = new Set<string>();
    let best: string[] = [];
    let most = -1;
    for (const id of piece) {
      if (seen.has(id)) continue;
      const shape = this.reach(this.joined, id);
      for (const x of shape) seen.add(x);
      const box = selectionBounds(shape.flatMap((x) => this.byId.get(x) ?? []));
      const across = box ? dist(box.min, box.max) : 0;
      if (across > most + 1e-6) {
        most = across;
        best = shape;
      }
    }
    return best;
  }
}
