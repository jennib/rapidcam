import { describe, expect, it } from "vitest";
import { distanceToSee } from "../src/cam/webglPreview";

/**
 * The whole stock shows when the 3D view opens. The camera stood back by the size of the
 * stock alone, so in a view higher than it is wide (beside the drawing, where it opens)
 * both ends of it were out of sight.
 */
const YAW = Math.PI / 4;
const PITCH = Math.atan(1 / Math.sqrt(2));

/** How far out a block's corners come, as a part of half the view: over 1 is out of sight. */
function reach(size: [number, number, number], dist: number, aspect: number): number {
  const eye = [Math.cos(PITCH) * Math.sin(YAW), Math.sin(PITCH), Math.cos(PITCH) * Math.cos(YAW)];
  const right = [Math.cos(YAW), 0, -Math.sin(YAW)];
  const up = [
    eye[1] * right[2] - eye[2] * right[1],
    eye[2] * right[0] - eye[0] * right[2],
    eye[0] * right[1] - eye[1] * right[0],
  ];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let out = 0;
  for (let i = 0; i < 8; i++) {
    const c = size.map((s, k) => ((i >> k) & 1 ? s / 2 : -s / 2));
    const half = (dist - dot(c, eye)) * Math.tan(0.3);
    out = Math.max(out, Math.abs(dot(c, right)) / (half * aspect), Math.abs(dot(c, up)) / half);
  }
  return out;
}

describe("the distance the 3D view stands back", () => {
  it.each([
    [300, 10, 150],
    [2440, 18, 1220],
    [100, 40, 600],
    [50, 50, 50],
  ] as const)("shows all of a %d × %d × %d block, and fills the view with it", (w, t, h) => {
    const size: [number, number, number] = [w, t, h];
    for (const aspect of [0.5, 0.71, 1, 1.8]) {
      const r = reach(size, distanceToSee(size, YAW, PITCH, aspect), aspect);
      expect(r).toBeLessThan(1.0001);
      expect(r).toBeGreaterThan(0.9);
    }
  });

  it("is what the old distance fell short of, beside the drawing", () => {
    expect(reach([300, 10, 150], 1.4 * Math.hypot(300, 10, 150), 0.71)).toBeGreaterThan(1.2);
  });
});
