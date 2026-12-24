// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { t } from "../src/i18n";
import { makeConstraint } from "../src/model/constraints";
import { makeDimension } from "../src/model/dimensions";
import { builtinContext, CADDocument, type GroupDef } from "../src/model/document";
import {
  ArcEntity,
  CircleEntity,
  type Entity,
  LineEntity,
  PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { evaluateAll, makeVariable } from "../src/model/variables";
import { solve } from "../src/solver/solver";
import { inPart } from "../src/tools/placeInPart";
import { changedSize, sizesAround } from "../src/tools/placedSizes";
import { openCircularPatternDialog } from "../src/ui/patternDialogs";
import { PropertiesBar } from "../src/ui/propertiesBar";

/**
 * Properties says how far a hole or a slot is from the edges of its part, and
 * typing one moves it there. The part never moves or changes size for it.
 *
 * Shapes are looked up by id after every edit: an attempt that did not fit puts
 * the drawing back as copies.
 */

beforeEach(() => {
  document.body.innerHTML = "";
});

const at = (x: number, y: number): Vec2 => ({ x, y });
const newDoc = () => new CADDocument({ width: 1000, height: 800 }, "mm");
const rect = (doc: CADDocument, x: number, y: number, w: number, h: number) =>
  doc.add(new RectEntity(at(x, y), at(x + w, y + h))) as RectEntity;
const circle = (doc: CADDocument, x: number, y: number, r: number) =>
  doc.add(new CircleEntity(at(x, y), r)) as CircleEntity;
const box = (doc: CADDocument, e: Entity) => {
  const b = doc.entities.find((x) => x.id === e.id)!.bounds();
  return [b.min.x, b.min.y, b.max.x - b.min.x, b.max.y - b.min.y].map(
    (v) => Math.round(v * 1000) / 1000,
  );
};
const pick = (doc: CADDocument, ...ents: Entity[]) => {
  for (const e of doc.entities) e.selected = ents.some((x) => x.id === e.id);
};
/** As the app solves: formulas first. */
const run = (doc: CADDocument) => {
  evaluateAll(doc.variables, doc.dimensions, doc.displayUnit, builtinContext(doc), doc.operations);
  return solve(doc);
};

function panel(doc: CADDocument) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let undoSteps = 0;
  new PropertiesBar(
    host,
    doc,
    () => {
      undoSteps++;
    },
    () => run(doc),
    () => {},
    () => true,
  );
  const section = () =>
    [...host.querySelectorAll<HTMLElement>(".props-section")].find((s) =>
      /part's edges/i.test(s.querySelector(".props-section-title")?.textContent ?? ""),
    );
  const field = (label: string, within: HTMLElement = host) => {
    const row = [...within.querySelectorAll(".props-row")].find(
      (r) => r.querySelector("span")?.textContent === label,
    );
    return (row?.querySelector("input") ?? null) as HTMLInputElement | null;
  };
  const type = (inp: HTMLInputElement | null, v: string) => {
    if (!inp) throw new Error("no such field");
    inp.value = v;
    inp.dispatchEvent(new Event("change"));
  };
  return {
    /** Null when it is not offered. */
    get toSides() {
      const tick = section()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!tick) return null as never;
      return (on: boolean) => {
        section()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = on;
        section()!.querySelector('input[type="checkbox"]')!.dispatchEvent(new Event("change"));
      };
    },
    title: () => section()?.querySelector(".props-section-title")?.textContent,
    shown: () =>
      section() &&
      ["Left", "Right", "Bottom", "Top"].map((l) => Number(field(l, section()!)!.value)),
    text: (label: string) => field(label, section()!)!.value,
    place: (label: string, v: string) => type(field(label, section()!), v),
    field: (label: string) => field(label),
    set: (label: string, v: string) => type(field(label), v),
    undoSteps: () => undoSteps,
    said: () => document.body.textContent ?? "",
  };
}

/** A slot as the Slot tool leaves one, but not tied: an imported one is only drawn end to end. */
function slotIn(doc: CADDocument, x: number, y: number, long: number, r: number) {
  const lines = [
    new LineEntity(at(x - long / 2, y - r), at(x + long / 2, y - r)),
    new LineEntity(at(x + long / 2, y + r), at(x - long / 2, y + r)),
  ].map((e) => doc.add(e) as LineEntity);
  const ends = [
    new ArcEntity(at(x + long / 2, y), r, -Math.PI / 2, Math.PI / 2),
    new ArcEntity(at(x - long / 2, y), r, Math.PI / 2, (3 * Math.PI) / 2),
  ].map((e) => doc.add(e) as ArcEntity);
  return { lines, ends };
}
/** The same, tied together as the tool ties it. */
function drawnSlot(doc: CADDocument, x: number, y: number, long: number, r: number) {
  const s = slotIn(doc, x, y, long, r);
  const [low, high] = s.lines;
  const [right, left] = s.ends;
  for (const [line, key, arc, end] of [
    [low, "a", left, "end"],
    [low, "b", right, "start"],
    [high, "a", right, "end"],
    [high, "b", left, "start"],
  ] as const) {
    const points = [
      { entityId: line.id, key },
      { entityId: arc.id, key: end },
    ];
    doc.addConstraint(makeConstraint("coincident", { points }));
    doc.addConstraint(makeConstraint("tangent", { entities: [line.id, arc.id], points }));
  }
  doc.addConstraint(makeConstraint("equal", { entities: [left.id, right.id] }));
  return s;
}

/** A 200 x 120 part with its corner at 100, 100. */
const PART = [100, 100, 200, 120];

describe("distances from the part's edges", () => {
  it("a hole is measured to its centre, and goes where it is told", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 150, 160, 10);
    pick(doc, hole);
    const p = panel(doc);
    expect(p.title()).toBe("Centre to part's edges");
    expect(p.shown()).toEqual([50, 150, 60, 60]);

    p.place("Left", "37");
    p.place("Top", "20");
    expect(p.shown()).toEqual([37, 163, 100, 20]);
    expect(box(doc, hole)).toEqual([127, 190, 20, 20]);
    expect(box(doc, part)).toEqual(PART);
    expect(p.undoSteps()).toBe(2);
    expect(doc.dimensions, "a number moves it and leaves nothing behind").toEqual([]);
  });

  it.each(["all of it", "one side of it"])("a slot moves in one piece, picked by %s", (how) => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const { lines, ends } = slotIn(doc, 175, 155, 30, 5);
    if (how === "all of it") pick(doc, ...lines, ...ends);
    else pick(doc, lines[1]);
    const p = panel(doc);
    // To its centre, as a drawing gives it.
    expect(p.title()).toBe("Centre to part's edges");
    expect(p.shown()).toEqual([75, 125, 55, 65]);
    p.place("Right", "32.5");
    p.place("Bottom", "13");
    expect(p.shown()).toEqual([167.5, 32.5, 13, 107]);
    expect(box(doc, ends[0])[0] - box(doc, lines[0])[0]).toBeCloseTo(30, 6);
    expect(box(doc, part)).toEqual(PART);

    // Or to its sides, for the wall that is left.
    p.toSides(true);
    expect(p.title()).toBe("To the part's edges");
    expect(p.shown()).toEqual([147.5, 12.5, 8, 102]);
    p.place("Left", "20");
    expect(p.shown()).toEqual([20, 140, 8, 102]);
    p.toSides(false);
    expect(p.shown()).toEqual([40, 160, 13, 107]);
  });

  it("only a slot is offered its sides, and only a slot is one", () => {
    const doc = newDoc();
    rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 150, 160, 10);
    pick(doc, hole);
    expect(panel(doc).toSides, "a hole").toBeNull();
    // Two round ends of different sizes: a teardrop, with no centre to speak of.
    const { ends } = slotIn(doc, 230, 160, 30, 5);
    ends[0].radius = 4;
    pick(doc, ends[1]);
    expect(panel(doc).title()).toBe("To the part's edges");
  });

  it("a slot and a hole together are measured by their centres", () => {
    const doc = newDoc();
    rect(doc, 100, 100, 200, 120);
    const { lines } = slotIn(doc, 175, 155, 30, 5);
    pick(doc, lines[0], circle(doc, 250, 180, 10));
    const p = panel(doc);
    expect(p.shown()).toEqual([75, 50, 55, 40]);
  });

  it("several holes are measured from the outermost, and stay as far apart", () => {
    const doc = newDoc();
    rect(doc, 100, 100, 200, 120);
    const holes = [circle(doc, 150, 160, 5), circle(doc, 182, 160, 5), circle(doc, 214, 160, 5)];
    pick(doc, ...holes);
    const p = panel(doc);
    expect(p.shown()).toEqual([50, 86, 60, 60]);
    p.place("Right", "37");
    expect(holes.map((h) => box(doc, h)[0])).toEqual([194, 226, 258]);
  });

  it("measures in the part it is in: a wall of a box, not the box", () => {
    const doc = new CADDocument({ width: 1200, height: 900 }, "mm");
    doc.stockThickness = 6;
    runGenerator(doc, GENERATORS["closed-box"], { length: 100, width: 60, height: 30 }, {});
    const walls = doc.entities.filter((e) => /wall/i.test(e.name ?? ""));
    expect(walls.length).toBeGreaterThan(3);
    for (const wall of walls) {
      const was = box(doc, wall);
      const hole = circle(doc, was[0] + 20, was[1] + 15, 3);
      pick(doc, hole);
      const p = panel(doc);
      expect(p.shown()?.[0]).toBeCloseTo(20, 2);
      p.place("Left", "25");
      expect(box(doc, hole)[0]).toBeCloseTo(was[0] + 22, 2);
      expect(box(doc, wall)).toEqual(was);
      document.body.innerHTML = "";
    }
  });

  it("reads and shows the drawing's own unit", () => {
    const doc = newDoc();
    doc.displayUnit = "in";
    rect(doc, 0, 0, 254, 127);
    const hole = circle(doc, 50.8, 25.4, 5);
    pick(doc, hole);
    const p = panel(doc);
    expect(p.shown()).toEqual([2, 8, 1, 4]);
    p.place("Left", "1 1/2");
    expect(box(doc, hole)[0]).toBeCloseTo(38.1 - 5, 3);
  });

  it("is not there when there is no such distance", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const inside = circle(doc, 150, 160, 10);
    const outside = circle(doc, 500, 500, 10);
    const disc = circle(doc, 700, 400, 60);
    const onDisc = circle(doc, 710, 400, 5);
    const c = Math.cos(0.5);
    const s = Math.sin(0.5);
    const slant = [at(0, 0), at(120, 0), at(120, 60), at(0, 60)].map((q) =>
      at(400 + q.x * c - q.y * s, 100 + q.x * s + q.y * c),
    );
    doc.add(new PolylineEntity(slant, true));
    const onSlant = circle(doc, 440, 150, 5);
    const has = (...e: Entity[]) => {
      pick(doc, ...e);
      return inPart(doc) !== null;
    };
    expect(has(inside)).toBe(true);
    expect(has(), "nothing picked").toBe(false);
    expect(has(part), "the part itself").toBe(false);
    expect(has(part, inside), "the part with its hole").toBe(false);
    expect(has(outside), "in no part").toBe(false);
    expect(has(inside, onDisc), "in two parts").toBe(false);
    expect(has(disc)).toBe(false);
    expect(has(onDisc), "a round part").toBe(false);
    expect(has(onSlant), "a part at a slant").toBe(false);
    const block: GroupDef = { id: "g1", name: "Panel", entityIds: [part.id, inside.id], rigid: true };
    doc.groups.push(block);
    expect(has(inside), "in one rigid block with its part").toBe(false);
    block.rigid = false;
    expect(has(inside)).toBe(true);
    inside.locked = true;
    expect(has(inside), "locked").toBe(false);
  });
});

describe("a distance that something else has a say in", () => {
  function dimensioned() {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const slot = rect(doc, 130, 140, 40, 20);
    const dim = makeDimension("horizontal", {
      points: [
        { entityId: part.id, key: "mid_l" },
        { entityId: slot.id, key: "mid_l" },
      ],
      value: 30,
      offset: 5,
    });
    doc.dimensions.push(dim);
    pick(doc, slot);
    return { doc, part, slot, dim };
  }

  it("a dimension on the drawing is brought up to date, from whichever edge it is typed", () => {
    for (const [label, typed, left] of [
      ["Left", "45", 45],
      ["Right", "10", 150],
    ] as const) {
      const { doc, part, slot, dim } = dimensioned();
      const p = panel(doc);
      p.place(label, typed);
      expect(box(doc, slot)).toEqual([100 + left, 140, 40, 20]);
      expect(box(doc, part)).toEqual(PART);
      expect(doc.dimensions).toHaveLength(1);
      expect(doc.dimensions[0].id).toBe(dim.id);
      expect(doc.dimensions[0].value).toBeCloseTo(left, 6);
      expect(p.undoSteps()).toBe(1);
      document.body.innerHTML = "";
    }
  });

  it("the other direction leaves that dimension alone", () => {
    const { doc, slot } = dimensioned();
    panel(doc).place("Bottom", "15");
    expect(box(doc, slot)).toEqual([130, 115, 40, 20]);
    expect(doc.dimensions[0].value).toBe(30);
  });

  it("a dimension that follows a formula is not overruled from another edge", () => {
    const { doc, slot, dim } = dimensioned();
    doc.variables.push({ ...makeVariable("inset", "30", "mm"), value: 30 });
    dim.expr = "inset";
    const p = panel(doc);
    p.place("Right", "10");
    expect(p.said()).toContain(t("properties.placeConflicts"));
    expect(box(doc, slot)).toEqual([130, 140, 40, 20]);
    expect(doc.dimensions[0].expr).toBe("inset");
    expect(p.undoSteps()).toBe(0);
  });

  it("a hole tied to the middle of its part is refused, and the part is not resized", () => {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 200, 160, 10);
    doc.addConstraint(
      makeConstraint("coincident", {
        points: [
          { entityId: hole.id, key: "c" },
          { entityId: part.id, key: "center" },
        ],
      }),
    );
    pick(doc, hole);
    const p = panel(doc);
    p.place("Left", "37");
    expect(p.said()).toContain(t("properties.placeConflicts"));
    expect(box(doc, part)).toEqual(PART);
    expect(box(doc, hole)).toEqual([190, 150, 20, 20]);
    expect(p.text("Left")).toBe("100.00");
    expect(doc.constraints).toHaveLength(1);
  });

  it("takes the formula itself, when it is typed for the same edge", () => {
    const { doc, slot, dim } = dimensioned();
    doc.variables.push({ ...makeVariable("inset", "50", "mm"), value: 50 });
    const p = panel(doc);
    p.place("Left", "inset");
    expect(doc.dimensions.map((d) => [d.id, d.expr, !!d.hidden])).toEqual([[dim.id, "inset", false]]);
    expect(box(doc, slot)).toEqual([150, 140, 40, 20]);
  });

  it("another part is not dragged along: it is refused", () => {
    const { doc, slot } = dimensioned();
    doc.dimensions = [];
    const other = rect(doc, 400, 100, 300, 200);
    doc.dimensions.push(
      makeDimension("horizontal", {
        points: [
          { entityId: slot.id, key: "mid_r" },
          { entityId: other.id, key: "mid_l" },
        ],
        value: 230,
        offset: 5,
      }),
    );
    const p = panel(doc);
    p.place("Left", "60");
    expect(p.said()).toContain(t("properties.placeConflicts"));
    expect(box(doc, slot)).toEqual([130, 140, 40, 20]);
    expect(box(doc, other)).toEqual([400, 100, 300, 200]);
  });

  it("what is tied to it comes along", () => {
    const { doc, slot } = dimensioned();
    const hole = circle(doc, 220, 150, 5);
    doc.dimensions.push(
      makeDimension("horizontal", {
        points: [
          { entityId: slot.id, key: "mid_r" },
          { entityId: hole.id, key: "c" },
        ],
        value: 50,
        offset: 5,
      }),
    );
    panel(doc).place("Left", "20");
    expect(box(doc, slot)[0]).toBe(120);
    expect(box(doc, hole)[0]).toBe(205);
  });
});

describe("a formula for the distance", () => {
  function withInset() {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 150, 160, 10);
    doc.variables.push({ ...makeVariable("inset", "30", "mm"), value: 30 });
    pick(doc, hole);
    return { doc, part, hole };
  }

  it("keeps the hole there, and moves it when the variable changes", () => {
    for (const [label, x] of [
      ["Left", (v: number) => 100 + v],
      ["Right", (v: number) => 300 - v],
    ] as const) {
      const { doc, part, hole } = withInset();
      const p = panel(doc);
      p.place(label, "inset + 5");
      expect(box(doc, hole)[0]).toBeCloseTo(x(35) - 10, 3);
      expect(p.text(label)).toBe("inset + 5");
      doc.variables[0].expr = "60";
      run(doc);
      expect(box(doc, hole)[0]).toBeCloseTo(x(65) - 10, 3);
      expect(box(doc, hole)[2]).toBe(20);
      expect(box(doc, part)).toEqual(PART);
      document.body.innerHTML = "";
    }
  });

  it("follows the edge when the part is made larger", () => {
    const { doc, part, hole } = withInset();
    panel(doc).place("Right", "inset");
    const live = doc.entities.find((e) => e.id === part.id) as RectEntity;
    live.setPoint("br", at(360, 100));
    run(doc);
    expect(box(doc, live)[2]).toBe(260);
    expect(box(doc, hole)[0]).toBeCloseTo(360 - 30 - 10, 3);
  });

  it("is replaced by a number, or by one from the other edge", () => {
    const { doc, hole } = withInset();
    const p = panel(doc);
    p.place("Left", "inset");
    p.place("Right", "inset * 2");
    expect(doc.dimensions).toHaveLength(1);
    expect(box(doc, hole)[0]).toBeCloseTo(300 - 60 - 10, 3);
    expect(p.text("Left")).toBe("140.00");
    p.place("Left", "80");
    expect(doc.dimensions).toEqual([]);
    expect(box(doc, hole)[0]).toBeCloseTo(170, 3);
  });

  it("is left alone by a number for the other direction", () => {
    const { doc, hole } = withInset();
    const p = panel(doc);
    p.place("Left", "inset");
    p.place("Top", "20");
    expect(p.text("Left")).toBe("inset");
    expect(box(doc, hole)).toEqual([120, 190, 20, 20]);
  });

  it("says so where there is nothing to hold it by", () => {
    const { doc } = withInset();
    const holes = [circle(doc, 200, 200, 5), circle(doc, 230, 200, 5)];
    pick(doc, ...holes);
    const p = panel(doc);
    p.place("Left", "inset");
    expect(p.said()).toContain(t("properties.placeNoFormula"));
    expect(box(doc, holes[0])[0]).toBe(195);
    expect(doc.dimensions).toEqual([]);
  });

  it.each([
    ["Left", "bottom", 30, 5],
    ["Bottom", "left", 30, 5],
    ["Left", "bottom", 4, 9],
    ["Bottom", "left", 4, 9],
  ])("holds a slot by its centre (%s), and neither turns nor stretches it", (label, _, long, r) => {
    const { doc, hole } = withInset();
    doc.entities = doc.entities.filter((e) => e.id !== hole.id);
    const { ends } = drawnSlot(doc, 200, 160, long, r);
    pick(doc, ...ends);
    const p = panel(doc);
    const was = p.shown()!;
    p.place(label, "inset");
    expect(p.text(label)).toBe("inset");
    doc.variables[0].expr = "45";
    run(doc);
    doc.emitChange();
    const want = [...was];
    if (label === "Left") [want[0], want[1]] = [45, 155];
    else [want[2], want[3]] = [45, 75];
    const q = panel(doc);
    expect(q.text(label)).toBe("inset");
    const [right, left] = ends.map((e) => doc.entities.find((x) => x.id === e.id) as ArcEntity);
    expect(right.center.x - left.center.x).toBeCloseTo(long, 4);
    expect(right.center.y).toBeCloseTo(left.center.y, 4);
    expect((left.center.x + right.center.x) / 2 - 100).toBeCloseTo(want[0], 4);
    expect(left.center.y - 100).toBeCloseTo(want[2], 4);
    expect(left.radius).toBeCloseTo(r, 4);
  });

  it("holds a hole and the recess round it, and lets go of both", () => {
    const { doc, hole } = withInset();
    const recess = circle(doc, 150, 160, 16);
    pick(doc, hole, recess);
    const p = panel(doc);
    p.place("Left", "inset");
    expect(p.text("Left")).toBe("inset");
    doc.variables[0].expr = "45";
    run(doc);
    for (const [c, r] of [
      [hole, 10],
      [recess, 16],
    ] as const) {
      expect(box(doc, c)).toEqual([145 - r, 160 - r, 2 * r, 2 * r]);
    }
    doc.emitChange();
    p.place("Left", "60");
    expect(doc.dimensions).toEqual([]);
    expect(box(doc, recess)[0]).toBe(144);
  });

  it("nonsense changes nothing", () => {
    const { doc, hole } = withInset();
    const p = panel(doc);
    for (const v of ["nosuchthing", "", "inset - 200", "50.00"]) p.place("Left", v);
    expect(box(doc, hole)).toEqual([140, 150, 20, 20]);
    expect(p.text("Left")).toBe("50.00");
    expect(p.undoSteps()).toBe(0);
  });
});

describe("a circle is called by its diameter", () => {
  it("shows it and takes it", () => {
    const doc = newDoc();
    const hole = circle(doc, 150, 160, 10);
    pick(doc, hole);
    const p = panel(doc);
    expect(p.field("Radius")).toBeNull();
    expect(p.field("Diameter")!.value).toBe("20.00");
    p.set("Diameter", "8");
    expect(hole.radius).toBe(4);
    expect(p.field("Diameter")!.value).toBe("8.00");
  });

  it("takes a formula for the diameter", () => {
    const doc = newDoc();
    const hole = circle(doc, 150, 160, 10);
    doc.variables.push({ ...makeVariable("bolt", "6", "mm"), value: 6 });
    pick(doc, hole);
    const p = panel(doc);
    p.set("Diameter", "bolt + 0.5");
    expect(hole.radius).toBeCloseTo(3.25, 4);
    expect(p.field("Diameter")!.value).toBe("bolt + 0.5");
    doc.variables[0].expr = "8";
    run(doc);
    expect(hole.radius).toBeCloseTo(4.25, 4);
  });

  it("holds the diameter typed when something is tied to the circle", () => {
    const doc = newDoc();
    const hole = circle(doc, 150, 160, 10);
    const line = doc.add(new LineEntity(at(160, 160), at(260, 160))) as LineEntity;
    doc.addConstraint(
      makeConstraint("pointOnCircle", {
        points: [{ entityId: line.id, key: "a" }],
        entities: [hole.id],
      }),
    );
    pick(doc, hole);
    panel(doc).set("Diameter", "30");
    const now = doc.entities.find((e) => e.id === hole.id) as CircleEntity;
    expect(now.radius).toBeCloseTo(15, 4);
  });

  it("a formula written for the radius still says radius, and means it", () => {
    const doc = newDoc();
    const hole = circle(doc, 150, 160, 10);
    doc.variables.push({ ...makeVariable("rad", "7", "mm"), value: 7 });
    doc.bindings.push({ id: "b1", entityId: hole.id, scalarKey: "r", expr: "rad" });
    pick(doc, hole);
    const p = panel(doc);
    expect(p.field("Diameter")).toBeNull();
    expect(p.field("Radius")!.value).toBe("rad");
    p.set("Radius", "rad + 1");
    expect(hole.radius).toBeCloseTo(8, 4);
  });
});

describe("a circular pattern", () => {
  const centre = () =>
    [...document.querySelectorAll<HTMLInputElement>(".tp-dialog-body input")]
      .slice(1, 3)
      .map((i) => Number(i.value));

  it("starts round the middle of the part", () => {
    const doc = newDoc();
    rect(doc, 100, 100, 200, 120);
    pick(doc, circle(doc, 150, 160, 5));
    openCircularPatternDialog(doc, () => {});
    expect(centre()).toEqual([200, 160]);
  });

  it("and where there is no part, round the selection as before", () => {
    const doc = newDoc();
    pick(doc, circle(doc, 150, 160, 5));
    openCircularPatternDialog(doc, () => {});
    expect(centre()).toEqual([150, 160]);
  });
});

describe("a dimension that could only be met by another size says so", () => {
  function tied(type: "coincident" | null) {
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const hole = circle(doc, 200, 160, 10);
    if (type)
      doc.addConstraint(
        makeConstraint(type, {
          points: [
            { entityId: hole.id, key: "c" },
            { entityId: part.id, key: "center" },
          ],
        }),
      );
    const dim = makeDimension("horizontal", {
      points: [
        { entityId: part.id, key: "mid_l" },
        { entityId: hole.id, key: "c" },
      ],
      value: 100,
      offset: 5,
    });
    doc.dimensions.push(dim);
    const sizes = sizesAround(doc, dim)!;
    dim.value = 37;
    solve(doc);
    return changedSize(doc, sizes);
  }

  it("names the size before and after", () => {
    expect(tied("coincident")).toEqual({ before: "200.00 × 120.00 mm", after: "74.00 × 120.00 mm" });
  });

  it("is quiet when the hole just moved, and for a shape's own size", () => {
    expect(tied(null)).toBeNull();
    const doc = newDoc();
    const part = rect(doc, 100, 100, 200, 120);
    const width = makeDimension("horizontal", {
      points: [
        { entityId: part.id, key: "bl" },
        { entityId: part.id, key: "br" },
      ],
      value: 200,
      offset: 5,
    });
    expect(sizesAround(doc, width)).toBeNull();
  });
});
