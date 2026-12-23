/**
 * Where a cut goes into the part beside it, marked on the drawing.
 *
 * The export check has always caught this, but only at export, long after the part
 * was put there. The marks are that check's own answer (`profileCutInto`), so the
 * drawing and the export cannot disagree. Made when the drawing settles, not on
 * every frame, and dropped as soon as either shape is no longer where it was.
 */

import { type CutInto, profileCutInto } from "../cam/lint";
import { collectClosedLoops } from "../cam/loops";
import { isMachinable } from "../cam/machinable";
import type { Vec2 } from "../core/vec2";
import type { CADDocument } from "../model/document";
import type { EntityId } from "../model/entities";

export interface CutMark {
  /** The material the cutter would take out of the neighbour. */
  area: Vec2[][];
  /** What to write on it. Null on the second half of a pair: once is enough. */
  label: string | null;
  /** The shapes it was worked out from, and where they were. */
  from: { id: EntityId; at: string }[];
}

const place = (doc: CADDocument, id: EntityId): string => {
  const e = doc.entities.find((x) => x.id === id);
  if (!e) return "";
  const { min, max } = e.bounds();
  return [min.x, min.y, max.x, max.y].map((n) => n.toFixed(3)).join(" ");
};

export function cutMarks(doc: CADDocument, say: (cut: CutInto) => string): CutMark[] {
  // A beam takes no width out of the neighbour, and a tufting gun cuts nothing.
  if (doc.isLaser || doc.isTufting) return [];
  const told = new Set<string>();
  return profileCutInto(doc).map((cut) => {
    const pair = [...cut.cutIds, ...cut.intoIds].sort().join(" ");
    const first = !told.has(pair);
    told.add(pair);
    return {
      area: cut.area,
      label: first ? say(cut) : null,
      from: [...cut.cutIds, ...cut.intoIds].map((id) => ({ id, at: place(doc, id) })),
    };
  });
}

/**
 * What the marks depend on, as text. The drawing says "changed" for a click on a
 * shape too, and on a detailed one working the marks out can take half a second.
 */
export function cutMarksKey(doc: CADDocument): string {
  if (!doc.operations.some((op) => op.type === "profile")) return "";
  const loops = collectClosedLoops(doc.entities.filter((e) => isMachinable(doc, e)));
  return [
    doc.machineKind,
    doc.displayUnit,
    JSON.stringify(doc.operations),
    JSON.stringify(doc.tools),
    ...loops.map((l) => `${l.ids.join(",")}:${l.verts.map((p) => `${p.x},${p.y}`).join(" ")}`),
  ].join("|");
}

/** The marks whose shapes are all still where they were. */
export function marksStillTrue(marks: readonly CutMark[], doc: CADDocument): CutMark[] {
  return marks.filter((m) => m.from.every((f) => place(doc, f.id) === f.at));
}
