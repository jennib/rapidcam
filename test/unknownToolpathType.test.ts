// @vitest-environment happy-dom
/**
 * A toolpath type this version does not know is left out, and said so.
 *
 * A file can carry one: an assistant writes "facing" where the format says "face", or a newer
 * RapidCAM saved a type that is not here yet. It used to be posted as whatever the last branch
 * was, a profile cut round the shape.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { postPrograms } from "../src/cam/postPrograms";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

const job = (type: string, machineKind: "mill" | "laser" = "mill") => {
  const doc = new CADDocument({ width: 200, height: 120 }, "mm");
  doc.stockThickness = 12;
  doc.machineKind = machineKind;
  const id = doc.add(new RectEntity({ x: 40, y: 30 }, { x: 120, y: 80 })).id;
  doc.operations.push({
    ...DEFAULTS,
    id: "o",
    name: "Skim",
    type,
    side: "outside",
    entityIds: [id],
    diameter: 6,
    depth: -2,
    stepdown: 2,
  } as CAMOperation);
  return doc;
};
const cuts = (gcode: string) => gcode.split("\n").filter((l) => /^G[123] /.test(l));

describe("a toolpath type this version does not know", () => {
  it("is not cut", () => {
    expect(cuts(generateGCode(job("face").operations, job("face"))).length).toBeGreaterThan(3);
    const doc = job("facing");
    const gcode = generateGCode(doc.operations, doc);
    expect(cuts(gcode)).toEqual([]);
    expect(gcode).toContain('"facing"');
    expect(gcode).not.toContain("undefined");
  });

  it("is reported, once, on a mill and on a laser", () => {
    for (const machine of ["mill", "laser"] as const) {
      const lint = postPrograms(job("facing", machine), "x").programs.flatMap((p) => p.lint);
      const about = lint.filter((f) => f.message.includes("Skim"));
      expect(about.map((f) => f.code)).toEqual(["unknown-toolpath-type"]);
      expect(about[0].severity).toBe("error");
    }
  });

  it("is not drawn in the 3D view either", () => {
    const low = (doc: CADDocument) =>
      rasterizeStock(doc.operations, doc).data.reduce((a, b) => Math.min(a, b));
    expect(low(job("face"))).toBeCloseTo(10);
    expect(low(job("facing"))).toBeCloseTo(12);
  });

  it("can be seen and removed in the panel", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(
      host,
      job("facing"),
      () => {},
      () => {},
      () => {},
    );
    expect(host.textContent).toContain("Skim");
    expect(host.textContent).not.toContain("undefined");
  });
});
