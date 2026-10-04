/**
 * Clamp clearance: raising a toolpath's retract so its rapids clear a clamp.
 *
 * What these tests are really about is the LIMITS — the lift is motion the program
 * would not otherwise contain, so each thing it must NOT do has a test of its own:
 * it does nothing unless the owner gave a ceiling, never changes a cutting move,
 * never guesses a clamp's height, never goes above the ceiling, and stays out of
 * the programs whose clamp frame cannot be shown to be right.
 *
 * "It worked" is judged by the pre-flight linter (`lintGCode`), not by the lift's
 * own opinion: they share one hit-finder, but the linter reads the finished text.
 */
import { describe, expect, test } from "vitest";
import { generateFlipPrograms } from "../src/cam/flip";
import { fixtureHits, inflateFixtures, LIFT_MARGIN, planClampLift } from "../src/cam/fixtureLift";
import { emittedFixtures } from "../src/cam/fixtures";
import { generateGCode, lineNumbersAt } from "../src/cam/gcode";
import { estimateGCodeTime } from "../src/cam/timeEstimate";
import { buildLintContext, lintGCode, type LintFinding } from "../src/cam/lint";
import { parseMoves } from "../src/cam/moveStream";
import type { CAMOperation } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { CircleEntity, RectEntity } from "../src/model/entities";

const CEILING = 30;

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

function drillOp(
  id: string,
  entityIds: string[],
  safeZ = 5,
  extra: Partial<CAMOperation> = {},
): CAMOperation {
  return {
    id,
    name: `drill ${id}`,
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
    ...extra,
  };
}

function profileOp(id: string, entityIds: string[]): CAMOperation {
  return {
    id,
    name: `cut ${id}`,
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

/**
 * Two holes either side of a clamp bar: the rapid between them flies over the bar
 * at the retract height. Plus a second toolpath whose holes are nowhere near it.
 */
function nearAndFar(clampHeight: number | undefined, safeZ = 5): CADDocument {
  const doc = new CADDocument({ width: 200, height: 150 });
  const h1 = doc.add(new CircleEntity({ x: 30, y: 75 }, 2));
  const h2 = doc.add(new CircleEntity({ x: 170, y: 75 }, 2));
  const f1 = doc.add(new CircleEntity({ x: 30, y: 20 }, 2));
  const f2 = doc.add(new CircleEntity({ x: 60, y: 20 }, 2));
  withClamp(doc, [90, 60, 110, 90], clampHeight);
  doc.operations = [drillOp("near", [h1.id, h2.id], safeZ), drillOp("far", [f1.id, f2.id], safeZ)];
  return doc;
}

const gen = (doc: CADDocument, clampCeiling: number | null | undefined, extra = {}) =>
  generateGCode(doc.operations, doc, { clampCeiling, ...extra });

const collisions = (doc: CADDocument, program: string, clampCeiling?: number | null) =>
  lintGCode(program, buildLintContext(doc, { clampCeiling })).filter(
    (f) => f.code === "fixture-collision",
  );

/** The lines a toolpath contributed, from its "; --- … ---" header to the next one. */
function block(program: string, name: string): string[] {
  const lines = program.split("\n");
  const at = lines.findIndex((l) => l.startsWith("; ---") && l.includes(`"${name}"`));
  expect(at, `no block for ${name}`).toBeGreaterThanOrEqual(0);
  let end = lines.findIndex((l, i) => i > at && l.startsWith("; ---"));
  if (end < 0) end = lines.length;
  return lines.slice(at, end);
}

const motion = (program: string) =>
  program.split("\n").filter((l) => /^G[123]\b/.test(l));

describe("it does nothing unless the owner gave a ceiling", () => {
  test("no ceiling: the program is exactly what it always was, and lint still objects", () => {
    const doc = nearAndFar(10);
    const off = gen(doc, null);
    expect(gen(doc, undefined)).toBe(off);
    expect(off).not.toMatch(/retract raised/);
    // Positive control: this scenario really does collide, so "nothing happened"
    // below is the missing ceiling and not a scenario with nothing to lift.
    const found = collisions(doc, off);
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe("error");
    expect(found[0].params?.rapids).toBeGreaterThan(0);
  });

  test("a ceiling with no clamps changes nothing", () => {
    const doc = nearAndFar(10);
    doc.layers = doc.layers.filter((l) => l.id !== "clamps");
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
  });
});

describe("with a ceiling, travel that would hit a clamp is lifted over it", () => {
  test("the linter no longer finds a collision, and the retract is clamp top + margin", () => {
    const doc = nearAndFar(10);
    const lifted = gen(doc, CEILING);
    expect(collisions(doc, lifted, CEILING)).toEqual([]);
    // Clamp 10 above the stock + the margin. Exact, not "somewhere higher".
    const want = 10 + LIFT_MARGIN;
    expect(block(lifted, "drill near").join("\n")).toMatch(new RegExp(`^G0 Z${want}$`, "m"));
    // ...and the old retract is gone from that toolpath altogether, not mixed in.
    expect(block(lifted, "drill near").join("\n")).not.toMatch(/^G0 Z5$/m);
  });

  test("the program says it did it, and names the limit it stayed under", () => {
    const lifted = gen(nearAndFar(10), CEILING);
    expect(lifted).toMatch(
      /; NOTE: retract raised from 5mm to 12mm above the stock for "drill near" to clear a clamp \(your highest safe retract: 30mm\)/,
    );
  });

  test("a toolpath that never goes near the clamp is untouched, byte for byte", () => {
    const doc = nearAndFar(10);
    const off = gen(doc, null);
    const lifted = gen(doc, CEILING);
    expect(block(lifted, "drill far")).toEqual(block(off, "drill far"));
    expect(lifted).not.toMatch(/for "drill far"/);
    // Positive control: the near one DID change, so the equality above is meaningful.
    expect(block(lifted, "drill near")).not.toEqual(block(off, "drill near"));
  });

  test("the ONLY lines that change are the retract heights (and the note saying so)", () => {
    // Stated this precisely because the looser claim — "no cutting move changes" — is
    // true of the move TEXT and false of the move: a single-peck drill plunges
    // `G1 Z-5` straight from its retract height, so a higher retract means that
    // plunge starts higher and, at plunge speed, takes longer. The program's lines are
    // the same; where they start from is not. Pin the text diff exactly, and the cost
    // separately (below), rather than let one sentence hide the other.
    const doc = nearAndFar(10);
    const off = gen(doc, null).split("\n");
    const on = gen(doc, CEILING).split("\n");
    const noNote = on.filter((l) => !l.startsWith("; NOTE: retract raised"));
    // The estimate line is derived from the very thing that changes, so it is allowed to.
    const body = (ls: string[]) => ls.filter((l) => !l.startsWith("; Estimated run time"));
    expect(body(noNote)).toHaveLength(body(off).length);
    const changed = body(noNote).filter((l, i) => l !== body(off)[i]);
    expect(changed.length).toBeGreaterThan(0);
    for (const l of changed) expect(l, "a line other than a retract changed").toMatch(/^G0 Z\d/);
    // Every cutting move keeps its text...
    expect(motion(gen(doc, CEILING))).toEqual(motion(gen(doc, null)));
  });

  test("the cost is real and the estimate counts it: a drill plunges from the higher retract", () => {
    // `G0 Z5 / G0 X Y / G1 Z-5 F300` becomes `G0 Z12 / G0 X Y / G1 Z-5 F300`: the same
    // G1, 7mm further, at 300mm/min. Two holes, so the program takes measurably longer
    // — and must say so rather than quote the unlifted time.
    const doc = nearAndFar(10);
    const off = estimateGCodeTime(gen(doc, null));
    const on = estimateGCodeTime(gen(doc, CEILING));
    // 2 holes x 7mm extra plunge / (300 mm/min = 5 mm/s) = 2.8s of cutting time.
    expect(on.cutSeconds - off.cutSeconds).toBeGreaterThan(2.5);
    expect(on.cutSeconds - off.cutSeconds).toBeLessThan(3.1);
  });

  test("the lift is idempotent: a retract already above the clamp is left alone", () => {
    const doc = nearAndFar(10, 14); // 14 > clamp 10: nothing to clear
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
    expect(gen(doc, CEILING)).not.toMatch(/retract raised/);
  });
});

describe("what it must NOT do", () => {
  test("a ceiling BELOW what the clamp needs: not lifted, and the error says why", () => {
    const doc = nearAndFar(10); // needs 12
    const off = gen(doc, null);
    expect(gen(doc, 10)).toBe(off);
    const f = collisions(doc, gen(doc, 10), 10);
    expect(f).toHaveLength(1);
    // Both numbers, so the owner can see exactly what stopped it.
    expect(f[0].message).toMatch(/retract of 12mm above the stock/);
    expect(f[0].message).toMatch(/highest safe retract is 10mm/);
    expect(f[0].i18nKey).toBe("fixture-collision-rapids-over-ceiling");
  });

  test("a ceiling exactly equal to what is needed is allowed (not off-by-one)", () => {
    const doc = nearAndFar(10);
    expect(collisions(doc, gen(doc, 12), 12)).toEqual([]);
    expect(gen(doc, 12)).toMatch(/^G0 Z12$/m);
  });

  test("a clamp with no height is never lifted over — nothing can be known to clear it", () => {
    const doc = nearAndFar(undefined);
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
    const f = collisions(doc, gen(doc, CEILING), CEILING);
    expect(f).toHaveLength(1);
    expect(f[0].message).toMatch(/no height set/i);
  });

  test("a cut through a clamp is NOT lifted: it still has to cut there, and stays an error", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 }));
    withClamp(doc, [90, 8, 110, 30], 20); // straddles the bottom cut line
    doc.operations = [profileOp("p", [part.id])];
    const lifted = gen(doc, 50);
    // Every cutting move is exactly as it was...
    expect(motion(lifted)).toEqual(motion(gen(doc, null)));
    // ...so the collision the cut causes is still there, and the message says a
    // lift cannot help.
    const f = collisions(doc, lifted, 50);
    expect(f).toHaveLength(1);
    expect(f[0].params?.cuts).toBeGreaterThan(0);
    expect(f[0].message).toMatch(/cannot be lifted clear/i);
  });
});

describe("perturbation: change one input, the lift follows", () => {
  test("a taller clamp raises the retract to match", () => {
    const doc = nearAndFar(20);
    const lifted = gen(doc, CEILING);
    expect(lifted).toMatch(/^G0 Z22$/m);
    expect(collisions(doc, lifted, CEILING)).toEqual([]);
  });

  test("moving the clamp off the path means no lift at all", () => {
    const doc = nearAndFar(10);
    // Positive control, taken BEFORE the move: this clamp is on the path and lifts. An
    // earlier version of this test called translate with the wrong arguments, moved
    // nothing it could name, and passed without proving anything.
    expect(gen(doc, CEILING)).toMatch(/retract raised/);
    const clamp = doc.entities.find((e) => e.layerId === "clamps") as RectEntity;
    clamp.translate({ x: 0, y: -60 }); // y 60..90 -> 0..30, well clear of the y=75 traverse
    const [moved] = emittedFixtures(doc, 0, 0);
    expect(Math.max(...moved.poly.map((p) => p.y))).toBeCloseTo(30, 6); // it really moved
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
    expect(gen(doc, CEILING)).not.toMatch(/retract raised/);
  });

  test("a bed-origin job lifts to the right EMITTED height (stock thickness added)", () => {
    // The lint context speaks emitted Z; the toolpath's safeZ is relative to the stock
    // top. With a bed origin they differ by the stock thickness, which is exactly the
    // conversion a lift could get wrong.
    const doc = nearAndFar(10);
    doc.stockThickness = 8;
    doc.origin.z = "bed";
    const lifted = gen(doc, CEILING);
    expect(lifted).toMatch(/^G0 Z20$/m); // 10 + 2 above the stock top + 8 stock
    expect(lifted).not.toMatch(/^G0 Z12$/m);
    expect(collisions(doc, lifted, CEILING)).toEqual([]);
    // And the note still speaks stock-relative, which is what the owner set.
    expect(lifted).toMatch(/raised from 5mm to 12mm above the stock/);
  });

  test("a pass beside a clamp that only the cutter body would strike is lifted too", () => {
    // Clamp edge at x=90; a ⌀6 bit has a 3mm radius. The tip's path passes 2mm clear
    // of the footprint — the tip misses, the body does not. Lint is tip-only and
    // would stay quiet; the lift must not.
    const doc = new CADDocument({ width: 200, height: 150 });
    const h1 = doc.add(new CircleEntity({ x: 30, y: 57 }, 2)); // 3mm below the clamp's bottom edge (y=60)
    const h2 = doc.add(new CircleEntity({ x: 170, y: 57 }, 2));
    withClamp(doc, [90, 60, 110, 90], 10);
    doc.operations = [drillOp("beside", [h1.id, h2.id])];
    expect(collisions(doc, gen(doc, null)), "lint is tip-only: this is a near miss").toEqual([]);
    expect(gen(doc, CEILING)).toMatch(/^G0 Z12$/m);
  });

  test("a pass well clear of the clamp (beyond the cutter's radius) is left alone", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    const h1 = doc.add(new CircleEntity({ x: 30, y: 50 }, 2)); // 10mm clear
    const h2 = doc.add(new CircleEntity({ x: 170, y: 50 }, 2));
    withClamp(doc, [90, 60, 110, 90], 10);
    doc.operations = [drillOp("clear", [h1.id, h2.id])];
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
  });
});

describe("programs whose clamp frame cannot be shown to be right are not lifted", () => {
  test("side B of a flip is not lifted; side A is", () => {
    const doc = nearAndFar(10);
    const [near] = doc.operations;
    doc.operations = [
      { ...near, id: "top", name: "top", face: "top" },
      { ...near, id: "bot", name: "bot", face: "bottom" },
    ];
    doc.flip = { axis: "h", registration: "none", pinDiameter: 6, pinDepth: 4, pins: [] };
    const on = generateFlipPrograms(doc, { clampCeiling: CEILING });
    const off = generateFlipPrograms(doc, {});
    // Positive control: side A is the unmirrored frame and DOES lift.
    expect(on.sideA).toMatch(/retract raised/);
    expect(on.sideA).not.toBe(off.sideA);
    // Side B is mirrored; nothing says where the clamps stand once the part is turned
    // over, so it is byte-identical to a build with no ceiling at all.
    expect(on.sideB).toBe(off.sideB);
    expect(on.sideB).not.toMatch(/retract raised/);
  });

  test("an inlay's mirrored plug is not lifted; the female pocket is", () => {
    const doc = nearAndFar(10);
    const male = { clampCeiling: CEILING, inlaySide: "male" as const };
    expect(generateGCode(doc.operations, doc, male)).toBe(
      generateGCode(doc.operations, doc, { inlaySide: "male" }),
    );
    // Positive control: the same program, female, does lift.
    expect(
      generateGCode(doc.operations, doc, { clampCeiling: CEILING, inlaySide: "female" }),
    ).toMatch(/retract raised/);
  });

  test("a rotary job is not lifted (there is no flat work plane to stand a clamp on)", () => {
    const doc = nearAndFar(10);
    expect(gen(doc, CEILING)).toMatch(/retract raised/); // positive control: flat does
    doc.machineKind = "mill-rotary";
    doc.rotary = { axisWord: "A", diameter: 100, wrapAxis: "y" };
    expect(gen(doc, CEILING)).toBe(gen(doc, null));
  });

  test("a laser job is not lifted: a beam has no Z to collide", () => {
    const doc = new CADDocument({ width: 200, height: 150 });
    doc.machineKind = "laser";
    const part = doc.add(new RectEntity({ x: 20, y: 20 }, { x: 180, y: 130 }));
    withClamp(doc, [90, 8, 110, 30], 20);
    doc.operations = [{ ...profileOp("p", [part.id]), laserPower: 80 }];
    expect(gen(doc, 50)).toBe(gen(doc, null));
    expect(emittedFixtures(doc, 0, 0)).toEqual([]);
  });
});

describe("the hit-finder and the planner, directly", () => {
  // A 20x20 clamp at (40..60, 40..60). `zTop` 0, so `height` is the clamp's top Z.
  const clamp = (height: number) => ({
    poly: [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 60 },
      { x: 40, y: 60 },
    ],
    height,
  });
  const moves = (text: string) => parseMoves(text, 0);

  test("a move crossing two clamps reports the TALLEST, not the first one it meets", () => {
    const short = clamp(5);
    const tall = { ...clamp(15), poly: clamp(15).poly.map((p) => ({ x: p.x + 5, y: p.y })) };
    const hits = fixtureHits(moves("G0 Z2\nG0 X0 Y50\nG0 X100 Y50"), [short, tall], 0);
    // Only the long leg along y=50 reaches either clamp (the first leg runs up x=0),
    // and that ONE move crosses both.
    expect(hits).toHaveLength(1);
    expect(hits[0].height).toBe(15);
    // Order must not matter either way.
    expect(fixtureHits(moves("G0 Z2\nG0 X0 Y50\nG0 X100 Y50"), [tall, short], 0)[0].height).toBe(15);
  });

  test("a clamp of unknown height is flagged, never given a number", () => {
    const [h] = fixtureHits(moves("G0 Z2\nG0 X0 Y50\nG0 X100 Y50"), [clamp(Number.POSITIVE_INFINITY)], 0);
    expect(h.unknown).toBe(true);
    expect(h.height).toBe(Number.NEGATIVE_INFINITY);
  });

  test("only a rapid AT the toolpath's retract height is raised; a low hop is not", () => {
    const base = {
      fixtures: [clamp(12)],
      zTop: 0,
      opStartLines: [1],
      opSafeZ: [5],
      ceiling: 30,
    };
    // Travelling at Z5 = the retract: raising the retract moves it.
    const atRetract = planClampLift({ ...base, moves: moves("G0 Z5\nG0 X0 Y50\nG0 X100 Y50") });
    expect([...atRetract.raised]).toEqual([[0, 14]]);
    // Travelling at Z2 (a low hop between rings): the retract does not govern it, so
    // raising the retract would not fix it — and claiming it had would be false.
    const lowHop = planClampLift({ ...base, moves: moves("G0 Z2\nG0 X0 Y50\nG0 X100 Y50") });
    expect(lowHop.raised.size).toBe(0);
    expect(lowHop.refused.size).toBe(0);
  });

  test("a FEED move at the retract height is not lifted: a cut stays a cut", () => {
    // Even sitting exactly at the retract height, a G1 is a cutting-class move: the
    // lift acts on travel only, and lint reports it as a cut that cannot be lifted.
    const r = planClampLift({
      fixtures: [clamp(12)],
      zTop: 0,
      opStartLines: [1],
      opSafeZ: [5],
      ceiling: 30,
      moves: moves("G0 Z5\nG1 X0 Y50 F500\nG1 X100 Y50"),
    });
    expect(r.raised.size).toBe(0);
    expect(r.refused.size).toBe(0);
  });

  test("crossing a known clamp and an UNKNOWN one together is never lifted", () => {
    // Raising over the 12mm one would leave the other — whose height nobody set —
    // exactly as it was, while the note claimed the collision was cleared.
    const unknown = {
      poly: clamp(1).poly.map((p) => ({ x: p.x + 30, y: p.y })),
      height: Number.POSITIVE_INFINITY,
    };
    const input = {
      zTop: 0,
      opStartLines: [1],
      opSafeZ: [5],
      ceiling: 30,
      moves: moves("G0 Z5\nG0 X0 Y50\nG0 X100 Y50"),
    };
    expect(planClampLift({ ...input, fixtures: [clamp(12), unknown] }).raised.size).toBe(0);
    // Positive control: without the unknown clamp the same move IS lifted.
    expect(planClampLift({ ...input, fixtures: [clamp(12)] }).raised.size).toBe(1);
  });

  test("line numbers count an entry that itself holds a newline", () => {
    // Entries are normally one line each, but a toolpath that pushed a multi-line
    // string would otherwise shift every later toolpath's lines by that many.
    expect(lineNumbersAt(["a", "b\nc", "d", "e"], [0, 1, 2, 3])).toEqual([1, 2, 4, 5]);
  });

  test("a hit before the first toolpath (header, custom start) belongs to no toolpath", () => {
    const r = planClampLift({
      fixtures: [clamp(12)],
      zTop: 0,
      opStartLines: [10],
      opSafeZ: [5],
      ceiling: 30,
      moves: moves("G0 Z5\nG0 X0 Y50\nG0 X100 Y50"), // lines 1-3, op starts at 10
    });
    expect(r.raised.size).toBe(0);
  });

  test("each hit is attributed to the toolpath that owns its line", () => {
    const r = planClampLift({
      fixtures: [clamp(12)],
      zTop: 0,
      opStartLines: [1, 4],
      opSafeZ: [5, 5],
      ceiling: 30,
      moves: moves("G0 Z5\nG0 X0 Y10\nG0 X100 Y10\nG0 Z5\nG0 X0 Y50\nG0 X100 Y50"),
    });
    expect([...r.raised.keys()]).toEqual([1]); // only the second toolpath crosses the clamp
  });

  test("inflating a footprint grows it by the radius, whichever way it is wound", () => {
    const cw = { ...clamp(10), poly: [...clamp(10).poly].reverse() };
    for (const f of [clamp(10), cw]) {
      const [g] = inflateFixtures([f], 3);
      const xs = g.poly.map((p) => p.x);
      expect(Math.min(...xs)).toBeCloseTo(37, 6);
      expect(Math.max(...xs)).toBeCloseTo(63, 6);
      expect(g.height).toBe(10);
    }
  });
});

describe("the linter's own figure is now the tallest clamp", () => {
  test("a move over a 5mm clamp then a 15mm one reports the 15, in either order", () => {
    // It used to stop at the first clamp it met, so the order in which the clamps
    // happened to be listed decided whether the operator was told 5 or 15.
    const g = ["G21", "G90", "G0 Z2", "G0 X0 Y50", "G0 X100 Y50", "M30"].join("\n");
    const ctx = (fixtures: ReturnType<typeof clamp>[]) => ({
      bounds: { xMin: -1e5, xMax: 1e5, yMin: -1e5, yMax: 1e5 },
      zTop: 0,
      zBottom: -20,
      machineKind: "mill" as const,
      fixtures,
    });
    const clamp = (x0: number, height: number) => ({
      poly: [
        { x: x0, y: 40 },
        { x: x0 + 10, y: 40 },
        { x: x0 + 10, y: 60 },
        { x: x0, y: 60 },
      ],
      height,
    });
    const msg = (f: ReturnType<typeof clamp>[]): string =>
      (lintGCode(g, ctx(f)).find((x: LintFinding) => x.code === "fixture-collision")?.message ?? "");
    expect(msg([clamp(20, 5), clamp(60, 15)])).toMatch(/Z ≥ 15(\.0+)?mm/);
    expect(msg([clamp(60, 15), clamp(20, 5)])).toMatch(/Z ≥ 15(\.0+)?mm/);
  });

  test("separate moves over clamps of different heights report the tallest overall", () => {
    // One leg crosses only the 5mm clamp, a later leg only the 15mm one. The figure
    // the operator must clear is the highest anything struck, not the first thing.
    const g = ["G21", "G90", "G0 Z2", "G0 X0 Y50", "G0 X60 Y50", "G0 X100 Y50", "M30"].join("\n");
    const clamp = (x0: number, height: number) => ({
      poly: [
        { x: x0, y: 40 },
        { x: x0 + 10, y: 40 },
        { x: x0 + 10, y: 60 },
        { x: x0, y: 60 },
      ],
      height,
    });
    const ctx = {
      bounds: { xMin: -1e5, xMax: 1e5, yMin: -1e5, yMax: 1e5 },
      zTop: 0,
      zBottom: -20,
      machineKind: "mill" as const,
      fixtures: [clamp(20, 5), clamp(70, 15)],
    };
    const f = lintGCode(g, ctx).find((x: LintFinding) => x.code === "fixture-collision");
    expect(f?.params?.rapids).toBe(2); // two separate moves — the premise of this test
    expect(f?.message).toMatch(/Z ≥ 15(\.0+)?mm/);
  });
});
