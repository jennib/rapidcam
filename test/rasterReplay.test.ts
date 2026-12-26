import { expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import {
  rasterizeStock,
  replayRaster,
  type RasterEventSpec,
  type RasterReplayContext,
} from "../src/cam/stockRasterizer";
import type { CAMOperation } from "../src/cam/types";

const baseOp = (over: Partial<CAMOperation>): CAMOperation => ({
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
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  ...over,
});

/**
 * The B2 guard: recording the rasterizer's ordered events and replaying them
 * into a fresh grid must reproduce the one-shot raster. If this ever fails, the
 * animation reveal would end on a different surface than the static preview —
 * the exact "preview disagrees with the program" bug the rasterizer exists to
 * prevent.
 *
 * The comparison is exact for the recording path (recording must not change the
 * raster) and to within float rounding for the replay path: long sweeps are
 * sub-divided into ~1mm chunks for the reveal, so the replay re-derives each
 * cell's height through a different float path than the one-shot sweep. One
 * ulp of rounding in a squared distance is at most a micron of height even for
 * a ball-nose's square-root profile, so 1e-3 mm (250× finer than a raster cell)
 * cleanly separates rounding noise from a real divergence.
 */
function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

function assertReplayMatches(ops: CAMOperation[], doc: CADDocument): void {
  const specs: RasterEventSpec[] = [];
  const oneShot = rasterizeStock(ops, doc);
  const recorded = rasterizeStock(ops, doc, specs);
  const ctx: RasterReplayContext = {
    w: recorded.gridW,
    h: recorded.gridH,
    stockT: recorded.stockT,
    isLaser: !!recorded.laser,
    offX: recorded.offX ?? 0,
    offY: recorded.offY ?? 0,
    cellMM: recorded.cellMM!,
  };
  const replayed = replayRaster(specs, ctx);

  // Positive controls: the job actually cut, and the event stream is non-empty —
  // an uncut job records nothing, and an empty replay trivially equals an empty
  // raster, which would make this test vacuous.
  expect(specs.length).toBeGreaterThan(0);
  let minH = oneShot.stockT;
  for (let i = 0; i < oneShot.data.length; i++) {
    if (oneShot.data[i] < minH) minH = oneShot.data[i];
  }
  expect(minH).toBeLessThan(oneShot.stockT - 1e-6);

  // Recording must not change the raster, and replaying must reproduce it.
  expect(Array.from(recorded.data)).toEqual(Array.from(oneShot.data));
  expect(maxAbsDiff(replayed, oneShot.data)).toBeLessThan(1e-3);
}

test("replay reproduces sweeps and point stamps (pocket, profile, drill)", () => {
  const doc = new CADDocument({ width: 120, height: 100 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 60 }));
  const circle = doc.add(new CircleEntity({ x: 100, y: 80 }, 10));
  const ops = [
    baseOp({ id: "pocket", type: "pocket", entityIds: [rect.id], depth: -4, stepdown: 2 }),
    baseOp({ id: "profile", type: "profile", entityIds: [circle.id], depth: -3 }),
    baseOp({
      id: "drill",
      type: "drill",
      toolType: "drill",
      diameter: 8,
      entityIds: [circle.id],
      depth: -6,
    }),
  ];
  assertReplayMatches(ops, doc);
});

test("replay reproduces the v-carve pass (which builds its own sweep)", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 50, y: 50 }));
  const op = baseOp({
    id: "vc",
    type: "vcarve",
    toolType: "v-bit",
    vAngle: 60,
    diameter: 12,
    entityIds: [rect.id],
    depth: -4,
  });
  assertReplayMatches([op], doc);
});

test("replay reproduces the chamfer pass (which builds its own sweep and stamp)", () => {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 60, y: 60 }));
  const op = baseOp({
    id: "ch",
    type: "chamfer",
    toolType: "v-bit",
    vAngle: 90,
    diameter: 6,
    chamferWidth: 2,
    entityIds: [rect.id],
    depth: -4,
  });
  assertReplayMatches([op], doc);
});

test("replay reproduces a ball-nose profile (non-linear depth profile)", () => {
  const doc = new CADDocument({ width: 120, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 100, y: 60 })); // long sides → subdivided
  const op = baseOp({
    id: "bn",
    type: "profile",
    toolType: "ball-nose",
    diameter: 6,
    entityIds: [rect.id],
    depth: -3,
  });
  assertReplayMatches([op], doc);
});

test("a long profile side is subdivided into ~1mm chunks for the reveal", () => {
  const doc = new CADDocument({ width: 120, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 110, y: 50 })); // 100×40mm rect
  const op = baseOp({ id: "p", type: "profile", entityIds: [rect.id], depth: -3 });

  const specs: RasterEventSpec[] = [];
  rasterizeStock([op], doc, specs);

  // The 100mm sides split into ~1mm chunks, so the sweep count far exceeds the
  // four raw rectangle sides — the reveal would otherwise pop each side in whole.
  const sweeps = specs.filter((e) => e.kind === "sweep");
  expect(sweeps.length).toBeGreaterThan(100);
});

test("recorded specs survive serialization (the worker boundary)", () => {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 50 }));
  const ops = [
    baseOp({ id: "p", type: "profile", entityIds: [rect.id], depth: -4 }),
    baseOp({
      id: "vc",
      type: "vcarve",
      toolType: "v-bit",
      vAngle: 60,
      diameter: 12,
      entityIds: [rect.id],
      depth: -4,
    }),
  ];
  const specs: RasterEventSpec[] = [];
  const hm = rasterizeStock(ops, doc, specs);

  // Simulate the postMessage boundary. Structured clone preserves plain data
  // exactly like JSON round-trips it (the optional tool fields default either way),
  // so this is the same path the worker takes.
  const roundTripped = JSON.parse(JSON.stringify(specs)) as RasterEventSpec[];
  const ctx: RasterReplayContext = {
    w: hm.gridW,
    h: hm.gridH,
    stockT: hm.stockT,
    isLaser: !!hm.laser,
    offX: hm.offX ?? 0,
    offY: hm.offY ?? 0,
    cellMM: hm.cellMM!,
  };
  expect(maxAbsDiff(replayRaster(roundTripped, ctx), hm.data)).toBeLessThan(1e-3);
});

test("recorded specs carry their feed rate (cuts vs plunges)", () => {
  const doc = new CADDocument({ width: 100, height: 80 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 90, y: 50 }));
  const hole = doc.add(new CircleEntity({ x: 50, y: 30 }, 5));
  const ops = [
    baseOp({
      id: "p",
      type: "profile",
      entityIds: [rect.id],
      depth: -4,
      feedrate: 900,
      plungeRate: 250,
    }),
    baseOp({
      id: "d",
      type: "drill",
      toolType: "drill",
      diameter: 8,
      entityIds: [hole.id],
      depth: -6,
      feedrate: 900,
      plungeRate: 120,
    }),
  ];
  const specs: RasterEventSpec[] = [];
  rasterizeStock(ops, doc, specs);

  const sweeps = specs.filter((s) => s.kind === "sweep");
  const stamps = specs.filter((s) => s.kind === "stamp");
  expect(sweeps.length).toBeGreaterThan(0);
  expect(stamps.length).toBeGreaterThan(0);
  // Cuts run at the cutting feed rate; plunges at the plunge rate.
  for (const s of sweeps) expect(s.feedrate).toBe(900);
  for (const s of stamps) expect(s.feedrate).toBe(120);
});
