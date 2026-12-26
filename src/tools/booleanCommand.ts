/**
 * Boolean operations on closed sketch geometry — union, subtract, intersect.
 *
 * The *cutting* need was already met: `collectClosedLoops` and the region-seed
 * machinery work out what to machine from overlapping shapes, so two overlapping
 * rectangles always cut correctly. What had no path was the *editing* need —
 * merging them into a single outline you can then offset, dimension or fillet
 * (#245). LightBurn, Vectric and AutoCAD all have this; Fusion's sketch
 * environment, whose architecture RapidCAM otherwise shares, does not.
 *
 * **Non-destructive.** The inputs stay in the document and are converted to
 * CONSTRUCTION geometry. That is not a half-measure, it is the whole reason this
 * is safe to run: a boolean cannot carry the inputs' constraints and dimensions
 * onto a new outline, so deleting them would silently drop that work. Keeping
 * them keeps it, and `X` puts them back to normal.
 *
 * Construction rather than merely "kept", because `collectClosedLoops` skips
 * construction geometry — so CAM sees the result and not the originals. Leaving
 * the inputs machinable would cut both the originals AND the result: overlapping
 * passes, a wrong part, and nothing on screen to say so. That is the defect class
 * this codebase keeps paying for, and it would have been introduced by the
 * gentler-sounding option.
 */

import { collectClosedLoops, type RegionLoop } from "../cam/loops";
import {
  intersectPolygonSets,
  signedArea,
  subtractPolygonSets,
  unionPolygons,
} from "../cam/offset";
import type { Vec2 } from "../core/vec2";
import { t } from "../i18n";
import type { CADDocument } from "../model/document";
import { carryPartTags, commonPartTags, type Entity, PolylineEntity } from "../model/entities";

export type BooleanOp = "union" | "subtract" | "intersect";

export const BOOLEAN_LABELS: Record<BooleanOp, string> = {
  union: "Union",
  subtract: "Subtract",
  intersect: "Intersect",
};

export interface BooleanOutcome {
  /** How many closed outlines the operation produced. */
  created: number;
  /** Why nothing happened, or null when it did. */
  why: string | null;
}

/**
 * Rings smaller than this in mm² are dropped.
 *
 * clipper2 can emit hairline slivers where two edges are all but collinear —
 * a few nanometres across, invisible, and a toolpath that plunges and retracts
 * for nothing. 0.01mm² is far below any feature anyone draws and far above the
 * slivers.
 */
const MIN_RING_AREA_MM2 = 0.01;

/**
 * The closed loops of the selection, in document order.
 *
 * Document order is the z-order the whole app already uses — `hitTestAll` calls
 * the most-recently-drawn one "topmost" — and it is what the Design Tree shows.
 * `subtract` needs *some* answer to "which shape is the subject", and selection
 * ORDER is not recorded anywhere: `doc.selected` is derived from each entity's
 * `selected` flag, so it comes back in document order no matter what you clicked
 * first. Inventing a click-order field to serve one command would be a new piece
 * of invisible state; reading the order the user can already see is not.
 */
function selectedLoops(doc: CADDocument): RegionLoop[] {
  const chosen = new Set(doc.selected.map((e) => e.id));
  if (chosen.size === 0) return [];
  const order = new Map(doc.entities.map((e, i) => [e.id, i]));
  return collectClosedLoops(doc.selected).sort(
    (a, b) => (order.get(a.ids[0]) ?? 0) - (order.get(b.ids[0]) ?? 0),
  );
}

/** Run `op` over the selection. See the file comment for what "non-destructive" means here. */
export function booleanSelected(doc: CADDocument, op: BooleanOp): BooleanOutcome {
  const loops = selectedLoops(doc);

  if (loops.length < 2) {
    // Two different refusals, because the fixes differ. "Nothing closed here"
    // points at the geometry; "only one" points at the selection.
    return {
      created: 0,
      why: loops.length === 0 ? t(`toolMsgs.boolNoClosed_${op}`) : t(`toolMsgs.boolOnlyOne_${op}`),
    };
  }

  // All the same way round, whichever way each was drawn: these fills take a loop that
  // runs the other way as a hole, so what two shapes share was cut out of their union.
  const polys = loops.map((l) => (signedArea(l.verts) < 0 ? [...l.verts].reverse() : l.verts));
  let rings: Vec2[][];
  if (op === "union") {
    rings = unionPolygons(polys);
  } else if (op === "subtract") {
    // Everything else removed from the FIRST in document order — Illustrator's
    // "Minus Front", where the shape behind survives. The label says so.
    rings = subtractPolygonSets([polys[0]], polys.slice(1));
  } else {
    // Fold, so three overlapping shapes mean the area common to all three
    // rather than to the first two.
    rings = polys.slice(1).reduce<Vec2[][]>((acc, p) => intersectPolygonSets(acc, [p]), [polys[0]]);
  }

  rings = rings.filter((r) => r.length >= 3 && Math.abs(signedArea(r)) >= MIN_RING_AREA_MM2);

  if (rings.length === 0) {
    // A real geometric answer, not a failure — and the one case where saying
    // nothing would read as a broken command.
    return {
      created: 0,
      why: op === "intersect" ? t("toolMsgs.noOverlap") : t("toolMsgs.cancelOut"),
    };
  }

  const sources: Entity[] = [...doc.selected];
  // One shape out of several is still the part it started as: the first with a
  // name, or for a subtraction the one being cut into.
  const tagsOf = (l: RegionLoop) => commonPartTags(sources.filter((e) => l.ids.includes(e.id)));
  const kept = rings.length === 1 ? (op === "subtract" ? loops.slice(0, 1) : loops) : [];
  const tags = kept.map(tagsOf);
  const name = tags.find((x) => x.name)?.name;
  const grain = tags.find((x) => x.grain)?.grain;
  for (const e of doc.entities) e.selected = false;

  for (const ring of rings) {
    const e = new PolylineEntity(ring, true);
    e.layerId = doc.activeLayerId;
    carryPartTags({ name, grain }, e);
    e.selected = true;
    doc.add(e);
  }

  // The inputs stay, as reference. See the file comment: construction is what
  // keeps CAM from cutting the originals as well as the result.
  for (const e of sources) e.isConstruction = true;

  doc.emitChange();
  return { created: rings.length, why: null };
}
