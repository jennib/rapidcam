import type { CAMOperation } from "./types";

/** Default radial finishing allowance (mm) when finishPass is on without an explicit value. */
export const FINISH_ALLOWANCE_DEFAULT = 0.2;

/**
 * Effective finishing allowance for an op: 0 when off, otherwise the requested
 * value clamped below the tool radius so the finish lap still plunges through
 * already-cleared stock (its centre stays inside the rough kerf).
 *
 * Read THIS, never `op.finishAllowance` raw, for how wide a profile cuts: a new
 * toolpath stores 0.2 with the finishing pass off. The collision pre-flight and
 * the nester's default gap both read it raw, so a nest one cutter apart with no
 * finishing pass reported a false collision ERROR, and Re-nest spaced parts
 * 0.2mm wider than the cut — just far enough that the cuts overlap instead of
 * sharing a line.
 */
export function finishAllowance(op: CAMOperation): number {
  if (!op.finishPass) return 0;
  const a = op.finishAllowance ?? FINISH_ALLOWANCE_DEFAULT;
  return Math.max(0, Math.min(a, (op.diameter / 2) * 0.8));
}
