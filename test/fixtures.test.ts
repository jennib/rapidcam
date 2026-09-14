/**
 * Fixtures / workholding (Phase 2.4): closed shapes on a `fixture` layer are
 * keep-outs. Pre-flight (buildLintContext + lintGCode) flags any move that would
 * drive the tool over a clamp below its height. No fixture layer → no change.
 */
import { describe, test, expect } from "vitest";
import { CADDocument } from "../src/model/document";
import { RectEntity, CircleEntity, LineEntity } from "../src/model/entities";
import { generateGCode } from "../src/cam/gcode";
import { fixturePolygons } from "../src/cam/fixtures";
import { buildLintContext, lintGCode } from "../src/cam/lint";
import type { CAMOperation } from "../src/cam/types";

/** Add a fixture layer with a clamp rectangle on it; returns the doc. */
function withClamp(
  doc: CADDocument,
  rect: [number, number, number, number],
  height?: number,
): void {
  doc.layers.push({
    id: "clamps",
    name: "Clamps",
    color: "#e05a5a",
    visible: true,
    locked: false,
    fixture: true,
    ...(height ? { fixtureHeight: height } : {}),
  });
  const [x0, y0, x1, y1] = rect;
  const c = doc.add(new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 }));
  c.layerId = "clamps";
}

function profileOp(entityIds: string[]): CAMOperation {
  return {
    id: "op",
    name: "cut",
    type: "profile",
    side: "outside",
    entityIds,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ: 5,
    depth: -3,
    stepdown: 3,
    stepover: 0.4,
  };
}

function drillOp(entityIds: string[], safeZ = 5): CAMOperation {
  return {
    id: "op",
    name: "drill",
    type: "drill",
    side: "inside",
    entityIds,
    toolType: "end-mill",
    toolNumber: 1,
    diameter: 6,
    feedrate: 1000,
    plungeRate: 300,
    spindleSpeed: 18000,
    safeZ,
    depth: -5,
    stepdown: 5,
    stepover: 0.4,
  };
}

test("fixturePolygons collects closed shapes on fixture layers only", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 })); // a part (default layer) — not a fixture
  withClamp(doc, [90, 10, 110, 30], 20);
  const fx = fixturePolygons(doc);
  expect(fx).toHaveLength(1);
  expect(fx[0].height).toBe(20);
  expect(fx[0].poly.length).toBeGreaterThanOrEqual(4);
});

test("a cut passing over a clamp is flagged as a collision", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 }));
  withClamp(doc, [90, 8, 110, 30], 20); // straddles the bottom cut line (~y17)
  doc.operations = [profileOp([part.id])];
  const g = generateGCode(doc.operations, doc);
  const findings = lintGCode(g, buildLintContext(doc));
  const hit = findings.find((f) => f.code === "fixture-collision");
  expect(hit).toBeDefined();
  expect(hit!.severity).toBe("error");
});

test("no fixture layer → no fixture finding", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 }));
  doc.operations = [profileOp([part.id])];
  const g = generateGCode(doc.operations, doc);
  expect(g).toMatch(/^G1 /m); // guard: a real program was linted
  expect(lintGCode(g, buildLintContext(doc)).some((f) => f.code === "fixture-collision")).toBe(
    false,
  );
});

test("a rapid clears a clamp shorter than safe Z, but collides when it's taller", () => {
  // Two holes either side of a clamp bar; the XY rapid between them flies over the
  // clamp at safe Z. A 3mm clamp (< safeZ 5) is cleared; a 10mm clamp is not.
  const build = (clampHeight: number) => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const h1 = doc.add(new CircleEntity({ x: 30, y: 75 }, 2));
    const h2 = doc.add(new CircleEntity({ x: 170, y: 75 }, 2));
    withClamp(doc, [90, 60, 110, 90], clampHeight); // bar between the holes
    doc.operations = [drillOp([h1.id, h2.id], 5)];
    return lintGCode(generateGCode(doc.operations, doc), buildLintContext(doc));
  };
  expect(build(3).some((f) => f.code === "fixture-collision")).toBe(false); // rapid clears
  expect(build(10).some((f) => f.code === "fixture-collision")).toBe(true); // rapid hits
});

test("laser jobs skip the fixture (Z-collision) check", () => {
  const doc = new CADDocument({ width: 200, height: 150 });
  doc.machineKind = "laser";
  const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 }));
  withClamp(doc, [90, 8, 110, 30], 20);
  doc.operations = [{ ...profileOp([part.id]), laserPower: 80 }];
  const g = generateGCode(doc.operations, doc);
  expect(g).toMatch(/^G1 /m); // guard: a real program was linted
  expect(lintGCode(g, buildLintContext(doc)).some((f) => f.code === "fixture-collision")).toBe(
    false,
  );
});

describe("fixture diagnostic tells you what to do about it", () => {
  /** Emitted-coords context with one clamp `height` above the stock top. */
  const ctxWith = (height: number) => ({
    bounds: { xMin: -1e5, xMax: 1e5, yMin: -1e5, yMax: 1e5 },
    zTop: 0,
    zBottom: -20,
    machineKind: "mill" as const,
    fixtures: [
      {
        poly: [
          { x: 40, y: 40 },
          { x: 60, y: 40 },
          { x: 60, y: 60 },
          { x: 40, y: 60 },
        ],
        height,
      },
    ],
  });

  test("a RAPID over a clamp names the Z that would clear it", () => {
    // Travel can be lifted, so the actionable number is the height needed.
    const g = ["G21", "G90", "G0 Z2", "G0 X0 Y50", "G0 X100 Y50", "M30"].join("\n");
    const f = lintGCode(g, ctxWith(12)).find((x) => x.code === "fixture-collision");
    expect(f?.message).toMatch(/rapid/i);
    expect(f?.message).toMatch(/Z ≥ 12(\.0+)?mm/);
  });

  test("the clearance figure says it is the tool TIP, not a guarantee", () => {
    // A bare "needs Z ≥ 12mm" reads as clearance for the whole spindle. It is
    // the tip only: no shank, no collet, no holder diameter. This is the one
    // check whose entire job is preventing a collision, so the limit of what it
    // modelled has to travel with the number.
    const g = ["G21", "G90", "G0 Z2", "G0 X0 Y50", "G0 X100 Y50", "M30"].join("\n");
    const f = lintGCode(g, ctxWith(12)).find((x) => x.code === "fixture-collision");
    expect(f?.message).toMatch(/Z ≥ 12(\.0+)?mm/); // positive control: still names the figure
    expect(f?.message).toMatch(/tip/i);
    expect(f?.message).toMatch(/holder is not modelled/i);
    expect(f?.message).toMatch(/stickout/i);
  });

  test("the caveat rides with the FIGURE, not with every fixture finding", () => {
    // A cutting move offers no height, so there is no false guarantee to
    // qualify — appending the holder caveat there would be noise on advice that
    // already says "move the clamp".
    const g = ["G21", "G90", "G0 X0 Y50", "G1 Z-5 F100", "G1 X100 Y50 F500", "M30"].join("\n");
    const f = lintGCode(g, ctxWith(12)).find((x) => x.code === "fixture-collision");
    expect(f?.message).toMatch(/cannot be lifted clear/i); // positive control
    expect(f?.message).not.toMatch(/holder is not modelled/i);
  });

  test("a CUTTING move says lifting cannot help, and offers no height", () => {
    // Raising Z would simply stop it cutting the part — a clearance figure here
    // would be actively misleading.
    const g = ["G21", "G90", "G0 X0 Y50", "G1 Z-5 F100", "G1 X100 Y50 F500", "M30"].join("\n");
    const f = lintGCode(g, ctxWith(12)).find((x) => x.code === "fixture-collision");
    expect(f?.message).toMatch(/cutting move/i);
    expect(f?.message).toMatch(/cannot be lifted clear/i);
    expect(f?.message).not.toMatch(/Z ≥/);
  });

  test("a clamp with no height set says so instead of inventing a number", () => {
    // fixturePolygons maps an unset height to +Infinity: nothing can be known to
    // clear an unknown obstacle, so no clearance may be suggested.
    const g = ["G21", "G90", "G0 Z2", "G0 X0 Y50", "G0 X100 Y50", "M30"].join("\n");
    const f = lintGCode(g, ctxWith(Number.POSITIVE_INFINITY)).find(
      (x) => x.code === "fixture-collision",
    );
    expect(f?.message).toMatch(/no height set/i);
    expect(f?.message).not.toMatch(/Z ≥/);
    expect(f?.message).not.toMatch(/Infinity/);
  });
});

describe("machining a clamp is warned about, not silently allowed or dropped", () => {
  test("an op bound to workholding geometry raises machined-fixture", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    withClamp(doc, [90, 10, 110, 30], 20);
    const clampEnt = doc.entities.find((e) => e.layerId === "clamps")!;
    doc.operations = [profileOp([clampEnt.id])];
    const g = generateGCode(doc.operations, doc);
    const f = lintGCode(g, buildLintContext(doc)).find((x) => x.code === "machined-fixture");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("warning");
    expect(f!.entityIds).toEqual([clampEnt.id]);
  });

  test("the clamp is still cut — this warns, it does not drop the toolpath", () => {
    // The decision was informed consent, not prohibition: an op naming a clamp
    // really does cut it. A test that only checked for the warning would pass
    // just as well if the cut had silently vanished.
    const doc = new CADDocument({ width: 200, height: 150 });
    withClamp(doc, [90, 10, 110, 30], 20);
    const clampEnt = doc.entities.find((e) => e.layerId === "clamps")!;
    doc.operations = [profileOp([clampEnt.id])];
    expect(generateGCode(doc.operations, doc)).toMatch(/G1/);
  });

  test("cutting ordinary geometry beside a fixture layer says nothing", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const part = doc.add(new RectEntity({ x: 20, y: 40 }, { x: 80, y: 100 }));
    withClamp(doc, [150, 10, 170, 30], 20);
    doc.operations = [profileOp([part.id])];
    const g = generateGCode(doc.operations, doc);
    expect(lintGCode(g, buildLintContext(doc)).some((x) => x.code === "machined-fixture")).toBe(
      false,
    );
  });
});

describe("per-clamp height (entity → layer → full-height)", () => {
  /** Two clamps on ONE fixture layer whose layer default is `layerHeight`. */
  function twoClamps(layerHeight?: number): CADDocument {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.layers.push({
      id: "clamps",
      name: "Clamps",
      color: "#e05a5a",
      visible: true,
      locked: false,
      fixture: true,
      ...(layerHeight ? { fixtureHeight: layerHeight } : {}),
    });
    const a = doc.add(new RectEntity({ x: 10, y: 10 }, { x: 30, y: 30 }));
    a.layerId = "clamps";
    const b = doc.add(new RectEntity({ x: 60, y: 10 }, { x: 80, y: 30 }));
    b.layerId = "clamps";
    return doc;
  }

  test("two clamps of different heights coexist on one layer", () => {
    // The whole point of the per-entity height: this was unrepresentable when
    // the height lived only on the layer.
    const doc = twoClamps(20);
    const [a, b] = doc.entities.filter((e) => e.layerId === "clamps");
    a.fixtureHeight = 8;
    b.fixtureHeight = 35;
    const heights = fixturePolygons(doc)
      .map((f) => f.height)
      .sort((x, y) => x - y);
    expect(heights).toEqual([8, 35]);
  });

  test("a clamp with no height of its own inherits the layer's", () => {
    const doc = twoClamps(20);
    const [a] = doc.entities.filter((e) => e.layerId === "clamps");
    a.fixtureHeight = 8;
    const heights = fixturePolygons(doc)
      .map((f) => f.height)
      .sort((x, y) => x - y);
    expect(heights).toEqual([8, 20]);
  });

  test("unset at both levels is still full-height, not zero", () => {
    // A zero would read as "harmless", which is the dangerous direction to guess.
    const doc = twoClamps(undefined);
    for (const f of fixturePolygons(doc)) expect(f.height).toBe(Number.POSITIVE_INFINITY);
  });

  test("existing documents are unaffected: the layer height still drives every clamp", () => {
    // Positive control for the negative assertion above — proves the layer path
    // is live, not that fixturePolygons returned nothing.
    const doc = twoClamps(20);
    const fx = fixturePolygons(doc);
    expect(fx).toHaveLength(2);
    for (const f of fx) expect(f.height).toBe(20);
  });

  test("a footprint built from disagreeing entities takes the TALLEST", () => {
    // Four lines forming one loop, each able to carry its own height. Reporting
    // the shortest would under-report the obstacle — the unsafe direction.
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.layers.push({
      id: "clamps",
      name: "Clamps",
      color: "#e05a5a",
      visible: true,
      locked: false,
      fixture: true,
    });
    const pts: [number, number][] = [
      [10, 10],
      [40, 10],
      [40, 40],
      [10, 40],
    ];
    pts.forEach(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length];
      const seg = doc.add(new LineEntity({ x, y }, { x: nx, y: ny }));
      seg.layerId = "clamps";
      seg.fixtureHeight = i === 2 ? 25 : 10;
    });
    const fx = fixturePolygons(doc);
    expect(fx).toHaveLength(1);
    expect(fx[0].height).toBe(25);
  });

  test("duplicating a clamp keeps its height", () => {
    // duplicate() hand-copied its common fields in all eight entity classes; a
    // height that survived seven of them and not the eighth is exactly the bug
    // copyCommonTo exists to prevent.
    const doc = twoClamps(20);
    const [a] = doc.entities.filter((e) => e.layerId === "clamps");
    a.fixtureHeight = 8;
    expect(a.duplicate().fixtureHeight).toBe(8);
  });

  test("a clamp height survives a save/restore round-trip", () => {
    const doc = twoClamps(20);
    const [a] = doc.entities.filter((e) => e.layerId === "clamps");
    a.fixtureHeight = 8;
    const restored = new CADDocument({ width: 200, height: 150 });
    restored.restore(doc.snapshot());
    const heights = fixturePolygons(restored)
      .map((f) => f.height)
      .sort((x, y) => x - y);
    expect(heights).toEqual([8, 20]);
  });
});

/**
 * Naming the clamp through a REGION rather than by entity id.
 *
 * `checkMachinedFixture` read `op.entityIds` alone, so a pocket picked by
 * flood-fill — which carries `entityIds: []` and names its target in
 * `regions[].containingLoops` — cut the clamp without this warning. The job was
 * not silent: `fixture-collision` still fired, because that one reasons about
 * MOVES rather than about what the op names. But the two say different things,
 * and "you are machining a clamp" is the one that matches what is happening.
 *
 * Same root as the order check's blind spot (see `opTargetEntityIds`): an op has
 * three ways to name geometry and this read one of them.
 */
describe("a clamp named through a region", () => {
  const regionPocket = (ids: string[]) =>
    ({
      ...profileOp([]),
      id: "op-region",
      name: "Pocket",
      type: "pocket",
      side: "inside",
      entityIds: [],
      regions: [{ containingLoops: [ids] }],
    }) as ReturnType<typeof profileOp>;

  test("raises machined-fixture, like naming it directly", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    withClamp(doc, [90, 10, 110, 30], 20);
    const clampEnt = doc.entities.find((e) => e.layerId === "clamps")!;
    doc.operations = [regionPocket([clampEnt.id])];
    const g = generateGCode(doc.operations, doc);
    const f = lintGCode(g, buildLintContext(doc)).find((x) => x.code === "machined-fixture");
    expect(f, "a region-named clamp is invisible to the check").toBeDefined();
    expect(f!.entityIds).toEqual([clampEnt.id]);
  });

  test("an op that names no fixture geometry still says nothing", () => {
    // The control. Every assertion above wants a finding, and a check that fired
    // on every pocket would satisfy them and be useless.
    const doc = new CADDocument({ width: 200, height: 150 });
    withClamp(doc, [90, 10, 110, 30], 20);
    const part = doc.add(new RectEntity({ x: 10, y: 60 }, { x: 60, y: 110 }));
    doc.operations = [regionPocket([part.id])];
    const g = generateGCode(doc.operations, doc);
    expect(lintGCode(g, buildLintContext(doc)).some((x) => x.code === "machined-fixture")).toBe(
      false,
    );
  });
});
