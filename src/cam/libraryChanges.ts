/**
 * Where a job's tools differ from the Tool Library, and bringing one up to date.
 *
 * A job keeps its own copy of every library tool it uses, so editing the library
 * never changes a toolpath: a program that has been proven keeps cutting the way
 * it did, and a file cuts the same on a computer whose library is different. The
 * price is that a bit corrected in the library stays wrong in the job with
 * nothing saying so. This finds those tools for the notice in the Toolpaths
 * panel; `updateJobTool` is its button. Nothing here runs unless someone
 * clicks it.
 */

import type { CADDocument } from "../model/document";
import { type MaterialId, toolForMaterial } from "./materials";
import { embedTool, mirrorToolOntoOp } from "./toolPick";
import type { CAMOperation, ToolDef, ToolType } from "./types";

/** A tool value that changes what is cut. A tool number is not one: a job numbers its own. */
export type ToolValueKey =
  | "diameter"
  | "vAngle"
  | "tipDiameter"
  | "tipAngle"
  | "tipFlat"
  | "neckDiameter"
  | "reach"
  | "spindleSpeed"
  | "feedrate"
  | "plungeRate"
  | "safeZ"
  | "stepdown";

export interface ToolValueChange {
  key: ToolValueKey;
  /** What the job's copy says. Undefined where it says nothing. */
  job: number | undefined;
  library: number;
}

export interface ToolChanges {
  /** The library's tool as this job would take it: with a material set, its published numbers. */
  tool: ToolDef;
  changes: ToolValueChange[];
  /** The toolpaths an update would change. */
  ops: CAMOperation[];
}

/** The values each shape of cutter has, beside its diameter. Others may be left over from an earlier type. */
const SHAPE_KEYS: Partial<Record<ToolType, readonly ToolValueKey[]>> = {
  "v-bit": ["vAngle", "tipDiameter"],
  "tapered-ball-nose": ["vAngle", "tipDiameter"],
  drill: ["tipAngle"],
  "thread-mill": ["tipFlat", "neckDiameter", "reach"],
};

const CUT_KEYS: readonly ToolValueKey[] = ["spindleSpeed", "feedrate", "plungeRate", "safeZ"];

/** Closer than this is rounding, not an edit. Coarser for a feed, which is shown whole. */
function same(key: ToolValueKey, a: number, b: number): boolean {
  const feed = key === "feedrate" || key === "plungeRate" || key === "spindleSpeed";
  return Math.abs(a - b) <= (feed ? 0.1 : 1e-3);
}

/**
 * Does this toolpath still cut at the depth per pass its tool came with? Loading
 * a tool sets the toolpath's own Stepdown, so one that was typed over, or that a
 * formula drives, is the user's and an update leaves it.
 */
function followsStepdown(op: CAMOperation, jobTool: ToolDef): boolean {
  return (
    typeof jobTool.stepdown === "number" &&
    op.paramExprs?.stepdown === undefined &&
    same("stepdown", op.stepdown, jobTool.stepdown)
  );
}

/**
 * The job's tools whose library tool now says something else, in the job's own
 * order. A tool no toolpath uses, or one the library no longer has, is not
 * listed. Nor is one whose TYPE differs: that library entry is another cutter,
 * and a pocket handed a V-bit is not an update.
 */
export function libraryToolChanges(
  doc: { tools: readonly ToolDef[]; operations: readonly CAMOperation[]; material?: MaterialId },
  library: readonly ToolDef[],
): ToolChanges[] {
  const out: ToolChanges[] = [];
  for (const mine of doc.tools) {
    const ops = doc.operations.filter((o) => o.toolId === mine.id);
    if (ops.length === 0) continue;
    const entry = library.find((t) => t.id === mine.id);
    if (!entry || entry.toolType !== mine.toolType) continue;
    const tool = toolForMaterial(entry, doc.material);

    const changes: ToolValueChange[] = [];
    const compare = (key: ToolValueKey): void => {
      const job = mine[key];
      const lib = tool[key];
      if (typeof lib !== "number" || !Number.isFinite(lib)) return;
      if (typeof job === "number" && same(key, job, lib)) return;
      changes.push({ key, job, library: lib });
    };
    for (const key of ["diameter", ...(SHAPE_KEYS[mine.toolType] ?? []), ...CUT_KEYS] as const) compare(key);

    const deeper = ops.filter((o) => followsStepdown(o, mine));
    const everyOp = changes.length > 0;
    if (deeper.length > 0) compare("stepdown");
    if (changes.length > 0) out.push({ tool, changes, ops: everyOp ? ops : deeper });
  }
  return out;
}

/**
 * Bring the job's copy of `tool` up to date, and every toolpath on it. Tool
 * numbers stay the job's, and so does a Stepdown that was typed or that a
 * formula drives.
 */
export function updateJobTool(doc: CADDocument, tool: ToolDef): void {
  const was = doc.tools.find((t) => t.id === tool.id);
  if (!was) return;
  const ops = doc.operations.filter((o) => o.toolId === tool.id);
  const follow = ops.filter((o) => followsStepdown(o, was));
  const now = embedTool(doc.tools, tool, doc.material);
  for (const op of ops) mirrorToolOntoOp(op, now);
  if (typeof now.stepdown === "number" && now.stepdown > 0) {
    for (const op of follow) op.stepdown = now.stepdown;
  }
}
