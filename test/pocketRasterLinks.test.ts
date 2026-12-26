/**
 * A pocket cleared in rows (the raster strategy), or with the load held down (adaptive).
 *
 * Each row was joined to the next by a straight cut at depth, as if the wall ran
 * between them. Where a pocket steps in, or parts into two arms, the wall does not, and
 * the cut went through the part. The 3D view draws the rows and not what joins them,
 * so it showed the pocket as drawn. Adaptive clearing went straight from ring to ring
 * in the same way, whatever stood between them.
 */
import { describe, expect, it } from "vitest";
import { generateGCode } from "../src/cam/gcode";
import { type CAMOperation, DEFAULTS } from "../src/cam/types";
import { pointInPolygon } from "../src/core/polygon";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { PolylineEntity } from "../src/model/entities";

const R = 3;
type Pair = [number, number];

function cut(outer: Pair[], islands: Pair[][] = [], extra: Partial<CAMOperation> = {}) {
  const doc = new CADDocument({ width: 250, height: 200 }, "mm");
  doc.stockThickness = 12;
  const add = (ps: Pair[]) =>
    doc.add(
      new PolylineEntity(
        ps.map(([x, y]) => ({ x: x + 30, y: y + 30 })),
        true,
      ),
    ).id;
  const op = {
    ...DEFAULTS,
    id: "op",
    name: "P",
    type: "pocket",
    side: "inside",
    pocketStrategy: "raster",
  };
  const entityIds = [add(outer)];
  const islandIds = islands.map(add);
  doc.operations.push({
    ...op,
    ...{
      diameter: 2 * R,
      depth: -4,
      stepdown: 2,
      stepover: 0.4,
      toolNumber: 1,
      entityIds,
      islandIds,
    },
    ...extra,
  } as CAMOperation);
  const code = generateGCode(doc.operations, doc, {});
  const rings = doc.entities
    .filter((e): e is PolylineEntity => e instanceof PolylineEntity)
    .map((e) => e.outlinePoints());
  return { code, worst: gouge(code, rings[0], rings.slice(1)) };
}

function distToRing(p: Vec2, ring: Vec2[]): number {
  return Math.min(
    ...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(
        0,
        Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)),
      );
      return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
    }),
  );
}

/** The worst disagreement, over every arc, between its radius where it starts and where
 *  it ends. A controller refuses the arc when they differ (GRBL: error 33). */
function arcMismatch(code: string): { arcs: number; worst: number } {
  let [x, y] = [0, 0];
  let [arcs, worst] = [0, 0];
  for (const line of code.split("\n")) {
    const words = line.replace(/;.*/, "");
    const word = (c: string, was: number) =>
      Number(new RegExp(`${c}(-?[\\d.]+)`).exec(words)?.[1] ?? was);
    const [nx, ny] = [word("X", x), word("Y", y)];
    if (/^G[23]\b/.test(words)) {
      const [cx, cy] = [x + word("I", 0), y + word("J", 0)];
      worst = Math.max(worst, Math.abs(Math.hypot(x - cx, y - cy) - Math.hypot(nx - cx, ny - cy)));
      arcs++;
    }
    [x, y] = [nx, ny];
  }
  return { arcs, worst };
}

/** How far the cutter's edge goes past the pocket's wall or into an island, at worst. */
function gouge(code: string, outer: Vec2[], islands: Vec2[][]): number {
  let [x, y, z] = [0, 0, 9];
  let worst = 0;
  for (const line of code.split("\n")) {
    const words = line.replace(/;.*/, "");
    const word = (c: string, was: number) =>
      Number(new RegExp(`${c}(-?[\\d.]+)`).exec(words)?.[1] ?? was);
    const [nx, ny, nz] = [word("X", x), word("Y", y), word("Z", z)];
    if (/^G[123]\b/.test(words) && nz < 0) {
      const [cx, cy] = [x + word("I", 0), y + word("J", 0)];
      const r = Math.hypot(x - cx, y - cy);
      const a0 = Math.atan2(y - cy, x - cx);
      let sweep = Math.atan2(ny - cy, nx - cx) - a0;
      if (words.startsWith("G3") && sweep <= 1e-9) sweep += 2 * Math.PI;
      if (words.startsWith("G2") && sweep >= -1e-9) sweep -= 2 * Math.PI;
      const arc = !words.startsWith("G1");
      const long = arc ? Math.abs(sweep) * r : Math.hypot(nx - x, ny - y);
      const steps = Math.max(1, Math.ceil(long * 2));
      for (let i = 0; i <= steps; i++) {
        const a = a0 + (sweep * i) / steps;
        const p = arc
          ? { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }
          : { x: x + ((nx - x) * i) / steps, y: y + ((ny - y) * i) / steps };
        for (const [ring, inside] of [[outer, true], ...islands.map((r) => [r, false])] as [
          Vec2[],
          boolean,
        ][]) {
          const d = distToRing(p, ring);
          worst = Math.max(worst, R - (pointInPolygon(p, ring) === inside ? d : -d));
        }
      }
    }
    [x, y, z] = [nx, ny, nz];
  }
  return worst;
}

const L: Pair[] = [
  [0, 0],
  [90, 0],
  [90, 30],
  [40, 30],
  [40, 70],
  [0, 70],
];
const U: Pair[] = [
  [0, 0],
  [90, 0],
  [90, 70],
  [60, 70],
  [60, 25],
  [30, 25],
  [30, 50],
  [0, 50],
];
const ARCH: Pair[] = [
  [0, 0],
  [25, 0],
  [25, 45],
  [65, 45],
  [65, 0],
  [90, 0],
  [90, 70],
  [0, 70],
];
const BOX: Pair[] = [
  [0, 0],
  [90, 0],
  [90, 70],
  [0, 70],
];
const flip = (ps: Pair[]) => ps.map(([x, y]): Pair => [90 - x, y]);
const down = (ps: Pair[]) => ps.map(([x, y]): Pair => [x, 70 - y]);
const turn = (ps: Pair[]) => ps.map(([x, y]): Pair => [70 - y, x]);

describe("a pocket cleared in rows", () => {
  it.each([
    ["L", L],
    ["U", U],
    ["arch", ARCH],
  ] as const)("stays inside an %s whichever way round it is", (_n, shape) => {
    for (const way of [
      shape,
      flip(shape),
      down(shape),
      flip(down(shape)),
      turn(shape),
      turn(flip(shape)),
    ])
      for (const stepover of [0.25, 0.4, 0.45, 0.8])
        expect(cut(way, [], { stepover }).worst, JSON.stringify([way, stepover])).toBeLessThan(
          0.03,
        );
  });

  it("stays out of its islands, and off the wall beside them", () => {
    for (const [x, y] of [
      [20, 20],
      [2, 20],
      [40, 1],
      [55, 38],
    ] as Pair[]) {
      const island: Pair[] = [
        [x, y],
        [x + 30, y],
        [x + 30, y + 30],
        [x, y + 30],
      ];
      expect(cut(BOX, [island]).worst, `island at ${x}, ${y}`).toBeLessThan(0.03);
    }
  });

  it("lifts no more than it has to: a step in the wall is followed", () => {
    const { code } = cut(flip(L), [], { depth: -2 });
    // One way in for the rows, one for the wall lap.
    expect(code.match(/^G0 X/gm)).toHaveLength(2);
  });
});

describe("adaptive clearing", () => {
  const adaptive = { pocketStrategy: "adaptive", depth: -2 } as const;

  it.each([
    ["L", L],
    ["U", U],
    ["arch", ARCH],
  ] as const)("stays inside an %s", (_n, shape) => {
    for (const way of [shape, flip(shape), turn(shape)])
      expect(cut(way, [], adaptive).worst, JSON.stringify(way)).toBeLessThan(0.03);
  });

  it("goes round an island, not through it", () => {
    for (const [x, y] of [
      [30, 22],
      [10, 30],
    ]) {
      const island: Pair[] = [
        [x, y],
        [x + 30, y],
        [x + 30, y + 25],
        [x, y + 25],
      ];
      expect(cut(BOX, [island], adaptive).worst, `island at ${x}, ${y}`).toBeLessThan(0.03);
    }
  });

  it("starts every arc where the cutter is", () => {
    for (const shape of [BOX, L, U]) {
      const { arcs, worst } = arcMismatch(cut(shape, [], adaptive).code);
      expect(arcs).toBeGreaterThan(50);
      expect(worst).toBeLessThan(0.005);
    }
  });

  it("does not lift in a plain pocket", () => {
    const lifts = cut(BOX, [], adaptive).code.match(/^G0 X/gm) ?? [];
    expect(lifts.length).toBeLessThan(3);
  });
});
