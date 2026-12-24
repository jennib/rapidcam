// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { nestParts } from "../src/cam/nest/nestEngine";
import { applyNest, nestItemsOf, scanParts, type SheetLayout } from "../src/cam/nest/nestDoc";
import { crowdedParts } from "../src/cam/nest/outgrown";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import { GENERATORS, regenerateStaleFeatures, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import { type SolveSinks, SolveCoordinator } from "../src/shell/solveCoordinator";
import { showRenestNotice } from "../src/ui/renestNotice";

/**
 * The re-nest prompt: a change that rebuilds a nested generator part BIGGER
 * says so at the moment it happens, with the nest one click away.
 *
 * Seen in the app: a Finger-Joint Box nested at a 6 mm gap, board changed from
 * 17.6 to 12.1 mm. The bottom grew 5.5 mm each way (the inside is wider) and
 * kept its corner, so it ended 0.52 mm from the front wall. Pre-flight called
 * that a collision ERROR, but only at export, and in words that never said
 * "the board change did this; nest again".
 */

afterEach(() => {
  document.body.innerHTML = "";
});

const BOX = { length: 200, width: 150, height: 100, thickness: 17.6, fingerWidth: 25, jointClearance: 0.1 };
const SHEET = { x: 0, y: 0, width: 600, height: 400 };

function nestedBox(spacing: number, opts: { createOps?: boolean; sheet?: typeof SHEET } = {}) {
  const sheet = opts.sheet ?? SHEET;
  const doc = new CADDocument({ width: 1000, height: 1000 });
  doc.stockThickness = 17.6;
  doc.stockRect = { ...sheet };
  const { feature } = runGenerator(doc, GENERATORS["finger-box"], BOX, {
    paramExprs: { thickness: "stock", jointClearance: "fit" },
    createOps: opts.createOps ?? true,
  });
  const scan = scanParts(doc);
  const res = nestParts(nestItemsOf(scan, doc), {
    sheetW: sheet.width,
    sheetH: sheet.height,
    spacing,
    margin: 10,
    rotations: [0, 90, 180, 270],
  });
  expect(res.placements, "every part placed").toHaveLength(scan.parts.length);
  const layout: SheetLayout = {
    origin: { x: sheet.x, y: sheet.y },
    sheetW: sheet.width,
    sheetH: sheet.height,
    gap: 50,
  };
  applyNest(doc, scan, res.placements, layout);
  return { doc, feature };
}

const boxOf = (doc: CADDocument, ids: readonly string[]) => {
  const bs = ids.map((id) => doc.entities.find((e) => e.id === id)!.bounds());
  return {
    min: { x: Math.min(...bs.map((b) => b.min.x)), y: Math.min(...bs.map((b) => b.min.y)) },
    max: { x: Math.max(...bs.map((b) => b.max.x)), y: Math.max(...bs.map((b) => b.max.y)) },
  };
};

const collisions = (doc: CADDocument) =>
  lintGCode("", buildLintContext(doc)).filter((f) => f.code === "profile-collision");

describe("a rebuild reports the parts it kept in place that came out bigger", () => {
  test("a thinner board: exactly the parts whose box grew", () => {
    const { doc, feature } = nestedBox(6);
    // Each part's box before, by any one of its ids.
    const parts = scanParts(doc).parts.map((p) => p.entityIds);
    const before = parts.map((ids) => boxOf(doc, ids));
    doc.stockThickness = 12.1;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    const reported = doc.outgrownParts.map((ids) => new Set(ids));
    expect(reported.length, "the bottom at least").toBeGreaterThan(0);
    let grownSeen = 0;
    parts.forEach((ids, i) => {
      const now = boxOf(doc, ids);
      const grew =
        now.max.x > before[i].max.x + 1e-6 || now.max.y > before[i].max.y + 1e-6;
      const isReported = reported.some((r) => ids.every((id) => r.has(id)));
      expect(isReported, `part ${i}: grew=${grew}`).toBe(grew);
      if (grew) grownSeen++;
    });
    expect(grownSeen).toBe(reported.length);
    expect(feature.params.thickness).toBe(12.1);
  });

  test("a thicker board shrinks the bottom: nothing to report", () => {
    const { doc } = nestedBox(6);
    const bottomBefore = boxOf(doc, [doc.features[0].keyIds!.bottom]);
    doc.stockThickness = 19;
    regenerateStaleFeatures(doc);
    const bottomNow = boxOf(doc, [doc.features[0].keyIds!.bottom]);
    // Control: it really did change size, and kept its corner.
    expect(bottomNow.max.x).toBeLessThan(bottomBefore.max.x);
    expect(bottomNow.min.x).toBeCloseTo(bottomBefore.min.x, 9);
    const bottomId = doc.features[0].keyIds!.bottom;
    expect(doc.outgrownParts.some((ids) => ids.includes(bottomId))).toBe(false);
  });

  test("a part never moved from the generator's layout is not reported", () => {
    const doc = new CADDocument({ width: 1000, height: 1000 });
    doc.stockThickness = 17.6;
    doc.stockRect = { ...SHEET };
    runGenerator(doc, GENERATORS["finger-box"], BOX, { paramExprs: { thickness: "stock" } });
    doc.stockThickness = 12.1;
    expect(regenerateStaleFeatures(doc)).toBe(true);
    expect(doc.outgrownParts).toEqual([]);
  });

  test("undo forgets the report: that document never had the rebuild", () => {
    const { doc } = nestedBox(6);
    const snap = doc.snapshot();
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    expect(doc.outgrownParts.length).toBeGreaterThan(0);
    doc.restore(snap);
    expect(doc.outgrownParts).toEqual([]);
  });
});

describe("crowdedParts: only growth that crowds something", () => {
  test("the app's case: 6 mm gap, thinner board, the bottom now collides", () => {
    const { doc } = nestedBox(6);
    expect(collisions(doc), "control: the nest itself is clean").toHaveLength(0);
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    const crowded = crowdedParts(doc, doc.outgrownParts);
    expect(crowded.length).toBeGreaterThan(0);
    // It agrees with pre-flight: every crowded part is named in its error.
    const named = new Set(collisions(doc).flatMap((f) => f.entityIds ?? []));
    for (const ids of crowded) expect(ids.some((id) => named.has(id))).toBe(true);
  });

  test("growth into empty sheet is not worth a prompt", () => {
    // A 60 mm gap: the bottom still grows 5.5 mm, into nothing.
    const { doc } = nestedBox(60, { sheet: { x: 0, y: 0, width: 1200, height: 800 } });
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    expect(doc.outgrownParts.length, "control: it did grow").toBeGreaterThan(0);
    expect(collisions(doc)).toHaveLength(0);
    expect(crowdedParts(doc, doc.outgrownParts)).toEqual([]);
  });

  test("past the stock edge counts, with no toolpath at all", () => {
    const { doc } = nestedBox(6, { createOps: false });
    const bottomId = doc.features[0].keyIds!.bottom;
    // Push the stock's top edge down to just above the bottom panel.
    const b = boxOf(doc, [bottomId]);
    doc.stockRect = { x: 0, y: 0, width: 600, height: b.max.y + 2 };
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    const crowded = crowdedParts(doc, doc.outgrownParts);
    expect(crowded.some((ids) => ids.includes(bottomId))).toBe(true);
    // Control: without toolpaths no collision is what put it there.
    expect(collisions(doc)).toHaveLength(0);
  });

  test("ids since deleted are ignored, and a rotary job is never asked", () => {
    const { doc } = nestedBox(6);
    expect(crowdedParts(doc, [["gone-1", "gone-2"]])).toEqual([]);
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    const parts = doc.outgrownParts;
    expect(crowdedParts(doc, parts).length).toBeGreaterThan(0);
    doc.machineKind = "mill-rotary";
    expect(doc.isRotary).toBe(true);
    expect(crowdedParts(doc, parts)).toEqual([]);
  });
});

describe("the solve hands the report to the app once", () => {
  function sinks() {
    const outgrown: string[][][] = [];
    const s: SolveSinks = {
      publishEntityStatus: () => {},
      publishSolveStatus: () => {},
      publishPatternStaleness: () => {},
      publishDetachedDimensions: () => {},
      partsOutgrown: (p) => outgrown.push(p),
      shapesStranded: () => {},
      partProblems: () => {},
      requestRender: () => {},
      pushHistory: () => {},
    };
    return { s, outgrown };
  }

  test("a board change: reported after the rebuild, then drained", () => {
    const { doc } = nestedBox(6);
    const { s, outgrown } = sinks();
    const coord = new SolveCoordinator(doc, s);
    coord.run();
    expect(outgrown, "control: nothing before the change").toEqual([]);
    doc.stockThickness = 12.1;
    coord.onStockChanged();
    expect(outgrown).toHaveLength(1);
    expect(outgrown[0].length).toBeGreaterThan(0);
    expect(doc.outgrownParts).toEqual([]);
    coord.run();
    expect(outgrown, "not again on the next solve").toHaveLength(1);
  });

  test("never mid-drag", () => {
    const { doc } = nestedBox(6);
    const { s, outgrown } = sinks();
    const coord = new SolveCoordinator(doc, s);
    doc.outgrownParts.push(["x"]);
    coord.run(new Map());
    expect(outgrown).toEqual([]);
    expect(doc.outgrownParts).toEqual([["x"]]);
    coord.run();
    expect(outgrown).toEqual([[["x"]]]);
  });
});

describe("the notice", () => {
  function shown() {
    const { doc } = nestedBox(6);
    doc.stockThickness = 12.1;
    regenerateStaleFeatures(doc);
    const crowded = crowdedParts(doc, doc.outgrownParts);
    const openNest = vi.fn();
    showRenestNotice(doc, crowded, openNest);
    const box = document.querySelector(".renest-notice") as HTMLElement;
    return { doc, crowded, openNest, box };
  }

  test("says how many parts, and why", () => {
    const { box, crowded } = shown();
    expect(box).not.toBeNull();
    expect(box.getAttribute("role")).toBe("status");
    expect(box.textContent).toContain(`${crowded.length} part`);
    expect(box.textContent).toContain("Nest the parts again");
  });

  test("Nest again… opens the nest and closes the notice", () => {
    const { box, openNest } = shown();
    (box.querySelector(".renest-notice-go") as HTMLButtonElement).click();
    expect(openNest).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".renest-notice")).toBeNull();
  });

  test("Later closes it and opens nothing", () => {
    const { box, openNest } = shown();
    (box.querySelector(".renest-notice-later") as HTMLButtonElement).click();
    expect(openNest).not.toHaveBeenCalled();
    expect(document.querySelector(".renest-notice")).toBeNull();
  });

  test("it goes once the parts move, and stays through changes that don't move them", () => {
    const { doc, crowded } = shown();
    doc.emitChange();
    expect(document.querySelector(".renest-notice"), "nothing moved").not.toBeNull();
    const id = crowded[0][0];
    doc.entities.find((e) => e.id === id)!.translate({ x: 0, y: -20 });
    doc.emitChange();
    expect(document.querySelector(".renest-notice")).toBeNull();
  });

  test("a second report replaces the first, never stacks", () => {
    const { doc, crowded } = shown();
    showRenestNotice(doc, crowded, () => {});
    expect(document.querySelectorAll(".renest-notice")).toHaveLength(1);
  });
});
