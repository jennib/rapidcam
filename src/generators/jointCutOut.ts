/**
 * "Cut out these parts" in the Finger Joint form: the toolpath that cuts joined
 * panels free, made from what the joints already say.
 *
 * It is one ordinary outside profile, through the sheet, and from then on it is the
 * user's: the bit, the feeds, the tabs and the order depend on their machine, not on
 * the joint. It does not own the joints either. A panel's outline takes its joints'
 * combs wherever it is read, so a joint changed later is cut as it is then.
 *
 * Mill documents only: a laser's job is built from its layers (cam/laserJob.ts), and
 * a tufting gun cuts nothing.
 */

import { widestJointCutter } from "../cam/machinability";
import { type CAMOperation, DEFAULTS, seversOutline, type ToolDef } from "../cam/types";
import type { CADDocument } from "../model/document";
import { cutIds } from "./drawingSuggest";
import { assignToolNumbers, buildOp } from "./suggestOps";

export interface JointParts {
  /** Panels no toolpath cuts free yet. */
  uncut: string[];
  /** The toolpaths that cut the others free. */
  cutBy: CAMOperation[];
}

/**
 * The panels of these joints, and which are cut free already. Null when there is
 * nothing to offer: another machine, or no joint among them that is drawn. A joint
 * that is not drawn leaves plain edges, and cutting those out makes scrap.
 */
export function jointParts(doc: CADDocument, jointIds: readonly string[]): JointParts | null {
  if (doc.isLaser || doc.isTufting) return null;
  const wanted = new Set(jointIds);
  const panels = new Set<string>();
  for (const j of doc.fingerJoints) {
    if (!wanted.has(j.id) || doc.fingerJointProblems.has(j.id)) continue;
    panels.add(j.a.entityId);
    panels.add(j.b.entityId);
  }
  if (panels.size === 0) return null;
  // A shallow profile is a groove or a scored line, and leaves the panel in the sheet. One
  // inside the line or on it frees something, but not a panel whose joints fit.
  const stock = { thickness: doc.stockThickness, isLaser: false };
  const cut = new Set<string>();
  const cutBy: CAMOperation[] = [];
  for (const op of doc.operations) {
    if (op.side === "inside" || op.side === "on" || !seversOutline(op, stock)) continue;
    const mine = [...cutIds(op)].filter((id) => panels.has(id));
    if (mine.length === 0) continue;
    cutBy.push(op);
    for (const id of mine) cut.add(id);
  }
  return { uncut: [...panels].filter((id) => !cut.has(id)), cutBy };
}

/**
 * Add the toolpath that cuts `entityIds` free, as the job's last: anything already
 * cut in a panel has to happen while the sheet still holds it.
 *
 * The bit is the library's end mill closest to the widest one that gets into every
 * joint on these panels. With none that small, the toolpath asks for that size and
 * has no `toolId`, which the caller says out loud.
 */
export function addJointCutOut(
  doc: CADDocument,
  entityIds: readonly string[],
  name: string,
  library: readonly ToolDef[],
): CAMOperation | null {
  const { notch, relief } = widestJointCutter(doc, entityIds);
  const op = buildOp(
    doc,
    {
      name,
      kind: "profile-outside",
      depth: "through",
      toolDiameter: Math.min(relief ?? DEFAULTS.diameter, notch),
      maxToolDiameter: Math.min(relief ?? Number.POSITIVE_INFINITY, notch),
    },
    [...entityIds],
    { library },
  );
  if (!op) return null;
  assignToolNumbers(doc, [op], library);
  doc.operations.push(op);
  return op;
}
