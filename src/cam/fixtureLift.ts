/**
 * Clamp clearance: finding the rapids that would hit a clamp, and working out how
 * high each toolpath's retract must be raised to clear it.
 *
 * Both halves are here so the check that FINDS a collision (the pre-flight linter)
 * and the code that tries to AVOID one (the generator) use the very same
 * definition of "this move hits that clamp". They used to be one inline loop in
 * `lint.ts`; two copies of it would be exactly the duplicated-table drift this repo
 * keeps paying for.
 *
 * What this will and will not do, because the first is easy to over-read:
 *
 *  - It raises a toolpath's RETRACT height (`safeZ`) — the height the tool travels
 *    at between cuts — and nothing else. Every rapid between cuts reads that one
 *    number, so raising it needs no change to how any toolpath is emitted. The one
 *    consequence worth knowing: a toolpath that plunges at feed rate FROM its retract
 *    (a single-peck drill does) now starts that plunge higher, so it takes longer.
 *    The moves' text is unchanged; where they start from is not. The estimate counts it.
 *  - It only ever acts on a RAPID. A cutting move that crosses a clamp has to cut
 *    there; lifting it would just stop it cutting the part, and silently skipping a
 *    stretch of cut yields a wrong part you only notice off the machine.
 *  - It never acts on a clamp of unknown height (nothing can be known to clear it),
 *    and never raises past the ceiling the owner gave it (we do not know their Z
 *    travel or tool length, so we do not guess).
 *
 * The tool is the TIP, as in the linter; inflating each footprint by the cutter's
 * radius ({@link inflateFixtures}) is the only concession to the cutter's width.
 * Holder, collet and spindle are not modelled.
 */

import type { Vec2 } from "../core/vec2";
import { type Fixture, segHitsPoly } from "./fixtures";
import { arcPath, EPS, type Move } from "./moveStream";
import { offsetPolygons } from "./offset";

/**
 * How far above a clamp's top a lifted retract clears it, mm. A constant rather
 * than a setting: it only has to be more than rounding and less than anything that
 * would matter to the owner's Z travel, and one more number to fill in is a cost.
 */
export const LIFT_MARGIN = 2;

/** One move that enters a clamp's footprint below that clamp's top. */
export interface FixtureHit {
  /** 1-based line of the move in the program it was parsed from. */
  line: number;
  motion: 0 | 1 | 2 | 3;
  /**
   * How far above the stock top the TALLEST known clamp this move enters stands,
   * or -Infinity when it enters only clamps of unknown height. A move can cross
   * several clamps; reporting the first one found would under-report a taller
   * second one, and an under-reported clamp is one you drive into.
   */
  height: number;
  /** The move enters a clamp whose height nobody set, so nothing can be known to clear it. */
  unknown: boolean;
  /** The lowest Z the move reaches, in emitted coordinates. */
  lowZ: number;
}

/** Whether the path a move takes, arcs followed round, touches a footprint. */
function pathHitsPoly(m: Move, path: Vec2[], poly: Vec2[]): boolean {
  let from: Vec2 = { x: m.px, y: m.py };
  for (const to of path) {
    if (segHitsPoly(from.x, from.y, to.x, to.y, poly)) return true;
    from = to;
  }
  return false;
}

/**
 * Every move whose path enters a fixture footprint below that footprint's top.
 * `fixtures` are in emitted coordinates; `zTop` is the emitted Z of the stock top,
 * which is what a clamp's `height` is measured from.
 */
export function fixtureHits(moves: Move[], fixtures: Fixture[], zTop: number): FixtureHit[] {
  const hits: FixtureHit[] = [];
  if (fixtures.length === 0) return hits;
  for (const m of moves) {
    if (m.machineFrame) continue; // fixture polygons are in work/emitted coordinates
    const lowZ = Math.min(m.pz, m.z);
    let height = Number.NEGATIVE_INFINITY;
    let unknown = false;
    let struck = false;
    let path: Vec2[] | undefined; // worked out once, and only for a move low enough to matter
    for (const f of fixtures) {
      if (lowZ >= zTop + f.height - EPS) continue; // clears this clamp's top
      path ??= arcPath(m);
      if (!pathHitsPoly(m, path, f.poly)) continue;
      struck = true;
      if (Number.isFinite(f.height)) height = Math.max(height, f.height);
      else unknown = true;
    }
    if (struck) hits.push({ line: m.line, motion: m.motion, height, unknown, lowZ });
  }
  return hits;
}

/**
 * The footprints grown by `radius` (the cutter's radius), so a pass that runs BESIDE
 * a clamp — which the tip clears but the cutter body would strike — is found too.
 * Heights are kept. Winding does not matter: the offset library grows a polygon
 * outward whichever way it is wound (the test pins that, since a footprint's winding
 * is whatever the loop-finder happened to produce).
 */
export function inflateFixtures(fixtures: Fixture[], radius: number): Fixture[] {
  if (!(radius > 0)) return fixtures;
  const out: Fixture[] = [];
  for (const f of fixtures) {
    for (const poly of offsetPolygons([f.poly], radius)) out.push({ poly, height: f.height });
  }
  return out;
}

export interface ClampLiftInput {
  /** The program's moves, parsed from the first (unlifted) emit. */
  moves: Move[];
  /** Footprints in emitted coordinates, already inflated. */
  fixtures: Fixture[];
  /** Emitted Z of the stock top. */
  zTop: number;
  /** 1-based first line of each toolpath's block, ascending. */
  opStartLines: number[];
  /** The retract height each toolpath was generated with, above the stock top. */
  opSafeZ: number[];
  /** The highest retract the owner allows, above the stock top. */
  ceiling: number;
}

export interface ClampLift {
  /** Toolpath index → the retract it should be generated with instead. */
  raised: Map<number, number>;
  /** Toolpath index → the retract it would need, which is above the ceiling. */
  refused: Map<number, number>;
}

/**
 * Which toolpaths need a higher retract, and to what.
 *
 * A hit is only counted when it is a RAPID travelling AT the toolpath's own retract
 * height — that is the one thing raising `safeZ` changes. A rapid at some other
 * height (a low hop between rings, a plunge) is left alone: raising the retract
 * would not move it, and claiming to have fixed it would be false.
 */
export function planClampLift(input: ClampLiftInput): ClampLift {
  const { moves, fixtures, zTop, opStartLines, opSafeZ, ceiling } = input;
  const raised = new Map<number, number>();
  const refused = new Map<number, number>();
  const need = new Map<number, number>();

  const opOf = (line: number): number => {
    let found = -1;
    for (let i = 0; i < opStartLines.length; i++) {
      if (opStartLines[i] <= line) found = i;
      else break;
    }
    return found;
  };

  for (const h of fixtureHits(moves, fixtures, zTop)) {
    if (h.motion !== 0 || h.unknown) continue;
    const op = opOf(h.line);
    if (op < 0) continue; // in the header or custom start block, not any toolpath's
    if (Math.abs(h.lowZ - (zTop + opSafeZ[op])) > EPS) continue; // not at the retract height
    need.set(op, Math.max(need.get(op) ?? Number.NEGATIVE_INFINITY, h.height + LIFT_MARGIN));
  }

  for (const [op, z] of need) {
    if (z <= opSafeZ[op] + EPS) continue; // already clears it
    if (z > ceiling + EPS) refused.set(op, z);
    else raised.set(op, z);
  }
  return { raised, refused };
}
