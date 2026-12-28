// @vitest-environment happy-dom
/**
 * Hardware Holes for cabinets: hinge cups, hinge plates and shelf pins.
 *
 * What would spoil a door: a cup that goes through, a hinge that does not meet
 * its plate, and holes still laid out for the size the door used to be. Every
 * place here is worked out by hand from the hinge maker's drawing, not read back
 * from the generator.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { loadLibrary } from "../src/cam/toolLibrary";
import type { ToolDef } from "../src/cam/types";
import { applyRotate } from "../src/core/transform";
import { CABINET_USE, hingesFor } from "../src/generators/cabinetHoles";
import { hardwareHoles } from "../src/generators/hardwareHoles";
import { allParams, regenerateFeature, runGenerator } from "../src/generators/index";
import { buildOp } from "../src/generators/suggestOps";
import { CADDocument } from "../src/model/document";
import { CircleEntity, type Entity, RectEntity } from "../src/model/entities";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";

let library: ToolDef[];
beforeEach(() => {
  localStorage.clear();
  library = loadLibrary();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const CUPS = { holeUse: CABINET_USE.cups };
const PLATES = { holeUse: CABINET_USE.plates };
const PINS = { holeUse: CABINET_USE.pins };

/** A board `w` x `h` with its corner at (x, y), selected, on a 2400 x 1200 sheet. */
function boardDoc(w = 400, h = 700, unit: "mm" | "in" = "mm", thickness = 18, x = 50, y = 40) {
  const doc = new CADDocument({ width: 2400, height: 1200 }, unit);
  doc.stockThickness = thickness;
  const board = new RectEntity({ x, y }, { x: x + w, y: y + h });
  board.selected = true;
  doc.add(board);
  return { doc, board };
}
const insert = (doc: CADDocument, params: Record<string, number>) =>
  runGenerator(doc, hardwareHoles, params, { createOps: true, library });
const circles = (doc: CADDocument) =>
  doc.entities.filter((e): e is CircleEntity => e instanceof CircleEntity);
/** Centres of the holes `d` across, left to right and bottom to top. */
const at = (doc: CADDocument, d: number) =>
  circles(doc)
    .filter((c) => Math.abs(c.radius * 2 - d) < 1e-6)
    .map((c) => [+c.center.x.toFixed(3), +c.center.y.toFixed(3)])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const op = (doc: CADDocument, name: string) => doc.operations.find((o) => o.name.endsWith(name))!;
const resize = (r: RectEntity, x0: number, y0: number, x1: number, y1: number) => {
  Object.assign(r, new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 }), { id: r.id, layerId: r.layerId, selected: true });
};

describe("where the holes go", () => {
  test("cups down a door's left edge, by Blum's drawing", () => {
    const { doc } = boardDoc();
    insert(doc, CUPS);
    // 5 from the edge to the cup, then half of 35.
    expect(at(doc, 35)).toEqual([
      [72.5, 140],
      [72.5, 640],
    ]);
    // 9.5 further in, 45 apart about the cup.
    expect(at(doc, 8)).toEqual([
      [82, 117.5],
      [82, 162.5],
      [82, 617.5],
      [82, 662.5],
    ]);
  });

  /** The door is x 50..450, y 40..740. */
  test.each([
    ["left", 0, [[72.5, 140], [72.5, 640]], [82, 117.5]],
    ["right", 1, [[427.5, 140], [427.5, 640]], [418, 117.5]],
    ["bottom", 2, [[130, 62.5], [370, 62.5]], [107.5, 72]],
    ["top", 3, [[130, 717.5], [370, 717.5]], [107.5, 708]],
  ])("the %s edge", (_, hingeEdge, cups, fixing) => {
    const { doc } = boardDoc();
    insert(doc, { ...CUPS, hingeEdge });
    expect(at(doc, 35)).toEqual(cups);
    expect(at(doc, 8)[0]).toEqual(fixing);
  });

  test("a door 10 up from the bottom of its side: plates and cups line up", () => {
    const door = boardDoc(400, 700, "mm", 18, 0, 0);
    insert(door.doc, CUPS);
    const side = boardDoc(560, 720, "mm", 18, 0, 0);
    insert(side.doc, { ...PLATES, fromStart: 110 });
    const plates = at(side.doc, 5);
    expect(plates.map(([x]) => x)).toEqual([37, 37, 37, 37]);
    expect(plates[1][1] - plates[0][1]).toBe(32);
    const middles = [(plates[0][1] + plates[1][1]) / 2, (plates[2][1] + plates[3][1]) / 2];
    expect(middles).toEqual(at(door.doc, 35).map(([, y]) => y + 10));
  });

  test("shelf pins up both sides, 32 apart and 37 in, as clear at the top as at the bottom", () => {
    const { doc } = boardDoc(250, 900, "mm", 18, 0, 0);
    insert(doc, PINS);
    const pins = at(doc, 5);
    const ys = (x: number) => pins.filter((p) => p[0] === x).map((p) => p[1]);
    expect(ys(37)).toEqual(ys(213));
    expect(pins).toHaveLength(2 * ys(37).length);
    expect(ys(37)[0]).toBe(100);
    expect(ys(37)[1] - ys(37)[0]).toBe(32);
    const last = ys(37).at(-1)!;
    expect(last).toBeLessThanOrEqual(800);
    expect(last).toBeGreaterThan(800 - 32);
  });

  test("a side lying down has its rows along the bottom and top", () => {
    const { doc } = boardDoc(900, 250, "mm", 18, 0, 0);
    insert(doc, PINS);
    expect([...new Set(at(doc, 5).map((p) => p[1]))].sort((a, b) => a - b)).toEqual([37, 213]);
  });

  test("benchmark job 3: rows between two dados, from numbers typed in", () => {
    const { doc } = boardDoc(900, 250, "mm", 18, 0, 0);
    insert(doc, { ...PINS, fromStart: 354, pinCount: 7 });
    const xs = [...new Set(at(doc, 5).map((p) => p[0]))];
    expect([xs[0], xs.at(-1), xs.length]).toEqual([354, 546, 7]);
    expect(op(doc, "Shelf pins").depth).toBe(-10);
  });

  test.each([
    [700, 2],
    [1200, 3],
    [2000, 4],
    [2400, 5],
  ])("a door %i tall takes %i hinges, read off Blum's chart", (height, hinges) => {
    expect(hingesFor(height)).toBe(hinges);
  });
});

describe("the toolpaths", () => {
  const uses: [string, Record<string, number>][] = [
    ["cups, press-in", CUPS],
    ["cups, wood screws", { ...CUPS, cupFixing: 2 }],
    ["cups alone", { ...CUPS, cupFixing: 0 }],
    ["plates, system screws", PLATES],
    ["plates, wood screws", { ...PLATES, plateFixing: 2 }],
    ["5 mm pins", PINS],
    ["1/4 in pins", { ...PINS, pin: 2 }],
  ];
  for (const unit of ["mm", "in"] as const) {
    test.each(uses)(`%s, in ${unit}: pre-flight has nothing to say, and nothing goes through`, (_, params) => {
      const { doc, board } = boardDoc(400, 700, unit);
      insert(doc, params);
      expect(doc.operations.length).toBeGreaterThan(0);
      const cut = new Set(doc.operations.flatMap((o) => o.entityIds));
      expect(circles(doc).filter((c) => !cut.has(c.id))).toEqual([]);
      const deepest = Math.min(
        ...[...generateGCode(doc.operations, doc).matchAll(/\bZ(-?[\d.]+)/g)].map((m) => Number(m[1])),
      );
      // The program is in mm whatever the project shows.
      const asked = params.holeUse === CABINET_USE.pins ? 10 : 13;
      expect(deepest).toBeLessThanOrEqual(-asked + 0.01);
      // A drill goes on by the height of its point; nothing comes near the 18 mm board's back.
      expect(deepest).toBeGreaterThan(-asked - 2.1);
      doc.operations.push(
        buildOp(doc, { name: "Cut out", kind: "profile-outside", depth: "through", toolDiameter: 6 }, [board.id], { library })!,
      );
      expect(
        lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => `${f.code}: ${f.message}`),
      ).toEqual([]);
    });
  }

  test("a laser gets none, and the dialog says so", () => {
    const { doc } = boardDoc();
    doc.machineKind = "laser";
    insert(doc, CUPS);
    expect(doc.operations).toEqual([]);
  });
});

describe("Edit", () => {
  const edit = (doc: CADDocument, id: string, params: Record<string, number> = {}) =>
    regenerateFeature(doc, id, params);

  test("another distance moves them from the edge; the edge stays where it is", () => {
    const { doc } = boardDoc();
    const { feature } = insert(doc, { ...CUPS, hingeEdge: 1 });
    edit(doc, feature.id, { cupFromEdge: 3 });
    expect(at(doc, 35)).toEqual([
      [429.5, 140],
      [429.5, 640],
    ]);
  });

  test("a door made wider and taller: laid along its edges as they are now", () => {
    const { doc, board } = boardDoc();
    const { feature } = insert(doc, { ...CUPS, hingeEdge: 1 });
    resize(board, 30, 20, 500, 920);
    edit(doc, feature.id, { hingeSpacing: 700 });
    expect(at(doc, 35)).toEqual([
      [477.5, 120],
      [477.5, 820],
    ]);
    // And again, with nothing changed since: nothing moves.
    edit(doc, feature.id);
    expect(at(doc, 35)[0]).toEqual([477.5, 120]);
  });

  test("holes moved by hand stay there while the door keeps its size", () => {
    const { doc } = boardDoc();
    const { feature, group } = insert(doc, CUPS);
    for (const e of doc.entities) if (group.entityIds.includes(e.id)) e.translate({ x: 6, y: 0 });
    edit(doc, feature.id, { cupDepth: 12 });
    expect(at(doc, 35)[0]).toEqual([78.5, 140]);
    expect(op(doc, "Hinge cups").depth).toBe(-12);
  });

  test("holes mostly off the door, or on a door since tilted, are left where they are", () => {
    const { doc, board } = boardDoc();
    const { feature, group } = insert(doc, CUPS);
    for (const e of doc.entities) if (group.entityIds.includes(e.id)) e.translate({ x: 0, y: 550 });
    resize(board, 50, 40, 450, 800);
    edit(doc, feature.id);
    expect(at(doc, 35)[0]).toEqual([72.5, 690]);

    const tilted = boardDoc();
    const f = insert(tilted.doc, CUPS).feature;
    applyRotate([tilted.board], 250, 390, 0.1, (was, now) => {
      tilted.doc.entities.splice(tilted.doc.entities.indexOf(was), 1, now);
    });
    edit(tilted.doc, f.id);
    expect(at(tilted.doc, 35)[0]).toEqual([72.5, 140]);
  });

  test("a door turned on its side by the nest keeps its hinges on the same edge, resized or not", () => {
    const { doc, board } = boardDoc(400, 700, "mm", 18, 0, 0);
    const { feature, group } = insert(doc, CUPS);
    const mine: Entity[] = doc.entities.filter((e) => group.entityIds.includes(e.id));
    // A quarter turn about 0,0, then clear of the axis: x 0..700, y 0..400, the left edge at the bottom.
    applyRotate(mine, 0, 0, Math.PI / 2);
    for (const e of mine) e.translate({ x: 700, y: 0 });
    resize(board, 0, 0, 700, 400);
    edit(doc, feature.id, { cupFromEdge: 4 });
    expect(at(doc, 35)).toEqual([
      [100, 21.5],
      [600, 21.5],
    ]);
    resize(board, 0, 0, 900, 400);
    edit(doc, feature.id, { hingeSpacing: 700 });
    expect(at(doc, 35)).toEqual([
      [100, 21.5],
      [800, 21.5],
    ]);
    expect(at(doc, 8)[0]).toEqual([77.5, 31]);
  });

  test("one more hinge is cut like the others", () => {
    const { doc } = boardDoc();
    const { feature } = insert(doc, CUPS);
    edit(doc, feature.id, { hingeCount: 3, hingeSpacing: 250 });
    expect(op(doc, "Hinge cups").entityIds).toHaveLength(3);
    expect(op(doc, "Hinge fixing holes").entityIds).toHaveLength(6);
  });

  test("a screw's through cut never becomes a hinge cup's", () => {
    const { doc } = boardDoc();
    const { feature } = insert(doc, { holeUse: 1, screw: 5, holeLayout: 1, countX: 4 });
    const through = doc.operations[0];
    edit(doc, feature.id, { ...CUPS, holeDiameter: 5.5 });
    expect(at(doc, 35)).toEqual([
      [72.5, 140],
      [72.5, 640],
    ]);
    const cups = new Set(circles(doc).map((c) => c.id));
    expect(through.entityIds.filter((id) => cups.has(id))).toEqual([]);
  });

  test("and cups that become a screw's hole leave the edge for the middle", () => {
    const { doc } = boardDoc();
    const { feature } = insert(doc, CUPS);
    edit(doc, feature.id, { holeUse: 1, screw: 5, holeLayout: 0, holeDiameter: 5.5 });
    expect(at(doc, 5.5)).toEqual([[250, 390]]);
  });
});

describe("the export check", () => {
  const resized = (doc: CADDocument) =>
    lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).filter(
      (f) => f.code === "holes-part-resized",
    );

  test("a door resized since its hinges were laid out is named, until they are laid out again", () => {
    const { doc, board } = boardDoc();
    const { feature } = insert(doc, { ...CUPS, hingeEdge: 1 });
    expect(resized(doc)).toEqual([]);
    resize(board, 50, 40, 500, 740);
    expect(resized(doc).map((f) => f.message)).toEqual([
      expect.stringContaining("400 × 700 mm part, which is now 450 × 700 mm"),
    ]);
    regenerateFeature(doc, feature.id, {});
    expect(resized(doc)).toEqual([]);
  });

  test("not a door that was moved or turned with its hinges, and not a screw's holes", () => {
    const { doc, board } = boardDoc(400, 700, "mm", 18, 0, 0);
    const { group } = insert(doc, CUPS);
    const mine = doc.entities.filter((e) => group.entityIds.includes(e.id));
    applyRotate(mine, 0, 0, Math.PI / 2);
    for (const e of mine) e.translate({ x: 700, y: 0 });
    resize(board, 0, 0, 700, 400);
    expect(resized(doc)).toEqual([]);

    const screws = boardDoc();
    insert(screws.doc, { holeUse: 1, screw: 5 });
    resize(screws.board, 50, 40, 500, 740);
    expect(resized(screws.doc)).toEqual([]);
  });
});

describe("the dialog", () => {
  const open = (doc: CADDocument, editFeatureId?: string) => {
    vi.useFakeTimers();
    openGeneratorDialog({ doc, gen: hardwareHoles, editFeatureId, pushHistory: () => {}, solve: () => {} });
  };
  const field = (label: string) => {
    const row = [...document.querySelectorAll<HTMLElement>(".gen-fields .tp-field")].find((r) =>
      r.querySelector("label")?.textContent?.startsWith(label),
    );
    return row?.querySelector<HTMLInputElement>("input, select") ?? null;
  };
  const type = (label: string, value: string) => {
    const el = field(label)!;
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(200);
  };
  const text = () => document.body.textContent!;
  const press = (name: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === name)!.click();

  test("the part's size fills in the spacing, and is not asked for", () => {
    const { doc } = boardDoc();
    open(doc);
    type("Holes are for", "5");
    expect(field("Hinge to hinge")!.value).toBe("500.00");
    expect(text()).not.toMatch(/partWidth|partHeight/);
    expect(allParams(doc, hardwareHoles).map((p) => p.name)).toEqual(
      expect.not.arrayContaining(["partWidth", "partHeight"]),
    );
    type("First one", "80");
    expect(field("Hinge to hinge")!.value).toBe("540.00");
  });

  test("on Edit, a taller door has its hinges spread to its own height, unless that was typed", () => {
    const { doc, board } = boardDoc();
    const { feature } = insert(doc, CUPS);
    resize(board, 50, 40, 450, 940);
    open(doc, feature.id);
    expect(field("Hinge to hinge")!.value).toBe("700.00");
    press("Update");
    expect(at(doc, 35)).toEqual([
      [72.5, 140],
      [72.5, 840],
    ]);
    closeAllModals();

    regenerateFeature(doc, feature.id, { hingeSpacing: 640 });
    resize(board, 50, 40, 450, 840);
    open(doc, feature.id);
    expect(field("Hinge to hinge")!.value).toBe("640.00");
  });

  test("a cup as deep as the door is thick", () => {
    const thin = boardDoc(400, 700, "mm", 12);
    open(thin.doc);
    type("Holes are for", "5");
    expect(text()).toContain("come out the other side");
    type("Cup depth", "12");
    expect(text()).toContain("come out the other side");
    type("Cup depth", "10");
    expect(text()).not.toContain("come out the other side");
  });

  test("hinges closer together than the door is wide, and holes that touch", () => {
    const { doc } = boardDoc(700, 500);
    open(doc);
    type("Holes are for", "5");
    type("Hinges along", "0");
    expect(text()).toContain("further apart than the door is wide");
    expect(text()).not.toContain("run into each other");
    type("Hinge to hinge", "50");
    expect(text()).toContain("run into each other");
  });

  test("with two parts and neither selected, it says they are measured from the stock", () => {
    const { doc, board } = boardDoc();
    board.selected = false;
    doc.add(new RectEntity({ x: 600, y: 40 }, { x: 900, y: 400 }));
    open(doc);
    type("Holes are for", "5");
    expect(text()).toContain("measured from the stock");
  });

  test("shelf pins among a hinge plate's holes, or over a dado, but not beside them", () => {
    const { doc, board } = boardDoc(560, 720, "mm", 18, 0, 0);
    insert(doc, { ...PLATES, fromStart: 110 });
    doc.add(new RectEntity({ x: 0, y: 300 }, { x: 560, y: 318 }));
    for (const e of doc.entities) e.selected = e.id === board.id;
    open(doc);
    type("Holes are for", "7");
    type("Holes in a row", "2");
    // Pins at 100 and 132; the plate's are at 94 and 126, all 5 across: 1 mm between.
    expect(text()).toContain("nearly meet");
    type("First one", "150");
    expect(text()).not.toContain("nearly meet");
    type("First one", "271");
    expect(text()).toContain("nearly meet");
  });

  test("a part standing at an angle has no edge to measure from", () => {
    const { doc, board } = boardDoc(400, 700, "mm", 18, 500, 100);
    applyRotate([board], 700, 450, 0.3, (was, now) => {
      doc.entities.splice(doc.entities.indexOf(was), 1, now);
      now.selected = true;
    });
    open(doc);
    type("Holes are for", "5");
    expect(text()).toContain("Turn it square");
  });

  test("on a laser, that nothing will be cut", () => {
    const { doc } = boardDoc();
    doc.machineKind = "laser";
    open(doc);
    type("Holes are for", "5");
    expect(text()).toContain("these holes get no toolpath");
  });

  test("another use on Edit cuts its holes, or says they have no toolpath", () => {
    const wants = () =>
      [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) =>
        i.closest("label")?.textContent?.includes("Create toolpaths"),
      )!;
    const uncut = (doc: CADDocument) => {
      const cut = new Set(doc.operations.flatMap((o) => o.entityIds));
      return doc.entities.filter((e) => e instanceof CircleEntity && !cut.has(e.id)).length;
    };
    for (const create of [true, false]) {
      const { doc } = boardDoc();
      const { feature } = insert(doc, { holeUse: 1, screw: 5 });
      open(doc, feature.id);
      type("Holes are for", "5");
      wants().checked = create;
      press("Update");
      expect(uncut(doc) === 0).toBe(create);
      expect(text().includes("have no toolpath yet")).toBe(!create);
      closeAllModals();
      document.body.innerHTML = "";
    }
  });

  test("but not when they never had any", () => {
    const { doc } = boardDoc();
    const { feature } = runGenerator(doc, hardwareHoles, { holeUse: 1, screw: 5 });
    open(doc, feature.id);
    type("Holes are for", "5");
    press("Update");
    expect(text()).not.toContain("have no toolpath yet");
  });
});
