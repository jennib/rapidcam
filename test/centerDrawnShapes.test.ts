/**
 * Center moves the slot, not the part.
 *
 * A slot drawn with the Slot tool is two arcs and two lines, and none of them is
 * its middle. Center took whatever has no middle for the thing to centre in, so a
 * plate picked together with such a slot jumped 32 mm to it (v3 benchmark, D1).
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { applyRotate, selectionBounds } from "../src/core/transform";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { t } from "../src/i18n";
import { applyFile, parseRcam, serializeDoc } from "../src/io/fileio";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { CADDocument } from "../src/model/document";
import {
  ArcEntity,
  CircleEntity,
  EllipseEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RasterImageEntity,
  RectEntity,
} from "../src/model/entities";
import { type CommandContext, command } from "../src/shell/commands";
import { type PinMap, solve, solveConverged } from "../src/solver/solver";
import { canCenter } from "../src/tools/centerCommand";
import { SlotTool } from "../src/tools/slotTool";
import type { ToolContext } from "../src/tools/tool";

const at = (x: number, y: number): Vec2 => ({ x, y });
const newDoc = () => new CADDocument({ width: 600, height: 400 }, "mm");
const rect = (doc: CADDocument, x: number, y: number, w: number, h: number) =>
  doc.add(new RectEntity(at(x, y), at(x + w, y + h))) as RectEntity;
const circle = (doc: CADDocument, x: number, y: number, r: number) =>
  doc.add(new CircleEntity(at(x, y), r)) as CircleEntity;

/** A slot as the tool draws it. */
function slot(doc: CADDocument, c1: Vec2, c2: Vec2, r: number): Entity[] {
  const had = new Set(doc.entities);
  const ctx = {
    doc,
    pushHistory() {},
    solve: () => solve(doc),
    requestRender() {},
    closeTypeToDraw() {},
  } as unknown as ToolContext;
  const tool = new SlotTool() as unknown as {
    createSlot(c1: Vec2, c2: Vec2, r: number, ctx: ToolContext): void;
  };
  tool.createSlot(c1, c2, r, ctx);
  return doc.entities.filter((e) => !had.has(e));
}

/** An outline of lines, joined at the corners as the Line tool leaves them. */
function outline(doc: CADDocument, pts: Vec2[], joined = true): LineEntity[] {
  const lines = pts.map(
    (p, i) => doc.add(new LineEntity(p, pts[(i + 1) % pts.length])) as LineEntity,
  );
  if (joined)
    lines.forEach((l, i) => {
      const next = lines[(i + 1) % lines.length];
      doc.addConstraint(
        makeConstraint("coincident", {
          points: [
            { entityId: l.id, key: "b" },
            { entityId: next.id, key: "a" },
          ],
        }),
      );
    });
  return lines;
}
const corners = (x: number, y: number, w: number, h: number) => [
  at(x, y),
  at(x + w, y),
  at(x + w, y + h),
  at(x, y + h),
];

const round = (v: number) => Math.round(v * 1000) / 1000 + 0;
/** `[x, y, width, height]` of it all, to a thousandth. */
const box = (ents: Entity | Entity[]): number[] => {
  const b = selectionBounds([ents].flat())!;
  return [b.min.x, b.min.y, b.max.x - b.min.x, b.max.y - b.min.y].map(round);
};
const middle = (ents: Entity | Entity[]): number[] => {
  const b = selectionBounds([ents].flat())!;
  return [round((b.min.x + b.max.x) / 2), round((b.min.y + b.max.y) / 2)];
};

/** Still a slot: both caps half a circle of radius `r`, both sides `length`. */
function expectSlot(ents: Entity[], length: number, r: number): void {
  for (const e of ents) {
    if (e instanceof ArcEntity) {
      expect(e.radius).toBeCloseTo(r, 3);
      const sweep = (e.endAngle - e.startAngle + 4 * Math.PI) % (2 * Math.PI);
      expect(sweep).toBeCloseTo(Math.PI, 3);
    } else expect((e as LineEntity).length).toBeCloseTo(length, 3);
  }
  const ends = ents.flatMap((e) =>
    e instanceof LineEntity ? [e.a, e.b] : [e.getPoint("start"), e.getPoint("end")],
  );
  for (const p of ends)
    expect(ends.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-2)).toHaveLength(2);
}

type Id = "center-h" | "center-v" | "center-both";

/** Press it, as the bar does. */
function centre(doc: CADDocument, picked: Entity[], id: Id = "center-both") {
  for (const e of doc.entities) e.selected = picked.includes(e);
  const said: string[] = [];
  let undone = 0;
  let pushed = 0;
  let ok = true;
  command(id).run({
    doc,
    pushHistory: () => pushed++,
    undo: () => undone++,
    solve: () => {
      ok = solveConverged(solve(doc));
    },
    lastSolveConverged: () => ok,
    flash: (m: string) => said.push(m),
  } as unknown as CommandContext);
  return { said, undone, pushed };
}

describe("a slot from the Slot tool, and the plate it is in", () => {
  /** The motor mount: an 80 x 60 plate, a bore, and a slot off to one side. */
  function mount(deg = 0) {
    const doc = newDoc();
    const plate = rect(doc, 10, 10, 80, 60);
    const bore = circle(doc, 30, 50, 6);
    const a = (deg * Math.PI) / 180;
    const s = slot(doc, at(22, 24), at(22 + 14 * Math.cos(a), 24 + 14 * Math.sin(a)), 1.75);
    return { doc, plate, bore, s };
  }

  it("the slot goes to the middle and the plate stays", () => {
    for (const deg of [0, 30, 45, 90, 200])
      for (const id of ["center-h", "center-v", "center-both"] as const) {
        const { doc, plate, bore, s } = mount(deg);
        const was = middle(s);
        const { undone } = centre(doc, [plate, ...s], id);
        const label = `${id} at ${deg}`;
        expect(undone, label).toBe(0);
        expect(box(plate), label).toEqual([10, 10, 80, 60]);
        expect(box(bore), label).toEqual([24, 44, 12, 12]);
        const now = middle(s);
        expect(now[0], label).toBeCloseTo(id === "center-v" ? was[0] : 50, 2);
        expect(now[1], label).toBeCloseTo(id === "center-h" ? was[1] : 40, 2);
        expectSlot(s, 14, 1.75);
      }
  });

  it("one click picks one line of the slot: all of it moves", () => {
    for (const i of [0, 1, 2, 3]) {
      const { doc, plate, s } = mount();
      centre(doc, [plate, s[i]]);
      expect(box(plate)).toEqual([10, 10, 80, 60]);
      expect(middle(s)).toEqual([50, 40]);
      expectSlot(s, 14, 1.75);
    }
  });

  it("a hole picked with them is centred too", () => {
    const { doc, plate, bore, s } = mount();
    centre(doc, [plate, bore, ...s]);
    expect(box(plate)).toEqual([10, 10, 80, 60]);
    expect(middle(bore)).toEqual([50, 40]);
    expect(middle(s)).toEqual([50, 40]);
  });

  it("a slot drawn beside the plate comes to it", () => {
    const doc = newDoc();
    const plate = rect(doc, 10, 10, 80, 60);
    const s = slot(doc, at(150, 100), at(170, 100), 3);
    centre(doc, [plate, ...s]);
    expect(box(plate)).toEqual([10, 10, 80, 60]);
    expect(middle(s)).toEqual([50, 40]);
  });

  it("in a round plate as well", () => {
    const doc = newDoc();
    const plate = circle(doc, 100, 100, 50);
    const s = slot(doc, at(70, 90), at(84, 90), 2);
    centre(doc, [plate, ...s]);
    expect(box(plate)).toEqual([50, 50, 100, 100]);
    expect(middle(s)).toEqual([100, 100]);
    expectSlot(s, 14, 2);
  });

  it("stays in the middle when the plate changes size, and keeps its own", () => {
    const { doc, plate, s } = mount();
    centre(doc, [plate, ...s]);
    const width = makeDimension("horizontal", {
      points: [
        { entityId: plate.id, key: "bl" },
        { entityId: plate.id, key: "br" },
      ],
      value: 120,
      offset: 10,
    });
    doc.dimensions.push(width);
    expect(solveConverged(solve(doc))).toBe(true);
    expect(box(plate)[2]).toBeCloseTo(120, 2);
    expect(middle(s)[0]).toBeCloseTo(middle(plate)[0], 2);
    expect(middle(s)[1]).toBeCloseTo(middle(plate)[1], 2);
    expectSlot(s, 14, 1.75);
  });

  it("goes along when the plate is dragged", () => {
    const { doc, plate, s } = mount();
    centre(doc, [plate, ...s]);
    const from = plate.dofPoints().map((p) => ({ key: p.key, pos: { ...p.pos } }));
    for (let i = 1; i <= 10; i++) {
      const pins: PinMap = new Map(
        from.map((p) => [`${plate.id}:${p.key}`, at(p.pos.x + 4 * i, p.pos.y + 2 * i)]),
      );
      solve(doc, pins);
    }
    solve(doc);
    expect(box(plate)).toEqual([50, 30, 80, 60]);
    expect(middle(s)[0]).toBeCloseTo(90, 2);
    expect(middle(s)[1]).toBeCloseTo(60, 2);
    expectSlot(s, 14, 1.75);
  });

  it("asked again, it says it is centred already", () => {
    const { doc, plate, s } = mount();
    centre(doc, [plate, ...s]);
    const { said, pushed } = centre(doc, [plate, ...s]);
    expect(pushed).toBe(0);
    expect(said).toEqual([t("commandMsgs.alreadyCentred")]);
  });

  it("centred one way only, it is still in the middle once it is turned", () => {
    const { doc, plate, s } = mount();
    centre(doc, [plate, ...s], "center-h");
    applyRotate(s, 0, 0, Math.PI / 3, (was, now) => {
      doc.entities[doc.entities.findIndex((e) => e.id === was.id)] = now;
    });
    solve(doc);
    const now = s.map((e) => doc.entities.find((x) => x.id === e.id)!);
    expect(middle(now)[0]).toBeCloseTo(50, 2);
    expect(box(plate)).toEqual([10, 10, 80, 60]);
    expectSlot(now, 14, 1.75);
  });

  it("an outline held by its left side is not stretched to centre it", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    // Its left side comes first: that one would keep its length.
    const o = outline(doc, [at(120, 140), at(120, 110), at(150, 110), at(150, 140)]);
    o.forEach((l, i) => {
      doc.addConstraint(makeConstraint(i % 2 ? "horizontal" : "vertical", { entities: [l.id] }));
    });
    doc.dimensions.push(
      makeDimension("horizontal", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: o[0].id, key: "a" },
        ],
        value: 20,
        offset: 10,
      }),
    );
    expect(solveConverged(solve(doc))).toBe(true);
    const { undone, said } = centre(doc, [plate, ...o], "center-h");
    expect(undone).toBe(1);
    expect(said).toEqual([t("commandMsgs.alreadyPositioned")]);
  });

  it("a slot that a dimension holds by one side is not stretched", () => {
    const { doc, plate, s } = mount();
    const side = s.find((e) => e instanceof LineEntity)!;
    doc.dimensions.push(
      makeDimension("horizontal", {
        points: [
          { entityId: plate.id, key: "bl" },
          { entityId: side.id, key: "a" },
        ],
        value: 12,
        offset: 10,
      }),
    );
    expect(solveConverged(solve(doc))).toBe(true);
    const { undone, pushed, said } = centre(doc, [plate, ...s], "center-h");
    expect(undone).toBe(pushed);
    expect(said).not.toEqual([t("commandMsgs.centredH")]);
  });
});

describe("a part drawn with lines, or read from a DXF", () => {
  it("is what the slot is centred in", () => {
    for (const make of [
      (doc: CADDocument) => outline(doc, corners(100, 100, 200, 120)),
      (doc: CADDocument) => [doc.add(new PolylineEntity(corners(100, 100, 200, 120), true))],
    ]) {
      const doc = newDoc();
      const part: Entity[] = make(doc);
      const s = slot(doc, at(130, 120), at(160, 120), 4);
      for (const e of doc.entities) e.selected = part.includes(e) || s.includes(e);
      expect(canCenter(doc)).toBe(true);
      centre(doc, [...part, ...s]);
      expect(box(part)).toEqual([100, 100, 200, 120]);
      expect(middle(s)).toEqual([200, 160]);
      expectSlot(s, 30, 4);
    }
  });

  it("a hole and a slot picked with it are both centred", () => {
    const doc = newDoc();
    const part = outline(doc, corners(100, 100, 200, 120));
    const hole = circle(doc, 250, 200, 5);
    const s = slot(doc, at(130, 120), at(160, 120), 4);
    centre(doc, [...part, hole, ...s]);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(middle(hole)).toEqual([200, 160]);
    expect(middle(s)).toEqual([200, 160]);
  });

  it("a hexagon goes to the middle of a rectangle, not the other way round", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const pts = [0, 1, 2, 3, 4, 5].map((i) =>
      at(150 + 10 * Math.cos((i * Math.PI) / 3), 140 + 10 * Math.sin((i * Math.PI) / 3)),
    );
    const hex = doc.add(new PolylineEntity(pts, true));
    const size = box(hex).slice(2);
    centre(doc, [plate, hex]);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(middle(hex)).toEqual([200, 160]);
    expect(box(hex).slice(2)).toEqual(size);
  });

  it("a triangle is centred by its box, on both axes", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const tri = outline(doc, [at(120, 110), at(150, 110), at(128, 140)]);
    centre(doc, [plate, ...tri]);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(middle(tri)).toEqual([200, 160]);
    expect(box(tri).slice(2)).toEqual([30, 30]);
  });

  it("a shape in an inner outline is centred in that one, and that one stays", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const inner = doc.add(new PolylineEntity(corners(120, 110, 40, 30), true));
    const hole = circle(doc, 130, 120, 3);
    centre(doc, [plate, inner, hole]);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(box(inner)).toEqual([120, 110, 40, 30]);
    expect(middle(hole)).toEqual([140, 125]);
  });
});

describe("what can't be centred as it is says so, and nothing moves", () => {
  it("lines that only touch", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const loose = outline(doc, corners(120, 110, 30, 10), false);
    const { said, pushed } = centre(doc, [plate, ...loose]);
    expect(said).toEqual([t("toolMsgs.centreOutline")]);
    expect(pushed).toBe(0);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(box(loose)).toEqual([120, 110, 30, 10]);
  });

  it("a D: nothing on it is halfway across", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const arc = doc.add(new ArcEntity(at(140, 140), 10, -Math.PI / 2, Math.PI / 2));
    const flat = doc.add(new LineEntity(at(140, 150), at(140, 130)));
    for (const [k, l] of [
      ["end", "a"],
      ["start", "b"],
    ])
      doc.addConstraint(
        makeConstraint("coincident", {
          points: [
            { entityId: arc.id, key: k },
            { entityId: flat.id, key: l },
          ],
        }),
      );
    const { said, pushed } = centre(doc, [plate, arc, flat], "center-h");
    expect(said).toEqual([t("toolMsgs.centreOutline")]);
    expect(pushed).toBe(0);
    // Up and down it is as good as any other.
    expect(centre(doc, [plate, arc, flat], "center-v").undone).toBe(0);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(middle([arc, flat])[1]).toBeCloseTo(160, 2);
  });
});

describe("what it did before, it still does", () => {
  it("a hole goes to the middle of a line", () => {
    const doc = newDoc();
    const l = doc.add(new LineEntity(at(100, 100), at(180, 100)));
    const hole = circle(doc, 50, 50, 10);
    centre(doc, [l, hole]);
    expect(middle(hole)).toEqual([140, 100]);
    expect(middle(l)).toEqual([140, 100]);
  });

  it("a part goes to a construction line drawn for it", () => {
    const doc = newDoc();
    const axis = doc.add(new LineEntity(at(300, 0), at(300, 400)));
    axis.isConstruction = true;
    const plate = rect(doc, 100, 100, 200, 120);
    centre(doc, [axis, plate], "center-h");
    expect(middle(plate)[0]).toBeCloseTo(300, 2);
    expect(middle(axis)[0]).toBeCloseTo(300, 6);
  });

  it("also when that line lies inside the part", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const axis = doc.add(new LineEntity(at(150, 120), at(150, 200)));
    axis.isConstruction = true;
    centre(doc, [axis, plate], "center-h");
    expect(middle(axis)[0]).toBeCloseTo(150, 6);
    expect(middle(plate)[0]).toBeCloseTo(150, 2);
  });

  it("a hole in one of two parts: the other part stays where it is", () => {
    const doc = newDoc();
    const parts = [
      doc.add(new PolylineEntity(corners(100, 100, 200, 120), true)),
      doc.add(new PolylineEntity(corners(350, 100, 100, 120), true)),
    ];
    const hole = circle(doc, 120, 110, 5);
    centre(doc, [...parts, hole]);
    expect(middle(hole)).toEqual([200, 160]);
    expect(box(parts[0])).toEqual([100, 100, 200, 120]);
    expect(box(parts[1])).toEqual([350, 100, 100, 120]);
  });

  it("a hole in neither of them goes to the middle of both", () => {
    const doc = newDoc();
    const parts = [
      doc.add(new PolylineEntity(corners(100, 100, 200, 120), true)),
      doc.add(new PolylineEntity(corners(350, 100, 100, 120), true)),
    ];
    const hole = circle(doc, 50, 50, 5);
    centre(doc, [...parts, hole]);
    expect(middle(hole)[0]).toBeCloseTo(275, 2);
    expect(middle(hole)[1]).toBeCloseTo(160, 2);
  });

  it("a hole goes to the one side of a part that was picked, not to the part", () => {
    const doc = newDoc();
    const part = outline(doc, corners(100, 100, 200, 120));
    const hole = circle(doc, 50, 50, 10);
    centre(doc, [part[0], hole]);
    expect(middle(hole)).toEqual([200, 100]);
    expect(box(part)).toEqual([100, 100, 200, 120]);
  });

  it("two parts side by side: each hole goes to the middle of its own", () => {
    const doc = newDoc();
    const parts = [100, 350].map((x) =>
      doc.add(new PolylineEntity(corners(x, 100, x === 100 ? 200 : 100, 120), true)),
    );
    const holes = [circle(doc, 120, 110, 5), circle(doc, 360, 110, 5)];
    centre(doc, [...parts, ...holes]);
    expect(parts.map(box)).toEqual([
      [100, 100, 200, 120],
      [350, 100, 100, 120],
    ]);
    expect(holes.map(middle)).toEqual([
      [200, 160],
      [400, 160],
    ]);
  });

  it("an ellipse has a middle like a circle", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const oval = doc.add(new EllipseEntity(at(130, 130), 20, 10, 0.4));
    centre(doc, [plate, oval]);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(middle(oval)).toEqual([200, 160]);
  });

  it("text longer than the box drawn round it is what moves", () => {
    const doc = newDoc();
    const frame = outline(doc, corners(100, 100, 40, 10));
    const picture = doc.add(new RasterImageEntity("none", at(150, 20), 200, 100, 0));
    centre(doc, [...frame, picture]);
    expect(box(frame)).toEqual([100, 100, 40, 10]);
    expect(middle(picture)).toEqual([120, 105]);
  });

  it("the ends of a mark in the plate: the mark moves, the plate stays", () => {
    const doc = newDoc();
    const plate = rect(doc, 100, 100, 200, 120);
    const mark = doc.add(new LineEntity(at(120, 120), at(150, 130)));
    centre(doc, [plate, mark]);
    expect(box(plate)).toEqual([100, 100, 200, 120]);
    expect(middle(mark)).toEqual([200, 160]);
  });
});

it("a slot is centred in the one wall of a box it is in", () => {
  const doc = new CADDocument({ width: 1200, height: 900 }, "mm");
  doc.stockThickness = 6;
  const run = runGenerator(doc, GENERATORS["closed-box"], { length: 100, width: 60, height: 30 }, {});
  const wall = doc.entities.find((e) => /wall/i.test(e.name ?? ""))!;
  const members = doc.groups.find((g) => g.id === run.feature.groupId)!.entityIds;
  const [x, y, w, h] = box(wall);
  const s = slot(doc, at(x + 14, y + 12), at(x + 22, y + 12), 1.75);
  const { undone } = centre(
    doc,
    doc.entities.filter((e) => s.includes(e) || members.includes(e.id)),
  );
  expect(undone).toBe(0);
  expect(box(wall)).toEqual([x, y, w, h]);
  expect(middle(s)[0]).toBeCloseTo(x + w / 2, 2);
  expect(middle(s)[1]).toBeCloseTo(y + h / 2, 2);
  expectSlot(s, 8, 1.75);
});

it("a point that is gone leaves the slot where it is", () => {
  const doc = newDoc();
  const plate = rect(doc, 10, 10, 80, 60);
  const s = slot(doc, at(22, 24), at(36, 24), 1.75);
  centre(doc, [plate, ...s]);
  const c = doc.constraints.find((x) => x.type === "center")!;
  expect(c.points).toHaveLength(4);
  // Held by the point that is left, the slot would jump by half its length.
  c.points[3] = { entityId: c.points[3].entityId, key: "no-such-point" };
  solve(doc);
  expect(middle(s)).toEqual([50, 40]);
});

it("is still centred after saving and opening", () => {
  const doc = newDoc();
  const plate = rect(doc, 10, 10, 80, 60);
  const s = slot(doc, at(22, 24), at(36, 24), 1.75);
  centre(doc, [plate, ...s]);
  const back = newDoc();
  applyFile(back, parseRcam(JSON.stringify(serializeDoc(doc, "mount"))));
  const find = (e: Entity) => back.entities.find((x) => x.id === e.id)!;
  (find(plate) as RectEntity).translate({ x: 25, y: 5 });
  solve(back);
  expect(middle(s.map(find))).toEqual(middle(find(plate)));
  expectSlot(s.map(find), 14, 1.75);
});
