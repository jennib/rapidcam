// @vitest-environment happy-dom
/**
 * A drill ends in a point. A hole drilled "through" used to stop with that point at the
 * underside of the board, so an M5 screw did not pass its own 5.5 mm hole. These read
 * the posted program and the previewed stock: what is claimed is the hole's width at
 * the bottom, not a flag.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drillBottom, drillPastDepth, drillPointLength } from "../src/cam/drillTip";
import { generateGCode } from "../src/cam/gcode";
import { applyDrillToProfileInside, planDrillToProfileInside, planDrillTipThrough } from "../src/cam/lintFix";
import { buildLintContext, lintDocumentFast, lintGCode } from "../src/cam/lint";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { holeDepth } from "../src/cam/threadOp";
import { type CAMOperation, DEFAULTS, type ToolDef } from "../src/cam/types";
import { suggestDrawingOps } from "../src/generators/drawingSuggest";
import { hardwareHoles } from "../src/generators/hardwareHoles";
import { runGenerator } from "../src/generators/index";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
import { applyLintFix } from "../src/ui/lintFixApply";
import { lintFixLabel, lintMessage } from "../src/ui/lintMessages";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { closeAllModals } from "../src/ui/modal";
import { mountCamBar } from "./support/camBar";

const BOARD = 12;
/** 5.5 mm across at 118 degrees, worked out by hand: 2.75 / tan 59. */
const POINT = 1.6524;

const DRILL = {
  id: "d55",
  name: "5.5 drill",
  unit: "mm",
  toolNumber: 7,
  toolType: "drill",
  diameter: 5.5,
  tipAngle: 118,
  feedrate: 300,
  plungeRate: 100,
  spindleSpeed: 8000,
  safeZ: 5,
} as ToolDef;

const drill = (over: Partial<CAMOperation> = {}): CAMOperation =>
  ({
    ...DEFAULTS,
    id: "d",
    name: "Bolt holes",
    type: "drill",
    side: "outside",
    entityIds: ["H"],
    toolType: "drill",
    diameter: 5.5,
    tipAngle: 118,
    plungeRate: 100,
    depth: -BOARD,
    ...over,
  }) as CAMOperation;

/** One 5.5 mm hole at (40, 40) in a 12 mm board. */
function job(...ops: CAMOperation[]): CADDocument {
  const doc = new CADDocument({ width: 100, height: 100 });
  doc.stockThickness = BOARD;
  doc.add(new CircleEntity({ x: 40, y: 40 }, 2.75, "H"));
  doc.operations = ops;
  return doc;
}
const plunges = (g: string): number[] => [...g.matchAll(/^G1 Z(-[\d.]+)/gm)].map((m) => +m[1]);
const lowest = (doc: CADDocument): number => Math.min(...plunges(generateGCode(doc.operations, doc)));
const checked = (doc: CADDocument): string[] =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);
const short = (doc: CADDocument) => lintDocumentFast(buildLintContext(doc)).find((f) => f.code === "drill-point-short");

/** How wide the previewed hole is, mm, with nothing left under it. */
function openWidth(doc: CADDocument): number {
  const map = rasterizeStock(doc.operations, doc);
  const cells = [...map.data].filter((h) => h <= 1e-4).length;
  const each = (100 / map.gridW) * (100 / map.gridH);
  return 2 * Math.sqrt((cells * each) / Math.PI);
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  closeAllModals();
  setLocaleSetting("en");
  document.body.innerHTML = "";
});

describe("the program", () => {
  it("sends the point below the depth when asked, and stops at the depth when not", () => {
    expect(lowest(job(drill()))).toBeCloseTo(-BOARD, 3);
    expect(lowest(job(drill({ drillTipThrough: true })))).toBeCloseTo(-BOARD - POINT, 2);
  });

  it("does so by pecks, none deeper than asked, and from a start depth", () => {
    const doc = job(drill({ drillTipThrough: true, peckDepth: 4, startDepth: -3 }));
    const z = plunges(generateGCode(doc.operations, doc));
    expect(z).toEqual([-7, -11, expect.closeTo(-BOARD - POINT, 2)]);
  });

  it("a file without the setting posts what it did, and an end mill has no point to send", () => {
    const text = (o: CAMOperation) => {
      const doc = job(o);
      return generateGCode(doc.operations, doc).replace(/^; .*(date|generated).*$/gim, "");
    };
    expect(text(drill({ drillTipThrough: false }))).toBe(text(drill()));
    expect(text(drill())).not.toContain("Drill point goes");
    const mill = { toolType: "end-mill" } as const;
    expect(text(drill({ ...mill, drillTipThrough: true }))).toBe(text(drill(mill)));
  });

  it("a tip angle that cannot be right does not send the drill down by a foot", () => {
    for (const tipAngle of [1, 10, 53])
      expect(drillPastDepth(drill({ drillTipThrough: true, tipAngle })), `${tipAngle}`).toBeLessThanOrEqual(5.5);
    expect(drillPointLength(drill({ tipAngle: 180 }))).toBeCloseTo(0, 6);
    expect(drillPointLength(drill({ tipAngle: undefined }))).toBeCloseTo(POINT, 3);
    expect(drillPointLength(drill({ tipAngle: Number.NaN }))).toBeCloseTo(POINT, 3);
  });

  it("the preview shows the same hole: open to its full width, where it was a pinhole", () => {
    expect(openWidth(job(drill()))).toBeLessThan(1);
    expect(openWidth(job(drill({ drillTipThrough: true })))).toBeGreaterThan(5.2);
  });

  it("a thread mill is told how deep the hole is at full width", () => {
    expect(holeDepth(drill())).toBeCloseTo(BOARD - POINT, 3);
    expect(holeDepth(drill({ drillTipThrough: true }))).toBeCloseTo(BOARD, 6);
    expect(drillBottom(drill({ drillTipThrough: true }))).toBeCloseTo(-BOARD - POINT, 3);
  });
});

describe("holes the app makes", () => {
  function plate(): CADDocument {
    const doc = new CADDocument({ width: 300, height: 200 });
    doc.stockThickness = BOARD;
    const r = doc.add(new RectEntity({ x: 50, y: 40 }, { x: 250, y: 160 }));
    r.selected = true;
    return doc;
  }

  it("Hardware Holes drills an M5 hole full width through, and nothing is reported", () => {
    const doc = plate();
    runGenerator(doc, hardwareHoles, { size: 5 }, { createOps: true, library: [DRILL] });
    const op = doc.operations.find((o) => o.type === "drill");
    expect(op, "control: it was drilled").toMatchObject({ diameter: 5.5, drillTipThrough: true });
    expect(Math.min(...plunges(generateGCode([op!], doc)))).toBeCloseTo(-BOARD - POINT, 2);
    expect(checked(doc).filter((c) => c === "over-deep" || c === "drill-point-short")).toEqual([]);
  });

  it("follows the board when it gets thicker", () => {
    const doc = plate();
    runGenerator(doc, hardwareHoles, { size: 5 }, { createOps: true, library: [DRILL] });
    doc.stockThickness = 18;
    const quiet = new Proxy({}, { get: () => () => {} }) as SolveSinks;
    new SolveCoordinator(doc, quiet).onStockChanged();
    const op = doc.operations.find((o) => o.type === "drill")!;
    expect(Math.min(...plunges(generateGCode([op], doc)))).toBeCloseTo(-18 - POINT, 2);
  });

  it("Suggest Toolpaths does the same for a circle in a part", () => {
    const doc = plate();
    doc.add(new CircleEntity({ x: 100, y: 100 }, 2.75));
    const op = suggestDrawingOps(doc, [DRILL]).ops.find((o) => o.type === "drill");
    expect(op).toMatchObject({ drillTipThrough: true });
  });
});

describe("the check before export", () => {
  it("says so for a drill that stops at the underside, and the fix makes it full width", () => {
    const doc = job(drill());
    const f = short(doc)!;
    expect(f).toMatchObject({
      severity: "warning",
      opId: "d",
      entityIds: ["H"],
      params: { short: "1.65", tool: "5.5" },
    });
    expect(lintMessage(f)).toBe(f.message);
    expect(lintFixLabel(f)).toBe("Drill the point through the bottom");
    let undoSteps = 0;
    expect(applyLintFix(doc, f.fix!, "preview", () => undoSteps++)).toBe(true);
    expect(undoSteps).toBe(1);
    expect(lowest(doc)).toBeCloseTo(-BOARD - POINT, 2);
    expect(short(doc)).toBeUndefined();
    // Pressed twice: nothing left to do, and no undo step for it.
    expect(applyLintFix(doc, f.fix!, "preview", () => undoSteps++)).toBe(false);
    expect(undoSteps).toBe(1);
  });

  it("is quiet for a blind hole, an end mill, a depth that clears the point, and a pilot hole", () => {
    expect(short(job(drill({ depth: -8 })))).toBeUndefined();
    expect(short(job(drill({ toolType: "end-mill" })))).toBeUndefined();
    expect(short(job(drill({ depth: -14 })))).toBeUndefined();
    expect(short(job(drill({ depth: -12.5 }))), "control: not quite enough").toBeDefined();
    const bored = drill({
      id: "p",
      name: "Bore",
      type: "profile",
      side: "inside",
      toolType: "end-mill",
      diameter: 3,
    });
    expect(short(job(drill(), bored))).toBeUndefined();
    const thread = drill({ id: "t", name: "Thread", type: "thread", toolType: "thread-mill" });
    expect(short(job(drill(), thread)), "a thread does not bring a hole to size").toBeDefined();
  });

  it("the point is not 'too deep', and a depth typed too deep still is", () => {
    const wide = { diameter: 10, drillTipThrough: true };
    expect(drillPastDepth(drill(wide)), "control: past the 1 mm that is always allowed").toBeGreaterThan(2.5);
    expect(checked(job(drill(wide)))).not.toContain("over-deep");
    expect(checked(job(drill({ ...wide, depth: -14 })))).toContain("over-deep");
  });

  it("a cut that is too deep is not excused by a drill with its name", () => {
    const deep = drill({
      id: "p",
      name: "Same",
      type: "profile",
      side: "inside",
      toolType: "end-mill",
      diameter: 3,
      depth: -14,
    });
    const doc = job(drill({ name: "Same", diameter: 10, drillTipThrough: true }), deep);
    expect(checked(doc)).toContain("over-deep");
  });

  it("matches a name the program spells differently", () => {
    const doc = job(drill({ name: "Plate — Holes", diameter: 10, drillTipThrough: true }));
    expect(checked(doc)).not.toContain("over-deep");
  });

  it("is said in every language", () => {
    const f = short(job(drill()))!;
    for (const loc of ["de", "es", "fr", "ja", "zh-CN"] as const) {
      setLocaleSetting(loc);
      expect(lintMessage(f), loc).not.toBe(f.message);
      for (const part of ["Bolt holes", "1.65", "5.5"]) expect(lintMessage(f), loc).toContain(part);
    }
  });

  it("a drill turned into a Profile (inside) does not keep the setting", () => {
    const doc = job(drill({ toolType: "end-mill", diameter: 3, drillTipThrough: true }));
    const plan = planDrillToProfileInside(doc, { kind: "drill-to-profile-inside", opId: "d", entityIds: ["H"] })!;
    expect(applyDrillToProfileInside(doc, plan, "x")).not.toHaveProperty("drillTipThrough");
    expect(planDrillTipThrough(doc, { kind: "drill-tip-through", opId: "d" })).toBeNull();
  });
});

describe("the dialog", () => {
  function open(doc: CADDocument): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountCamBar(host, doc);
    host.querySelector<HTMLButtonElement>('.tp-icon-btn[title="Edit"]')!.click();
    return document.querySelector<HTMLElement>(".tp-dialog")!;
  }
  const at = <T extends HTMLElement>(d: HTMLElement, id: string) => d.querySelector<T>(`[data-testid="${id}"]`)!;
  const box = (d: HTMLElement) => at<HTMLInputElement>(d, "drill-tip-through");
  const note = (d: HTMLElement) => {
    const n = at(d, "drill-tip-note");
    return n.style.display === "none" ? "" : n.textContent;
  };
  const press = (d: HTMLElement, text: string) =>
    [...d.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!.click();
  const apply = (d: HTMLElement) => d.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();

  it("opening and saving an old hole does not change it, and says what is wrong with it", () => {
    const doc = job(drill());
    const d = open(doc);
    expect(box(d).checked).toBe(false);
    expect(note(d)).toContain("narrower there");
    apply(d);
    expect(doc.operations[0].drillTipThrough).toBeUndefined();
  });

  it("the stock button turns it on, and it can be turned off again", () => {
    const doc = job(drill({ depth: -5 }));
    let d = open(doc);
    expect(note(d)).toBe("");
    press(d, "⊥ stock");
    expect(box(d).checked).toBe(true);
    expect(note(d)).toContain("1.65");
    apply(d);
    expect(doc.operations[0]).toMatchObject({ drillTipThrough: true, depth: -BOARD });
    document.body.innerHTML = "";
    d = open(doc);
    expect(box(d).checked).toBe(true);
    box(d).checked = false;
    box(d).dispatchEvent(new Event("change"));
    apply(d);
    expect(doc.operations[0].drillTipThrough).toBeUndefined();
  });

  it("is not offered for an end mill or another kind of toolpath", () => {
    const row = (doc: CADDocument) => box(open(doc)).closest<HTMLElement>(".tp-field")!.style.display;
    expect(row(job(drill())), "control").toBe("");
    document.body.innerHTML = "";
    expect(row(job(drill({ toolType: "end-mill" })))).toBe("none");
    document.body.innerHTML = "";
    expect(row(job(drill({ type: "profile", side: "inside", toolType: "end-mill" })))).toBe("none");
  });
});
