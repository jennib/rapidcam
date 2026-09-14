import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CIRCLE_CHORD_MM, circleSegments } from "../src/core/geom";

/**
 * The region finder, the program and the preview must agree what a circle IS.
 *
 * `Math.max(64, Math.ceil((2 * Math.PI * r) / 0.5))` appeared NINE times across
 * `cam/gcode.ts`, `cam/stockRasterizer.ts` and `cam/loops.ts`. Those three are
 * not incidental neighbours: `loops.ts` decides what a pocket encloses,
 * `gcode.ts` cuts it, `stockRasterizer.ts` shows what was cut. Approximating the
 * same arc three different ways is a divergence with nowhere to surface, because
 * each layer would still look internally consistent.
 *
 * They agreed. Nine copies of a rule with nothing holding them together is the
 * thing being fixed, not a live bug.
 */

describe("circleSegments", () => {
  it("keeps the chord under the tolerance on a large circle", () => {
    // The rule that actually matters for a cut: the flats must not reach into
    // the material. Checked as real geometry rather than by repeating the
    // formula, which would just be a tenth copy of it.
    for (const r of [20, 50, 200]) {
      const n = circleSegments(r);
      const half = Math.PI / n; // half the angle each chord subtends
      const sagitta = r * (1 - Math.cos(half)); // how far the chord dips inside
      expect(sagitta, `r=${r} bows ${sagitta}mm off the true arc`).toBeLessThanOrEqual(
        CIRCLE_CHORD_MM,
      );
    }
  });

  it("never drops below 64 segments, however small the circle", () => {
    // The floor earns its keep on small holes: the chord rule alone would give a
    // Ø1 hole about 13 sides, which reads as a polygon on screen.
    expect(circleSegments(0.5)).toBe(64);
    expect(circleSegments(5)).toBe(64);
    expect(Math.ceil((2 * Math.PI * 0.5) / CIRCLE_CHORD_MM)).toBeLessThan(64);
  });

  it("grows with the circle once the chord rule bites", () => {
    expect(circleSegments(200)).toBeGreaterThan(circleSegments(20));
    expect(circleSegments(20)).toBeGreaterThan(64);
  });

  it("no module keeps its own copy of the formula", () => {
    // Source scan: after the extraction there is no second function to compare,
    // and what is guarded is somebody inlining it a tenth time.
    for (const rel of ["src/cam/gcode.ts", "src/cam/stockRasterizer.ts", "src/cam/loops.ts"]) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src.length, `${rel} read as empty`).toBeGreaterThan(1000);
      expect(
        /Math\.max\(64,\s*Math\.ceil\(/.test(src),
        `${rel} inlines the segment count again`,
      ).toBe(false);
      expect(src.includes("circleSegments"), `${rel} does not call circleSegments`).toBe(true);
    }
  });
});
