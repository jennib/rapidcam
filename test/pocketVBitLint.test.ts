/**
 * A pocket cannot clear with a V-bit, and until this check nothing said so.
 *
 * The emitter guards the opposite direction only: a chamfer or v-carve WITHOUT a
 * V-bit refuses and leaves a `; NOTE:`. A pocket WITH one posts clean G-code —
 * `emitPocket` takes `op.diameter / 2` for the boundary inset and `stepoverMM(op)`
 * for the pitch, and never reads `op.toolType`. So the program clears at the
 * cutter's NOMINAL width, which a V-bit only reaches at its full depth; every
 * shallower pass is narrower than the pitch assumes and the passes stop
 * overlapping. The floor comes out ridged and the walls short of the line, and
 * the first sign of it is the part.
 *
 * The dialog no longer leaves a forced V-bit behind when you leave a v-carve
 * (see `onReleaseToolType`), which closes the accidental route. This is the
 * other one: a bit loaded on purpose, or an operation already saved in a file.
 *
 * WARNING rather than error, deliberately. Setting the diameter to the bit's
 * actual width at the intended depth makes the numbers right, so this is "check
 * this", not "this cannot run".
 */
import { describe, expect, test } from "vitest";
import { buildLintContext, lintDocumentFast } from "../src/cam/lint";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";

function docWithOp(over: Partial<CAMOperation>): CADDocument {
  const doc = new CADDocument({ width: 200, height: 200 }, "mm");
  doc.stockThickness = 19.05;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 90 }));
  doc.operations = [
    {
      ...DEFAULTS,
      id: "op1",
      name: "Pocket 1",
      type: "pocket",
      entityIds: [rect.id],
      diameter: 6.35,
      depth: -4,
      ...over,
    } as CAMOperation,
  ];
  return doc;
}

const codes = (doc: CADDocument) => lintDocumentFast(buildLintContext(doc, {})).map((f) => f.code);

describe("a pocket cleared with a V-bit is flagged", () => {
  test("a V-bit on a pocket warns", () => {
    const doc = docWithOp({ toolType: "v-bit", vAngle: 60 });
    const found = lintDocumentFast(buildLintContext(doc, {})).find(
      (f) => f.code === "pocket-needs-flat-tool",
    );
    expect(found?.severity).toBe("warning");
    // The number matters: the message has to name the width the program will
    // actually use, or it is just a feeling about the tool.
    expect(found?.message).toContain("6.35");
    expect(found?.entityIds?.length).toBeGreaterThan(0);
  });

  test("an end mill on the same pocket does not", () => {
    // The control. Without it this passes for a check that fires on every
    // pocket, which would be worse than no check at all.
    expect(codes(docWithOp({ toolType: "end-mill" }))).not.toContain("pocket-needs-flat-tool");
  });

  test("a V-bit on a v-carve does not — that is what it is for", () => {
    expect(codes(docWithOp({ type: "vcarve", toolType: "v-bit", vAngle: 60 }))).not.toContain(
      "pocket-needs-flat-tool",
    );
  });

  test("a ball-nose on a pocket warns too — it is round, not flat", () => {
    // Same physics as the V: the width at the tip is nothing like the nominal
    // diameter, so the pitch over-reaches in exactly the same way.
    expect(codes(docWithOp({ toolType: "ball-nose" }))).toContain("pocket-needs-flat-tool");
  });
});
