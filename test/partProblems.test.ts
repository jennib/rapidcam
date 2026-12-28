// @vitest-environment happy-dom
/**
 * A part whose joint a change has left out, or left too weak, says so: at the
 * change, and in the export check for as long as it is true.
 *
 * A thicker stock rebuilds a Bolted Joint with the bolt it was given, and a bolt
 * that no longer reaches leaves two plain boards. That looked like any other
 * drawing, passed the export check, and only Edit… said what had happened.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { buildLintContext, lintGCode, partProblems } from "../src/cam/lint";
import {
  type Generator,
  findGenerator,
  reconcileLoadedFeatures,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { setLocaleSetting } from "../src/i18n";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";
import { makeVariable } from "../src/model/variables";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { lintMessage } from "../src/ui/lintMessages";
import { showPartProblemNotice } from "../src/ui/renestNotice";

const CODES = ["joint-bolt-left-out", "joint-left-out", "joint-bolt-short", "joint-nut-weak", "lap-left-out", "recess-left-out", "part-not-rebuilt"];

function sheet(thickness: number, unit: "mm" | "in" = "mm"): CADDocument {
  const doc = new CADDocument({ width: 900, height: 600 }, unit);
  doc.machineKind = "mill";
  doc.stockRect = { x: 0, y: 0, width: 900, height: 600 };
  doc.stockThickness = thickness;
  return doc;
}

function insert(doc: CADDocument, id: string, params: Record<string, number>, exprs: Record<string, string> = {}) {
  return runGenerator(doc, findGenerator(id) as Generator, params, { createOps: true, paramExprs: exprs });
}

/** An M5 × 30 joint in 12 mm board, its thickness following the stock. */
function bolted(unit: "mm" | "in" = "mm") {
  const doc = sheet(12, unit);
  const { feature, group } = insert(doc, "bolted-joint", { thickness: 12, boltLength: 30 }, { thickness: "stock" });
  return { doc, feature, group };
}

function lap() {
  const doc = sheet(6);
  const { feature } = insert(
    doc,
    "cross-lap",
    { thickness: 6, length: 100, width: 60, height: 40, crosswise: 4 },
    { thickness: "stock" },
  );
  return { doc, feature };
}

/** The findings of the whole export check, as exporting would list them. */
const found = (doc: CADDocument) =>
  lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).filter((f) => CODES.includes(f.code));

function sinks() {
  const told: string[][] = [];
  const s: SolveSinks = {
    publishEntityStatus: () => {},
    publishSolveStatus: () => {},
    publishPatternStaleness: () => {},
    publishDetachedDimensions: () => {},
    partsOutgrown: () => {},
    shapesStranded: () => {},
    partProblems: (ids) => told.push(ids),
    requestRender: () => {},
    pushHistory: () => {},
  };
  return { s, told };
}

function thicken(doc: CADDocument, to: number) {
  const { s, told } = sinks();
  const coord = new SolveCoordinator(doc, s);
  doc.stockThickness = to;
  coord.onStockChanged();
  return { coord, told };
}

afterEach(() => {
  setLocaleSetting("en");
  document.body.innerHTML = "";
});

describe("the export check", () => {
  test("a joint that fits is not mentioned", () => {
    expect(found(bolted().doc)).toEqual([]);
    expect(found(lap().doc)).toEqual([]);
  });

  test("boards that outgrow the bolt: the joint is gone, and that is an error", () => {
    const { doc, group } = bolted();
    thicken(doc, 25);
    expect(group.entityIds, "control: two plain boards").toHaveLength(2);
    const f = found(doc);
    expect(f.map((x) => [x.code, x.severity])).toEqual([["joint-bolt-left-out", "error"]]);
    expect(f[0].message).toContain("25.00 mm");
    expect(f[0].message).toContain("Edit…");
    expect(f[0].entityIds?.slice().sort()).toEqual([...group.entityIds].sort());
  });

  test("the bolt it asks for brings the joint back, and clears it", () => {
    const { doc, feature, group } = bolted();
    thicken(doc, 25);
    const need = Number(/bolt length to ([\d.]+) mm/.exec(found(doc)[0].message)?.[1]);
    expect(need).toBeGreaterThan(30);
    regenerateFeature(doc, feature.id, { boltLength: need });
    expect(group.entityIds.length).toBeGreaterThan(2);
    expect(found(doc)).toEqual([]);
  });

  test("going back to a board that fits clears it", () => {
    const { doc, group } = bolted();
    thicken(doc, 25);
    thicken(doc, 12);
    expect(group.entityIds.length).toBeGreaterThan(2);
    expect(found(doc)).toEqual([]);
  });

  test("a bolt that only just reaches is a warning: the joint is there, and weak", () => {
    const { doc, group } = bolted();
    thicken(doc, 20);
    expect(group.entityIds.length, "control: the joint is still drawn").toBeGreaterThan(2);
    expect(found(doc).map((x) => [x.code, x.severity])).toEqual([["joint-bolt-short", "warning"]]);
  });

  test("no longer bolt is offered when none would help", () => {
    const { doc, feature } = bolted();
    // The upright is too low for any bolt that reaches through a board this thick.
    regenerateFeature(doc, feature.id, { height: 44 });
    expect(found(doc), "control: it fits in 12 mm").toEqual([]);
    thicken(doc, 25);
    expect(found(doc).map((x) => x.code)).toEqual(["joint-left-out"]);
    expect(found(doc)[0].message).not.toMatch(/bolt length to/);
  });

  test("nor to a weak joint whose upright is too low for one", () => {
    const { doc, feature, group } = bolted();
    regenerateFeature(doc, feature.id, { height: 38 });
    expect(found(doc), "control: it holds in 12 mm").toEqual([]);
    thicken(doc, 20);
    expect(group.entityIds.length, "control: the joint is still drawn").toBeGreaterThan(2);
    expect(found(doc).map((x) => [x.code, x.severity])).toEqual([["joint-nut-weak", "warning"]]);
  });

  test("every bolt and every board: a longer bolt is promised only where it works", () => {
    let promised = 0;
    for (const screw of [3, 4, 5, 6, 8])
      for (const height of [40, 60, 80, 120])
        for (let i = 0; i < 76; i++) {
          // Every other one with more bolts than the boards are wide enough for.
          const [t, boltCount] = [3 + (i >> 1), i % 2 ? 9 : 1];
          const s = new Sketch({ params: { screw, height, thickness: t, boltCount, boltLength: 20 } });
          findGenerator("bolted-joint")!.build(s);
          const plain = s.entities.length === 2;
          expect(s.problems.some((x) => /left-out$/.test(x.code)), `${screw}/${height}/${t}`).toBe(plain);
          for (const p of s.problems) {
            if (p.params.need === undefined) continue;
            promised++;
            const boltLength = Number.parseFloat(`${p.params.need}`);
            const again = new Sketch({ params: { screw, height, thickness: t, boltCount, boltLength } });
            findGenerator("bolted-joint")!.build(again);
            expect(again.problems, `${screw}/${height}/${t}: ${p.params.need}`).toEqual([]);
          }
        }
    expect(promised).toBeGreaterThan(20);
  });

  test("cross-lap boards too thick to cross lose their slots, and it says so", () => {
    const { doc, feature } = lap();
    thicken(doc, 25);
    expect(found(doc).map((x) => [x.code, x.severity])).toEqual([["lap-left-out", "error"]]);
    regenerateFeature(doc, feature.id, { length: 300, width: 200 });
    expect(found(doc)).toEqual([]);
  });

  test("a recess that a variable made narrower than its hole", () => {
    const doc = sheet(18);
    doc.variables.push(makeVariable("head", "10", "mm"));
    insert(doc, "hardware-holes", { holeUse: 2, screw: 5, recessDiameter: 10 }, { recessDiameter: "head" });
    expect(found(doc)).toEqual([]);
    doc.variables[0].expr = "4";
    new SolveCoordinator(doc, sinks().s).onVariablesChanged();
    expect(found(doc).map((x) => [x.code, x.severity])).toEqual([["recess-left-out", "warning"]]);
  });

  test("not once it is ungrouped, and not when none of it is cut", () => {
    const a = bolted();
    thicken(a.doc, 25);
    a.doc.operations = [];
    expect(partProblems(a.doc)).toEqual([]);
    const b = bolted();
    thicken(b.doc, 25);
    b.doc.features = [];
    expect(found(b.doc)).toEqual([]);
  });

  test("a file saved like that says so when it is opened again", () => {
    const { doc } = bolted();
    thicken(doc, 25);
    const again = new CADDocument({ width: 10, height: 10 });
    again.restore(structuredClone(doc.snapshot()));
    reconcileLoadedFeatures(again);
    expect(found(again).map((x) => x.code)).toEqual(["joint-bolt-left-out"]);
  });

  test("sizes are in the drawing's own unit", () => {
    const { doc } = bolted("in");
    thicken(doc, 25.4);
    expect(found(doc)[0].message).toMatch(/\b1(\.0+)? ?(in|")/);
    expect(found(doc)[0].message).not.toMatch(/\d mm/);
  });

  test("in every language, and never the key or the English", () => {
    const docs = [25, 20].map((t) => {
      const { doc } = bolted();
      thicken(doc, t);
      return doc;
    });
    const low = bolted();
    regenerateFeature(low.doc, low.feature.id, { height: 44 });
    thicken(low.doc, 25);
    const crossed = lap();
    thicken(crossed.doc, 25);
    const tight = bolted();
    regenerateFeature(tight.doc, tight.feature.id, { height: 38 });
    thicken(tight.doc, 20);
    const holes = sheet(18);
    insert(holes, "hardware-holes", { holeUse: 2, screw: 5, recessDiameter: 4 });
    const drawer = sheet(18);
    insert(drawer, "drawer", { thickness: 18 }, { thickness: "stock" });
    thicken(drawer, 80);
    const all = [...docs, low.doc, crossed.doc, tight.doc, holes, drawer].flatMap(found);
    expect(all.map((f) => f.code).sort()).toEqual([...CODES].sort());
    for (const f of all) expect(lintMessage(f)).toBe(f.message);
    for (const lang of ["de", "es", "fr", "ja", "zh-CN"] as const) {
      setLocaleSetting(lang);
      for (const f of all) {
        const said = lintMessage(f);
        expect(said, `${lang} ${f.code}`).not.toBe(f.message);
        expect(said).not.toMatch(/lintFindings|\{\w+\}/);
        for (const v of Object.values(f.params ?? {})) expect(said, `${lang} ${f.code}`).toContain(`${v}`);
      }
    }
  });
});

describe("a joint that comes back is cut again", () => {
  const everything = (doc: CADDocument) =>
    lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc)).map((f) => f.message);
  /** Which toolpaths cut what, by the part's own names for its shapes. */
  const cuts = (doc: CADDocument) =>
    doc.operations.map((op) => {
      const name = (id: string) =>
        doc.features.flatMap((f, i) => Object.entries(f.keyIds ?? {}).map(([k, v]) => [v, `${i}:${k}`])).find(([v]) => v === id)?.[1];
      return [op.name, op.entityIds.map(name).sort()];
    });

  test.each([
    ["with a longer bolt", (doc: CADDocument, id: string) => void regenerateFeature(doc, id, { boltLength: 60 })],
    ["with a thinner board", (doc: CADDocument) => void thicken(doc, 12)],
  ])("%s", (_, mend) => {
    const { doc, feature } = bolted();
    const was = cuts(doc);
    expect(was.map(([, c]) => c.length), "control: a hole, two slots, two boards").toEqual([1, 2, 2]);
    expect(everything(doc)).toEqual([]);
    thicken(doc, 25);
    expect(cuts(doc).map(([, c]) => c.length), "control: nothing left to cut in two of them").toEqual([0, 0, 2]);
    mend(doc, feature.id);
    expect(cuts(doc)).toEqual(was);
    expect(everything(doc)).toEqual([]);
  });

  test("each of two gets its own toolpaths, and only as many as it had", () => {
    const { doc, feature } = bolted();
    const other = insert(doc, "bolted-joint", { thickness: 12, boltLength: 30 }, { thickness: "stock" });
    const was = cuts(doc);
    thicken(doc, 25);
    regenerateFeature(doc, other.feature.id, { boltLength: 60 });
    expect(cuts(doc).filter(([, c]) => c.length === 0), "the other one's still wait").toHaveLength(2);
    regenerateFeature(doc, feature.id, { boltLength: 60 });
    const flat = (c: ReturnType<typeof cuts>) => c.map((x) => JSON.stringify(x)).sort();
    expect(flat(cuts(doc))).toEqual(flat(was));
  });

  test("a recess is cut again, as deep as it is asked for now", () => {
    const doc = sheet(18);
    const { feature } = insert(doc, "hardware-holes", { holeUse: 2, screw: 5 });
    const was = cuts(doc);
    regenerateFeature(doc, feature.id, { recessDiameter: 4 });
    expect(cuts(doc).some(([, c]) => c.length === 0), "control: its toolpath is empty").toBe(true);
    regenerateFeature(doc, feature.id, { recessDiameter: 12, recessDepth: 7 });
    expect(cuts(doc)).toEqual(was);
    expect(doc.operations.find((o) => /Recess/.test(o.name))?.depth).toBe(-7);
    // The hole starts at the top, through the air of the recess: starting lower is
    // for whoever knows that the recess is cut first (see followSuggestedOps).
    expect(everything(doc)).toEqual([expect.stringContaining("its first 7mm cuts air")]);
  });

  test("a depth that follows a formula keeps it", () => {
    const { doc, feature } = bolted();
    thicken(doc, 25);
    regenerateFeature(doc, feature.id, { boltLength: 60 });
    expect(doc.operations.map((o) => o.paramExprs?.depth)).toEqual(["-stock", "-stock", "-stock"]);
  });

  test("a toolpath that still cuts something else is left alone", () => {
    const { doc, feature } = bolted();
    const own = doc.add(new CircleEntity({ x: 700, y: 500 }, 5));
    doc.operations[0].entityIds.push(own.id);
    thicken(doc, 25);
    regenerateFeature(doc, feature.id, { boltLength: 60 });
    expect(doc.operations[0].entityIds).toEqual([own.id]);

    // Nor one that cuts by areas alone.
    const b = bolted();
    const ring = b.doc.add(new CircleEntity({ x: 700, y: 500 }, 20));
    thicken(b.doc, 25);
    const regions = [{ containingLoops: [[ring.id]], excludingLoops: [] }] as unknown as (typeof b.doc.operations)[0]["regions"];
    b.doc.operations[0].regions = regions;
    regenerateFeature(b.doc, b.feature.id, { boltLength: 60 });
    expect(b.doc.operations[0].entityIds).toEqual([]);
    expect(b.doc.operations[0].regions).toEqual(regions);
  });
});

describe("told at the change", () => {
  test("once, after the rebuild, and not on the next solve", () => {
    const { doc, feature } = bolted();
    const { coord, told } = thicken(doc, 25);
    expect(told).toEqual([[feature.id]]);
    coord.run();
    expect(told).toHaveLength(1);
  });

  test("not for a change the joint survives", () => {
    const { doc } = bolted();
    expect(thicken(doc, 13).told).toEqual([]);
    expect(thicken(doc, 12).told).toEqual([]);
  });

  test("never mid-drag, and not after an undo", () => {
    const { doc } = bolted();
    const before = structuredClone(doc.snapshot());
    doc.stockThickness = 25;
    regenerateStaleFeatures(doc);
    expect(doc.problemsToTell).toHaveLength(1);
    const { s, told } = sinks();
    new SolveCoordinator(doc, s).run(new Map());
    expect(told).toEqual([]);
    doc.restore(before);
    new SolveCoordinator(doc, s).run();
    expect(told).toEqual([]);
  });

  test("nor in the next project", () => {
    const { doc } = bolted();
    doc.stockThickness = 25;
    regenerateStaleFeatures(doc);
    doc.clear();
    const { s, told } = sinks();
    new SolveCoordinator(doc, s).run();
    expect(told).toEqual([]);
  });
});

describe("the notice", () => {
  function shown() {
    const b = bolted();
    thicken(b.doc, 25);
    const show = vi.fn();
    showPartProblemNotice(b.doc, [b.feature.id], show);
    return { ...b, show, box: () => document.querySelector(".problem-notice") as HTMLElement | null };
  }

  test("says what happened and what to do", () => {
    const { box, show } = shown();
    expect(box()?.getAttribute("role")).toBe("status");
    expect(box()?.textContent).toContain("bolted joint is left out");
    expect(box()?.textContent).toMatch(/bolt length to [\d.]+ mm/);
    (box()!.querySelector(".renest-notice-go") as HTMLButtonElement).click();
    expect(show).toHaveBeenCalledTimes(1);
    expect(box()).toBeNull();
  });

  test("moving the boards leaves it up; mending or removing the joint takes it down", () => {
    const { doc, feature, group, box } = shown();
    doc.entities.find((e) => e.id === group.entityIds[0])!.translate({ x: 5, y: 5 });
    doc.emitChange();
    expect(box()).not.toBeNull();
    regenerateFeature(doc, feature.id, { boltLength: 60 });
    expect(box()).toBeNull();

    const b = shown();
    b.doc.features = [];
    b.doc.emitChange();
    expect(b.box()).toBeNull();
  });

  test("two of the same trouble say it once", () => {
    const { doc, feature } = bolted();
    const other = insert(doc, "bolted-joint", { thickness: 12, boltLength: 30 }, { thickness: "stock" });
    const { told } = thicken(doc, 25);
    expect(told).toEqual([[feature.id, other.feature.id]]);
    showPartProblemNotice(doc, told[0], () => {});
    const text = document.querySelector(".problem-notice")!.textContent!;
    expect(text).toContain("2 parts");
    expect(text.split("bolted joint is left out")).toHaveLength(2);
  });

  test("it lies behind a dialog, not on the export's buttons", () => {
    const css = readFileSync("src/style.css", "utf8");
    const z = (rule: string) =>
      Number(new RegExp(`\\n\\.${rule} \\{[^}]*z-index: (\\d+)`).exec(css)?.[1]);
    expect(z("tp-backdrop")).toBeGreaterThan(0);
    expect(z("renest-notices")).toBeLessThan(z("tp-backdrop"));
  });

  test("nothing wrong, nothing shown", () => {
    const { doc, feature } = bolted();
    // Another one is in trouble, but this change is not what did it.
    insert(doc, "bolted-joint", { thickness: 25, boltLength: 30 });
    expect(found(doc), "control: it is").toHaveLength(1);
    showPartProblemNotice(doc, [feature.id], () => {});
    expect(document.querySelector(".problem-notice")).toBeNull();
  });
});
