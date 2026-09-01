import { expect, test } from "vitest";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { rasterizeStock, replayRaster, type RasterEvent } from "../src/cam/stockRasterizer";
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
 * into a fresh grid must reproduce the one-shot raster bit-for-bit. If this ever
 * fails, the animation reveal would end on a different surface than the static
 * preview — the exact "preview disagrees with the program" bug the rasterizer
 * exists to prevent.
 */
function assertReplayMatches(ops: CAMOperation[], doc: CADDocument): void {
  const events: RasterEvent[] = [];
  const oneShot = rasterizeStock(ops, doc);
  const recorded = rasterizeStock(ops, doc, events);
  const replayed = replayRaster(events, recorded.gridW, recorded.gridH, recorded.stockT);

  // Positive controls: the job actually cut, and the event stream is non-empty —
  // an uncut job records nothing, and an empty replay trivially equals an empty
  // raster, which would make this test vacuous.
  expect(events.length).toBeGreaterThan(0);
  let minH = oneShot.stockT;
  for (let i = 0; i < oneShot.data.length; i++) {
    if (oneShot.data[i] < minH) minH = oneShot.data[i];
  }
  expect(minH).toBeLessThan(oneShot.stockT - 1e-6);

  // Recording must not change the raster, and replaying must reproduce it.
  expect(Array.from(recorded.data)).toEqual(Array.from(oneShot.data));
  expect(Array.from(replayed)).toEqual(Array.from(oneShot.data));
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
