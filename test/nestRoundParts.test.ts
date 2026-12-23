/**
 * Nesting round parts: exact, and without looking at every edge of every circle.
 *
 * A circle reaches the nester as hundreds to thousands of short edges. Checking
 * each point of one part against each edge of the next froze the page for
 * seconds with ten circles, and for minutes with sixty detailed outlines. The
 * work is counted here rather than timed, because a clock on a busy machine
 * says nothing.
 */
import { describe, expect, test } from "vitest";
import { nestItemsOf, scanParts } from "../src/cam/nest/nestDoc";
import { nestParts, verifyNest } from "../src/cam/nest/nestEngine";
import { SlidingRings, slideToGap, slideWork } from "../src/cam/ringGap";
import { distToSegment } from "../src/core/geom";
import type { Vec2 } from "../src/core/vec2";
import { CADDocument } from "../src/model/document";
import { CircleEntity } from "../src/model/entities";

test("ten circles nest without looking at every edge", () => {
  const doc = new CADDocument({ width: 1220, height: 610 });
  for (const [i, r] of [80, 80, 80, 60, 60, 40, 40, 25, 150, 120].entries())
    doc.add(new CircleEntity({ x: 400 * i, y: 0 }, r));
  const items = nestItemsOf(scanParts(doc), doc);
  const points = items.map((it) => it.shape.outer.length);
  expect(items).toHaveLength(10);
  expect(Math.max(...points), "control: circles as finely drawn as the app draws them").toBeGreaterThan(1000);

  slideWork.edges = 0;
  const opts = { sheetW: 1220, sheetH: 610, spacing: 6, margin: 10, rotations: [0, 90, 180, 270] };
  const res = nestParts(items, opts);
  expect(res.placements).toHaveLength(10);
  expect(verifyNest(items, res.placements, opts)).toEqual([]);

  const total = points.reduce((a, n) => a + n, 0);
  expect(slideWork.edges, "control: the slides are being counted").toBeGreaterThan(total / 10);
  // One look at every edge for every point, for a single pair of the larger
  // circles, is already 2.8 million. The whole nest has to come in well under it.
  expect(slideWork.edges).toBeLessThan(1_000_000);
});

/** The distance between two outlines, every point against every edge. */
function apart(a: Vec2[], b: Vec2[]): number {
  let best = Infinity;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ])
    for (const p of from)
      for (let i = 0; i < to.length; i++)
        best = Math.min(best, distToSegment(p, to[i], to[(i + 1) % to.length]));
  return best;
}

const polar = (n: number, radius: (a: number) => number): Vec2[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n + 0.1;
    return { x: radius(a) * Math.cos(a), y: radius(a) * Math.sin(a) };
  });

const SHAPES: Record<string, Vec2[]> = {
  circle: polar(200, () => 40),
  star: polar(160, (a) => 35 + 12 * Math.sin(7 * a)),
  triangle: polar(3, () => 45),
  bar: [
    { x: -60, y: -4 },
    { x: 60, y: -4 },
    { x: 60, y: 4 },
    { x: -60, y: 4 },
  ],
};

describe("a slide stops at first contact, exactly the gap away", () => {
  for (const [a, moving] of Object.entries(SHAPES))
    for (const [b, still] of Object.entries(SHAPES))
      test(`${a} onto ${b}`, () => {
        const gap = 6;
        let stopped = 0;
        for (const axis of ["x", "y"] as const)
          for (const offset of [-75, -48, -20, 0, 13, 37, 61, 90]) {
            const from = axis === "x" ? { x: 180, y: offset } : { x: offset, y: 180 };
            const at = (t: number) =>
              moving.map((p) => ({
                x: p.x + from.x - (axis === "x" ? t : 0),
                y: p.y + from.y - (axis === "y" ? t : 0),
              }));
            const t = slideToGap(new SlidingRings([at(0)]), new SlidingRings([still]), axis, gap, 400);
            // Nowhere on the way was it any nearer, so it stepped over nothing.
            for (let k = 0; k <= 20; k++)
              expect(apart(at((t * k) / 20), still)).toBeGreaterThanOrEqual(gap - 1e-9);
            if (t === 400) continue;
            stopped++;
            expect(apart(at(t), still)).toBeLessThan(gap + 1e-4);
            // The same slide in two goes: rings that have moved are where they say.
            const rings = new SlidingRings([at(0)]);
            rings.at[axis] -= t / 2;
            expect(slideToGap(rings, new SlidingRings([still]), axis, gap, 400)).toBeCloseTo(t / 2, 6);
          }
        expect(stopped, "control: some of them met").toBeGreaterThan(3);
      });
});
