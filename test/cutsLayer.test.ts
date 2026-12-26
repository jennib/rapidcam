import { describe, expect, it } from "vitest";
import { meshInView } from "../src/cam/cutsLayer";
import { MAX_OUTLINE } from "../src/cam/cutsShaders";
import { toolOutline } from "../src/cam/toolOutline";
import { Viewport } from "../src/view/viewport";

/** Firefox refuses to draw more vertices than this at once, and then draws none of them. */
const FIREFOX_MAX_VERTICES = 30_000_000;

/** A big screen, looking at a board from an angle. */
function looking(scale: number, yaw: number, pitch: number): Viewport {
  const v = new Viewport();
  v.setSize(1920, 1080);
  Object.assign(v, { scale, tx: 960 - 600 * scale, ty: 540 + 1200 * scale });
  v.turnTo(yaw, pitch, { x: 600, y: 1200 });
  return v;
}
/** A big machine's sheet, on the grid the app uses for it: a vertex to each cell is 96 million. */
const SHEET = {
  rect: { x: 0, y: 0, width: 3000, height: 4000 },
  cellsW: 6000,
  cellsH: 8000,
  cellMM: 0.5,
  stockT: 19,
};

describe("the vertices made for a sheet", () => {
  it("stay under Firefox's limit at any zoom and angle", () => {
    let most = 0;
    for (let scale = 0.05; scale < 100; scale *= 1.3)
      for (const yaw of [0, 0.5, 1.6, 3])
        for (const pitch of [0.21, 0.7, 1.5])
          for (const all of [false, true]) {
            const m = meshInView(looking(scale, yaw, pitch), SHEET, 2, all);
            if (m) most = Math.max(most, m.rows * 2 * (m.cols + 1));
          }
    expect(most).toBeGreaterThan(100_000);
    expect(most).toBeLessThan(FIREFOX_MAX_VERTICES);
  });

  it("reach past everything that is in view, as far as the sheet goes", () => {
    for (const scale of [0.2, 1, 6, 40]) {
      const v = looking(scale, -0.5, 0.7);
      const m = meshInView(v, SHEET, 1)!;
      const seen = v.visibleWorldBounds();
      const [x0, y0] = [m.col * SHEET.cellMM, m.row * SHEET.cellMM];
      expect(x0).toBeLessThanOrEqual(Math.max(0, seen.min.x));
      expect(y0).toBeLessThanOrEqual(Math.max(0, seen.min.y));
      const x1 = x0 + m.cols * m.step * SHEET.cellMM;
      const y1 = y0 + m.rows * m.step * SHEET.cellMM;
      expect(x1).toBeGreaterThanOrEqual(Math.min(SHEET.rect.width, seen.max.x));
      expect(y1).toBeGreaterThanOrEqual(Math.min(SHEET.rect.height, seen.max.y));
    }
  });

  it("are two triangles looking straight down, and none for a sheet out of view", () => {
    const v = looking(1, 0, Math.PI / 2);
    expect(meshInView(v, SHEET, 1)).toMatchObject({ cols: 1, rows: 1 });
    v.panBy(50_000, 0);
    expect(meshInView(v, SHEET, 1)).toBeNull();
  });
});

describe("the cutter that is drawn", () => {
  const type = "profile";
  const TOOLS = [
    { type, toolType: "end-mill", diameter: 6 },
    { type, toolType: "ball-nose", diameter: 6 },
    { type, toolType: "tapered-ball-nose", diameter: 6, tipDiameter: 1, vAngle: 10 },
    { type, toolType: "v-bit", diameter: 12, vAngle: 60 },
    { type, toolType: "v-bit", diameter: 12, vAngle: 90, tipDiameter: 1 },
    { type, toolType: "drill", diameter: 8, tipAngle: 118 },
  ] as const;

  it.each(TOOLS)("$toolType: a closed shape as wide as the tool, that fits in the shader", (tool) => {
    const o = toolOutline(tool, false);
    expect(o.length).toBeLessThanOrEqual(MAX_OUTLINE);
    expect(o[0]).toEqual([0, 0]);
    expect(o.at(-1)?.[1]).toBe(0);
    expect(Math.max(...o.map(([, r]) => r))).toBeCloseTo(tool.diameter / 2, 9);
    o.slice(1).forEach(([up], i) => {
      expect(up).toBeGreaterThanOrEqual(o[i][0]);
    });
  });

  it("a V-bit and a drill have the angle they are ground to", () => {
    const vee = toolOutline({ type, toolType: "v-bit", diameter: 12, vAngle: 60 }, false);
    expect(vee.find(([, r]) => r === 6)?.[0]).toBeCloseTo(6 / Math.tan(Math.PI / 6), 6);
    const drill = toolOutline({ type, toolType: "drill", diameter: 8, tipAngle: 118 }, false);
    const side = 4 / Math.tan((59 * Math.PI) / 180);
    expect(drill.find(([, r]) => r === 4)?.[0]).toBeCloseTo(side, 6);
  });

  it("a laser is a beam: its toolpaths carry no diameter to draw", () => {
    const beam = toolOutline({ type, toolType: "end-mill", diameter: 0 }, true);
    expect(Math.max(...beam.map(([, r]) => r))).toBeGreaterThan(0);
  });
});
