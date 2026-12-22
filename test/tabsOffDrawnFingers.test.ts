/**
 * Tabs keep off fingers that are only DRAWN: a generator's panels, or a box
 * from another program. test/tabsAvoidJoints.test.ts covers the Finger Joint
 * tool's panels, which record where their joints are; these outlines do not, so
 * the comb is read from its shape (cam/jointTabs.ts, `drawnCombs`).
 *
 * Benchmark job 1: the finger box's own toolpath put tabs on its finger faces,
 * to be sanded off the very surfaces that have to mate.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { drawnCombs } from "../src/cam/jointTabs";
import { type RasterEventSpec, rasterizeStock } from "../src/cam/stockRasterizer";
import { computeTabRegions, pathLengths, placeTabRegions, planTabs } from "../src/cam/tabs";
import type { CAMOperation } from "../src/cam/types";
import { applyRotate } from "../src/core/transform";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { bridges, mid, programMoves, type Seg } from "./helpers/tabBridges";

const T = 12;
const WALLS = ["front-wall", "back-wall", "left-wall", "right-wall"];

function boxDoc(turn = 0) {
  const doc = new CADDocument({ width: 1200, height: 1200 });
  doc.stockThickness = T;
  const params = { length: 300, width: 220, height: 120, thickness: T, fingerWidth: 24 };
  const { feature } = runGenerator(doc, GENERATORS["finger-box"], params, { createOps: true });
  const op = doc.operations.find((o) => o.type === "profile" && o.side === "outside")!;
  const wall = (key: string) => doc.entities.find((e) => e.id === feature.keyIds![key])!;
  // The whole layout together, so the parts stay as far apart as they were.
  if (turn) applyRotate(doc.entities.filter((e) => Object.values(feature.keyIds!).includes(e.id)), 600, 600, turn, () => {});
  return { doc, op, wall, turn };
}

function expectOffFingers(b: ReturnType<typeof boxDoc>, tabs: Seg[]): void {
  const c = Math.cos(-b.turn);
  const s = Math.sin(-b.turn);
  // Back to how the generator drew it: combs up each wall's two short sides.
  const back = (p: Vec2): Vec2 => ({
    x: 600 + c * (p.x - 600) - s * (p.y - 600),
    y: 600 + s * (p.x - 600) + c * (p.y - 600),
  });
  const seen = new Map<string, number>();
  for (const t of tabs) {
    for (const k of WALLS) {
      const pts = b.wall(k).pickablePoints().map((p) => back(p.pos));
      const x0 = Math.min(...pts.map((p) => p.x));
      const x1 = Math.max(...pts.map((p) => p.x));
      const y0 = Math.min(...pts.map((p) => p.y));
      const y1 = Math.max(...pts.map((p) => p.y));
      const m = back(mid(t));
      // Parts are 13 apart and the bit's centre runs 3 or so off the line.
      if (m.x < x0 - 6 || m.x > x1 + 6 || m.y < y0 - 6 || m.y > y1 + 6) continue;
      seen.set(k, (seen.get(k) ?? 0) + 1);
      for (const p of [back(t.a), back(t.b)]) {
        expect(p.x, `${k}: tab on its left fingers`).toBeGreaterThan(x0 + T);
        expect(p.x, `${k}: tab on its right fingers`).toBeLessThan(x1 - T);
      }
    }
  }
  // Control: every wall is still held.
  for (const k of WALLS) expect(seen.get(k) ?? 0, k).toBeGreaterThanOrEqual(2);
}

const floorOf = (doc: CADDocument, op: CAMOperation) =>
  planTabs(op.tabs, op.depth, doc.stockThickness).floorZ;

const posted = (doc: CADDocument, op: CAMOperation): Seg[] =>
  bridges(programMoves(doc, generateGCode([op], doc, { postProcessor: "grbl" })), floorOf(doc, op));

function previewed(doc: CADDocument, op: CAMOperation): Seg[] {
  const rec: RasterEventSpec[] = [];
  rasterizeStock([op], doc, rec);
  const sweeps = rec
    .filter((s): s is Extract<RasterEventSpec, { kind: "sweep" }> => s.kind === "sweep")
    .map((s) => ({
      a: { x: s.x0, y: s.y0 },
      b: { x: s.x1, y: s.y1 },
      z: s.tip - doc.stockThickness,
    }));
  return bridges(sweeps, floorOf(doc, op));
}

describe("a generated finger box", () => {
  for (const [name, turn] of [
    ["as drawn", 0],
    ["turned a quarter", Math.PI / 2],
    ["turned 30°", Math.PI / 6],
  ] as const) {
    it(`${name}: no tab is on a finger face`, () => {
      const b = boxDoc(turn);
      expect(b.op.tabs?.enabled).toBe(true);
      expectOffFingers(b, posted(b.doc, b.op));
    });
  }

  it("the 3-D preview shows the tabs where the program leaves them", () => {
    const b = boxDoc();
    const key = (s: Seg) => [mid(s).x, mid(s).y].map((v) => v.toFixed(1)).join(",");
    const shown = previewed(b.doc, b.op);
    expectOffFingers(b, shown);
    expect(shown.map(key).sort()).toEqual(posted(b.doc, b.op).map(key).sort());
  });
});

/** An outline from its corners. */
const poly = (...xy: [number, number][]): Vec2[] => xy.map(([x, y]) => ({ x, y }));

describe("what counts as drawn fingers", () => {
  // A 200 × 100 panel whose right side steps in by 12 at y 20–40 and 60–80.
  const panel = poly(
    [0, 0], [200, 0], [200, 20], [188, 20], [188, 40], [200, 40],
    [200, 60], [188, 60], [188, 80], [200, 80], [200, 100], [0, 100],
  );

  it("a comb: one strip, along its middle, from end to end", () => {
    const combs = drawnCombs(panel, 12);
    expect(combs).toHaveLength(1);
    expect(combs[0].a).toEqual({ x: 194, y: 0 });
    expect(combs[0].b).toEqual({ x: 194, y: 100 });
    expect(combs[0].reach).toBe(6);
  });

  it("the same comb drawn the other way round, or started anywhere along it", () => {
    for (let k = 0; k < panel.length; k++) {
      const from = [...panel.slice(k), ...panel.slice(0, k)];
      expect(drawnCombs(from, 12), `started at ${k}`).toEqual(drawnCombs(panel, 12));
      const back = drawnCombs([...from].reverse(), 12);
      expect(back, `reversed at ${k}`).toHaveLength(1);
      expect([back[0].a.y, back[0].b.y].sort((a, b) => a - b)).toEqual([0, 100]);
      expect(back[0].a.x).toBe(194);
    }
  });

  it("a corner with two fingers has one step, and counts", () => {
    const two = poly([0, 0], [200, 0], [200, 30], [188, 30], [188, 60], [0, 60]);
    expect(drawnCombs(two, 12)).toHaveLength(1);
  });

  it("not fingers: a rectangle, an L, a cross-lap slot, a notched corner", () => {
    expect(drawnCombs(poly([0, 0], [200, 0], [200, 100], [0, 100]), 12)).toEqual([]);
    expect(drawnCombs(poly([0, 0], [200, 0], [200, 50], [80, 50], [80, 100], [0, 100]), 12)).toEqual([]);
    // Half-lap: 12 wide, 50 deep.
    const lap = poly([0, 0], [200, 0], [200, 100], [106, 100], [106, 50], [94, 50], [94, 100], [0, 100]);
    expect(drawnCombs(lap, 12)).toEqual([]);
    const notch = poly([0, 0], [200, 0], [200, 88], [188, 88], [188, 100], [0, 100]);
    expect(drawnCombs(notch, 12)).toEqual([]);
  });

  it("steps much deeper than the board is thick are a shape, not a joint", () => {
    expect(drawnCombs(panel, 7)).toEqual([]);
    expect(drawnCombs(panel, 8)).toHaveLength(1);
  });

  it("a small step on a long edge does not claim the whole edge", () => {
    const [c] = drawnCombs(poly([0, 0], [400, 0], [400, 100], [200, 100], [200, 88], [0, 88]), 12);
    expect(Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y)).toBeCloseTo(2 * 4 * 12, 6);
  });
});

describe("a clear edge too short for every tab", () => {
  it("takes what fits instead of becoming one long tab", () => {
    // 60 mm clear at the top of a 100 × 100 square; the other three are kept off.
    const sq = poly([0, 0], [100, 0], [100, 100], [0, 100], [0, 0]);
    const keep = [
      { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, reach: 5 },
      { a: { x: 100, y: 0 }, b: { x: 100, y: 100 }, reach: 5 },
      { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, reach: 5 },
    ];
    const regions = placeTabRegions(sq, pathLengths(sq), 10, 10, keep, 6);
    expect(regions.length).toBeGreaterThan(1);
    expect(regions.length).toBeLessThan(10);
    const sorted = [...regions].sort((a, b) => a.sStart - b.sStart);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].sStart).toBeGreaterThan(sorted[i - 1].sEnd);
  });

  it("control: with nothing to keep off, the tabs are as asked and evenly spaced", () => {
    const sq = poly([0, 0], [100, 0], [100, 100], [0, 100], [0, 0]);
    const cum = pathLengths(sq);
    expect(placeTabRegions(sq, cum, 10, 10, [], 6)).toEqual(
      computeTabRegions(cum[cum.length - 1], 10, 10),
    );
  });
});
