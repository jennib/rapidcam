/**
 * The list of parts: what each is called, how big it is, how many there are.
 *
 * A part's name is the name of the shape that draws its outline, which is also
 * what the Design Tree shows, so there is one name and nothing to keep in step.
 * That only works if the name survives what people do to a part: copy it, turn
 * it, rebuild it from its generator. Each of those is driven here.
 */
import { describe, expect, test } from "vitest";
import { listParts, nameParts, type PartRow } from "../src/cam/parts";
import { DEFAULTS, type CAMOperation } from "../src/cam/types";
import { applyRotate } from "../src/core/transform";
import { GENERATORS, regenerateFeature, runGenerator } from "../src/generators/index";
import { applyFile, serializeDoc } from "../src/io/fileio";
import { SnapEngine } from "../src/input/snapping";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  BezierEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { createLinearPattern } from "../src/model/patternEngine";
import { Clipboard } from "../src/shell/clipboard";
import { booleanSelected } from "../src/tools/booleanCommand";
import { explodeSelected } from "../src/tools/explodeCommand";
import { joinSelected } from "../src/tools/joinCommand";
import { mirrorEntity } from "../src/tools/mirrorTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";
import { TrimTool } from "../src/tools/trimTool";

function board(width = 1200, height = 1200): CADDocument {
  const doc = new CADDocument({ width, height });
  doc.stockThickness = 18;
  return doc;
}

const rect = (doc: CADDocument, x: number, y: number, w: number, h: number, name?: string) => {
  const e = doc.add(new RectEntity({ x, y }, { x: x + w, y: y + h }));
  if (name) e.name = name;
  return e;
};

/** Four separate lines round a rectangle, as a DXF or the Line tool leaves it. */
const frame = (doc: CADDocument, x: number, y: number, w: number, h: number) => {
  const p = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return p.map((a, i) => doc.add(new LineEntity({ ...a }, { ...p[(i + 1) % 4] })));
};

const turn = (doc: CADDocument, ents: Entity[], deg: number) =>
  applyRotate([...ents], 300, 300, (deg * Math.PI) / 180, (oldE, newE) => {
    doc.entities[doc.entities.indexOf(oldE)] = newE;
  });

/** "name count length x width", the row as a person reads it. */
const read = (rows: PartRow[]) =>
  rows.map(
    (r) =>
      `${r.name ?? `#${r.number}`} x${r.parts.length} ${r.length.toFixed(1)} x ${r.width.toFixed(1)}`,
  );
const names = (doc: CADDocument) => listParts(doc).map((r) => r.name);

const cut = (side: "outside" | "inside", ids: string[]): CAMOperation =>
  ({
    ...DEFAULTS,
    id: `op-${side}`,
    name: side,
    type: "profile",
    side,
    entityIds: ids,
  }) as CAMOperation;

describe("what is in the list", () => {
  test("one row for each different part, counting the ones that are the same", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 200);
    doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
    rect(doc, 0, 300, 100, 80);
    rect(doc, 200, 300, 100, 80);
    expect(read(listParts(doc))).toEqual(["#1 x1 300.0 x 200.0", "#2 x2 100.0 x 80.0"]);
  });

  test("in the order they were drawn, not by size", () => {
    const doc = board();
    rect(doc, 0, 300, 100, 80);
    rect(doc, 0, 0, 300, 200);
    expect(read(listParts(doc))).toEqual(["#1 x1 100.0 x 80.0", "#2 x1 300.0 x 200.0"]);
  });

  test("the same size with different holes is a different part", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 200);
    rect(doc, 0, 300, 300, 200);
    doc.add(new CircleEntity({ x: 50, y: 50 }, 5));
    expect(read(listParts(doc))).toEqual(["#1 x1 300.0 x 200.0", "#2 x1 300.0 x 200.0"]);
  });

  test("a part lying the other way round is the same part", () => {
    const doc = board();
    rect(doc, 0, 0, 300, 200);
    rect(doc, 400, 0, 200, 300);
    expect(read(listParts(doc))).toEqual(["#1 x2 300.0 x 200.0"]);
  });

  test("the size is the board you need, however the part is turned", () => {
    for (const deg of [0, 1, 17, 45, 90, 133]) {
      const doc = board();
      turn(doc, [rect(doc, 200, 200, 300, 200)], deg);
      expect(read(listParts(doc)), `turned ${deg}`).toEqual(["#1 x1 300.0 x 200.0"]);
    }
  });

  test("an L-shaped part is measured along its edges, not across its corner", () => {
    for (const deg of [0, 30]) {
      const doc = board();
      const pts = [
        [0, 0],
        [400, 0],
        [400, 40],
        [40, 40],
        [40, 300],
        [0, 300],
      ].map(([x, y]) => ({ x: x + 100, y: y + 100 }));
      turn(doc, [doc.add(new PolylineEntity(pts, true))], deg);
      expect(read(listParts(doc)), `turned ${deg}`).toEqual(["#1 x1 400.0 x 300.0"]);
    }
  });

  test("a disc is as wide as its diameter exactly", () => {
    const doc = board();
    doc.add(new CircleEntity({ x: 100, y: 100 }, 37.3));
    const [row] = listParts(doc);
    expect(row.length).toBeCloseTo(74.6, 6);
    expect(row.width).toBeCloseTo(74.6, 6);
  });

  test("nothing drawn, nothing listed", () => {
    expect(listParts(board())).toEqual([]);
  });
});

describe("a part as big as the stock", () => {
  const plate = () => {
    const doc = board(600, 400);
    doc.stockRect = { x: 0, y: 0, width: 600, height: 400 };
    const outline = rect(doc, 0, 0, 600, 400);
    return { doc, outline };
  };

  test("alone on the sheet, it is a part", () => {
    expect(read(listParts(plate().doc))).toEqual(["#1 x1 600.0 x 400.0"]);
  });

  test("with holes drilled in it, it is one part and not its holes", () => {
    const { doc } = plate();
    for (const x of [50, 550]) doc.add(new CircleEntity({ x, y: 50 }, 4));
    expect(read(listParts(doc))).toEqual(["#1 x1 600.0 x 400.0"]);
  });

  test("cut out on the outside, it is one part whatever is inside it", () => {
    const { doc, outline } = plate();
    const window = rect(doc, 100, 100, 200, 100);
    doc.operations.push(cut("inside", [window.id]), cut("outside", [outline.id]));
    expect(read(listParts(doc))).toEqual(["#1 x1 600.0 x 400.0"]);
  });

  test("control: a sheet with discs cut out of it is still the sheet", () => {
    const { doc } = plate();
    const discs = [100, 300].map((x) => doc.add(new CircleEntity({ x, y: 100 }, 40)).id);
    doc.operations.push(cut("outside", discs));
    expect(read(listParts(doc))).toEqual(["#1 x2 80.0 x 80.0"]);
  });

  test("control: a sheet with parts drawn on it is still the sheet", () => {
    const { doc } = plate();
    rect(doc, 20, 20, 200, 100);
    expect(read(listParts(doc))).toEqual(["#1 x1 200.0 x 100.0"]);
  });
});

describe("naming", () => {
  test("a name given to the row names every part in it, and the shape itself", () => {
    const doc = board();
    const a = rect(doc, 0, 0, 100, 80);
    const b = rect(doc, 200, 0, 100, 80);
    nameParts(doc, listParts(doc)[0].parts, "Shelf");
    expect([a.name, b.name]).toEqual(["Shelf", "Shelf"]);
    expect(read(listParts(doc))).toEqual(["Shelf x2 100.0 x 80.0"]);
  });

  test("clearing it goes back to a number", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80, "Shelf");
    nameParts(doc, listParts(doc)[0].parts, "");
    expect(read(listParts(doc))).toEqual(["#1 x1 100.0 x 80.0"]);
  });

  test("the same name on two sizes is two rows; two names on one size are two rows", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80, "Shelf");
    rect(doc, 200, 0, 120, 80, "Shelf");
    rect(doc, 400, 0, 100, 80, "Door");
    expect(read(listParts(doc))).toEqual([
      "Shelf x1 100.0 x 80.0",
      "Shelf x1 120.0 x 80.0",
      "Door x1 100.0 x 80.0",
    ]);
  });

  test("an outline of separate lines takes a name, and keeps it when one line goes", () => {
    const doc = board();
    const lines = frame(doc, 0, 0, 100, 80);
    nameParts(doc, listParts(doc)[0].parts, "Shelf");
    expect(names(doc)).toEqual(["Shelf"]);
    doc.remove(lines[2].id);
    doc.add(new LineEntity({ x: 100, y: 80 }, { x: 0, y: 80 }));
    expect(names(doc)).toEqual(["Shelf"]);
    nameParts(doc, listParts(doc)[0].parts, "");
    expect(names(doc)).toEqual([null]);
  });

  test("one line with a label of its own does not name the part, and keeps its label", () => {
    const doc = board();
    const [datum] = frame(doc, 0, 0, 100, 80);
    datum.name = "Datum edge";
    expect(names(doc)).toEqual([null]);
    nameParts(doc, listParts(doc)[0].parts, "Shelf");
    expect(names(doc)).toEqual(["Shelf"]);
    expect(datum.name).toBe("Datum edge");
  });

  const block = (id: string, name: string, ids: string[]) => ({
    id,
    name,
    entityIds: ids,
    rigid: true,
    origin: { x: 0, y: 0 },
    angle: 0,
  });

  test("a block is called what the block is called, and renaming it renames the block", () => {
    const doc = board();
    doc.groups.push(block("g", "Bracket", [rect(doc, 0, 0, 100, 80).id]));
    expect(names(doc)).toEqual(["Bracket"]);
    nameParts(doc, listParts(doc)[0].parts, "Hinge plate");
    expect(doc.groups[0].name).toBe("Hinge plate");
    expect(names(doc)).toEqual(["Hinge plate"]);
  });

  test("a block of holes inside a part does not name the part", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80);
    const hole = doc.add(new CircleEntity({ x: 20, y: 20 }, 4));
    doc.groups.push(block("g", "Hinge holes", [hole.id]));
    expect(names(doc)).toEqual([null]);
  });
});

describe("a name stays with the part", () => {
  const host = { pushHistory: () => {}, solve: () => {} };

  test("through copy and paste, and Duplicate", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80, "Shelf").selected = true;
    const clip = new Clipboard(doc, host);
    clip.copy();
    clip.paste({ x: 500, y: 500 });
    expect(read(listParts(doc))).toEqual(["Shelf x2 100.0 x 80.0"]);
    clip.duplicate();
    for (const e of doc.selected) e.translate({ x: 0, y: 300 });
    expect(read(listParts(doc))).toEqual(["Shelf x3 100.0 x 80.0"]);
  });

  test("through a turn that makes a rectangle a polyline, with its layer and lock", () => {
    const doc = board();
    const e = rect(doc, 200, 200, 100, 80, "Shelf");
    e.layerId = "layer-9";
    e.locked = true;
    turn(doc, [e], 30);
    const now = doc.entities.find((x) => x.id === e.id)!;
    expect(now.type, "control: it was replaced").toBe("polyline");
    expect([now.name, now.layerId, now.locked]).toEqual(["Shelf", "layer-9", true]);
  });

  test("onto a mirrored copy, whichever way it is mirrored", () => {
    const e = rect(board(), 200, 200, 100, 80, "Shelf");
    for (const b of [
      { x: 0, y: 10 },
      { x: 10, y: 7 },
    ])
      expect(mirrorEntity(e, { x: 0, y: 0 }, b)?.name).toBe("Shelf");
  });

  test("onto the copies of a pattern", () => {
    const doc = board();
    const e = rect(doc, 0, 0, 100, 80, "Shelf");
    createLinearPattern(doc, [e.id], { countX: 3, countY: 1, spacingX: 150, spacingY: 0 });
    expect(read(listParts(doc))).toEqual(["Shelf x3 100.0 x 80.0"]);
  });

  test("through Explode and Join", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80, "Shelf").selected = true;
    explodeSelected(doc);
    expect(doc.entities.filter((e) => e.type === "line"), "control").toHaveLength(4);
    expect(names(doc)).toEqual(["Shelf"]);
    joinSelected(doc);
    expect(doc.entities.filter((e) => e.type === "polyline"), "control").toHaveLength(1);
    expect(names(doc)).toEqual(["Shelf"]);
  });

  test("through a trim, on every piece it leaves", () => {
    const shapes: [string, Entity, { x: number; y: number }, number][] = [
      ["line", new LineEntity({ x: 0, y: 50 }, { x: 100, y: 50 }), { x: 50, y: 50 }, 2],
      ["rectangle", new RectEntity({ x: 0, y: 50 }, { x: 100, y: 90 }), { x: 50, y: 50 }, 1],
      ["circle", new CircleEntity({ x: 50, y: 80 }, 30), { x: 50, y: 50 }, 1],
      ["arc", new ArcEntity({ x: 50, y: 80 }, 30, Math.PI, 2 * Math.PI), { x: 50, y: 50 }, 2],
      [
        "curve",
        new BezierEntity({ x: 0, y: 50 }, { x: 33, y: 50 }, { x: 66, y: 50 }, { x: 100, y: 50 }),
        { x: 50, y: 50 },
        2,
      ],
    ];
    for (const [what, shape, at, pieces] of shapes) {
      const doc = board();
      doc.add(shape).name = "Shelf";
      // Two lines across it; the piece between them is the one clicked away.
      const fences = [40, 60].map((x) => doc.add(new LineEntity({ x, y: 30 }, { x, y: 70 })));
      const ctx = {
        doc,
        view: { scale: 1 },
        requestRender() {},
        solve() {},
        pushHistory() {},
        notify() {},
        setHint() {},
        snap: new SnapEngine(),
      } as unknown as ToolContext;
      new TrimTool().onPointerDown(
        { world: at, worldRaw: at, screen: at, snap: null, button: 0 } as ToolPointerEvent,
        ctx,
      );
      const left = doc.entities.filter((e) => e.id !== "__origin__" && !fences.includes(e as LineEntity));
      expect(left.map((e) => e.name), what).toEqual(Array(pieces).fill("Shelf"));
      // Control: it was cut, not left whole.
      expect(left.length > 1 || left[0].type !== shape.type, `${what} was cut`).toBe(true);
    }
  });

  test("onto the one shape a union or a cut leaves, from the right source", () => {
    for (const [op, expected] of [
      ["union", "Shelf"],
      ["subtract", "Shelf"],
      ["intersect", "Shelf"],
    ] as const) {
      const doc = board();
      rect(doc, 0, 0, 100, 80, "Shelf").selected = true;
      rect(doc, 60, 40, 100, 80, "Notch").selected = true;
      const before = new Set(doc.entities.map((e) => e.id));
      expect(booleanSelected(doc, op).created, op).toBe(1);
      expect(doc.entities.find((e) => !before.has(e.id))?.name, op).toBe(expected);
    }
  });

  test("control: a cut into an unnamed board does not take the cutter's name", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80).selected = true;
    rect(doc, 60, 40, 100, 80, "Notch").selected = true;
    const before = new Set(doc.entities.map((e) => e.id));
    booleanSelected(doc, "subtract");
    expect(doc.entities.find((e) => !before.has(e.id))?.name).toBeUndefined();
  });

  test("through save and open", () => {
    const doc = board();
    rect(doc, 0, 0, 100, 80, "Shelf");
    const back = board();
    applyFile(back, JSON.parse(JSON.stringify(serializeDoc(doc, "x"))));
    expect(names(back)).toEqual(["Shelf"]);
  });
});

describe("parts from a generator arrive named", () => {
  const cabinet = GENERATORS["cabinet-shelf"];
  const box = (doc: CADDocument) =>
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true });

  test("a box is its walls and its bottom", () => {
    const doc = board();
    box(doc);
    expect(names(doc).sort()).toEqual([
      "Back wall",
      "Bottom",
      "Front wall",
      "Left wall",
      "Right wall",
    ]);
  });

  test("a cabinet counts its shelves", () => {
    const doc = board(3000, 3000);
    runGenerator(doc, cabinet, { shelfCount: 3 }, { createOps: true });
    const rows = listParts(doc);
    expect(rows.map((r) => `${r.name} x${r.parts.length}`).sort()).toEqual([
      "Bottom x1",
      "Left side x1",
      "Right side x1",
      "Shelf x3",
      "Top x1",
    ]);
  });

  test("a generator that makes one part gives it the generator's name", () => {
    const doc = board();
    runGenerator(doc, GENERATORS["spur-gear"], {}, { createOps: true });
    expect(names(doc)).toEqual([GENERATORS["spur-gear"].name]);
  });

  test("every generator names every part it cuts out", () => {
    const unnamed: string[] = [];
    let seen = 0;
    for (const gen of Object.values(GENERATORS)) {
      if (gen.placement === "part") continue; // goes on a part, and is none: the next test
      const doc = board(3000, 3000);
      runGenerator(doc, gen, {}, { createOps: true });
      for (const n of names(doc)) {
        seen++;
        if (!n) unnamed.push(gen.id);
      }
    }
    expect(seen, "control: there were parts to name").toBeGreaterThan(20);
    expect(unnamed).toEqual([]);
  });

  test("holes put on a part are no part of their own, and leave its name alone", () => {
    const on = Object.values(GENERATORS).filter((g) => g.placement === "part");
    expect(on.map((g) => g.id)).toContain("hardware-holes"); // control
    for (const gen of on) {
      const doc = board();
      runGenerator(doc, GENERATORS["spur-gear"], { bore: 0 }, { createOps: true });
      const before = names(doc);
      expect(before).toHaveLength(1);
      runGenerator(doc, gen, {}, { createOps: true });
      expect(names(doc), gen.id).toEqual(before);
    }
  });

  test("your own name for one survives Edit…, and a new part gets its own", () => {
    const doc = board(3000, 3000);
    const { feature } = runGenerator(doc, cabinet, { shelfCount: 1 }, { createOps: true });
    const side = listParts(doc).find((r) => r.name === "Left side")!;
    nameParts(doc, side.parts, "Fridge side");
    regenerateFeature(doc, feature.id, { shelfCount: 3 });
    const after = listParts(doc);
    expect(after.map((r) => r.name)).toContain("Fridge side");
    expect(after.map((r) => r.name)).not.toContain("Left side");
    expect(after.find((r) => r.name === "Shelf")?.parts).toHaveLength(3);
  });

  test("a file saved before parts had names still shows them", () => {
    const doc = board();
    box(doc);
    for (const e of doc.entities) e.name = undefined;
    expect(names(doc)).toContain("Front wall");
  });

  test("a copy of the box keeps the names, and ungrouping it does too", () => {
    const doc = board(3000, 3000);
    box(doc);
    for (const e of doc.entities) e.selected = true;
    new Clipboard(doc, { pushHistory: () => {}, solve: () => {} }).duplicate();
    // Moved clear, so the copy's outlines are not on top of the first box's.
    for (const e of doc.selected) e.translate({ x: 1500, y: 0 });
    doc.features = [];
    doc.groups = [];
    expect(listParts(doc).find((r) => r.name === "Front wall")?.parts).toHaveLength(2);
  });
});
