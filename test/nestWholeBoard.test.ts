/**
 * A part the size of the board is not the old sheet.
 *
 * Nest leaves the outline of an imported layout's old sheet where it is and
 * packs what is inside it. It knew one by its size alone, so a Spoilboard at its
 * default size, which is the whole board, was taken for a sheet too: its holes
 * and T-track slots were scanned as parts of their own, and Nest would have
 * packed them away from their table. A generator draws parts, never the sheet.
 */
import { describe, expect, test } from "vitest";
import { applyNest, nestItemsOf, partsMovedRigidly, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { layoutFor, setNestSheets } from "../src/cam/nest/nestSheets";
import {
  GENERATORS,
  regenerateStaleFeatures,
  regenerateStockPlacedFeatures,
  runGenerator,
} from "../src/generators/index";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { LineEntity, RectEntity } from "../src/model/entities";

const RUNS_PAST = 1;
const STOPS_AT_EDGES = 0;

function board(width: number, height: number): CADDocument {
  const doc = new CADDocument({ width: 3000, height: 2000 });
  doc.stockRect = { x: 50, y: 60, width, height };
  doc.stockThickness = 18;
  return doc;
}

function table(doc: CADDocument, width: number, height: number, params: Record<string, number> = {}) {
  return runGenerator(
    doc,
    GENERATORS["spoilboard-grid"],
    { gridWidth: width, gridHeight: height, ...params },
    { createOps: true },
  ).group.entityIds;
}

/** One part holding exactly these entities, and nothing taken for a sheet. */
function expectOnePart(doc: CADDocument, ids: readonly string[]): void {
  const scan = scanParts(doc);
  expect(scan.sheetOutline).toEqual([]);
  expect(scan.loose).toEqual([]);
  expect(scan.parts.map((p) => p.entityIds.length)).toEqual([ids.length]);
  expect([...scan.parts[0].entityIds].sort()).toEqual([...ids].sort());
}

describe("a table the size of the board is one part", () => {
  test("with holes only", () => {
    const doc = board(300, 200);
    const ids = table(doc, 300, 200);
    expect(ids.length, "control: it has holes to lose").toBeGreaterThan(10);
    expectOnePart(doc, ids);
  });

  for (const [ends, tSlotEnds] of [["run past the board", RUNS_PAST], ["stop at its edges", STOPS_AT_EDGES]] as const) {
    for (const tSlotLayout of [0, 1, 2, 3, 4, 5]) {
      test(`with T-track slots that ${ends}, layout ${tSlotLayout}`, () => {
        const doc = board(300, 200);
        const plain = { tSlotWidth: 19.05, tSlotDepth: 9.5, tSlotLayout, tSlotEnds };
        const ids = table(doc, 300, 200, plain);
        const onSlots = doc.operations.find((o) => o.name.includes("T-track"))!.entityIds;
        expect(onSlots.length, "control: it has slots").toBeGreaterThan(0);
        expectOnePart(doc, ids);
      });
    }
  }

  test("so is one the size of a standard panel, on a bigger board", () => {
    const doc = board(2600, 1300);
    expectOnePart(doc, table(doc, 2440, 1220, { spacingX: 200, spacingY: 200 }));
  });

  test("and one whose uncut outline is now smaller than the board", () => {
    const doc = board(300, 200);
    const ids = table(doc, 300, 200);
    const cut = new Set(doc.operations.flatMap((o) => o.entityIds));
    expect(cut.has(ids[0]), "control: the whole board's outline is not cut").toBe(false);
    doc.stockRect = { x: 50, y: 60, width: 500, height: 400 };
    expectOnePart(doc, ids);
  });
});

test("Nest moves it whole, turned too, and finds the same part again", () => {
  for (const tSlotEnds of [RUNS_PAST, STOPS_AT_EDGES]) {
    for (const angle of [0, 90, 180, 270]) {
      const doc = board(300, 200);
      const ids = table(doc, 300, 200, { tSlotWidth: 19.05, tSlotDepth: 9.5, tSlotLayout: 2, tSlotEnds });
      const scan = scanParts(doc);
      const sheet = { sheetW: 500, sheetH: 500 };
      const { placements } = nestParts(nestItemsOf(scan, doc), {
        ...sheet,
        spacing: 7,
        margin: 10,
        rotations: [angle],
      });
      expect(placements.map((p) => p.angle)).toEqual([angle]);
      const report = applyNest(doc, scan, placements, { origin: { x: 0, y: 0 }, ...sheet, gap: 50 });
      expect(partsMovedRigidly(doc, report.expected)).toBe(true);
      expect(new Set([...report.expected.keys()].map((k) => k.split("\u0000")[0]))).toEqual(new Set(ids));
      expectOnePart(doc, ids);
    }
  }
});

describe("the old sheet is still left where it is", () => {
  test("drawn round a generator's parts", () => {
    const doc = board(1220, 1220);
    const { group } = runGenerator(
      doc,
      GENERATORS["finger-box"],
      { length: 300, width: 200, height: 120, thickness: 18 },
      { createOps: true },
    );
    const alone = scanParts(doc).parts.length;
    expect(alone).toBeGreaterThan(1);
    const sheet = doc.add(new RectEntity({ x: 50, y: 60 }, { x: 1270, y: 1280 }));
    const scan = scanParts(doc);
    expect(scan.sheetOutline).toEqual([sheet.id]);
    expect(scan.parts).toHaveLength(alone);
    expect(scan.parts.flatMap((p) => p.entityIds).sort()).toEqual([...group.entityIds].sort());
  });

  test("the same size as the table inserted on it", () => {
    const doc = board(300, 200);
    const sheet = doc.add(new RectEntity({ x: 50, y: 60 }, { x: 350, y: 260 }));
    const ids = table(doc, 300, 200, { tSlotWidth: 19.05, tSlotDepth: 9.5, tSlotLayout: 2 });
    const scan = scanParts(doc);
    expect(scan.sheetOutline).toEqual([sheet.id]);
    expect(scan.parts).toHaveLength(1);
    expect([...scan.parts[0].entityIds].sort()).toEqual([...ids].sort());
  });
});

/**
 * Insert ties a table's size to the stock's, and Nest changes the stock. Left
 * tied, a 200 x 150 table nested on a 400 x 300 sheet was drawn 200 x 150, then
 * rebuilt as 400 x 300 the next time the file was opened, toolpaths and all.
 */
describe("a table sized by the stock keeps its size when it is nested", () => {
  const BOUND = { gridWidth: "stockWidth", gridHeight: "stockHeight" };

  function nested(paramExprs: Record<string, string>, sheetW: number, sheetH: number, setup?: (d: CADDocument) => void) {
    const doc = board(200, 150);
    setup?.(doc);
    const { feature, group } = runGenerator(
      doc,
      GENERATORS["spoilboard-grid"],
      { gridWidth: 200, gridHeight: 150, tSlotWidth: 19.05, tSlotDepth: 9 },
      { createOps: true, paramExprs },
    );
    const scan = scanParts(doc);
    const res = nestParts(nestItemsOf(scan, doc), { sheetW, sheetH, spacing: 7, margin: 10, rotations: [90] });
    const layout = layoutFor({ x: 50, y: 60 }, sheetW, sheetH, 50);
    const report = applyNest(doc, scan, res.placements, layout);
    setNestSheets(doc, layout, Math.max(1, res.sheets));
    return { doc, feature, outline: group.entityIds[0], placed: res.placements.length, report };
  }
  const boxOf = (doc: CADDocument, id: string) => {
    const { min, max } = doc.entities.find((e) => e.id === id)!.bounds();
    return [min.x, min.y, max.x, max.y].map((v) => Math.round(v * 1e6) / 1e6);
  };

  test("when the file is opened again, and when the stock or a variable changes", () => {
    const { doc, outline, placed, report } = nested(BOUND, 400, 300);
    expect(placed).toBe(1);
    expect(report.keptSize).toBe(1);
    const at = boxOf(doc, outline);
    expect([at[2] - at[0], at[3] - at[1]]).toEqual([150, 200]);

    const again = new CADDocument({ width: 10, height: 10 });
    applyFile(again, JSON.parse(JSON.stringify(serializeDoc(doc, "t"))));
    expect(boxOf(again, outline)).toEqual(at);

    doc.stockRect = { x: 50, y: 60, width: 700, height: 600 };
    regenerateStockPlacedFeatures(doc);
    regenerateStaleFeatures(doc);
    expect(boxOf(doc, outline)).toEqual(at);
  });

  // Each keyword on its own: a table that reads one the list forgot would change
  // size, or lose its place, the next time it is rebuilt.
  for (const [param, expr] of [
    ["gridWidth", "stockWidth"],
    ["gridHeight", "stockHeight"],
    ["gridWidth", "sheetWidth / 2"],
    ["gridHeight", "sheetHeight / 2"],
    ["gridWidth", "originX + 50"],
    ["gridHeight", "originY + 15"],
  ]) {
    test(`${param} read from ${expr}`, () => {
      const { doc, feature, outline } = nested({ [param]: expr }, 700, 600, (d) => {
        d.canvas = { ...d.canvas, width: 400, height: 300 };
        d.origin = { ...d.origin, x: "center", y: "center" };
      });
      expect([feature.params.gridWidth, feature.params.gridHeight], "control").toEqual([200, 150]);
      const at = boxOf(doc, outline);
      expect(regenerateStaleFeatures(doc)).toBe(false);
      expect(boxOf(doc, outline)).toEqual(at);
    });
  }

  test("whatever the formula is called, or if a variable stands between", () => {
    const { doc, feature, outline } = nested(
      { gridWidth: "stock_w", gridHeight: "deep", spacingX: "pitch" },
      400,
      300,
      (d) => {
        d.variables.push({ id: "v1", name: "deep", expr: "stock_h", value: 150 });
        d.variables.push({ id: "v2", name: "pitch", expr: "50", value: 50 });
      },
    );
    const at = boxOf(doc, outline);
    regenerateStaleFeatures(doc);
    expect(boxOf(doc, outline)).toEqual(at);
    // A formula that has nothing to do with the sheet is still the user's.
    expect(feature.paramExprs).toEqual({ spacingX: "pitch" });
  });

  test("and when it was too big for the sheet and stayed where it was", () => {
    const { doc, outline, placed } = nested(BOUND, 120, 120);
    expect(placed).toBe(0);
    const at = boxOf(doc, outline);
    regenerateStaleFeatures(doc);
    expect(boxOf(doc, outline)).toEqual(at);
  });

  test("a thickness tied to the stock still follows it: Nest does not change that", () => {
    const doc = board(1220, 610);
    const { feature } = runGenerator(
      doc,
      GENERATORS["finger-box"],
      { length: 300, width: 200, height: 120, thickness: 18 },
      { paramExprs: { thickness: "stock", jointClearance: "fit" } },
    );
    const report = applyNest(doc, scanParts(doc), [], layoutFor({ x: 0, y: 0 }, 600, 600, 50));
    expect(report.keptSize).toBe(0);
    expect(feature.paramExprs).toEqual({ thickness: "stock", jointClearance: "fit" });
  });
});

/**
 * A clamp is drawn over the edge of the board, on a workholding layer. It holds
 * the parts down and is not one of them.
 */
describe("a clamp is in no part", () => {
  function clamped(width: number, height: number, params: Record<string, number> = {}) {
    const doc = board(300, 200);
    const ids = runGenerator(
      doc,
      GENERATORS["spoilboard-grid"],
      { gridWidth: width, gridHeight: height, tSlotWidth: 19.05, tSlotDepth: 9.5, tSlotLayout: 2 },
      { createOps: true, paramExprs: { gridWidth: `stockWidth * ${width / 300}`, gridHeight: `stockHeight * ${height / 200}` } },
    );
    const clamp = runGenerator(doc, GENERATORS.clamp, params, { paramExprs: { along: "stockHeight / 4" } });
    return { doc, table: ids.feature, tableIds: ids.group.entityIds, clamp: clamp.feature, clampId: clamp.group.entityIds[0] };
  }

  for (const [name, width, height, params] of [
    ["over the edge of a whole-board table", 300, 200, {}],
    ["over the edge of a smaller table", 270, 180, { overhang: 25, reach: 40 }],
    ["wholly on the table", 300, 200, { overhang: 40, reach: 40 }],
    // Big enough to hold a hole of the table, were it an outline.
    ["round some of the table's holes", 300, 200, { overhang: 70, reach: 90, width: 90 }],
  ] as [string, number, number, Record<string, number>][]) {
    test(name, () => {
      const { doc, table, tableIds, clamp, clampId } = clamped(width, height, params);
      const [c, t] = [clampId, tableIds[0]].map((id) => doc.entities.find((e) => e.id === id)!.bounds());
      expect(c.max.x, "control: they overlap").toBeGreaterThan(t.min.x);

      const scan = scanParts(doc);
      expect(scan.parts).toHaveLength(1);
      expect([...scan.parts[0].entityIds].sort()).toEqual([...tableIds].sort());
      expect(scan.loose).toEqual([clampId]);
      expect(scan.workholding).toEqual([clampId]);

      const layout = layoutFor({ x: 50, y: 60 }, 500, 400, 50);
      const { placements } = nestParts(nestItemsOf(scan, doc), {
        sheetW: 500,
        sheetH: 400,
        spacing: 7,
        margin: 10,
        rotations: [0],
      });
      const report = applyNest(doc, scan, placements, layout);
      expect(doc.entities.find((e) => e.id === clampId)!.bounds()).toEqual(c);
      expect(clamp.paramExprs).toEqual({ along: "stockHeight / 4" });
      expect(table.paramExprs).toBeUndefined();
      expect(report.keptSize).toBe(1);
    });
  }

  test("nor is one drawn by hand round the parts, or with open lines", () => {
    const doc = board(300, 200);
    const layer = { ...doc.layers[0], id: "hold", name: "Fixtures", fixture: true };
    doc.layers.push(layer);
    const part = doc.add(new RectEntity({ x: 100, y: 100 }, { x: 200, y: 180 }));
    const ring = doc.add(new RectEntity({ x: 80, y: 80 }, { x: 220, y: 200 }));
    const line = doc.add(new LineEntity({ x: 110, y: 110 }, { x: 150, y: 150 }));
    for (const e of [ring, line]) e.layerId = layer.id;
    const scan = scanParts(doc);
    expect(scan.parts.map((p) => p.entityIds)).toEqual([[part.id]]);
    expect(scan.workholding).toEqual([ring.id, line.id]);
  });
});
