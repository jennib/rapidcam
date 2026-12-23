/**
 * Part names engraved on the parts (generators/partLabels.ts).
 *
 * What has to be true of a label is about the wood: the bit stays on the part it
 * names, clear of everything cut in it, and it runs before the part is cut free.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { registerBundledFonts } from "../cli/core";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { applyNest, nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { grainTurns, listParts, nameParts } from "../src/cam/parts";
import { refsFromSeeds } from "../src/cam/regions";
import { estimateGCodeTime } from "../src/cam/timeEstimate";
import { type CAMOperation, DEFAULTS, seversOutline, type ToolDef } from "../src/cam/types";
import { pointInPolygon } from "../src/core/polygon";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, regenerateFeature, runGenerator } from "../src/generators/index";
import {
  engravePartNames,
  PART_LABEL_LAYER,
  partLabels,
  updatePartNames,
} from "../src/generators/partLabels";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, PolylineEntity, RectEntity } from "../src/model/entities";

beforeAll(() => registerBundledFonts());

const board = (width = 3000, height = 3000) => {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
};
const rect = (doc: CADDocument, x: number, y: number, w: number, h: number, name?: string) => {
  const e = doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  if (name) e.name = name;
  return e;
};
const op = (over: Partial<CAMOperation>): CAMOperation =>
  ({ ...DEFAULTS, id: `op-${over.name}`, side: "inside", ...over }) as CAMOperation;

const labelOp = (doc: CADDocument): CAMOperation => {
  const ids = new Set(partLabels(doc).map((e) => e.id));
  return doc.operations.find((o) => o.entityIds.some((id) => ids.has(id)))!;
};
const words = (doc: CADDocument) => partLabels(doc).map((e) => e.text);

const cornersOf = (e: Entity): Vec2[] => {
  const b = e.bounds();
  return [b.min, { x: b.max.x, y: b.min.y }, b.max, { x: b.min.x, y: b.max.y }];
};
const overlap = (a: Entity, b: Entity): boolean => {
  const [p, q] = [a.bounds(), b.bounds()];
  return p.min.x < q.max.x && q.min.x < p.max.x && p.min.y < q.max.y && q.min.y < p.max.y;
};

/** What is wrong with where the labels are: off their part, or over something cut in it. */
function misplaced(doc: CADDocument): string[] {
  const wrong: string[] = [];
  const rows = listParts(doc);
  const byId = new Map(doc.entities.map((e) => [e.id, e] as const));
  for (const label of partLabels(doc)) {
    const row = rows.find((r) => r.parts.some((p) => p.entityIds.includes(label.id)));
    const part = row?.parts.find((p) => p.entityIds.includes(label.id));
    if (!part || row?.name !== label.text) {
      wrong.push(`${label.text}: not on that part`);
      continue;
    }
    if (!cornersOf(label).every((c) => part.outline.some((r) => pointInPolygon(c, r))))
      wrong.push(`${label.text}: over the edge`);
    for (const id of part.entityIds) {
      const e = byId.get(id)!;
      if (e === label || part.outlineIds.includes(id)) continue;
      if (overlap(e, label)) wrong.push(`${label.text}: over a ${e.type}`);
    }
  }
  return wrong;
}

const cabinet = (params: Record<string, number> = {}) => {
  const doc = board(6000, 6000);
  const { feature } = runGenerator(
    doc,
    GENERATORS["cabinet-shelf"],
    { height: 900, depth: 250, shelfWidth: 740, shelfCount: 1, ...params },
    { createOps: true },
  );
  return { doc, feature };
};

describe("where a label goes", () => {
  test("on its own part and clear of what is cut in it, for every generator", () => {
    let labelled = 0;
    for (const gen of Object.values(GENERATORS)) {
      const doc = board(6000, 6000);
      runGenerator(doc, gen, {}, { createOps: true });
      labelled += engravePartNames(doc).labelled;
      expect(misplaced(doc), gen.id).toEqual([]);
    }
    expect(labelled, "control: there were labels").toBeGreaterThan(20);
  });

  test("control: a label over a dado, or off its part, is caught", () => {
    const { doc } = cabinet();
    engravePartNames(doc);
    const side = partLabels(doc).find((e) => /side/.test(e.text))!;
    const part = scanParts(doc).parts.find((p) => p.entityIds.includes(side.id))!;
    const middle = (e: Entity) => (e.bounds().min.y + e.bounds().max.y) / 2;
    // The shelf's: the ones at the ends would put the label past the end of the part.
    const dados = doc.entities
      .filter((e) => part.entityIds.includes(e.id) && !part.outlineIds.includes(e.id) && e !== side)
      .sort((a, b) => middle(a) - middle(b));
    expect(dados).toHaveLength(3);
    side.translate({ x: 0, y: middle(dados[1]) - middle(side) });
    expect(misplaced(doc).join()).toMatch(/over a/);
    side.translate({ x: 5000, y: 5000 });
    expect(misplaced(doc).join()).toMatch(/not on that part/);
  });

  test("the program cuts where the label is, and nowhere else", () => {
    const { doc } = cabinet({ shelfCount: 3 });
    engravePartNames(doc);
    // Only the size of what is cut is read, so where the program's zero is does not matter.
    const xs: number[] = [];
    const ys: number[] = [];
    let [x, y, z] = [0, 0, 5];
    for (const line of generateGCode([labelOp(doc)], doc).split("\n")) {
      const code = line.replace(/\(.*?\)|;.*/g, "");
      const at = (k: string) => {
        const m = new RegExp(`${k}(-?[\\d.]+)`).exec(code);
        return m ? Number(m[1]) : null;
      };
      x = at("X") ?? x;
      y = at("Y") ?? y;
      z = at("Z") ?? z;
      if (z < 0) {
        xs.push(x);
        ys.push(y);
      }
    }
    expect(xs.length, "control: it cuts").toBeGreaterThan(200);
    const all = partLabels(doc).flatMap(cornersOf);
    const span = (v: number[]) => Math.max(...v) - Math.min(...v);
    expect(span(xs)).toBeLessThanOrEqual(span(all.map((p) => p.x)) + 0.1);
    expect(span(ys)).toBeLessThanOrEqual(span(all.map((p) => p.y)) + 0.1);
  });

  test("beside a rebate drawn past the part's edge", () => {
    const doc = board();
    rect(doc, 0, 0, 200, 60, "Rail");
    // Everything above y = 22 is cut away, the middle of the part with it.
    const over = rect(doc, -10, 22, 220, 60);
    doc.operations.push(
      op({
        name: "rebate",
        type: "pocket",
        entityIds: [over.id],
        regions: refsFromSeeds(doc, [{ x: 100, y: 40 }]),
      }),
    );
    engravePartNames(doc);
    const rail = partLabels(doc).find((e) => e.text === "Rail")!;
    expect(rail.bounds().max.y).toBeLessThan(22);
    // Control: without the pocket the middle is where it goes.
    doc.operations.length = 0;
    const plain = board();
    rect(plain, 0, 0, 200, 60, "Rail");
    engravePartNames(plain);
    expect(partLabels(plain)[0].bounds().max.y).toBeGreaterThan(30);
  });

  test("clear of a hole drilled wider than it is drawn", () => {
    const doc = board();
    rect(doc, 0, 0, 200, 100, "Plate");
    const hole = doc.add(new CircleEntity({ x: 100, y: 50 }, 0.5));
    doc.operations.push(op({ name: "d", type: "drill", entityIds: [hole.id], diameter: 35 }));
    engravePartNames(doc);
    const b = partLabels(doc)[0].bounds();
    const dx = Math.max(b.min.x - 100, 100 - b.max.x, 0);
    const dy = Math.max(b.min.y - 50, 50 - b.max.y, 0);
    expect(Math.hypot(dx, dy)).toBeGreaterThan(17.5);
  });

  test("an L-shaped part: on the wood, not in the missing corner", () => {
    const doc = board();
    const pts = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 300, y: 40 },
      { x: 40, y: 40 },
      { x: 40, y: 300 },
      { x: 0, y: 300 },
    ];
    doc.add(new PolylineEntity(pts, true)).name = "Bracket";
    engravePartNames(doc);
    expect(words(doc)).toEqual(["Bracket"]);
    expect(misplaced(doc)).toEqual([]);
  });

  test("a part with no room for it is left without, and named in the report", () => {
    const doc = board();
    rect(doc, 0, 0, 20, 8, "Spacer");
    rect(doc, 100, 0, 200, 100, "Plate");
    expect(engravePartNames(doc)).toEqual({
      labelled: 1,
      changed: 1,
      skipped: [{ name: "Spacer", reason: "no-room" }],
    });
    expect(words(doc)).toEqual(["Plate"]);
  });

  test("a tall narrow part has its name run up it", () => {
    const doc = board();
    rect(doc, 0, 0, 20, 400, "Upright");
    engravePartNames(doc);
    expect(partLabels(doc)[0].angle).toBeCloseTo(Math.PI / 2);
  });
});

describe("the toolpath", () => {
  test("is one, before the parts are cut free, and the pre-flight has nothing new to say", () => {
    const { doc } = cabinet();
    const lint = () =>
      lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);
    const before = lint();
    engravePartNames(doc);
    const labels = labelOp(doc);
    expect(labels).toMatchObject({ type: "engrave", toolType: "v-bit", depth: -0.4 });
    expect(labels.entityIds).toHaveLength(partLabels(doc).length);
    const stock = { thickness: doc.stockThickness, isLaser: false };
    const first = doc.operations.findIndex((o) => seversOutline(o, stock));
    expect(first, "control: something frees the parts").toBeGreaterThan(-1);
    expect(doc.operations.indexOf(labels)).toBeLessThan(first);
    expect(lint().filter((c) => !before.includes(c))).toEqual([]);
  });

  test("is quick: one line round the letters, with the V-bit everybody starts with", () => {
    const { doc } = cabinet();
    // The built-in 60° bit. Its tiny tip is what makes the app cap a pass at 0.05 mm.
    const bit: ToolDef = {
      id: "builtin-vbit-60",
      name: "60° V-Bit",
      toolType: "v-bit",
      diameter: 0.1,
      vAngle: 60,
      feedrate: 800,
      plungeRate: 200,
      spindleSpeed: 18000,
      safeZ: 5,
    };
    engravePartNames(doc, { library: [bit] });
    const labels = labelOp(doc);
    expect(labels.toolId, "control: a library bit").toBeDefined();
    const { seconds } = estimateGCodeTime(generateGCode([labels], doc));
    expect(seconds / partLabels(doc).length).toBeLessThan(60);
  });

  test("does not go through a thin sheet", () => {
    const doc = board();
    doc.stockThickness = 0.6;
    rect(doc, 0, 0, 200, 100, "Plate");
    engravePartNames(doc);
    expect(labelOp(doc).depth).toBeCloseTo(-0.2);
  });

  test("on a laser it is a light mark, not a cut", () => {
    const doc = board();
    doc.machineKind = "laser";
    rect(doc, 0, 0, 200, 100, "Plate");
    engravePartNames(doc);
    expect(labelOp(doc)).toMatchObject({ type: "score", laserPower: 15 });
    expect(generateGCode(doc.operations, doc)).toMatch(/G0?1/);
  });
});

describe("run again", () => {
  const labelledCabinet = () => {
    const c = cabinet();
    engravePartNames(c.doc);
    return c;
  };

  test("nothing changes when nothing has", () => {
    const { doc } = labelledCabinet();
    const state = () => JSON.stringify(serializeDoc(doc, "x").entities);
    const was = state();
    const ops = doc.operations.length;
    expect(engravePartNames(doc)).toMatchObject({ labelled: 5, changed: 0 });
    expect(state()).toBe(was);
    expect(doc.operations).toHaveLength(ops);
  });

  test("a label moved by hand is left where it was put", () => {
    const { doc } = labelledCabinet();
    const label = partLabels(doc)[0];
    label.translate({ x: 30, y: 12 });
    const at = { ...label.position };
    engravePartNames(doc);
    expect(partLabels(doc)[0].position).toEqual(at);
  });

  test("a new part joins the toolpath there is, and one that is gone leaves it", () => {
    const { doc } = labelledCabinet();
    const ops = doc.operations.length;
    const door = rect(doc, 4000, 4000, 300, 200, "Door");
    expect(engravePartNames(doc)).toMatchObject({ labelled: 6, changed: 1 });
    expect(doc.operations).toHaveLength(ops);
    expect(labelOp(doc).entityIds).toHaveLength(6);
    doc.batchRemove([door.id]);
    expect(words(doc), "control: it is left behind").toContain("Door");
    engravePartNames(doc);
    expect(words(doc)).not.toContain("Door");
    expect(labelOp(doc).entityIds).toHaveLength(5);
  });

  test("after a rebuild put a dado under it, the label moves off", () => {
    const { doc, feature } = labelledCabinet();
    regenerateFeature(doc, feature.id, { shelfCount: 4, height: 500 });
    expect(misplaced(doc), "control: some are in the way now").not.toEqual([]);
    engravePartNames(doc);
    expect(misplaced(doc)).toEqual([]);
  });

  test("still found after save and open", () => {
    const { doc } = labelledCabinet();
    const back = board();
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "x"))));
    expect(back.layers.map((l) => l.name)).toContain(PART_LABEL_LAYER);
    expect(engravePartNames(back)).toMatchObject({ labelled: 5, changed: 0 });
  });

  test("and Nest carries each label along with its part, turned with it", () => {
    const { doc } = labelledCabinet();
    const scan = scanParts(doc);
    const items = nestItemsOf(scan, doc, grainTurns(doc, scan, "x").turns);
    const sheet = { sheetW: 1220, sheetH: 610 };
    const opts = { ...sheet, spacing: 7, margin: 10, rotations: [0, 90, 180, 270] };
    const res = nestParts(items, opts);
    applyNest(doc, scan, res.placements, { origin: { x: 0, y: 0 }, ...sheet, gap: 50 });
    expect(res.placements.some((p) => p.angle % 180 === 90), "control: some turned").toBe(true);
    expect(misplaced(doc)).toEqual([]);
    expect(engravePartNames(doc)).toMatchObject({ labelled: 5, changed: 0 });
  });
});

describe("the names", () => {
  test("a part nobody named gets one, and the list says the same as the wood", () => {
    const doc = board();
    rect(doc, 0, 0, 20, 8);
    rect(doc, 100, 0, 200, 100);
    rect(doc, 400, 0, 300, 100);
    engravePartNames(doc);
    expect(listParts(doc).map((r) => r.name)).toEqual(["Part 1", "Part 2", "Part 3"]);
    expect(words(doc)).toEqual(["Part 2", "Part 3"]);
    // A later one does not take a number that is already on a piece of wood.
    rect(doc, 800, 0, 250, 90);
    engravePartNames(doc);
    expect(words(doc)).toEqual(["Part 2", "Part 3", "Part 4"]);
  });

  test("letters the fonts do not have are reported, not cut as empty boxes", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "棚板");
    rect(doc, 400, 0, 200, 100);
    const done = engravePartNames(doc, { unnamed: (n) => `パーツ ${n}` });
    expect(done.skipped).toEqual([{ name: "棚板", reason: "no-letters" }]);
    expect(words(doc)).toEqual(["Part 1"]);
  });

  test("renaming a part renames what is engraved on it, and labels no others", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 100, "Door");
    engravePartNames(doc);
    rect(doc, 400, 0, 200, 100, "Drawer");
    nameParts(doc, listParts(doc)[0].parts, "Left door");
    updatePartNames(doc);
    expect(words(doc)).toEqual(["Left door"]);
    // One with nowhere to go is taken off, not left saying the old name.
    nameParts(doc, listParts(doc)[0].parts, "A name much too long to ever fit ".repeat(8));
    expect(updatePartNames(doc).skipped).toHaveLength(1);
    expect(words(doc)).toEqual([]);
  });
});
