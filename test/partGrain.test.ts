/**
 * Which way a part's grain runs.
 *
 * It is stored as "along the length" or "along the width" of the part, on the
 * shape that draws its outline, so that nothing which turns a part has to turn
 * the grain too. These tests hold it to that with a pencil line: a line drawn on
 * the part along its grain, which moves with the part because it is geometry.
 * After every turn, the grain the app reports has to run along the line still.
 */
import { describe, expect, test } from "vitest";
import {
  applyNest,
  nestItemsOf,
  partsMovedRigidly,
  scanParts,
  sheetOrigin,
} from "../src/cam/nest/nestDoc";
import { nestParts, verifyNest } from "../src/cam/nest/nestEngine";
import { grainAngle, grainTurns, listParts, setPartGrain, type SheetGrain } from "../src/cam/parts";
import { applyFlipH, applyFlipV, applyRotate } from "../src/core/transform";
import { GENERATORS, regenerateFeature, runGenerator } from "../src/generators/index";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { captureBlock, insertLinkedBlock, rematerializeInstances } from "../src/model/blockLibrary";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  type Entity,
  LineEntity,
  type PartGrain,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { solve } from "../src/solver/solver";
import { booleanSelected } from "../src/tools/booleanCommand";
import { explodeSelected } from "../src/tools/explodeCommand";
import { joinSelected } from "../src/tools/joinCommand";
import { mirrorEntity } from "../src/tools/mirrorTool";

const board = (width = 3000, height = 3000) => {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
};

type Draw = (doc: CADDocument, x: number, y: number, w: number, h: number) => Entity[];

const corners = (x: number, y: number, w: number, h: number) => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

/** The ways a board gets drawn: by the Rectangle tool, by a generator, by a DXF. */
const DRAWN: Record<string, Draw> = {
  rectangle: (doc, x, y, w, h) => [doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }))],
  polyline: (doc, x, y, w, h) => [doc.add(new PolylineEntity(corners(x, y, w, h), true))],
  "four lines": (doc, x, y, w, h) => {
    const p = corners(x, y, w, h);
    return p.map((a, i) => doc.add(new LineEntity({ ...a }, { ...p[(i + 1) % 4] })));
  },
};

/** One board with its grain set, and a pencil line on it along that grain. */
function marked(draw: Draw, w: number, h: number, grain: PartGrain) {
  const doc = board();
  const outline = draw(doc, 500, 500, w, h);
  for (const e of outline) e.grain = grain;
  const at = grainAngle(scanParts(doc).parts[0], byId(doc))!;
  const c = { x: 500 + w / 2, y: 500 + h / 2 };
  const d = { x: 20 * Math.cos(at), y: 20 * Math.sin(at) };
  const pencil = doc.add(
    new LineEntity({ x: c.x - d.x, y: c.y - d.y }, { x: c.x + d.x, y: c.y + d.y }),
  );
  return { doc, pencil };
}

const byId = (doc: CADDocument) => new Map(doc.entities.map((e) => [e.id, e] as const));

/** How far the reported grain is off the pencil line, degrees. */
function offPencil(doc: CADDocument, pencilId: string): number {
  const at = grainAngle(scanParts(doc).parts[0], byId(doc));
  if (at === null) return Number.NaN;
  const p = doc.entities.find((e) => e.id === pencilId) as LineEntity;
  const line = Math.atan2(p.b.y - p.a.y, p.b.x - p.a.x);
  return (Math.asin(Math.min(1, Math.abs(Math.sin(at - line)))) * 180) / Math.PI;
}

const turnAll = (doc: CADDocument, deg: number) => {
  const ents = doc.entities.filter((e) => e.id !== "__origin__");
  applyRotate([...ents], 700, 700, (deg * Math.PI) / 180, (oldE, newE) => {
    doc.entities[doc.entities.indexOf(oldE)] = newE;
  });
};

const SIZES: [number, number][] = [
  [300, 200],
  [200, 300],
  // A square has no longer side to go by.
  [250, 250],
];

describe("the grain stays with the wood", () => {
  for (const [how, draw] of Object.entries(DRAWN)) {
    test(`${how}: however far it is turned, and turned again`, () => {
      for (const [w, h] of SIZES)
        for (const grain of ["length", "width"] as const)
          for (const steps of [[90], [180], [270], [90, 90], [90, 270, 90], [30], [30, 60], [-90, 17]]) {
            const { doc, pencil } = marked(draw, w, h, grain);
            for (const deg of steps) turnAll(doc, deg);
            expect(offPencil(doc, pencil.id), `${w}x${h} ${grain} ${steps}`).toBeLessThan(0.01);
          }
    });

    test(`${how}: flipped either way`, () => {
      for (const [w, h] of SIZES)
        for (const grain of ["length", "width"] as const)
          for (const flip of [applyFlipH, applyFlipV]) {
            const { doc, pencil } = marked(draw, w, h, grain);
            flip(doc.entities.filter((e) => e.id !== "__origin__"), 600);
            expect(offPencil(doc, pencil.id), `${w}x${h} ${grain}`).toBeLessThan(0.01);
          }
    });
  }

  test("control: the pencil line catches a grain that is wrong", () => {
    const { doc, pencil } = marked(DRAWN.rectangle, 300, 200, "length");
    setPartGrain(doc, listParts(doc)[0].parts, "width");
    expect(offPencil(doc, pencil.id)).toBeCloseTo(90);
  });
});

describe("the grain goes through the tools that rebuild a shape", () => {
  const grains = (doc: CADDocument) => listParts(doc).map((r) => r.grain);
  const one = () => {
    const doc = board();
    const e = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 300, y: 200 }));
    e.grain = "width";
    e.selected = true;
    return { doc, e };
  };

  test("copies, patterns and mirrors", () => {
    const { doc, e } = one();
    expect(e.duplicate().grain).toBe("width");
    expect(mirrorEntity(e, { x: 0, y: 0 }, { x: 0, y: 9 })?.grain).toBe("width");
    expect(mirrorEntity(e, { x: 0, y: 0 }, { x: 9, y: 5 })?.grain).toBe("width");
    createLinearPattern(doc, [e.id], { countX: 3, countY: 1, spacingX: 400, spacingY: 0 });
    expect(listParts(doc).map((r) => [r.parts.length, r.grain])).toEqual([[3, "width"]]);
  });

  test("Explode, then Join", () => {
    const { doc } = one();
    explodeSelected(doc);
    expect(doc.entities.filter((e) => e.type === "line"), "control").toHaveLength(4);
    expect(grains(doc)).toEqual(["width"]);
    joinSelected(doc);
    expect(doc.entities.filter((e) => e.type === "polyline"), "control").toHaveLength(1);
    expect(grains(doc)).toEqual(["width"]);
  });

  test("a cut into the board, and not the cutter's grain", () => {
    for (const [mine, theirs] of [["width", undefined], [undefined, "length"]] as const) {
      const { doc, e } = one();
      e.grain = mine;
      const cutter = doc.add(new RectEntity({ x: 200, y: 150 }, { x: 400, y: 300 }));
      cutter.grain = theirs;
      cutter.selected = true;
      const before = new Set(doc.entities.map((x) => x.id));
      expect(booleanSelected(doc, "subtract").created).toBe(1);
      expect(doc.entities.find((x) => !before.has(x.id))?.grain).toBe(mine);
    }
  });

  test("save and open; anything that is not a grain is dropped", () => {
    const { doc } = one();
    const file = JSON.parse(JSON.stringify(serializeDoc(doc, "x")));
    const back = board();
    applyFile(back, file);
    expect(grains(back)).toEqual(["width"]);
    for (const e of file.entities) if (e.grain) e.grain = "diagonal";
    const bad = board();
    applyFile(bad, file);
    expect(grains(bad)).toEqual([null]);
  });

  test("a drawing without grain saves exactly as it did", () => {
    const { doc, e } = one();
    e.grain = undefined;
    expect(JSON.stringify(serializeDoc(doc, "x"))).not.toContain("grain");
  });

  test("a linked block: every copy has it, and keeps it when the block is rebuilt", () => {
    const doc = board();
    const src = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 300, y: 200 }));
    const knob = doc.add(new CircleEntity({ x: 280, y: 100 }, 5));
    const g = { id: "g0", name: "Door", entityIds: [knob.id, src.id], rigid: true, origin: { x: 0, y: 0 }, angle: 0 };
    doc.groups.push(g);
    const def = { id: "bdef-door", name: "Door", entities: captureBlock(doc, g), updatedAt: 0 };
    doc.groups.length = 0;
    doc.batchRemove([src.id, knob.id]);
    insertLinkedBlock(doc, def, { origin: { x: 0, y: 0 } });
    insertLinkedBlock(doc, def, { origin: { x: 500, y: 0 }, angle: Math.PI / 2 });
    const rows = listParts(doc);
    expect(rows.map((r) => r.parts.length), "control: two copies").toEqual([2]);
    setPartGrain(doc, rows[0].parts.slice(0, 1), "width");
    expect(listParts(doc).map((r) => [r.parts.length, r.grain])).toEqual([[2, "width"]]);
    rematerializeInstances(doc, doc.blockDefinitions[0]);
    expect(listParts(doc).map((r) => [r.parts.length, r.grain])).toEqual([[2, "width"]]);
    setPartGrain(doc, listParts(doc)[0].parts, null);
    rematerializeInstances(doc, doc.blockDefinitions[0]);
    expect(grains(doc)).toEqual([null]);
  });
});

describe("in the list of parts", () => {
  test("the same board with its grain the other way is a different part", () => {
    const doc = board();
    const a = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 300, y: 200 }));
    const b = doc.add(new RectEntity({ x: 400, y: 0 }, { x: 700, y: 200 }));
    a.name = b.name = "Door";
    expect(listParts(doc)).toHaveLength(1);
    a.grain = "length";
    b.grain = "width";
    expect(listParts(doc).map((r) => r.grain)).toEqual(["length", "width"]);
  });

  test("a disc has no length for a grain to run along", () => {
    const doc = board();
    doc.add(new CircleEntity({ x: 100, y: 100 }, 50)).grain = "length";
    doc.add(new RectEntity({ x: 400, y: 0 }, { x: 600, y: 200 }));
    expect(listParts(doc).map((r) => [r.directed, r.grain])).toEqual([
      [false, null],
      [true, null],
    ]);
    expect(grainAngle(scanParts(doc).parts[0], byId(doc))).toBeNull();
  });
});

/** Nest every part, following the sheet's grain. */
function nest(doc: CADDocument, sheetW: number, sheetH: number, grain: SheetGrain) {
  const scan = scanParts(doc);
  const { turns, skewed } = grainTurns(doc, scan, grain);
  const items = nestItemsOf(scan, doc, turns);
  const opts = { sheetW, sheetH, spacing: 7, margin: 10, rotations: [0, 90, 180, 270] };
  const res = nestParts(items, opts);
  expect(verifyNest(items, res.placements, opts)).toEqual([]);
  const layout = { origin: { x: 0, y: 0 }, sheetW, sheetH, gap: 50 };
  const report = applyNest(doc, scan, res.placements, layout);
  solve(doc);
  expect(partsMovedRigidly(doc, report.expected)).toBe(true);
  return { res, skewed, layout };
}

/** How far each part's grain is off the sheet's, degrees, for the parts that have one. */
const offSheet = (doc: CADDocument, grain: SheetGrain): number[] =>
  scanParts(doc).parts.flatMap((p) => {
    const at = grainAngle(p, byId(doc));
    if (at === null) return [];
    const off = Math.abs(Math.sin(at - (grain === "x" ? 0 : Math.PI / 2)));
    return [Math.round((Math.asin(Math.min(1, off)) * 180) / Math.PI)];
  });

describe("Nest follows the grain", () => {
  test("each way of drawing a board, on a sheet either way, once and again", () => {
    for (const [how, draw] of Object.entries(DRAWN))
      for (const [w, h] of SIZES)
        for (const grain of ["length", "width"] as const)
          for (const sheet of ["x", "y"] as const) {
            const what = `${how} ${w}x${h} ${grain} on ${sheet}`;
            const { doc, pencil } = marked(draw, w, h, grain);
            for (const again of ["once", "again"]) {
              expect(nest(doc, 800, 800, sheet).res.placements, what).toHaveLength(1);
              expect(offSheet(doc, sheet), `${what} ${again}`).toEqual([0]);
              // Not merely said to be along the sheet: the wood itself is.
              expect(offPencil(doc, pencil.id), `${what} ${again}`).toBeLessThan(0.01);
            }
          }
  });

  test("control: a part with no grain may turn to fit", () => {
    const doc = board();
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 250, y: 900 }));
    expect(nest(doc, 1219, 610, "x").res.placements[0].angle % 180).toBe(90);
  });

  test("a part that only fits across the grain is left, and is said to fit turned", () => {
    const doc = board();
    const e = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 900, y: 250 }));
    e.grain = "length";
    const { res } = nest(doc, 1219, 610, "y");
    expect(res.placements).toEqual([]);
    expect(res.fitsTurned).toEqual(["part1"]);
  });

  test("a part drawn at an angle stays put rather than be cut on a slant", () => {
    const { doc } = marked(DRAWN.polyline, 300, 200, "length");
    turnAll(doc, 30);
    const { res, skewed } = nest(doc, 1219, 610, "x");
    expect(res.placements).toEqual([]);
    expect([...skewed]).toEqual(["part1"]);
    // Control: without a grain it nests at that angle, as it always has.
    for (const e of doc.entities) e.grain = undefined;
    expect(nest(doc, 1219, 610, "x").res.placements).toHaveLength(1);
  });
});

describe("the cabinet says which way its boards run", () => {
  const cabinet = GENERATORS["cabinet-shelf"];
  const build = (params: Record<string, number> = {}) => {
    const doc = board(6000, 6000);
    const { feature } = runGenerator(doc, cabinet, params, { createOps: true });
    return { doc, feature };
  };
  const grainOf = (doc: CADDocument, name: string) =>
    listParts(doc).find((r) => r.name === name)?.grain;

  /** Up the sides and side to side on the shelves: x is a shelf's width, y a side's height. */
  const asDrawn = (doc: CADDocument) =>
    scanParts(doc).parts.map((p) => {
      const at = grainAngle(p, byId(doc))!;
      const name = doc.entities.find((e) => e.id === p.outlineIds[0])!.name!;
      return `${/side/.test(name) ? "side" : "shelf"} ${Math.abs(Math.cos(at)) > 0.5 ? "x" : "y"}`;
    });

  test("up the sides, side to side on the shelves, whatever its proportions", () => {
    const cases: Record<string, number>[] = [
      {},
      { height: 900, depth: 250, shelfWidth: 760 },
      { height: 200, depth: 300 }, // a side wider than it is tall
      { height: 300, depth: 300 }, // a square one
      { shelfWidth: 150, depth: 300 }, // a shelf deeper than it is wide
      { shelfWidth: 282, depth: 300, dadoDepth: 9 }, // a square one
    ];
    for (const params of cases) {
      const { doc } = build(params);
      expect(new Set(asDrawn(doc)), JSON.stringify(params)).toEqual(new Set(["side y", "shelf x"]));
    }
  });

  test("so on a long sheet the sides lie down beside the shelves, all along the grain", () => {
    const { doc } = build({ height: 900, depth: 250, shelfWidth: 740, shelfCount: 1 });
    const { res, layout } = nest(doc, 1219, 610, "x");
    expect(res.placements).toHaveLength(5);
    expect(offSheet(doc, "x")).toEqual([0, 0, 0, 0, 0]);
    // On the sheets, not beside them.
    const right = sheetOrigin(layout, res.sheets - 1).x + layout.sheetW;
    for (const p of scanParts(doc).parts)
      for (const v of p.outline.flat()) expect(v.x > 0 && v.x < right && v.y > 0 && v.y < 610).toBe(true);
  });

  test("a new size turns the generator's own grain, and leaves one set by hand", () => {
    const { doc, feature } = build({ shelfWidth: 600, depth: 300 });
    expect(grainOf(doc, "Shelf")).toBe("length");
    setPartGrain(doc, listParts(doc).find((r) => r.name === "Top")!.parts, null);
    setPartGrain(doc, listParts(doc).find((r) => r.name === "Bottom")!.parts, "width");
    regenerateFeature(doc, feature.id, { shelfWidth: 150 });
    expect(grainOf(doc, "Shelf")).toBe("width");
    expect(grainOf(doc, "Top")).toBeNull();
    // Front to back by hand, and front to back is now its longer side.
    expect(grainOf(doc, "Bottom")).toBe("length");
    regenerateFeature(doc, feature.id, { shelfWidth: 600 });
    expect(grainOf(doc, "Shelf")).toBe("length");
    expect(grainOf(doc, "Top")).toBeNull();
    expect(grainOf(doc, "Bottom")).toBe("width");
  });

  test("a rebuild after a nest keeps the boards along the sheet", () => {
    const { doc, feature } = build({ height: 900, depth: 250, shelfWidth: 740, shelfCount: 1 });
    nest(doc, 1219, 610, "x");
    regenerateFeature(doc, feature.id, { height: 850 });
    expect(offSheet(doc, "x")).toEqual([0, 0, 0, 0, 0]);
  });
});
