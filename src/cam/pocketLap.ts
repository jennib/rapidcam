/** The laps a pocket's finishing pass takes: round its walls, and round its islands. */
import type { Vec2 } from "../core/vec2";
import { EXACT_FIT_EPS, pocketParts } from "./clearing";
import { addCornerReliefs, dogbonePoint } from "./dogbone";
import { finishAllowance } from "./finishAllowance";
import { offsetPolygon, signedArea, subtractPolygonSets } from "./offset";
import { perimeter } from "./profileOffset";
import { restSlots } from "./rest";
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

/** Whether the pocket ends with a lap of its walls: for its finish, or for its corner reliefs. */
export const wantsWallLap = (op: CAMOperation): boolean =>
  !!op.finishPass || op.cornerStyle === "dogbone" || op.cornerStyle === "tbone";

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The laps of the parts of a pocket that are the bit's own width (`clearing.ts`,
 * `pocketParts`): there and back along the centre line, and out into each corner on the
 * way. On a rest pass, of the ones the bigger tool left.
 *
 * The way out is taken from the drawn walls. The path itself is next to nothing across, so
 * at its ends it has no corners to speak of, and which way they point is mostly rounding.
 */
export function slotLaps(verts: Vec2[], islands: Vec2[][], op: CAMOperation): Vec2[][] {
  const toolR = op.diameter / 2;
  const restD = op.restToolDiameter ?? 0;
  const slots =
    restD > 0
      ? restSlots(verts, islands, restD / 2, toolR, finishAllowance(op))
      : pocketParts(verts, islands, toolR).slots;
  const laps = slots.map((l) => l.map((at) => ({ at, out: [] as Vec2[] })));
  const style = op.cornerStyle;
  const stops = laps.flat();
  if (stops.length > 0 && (style === "dogbone" || style === "tbone")) {
    const wall = ccwOf(verts);
    wall.forEach((v, i) => {
      const p = wall[(i + wall.length - 1) % wall.length];
      const q = wall[(i + 1) % wall.length];
      const [dp, dq] = [dist(p, v), dist(q, v)];
      const u = { x: (p.x - v.x) / dp, y: (p.y - v.y) / dp };
      const w = { x: (q.x - v.x) / dq, y: (q.y - v.y) / dq };
      const sin = Math.abs(u.x * w.y - u.y * w.x);
      if (!(sin > 1e-6)) return;
      // The same corner a radius in from both walls, if that is somewhere the bit goes.
      const [dx, dy] = [((u.x + w.x) * toolR) / sin, ((u.y + w.y) * toolR) / sin];
      const [from, at, to] = [p, v, q].map((c) => ({ x: c.x + dx, y: c.y + dy }));
      const stop = stops.reduce((m, s) => (dist(s.at, at) < dist(m.at, at) ? s : m));
      const spur = dist(stop.at, at) <= 4 * EXACT_FIT_EPS && dogbonePoint(from, at, to, toolR, "inside", style);
      if (spur) stop.out.push(spur);
    });
  }
  return laps.map((l) =>
    l
      .flatMap(({ at, out }) => [at, ...out.flatMap((o) => [o, at])])
      .filter((p, i, all) => i === 0 || dist(p, all[i - 1]) > 1e-3),
  );
}

/** The laps of a pocket's finishing pass, with the corner reliefs it asks for. */
export function pocketLaps(verts: Vec2[], islands: Vec2[][], op: CAMOperation): Vec2[][] {
  const toolR = op.diameter / 2;
  const slots = slotLaps(verts, islands, op);
  if (!pocketParts(verts, islands, toolR).body) return slots;
  const walls = offsetPolygon(ccwOf(verts), -toolR);
  if (walls.length === 0) return slots;
  const round = islands.flatMap((isl) => offsetPolygon(ccwOf(isl), toolR));
  const laps = clipLaps(walls, round);
  return [...laps.walls.map((w) => relieveWall(w, walls, verts, op)), ...laps.round, ...slots];
}
