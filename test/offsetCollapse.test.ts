/**
 * `offsetPolygons` answers "nothing left" without asking clipper when an inward
 * offset is wider than half the shapes' bounding box. That is only allowed if
 * clipper, asked, would have said the same: a shortcut that dropped a real
 * remainder would silently delete a toolpath. So every case the shortcut takes
 * is checked against clipper itself, over shapes that are not boxes.
 */
import { EndType, inflatePathsD, JoinType } from "clipper2-ts";
import { expect, test } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { collapsesInward, offsetPolygons } from "../src/cam/offset";

/** Deterministic, so a failure names a case that can be re-run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const area = (paths: { x: number; y: number }[][]): number =>
  Math.abs(
    paths.reduce((a, p) => {
      let s = 0;
      for (let i = 0; i < p.length; i++) {
        const q = p[(i + 1) % p.length];
        s += p[i].x * q.y - q.x * p[i].y;
      }
      return a + s / 2;
    }, 0),
  );

/** A star, a circle, a thin sliver or a ring: concave, round and holed shapes. */
function shape(r: () => number): Vec2[][] {
  const cx = r() * 100,
    cy = r() * 100;
  const kind = Math.floor(r() * 4);
  const n = 12 + Math.floor(r() * 60);
  const ring = (rad: (t: number) => number, sx = 1, sy = 1, cw = false): Vec2[] => {
    const pts: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const t = ((cw ? -i : i) / n) * Math.PI * 2;
      pts.push({ x: cx + Math.cos(t) * rad(t) * sx, y: cy + Math.sin(t) * rad(t) * sy });
    }
    return pts;
  };
  const R = 1 + r() * 20;
  if (kind === 0) return [ring((t) => R * (0.5 + 0.5 * Math.abs(Math.cos(3 * t))))];
  if (kind === 1) return [ring(() => R)];
  if (kind === 2) return [ring(() => R, 1, 0.05 + r() * 0.3)];
  return [ring(() => R), ring(() => R * (0.2 + r() * 0.6), 1, 1, true)];
}

function narrowSide(paths: Vec2[][]): number {
  const xs = paths.flat().map((p) => p.x);
  const ys = paths.flat().map((p) => p.y);
  return Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

test("whenever the shortcut answers empty, clipper agrees", () => {
  const r = rng(7);
  let shortcut = 0;
  for (let i = 0; i < 400; i++) {
    const paths = shape(r);
    // Insets from well inside the threshold to well past it.
    const inset = (narrowSide(paths) / 2) * (0.9 + r() * 0.4);
    for (const opts of [{ join: "round", arcTolerance: 0.02 }, {}] as const) {
      const ours = offsetPolygons(paths, -inset, opts);
      const theirs = inflatePathsD(
        paths,
        -inset,
        "join" in opts ? JoinType.Round : JoinType.Miter,
        EndType.Polygon,
        4,
        undefined,
        "arcTolerance" in opts ? opts.arcTolerance : undefined,
      );
      if (!collapsesInward(paths, inset)) continue;
      shortcut++;
      expect(ours).toEqual([]);
      if (area(theirs) > 1e-9) {
        throw new Error(`case ${i}: shortcut emptied an offset clipper keeps (area ${area(theirs)})`);
      }
    }
  }
  // A shortcut that never fired would pass the check above by doing nothing.
  expect(shortcut).toBeGreaterThan(100);
});

test("an inset just inside half the width still offsets", () => {
  const rect = [
    [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 0, y: 10 },
    ],
  ];
  expect(area(offsetPolygons(rect, -4.9))).toBeCloseTo(10.2 * 0.2, 6);
  expect(offsetPolygons(rect, -5.5)).toEqual([]);
});
