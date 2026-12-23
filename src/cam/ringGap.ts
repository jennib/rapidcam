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
  const du = bu - au;
  const dv = bv - av;
  const l2 = du * du + dv * dv;
  const k = l2 > 0 ? Math.max(0, Math.min(1, ((pu - au) * du + (pv - av) * dv) / l2)) : 0;
  const now = Math.hypot(pu - au - k * du, pv - av - k * dv);
  if (now <= NOISE) return 0;
  const r = Math.min(gap, now - NOISE);
  // Everything within r of the segment is a disc at each end...
  let t = Math.min(toDisc(pu - au, pv - av, r), toDisc(pu - bu, pv - bv, r));
  // ...and the band between them.
  if (l2 > 0) {
    const len = Math.sqrt(l2);
    let nu = -dv / len;
    let h = (pu - au) * nu + ((pv - av) * du) / len;
    if (h < 0) {
      nu = -nu;
      h = -h;
    }
    if (h > r && nu > 0) {
      const s = (h - r) / nu;
      const along = ((pu - s - au) * du + (pv - av) * dv) / l2;
      if (along >= 0 && along <= 1) t = Math.min(t, s);
    }
  }
  return t;
}

/** How far a point at (u, v) from a disc's centre travels toward −u to reach it. */
function toDisc(u: number, v: number, r: number): number {
  if (Math.abs(v) >= r) return Infinity;
  const s = u - Math.sqrt(r * r - v * v);
  return s >= 0 ? s : Infinity;
}

/**
 * A part's points and edges, laid out for sliding along one axis: `u` runs along
 * the slide, `v` across it. A circle is drawn with up to two thousand edges, and
 * a point on another part can only meet the few that lie within the gap of its
 * own `v`. So the edges are filed by `v`, in bins, and the points sorted by `u`.
 */
class Lanes {
  /** Points, by u. */
  readonly pu: Float64Array;
  readonly pv: Float64Array;
  /** Edge ends. */
  private readonly au: Float64Array;
  private readonly av: Float64Array;
  private readonly bu: Float64Array;
  private readonly bv: Float64Array;
  private readonly v0: number;
  private readonly v1: number;
  private readonly u0: number;
  private readonly u1: number;
  private readonly binSize: number;
  /** Bin b holds edges list[start[b]] up to list[start[b + 1]]. */
  private readonly start: Int32Array;
  private readonly list: Int32Array;
  /** The first bin each edge is in. */
  private readonly first: Int32Array;
  /** The least and greatest u of any edge in each bin. */
  private readonly lo: Float64Array;
  private readonly hi: Float64Array;

  constructor(rings: readonly Vec2[][], axis: "x" | "y") {
    const across = axis === "x" ? "y" : "x";
    const points = rings.flat().sort((p, q) => p[axis] - q[axis]);
    this.pu = Float64Array.from(points, (p) => p[axis]);
    this.pv = Float64Array.from(points, (p) => p[across]);
    const edges = [...edgesOf(rings)];
    const n = edges.length;
    this.au = Float64Array.from(edges, (e) => e.a[axis]);
    this.av = Float64Array.from(edges, (e) => e.a[across]);
    this.bu = Float64Array.from(edges, (e) => e.b[axis]);
    this.bv = Float64Array.from(edges, (e) => e.b[across]);
    let v0 = Infinity;
    let v1 = -Infinity;
    let climb = 0;
    for (let e = 0; e < n; e++) {
      v0 = Math.min(v0, this.av[e]);
      v1 = Math.max(v1, this.av[e]);
      climb += Math.abs(this.av[e] - this.bv[e]);
    }
    this.u0 = this.pu[0];
    this.u1 = this.pu[this.pu.length - 1];
    this.v0 = v0;
    this.v1 = v1;
    // As many bins as keep the lists about as long as the edges themselves.
    const bins = climb > 0 ? Math.max(1, Math.min(n, Math.floor((n * (v1 - v0)) / climb))) : 1;
    this.binSize = (v1 - v0) / bins || 1;
    this.start = new Int32Array(bins + 1);
    this.lo = new Float64Array(bins).fill(Infinity);
    this.hi = new Float64Array(bins).fill(-Infinity);
    this.first = new Int32Array(n);
    const last = new Int32Array(n);
    for (let e = 0; e < n; e++) {
      this.first[e] = this.bin(Math.min(this.av[e], this.bv[e]));
      last[e] = this.bin(Math.max(this.av[e], this.bv[e]));
      for (let b = this.first[e]; b <= last[e]; b++) {
        this.start[b + 1]++;
        this.lo[b] = Math.min(this.lo[b], this.au[e], this.bu[e]);
        this.hi[b] = Math.max(this.hi[b], this.au[e], this.bu[e]);
      }
    }
    for (let b = 0; b < bins; b++) this.start[b + 1] += this.start[b];
    this.list = new Int32Array(this.start[bins]);
    const next = this.start.slice();
    for (let e = 0; e < n; e++)
      for (let b = this.first[e]; b <= last[e]; b++) this.list[next[b]++] = e;
  }

  private bin(v: number): number {
    const b = Math.floor((v - this.v0) / this.binSize);
    return Math.max(0, Math.min(this.lo.length - 1, b));
  }

  /**
   * How far `points` can travel before one is `gap` from an edge of this part,
   * at most `best`. (du, dv) is where they are relative to this part. They go
   * toward −u; with `sign` −1 toward +u, worked out as its mirror image.
   */
  stop(points: Lanes, du: number, dv: number, sign: 1 | -1, gap: number, best: number): number {
    const { pu, pv } = points;
    const n = pu.length;
    const reach = gap + SKIN;
    const front = sign === 1 ? this.u1 : -this.u0;
    for (let k = 0; k < n; k++) {
      // The leading point first; once one is too far behind to matter, so are the rest.
      const i = sign === 1 ? k : n - 1 - k;
      const u = sign * (pu[i] + du);
      if (u - front - reach >= best) break;
      const v = pv[i] + dv;
      if (v <= this.v0 - gap || v >= this.v1 + gap) continue;
      const from = this.bin(v - gap);
      const to = this.bin(v + gap);
      for (let b = from; b <= to; b++) {
        const near = sign === 1 ? this.hi[b] : -this.lo[b];
        const far = sign === 1 ? this.lo[b] : -this.hi[b];
        if (u - near - reach >= best || u - far + gap < 0) continue;
        for (let j = this.start[b]; j < this.start[b + 1]; j++) {
          const e = this.list[j];
          if (b > from && this.first[e] < b) continue; // seen in the bin before
          slideWork.edges++;
          const au = sign * this.au[e];
          const bu = sign * this.bu[e];
          if (u - Math.max(au, bu) - reach >= best) continue; // too far off to matter
          if (u - Math.min(au, bu) + gap < 0) continue; // already behind
          const av = this.av[e];
          const bv = this.bv[e];
          if (v - Math.max(av, bv) >= gap || Math.min(av, bv) - v >= gap) continue; // passes by
          best = Math.min(best, Math.max(0, travel(u, v, au, av, bu, bv, gap) - SKIN));
        }
      }
    }
    return best;
  }
}

/** How many edges the slides have looked at. For the test that holds the work
 *  down (test/nestRoundParts.test.ts): a clock on a busy machine cannot. */
export const slideWork = { edges: 0 };

/** Closed rings that slide about whole: filed once, however often they move. */
export class SlidingRings {
  private readonly lanes: { x?: Lanes; y?: Lanes } = {};
  /** How far the rings are from where they were given, mm. */
  readonly at: Vec2 = { x: 0, y: 0 };

  constructor(private readonly rings: readonly Vec2[][]) {}

  along(axis: "x" | "y"): Lanes {
    this.lanes[axis] ??= new Lanes(this.rings, axis);
    return this.lanes[axis];
  }
}

/**
 * How far `moving` can slide toward the start of `axis` before it is `gap` from
 * `still`, at most `limit`. Found from the first contact, not by trying
 * distances, so it neither stops short nor steps over anything in the way.
 */
export function slideToGap(
  moving: SlidingRings,
  still: SlidingRings,
  axis: "x" | "y",
  gap: number,
  limit: number,
): number {
  const across = axis === "x" ? "y" : "x";
  const m = moving.along(axis);
  const s = still.along(axis);
  const du = moving.at[axis] - still.at[axis];
  const dv = moving.at[across] - still.at[across];
  // Its points against the other's edges, then the other's points against its own.
  return m.stop(s, -du, -dv, -1, gap, s.stop(m, du, dv, 1, gap, limit));
}
