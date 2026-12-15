/**
 * "Skip edges on the stock edge" on an outside profile (cam/stockEdgeSkip.ts).
 *
 * The job: the board is already the part's width, origin on the stock corner,
 * part flush with the edge. With the option on, the stretch of each lap where
 * the cutter would be entirely in air beside the board is not posted; the rest
 * is cut as open runs that plunge just clear of the board.
 *
 * Every assertion reads the POSTED program (parsed into moves), not the helper,
 * and each "skipped" case has an option-off control showing the same stretch IS
 * cut without it.
 */

import { describe, expect, test } from "vitest";
import { generateGCode, STOCK_EDGE_NOTHING_NOTE } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { parseMoves } from "../src/cam/moveStream";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { stockEdgeRuns } from "../src/cam/stockEdgeSkip";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { RectEntity } from "../src/model/entities";

const D = 3.175; // 1/8" end mill
const R = D / 2;

/** 100 × 80 stock, origin on its front-left corner, one rectangle part. */
function job(
  x0: number,
  x1: number,
  op: Partial<CAMOperation> = {},
  y0 = 20,
  y1 = 60,
): { doc: CADDocument; op: CAMOperation } {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  doc.origin = { x: "left", y: "front", z: "top" };
  const rect = doc.add(new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 }));
  const base = {
    id: "op1",
    name: "parts out",
    type: "profile",
    entityIds: [rect.id],
    side: "outside",
    toolNumber: 1,
    toolType: "end-mill",
    diameter: D,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -6,
    stepdown: 2,
    stepover: 0.4,
    ...op,
  } as CAMOperation;
  doc.operations = [base];
  return { doc, op: base };
}

const post = (x0: number, x1: number, op: Partial<CAMOperation> = {}, y0 = 20, y1 = 60) => {
  const { doc, op: o } = job(x0, x1, op, y0, y1);
  return generateGCode([o], doc);
};

/** Lateral moves made with the tool below the stock top. */
function cuts(g: string) {
  return parseMoves(g, 0).filter(
    (m) => m.motion !== 0 && Math.max(m.pz, m.z) < -0.001 && (m.x !== m.px || m.y !== m.py),
  );
}
/** Cuts running along the vertical line x = `x` (the left/right sides of the lap). */
const alongX = (g: string, x: number) =>
  cuts(g).filter((m) => Math.abs(m.px - x) < 0.01 && Math.abs(m.x - x) < 0.01 && Math.abs(m.y - m.py) > 1);
/** Plunges: feed moves straight down. */
const plunges = (g: string) =>
  parseMoves(g, 0).filter((m) => m.motion === 1 && m.x === m.px && m.y === m.py && m.z < m.pz);

describe("a part flush with the stock's left edge", () => {
  test("the left side is not cut with the option on; without it, it is", () => {
    const off = post(0, 60);
    expect(alongX(off, -R).length).toBeGreaterThan(0); // control: cut today
    const on = post(0, 60, { skipStockEdges: true });
    expect(alongX(on, -R)).toEqual([]);
  });

  test("the other three sides are still cut, to full depth", () => {
    const on = post(0, 60, { skipStockEdges: true });
    expect(alongX(on, 60 + R).length).toBeGreaterThan(0);
    const deepest = Math.min(...cuts(on).map((m) => m.z));
    expect(deepest).toBeCloseTo(-6, 3);
    // Front and back runs at every depth.
    for (const y of [20 - R, 60 + R]) {
      const along = cuts(on).filter((m) => Math.abs(m.py - y) < 0.01 && Math.abs(m.y - y) < 0.01);
      expect(along.length, `side at Y${y}`).toBeGreaterThan(0);
    }
  });

  test("every run plunges with the cutter clear of the board", () => {
    const on = post(0, 60, { skipStockEdges: true });
    const ps = plunges(on);
    expect(ps.length).toBe(3); // one run per pass, 3 passes of 2mm
    // The plunge sits where the cutter has just cleared the board: a radius out
    // from its left edge, at the end of a corner, not in the material.
    for (const p of ps) expect(p.x).toBeLessThan(-R + 0.02);
  });

  test("a lead-in is not posted on a run (it enters in air already)", () => {
    const on = post(0, 60, { skipStockEdges: true, leadIn: { type: "arc", length: 3 } });
    expect(plunges(on).length).toBe(3);
    // Nothing reaches further out than the lap itself: no lead arc swinging off it.
    const xs = cuts(on).flatMap((m) => [m.x, m.px]);
    expect(Math.min(...xs)).toBeGreaterThan(-R - 0.02);
    expect(alongX(on, -R)).toEqual([]);
    // Control: without the option the arc lead is posted.
    expect(post(0, 60, { leadIn: { type: "arc", length: 3 } })).toMatch(/^G[23] /m);
  });

  test("the finish lap is skipped there too", () => {
    const off = post(0, 60, { finishPass: true, finishAllowance: 0.3 } as Partial<CAMOperation>);
    expect(alongX(off, -R).length).toBeGreaterThan(0); // control
    const on = post(0, 60, {
      skipStockEdges: true,
      finishPass: true,
      finishAllowance: 0.3,
    } as Partial<CAMOperation>);
    expect(alongX(on, -R)).toEqual([]);
    expect(alongX(on, -R - 0.3)).toEqual([]); // the roughing lap, 0.3mm further out
  });

  test("no note that nothing was skipped", () => {
    expect(post(0, 60, { skipStockEdges: true })).not.toContain(STOCK_EDGE_NOTHING_NOTE);
  });
});

describe("a part as wide as the board (flush both sides)", () => {
  test("only the front and back are cut, each run stopping where the cutter clears the board", () => {
    const on = post(0, 100, { skipStockEdges: true });
    expect(alongX(on, -R)).toEqual([]);
    expect(alongX(on, 100 + R)).toEqual([]);
    expect(plunges(on).length).toBe(6); // two runs × three passes
    const xs = cuts(on).flatMap((m) => [m.x, m.px]);
    expect(Math.min(...xs)).toBeGreaterThan(-R - 0.02);
    expect(Math.max(...xs)).toBeLessThan(100 + R + 0.02);
  });
});

describe("what it must NOT skip", () => {
  test("a part 0.5mm in from the edge: every side is cut, and the program says why", () => {
    const g = post(0.5, 60, { skipStockEdges: true });
    expect(alongX(g, 0.5 - R).length).toBeGreaterThan(0);
    expect(g).toContain(`; NOTE: "parts out": ${STOCK_EDGE_NOTHING_NOTE}`);
  });

  test("a part hanging off the board is still cut there, and pre-flight still flags it", () => {
    const { doc, op } = job(-10, 60, { skipStockEdges: true });
    const g = generateGCode([op], doc);
    expect(alongX(g, -10 - R).length).toBeGreaterThan(0);
    expect(lintGCode(g, buildLintContext(doc)).map((f) => f.code)).toContain("out-of-bounds");
  });

  test("an inside profile is untouched by the option", () => {
    expect(post(0, 60, { side: "inside", skipStockEdges: true })).toBe(post(0, 60, { side: "inside" }));
  });

  test("the option off leaves the program byte-identical to before", () => {
    expect(post(0, 60, { skipStockEdges: false })).toBe(post(0, 60));
  });
});

describe("tabs", () => {
  const tabs = { enabled: true, count: 4, width: 8, height: 2 };

  test("tabs on the remaining sides are kept; none is placed in the air", () => {
    const g = post(0, 60, { skipStockEdges: true, tabs } as Partial<CAMOperation>);
    const tabTop = -6 + 2;
    // A tab ride: a lateral move at the tab top, during a pass below it.
    const rides = parseMoves(g, 0).filter(
      (m) => m.motion === 1 && Math.abs(m.z - tabTop) < 1e-3 && Math.abs(m.pz - tabTop) < 1e-3 && m.x !== m.px,
    );
    expect(rides.length).toBeGreaterThan(0);
    // None rides along the skipped left side.
    const leftRides = (gc: string) =>
      parseMoves(gc, 0).filter(
        (m) =>
          m.motion === 1 &&
          Math.abs(m.z - tabTop) < 1e-3 &&
          Math.abs(m.x + R) < 0.02 &&
          Math.abs(m.px + R) < 0.02 &&
          Math.abs(m.y - m.py) > 0.5,
      );
    expect(leftRides(g)).toEqual([]);
    expect(alongX(g, -R)).toEqual([]);
    // Control: without the option a tab does sit on the left side.
    expect(leftRides(post(0, 60, { tabs } as Partial<CAMOperation>)).length).toBeGreaterThan(0);
  });
});

describe("the 3-D stock preview", () => {
  test("is identical with the option on and off: the skipped stretch only ever touched air", () => {
    const a = job(0, 60);
    const b = job(0, 60, { skipStockEdges: true });
    const ra = rasterizeStock(a.doc.operations, a.doc);
    const rb = rasterizeStock(b.doc.operations, b.doc);
    expect(rb.data.length).toBe(ra.data.length);
    let differ = 0;
    for (let i = 0; i < ra.data.length; i++) if (ra.data[i] !== rb.data[i]) differ++;
    expect(differ).toBe(0);
    // Control: the profile does cut the stock, so "identical" isn't two blanks.
    let lowest = Infinity;
    for (const v of ra.data) lowest = Math.min(lowest, v);
    expect(lowest).toBeLessThan(a.doc.stockThickness);
  });
});

describe("stockEdgeRuns", () => {
  const rect = { x0: 0, y0: 0, x1: 100, y1: 80 };
  const square = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];

  test("null when no stretch is in air", () => {
    expect(stockEdgeRuns(square(10, 10, 50, 50), rect, 2, 2, [], 4)).toBeNull();
  });

  test("air shorter than minLen is cut straight through", () => {
    // Only 3mm of the left side runs a radius out from the board.
    const p = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 50 },
      { x: -2, y: 50 },
      { x: -2, y: 47 },
      { x: 10, y: 47 },
    ];
    expect(stockEdgeRuns(p, rect, 2, 2, [], 4)).toBeNull();
    expect(stockEdgeRuns(p, rect, 2, 2, [], 2)).not.toBeNull();
  });
});

describe("pre-flight", () => {
  const codes = (x0: number) => {
    const { doc, op } = job(x0, 60, { skipStockEdges: true });
    return lintGCode(generateGCode([op], doc), buildLintContext(doc)).map((f) => f.code);
  };

  test("warns when the option is on but no side lies on the stock edge", () => {
    expect(codes(0.5)).toContain("stock-edge-nothing-skipped");
  });

  test("is quiet when a side was skipped", () => {
    expect(codes(0)).not.toContain("stock-edge-nothing-skipped");
  });
});
