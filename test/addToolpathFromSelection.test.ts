// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { collectClosedLoops } from "../src/cam/loops";
import { checkOpMachinability } from "../src/cam/machinability";
import { loadLibrary, saveLibrary } from "../src/cam/toolLibrary";
import { loadFromFile } from "../src/core/fontManager";
import type { CAMOperation, ToolDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { DRILL_MAX_MM, enclosingLoops } from "../src/generators/drawingSuggest";
import { CircleEntity, type Entity, LineEntity, RectEntity, TextEntity } from "../src/model/entities";
import { selectionStart } from "../src/ui/camBar/dialog/selectionStart";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

/**
 * "+ Add Toolpath" starts from what is selected.
 *
 * It opened every closed shape as Profile (outside). On a hole that cuts the
 * hole a cutter's width too big, and the v3 benchmark hit it in jobs 3, 4 and 5:
 * a shelf side's pin holes, a jig plate's slot, an enclosure's cut-outs. Job 5
 * was also told "no part of its geometry is reachable by the ⌀6 mm tool" with a
 * ⌀3 bit already in the job. A hole limits the cutter, so the start honours it.
 *
 * Driven through the real dialog: the start is decided in `createInitialOpState`
 * and only the dialog shows whether the type list and the tool agree with it.
 */

let fontId: string;
beforeAll(async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const bytes = readFileSync(join(here, "..", "public", "fonts", "roboto-regular.woff"));
  const file = {
    name: "roboto.woff",
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as File;
  ({ id: fontId } = await loadFromFile(file));
});

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

/** A 200 × 100 plate. Callers add holes; `select` marks what is selected. */
function plateDoc(): { doc: CADDocument; plate: RectEntity } {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = 12;
  const plate = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 210, y: 110 })) as RectEntity;
  return { doc, plate };
}

function select(...es: Entity[]): void {
  for (const e of es) e.selected = true;
}

function openAddToolpath(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const add = [...host.querySelectorAll<HTMLButtonElement>("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  );
  if (!add) throw new Error("no '+ Add Toolpath' button");
  add.click();
  const dialog = document.querySelector<HTMLElement>(".tp-dialog");
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

const typeOf = (dialog: HTMLElement): string =>
  (dialog.querySelector('[data-testid="op-type-select"]') as HTMLSelectElement).value;

/** Apply the dialog as opened and return the toolpath it made. */
function applied(doc: CADDocument, dialog: HTMLElement): CAMOperation {
  (dialog.querySelector(".tp-apply-btn") as HTMLButtonElement).click();
  const op = doc.operations.at(-1);
  if (!op) throw new Error("Apply made no toolpath");
  return op;
}

const mill = (id: string, d: number): ToolDef => ({
  id,
  name: id,
  toolType: "end-mill",
  diameter: d,
  unit: "mm",
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
});

const drill = (d: number): ToolDef => ({
  id: `test-drill-${d}`,
  name: `${d} mm drill`,
  toolType: "drill",
  diameter: d,
  unit: "mm",
  feedrate: 300,
  plungeRate: 300,
  spindleSpeed: 12000,
  safeZ: 5,
});

describe("a selection of holes", () => {
  test("a round hole with no drill its size starts as Profile (inside), on an end mill that gets in", () => {
    const { doc } = plateDoc();
    const hole = doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5)); // ⌀5: no ⌀5 drill built in
    select(hole);
    const dialog = openAddToolpath(doc);
    expect(typeOf(dialog)).toBe("profile-inside");

    const op = applied(doc, dialog);
    expect(op.type).toBe("profile");
    expect(op.side).toBe("inside");
    expect(op.toolType).toBe("end-mill");
    expect(op.diameter).toBeLessThan(5); // the ⌀6 and 1/4" cannot enter a ⌀5 hole
  });

  test("a round hole with a drill its size in the library starts as Drill, on that drill", () => {
    saveLibrary([...loadLibrary(), drill(5)]);
    const { doc } = plateDoc();
    const holes = [30, 60, 90].map((x) => doc.add(new CircleEntity({ x, y: 60 }, 2.5)));
    select(...holes);
    const dialog = openAddToolpath(doc);
    expect(typeOf(dialog)).toBe("drill");

    const op = applied(doc, dialog);
    expect(op.type).toBe("drill");
    expect(op.toolType).toBe("drill");
    expect(op.diameter).toBeCloseTo(5, 6);
    expect(op.entityIds.sort()).toEqual(holes.map((h) => h.id).sort());
  });

  test("holes of two sizes are not drilled with one bit: Profile (inside)", () => {
    saveLibrary([...loadLibrary(), drill(5)]);
    const { doc } = plateDoc();
    const a = doc.add(new CircleEntity({ x: 30, y: 60 }, 2.5));
    const b = doc.add(new CircleEntity({ x: 90, y: 60 }, 4));
    select(a, b);
    expect(typeOf(openAddToolpath(doc))).toBe("profile-inside");
  });

  test("a square cut-out in the plate starts as Profile (inside)", () => {
    const { doc } = plateDoc();
    const slot = doc.add(new RectEntity({ x: 40, y: 40 }, { x: 140, y: 50 }));
    select(slot);
    expect(typeOf(openAddToolpath(doc))).toBe("profile-inside");
  });

  /**
   * Two end mills added to the library: ⌀6 numbered first (so every new
   * toolpath starts on it) and ⌀2. The built-ins are merged back in on load.
   */
  const twoMills = (): void =>
    saveLibrary([
      { ...mill("test-em-6", 6), number: 1 },
      { ...mill("test-em-2", 2), number: 5 },
    ]);

  test("the bit the job is using is kept when it gets in; passed over for one that does when it doesn't", () => {
    twoMills();
    const { doc, plate } = plateDoc();
    // Cut the outline first, the way the benchmark jobs did.
    select(plate);
    const outline = applied(doc, openAddToolpath(doc));
    closeAllModals();
    document.body.innerHTML = "";
    expect(outline.side).toBe("outside");
    expect(outline.diameter).toBe(6);
    plate.selected = false;

    // A ⌀20 hole: the job's ⌀6 gets in, so it stays (no tool change).
    const big = doc.add(new CircleEntity({ x: 60, y: 60 }, 10));
    select(big);
    const bigOp = applied(doc, openAddToolpath(doc));
    closeAllModals();
    document.body.innerHTML = "";
    expect(bigOp.side).toBe("inside");
    expect(bigOp.diameter).toBe(6);
    expect(bigOp.toolNumber).toBe(outline.toolNumber);
    big.selected = false;

    // A ⌀2.8 hole: the ⌀6 cannot enter, nor can the built-in ⌀3 and 1/8"
    // (the library always carries those), so the ⌀2 that can is the start.
    const small = doc.add(new CircleEntity({ x: 150, y: 60 }, 1.4));
    select(small);
    const smallOp = applied(doc, openAddToolpath(doc));
    expect(smallOp.side).toBe("inside");
    expect(smallOp.diameter).toBe(2);
    expect(smallOp.toolId).toBe("test-em-2");
  });

  test("a bit the job already uses that gets in beats a new one from the library", () => {
    // Job 5: grooves on a ⌀3, then the outline on a ⌀6. A ⌀5 cut-out: the ⌀6
    // cannot enter, and the library's 1/8" is nearer the ⌀6 than the ⌀3 is, so
    // a library pick would add a tool change the job does not need.
    const { doc } = plateDoc();
    const job = (over: Partial<CAMOperation>): CAMOperation => ({
      id: "op",
      name: "op",
      type: "profile",
      side: "outside",
      entityIds: [],
      toolType: "end-mill",
      toolNumber: 1,
      diameter: 6,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
      depth: -12,
      stepdown: 1,
      stepover: 0.4,
      ...over,
    });
    doc.operations.push(
      job({ id: "groove", name: "Grooves", type: "pocket", toolNumber: 2, diameter: 3, depth: -3 }),
      job({ id: "outline", name: "Outline" }),
    );
    select(doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5)));
    const op = applied(doc, openAddToolpath(doc));
    expect(op.side).toBe("inside");
    expect(op.diameter).toBe(3);
    expect(op.toolNumber).toBe(2);
    closeAllModals();
    document.body.innerHTML = "";

    // The same when nothing fits them all: a ⌀3 hole too, which no bit enters.
    select(doc.add(new CircleEntity({ x: 90, y: 60 }, 1.5)));
    doc.operations.splice(doc.operations.indexOf(op), 1);
    const mixed = applied(doc, openAddToolpath(doc));
    expect(mixed.entityIds).toHaveLength(2);
    expect(mixed.diameter).toBe(3);
    expect(mixed.toolNumber).toBe(2);
  });

  test("no bit fits them all: the one that cuts the most, not one that cuts none", () => {
    // Job 5: a 9 x 3.5 slot and ⌀3 screw holes picked together, after an outline on
    // the ⌀6. Every library bit is too big for the ⌀3 holes, and the start kept the
    // ⌀6, which fits neither shape.
    const { doc, plate } = plateDoc();
    select(plate);
    expect(applied(doc, openAddToolpath(doc)).diameter).toBe(3);
    closeAllModals();
    document.body.innerHTML = "";
    plate.selected = false;
    doc.operations[0].toolId = undefined;
    doc.operations[0].diameter = 6;
    const slot = doc.add(new RectEntity({ x: 100, y: 60 }, { x: 109, y: 63.5 }));
    const holes = [30, 60].map((x) => doc.add(new CircleEntity({ x, y: 60 }, 1.5)));
    select(slot, ...holes);
    const dialog = openAddToolpath(doc);
    expect(typeOf(dialog)).toBe("profile-inside");
    const op = applied(doc, dialog);
    expect(op.diameter).toBe(3);
    const said = checkOpMachinability(doc, op);
    expect(said).toHaveLength(1);
    expect(said[0].message).not.toContain("will be empty");
    expect(said[0].entityIds?.sort()).toEqual(holes.map((h) => h.id).sort());
  });

  test("no bit gets into any of them: the job's bit stays, and the check says why", () => {
    const { doc } = plateDoc();
    select(
      doc.add(new CircleEntity({ x: 50, y: 60 }, 0.5)),
      doc.add(new CircleEntity({ x: 80, y: 60 }, 0.7)),
    );
    const op = applied(doc, openAddToolpath(doc));
    expect(op.diameter).toBe(3);
    expect(op.toolId).toBe("builtin-em-3"); // the usual first end mill
    expect(checkOpMachinability(doc, op)[0].message).toContain("will be empty");
  });

  test("passing over the library's first end mill does not add it to the job", () => {
    twoMills();
    const { doc } = plateDoc();
    select(doc.add(new CircleEntity({ x: 50, y: 60 }, 1.4))); // ⌀2.8: only the ⌀2 gets in
    const op = applied(doc, openAddToolpath(doc));
    expect(op.toolId).toBe("test-em-2");
    // Asking the library for "the first end mill" ADDS that tool to the job; the
    // ⌀6 must not be left there for a toolpath that never uses it.
    expect(doc.tools.map((t) => t.id)).not.toContain("test-em-6");
  });
});

describe("a counterbore: the wider circle round a hole", () => {
  /** An M3 socket head's hole and recess, as benchmark job 10 draws them, in a plate cut with a ⌀6. */
  const bored = (recess = 6.5, hole = 3.4) => {
    const { doc, plate } = plateDoc();
    select(plate);
    const outline = applied(doc, openAddToolpath(doc));
    closeAllModals();
    document.body.innerHTML = "";
    plate.selected = false;
    outline.toolId = undefined;
    outline.diameter = 6;
    const at = [40, 80].map((x) => ({
      hole: doc.add(new CircleEntity({ x, y: 60 }, hole / 2)),
      recess: doc.add(new CircleEntity({ x, y: 60 }, recess / 2)),
    }));
    return { doc, at };
  };
  const said = (doc: CADDocument, op: CAMOperation) => checkOpMachinability(doc, op).map((f) => f.message);

  test("starts as Pocket, on a bit with room to move, though the job's ⌀6 just goes in", () => {
    const { doc, at } = bored();
    select(...at.map((a) => a.recess));
    const dialog = openAddToolpath(doc);
    expect(typeOf(dialog)).toBe("pocket");
    const op = applied(doc, dialog);
    expect(op.type).toBe("pocket");
    expect([...op.entityIds].sort()).toEqual(at.map((a) => a.recess.id).sort());
    expect(op.diameter).toBe(3);
    expect(said(doc, op)).toEqual([]);
    // Control: the bit it used to start on is the one pre-flight complains about.
    expect(said(doc, { ...op, toolId: undefined, diameter: 6 })).not.toEqual([]);
  });

  test("its hole starts on a bit with room too, not the 1/8 inch that just goes in", () => {
    const { doc, at } = bored();
    doc.operations[0].diameter = 3.175;
    select(...at.map((a) => a.hole));
    const op = applied(doc, openAddToolpath(doc));
    expect(op.side).toBe("inside");
    expect(op.diameter).toBe(3);
    expect(said(doc, op)).toEqual([]);
    expect(said(doc, { ...op, toolId: undefined, diameter: 3.175 })).not.toEqual([]);
  });

  test("a bit that just goes in is still better than one that does not", () => {
    const { doc } = plateDoc();
    select(doc.add(new CircleEntity({ x: 50, y: 60 }, 1.55))); // ⌀3.1
    expect(applied(doc, openAddToolpath(doc)).diameter).toBe(3);
  });

  test("a bigger recess keeps the bit already in the job", () => {
    const { doc, at } = bored(20, 8);
    select(...at.map((a) => a.recess));
    const op = applied(doc, openAddToolpath(doc));
    expect(op.type).toBe("pocket");
    expect(op.diameter).toBe(6);
  });

  test("a recess with a plain hole, or both its circles: not a pocket", () => {
    const { doc, at } = bored();
    const plain = doc.add(new CircleEntity({ x: 150, y: 60 }, 4));
    expect(selectionStart(doc, [at[0].recess], loadLibrary())?.combo).toBe("pocket"); // control
    expect(selectionStart(doc, [at[0].recess, plain], loadLibrary())?.combo).toBe("profile-inside");
    expect(selectionStart(doc, [at[0].recess, at[0].hole], loadLibrary())).toBeNull();
  });
});

describe("what keeps the usual start", () => {
  test("an outline: Profile (outside), cut free", () => {
    const { doc, plate } = plateDoc();
    select(plate);
    expect(typeOf(openAddToolpath(doc))).toBe("profile-outside");
  });

  test("a shape with nothing around it, even a small circle: Profile (outside)", () => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    select(doc.add(new CircleEntity({ x: 50, y: 50 }, 2.5)));
    expect(typeOf(openAddToolpath(doc))).toBe("profile-outside");
  });

  test("an outline and its holes together: Profile (outside), the user's call", () => {
    const { doc, plate } = plateDoc();
    select(plate, doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5)));
    expect(typeOf(openAddToolpath(doc))).toBe("profile-outside");
  });

  test("an outline drawn as separate lines: Profile (outside), not on the line", () => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    const c = [
      { x: 40, y: 40 },
      { x: 140, y: 40 },
      { x: 140, y: 120 },
      { x: 40, y: 120 },
    ];
    const sides = c.map((a, i) => doc.add(new LineEntity(a, c[(i + 1) % 4])));
    select(...sides);
    expect(typeOf(openAddToolpath(doc))).toBe("profile-outside");
  });

  test("lines that close nothing still start on the line", () => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    select(
      doc.add(new LineEntity({ x: 40, y: 40 }, { x: 140, y: 40 })),
      doc.add(new LineEntity({ x: 140, y: 40 }, { x: 140, y: 120 })),
    );
    expect(typeOf(openAddToolpath(doc))).toBe("profile-on");
  });

  test("nothing selected: Profile (outside)", () => {
    const { doc } = plateDoc();
    doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5));
    expect(typeOf(openAddToolpath(doc))).toBe("profile-outside");
  });
});

describe("selectionStart (the rule on its own)", () => {
  test("a laser keeps its own start: the beam's cut has no inside/outside cutter to fit", () => {
    const { doc } = plateDoc();
    const hole = doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5));
    expect(selectionStart(doc, [hole], loadLibrary())).not.toBeNull(); // control: a mill sees a hole
    doc.machineKind = "laser";
    expect(selectionStart(doc, [hole], loadLibrary())).toBeNull();
  });

  test("lettering inside the plate is not a hole", () => {
    const { doc } = plateDoc();
    // Letters with no counters: each contour's only container is the plate, so
    // the deeper-nesting rule cannot be what refuses them.
    const text = doc.add(new TextEntity("LT", fontId, 20, { x: 40, y: 40 }));
    // Control: the letters really are closed contours inside the plate, so the
    // null below is the rule speaking, not a text that drew nothing.
    expect(collectClosedLoops(doc.entities).filter((L) => L.ids.includes(text.id)).length).toBeGreaterThan(1);
    expect(selectionStart(doc, [text], loadLibrary())).toBeNull();
  });

  test("a shape inside a letter is not a hole in a part", () => {
    const doc = new CADDocument({ width: 300, height: 200 }, "mm");
    const text = doc.add(new TextEntity("I", fontId, 120, { x: 40, y: 20 }));
    const [stroke] = collectClosedLoops(doc.entities).filter((L) => L.ids.includes(text.id));
    const xs = stroke.verts.map((v) => v.x);
    const ys = stroke.verts.map((v) => v.y);
    const mid = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const dot = doc.add(new CircleEntity(mid, 1));
    // Control: the dot really sits inside the stroke, its one container.
    const loops = collectClosedLoops(doc.entities);
    const dotLoop = loops.find((L) => L.ids.includes(dot.id));
    expect(dotLoop && enclosingLoops(dotLoop, loops).map((L) => L.sub !== undefined)).toEqual([true]);
    expect(selectionStart(doc, [dot], loadLibrary())).toBeNull();
  });

  test("a hole inside a hole is nested too deep to guess", () => {
    const { doc } = plateDoc();
    const inner = doc.add(new CircleEntity({ x: 60, y: 60 }, 5));
    expect(selectionStart(doc, [inner], loadLibrary())).not.toBeNull(); // control: one level is a hole
    doc.add(new RectEntity({ x: 30, y: 30 }, { x: 120, y: 90 }));
    expect(selectionStart(doc, [inner], loadLibrary())).toBeNull();
  });

  test("a hole inside its counterbore circle is still a hole", () => {
    const { doc, plate } = plateDoc();
    const hole = doc.add(new CircleEntity({ x: 60, y: 60 }, 3.3));
    const bore = doc.add(new CircleEntity({ x: 60, y: 60 }, 6));
    expect(enclosingLoops(
      collectClosedLoops(doc.entities).find((L) => L.ids.includes(hole.id))!,
      collectClosedLoops(doc.entities),
    )).toHaveLength(2); // control: the plate and the counterbore are both round it
    expect(selectionStart(doc, [hole], loadLibrary())?.combo).toBe("profile-inside");
    // Both at once is two depths: no single start is right.
    expect(selectionStart(doc, [hole, bore], loadLibrary())).toBeNull();
    // An off-centre circle is not a counterbore, it is a shape with a hole in it.
    bore.center = { x: 61, y: 60 };
    expect(selectionStart(doc, [hole], loadLibrary())).toBeNull();
    expect(plate).toBeTruthy();
  });

  test("half a hole is not a hole: two of a square's four lines selected", () => {
    const { doc } = plateDoc();
    const c = [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 60 },
      { x: 40, y: 60 },
    ];
    const sides = c.map((a, i) => doc.add(new LineEntity(a, c[(i + 1) % 4])));
    expect(selectionStart(doc, sides, loadLibrary())?.combo).toBe("profile-inside"); // control: all four
    expect(selectionStart(doc, sides.slice(0, 2), loadLibrary())).toBeNull();
  });

  test("a round hole bigger than a drill is asked to make is cut, even with a drill its size", () => {
    saveLibrary([...loadLibrary(), drill(DRILL_MAX_MM + 4)]);
    const { doc } = plateDoc();
    const hole = doc.add(new CircleEntity({ x: 60, y: 60 }, (DRILL_MAX_MM + 4) / 2));
    expect(selectionStart(doc, [hole], loadLibrary())?.combo).toBe("profile-inside");
    // Control: at a drill's size, the same rule drills.
    saveLibrary([...loadLibrary(), drill(8)]);
    const small = doc.add(new CircleEntity({ x: 150, y: 60 }, 4));
    expect(selectionStart(doc, [small], loadLibrary())?.combo).toBe("drill");
  });

  test("fits() is the hole's own limit", () => {
    const { doc } = plateDoc();
    const hole = doc.add(new CircleEntity({ x: 50, y: 60 }, 2.5));
    const start = selectionStart(doc, [hole], loadLibrary());
    expect(start?.fits(3)).toBe(true);
    expect(start?.fits(6)).toBe(false);
  });
});

describe("Apply with nothing picked", () => {
  const picking = () =>
    [...document.querySelectorAll<HTMLButtonElement>(".tp-dialog button")].find(
      (b) => b.textContent === "Pick",
    )!;
  const apply = () =>
    document.querySelector<HTMLButtonElement>(".tp-dialog .tp-apply-btn")!.click();
  const said = () => [...document.querySelectorAll(".toast")].map((t) => t.textContent).join("|");

  test("says what to click, and is listening for the click", () => {
    const { doc } = plateDoc();
    select();
    openAddToolpath(doc);
    // The user had switched it off: the message would ask for a click nothing hears.
    if (picking().classList.contains("active")) picking().click();
    expect(picking().classList.contains("active")).toBe(false);
    apply();
    expect(said()).toContain("click a shape on the canvas");
    expect(picking().classList.contains("active")).toBe(true);
    expect(doc.operations).toHaveLength(0);
  });

  test("a pocket waiting for its areas is not added as one that cuts nothing", () => {
    const { doc } = plateDoc();
    select();
    openAddToolpath(doc);
    const selects = [...document.querySelectorAll<HTMLSelectElement>(".tp-dialog select")];
    const choose = (value: string) => {
      const sel = selects.find((x) => [...x.options].some((o) => o.value === value))!;
      sel.value = value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    };
    choose("pocket");
    choose("regions");
    apply();
    expect(said()).toContain("click inside an enclosed area");
    expect(doc.operations).toHaveLength(0);
  });
});
