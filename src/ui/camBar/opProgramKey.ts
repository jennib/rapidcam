/**
 * Cache identity for "this operation's posted program" — everything that
 * program is a function of, in one string.
 *
 * Two caches key off this and neither can afford a false hit. The run-time
 * estimate puts a number on a card the operator reads before cutting; the 2-D
 * backplot draws the cutter path on the drawing. A miss costs one re-post. A
 * false hit leaves a wrong answer that nothing ever corrects, because the entry
 * looks present and no re-render asks again.
 *
 * So the key must name every input, and the two that bit hardest are the ones
 * the op's own JSON does NOT carry:
 *
 * - **The resolved tool.** With `toolId` set, feeds and diameter come from
 *   `doc.tools`, not from the op ({@link resolveOpTool}). Halving a bound
 *   tool's feedrate in the library took a measured op from 85.8s to 333.5s
 *   while the card still read "~1 min" — the op JSON never moved.
 * - **The geometry.** The op holds `entityIds`, not points. Scaling the
 *   rectangle a profile follows changes the cut length and nothing else, so
 *   the entities' own snapshots go in the key too — for everything the op
 *   works on, which is its `entityIds`, its `islandIds` and the loops its
 *   `regions` name (`test/opProgramKeyTargets.test.ts`).
 *
 * Cost is dominated by the geometry fingerprint — 1.67ms at the densest legal
 * kumiko panel (1236 targets), microseconds on an ordinary document. Memoize
 * per render if that ever shows up in a profile; it does not today.
 */

import { type CADDocument, entityToSnapshot } from "../../model/document";
import { expandOpPatternTargets } from "../../cam/patternExpand";
import { type CAMOperation, opTargetEntityIds, resolveOpTool } from "../../cam/types";

/**
 * Snapshots of the entities this op actually cuts — through the SAME pattern
 * expansion the generator applies ({@link expandOpPatternTargets}), because a
 * pattern's instances are never in the op's stored `entityIds`. Fingerprinting
 * the literal ids instead would miss a bolt-circle count going 6 → 12: twice
 * the holes, same key, same stale answer.
 */
function geometryKey(doc: CADDocument, op: CAMOperation): string {
  // `opTargetEntityIds`, not `.entityIds`: a pocket named by region has an empty
  // `entityIds` and an op clearing round a boss names it in `islandIds`, and moving
  // either left the key — and the backplot built from it — where it was.
  const wanted = new Set(opTargetEntityIds(expandOpPatternTargets(op, doc)));
  const parts: string[] = [];
  for (const e of doc.entities) {
    if (wanted.has(e.id)) parts.push(JSON.stringify(entityToSnapshot(e)));
  }
  return parts.join("");
}

/**
 * The identity of an op's program as far as its LENGTH is concerned — what the
 * run-time estimate caches under.
 *
 * Origin stays out: it shifts coordinates, not lengths. Anything caching the
 * program's SHAPE must add it — see {@link opPathKey}.
 */
export function opProgramKey(doc: CADDocument, op: CAMOperation): string {
  const resolved = resolveOpTool(op, doc.tools);
  const order = doc.patterns.filter(p => p.machiningOrder === "instance" && !p.excludedOpIds?.includes(op.id))
    .map(p => [p.sourceIds, p.instanceIds]);
  return [doc.machineKind, doc.stockThickness, JSON.stringify(resolved), geometryKey(doc, op), JSON.stringify(order)].join(
    "|",
  );
}

/**
 * The identity of an op's program as far as its GEOMETRY is concerned — what
 * the 2-D backplot caches under.
 *
 * Two additions over {@link opProgramKey}, both of which move the drawn path
 * without changing how long it takes to run:
 *
 * - **The origin.** A posted program is written about the work origin, so
 *   moving the datum from the stock's corner to its centre translates every
 *   coordinate. The backplot shifts that back out; the shift is part of the
 *   answer, so it is part of the key.
 * - **The post options.** Arc tolerance decides whether a curve leaves as G2/G3
 *   or as a chord fan, and the post processor decides how a program is written
 *   at all. Small string, cheap to include, and leaving it out means a settings
 *   change silently keeps the old picture.
 */
export function opPathKey(
  doc: CADDocument,
  op: CAMOperation,
  optsJson: string,
  variant = "",
): string {
  return [
    opProgramKey(doc, op),
    JSON.stringify(doc.origin),
    doc.stockRect ? JSON.stringify(doc.stockRect) : "",
    variant,
    optsJson,
  ].join("|");
}
