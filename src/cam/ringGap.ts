/**
 * The gap between two outlines, measured exactly.
 *
 * Growing one outline until it overlaps the other (cam/offset.ts) also gives a
 * gap, but only a near one: the round corners are short chords inside the true
 * arc, the clipper rounds every point to a hundredth, and "overlaps" needs some
 * area before it counts. Where two CORNERS meet, that area grows so slowly that
 * parts 6mm apart read as 6.11mm, and parts placed by it landed at 5.989mm.
 * Outlines here are straight edges, so the real distance is plain arithmetic.
 */

import { distToSegment, segSegIntersect } from "../core/geom";
import type { Vec2 } from "../core/vec2";

interface Edge {
  a: Vec2;
  b: Vec2;
}

function* edgesOf(rings: readonly Vec2[][]): Generator<Edge> {
  for (const r of rings)
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) yield { a: r[j], b: r[i] };
}

function boxOf(rings: readonly Vec2[][]): { x0: number; y0: number; x1: number; y1: number } {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const r of rings)
    for (const p of r) {
      box.x0 = Math.min(box.x0, p.x);
      box.y0 = Math.min(box.y0, p.y);
      box.x1 = Math.max(box.x1, p.x);
      box.y1 = Math.max(box.y1, p.y);
    }
  return box;
}

/** The edges of `rings` that come within `d` of the box round `other`. */
function edgesNear(rings: readonly Vec2[][], other: readonly Vec2[][], d: number): Edge[] {
  const o = boxOf(other);
  return [...edgesOf(rings)].filter(
    ({ a, b }) =>
      Math.min(a.x, b.x) <= o.x1 + d &&
      Math.max(a.x, b.x) >= o.x0 - d &&
      Math.min(a.y, b.y) <= o.y1 + d &&
      Math.max(a.y, b.y) >= o.y0 - d,
  );
}

/**
 * The shortest distance between the edges of two sets of closed rings, or
 * `reach` when that is `reach` or more. 0 when they touch or cross. Distance
 * between EDGES only: an outline wholly inside another is as far from it as its
 * edge is, so a caller that cares asks separately whether one holds the other.
 */
export function ringGap(a: readonly Vec2[][], b: readonly Vec2[][], reach: number): number {
  const ea = edgesNear(a, b, reach);
  const eb = edgesNear(b, a, reach);
  let best = reach;
  for (const p of ea) {
    for (const q of eb) {
      if (
        Math.min(p.a.x, p.b.x) - Math.max(q.a.x, q.b.x) >= best ||
        Math.min(q.a.x, q.b.x) - Math.max(p.a.x, p.b.x) >= best ||
        Math.min(p.a.y, p.b.y) - Math.max(q.a.y, q.b.y) >= best ||
        Math.min(q.a.y, q.b.y) - Math.max(p.a.y, p.b.y) >= best
      )
        continue;
      if (segSegIntersect(p.a, p.b, q.a, q.b)) return 0;
      // Two edges that do not cross are nearest at an end of one of them.
      best = Math.min(
        best,
        distToSegment(p.a, q.a, q.b),
        distToSegment(p.b, q.a, q.b),
        distToSegment(q.a, p.a, p.b),
        distToSegment(q.b, p.a, p.b),
      );
    }
  }
  return best;
}

/** How far short of the gap a slide stops, mm: so that a part resting beside
 *  another can still slide ALONG it without float noise reading as contact. */
const SKIN = 1e-6;
const NOISE = 1e-9;

/**
 * How far a point at (pu, pv) can travel toward −u before it is `gap` from the
 * segment a→b. A point already nearer than that may not get any nearer.
 */
function travel(
  pu: number,
  pv: number,
  au: number,
  av: number,
  bu: number,
  bv: number,
  gap: number,
): number {
  const now = distToSegment({ x: pu, y: pv }, { x: au, y: av }, { x: bu, y: bv });
  if (now <= NOISE) return 0;
  const r = Math.min(gap, now - NOISE);
  let t = Infinity;
  // Everything within r of the segment is a disc at each end...
  for (const [cu, cv] of [
    [au, av],
    [bu, bv],
  ]) {
    const dv = pv - cv;
    if (Math.abs(dv) >= r) continue;
    const s = pu - cu - Math.sqrt(r * r - dv * dv);
    if (s >= 0) t = Math.min(t, s);
  }
  // ...and the band between them.
  const du = bu - au;
  const dv = bv - av;
  const len = Math.hypot(du, dv);
  if (len > 0) {
    let nu = -dv / len;
    let h = (pu - au) * nu + ((pv - av) * du) / len;
    if (h < 0) {
      nu = -nu;
      h = -h;
    }
    if (h > r && nu > 0) {
      const s = (h - r) / nu;
      const along = ((pu - s - au) * du + (pv - av) * dv) / (len * len);
      if (along >= 0 && along <= 1) t = Math.min(t, s);
    }
  }
  return t;
}

/**
 * How far `moving` can slide toward the start of `axis` before it is `gap` from
 * `still`, at most `limit`. Found from the first contact, not by trying
 * distances, so it neither stops short nor steps over anything in the way.
 */
export function slideToGap(
  moving: readonly Vec2[][],
  still: readonly Vec2[][],
  axis: "x" | "y",
  gap: number,
  limit: number,
): number {
  const across = axis === "x" ? "y" : "x";
  let best = limit;
  /** `points` travelling toward −axis at `edges`; `sign` −1 is the same seen from the other side. */
  const sweep = (points: readonly Vec2[][], edges: Edge[], sign: 1 | -1) => {
    for (const ring of points)
      for (const p of ring) {
        const pu = sign * p[axis];
        const pv = p[across];
        for (const { a, b } of edges) {
          const au = sign * a[axis];
          const bu = sign * b[axis];
          const av = a[across];
          const bv = b[across];
          if (pu - Math.max(au, bu) - gap - SKIN >= best) continue; // too far off to matter
          if (pu - Math.min(au, bu) + gap < 0) continue; // already behind
          if (pv - Math.max(av, bv) >= gap || Math.min(av, bv) - pv >= gap) continue; // passes by
          best = Math.min(best, Math.max(0, travel(pu, pv, au, av, bu, bv, gap) - SKIN));
        }
      }
  };
  sweep(moving, [...edgesOf(still)], 1);
  sweep(still, [...edgesOf(moving)], -1);
  return best;
}
