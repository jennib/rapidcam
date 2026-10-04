// @vitest-environment happy-dom
/**
 * The op card's time tooltip says what the number IS.
 *
 * A mill relief's card time is raster length ÷ feed and never reads the image, so
 * it can be off by 2× either way (test/reliefEstimateVsProgram.test.ts measures
 * it). The tooltip for exactly those cards says so; every other card keeps the
 * generic one. Both halves are asserted, because the failure that matters here is
 * quiet: a relief card captioned like a measurement, or a profile card captioned
 * as a guess it is not.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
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

function imageDoc(laser = false): { doc: CADDocument; img: RasterImageEntity } {
  registerEmbeddedImage({
    id: "tip-img",
    name: "tip-img",
    width: 2,
    height: 2,
    data: btoa(String.fromCharCode(0, 128, 200, 255)),
  });
  const doc = new CADDocument({ width: 200, height: 200 });
  doc.stockThickness = 10;
  if (laser) doc.machineKind = "laser";
  const img = doc.add(new RasterImageEntity("tip-img", { x: 10, y: 10 }, 40, 40, 0));
  return { doc, img };
}

test("the two tooltips are different, real strings", () => {
  expect(RELIEF()).not.toBe(GENERIC());
  expect(RELIEF()).not.toBe("opItem.estimateTipRelief"); // a missing key reads back as itself
});

test("a lone relief finish card carries the relief tooltip", () => {
  const { doc, img } = imageDoc();
  doc.operations.push(opBase({ type: "engrave", entityIds: [img.id] }));
  expect(titles(mount(doc))).toEqual([RELIEF()]);
});

test("both rows of a rough + finish relief group carry it", () => {
  const file = JSON.parse(readFileSync("examples/relief-medallion.rcam", "utf8")) as RcamFile;
  const doc = new CADDocument({ width: 10, height: 10 });
  applyFile(doc, file);
  expect(titles(mount(doc))).toEqual([RELIEF(), RELIEF()]);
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
