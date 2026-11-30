import { describe, expect, it } from "vitest";
import { MAX_MESH_VERTS, meshDims } from "../src/cam/webglPreview";

/**
 * The 3-D surface mesh must stay inside what every browser will draw. Firefox
 * refuses a draw over 30 million indices; at one vertex per cell a 48 x 98 in
 * sheet needed 71 million, so Firefox drew no surface and no cut. The browser
 * side is e2e/preview-large-sheet.e2e.ts, which runs in Firefox.
 */
const FIREFOX_MAX_INDICES = 30_000_000;
const indicesFor = (d: { w: number; h: number }) => (d.w - 1) * (d.h - 1) * 6;

describe("meshDims", () => {
  it("leaves a grid that fits alone: one vertex per cell", () => {
    expect(meshDims(480, 320)).toEqual({ w: 480, h: 320 });
    expect(meshDims(2000, 2000)).toEqual({ w: 2000, h: 2000 });
  });

  it("keeps the 48 x 98 in sheet under Firefox's index cap", () => {
    const sheet = { w: 2439, h: 4979 }; // 0.5 mm cells, the preview's own grid there
    expect(indicesFor(sheet)).toBeGreaterThan(FIREFOX_MAX_INDICES); // the case: it did not fit
    const d = meshDims(sheet.w, sheet.h);
    expect(d.w * d.h).toBeLessThanOrEqual(MAX_MESH_VERTS);
    expect(indicesFor(d)).toBeLessThan(FIREFOX_MAX_INDICES);
    // Same shape, thinned evenly: the aspect survives to within a vertex.
    expect(d.h / d.w).toBeCloseTo(sheet.h / sheet.w, 2);
  });

  it("stays under the cap for any grid the rasterizer can make", () => {
    for (const [w, h] of [
      [4001, 999],
      [1, 9_000_000],
      [9_000_000, 1],
      [3001, 3001],
      [12_000, 12_000],
    ]) {
      const d = meshDims(w, h);
      expect(d.w).toBeGreaterThanOrEqual(2);
      expect(d.h).toBeGreaterThanOrEqual(2);
      expect(d.w * d.h, `${w} x ${h}`).toBeLessThanOrEqual(Math.max(MAX_MESH_VERTS, 4));
      expect(indicesFor(d)).toBeLessThan(FIREFOX_MAX_INDICES);
    }
  });
});
