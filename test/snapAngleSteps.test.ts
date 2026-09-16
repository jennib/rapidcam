/**
 * `snapAngleSteps` — the Shift-modifier step for a pen handle pull.
 *
 * Pinned against the same drift `orthoSnap` was once caught on: a helper whose
 * name promises a lattice has to deliver exactly that lattice and nothing else.
 */
import { describe, expect, it } from "vitest";
import { snapAngleSteps } from "../src/input/snapping";

describe("snapAngleSteps", () => {
  it("lands only on multiples of the step, across a full sweep", () => {
    const step = Math.PI / 4;
    const origin = { x: 0, y: 0 };
    const buckets = new Set<number>();
    for (let deg = 0; deg < 360; deg += 1) {
      const t = (deg * Math.PI) / 180;
      const r = snapAngleSteps(origin, { x: 100 * Math.cos(t), y: 100 * Math.sin(t) }, step);
      let ang = Math.atan2(r.y, r.x);
      if (ang < 0) ang += Math.PI * 2;
      const bucket = ((Math.round(ang / step) % 8) + 8) % 8;
      buckets.add(bucket);
    }
    expect([...buckets]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("preserves the length of the pull", () => {
    const step = Math.PI / 4;
    const origin = { x: 3, y: 4 };
    const r = snapAngleSteps(origin, { x: 33, y: 44 }, step);
    expect(Math.hypot(r.x - origin.x, r.y - origin.y)).toBeCloseTo(Math.hypot(30, 40), 9);
  });

  it("returns the raw point for a degenerate vector or a bad step", () => {
    const origin = { x: 1, y: 1 };
    expect(snapAngleSteps(origin, origin, Math.PI / 4)).toEqual(origin);
    expect(snapAngleSteps(origin, { x: 5, y: 5 }, 0)).toEqual({ x: 5, y: 5 });
  });
});
