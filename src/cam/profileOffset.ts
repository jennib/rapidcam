/**
 * Where a profile's cutter goes, for the two notches a plain offset gets wrong:
 * one exactly as wide as the bit, and one a finishing allowance wider.
 *
 * The emitter (`gcode.ts`) and the 3D preview (`stockRasterizer.ts`) both ask
 * here, so what is shown and what is cut take the same notches.
 */
import { circleSegments } from "../core/geom";
import type { Vec2 } from "../core/vec2";
import { EXACT_FIT_EPS } from "./clearing";
import { isConcave, offsetPolygon } from "./offset";
import type { CAMOperation } from "./types";

/**
 * A path that gets this much farther in (mm) went into a notch. In an ordinary square
 * corner, being {@link EXACT_FIT_EPS} nearer both walls takes it 0.014 mm farther.
 */
const NOTCH_MIN = 0.02;

export function perimeter(paths: readonly Vec2[][]): number {
  let sum = 0;
  for (const p of paths)
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length];
      sum += Math.hypot(q.x - p[i].x, q.y - p[i].y);
    }
  return sum;
}

function nearestOnSeg(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function distSqToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const q = nearestOnSeg(p, a, b);
  return (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
}

/** An edge of one of several closed paths: on which path, after which vertex. */
interface Edge {
  path: number;
  after: number;
  a: Vec2;
  b: Vec2;
}

/** The edges of the closed `paths` that come within `reach` of `p`. */
function edgesNear(p: Vec2, paths: readonly Vec2[][], reach: number): Edge[] {
  const out: Edge[] = [];
  paths.forEach((f, path) => {
    f.forEach((a, after) => {
      const b = f[(after + 1) % f.length];
      if (distSqToSeg(p, a, b) <= reach * reach) out.push({ path, after, a, b });
    });
  });
  return out;
}

/** The point of `edges` nearest `p`. */
function nearestOn(p: Vec2, edges: readonly Edge[]): { edge: Edge | null; at: Vec2; dist: number } {
  let best = { edge: null as Edge | null, at: p, dist: Number.POSITIVE_INFINITY };
  for (const edge of edges) {
    const at = nearestOnSeg(p, edge.a, edge.b);
    const dist = Math.hypot(p.x - at.x, p.y - at.y);
    if (dist < best.dist) best = { edge, at, dist };
  }
  return best;
}

/** A test for whether a point is farther than `beyond` from the closed paths `from`. */
function fartherFrom(from: readonly Vec2[][], beyond: number): (p: Vec2) => boolean {
  const lim = beyond * beyond;
  const segs = from.flatMap((f) => f.map((a, i) => [a, f[(i + 1) % f.length]] as const));
  // Both run round the same outline, so the edge near one point is near the next too.
  let near = 0;
  return (p) => {
    for (let k = 0; k < segs.length; k++) {
      const i = (near + k) % segs.length;
      if (distSqToSeg(p, segs[i][0], segs[i][1]) > lim) continue;
      near = i;
      return false;
    }
    return true;
  };
}

/** Whether `paths` goes anywhere farther than `beyond` from `from`. */
function goesBeyond(paths: readonly Vec2[][], from: readonly Vec2[][], beyond: number): boolean {
  const far = fartherFrom(from, beyond);
  return paths.some((path) => path.some(far));
}

/**
 * The path of a cutter of radius `toolR` along the outside or inside of a closed
 * outline wound counter-clockwise.
 *
 * The cutter's way into a notch exactly as wide as the bit has no width, so a plain
 * offset drops it: a 6 mm slot in a part's edge, cut with a 6 mm bit, was left
 * solid. When the outline has such a notch, the path runs {@link EXACT_FIT_EPS}
 * nearer the wall instead, the tolerance Pocket gives an exact fit, and goes in.
 * Every other outline gets the plain offset.
 *
 * A corner relief the bit's own size is such a notch. Anything that narrows it stops the
 * bit short of the corner, and a 1/8" bit left 0.13 mm of wood in every corner of a joint
 * with 1/16" dog-bones. So its arc is drawn with lines outside it (`arcPoints` in
 * model/entities.ts), and offsets are rounded far finer than its way in is wide (clip.ts).
 *
 * An outline the cutter cannot get into at all is still empty: a hole exactly the
 * bit's width is Pocket's or a drill's.
 */
export function profileOffset(ccw: Vec2[], side: "outside" | "inside", toolR: number): Vec2[][] {
  const sign = side === "outside" ? 1 : -1;
  const plain = offsetPolygon(ccw, sign * toolR);
  if (plain.length === 0 || toolR <= EXACT_FIT_EPS || !isConcave(ccw)) return plain;
  const nearer = offsetPolygon(ccw, sign * (toolR - EXACT_FIT_EPS));
  // Going round once that much nearer is shorter by a circle of it, or by more. In and
  // out of a notch is twice its depth on top, so a path no longer than this found none.
  const nearerRound = 2 * Math.PI * EXACT_FIT_EPS;
  if (perimeter(nearer) - perimeter(plain) < 2 * NOTCH_MIN - nearerRound) return plain;
  return goesBeyond(nearer, plain, NOTCH_MIN) ? nearer.map(withoutCrumbs) : plain;
}

/**
 * At the end of a relief the bit fits, the path goes round a loop as wide as the
 * tolerance it was let in by: moves of microns, for nothing. The middle of it, which is
 * the middle of the relief, stands for them all.
 *
 * Two points that close are not that. They are the two corners at the end of a square
 * slot, and each of them may want a corner overcut of its own.
 */
function withoutCrumbs(path: Vec2[]): Vec2[] {
  const runs: Vec2[][] = [];
  const near = (p: Vec2, q: Vec2): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= 2 * EXACT_FIT_EPS + 1e-3;
  for (const p of path) {
    const run = runs[runs.length - 1];
    if (run && near(p, run[0])) run.push(p);
    else runs.push([p]);
  }
  const last = runs[runs.length - 1];
  if (runs.length > 3 && near(runs[0][0], last[0])) runs[0].unshift(...(runs.pop() ?? []));
  if (runs.length < 3) return path;
  return runs.flatMap((run) => {
    const mid = (of: (p: Vec2) => number): number => (Math.min(...run.map(of)) + Math.max(...run.map(of))) / 2;
    return run.length < 3 ? run : [{ x: mid((p) => p.x), y: mid((p) => p.y) }];
  });
}

/**
 * The roughing and finishing paths of a profile that leaves `allowance` on the wall
 * for a finishing lap.
 *
 * The finishing lap goes round once at full depth, which is safe only where roughing
 * has been. A notch wider than the bit but not by twice the allowance has room for
 * the one and not for the other, and the lap went through it in solid stock at the
 * full depth of the cut. An outline with such a notch, or a hole that size, is
 * roughed to the wall itself, step by step like any other cut, and the lap goes over
 * it again. `tight` says that this was done.
 *
 * A corner relief is not such a notch. The bit fits it exactly, so roughing cannot get
 * in from farther out, but it is no deeper than the bit's radius: each roughing pass
 * dips into it and comes back ({@link dipIntoReliefs}), and the walls keep their
 * allowance. Without that a finger joint, relieved at every corner, never got a skim.
 */
export function roughAndFinish(
  ccw: Vec2[],
  side: "outside" | "inside",
  toolR: number,
  allowance: number,
): { rough: Vec2[][]; wall: Vec2[][]; tight: boolean } {
  const wall = profileOffset(ccw, side, toolR);
  if (!(allowance > 0) || wall.length === 0) return { rough: wall, wall, tight: false };
  const rough = offsetPolygon(ccw, (side === "outside" ? 1 : -1) * (toolR + allowance));
  if (rough.length === 0) return { rough: wall, wall, tight: true };
  // Looked at along each edge, not only at its ends: the way into a relief bends.
  const lap = wall.map(closelySpaced);
  if (!isConcave(ccw) || !finishLeavesRough(lap, rough, toolR, allowance))
    return { rough, wall, tight: false };
  const dipped = dipIntoReliefs(ccw, lap, rough, toolR, allowance);
  // Whatever the dips do not reach is a real notch.
  if (finishLeavesRough(lap, dipped, toolR, allowance)) return { rough: wall, wall, tight: true };
  return { rough: dipped, wall, tight: false };
}

/**
 * `rough` with a move into each corner relief and straight back out, so that the
 * finishing lap finds it already cut. Only where the way in is no longer than the
 * bit's radius and an allowance, and stays as far off the outline as the wall path does.
 */
function dipIntoReliefs(
  ccw: Vec2[],
  wall: readonly Vec2[][],
  rough: readonly Vec2[][],
  toolR: number,
  allowance: number,
): Vec2[][] {
  const out = rough.map((r) => [...r]);
  const beyond = finishReach(toolR, allowance);
  const longest = toolR + allowance;
  const clearOf = (part: readonly Edge[], a: Vec2, b: Vec2): boolean => {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.05));
    for (let k = 0; k <= steps; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps };
      if (nearestOn(p, part).dist < toolR - EXACT_FIT_EPS - 1e-3) return false;
    }
    return true;
  };
  /**
   * Out from the relief's end along the wall path, which is always clear of the part,
   * to where that is next to roughing, and in again the same way. Not straight at the
   * end: a T-bone has a corner on the way, and the lap would meet wood beside it.
   */
  const dip = (path: Vec2[], tip: number): void => {
    const way: Vec2[] = [path[tip]];
    // The path is closely spaced: keep only the points where the way in turns.
    const add = (b: Vec2): void => {
      const [q, r] = [way[way.length - 2], way[way.length - 1]];
      if (q && Math.abs((r.x - q.x) * (b.y - r.y) - (r.y - q.y) * (b.x - r.x)) < 1e-6) way.pop();
      way.push(b);
    };
    // Only what is near the relief matters, and a long joint has hundreds of them.
    const reach = longest + beyond;
    const part = edgesNear(path[tip], [ccw], reach + toolR);
    const roughing = edgesNear(path[tip], out, reach);
    let gone = 0;
    for (let i = tip; ; i = (i - 1 + path.length) % path.length) {
      const [a, b] = [path[i], path[(i - 1 + path.length) % path.length]];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(len / 0.05));
      for (let k = 0; k < steps; k++) {
        if (gone + (len * k) / steps > longest) return;
        const p = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps };
        const from = nearestOn(p, roughing);
        if (!from.edge || from.dist > beyond || !clearOf(part, from.at, p)) continue;
        if (k > 0) add(p);
        const move = [from.at, ...[...way].reverse(), ...way.slice(1), from.at];
        // Where roughing already has a corner at that place, it is not said twice.
        const here = from.edge.a;
        if (Math.hypot(here.x - from.at.x, here.y - from.at.y) < 1e-6) move.shift();
        out[from.edge.path].splice(from.edge.after + 1, 0, ...move.map((q) => ({ ...q })));
        return;
      }
      gone += len;
      add(b);
    }
  };
  // Deepest first, so one dip to a relief's end serves the rest of it.
  const far = fartherFrom(rough, beyond);
  for (const path of wall)
    path
      .flatMap((p, i) => (far(p) ? [{ i, dist: nearestOn(p, edgesNear(p, rough, 2 * longest)).dist }] : []))
      .sort((u, v) => v.dist - u.dist)
      .forEach(({ i }) => {
        if (edgesNear(path[i], out, beyond).length === 0) dip(path, i);
      });
  return out;
}

/** The closed path with a point at least every 0.1 mm. */
function closelySpaced(path: Vec2[]): Vec2[] {
  return path.flatMap((a, i) => {
    const b = path[(i + 1) % path.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1));
    return Array.from({ length: n }, (_, k) => ({
      x: a.x + ((b.x - a.x) * k) / n,
      y: a.y + ((b.y - a.y) * k) / n,
    }));
  });
}

/** How far past roughing the finishing lap may go: an inside corner, not a notch. */
const finishReach = (toolR: number, allowance: number): number => Math.max(3 * allowance, toolR / 4);

/**
 * Whether a finishing lap along `wall` goes somewhere the paths in `rough`, which kept
 * `allowance` off the wall, never went. In an ordinary inside corner it goes a little
 * farther than they did, and that is its job. Much farther is a notch.
 */
export function finishLeavesRough(
  wall: readonly Vec2[][],
  rough: readonly Vec2[][],
  toolR: number,
  allowance: number,
): boolean {
  return wall.length > 0 && goesBeyond(wall, rough, finishReach(toolR, allowance));
}

/** Said in the program where the allowance was not left. */
export const NO_ROOM_FOR_ALLOWANCE =
  "; part of this shape is too narrow to leave the finishing allowance in, so it is roughed to size";

/**
 * A circle as the many-sided outline that is cut in its place when it has tabs, which
 * have to be ridden over part of the way round. The program and the preview both cut this one.
 *
 * Its flats are a few microns inside the circle. For a hole that is taken off what little
 * room the bit has, and one a hair wider than the bit had none left. So a hole's outline is
 * drawn that much wider, and the bit's centre goes through the same circle as without tabs.
 */
export function circleOutline(cx: number, cy: number, r: number, side: CAMOperation["side"], toolR: number): Vec2[] {
  const n = circleSegments(r);
  const drawn = side === "inside" ? r + toolR * (1 / Math.cos(Math.PI / n) - 1) : r;
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return { x: cx + drawn * Math.cos(a), y: cy + drawn * Math.sin(a) };
  });
}
