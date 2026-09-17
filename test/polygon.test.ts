/**
 * Rectangle-inside-polygon containment, used to decide whether a pattern copy
 * fits within a panel boundary. Getting this wrong the permissive way keeps a
 * motif that pokes out of the panel — geometry that looks right and cuts wrong.
 */

import { describe, expect, it } from "vitest";
import { pointInPolygon, rectInsidePolygon } from "../src/core/polygon";

const SQUARE = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

/**
 * A C opening to the right: solid below y=40 and above y=60, with a notch
 * cut out of x 50..100 between them.
 */
const C_SHAPE = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 40 },
  { x: 50, y: 40 },
  { x: 50, y: 60 },
  { x: 100, y: 60 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

const box = (x0: number, y0: number, x1: number, y1: number) => ({
  min: { x: x0, y: y0 },
  max: { x: x1, y: y1 },
});

describe("rectInsidePolygon", () => {
  it("keeps a rectangle wholly inside", () => {
    expect(rectInsidePolygon(box(10, 10, 40, 40), SQUARE)).toBe(true);
  });

  it("rejects one hanging over an edge", () => {
    expect(rectInsidePolygon(box(80, 10, 120, 40), SQUARE)).toBe(false);
  });

  it("rejects one entirely outside", () => {
    expect(rectInsidePolygon(box(200, 200, 220, 220), SQUARE)).toBe(false);
  });

  it("rejects one that merely touches the boundary line", () => {
    // On the line is not within it: a motif whose edge lies exactly along the
    // panel edge is not safely inside the panel.
    expect(rectInsidePolygon(box(0, 0, 30, 30), SQUARE)).toBe(false);
  });

  // THE case the edge check exists for. All four corners sit in solid material,
  // yet the rectangle spans the notch. A corners-only test says "inside" and the
  // motif is kept, hanging through the gap.
  it("rejects a rectangle spanning a concave notch, though every corner is inside", () => {
    const spanning = box(60, 30, 90, 70);
    const corners = [
      { x: 60, y: 30 },
      { x: 90, y: 30 },
      { x: 90, y: 70 },
      { x: 60, y: 70 },
    ];
    // Positive control: the corners really are all inside, so this test would
    // pass vacuously against a corners-only implementation.
    expect(corners.every((c) => pointInPolygon(c, C_SHAPE))).toBe(true);
    expect(rectInsidePolygon(spanning, C_SHAPE)).toBe(false);
  });

  it("still keeps a rectangle inside the C's solid arm", () => {
    expect(rectInsidePolygon(box(10, 10, 40, 30), C_SHAPE)).toBe(true);
  });

  it("rejects a degenerate boundary rather than treating it as everywhere", () => {
    expect(rectInsidePolygon(box(10, 10, 20, 20), [])).toBe(false);
    expect(
      rectInsidePolygon(box(10, 10, 20, 20), [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    ).toBe(false);
  });
});
