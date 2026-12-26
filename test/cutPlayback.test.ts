import { describe, expect, it } from "vitest";
import { CutPlayback, playTimes } from "../src/cam/cutPlayback";
import {
  type RasterEventSpec,
  type RasterToolSpec,
  rasterizeStock,
} from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

const op = (over: Partial<CAMOperation>): CAMOperation => ({
  id: "x",
  name: "op",
  type: "profile",
  entityIds: [],
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 6,
  feedrate: 900,
  plungeRate: 250,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -4,
  stepdown: 2,
  stepover: 0.4,
  ...over,
});

/** A pocket, a drilled hole at (150, 50) and an outline, on a board of this size. */
function job(width = 200, height = 100): { doc: CADDocument; ops: CAMOperation[] } {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 12;
  const pocket = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  const hole = doc.add(new CircleEntity({ x: 150, y: 50 }, 4));
  const outline = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 180, y: 90 }));
  const drill = { type: "drill", toolType: "drill", diameter: 8, depth: -8 } as const;
  const ops = [
    op({ id: "pocket", type: "pocket", entityIds: [pocket.id] }),
    op({ id: "hole", entityIds: [hole.id], ...drill }),
    op({ id: "outline", entityIds: [outline.id], depth: -12, stepdown: 4 }),
  ];
  return { doc, ops };
}

function play({ doc, ops }: ReturnType<typeof job>) {
  const specs: RasterEventSpec[] = [];
  const hm = rasterizeStock(ops, doc, specs);
  return { hm, p: new CutPlayback({ hm, specs }), finished: rasterizeStock(ops, doc).data };
}

function furthestApart(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}
function deepest(heights: Float32Array, stockT: number): number {
  let low = stockT;
  for (const h of heights) low = Math.min(low, h);
  return stockT - low;
}

describe("playing a job back", () => {
  it("starts uncut and ends on the finished part, a frame at a time", () => {
    const { p, hm, finished } = play(job());
    p.seek(0);
    expect(deepest(p.heights, hm.stockT)).toBe(0);
    let frames = 0;
    while (!p.ended && frames++ < 100_000) p.advance(16);
    expect(frames).toBeGreaterThan(50);
    expect(deepest(finished, hm.stockT)).toBeCloseTo(12, 3); // control: the part is cut
    expect(furthestApart(p.heights, finished)).toBeLessThan(1e-3);
  });

  it("shows the same at a moment whichever way it was gone to", () => {
    const j = job();
    const forward = play(j).p;
    const back = play(j).p;
    const { total } = forward;
    for (const part of [0.05, 0.35, 0.6, 0.8]) {
      forward.seek(total * part);
      back.seek(total);
      back.seek(total * part);
      expect(furthestApart(forward.heights, back.heights), `at ${part}`).toBeLessThan(1e-3);
    }
    forward.seek(0);
    expect(deepest(forward.heights, 12)).toBe(0);
  });

  it("is right for a big sheet although a small job was worked out since", () => {
    // A big sheet has a coarser grid, and the rasterizer remembers the last one it used.
    const { p, hm, finished } = play(job(2440, 1220));
    const small = job();
    expect(rasterizeStock(small.ops, small.doc).cellMM).not.toBe(hm.cellMM); // control
    p.seek(0);
    p.seek(p.total / 2);
    rasterizeStock(small.ops, small.doc);
    p.seek(p.total * 0.999);
    p.seek(p.total);
    expect(furthestApart(p.heights, finished)).toBeLessThan(1e-3);
  });

  it("says which cells changed, and leaves none out", () => {
    const { p, hm } = play(job());
    p.seek(0);
    p.takeChanged();
    const shown = p.heights.slice();
    for (let i = 1; i <= 50; i++) {
      p.seek((p.total * i) / 50);
      const box = p.takeChanged();
      if (box)
        for (let r = box.r0; r < box.r1; r++) {
          const at = r * hm.gridW;
          shown.set(p.heights.subarray(at + box.c0, at + box.c1), at + box.c0);
        }
      expect(furthestApart(shown, p.heights), `step ${i}`).toBe(0);
    }
    expect(p.takeChanged()).toBeNull();
  });

  it("goes to each toolpath that cuts something, with its cutter in the right place", () => {
    const j = job();
    j.ops.splice(1, 0, op({ id: "nothing", type: "pocket", entityIds: [] }));
    const { p } = play(j);
    expect(p.toolpaths.map((t) => t.opId)).toEqual(["pocket", "hole", "outline"]);
    for (const t of p.toolpaths) {
      p.seek(t.at);
      expect(p.opId).toBe(t.opId);
    }
    p.seek(p.toolpaths[1].at + 0.01);
    expect(p.tool?.tool.toolType).toBe("drill");
    expect(p.tool?.x).toBeCloseTo(150, 0); // mm, not cells
    expect(p.tool?.y).toBeCloseTo(50, 0);
  });
});

describe("how long the cuts take", () => {
  const cut = (over: Partial<RasterEventSpec>) =>
    ({
      kind: "sweep",
      x0: 0,
      y0: 0,
      x1: 0,
      y1: 0,
      tip: 10,
      feedrate: 600,
      tool: {} as RasterToolSpec,
      ...over,
    }) as RasterEventSpec;

  it("is their length at their own feed rate, and going down counts too", () => {
    const t = playTimes([
      cut({ x1: 60 }), // 60 mm at 10 mm/s
      cut({ x0: 60, x1: 60, tip: 7, feedrate: 300 }), // 3 mm down at 5 mm/s
    ]);
    expect(t[0]).toBeCloseTo(6, 6);
    expect(t[1]).toBeCloseTo(6.6, 6);
  });

  it("is never nothing, or two cuts would be at the same moment", () => {
    const t = playTimes([cut({}), cut({}), cut({ feedrate: 0 })]);
    expect(t[0]).toBeGreaterThan(0);
    expect(t[1]).toBeGreaterThan(t[0]);
    expect(Number.isFinite(t[2])).toBe(true);
  });
});
