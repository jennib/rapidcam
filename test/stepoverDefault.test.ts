import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULTS, stepoverMM } from "../src/cam/types";

/**
 * The documented default has to be the one that actually applies.
 *
 * `Math.max(0.01, (op.stepover ?? 0.4) * op.diameter)` appeared EIGHT times —
 * six in `cam/gcode.ts`, two in `cam/stockRasterizer.ts` — each with the default
 * written out as a bare `0.4`, next to a `DEFAULTS.stepover` that is also 0.4 and
 * is what the field's own comment points at. So the named constant was not
 * load-bearing: changing it would have moved the dialog's initial value and
 * nothing else, and every operation arriving without a stepover would have gone
 * on cutting at the old number.
 *
 * The assertion below is therefore deliberately written against
 * `DEFAULTS.stepover` rather than against 0.4. Hardcoding the number here would
 * reproduce the exact bug the test exists to prevent — a second copy that agrees
 * today and pins the old value tomorrow.
 */

describe("stepoverMM", () => {
  it("falls back to the DOCUMENTED default, whatever it is", () => {
    const op = { stepover: undefined as unknown as number, diameter: 10 };
    expect(stepoverMM(op)).toBeCloseTo(DEFAULTS.stepover * 10, 9);
    // Guard the premise: a default of 0 would make the line above pass against
    // the floor instead of against the default.
    expect(DEFAULTS.stepover).toBeGreaterThan(0);
  });

  it("multiplies the fraction by the cutter", () => {
    expect(stepoverMM({ stepover: 0.5, diameter: 6 })).toBeCloseTo(3, 9);
    expect(stepoverMM({ stepover: 0.25, diameter: 12.7 })).toBeCloseTo(3.175, 9);
  });

  it("floors at 0.01mm, so a zero or negative stepover cannot stall a pass count", () => {
    expect(stepoverMM({ stepover: 0, diameter: 6 })).toBe(0.01);
    expect(stepoverMM({ stepover: -1, diameter: 6 })).toBe(0.01);
  });

  it("no copy of the expression is left in the program or the preview", () => {
    // Source scan: after the extraction there is no second function to compare,
    // and what is being guarded is somebody inlining it a ninth time.
    for (const rel of ["src/cam/gcode.ts", "src/cam/stockRasterizer.ts"]) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src.length, `${rel} read as empty`).toBeGreaterThan(1000);
      expect(/op\.stepover\s*\?\?\s*0\.4/.test(src), `${rel} inlines the default again`).toBe(
        false,
      );
      expect(src.includes("stepoverMM"), `${rel} does not call stepoverMM`).toBe(true);
    }
  });
});
