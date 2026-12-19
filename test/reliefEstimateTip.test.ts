// @vitest-environment happy-dom
/**
 * The op card's time tooltip says what the number IS.
 *
 * A mill relief too big to post on every edit gets a card time of raster length ÷
 * feed, which never reads the image, so it can be off by 2× either way
 * (test/reliefEstimateVsProgram.test.ts measures it). The tooltip for exactly
 * those cards says so. Every other card keeps the generic one — a smaller relief
 * included, since #400 times it from its real program. Both halves are asserted, because the failure that matters here is
 * quiet: a relief card captioned like a measurement, or a profile card captioned
 * as a guess it is not.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { RELIEF_CARD_PROGRAM_BUDGET_MM, reliefRasterLengthMM } from "../src/cam/reliefEstimate";
import type { CAMOperation } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { t } from "../src/i18n";
import { applyFile, type RcamFile } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { RasterImageEntity, RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

const GENERIC = () => t("opItem.estimateTip");
const RELIEF = () => t("opItem.estimateTipRelief");

function opBase(over: Partial<CAMOperation>): CAMOperation {
  return {
    id: "op0",
    name: "op 0",
    type: "profile",
    side: "outside",
    entityIds: [],
    toolType: "ball-nose",
    toolNumber: 1,
    diameter: 3,
    feedrate: 1500,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 1,
    stepover: 0.4,
    ...over,
  };
}

function mount(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  return host;
}

/** The time slots on every card, whichever shape the card takes. */
const titles = (host: HTMLElement): string[] =>
  [...host.querySelectorAll<HTMLElement>(".tp-op-time, .tp-op-group-est")].map((e) => e.title);

/** At 40 mm the card posts the relief; at 600 mm it is past the budget. */
function imageDoc(laser = false, sizeMM = 40): { doc: CADDocument; img: RasterImageEntity } {
  registerEmbeddedImage({
    id: "tip-img",
    name: "tip-img",
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 128, 200, 255)),
  });
  const doc = new CADDocument({ width: 700, height: 700 });
  doc.stockThickness = 10;
  if (laser) doc.machineKind = "laser";
  const img = doc.add(new RasterImageEntity("tip-img", { x: 10, y: 10 }, sizeMM, sizeMM, 0));
  return { doc, img };
}

test("the two tooltips are different, real strings", () => {
  expect(RELIEF()).not.toBe(GENERIC());
  expect(RELIEF()).not.toBe("opItem.estimateTipRelief"); // a missing key reads back as itself
});

test("a relief finish card past the budget carries the relief tooltip", () => {
  const { doc, img } = imageDoc(false, 600);
  const op = opBase({ type: "engrave", entityIds: [img.id] });
  doc.operations.push(op);
  expect(reliefRasterLengthMM(op, doc)).toBeGreaterThan(RELIEF_CARD_PROGRAM_BUDGET_MM);
  expect(titles(mount(doc))).toEqual([RELIEF()]);
});

test("a relief within the budget is timed from its program, so it is not captioned a guess", () => {
  const { doc, img } = imageDoc();
  const op = opBase({ type: "engrave", entityIds: [img.id] });
  doc.operations.push(op);
  expect(reliefRasterLengthMM(op, doc)).toBeLessThanOrEqual(RELIEF_CARD_PROGRAM_BUDGET_MM);
  expect(titles(mount(doc))).toEqual([GENERIC()]);
});

test("neither row of the medallion's rough + finish group is captioned a guess any more", () => {
  // Both were RELIEF until #400: the finish card read 2500 s against a 5012 s program.
  const file = JSON.parse(readFileSync("examples/relief-medallion.rcam", "utf8")) as RcamFile;
  const doc = new CADDocument({ width: 10, height: 10 });
  applyFile(doc, file);
  expect(titles(mount(doc))).toEqual([GENERIC(), GENERIC()]);
});

test("a profile card keeps the generic tooltip", () => {
  const doc = new CADDocument({ width: 300, height: 200 });
  doc.stockThickness = 10;
  const rect = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 60 }));
  doc.operations.push(opBase({ entityIds: [rect.id], toolType: "end-mill", depth: -3 }));
  expect(titles(mount(doc))).toEqual([GENERIC()]);
});

test("a laser raster engrave keeps the generic tooltip — its time is the real program's", () => {
  // The analytic estimator declines a laser (see reliefRasterLengthMM), so this
  // card is timed by posting the program and must not be captioned as a guess.
  const { doc, img } = imageDoc(true);
  doc.operations.push(opBase({ type: "engrave", entityIds: [img.id] }));
  expect(titles(mount(doc))).toEqual([GENERIC()]);
});
