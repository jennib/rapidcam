/**
 * A T-track slot runs out through the ends of the board.
 *
 * It used to be drawn exactly the board's length. A round bit cannot cut a
 * square corner, so the slot stopped short in both corners of both ends and the
 * square-ended track would not go in (found re-running benchmark job 4). The
 * slot is now drawn past the board, which three other parts of the app have to
 * understand: where the part goes, what its pieces are, and pre-flight.
 */
import { describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, edgeAllowances, lintGCode } from "../src/cam/lint";
import { applyNest, nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { GENERATORS, regenerateFeature, regenerateStaleFeatures, runGenerator } from "../src/generators/index";
import { layoutParts } from "../src/generators/keepPlacement";
import { CADDocument, stockBox } from "../src/model/document";
import { RectEntity } from "../src/model/entities";
import { upgradeFeatureParams } from "../src/model/featureUpgrade";
import { programMoves } from "./helpers/tabBridges";

const SLOT = 19.05;
const DEPTH = 9.5;
const gen = GENERATORS["spoilboard-grid"];

function board(width = 300, height = 200): CADDocument {
  const doc = new CADDocument({ width: 600, height: 500 });
  doc.stockRect = { x: 50, y: 60, width, height };
  doc.stockThickness = 18;
  return doc;
}

/** A table the size of the board with one track 30 mm in from an edge. */
function table(doc: CADDocument, params: Record<string, number> = {}) {
  const s = stockBox(doc);
  return runGenerator(
    doc,
    gen,
    {
      gridWidth: s.width,
      gridHeight: s.height,
      tSlotWidth: SLOT,
      tSlotDepth: DEPTH,
      tSlotLayout: 2,
      tSlotInset: 30,
      ...params,
    },
    { createOps: true },
  );
}
const slotOp = (doc: CADDocument) => doc.operations.find((o) => o.name.includes("T-track"))!;
const slotBox = (doc: CADDocument) => doc.entities.find((e) => slotOp(doc).entityIds.includes(e.id))!.bounds();

/** How far the nearest full-depth cut leaves the point uncut (mm; 0 when it is cleared). */
function leftAt(doc: CADDocument, p: { x: number; y: number }): number {
  const op = slotOp(doc);
  const moves = programMoves(doc, generateGCode([op], doc)).filter((m) => Math.abs(m.z + DEPTH) < 1e-3);
  expect(moves.length).toBeGreaterThan(0);
  let best = Number.POSITIVE_INFINITY;
  for (const { a, b } of moves) {
    const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2));
    best = Math.min(best, Math.hypot(p.x - a.x - k * (b.x - a.x), p.y - a.y - k * (b.y - a.y)));
  }
  return Math.max(0, best - op.diameter / 2);
}

describe("the slot is square to the board's ends", () => {
  for (const tSlotLayout of [2, 4]) {
    // The bit the generator asks for, and wider ones a shop may use instead.
    for (const diameter of [undefined, 9.525, 12.7]) {
      test(`layout ${tSlotLayout}, ${diameter ?? "its own"} bit: all four corners are cut`, () => {
        const doc = board();
        table(doc, { tSlotLayout });
        if (diameter) slotOp(doc).diameter = diameter;
        const s = stockBox(doc);
        const b = slotBox(doc);
        const xs = tSlotLayout === 2 ? [s.x, s.x + s.width] : [b.min.x, b.max.x];
        const ys = tSlotLayout === 2 ? [b.min.y, b.max.y] : [s.y, s.y + s.height];
        for (const x of xs) for (const y of ys) expect(leftAt(doc, { x, y }), `${x}, ${y}`).toBeLessThan(0.01);
      });
    }
  }

  test("told to stop at the edges it leaves the corners round, which is what this measures", () => {
    const doc = board();
    table(doc, { tSlotEnds: 0 });
    const s = stockBox(doc);
    expect(slotBox(doc).min.x).toBeCloseTo(s.x, 9);
    expect(leftAt(doc, { x: s.x, y: slotBox(doc).min.y })).toBeGreaterThan(0.5);
  });
});

describe("pre-flight and the overrun", () => {
  const offStock = (doc: CADDocument) =>
    lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).filter((f) => f.code === "out-of-bounds");

  test("a table with tracks has nothing to report", () => {
    for (const p of [{}, { tSlotLayout: 4 }, { tSlotLayout: 0, tSlotSpacing: 100 }] as Record<string, number>[]) {
      for (const diameter of [undefined, 3.175]) {
        const doc = board();
        table(doc, p);
        if (diameter) slotOp(doc).diameter = diameter;
        const found = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
        expect(found.map((f) => f.message)).toEqual([]);
      }
    }
  });

  // The outline is cut out here, and crosses the slot's ends: it was taken for
  // a neighbour the cut would machine away.
  test("nor has a table smaller than its board, whose outline is cut", () => {
    for (const tSlotLayout of [0, 1, 2, 3, 4, 5]) {
      const doc = board();
      table(doc, { gridWidth: 200, gridHeight: 120, tSlotLayout, tSlotSpacing: 60 });
      expect(doc.operations.map((o) => o.type), "control: the outline is cut").toContain("profile");
      expect(slotOp(doc).entityIds.length, "control: it has slots").toBeGreaterThan(0);
      const found = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
      expect(found.map((f) => f.message), `layout ${tSlotLayout}`).toEqual([]);
    }
  });

  test("a shape across the outline that is not such a slot is still an error", () => {
    const collides = (change: (doc: CADDocument, slot: RectEntity) => void) => {
      const doc = board();
      table(doc, { gridWidth: 200, gridHeight: 120 });
      const slot = doc.entities.find((e) => slotOp(doc).entityIds.includes(e.id)) as RectEntity;
      change(doc, slot);
      return lintGCode("", buildLintContext(doc)).some((f) => f.code === "profile-collision");
    };
    expect(collides(() => {})).toBe(false);
    // Nothing pockets it, so nothing says it is waste past the edge.
    expect(collides((doc) => (doc.operations = doc.operations.filter((o) => o.type === "profile")))).toBe(true);
    // Something else is cut from it as well.
    expect(
      collides((doc) => doc.operations.push({ ...slotOp(doc), id: "cut", name: "cut", type: "engrave" })),
    ).toBe(true);
    // Past one edge only, and past both by more than a square end needs.
    expect(collides((_, slot) => slot.translate({ x: 15, y: 0 }))).toBe(true);
    expect(
      collides((doc, slot) => {
        const b = slot.bounds();
        const long = new RectEntity({ x: b.min.x - 20, y: b.min.y }, { x: b.max.x + 20, y: b.max.y });
        doc.add(long);
        slotOp(doc).entityIds = [long.id];
        doc.remove(slot.id);
      }),
    ).toBe(true);
  });

  /** The same pocket operation on a rectangle of our own. */
  function pocketOn(x: number, y: number, w: number, h: number): CADDocument {
    const doc = board();
    table(doc);
    const op = slotOp(doc);
    const r = new RectEntity({ x, y }, { x: x + w, y: y + h });
    doc.add(r);
    doc.operations = [{ ...op, entityIds: [r.id], regions: undefined, diameter: 6 }];
    return doc;
  }

  test("a pocket that hangs off one side is still an error", () => {
    // Stock x 50…350, y 60…260.
    expect(offStock(pocketOn(40, 100, 100, 40))).toHaveLength(1);
    expect(offStock(pocketOn(300, 100, 100, 40))).toHaveLength(1);
  });

  test("so is a slot off both ends by more than a square end needs", () => {
    expect(offStock(pocketOn(50 - 9, 100, 318, 19))).toEqual([]);
    expect(offStock(pocketOn(50 - 25, 100, 350, 19))).toHaveLength(1);
  });

  test("and one in a corner, off two sides that are not opposite", () => {
    expect(offStock(pocketOn(42, 52, 60, 60))).toHaveLength(1);
  });

  test("one stray among the slots, and none of them is excused", () => {
    const doc = board();
    table(doc, { tSlotLayout: 0, tSlotSpacing: 100 });
    const op = slotOp(doc);
    // The program spells the name's dash as a hyphen, and so must the allowance.
    const allowed = () => edgeAllowances(doc).get(op.name.replace("—", "-"));
    expect(allowed()).toBeCloseTo(SLOT / 2 - op.diameter / 2, 6);
    const stray = new RectEntity({ x: 45, y: 100 }, { x: 80, y: 120 });
    doc.add(stray);
    op.entityIds = [...op.entityIds, stray.id];
    expect(allowed()).toBeCloseTo(op.diameter / 2, 6);
  });
});

describe("the slot is part of its table", () => {
  test("a table the size of the stock still fits it, centred, and is one part", () => {
    const doc = board();
    const { fits, group } = table(doc);
    expect(fits).toBe(true);
    const ents = group.entityIds.map((id) => doc.entities.find((e) => e.id === id)!);
    const parts = layoutParts(ents);
    expect(parts).toHaveLength(1);
    expect(parts[0].members).toHaveLength(ents.length);
    const s = stockBox(doc);
    const outer = ents[parts[0].outline].bounds();
    expect(outer.min.x).toBeCloseTo(s.x, 6);
    expect(outer.max.y).toBeCloseTo(s.y + s.height, 6);
  });

  test("it goes where the table goes when the table has been moved", () => {
    const doc = board();
    const { feature, group } = table(doc, { gridWidth: 150, gridHeight: 100 });
    for (const id of group.entityIds) doc.entities.find((e) => e.id === id)!.translate({ x: 40, y: 20 });
    const before = slotBox(doc);
    regenerateFeature(doc, feature.id, { spacingX: 40 });
    const after = slotBox(doc);
    for (const k of ["x", "y"] as const) {
      expect(after.min[k]).toBeCloseTo(before.min[k], 6);
      expect(after.max[k]).toBeCloseTo(before.max[k], 6);
    }
  });

  test("nesting takes the slot along with its table", () => {
    for (const tSlotLayout of [2, 4]) {
      const doc = board();
      const { group } = table(doc, { gridWidth: 150, gridHeight: 100, tSlotLayout });
      const outline = doc.entities.find((e) => e.id === group.entityIds[0])!;
      const gap = () => {
        const [t, s] = [outline.bounds(), slotBox(doc)];
        return [s.min.x - t.min.x, s.min.y - t.min.y, s.max.x - t.max.x, s.max.y - t.max.y];
      };
      const before = gap();
      const was = outline.bounds().min;
      const scan = scanParts(doc);
      expect(scan.parts.map((p) => p.entityIds.length)).toEqual([group.entityIds.length]);
      const opts = { sheetW: 400, sheetH: 300, spacing: 7, margin: 5, rotations: [0] };
      const { placements } = nestParts(nestItemsOf(scan, doc), opts);
      expect(placements).toHaveLength(1);
      applyNest(doc, scan, placements, { origin: { x: 0, y: 0 }, sheetW: 400, sheetH: 300, gap: 50 });
      const now = outline.bounds().min;
      expect(Math.hypot(now.x - was.x, now.y - was.y), "it moved").toBeGreaterThan(1);
      const after = gap();
      for (let i = 0; i < 4; i++) expect(after[i]).toBeCloseTo(before[i], 6);
      // The room it takes is the room its cutter needs, past the table's edge.
      expect(Math.min(slotBox(doc).min.x, slotBox(doc).min.y)).toBeGreaterThanOrEqual(5 - 1e-6);
    }
  });

  test("bound to the stock, both follow a new board", () => {
    const doc = board();
    const { feature } = table(doc);
    feature.paramExprs = { gridWidth: "stockWidth", gridHeight: "stockHeight" };
    doc.stockRect = { x: 50, y: 60, width: 400, height: 250 };
    regenerateStaleFeatures(doc);
    const b = slotBox(doc);
    expect(b.min.x).toBeCloseTo(50 - SLOT / 2, 6);
    expect(b.max.x).toBeCloseTo(450 + SLOT / 2, 6);
    expect(doc.outgrownParts).toEqual([]);
  });
});

describe("a table saved before the choice", () => {
  const old = { tSlotWidth: SLOT, tSlotDepth: DEPTH };
  const feature = (params: Record<string, number>, paramExprs?: Record<string, string>) => ({
    id: "f",
    generatorId: "spoilboard-grid",
    groupId: "g",
    params,
    ...(paramExprs ? { paramExprs } : {}),
  });

  test("keeps slots that stop at the edges", () => {
    expect(upgradeFeatureParams(feature(old)).params).toEqual({ ...old, tSlotEnds: 0 });
    expect(upgradeFeatureParams(feature({ tSlotWidth: 0 }, { tSlotWidth: "track" })).params.tSlotEnds).toBe(0);
  });

  test("one that has answered, or has no slots, is left alone", () => {
    const answered = feature({ ...old, tSlotEnds: 1 });
    expect(upgradeFeatureParams(answered)).toBe(answered);
    const none = feature({ tSlotWidth: 0 });
    expect(upgradeFeatureParams(none)).toBe(none);
  });

  test("a new table survives being saved and opened", () => {
    const doc = board();
    table(doc);
    const again = new CADDocument({ width: 600, height: 500 });
    again.restore(doc.snapshot());
    expect(again.features[0].params.tSlotEnds).toBe(1);
  });
});
