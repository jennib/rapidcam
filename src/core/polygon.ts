/**
 * Polygon containment, in `core/` because both the model and the CAM side need
 * it and neither may depend on the other.
 *
 * `pointInPolygon` lived in `cam/loops.ts` and still exports from there, so its
 * ten CAM callers are untouched — this is its definition, not a second copy.
 */

import type { Vec2 } from "./vec2";

/**
 * An axis-aligned box. Declared structurally rather than importing model's
 * `Bounds`, so core stays the bottom layer and depends on nothing.
 */
export interface Box {
  min: Vec2;
  max: Vec2;
}

/** Even-odd ray-cast point-in-polygon test. */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** True when segments ab and cd properly cross or touch. */
function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const cross = (p: Vec2, q: Vec2, r: Vec2) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
    return true;
  // Collinear touching counts: a motif whose edge lies exactly along the
  // boundary is on the line, not safely within it.
  const onSeg = (p: Vec2, q: Vec2, r: Vec2) =>
    Math.abs(cross(p, q, r)) < 1e-9 &&
    r.x >= Math.min(p.x, q.x) - 1e-9 &&
    r.x <= Math.max(p.x, q.x) + 1e-9 &&
    r.y >= Math.min(p.y, q.y) - 1e-9 &&
    r.y <= Math.max(p.y, q.y) + 1e-9;
  return onSeg(c, d, a) || onSeg(c, d, b) || onSeg(a, b, c) || onSeg(a, b, d);
}

/**
 * True when the axis-aligned rectangle `b` lies wholly inside `poly`.
 *
 * Corners alone are not enough. In a CONCAVE boundary all four corners can sit
 * inside while an edge of the rectangle cuts straight across a notch — and that
 * error runs the unsafe way, keeping a motif that pokes out of the panel. So
 * both conditions are checked: every corner inside, and no boundary edge
 * crossing the rectangle.
 */
export function rectInsidePolygon(b: Box, poly: Vec2[]): boolean {
  if (poly.length < 3) return false;
  const corners: Vec2[] = [
    { x: b.min.x, y: b.min.y },
    { x: b.max.x, y: b.min.y },
    { x: b.max.x, y: b.max.y },
    { x: b.min.x, y: b.max.y },
  ];
  if (!corners.every((c) => pointInPolygon(c, poly))) return false;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    for (let k = 0; k < 4; k++) {
      if (segmentsIntersect(corners[k], corners[(k + 1) % 4], p, q)) return false;
    }
  }
  return true;
}

interface Extent {
  readonly min: Vec2;
  readonly max: Vec2;
}

/**
 * Whether box `b` is a slot cut out through the piece `a` outlines (a T-track's):
 * inside it one way, past both its ends the other, and the smaller of the two.
 * Such a slot belongs to that piece though its corners lie outside it.
 */
export function runsThrough(a: Extent, b: Extent): boolean {
  const within = (k: "x" | "y") => a.min[k] <= b.min[k] + 1e-6 && a.max[k] >= b.max[k] - 1e-6;
  const crosses = (k: "x" | "y") => b.min[k] < a.min[k] && b.max[k] > a.max[k];
  const size = (r: Extent) => (r.max.x - r.min.x) * (r.max.y - r.min.y);
  return ((within("x") && crosses("y")) || (within("y") && crosses("x"))) && size(b) < size(a);
}
