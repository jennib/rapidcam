/**
 * The parts of a pocket that are exactly as wide as a bit, with one bit and with two.
 *
 * Run with: npx vitest run test/slotParts.test.ts
 *
 * The walls inset by a radius meet there, so a clearing strategy has no area to go over.
 * Each place that had to know dealt with that in its own way, or not at all: a second pass
 * with the bit chosen to fit a slot cut nothing and said that all was done, an arm of a
 * wider pocket was cut at some angles only, and an L-shaped slot was cut end to end under
 * a warning that it would not be. Now they all ask `pocketParts`.
 */
import { describe, expect, it } from "vitest";
import { pocketParts, slotMoves } from "../src/cam/clearing";
import { generateGCode } from "../src/cam/gcode";
import { checkOpMachinability } from "../src/cam/machinability";
import { slotLaps } from "../src/cam/pocketLap";
import { restArea, restRegions } from "../src/cam/rest";
import { rasterizeStock } from "../src/cam/stockRasterizer";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity, PolylineEntity } from "../src/model/entities";

type Pt = [number, number];
interface Shape {
  outer: Pt[];
  holes?: Pt[][];
  /** Points on the centre line of every part that is as wide as the bit. */
  middle: Pt[];
}

const W = 6;
const box = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const around = (r: number): Pt[] =>
  Array.from({ length: 96 }, (_, i) => [25 + r * Math.cos((i * Math.PI) / 48), 25 + r * Math.sin((i * Math.PI) / 48)]);

const SHAPES: Record<string, Shape> = {
  slot: { outer: box(0, 0, 60, W), middle: [[4, 3], [30, 3], [56, 3]] },
  "L slot": { outer: [[0, 0], [40, 0], [40, W], [W, W], [W, 30], [0, 30]], middle: [[36, 3], [20, 3], [3, 15], [3, 26]] },
  "T slot": {
    outer: [[0, 0], [50, 0], [50, W], [28, W], [28, 30], [22, 30], [22, W], [0, W]],
    middle: [[4, 3], [46, 3], [25, 15], [25, 26]],
  },
  "square ring": { outer: box(0, 0, 40, 40), holes: [box(W, W, 28, 28)], middle: [[20, 3], [37, 20], [20, 37], [3, 20]] },
  "round ring": { outer: around(20), holes: [around(20 - W)], middle: [[42, 25], [25, 42], [8, 25], [25, 8]] },
  "ring with a spoke": {
    outer: box(0, 0, 46, 40),
    holes: [box(W, W, 14, 28), box(26, W, 14, 28)],
    middle: [[13, 3], [43, 20], [23, 10], [23, 20], [23, 30]],
  },
  "wide, with an arm": {
    outer: [[0, 0], [30, 0], [30, 12], [60, 12], [60, 18], [30, 18], [30, 40], [0, 40]],
    middle: [[33, 15], [45, 15], [56, 15]],
  },
  "two wide parts and a way between": {
    outer: [[0, 0], [30, 0], [30, 12], [50, 12], [50, 0], [80, 0], [80, 40], [50, 40], [50, 18], [30, 18], [30, 40], [0, 40]],
    middle: [[33, 15], [40, 15], [47, 15]],
  },
};

const ANGLES = [0, 17, 33, 38, 71, 113];
const STRATEGIES = ["offset", "raster", "adaptive"] as const;

const turned = (deg: number) => ([x, y]: Pt): Vec2 => {
  const a = (deg * Math.PI) / 180;
  return { x: 100 + x * Math.cos(a) - y * Math.sin(a), y: 90 + x * Math.sin(a) + y * Math.cos(a) };
};

const drawn = ({ outer, holes = [] }: Shape, deg: number): { doc: CADDocument; over: Partial<CAMOperation> } => {
  const doc = new CADDocument({ width: 220, height: 220 }, "mm");
  doc.stockThickness = 12;
  const wall = doc.add(new PolylineEntity(outer.map(turned(deg)), true));
  const islands = holes.map((h) => doc.add(new PolylineEntity(h.map(turned(deg)), true)));
  return { doc, over: { entityIds: [wall.id], islandIds: islands.map((i) => i.id) } };
};

const pocket = (over: Partial<CAMOperation>): CAMOperation =>
  ({ ...DEFAULTS, id: "p", name: "P", type: "pocket", toolType: "end-mill", depth: -2, stepdown: 2, stepover: 0.4, ...over }) as CAMOperation;

const post = (doc: CADDocument, op: CAMOperation): string => {
  doc.operations = [op];
  return generateGCode([op], doc) as string;
};

/** The straight and curved cuts at the pocket's floor, as short straight ones. */
const cuts = (code: string): [Vec2, Vec2][] => {
  const out: [Vec2, Vec2][] = [];
  let [x, y, z] = [0, 0, 9];
  for (const line of code.split("\n")) {
    if (!/^G[0-3] /.test(line)) continue;
    const word = (c: string, was: number): number => Number(new RegExp(`${c}(-?[\\d.]+)`).exec(line)?.[1] ?? was);
    const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
    if (z <= -1.999 && nz <= -1.999 && !line.startsWith("G0")) {
      if (/^G1/.test(line)) out.push([{ x, y }, { x: nx, y: ny }]);
      else {
        const [cx, cy] = [x + word("I", 0), y + word("J", 0)];
        const [r, from] = [Math.hypot(x - cx, y - cy), Math.atan2(y - cy, x - cx)];
        let turn = Math.atan2(ny - cy, nx - cx) - from;
        if (line.startsWith("G2")) while (turn >= -1e-9) turn -= 2 * Math.PI;
        else while (turn <= 1e-9) turn += 2 * Math.PI;
        const at = (k: number): Vec2 => ({ x: cx + r * Math.cos(from + (turn * k) / 32), y: cy + r * Math.sin(from + (turn * k) / 32) });
        for (let k = 0; k < 32; k++) out.push([at(k), at(k + 1)]);
      }
    }
    [x, y, z] = [nx, ny, nz];
  }
  return out;
};

const nearest = (all: [Vec2, Vec2][], p: Vec2): number =>
  Math.min(
    ...all.map(([a, b]) => {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
      return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
    }),
  );

const shownCut = (doc: CADDocument, op: CAMOperation, p: Vec2): boolean => {
  const h = rasterizeStock([op], doc);
  const cell = Math.floor((p.y * h.gridH) / h.stockH) * h.gridW + Math.floor((p.x * h.gridW) / h.stockW);
  return h.data[cell] < h.stockT - 1;
};

describe("parts of a pocket as wide as the bit", () => {
  for (const [name, shape] of Object.entries(SHAPES))
    it(`${name}: cut at any angle, shown, and not warned about`, () => {
      for (const pocketStrategy of STRATEGIES)
        for (const deg of ANGLES)
          // The bit alone; and after a bigger one that could not get in.
          for (const restToolDiameter of [undefined, 8, 12]) {
            const { doc, over } = drawn(shape, deg);
            const op = pocket({ ...over, diameter: W, pocketStrategy, restToolDiameter });
            const at = shape.middle.map(turned(deg));
            const all = cuts(post(doc, op));
            const what = { pocketStrategy, deg, restToolDiameter };
            expect({ ...what, missed: at.filter((p) => nearest(all, p) > 0.02).length }).toEqual({ ...what, missed: 0 });
            expect({ ...what, notShown: at.filter((p) => !shownCut(doc, op, p)).length }).toEqual({ ...what, notShown: 0 });
            expect({ ...what, warnings: checkOpMachinability(doc, op).length }).toEqual({ ...what, warnings: 0 });
          }
    });

  it("an arm that is really narrower is not cut, and that is said", () => {
    for (const deg of ANGLES) {
      const arm = 12 + W - 0.05;
      const shape: Shape = { outer: [[0, 0], [30, 0], [30, 12], [60, 12], [60, arm], [30, arm], [30, 40], [0, 40]], middle: [] };
      const { doc, over } = drawn(shape, deg);
      for (const restToolDiameter of [undefined, 12]) {
        const op = pocket({ ...over, diameter: W, restToolDiameter });
        expect(nearest(cuts(post(doc, op)), turned(deg)([50, 15]))).toBeGreaterThan(5);
        expect(shownCut(doc, op, turned(deg)([50, 15]))).toBe(false);
        expect(checkOpMachinability(doc, op).length).toBeGreaterThan(0);
      }
    }
  });

  it("only once: one way along an arm, at each depth", () => {
    for (const deg of ANGLES) {
      const { doc, over } = drawn(SHAPES["wide, with an arm"], deg);
      const code = post(doc, pocket({ ...over, diameter: W, depth: -4, stepdown: 2 }));
      expect(code.split("\n").filter((l) => /^; clearing pass .*exact-fit slot/.test(l))).toHaveLength(2);
      // The strategy itself stays out of it. It got in at some angles, by rounding.
      const strategy = code.slice(0, code.indexOf("; exact-fit slot"));
      expect(nearest(cuts(strategy), turned(deg)([50, 15]))).toBeGreaterThan(5);
    }
  });

  it("only once round a ring, and once across its spoke", () => {
    for (const deg of ANGLES) {
      const moves = (name: string) => {
        const { outer, holes = [] } = SHAPES[name];
        return slotMoves(pocketParts(outer.map(turned(deg)), holes.map((h) => h.map(turned(deg))), W / 2).slots);
      };
      expect([deg, moves("square ring").length, moves("round ring").length]).toEqual([deg, 1, 1]);
      const [ring, spoke, ...more] = moves("ring with a spoke");
      expect([deg, ring.closed, spoke.closed, spoke.loop.length, more.length]).toEqual([deg, undefined, false, 2, 0]);
    }
  });

  it("a sharp corner is no arm, though it is the bit's width somewhere", () => {
    for (const sharp of [5, 10, 20, 40])
      for (const deg of ANGLES) {
        const half = 40 * Math.tan((sharp * Math.PI) / 360);
        const wedge = ([[0, 0], [40, -half], [40, half]] as Pt[]).map(turned(deg));
        expect([sharp, deg, pocketParts(wedge, [], 1.5).slots.length]).toEqual([sharp, deg, 0]);
      }
  });

  it("the finishing pass and the corner relief go there too", () => {
    for (const restToolDiameter of [undefined, 12])
      for (const deg of ANGLES) {
        const { doc, over } = drawn(SHAPES["wide, with an arm"], deg);
        const op = pocket({ ...over, diameter: W, finishPass: true, cornerStyle: "dogbone", restToolDiameter });
        const code = post(doc, op);
        const finish = cuts(code.slice(code.indexOf("; finishing pass")));
        expect([deg, nearest(finish, turned(deg)([50, 15])) < 0.02]).toEqual([deg, true]);
        // Out towards both corners at the arm's end, and nowhere else.
        const laps = slotLaps(SHAPES["wide, with an arm"].outer.map(turned(deg)), [], op).flat();
        const out = laps.filter((p) => Math.abs(across(p, deg) - 15) > 0.1);
        expect([deg, out.length]).toEqual([deg, 2]);
      }
  });
});

/** How far up a shape a turned point is, in the shape's own directions. */
const across = (p: Vec2, deg: number): number => {
  const a = (deg * Math.PI) / 180;
  return -(p.x - 100) * Math.sin(a) + (p.y - 90) * Math.cos(a);
};

describe("a second pass after a slot the bigger bit's own width", () => {
  it("goes to the corners the bigger bit left, not along the slot again", () => {
    for (const deg of ANGLES) {
      const outer = SHAPES.slot.outer.map(turned(deg));
      const left = restRegions(outer, [], W / 2);
      // A round bit leaves (1 - π/4)R² in a square corner, and there are four.
      expect(restArea(left)).toBeCloseTo(4 * (1 - Math.PI / 4) * (W / 2) ** 2, 1);
      // An allowance changes nothing: there is no room to leave one in such a slot.
      expect(restArea(restRegions(outer, [], W / 2, 0.2))).toBeCloseTo(restArea(left), 3);

      const { doc, over } = drawn(SHAPES.slot, deg);
      const all = cuts(post(doc, pocket({ ...over, diameter: 3, restToolDiameter: W })));
      expect([deg, nearest(all, turned(deg)([30, 3])) > 20]).toEqual([deg, true]);
      for (const corner of [[1.5, 1.5], [58.5, 1.5], [58.5, 4.5], [1.5, 4.5]] as Pt[])
        expect([deg, corner, nearest(all, turned(deg)(corner)) < 0.05]).toEqual([deg, corner, true]);
    }
  });

  it("finds nothing left in a ring the bigger bit went round", () => {
    const ring = SHAPES["round ring"];
    expect(restRegions(ring.outer.map(turned(33)), ring.holes!.map((h) => h.map(turned(33))), W / 2)).toEqual([]);
    // Nor does a bit so nearly its size that it fits the ring as well.
    const { doc, over } = drawn(ring, 33);
    const code = post(doc, pocket({ ...over, diameter: W - 0.004, restToolDiameter: W + 0.004 }));
    expect(cuts(code)).toEqual([]);
    expect(code).toContain("nothing to rest machine");
  });

  it("takes a round hole the bigger bit's own size, which that one leaves to a drill", () => {
    const doc = new CADDocument({ width: 60, height: 60 }, "mm");
    doc.stockThickness = 12;
    const hole = doc.add(new CircleEntity({ x: 30, y: 30 }, 4));
    const cut = (over: Partial<CAMOperation>): [boolean, boolean] => {
      const op = pocket({ entityIds: [hole.id], ...over });
      return [cuts(post(doc, op)).length > 0, shownCut(doc, op, { x: 33, y: 30 })];
    };
    expect(cut({ diameter: 8 })).toEqual([false, false]);
    expect(cut({ diameter: 6, restToolDiameter: 8 })).toEqual([true, true]);
    // Control: one the bigger bit does go round has nothing left.
    const wide = doc.add(new CircleEntity({ x: 30, y: 30 }, 4.5));
    expect(cut({ entityIds: [wide.id], diameter: 6, restToolDiameter: 8 })).toEqual([false, false]);
  });
});
