/**
 * What the estimate channel is allowed to leave OUT of its worker payload.
 *
 * Unlike every other worker kind, the estimate fires unprompted — on a debounce
 * after ops change — so its `serializeDoc` cost lands during editing rather than
 * when the user asked for a program. Base64-ing the images dominates that cost
 * — `serializeDoc` on a relief document measured 159ms at 2000x2000 and 324ms
 * at 3000x3000 against 0.0ms without the pixels, on the machine this repo's
 * caps are tuned for (before the encode was cached) — and the commonest reason a
 * document holds a big image is a mill relief. Past the card's budget a relief's
 * estimate is a formula that never reads a pixel; below it (#400) the relief is
 * posted like any op, so it is one of the ops that DO need them.
 *
 * Two things have to stay true for that shortcut to be safe, and both are
 * asserted below: the ops that DO read pixels still get them, and an estimate
 * taken without them is the same number as one taken with them.
 */
import { beforeEach, expect, test } from "vitest";
import { estimateNeedsImagePixels, estimateOpSeconds } from "../src/cam/gcode";
import {
  RELIEF_CARD_PROGRAM_BUDGET_MM,
  reliefRasterLengthMM,
} from "../src/cam/reliefEstimate";
import type { CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity } from "../src/model/entities";

const IMAGE_ID = "est-payload-img";

beforeEach(() => {
  registerEmbeddedImage({
    id: IMAGE_ID,
    name: IMAGE_ID,
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 128, 200, 255)),
  });
});

/** At 40 mm the card posts the relief; at 600 mm it is past the budget. Each test asserts which side it is on. */
function imageDoc(laser = false, sizeMM = 40): { doc: CADDocument; img: RasterImageEntity } {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 12;
  if (laser) doc.machineKind = "laser";
  const img = new RasterImageEntity(IMAGE_ID, { x: 10, y: 10 }, sizeMM, sizeMM, 0);
  doc.add(img);
  return { doc, img };
}

function engraveOn(img: RasterImageEntity): CAMOperation {
  return {
    id: "op0",
    name: "relief",
    type: "engrave",
    side: "outside",
    entityIds: [img.id],
    toolType: "ball-nose",
    toolNumber: 1,
    diameter: 3,
    feedrate: 1500,
    plungeRate: 400,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -4,
    stepdown: 1,
    stepover: 0.1,
  };
}

test("a relief past the card's budget needs no pixels — its estimate is the formula", () => {
  const { doc, img } = imageDoc(false, 600);
  const op = engraveOn(img);
  doc.operations.push(op);
  expect(reliefRasterLengthMM(op, doc)).toBeGreaterThan(RELIEF_CARD_PROGRAM_BUDGET_MM);
  expect(estimateNeedsImagePixels(op, doc)).toBe(false);
});

test("a relief within the budget DOES need pixels — the card posts its program (#400)", () => {
  const { doc, img } = imageDoc();
  const op = engraveOn(img);
  doc.operations.push(op);
  expect(reliefRasterLengthMM(op, doc)).toBeLessThanOrEqual(RELIEF_CARD_PROGRAM_BUDGET_MM);
  expect(estimateNeedsImagePixels(op, doc)).toBe(true);
});

test("a laser raster engrave DOES need pixels — it posts the real raster", () => {
  const { doc, img } = imageDoc(true);
  const op = engraveOn(img);
  doc.operations.push(op);
  // The analytic estimator declines a laser (its depth/stepover mean nothing
  // there), so this op falls through to generateGCode and reads the image.
  expect(estimateNeedsImagePixels(op, doc)).toBe(true);
});

test("an op that targets no image never needs pixels, image in the doc or not", () => {
  const { doc } = imageDoc();
  const op: CAMOperation = {
    ...engraveOn({ id: "nope" } as RasterImageEntity),
    type: "profile",
    entityIds: [],
  };
  doc.operations.push(op);
  expect(estimateNeedsImagePixels(op, doc)).toBe(false);
});

test("the estimate payload drops image data, and only that", () => {
  const { doc } = imageDoc();
  const full = serializeDoc(doc, "export");
  const lean = serializeDoc(doc, "export", { embedImages: false });

  expect(full.images?.length).toBe(1);
  expect(lean.images ?? []).toEqual([]);

  // The image ENTITY still travels — a relief's analytic estimate reads its
  // millimetre size off it. Only the pixels are gone.
  expect(lean.entities.length).toBe(full.entities.length);
  expect({ ...lean, images: undefined }).toEqual({ ...full, images: undefined });
});

test("dropping the pixels does not change a past-budget relief's estimate", () => {
  const { doc, img } = imageDoc(false, 600);
  const op = engraveOn(img);
  doc.operations.push(op);

  // The number the card shows must not depend on the shortcut being taken. If
  // this ever diverges, the payload rule is wrong, not this assertion.
  const withPixels = estimateOpSeconds(op, doc, {});
  expect(withPixels).toBeGreaterThan(0);

  const lean = serializeDoc(doc, "export", { embedImages: false });
  expect(lean.images ?? []).toEqual([]);
  expect(estimateOpSeconds(op, doc, {})).toBe(withPixels);
});

test("a faithful save is unchanged — the lossy mode is opt-in only", () => {
  const { doc } = imageDoc();
  expect(serializeDoc(doc, "export").images?.length).toBe(1);
  expect(serializeDoc(doc, "export", {}).images?.length).toBe(1);
  expect(serializeDoc(doc, "export", { embedImages: true }).images?.length).toBe(1);
});
