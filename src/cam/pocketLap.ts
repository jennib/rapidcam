/** The laps a pocket's finishing pass takes: round its walls, and round its islands. */
import type { Vec2 } from "../core/vec2";
import { addCornerReliefs } from "./dogbone";
import { offsetPolygon, signedArea, subtractPolygonSets } from "./offset";
import { perimeter } from "./profileOffset";
import type { CAMOperation } from "./types";

const ccwOf = (p: Vec2[]): Vec2[] => (signedArea(p) >= 0 ? p : [...p].reverse());

/**
 * `outer`, one loop of where the cutter's centre may go, with the corner reliefs the
 * operation asks for: at the corners of the pocket's `outline` only. Where the cut round
 * an island meets a wall the loop has a corner too, and a relief there would go into both.
 */
export function relieveWall(
  outer: Vec2[],
  walls: readonly Vec2[][],
  outline: Vec2[],
  op: CAMOperation,
): Vec2[] {
  const style = op.cornerStyle;
  if (style !== "dogbone" && style !== "tbone") return outer;
  const isWallCorner = (v: Vec2): boolean =>
    walls.some((w) => w.some((c) => Math.abs(c.x - v.x) < 1e-3 && Math.abs(c.y - v.y) < 1e-3));
  return addCornerReliefs(outer, [outline], op.diameter / 2, "inside", style, isWallCorner);
}

/**
 * `walls` and `round`, the paths a tool radius off a pocket's walls and off its islands,
 * cut back to where the cutter fits. An island nearer to a wall, or to another island,
 * than the bit is wide has no way through on that side; one that is not in this pocket
 * gets no lap at all.
 */
export function clipLaps(walls: Vec2[][], round: Vec2[][]): { walls: Vec2[][]; round: Vec2[][] } {
  if (round.length === 0) return { walls, round };
  const centre = subtractPolygonSets(walls, round);
  // Each island clear of everything: the laps are simply the offsets.
  if (Math.abs(perimeter(centre) - perimeter(walls) - perimeter(round)) < 1e-3) return { walls, round };
  return {
    walls: centre.filter((l) => signedArea(l) > 0),
    round: centre.filter((l) => signedArea(l) < 0).map((l) => [...l].reverse()),
  };
}

/** The laps of a pocket's finishing pass, with the corner reliefs it asks for. */
export function pocketLaps(verts: Vec2[], islands: Vec2[][], op: CAMOperation): Vec2[][] {
  const toolR = op.diameter / 2;
  const walls = offsetPolygon(ccwOf(verts), -toolR);
  if (walls.length === 0) return [];
  const round = islands.flatMap((isl) => offsetPolygon(ccwOf(isl), toolR));
  const laps = clipLaps(walls, round);
  return [...laps.walls.map((w) => relieveWall(w, walls, verts, op)), ...laps.round];
}
