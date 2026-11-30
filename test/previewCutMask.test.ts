import { describe, expect, it } from "vitest";
import { fillCutMask, previewHasCuts } from "../src/cam/webglPreview";

/**
 * The 3-D view's cut mask (see `withSubPixelCuts` in src/cam/webglPreview.ts):
 * which cells the cutter reached. It must agree with what the rest of the
 * preview calls a cut, or a pixel would be tinted for a cut the status line
 * says does not exist (or the reverse). The GPU side — that the mask uploads and
 * a sub-pixel groove reads as a line — is e2e/preview.e2e.ts.
 */
describe("fillCutMask", () => {
  it("marks exactly the cells below the stock top", () => {
    const stockT = 10;
    const heights = new Float32Array([10, 9.5, 10, 0, 10 - 0.02, 10 - 0.005]);
    const out = fillCutMask(heights, stockT, new Uint8Array(heights.length));
    expect([...out]).toEqual([0, 255, 0, 255, 255, 0]);
  });

  it("draws the same line as previewHasCuts for a mill", () => {
    for (const cut of [0, 0.005, 0.0101, 0.02, 0.2]) {
      const data = new Float32Array(16).fill(10);
      data[7] = 10 - cut;
      const mask = fillCutMask(data, 10, new Uint8Array(16));
      expect(mask.some((v) => v > 0), `cut ${cut}`).toBe(previewHasCuts({ data, stockT: 10 }));
    }
  });
});
