// @vitest-environment happy-dom
/**
 * Insert > Hardware Holes: holes for screws, inserts and tee nuts, put ON a part.
 *
 * Three things here can cut a wrong part without anything looking wrong: a bit
 * that does not fit the hole, a hole drawn on Edit that no toolpath cuts, and a
 * hole that starts below a recess nobody cut. Each has a test that posts the
 * program or reads the toolpath, not only the drawing.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { loadLibrary } from "../src/cam/toolLibrary";
import type { CAMOperation, ToolDef } from "../src/cam/types";
import { applyRotate } from "../src/core/transform";
import { HARDWARE, SCREWS } from "../src/generators/hardware";
import { hardwareHoles } from "../src/generators/hardwareHoles";
import { regenerateFeature, runGenerator } from "../src/generators/index";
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

/** A 200 x 120 plate at (50, 40) on a 600 x 400 sheet, `selected` or not. */
function plateDoc(unit: "mm" | "in" = "mm", selected = true, thickness = 18) {
  const doc = new CADDocument({ width: 600, height: 400 }, unit);
  doc.stockThickness = thickness;
  const plate = new RectEntity({ x: 50, y: 40 }, { x: 250, y: 160 });
  doc.add(plate);
  if (selected) plate.selected = true;
  return { doc, plate };
}
/** The plate's outside cut, there before the holes are. */
function cutOut(doc: CADDocument, plate: Entity): CAMOperation {
  const op = buildOp(
    doc,
    { name: "Cut out", kind: "profile-outside", depth: "through", toolDiameter: 6 },
    [plate.id],
    { library },
  )!;
  doc.operations.push(op);
  return op;
}
const insert = (doc: CADDocument, params: Record<string, number> = {}) =>
  runGenerator(doc, hardwareHoles, params, { createOps: true, library });
const circles = (doc: CADDocument) =>
  doc.entities.filter((e): e is CircleEntity => e instanceof CircleEntity);
const at = (doc: CADDocument, r: number) =>
  circles(doc)
    .filter((c) => Math.abs(c.radius - r) < 1e-6)
    .map((c) => [+c.center.x.toFixed(4), +c.center.y.toFixed(4)])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const findings = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
const recessOp = (doc: CADDocument) => doc.operations.find((o) => o.name.endsWith("Recesses"))!;
const holeOp = (doc: CADDocument) => doc.operations.find((o) => o.name.endsWith("Holes"))!;

describe("the sizes", () => {
  /** Typed again from the sources named in hardware.ts, so a slip in the table shows. */
  test.each([
    [3, 3.4, 6.5, 3],
    [4, 4.5, 8.25, 4],
    [5, 5.5, 9.75, 5],
    [6, 6.6, 11.25, 6],
    [8, 9, 14.25, 8],
  ])("M%i with its head sunk: hole, recess and depth", (screw, hole, recess, head) => {
    const { doc } = plateDoc();
    insert(doc, { holeUse: 2, screw });
    expect(circles(doc).map((c) => c.radius * 2).sort((a, b) => a - b)).toEqual([hole, recess]);
    expect(recessOp(doc).depth).toBe(-head);
    expect(holeOp(doc).startDepth).toBe(-head);
  });

  test("a label says the size it draws", () => {
    for (const s of SCREWS) expect(s.label).toContain(`${s.hole} mm`);
    expect(SCREWS.length).toBe(5);
  });

  test("a plain screw has no recess, and its hole starts at the surface", () => {
    const { doc } = plateDoc();
    insert(doc, { holeUse: 1, screw: 5 });
    expect(circles(doc)).toHaveLength(1);
    expect(doc.operations.map((o) => o.name)).toEqual(["Hardware Holes — Holes"]);
    expect(holeOp(doc).startDepth).toBeUndefined();
  });
});

describe("nothing to correct by hand", () => {
  const uses: [string, Record<string, number>][] = [
    ...SCREWS.flatMap((s): [string, Record<string, number>][] => [
      [`M${s.value}`, { holeUse: 1, screw: s.value }],
      [`M${s.value} sunk`, { holeUse: 2, screw: s.value }],
    ]),
    ...HARDWARE.map((h): [string, Record<string, number>] => [
      h.label,
      h.kind === "insert" ? { holeUse: 3, insert: h.value } : { holeUse: 4, teeNut: h.value },
    ]),
  ];
  for (const unit of ["mm", "in"] as const) {
    test.each(uses)(`%s, in ${unit}: pre-flight has nothing to say`, (_, params) => {
      const { doc, plate } = plateDoc(unit);
      cutOut(doc, plate);
      insert(doc, { ...params, holeLayout: 3 });
      expect(doc.operations.length).toBeGreaterThan(1);
      expect(findings(doc).map((f) => `${f.code}: ${f.message}`)).toEqual([]);
      // Every bit is one the user owns, and goes in its hole.
      for (const op of doc.operations) {
        expect(library.some((t) => t.id === op.toolId), op.name).toBe(true);
      }
    });
  }

  test("a hole and its recess share one bit", () => {
    const { doc } = plateDoc();
    insert(doc, { holeUse: 2, screw: 5 });
    expect(recessOp(doc).toolId).toBe(holeOp(doc).toolId);
  });

  test("a drill of the hole's size is used when there is one, and only then", () => {
    const drill = { ...library.find((t) => t.toolType === "drill")!, id: "d55", diameter: 5.5, number: 40 };
    const with55 = plateDoc().doc;
    runGenerator(with55, hardwareHoles, { holeUse: 2, screw: 5 }, { createOps: true, library: [...library, drill] });
    expect(holeOp(with55).type).toBe("drill");
    expect(holeOp(with55).toolId).toBe("d55");
    expect(holeOp(with55).startDepth).toBe(-5);
    expect(findings(with55).map((f) => f.code)).toEqual([]);
    const without = plateDoc().doc;
    insert(without, { holeUse: 2, screw: 5 });
    expect(holeOp(without).type).toBe("profile");
  });

  test("the recess first, then the hole, and both before the part is cut free", () => {
    const { doc, plate } = plateDoc();
    cutOut(doc, plate);
    insert(doc, { holeUse: 2 });
    expect(doc.operations.map((o) => o.name)).toEqual([
      "Hardware Holes — Recesses",
      "Hardware Holes — Holes",
      "Cut out",
    ]);
  });

  test("a laser cuts the hole from the surface and leaves the recess", () => {
    const { doc } = plateDoc();
    doc.machineKind = "laser";
    insert(doc, { holeUse: 2 });
    expect(doc.operations.map((o) => o.name)).toEqual(["Hardware Holes — Holes"]);
    expect(holeOp(doc).startDepth).toBeUndefined();
  });
});

describe("where they land", () => {
  test("in the middle of the selected part", () => {
    const { doc } = plateDoc();
    doc.add(new RectEntity({ x: 300, y: 40 }, { x: 500, y: 160 }));
    insert(doc, { holeUse: 1, screw: 5, holeLayout: 3, spacingX: 60, spacingY: 40 });
    expect(at(doc, 2.75)).toEqual([
      [120, 80],
      [120, 120],
      [180, 80],
      [180, 120],
    ]);
  });

  test("with two parts and neither selected, the middle of the stock", () => {
    const { doc } = plateDoc("mm", false);
    doc.add(new RectEntity({ x: 300, y: 40 }, { x: 500, y: 160 }));
    insert(doc);
    expect(at(doc, 2.75)).toEqual([[300, 200]]);
  });

  test("the only part needs no selecting", () => {
    const { doc } = plateDoc("mm", false);
    insert(doc);
    expect(at(doc, 2.75)).toEqual([[150, 100]]);
  });

  test("a shape inside the part says which part, as its outline does", () => {
    const { doc } = plateDoc("mm", false);
    doc.add(new RectEntity({ x: 300, y: 40 }, { x: 500, y: 160 }));
    const slot = new RectEntity({ x: 60, y: 50 }, { x: 80, y: 60 });
    slot.selected = true;
    doc.add(slot);
    insert(doc);
    expect(at(doc, 2.75)).toEqual([[150, 100]]);
  });

  test("a motor's four screws go round its shaft hole, not beside it", () => {
    const { doc } = plateDoc();
    doc.add(new CircleEntity({ x: 150, y: 100 }, 11));
    insert(doc, { holeUse: 1, screw: 3, holeLayout: 3, spacingX: 31, spacingY: 31 });
    expect(at(doc, 1.7)).toEqual([
      [134.5, 84.5],
      [134.5, 115.5],
      [165.5, 84.5],
      [165.5, 115.5],
    ]);
  });

  test("a board with holes cut in it is still the part, before it has a cut-out of its own", () => {
    const { doc, plate } = plateDoc();
    insert(doc, { holeUse: 1, screw: 5, holeLayout: 3 });
    for (const e of doc.entities) e.selected = e.id === plate.id;
    const { group } = insert(doc, { holeUse: 1, screw: 8 });
    const c = doc.entities.find((e) => e.id === group.entityIds[0]) as CircleEntity;
    // In the plate's middle, not the 600 x 400 stock's.
    expect([c.center.x, c.center.y]).toEqual([150, 100]);
  });

  test("a second hole is not put on top of the first", () => {
    const { doc, plate } = plateDoc();
    insert(doc);
    for (const e of doc.entities) e.selected = e === plate;
    insert(doc);
    const [a, b] = at(doc, 2.75);
    expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThan(5.5);
    expect(findings(doc).map((f) => f.code)).toEqual([]);
  });
});

describe("Edit", () => {
  const four = { holeUse: 2, screw: 3, holeLayout: 3, spacingX: 31, spacingY: 31 };

  test("NEMA 17 to 23: the screws move out from where the shaft is, after a move and a turn", () => {
    const { doc } = plateDoc();
    const { feature, group } = insert(doc, four);
    const mine = () => doc.entities.filter((e) => group.entityIds.includes(e.id));
    for (const e of mine()) e.translate({ x: 20, y: -10 });
    applyRotate(mine(), 170, 90, Math.PI / 6, () => {
      throw new Error("a circle turns in place");
    });
    regenerateFeature(doc, feature.id, { spacingX: 47.14, spacingY: 47.14 });
    const now = circles(doc).filter((c) => c.radius < 2);
    expect(now).toHaveLength(4);
    const mid = {
      x: now.reduce((s, c) => s + c.center.x, 0) / 4,
      y: now.reduce((s, c) => s + c.center.y, 0) / 4,
    };
    expect(mid.x).toBeCloseTo(170, 6);
    expect(mid.y).toBeCloseTo(90, 6);
    const reach = Math.hypot(47.14, 47.14) / 2;
    const angles = now.map((c) => {
      expect(Math.hypot(c.center.x - mid.x, c.center.y - mid.y)).toBeCloseTo(reach, 6);
      return ((Math.atan2(c.center.y - mid.y, c.center.x - mid.x) * 180) / Math.PI + 360) % 90;
    });
    for (const a of angles) expect(a).toBeCloseTo(75, 4); // 45 + 30
  });

  test("holes a bigger grid adds are cut, recess and all", () => {
    const { doc, plate } = plateDoc();
    cutOut(doc, plate);
    const { feature } = insert(doc, four);
    regenerateFeature(doc, feature.id, { countX: 3 });
    const holes = circles(doc).filter((c) => c.radius < 2);
    const recesses = circles(doc).filter((c) => c.radius > 2);
    expect(holes).toHaveLength(6);
    expect([...holeOp(doc).entityIds].sort()).toEqual(holes.map((c) => c.id).sort());
    expect([...recessOp(doc).entityIds].sort()).toEqual(recesses.map((c) => c.id).sort());
    // And in the program, not only on the list: something plunges at each centre's hole.
    const xy = [...generateGCode([holeOp(doc)], doc).matchAll(/X(-?[\d.]+) Y(-?[\d.]+)/g)].map(
      (m) => [+m[1], +m[2]] as const,
    );
    for (const h of holes) {
      expect(xy.some(([x, y]) => Math.hypot(x - h.center.x, y - h.center.y) < h.radius)).toBe(true);
    }
    expect(findings(doc).map((f) => f.code)).toEqual([]);
  });

  test("a hole taken out of the toolpath by hand stays out", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, four);
    const op = holeOp(doc);
    op.entityIds = op.entityIds.slice(1);
    const kept = [...op.entityIds];
    regenerateFeature(doc, feature.id, { countX: 3 });
    expect(op.entityIds).toEqual(kept);
  });

  test("another screw takes its recess's depth and the hole's start with it", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, four);
    regenerateFeature(doc, feature.id, { screw: 5, holeDiameter: 5.5, recessDiameter: 9.75, recessDepth: 5 });
    expect(recessOp(doc).depth).toBe(-5);
    expect(holeOp(doc).startDepth).toBe(-5);
  });

  test("a recess added to holes already cut does not start them below solid wood", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { ...four, holeUse: 1 });
    regenerateFeature(doc, feature.id, { holeUse: 2, recessDiameter: 6.5, recessDepth: 3 });
    expect(circles(doc)).toHaveLength(8);
    expect(holeOp(doc).startDepth ?? 0).toBe(0);
  });

  test("and one taken away starts them at the surface again", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, four);
    expect(holeOp(doc).startDepth).toBe(-3); // control
    regenerateFeature(doc, feature.id, { holeUse: 1 });
    expect(holeOp(doc).startDepth ?? 0).toBe(0);
  });

  test.each([1, 2])("a hole dragged on its own stays there, its middle too, when it grows (use %i)", (holeUse) => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { ...four, holeUse });
    const hole = circles(doc).find((c) => c.radius < 2)!;
    const { id } = hole;
    const mates = circles(doc).filter((c) => Math.hypot(c.center.x - hole.center.x, c.center.y - hole.center.y) < 1e-6);
    expect(mates).toHaveLength(holeUse); // control: with its recess, when it has one
    for (const c of mates) c.translate({ x: -20, y: 0 });
    const was = { ...hole.center };
    const others = at(doc, 1.7).filter(([x]) => Math.abs(x - was.x) > 1e-6);
    regenerateFeature(doc, feature.id, { screw: 5, holeDiameter: 5.5, recessDiameter: 9.75 });
    const now = doc.entities.find((e) => e.id === id) as CircleEntity;
    expect(now.radius).toBeCloseTo(2.75);
    expect(now.center.x).toBeCloseTo(was.x, 6);
    expect(now.center.y).toBeCloseTo(was.y, 6);
    expect(at(doc, 2.75).filter(([x]) => Math.abs(x - was.x) > 1e-6)).toEqual(others);
    if (holeUse === 2) expect(at(doc, 4.875)).toEqual(at(doc, 2.75));
  });

  test("a hole taken away is never turned into a recess the through cut follows", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { holeUse: 1, screw: 5, holeLayout: 1, countX: 2 });
    const through = holeOp(doc);
    regenerateFeature(doc, feature.id, { holeUse: 2, holeLayout: 0, recessDiameter: 9.75, recessDepth: 5 });
    const cut = circles(doc).filter((c) => through.entityIds.includes(c.id));
    expect(cut.map((c) => c.radius * 2)).toEqual([5.5]);
  });

  test("a recess added after one hole was dragged goes round it where it is", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { ...four, holeUse: 1 });
    circles(doc)[0].translate({ x: -20, y: 5 });
    regenerateFeature(doc, feature.id, { holeUse: 2, recessDiameter: 6.5, recessDepth: 3 });
    expect(at(doc, 3.25)).toEqual(at(doc, 1.7));
    expect(at(doc, 3.25)).toHaveLength(4);
  });
});

describe("the dialog", () => {
  function open(doc: CADDocument, editFeatureId?: string) {
    vi.useFakeTimers();
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: hardwareHoles, editFeatureId });
    return [...document.querySelectorAll<HTMLElement>(".tp-dialog")].pop()!;
  }
  const field = (d: HTMLElement, label: string) => {
    const row = [...d.querySelectorAll(".tp-field")].find((r) =>
      r.querySelector("label")?.textContent?.startsWith(label),
    );
    if (!row) throw new Error(`no field ${label}`);
    return row.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
  };
  const set = (d: HTMLElement, label: string, value: string) => {
    const f = field(d, label);
    f.value = value;
    f.dispatchEvent(new Event("input", { bubbles: true }));
    f.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(300);
  };
  const apply = (d: HTMLElement) => d.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();

  test("on Edit, another screw changes the hole it needs", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { holeUse: 2, screw: 3 });
    const d = open(doc, feature.id);
    expect(field(d, "Hole Ø").value).toContain("3.4");
    set(d, "Screw", "5");
    expect(field(d, "Hole Ø").value).toContain("5.5");
    apply(d);
    expect(circles(doc).map((c) => c.radius * 2).sort((a, b) => a - b)).toEqual([5.5, 9.75]);
    expect(holeOp(doc).startDepth).toBe(-5);
  });

  test("but a hole that was typed over is the user's", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { holeUse: 2, screw: 3, holeDiameter: 3.7 });
    const d = open(doc, feature.id);
    set(d, "Screw", "5");
    apply(d);
    expect(circles(doc).map((c) => +(c.radius * 2).toFixed(6)).sort((a, b) => a - b)).toEqual([3.7, 9.75]);
  });

  test("it says when no part is selected, and does not when one is", () => {
    const two = plateDoc("mm", false).doc;
    two.add(new RectEntity({ x: 300, y: 40 }, { x: 500, y: 160 }));
    expect(open(two).textContent).toContain("No one part is selected");
    closeAllModals();
    expect(open(plateDoc().doc).textContent).not.toContain("No one part is selected");
  });

  test("a recess added on Edit is cut as in a new part", () => {
    const { doc } = plateDoc();
    const { feature } = insert(doc, { holeUse: 1, screw: 3 });
    const d = open(doc, feature.id);
    set(d, "Holes are for", "2");
    apply(d);
    const fresh = plateDoc().doc;
    insert(fresh, { holeUse: 2, screw: 3 });
    const cuts = (of: CADDocument) =>
      of.operations.map((o) => [o.name, o.type, o.depth, o.entityIds.length]);
    expect(cuts(fresh)).toHaveLength(2);
    expect(cuts(doc)).toEqual(cuts(fresh)); // the recess first, and as deep
    // The hole that was there still starts at the surface: safe with the recess cut or not.
    expect(holeOp(doc).startDepth ?? 0).toBe(0);
  });

  test("a recess added on Edit, its toolpath not wanted, is said to have none", () => {
    const said = (use: string) => {
      const { doc } = plateDoc();
      const { feature } = insert(doc, { holeUse: 1, screw: 3 });
      const d = open(doc, feature.id);
      set(d, "Holes are for", use);
      const box = [...d.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((i) =>
        i.closest("label")?.textContent?.includes("Create toolpaths"),
      )!;
      box.checked = false;
      apply(d);
      const text = document.body.textContent ?? "";
      closeAllModals();
      document.body.innerHTML = "";
      return text.includes("have no toolpath yet");
    };
    expect(said("2")).toBe(true);
    expect(said("0")).toBe(false);
  });

  test("the new holes are selected, so Properties can place them", () => {
    const { doc } = plateDoc();
    apply(open(doc));
    expect(doc.selected.map((e) => e instanceof CircleEntity)).toEqual([true]);
  });
});
