/**
 * What a new toolpath should start as, read from what is selected.
 *
 * "+ Add Toolpath" used to open every closed shape as Profile (outside). On a
 * hole that is the one wrong answer: the cutter runs outside the line, so the
 * hole comes out a cutter's width too big. The v3 benchmark hit it in three jobs
 * of six (a shelf side's pin holes, a jig plate's slot, an enclosure's cut-outs).
 *
 * The rules are Suggest Toolpaths' own (`drawingSuggest.ts`), so the two cannot
 * disagree about what a hole is: a closed shape with exactly one outline around
 * it. One case is added here: a hole in the middle of a counterbore has two
 * outlines around it, the part's and the counterbore's own circle, and is a hole
 * all the same. (Suggest Toolpaths still leaves that one to the user, because it
 * would have to guess how deep the counterbore goes.) A selection of nothing but
 * the counterbores' own circles starts as **Pocket**, the floor being the point
 * of one. A selection of nothing but holes starts as
 *
 *  - **Drill**, when every hole is a circle of one size no bigger than
 *    {@link DRILL_MAX_MM} and the job or library has a drill of that size. The
 *    dialog does not switch to a drill bit when Drill is chosen, so Drill is only
 *    offered with the bit that makes it right;
 *  - **Profile (inside)** otherwise, which cuts the hole at the size drawn with
 *    any end mill that gets in.
 *
 * Anything else (an outline, lettering, a mix of holes and outlines, a shape
 * nested deeper, an open line) returns null and the dialog keeps its usual
 * start. Pocket is never guessed for anything but a counterbore: a through-hole
 * and a blind pocket are the same drawing, and only the user knows which they
 * meant.
 */

import { collectClosedLoops, type RegionLoop } from "../../../cam/loops";
import { insideReach, regionReach } from "../../../cam/machinability";
import { DRILL_TOLERANCE_MM, libraryInJob, pickLibraryTool } from "../../../cam/toolPick";
import type { ToolDef } from "../../../cam/types";
import { DRILL_MAX_MM, enclosingLoops } from "../../../generators/drawingSuggest";
import type { CADDocument } from "../../../model/document";
import { CircleEntity, type Entity } from "../../../model/entities";

/** Two circles whose centres are this close are one hole's, mm. */
const SAME_CENTRE_MM = 0.01;

export interface SelectionStart {
  combo: "drill" | "profile-inside" | "pocket";
  /** For Drill: the job's or library's drill of the holes' size. */
  drill?: ToolDef;
  /** Whether a cutter of diameter `d` (mm) gets into every selected hole. */
  fits: (d: number) => boolean;
  /**
   * How well a cutter of diameter `d` (mm) does, 0 for one that gets into none of
   * the holes. Getting into more of them comes first, then having room to move in
   * more: a ⌀6 bit enters a ⌀6.5 recess, and pre-flight warns that it is a tight
   * fit, so a ⌀3 is the better start (benchmark job 10).
   */
  rating: (d: number) => number;
}

/**
 * Whether `outer` is the counterbore or countersink circle of the round hole
 * `hole`: a bigger circle about the same centre.
 */
function isCounterbore(outer: RegionLoop, hole: RegionLoop, doc: CADDocument): boolean {
  if (outer.ids.length !== 1 || hole.ids.length !== 1) return false;
  const a = doc.entities.find((e) => e.id === outer.ids[0]);
  const b = doc.entities.find((e) => e.id === hole.ids[0]);
  if (!(a instanceof CircleEntity) || !(b instanceof CircleEntity)) return false;
  return (
    a.radius > b.radius &&
    Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y) < SAME_CENTRE_MM
  );
}

export function selectionStart(
  doc: CADDocument,
  selected: readonly Entity[],
  library: readonly ToolDef[] | undefined,
): SelectionStart | null {
  // Mill only: a laser's cut is its kerf, and a tufting gun has its own types.
  if (doc.isLaser || doc.isTufting || selected.length === 0) return null;

  const loops = collectClosedLoops(doc.entities);
  const picked = new Set(selected.map((e) => e.id));
  // Text contours are `sub` loops of one TextEntity: lettering, not holes.
  const chosen = loops.filter((L) => L.sub === undefined && L.ids.some((id) => picked.has(id)));
  if (chosen.length === 0) return null;
  // Every selected entity is part of a chosen loop, and every chosen loop is
  // wholly selected: half a shape is not a hole to cut.
  const inLoops = new Set(chosen.flatMap((L) => L.ids));
  if (selected.some((e) => !inLoops.has(e.id))) return null;
  if (chosen.some((L) => L.ids.some((id) => !picked.has(id)))) return null;

  // Not with both circles selected: they go to different depths, so no one
  // toolpath is right for the two.
  const others = loops.filter((L) => !chosen.includes(L));
  for (const L of chosen) {
    const around = enclosingLoops(L, loops).filter(
      (M) => !(others.includes(M) && isCounterbore(M, L, doc)),
    );
    if (around.length !== 1 || around[0].sub !== undefined) return null;
  }

  const recesses = chosen.every((L) => others.some((M) => isCounterbore(L, M, doc)));

  const reached = new Map<number, { into: number; room: number }>();
  const reach = (d: number): { into: number; room: number } => {
    let n = reached.get(d);
    if (n === undefined) {
      const each = chosen.map((L) => (recesses ? regionReach(L.verts, [], d) : insideReach(L.verts, d)));
      n = { into: each.filter((r) => r !== "dead").length, room: each.filter((r) => r === "ok").length };
      reached.set(d, n);
    }
    return n;
  };
  const fits = (d: number) => reach(d).into === chosen.length;
  const rating = (d: number) => reach(d).into * (chosen.length + 1) + reach(d).room;
  if (recesses) return { combo: "pocket", fits, rating };

  const circles = chosen.map((L) =>
    L.ids.length === 1 ? doc.entities.find((e) => e.id === L.ids[0]) : undefined,
  );
  if (library && circles.every((c): c is CircleEntity => c instanceof CircleEntity)) {
    const d = 2 * circles[0].radius;
    const oneSize = circles.every((c) => Math.abs(2 * c.radius - d) <= DRILL_TOLERANCE_MM);
    if (oneSize && d <= DRILL_MAX_MM) {
      const drill = pickLibraryTool(libraryInJob(library, doc.tools, doc.material), {
        toolType: "drill",
        preferred: d,
        unit: doc.displayUnit,
      });
      if (drill) return { combo: "drill", drill, fits, rating };
    }
  }
  return { combo: "profile-inside", fits, rating };
}
