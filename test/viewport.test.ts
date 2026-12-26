import { describe, expect, it } from "vitest";
import type { Vec2 } from "../src/core/vec2";
import { MIN_PITCH, Viewport } from "../src/view/viewport";

/** The drawing's camera, looking straight down and turned. */
const DOWN = Math.PI / 2;

function view(): Viewport {
  const v = new Viewport();
  v.setSize(1000, 700);
  Object.assign(v, { scale: 4, tx: 100, ty: 600 });
  return v;
}
const near = (a: Vec2, b: Vec2) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};
/** The world point under a place on screen. */
const under = (v: Viewport, s: Vec2) => v.screenToWorld(v.screenToPlane(s));

/** Ways to look at a job: turned either way, as low as it goes, and with the part turned over. */
const TURNS: [string, (v: Viewport) => void][] = [
  ["straight down", () => {}],
  ["turned", (v) => v.turnTo(-0.5, 0.7, { x: 50, y: 40 })],
  ["turned far round", (v) => v.turnTo(2.8, 0.4, { x: 50, y: 40 })],
  ["as low as it goes", (v) => v.turnTo(0.3, 0, { x: 50, y: 40 })],
  ["turned over", (v) => v.turnOver({ axis: "h", at: 60, k: -1 }, { x: 50, y: 40 })],
  [
    "turned over the other way, and turned",
    (v) => {
      v.turnOver({ axis: "v", at: 30, k: -1 }, { x: 50, y: 40 });
      v.turnTo(-0.5, 0.7, { x: 50, y: 40 });
    },
  ],
];

describe("the drawing's camera", () => {
  it.each(TURNS)("%s: a mouse position finds the point that is drawn there", (_, turn) => {
    const v = view();
    turn(v);
    for (const p of [
      { x: 0, y: 0 },
      { x: 120, y: 15 },
      { x: -30, y: 200 },
    ])
      near(under(v, v.worldOnScreen(p)), p);
  });

  it.each(TURNS)("%s: zooming holds what is under the mouse, panning moves it", (_, turn) => {
    const v = view();
    turn(v);
    const mouse = { x: 720, y: 130 };
    const held = under(v, mouse);
    v.zoomAt(mouse, 1.7);
    near(under(v, mouse), held);
    v.panBy(-40, 25);
    near(under(v, { x: 680, y: 155 }), held);
  });

  it("turns about the point it is given", () => {
    const v = view();
    const about = { x: 70, y: 20 };
    const at = v.worldOnScreen(about);
    v.orbit(90, -60, about);
    expect(v.turned).toBe(true);
    near(v.worldOnScreen(about), at);
    v.turnOver({ axis: "h", at: 10, k: -0.4 }, about);
    near(v.worldOnScreen(about), at);
  });

  it("is an ordinary flat drawing again after looking straight down, wherever it was moved", () => {
    const v = view();
    const about = { x: 70, y: 20 };
    v.orbit(90, -60, about);
    v.panBy(33, 44);
    v.zoomAt({ x: 10, y: 10 }, 0.8);
    const at = v.worldOnScreen(about);
    v.lookDown(about);
    expect(v.turned).toBe(false);
    expect(v.slide).toEqual({ x: 0, y: 0 });
    expect(v.planeTransform()).toEqual([1, 0, 0, 1, 0, 0]);
    // Plane and screen are one: what every tool and snap is built on.
    near(v.worldToScreen(about), at);
  });

  it("does not go so low that nothing can be picked, but goes under a bar", () => {
    const v = view();
    v.orbit(0, -10_000, { x: 0, y: 0 });
    expect(v.pitch).toBe(MIN_PITCH);
    v.lowest = -DOWN;
    v.orbit(0, -10_000, { x: 0, y: 0 });
    expect(v.pitch).toBe(-DOWN);
  });

  it("fades what lies on the drawing as it turns, and never shows it mirrored", () => {
    const v = view();
    expect(v.facing).toBe(1);
    v.turnTo(0, DOWN - 0.1, { x: 0, y: 0 });
    expect(v.facing).toBeGreaterThan(0);
    expect(v.facing).toBeLessThan(1);
    v.turnTo(0, 0.7, { x: 0, y: 0 });
    expect(v.facing).toBe(0);
    v.lookDown({ x: 0, y: 0 });
    v.turnOver({ axis: "h", at: 0, k: -1 }, { x: 0, y: 0 });
    expect(v.facing).toBe(0);
  });

  it.each(TURNS)("%s: says at least what is on screen is in view", (_, turn) => {
    const v = view();
    turn(v);
    const b = v.visibleWorldBounds();
    for (const s of [
      { x: 0, y: 0 },
      { x: 1000, y: 700 },
      { x: 500, y: 0 },
      { x: 0, y: 700 },
    ]) {
      const p = under(v, s);
      expect(p.x).toBeGreaterThanOrEqual(b.min.x - 1e-6);
      expect(p.x).toBeLessThanOrEqual(b.max.x + 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(b.min.y - 1e-6);
      expect(p.y).toBeLessThanOrEqual(b.max.y + 1e-6);
    }
  });

  it.each([
    [300, 150, 10],
    [2440, 1220, 18],
    [100, 600, 40],
  ])("fits all of a %d x %d board %d thick, seen from an angle", (w, h, thick) => {
    const v = view();
    v.turnTo(-0.52, 0.73, { x: 0, y: 0 });
    v.fit({ min: { x: 0, y: 0 }, max: { x: w, y: h } }, 40, thick);
    const down = Math.cos(v.pitch) * thick * v.scale; // the underside shows this much lower
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [0, w])
      for (const y of [0, h]) {
        const s = v.worldOnScreen({ x, y });
        xs.push(s.x);
        ys.push(s.y, s.y + down);
      }
    const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    expect(Math.min(l, 1000 - r, t, 700 - b)).toBeCloseTo(40, 3); // it touches the margin
    expect(l + r).toBeCloseTo(1000, 3);
    expect(t + b).toBeCloseTo(700, 3);
  });
});
