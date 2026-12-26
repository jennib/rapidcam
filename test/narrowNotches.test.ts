/**
 * Notches about as wide as the bit.
 *
 * A plain offset loses one exactly the bit's width: its path has no width. A 6 mm
 * slot in a part's edge, profiled with a 6 mm bit, was left solid, and pre-flight,
 * which counts an exact fit as cuttable, said nothing. The cross-lap boards of a
 * joint with no clearance came out as plain rectangles.
 *
 * A notch a little wider is lost by roughing alone when a finishing pass leaves an
 * allowance on the wall. The finishing lap then went through it in solid stock, at
 * the full depth of the cut.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { checkOpMachinability } from "../src/cam/machinability";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { GENERATORS, runGenerator } from "../src/generators";
import { CADDocument } from "../src/model/document";
import { type Entity, PolylineEntity, RectEntity } from "../src/model/entities";

const DEPTH = 12;
const STEP = 2;

/** A 100 x 70 part with a 40 mm deep notch `w` wide in its top edge, or a hole with an arm that size. */
function shape(kind: "part" | "hole", w: number): PolylineEntity {
  const [l, r] = [100 - w / 2, 100 + w / 2];
  const pts =
    kind === "part"
      ? [50, 50, 150, 50, 150, 120, r, 120, r, 80, l, 80, l, 120, 50, 120]
      : [50, 50, 150, 50, 150, 80, r, 80, r, 120, l, 120, l, 80, 50, 80];
  const at: { x: number; y: number }[] = [];
  for (let i = 0; i < pts.length; i += 2) at.push({ x: pts[i], y: pts[i + 1] });
  return new PolylineEntity(at, true);
}

function job(e: Entity, extra: Partial<CAMOperation>): CADDocument {
  const doc = new CADDocument({ width: 300, height: 200 }, "mm");
  doc.stockThickness = DEPTH;
  const { id } = doc.add(e);
  const op = {
    ...DEFAULTS,
    id: "op",
    name: "Cut",
    type: "profile",
    side: "outside",
    entityIds: [id],
  };
  doc.operations.push({
    ...op,
    diameter: 6,
    depth: -DEPTH,
    stepdown: STEP,
    toolNumber: 1,
    ...extra,
  } as CAMOperation);
  return doc;
}

/** The depths the bit feeds at inside a box, in the order it first gets to each. */
function depthsIn(
  doc: CADDocument,
  box: { x0: number; y0: number; x1: number; y1: number },
): number[] {
  let [x, y, z] = [0, 0, 9];
  const seen = new Set<number>();
  for (const line of generateGCode(doc.operations, doc, {}).split("\n")) {
    const code = line.replace(/;.*/, "");
    const word = (c: string, was: number) =>
      Number(new RegExp(`${c}(-?[\\d.]+)`).exec(code)?.[1] ?? was);
    [x, y, z] = [word("X", x), word("Y", y), word("Z", z)];
    if (/^G[123]\b/.test(code) && z < 0 && x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1)
      seen.add(z);
  }
  return [...seen];
}

const NOTCH = { x0: 98, x1: 102, y0: 82, y1: 118 };
const STEPS = [-2, -4, -6, -8, -10, -12];

/** Down to the bottom, and never more than one step-down below what is already cut. */
function expectStepByStep(depths: number[], what: string): void {
  let floor = 0;
  for (const z of depths) {
    expect(floor - z, `${what}: from ${floor} to ${z}`).toBeLessThanOrEqual(STEP + 1e-6);
    floor = Math.min(floor, z);
  }
  expect(floor, `${what}: reaches the bottom`).toBe(-DEPTH);
}

describe("a notch exactly as wide as the bit", () => {
  it.each([
    ["part", "outside"],
    ["hole", "inside"],
  ] as const)("is cut along with the rest of the %s, a step at a time", (kind, side) => {
    for (const w of [6, 6.004, 6.35]) {
      const doc = job(shape(kind, w), { side, diameter: w === 6.004 ? 6 : w });
      expect(depthsIn(doc, NOTCH), `${w} mm`).toEqual(STEPS);
      expect(checkOpMachinability(doc, doc.operations[0]), `${w} mm`).toEqual([]);
    }
  });

  it("is still left, and said to be, when the bit is wider than it", () => {
    const doc = job(shape("part", 5.9), {});
    expect(depthsIn(doc, NOTCH)).toEqual([]);
    expect(checkOpMachinability(doc, doc.operations[0]).map((f) => f.code)).toEqual([
      "unreachable-features",
    ]);
  });

  it("shows as cut in the 3D view", () => {
    const doc = job(shape("part", 6), {});
    const map = rasterizeStock(doc.operations, doc);
    const px = (v: number, size: number, cells: number) => Math.round((v / size) * (cells - 1));
    const at = (x: number, y: number) =>
      map.data[px(y, map.stockH, map.gridH) * map.gridW + px(x, map.stockW, map.gridW)];
    expect(at(80, 100), "control: the part stands").toBeCloseTo(DEPTH);
    expect(at(100, 100), "the notch is cut through").toBeCloseTo(0);
  });

  it("is cut in cross-lap boards with no clearance", () => {
    for (const thickness of [3, 6]) {
      const doc = new CADDocument({ width: 600, height: 400 }, "mm");
      doc.stockThickness = thickness;
      runGenerator(
        doc,
        GENERATORS["cross-lap"],
        { thickness, jointClearance: 0 },
        { createOps: true },
      );
      const b = doc.entities.find((e) => e instanceof PolylineEntity)!.bounds();
      const inside = { x0: b.min.x + 1, y0: b.min.y + 1, x1: b.max.x - 1, y1: b.max.y - 1 };
      expect(depthsIn(doc, inside).at(-1), `${thickness} mm board`).toBe(-thickness);
    }
  });
});

describe("a finishing pass", () => {
  const finish = { finishPass: true, finishAllowance: 0.3 };

  it.each([
    ["profile round a part", "part", { side: "outside" }],
    ["profile in a hole", "hole", { side: "inside" }],
    ["pocket", "hole", { type: "pocket", side: "inside" }],
  ] as const)("never takes a notch at full depth that roughing left: %s", (_what, kind, op) => {
    for (const w of [6, 6.1, 6.3, 6.5, 7]) {
      const doc = job(shape(kind, w), { ...finish, ...op });
      const depths = depthsIn(doc, NOTCH);
      if (op.side === "inside" && "type" in op && w === 6) continue; // Pocket leaves this one, and says so.
      expectStepByStep(depths, `${w} mm`);
    }
  });

  it("cuts a whole hole that has room for the bit and not for the allowance", () => {
    for (const type of ["profile", "pocket"] as const) {
      const doc = job(new RectEntity({ x: 80, y: 80 }, { x: 130, y: 86.3 }), {
        ...finish,
        type,
        side: "inside",
      });
      expectStepByStep(depthsIn(doc, { x0: 80, x1: 130, y0: 80, y1: 86.3 }), type);
    }
  });

  it("still leaves its allowance on a part without such a notch", () => {
    const doc = job(shape("part", 20), finish);
    // The left wall: roughed 3.3 mm away from the edge at x = 50, finished at 3.
    const xs = [...generateGCode(doc.operations, doc, {}).matchAll(/^G1 X(4[\d.]+)/gm)].map((m) =>
      Number(m[1]),
    );
    expect(new Set(xs)).toEqual(new Set([46.7, 47]));
  });
});
