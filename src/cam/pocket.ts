import { pointInPolygon } from "../core/polygon";
import type { Vec2 } from "../core/vec2";
import { distToSeg } from "./tabs";

/**
 * Rasterize a pocket with island keepouts via direct scanline interval subtraction.
 * `outer` is the inset boundary (already shrunk inward by tool radius).
 * `islands` are keepout polygons (each island already expanded outward by tool radius).
 * Winding direction of either polygon does not affect correctness.
 */
export function rasterRowsWithIslands(
  outer: Vec2[],
  islands: Vec2[][],
  stepoverMM: number,
): Vec2[][] {
  if (outer.length < 3 || stepoverMM <= 0) return [];

  let minY = Infinity,
    maxY = -Infinity;
  for (const v of outer) {
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  const ys: number[] = [];
  for (let y = minY + stepoverMM * 0.5; y <= maxY + 1e-9; y += stepoverMM) ys.push(y);
  return rasterRowsAt(outer, islands, ys);
}

/**
 * The scanline engine behind {@link rasterRowsWithIslands}, at rows the caller
 * chooses. A pocket starts half a stepover in because it finishes its walls
 * with a contour lap afterwards; facing a drawn shape wants its first and last
 * rows ON the boundary, so the cutter's edge reaches past it — same intervals,
 * different rows. Direction alternates per row that has anything to cut.
 */
export function rasterRowsAt(outer: Vec2[], islands: Vec2[][], ys: readonly number[]): Vec2[][] {
  if (outer.length < 3) return [];
  const polygons = [outer, ...islands];
  const rows: Vec2[][] = [];
  let ltr = true;

  for (const y of ys) {
    interface Event {
      x: number;
      polyIdx: number;
    }
    const events: Event[] = [];

    for (let pIdx = 0; pIdx < polygons.length; pIdx++) {
      const xs = scanlineXs(y, polygons[pIdx]);
      for (const x of xs) {
        events.push({ x, polyIdx: pIdx });
      }
    }

    if (events.length === 0) {
      ltr = !ltr;
      continue;
    }

    events.sort((a, b) => a.x - b.x);

    const inPoly = new Array<boolean>(polygons.length).fill(false);
    const intervals: [number, number][] = [];
    let activeStart: number | null = null;

    let i = 0;
    while (i < events.length) {
      const xCurr = events[i].x;

      while (i < events.length && Math.abs(events[i].x - xCurr) < 1e-9) {
        const pIdx = events[i].polyIdx;
        inPoly[pIdx] = !inPoly[pIdx];
        i++;
      }

      const inOuter = inPoly[0];
      let islandCount = 0;
      for (let p = 1; p < polygons.length; p++) {
        if (inPoly[p]) islandCount++;
      }

      const shouldMachine = inOuter && islandCount % 2 === 0;

      if (shouldMachine && activeStart === null) {
        activeStart = xCurr;
      } else if (!shouldMachine && activeStart !== null) {
        if (xCurr - activeStart > 1e-6) {
          intervals.push([activeStart, xCurr]);
        }
        activeStart = null;
      }
    }

    if (intervals.length === 0) {
      ltr = !ltr;
      continue;
    }

    const pts: Vec2[] = [];
    if (ltr) {
      for (const [a, b] of intervals) pts.push({ x: a, y }, { x: b, y });
    } else {
      for (let k = intervals.length - 1; k >= 0; k--)
        pts.push({ x: intervals[k][1], y }, { x: intervals[k][0], y });
    }
    rows.push(pts);
    ltr = !ltr;
  }

  return rows;
}

export function rasterRows(verts: Vec2[], stepoverMM: number): Vec2[][] {
  if (verts.length < 3 || stepoverMM <= 0) return [];

  let minY = Infinity,
    maxY = -Infinity;
  for (const v of verts) {
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  const rows: Vec2[][] = [];
  let ltr = true; // left-to-right on even rows

  for (let y = minY + stepoverMM * 0.5; y <= maxY + 1e-9; y += stepoverMM) {
    const xs = scanlineXs(y, verts);
    if (xs.length < 2) {
      ltr = !ltr;
      continue;
    }

    const pts: Vec2[] = [];
    if (ltr) {
      for (let i = 0; i + 1 < xs.length; i += 2) pts.push({ x: xs[i], y }, { x: xs[i + 1], y });
    } else {
      for (let i = xs.length - 2; i >= 0; i -= 2) pts.push({ x: xs[i + 1], y }, { x: xs[i], y });
    }
    rows.push(pts);
    ltr = !ltr;
  }

  return rows;
}

function scanlineXs(y: number, verts: Vec2[]): number[] {
  const xs: number[] = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i],
      b = verts[(i + 1) % n];
    if (a.y <= y !== b.y <= y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
  return xs.sort((a, b) => a - b);
}

/** How far (mm) a straight cut between two rows may stray past a curved wall. */
const LINK_TOL = 0.02;

/**
 * Whether the straight line between two points stays where the cutter's centre may go.
 * `loops` bound that: the wall, and round each island.
 */
export function staysInside(from: Vec2, to: Vec2, loops: readonly Vec2[][]): boolean {
  const allowed = (p: Vec2): boolean =>
    loops.reduce((inside, l) => (pointInPolygon(p, l) ? !inside : inside), false) ||
    loops.some((l) => l.some((_, i) => onWall(p, l, i)));
  const steps = Math.max(2, Math.min(400, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 0.25)));
  for (let k = 1; k < steps; k++) {
    const t = k / steps;
    if (!allowed({ x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) })) return false;
  }
  return true;
}

function onWall(p: Vec2, l: readonly Vec2[], i: number): boolean {
  return distToSeg(p, l[i], l[(i + 1) % l.length]) <= LINK_TOL;
}

/**
 * The way from the end of one row to the start of the next, at depth: the points to go
 * through on the way there, none when the straight line will do, or null when the cutter
 * has to lift. `loops` as for {@link staysInside}.
 *
 * Where a pocket steps in between two rows, the straight line cuts the corner off the
 * part, so the cutter follows the wall. Where the next row is in another arm of the
 * pocket, the wall is a long way round and it lifts.
 */
export function rowLink(from: Vec2, to: Vec2, loops: readonly Vec2[][]): Vec2[] | null {
  if (staysInside(from, to, loops)) return [];
  let best: Vec2[] | null = null;
  let shortest = 2 * Math.hypot(to.x - from.x, to.y - from.y);
  for (const l of loops) {
    const n = l.length;
    const at = l.findIndex((_, i) => onWall(from, l, i));
    const end = l.findIndex((_, i) => onWall(to, l, i));
    if (at < 0 || end < 0) continue;
    const ahead: Vec2[] = [];
    for (let i = at; i !== end; i = (i + 1) % n) ahead.push(l[(i + 1) % n]);
    const back: Vec2[] = [];
    for (let i = at; i !== end; i = (i - 1 + n) % n) back.push(l[i]);
    for (const way of [ahead, back]) {
      const path = [from, ...way, to];
      let length = 0;
      for (let i = 1; i < path.length; i++) length += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      if (length >= shortest) continue;
      shortest = length;
      best = way;
    }
  }
  return best;
}
