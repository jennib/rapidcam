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
 */

import { selectionBounds } from "../core/transform";
import { t } from "../i18n";
import { type Constraint, makeConstraint, type PointRef, samePointRef } from "../model/constraints";
import type { CADDocument } from "../model/document";
import { boundsContains, type Entity, PolylineEntity } from "../model/entities";

export type CenterAxis = "h" | "v" | "both";

export type CenterPlan = { ok: true; constraints: Constraint[] } | { ok: false; reason: string };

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
      return "c";
    case "rectangle":
    case "text":
    case "image":
      return "center";
    default:
      return null;
  }
}

/** Bounding-box area — used to pick the container (largest) as the reference. */
function boundsArea(ent: Entity): number {
  const b = ent.bounds();
  return Math.max(0, b.max.x - b.min.x) * Math.max(0, b.max.y - b.min.y);
}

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

/** Split the selection into the mover(s) and the reference container. Movers are
 *  the shapes with a centre point; if any line/polyline is selected it forms the
 *  container, otherwise the largest centre-shape is the container. */
function partition(doc: CADDocument): {
  movers: { ent: Entity; key: string }[];
  refEnts: Entity[];
} {
  const sel = doc.selected;
  // Picking one panel of a generated part selects all of it. What the generator
  // drew is then what to centre in, and what was added to it is what moves.
  const ofFeature = new Set(doc.features.map((f) => f.groupId));
  const generated = new Set(
    doc.groups.filter((g) => ofFeature.has(g.id)).flatMap((g) => g.entityIds),
  );
  const isOwn = (e: Entity) => centerKeyOf(e) !== null && !generated.has(e.id);
  const own = sel.filter(isOwn);
  if (own.length > 0 && sel.some((e) => generated.has(e.id)))
    return {
      movers: own.map((e) => ({ ent: e, key: centerKeyOf(e)! })),
      refEnts: sel.filter((e) => !isOwn(e)),
    };
  const withCentre = sel.filter((e) => centerKeyOf(e));
  const withoutCentre = sel.filter((e) => !centerKeyOf(e));

  if (withoutCentre.length > 0) {
    // Lines/polylines present → they form the container; centre-shapes move.
    return {
      movers: withCentre.map((e) => ({ ent: e, key: centerKeyOf(e)! })),
      refEnts: withoutCentre,
    };
  }
  if (withCentre.length < 2) return { movers: [], refEnts: [] };
  // All selected shapes have a centre → the largest is the container.
  let ref = withCentre[0];
  for (const e of withCentre) if (boundsArea(e) > boundsArea(ref)) ref = e;
  return {
    movers: withCentre.filter((e) => e !== ref).map((e) => ({ ent: e, key: centerKeyOf(e)! })),
    refEnts: [ref],
  };
}

/**
 * What `mover` is centred in, of all that was selected with it: the outline it
 * lies in, or the smallest of them. All of it together when it lies in none.
 */
function containerOf(mover: Entity, refEnts: Entity[]): Entity[] {
  const b = mover.bounds();
  const at = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
  const around = refEnts.filter(
    (e) =>
      (e.type === "rectangle" || (e instanceof PolylineEntity && e.closed)) &&
      boundsArea(e) > boundsArea(mover) &&
      boundsContains(e.bounds(), at),
  );
  if (around.length === 0) return refEnts;
  return [around.reduce((p, q) => (boundsArea(q) < boundsArea(p) ? q : p))];
}

/** True when the current selection can be centred (≥1 mover + a reference). */
export function canCenter(doc: CADDocument): boolean {
  if (doc.selected.length < 2) return false;
  const { movers, refEnts } = partition(doc);
  return movers.length > 0 && referencePoints(refEnts) !== null;
}

/** Plan the constraints to centre the selected mover(s) inside the reference.
 *  Pure — the caller applies with history/solve/rollback. */
export function planCenter(doc: CADDocument, axis: CenterAxis): CenterPlan {
  if (doc.selected.length < 2) return { ok: false, reason: NEED_SELECTION() };
  const { movers, refEnts } = partition(doc);
  if (movers.length === 0) return { ok: false, reason: NEED_SELECTION() };

  // axis param: 0 = X-only (centre horizontally), 1 = Y-only (centre vertically),
  // absent = both axes.
  const constraints: Constraint[] = [];
  for (const m of movers) {
    const container = containerOf(m.ent, refEnts);
    // An outline with a corner cut away has no one pair of points with its centre
    // between them, so its two axes are asked for apart.
    const axes: CenterAxis[] = axis === "both" && cornerCut(container) ? ["h", "v"] : [axis];
    for (const a of axes) {
      const refPoints = referencePoints(container, a);
      if (!refPoints) return { ok: false, reason: NEED_SELECTION() };
      constraints.push(
        makeConstraint("center", {
          points: [{ entityId: m.ent.id, key: m.key }, ...refPoints],
          params: a === "h" ? [0] : a === "v" ? [1] : undefined,
        }),
      );
    }
  }
  return { ok: true, constraints };
}
