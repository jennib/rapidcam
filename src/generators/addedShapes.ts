/**
 * What people add to a generator's parts, and how it goes along with them.
 *
 * A generator owns the shapes it drew and nothing else, so a shelf-pin hole in
 * a cabinet side was a loose circle that happened to lie on it: drag the cabinet
 * and the hole stayed behind; make the side taller in Edit… and, wherever the
 * rebuild put the side, the hole was still where the side used to be, to be
 * drilled in the scrap or in the next part (benchmark F10).
 *
 * What is on a part is asked of the drawing every time, with the question Nest
 * asks ({@link scanParts}): inside the outline or not. Nothing is stored, so
 * there is no list of holes to go stale when one is deleted, copied or moved
 * off the part.
 *
 * - **Picking** a generated thing picks what was added to it ({@link picks}).
 *   Everything that works on the selection then takes both along, and what is
 *   highlighted is what will move. A hole can still be picked and moved alone.
 *   A shape drawn by hand is not a part to this rule: dragging a rectangle does
 *   not take what is inside it, as in every other drawing program.
 * - **Rebuilding** moves it by hand ({@link noteAdded}): each shape stays where
 *   it was measured from its part's lower-left corner, as the generator draws
 *   the part, whichever way the part has been turned since. One dimensioned to
 *   an edge then follows that edge, because the solver runs next.
 */

import { scanParts } from "../cam/nest/nestDoc";
import { translateBlock } from "../core/transform";
import { pointInPolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import { blockSubtreeEntityIds } from "../model/blockTree";
import { constraintEntityIds } from "../model/constraints";
import type { CADDocument, GroupDef } from "../model/document";
import { CircleEntity, type Entity, type EntityId } from "../model/entities";
import { patternStepKeys, turnPattern } from "../model/patternEngine";
import { refsOf } from "../solver/turnFirst";
import { fitRigidMove, type RigidMove } from "./keepPlacement";

/** One part of a generated feature, and what is on it that the generator did not draw. */
export interface AddedToPart {
  outlineIds: EntityId[];
  ids: EntityId[];
}

/** What has been added to each part of `group`; parts with nothing added are left out. */
export function addedByPart(doc: CADDocument, group: GroupDef): AddedToPart[] {
  const own = new Set(group.entityIds);
  if (doc.entities.length <= own.size) return [];
  return scanParts(doc, own)
    .parts.map((p) => ({
      outlineIds: p.outlineIds,
      ids: p.entityIds.filter((id) => !own.has(id)),
    }))
    .filter((p) => p.ids.length > 0);
}

/** Whether a generator drew this group (and nobody has ungrouped it since). */
export const isFeatureGroup = (doc: CADDocument, group: GroupDef | null): group is GroupDef =>
  !!group && doc.features.some((f) => f.groupId === group.id);

/** The ids of everything added to `group`'s parts. Empty when no generator drew it. */
export function addedTo(doc: CADDocument, group: GroupDef | null): EntityId[] {
  return isFeatureGroup(doc, group) ? addedByPart(doc, group).flatMap((p) => p.ids) : [];
}

/**
 * Every shape a click on `id` picks: the group it is in, with what was added to
 * its parts. Empty when nothing groups it, and then it is picked alone.
 */
export function picks(doc: CADDocument, id: EntityId): EntityId[] {
  return [...doc.selectionMemberIds(id), ...addedTo(doc, doc.selectionGroupOf(id))];
}

/** After picking many at once: also pick what was added to each generated thing picked whole. */
export function pickAdded(doc: CADDocument): void {
  if (doc.features.length === 0) return;
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  for (const f of doc.features) {
    const group = doc.groups.find((g) => g.id === f.groupId);
    if (!group || group.entityIds.length === 0) continue;
    if (!group.entityIds.every((id) => byId.get(id)?.selected)) continue;
    for (const id of addedTo(doc, group)) byId.get(id)!.selected = true;
  }
}

/** Points that fix where a shape is and how it is turned, in a stable order. */
const anchors = (e: Entity): Vec2[] => e.pickablePoints().map((p) => ({ ...p.pos }));

const apply = (m: RigidMove, p: Vec2): Vec2 => {
  const c = Math.cos(m.angle);
  const s = Math.sin(m.angle);
  return { x: c * p.x - s * p.y + m.tx, y: s * p.x + c * p.y + m.ty };
};

/** A part's outline as its generator draws it, before it is put anywhere. */
export interface DrawnOutline {
  points: Vec2[];
  /** Of the box round it: lower left first, then lower right, upper right, upper left. */
  corners: Vec2[];
}

export const drawnOutline = (e: Entity): DrawnOutline => ({
  points: anchors(e),
  corners: cornersOf(e).map((p) => ({ ...p })),
});

/** The outer edge of a shape as points, for asking what lies on it. */
function ringOf(e: Entity): Vec2[] {
  if (e instanceof CircleEntity) {
    return Array.from({ length: 72 }, (_, i) => {
      const a = (i * Math.PI) / 36;
      return { x: e.center.x + e.radius * Math.cos(a), y: e.center.y + e.radius * Math.sin(a) };
    });
  }
  return e.dofPoints().length >= 3 ? e.dofPoints().map((p) => p.pos) : cornersOf(e);
}

function cornersOf(e: Entity): Vec2[] {
  const { min, max } = e.bounds();
  return [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
}

/** Whether all of `e` lies on the part that `ring` outlines. */
function liesOn(e: Entity, ring: Vec2[]): boolean {
  const { min, max } = e.bounds();
  const mid = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
  const reach =
    e instanceof CircleEntity
      ? [
          { x: min.x, y: mid.y },
          { x: max.x, y: mid.y },
          { x: mid.x, y: min.y },
          { x: mid.x, y: max.y },
        ]
      : e.dofPoints().length >= 2
        ? e.dofPoints().map((p) => p.pos)
        : cornersOf(e);
  return reach.every((p) => pointInPolygon(p, ring));
}

/** Slide shapes the generator did not draw, with all that is measured from the world about them. */
export function slideShapes(doc: CADDocument, ids: readonly EntityId[], d: Vec2): void {
  if (Math.hypot(d.x, d.y) <= 1e-9) return;
  const moving = new Set(ids);
  const inBlock = new Set<EntityId>();
  // Read before anything moves: the copies are matched to their places by it.
  const patterns = doc.patterns
    .filter((p) =>
      [...p.sourceIds, ...p.instanceIds.flat(), ...(p.boundaryId ? [p.boundaryId] : [])].every(
        (id) => moving.has(id),
      ),
    )
    .map((p) => ({ p, keys: patternStepKeys(doc, p) }));
  for (const g of doc.groups) {
    if (!g.rigid || g.parentGroupId) continue;
    const members = blockSubtreeEntityIds(doc, g);
    if (members.length === 0 || !members.every((id) => moving.has(id))) continue;
    translateBlock(g, doc, d);
    for (const id of members) inBlock.add(id);
  }
  for (const e of doc.entities) if (moving.has(e.id) && !inBlock.has(e.id)) e.translate(d);
  for (const { p, keys } of patterns)
    turnPattern(doc, p, 0, (q) => ({ x: q.x + d.x, y: q.y + d.y }), keys);
  for (const c of doc.constraints) {
    if (c.type !== "fixedPoint" || !c.params || c.params.length < 2) continue;
    if (constraintEntityIds(c).every((id) => moving.has(id)))
      c.params = [c.params[0] + d.x, c.params[1] + d.y, ...c.params.slice(2)];
  }
  // Another generator's output on the part (one made to go there) moved whole.
  for (const f of doc.features) {
    if (!f.offset) continue;
    const g = doc.groups.find((x) => x.id === f.groupId);
    if (g && g.entityIds.length > 0 && g.entityIds.every((id) => moving.has(id)))
      f.offset = { x: f.offset.x + d.x, y: f.offset.y + d.y };
  }
}

const placedCorners = (
  outline: Entity,
  move: RigidMove | null,
  drew: DrawnOutline | undefined,
): Vec2[] =>
  move && drew ? drew.corners.map((c) => apply(move, c)) : cornersOf(outline).map((c) => ({ ...c }));

/** What has to move together with `id`: its block, or the pattern it is in. */
function movesWith(doc: CADDocument, id: EntityId): EntityId[] {
  for (const g of doc.groups) {
    if (!g.rigid || g.parentGroupId) continue;
    const members = blockSubtreeEntityIds(doc, g);
    if (members.includes(id)) return members;
  }
  for (const p of doc.patterns) {
    const members = [...p.sourceIds, ...p.instanceIds.flat()];
    if (members.includes(id)) return members;
  }
  return [id];
}

/**
 * A shape measured from an edge that came closer, now past it: 100 mm below the
 * top of a side that is 200 mm shorter. The dimension reads the same 100 mm
 * above the edge, and the solver takes the nearer way, off the part. So such a
 * shape is put where one of the part's other corners would have taken it, and
 * the solver goes on from there.
 */
function returnMeasured(
  doc: CADDocument,
  note: { id: EntityId; whole: EntityId[] },
  outline: Entity,
  went: readonly Vec2[],
): void {
  const ring = ringOf(outline);
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const measured = new Set(
    [...doc.constraints, ...doc.dimensions.filter((d) => d.driving)]
      .map(refsOf)
      .filter((refs) => refs.includes(note.id))
      .flat(),
  );
  const done = new Set<EntityId>();
  for (const id of note.whole) {
    if (!measured.has(id) || done.has(id) || liesOn(byId.get(id)!, ring)) continue;
    const unit = movesWith(doc, id);
    for (const x of unit) done.add(x);
    for (const w of went.slice(1)) {
      const d = { x: w.x - went[0].x, y: w.y - went[0].y };
      slideShapes(doc, unit, d);
      if (unit.every((x) => liesOn(byId.get(x)!, ring))) break;
      slideShapes(doc, unit, { x: -d.x, y: -d.y });
    }
  }
}

/** Where each part was, and what was on it, until the rebuild has placed them again. */
export interface NotedAdded {
  /**
   * Bring what was added to where its part is now.
   *
   * @param drawn how the rebuild drew the outline with this id, before placing it
   * @returns the shapes to look at once the drawing is solved, for
   *          {@link strandedShapes}
   */
  follow(drawn: (outlineId: EntityId) => DrawnOutline | undefined): CADDocument["addedToCheck"];
}

/**
 * Note what has been added to `group`'s parts and how each lies, before a
 * rebuild. `last` is how the generator drew each outline last time; undefined
 * when it can no longer say.
 */
export function noteAdded(
  doc: CADDocument,
  group: GroupDef,
  last: (outlineId: EntityId) => DrawnOutline | undefined,
): NotedAdded {
  const byId = () => new Map(doc.entities.map((e) => [e.id, e] as const));
  const before = byId();
  const notes = addedByPart(doc, group).flatMap(({ outlineIds, ids }) => {
    const id = outlineIds.find((x) => last(x)) ?? outlineIds[0];
    const outline = before.get(id);
    if (!outline) return [];
    const drew = last(id);
    const move = drew ? fitRigidMove(drew.points, anchors(outline)) : null;
    const ring = ringOf(outline);
    const shapes = ids.map((x) => before.get(x)).filter((e): e is Entity => !!e);
    return [
      {
        id,
        ids,
        angle: move?.angle ?? null,
        corners: placedCorners(outline, move, drew),
        // One that already hung over the edge (a slot that runs out) is meant to.
        whole: shapes.filter((e) => liesOn(e, ring)).map((e) => e.id),
      },
    ];
  });

  return {
    follow(drawn) {
      const check: CADDocument["addedToCheck"] = [];
      const ask = (ids: readonly EntityId[], on: EntityId | null) => {
        for (const id of ids) check.push({ id, on });
      };
      const now = byId();
      for (const note of notes) {
        const outline = now.get(note.id);
        if (!outline) {
          // The part is gone (one shelf fewer). What was on it is not on anything.
          ask(note.ids, null);
          continue;
        }
        const drew = drawn(note.id);
        const move = drew ? fitRigidMove(drew.points, anchors(outline)) : null;
        const turned =
          note.angle === null || !move || Math.abs(Math.sin((move.angle - note.angle) / 2)) > 1e-6;
        const corners = placedCorners(outline, turned ? null : move, drew);
        const went = corners.map((c, i) => ({
          x: c.x - note.corners[i].x,
          y: c.y - note.corners[i].y,
        }));
        slideShapes(doc, note.ids, went[0]);
        if (turned) {
          // A part someone had reshaped or mirrored is drawn again as it was made,
          // so how the shapes lie on it is anyone's guess.
          ask(note.ids, null);
          continue;
        }
        returnMeasured(doc, note, outline, went);
        ask(note.whole, note.id);
      }
      return check;
    },
  };
}

/** Of the shapes a rebuild asked to look at, those that are on no part of theirs now. */
export function strandedShapes(doc: CADDocument, check: CADDocument["addedToCheck"]): EntityId[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const out = new Set<EntityId>();
  for (const { id, on } of check) {
    const shape = byId.get(id);
    if (!shape) continue;
    const outline = on === null ? undefined : byId.get(on);
    if (!outline || !liesOn(shape, ringOf(outline))) out.add(id);
  }
  return [...out];
}
