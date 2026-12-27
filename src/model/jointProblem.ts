/**
 * Why a finger joint is drawn as plain edges, in terms the user can act on.
 *
 * `doc.fingerJointProblems` holds what the geometry found. This adds what only the
 * joint and the sheet know: a relief that does not fit the side of a finger is the
 * material's fault when the depth follows the sheet, and the message can then give
 * both numbers. The drawing, the toolpath form, the Finger Joint tool and the export
 * check all read it from here, so they cannot give different reasons.
 */

import { formatLengthWithUnit, fromMM, toMM, type Unit } from "../core/units";
import type { CADDocument } from "./document";
import { type FingerJointDef, reliefDepth } from "./fingerJoint";
import type { JointSyncProblem } from "./fingerJointSync";

export type JointProblemReason = JointSyncProblem | "material-too-thin";

export interface JointProblemInfo {
  reason: JointProblemReason;
  /** The shallower of the two depths, with its unit. */
  depth: string;
  /** The least depth the corner relief fits in, with its unit. */
  needs: string;
}

/** Rounded UP to the last digit shown, so that typing the number back is enough. */
function atLeast(mm: number, unit: Unit): string {
  const digits = unit === "in" ? 1000 : 100;
  return formatLengthWithUnit(toMM(Math.ceil(fromMM(mm, unit) * digits - 1e-6) / digits, unit), unit);
}

/** Null when the joint is drawn. */
export function jointProblem(doc: CADDocument, j: FingerJointDef): JointProblemInfo | null {
  const problem = doc.fingerJointProblems.get(j.id);
  if (!problem) return null;
  return {
    reason: problem === "too-shallow" && j.depthFromSheet ? "material-too-thin" : problem,
    depth: formatLengthWithUnit(Math.min(j.depthA, j.depthB), doc.displayUnit),
    needs: atLeast(reliefDepth(j.fillet, j.filletR), doc.displayUnit),
  };
}

/** The reason in English, for the command line and the MCP server; the app has its own words. */
export function jointProblemEnglish({ reason, depth, needs }: JointProblemInfo): string {
  const text: Record<JointProblemReason, string> = {
    "missing-edge": "one of its edges no longer exists.",
    "length-mismatch": "its two edges are different lengths.",
    "too-short": "the edges are too short for one finger with these widths.",
    "finger-too-narrow": "the allowance leaves no finger.",
    "gap-too-narrow": "the allowance leaves nothing between the slots.",
    "fillet-too-big": "the corner relief is too big for the fingers or gaps.",
    "too-shallow": `the fingers (${depth} deep) are too shallow for the corner relief, which needs at least ${needs}.`,
    "material-too-thin": `the material (${depth}) is too thin for the corner relief, which needs at least ${needs}.`,
    "shaped-corner": "a corner at the end of an edge is rounded or cut.",
    "bad-settings": "a width or depth is not a positive number.",
    "same-shape": "both sides are on the same shape.",
    "not-closed": "the polyline is not closed.",
    "edge-taken": "one of its edges already has another joint.",
    "cuts-through":
      "it cuts out through the far side of a part, or into another joint on it. Make the part wider, or the joint shallower.",
  };
  return text[reason];
}
