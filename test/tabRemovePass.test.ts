// @vitest-environment happy-dom
/**
 * "Cut tabs off on a last lap" (`TabDef.removePass`): the tabs hold the part
 * through every pass that needs them, then one more lap at full depth, like a
 * finishing pass, cuts each tab away as it reaches it — in slices no deeper
 * than the step-down — so the part comes off the machine with nothing to chisel
 * off or sand.
 *
 * The witness is the PROGRAM, read back by an instrument that shares nothing
 * with the emitter: it walks the posted moves along the cutter centre and keeps,
 * for every point it passes, the lowest the cutter has been there. Two facts
 * come out of that, and they are the two this feature promises:
 *
 *  - nothing is left standing on the lap (the tabs are gone), and
 *  - no single move cut deeper into material than the step-down (a tall tab is
 *    sliced, not buried in one full-width plunge of its whole height).
 *
 * Every assertion that something is gone has a control beside it showing the
 * same instrument sees it standing with the option off — an instrument that
 * sees nothing would otherwise pass every one of these.
 */
import { beforeEach, describe, expect, test } from "vitest";
import { checkProgram, isFinding, MIN_CELLS } from "../src/cam/drawingCheck";
import { defaultFlipSettings, validateFlip } from "../src/cam/flip";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { parseMoves } from "../src/cam/moveStream";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { tabSliceLevels, tabsStayOn } from "../src/cam/tabs";
import { type CAMOperation, DEFAULTS, type TabDef } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { mountCamBar } from "./support/camBar";

// ---------------------------------------------------------------------------
// The instrument

interface Walk {
  /** Lowest Z the cutter centre reached at each sampled point. */
  floor: Map<string, number>;
  /** The deepest single cut into material anywhere, mm. */
  maxCut: number;
}

const key = (x: number, y: number): string => `${x.toFixed(3)},${y.toFixed(3)}`;

/**
 * Walk a program's feed moves along the cutter centre, sampling every 0.5mm of
 * an axis-aligned move (on the absolute 0.5mm grid, so two moves over the same
 * ground sample the same points), and wherever on it ANY move of the program
 * starts or ends. That last part is what lets a lap be seen cutting through the
 * spot, off the grid, where the ramp before it began. A move that is neither
 * axis-aligned nor Z-only THROWS: an instrument that quietly skipped the moves
 * it cannot read would report them as cutting nothing.
 */
function walk(gcode: string): Walk {
  const floor = new Map<string, number>();
  let maxCut = 0;
  const visit = (x: number, y: number, z: number): void => {
    const k = key(x, y);
    const was = floor.get(k) ?? 0; // untouched = stock top
    maxCut = Math.max(maxCut, was - z);
    if (z < was) floor.set(k, z);
  };
  const moves = parseMoves(gcode, 0).filter((m) => m.motion === 1);
  const ends = moves.flatMap((m) => [
    { x: m.px, y: m.py },
    { x: m.x, y: m.y },
  ]);
  for (const m of moves) {
    const dx = m.x - m.px;
    const dy = m.y - m.py;
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
      visit(m.x, m.y, m.z);
      continue;
    }
    if (Math.abs(dx) > 1e-9 && Math.abs(dy) > 1e-9)
      throw new Error(`walk(): diagonal move at line ${m.line} — this instrument can't read it`);
    const zAt = (t: number) => m.pz + (m.z - m.pz) * t;
    const along = Math.abs(dx) > 1e-9 ? "x" : "y";
    const a = along === "x" ? m.px : m.py;
    const b = along === "x" ? m.x : m.y;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const ts = [0, 1];
    for (let g = Math.ceil(lo * 2) / 2; g <= hi + 1e-9; g += 0.5) ts.push((g - a) / (b - a));
    for (const e of ends) {
      const [on, off] = along === "x" ? [e.x, e.y - m.y] : [e.y, e.x - m.x];
      if (Math.abs(off) < 1e-6 && on > lo && on < hi) ts.push((on - a) / (b - a));
    }
    for (const t of ts) {
      const x = along === "x" ? m.px + dx * t : m.x;
      const y = along === "y" ? m.py + dy * t : m.y;
      visit(x, y, zAt(t));
    }
  }
  return { floor, maxCut };
}

/** Points the cutter centre crossed that still stand above `depth`. */
const standing = (w: Walk, depth: number): string[] =>
  [...w.floor].filter(([, z]) => z > depth + 1e-6).map(([k]) => k);

// ---------------------------------------------------------------------------
// The job

const STOCK = 10;

/** One 100 × 70 plate, cut out with a ⌀6 end mill; every move is axis-aligned. */
function plate(tabs: Partial<TabDef> = {}, over: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 300, height: 300 });
  doc.stockThickness = STOCK;
  const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 90 }));
  const op: CAMOperation = {
    id: "cut",
    name: "Cut out",
    type: "profile",
    entityIds: [r.id],
    side: "outside",
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -10.5,
    stepdown: 1,
    stepover: 0.4,
    tabs: { enabled: true, count: 4, width: 12, height: 3, ...tabs },
    ...over,
  };
  doc.operations = [op];
  return { doc, op };
}

const post = (doc: CADDocument): string =>
  generateGCode(doc.operations, doc, { postProcessor: "grbl" });

/** The level the tabs' tops sit at: stock bottom + height. */
const tabTop = (height: number) => -STOCK + height;

// ---------------------------------------------------------------------------

describe("the instrument sees a cut too deep", () => {
  test("a 3mm step at one point reads as a 3mm cut — and a 1mm step as 1mm", () => {
    // The control every slicing assertion below leans on: if this read 0, a
    // "no cut deeper than the step-down" assertion would pass on anything.
    expect(walk("G1 Z-1 F100\nG1 X10\nG1 Z-4\nG1 X0").maxCut).toBeCloseTo(3, 6);
    expect(walk("G1 Z-1 F100\nG1 X10\nG1 Z-2\nG1 X0").maxCut).toBeCloseTo(1, 6);
  });
});

describe("the last lap cuts the tabs off", () => {
  test("off: the tabs stand at their height (the control)", () => {
    const { doc, op } = plate();
    const w = walk(post(doc));
    const left = standing(w, op.depth);
    expect(left.length).toBeGreaterThan(0);
    for (const k of left) expect(w.floor.get(k)).toBeCloseTo(tabTop(3), 6);
  });

  test("on: nothing is left standing anywhere the cutter went", () => {
    const { doc, op } = plate({ removePass: true });
    const w = walk(post(doc));
    expect(standing(w, op.depth)).toEqual([]);
  });

  test("on: every tab point the control left standing is now cut to full depth", () => {
    // Not just "nothing above depth": the very points that held tabs.
    const off = walk(post(plate().doc));
    const on = walk(post(plate({ removePass: true }).doc));
    const tabPoints = standing(off, -10.5);
    expect(tabPoints.length).toBeGreaterThan(0);
    for (const k of tabPoints) expect(on.floor.get(k)).toBeCloseTo(-10.5, 6);
  });

  test("a tab taller than the step-down is sliced, never cut in one go", () => {
    for (const stepdown of [0.75, 1, 1.5, 2, 3]) {
      for (const height of [1, 2, 3, 4]) {
        const { doc, op } = plate({ removePass: true, height }, { stepdown });
        const w = walk(post(doc));
        expect(standing(w, op.depth), `stepdown ${stepdown}, tab ${height}`).toEqual([]);
        expect(w.maxCut, `stepdown ${stepdown}, tab ${height}`).toBeLessThanOrEqual(
          stepdown + 1e-6,
        );
      }
    }
  });

  test("a tab no taller than the step-down costs one lap and no extra moves at the tabs", () => {
    // One slice: the lap runs straight through, as one cutting run.
    const { doc } = plate({ removePass: true, height: 1 }, { stepdown: 2 });
    const g = post(doc);
    const lastLap = g.slice(g.lastIndexOf("G0 Z5\nG0 X"));
    // A straight-through lap on a rectangle: plunge, four sides, retract.
    expect(lastLap.match(/^G1 Z/gm)).toHaveLength(1);
    expect(lastLap.match(/^G1 X/gm)!.length).toBe(4);
  });

  test("off is exactly the program it always was", () => {
    const absent = post(plate().doc);
    expect(post(plate({ removePass: false }).doc)).toBe(absent);
  });
});

describe("with a finishing pass, the finishing lap is the one that cuts them", () => {
  const laps = (g: string) => g.match(/^G0 Z5\nG0 X/gm)?.length ?? 0;

  test("no extra lap: the finishing lap stops lifting", () => {
    const fin = { finishPass: true, finishAllowance: 0 };
    const off = post(plate({}, fin).doc);
    const on = post(plate({ removePass: true }, fin).doc);
    expect(laps(on)).toBe(laps(off));
    const w = walk(on);
    expect(standing(w, -10.5)).toEqual([]);
    expect(w.maxCut).toBeLessThanOrEqual(1 + 1e-6);
  });

  test("without one, the cut-off lap is one more lap", () => {
    expect(laps(post(plate({ removePass: true }).doc))).toBe(laps(post(plate().doc)) + 1);
  });

  test("with an allowance, the drawing check finds the outline cut clean through", () => {
    // The finishing lap sits on another offset, which `walk` samples on other
    // points; the drawing check rasterises the program itself, so it can say.
    const fin = { finishPass: true, finishAllowance: 0.5 };
    const off = plate({}, fin);
    expect(checkProgram(off.doc, post(off.doc))[0].tabs?.found).toBe(4); // control
    const on = plate({ removePass: true }, fin);
    const [rep] = checkProgram(on.doc, post(on.doc));
    expect(rep.tabs).toBeUndefined();
    expect(rep.missing).toBeLessThan(MIN_CELLS);
    expect(isFinding(rep)).toBe(false);
  });
});

describe("the awkward laps", () => {
  /**
   * Two parts one cutter apart, where the small one's lap starts, at its corner (103, 83), on
   * the tab in the middle of the big one's side. A lap's own tabs never cover its start: they
   * are spaced from it, and there are fewer where they would meet.
   */
  const startsOnATab = (tabs: Partial<TabDef>): CADDocument => {
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.stockThickness = STOCK;
    const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 100, y: 80 }));
    const b = doc.add(new RectEntity({ x: 106, y: 20 }, { x: 232, y: 146 }));
    const own = { enabled: true, count: 4, width: 12, height: 3, ...tabs };
    doc.operations = [{ ...plate().op, entityIds: [a.id, b.id], tabs: own }];
    return doc;
  };

  test("tabs that cover the lap's start: it goes in at the tab top, not through the tab", () => {
    // Plunging straight to depth there would drill the whole 3mm tab height in one go.
    const w = walk(post(startsOnATab({ removePass: true })));
    expect(standing(w, -10.5)).toEqual([]);
    expect(w.maxCut).toBeLessThanOrEqual(1 + 1e-6);
  });

  test("tabs that cover the lap's start are not drilled through by the passes that leave them", () => {
    // Found by the test above: with the option OFF, every pass below the tab
    // top plunged to its own depth at the lap's first point and only then
    // lifted over the tab, boring a cutter-sized hole down through it — the
    // tab survived everywhere except at the one place the program began.
    const w = walk(post(startsOnATab({})));
    expect(w.floor.get(key(103, 83))).toBeCloseTo(tabTop(3), 6);
    expect(w.maxCut).toBeLessThanOrEqual(1 + 1e-6);
  });

  test("two parts sharing one cut line: the borrowed tabs come off too", () => {
    // 6mm apart with a ⌀6 cutter: both laps run down the same line, and each
    // rides over the other's tabs there (gcode.ts tabShare).
    const doc = new CADDocument({ width: 300, height: 300 });
    doc.stockThickness = STOCK;
    const a = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 100, y: 80 }));
    const b = doc.add(new RectEntity({ x: 106, y: 20 }, { x: 186, y: 80 }));
    const mk = (tabs: Partial<TabDef>): CAMOperation => ({
      ...plate().op,
      entityIds: [a.id, b.id],
      tabs: { enabled: true, count: 4, width: 12, height: 3, ...tabs },
    });
    doc.operations = [mk({})];
    expect(standing(walk(post(doc)), -10.5).length).toBeGreaterThan(0); // control
    doc.operations = [mk({ removePass: true })];
    const w = walk(post(doc));
    expect(standing(w, -10.5)).toEqual([]);
    expect(w.maxCut).toBeLessThanOrEqual(1 + 1e-6);
  });

  test("skip edges on the stock edge: the tabs on the runs it does cut come off", () => {
    // The plate sits on the stock's corner, so two sides are in air and skipped.
    const mk = (tabs: Partial<TabDef>) => {
      const doc = new CADDocument({ width: 300, height: 300 });
      doc.stockThickness = STOCK;
      const r = doc.add(new RectEntity({ x: 0, y: 0 }, { x: 100, y: 70 }));
      doc.operations = [
        { ...plate().op, entityIds: [r.id], skipStockEdges: true, tabs: { ...plate().op.tabs!, ...tabs } },
      ];
      return doc;
    };
    const tabPoints = standing(walk(post(mk({}))), -10.5);
    expect(tabPoints.length).toBeGreaterThan(0); // control
    const w = walk(post(mk({ removePass: true })));
    for (const k of tabPoints) expect(w.floor.get(k)).toBeCloseTo(-10.5, 6);
    expect(w.maxCut).toBeLessThanOrEqual(1 + 1e-6);
  });

  test("a circle: the drawing check finds it cut clean round", () => {
    const mk = (tabs: Partial<TabDef>) => {
      const doc = new CADDocument({ width: 300, height: 300 });
      doc.stockThickness = STOCK;
      const c = doc.add(new CircleEntity({ x: 80, y: 80 }, 40));
      doc.operations = [{ ...plate().op, entityIds: [c.id], tabs: { ...plate().op.tabs!, ...tabs } }];
      return doc;
    };
    const off = mk({});
    expect(checkProgram(off, post(off))[0].tabs?.found).toBe(4); // control
    const on = mk({ removePass: true });
    const [rep] = checkProgram(on, post(on));
    expect(rep.tabs).toBeUndefined();
    expect(rep.missing).toBeLessThan(MIN_CELLS);
  });
});

describe("the 3-D preview shows the part cut free", () => {
  /** Cells inside the kerf band still standing between the bed and the stock top. */
  function standingCells(doc: CADDocument): number {
    const hm = rasterizeStock(doc.operations, doc);
    const cell = hm.cellMM ?? 1;
    let n = 0;
    // The kerf centreline of the plate's bottom edge (y = 17), across its length.
    const row = Math.round(17 / cell);
    for (let i = Math.round(25 / cell); i <= Math.round(115 / cell); i++) {
      const h = hm.data[row * hm.gridW + i];
      if (h > 1e-6 && h < hm.stockT - 1e-6) n++;
    }
    return n;
  }

  test("off it shows the tab; on it shows the edge cut clean through", () => {
    expect(standingCells(plate().doc)).toBeGreaterThan(0); // control
    expect(standingCells(plate({ removePass: true }).doc)).toBe(0);
  });
});

describe("checks that ask whether the part is still held", () => {
  test("tabsStayOn: only tabs that are on and not cut off", () => {
    expect(tabsStayOn(undefined)).toBe(false);
    expect(tabsStayOn({ enabled: false })).toBe(false);
    expect(tabsStayOn({ enabled: true })).toBe(true);
    expect(tabsStayOn({ enabled: true, removePass: true })).toBe(false);
  });

  test("pre-flight: machining inside a part after a cut-off lap is an error, not a warning", () => {
    const run = (removePass: boolean) => {
      const doc = new CADDocument({ width: 400, height: 300 });
      doc.stockThickness = 12;
      const p = doc.add(new RectEntity({ x: 50, y: 50 }, { x: 150, y: 130 }));
      const hole = doc.add(new CircleEntity({ x: 100, y: 90 }, 15));
      const op = (o: Partial<CAMOperation>) =>
        ({ ...DEFAULTS, id: o.name, type: "profile", side: "outside", entityIds: [], depth: -12, ...o }) as CAMOperation;
      doc.operations = [
        op({
          name: "Cut outline",
          entityIds: [p.id],
          tabs: { enabled: true, count: 4, width: 10, height: 2, removePass },
        }),
        op({ name: "Bore", side: "inside", entityIds: [hole.id] }),
      ];
      return lintGCode("", buildLintContext(doc)).filter((f) => f.code === "cut-free-before-finish");
    };
    expect(run(false).map((f) => f.severity)).toEqual(["warning"]); // control: held by tabs
    expect(run(true).map((f) => f.severity)).toEqual(["error"]);
  });

  test("two-sided job: tabs cut off on the top side free the part before the flip", () => {
    const run = (tabs: TabDef | undefined) => {
      const doc = new CADDocument({ width: 200, height: 120 });
      doc.stockThickness = 5;
      const r = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 80, y: 100 }));
      const h = doc.add(new CircleEntity({ x: 100, y: 60 }, 3));
      doc.operations = [
        { ...plate().op, id: "t", entityIds: [r.id], depth: -6, face: "top", tabs },
        { ...plate().op, id: "b", type: "drill", toolType: "drill", entityIds: [h.id], depth: -3, face: "bottom", tabs: undefined },
      ];
      doc.flip = defaultFlipSettings(doc);
      return validateFlip(doc).some((w) => /comes loose/.test(w));
    };
    const tabs: TabDef = { enabled: true, count: 4, width: 12, height: 2 };
    expect(run(tabs)).toBe(false); // control: tabs that stay hold it
    expect(run({ ...tabs, removePass: true })).toBe(true);
  });
});

describe("tabSliceLevels", () => {
  test("down from the tab top in step-down slices, the last one at the floor", () => {
    expect(tabSliceLevels(-7, -10.5, 1)).toEqual([-8, -9, -10, -10.5]);
    expect(tabSliceLevels(-7, -10, 1.5)).toEqual([-8.5, -10]);
    expect(tabSliceLevels(-8, -10, 3)).toEqual([-10]);
    expect(tabSliceLevels(-8, -10, 2)).toEqual([-10]); // exactly one step: one slice
    expect(tabSliceLevels(-8, -10, 0)).toEqual([-10]); // no step-down: never loops
  });
});

// ---------------------------------------------------------------------------
// The dialog

function openDialog(doc: CADDocument): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountCamBar(host, doc);
  const addBtn = [...host.querySelectorAll("button.cam-add-btn")].find((b) =>
    b.textContent?.includes("Add Toolpath"),
  ) as HTMLButtonElement | undefined;
  if (!addBtn) throw new Error("no '+ Add Toolpath' button");
  addBtn.click();
  const dialog = document.querySelector(".tp-dialog") as HTMLElement | null;
  if (!dialog) throw new Error("dialog did not open");
  return dialog;
}

function apply(dialog: HTMLElement): void {
  const btn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Apply",
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error("no Apply button");
  btn.click();
}

const shown = (el: HTMLElement) => el.style.display !== "none";

describe("Add-Toolpath dialog: Cut tabs off on a last lap", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  const millDoc = () => {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.stockThickness = 12;
    // Selected, as a user would before Add Toolpath: the dialog takes it.
    doc.add(new RectEntity({ x: 20, y: 20 }, { x: 120, y: 100 })).selected = true;
    return doc;
  };
  const enableTabs = (dialog: HTMLElement) =>
    (
      [...dialog.querySelectorAll("input[type=checkbox]")].find((c) =>
        c.parentElement?.textContent?.includes("Enable tabs"),
      ) as HTMLInputElement
    ).click();
  const box = (d: HTMLElement) =>
    d.querySelector('[data-testid="tab-remove-pass"]') as HTMLInputElement;
  const note = (d: HTMLElement) => d.querySelector('[data-testid="tab-remove-note"]') as HTMLElement;
  const rowOf = (el: HTMLElement) => el.closest(".tp-field") as HTMLElement;

  test("it appears with the tabs, and the hold-it-down note only once ticked", () => {
    const dialog = openDialog(millDoc());
    expect(shown(rowOf(box(dialog)))).toBe(false);
    enableTabs(dialog);
    expect(shown(rowOf(box(dialog)))).toBe(true);
    expect(rowOf(box(dialog)).textContent).toContain("Cut tabs off on a last lap");
    expect(shown(note(dialog))).toBe(false);
    box(dialog).click();
    expect(shown(note(dialog))).toBe(true);
    expect(note(dialog).textContent).toMatch(/comes loose on the machine/);
  });

  test("ticked, it is saved on the toolpath; left alone, the file does not mention it", () => {
    const doc = millDoc();
    let dialog = openDialog(doc);
    enableTabs(dialog);
    apply(dialog);
    const plain = doc.operations.at(-1)!;
    expect(plain.tabs?.enabled).toBe(true);
    expect(JSON.stringify(plain.tabs)).not.toContain("removePass");

    document.body.innerHTML = "";
    dialog = openDialog(doc);
    enableTabs(dialog);
    box(dialog).click();
    apply(dialog);
    expect(doc.operations.at(-1)!.tabs?.removePass).toBe(true);
  });
});
