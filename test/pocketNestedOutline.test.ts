import { describe, expect, it } from "vitest";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

/**
 * A pocket whose picked outlines include one that sits inside another.
 *
 * Found by building the "cut a pocket from a DXF" guide: an 80 x 50 rectangle with a 16 mm circle
 * inside it, both picked under "Pick the outlines yourself". The program cleared the circle too.
 * Measured on the exported G-code, by sweeping the tool over the floor: 100% of the circle's area
 * was cut, the same as with the rectangle alone. Nothing said so: pre-flight passed. The circle was
 * a second outline to pocket, not an island.
 *
 * The app's own help promises "Island Detection: automatically detects and preserves internal
 * features", and every CAD package leaves a nested shape standing. The pocket only does that when
 * the inner shape is marked as an island or the area was chosen with "Click inside an area (flood
 * fill)". Changing what a saved file cuts would be a silent migration, so this reports it instead.
 */

const pocket = (over: Partial<CAMOperation>): CAMOperation =>
  ({
    id: "op1",
    name: "Pocket 1",
    type: "pocket",
    ...DEFAULTS,
    entityIds: [],
    depth: -6,
    ...over,
  }) as CAMOperation;

/** An 80 x 50 rectangle, a 16 mm circle in the middle of it, and a second circle outside it. */
function scene() {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.stockThickness = 12;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 60 }));
  const inner = doc.add(new CircleEntity({ x: 50, y: 35 }, 8));
  const outside = doc.add(new CircleEntity({ x: 150, y: 35 }, 8));
  // Crosses the rectangle's right edge: overlapping is not nesting.
  const straddling = doc.add(new CircleEntity({ x: 90, y: 35 }, 8));
  return { doc, rect, inner, outside, straddling };
}

const findings = (doc: CADDocument) =>
  lintDocumentFast(buildLintContext(doc)).filter((f) => f.code === "pocket-nested-outline");

describe("a pocket that clears a shape the drawing has inside another", () => {
  it("is reported when the circle inside the rectangle is picked with it", () => {
    const { doc, rect, inner } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id, inner.id] }));
    const f = findings(doc);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warning");
    expect(f[0].params).toMatchObject({ name: "Pocket 1", count: 1 });
  });

  it("says what to do about it, in the app's own words", () => {
    const { doc, rect, inner } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id, inner.id] }));
    const msg = findings(doc)[0].message;
    expect(msg).toContain("Pocket 1");
    expect(msg).toMatch(/cleared too/i);
    expect(msg).toContain("Click inside an area (flood fill)");
  });

  it("counts each nested outline", () => {
    const { doc, rect, inner } = scene();
    const second = doc.add(new CircleEntity({ x: 70, y: 35 }, 4));
    doc.operations.push(pocket({ entityIds: [rect.id, inner.id, second.id] }));
    expect(findings(doc)[0].params).toMatchObject({ count: 2 });
  });

  // ── the controls: each of these has to stay quiet, or the rule is noise ────────────────────

  it("says nothing when the inner circle is marked as an island (it IS left standing)", () => {
    const { doc, rect, inner } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id], islandIds: [inner.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing when the circle is in BOTH lists: the program cuts that as an island too", () => {
    // gcode.ts takes the island ids OUT of the boundary list, so a shape named in both is left
    // standing. The check has to read it the same way, or it warns about a pocket that is fine.
    const { doc, rect, inner } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id, inner.id], islandIds: [inner.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing when the picked shapes are separate from each other", () => {
    const { doc, rect, outside } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id, outside.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing about a circle that overlaps the edge instead of sitting inside", () => {
    const { doc, rect, straddling } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id, straddling.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing when only the outer rectangle is picked", () => {
    const { doc, rect } = scene();
    doc.operations.push(pocket({ entityIds: [rect.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing for a profile: nesting is how a part with a hole is cut", () => {
    const { doc, rect, inner } = scene();
    doc.operations.push(pocket({ type: "profile", side: "outside", entityIds: [rect.id, inner.id] }));
    expect(findings(doc)).toHaveLength(0);
  });

  it("says nothing for a flood-fill pocket: its islands are automatic", () => {
    const { doc, rect, inner } = scene();
    // A region op names loops by geometry; the explicit ids must not be consulted at all.
    doc.operations.push(
      pocket({
        entityIds: [rect.id, inner.id],
        regions: [{ containingLoops: [] } as unknown as NonNullable<CAMOperation["regions"]>[number]],
      }),
    );
    expect(findings(doc)).toHaveLength(0);
  });
});
