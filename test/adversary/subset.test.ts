/**
 * A program can hold only some of the job's operations (a single toolpath, or a
 * selection). The check must judge the operations in the program, not report the
 * others as missing from it.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../../src/cam/gcode";
import type { CAMOperation } from "../../src/cam/types";
import { checkProgram, isFinding } from "../../src/cam/drawingCheck";
import { CADDocument } from "../../src/model/document";
import { RectEntity } from "../../src/model/entities";

function profile(name: string, entityId: string): CAMOperation {
  return {
    id: name,
    name,
    type: "profile",
    side: "outside",
    entityIds: [entityId],
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10,
    stepdown: 1.5,
    stepover: 0.4,
  };
}

describe("drawing check on part of a job", () => {
  function twoProfiles(): { doc: CADDocument; a: CAMOperation; b: CAMOperation } {
    const doc = new CADDocument({ width: 200, height: 120 });
    doc.stockThickness = 10;
    const r1 = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 60, y: 50 }));
    const r2 = doc.add(new RectEntity({ x: 110, y: 60 }, { x: 170, y: 110 }));
    const a = profile("first", r1.id);
    const b = profile("second", r2.id);
    doc.operations = [a, b];
    return { doc, a, b };
  }

  it("judges the operations in the program, and does not call the rest absent", () => {
    const { doc, a } = twoProfiles();
    const program = generateGCode([a], doc, { postProcessor: "grbl" });
    const reports = checkProgram(doc, program, [a]);
    expect(reports.map((r) => r.name)).toEqual(["first"]);
    expect(reports[0].status).toBe("checked");
    expect(isFinding(reports[0])).toBe(false);
  });

  it("with the whole job as the default, a toolpath missing from the program is absent", () => {
    const { doc, a } = twoProfiles();
    const program = generateGCode([a], doc, { postProcessor: "grbl" });
    const reports = checkProgram(doc, program);
    const second = reports.find((r) => r.name === "second");
    expect(second?.status).toBe("absent");
    expect(isFinding(second!)).toBe(true);
  });
});
