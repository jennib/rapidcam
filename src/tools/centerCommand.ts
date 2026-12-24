/**
 * "Center in…" command. Centres the selected item(s) inside a reference shape
 * (e.g. text inside a rectangle) with a single click — no construction line, no
 * manual Point-on-line.
 *
 * How it works: it adds a directional `center` constraint from the mover's
 * centre to the reference's centre on the chosen axis. That constraint is FULLY
 * LIVE but ONE-WAY — the solver follows the reference via a per-solve snapshot
 * (see solve()), so moving/resizing the reference re-centres the mover, editing
 * the mover (e.g. re-typing text) keeps it centred, and the mover can never drag
 * the reference. (A naive symmetric constraint between the two live centres does
 * drag the reference — measured: a rectangle jumped ~30mm — which is why the
 * `center` constraint is directional.)
 *
 * The reference can be a shape with a real centre point (a circle, image, or
 * RectEntity) OR a container built from lines/polylines — e.g. the Rectangle tool
 * emits FOUR lines, not one rect. For a line container we pin the mover to the
 * midpoint of the container's two diagonal corners, which live-tracks its centre.
 *
 * What moves can be such a shape too: a slot is two arcs and two lines. It is held
 * the same way, by two of its points with its middle halfway between them.
 */

import { collectClosedLoops } from "../cam/loops";
import { selectionBounds } from "../core/transform";
import { t } from "../i18n";
import { type Constraint, makeConstraint, type PointRef, samePointRef } from "../model/constraints";
import type { CADDocument } from "../model/document";
import {
  boundsContains,
  type Entity,
  type EntityId,
  PointEntity,
  PolylineEntity,
} from "../model/entities";

export type CenterAxis = "h" | "v" | "both";

export type CenterPlan =
  /** `movers`: for each constraint, everything the shape it moves is drawn with. */
  { ok: true; constraints: Constraint[]; movers: EntityId[][] } | { ok: false; reason: string };

const NEED_SELECTION = (): string => t("toolMsgs.centreNeedSel");

/** The key of an entity's centre point (rect/text/image → "center", circle/arc →
 *  "c"), or null when it has none (lines, polylines). Uses pickablePoints, whose
 *  entries always carry a key. */
export function centerKeyOf(ent: Entity): string | null {
  // Centre keys are a property of the entity TYPE, not something to discover by
  // enumerating every pickable point — a polyline with thousands of vertices has
  // no centre key, and calling pickablePoints() per selected entity was a hot
  // O(vertices) cost in `canCenter` on every document change.
  switch (ent.type) {
    case "circle":
    case "arc":
    case "ellipse":
      return "c";
    case "rectangle":
    case "text":
    case "image":
      return "center";
    default:
      return null;
  }
}

/** A shape: one entity, or every line and arc that an outline is drawn with. */
type Shape = Entity[];

/** Bounding-box area — used to pick the container (largest) as the reference. */
function areaOf(shape: Shape): number {
  const b = selectionBounds(shape)!;
  return Math.max(0, b.max.x - b.min.x) * Math.max(0, b.max.y - b.min.y);
}

/** The first of the largest. */
const largestOf = (shapes: Shape[]): Shape | null =>
  shapes.length === 0 ? null : shapes.reduce((p, q) => (areaOf(q) > areaOf(p) ? q : p));

/**
 * The point ref(s) whose centre/midpoint is the reference's live centre:
 *  - a single shape with a centre point → that point;
 *  - a container of lines/polylines → its two DIAGONAL corners (bbox extremes),
 *    whose midpoint tracks the container centre (exact for axis-aligned rects).
 * Returns null when no usable reference geometry is present.
 */
function referencePoints(refEnts: Entity[], axis: CenterAxis = "both"): PointRef[] | null {
  if (refEnts.length === 1) {
    const key = centerKeyOf(refEnts[0]);
    if (key) return [{ entityId: refEnts[0].id, key }];
  }
  // Two passes over `dofPoints` with O(1) memory: first the bbox extremes, then
  // the vertex nearest each diagonal corner. A segment midpoint is never an
  // extreme, so vertices/endpoints suffice. Materialising every pickable point
  // (the old code) was the dominant cost of `canCenter` over a large group.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let any = false;
  for (const e of refEnts) {
    for (const p of e.dofPoints()) {
      any = true;
      if (p.pos.x < minX) minX = p.pos.x;
      if (p.pos.y < minY) minY = p.pos.y;
      if (p.pos.x > maxX) maxX = p.pos.x;
      if (p.pos.y > maxY) maxY = p.pos.y;
    }
  }
  if (!any) return null;
  let lo: PointRef | null = null;
  let hi: PointRef | null = null;
  let loD = Infinity;
  let hiD = Infinity;
  // A corner may be cut away, by a joint's fingers for one. The point nearest to
  // it is then off to a side, so along one axis only that axis decides which.
  const acrossX = axis === "v" ? 1e-6 : 1;
  const acrossY = axis === "h" ? 1e-6 : 1;
  for (const e of refEnts) {
    for (const p of e.dofPoints()) {
      const dl = acrossX * (p.pos.x - minX) ** 2 + acrossY * (p.pos.y - minY) ** 2;
      if (dl < loD) {
        loD = dl;
        lo = { entityId: e.id, key: p.key };
      }
      const dh = acrossX * (p.pos.x - maxX) ** 2 + acrossY * (p.pos.y - maxY) ** 2;
      if (dh < hiD) {
        hiD = dh;
        hi = { entityId: e.id, key: p.key };
      }
    }
  }
  if (!lo || !hi) return null;
  return samePointRef(lo, hi) ? null : [lo, hi];
}

/** Whether the middle of `referencePoints(ents)` is not the middle of `ents`. */
function cornerCut(ents: Entity[]): boolean {
  const refs = referencePoints(ents);
  if (refs?.length !== 2) return false;
  const [p, q] = refs.map((r) => ents.find((e) => e.id === r.entityId)!.getPoint(r.key));
  const box = selectionBounds(ents)!;
  const off = (a: number, b: number, lo: number, hi: number) => Math.abs(a + b - lo - hi) > 1e-6;
  return off(p.x, q.x, box.min.x, box.max.x) || off(p.y, q.y, box.min.y, box.max.y);
}

/** More loose pieces than this is artwork, and this runs on every change. */
const MANY_PIECES = 400;

/** The selection, as the shapes a person would say it is. */
interface Pieces {
  /** What has a centre point of its own. */
  shapes: Shape[];
  /** Outlines drawn piece by piece, whole even if only one line was picked. */
  closed: Shape[];
  /** Lines and curves that don't close, with what is joined to them. */
  open: Shape[];
  /** Whatever else was picked: points, construction lines. */
  rest: Entity[];
}

/** For each of `picked`, all that is joined to it end to end by constraints. */
function joinedTo(doc: CADDocument, picked: Entity[]): (e: Entity) => Shape {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  // By their ends only: what meets the middle of an arc is not part of its outline.
  const isEnd = (p: PointRef): boolean => {
    const e = byId.get(p.entityId);
    return e !== undefined && p.key !== "c" && (e.type === "arc" || !centerKeyOf(e));
  };
  const next = new Map<EntityId, EntityId[]>();
  for (const c of doc.constraints) {
    if (c.type !== "coincident" || c.points.length !== 2 || !c.points.every(isEnd)) continue;
    const [p, q] = c.points.map((x) => x.entityId);
    next.set(p, [...(next.get(p) ?? []), q]);
    next.set(q, [...(next.get(q) ?? []), p]);
  }
  const of = new Map<EntityId, Shape>();
  for (const e of picked) {
    if (of.has(e.id)) continue;
    const found = new Set([e.id]);
    // A Set grows under its own iterator, so this walks what it finds.
    for (const id of found) for (const n of next.get(id) ?? []) found.add(n);
    const all = [...found].map((id) => byId.get(id)!);
    for (const id of found) of.set(id, all);
  }
  return (e) => of.get(e.id) ?? [e];
}

function piecesOf(doc: CADDocument, picked: Entity[]): Pieces {
  const drawn = picked.filter(
    (e) => !e.isConstruction && !(e instanceof PointEntity) && (e.type === "arc" || !centerKeyOf(e)),
  );
  const closed: Shape[] = [];
  const open: Shape[] = [];
  const taken = new Set<Entity>();
  if (drawn.length > 0 && drawn.length <= MANY_PIECES) {
    const joined = joinedTo(doc, drawn);
    const all = [...new Set(drawn.flatMap(joined))];
    const loops = collectClosedLoops(all).map((l) => all.filter((e) => l.ids.includes(e.id)));
    for (const e of drawn) {
      if (taken.has(e)) continue;
      const loop = loops.find((l) => l.includes(e));
      const whole = loop ?? joined(e);
      // An arc by itself has a centre like any circle.
      if (!loop && whole.length === 1 && centerKeyOf(e)) continue;
      (loop ? closed : open).push(whole);
      for (const x of whole) taken.add(x);
    }
  }
  const left = picked.filter((e) => !taken.has(e));
  return {
    shapes: left.filter((e) => centerKeyOf(e)).map((e) => [e]),
    closed,
    open,
    rest: left.filter((e) => !centerKeyOf(e)),
  };
}

/** One shape that moves, and what it is centred in. */
interface Move {
  mover: Shape;
  container: Entity[];
}

/**
 * What of the selection moves, and into what. The largest shape stays, and the
 * others go to its middle, however they were drawn. With no shape to go into but a
 * line or a point, that is where they go.
 */
function partition(doc: CADDocument): Move[] {
  const sel = doc.selected;
  // Picking one panel of a generated part selects all of it. What the generator
  // drew is then what to centre in, and what was added to it is what moves.
  const ofFeature = new Set(doc.features.map((f) => f.groupId));
  const generated = new Set(
    doc.groups.filter((g) => ofFeature.has(g.id)).flatMap((g) => g.entityIds),
  );
  const own = sel.filter((e) => !generated.has(e.id));
  if (own.length > 0 && own.length < sel.length) {
    const { shapes, closed } = piecesOf(doc, own);
    const movers = [...shapes, ...closed];
    const moving = new Set(movers.flat());
    const stays = sel.filter((e) => !moving.has(e));
    if (movers.length > 0)
      return movers.map((mover) => ({ mover, container: containerOf(mover, stays) ?? stays }));
  }

  const { shapes, open, rest, ...drawn } = piecesOf(doc, sel);
  const picked = new Set(sel);
  const loose = sel.filter((e) => !shapes.some((s) => s.includes(e)));
  // Text goes in what is drawn round it, however long the text. A picture too.
  const solid = shapes.filter(([e]) => e.type !== "text" && e.type !== "image");
  // One line of an outline, picked with something smaller, is that line alone.
  const whole = largestOf([...solid, ...drawn.closed.filter((o) => o.every((e) => picked.has(e)))]);
  const closed = drawn.closed.filter(
    (o) => o.every((e) => picked.has(e)) || (whole && areaOf(o) < areaOf(whole)),
  );
  const largest = loose.length > 0 ? largestOf([...solid, ...closed]) : largestOf(shapes);
  const isIn = (s: Shape): boolean => {
    const [a, b] = [selectionBounds(largest!)!, selectionBounds(s)!];
    return boundsContains(a, b.min) && boundsContains(a, b.max);
  };
  const stays = largest !== null && (loose.length === 0 || closed.includes(largest));
  // An outline goes in a shape larger than it. A loose line only if it lies there:
  // anywhere else it is a line to put the shape on.
  const goesIn = !largest
    ? []
    : closed.includes(largest)
      ? closed.filter((o) => o !== largest && (shapes.length === 0 || isIn(o)))
      : [...closed, ...open.filter(isIn)];
  if (!largest || (!stays && goesIn.length === 0))
    return shapes.map((mover) => ({ mover, container: containerOf(mover, loose) ?? loose }));

  const homes = [...largest, ...closed.flat(), ...rest];
  // Parts side by side are not one part: what lies in none is centred in them all.
  const all = !closed.includes(largest) || loose.every((e) => isIn([e])) ? largest : loose;
  const moves = shapes
    .filter((s) => s !== largest)
    .map((mover) => ({ mover, container: containerOf(mover, homes) ?? all }));
  // An outline that something is centred in is a place to go, and stays as well.
  const used = new Set(moves.flatMap((m) => m.container));
  for (const mover of goesIn)
    if (!mover.some((e) => used.has(e)))
      moves.push({ mover, container: containerOf(mover, homes) ?? largest });
  return moves;
}

/**
 * What `mover` is centred in, of all that was selected with it: the outline it
 * lies in, or the smallest of them. Null when it lies in none.
 */
function containerOf(mover: Shape, among: Entity[]): Entity[] | null {
  const b = selectionBounds(mover)!;
  const at = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
  const around = among.filter(
    (e) =>
      !mover.includes(e) &&
      (e.type === "rectangle" || (e instanceof PolylineEntity && e.closed)) &&
      areaOf([e]) > areaOf(mover) &&
      boundsContains(e.bounds(), at),
  );
  if (around.length === 0) return null;
  return [around.reduce((p, q) => (areaOf([q]) < areaOf([p]) ? q : p))];
}

/**
 * The point or two that hold `mover` by its middle along `axis`. Null when it has
 * none, or when it would come apart: lines that only touch don't move as one.
 */
function moverPoints(doc: CADDocument, mover: Shape, axis: CenterAxis): PointRef[] | null {
  const key = mover.length === 1 ? centerKeyOf(mover[0]) : null;
  if (key) return [{ entityId: mover[0].id, key }];
  const pair = referencePoints(mover, axis);
  if (pair?.length !== 2) return null;
  const [p, q] = pair.map((r) => mover.find((e) => e.id === r.entityId)!.getPoint(r.key));
  const box = selectionBounds(mover)!;
  const off = (k: "x" | "y") => Math.abs(p[k] + q[k] - box.min[k] - box.max[k]) > 1e-3;
  if ((axis !== "v" && off("x")) || (axis !== "h" && off("y"))) return null;
  const along = new Set([mover[0], ...doc.carriedBy([mover[0]])]);
  return mover.every((e) => along.has(e)) ? pair : null;
}

/** True when the current selection can be centred (≥1 mover + a reference). */
export function canCenter(doc: CADDocument): boolean {
  if (doc.selected.length < 2) return false;
  return partition(doc).some((m) => referencePoints(m.container) !== null);
}

/** Plan the constraints to centre the selected mover(s) inside the reference.
 *  Pure — the caller applies with history/solve/rollback. */
export function planCenter(doc: CADDocument, axis: CenterAxis): CenterPlan {
  if (doc.selected.length < 2) return { ok: false, reason: NEED_SELECTION() };
  const moves = partition(doc);
  if (moves.length === 0) return { ok: false, reason: NEED_SELECTION() };

  // axis param: 0 = X-only (centre horizontally), 1 = Y-only (centre vertically),
  // absent = both axes.
  const constraints: Constraint[] = [];
  const movers: EntityId[][] = [];
  for (const { mover, container } of moves) {
    // An outline with a corner cut away, or a triangle, has no one pair of points with its centre
    // between them, so its two axes are asked for apart.
    const apart = cornerCut(container) || cornerCut(mover);
    const axes: CenterAxis[] = axis === "both" && apart ? ["h", "v"] : [axis];
    for (const a of axes) {
      const refPoints = referencePoints(container, a);
      if (!refPoints) return { ok: false, reason: NEED_SELECTION() };
      const own = moverPoints(doc, mover, a);
      if (!own) return { ok: false, reason: t("toolMsgs.centreOutline") };
      const [m, m2] = own;
      const [r, r2 = r] = refPoints;
      constraints.push(
        makeConstraint("center", {
          points: m2 ? [m, r, r2, m2] : [m, ...refPoints],
          params: a === "h" ? [0] : a === "v" ? [1] : undefined,
        }),
      );
      movers.push(mover.map((e) => e.id));
    }
  }
  return { ok: true, constraints, movers };
}
