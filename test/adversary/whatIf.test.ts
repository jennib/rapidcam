/**
 * The what-if copies the stock and re-resolves the operations the way the solver
 * does. Two controls: an operation whose depth follows the stock stays right at a
 * thicker stock, and one whose depth is a frozen number is caught.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import type { CAMOperation } from "../../src/cam/types";
import { documentWithStock, whatIfStock, whatIfThicknesses } from "../../src/cam/drawingCheckWhatIf";
import { checkProgram, summarize } from "../../src/cam/drawingCheck";
import { CADDocument } from "../../src/model/document";
import { RectEntity } from "../../src/model/entities";

function op(name: string, o: Partial<CAMOperation>): CAMOperation {
  return {
    id: name,
    name,
    type: "profile",
    side: "outside",
    entityIds: [],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1.5,
    stepover: 0.4,
    ...o,
  };
}

/** A 10 mm panel, cut through by an outside profile. */
function panel(depth: { expr: boolean }): CADDocument {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 10;
  const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
  doc.operations = [
    op("through", {
      entityIds: [r.id],
      depth: -10,
      stepdown: 2.5,
      ...(depth.expr ? { paramExprs: { depth: "-(stock + 0.5)" } } : {}),
    }),
  ];
  return doc;
}

const gen = (copy: CADDocument) => generateGCode(copy.operations, copy, { postProcessor: "grbl" });

describe("what-if: the stock is changed on a copy", () => {
  it("the copy has the new thickness and the original is untouched", () => {
    const doc = panel({ expr: true });
    const copy = documentWithStock(doc, 12);
    expect(copy.stockThickness).toBe(12);
    expect(doc.stockThickness).toBe(10);
  });

  it("a depth written as a formula of the stock follows a thicker stock", () => {
    const doc = panel({ expr: true });
    const [thick] = whatIfStock(doc, [12], gen);
    expect(thick.summary.judged).toBe(1);
    expect(thick.summary.findings).toEqual([]);
  });

  it("a depth written as a frozen number is caught at a thicker stock", () => {
    const doc = panel({ expr: false });
    const [thick] = whatIfStock(doc, [12], gen);
    const finds = thick.summary.findings.map((r) => r.kind);
    // The profile went through the 10 mm it was drawn on; at 12 mm the frozen
    // -10 mm depth leaves the part attached.
    expect(finds).toContain("attached");
  });

  it("a tabbed profile with a frozen depth is caught the same way", () => {
    const doc = new CADDocument({ width: 200, height: 120 });
    doc.stockThickness = 10;
    const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
    doc.operations = [
      op("tabbed", { entityIds: [r.id], depth: -10, stepdown: 2.5, tabs: { enabled: true, count: 4, width: 10, height: 2 } }),
    ];
    const [thick] = whatIfStock(doc, [12], gen);
    expect(thick.summary.findings.map((f) => f.kind)).toContain("attached");
  });

  it("the default thicknesses are 20% thicker and 20% thinner, to a tenth of a mm", () => {
    expect(whatIfThicknesses(10)).toEqual([12, 8]);
    expect(whatIfThicknesses(6)).toEqual([7.2, 4.8]);
  });

  it("at the current thickness the what-if finds exactly what the check finds", () => {
    const doc = panel({ expr: true });
    const [same] = whatIfStock(doc, [10], gen);
    const direct = summarize(checkProgram(doc, gen(doc)));
    expect(same.summary.findings).toEqual(direct.findings);
    expect(same.summary.judged).toBe(direct.judged);
  });
});
