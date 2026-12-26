/**
 * The finishing lap round a pocket's islands.
 *
 * It ran a tool radius off each island wherever that took it. An island closer to
 * the pocket's wall than the bit is wide sent it through the wall: 3 mm of the part,
 * at the full depth of the cut, with a 3 mm gap and a 6 mm bit. The 3D view, which
 * keeps the lap where the cutter fits, showed the wall whole. A toolpath with two
 * pockets also took the lap round each pocket's islands in the other pocket's turn,
 * before anything round them was cleared.
 */
import { describe, expect, it } from "vitest";
import { checkProgram, summarize } from "../src/cam/drawingCheck";
import { generateGCode } from "../src/cam/gcode";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { CADDocument } from "../src/model/document";
import { type Entity, RectEntity } from "../src/model/entities";

const R = 3;
const STEP = 2;
const box = (x0: number, y0: number, x1: number, y1: number) =>
  new RectEntity({ x: x0, y: y0 }, { x: x1, y: y1 });

function pocket(outer: Entity[], islands: Entity[], extra: Partial<CAMOperation>): CADDocument {
  const doc = new CADDocument({ width: 400, height: 200 }, "mm");
  doc.stockThickness = 12;
  const op = {
    ...DEFAULTS,
    id: "op",
    name: "P",
    type: "pocket",
    side: "inside",
    diameter: 2 * R,
    depth: -6,
  };
  const entityIds = outer.map((e) => doc.add(e).id);
  const islandIds = islands.map((e) => doc.add(e).id);
  doc.operations.push({
    ...op,
    stepdown: STEP,
    toolNumber: 1,
    entityIds,
    islandIds,
    ...extra,
  } as CAMOperation);
  return doc;
}

/** Every feed move at depth, walked in half-millimetre steps. */
function centres(doc: CADDocument): { x: number; y: number; z: number }[] {
  let [x, y, z] = [0, 0, 9];
  const out: { x: number; y: number; z: number }[] = [];
  for (const line of generateGCode(doc.operations, doc, {}).split("\n")) {
    const code = line.replace(/;.*/, "");
    const word = (c: string, was: number) =>
      Number(new RegExp(`${c}(-?[\\d.]+)`).exec(code)?.[1] ?? was);
    const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
    if (/^G[123]\b/.test(code) && nz < 0) {
      const steps = Math.max(1, Math.ceil(Math.hypot(nx - x, ny - y) * 2));
      for (let i = 1; i <= steps; i++)
        out.push({ x: x + ((nx - x) * i) / steps, y: y + ((ny - y) * i) / steps, z: nz });
    }
    [x, y, z] = [nx, ny, nz];
  }
  return out;
}

/** How far the cutter's edge goes past the walls of a pocket, or into its island. */
function gouge(doc: CADDocument): number {
  const [outer, island] = doc.entities
    .filter((e): e is RectEntity => e instanceof RectEntity)
    .map((e) => e.bounds());
  let worst = 0;
  for (const p of centres(doc)) {
    const inside = Math.min(
      p.x - outer.min.x,
      outer.max.x - p.x,
      p.y - outer.min.y,
      outer.max.y - p.y,
    );
    const dx = Math.max(island.min.x - p.x, p.x - island.max.x, 0);
    const dy = Math.max(island.min.y - p.y, p.y - island.max.y, 0);
    worst = Math.max(worst, R - inside, R - Math.hypot(dx, dy));
  }
  return worst;
}

const FINISH = { finishPass: true, finishAllowance: 0.2 };

describe("the finishing lap round a pocket's islands", () => {
  it.each([0, 3, 5, 5.9, 6, 6.2, 8, 20])(
    "stays off the wall of the part with the island %f mm from it",
    (gap) => {
      const make = () => pocket([box(50, 50, 150, 130)], [box(50 + gap, 70, 100, 100)], FINISH);
      expect(centres(make()).length, "control: it cuts").toBeGreaterThan(100);
      expect(gouge(make())).toBeLessThan(0.011);
    },
  );

  it("goes round islands that are close together, and through neither", () => {
    const doc = pocket(
      [box(50, 50, 150, 130)],
      [box(70, 70, 90, 110), box(93, 70, 113, 110)],
      FINISH,
    );
    const between = centres(doc).filter((p) => p.x > 88 && p.x < 95 && p.y > 74 && p.y < 106);
    expect(between).toEqual([]);
    expect(
      centres(doc).some((p) => p.z === -6 && Math.abs(p.x - 67) < 0.01),
      "still finishes the outside",
    ).toBe(true);
  });

  it("does not go round another pocket's island before that pocket is cleared", () => {
    const doc = pocket(
      [box(20, 50, 100, 130), box(200, 50, 300, 130)],
      [box(230, 80, 260, 100)],
      FINISH,
    );
    let floor = 0;
    for (const p of centres(doc)) {
      if (p.x < 210) continue;
      expect(floor - p.z, `down to ${p.z}`).toBeLessThanOrEqual(STEP + 1e-6);
      floor = Math.min(floor, p.z);
    }
    expect(floor).toBe(-6);
  });

  it("relieves the pocket's own corners, and not those the island makes with the wall", () => {
    const relief = { cornerStyle: "dogbone" } as const;
    const doc = pocket([box(50, 50, 150, 130)], [box(53, 70, 100, 100)], relief);
    // The far corner's relief: the cutter goes 0.88 mm past the square path each way.
    expect(centres(doc).some((p) => p.x > 147.5 && p.y > 127.5)).toBe(true);
    expect(centres(doc).filter((p) => p.x < 60 && p.x < 52.99 && p.y > 60 && p.y < 110)).toEqual(
      [],
    );
  });
});

describe("the drawing check", () => {
  it("knows an island marked as one, and passes a pocket cut round it", () => {
    const doc = pocket([box(50, 50, 150, 130)], [box(80, 70, 110, 100)], FINISH);
    expect(summarize(checkProgram(doc, generateGCode(doc.operations, doc, {}))).findings).toEqual(
      [],
    );
  });
});
