/**
 * Placing a shape moves it; it does not stretch it.
 *
 * A 40 x 20 slot in a 200 x 120 part, set 30 mm from the part's left edge, came
 * out 75 wide in a part 165 wide: the solver moved the two edges the dimension
 * named and left the other edges where they were.
 */
import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { t } from "../src/i18n";
import { SnapEngine } from "../src/input/snapping";
import { type Constraint, makeConstraint, SEGMENT_SEP } from "../src/model/constraints";
import { type Dimension, makeDimension } from "../src/model/dimensions";
import { CADDocument, ORIGIN_ENTITY_ID, STOCK_ENTITY_ID } from "../src/model/document";
import {
  ArcEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { type CommandContext, command } from "../src/shell/commands";
import { carriedAlong, type Keep, placeFirst } from "../src/solver/placeFirst";
import { type PinMap, solve, solveConverged } from "../src/solver/solver";
import { DimensionTool } from "../src/tools/dimensionTool";
import { SelectTool } from "../src/tools/selectTool";
import type { ToolContext, ToolPointerEvent } from "../src/tools/tool";

const at = (x: number, y: number): Vec2 => ({ x, y });
const newDoc = () => new CADDocument({ width: 600, height: 400 }, "mm");
const rect = (doc: CADDocument, x: number, y: number, w: number, h: number) =>
  doc.add(new RectEntity(at(x, y), at(x + w, y + h))) as RectEntity;
const line = (doc: CADDocument, a: Vec2, b: Vec2) => doc.add(new LineEntity(a, b)) as LineEntity;
const circle = (doc: CADDocument, x: number, y: number, r: number) =>
  doc.add(new CircleEntity(at(x, y), r)) as CircleEntity;

type Ref = [Entity | string, string];
const points = (refs: Ref[]) =>
  refs.map(([e, key]) => ({ entityId: typeof e === "string" ? e : e.id, key }));
function dim(doc: CADDocument, type: Dimension["type"], refs: Ref[], value: number): Dimension {
  const d = makeDimension(type, { points: points(refs), value, offset: 10 });
  doc.dimensions.push(d);
  return d;
}
const relate = (doc: CADDocument, type: Constraint["type"], refs: Ref[], params?: number[]) =>
  doc.addConstraint(makeConstraint(type, { points: points(refs), params }));
const settles = (doc: CADDocument) => expect(solveConverged(solve(doc))).toBe(true);

/** `[x, y, width, height]`, to a thousandth. */
const box = (e: Entity): number[] => {
  const b = e.bounds();
  return [b.min.x, b.min.y, b.max.x - b.min.x, b.max.y - b.min.y].map(
    (v) => Math.round(v * 1000) / 1000,
  );
};
const size = (e: Entity) => box(e).slice(2);

const PART = [at(100, 100), at(300, 100), at(300, 220), at(100, 220)];
/** The 200 x 120 part as four lines, joined at the corners. */
function fourLines(doc: CADDocument, square = false): LineEntity[] {
  const lines = PART.map((p, i) => line(doc, p, PART[(i + 1) % 4]));
  lines.forEach((l, i) => {
    relate(doc, "coincident", [
      [l, "b"],
      [lines[(i + 1) % 4], "a"],
    ]);
    if (square)
      doc.addConstraint(makeConstraint(i % 2 ? "vertical" : "horizontal", { entities: [l.id] }));
  });
  return lines;
}

/** The pointer at `pos`, nothing snapped. */
const event = (pos: Vec2): ToolPointerEvent => ({
  world: pos,
  worldRaw: pos,
  screen: pos,
  snap: null,
  button: 0,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
});

/** The part and the slot in it, as they were found stretched. */
function partAndSlot() {
  const doc = newDoc();
  return { doc, part: rect(doc, 100, 100, 200, 120), slot: rect(doc, 200, 140, 40, 20) };
}

describe("a dimension between two shapes moves the one inside", () => {
  it("left edge to left edge", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([130, 140, 40, 20]);
  });

  it("whichever was picked first, and up as well as across", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "vertical", [[slot, "mid_b"], [part, "mid_b"]], 15);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([200, 115, 40, 20]);
  });

  it("to a round hole", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 200, 160, 4);
    dim(doc, "horizontal", [[part, "mid_l"], [hole, "c"]], 37);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(hole.center.x).toBeCloseTo(137, 4);
    expect(hole.radius).toBe(4);
  });

  it("in a part drawn as four lines, and as one outline", () => {
    for (const drawn of ["lines", "outline"]) {
      const doc = newDoc();
      const part: Entity[] =
        drawn === "lines" ? fourLines(doc) : [doc.add(new PolylineEntity(PART, true))];
      const slot = rect(doc, 200, 140, 40, 20);
      const before = part.map(box);
      const corner: Ref =
        part.length > 1 ? [part[3], "b"] : [part[0], (part[0] as PolylineEntity).dofPoints()[0].key];
      dim(doc, "horizontal", [corner, [slot, "bl"]], 30);
      settles(doc);
      expect(part.map(box), drawn).toEqual(before);
      expect(box(slot), drawn).toEqual([130, 140, 40, 20]);
    }
  });

  it("and again when the number is changed, with what hangs off the slot", () => {
    const { doc, part, slot } = partAndSlot();
    const d = dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    const hole = circle(doc, 260, 150, 3);
    dim(doc, "horizontal", [[slot, "mid_r"], [hole, "c"]], 20);
    settles(doc);
    d.value = 55;
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([155, 140, 40, 20]);
    expect(hole.center.x).toBeCloseTo(215, 4);
  });

  it("moves the loose one when the other is already placed", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 100);
    settles(doc);
    const loose = rect(doc, 250, 180, 10, 10);
    dim(doc, "horizontal", [[loose, "mid_l"], [slot, "mid_l"]], 20);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([200, 140, 40, 20]);
    expect(box(loose)).toEqual([220, 180, 10, 10]);
  });
});

describe("a dimension to what cannot move", () => {
  it("moves the part along the board, with its slot", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 100);
    doc.stockRect = { x: 50, y: 50, width: 500, height: 300 };
    dim(doc, "horizontal", [[STOCK_ENTITY_ID, "mid_l"], [part, "mid_l"]], 10);
    settles(doc);
    expect(box(part)).toEqual([60, 100, 200, 120]);
    expect(box(slot)).toEqual([160, 140, 40, 20]);
  });

  it("the origin, or a shape that is fixed", () => {
    const { doc, part, slot } = partAndSlot();
    doc.addConstraint(makeConstraint("fixed", { entities: [part.id] }));
    dim(doc, "horizontal", [[part, "mid_r"], [slot, "mid_r"]], 5);
    const origin = doc.entities.find((e) => e.id === ORIGIN_ENTITY_ID)!;
    dim(doc, "vertical", [[origin, origin.dofPoints()[0].key], [slot, "mid_b"]], 60);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([255, 60, 40, 20]);
  });
});

describe("centring and joining", () => {
  it("centres the slot after a dimension, and stretches nothing", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "vertical", [[part, "mid_b"], [slot, "mid_b"]], 15);
    relate(doc, "center", [[slot, "center"], [part, "center"]], [0]);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([180, 115, 40, 20]);
  });

  it("brings the small one over, corner to corner", () => {
    const { doc, part, slot } = partAndSlot();
    relate(doc, "coincident", [[part, "tr"], [slot, "tr"]]);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([260, 200, 40, 20]);
  });
});

describe("a size still changes when that is what is asked", () => {
  it("the size's own dimension", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    const w = dim(doc, "horizontal", [[slot, "bl"], [slot, "br"]], 40);
    settles(doc);
    w.value = 60;
    settles(doc);
    expect(size(part)).toEqual([200, 120]);
    expect(size(slot)).toEqual([60, 20]);
  });

  it("the part's own, while the slot in it keeps its size and its place", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    const w = dim(doc, "horizontal", [[part, "bl"], [part, "br"]], 200);
    settles(doc);
    w.value = 260;
    settles(doc);
    expect(size(part)).toEqual([260, 120]);
    expect(size(slot)).toEqual([40, 20]);
    expect(box(slot)[0] - box(part)[0]).toBeCloseTo(30, 2);
  });

  it("both its edges placed: the slot stretches between them, the part does not", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    dim(doc, "horizontal", [[slot, "mid_r"], [part, "mid_r"]], 60);
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([130, 140, 110, 20]);
  });

  it("the width of an outline of four lines, with the slot in it whole", () => {
    const doc = newDoc();
    const lines = fourLines(doc, true);
    const slot = rect(doc, 200, 140, 40, 20);
    dim(doc, "horizontal", [[lines[3], "a"], [slot, "bl"]], 30);
    dim(doc, "horizontal", [[lines[3], "a"], [lines[1], "a"]], 260);
    settles(doc);
    expect(lines[0].b.x - lines[0].a.x).toBeCloseTo(260, 3);
    expect(lines[1].b.y - lines[1].a.y).toBeCloseTo(120, 3);
    expect(size(slot)).toEqual([40, 20]);
  });
});

describe("what else rides along", () => {
  it("an arc keeps its radius and its sweep", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const arc = doc.add(new ArcEntity(at(200, 160), 20, 0.3, 2.1)) as ArcEntity;
    dim(doc, "horizontal", [[part, "mid_l"], [arc, "a"]], 40);
    settles(doc);
    expect([arc.radius, arc.startAngle, arc.endAngle]).toEqual([20, 0.3, 2.1]);
    expect(box(part)).toEqual([100, 100, 200, 120]);
  });

  it("a hole asked to touch a corner moves there at its own size", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 200, 160, 10);
    doc.addConstraint(
      makeConstraint("pointOnCircle", { points: points([[part, "bl"]]), entities: [hole.id] }),
    );
    settles(doc);
    expect(hole.radius).toBe(10);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(Math.hypot(hole.center.x - 100, hole.center.y - 100)).toBeCloseTo(10, 3);
  });

  it("still counts every freedom the drawing has", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    // Two rectangles, four each, less the one dimension.
    expect(solve(doc).dof).toBe(7);
  });

  it("does nothing to a drawing that is already as asked", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 100);
    solve(doc);
    expect([part.p0, part.p1, slot.p0, slot.p1]).toEqual([
      at(100, 100),
      at(300, 220),
      at(200, 140),
      at(240, 160),
    ]);
  });
});

describe("the Dimension tool measures from what was pointed at", () => {
  /** A part 5 mm from the board's edge, with both in reach of one click. */
  function nearTheEdge() {
    const doc = newDoc();
    doc.stockRect = { x: 0, y: 0, width: 600, height: 400 };
    const part = rect(doc, 5, 100, 200, 200);
    return { doc, part, hole: circle(doc, 100, 200, 4) };
  }
  /** What a dimension starts from: picked at `from`, then the hole, then placed. */
  function startsFrom(doc: CADDocument, from: Vec2): string[] {
    const tool = new DimensionTool();
    const ctx = {
      doc,
      view: { scale: 1, toWorldLen: (px: number) => px, worldToScreen: (p: Vec2) => p },
      requestRender() {},
      solve() {},
      pushHistory() {},
      openDimEditor() {},
      currentDof: () => 5,
      closeTypeToDraw() {},
      notify() {},
      setHint() {},
    } as unknown as ToolContext;
    for (const p of [from, at(100, 200), at(60, 330)]) {
      tool.onPointerMove(event(p), ctx);
      tool.onPointerDown(event(p), ctx);
    }
    expect(doc.dimensions).toHaveLength(1);
    const d = doc.dimensions[0];
    return [...d.entities, ...d.points.map((p) => p.entityId)].map((id) => id.split(SEGMENT_SEP)[0]);
  }

  it("the part's edge, not the middle of the board's beside it", () => {
    const { doc, part, hole } = nearTheEdge();
    // The board's middle is at (0, 200): 5 mm away, and a point.
    expect(startsFrom(doc, at(5, 200.5)).sort()).toEqual([part.id, hole.id].sort());
  });

  it("the board's edge, when that is the nearer", () => {
    for (const y of [200, 130]) {
      const { doc, hole } = nearTheEdge();
      expect(startsFrom(doc, at(0, y)).sort(), `${y}`).toEqual([STOCK_ENTITY_ID, hole.id].sort());
    }
  });

  it("the part, where its corner is on the board's", () => {
    const doc = newDoc();
    doc.stockRect = { x: 0, y: 0, width: 600, height: 400 };
    const part = rect(doc, 0, 100, 200, 300);
    const hole = circle(doc, 100, 200, 4);
    expect(startsFrom(doc, at(0, 400)).sort()).toEqual([part.id, hole.id].sort());
    expect(doc.dimensions[0].points.map((p) => p.key)).toContain("tl");
  });
});

describe("dragging", () => {
  /** Drag every point of `shapes` by (dx, dy) in 20 frames, and let go. */
  function drag(doc: CADDocument, shapes: Entity[], dx: number, dy: number): void {
    for (let i = 0; i < 20; i++) {
      for (const e of [...shapes, ...carriedAlong(doc, shapes)]) e.translate(at(dx / 20, dy / 20));
      solve(doc, new Map(shapes.flatMap((e) => e.dofPoints().map((p) => [`${e.id}:${p.key}`, p.pos]))));
    }
    settles(doc);
  }
  const placed = () => {
    const it = partAndSlot();
    dim(it.doc, "horizontal", [[it.part, "mid_l"], [it.slot, "mid_l"]], 100);
    return it;
  };

  it("the part takes its slot along", () => {
    const { doc, part, slot } = placed();
    drag(doc, [part], 60, 25);
    expect(size(part)).toEqual([200, 120]);
    expect(size(slot)).toEqual([40, 20]);
    expect(box(part)[0]).toBeCloseTo(160, 1);
    expect(box(part)[1]).toBeCloseTo(125, 1);
    expect(box(slot)[0] - box(part)[0]).toBeCloseTo(100, 3);
  });

  it("the slot goes only where its dimension lets it", () => {
    const { doc, part, slot } = placed();
    drag(doc, [slot], 50, 30);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([200, 170, 40, 20]);
  });

  it("a slot dimensioned to the board stays put, and whole", () => {
    const { doc, slot } = partAndSlot();
    doc.stockRect = { x: 50, y: 50, width: 500, height: 300 };
    dim(doc, "horizontal", [[STOCK_ENTITY_ID, "mid_l"], [slot, "mid_l"]], 150);
    drag(doc, [slot], 50, 0);
    expect(box(slot)[0]).toBeCloseTo(200, 1);
    expect(size(slot)).toEqual([40, 20]);
  });

  it("in one quick move, the slot stays on the side it was placed", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    settles(doc);
    for (const e of [part, ...carriedAlong(doc, [part])]) e.translate(at(90, 0));
    solve(doc, new Map(part.dofPoints().map((p) => [`${part.id}:${p.key}`, p.pos])));
    settles(doc);
    expect(box(part)).toEqual([190, 100, 200, 120]);
    expect(box(slot)).toEqual([220, 140, 40, 20]);
  });

  it("with the Select tool, by the part's edge", () => {
    const { doc, part: drawn, slot: cut } = partAndSlot();
    dim(doc, "horizontal", [[drawn, "mid_l"], [cut, "mid_l"]], 30);
    settles(doc);
    const tool = new SelectTool();
    const ctx = {
      doc,
      view: { scale: 1, toWorldLen: (px: number) => px, worldToScreen: (p: Vec2) => p },
      snap: new SnapEngine(),
      requestRender() {},
      solve: (pins?: PinMap) => solve(doc, pins),
      lastSolveConverged: () => true,
      pushHistory() {},
      currentDof: () => 5,
      closeTypeToDraw() {},
      notify() {},
      setHint() {},
    } as unknown as ToolContext;
    // Clear of the handles, and further in one move than the slot is from the edge.
    tool.onPointerDown(event(at(260, 220)), ctx);
    tool.onPointerMove(event(at(350, 250)), ctx);
    tool.onPointerUp(event(at(350, 250)), ctx);
    settles(doc);
    // The tool puts a copy of the drawing back on every move, so look them up again.
    const [part, slot] = [drawn, cut].map((was) => doc.entities.find((e) => e.id === was.id)!);
    expect(box(part)[0], "it did move").toBeGreaterThan(170);
    expect(size(part)).toEqual([200, 120]);
    expect(size(slot)).toEqual([40, 20]);
    expect(box(slot)[0] - box(part)[0]).toBeCloseTo(30, 3);
    expect(box(slot)[1] - box(part)[1]).toBeCloseTo(40, 3);
  });

  it("a slot does not take its part along", () => {
    const { doc, slot } = placed();
    expect(carriedAlong(doc, [slot])).toEqual([]);
  });

  it("a corner of the part resizes the part and nothing else", () => {
    const { doc, part, slot } = placed();
    for (let i = 1; i <= 20; i++) solve(doc, new Map([[`${part.id}:bl`, at(100 - i, 100 - i)]]));
    settles(doc);
    expect(box(part)[0]).toBeCloseTo(80, 1);
    expect(box(part)[0] + box(part)[2]).toBeCloseTo(300, 1);
    expect(size(slot)).toEqual([40, 20]);
    expect(box(slot)[0] - box(part)[0]).toBeCloseTo(100, 3);
  });

  it("a corner of the slot resizes the slot", () => {
    const { doc, part, slot } = placed();
    for (let i = 1; i <= 20; i++) solve(doc, new Map([[`${slot.id}:tr`, at(240 + i, 160 + i)]]));
    settles(doc);
    expect(box(part)).toEqual([100, 100, 200, 120]);
    expect(box(slot)).toEqual([200, 140, 60, 40]);
  });

  it("a corner of an outline of four lines still pulls, with a slot placed in it", () => {
    const doc = newDoc();
    const lines = fourLines(doc);
    const slot = rect(doc, 200, 140, 40, 20);
    dim(doc, "horizontal", [[lines[3], "a"], [slot, "bl"]], 100);
    for (let i = 1; i <= 20; i++)
      solve(doc, new Map([[`${lines[0].id}:b`, at(300 + 2 * i, 100 - i)]]));
    settles(doc);
    expect(lines[0].b).toEqual(at(340, 80));
    expect(lines[1].a.x).toBeCloseTo(340, 3);
    expect(lines[1].b).toEqual(at(300, 220));
    expect(box(slot)).toEqual([200, 140, 40, 20]);
  });

  it("a line placed in the part goes along without turning", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const score = line(doc, at(150, 110), at(150, 210));
    dim(doc, "horizontal", [[part, "mid_l"], [score, "a"]], 50);
    drag(doc, [part], 40, 0);
    expect(score.a.x).toBeCloseTo(190, 1);
    expect(score.b.x).toBeCloseTo(score.a.x, 4);
  });
});

describe("Center", () => {
  /** Press it, as the bar does. Returns what it said and how often it undid. */
  function centre(doc: CADDocument, id: string, picked: Entity[]) {
    for (const e of doc.entities) e.selected = picked.includes(e);
    const said: string[] = [];
    let undone = 0;
    command(id).run({
      doc,
      pushHistory() {},
      undo: () => undone++,
      solve: () => solve(doc),
      lastSolveConverged: () => true,
      flash: (m: string) => said.push(m),
    } as unknown as CommandContext);
    return { said, undone };
  }

  it("centres in the one wall the slot is in, not in the whole box", () => {
    for (const id of ["center-h", "center-both"]) {
      const doc = new CADDocument({ width: 1200, height: 900 }, "mm");
      doc.stockThickness = 6;
      const run = runGenerator(doc, GENERATORS["closed-box"], { length: 100, width: 60, height: 30 }, {});
      const walls = doc.entities.filter((e) => /wall/i.test(e.name ?? ""));
      expect(walls.length).toBeGreaterThan(3);
      const members = doc.groups.find((g) => g.id === run.feature.groupId)!.entityIds;
      for (const wall of walls) {
        const [x, y, w, h] = box(wall);
        const slot = rect(doc, x + 15, y + 12, 9, 3.5);
        const all = doc.entities.filter((e) => e === slot || members.includes(e.id));
        const { undone } = centre(doc, id, all);
        expect(undone).toBe(0);
        expect(box(wall)).toEqual([x, y, w, h]);
        expect(size(slot)).toEqual([9, 3.5]);
        expect(box(slot)[0]).toBeCloseTo(x + w / 2 - 4.5, 2);
        if (id === "center-both") expect(box(slot)[1]).toBeCloseTo(y + h / 2 - 1.75, 2);
        else expect(box(slot)[1]).toBeCloseTo(y + 12, 2);
      }
    }
  });

  it("finds the middle of an outline with a corner cut away", () => {
    // Cut wide and low, then narrow and tall: the nearest point left is off to a
    // different side in each.
    for (const [cx, cy] of [
      [30, 10],
      [10, 30],
    ])
      for (const id of ["center-h", "center-v", "center-both"]) {
        const doc = newDoc();
        const outline = [at(cx, 0), at(100, 0), at(100, 60), at(0, 60), at(0, cy), at(cx, cy)];
        const part = doc.add(new PolylineEntity(outline, true));
        const slot = rect(doc, 60, 40, 9, 3.5);
        centre(doc, id, [part, slot]);
        const [x, y] = box(slot);
        const label = `${id}, cut ${cx} x ${cy}`;
        expect(x, label).toBeCloseTo(id === "center-v" ? 60 : 45.5, 2);
        expect(y, label).toBeCloseTo(id === "center-h" ? 40 : 28.25, 2);
      }
  });

  it("says so when only stretching the slot would centre it", () => {
    const { doc, part, slot } = partAndSlot();
    dim(doc, "horizontal", [[part, "mid_l"], [slot, "mid_l"]], 30);
    settles(doc);
    const { said, undone } = centre(doc, "center-h", [part, slot]);
    expect(undone).toBe(1);
    expect(said).toEqual([t("commandMsgs.alreadyPositioned")]);
  });
});

it("a polygon tried somewhere and put back is still centred on its corners", () => {
  const doc = newDoc();
  const part = rect(doc, 100, 100, 200, 120);
  const corners = [0, 1, 2, 3, 4, 5].map((i) =>
    at(200 + 10 * Math.cos((i * Math.PI) / 3), 160 + 10 * Math.sin((i * Math.PI) / 3)),
  );
  const hex = doc.add(new PolylineEntity(corners, true)) as PolylineEntity;
  hex.polygon = { sides: 6, center: at(200, 160), radius: 10, rotation: 0 };
  const key = hex.dofPoints()[0].key;
  // Two distances that can't both be had.
  dim(doc, "horizontal", [[part, "mid_l"], [hex, key]], 40);
  dim(doc, "horizontal", [[part, "mid_l"], [hex, key]], 60);
  dim(doc, "horizontal", [[part, "bl"], [part, "br"]], 200);
  const settle = (keep: Keep) => {
    hex.translate(at(25, 0));
    return keep;
  };
  expect(placeFirst(doc, new Set(), settle)).toBeNull();
  expect(hex.polygon.center).toEqual(at(200, 160));
  expect(box(hex)[0]).toBeCloseTo(190, 6);
});
