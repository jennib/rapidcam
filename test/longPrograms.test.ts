/**
 * A program of well over 100,000 lines gets through everything an export does.
 *
 * `list.push(...lines)` hands every line over as an argument, and past roughly 120,000 the
 * call overflows the stack. An adaptive pocket of 300 x 200 mm with a 6 mm bit, 10 mm deep,
 * is 140,000 lines: Generate G-code failed on it. Here a smaller pocket in thinner steps,
 * which is as long and quicker to work out.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { jobFacts } from "../src/cam/jobFacts";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { stitchGCode } from "../src/cam/stitch";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

const doc = new CADDocument({ width: 200, height: 150 }, "mm");
doc.stockThickness = 12;
const id = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 160, y: 110 })).id;
doc.operations.push({
  ...DEFAULTS,
  ...{ id: "o", name: "Clear", type: "pocket", entityIds: [id], pocketStrategy: "adaptive" },
  ...{ diameter: 6, depth: -10, stepdown: 0.2, stepover: 0.4 },
} as CAMOperation);

describe("a very long program", () => {
  let gcode = "";
  beforeAll(() => {
    gcode = generateGCode(doc.operations, doc);
  });

  it("is written", () => {
    expect(gcode.split("\n").length).toBeGreaterThan(130_000);
    expect(gcode).toContain("M30");
  });

  it("is checked, described and tiled", () => {
    expect(lintGCode(gcode, buildLintContext(doc)).filter((f) => f.severity === "error")).toEqual(
      [],
    );
    expect(jobFacts(gcode, buildLintContext(doc)).depth).toBeCloseTo(10);
    expect(stitchGCode(gcode, { tileW: 100, tileH: 150 }).tiles).toHaveLength(2);
  });

  it.each(["linuxcnc", "smoothie"])("is written for %s", (postProcessor) => {
    expect(
      generateGCode(doc.operations, doc, { postProcessor }).split("\n").length,
    ).toBeGreaterThan(130_000);
  });
});
