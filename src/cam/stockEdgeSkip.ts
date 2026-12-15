/**
 * "Skip edges on the stock edge" for an outside profile.
 *
 * The job this is for: the board is already cut to the part's width, the origin
 * is on the stock corner and the part sits flush with the edge. An outside
 * profile then runs a whole side of every lap with the cutter entirely in air
 * beside the board, a radius out, touching nothing. With the option on, those
 * stretches are dropped and the lap becomes open runs that start and end with
 * the cutter just clear of the board, so each one plunges in air.
 *
 * WHAT COUNTS AS AIR is decided per point of the toolpath, not per drawn side:
 * the cutter disk there lies outside the stock (its centre at least a radius,
 * less {@link SKIP_TOL}, from the stock rectangle) AND no further out than the
 * path's own offset. The first condition is "cuts nothing". The second is what
 * keeps a part that genuinely HANGS OFF the board from being silently trimmed
 * to fit: its toolpath runs the overhang plus the radius out, past the band,
 * so it is still cut, and pre-flight still reports it as off the stock.
 *
 * Deciding per point is also what shortens the cuts that run up to a skipped
 * side: they stop where the cutter clears the board, not at the drawn corner.
 *
 * The 3-D stock preview needs no counterpart: every skipped stretch only ever
 * touched air, so stamping it or not leaves the same height field. A test pins
 * that, because this file and the rasterizer are otherwise a pair that drifts.
 */

import type { Vec2 } from "../core/vec2";
import { type PathSegment, pathLengths, type TabRegion } from "./tabs";

/** The stock rectangle in canvas coordinates (the frame toolpaths are built in). */
export interface StockRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * How much the cutter may still overlap the board and count as "in air" (mm).
 * Above the offset engine's rounding, far below anything that leaves a mark.
 */
export const SKIP_TOL = 0.01;

/** A piece of a lap, tagged with whether it rides a tab and whether it is skipped. */
export interface LapPiece extends PathSegment {
  air: boolean;
}

/** Distance from `p` to the rectangle (0 inside it). */
export function distToStock(p: Vec2, r: StockRect): number {
  const dx = Math.max(r.x0 - p.x, 0, p.x - r.x1);
  const dy = Math.max(r.y0 - p.y, 0, p.y - r.y1);
  return Math.hypot(dx, dy);
}

/**
 * Split one closed lap into the runs to cut.
 *
 * `toolR` is the cutter radius; `offset` how far this lap sits from the drawn
 * shape (radius plus any finish allowance). `tabRegions` are the arc-length spans
 * to ride over at tab height, as `placeTabRegions` gives them for this same
 * `path`; a tab that lands in a skipped stretch is dropped with it, since it
 * would bridge nothing. `minLen` is the shortest stretch worth a retract and a
 * re-plunge: shorter air is cut straight through.
 *
 * Returns null when nothing is skipped (cut the closed lap as usual), [] when
 * the whole lap is in air, and otherwise the runs in cut order, each starting
 * and ending where the cutter clears the board.
 */
export function stockEdgeRuns(
  path: Vec2[],
  rect: StockRect,
  toolR: number,
  offset: number,
  tabRegions: readonly TabRegion[],
  minLen: number,
): LapPiece[][] | null {
  const n = path.length;
  if (n < 3) return null;
  const lo = toolR - SKIP_TOL;
  const hi = offset + SKIP_TOL;
  const isAir = (p: Vec2): boolean => {
    const d = distToStock(p, rect);
    return d >= lo && d <= hi;
  };
  const inTab = (s: number): boolean => tabRegions.some((r) => s >= r.sStart && s <= r.sEnd);
  const cum = pathLengths(path);

  const pieces: LapPiece[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = path[i];
    const p1 = path[(i + 1) % n];
    const s0 = cum[i];
    const L = cum[i + 1] - s0;
    if (L < 1e-9) continue;
    const at = (t: number): Vec2 => ({ x: p0.x + t * (p1.x - p0.x), y: p0.y + t * (p1.y - p0.y) });

    // Where along this edge "air" changes. The distance to a convex rectangle is
    // convex along a line, so each threshold is crossed at most twice; sampling
    // finds the crossings and bisection pins them. A stretch of air narrower than
    // the sample step can be missed, which is harmless: it is cut through.
    const cuts: number[] = [];
    const steps = Math.max(8, Math.ceil(L / 0.25));
    let prevT = 0;
    let prevAir = isAir(p0);
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const a = isAir(at(t));
      if (a !== prevAir) {
        let lo2 = prevT;
        let hi2 = t;
        for (let it = 0; it < 40; it++) {
          const mid = (lo2 + hi2) / 2;
          if (isAir(at(mid)) === prevAir) lo2 = mid;
          else hi2 = mid;
        }
        cuts.push((lo2 + hi2) / 2);
      }
      prevT = t;
      prevAir = a;
    }
    for (const r of tabRegions) {
      for (const s of [r.sStart, r.sEnd]) if (s > s0 && s < s0 + L) cuts.push((s - s0) / L);
    }
    cuts.sort((a, b) => a - b);

    let t0 = 0;
    for (const t1 of [...cuts, 1]) {
      if (t1 - t0 > 1e-9) {
        const a = at(t0);
        const b = at(t1);
        const mid = at((t0 + t1) / 2);
        pieces.push({ p0: a, p1: b, isTab: inTab(s0 + ((t0 + t1) / 2) * L), air: isAir(mid) });
      }
      t0 = t1;
    }
  }
  if (pieces.length === 0) return null;

  // A stretch of air too short to be worth leaving the cut for is cut through.
  // Grouped around the lap's seam, which is not a real break.
  const len = (p: LapPiece) => Math.hypot(p.p1.x - p.p0.x, p.p1.y - p.p0.y);
  const m = pieces.length;
  const firstSolid = pieces.findIndex((p) => !p.air);
  if (firstSolid < 0) return [];
  for (let k = 0; k < m; ) {
    const i = (firstSolid + k) % m;
    if (!pieces[i].air) {
      k++;
      continue;
    }
    const group: number[] = [];
    let total = 0;
    while (k < m && pieces[(firstSolid + k) % m].air) {
      const j = (firstSolid + k) % m;
      group.push(j);
      total += len(pieces[j]);
      k++;
    }
    if (total < minLen) for (const j of group) pieces[j].air = false;
  }
  const firstAir = pieces.findIndex((p) => p.air);
  if (firstAir < 0) return null;

  // Start just after a skipped stretch, so every run begins at an air boundary.
  const runs: LapPiece[][] = [];
  let cur: LapPiece[] = [];
  for (let k = 1; k <= m; k++) {
    const p = pieces[(firstAir + k) % m];
    if (p.air) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push(p);
  }
  if (cur.length) runs.push(cur);
  return runs;
}
