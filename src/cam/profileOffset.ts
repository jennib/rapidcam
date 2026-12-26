/**
 * Where a profile's cutter goes, for the two notches a plain offset gets wrong:
 * one exactly as wide as the bit, and one a finishing allowance wider.
 *
 * The emitter (`gcode.ts`) and the 3D preview (`stockRasterizer.ts`) both ask
 * here, so what is shown and what is cut take the same notches.
 */
import type { Vec2 } from "../core/vec2";
import { EXACT_FIT_EPS } from "./clearing";
import { isConcave, offsetPolygon } from "./offset";

/** A notch this shallow (mm) is a corner, not somewhere the cutter was meant to go. */
const NOTCH_MIN = 0.1;

export function perimeter(paths: readonly Vec2[][]): number {
  let sum = 0;
  for (const p of paths)
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length];
      sum += Math.hypot(q.x - p[i].x, q.y - p[i].y);
    }
  return sum;
}

function distSqToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
}

/** Whether `paths` goes anywhere farther than `beyond` from `from`. */
function goesBeyond(paths: readonly Vec2[][], from: readonly Vec2[][], beyond: number): boolean {
  const lim = beyond * beyond;
  const segs = from.flatMap((f) => f.map((a, i) => [a, f[(i + 1) % f.length]] as const));
  // Both run round the same outline, so the edge near one point is near the next too.
  let near = 0;
  return paths.some((path) =>
    path.some((p) => {
      for (let k = 0; k < segs.length; k++) {
        const i = (near + k) % segs.length;
        if (distSqToSeg(p, segs[i][0], segs[i][1]) > lim) continue;
        near = i;
        return false;
      }
      return true;
    }),
  );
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
 * An outline the cutter cannot get into at all is still empty: a hole exactly the
 * bit's width is Pocket's or a drill's.
 */
export function profileOffset(ccw: Vec2[], side: "outside" | "inside", toolR: number): Vec2[][] {
  const sign = side === "outside" ? 1 : -1;
  const plain = offsetPolygon(ccw, sign * toolR);
  if (plain.length === 0 || toolR <= EXACT_FIT_EPS || !isConcave(ccw)) return plain;
  const nearer = offsetPolygon(ccw, sign * (toolR - EXACT_FIT_EPS));
  // In and out of a notch is twice its depth, so a path no longer than this found none.
  if (perimeter(nearer) - perimeter(plain) < NOTCH_MIN) return plain;
  return goesBeyond(nearer, plain, NOTCH_MIN) ? nearer : plain;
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
  const tight = rough.length === 0 || (isConcave(ccw) && finishLeavesRough(wall, rough, toolR, allowance));
  return { rough: tight ? wall : rough, wall, tight };
}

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
  return wall.length > 0 && goesBeyond(wall, rough, Math.max(3 * allowance, toolR / 4));
}

/** Said in the program where the allowance was not left. */
export const NO_ROOM_FOR_ALLOWANCE =
  "; part of this shape is too narrow to leave the finishing allowance in, so it is roughed to size";
