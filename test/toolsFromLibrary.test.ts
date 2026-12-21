// @vitest-environment happy-dom
/**
 * The tool library is the only source of cutters (M1 slice 3, benchmark F11).
 *
 * Before this, every path that made a toolpath for the user invented its tool:
 * a generator asked for "⌀6 end mill, T1" and got it whatever T1 was in the
 * library (a 1/8" end mill out of the box); a new toolpath started as the same
 * ⌀6 on T1; a V-Carve turned the end mill into a V-bit and kept its number.
 * Pre-flight caught the resulting tool-number clash in four benchmark jobs of
 * six. Each test here drives one of those paths with the library a new user
 * has, and checks the cutter it picked is a real one, with its own number.
 */

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { tabWidthFor } from "../src/cam/tabs";
import { duplicateToolNumbers, loadLibrary, removeTools, saveLibrary } from "../src/cam/toolLibrary";
import { firstToolOfType, linkOpToTool, pickLibraryTool } from "../src/cam/toolPick";
import { type CAMOperation, DEFAULTS, type ToolDef } from "../src/cam/types";
import { registerEmbeddedImage } from "../src/core/imageManager";
import { StorageKeys } from "../src/core/storageKeys";
import { suggestDrawingOps, textVCarveOp } from "../src/generators/drawingSuggest";
import { GENERATORS, runGenerator } from "../src/generators/index";
import { buildOp } from "../src/generators/suggestOps";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RasterImageEntity, RectEntity } from "../src/model/entities";
import { createInitialOpState, startingTool } from "../src/ui/camBar/dialog/opDialogState";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

const EM_18 = "builtin-em-3175"; // 1/8" end mill, T1
const EM_14 = "builtin-em-635"; // 1/4" end mill, T2
const VBIT_60 = "builtin-vbit-60"; // T3
const BALL_3 = "builtin-bn-3"; // T5
const DRILL_3 = "builtin-drill-3"; // T7
const EM_3 = "builtin-em-3"; // 3mm end mill, T8
const EM_6 = "builtin-em-6"; // 6mm end mill, T9

/**
 * Most tests below are an inch shop's job: they were written when the only end
 * mills were the 1/8" and the 1/4", and a pick now prefers the unit you draw in.
 * "each unit gets its own pair" holds the millimetre side.
 */
const inchDoc = (width: number, height: number) => new CADDocument({ width, height }, "in");

/** The library a brand-new user has. */
let library: ToolDef[];
beforeEach(() => {
  localStorage.clear();
  library = loadLibrary();
});
afterEach(() => {
  closeAllModals();
  document.body.innerHTML = "";
});

const tool = (over: Partial<ToolDef> & Pick<ToolDef, "id" | "diameter">): ToolDef => ({
  name: over.id,
  toolType: "end-mill",
  feedrate: 1000,
  plungeRate: 300,
  spindleSpeed: 18000,
  safeZ: 5,
  ...over,
});

describe("pickLibraryTool", () => {
  const ems = [tool({ id: "a", diameter: 3.175, number: 1 }), tool({ id: "b", diameter: 6.35, number: 2 })];

  test("the closest to what the cut prefers, never wider than it can take", () => {
    expect(pickLibraryTool(ems, { toolType: "end-mill", preferred: 6, max: 13 })?.id).toBe("b");
    expect(pickLibraryTool(ems, { toolType: "end-mill", preferred: 6, max: 6 })?.id).toBe("a");
    expect(pickLibraryTool(ems, { toolType: "end-mill", preferred: 3, max: 6.09 })?.id).toBe("a");
    // `max` defaults to `preferred`: nothing at or under 3.
    expect(pickLibraryTool(ems, { toolType: "end-mill", preferred: 3 })).toBeUndefined();
  });

  test("the same type only", () => {
    expect(pickLibraryTool(ems, { toolType: "ball-nose", preferred: 6, max: 13 })).toBeUndefined();
  });

  test("a drill must be the hole's size", () => {
    const drills = [
      tool({ id: "d3", diameter: 3, toolType: "drill" }),
      tool({ id: "d5", diameter: 5, toolType: "drill" }),
    ];
    expect(pickLibraryTool(drills, { toolType: "drill", preferred: 5 })?.id).toBe("d5");
    expect(pickLibraryTool(drills, { toolType: "drill", preferred: 4 })).toBeUndefined();
  });

  test("on a tie, the smaller; then the one with a T-number, the lower first", () => {
    const lib = [
      tool({ id: "four-unnumbered", diameter: 4 }),
      tool({ id: "eight", diameter: 8, number: 2 }),
      tool({ id: "four-t5", diameter: 4, number: 5 }),
      tool({ id: "four-t3", diameter: 4, number: 3 }),
    ];
    expect(pickLibraryTool(lib, { toolType: "end-mill", preferred: 6, max: 10 })?.id).toBe("four-t3");
  });

  test("the caller's own test has the last word", () => {
    const picked = pickLibraryTool(ems, { toolType: "end-mill", preferred: 6, max: 13, fits: (d) => d < 5 });
    expect(picked?.id).toBe("a");
  });

  test("firstToolOfType: the lowest T-number, unnumbered last", () => {
    const vbits = [
      tool({ id: "x", diameter: 0.1, toolType: "v-bit" }),
      tool({ id: "t4", diameter: 0.1, toolType: "v-bit", number: 4 }),
      tool({ id: "t3", diameter: 0.1, toolType: "v-bit", number: 3 }),
    ];
    expect(firstToolOfType(vbits, "v-bit")?.id).toBe("t3");
  });

  test("linking seeds the number and pass depth, but not over a formula", () => {
    const op = { toolNumber: 9, stepdown: 1, paramExprs: { toolNumber: "n" } } as unknown as CAMOperation;
    linkOpToTool(op, tool({ id: "s", diameter: 4, number: 2, stepdown: 0.8 }));
    expect(op.toolId).toBe("s");
    expect(op.toolNumber).toBe(9);
    expect(op.stepdown).toBe(0.8);
  });
});

/** Every pre-flight finding code for the doc as it stands. */
function findingCodes(doc: CADDocument): string[] {
  return lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);
}

describe("the inch built-ins read in inches", () => {
  /** A library saved by the old seed: the inch end mills on round METRIC numbers. */
  function oldLibrary(eighth: Partial<ToolDef> = {}): void {
    const old = loadLibrary().map((t) =>
      t.id === EM_18
        ? { ...t, feedrate: 1000, plungeRate: 300, safeZ: 5, ...eighth }
        : t.id === EM_14
          ? { ...t, feedrate: 1500, plungeRate: 400, safeZ: 5 }
          : t,
    );
    saveLibrary(old);
    localStorage.removeItem(StorageKeys.toolLibraryInchFeedsRounded);
  }
  const inches = (mm: number) => mm / 25.4;

  test("a new library: 40 and 12 in/min and a 0.2in clearance on the 1/8\", 60 and 16 on the 1/4\"", () => {
    const by = (id: string) => library.find((t) => t.id === id)!;
    const read = (id: string) => [by(id).feedrate, by(id).plungeRate, by(id).safeZ].map(inches);
    for (const [i, v] of read(EM_18).entries()) expect(v).toBeCloseTo([40, 12, 0.2][i], 9);
    for (const [i, v] of read(EM_14).entries()) expect(v).toBeCloseTo([60, 16, 0.2][i], 9);
  });

  test("an existing library still on the old seed is rounded, once", () => {
    oldLibrary();
    const lib = loadLibrary();
    expect(inches(lib.find((t) => t.id === EM_18)!.feedrate)).toBeCloseTo(40, 9);
    expect(inches(lib.find((t) => t.id === EM_14)!.plungeRate)).toBeCloseTo(16, 9);
    // A feed typed after the migration is the person's, and survives every load.
    saveLibrary(lib.map((t) => (t.id === EM_18 ? { ...t, feedrate: 1000, plungeRate: 300, safeZ: 5 } : t)));
    loadLibrary();
    expect(loadLibrary().find((t) => t.id === EM_18)!.feedrate).toBe(1000);
  });

  test("control: a feed the person changed before the migration is left alone", () => {
    oldLibrary({ feedrate: 800 });
    const t = loadLibrary().find((x) => x.id === EM_18)!;
    expect([t.feedrate, t.plungeRate, t.safeZ]).toEqual([800, 300, 5]);
  });
});

describe("generators cut with your tools", () => {
  test("the finger box: the outline on your 1/4\" end mill, the grooves on your 1/8\"", () => {
    const doc = inchDoc(500, 500);
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    const profile = doc.operations.find((o) => o.type === "profile")!;
    const pocket = doc.operations.find((o) => o.type === "pocket")!;
    expect(profile).toMatchObject({ toolId: EM_14, toolNumber: 2, diameter: 6.35 });
    expect(pocket).toMatchObject({ toolId: EM_18, toolNumber: 1, diameter: 3.175 });
    // In the file, so the link resolves when it is opened anywhere else.
    expect(doc.tools.map((t) => t.id).sort()).toEqual([EM_18, EM_14].sort());
    // Tabs are sized against the cutter that cuts them, not the one it replaced.
    expect(profile.tabs?.width).toBeCloseTo(tabWidthFor(6.35), 9);
  });

  // Perturbation: the SAME generator, inserted with and without the library.
  // Swapping invented cutters for real ones must never give pre-flight something
  // new to say, and every number must belong to the cutter that carries it.
  for (const [id, gen] of Object.entries(GENERATORS)) {
    test(`${id}: your tools add no pre-flight finding, and every number is its own tool's`, () => {
      const plain = new CADDocument({ width: 500, height: 500 });
      runGenerator(plain, gen, {}, { createOps: true });
      const withLib = new CADDocument({ width: 500, height: 500 });
      runGenerator(withLib, gen, {}, { createOps: true, library });

      const before = new Set(findingCodes(plain));
      const after = findingCodes(withLib);
      expect(after.filter((c) => !before.has(c)), `${id}: new findings`).toEqual([]);
      expect(after).not.toContain("tool-number-collision");

      const libNumbers = new Set(library.map((t) => t.number));
      for (const op of withLib.operations) {
        const t = library.find((x) => x.id === op.toolId);
        if (t) expect(op.toolNumber, `${id} ${op.name}`).toBe(t.number);
        else expect(libNumbers.has(op.toolNumber), `${id} ${op.name}: T${op.toolNumber} is a library tool's`).toBe(false);
      }
    });
  }

  test("a pass depth the part names beats the tool's own; without one, the tool's stands", () => {
    const deep = [tool({ id: "deep", diameter: 6, number: 4, stepdown: 2 })];
    const spec = { name: "cut", kind: "profile-outside" as const, depth: -6, toolDiameter: 6 };
    const doc = new CADDocument({ width: 100, height: 100 });
    expect(buildOp(doc, { ...spec, stepdown: 0.4 }, [], { library: deep })).toMatchObject({
      toolId: "deep",
      stepdown: 0.4,
    });
    expect(buildOp(doc, spec, [], { library: deep })).toMatchObject({ toolId: "deep", stepdown: 2 });
  });

  test("nothing in the library fits: the generator's own cutter, on a number no library tool has", () => {
    const onlyQuarter = library.filter((t) => t.id === EM_14);
    const doc = new CADDocument({ width: 500, height: 500 });
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library: onlyQuarter });
    const pocket = doc.operations.find((o) => o.type === "pocket")!;
    const profile = doc.operations.find((o) => o.type === "profile")!;
    // 6.35 does not fit a 6.1 mm groove.
    expect(pocket.toolId).toBeUndefined();
    expect(pocket.diameter).toBe(3);
    expect(pocket.toolNumber).not.toBe(2);
    expect(profile).toMatchObject({ toolId: EM_14, toolNumber: 2 });
  });

  test("a job's own copy of a tool stands: inserting never changes a toolpath already there", () => {
    // The job carries its own 1/4" (slowed to 500 for this material), and a toolpath runs it.
    const doc = new CADDocument({ width: 500, height: 500 });
    const jobs = { ...library.find((t) => t.id === EM_14)!, feedrate: 500 };
    doc.tools.push(jobs);
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    const before = doc.operations.map((o) => ({ ...o }));
    // A second part into the same job, with the library's 1/4" still at 1000 mm/min.
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    expect(doc.tools.find((t) => t.id === EM_14)?.feedrate).toBe(500);
    for (const op of doc.operations.filter((o) => o.toolId === EM_14)) expect(op.feedrate).toBe(500);
    // The first part's toolpaths are as they were.
    expect(doc.operations.slice(0, before.length)).toEqual(before);
  });

  test("an older job's numbering wins: a library tool whose slot another cutter holds takes a free number", () => {
    // A file from before tools came from the library: an invented ⌀6 end mill on T2.
    const doc = inchDoc(500, 500);
    doc.add(new RectEntity({ x: 400, y: 400 }, { x: 450, y: 450 }, "old"));
    const old = {
      ...runGenerator(new CADDocument({ width: 500, height: 500 }), GENERATORS["finger-box"], {}, { createOps: true })
        .operations[0],
      id: "old-op",
      entityIds: ["old"],
      regions: undefined,
      toolNumber: 2,
      diameter: 6,
      toolId: undefined,
    } as CAMOperation;
    doc.operations.push(old);
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    const profile = doc.operations.find((o) => o.type === "profile" && o.id !== "old-op")!;
    expect(profile.toolId).toBe(EM_14);
    expect(profile.toolNumber).not.toBe(2);
    expect(old.toolNumber).toBe(2);
    expect(findingCodes(doc)).not.toContain("tool-number-collision");
  });

  test("the fit-test coupon still cuts with one tool, from the library where one fits", () => {
    for (const t of [3, 6, 12, 18]) {
      const doc = new CADDocument({ width: 500, height: 500 });
      doc.stockThickness = t;
      runGenerator(doc, GENERATORS["fit-test"], { thickness: t }, { createOps: true, library });
      const [a, b] = doc.operations;
      expect(a.toolId, `t=${t}`).toBe(b.toolId);
      expect(a.toolNumber, `t=${t}`).toBe(b.toolNumber);
      expect(a.diameter, `t=${t}`).toBe(b.diameter);
      // The tightest slot is t wide; the bit is narrower.
      expect(a.diameter, `t=${t}`).toBeLessThan(t);
    }
  });
});

describe("inserting a part from the Insert menu", () => {
  function insert(doc: CADDocument, id: string): string {
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: GENERATORS[id] });
    const dialogs = [...document.querySelectorAll(".tp-dialog")];
    (dialogs[dialogs.length - 1].querySelector(".tp-apply-btn") as HTMLButtonElement).click();
    return [...document.querySelectorAll(".toast")].map((e) => e.textContent ?? "").join("\n");
  }

  test("a toolpath no library tool fits is named, with the cutter it was given instead", () => {
    // Only the 1/4": too wide for the finger box's 6.1 mm grooves.
    removeTools(library.filter((t) => t.id !== EM_14).map((t) => t.id));
    const doc = new CADDocument({ width: 500, height: 500 });
    doc.stockThickness = 6; // the dialog sizes the box to the board: 6 mm grooves
    const said = insert(doc, "finger-box");
    expect(doc.operations.some((o) => o.type === "pocket" && !o.toolId)).toBe(true);
    expect(said).toContain("No tool in your library fits");
    // By the toolpath's name, and the cutter it runs instead.
    expect(said).toContain("Bottom grooves — Pocket: End Mill ⌀3.00 mm");
  });

  test("control: every toolpath on a library tool, and nothing is said", () => {
    const doc = new CADDocument({ width: 500, height: 500 });
    expect(doc.operations).toHaveLength(0);
    const said = insert(doc, "finger-box");
    expect(doc.operations.length).toBeGreaterThan(0);
    expect(doc.operations.every((o) => o.toolId)).toBe(true);
    expect(said).not.toContain("No tool in your library fits");
  });
});

describe("Suggest Toolpaths and cutouts cut with your tools", () => {
  function plate(): CADDocument {
    const doc = inchDoc(400, 300);
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 120, y: 80 }, "outline"));
    doc.add(new CircleEntity({ x: 20, y: 20 }, 1.5, "hole3")); // ⌀3: drilled
    doc.add(new RectEntity({ x: 60, y: 30 }, { x: 65, y: 35 }, "square5")); // 5 mm: too small for ⌀6
    return doc;
  }

  test("the outline on your 1/4\", a ⌀3 hole with your 3 mm drill, a 5 mm hole with your 1/8\"", () => {
    const doc = plate();
    const { ops, skipped } = suggestDrawingOps(doc, library);
    const by = (id: string) => ops.find((o) => o.entityIds.includes(id));
    expect(by("outline")).toMatchObject({ toolId: EM_14, toolNumber: 2 });
    expect(by("hole3")).toMatchObject({ type: "drill", toolId: DRILL_3, toolNumber: 7 });
    expect(by("square5")).toMatchObject({ toolId: EM_18, toolNumber: 1, side: "inside" });
    expect(skipped).toEqual([]);
  });

  test("control: without a library the 5 mm hole is still too small for the default cutter", () => {
    const { ops, skipped } = suggestDrawingOps(plate());
    expect(ops.some((o) => o.entityIds.includes("square5"))).toBe(false);
    expect(skipped.map((s) => s.reason)).toContain("tooSmall");
  });

  test("lettering is V-carved with your V-bit, at its own angle", () => {
    const doc = plate();
    const op = textVCarveOp(doc, "Lettering", ["outline"], library)!;
    expect(op).toMatchObject({ type: "vcarve", toolType: "v-bit", toolId: VBIT_60, toolNumber: 3, vAngle: 60 });
  });
});

describe("a new toolpath's first tool", () => {
  test("with nothing to go on, the end mill you numbered first, linked", () => {
    const doc = inchDoc(400, 300);
    expect(startingTool(doc, "end-mill", library)).toMatchObject({ toolId: EM_18, toolNumber: 1, diameter: 3.175 });
    expect(doc.tools.map((t) => t.id)).toEqual([EM_18]);
  });

  test("the last toolpath's tool, as Fusion and Carbide Create do, but never one of the wrong type", () => {
    const doc = inchDoc(400, 300);
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    // The outline runs last, on the 1/4".
    expect(startingTool(doc, "end-mill", library)).toMatchObject({ toolId: EM_14, toolNumber: 2 });
    // A V-carve after it is skipped over, not handed to a pocket.
    doc.add(new RectEntity({ x: 300, y: 200 }, { x: 330, y: 220 }, "txt"));
    doc.operations.push(textVCarveOp(doc, "Lettering", ["txt"], library)!);
    expect(startingTool(doc, "end-mill", library)).toMatchObject({ toolId: EM_14, toolNumber: 2 });
    expect(startingTool(doc, "v-bit", library)).toMatchObject({ toolId: VBIT_60, toolNumber: 3 });
  });

  test("control: no library and no toolpaths keeps the built-in default", () => {
    const doc = new CADDocument({ width: 400, height: 300 });
    expect(startingTool(doc, "end-mill")).toBeUndefined();
    const s = createInitialOpState(null, doc, []);
    expect(s).toMatchObject({ toolId: undefined, toolNumber: DEFAULTS.toolNumber, diameter: DEFAULTS.diameter });
  });

  test("a new profile switched to relief later roughs with your tool too, not an invented one", () => {
    const doc = inchDoc(100, 80);
    const s = createInitialOpState(null, doc, [], library);
    expect(s.combo).not.toBe("relief");
    // Twice the 1/8" it starts on is the 1/4", and never the finisher's T1.
    expect(s.reliefRough).toMatchObject({ toolId: EM_14, toolNumber: 2, diameter: 6.35 });
  });

  test("a new relief: your ball nose to finish, your end mill nearest twice its size to rough", () => {
    registerEmbeddedImage({
      id: "tools-lib-img",
      name: "tools-lib-img",
      width: 8,
      height: 8,
      data: btoa(String.fromCharCode(...new Array(64).fill(0))),
    });
    const doc = inchDoc(100, 80);
    const image = doc.add(new RasterImageEntity("tools-lib-img", { x: 10, y: 10 }, 40, 40, 0));
    const s = createInitialOpState(null, doc, [image], library);
    expect(s).toMatchObject({ combo: "relief", toolType: "ball-nose", toolId: BALL_3, toolNumber: 5 });
    expect(s.reliefRough).toMatchObject({ toolType: "end-mill", toolId: EM_14, toolNumber: 2 });
  });
});

describe("in the toolpath dialog", () => {
  function openNew(doc: CADDocument): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    const add = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
      b.textContent?.includes("Add Toolpath"),
    ) as HTMLButtonElement;
    add.click();
    return document.querySelector(".tp-dialog") as HTMLElement;
  }
  function pick(dialog: HTMLElement, combo: string): void {
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]')!;
    sel.value = combo;
    sel.dispatchEvent(new Event("change"));
  }
  const summary = (dialog: HTMLElement): string =>
    dialog.querySelector('[data-testid="tool-summary"]')?.textContent ?? "";
  function rectDoc(unit: "mm" | "in" = "mm"): CADDocument {
    const doc = new CADDocument({ width: 400, height: 300 }, unit);
    doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1")).selected = true;
    return doc;
  }

  test("a new toolpath starts on your first end mill, named as you named it", () => {
    const doc = rectDoc("in");
    const dialog = openNew(doc);
    expect(summary(dialog)).toContain('1/8" End Mill');
    expect(summary(dialog)).toContain("T1");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations[0]).toMatchObject({ toolId: EM_18, toolNumber: 1, diameter: 3.175 });
  });

  test("V-Carve loads your V-bit with its own number; back on a profile, your end mill returns whole", () => {
    const doc = rectDoc("in");
    const dialog = openNew(doc);
    pick(dialog, "vcarve");
    expect(summary(dialog)).toContain("60° V-Bit");
    expect(summary(dialog)).toContain("T3");
    pick(dialog, "profile-outside");
    expect(summary(dialog)).toContain('1/8" End Mill');
    expect(summary(dialog)).toContain("T1");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations[0]).toMatchObject({ toolType: "end-mill", toolId: EM_18, toolNumber: 1, diameter: 3.175 });
  });

  test("Chamfer loads your V-bit too", () => {
    const dialog = openNew(rectDoc());
    pick(dialog, "chamfer");
    expect(summary(dialog)).toContain("60° V-Bit");
    expect(summary(dialog)).toContain("T3");
  });

  test("control: a V-Carve applied keeps your V-bit, not the end mill's number", () => {
    const doc = rectDoc();
    const dialog = openNew(doc);
    pick(dialog, "vcarve");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations[0]).toMatchObject({ toolType: "v-bit", toolId: VBIT_60, toolNumber: 3 });
  });

  test("V-Carve in an older job: your V-bit, but not on a number the job gave another cutter", () => {
    const doc = rectDoc();
    // An older job's toolpath: an invented ⌀6 end mill on T3, the V-bit's slot.
    const dialog0 = openNew(doc);
    dialog0.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    Object.assign(doc.operations[0], { toolId: undefined, toolNumber: 3, diameter: 6 });
    closeAllModals();
    document.body.innerHTML = "";

    const dialog = openNew(doc);
    pick(dialog, "vcarve");
    expect(summary(dialog)).toContain("60° V-Bit");
    expect(summary(dialog)).not.toContain("T3");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations[1]).toMatchObject({ toolId: VBIT_60 });
    expect(doc.operations[1].toolNumber).not.toBe(3);
    expect(findingCodes(doc)).not.toContain("tool-number-collision");
  });

  test("V-Carve takes the job's copy of your V-bit, and leaves the toolpath already on it alone", () => {
    const doc = rectDoc();
    // A V-carve already in the job, on its own copy of the V-bit, slowed to 400.
    const first = openNew(doc);
    pick(first, "vcarve");
    first.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    doc.tools.find((t) => t.id === VBIT_60)!.feedrate = 400;
    closeAllModals();
    document.body.innerHTML = "";

    // A pocket: the gate is not involved, then V-Carve forces the V-bit in.
    const dialog = openNew(doc);
    pick(dialog, "pocket");
    pick(dialog, "vcarve");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.tools.find((t) => t.id === VBIT_60)?.feedrate).toBe(400);
    expect(doc.operations.map((o) => o.toolId)).toEqual([VBIT_60, VBIT_60]);
    expect(doc.operations[1].toolNumber).toBe(doc.operations[0].toolNumber);
  });

  test("the benchmark's clash: a finger box, then a toolpath of your own, is one tool per number", () => {
    const doc = rectDoc();
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    for (const e of doc.entities) e.selected = e.id === "R1";
    const dialog = openNew(doc);
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations).toHaveLength(3);
    expect(findingCodes(doc)).not.toContain("tool-number-collision");
  });
});

describe("each unit gets its own pair of end mills", () => {
  // Before the 3 mm and 6 mm, the only end mills were the 1/8" and 1/4": a job
  // drawn in millimetres started every toolpath on the 1/8", read in inches.

  test("the picker: your unit first, even past a closer tool; the other unit only when none of yours fits", () => {
    const lib = [
      tool({ id: "quarter", diameter: 6.35, unit: "in", number: 2 }),
      tool({ id: "six", diameter: 6, unit: "mm", number: 9 }),
    ];
    const want = { toolType: "end-mill" as const, preferred: 6, max: 7 };
    expect(pickLibraryTool(lib, { ...want, unit: "in" })?.id).toBe("quarter");
    expect(pickLibraryTool(lib, { ...want, unit: "mm" })?.id).toBe("six");
    // Control: without a unit it is the closest, as before.
    expect(pickLibraryTool(lib, want)?.id).toBe("six");
    // An inch job whose cut only the 6 mm gets into still gets it.
    expect(pickLibraryTool(lib, { ...want, max: 6.2, unit: "in" })?.id).toBe("six");

    const first = [
      tool({ id: "eighth", diameter: 3.175, unit: "in", number: 1 }),
      tool({ id: "three", diameter: 3, unit: "mm", number: 8 }),
    ];
    expect(firstToolOfType(first, "end-mill", "mm")?.id).toBe("three");
    expect(firstToolOfType(first, "end-mill", "in")?.id).toBe("eighth");
    expect(firstToolOfType(first, "end-mill")?.id).toBe("eighth");
  });

  test("the finger box in a millimetre job: the outline on your 6 mm, the grooves on your 3 mm", () => {
    const doc = new CADDocument({ width: 500, height: 500 }, "mm");
    runGenerator(doc, GENERATORS["finger-box"], {}, { createOps: true, library });
    const profile = doc.operations.find((o) => o.type === "profile")!;
    const pocket = doc.operations.find((o) => o.type === "pocket")!;
    expect(profile).toMatchObject({ toolId: EM_6, toolNumber: 9, diameter: 6 });
    expect(pocket).toMatchObject({ toolId: EM_3, toolNumber: 8, diameter: 3 });
    expect(doc.tools.map((t) => t.id).sort()).toEqual([EM_3, EM_6].sort());
    expect(findingCodes(doc)).not.toContain("tool-number-collision");
  });

  test("Suggest Toolpaths in a millimetre job: your 6 mm outside, your 3 mm in the 5 mm hole, the drill unchanged", () => {
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    doc.add(new RectEntity({ x: 0, y: 0 }, { x: 120, y: 80 }, "outline"));
    doc.add(new CircleEntity({ x: 20, y: 20 }, 1.5, "hole3"));
    doc.add(new RectEntity({ x: 60, y: 30 }, { x: 65, y: 35 }, "square5"));
    const { ops, skipped } = suggestDrawingOps(doc, library);
    const by = (id: string) => ops.find((o) => o.entityIds.includes(id));
    expect(by("outline")).toMatchObject({ toolId: EM_6, toolNumber: 9 });
    expect(by("hole3")).toMatchObject({ type: "drill", toolId: DRILL_3, toolNumber: 7 });
    expect(by("square5")).toMatchObject({ toolId: EM_3, toolNumber: 8, side: "inside" });
    expect(skipped).toEqual([]);
  });

  test("a new toolpath in a millimetre job starts on your 3 mm, and a relief roughs with your 6 mm", () => {
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    expect(startingTool(doc, "end-mill", library)).toMatchObject({ toolId: EM_3, toolNumber: 8, diameter: 3 });
    const s = createInitialOpState(null, new CADDocument({ width: 100, height: 80 }, "mm"), [], library);
    expect(s).toMatchObject({ toolId: EM_3, toolNumber: 8, diameter: 3 });
    expect(s.reliefRough).toMatchObject({ toolId: EM_6, toolNumber: 9, diameter: 6 });
  });

  test("in the dialog: the 3 mm by name, and back from a V-Carve it returns whole", () => {
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 120 }, "R1")).selected = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    (
      [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
        b.textContent?.includes("Add Toolpath"),
      ) as HTMLButtonElement
    ).click();
    const dialog = document.querySelector(".tp-dialog") as HTMLElement;
    const summary = () => dialog.querySelector('[data-testid="tool-summary"]')?.textContent ?? "";
    const sel = dialog.querySelector<HTMLSelectElement>('[data-testid="op-type-select"]')!;
    expect(summary()).toContain("3mm End Mill");
    expect(summary()).toContain("T8");
    sel.value = "vcarve";
    sel.dispatchEvent(new Event("change"));
    expect(summary()).toContain("60° V-Bit");
    sel.value = "profile-outside";
    sel.dispatchEvent(new Event("change"));
    expect(summary()).toContain("3mm End Mill");
    dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
    expect(doc.operations[0]).toMatchObject({ toolId: EM_3, toolNumber: 8, diameter: 3 });
  });

  test("a millimetre job with no metric end mill left falls back to your inch ones", () => {
    removeTools([EM_3, EM_6]);
    const doc = new CADDocument({ width: 400, height: 300 }, "mm");
    expect(startingTool(doc, "end-mill", loadLibrary())).toMatchObject({ toolId: EM_18, toolNumber: 1 });
  });

  test("a library from before the pair gets them at the end, on their own numbers", () => {
    const before = loadLibrary().filter((t) => t.id !== EM_3 && t.id !== EM_6);
    saveLibrary(before);
    const after = loadLibrary();
    expect(after.map((t) => t.id)).toEqual([...before.map((t) => t.id), EM_3, EM_6]);
    expect(after.find((t) => t.id === EM_3)?.number).toBe(8);
    expect(after.find((t) => t.id === EM_6)?.number).toBe(9);
  });

  test("a library where you already use T8: the 3 mm takes a number no tool and no built-in has", () => {
    const before = loadLibrary().filter((t) => t.id !== EM_3 && t.id !== EM_6);
    saveLibrary([...before, tool({ id: "my-downcut", diameter: 3.175, unit: "in", number: 8 })]);
    const after = loadLibrary();
    expect(after.find((t) => t.id === "my-downcut")?.number).toBe(8);
    expect(after.find((t) => t.id === EM_3)?.number).toBe(10);
    // Not pushed off its own slot by the 3 mm.
    expect(after.find((t) => t.id === EM_6)?.number).toBe(9);
    expect(duplicateToolNumbers(after)).toEqual([]);
  });
});
