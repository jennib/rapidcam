/**
 * The one way into Clipper, so that what it rounds to is decided once.
 *
 * Clipper works in whole numbers. Every point is put on its grid going in, and the
 * answer comes back on the same grid, a hundredth of a millimetre unless it is asked
 * for finer. Almost nothing asked, so each wall of a part was cut up to a hundredth out.
 * A finger joint has four walls: one drawn with 0.018 in of room was posted with 0.017,
 * until profiles with notches began to ask (#640). This is for the rest.
 *
 * Nothing else may import `clipper2-ts` (test/clipGrid.test.ts), because a call that
 * forgets the last argument is back on the coarse grid and nothing looks wrong.
 */
import { differenceD, EndType, FillRule, inflatePathsD, intersectD, JoinType, unionD } from "clipper2-ts";
import type { Vec2 } from "../core/vec2";

/**
 * Decimals of a millimetre kept: a tenth of a micron, ten times finer than a program is
 * written to. Not finer still: Clipper multiplies grid steps, and past 9e7 of them it
 * changes to arithmetic many times slower. Here that is a part 9 m long. One more
 * decimal and it is 0.9 m, which is less than a cabinet side.
 */
export const CLIP_DECIMALS = 4;

/**
 * What everything used to be rounded to. Two things saved in files were decided on that
 * grid, and still have to come out the same: the names of letters (`textOutlines.ts`) and
 * which face of several a picked area is (`regions.ts`).
 */
export const COARSE_DECIMALS = 2;

type Paths = readonly Vec2[][];

const plain = (paths: readonly (readonly Vec2[])[]): Vec2[][] =>
  paths.map((path) => path.map((p) => ({ x: p.x, y: p.y })));

export interface ClipOffsetOptions {
  /** Corners kept sharp (the default), or rounded the way a turning bit rounds them. */
  join?: "miter" | "round";
  /** How far a sharp corner may reach, in offsets, before it is cut square. */
  miterLimit?: number;
  /** How far the chords of a rounded corner may be from the arc, mm. */
  arcTolerance?: number;
  /** The paths are open lines, and the answer is what a round bit sweeps along them. */
  open?: boolean;
}

/** `paths` grown by `d` mm, or shrunk when `d` is negative. */
export function clipOffset(paths: Paths, d: number, opts: ClipOffsetOptions = {}): Vec2[][] {
  const { join = "miter", miterLimit = 4, arcTolerance, open = false } = opts;
  return plain(
    inflatePathsD(
      paths as Vec2[][],
      d,
      join === "round" ? JoinType.Round : JoinType.Miter,
      open ? EndType.Round : EndType.Polygon,
      miterLimit,
      CLIP_DECIMALS,
      arcTolerance,
    ),
  );
}

/** What of `a` is not in `b`. `decimals` is only for {@link COARSE_DECIMALS}. */
export function clipDifference(a: Paths, b: Paths, decimals = CLIP_DECIMALS): Vec2[][] {
  return plain(differenceD(a as Vec2[][], b as Vec2[][], FillRule.NonZero, decimals));
}

/** What `a` and `b` share. `decimals` is only for {@link COARSE_DECIMALS}. */
export function clipIntersection(a: Paths, b: Paths, decimals = CLIP_DECIMALS): Vec2[][] {
  return plain(intersectD(a as Vec2[][], b as Vec2[][], FillRule.NonZero, decimals));
}

/** What is in `a`, in `b` or in both. `decimals` is only for {@link COARSE_DECIMALS}. */
export function clipUnion(a: Paths, b: Paths = [], decimals = CLIP_DECIMALS): Vec2[][] {
  return plain(unionD(a as Vec2[][], b as Vec2[][], FillRule.NonZero, decimals));
}
