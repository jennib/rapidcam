// @vitest-environment happy-dom
/**
 * The Drawer Designer: the drawer fits its opening and itself with each corner joint,
 * the program cuts the joints clean, and a size it cannot be made at is said out loud.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { partProblems } from "../src/cam/lint";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import type { ToolDef } from "../src/cam/types";
import { drawer } from "../src/generators/box";
import {
  GeneratorRefused,
  reconcileLoadedFeatures,
  regenerateFeature,
  regenerateStaleFeatures,
  runGenerator,
} from "../src/generators/index";
import { Sketch } from "../src/generators/sketch";
import { CADDocument } from "../src/model/document";
import { makeVariable } from "../src/model/variables";
import { SolveCoordinator, type SolveSinks } from "../src/shell/solveCoordinator";
import { openGeneratorDialog } from "../src/ui/generatorDialog";
import { showPartProblemNotice } from "../src/ui/renestNotice";
import {
  clashes,
  describeClashes,
  type FlatPart,
  fill,
  keyedOutline,
  local,
  minCorner,
  neg,
  placed,
  v3,
  X,
  Y,
  Z,
} from "./helpers/assemblyFit";

const [FINGER, RABBET, POCKET_HOLE] = [0, 1, 2];

/** A drawer 200 × 160 × 80 in 12 mm board. */
const SMALL = { openingWidth: 225.4, openingDepth: 190, openingHeight: 100, thickness: 12 };

function sheet(thickness: number): CADDocument {
  const doc = new CADDocument({ width: 1500, height: 1000 }, "mm");
  doc.stockThickness = thickness;
  return doc;
}

afterEach(() => {
  document.body.replaceChildren();
});

it("keeps panel and groove IDs across joint changes and rejects invalid edits", () => {
  const doc = new CADDocument({ width: 1500, height: 1000 });
  expect(() => runGenerator(doc, drawer, { openingWidth: 10 })).toThrow(GeneratorRefused);
  expect(doc.features).toEqual([]);
  const { feature, group } = runGenerator(doc, drawer, {});
  const ids = [...group.entityIds];
  for (const joinery of [RABBET, POCKET_HOLE, FINGER]) {
    const result = regenerateFeature(doc, feature.id, { joinery });
    expect(result?.group.entityIds.slice(0, 9)).toEqual(ids);
  }
  expect(() => regenerateFeature(doc, feature.id, { openingWidth: 10 })).toThrow(/Allow more space/);
  expect(group.entityIds).toEqual(ids);
});

function draw(joinery: number, params: Record<string, number> = {}) {
  const s = new Sketch({
    params: {
      joinery,
      openingWidth: 500,
      sideGap: 10,
      thickness: 16,
      bottomBoard: 1,
      bottomThickness: 6,
      ...params,
    },
  });
  drawer.build(s);
  return s;
}

it.each([
  [FINGER, 480],
  [RABBET, 464],
  [POCKET_HOLE, 448],
])("fits joint %i to the same cabinet", (joint, front) => {
  const s = draw(joint);
  const widths = s.entities
    .slice(0, 9)
    .map((e) => e.bounds())
    .map((b) => b.max.x - b.min.x);
  expect(widths).toEqual([front, front, 450, 450, 464, 448, 448, 418, 418]);
  expect(s.entities[5].bounds().min.x).toBe((front - 448) / 2);
  expect(s.entities[0].bounds().max.y).toBe(140);
});

it("extends the ends into all four side rabbets", () => {
  const s = draw(RABBET, { rabbetSize: 1, rabbetDepth: 5 });
  expect(s.entities[0].bounds().max.x).toBe(458);
  const op = s.opSuggestions.find((o) => o.name === "Side rabbets");
  expect(op?.depth).toBe(-5);
  expect(op?.targets).toHaveLength(4);
});

it("keeps jig marks above grooves and out of toolpaths", () => {
  const s = draw(POCKET_HOLE, { holeCount: 3 });
  expect(s.entities.slice(9)).toHaveLength(12);
  expect(s.entities[9].bounds().min.y).toBe(42);
  expect(s.entities[13].bounds().min.y).toBe(120);
  expect(s.opSuggestions.flatMap((o) => o.targets)).toHaveLength(9);
});

it("rejects impossible fits", () => {
  for (const s of [
    draw(RABBET, { rabbetSize: 1, rabbetDepth: 16 }),
    draw(POCKET_HOLE, { holeInset: 70 }),
    draw(FINGER, { openingWidth: 40 }),
    draw(FINGER, { fingerWidth: 2, jointClearance: 5 }),
  ]) {
    expect(s.entities).toHaveLength(0);
    expect(s.refused).not.toBeNull();
  }
  expect(draw(FINGER).refused).toBeNull();
});

describe("the finished drawer", () => {
  /** The parts stood up where the drawer puts them, grooves inward. */
  function assemble(joinery: number, extra: Record<string, number>) {
    const s = new Sketch({ params: { ...SMALL, joinery, ...extra } });
    drawer.build(s);
    const [t, L, W, H] = [12, 200, 160, 80];
    const value = (name: string) => s.params.find((p) => p.name === name)?.value;
    const b = value("bottomThickness") ?? t;
    const deep = joinery === RABBET ? (value("rabbetDepth") ?? t / 2) : 0;
    const inset = joinery === FINGER ? 0 : t - deep;
    const wall = (name: string, groove: string, rabbets: string[] = []): FlatPart => {
      const outline = keyedOutline(s, name);
      const o = minCorner(outline);
      return {
        name,
        outline: local(outline, o),
        holes: [],
        thickness: t,
        pockets: [
          { poly: local(keyedOutline(s, groove), o), depth: t / 2 },
          ...rabbets.map((r) => ({ poly: local(keyedOutline(s, r), o), depth: deep })),
        ],
      };
    };
    const rabbets = (side: string) => (joinery === RABBET ? [`${side}-front-rabbet`, `${side}-rear-rabbet`] : []);
    const flat = keyedOutline(s, "bottom");
    const outline = local(flat, minCorner(flat));
    const [bw, bd] = [Math.max(...outline.map((p) => p.x)), Math.max(...outline.map((p) => p.y))];
    const parts = [
      placed(wall("front-wall", "groove-front"), { origin: v3(L - inset, t, 0), u: neg(X), v: Z, w: neg(Y) }),
      placed(wall("back-wall", "groove-back"), { origin: v3(inset, W - t, 0), u: X, v: Z, w: Y }),
      placed(wall("left-wall", "groove-left", rabbets("left")), { origin: v3(t, 0, 0), u: Y, v: Z, w: neg(X) }),
      placed(wall("right-wall", "groove-right", rabbets("right")), { origin: v3(L - t, W, 0), u: neg(Y), v: Z, w: X }),
      placed(
        { name: "bottom", outline, holes: [], pockets: [], thickness: b },
        { origin: v3((L - bw) / 2, (W - bd) / 2, t + b), u: X, v: Y, w: neg(Z) },
      ),
    ];
    return { parts, t, L, W, H };
  }

  const extras: Record<string, number>[] = [
    {},
    { jointClearance: 0.4 },
    { bottomBoard: 1, bottomThickness: 6 },
    { rabbetSize: 1, rabbetDepth: 9 },
  ];
  for (const joinery of [FINGER, RABBET, POCKET_HOLE])
    it.each(extras)(`joint ${joinery}: no two parts claim the same wood (%j)`, (extra) => {
      const { parts, t, L, W, H } = assemble(joinery, extra);
      const cs = clashes(parts, 1);
      expect(cs, describeClashes(cs)).toEqual([]);
      // Control: the corners are wood, not parts standing clear of each other.
      if (extra.jointClearance) return;
      for (const x of [0, L - t])
        for (const y of [0, W - t]) {
          const f = fill(parts, { min: v3(x, y, 0), max: v3(x + t, y + t, H) }, 1);
          expect(f.empty, `gap at ${JSON.stringify(f.firstEmpty)}`).toBe(0);
        }
    });
});

describe("what the program cuts", () => {
  /** Wood standing above the rabbet's floor inside the four rabbets, mm². */
  function leftInRabbets(cornerStyle?: "none") {
    // Small, so that the simulated grid is at its finest.
    const doc = new CADDocument({ width: 420, height: 480 }, "mm");
    doc.stockThickness = 12;
    const { feature } = runGenerator(
      doc,
      drawer,
      { openingWidth: 85.4, openingDepth: 110, openingHeight: 80, thickness: 12, joinery: RABBET },
      { createOps: true },
    );
    const op = doc.operations.find((o) => o.name === "Side rabbets")!;
    if (cornerStyle) op.cornerStyle = cornerStyle;
    const map = rasterizeStock(doc.operations, doc);
    const c = map.cellMM!;
    let left = 0;
    for (const key of ["left-front-rabbet", "left-rear-rabbet", "right-front-rabbet", "right-rear-rabbet"]) {
      const b = doc.entities.find((e) => e.id === feature.keyIds![key])!.bounds();
      for (let y = b.min.y + c / 2; y < b.max.y; y += c)
        for (let x = b.min.x + c / 2; x < b.max.x; x += c)
          if (map.data[Math.floor(y / c) * map.gridW + Math.floor(x / c)] > 6.1) left += c * c;
    }
    return left;
  }

  it("the rabbets to their corners, so that a square board seats", () => {
    expect(leftInRabbets()).toBe(0);
    expect(leftInRabbets("none"), "control").toBeGreaterThan(5);
  });

  it("straight boards with the bit you have, not one for a slot they do not have", () => {
    const bit = (id: string, diameter: number): ToolDef => ({
      id,
      name: id,
      toolType: "end-mill",
      diameter,
      feedrate: 1000,
      plungeRate: 300,
      spindleSpeed: 18000,
      safeZ: 5,
    });
    const library = [bit("quarter", 6.35), bit("eighth", 3.175)];
    const cutOut = (thickness: number, joinery: number) => {
      const { operations } = runGenerator(sheet(thickness), drawer, { thickness, joinery }, { createOps: true, library });
      return operations.find((o) => o.type === "profile")?.diameter;
    };
    for (const joinery of [RABBET, POCKET_HOLE]) {
      expect(cutOut(15, joinery)).toBe(6.35);
      // Too wide for the notches in the corners of a 6 mm drawer's bottom.
      expect(cutOut(6, joinery)).toBe(3.175);
    }
  });
});

describe("a change of the stock or a variable", () => {
  const sinks = (doc: CADDocument) => {
    const told: string[][] = [];
    const nothing = () => {};
    const s = new Proxy({} as SolveSinks, {
      get: (_, name) => (name === "partProblems" ? (ids: string[]) => told.push(ids) : nothing),
    });
    return { coord: new SolveCoordinator(doc, s), told };
  };

  it("keeps the rabbets at half the wall", () => {
    const doc = sheet(18);
    const { feature } = runGenerator(
      doc,
      drawer,
      { joinery: RABBET, thickness: 18 },
      { createOps: true, paramExprs: { thickness: "stock" } },
    );
    const depth = () => doc.operations.find((o) => o.name === "Side rabbets")?.depth;
    expect(depth()).toBe(-9);
    for (const t of [12, 6]) {
      doc.stockThickness = t;
      regenerateStaleFeatures(doc);
      expect(feature.params.thickness).toBe(t);
      expect(depth()).toBe(-t / 2);
      expect(partProblems(doc)).toEqual([]);
    }
  });

  function squeezed() {
    const doc = sheet(12);
    doc.variables.push(makeVariable("opening", "400", "mm"));
    const { feature, group } = runGenerator(
      doc,
      drawer,
      { ...SMALL, openingWidth: 400 },
      { createOps: true, paramExprs: { openingWidth: "opening" } },
    );
    const { coord, told } = sinks(doc);
    const set = (expr: string) => {
      doc.variables[0].expr = expr;
      coord.onVariablesChanged();
    };
    const before = group.entityIds.map((id) => doc.entities.find((e) => e.id === id)!.bounds());
    set("30");
    return { doc, feature, group, told, set, before };
  }

  it("that no drawer can be made at leaves it alone, and says so", () => {
    const { doc, feature, group, told, set, before } = squeezed();
    expect(group.entityIds.map((id) => doc.entities.find((e) => e.id === id)!.bounds())).toEqual(before);
    expect(told).toEqual([[feature.id]]);
    expect(partProblems(doc).map((f) => [f.code, f.severity])).toEqual([["part-not-rebuilt", "error"]]);
    set("300");
    expect(partProblems(doc)).toEqual([]);
    expect(feature.params.openingWidth).toBe(300);
  });

  it("is still said after saving and opening the file", () => {
    const { doc } = squeezed();
    const again = new CADDocument({ width: 10, height: 10 });
    again.restore(structuredClone(doc.snapshot()));
    reconcileLoadedFeatures(again);
    expect(partProblems(again).map((f) => f.code)).toEqual(["part-not-rebuilt"]);
  });

  it("the notice goes when the variable is put back", () => {
    const { doc, feature, set } = squeezed();
    showPartProblemNotice(doc, [feature.id], () => {});
    expect(document.querySelector(".problem-notice")?.textContent).toContain("still has its old sizes");
    set("20");
    expect(document.querySelector(".problem-notice")).not.toBeNull();
    set("400");
    expect(document.querySelector(".problem-notice")).toBeNull();
  });
});

it("Insert on sizes there is no drawer at changes nothing, not even the undo steps", () => {
  const doc = sheet(12);
  const pushHistory = vi.fn();
  openGeneratorDialog({ doc, pushHistory, solve: () => {}, gen: drawer });
  const dialog = document.querySelector<HTMLElement>(".tp-dialog")!;
  const width = dialog.querySelector("input")!;
  const insert = () => dialog.querySelector<HTMLButtonElement>(".tp-apply-btn")!.click();
  width.value = "20";
  insert();
  expect(dialog.textContent).toContain("Allow more space");
  expect(pushHistory).not.toHaveBeenCalled();
  expect(doc.features).toEqual([]);
  width.value = "400";
  insert();
  expect(pushHistory).toHaveBeenCalledTimes(1);
  expect(doc.features[0].params.openingWidth).toBe(400);
});
