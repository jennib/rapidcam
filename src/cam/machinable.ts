/**
 * What CAM is allowed to cut.
 *
 * Hidden geometry is excluded from output — the AutoCAD convention, where a
 * layer that is off does not plot, and the one most CAD/CAM users expect: if it
 * is not on screen, it does not end up in the program. Both kinds of hidden
 * count, the layer's and the entity's own (see the design tree).
 *
 * The obvious hazard is a silently shortened program, so this is deliberately
 * paired with the `hidden-geometry` pre-flight check in lint.ts: anything
 * dropped here is named before the file reaches the machine. Do not use one
 * without the other.
 *
 * Applied at the single point where each generator builds its id → entity map,
 * rather than at the ten-odd places downstream that resolve an id. Those all
 * already handle a missing entity, so an excluded one simply never arrives.
 *
 * A picked area does not come through that map: it is found again among all the
 * closed loops of the drawing, and asks {@link areaIsHidden}. An island is the
 * other way round, material the pocket leaves standing, and hiding it must not
 * have it cut away: {@link islandEntityMap}.
 */

import type { CADDocument } from "../model/document";
import {
  EllipseEntity,
  type Entity,
  type EntityId,
  PolyBezierEntity,
  PolylineEntity,
} from "../model/entities";
import { type RegionRef, regionRefBaseId } from "./types";

/** True when `e` should reach the toolpath: not construction, and not hidden. */
export function isMachinable(doc: CADDocument, e: Entity): boolean {
  if (e.isConstruction || !e.visible) return false;
  const layer = doc.layerFor(e);
  return layer?.visible !== false;
}

/**
 * An ellipse and a Pen curve as the polyline they are drawn as, with the same id and layer;
 * any other shape as it is.
 *
 * The generators ask what a shape is one type after another, and these two were missing from
 * most of those lists: Chamfer, and Engrave and Score on a laser, took one and cut nothing,
 * without a word. A polyline is in all of them.
 */
function asCut(e: Entity): Entity {
  if (!(e instanceof EllipseEntity || e instanceof PolyBezierEntity)) return e;
  const closed = e instanceof EllipseEntity || e.closed;
  const line = new PolylineEntity(e.outlinePoints(), closed, e.id);
  line.layerId = e.layerId;
  line.isConstruction = e.isConstruction;
  line.visible = e.visible;
  if (e.fixtureHeight !== undefined) line.fixtureHeight = e.fixtureHeight;
  return line;
}

/**
 * The id → entity map the G-code and stock-preview generators resolve against,
 * carrying only what may be cut.
 */
export function machinableEntityMap(doc: CADDocument): Map<EntityId, Entity> {
  return new Map(doc.entities.filter((e) => isMachinable(doc, e)).map((e) => [e.id, asCut(e)]));
}

/**
 * What a pocket's `islandIds` name, hidden or not. Hiding a shape may leave material
 * standing; it must never take away more, and a boss that is off the screen still stands.
 */
export function islandEntityMap(doc: CADDocument): Map<EntityId, Entity> {
  return new Map(doc.entities.filter((e) => !e.isConstruction).map((e) => [e.id, asCut(e)]));
}

/**
 * True when a picked area is bounded by something hidden, and so is not cut. The program and
 * the preview both ask this before they resolve one, and `hidden-geometry` in lint.ts names
 * the same shapes.
 */
export function areaIsHidden(doc: CADDocument, ref: RegionRef): boolean {
  return hiddenOpEntityIds(doc, ref.containingLoops.flat().map(regionRefBaseId)).length > 0;
}

/**
 * Ids an operation references that CAM will not cut because they are hidden,
 * ignoring construction geometry (excluding that is long-standing and expected,
 * so warning about it would be noise).
 */
export function hiddenOpEntityIds(doc: CADDocument, entityIds: readonly EntityId[]): EntityId[] {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  return entityIds.filter((id) => {
    const e = byId.get(id);
    return !!e && !e.isConstruction && !isMachinable(doc, e);
  });
}
