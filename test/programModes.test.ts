import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

/**
 * A custom program start (Machine Settings) goes in after the program's own G21 and G90.
 * One that switched to inches or to relative moves, and did not switch back, changed what
 * every toolpath after it meant, and pre-flight read the numbers as if it had not.
 */

const MODES = ["inches-left-on", "relative-left-on", "moves-not-checked"];

function check(custom: { customStart?: string; customEnd?: string }) {
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.stockThickness = 12;
  const r = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 120, y: 120 }));
  doc.operations = [
    { ...DEFAULTS, id: "a", name: "part G20 G91", type: "profile", depth: -4, entityIds: [r.id] } as CAMOperation,
  ];
  const gcode = generateGCode(doc.operations, doc, custom);
  const found = lintGCode(gcode, buildLintContext(doc)).filter((f) => MODES.includes(f.code));
  return { found, lines: gcode.split("\n") };
}

describe("a custom block that changes what the numbers mean", () => {
  for (const [word, code] of [
    ["G20", "inches-left-on"],
    ["G91", "relative-left-on"],
  ]) {
    it(`${word} left on is an error, on its line`, () => {
      const { found, lines } = check({ customStart: `M8\n${word}` });
      expect(found.map((f) => [f.code, f.severity])).toEqual([[code, "error"]]);
      expect(lines[found[0].line! - 1]).toBe(word);
    });

    it(`${word} with a cut in it and switched back is a warning`, () => {
      const { found, lines } = check({ customStart: `${word}\nG1 X5 F200\nG21\nG90` });
      expect(found.map((f) => [f.code, f.severity])).toEqual([["moves-not-checked", "warning"]]);
      expect(lines[found[0].line! - 1]).toBe("G1 X5 F200");
      expect(found[0].message).toContain(word);
    });
  }

  it("a relative lift that is switched back says nothing", () => {
    expect(check({ customStart: "G91\nG0 Z10\nG90" }).found).toEqual([]);
    expect(check({ customStart: "G91 G28 Z0\nG90" }).found).toEqual([]);
    expect(check({ customEnd: "G91\nG0 Z10" }).found).toEqual([]); // nothing is cut after it
  });

  it("the arc modes, the usual modes and comments are not them", () => {
    expect(check({ customStart: "G91.1\nG21 G90\n; G20\n(G91)" }).found).toEqual([]);
    expect(check({}).found).toEqual([]);
  });
});
