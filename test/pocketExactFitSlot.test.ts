/**
 * A pocket exactly as wide as the bit is a slot, and Pocket cuts it.
 *
 * Reported as "why can I not cut a .25" dado with a .25" endmill". Drawn as a
 * ¼"-wide rectangle and pocketed with a ¼" bit, the program posted
 * `; NOTE: pocket too small for ⌀6.35mm tool — skipped` and the dialog said
 * "too small — cuts nothing". Pocket finds where the bit's CENTRE may go by
 * moving every wall in by a radius; at an exact fit the two long walls meet and
 * leave no area, so every surface called it uncuttable. But the bit does fit:
 * centred, it touches both walls and cuts exactly the drawn slot.
 *
 * "Exact" is within 10 µm (the same tolerance the reachability check already
 * used for an exact fit). A bit any wider than that must still be refused —
 * cutting it would make the slot wider than drawn.
 */
import { describe, expect, it } from "vitest";
import { pocketParts, slotMoves } from "../src/cam/clearing";
import { generateGCode } from "../src/cam/gcode";
import { checkOpMachinability, regionReach } from "../src/cam/machinability";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { PolylineEntity, RectEntity } from "../src/model/entities";

/** What the bit cuts along in the parts of a pocket that are its own width. */
const slotsOf = (outer: Vec2[], holes: Vec2[][], toolR: number) => slotMoves(pocketParts(outer, holes, toolR).slots);

const QUARTER = 6.35; // ¼" in mm

function pocket(entityIds: string[], diameter: number, extra: Partial<CAMOperation> = {}) {
  return {
    id: "dado",
    name: "Dado",
    type: "pocket",
    side: "inside",
    entityIds,
    toolType: "end-mill",
    toolNumber: 1,
    diameter,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -6,
    stepdown: 2,
    stepover: 0.4,
    ...extra,
  } as CAMOperation;
}

/** XY of every feed move, and the deepest Z the program reaches. */
function feedMoves(code: string): { pts: Vec2[]; minZ: number } {
  const pts: Vec2[] = [];
  let x = 0;
  let y = 0;
  let minZ = Infinity;
  for (const line of code.split("\n")) {
    const g = /^(G[0-3])\b/.exec(line);
    if (!g) continue;
    const mx = /X(-?[\d.]+)/.exec(line);
    const my = /Y(-?[\d.]+)/.exec(line);
    const mz = /Z(-?[\d.]+)/.exec(line);
    if (mx) x = Number(mx[1]);
    if (my) y = Number(my[1]);
    if (mz && g[1] !== "G0") minZ = Math.min(minZ, Number(mz[1]));
    if (g[1] !== "G0" && (mx || my)) pts.push({ x, y });
  }
  return { pts, minZ };
}

const span = (vs: number[]) => Math.max(...vs) - Math.min(...vs);

/** A 50mm-long, ¼"-wide dado running along X. */
function dadoDoc() {
  const doc = new CADDocument({ width: 120, height: 80 });
  const rect = doc.add(new RectEntity({ x: 30, y: 40 }, { x: 80, y: 40 + QUARTER }));
  return { doc, rect };
}

describe("Pocket: a slot exactly as wide as the bit", () => {
  for (const strategy of ["offset", "raster", "adaptive"] as const) {
    it(`cuts a ¼" dado with a ¼" bit down its centre (${strategy})`, () => {
      const { doc, rect } = dadoDoc();
      const code = generateGCode([pocket([rect.id], QUARTER, { pocketStrategy: strategy })], doc);
      expect(code).not.toMatch(/too small/);
      const { pts } = feedMoves(code);
      expect(pts.length).toBeGreaterThan(0);
      // Every feed move rides the centre line…
      expect(span(pts.map((p) => p.y))).toBeLessThan(0.05);
      // …end to end: the bit's centre stops a radius short of each end wall.
      expect(span(pts.map((p) => p.x))).toBeCloseTo(50 - QUARTER, 1);
    });
  }

  it("reaches the full depth, in stepdowns", () => {
    const { doc, rect } = dadoDoc();
    const code = generateGCode([pocket([rect.id], QUARTER)], doc);
    const plain = generateGCode(
      [pocket([rect.id], 3, { id: "ref" })], // a bit that clears it the ordinary way
      doc,
    );
    expect(feedMoves(code).minZ).toBeCloseTo(feedMoves(plain).minZ, 3);
    expect(code.match(/; clearing pass Z/g)).toHaveLength(3); // −6 in 2mm steps
  });

  it("still cuts it with a finishing pass and stock to leave", () => {
    const { doc, rect } = dadoDoc();
    const code = generateGCode(
      [pocket([rect.id], QUARTER, { finishPass: true, finishAllowance: 0.3 } as Partial<CAMOperation>)],
      doc,
    );
    expect(code).not.toMatch(/too small/);
    expect(feedMoves(code).pts.length).toBeGreaterThan(0);
  });

  it("refuses a bit even 0.05mm wider than the slot — that would cut it oversize", () => {
    const { doc, rect } = dadoDoc();
    const code = generateGCode([pocket([rect.id], QUARTER + 0.05)], doc);
    expect(code).toMatch(/too small/);
    expect(feedMoves(code).pts).toHaveLength(0);
  });

  it("follows a bent dado round its corner", () => {
    const doc = new CADDocument({ width: 120, height: 120 });
    const w = QUARTER;
    // An L: 60 along X, then 40 up Y, all ¼" wide.
    const L = doc.add(
      new PolylineEntity(
        [
          { x: 20, y: 20 },
          { x: 80, y: 20 },
          { x: 80, y: 60 },
          { x: 80 - w, y: 60 },
          { x: 80 - w, y: 20 + w },
          { x: 20, y: 20 + w },
        ],
        true,
      ),
    );
    const code = generateGCode([pocket([L.id], w)], doc);
    expect(code).not.toMatch(/too small/);
    const { pts } = feedMoves(code);
    expect(span(pts.map((p) => p.x))).toBeCloseTo(60 - w, 1);
    expect(span(pts.map((p) => p.y))).toBeCloseTo(40 - w, 1);
  });
});

describe("exactFitSlot", () => {
  const r = QUARTER / 2;
  const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];

  it("is one open run along a straight slot", () => {
    const moves = slotsOf(rect(0, 0, 50, QUARTER), [], r);
    expect(moves).toHaveLength(1);
    expect(moves[0].closed).toBe(false);
  });

  it("falls back to the whole thin loop where the slot branches", () => {
    // A T: a single open run cannot reach all three ends.
    const w = QUARTER;
    const T: Vec2[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: w },
      { x: 30 + w / 2, y: w },
      { x: 30 + w / 2, y: 40 },
      { x: 30 - w / 2, y: 40 },
      { x: 30 - w / 2, y: w },
      { x: 0, y: w },
    ];
    const moves = slotsOf(T, [], r);
    expect(moves.length).toBeGreaterThan(0);
    const pts = moves.flatMap((m) => m.loop);
    expect(span(pts.map((p) => p.x))).toBeCloseTo(60 - w, 1);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(40 - r, 1);
  });

  it("is nothing when the bit is too big, or when it fits with room to spare", () => {
    expect(slotsOf(rect(0, 0, 50, QUARTER - 0.1), [], r)).toHaveLength(0);
    expect(slotsOf(rect(0, 0, 50, 20), [], r)).toHaveLength(0);
  });
});

describe("the preview and the warnings agree", () => {
  it("the 3-D preview carves the dado, and nothing outside it", () => {
    const { doc, rect } = dadoDoc();
    const op = pocket([rect.id], QUARTER);
    const hm = rasterizeStock([op], doc);
    const cell = hm.cellMM ?? hm.stockW / (hm.gridW - 1);
    let n = 0;
    for (let i = 0; i < hm.data.length; i++) if (hm.data[i] < hm.stockT - 1e-6) n++;
    const area = n * cell * cell;
    // The slot is 50 × 6.35 = 317.5 mm², less the two rounded ends' corners.
    expect(area).toBeGreaterThan(0.85 * 50 * QUARTER);
    expect(area).toBeLessThan(1.1 * 50 * QUARTER);
  });

  it("the toolpath check does not call it unreachable", () => {
    const { doc, rect } = dadoDoc();
    expect(checkOpMachinability(doc, pocket([rect.id], QUARTER))).toEqual([]);
    expect(checkOpMachinability(doc, pocket([rect.id], QUARTER + 0.05))).not.toEqual([]);
  });

  it("the area picker does not say 'too small'", () => {
    const outer = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: QUARTER },
      { x: 0, y: QUARTER },
    ];
    expect(regionReach(outer, [], QUARTER)).toBe("ok");
    expect(regionReach(outer, [], QUARTER + 0.05)).toBe("dead");
  });
});
