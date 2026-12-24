/**
 * Inserted parts land on the stock (generators/placeOnStock.ts).
 *
 * The finger box draws its walls in a column. On a 600 × 400 board with room to
 * spare that column ran off the top and the bottom, and pre-flight called the
 * parts the app had just placed an error (benchmark F3).
 */
import { describe, expect, test } from "vitest";
import {
  type GeneratorResult,
  GENERATORS,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators/index";
import { layoutParts } from "../src/generators/keepPlacement";
import { EDGE_GAP, findSpot, PART_GAP } from "../src/generators/placeOnStock";
import { CADDocument, stockBox } from "../src/model/document";
import type { Bounds, Entity } from "../src/model/entities";

/** Benchmark job 1: 200 × 150 × 100 in 17.6 mm ply. */
const JOB1 = { length: 200, width: 150, height: 100, thickness: 17.6, fingerWidth: 25 };

/** A blank that does not start at the sheet's corner, so a sheet datum shows. */
function board(width: number, height: number, x = 50, y = 70): CADDocument {
  const doc = new CADDocument({ width: width + 200, height: height + 100 });
  doc.stockRect = { x, y, width, height };
  doc.stockThickness = 17.6;
  return doc;
}

const entitiesOf = (doc: CADDocument, r: GeneratorResult): Entity[] =>
  r.group.entityIds.map((id) => doc.entities.find((e) => e.id === id)!);

/** Each part's box: its outline's, since everything else is drawn inside it. */
function partBoxes(doc: CADDocument, r: GeneratorResult): Bounds[] {
  const ents = entitiesOf(doc, r);
  return layoutParts(ents).map((p) => ents[p.outline].bounds());
}

function expectOnStock(doc: CADDocument, boxes: Bounds[], margin = EDGE_GAP): void {
  const s = stockBox(doc);
  for (const b of boxes) {
    expect(b.min.x).toBeGreaterThanOrEqual(s.x + margin - 1e-6);
    expect(b.min.y).toBeGreaterThanOrEqual(s.y + margin - 1e-6);
    expect(b.max.x).toBeLessThanOrEqual(s.x + s.width - margin + 1e-6);
    expect(b.max.y).toBeLessThanOrEqual(s.y + s.height - margin + 1e-6);
  }
}

function expectApart(boxes: Bounds[]): void {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const dx = Math.max(a.min.x - b.max.x, b.min.x - a.max.x);
      const dy = Math.max(a.min.y - b.max.y, b.min.y - a.max.y);
      expect(Math.max(dx, dy), `parts ${i} and ${j}`).toBeGreaterThanOrEqual(PART_GAP - 1e-6);
    }
  }
}

describe("an insert lands on the stock", () => {
  test("job 1's box goes on a 600 × 400 board, each part whole and apart", () => {
    const doc = board(600, 400);
    const r = runGenerator(doc, GENERATORS["finger-box"], JOB1);
    const boxes = partBoxes(doc, r);
    expect(r.fits).toBe(true);
    expect(boxes).toHaveLength(5);
    expectOnStock(doc, boxes);
    expectApart(boxes);
  });

  test("a part's grooves go with it", () => {
    const doc = board(600, 400);
    const r = runGenerator(doc, GENERATORS["finger-box"], JOB1);
    const at = (key: string) => doc.entities.find((e) => e.id === r.feature.keyIds![key])!.bounds();
    for (const side of ["front", "back", "left", "right"]) {
      const wall = at(`${side}-wall`);
      const groove = at(`groove-${side}`);
      // t in from the corner and t up from the edge, as the generator draws it.
      expect(groove.min.x - wall.min.x, side).toBeCloseTo(17.6, 6);
      expect(groove.min.y - wall.min.y, side).toBeCloseTo(17.6, 6);
    }
  });

  test("a layout that fits as drawn stays as drawn, centred on the stock", () => {
    const doc = board(900, 900);
    const r = runGenerator(doc, GENERATORS["finger-box"], {});
    const b = partBoxes(doc, r);
    const lo = { x: Math.min(...b.map((q) => q.min.x)), y: Math.min(...b.map((q) => q.min.y)) };
    const hi = { x: Math.max(...b.map((q) => q.max.x)), y: Math.max(...b.map((q) => q.max.y)) };
    expect((lo.x + hi.x) / 2).toBeCloseTo(50 + 450, 6);
    expect((lo.y + hi.y) / 2).toBeCloseTo(70 + 450, 6);
    // Every wall still in the generator's one column.
    const left = b.map((q) => q.min.x).sort((p, q) => p - q);
    expect(left[3]).toBeCloseTo(left[0], 6);
  });

  test("parts go round what is already on the board", () => {
    const doc = board(900, 500);
    const first = runGenerator(doc, GENERATORS["finger-box"], JOB1);
    const second = runGenerator(doc, GENERATORS["finger-box"], {
      length: 90,
      width: 70,
      height: 60,
      thickness: 6,
      fingerWidth: 12,
    });
    expect(second.fits).toBe(true);
    const boxes = [...partBoxes(doc, first), ...partBoxes(doc, second)];
    expectOnStock(doc, boxes);
    // Clear of each other; both were laid out with the full gap within themselves.
    expectApart(partBoxes(doc, second));
    for (const a of partBoxes(doc, first))
      for (const c of partBoxes(doc, second))
        expect(a.min.x < c.max.x && a.max.x > c.min.x && a.min.y < c.max.y && a.max.y > c.min.y).toBe(false);
  });

  test("no room: laid out as drawn, and says it does not fit", () => {
    const doc = board(300, 200);
    const r = runGenerator(doc, GENERATORS["finger-box"], JOB1);
    expect(r.fits).toBe(false);
    const xs = partBoxes(doc, r).map((b) => b.min.x);
    expect(Math.min(...xs)).toBeCloseTo(xs[0], 6);
  });

  test("a clamp still goes on the blank's edge, not into a free spot", () => {
    const doc = board(600, 400);
    const r = runGenerator(doc, GENERATORS.clamp, {});
    expect(r.feature.offset).toEqual({ x: 0, y: 0 });
    const b = entitiesOf(doc, r)[0].bounds();
    expect(b.min.x).toBeLessThan(50);
    expect(b.max.x).toBeGreaterThan(50);
  });
});

describe("a rebuild of an arranged insert", () => {
  const boxOn = () => {
    const doc = board(700, 500);
    const r = runGenerator(doc, GENERATORS["finger-box"], JOB1, { paramExprs: { thickness: "stock" } });
    return { doc, r };
  };

  // Thinner is the one that bites: the bottom is what the walls leave, so it grows.
  test.each([25, 9])("parts nobody has moved are arranged again for a %i mm board", (thickness) => {
    const { doc, r } = boxOn();
    doc.stockThickness = thickness;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    expectOnStock(doc, partBoxes(doc, r));
    expectApart(partBoxes(doc, r));
    expect(doc.outgrownParts).toEqual([]);
  });

  test("one part moved: the rest are kept where they are too", () => {
    const { doc, r } = boxOn();
    const at = (key: string) => doc.entities.find((e) => e.id === r.feature.keyIds![key])!;
    at("bottom").translate({ x: 7, y: 11 });
    const before = ["front-wall", "left-wall", "bottom"].map((k) => at(k).bounds().min);
    regenerateFeature(doc, r.feature.id, { fingerWidth: 34 });
    const after = ["front-wall", "left-wall", "bottom"].map((k) => at(k).bounds().min);
    after.forEach((p, i) => {
      expect(p.x).toBeCloseTo(before[i].x, 6);
      expect(p.y).toBeCloseTo(before[i].y, 6);
    });
  });

  test("a part that is new since the parts were moved finds a free place", () => {
    const doc = board(1500, 1000);
    const shelf = { height: 500, depth: 200, shelfWidth: 300, shelfCount: 1 };
    const r = runGenerator(doc, GENERATORS["cabinet-shelf"], shelf);
    const at = (key: string) => doc.entities.find((e) => e.id === r.feature.keyIds![key])!;
    // Put a side where the generator would draw the extra shelf.
    at("side-left").translate({ x: 40, y: 0 });
    for (const k of Object.keys(r.feature.keyIds!)) if (k.startsWith("dado-left")) at(k).translate({ x: 40, y: 0 });
    const again = regenerateFeature(doc, r.feature.id, { shelfCount: 3 })!;
    const boxes = partBoxes(doc, again);
    expect(boxes).toHaveLength(7);
    expectOnStock(doc, boxes, 0);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const over = a.min.x < b.max.x && a.max.x > b.min.x && a.min.y < b.max.y && a.max.y > b.min.y;
        expect(over, `${i} on ${j}`).toBe(false);
      }
  });
});

describe("a rebuild of an insert that went on as drawn", () => {
  /** Two boards one way, three the other: 238 high in one column, on a board 400 high. */
  const DIVIDER = { length: 330, width: 210, height: 70, lengthwise: 2, crosswise: 3, thickness: 9 };
  const at = (doc: CADDocument, r: GeneratorResult, key: string) =>
    doc.entities.find((e) => e.id === r.feature.keyIds![key])!.bounds().min;

  // On 400 it would hang over the end by 3; on 410 it stops 2 from it, so its cut would.
  test.each([400, 410])("one more board, too near the end of a stock %i high as drawn, makes room for itself", (high) => {
    const doc = board(900, high);
    const r = runGenerator(doc, GENERATORS["cross-lap"], DIVIDER);
    regenerateFeature(doc, r.feature.id, { crosswise: 4 });
    const boxes = partBoxes(doc, r);
    expect(boxes).toHaveLength(6);
    expectOnStock(doc, boxes);
    expectApart(boxes);
    expect(doc.outgrownParts).toEqual([]);
  });

  test("no room for it at all: said, so that Nest is offered", () => {
    const doc = board(600, 260);
    const r = runGenerator(doc, GENERATORS["cross-lap"], DIVIDER);
    expect(r.fits).toBe(true);
    regenerateFeature(doc, r.feature.id, { crosswise: 8 });
    expect(doc.outgrownParts).toHaveLength(10);
  });

  test("one that never fitted stays put, and is not said again on every change", () => {
    const doc = board(300, 200);
    const r = runGenerator(doc, GENERATORS["cross-lap"], DIVIDER);
    expect(r.fits).toBe(false);
    const was = at(doc, r, "lengthwise-0");
    regenerateFeature(doc, r.feature.id, { jointClearance: 0.2 });
    expect(at(doc, r, "lengthwise-0")).toEqual(was);
    expect(doc.outgrownParts).toEqual([]);
  });

  test("one that still fits, or that someone moved, leaves the others where they are", () => {
    const doc = board(900, 500);
    const r = runGenerator(doc, GENERATORS["cross-lap"], DIVIDER);
    const was = at(doc, r, "lengthwise-0");
    regenerateFeature(doc, r.feature.id, { crosswise: 4 });
    expect(at(doc, r, "lengthwise-0")).toEqual(was);

    const small = board(900, 400);
    const m = runGenerator(small, GENERATORS["cross-lap"], DIVIDER);
    for (const e of entitiesOf(small, m)) e.translate({ x: 5, y: 0 });
    const moved = at(small, m, "lengthwise-0");
    regenerateFeature(small, m.feature.id, { crosswise: 4 });
    expect(at(small, m, "lengthwise-0").x).toBeCloseTo(moved.x, 6);
    expect(at(small, m, "lengthwise-0").y).toBeCloseTo(moved.y, 6);
  });
});

describe("findSpot", () => {
  const area: Bounds = { min: { x: 0, y: 0 }, max: { x: 100, y: 100 } };

  test("takes the lowest free place, then the leftmost", () => {
    expect(findSpot(20, 20, area, [])).toEqual({ x: EDGE_GAP, y: EDGE_GAP });
    const taken: Bounds[] = [{ min: { x: 8, y: 8 }, max: { x: 38, y: 58 } }];
    expect(findSpot(20, 20, area, taken)).toEqual({ x: 38 + PART_GAP, y: EDGE_GAP });
    // Too wide for beside it, so above.
    expect(findSpot(60, 20, area, taken)).toEqual({ x: EDGE_GAP, y: 58 + PART_GAP });
  });

  test("null when it does not go", () => {
    expect(findSpot(85, 20, area, [])).toBeNull();
    expect(findSpot(84, 84, area, [])).not.toBeNull();
  });
});
