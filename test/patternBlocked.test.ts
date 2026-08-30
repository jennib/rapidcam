/**
 * A pattern whose panel was deleted must not become a dead button.
 *
 * The engine's refusal to regenerate is correct — silently un-culling would
 * generate every copy the panel held back, cut as drawn. What was wrong was
 * that the refusal was mute AND reported as success: "Regenerate Patterns" said
 * it had done something, the pattern stayed stale, and pressing it again did
 * the same nothing.
 */
import { describe, expect, it } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import {
  createLinearPattern,
  isSourceStale,
  patternsWithMissingBoundary,
  regenerateStalePatterns,
} from "../src/model/patternEngine";

function bounded() {
  const doc = new CADDocument({ width: 500, height: 500 });
  const src = doc.add(new CircleEntity({ x: 0, y: 0 }, 4));
  const panel = doc.add(new RectEntity({ x: -10, y: -10 }, { x: 75, y: 10 }));
  const pat = createLinearPattern(
    doc,
    [src.id],
    { countX: 5, countY: 1, spacingX: 30, spacingY: 30 },
    panel.id,
  );
  return { doc, pat, panel, src };
}

describe("a pattern whose panel was deleted", () => {
  it("reports no work rather than claiming a regenerate it refused", () => {
    const { doc, pat } = bounded();
    const kept = pat.instanceIds.length;
    doc.remove(pat.boundaryId!);

    expect(isSourceStale(doc, pat)).toBe(true);
    // The refusal must read as "nothing happened", or the command that calls it
    // reports success and the user is told the drawing changed when it did not.
    expect(regenerateStalePatterns(doc)).toBe(false);
    // ...and it really did leave the copies alone.
    expect(pat.instanceIds).toHaveLength(kept);
  });

  it("is listed as blocked, so the UI can say why", () => {
    const { doc, pat } = bounded();
    expect(patternsWithMissingBoundary(doc)).toHaveLength(0);
    doc.remove(pat.boundaryId!);
    expect(patternsWithMissingBoundary(doc).map((p) => p.id)).toEqual([pat.id]);
  });

  it("still regenerates other patterns in the same pass", () => {
    const { doc, pat, src } = bounded();
    const other = createLinearPattern(doc, [src.id], {
      countX: 3,
      countY: 1,
      spacingX: 20,
      spacingY: 20,
    });
    doc.remove(pat.boundaryId!);
    src.translate({ x: 0, y: 40 });

    // One is blocked, the other is genuinely stale — the pass must report the
    // work it DID do, not be dragged to false by the refusal beside it.
    expect(regenerateStalePatterns(doc)).toBe(true);
    expect(isSourceStale(doc, other)).toBe(false);
    expect(isSourceStale(doc, pat)).toBe(true); // still blocked, untouched
  });
});
