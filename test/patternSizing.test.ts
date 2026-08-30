/**
 * Sweeping the canvas to size a grid.
 *
 * Copy i occupies [i*step, i*step + extent], so it fits within a swept distance
 * S when i*step + extent <= S. The count is that largest i, plus the first copy.
 */
import { describe, expect, it } from "vitest";
import { countAcross } from "../src/ui/patternDialogs";

describe("countAcross", () => {
  it("is one copy when the sweep only covers the motif itself", () => {
    expect(countAcross(10, 10, 15)).toBe(1);
    expect(countAcross(0, 10, 15)).toBe(1);
  });

  it("adds a copy once a whole step more has been swept", () => {
    expect(countAcross(25, 10, 15)).toBe(2); // 15 + 10 = 25 exactly fits the 2nd
    expect(countAcross(24, 10, 15)).toBe(1); // one millimetre short of it
    expect(countAcross(40, 10, 15)).toBe(3); // 30 + 10
  });

  it("never returns less than one copy", () => {
    expect(countAcross(-50, 10, 15)).toBeGreaterThanOrEqual(1);
    expect(countAcross(1, 10, 15)).toBe(1);
  });

  it("sweeps the same either side of the anchor", () => {
    expect(countAcross(-40, 10, 15)).toBe(countAcross(40, 10, 15));
  });

  it("yields a single copy when the step cannot advance", () => {
    // Zero or negative step means no room to move; dividing by it would give
    // Infinity and a count that hangs the preview.
    expect(countAcross(500, 10, 0)).toBe(1);
    expect(countAcross(500, 10, -5)).toBe(1);
  });

  it("fills a seamless tiling exactly", () => {
    // Gap 0 on a 10-wide motif: step 10, so 100mm swept is 10 copies.
    expect(countAcross(100, 10, 10)).toBe(10);
  });
});
