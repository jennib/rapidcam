// @vitest-environment happy-dom
/**
 * The two-sided setup dialog: its lengths are in the project's unit (0.25 typed for a
 * quarter-inch pin was stored as 0.25 mm), and opening it to look and pressing Save moves
 * no pin.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { closeAllModals } from "../src/ui/modal";
import { CADDocument, type FlipSettings } from "../src/model/document";
import { openFlipDialog } from "../src/ui/flipDialog";
import type { FlipPreview } from "../src/view/overlay";

beforeEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

function open(doc: CADDocument) {
  const shown: (FlipPreview | null)[] = [];
  openFlipDialog({ doc, onPreview: (p) => shown.push(p), onDone: () => {} });
  const field = (label: string) => {
    const row = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes(label));
    const input = row?.querySelector("input");
    if (!input) throw new Error(`no field "${label}"`);
    return input;
  };
  const type = (label: string, value: string) => {
    const i = field(label);
    i.value = value;
    i.dispatchEvent(new Event("input"));
  };
  const save = () => document.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
  return { field, type, save, shown };
}

/** A 200 × 120 blank standing in the middle of a bigger sheet, and pins of the user's own. */
function twoSided(unit: "mm" | "in", pins: FlipSettings["pins"]): CADDocument {
  const doc = new CADDocument({ width: 400, height: 320 }, unit);
  doc.stockRect = { x: 100, y: 100, width: 200, height: 120 };
  doc.flip = { axis: "h", registration: "pins", pinDiameter: 6.35, pinDepth: 5, pins };
  return doc;
}
const MINE = [
  { x: 200, y: 130 },
  { x: 200, y: 190 },
];

describe("in an inch project", () => {
  test("the fields show inches and take inches", () => {
    const doc = twoSided("in", MINE);
    const { field, type, save } = open(doc);
    expect(field("Pin diameter").value).toBe("0.25");
    type("Pin diameter", "0.5");
    type("Pin depth into spoilboard", "1/4");
    type("Pin inset from edge", "1");
    save();
    expect(doc.flip!.pinDiameter).toBeCloseTo(12.7, 6);
    expect(doc.flip!.pinDepth).toBeCloseTo(6.35, 6);
    expect(doc.flip!.pins.map((p) => p.y)).toEqual([125.4, 194.6]);
  });

  test("a field left alone keeps its size to the last digit", () => {
    const doc = twoSided("in", MINE);
    open(doc).save();
    expect(doc.flip!.pinDepth).toBe(5);
  });
});

describe("pins that are already placed", () => {
  test("stay where they are when only something else is changed", () => {
    const doc = twoSided("mm", MINE);
    const { field, type, save, shown } = open(doc);
    expect(Number(field("Pin inset from edge").value), "measured from the blank").toBe(30);
    type("Pin diameter", "8");
    save();
    expect(doc.flip!.pinDiameter).toBe(8);
    expect(doc.flip!.pins).toEqual(MINE);
    // The line it is turned over about is the blank's middle, not the sheet's.
    expect(shown[0]!.axis).toEqual({ a: { x: 200, y: 100 }, b: { x: 200, y: 220 } });
  });

  test("so do four of them, in pairs across the middle", () => {
    const four = [120, 280].flatMap((x) => [130, 190].map((y) => ({ x, y })));
    const doc = twoSided("mm", four);
    open(doc).save();
    expect(doc.flip!.pins).toEqual(four);
  });

  test("move when the inset is changed", () => {
    const doc = twoSided("mm", MINE);
    const { type, save } = open(doc);
    type("Pin inset from edge", "20");
    save();
    expect(doc.flip!.pins).toEqual([
      { x: 200, y: 120 },
      { x: 200, y: 200 },
    ]);
  });

  test("are placed again when the stock has moved from under them", () => {
    const doc = twoSided("mm", MINE);
    doc.stockRect = { x: 0, y: 100, width: 200, height: 120 };
    open(doc).save();
    expect(doc.flip!.pins.map((p) => p.x)).toEqual([100, 100]);
  });
});
