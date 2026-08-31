import { test, expect } from "vitest";
import {
  DIFF_CLOUD_MAX_COUNT,
  DIFF_CLOUD_MAX_PX,
  DIFF_CLOUD_MIN_PX,
  cloudRadiusPx,
  cloudsWorthDrawing,
  needsCloud,
} from "../src/view/diffView";
import type { Bounds } from "../src/model/entities";

/**
 * The revision-cloud rules for Compare With.
 *
 * Each of these was settled by looking at a real frame (see
 * scripts/diff-legibility-probe.e2e.ts and compare-look-probe.e2e.ts), and each
 * would otherwise be defended by nothing but the screenshot that motivated it.
 */

/** A circle of radius `r` mm centred at (x, 0). */
const circle = (x: number, r = 5): Bounds => ({
  min: { x: x - r, y: -r },
  max: { x: x + r, y: r },
});

/** The zoom a whole 170 mm design sits at in a 1400px window. */
const FIT = 7.46;

test("a 0.2 mm move at fit zoom needs a cloud — it is 1.5 px and cannot be seen", () => {
  expect(needsCloud(circle(0), circle(0.2), FIT)).toBe(true);
});

test("a 3 mm move does not — it is 22 px and plainly visible", () => {
  expect(needsCloud(circle(0), circle(3), FIT)).toBe(false);
});

test("a radius change of 2 mm does not", () => {
  expect(needsCloud(circle(0, 5), circle(0, 7), FIT)).toBe(false);
});

test("the same 0.2 mm move stops needing a cloud once you zoom in", () => {
  // 60 px/mm — the zoom at which the probe could read the two outlines apart.
  expect(needsCloud(circle(0), circle(0.2), 60)).toBe(false);
});

test("an addition is judged by its own size: a tiny new hole is easy to miss", () => {
  // 0.2 mm across — 2 px at fit zoom.
  expect(needsCloud(undefined, circle(0, 0.1), FIT)).toBe(true);
  // A 10 mm hole is 105 px and needs no help.
  expect(needsCloud(undefined, circle(0, 5), FIT)).toBe(false);
});

test("cloud radius grows with the entity but stays inside its bounds", () => {
  expect(cloudRadiusPx(circle(0, 0.1), FIT)).toBe(DIFF_CLOUD_MIN_PX);
  expect(cloudRadiusPx(circle(0, 500), FIT)).toBe(DIFF_CLOUD_MAX_PX);
  // A 2 mm hole: big enough to size the cloud, small enough not to hit the cap
  // (a 10 mm one already clamps to the maximum at fit zoom).
  const mid = cloudRadiusPx(circle(0, 1), FIT);
  expect(mid).toBeGreaterThan(DIFF_CLOUD_MIN_PX);
  expect(mid).toBeLessThan(DIFF_CLOUD_MAX_PX);
});

/**
 * The whole-array case. Forty clouds is wallpaper — the geometry disappears
 * inside the scallops — and there is nothing to point at when everything moved.
 */
test("clouds are drawn for a handful and abandoned for a whole array", () => {
  expect(cloudsWorthDrawing(1)).toBe(true);
  expect(cloudsWorthDrawing(DIFF_CLOUD_MAX_COUNT)).toBe(true);
  expect(cloudsWorthDrawing(DIFF_CLOUD_MAX_COUNT + 1)).toBe(false);
  expect(cloudsWorthDrawing(40)).toBe(false);
});

test("no changes means no clouds, not an empty flourish", () => {
  expect(cloudsWorthDrawing(0)).toBe(false);
});
