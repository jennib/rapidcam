/**
 * Confining a pattern to a boundary.
 *
 * Copies that do not fit are DROPPED WHOLE, never trimmed, so every instance
 * stays a true duplicate of the source — which is what stable ids, regeneration
 * and CAM-follows all rest on.
 *
 * The load-bearing test here is the last one. A boundary reference that stops
 * resolving must not quietly become "no boundary": that would generate every
 * copy the panel was holding back, and the only sign would be a drawing with
 * more in it than before.
 */

import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import {
  createLinearPattern,
  boundaryPolygonFor,
  patternsWithMissingBoundary,
  regenerateStalePatterns,
  reconcileLoadedPatterns,
  isSourceStale,
} from "../src/model/patternEngine";

function docWithBoundedPattern() {
  const doc = new CADDocument({ width: 500, height: 500 });
  const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
  // Copies would land at x = 30, 60, 90, 120. The panel reaches x = 75.
  const panel = doc.add(new RectEntity({ x: -10, y: -10 }, { x: 75, y: 10 }));
  const pat = createLinearPattern(
    doc,
    [src.id],
    { countX: 5, countY: 1, spacingX: 30, spacingY: 30 },
    panel.id,
  );
  return { doc, src, panel, pat };
}

describe("a pattern confined to a boundary", () => {
  it("generates only the copies that fit wholly inside", () => {
    const { doc, pat } = docWithBoundedPattern();
    // Copies at 30 and 60 fit; 90 and 120 fall outside the panel.
    expect(pat.instanceIds).toHaveLength(2);
    const xs = pat.instanceIds
      .flat()
      .map((id) => (doc.entities.find((e) => e.id === id) as CircleEntity).center.x)
      .sort((a, b) => a - b);
    expect(xs).toEqual([30, 60]);
  });

  it("does not copy the boundary itself", () => {
    const { doc, panel, pat } = docWithBoundedPattern();
    expect(pat.sourceIds).not.toContain(panel.id);
    expect(pat.instanceIds.flat()).not.toContain(panel.id);
    expect(doc.entities.filter((e) => e instanceof RectEntity)).toHaveLength(1);
  });

  it("re-culls when the boundary is resized, without being told", () => {
    const { doc, panel, pat } = docWithBoundedPattern();
    expect(isSourceStale(doc, pat)).toBe(false);

    // Grow the panel to reach x = 135: every copy now fits.
    panel.p1 = { x: 135, y: 10 };
    expect(isSourceStale(doc, pat)).toBe(true); // the boundary is in the snapshot
    expect(regenerateStalePatterns(doc)).toBe(true);
    expect(pat.instanceIds).toHaveLength(4);
  });

  it("keeps culling stable ids for the copies that survive", () => {
    const { doc, panel, pat } = docWithBoundedPattern();
    const keptId = pat.instanceIds[0][0];
    panel.p1 = { x: 135, y: 10 };
    regenerateStalePatterns(doc);
    expect(pat.instanceIds[0][0]).toBe(keptId); // the x=30 copy is the same entity
  });

  // THE safety property. Deleting the panel must not silently un-cull.
  it("refuses to regenerate when its boundary has gone, rather than un-culling", () => {
    const { doc, panel, pat } = docWithBoundedPattern();
    expect(pat.instanceIds).toHaveLength(2);

    doc.remove(panel.id);
    expect(boundaryPolygonFor(doc, pat)).toBe("missing");
    expect(patternsWithMissingBoundary(doc).map((p) => p.id)).toEqual([pat.id]);

    // Both regeneration paths must leave it alone — not quietly grow to 4.
    regenerateStalePatterns(doc);
    expect(pat.instanceIds).toHaveLength(2);
    reconcileLoadedPatterns(doc);
    expect(pat.instanceIds).toHaveLength(2);
  });

  it("reports no missing boundary for an ordinary unbounded pattern", () => {
    // Positive control: the warning above must be about a BROKEN reference, not
    // about every pattern that simply has no boundary.
    const doc = new CADDocument({ width: 500, height: 500 });
    const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
    const pat = createLinearPattern(doc, [src.id], {
      countX: 3,
      countY: 1,
      spacingX: 30,
      spacingY: 30,
    });
    expect(boundaryPolygonFor(doc, pat)).toBeNull();
    expect(patternsWithMissingBoundary(doc)).toEqual([]);
    expect(pat.instanceIds).toHaveLength(2);
  });
});
