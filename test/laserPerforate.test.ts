import { test, expect } from "vitest";
import { perforateRuns } from "../src/cam/laser/laserPerforate";
import type { Vec2 } from "../src/core/vec2";
import type { PerforateDef } from "../src/cam/types";

// A 10x10 square, perimeter 40, as a plain closed vertex ring.
const SQUARE: Vec2[] = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

function runLength(run: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < run.length; i++) len += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
  return len;
}

test("undefined/disabled/non-positive gapWidth: no perforation applied", () => {
  expect(perforateRuns(SQUARE, undefined)).toBeNull();
  expect(perforateRuns(SQUARE, { enabled: false, count: 2, gapWidth: 2 })).toBeNull();
  expect(perforateRuns(SQUARE, { enabled: true, count: 2, gapWidth: 0 })).toBeNull();
  expect(perforateRuns(SQUARE, { enabled: true, count: 2, gapWidth: -1 })).toBeNull();
});

test("a ring too short to trace returns null", () => {
  const line: Vec2[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
  expect(perforateRuns(line, { enabled: true, count: 1, gapWidth: 1 })).toBeNull();
});

test("a gap at least as long as the whole ring vanishes the cut", () => {
  const perf: PerforateDef = { enabled: true, count: 1, gapWidth: 45 };
  expect(perforateRuns(SQUARE, perf)).toEqual([]);
});

test("a single centered gap leaves one continuous run wrapping the seam", () => {
  // count: 1 always centers the gap mid-perimeter, so the run threads back
  // through vertex 0 — the case the seam-merge exists for.
  const perf: PerforateDef = { enabled: true, count: 1, gapWidth: 5 };
  const runs = perforateRuns(SQUARE, perf)!;
  expect(runs).toHaveLength(1);
  expect(runLength(runs[0])).toBeCloseTo(35, 6); // 40 - 5
});

test("N evenly-spaced gaps leave N runs, and the runs plus gaps span the perimeter", () => {
  const perf: PerforateDef = { enabled: true, count: 3, gapWidth: 2 };
  const runs = perforateRuns(SQUARE, perf)!;
  expect(runs).toHaveLength(3);
  const totalRunLength = runs.reduce((sum, r) => sum + runLength(r), 0);
  expect(totalRunLength).toBeCloseTo(40 - 3 * 2, 6);
});

test("spacing strategy places one gap roughly every `spacing` mm", () => {
  const perf: PerforateDef = { enabled: true, strategy: "spacing", spacing: 10, count: 0, gapWidth: 1 };
  const runs = perforateRuns(SQUARE, perf)!;
  expect(runs).toHaveLength(4); // 40mm / 10mm
});
