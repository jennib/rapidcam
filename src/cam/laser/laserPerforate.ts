/**
 * Split a closed laser cut ring into the beam-ON runs a perforated cut leaves.
 *
 * Reuses the mill's tab-region math ({@link ../tabs}): placing evenly-spaced or
 * per-spacing regions around a closed path is the same problem whether the
 * region becomes a Z-lift bridge (a mill tab) or a beam-off gap (a laser
 * perforation) — only what happens inside the region differs, and for a laser
 * nothing does: the runs on either side of a gap are simply never emitted, so
 * the beam is off for exactly the gap's arc length. No cutter-radius correction
 * is needed the way {@link ../tabs.standingTabWidth} needs one for a mill tab —
 * a beam has no radius to sweep into the gap, so the `gapWidth` asked for is the
 * bridge actually left standing.
 */
import type { Vec2 } from "../../core/vec2";
import { computeTabRegions, pathLengths, resolveTabCount, splitPathForTabs } from "../tabs";
import type { PerforateDef } from "../types";

/**
 * The beam-ON runs of a perforated closed ring, `null` when perforation isn't
 * active (disabled, a non-positive `gapWidth`, or too few vertices to trace),
 * or `[]` when the requested gaps consume the whole ring (nothing survives to
 * cut — worth a note upstream rather than a silently vanished profile).
 */
export function perforateRuns(ring: Vec2[], perf: PerforateDef | undefined): Vec2[][] | null {
  if (!perf?.enabled || perf.gapWidth <= 0 || ring.length < 3) return null;
  const cumLens = pathLengths(ring);
  const totalLen = cumLens[ring.length];
  if (totalLen <= 0) return null;
  const bySpacing = perf.strategy === "spacing" && (perf.spacing ?? 0) > 0;
  const count = resolveTabCount(totalLen, perf.count, bySpacing ? perf.spacing : undefined);
  if (count <= 0) return null;
  if (totalLen <= perf.gapWidth) return []; // a single gap already consumes the whole loop

  const regions = computeTabRegions(totalLen, count, perf.gapWidth);
  const segs = splitPathForTabs(ring, cumLens, regions);

  // Stitch consecutive cutting (non-gap) segments into runs.
  const runs: Vec2[][] = [];
  let current: Vec2[] = [];
  for (const seg of segs) {
    if (seg.isTab) {
      if (current.length > 1) runs.push(current);
      current = [];
    } else {
      if (current.length === 0) current.push(seg.p0);
      current.push(seg.p1);
    }
  }
  if (current.length > 1) runs.push(current);

  // A run that WRAPS the closed path's start point (both the first and last
  // segments are cutting, i.e. no gap sits on the seam) was split in two only
  // because arc-length is measured from an arbitrary vertex 0 — physically it
  // is one continuous piece. Left unmerged, the seam would restart the beam at
  // a point nobody asked to perforate. Join the two halves back into one run.
  if (runs.length > 1 && !segs[0].isTab && !segs[segs.length - 1].isTab) {
    const first = runs.shift()!;
    const last = runs.pop()!;
    runs.push([...last, ...first.slice(1)]);
  }

  return runs;
}
