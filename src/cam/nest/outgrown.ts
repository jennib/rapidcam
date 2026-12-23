/**
 * Which parts that a rebuild GREW now crowd something.
 *
 * A rebuild keeps a nested part at its corner (generators/keepPlacement.ts). A
 * part that shrinks stays inside the space it was nested in; one that grows
 * reaches up and to the right, into whatever was nested there. A thinner board
 * makes a finger box's bottom bigger, so changing the board after nesting did
 * exactly that: seen in the app, 0.52 mm left where the cutter needs 6.
 *
 * "Grew" alone is not worth a prompt, because most growth lands in empty sheet.
 * Crowding is:
 * - a cut that now reaches into a neighbour, by pre-flight's own
 *   `profile-collision` check (the same function export runs, so the prompt and
 *   pre-flight cannot disagree), or
 * - a part that now runs past the edge of the sheet it is on.
 *
 * A part with no profile toolpath yet can only be judged by the stock edge:
 * without a cutter there is no clearance to measure. Pre-flight checks it again
 * once a toolpath cuts it out.
 */

import type { CADDocument } from "../../model/document";
import { profileCollisionIds } from "../lint";
import { sheetOf, sheetRects } from "./nestSheets";

/** How far past the stock's edge a part must reach to count (mm). */
const EDGE_TOL = 1e-6;

/**
 * The parts in `parts` (each a list of entity ids) that now crowd a neighbour
 * or run past the stock. Ids no longer in the document are ignored; a part with
 * none left is dropped. Empty on a job that is not nested on a flat sheet.
 */
export function crowdedParts(doc: CADDocument, parts: readonly string[][]): string[][] {
  if (parts.length === 0 || doc.isRotary || doc.isTufting) return [];
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  const live = parts
    .map((ids) => ids.filter((id) => byId.has(id)))
    .filter((ids) => ids.length > 0);
  if (live.length === 0) return [];

  const sheets = sheetRects(doc);
  const pastStock = (ids: string[]): boolean =>
    ids.some((id) => {
      const b = byId.get(id)!.bounds();
      const s = sheets[sheetOf(sheets, b)];
      return (
        !s ||
        b.min.x < s.x - EDGE_TOL ||
        b.min.y < s.y - EDGE_TOL ||
        b.max.x > s.x + s.width + EDGE_TOL ||
        b.max.y > s.y + s.height + EDGE_TOL
      );
    });

  // The collision check is the costly half: run it once, and only when the
  // stock edge has not already settled every part.
  let colliding: Set<string> | null = null;
  return live.filter((ids) => {
    if (pastStock(ids)) return true;
    colliding ??= profileCollisionIds(doc);
    return ids.some((id) => colliding!.has(id));
  });
}
