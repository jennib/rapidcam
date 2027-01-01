import { describe, expect, it } from "vitest";
import {
  BANANA_LENGTH,
  BANANA_STRIDE,
  BANANA_THICKNESS,
  bananaBalls,
  bananaMesh,
} from "../src/cam/banana";

/** People will judge sizes by it, so it has to be the size it says it is. */
describe("the banana for scale", () => {
  const mesh = bananaMesh();
  const column = (k: number) =>
    Array.from({ length: mesh.length / BANANA_STRIDE }, (_, i) => mesh[i * BANANA_STRIDE + k]);
  const [x, y, z] = [column(0), column(1), column(2)];
  const size = (v: number[]) => Math.max(...v) - Math.min(...v);

  it("is whole triangles of real numbers", () => {
    expect(mesh.length).toBeGreaterThan(0);
    expect(mesh.length % (3 * BANANA_STRIDE)).toBe(0);
    expect(mesh.every(Number.isFinite)).toBe(true);
  });

  it("is as long and as thick as a real one", () => {
    expect(BANANA_LENGTH).toBe(180); // what the button's tip and the help say
    // Bent, its outside reaches a little past its two ends.
    expect(size(x)).toBeGreaterThanOrEqual(BANANA_LENGTH - 0.5);
    expect(size(x)).toBeLessThan(BANANA_LENGTH + 5);
    expect(size(z)).toBeGreaterThan(BANANA_THICKNESS * 0.95);
    expect(size(z)).toBeLessThanOrEqual(BANANA_THICKNESS + 0.01);
  });

  it("is bent, and lies on the material without going into it", () => {
    expect(size(y)).toBeGreaterThan(BANANA_THICKNESS * 1.3);
    expect(Math.min(...z)).toBeGreaterThanOrEqual(-1e-3);
    expect(Math.min(...z)).toBeLessThan(1.5);
  });

  it("is lit from outside: its normals point away from its middle", () => {
    const nz = column(5);
    const top = z.map((h, i) => [h, nz[i]]).filter(([h]) => h > BANANA_THICKNESS * 0.95);
    const bottom = z.map((h, i) => [h, nz[i]]).filter(([h]) => h < BANANA_THICKNESS * 0.05);
    expect(top.length).toBeGreaterThan(0);
    expect(bottom.length).toBeGreaterThan(0);
    expect(top.every(([, n]) => n > 0.5)).toBe(true);
    expect(bottom.every(([, n]) => n < -0.5)).toBe(true);
  });

  it("has the same outline as its row of balls, from above and from an angle", () => {
    // Where it is taken hold of, and where the drawing makes way for it.
    for (const pitch of [Math.PI / 2, 0.73, 0.2]) {
      const flat = (px: number, py: number, pz: number) => [
        px,
        py * Math.sin(pitch) + pz * Math.cos(pitch),
      ];
      const balls = bananaBalls().map((b) => ({ at: flat(b.x, b.y, b.z), r: b.r }));
      const skin = x.map((_, i) => flat(x[i], y[i], z[i]));
      const outside = skin.map(([u, v]) =>
        Math.min(...balls.map(({ at, r }) => Math.hypot(u - at[0], v - at[1]) - r)),
      );
      expect(Math.max(...outside), "mm the skin is outside them").toBeLessThan(1.5);
      for (const k of [0, 1]) {
        const far = (way: number) =>
          Math.max(...skin.map((q) => way * q[k])) -
          Math.max(...balls.map(({ at, r }) => way * at[k] + r));
        for (const way of [1, -1]) expect(Math.abs(far(way))).toBeLessThan(1.5);
      }
    }
  });
});
