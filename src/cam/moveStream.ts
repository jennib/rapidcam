/**
 * A G-code program read as a list of absolute moves, with the position the tool
 * was at before each one.
 *
 * This is the parser the pre-flight linter reasons over, and the clamp-clearance
 * lift reasons over it too. It lives in its own leaf module rather than inside
 * `lint.ts` because the generator needs it and `lint.ts` cannot be imported from
 * `gcode.ts`: `lint → stockRasterizer → gcode` would close a cycle. It was MOVED, not
 * copied, so there is still exactly one place that decides what a line of G-code
 * means to a geometric check; `test/gcodeParserAgreement.test.ts` keeps covering it.
 */

import type { Vec2 } from "../core/vec2";
import { lexWords } from "./gcodeWords";

/**
 * 10µm — comfortably above the generator's 3-decimal rounding, well below any
 * real hazard. Exported: {@link ../ui/camBar/dialog/sections/cutSection}'s
 * "pocket floor" affordance runs the same "is there really a floor here" test
 * `lint.ts`'s `checkAirCut` does, and needs the same tolerance for the same
 * reason — the rasterized height field's untouched-stock sentinel round-trips
 * through a `Float32Array`, so it does not always subtract back to an exact 0.
 */
export const EPS = 0.01;

export interface Move {
  line: number; // 1-based source line
  motion: 0 | 1 | 2 | 3; // G0 rapid / G1 feed / G2 CW arc / G3 CCW arc
  px: number;
  py: number;
  pz: number; // absolute position before this move
  x: number;
  y: number;
  z: number; // absolute position after
  hasX: boolean;
  hasY: boolean;
  hasZ: boolean;
  /** An arc's centre, from the position before the move. Set on G2/G3 only. */
  i?: number;
  j?: number;
  f: number; // active (modal) feed rate for this move
  /** G93 (inverse-time) active for this move — see {@link checkFastPlunge}: F is
   *  1/minutes-for-the-whole-move under G93, not mm/min, so it is NOT comparable
   *  across moves of different lengths the way a G94 feed rate is. */
  invTime: boolean;
  /**
   * The name of the toolpath whose `; --- <type> "<name>"` header most recently
   * came before this move, or undefined before the first toolpath (a custom start
   * block, hand-written G-code) and after a non-toolpath block such as the custom
   * end. Findings use it to say WHICH toolpath to fix, not only which line.
   */
  op?: string;
  /**
   * Which block of the program this move is in, counted from 0 and stepped at
   * every header. `op` alone cannot tell two toolpaths of one name apart.
   */
  block: number;
  /**
   * G53 was on this line, so its coordinates are raw MACHINE position rather than
   * work position. Nothing in the program records where the work origin sits on
   * the table (the same limit {@link checkBedTravel} documents), so these
   * coordinates cannot be compared against the stock envelope, the stock top, or
   * the fixtures — all of which are expressed in work/emitted coordinates. Every
   * work-frame check therefore skips these moves.
   *
   * Unlike G93/G94 this is NOT modal: G53 applies to its own line only, so the
   * flag is per-line and never carried forward.
   */
  machineFrame: boolean;
}

const TWO_PI = 2 * Math.PI;

interface ArcGeometry {
  cx: number;
  cy: number;
  radius: number;
  /** Angle the arc starts at, radians. */
  from: number;
  /** How far round it goes: positive counter-clockwise, a whole turn at most. */
  sweep: number;
}

/** An arc move's circle and how far round it goes, or null for a straight move. */
function arcOf(m: Move): ArcGeometry | null {
  if (m.motion !== 2 && m.motion !== 3) return null;
  const radius = Math.hypot(m.i ?? 0, m.j ?? 0);
  if (radius < 1e-9) return null;
  const ccw = m.motion === 3;
  const cx = m.px + (m.i ?? 0);
  const cy = m.py + (m.j ?? 0);
  const from = Math.atan2(m.py - cy, m.px - cx);
  // An arc that ends where it starts is a whole turn, not no move at all.
  let turn = TWO_PI;
  if (Math.hypot(m.x - m.px, m.y - m.py) >= 1e-6) {
    const to = Math.atan2(m.y - cy, m.x - cx);
    turn = turnFrom(from, to, ccw);
  }
  return { cx, cy, radius, from, sweep: ccw ? turn : -turn };
}

/** The angle from `a` to `b` going one way round, 0 up to a whole turn. */
function turnFrom(a: number, b: number, ccw: boolean): number {
  return (((ccw ? b - a : a - b) % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * Where a move gets furthest in X and Y after its start: its end, and on an arc
 * every side of the circle it goes round. Anything asking "does this stay inside a
 * box?" must ask it of these: a full circle ends where it starts, so its ends alone
 * say the tool never moved.
 */
export function farPoints(m: Move): Vec2[] {
  const out: Vec2[] = [];
  const arc = arcOf(m);
  if (arc) {
    for (let side = 0; side < 4; side++) {
      const a = (side * Math.PI) / 2;
      if (turnFrom(arc.from, a, arc.sweep > 0) > Math.abs(arc.sweep)) continue;
      out.push({ x: arc.cx + arc.radius * Math.cos(a), y: arc.cy + arc.radius * Math.sin(a) });
    }
  }
  out.push({ x: m.x, y: m.y });
  return out;
}

/** The path a move takes after its start, in straight steps within {@link EPS} of an arc. */
export function arcPath(m: Move): Vec2[] {
  const out: Vec2[] = [];
  const arc = arcOf(m);
  if (arc) {
    const step = 2 * Math.acos(Math.max(0, 1 - EPS / arc.radius));
    const steps = Math.ceil(Math.abs(arc.sweep) / step);
    for (let k = 1; k < steps; k++) {
      const a = arc.from + (arc.sweep * k) / steps;
      out.push({ x: arc.cx + arc.radius * Math.cos(a), y: arc.cy + arc.radius * Math.sin(a) });
    }
  }
  out.push({ x: m.x, y: m.y });
  return out;
}

/**
 * Parse a program into absolute moves, tracking modal motion / feed / position
 * across ALL lines — including move lines that carry a trailing comment. The
 * starting Z is assumed to be the stock top (we can't know the true machine
 * position; the surface is the neutral assumption that neither invents a gouge
 * nor hides a genuine missing first retract).
 */
/**
 * The toolpath name in a block header: the text between the first pair of
 * quotes, which the generator always follows with two spaces (before the tool
 * on a mill, before the power on a laser). Tool and depth are not kept.
 */
const OP_HEADER = /"(.+?)"\s{2}/;

/**
 * Whether a line is a block header, and whose: the toolpath's name, or undefined for a
 * block that is not a toolpath's (custom start/end). Null when it is no header. The generator
 * writes one above each toolpath: `; --- <type> "<name>"  …` (cam/gcode.ts, cam/lasergcode.ts).
 * A plugin post writes it as `(--- <type> "<name>"  …)` (cam/postprocessors/dialect.ts).
 */
export function blockHeader(raw: string): { op: string | undefined } | null {
  return /^\s*(?:; |\()\s*--- /.test(raw) ? { op: OP_HEADER.exec(raw)?.[1] } : null;
}

export function parseMoves(gcode: string, zTop: number): Move[] {
  const moves: Move[] = [];
  let x = 0,
    y = 0,
    z = zTop,
    f = 0;
  let motion: 0 | 1 | 2 | 3 | null = null;
  // G94 (feed-per-minute) is the controller's power-up default; G93 (inverse-time,
  // rotary combined moves — see cam/klein.ts) is modal once emitted and stays
  // active across every line until an explicit G94, same as motion/feed.
  let invTime = false;
  let lineNo = 0;
  let op: string | undefined;
  let block = 0;

  for (const raw of gcode.split(/\r?\n/)) {
    lineNo++;
    // A block header, not a move. One that is no toolpath's (custom start/end) ends the
    // previous toolpath's name.
    const header = blockHeader(raw);
    if (header) {
      op = header.op;
      block++;
      continue;
    }
    // Scan words rather than whitespace-separated tokens. Splitting on spaces
    // read `G0X10Y20` — legal on GRBL, and typed by hand into the custom program
    // start/end blocks — as ONE token whose coordinates were then dropped
    // entirely, so that move was invisible to every check below. See cam/gcodeWords.
    const words = lexWords(raw);
    if (words.length === 0) continue;

    let hasX = false,
      hasY = false,
      hasZ = false,
      sawCoord = false;
    // Per-line, never carried forward: G53 is non-modal.
    let machineFrame = false;
    // The centre words belong to their own line too.
    let i: number | undefined, j: number | undefined;
    // Work-frame position before this line, so a G53 line can be recorded without
    // its machine coordinates leaking into the position later lines are judged
    // against. See the restore below.
    const wasX = x,
      wasY = y,
      wasZ = z;
    let nextMotion: 0 | 1 | 2 | 3 | null = motion;

    for (const { letter, value: val } of words) {
      if (letter === "G") {
        const g = Math.round(val);
        if (g === 0 || g === 1 || g === 2 || g === 3) nextMotion = g;
        else if (g === 53) machineFrame = true;
        else if (g === 93) invTime = true;
        else if (g === 94) invTime = false;
        // Other non-motion G-words (G17/G20/G21/G90/…) leave modal state untouched.
        continue;
      }
      switch (letter) {
        case "X":
          x = val;
          hasX = true;
          sawCoord = true;
          break;
        case "Y":
          y = val;
          hasY = true;
          sawCoord = true;
          break;
        case "Z":
          z = val;
          hasZ = true;
          sawCoord = true;
          break;
        case "I":
          i = val;
          break;
        case "J":
          j = val;
          break;
        case "F":
          f = val;
          break;
      }
    }

    motion = nextMotion;
    // A move is emitted only when this line carried coordinates under an active
    // motion mode (a bare `F1000` or a `G90` line moves nothing). The "before"
    // position (px/py/pz) is threaded in afterwards from the prior move.
    if (sawCoord && motion !== null) {
      moves.push({
        line: lineNo,
        motion,
        px: 0,
        py: 0,
        pz: 0,
        x,
        y,
        z,
        hasX,
        hasY,
        hasZ,
        ...(motion === 2 || motion === 3 ? { i, j } : {}),
        f,
        invTime,
        machineFrame,
        op,
        block,
      });
    }

    // Where the tool sits in WORK coordinates after a G53 move is unknowable —
    // nothing in the program records the offset between the two frames. Carrying
    // the machine numbers forward is worse than admitting that: a `G53 G0 Z-5`
    // retract left the NEXT move with a "before" Z of −5, so an innocent `G0 Z5`
    // read as engaged in material at whatever XY was current, and on a stock that
    // does not straddle the origin that produced a confident out-of-bounds error
    // — on the machine-coordinate retract this app's own Machine Settings
    // recommends. Leaving the work-frame position untouched is the honest
    // approximation: the tool has moved, but not to anywhere we can name.
    if (machineFrame) {
      x = wasX;
      y = wasY;
      z = wasZ;
    }
  }

  // Thread each move's "before" position from the previous move's "after"
  // (simpler and less error-prone than tracking it inline through the modal words).
  let prevX = 0,
    prevY = 0,
    prevZ = zTop;
  for (const m of moves) {
    m.px = prevX;
    m.py = prevY;
    m.pz = prevZ;
    // A machine-frame move stores coordinates in the OTHER frame, so propagating
    // them as the next move's "before" position is what actually produced the
    // false out-of-bounds error — the parse loop's restore alone cannot fix it,
    // because this pass reads the stored move, not the running position.
    if (m.machineFrame) continue;
    prevX = m.x;
    prevY = m.y;
    prevZ = m.z;
  }
  return moves;
}
