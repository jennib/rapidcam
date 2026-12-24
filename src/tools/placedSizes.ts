/**
 * Did placing one shape by another change the size of either?
 *
 * It should not, and mostly can't any more (solver/placeFirst.ts). But a hole
 * drawn on the very middle of a part is tied to it, so "37 from the edge" can only
 * be had by a part 74 wide. That is what was asked for, and nothing on screen says
 * so: the part just became another one.
 */

import { formatLength, formatLengthWithUnit } from "../core/units";
import type { Dimension } from "../model/dimensions";
import type { CADDocument } from "../model/document";
import { CircleEntity, type Entity, type EntityId, PolylineEntity } from "../model/entities";
import { refsOf } from "../solver/turnFirst";

/** What asks how far apart two things are. An angle or a length is about size itself. */
const PLACES = new Set<string>([
  "horizontal",
  "vertical",
  "distance",
  "line-distance",
  "circle-gap",
  "point-line-distance",
]);

/** Width and height, or null for what has no size of its own: a line, a point. */
function sizeOf(e: Entity): [number, number] | null {
  const has =
    e.type === "rectangle" || e instanceof CircleEntity || (e instanceof PolylineEntity && e.closed);
  if (!has) return null;
  const b = e.bounds();
  return [b.max.x - b.min.x, b.max.y - b.min.y];
}

/** Every shape's size, if `dim` is a distance between two shapes; else null. */
export function sizesAround(
  doc: CADDocument,
  dim: Dimension,
): Map<EntityId, [number, number]> | null {
  const between = new Set(refsOf(dim).filter((id) => doc.entities.some((e) => e.id === id)));
  if (!PLACES.has(dim.type) || between.size < 2) return null;
  const sizes = new Map<EntityId, [number, number]>();
  for (const e of doc.entities) {
    const size = sizeOf(e);
    if (size) sizes.set(e.id, size);
  }
  return sizes;
}

/** The largest shape that is another size now, before and after, in words. */
export function changedSize(
  doc: CADDocument,
  sizes: ReadonlyMap<EntityId, [number, number]>,
): { before: string; after: string } | null {
  let found: { was: [number, number]; now: [number, number]; round: boolean } | null = null;
  for (const e of doc.entities) {
    const was = sizes.get(e.id);
    const now = was && sizeOf(e);
    if (!now || Math.hypot(now[0] - was[0], now[1] - was[1]) < 0.01) continue;
    if (!found || was[0] * was[1] > found.was[0] * found.was[1])
      found = { was, now, round: e instanceof CircleEntity };
  }
  if (!found) return null;
  const unit = doc.displayUnit;
  const say = ([w, h]: [number, number]): string =>
    found.round
      ? `⌀${formatLengthWithUnit(w, unit)}`
      : `${formatLength(w, unit)} × ${formatLengthWithUnit(h, unit)}`;
  return { before: say(found.was), after: say(found.now) };
}
