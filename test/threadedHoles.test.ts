// @vitest-environment happy-dom
/**
 * Insert > Threaded Hole and Thread Test Plate: the hole, its toolpath and its thread's.
 *
 * What can ruin a part here without looking wrong: a hole of the wrong size, a thread
 * cut before its hole, a thread whose cutter goes below the hole into the bed, and a
 * hole redrawn for another screw that keeps the first one's thread.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { THREAD_SIZES } from "../src/cam/thread";
import { STARTER_THREAD_MILL, threadHoles } from "../src/cam/threadOp";
import { loadLibrary } from "../src/cam/toolLibrary";
import type { ToolDef } from "../src/cam/types";
import { StorageKeys } from "../src/core/storageKeys";
import { GENERATORS, offeredGenerators, regenerateFeature, runGenerator } from "../src/generators/index";
import { buildOp } from "../src/generators/suggestOps";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";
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

const HOLE = GENERATORS["threaded-hole"];
const PLATE = GENERATORS["thread-test"];
const M6 = 3;
const M8 = 4;

/** A selected plate on a sheet, cut out by a toolpath that is already there. */
function plateDoc(thickness = 18, unit: "mm" | "in" = "mm"): CADDocument {
  const doc = new CADDocument({ width: 600, height: 400 }, unit);
  doc.stockThickness = thickness;
  const plate = new RectEntity({ x: 50, y: 40 }, { x: 250, y: 160 });
  doc.add(plate);
  plate.selected = true;
  doc.operations.push(
    buildOp(doc, { name: "Cut out", kind: "profile-outside", depth: "through", toolDiameter: 6 }, [plate.id])!,
  );
  return doc;
}
const insert = (doc: CADDocument, gen = HOLE, params: Record<string, number> = {}, lib = library) =>
  runGenerator(doc, gen, params, { createOps: true, library: lib });
const errors = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc))
    .filter((f) => f.severity === "error" || f.code === "cut-free-before-finish")
    .map((f) => f.code);
const threads = (doc: CADDocument) => doc.operations.filter((o) => o.type === "thread");
const circles = (doc: CADDocument) => doc.entities.filter((e): e is CircleEntity => e instanceof CircleEntity);

/** A thread mill that can cut this size, as somebody with the right tools has. */
function millFor(i: number): ToolDef {
  const s = THREAD_SIZES[i];
  const diameter = s.hole * 0.8;
  return {
    ...STARTER_THREAD_MILL,
    id: "mine",
    name: "Mine",
    number: 21,
    diameter,
    // Room for the test plate's largest thread, too.
    neckDiameter: diameter - 1.35 * s.pitch - 0.45,
    reach: 60,
  };
}

describe("Threaded Hole", () => {
  it("draws the hole the thread needs and cuts it, then the thread, then the part free", () => {
    const doc = plateDoc();
    insert(doc);
    expect(circles(doc).map((c) => c.radius * 2)).toEqual([5]);
    expect(doc.operations.map((o) => o.type)).toEqual([expect.stringMatching(/profile|drill/), "thread", "profile"]);
    expect(doc.operations[2].name).toBe("Cut out");
    expect(threads(doc)[0]).toMatchObject({
      toolType: "thread-mill",
      threadDiameter: 6,
      threadPitch: 1,
      depth: -12,
      entityIds: [circles(doc)[0].id],
    });
    expect(errors(doc)).toEqual([]);
    expect(generateGCode(doc.operations, doc)).toMatch(/^G3 .*Z/m);
    // Its name has a long dash, and the program's has not: the way down the hole is still known.
    const said = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
    expect(said.map((f) => f.code)).toEqual(["thread-starter-tool", "thread-untried"]);
  });

  it.each(["mm", "in"] as const)("starts on a common size in %s", (unit) => {
    const doc = plateDoc(18, unit);
    insert(doc);
    expect(threads(doc)[0].threadDiameter).toBeCloseTo(unit === "in" ? 6.35 : 6, 9);
  });

  // Every size, in thin and thick boards, both ways, with and without the drill for it.
  it.each(THREAD_SIZES.map((s, i) => [s.label, i] as const))("%s: never cuts below its hole", (_, i) => {
    const s = THREAD_SIZES[i];
    const drill: ToolDef = {
      id: "drill",
      name: "Drill",
      unit: "mm",
      toolType: "drill",
      number: 22,
      diameter: s.hole,
      tipAngle: 118,
      feedrate: 300,
      plungeRate: 100,
      spindleSpeed: 8000,
      safeZ: 5,
    };
    let drilled = 0;
    for (const board of [10, 18, 40])
      for (const holeEnds of [0, 1])
        for (const lib of [[...library, millFor(i)], [...library, millFor(i), drill]]) {
          const doc = plateDoc(board);
          insert(doc, HOLE, { threadSize: i + 1, holeEnds, holeLayout: 3 }, lib);
          const [t] = threads(doc);
          expect(t.toolId).toBe("mine");
          const at = `${board} mm board, ends ${holeEnds}, ${doc.operations[0].type}`;
          expect(threadHoles(doc, t), at).toHaveLength(4);
          expect(errors(doc), at).toEqual([]);
          if (doc.operations[0].type === "drill") drilled++;
        }
    expect(drilled, "control: some were drilled").toBeGreaterThan(0);
  });

  it("says so when the thread is asked to go too near the underside, and pre-flight stops it", () => {
    const doc = plateDoc(12);
    const { sketch } = insert(doc, HOLE, { threadDepth: 11.5 });
    expect(sketch.notes.join()).toMatch(/too near the underside/);
    expect(errors(doc)).toEqual(["thread-hole-short"]);
    expect(insert(plateDoc(12)).sketch.notes.join()).not.toMatch(/underside/);
  });

  it("a hole redrawn for another screw gets that screw's thread, and what was changed by hand stays", () => {
    const doc = plateDoc();
    const { feature } = insert(doc);
    threads(doc)[0].threadLarger = 0.1;
    regenerateFeature(doc, feature.id, { threadSize: M8 });
    expect(circles(doc)[0].radius * 2).toBeCloseTo(6.8, 9);
    expect(threads(doc)[0]).toMatchObject({ threadDiameter: 8, threadPitch: 1.25, threadLarger: 0.1 });

    const own = plateDoc();
    const mine = insert(own);
    threads(own)[0].threadDiameter = 6.5;
    regenerateFeature(own, mine.feature.id, { threadSize: M8 });
    expect(threads(own)[0].threadDiameter).toBe(6.5);
  });

  it("uses your own thread mill that fits, before a lower-numbered one that does not", () => {
    const big = { ...millFor(5), id: "big", number: 20 };
    const doc = plateDoc();
    insert(doc, HOLE, { threadSize: M6 }, [...library, big, millFor(2)]);
    expect(threads(doc)[0].toolId).toBe("mine");
    // Only one that cannot: still yours, and pre-flight says why.
    const other = plateDoc();
    insert(other, HOLE, { threadSize: M6 }, [...library, big]);
    expect(threads(other)[0].toolId).toBe("big");
    expect(errors(other)).toEqual(["thread-cutter-too-wide"]);
  });

  it("on a laser or a cylinder it draws and cuts the hole, and no thread", () => {
    const laser = plateDoc();
    laser.machineKind = "laser";
    insert(laser);
    expect(threads(laser)).toEqual([]);
    expect(laser.operations.length).toBeGreaterThan(1);
    const round = plateDoc();
    round.machineKind = "mill-rotary";
    round.rotary = { axisWord: "A", diameter: 60, wrapAxis: "y" };
    insert(round);
    expect(threads(round)).toEqual([]);
    expect(round.operations.length).toBeGreaterThan(1);
  });
});

describe("Thread Test Plate", () => {
  const blank = (thickness = 12) => {
    const doc = new CADDocument({ width: 600, height: 400 }, "mm");
    doc.stockThickness = thickness;
    return doc;
  };

  it("threads six holes, each larger than the last, from the clipped corner", () => {
    const doc = blank();
    const { sketch } = insert(doc, PLATE);
    expect(threads(doc).map((o) => +(o.threadLarger ?? 0).toFixed(3))).toEqual([0, 0.05, 0.1, 0.15, 0.2, 0.25]);
    const x = threads(doc).map((o) => circles(doc).find((c) => c.id === o.entityIds[0])!.center.x);
    expect(x).toEqual([...x].sort((a, b) => a - b));
    // Left of the first hole there is a slanted edge, and right of the last there is none.
    const plate = doc.entities.find((e) => e.type === "polyline") as unknown as { points: { x: number; y: number }[] };
    const slants = plate.points
      .map((p, i, all) => [p, all[(i + 1) % all.length]])
      .filter(([a, b]) => Math.abs(a.x - b.x) > 0.01 && Math.abs(a.y - b.y) > 0.01);
    expect(slants).toHaveLength(1);
    expect(Math.min(slants[0][0].x, slants[0][1].x)).toBeLessThan(x[0]);
    expect(Math.max(slants[0][0].x, slants[0][1].x)).toBeLessThan(x[1]);
    expect(sketch.notes[0]).toContain("0.00, 0.05, 0.10, 0.15, 0.20, 0.25 mm");
  });

  it("makes the holes, then the threads, then cuts the plate out, with one tool for all the threads", () => {
    const doc = blank();
    insert(doc, PLATE);
    expect(doc.operations.map((o) => o.type)).toEqual([
      expect.stringMatching(/profile|drill/),
      ...Array(6).fill("thread"),
      "profile",
    ]);
    expect(new Set(threads(doc).map((o) => o.toolNumber)).size).toBe(1);
    expect(errors(doc)).toEqual([]);
    // Said once for the job, not once a hole.
    const said = lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.code);
    expect(said.filter((c) => c.startsWith("thread"))).toEqual(["thread-starter-tool", "thread-untried"]);
  });

  it.each(THREAD_SIZES.map((s, i) => [s.label, i] as const))("%s: cuts on one plate without an error", (_, i) => {
    for (const board of [10, 25]) {
      const doc = blank(board);
      insert(doc, PLATE, { threadSize: i + 1 }, [...library, millFor(i)]);
      expect(errors(doc), `${board} mm`).toEqual([]);
    }
  });

  it("a new step reaches every thread", () => {
    const doc = blank();
    const { feature } = insert(doc, PLATE);
    regenerateFeature(doc, feature.id, { step: 0.1 });
    expect(threads(doc).map((o) => +(o.threadLarger ?? 0).toFixed(3))).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  });
});

describe("the switch and the file", () => {
  it("neither is offered while threads are off, and one already in a file still changes", () => {
    const ids = () => offeredGenerators().map((g) => g.id);
    expect(ids()).toContain("hardware-holes");
    expect(ids().filter((id) => id.startsWith("thread"))).toEqual([]);
    const doc = plateDoc();
    const { feature } = insert(doc);
    expect(regenerateFeature(doc, feature.id, { threadSize: M8 })).toBeTruthy();
    localStorage.setItem(StorageKeys.threads, "1");
    expect(ids().filter((id) => id.startsWith("thread"))).toEqual(["threaded-hole", "thread-test"]);
  });

  it("a size is saved as its place in the list, so the list only ever grows at the end", () => {
    expect(THREAD_SIZES.map((s) => s.id).slice(0, 13)).toEqual([
      ..."M4 M5 M6 M8 M10 M12".split(" "),
      ..."#8-32 #10-24 #10-32 1/4-20 5/16-18 3/8-16 1/2-13".split(" "),
    ]);
  });

  it("in the dialog, another screw brings its own depth", () => {
    vi.useFakeTimers();
    const doc = plateDoc(40);
    openGeneratorDialog({ doc, pushHistory: () => {}, solve: () => {}, gen: HOLE });
    const field = (label: string) =>
      [...document.querySelectorAll(".tp-field")]
        .find((r) => r.querySelector("label")?.textContent?.startsWith(label))!
        .querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
    expect(Number.parseFloat(field("Thread depth").value)).toBe(12);
    const size = field("Screw");
    size.value = String(M8);
    size.dispatchEvent(new Event("input", { bubbles: true }));
    size.dispatchEvent(new Event("change", { bubbles: true }));
    vi.runAllTimers();
    expect(Number.parseFloat(field("Thread depth").value)).toBe(16);
  });
});
