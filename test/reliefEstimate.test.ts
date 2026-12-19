import { test, expect } from "vitest";
import { estimateOpSeconds, generateGCode } from "../src/cam/gcode";
import { estimateGCodeTime } from "../src/cam/timeEstimate";
import { reliefEstimateSeconds } from "../src/cam/reliefEstimate";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

let n = 0;
const solid = (gray: number): string => {
  const id = `img-re-${n++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 4,
    height: 4,
    data: btoa(String.fromCharCode(...new Array(16).fill(gray))),
  });
  return id;
};

const finishOp = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "f",
  name: "finish",
  type: "engrave",
  entityIds,
  side: "outside",
  toolType: "ball-nose",
  toolNumber: 1,
  diameter: 2,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  rasterLineInterval: 0.5,
  rasterDotPitch: 0.5,
  ...over,
});

const roughOp = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "r",
  name: "rough",
  type: "relief-rough",
  entityIds,
  side: "outside",
  toolType: "end-mill",
  toolNumber: 1,
  diameter: 4,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.5, // pitch = 2mm
  finishAllowance: 0.5,
  ...over,
});

function reliefDoc(): { doc: CADDocument; img: RasterImageEntity } {
  const bufferId = solid(0);
  const doc = new CADDocument({ width: 60, height: 60 });
  doc.stockThickness = 10;
  const img = doc.add(new RasterImageEntity(bufferId, { x: 10, y: 10 }, 20, 20, 0));
  return { doc, img };
}

test("reliefEstimateSeconds: a finish relief is rows × width × passes ÷ feed", () => {
  const { doc, img } = reliefDoc();
  // rows = 20 / 0.5 = 40; length = 40 × 20 × 1 pass = 800mm; 800 / 1500 · 60 = 32s.
  expect(reliefEstimateSeconds(finishOp([img.id]), doc)).toBeCloseTo(32, 6);
});

test("reliefEstimateSeconds: a rough pass uses its coarse stepover pitch", () => {
  const { doc, img } = reliefDoc();
  // pitch = 0.5 × 4 = 2mm → rows = 10; 1 pass; 10 × 20 = 200mm → 8s.
  expect(reliefEstimateSeconds(roughOp([img.id]), doc)).toBeCloseTo(8, 6);
});

test("reliefEstimateSeconds: a non-relief op is null (caller falls back to G-code)", () => {
  const doc = new CADDocument({ width: 60, height: 60 });
  expect(reliefEstimateSeconds(finishOp([]), doc)).toBeNull();
});

test("estimateOpSeconds: a small relief is timed from its program, not this formula (#400)", () => {
  // The formula is the card's fallback only past RELIEF_CARD_PROGRAM_BUDGET_MM;
  // test/reliefEstimateVsProgram.test.ts drives both sides of that budget.
  const { doc, img } = reliefDoc();
  const op = finishOp([img.id]);
  const est = estimateOpSeconds(op, doc);
  expect(est).toBeCloseTo(estimateGCodeTime(generateGCode([op], doc)).seconds, 6);
  expect(est).not.toBe(reliefEstimateSeconds(op, doc));
  expect(est).toBeGreaterThan(0);
});
