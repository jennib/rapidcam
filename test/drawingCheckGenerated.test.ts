import { describe, expect, it } from "vitest";
import { checkProgram, summarize, tabMismatch } from "../src/cam/drawingCheck";
import { generateGCode } from "../src/cam/gcode";
import { GENERATORS, runGenerator } from "../src/generators";
import { CADDocument } from "../src/model/document";

/**
 * The drawing check on designs the app draws itself, as they come. It called the
 * corner reliefs of a box's grooves a cut into the part, and counted tabs along the
 * drawn outline where the program spaces them along the path, reliefs included, and
 * keeps them off the joints.
 */
function made(id: string): CADDocument {
  const doc = new CADDocument({ width: 1500, height: 1500 }, "mm");
  doc.stockThickness = 12;
  runGenerator(doc, GENERATORS[id], {}, { createOps: true });
  return doc;
}

describe("the drawing check on a generated design", () => {
  it.each(["finger-box", "drawer", "closed-box", "bolted-joint", "box-joint", "cross-lap", "spur-gear"])(
    "finds nothing wrong with %s",
    (id) => {
      const doc = made(id);
      const s = summarize(checkProgram(doc, generateGCode(doc.operations, doc, {})));
      expect(s.judged).toBeGreaterThan(0);
      expect(s.findings).toEqual([]);
    },
  );

  it("still reports the reliefs when the design does not ask for them", () => {
    const doc = made("finger-box");
    const code = generateGCode(doc.operations, doc, {});
    for (const op of doc.operations) op.cornerStyle = undefined;
    const kinds = summarize(checkProgram(doc, code)).findings.map((f) => f.kind);
    expect(kinds).toContain("outside");
  });

  it("still reports a part with no tabs left", () => {
    const doc = made("closed-box");
    const tabs = doc.operations.map((op) => op.tabs);
    for (const op of doc.operations) op.tabs = undefined;
    const code = generateGCode(doc.operations, doc, {});
    doc.operations.forEach((op, i) => {
      op.tabs = tabs[i];
    });
    expect(checkProgram(doc, code).some(tabMismatch)).toBe(true);
  });
});
