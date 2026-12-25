/**
 * A drill's point, and how deep a Drill toolpath goes because of it.
 *
 * A twist drill ends in a cone, so a hole is only its full width that much above
 * where the drill stops: 1.65 mm for a 5.5 mm drill of 118 degrees. `depth` is where
 * the point stops, unless `drillTipThrough` is on. Then it is how deep the hole is at
 * full width and the point goes below it, as Fusion's "Drill tip through bottom" does.
 * One definition, read by the program, the 3D preview and the checks.
 */

import { type CAMOperation, DEFAULTS } from "./types";

type Drilled = Pick<CAMOperation, "toolType" | "diameter" | "tipAngle">;

/** How long the drill's point is, mm. 0 for a tool that has none. */
export function drillPointLength(op: Drilled): number {
  if (op.toolType !== "drill") return 0;
  const angle = op.tipAngle && op.tipAngle > 0 ? Math.min(op.tipAngle, 180) : DEFAULTS.tipAngle;
  return Math.max(0, op.diameter || 0) / 2 / Math.tan((angle * Math.PI) / 360);
}

/**
 * How far below `depth` the toolpath goes, mm. Never more than the drill is wide,
 * which is a 53 degree point: a tip angle of 1 in a damaged or mistyped file would
 * otherwise send a 6 mm drill 340 mm down.
 */
export function drillPastDepth(op: Drilled & Pick<CAMOperation, "type" | "drillTipThrough">): number {
  if (op.type !== "drill" || op.drillTipThrough !== true) return 0;
  return Math.min(drillPointLength(op), op.diameter);
}

/** Where a Drill toolpath stops, mm, negative: the end of the drill's point. */
export function drillBottom(op: CAMOperation): number {
  return op.depth - drillPastDepth(op);
}
