/**
 * A part the nest can't place does not stay under the ones it did.
 *
 * v3 benchmark job 6: with "Keep grain direction" on, two panels could not go on
 * the sheet and stayed where they were drawn, beneath the parts nested over
 * them. The message says to untick grain lock, and nesting again then found
 * three parts where there were five, because two overlapping outlines read as
 * one part with something inside it. It stacked them for good.
 */
import { describe, expect, it } from "vitest";
import { applyNest, nestItemsOf, scanParts, type SheetLayout } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { setNestSheets, sheetDocument } from "../src/cam/nest/nestSheets";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, RectEntity } from "../src/model/entities";
import { solve } from "../src/solver/solver";

const layout: SheetLayout = { origin: { x: 0, y: 0 }, sheetW: 1219, sheetH: 610, gap: 50 };

/** Two upright 250 × 900 sides with a hole each, and three 700 × 250 shelves, side by side. */
function cabinet() {
  const doc = new CADDocument({ width: 1219, height: 610 });
  const rect = (x: number, y: number, w: number, h: number) =>
    doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  const sides = [rect(10, 10, 250, 900), rect(270, 10, 250, 900)];
  const holes = sides.map((s) => doc.add(new CircleEntity({ x: s.bounds().min.x + 125, y: 100 }, 10)));
  const shelves = [rect(530, 10, 700, 250), rect(530, 270, 700, 250), rect(530, 530, 700, 250)];
  return { doc, sides, holes, shelves };
}

function nest(doc: CADDocument, rotations: number[]) {
  const scan = scanParts(doc);
  const opts = { sheetW: 1219, sheetH: 610, spacing: 6, margin: 10, rotations };
  const res = nestParts(nestItemsOf(scan, doc), opts);
  const report = applyNest(doc, scan, res.placements, layout);
  setNestSheets(doc, layout, res.sheets);
  solve(doc);
  return { scan, res, report };
}

const live = (doc: CADDocument, e: Entity) => doc.entities.find((x) => x.id === e.id)!.bounds();
const overlap = (a: ReturnType<typeof live>, b: ReturnType<typeof live>) =>
  a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y;

function clashes(doc: CADDocument, parts: Entity[]): number {
  let n = 0;
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++)
      if (overlap(live(doc, parts[i]), live(doc, parts[j]))) n++;
  return n;
}

describe("parts the nest leaves off", () => {
  it("nesting again without grain lock finds every part, and stacks none", () => {
    const { doc, sides, shelves } = cabinet();
    const first = nest(doc, [0, 180]);
    expect(first.res.tooBig).toHaveLength(2); // control: grain lock did refuse the sides
    expect(clashes(doc, [...sides, ...shelves])).toBe(0);

    const second = nest(doc, [0, 90, 180, 270]);
    expect(second.scan.parts).toHaveLength(5);
    expect(second.res.placements).toHaveLength(5);
    expect(clashes(doc, [...sides, ...shelves])).toBe(0);
  });

  it("are off every sheet, holes and all, so no sheet's program cuts them", () => {
    const { doc, sides, holes } = cabinet();
    const { res } = nest(doc, [0, 180]);
    for (let k = 0; k < Math.max(1, res.sheets); k++) {
      const ids = new Set(sheetDocument(doc, k).entities.map((e) => e.id));
      for (const e of [...sides, ...holes]) expect(ids.has(e.id)).toBe(false);
    }
    sides.forEach((s, i) => {
      const b = live(doc, s);
      const h = live(doc, holes[i]);
      expect(b.max.y - b.min.y).toBeCloseTo(900, 6); // not turned: that is what was forbidden
      expect(h.min.x - b.min.x).toBeCloseTo(115, 6);
      expect(h.min.x).toBeGreaterThan(b.min.x);
      expect(h.max.y).toBeLessThan(b.max.y);
    });
  });

  it("one already clear of the sheets stays exactly where it is", () => {
    const { doc } = cabinet();
    const far = doc.add(new RectEntity({ x: 5000, y: 3000 }, { x: 8000, y: 5000 }));
    nest(doc, [0, 90, 180, 270]);
    expect(live(doc, far)).toEqual({ min: { x: 5000, y: 3000 }, max: { x: 8000, y: 5000 } });
  });
});
