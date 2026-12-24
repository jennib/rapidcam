import { describe, expect, test } from "vitest";
import { applyNest, nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts } from "../src/cam/nest/nestEngine";
import { applyFlipH, applyRotate } from "../src/core/transform";
import type { Vec2 } from "../src/core/vec2";
import { addedTo, pickAdded, picks, strandedShapes } from "../src/generators/addedShapes";
import { GENERATORS, regenerateFeature, runGenerator } from "../src/generators/index";
import { CADDocument } from "../src/model/document";
import {
  CircleEntity,
  type Entity,
  type PolylineEntity,
  RectEntity,
} from "../src/model/entities";
import { createLinearPattern, isParamStale, isSourceStale } from "../src/model/patternEngine";
import { SolveCoordinator } from "../src/shell/solveCoordinator";
import { solve } from "../src/solver/solver";
import { moveSelectionBy } from "../src/tools/stockPlacement";

/**
 * What people add to a generated part stays with the part (benchmark F10).
 *
 * The oracle for "stayed" never asks the code that moves things: a hole's place
 * is read off two corners of its own panel, the first the generator draws (the
 * panel's lower-left as drawn) and the next one along, so it reads the same
 * however the panel lies on the sheet.
 */

function cabinet(params: Record<string, number> = {}) {
  const doc = new CADDocument({ width: 3000, height: 1600 });
  doc.stockThickness = 18;
  doc.stockRect = { x: 0, y: 0, width: 2440, height: 1220 };
  const run = runGenerator(
    doc,
    GENERATORS["cabinet-shelf"],
    { height: 900, depth: 250, shelfCount: 2, ...params },
    { createOps: true },
  );
  const id = (key: string) => run.feature.keyIds?.[key] ?? "";
  const part = (key: string) => doc.entities.find((e) => e.id === id(key)) as PolylineEntity;
  return { doc, run, part, id };
}

/** `p` as seen from the panel's own first corner, along its own first edge. */
function onPanel(panel: PolylineEntity, p: Vec2): Vec2 {
  const [a, b] = panel.points;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const d = { x: p.x - a.x, y: p.y - a.y };
  return { x: d.x * u.x + d.y * u.y, y: d.y * u.x - d.x * u.y };
}

/** A hole at (x, y) from the panel's first corner, along its own edges. */
function drill(doc: CADDocument, panel: PolylineEntity, x: number, y: number, r = 2.5) {
  const [a, b] = panel.points;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const hole = new CircleEntity({ x: a.x + u.x * x - u.y * y, y: a.y + u.y * x + u.x * y }, r);
  doc.add(hole);
  return hole.id;
}

const circle = (doc: CADDocument, id: string) =>
  doc.entities.find((e) => e.id === id) as CircleEntity;

const near = (a: Vec2, b: Vec2, digits = 6) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

function nestIt(doc: CADDocument, rotations: number[]) {
  const scan = scanParts(doc);
  const res = nestParts(nestItemsOf(scan, doc), {
    sheetW: 2440,
    sheetH: 1220,
    spacing: 10,
    margin: 10,
    rotations,
  });
  applyNest(doc, scan, res.placements, {
    origin: { x: 0, y: 0 },
    sheetW: 2440,
    sheetH: 1220,
    gap: 50,
  });
  return res.placements;
}

describe("picking a generated thing picks what was added to it", () => {
  test("a hole in a side comes with the cabinet, and moves with it", () => {
    const { doc, part, id } = cabinet();
    const hole = drill(doc, part("side-left"), 37, 400);
    const other = new CircleEntity({ x: 2400, y: 1200 }, 5);
    doc.add(other);
    const picked = picks(doc, id("side-left"));
    expect(picked).toContain(hole);
    expect(picked).not.toContain(other.id);
    expect(picks(doc, hole), "the hole can still be picked alone").toEqual([]);

    for (const e of doc.entities) e.selected = picked.includes(e.id);
    moveSelectionBy(doc, { x: 100, y: -20 });
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 37, y: 400 });
    expect(other.center).toEqual({ x: 2400, y: 1200 });
  });

  test("so does a marquee that takes the whole cabinet, and not one that takes a side", () => {
    const { doc, run, part, id } = cabinet();
    const hole = drill(doc, part("side-left"), 37, 400);
    part("side-left").selected = true;
    pickAdded(doc);
    expect(circle(doc, hole).selected).toBe(false);
    for (const e of doc.entities) e.selected = run.group.entityIds.includes(e.id);
    pickAdded(doc);
    expect(circle(doc, hole).selected).toBe(true);
    expect(id("side-left")).toBeTruthy();
  });

  test("a rectangle drawn by hand does not take what is inside it, nor does an ungrouped cabinet", () => {
    const { doc, run, part, id } = cabinet();
    drill(doc, part("side-left"), 37, 400);
    const rect = new RectEntity({ x: 2000, y: 1000 }, { x: 2200, y: 1100 });
    doc.add(rect);
    doc.add(new CircleEntity({ x: 2100, y: 1050 }, 5));
    expect(picks(doc, rect.id)).toEqual([]);
    expect(addedTo(doc, run.group), "control").toHaveLength(1);
    doc.features = [];
    expect(picks(doc, id("side-left"))).toEqual(run.group.entityIds);
  });
});

describe("Edit… leaves what was added where it was on its part", () => {
  for (const [name, rotations] of [
    ["as inserted", null],
    ["nested", [0]],
    ["nested on its side", [90]],
    ["nested upside down", [180]],
    ["nested on its other side", [270]],
  ] as const) {
    test(`${name}: taller, deeper, one more shelf`, () => {
      const { doc, run, part } = cabinet();
      const holes = ["side-left", "side-right", "shelf-1", "shelf-2"].map((key) => ({
        key,
        id: drill(doc, part(key), 37, 60),
      }));
      if (rotations) {
        const placed = nestIt(doc, [...rotations]);
        expect(placed.length, "control: it was nested").toBeGreaterThan(3);
        expect(placed.every((p) => p.angle === rotations[0])).toBe(true);
      }
      for (const h of holes) near(onPanel(part(h.key), circle(doc, h.id).center), { x: 37, y: 60 });

      regenerateFeature(doc, run.feature.id, { height: 1000, depth: 300, shelfCount: 3 });
      const side = part("side-left").points;
      expect(Math.hypot(side[2].x - side[1].x, side[2].y - side[1].y)).toBeCloseTo(1000, 6);
      for (const h of holes) near(onPanel(part(h.key), circle(doc, h.id).center), { x: 37, y: 60 });
      expect(strandedShapes(doc, doc.addedToCheck)).toEqual([]);
    });
  }

  test("a cabinet turned by hand to an odd angle", () => {
    const { doc, run, part } = cabinet();
    const hole = drill(doc, part("side-left"), 37, 60);
    applyRotate([...doc.entities], 500, 500, 0.4, (o, n) => {
      const i = doc.entities.findIndex((x) => x.id === o.id);
      doc.entities[i] = n;
    });
    regenerateFeature(doc, run.feature.id, { height: 1000 });
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 37, y: 60 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([]);
  });

  test("editing twice, and back, ends where it began", () => {
    const { doc, run, part } = cabinet();
    const hole = drill(doc, part("side-right"), 100, 500);
    const was = { ...circle(doc, hole).center };
    regenerateFeature(doc, run.feature.id, { height: 1000, depth: 300 });
    expect(circle(doc, hole).center, "control: it moved").not.toEqual(was);
    regenerateFeature(doc, run.feature.id, { height: 900, depth: 250 });
    near(circle(doc, hole).center, was);
  });

  test("a row of holes made as a pattern, and a block, come along whole", () => {
    const { doc, run, part } = cabinet();
    const side = part("side-right");
    const first = drill(doc, side, 37, 100);
    const pat = createLinearPattern(doc, [first], {
      countX: 1,
      countY: 6,
      spacingX: 0,
      spacingY: 32,
    });
    const blockHoles = [drill(doc, side, 100, 700), drill(doc, side, 130, 700)];
    doc.groups.push({
      id: "blk",
      name: "hinge",
      entityIds: blockHoles,
      rigid: true,
      origin: { ...circle(doc, blockHoles[0]).center },
      angle: 0,
    });
    const row = [first, ...pat.instanceIds.flat()];
    expect(row, "control").toHaveLength(6);
    const seen = () =>
      [...row, ...blockHoles].map((h) => onPanel(part("side-right"), circle(doc, h).center));
    const was = seen();
    const world = circle(doc, first).center.x;

    regenerateFeature(doc, run.feature.id, { depth: 300 });
    solve(doc);
    expect(circle(doc, first).center.x, "control: the side moved").not.toBeCloseTo(world, 1);
    seen().forEach((p, i) => {
      near(p, was[i]);
    });
    // The block's own frame came too: it is what the next solve places the holes by.
    const origin = doc.groups.find((g) => g.id === "blk")!.origin!;
    near(origin, circle(doc, blockHoles[0]).center);
    // And the pattern still draws them where they are.
    expect(isSourceStale(doc, doc.patterns[0]) || isParamStale(doc, doc.patterns[0])).toBe(false);
  });

  test("a hole under a clamp is not the clamp's", () => {
    const doc = new CADDocument({ width: 600, height: 400 });
    doc.stockThickness = 18;
    doc.stockRect = { x: 50, y: 50, width: 400, height: 300 };
    const run = runGenerator(doc, GENERATORS["clamp"], {}, { createOps: true });
    const box = run.group.entityIds
      .map((id) => doc.entities.find((e) => e.id === id)!.bounds())
      .sort((a, b) => b.max.x - b.min.x - (a.max.x - a.min.x))[0];
    const at = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
    const hole = new CircleEntity({ ...at }, 1);
    doc.add(hole);
    doc.stockRect = { ...doc.stockRect, width: 500 };
    regenerateFeature(doc, run.feature.id, {});
    expect(picks(doc, run.group.entityIds[0])).not.toContain(hole.id);
    expect(circle(doc, hole.id).center).toEqual(at);
    expect(doc.addedToCheck).toEqual([]);
  });

  test("a hole that is in nobody's part stays where it is", () => {
    const { doc, run } = cabinet();
    const lone = new CircleEntity({ x: 2400, y: 1200 }, 5);
    doc.add(lone);
    regenerateFeature(doc, run.feature.id, { height: 1000 });
    expect(circle(doc, lone.id).center).toEqual({ x: 2400, y: 1200 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([]);
  });

  test("a point fixed on the part is fixed in its new place", () => {
    const { doc, run, part } = cabinet();
    const hole = drill(doc, part("side-right"), 37, 60);
    const c = circle(doc, hole).center;
    doc.addConstraint({
      id: "fp",
      type: "fixedPoint",
      points: [{ entityId: hole, key: "c" }],
      entities: [],
      params: [c.x, c.y],
    } as never);
    const was = { ...c };
    regenerateFeature(doc, run.feature.id, { depth: 300 });
    solve(doc);
    expect(circle(doc, hole).center.x, "control: the side moved").not.toBeCloseTo(was.x, 1);
    near(onPanel(part("side-right"), circle(doc, hole).center), { x: 37, y: 60 });
  });
});

describe("what a rebuild cannot leave on its part is reported", () => {
  test("a side cut shorter than the hole in it", () => {
    const { doc, run, part } = cabinet();
    const high = drill(doc, part("side-left"), 37, 850);
    const low = drill(doc, part("side-left"), 37, 100);
    regenerateFeature(doc, run.feature.id, { height: 700 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([high]);
    near(onPanel(part("side-left"), circle(doc, low).center), { x: 37, y: 100 });
  });

  test("a hole left hanging over the new edge", () => {
    const { doc, run, part } = cabinet();
    const hole = drill(doc, part("side-left"), 37, 698, 5);
    regenerateFeature(doc, run.feature.id, { height: 700 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([hole]);
  });

  test("a shelf that is gone", () => {
    const { doc, run, part } = cabinet({ shelfCount: 3 });
    const hole = drill(doc, part("shelf-3"), 60, 60);
    regenerateFeature(doc, run.feature.id, { shelfCount: 2 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([hole]);
  });

  test("a side someone mirrored: the rebuild cannot tell how the hole lies on it", () => {
    const { doc, run, part } = cabinet();
    const side = part("side-left");
    const hole = drill(doc, side, 37, 60);
    applyFlipH([side, circle(doc, hole)] as Entity[], 700);
    regenerateFeature(doc, run.feature.id, { height: 1000 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([hole]);
  });

  test("not a slot that ran out through the edge to begin with", () => {
    const { doc, run, part } = cabinet();
    const a = part("side-left").points[0];
    const slot = new RectEntity({ x: a.x - 5, y: a.y + 300 }, { x: a.x + 60, y: a.y + 320 });
    doc.add(slot);
    expect(addedTo(doc, run.group), "control: it is on the side").toEqual([slot.id]);
    regenerateFeature(doc, run.feature.id, { height: 1000 });
    expect(strandedShapes(doc, doc.addedToCheck)).toEqual([]);
  });
});

describe("a hole dimensioned to a generated edge", () => {
  function dimensioned() {
    const { doc, run, part, id } = cabinet();
    const hole = drill(doc, part("side-left"), 37, 800);
    doc.addDimension({
      id: "d",
      type: "vertical",
      points: [
        { entityId: hole, key: "c" },
        { entityId: id("side-left"), key: "v2" },
      ],
      entities: [],
      value: 100,
      driving: true,
      offset: 10,
    } as never);
    expect(solve(doc).converged).toBe(true);
    return { doc, run, part, id, hole };
  }

  /** Corners square and sides as long as asked: a bent panel is cut bent. */
  const square = (p: PolylineEntity, w: number, h: number) => {
    near(onPanel(p, p.points[2]), { x: w, y: h }, 9);
    near(onPanel(p, p.points[3]), { x: 0, y: h }, 9);
  };

  test("follows that edge when the side grows, and the side stays square", () => {
    const { doc, run, part, hole } = dimensioned();
    regenerateFeature(doc, run.feature.id, { height: 1000 });
    const r = solve(doc);
    expect(r.converged).toBe(true);
    square(part("side-left"), 250, 1000);
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 37, y: 900 }, 4);
    expect(r.dof, "the side has not lost its freedoms").toBeGreaterThan(10);
  });

  test.each([850, 700, 650, 500])("stays below it on a side cut to %i", (height) => {
    const { doc, run, part, hole } = dimensioned();
    const loose = drill(doc, part("side-left"), 100, 890);
    regenerateFeature(doc, run.feature.id, { height });
    const told: string[][] = [];
    const nothing = () => {};
    new SolveCoordinator(doc, {
      publishEntityStatus: nothing,
      publishSolveStatus: nothing,
      publishPatternStaleness: nothing,
      publishDetachedDimensions: nothing,
      partsOutgrown: nothing,
      shapesStranded: (ids) => told.push(ids),
      partProblems: nothing,
      requestRender: nothing,
      pushHistory: nothing,
    }).run();
    square(part("side-left"), 250, height);
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 37, y: height - 100 }, 4);
    expect(told, "only the one nothing holds").toEqual([[loose]]);
    expect(doc.addedToCheck).toEqual([]);
  });

  test("moves when its dimension is changed, and the side does not", () => {
    const { doc, part, hole } = dimensioned();
    const was = part("side-left").points.map((p) => ({ ...p }));
    doc.dimensions[0].value = 150;
    expect(solve(doc).converged).toBe(true);
    expect(part("side-left").points).toEqual(was);
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 37, y: 750 }, 4);
  });

  test("dragging the hole does not bend the side either", () => {
    const { doc, part, hole } = dimensioned();
    const was = part("side-left").points.map((p) => ({ ...p }));
    const c = circle(doc, hole).center;
    const pins = new Map([[`${hole}:c`, { x: c.x + 20, y: c.y - 40 }]]);
    solve(doc, pins);
    expect(part("side-left").points).toEqual(was);
    near(onPanel(part("side-left"), circle(doc, hole).center), { x: 57, y: 800 }, 2);
  });

  test("the side's own size still changes when it is asked to", () => {
    const { doc, part, id, hole } = dimensioned();
    doc.addDimension({
      id: "w",
      type: "horizontal",
      points: [
        { entityId: id("side-left"), key: "v0" },
        { entityId: id("side-left"), key: "v1" },
      ],
      entities: [],
      value: 260,
      driving: true,
      offset: 10,
    } as never);
    expect(solve(doc).converged).toBe(true);
    const [a, b] = part("side-left").points;
    expect(Math.abs(b.x - a.x)).toBeCloseTo(260, 4);
    expect(Math.abs(circle(doc, hole).center.y - part("side-left").points[2].y)).toBeCloseTo(100, 4);
  });

  test("dragging a corner of the side moves that corner, not only the hole", () => {
    const { doc, part, id } = dimensioned();
    const was = { ...part("side-left").points[2] };
    solve(doc, new Map([[`${id("side-left")}:v2`, { x: was.x + 30, y: was.y }]]));
    expect(part("side-left").points[2].x).toBeCloseTo(was.x + 30, 0);
  });

  test("a hole pinned to a spot gives its dimension the side, and the other side stays", () => {
    const { doc, part, id, hole } = dimensioned();
    const other = drill(doc, part("side-right"), 37, 800);
    doc.addDimension({
      ...doc.dimensions[0],
      id: "d2",
      points: [
        { entityId: other, key: "c" },
        { entityId: id("side-right"), key: "v2" },
      ],
    } as never);
    const c = { ...circle(doc, hole).center };
    doc.addConstraint({
      id: "fp",
      type: "fixedPoint",
      points: [{ entityId: hole, key: "c" }],
      entities: [],
      params: [c.x, c.y],
    } as never);
    const right = part("side-right").points.map((p) => ({ ...p }));
    for (const d of doc.dimensions) d.value = 150;
    expect(solve(doc).converged).toBe(true);
    near(circle(doc, hole).center, c, 3);
    expect(part("side-left").points[2].y).toBeCloseTo(c.y + 150, 3);
    expect(part("side-right").points).toEqual(right);
    near(onPanel(part("side-right"), circle(doc, other).center), { x: 37, y: 750 }, 4);
  });

  test("a locked hole still gets its dimension: then the side gives, as before", () => {
    const { doc, part, hole } = dimensioned();
    doc.addConstraint({ id: "f", type: "fixed", points: [], entities: [hole] } as never);
    const was = circle(doc, hole).center.y;
    doc.dimensions[0].value = 150;
    expect(solve(doc).converged).toBe(true);
    expect(circle(doc, hole).center.y).toBe(was);
    expect(part("side-left").points[2].y).toBeCloseTo(was + 150, 4);
  });
});
