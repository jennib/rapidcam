/**
 * Choosing the project's material: the one place its published numbers are
 * written into a job that already has tools and toolpaths.
 *
 * WRITTEN, not looked up at cut time. Every consumer of a toolpath's feeds (the
 * post, the preview, the time estimate, pre-flight: twenty-odd call sites of
 * `resolveOpTool`) reads the job's copy of the tool. Teaching each of them about
 * materials would be twenty chances to forget one, and the one forgotten would
 * post numbers the dialog does not show. Writing the numbers into the job's
 * copies instead leaves every reader as it is, and the saved file says exactly
 * what will be cut. New copies take them on the way in (`adoptTool`,
 * `embedTool`, `libraryInJob` in `toolPick.ts`).
 *
 * Choosing a material is a deliberate, whole-project act, the way it is in
 * Easel and Carbide Create, so it sets every toolpath that runs a tool with
 * published numbers, a depth per pass someone typed included. The one thing it
 * does not touch is a depth a FORMULA drives: that is a decision written down,
 * and the caller says so. "Not set" changes nothing: the numbers already in the
 * job stay, because there is no published set to go back to.
 */

import type { CADDocument } from "../model/document";
import { type MaterialId, needsFluteCount, publishedCutFor } from "./materials";
import type { CAMOperation, ToolDef } from "./types";

/** What choosing a material did, for the notice that says so. */
export interface MaterialApplied {
  /** Toolpaths whose feed, plunge, spindle speed (and depth per pass) were set. */
  ops: CAMOperation[];
  /** Of those, the ones whose depth per pass a formula drives, left as it was. */
  formulaDepth: CAMOperation[];
  /** Tools a toolpath runs that have no published numbers: they keep their own. */
  uncovered: ToolDef[];
  /**
   * End mills a toolpath runs that WOULD have published numbers if their flute
   * count were known (`needsFluteCount`). They keep their own too, but the
   * notice names what is missing rather than blaming the table.
   */
  noFlutes: ToolDef[];
  /** Toolpaths not linked to a library tool: their numbers are their own. */
  unlinked: CAMOperation[];
}

export function applyMaterial(doc: CADDocument, material: MaterialId | undefined): MaterialApplied {
  const out: MaterialApplied = { ops: [], formulaDepth: [], uncovered: [], noFlutes: [], unlinked: [] };
  doc.material = material;
  if (!material) return out;

  for (const tool of doc.tools) {
    const cut = publishedCutFor(tool, material);
    if (!cut) continue;
    tool.feedrate = cut.feedrate;
    tool.plungeRate = cut.plungeRate;
    tool.spindleSpeed = cut.spindleSpeed;
    tool.stepdown = cut.stepdown;
  }

  for (const op of doc.operations) {
    const tool = op.toolId ? doc.tools.find((t) => t.id === op.toolId) : undefined;
    if (!tool) {
      out.unlinked.push(op);
      continue;
    }
    const cut = publishedCutFor(tool, material);
    if (!cut) {
      const list = needsFluteCount(tool, material) ? out.noFlutes : out.uncovered;
      if (!list.includes(tool)) list.push(tool);
      continue;
    }
    // The op's own copies of the feeds are what `resolveOpTool` falls back to if
    // the link is ever lost (`linkOpToTool` mirrors them for the same reason).
    op.feedrate = cut.feedrate;
    op.plungeRate = cut.plungeRate;
    op.spindleSpeed = cut.spindleSpeed;
    if (op.paramExprs?.stepdown === undefined) op.stepdown = cut.stepdown;
    else out.formulaDepth.push(op);
    out.ops.push(op);
  }
  return out;
}
