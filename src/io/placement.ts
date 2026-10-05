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
 *
 * A picture is the same problem with one more number. It used to be sized at 60% of
 * the SHEET, which was the whole work area until the stock became a smaller blank
 * inside a bigger sheet (room for clamps). On a 120 mm laser blank that placed a
 * 132 mm picture, and the first export ended in "85,546 moves travel outside the
 * stock". So pictures are sized from the stock too (see {@link fitPicture}).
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
 * The rectangle an import belongs on: the stock, or the whole canvas when there is no
 * separate blank (a rotary job's canvas IS the unrolled surface).
 */
export function placementTarget(doc: {
  stockRect: Rect | null;
  canvas: { width: number; height: number };
}): Rect {
  return doc.stockRect ?? { x: 0, y: 0, width: doc.canvas.width, height: doc.canvas.height };
}

/**
 * Where a picture of `pxWidth` x `pxHeight` lands on `target`: aspect kept, the longer
 * side `fraction` of the SMALLER side of the target, centred. Whatever the shape of
 * either, it fits: the longer side is at most `fraction` of the smaller target side, so
 * the shorter side is too. The person can then set an exact size in the properties panel.
 */
export function fitPicture(
  pxWidth: number,
  pxHeight: number,
  target: Rect,
  fraction = 0.8,
): Rect {
  const longest = Math.min(target.width, target.height) * fraction;
  const width = pxWidth >= pxHeight ? longest : (longest * pxWidth) / pxHeight;
  const height = pxHeight >= pxWidth ? longest : (longest * pxHeight) / pxWidth;
  return {
    x: target.x + target.width / 2 - width / 2,
    y: target.y + target.height / 2 - height / 2,
    width,
    height,
  };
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
