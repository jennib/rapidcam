/**
 * The tufting planner: drawn lines and filled shapes in, stitch runs out.
 *
 * A RUN is one stretch with the needle in the cloth: the gun travels to its
 * start with the needle out, turns, goes in, stitches every point in order, and
 * comes back out. Everything here is about cutting the drawing into runs the
 * machine can actually stitch (see `tuftMachine.ts` for which those are), and
 * then putting the runs in an order that wastes little travel.
 *
 * Pure geometry in machine millimetres. The design → machine mapping (mirror,
 * origin) happens before this and the G-code after it, so every rule the
 * machine imposes is checked here, on the coordinates it will receive.
 *
 * ## How a line becomes runs
 *
 * 1. Each segment of the line is asked which way it can be stitched: as
 *    drawn, reversed, either (a level segment, when Y may only go up), or
 *    neither (a direction the gun cannot face at all — reported, not cut).
 * 2. Neighbouring segments stitched the same way form a stretch. A stretch
 *    stitched in reverse is walked from its far end, so a circle comes out as
 *    two halves, each tufted bottom to top.
 * 3. Each stretch is split wherever the gun has to turn and can't do it with
 *    the needle in: every change of stop for a stop gun; a corner sharper than
 *    the lift angle for a gun that turns while it stitches.
 * 4. A closed shape's runs are joined back across the point the drawing
 *    happened to start at, which is not a real corner.
 */

import type { Vec2 } from "../../core/vec2";
import { type Gun, Y_LEVEL_TOLERANCE } from "./tuftMachine";

/** One stretch stitched without lifting. */
export interface TuftRun {
  /** Stitch points in travel order, machine mm. Always at least two. */
  pts: Vec2[];
  /**
   * The gun's A for each segment, degrees: `a[i]` is held while stitching
   * `pts[i]` → `pts[i + 1]`, so `a.length === pts.length - 1`. A stop gun's
   * entries are all the same; a free gun's follow the line.
   */
  a: number[];
}

/** A drawn line, in machine mm. */
export interface TuftPath {
  pts: Vec2[];
  closed: boolean;
}

/** What the planner had to leave out, for the program's notes. */
export interface TuftPlanNotes {
  /** Length of line, mm, running a way the gun cannot face. */
  unreachableMM: number;
}

export function emptyNotes(): TuftPlanNotes {
  return { unreachableMM: 0 };
}

/**
 * Detail below this is dropped before planning, mm. A row of yarn is
 * millimetres wide, so a tenth of one changes nothing you can see — but the
 * DIRECTION of a 0.05 mm wiggle is noise, and a noisy direction is a lift.
 */
export const SIMPLIFY_TOLERANCE = 0.1;

/** Segments shorter than this carry no direction worth acting on, mm. */
const MIN_SEGMENT = 1e-4;

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const len = (v: Vec2): number => Math.hypot(v.x, v.y);
const near = (a: Vec2, b: Vec2, eps = 1e-6): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= eps;

// --- simplification -----------------------------------------------------------

function perpDist(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const l = len(ab);
  if (l < 1e-12) return len(sub(p, a));
  return Math.abs(ab.x * (a.y - p.y) - ab.y * (a.x - p.x)) / l;
}

/** Ramer–Douglas–Peucker on an open polyline; keeps both ends. */
function rdp(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    let worst = -1;
    let worstD = tol;
    for (let k = i + 1; k < j; k++) {
      const d = perpDist(pts[k], pts[i], pts[j]);
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, k) => keep[k] === 1);
}

/**
 * Drop detail finer than `tol` and repeated points. A closed path keeps its
 * first point (the seam the planner rejoins across) and comes back without a
 * repeated closing point.
 */
export function simplifyPath(pts: readonly Vec2[], closed: boolean, tol = SIMPLIFY_TOLERANCE): Vec2[] {
  const dedup: Vec2[] = [];
  for (const p of pts) if (dedup.length === 0 || !near(dedup[dedup.length - 1], p, MIN_SEGMENT)) dedup.push(p);
  if (closed) {
    while (dedup.length > 1 && near(dedup[dedup.length - 1], dedup[0], MIN_SEGMENT)) dedup.pop();
    if (dedup.length < 3) return dedup;
    const ring = rdp([...dedup, dedup[0]], tol);
    ring.pop();
    return ring;
  }
  return rdp(dedup, tol);
}

// --- one line → runs ------------------------------------------------------------

interface Seg {
  a: Vec2;
  b: Vec2;
}

/** +1 stitched as drawn, −1 reversed, 0 not at all; null = either (decided later). */
type Sense = 1 | -1 | 0 | null;

/**
 * Walk segments already in travel order into runs, splitting wherever the gun
 * must lift to turn. Returns null for a segment the gun cannot face at all,
 * which the caller has already excluded.
 */
function walkRuns(travel: Seg[], gun: Gun, notes: TuftPlanNotes): TuftRun[] {
  const runs: TuftRun[] = [];
  let cur: TuftRun | null = null;
  for (const s of travel) {
    const d = sub(s.b, s.a);
    const held = cur ? cur.a[cur.a.length - 1] : null;
    const a = gun.face(d.x, d.y, held);
    if (a === null) {
      // Excluded by the caller's sense check; kept so the walk can never emit a
      // segment the gun cannot face if that check and this one ever disagree.
      notes.unreachableMM += len(d);
      if (cur) runs.push(cur);
      cur = null;
      continue;
    }
    if (cur && held !== null && near(cur.pts[cur.pts.length - 1], s.a) && gun.turnsWhileStitching(held, a)) {
      cur.pts.push(s.b);
      cur.a.push(a);
    } else {
      if (cur) runs.push(cur);
      cur = { pts: [s.a, s.b], a: [a] };
    }
  }
  if (cur) runs.push(cur);
  return runs;
}

/** The runs one drawn line becomes, in the order they lie along it. */
export function pathRuns(path: TuftPath, gun: Gun, notes: TuftPlanNotes): TuftRun[] {
  const pts = simplifyPath(path.pts, path.closed);
  if (pts.length < 2) return [];
  const closed = path.closed && pts.length >= 3;
  const segs: Seg[] = [];
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (len(sub(b, a)) > MIN_SEGMENT) segs.push({ a, b });
  }
  if (segs.length === 0) return [];

  // 1. Which way each segment can go.
  const sense: Sense[] = segs.map((s) => {
    const d = sub(s.b, s.a);
    const f = gun.face(d.x, d.y, null) !== null;
    const r = gun.face(-d.x, -d.y, null) !== null;
    return f && r ? null : f ? 1 : r ? -1 : 0;
  });
  // Either-way segments follow their neighbour, so a level stretch between two
  // climbs joins one of them instead of standing alone.
  let last: Sense = null;
  for (let i = 0; i < sense.length; i++) {
    if (sense[i] === null && last !== null && last !== 0) sense[i] = last;
    else last = sense[i];
  }
  let next: Sense = null;
  for (let i = sense.length - 1; i >= 0; i--) {
    if (sense[i] === null) sense[i] = next !== null && next !== 0 ? next : 1;
    else next = sense[i];
  }

  // 2 + 3. Stretches of one sense, each walked in travel order.
  const runs: TuftRun[] = [];
  let i = 0;
  while (i < segs.length) {
    const s = sense[i];
    let j = i;
    // A stretch is consecutive segments of one sense that also CONNECT — the
    // simplifier can drop a sliver segment and leave a gap.
    while (j + 1 < segs.length && sense[j + 1] === s && near(segs[j].b, segs[j + 1].a)) j++;
    const stretch = segs.slice(i, j + 1);
    if (s === 0) {
      for (const g of stretch) notes.unreachableMM += len(sub(g.b, g.a));
    } else {
      const travel = s === 1 ? stretch : stretch.reverse().map((g) => ({ a: g.b, b: g.a }));
      runs.push(...walkRuns(travel, gun, notes));
    }
    i = j + 1;
  }

  // 4. Rejoin across the seam.
  if (closed && runs.length > 1) {
    const seam = pts[0];
    const into = runs.findIndex((r) => near(r.pts[r.pts.length - 1], seam));
    const outOf = runs.findIndex((r) => near(r.pts[0], seam));
    if (into >= 0 && outOf >= 0 && into !== outOf) {
      const A = runs[into];
      const B = runs[outOf];
      // B keeps the angles it was walked with: re-facing its first segment
      // from A's angle could pick a different stop (hysteresis) and leave the
      // rest of B disagreeing with it.
      if (gun.turnsWhileStitching(A.a[A.a.length - 1], B.a[0])) {
        const joined: TuftRun = { pts: [...A.pts, ...B.pts.slice(1)], a: [...A.a, ...B.a] };
        const rest = runs.filter((_, k) => k !== into && k !== outOf);
        return [joined, ...rest];
      }
    }
  }
  return runs;
}

// --- ordering -------------------------------------------------------------------

/**
 * The same run stitched from its other end, or null when the gun can't: a
 * climb cannot be reversed while Y only goes up, but a level row can.
 */
export function reverseRun(run: TuftRun, gun: Gun): TuftRun | null {
  const pts = [...run.pts].reverse();
  const a: number[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const d = sub(pts[i + 1], pts[i]);
    const held = a.length > 0 ? a[a.length - 1] : null;
    const ai = gun.face(d.x, d.y, held);
    if (ai === null) return null;
    if (held !== null && !gun.turnsWhileStitching(held, ai)) return null;
    a.push(ai);
  }
  return { pts, a };
}

/**
 * Put runs in an order that travels little: always the nearest unstitched
 * start, from either end of a run the gun can stitch both ways. Greedy, which
 * is the usual answer for this (the laser and mill sides order open paths the
 * same way); travel with the needle out is cheap next to stitching.
 */
export function orderRuns(runs: TuftRun[], from: Vec2, gun: Gun): TuftRun[] {
  const reversed = runs.map((r) => reverseRun(r, gun));
  const used = new Uint8Array(runs.length);
  const out: TuftRun[] = [];
  let pos = from;
  for (let step = 0; step < runs.length; step++) {
    let best = -1;
    let bestRev = false;
    let bestD = Infinity;
    for (let k = 0; k < runs.length; k++) {
      if (used[k]) continue;
      const d = len(sub(runs[k].pts[0], pos));
      if (d < bestD - 1e-9) {
        bestD = d;
        best = k;
        bestRev = false;
      }
      const rv = reversed[k];
      if (rv) {
        const dr = len(sub(rv.pts[0], pos));
        if (dr < bestD - 1e-9) {
          bestD = dr;
          best = k;
          bestRev = true;
        }
      }
    }
    used[best] = 1;
    const chosen = bestRev ? (reversed[best] as TuftRun) : runs[best];
    out.push(chosen);
    pos = chosen.pts[chosen.pts.length - 1];
  }
  return out;
}

// --- filling a shape --------------------------------------------------------------

/**
 * The rows that fill a shape: parallel lines `spacing` apart running at
 * `angleDeg`, clipped to the shape by the even–odd rule, so a ring inside a
 * ring is a hole. The rows are centred across the shape, so the first and the
 * last sit the same distance in from their edges (half a spacing, when the
 * shape is a whole number of spacings wide).
 *
 * Returns rows in order across the shape; each row's pieces run along
 * `angleDeg` (lowest first), as `[start, end]`.
 */
export function fillRows(rings: readonly Vec2[][], spacing: number, angleDeg: number): [Vec2, Vec2][][] {
  if (!(spacing > 0)) return [];
  const t = (angleDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  // Into row space: rows run along +x there.
  const into = (p: Vec2): Vec2 => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
  const back = (p: Vec2): Vec2 => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
  const rs = rings.filter((r) => r.length >= 3).map((r) => r.map(into));
  if (rs.length === 0) return [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const r of rs)
    for (const p of r) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

  // Centred: the rows share the shape's width evenly, so the inset is the same
  // on both sides. Starting half a spacing in from one edge put whatever was
  // left over on the OTHER edge — a 50mm circle at 4mm rows had its last row a
  // full 4mm from its edge on one side and 2mm on the other.
  const extent = maxY - minY;
  const count = Math.max(1, Math.round(extent / spacing));
  const first = minY + (extent - (count - 1) * spacing) / 2;
  const rows: [Vec2, Vec2][][] = [];
  for (let k = 0; k < count; k++) {
    const y = first + k * spacing;
    const xs: number[] = [];
    for (const r of rs) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const p = r[j];
        const q = r[i];
        // Half-open, so a scanline through a vertex counts it exactly once.
        if (p.y <= y !== q.y <= y) xs.push(p.x + ((y - p.y) * (q.x - p.x)) / (q.y - p.y));
      }
    }
    xs.sort((a, b) => a - b);
    const row: [Vec2, Vec2][] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      if (xs[k + 1] - xs[k] > MIN_SEGMENT) row.push([back({ x: xs[k], y }), back({ x: xs[k + 1], y })]);
    }
    if (row.length > 0) rows.push(row);
  }
  return rows;
}

/** Why a fill produced nothing, when it didn't. */
export type FillRefusal = "direction" | null;

/**
 * Fill one shape with runs.
 *
 * Every row is one straight run. When the gun can stitch the row direction
 * both ways the rows alternate, so the gun steps over to the next row instead
 * of travelling back across the shape; when only one way is possible (rows
 * that climb, while Y only goes up) every row runs the same way and the gun
 * travels back between them. Rows are taken from whichever side of the shape
 * is nearer `from`.
 */
export function fillShapeRuns(
  rings: readonly Vec2[][],
  spacing: number,
  angleDeg: number,
  gun: Gun,
  from: Vec2,
): { runs: TuftRun[]; refused: FillRefusal } {
  const rows = fillRows(rings, spacing, angleDeg);
  if (rows.length === 0) return { runs: [], refused: null };
  const t = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(t);
  const uy = Math.sin(t);
  const aFwd = gun.face(ux, uy, null);
  const aRev = gun.face(-ux, -uy, null);
  if (aFwd === null && aRev === null) return { runs: [], refused: "direction" };

  const runsFor = (order: [Vec2, Vec2][][], firstFwd: boolean): TuftRun[] => {
    const out: TuftRun[] = [];
    order.forEach((row, k) => {
      const fwd = aFwd !== null && aRev !== null ? (k % 2 === 0) === firstFwd : aFwd !== null;
      const pieces = fwd ? row : [...row].reverse();
      for (const [p, q] of pieces) {
        out.push(fwd ? { pts: [p, q], a: [aFwd as number] } : { pts: [q, p], a: [aRev as number] });
      }
    });
    return out;
  };

  // Up to four ways in — either side of the shape, first row either way — of
  // which the ones the gun allows are compared by how far the first stitch is.
  const options: TuftRun[][] = [];
  for (const order of [rows, [...rows].reverse()]) {
    if (aFwd !== null) options.push(runsFor(order, true));
    if (aRev !== null) options.push(runsFor(order, false));
  }
  let best = options[0];
  let bestD = Infinity;
  for (const o of options) {
    const d = len(sub(o[0].pts[0], from));
    if (d < bestD - 1e-9) {
      bestD = d;
      best = o;
    }
  }
  return { runs: best, refused: null };
}

/**
 * The most a point is raised to keep a run's Y from dipping, mm. The gun's
 * check lets each segment dip by up to {@link Y_LEVEL_TOLERANCE}, and over a
 * long run of nearly-level segments those add up to microns — enough to land
 * on a formatting step and post a Y that drops by 0.001. Ten microns covers
 * that for runs of thousands of segments and is far below anything a tuft can
 * show.
 *
 * It is deliberately a LIMIT, not "raise whatever is lower". A dip bigger than
 * this is not noise; it is a planner that let a downhill stitch through, and
 * raising it would hide the fault by stitching the line at the wrong height —
 * a 20mm error that a test of exactly this once failed to catch, because the
 * program it produced was valid. Left alone, the pre-flight reports it.
 */
const RISING_Y_SNAP = 0.01;

/**
 * Hold a run to "Y never goes down": each point within {@link RISING_Y_SNAP}
 * below the highest Y before it is raised to it. Only for a machine whose Y
 * may not go down.
 */
export function clampRunToRisingY(run: TuftRun): TuftRun {
  let y = -Infinity;
  const pts = run.pts.map((p) => {
    if (p.y >= y) {
      y = p.y;
      return p;
    }
    return y - p.y <= RISING_Y_SNAP ? { x: p.x, y } : p;
  });
  return { pts, a: run.a };
}
