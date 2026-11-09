/**
 * What a tufting toolpath stitches, read off the drawing: the lines a Tuft
 * Line follows and the shapes a Tuft Fill floods, in design millimetres — and
 * the frame that carries them onto the machine.
 */

import type { Vec2 } from "../../core/vec2";
import { type CADDocument, resolveOrigin, stockBox } from "../../model/document";
import { type Entity, PointEntity } from "../../model/entities";
import { opLinePaths } from "../linePaths";
import { collectClosedLoops } from "../loops";
import { machinableEntityMap } from "../machinable";
import type { CAMOperation } from "../types";
import { type CarveRegion, groupContoursIntoRegions } from "../vcarve";
import type { TuftMachine } from "./tuftMachine";
import type { TuftPath } from "./tuftPlan";

/**
 * Design ↔ machine coordinates. The machine works from the BACK of the cloth,
 * so with `mirror` on, X is reflected about the centre of the frame (the stock
 * rectangle) before the work origin is applied: the frame lands where it was,
 * the design inside it runs the other way.
 */
export interface TuftFrame {
  mirrored: boolean;
  toMachine(p: Vec2): Vec2;
  toDesign(p: Vec2): Vec2;
}

export function tuftFrame(doc: CADDocument, m: Pick<TuftMachine, "mirror">): TuftFrame {
  const { ox, oy } = resolveOrigin(doc);
  const box = stockBox(doc);
  const twiceCx = 2 * box.x + box.width;
  const mx = (x: number): number => (m.mirror ? twiceCx - x : x);
  return {
    mirrored: m.mirror,
    toMachine: (p) => ({ x: mx(p.x) - ox, y: p.y - oy }),
    toDesign: (p) => ({ x: mx(p.x + ox), y: p.y + oy }),
  };
}

/** The live, cuttable entities an operation names. */
function targets(op: CAMOperation, doc: CADDocument): Entity[] {
  const map = machinableEntityMap(doc);
  const out: Entity[] = [];
  for (const id of op.entityIds) {
    const e = map.get(id);
    if (e && !e.isConstruction) out.push(e);
  }
  return out;
}

/**
 * The lines a Tuft Line follows, in design mm, plus what it had to skip. Read
 * the same way as every line-following toolpath's (cam/linePaths.ts).
 */
export function tuftLinePaths(
  op: CAMOperation,
  doc: CADDocument,
): { paths: TuftPath[]; notes: string[] } {
  return opLinePaths(op, doc, { follower: "a tufting gun" });
}

/**
 * The shapes a Tuft Fill floods, in design mm: every closed outline among the
 * op's geometry, grouped even–odd so the middle of an "O" stays empty.
 */
export function tuftFillRegions(
  op: CAMOperation,
  doc: CADDocument,
): { regions: CarveRegion[]; notes: string[] } {
  const ents = targets(op, doc);
  const loops = collectClosedLoops(ents);
  const used = new Set(loops.flatMap((l) => l.ids));
  const notes: string[] = [];
  const open = ents.filter((e) => !used.has(e.id) && !(e instanceof PointEntity));
  if (open.length > 0)
    notes.push(
      `${open.length} shape${open.length === 1 ? "" : "s"} skipped — a fill needs a closed outline ` +
        `(use Tuft Line to follow an open line)`,
    );
  return { regions: groupContoursIntoRegions(loops.map((l) => l.verts)), notes };
}
