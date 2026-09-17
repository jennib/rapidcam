/**
 * The relief carve region: a boundary clips the raster to inside a drawn loop,
 * and (for a photograph) blank/white cells are skipped instead of air-cut.
 *
 * The boundary resolves to the SAME mask in the G-code emitter and the 3-D
 * preview (`reliefBoundary.ts`), so a preview that disagrees with the program is
 * a thing that cannot be expressed — the `reliefSpacing`/`reliefEncoding` shape.
 */
import { test, expect } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { clipReliefField } from "../src/cam/reliefBoundary";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import type { CAMOperation } from "../src/cam/types";

let n = 0;
const solid = (gray: number): string => {
  const id = `img-rb-${n++}`;
  registerEmbeddedImage({
    id,
    name: id,
    width: 4,
    height: 4,
    data: btoa(String.fromCharCode(...new Array(16).fill(gray))),
  });
  return id;
};

const reliefOp = (entityIds: string[], over: Partial<CAMOperation> = {}): CAMOperation => ({
  id: "f",
  name: "finish",
  type: "engrave",
  entityIds,
  side: "outside",
  toolType: "ball-nose",
  toolNumber: 1,
  diameter: 1,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.4,
  rasterLineInterval: 1,
  rasterDotPitch: 1,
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
  diameter: 2,
  feedrate: 1500,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  depth: -3,
  stepdown: 3,
  stepover: 0.5, // pitch = 1mm → 4×4 coarse cells on the 4×4mm image
  finishAllowance: 0.5,
  ...over,
});

/** A fully-black 4×4mm image at (10,10) with a boundary rectangle over its left half. */
function docWithBoundary(): { doc: CADDocument; imgId: string; rectId: string } {
  const bufferId = solid(0);
  const doc = new CADDocument({ width: 60, height: 60 });
  doc.stockThickness = 10;
  const img = doc.add(new RasterImageEntity(bufferId, { x: 10, y: 10 }, 4, 4, 0));
  const rect = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 12, y: 14 }));
  return { doc, imgId: img.id, rectId: rect.id };
}

/** X coordinates of cutting feed moves (Z below the surface). */
const cutXs = (g: string): number[] =>
  [...g.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+) Z(-?[\d.]+)/g)]
    .filter((m) => +m[3] < -1e-6)
    .map((m) => +m[1]);

/** X coordinates of any G1 feed move (the roughing pass flat-cuts without a Z). */
const feedXs = (g: string): number[] =>
  [...g.matchAll(/G1 X(-?[\d.]+) Y(-?[\d.]+)/g)].map((m) => +m[1]);

/** Number of height-field cells driven below the stock top. */
const carved = (hm: { data: Float32Array; stockT: number }): number =>
  hm.data.reduce((a, v) => a + (v < hm.stockT - 1e-6 ? 1 : 0), 0);

test("relief boundary: an empty boundary leaves the program byte-identical", () => {
  const { doc, imgId } = docWithBoundary();
  const base = generateGCode([reliefOp([imgId])], doc);
  const empty = generateGCode([reliefOp([imgId], { reliefBoundaryIds: [] })], doc);
  expect(empty).toBe(base);
});

test("clipReliefField: cells outside the boundary become level 0, exactly", () => {
  const { doc, imgId, rectId } = docWithBoundary();
  const ent = doc.entities.find((e) => e.id === imgId) as RasterImageEntity;
  // A 4×4 all-cut field at 1mm pitch; the boundary spans local x 0..2 (left half).
  const field = {
    cols: 4,
    colPitch: 1,
    rowPitch: 1,
    levelStep: 1 / 255,
    rows: [0, 1, 2, 3].map((y) => ({ y: y + 0.5, levels: new Float32Array([1, 1, 1, 1]) })),
  };
  const clipped = clipReliefField(
    field,
    reliefOp([imgId], { reliefBoundaryIds: [rectId] }),
    doc,
    ent,
  );
  for (const row of clipped.rows) expect(Array.from(row.levels)).toEqual([1, 1, 0, 0]);
});

test("relief boundary: the finish raster is clipped to inside the loop", () => {
  const { doc, imgId, rectId } = docWithBoundary();
  const xs = cutXs(generateGCode([reliefOp([imgId], { reliefBoundaryIds: [rectId] })], doc));
  expect(xs.length).toBeGreaterThan(0);
  // The boundary spans image-local x 0..2 (world 10..12): only cells c=0,1 cut.
  for (const x of xs) expect(x).toBeLessThan(12);
  expect(xs.some((x) => x < 12)).toBe(true);
});

test("relief boundary: a positive offset widens the carved region", () => {
  const { doc, imgId, rectId } = docWithBoundary();
  // Offset +2 expands the loop to x 10..14 → the whole image is inside again.
  const xs = cutXs(
    generateGCode(
      [reliefOp([imgId], { reliefBoundaryIds: [rectId], reliefBoundaryOffset: 2 })],
      doc,
    ),
  );
  expect(xs.some((x) => x > 12)).toBe(true);
});

test("relief boundary: the roughing raster is clipped too", () => {
  const { doc, imgId, rectId } = docWithBoundary();
  const xs = feedXs(generateGCode([roughOp([imgId], { reliefBoundaryIds: [rectId] })], doc));
  expect(xs.length).toBeGreaterThan(0);
  for (const x of xs) expect(x).toBeLessThan(12);
});

test("relief boundary: the 3-D preview clips the same region", () => {
  const { doc, imgId, rectId } = docWithBoundary();
  const clipped = rasterizeStock([reliefOp([imgId], { reliefBoundaryIds: [rectId] })], doc);
  const whole = rasterizeStock([reliefOp([imgId])], doc);
  expect(carved(clipped)).toBeGreaterThan(0);
  expect(carved(clipped)).toBeLessThan(carved(whole));
});

test("relief blank skip: white background rows produce no surface trace", () => {
  // Top row [black, white]; bottom row all white — see reliefGcode.test.ts.
  const bufferId = `img-rb-blank-${n++}`;
  registerEmbeddedImage({
    id: bufferId,
    name: bufferId,
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 255, 255, 255)),
  });
  const doc = new CADDocument({ width: 40, height: 40 });
  const img = doc.add(new RasterImageEntity(bufferId, { x: 10, y: 20 }, 4, 4, 0));
  const g = generateGCode(
    [reliefOp([img.id], { diameter: 1, rasterLineInterval: 2, rasterDotPitch: 2 })],
    doc,
  );
  const xs = cutXs(g);
  expect(xs.length).toBe(1); // the single black pixel, no white trace
});
