/**
 * Where an imported drawing is put.
 *
 * A file brings its own coordinates, and its origin is wherever its author's
 * program put it. Dropped in as-is, an SVG's lower-left corner became the corner
 * of the SHEET, which is not even the corner of the material: the stock sits
 * inset from it, centred, to leave room for clamps. A newcomer's first import
 * therefore lay beside the blank, and a toolpath on it cut nothing.
 *
 * So imports are centred on the material. It is the placement that always works:
 * anything smaller than the blank lands wholly on it with room all round, which an
 * outside profile needs (the cutter runs a tool diameter past the line, so a part
 * flush with the edge of the stock sends it off the stock). It is also easy to
 * undo, since the import arrives selected and grouped and moves as one.
 */

import { selectionBounds } from "../core/transform";
import type { Entity } from "../model/entities";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Move `entities` so the middle of their bounding box is the middle of `target`.
 * Returns the shift applied, or null when there is nothing to place.
 */
export function centerOn(entities: Entity[], target: Rect): { dx: number; dy: number } | null {
  const b = selectionBounds(entities);
  if (!b) return null;
  const dx = target.x + target.width / 2 - (b.min.x + b.max.x) / 2;
  const dy = target.y + target.height / 2 - (b.min.y + b.max.y) / 2;
  if (dx !== 0 || dy !== 0) for (const e of entities) e.translate({ x: dx, y: dy });
  return { dx, dy };
}
