/**
 * A profile whose cut stops short of the bottom of the stock leaves the part
 * attached: nothing frees it. The check reports that directly, whatever the
 * drawing says the depth is.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import type { CAMOperation } from "../../src/cam/types";
import { checkProgram, isFinding, summarize } from "../../src/cam/drawingCheck";
import { CADDocument } from "../../src/model/document";
import { RectEntity } from "../../src/model/entities";

function panel(depth: number, o: Partial<CAMOperation> = {}): { doc: CADDocument; op: CAMOperation } {
  const doc = new CADDocument({ width: 200, height: 120 });
  doc.stockThickness = 10;
  const r = doc.add(new RectEntity({ x: 25, y: 25 }, { x: 145, y: 105 }));
  const op: CAMOperation = {
    id: "cut",
    name: "cut",
    type: "profile",
    side: "outside",
    entityIds: [r.id],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth,
    stepdown: 2.5,
    stepover: 0.4,
    ...o,
  };
  doc.operations = [op];
  return { doc, op };
}

describe("attached: a profile that stops short of the stock bottom", () => {
  it("is a finding when it stops 1 mm above the bottom of a 10 mm stock", () => {
    const { doc } = panel(-9);
    const [rep] = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
    expect(rep.stopsShort).toBeCloseTo(1, 6);
    expect(isFinding(rep)).toBe(true);
    const row = summarize([rep]).findings.find((f) => f.kind === "attached");
    expect(row).toMatchObject({ op: "cut", programValue: rep.stopsShort, designValue: 10 });
  });

  it("is not a finding when it reaches the bottom of the stock", () => {
    const { doc } = panel(-10);
    const [rep] = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
    expect(rep.stopsShort).toBeUndefined();
    expect(summarize([rep]).findings.some((f) => f.kind === "attached")).toBe(false);
  });

  it("is still a finding with tabs: tabs above the cut floor hold nothing", () => {
    const { doc } = panel(-9, { tabs: { enabled: true, count: 4, width: 10, height: 2 } });
    const [rep] = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
    expect(isFinding(rep)).toBe(true);
  });

  it("applies to an inside profile too: the core stays attached to the part", () => {
    const { doc } = panel(-9, { side: "inside" });
    const [rep] = checkProgram(doc, generateGCode(doc.operations, doc, { postProcessor: "grbl" }));
    expect(rep.stopsShort).toBeCloseTo(1, 6);
  });
});
