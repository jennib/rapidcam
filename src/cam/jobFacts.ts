/**
 * What the person at the machine has to know before pressing start, read back
 * from the finished program: which bits go in and in what order, whether the
 * program stops for each, how deep it cuts, and how far past the board it
 * reaches.
 *
 * Read from the PROGRAM, never from the toolpath settings. A summary made from
 * the settings would agree with the drawing even when the program does something
 * else, and the program is what the machine runs.
 *
 * It reads a program the built-in posts wrote. For a post plugin, pass the GRBL
 * program it was rewritten from: the pre-flight already holds the two to each
 * other move by move (cam/postCheck.ts).
 */

import { lexWords, stripComments } from "./gcodeWords";
import type { LintContext } from "./lint";
import { EPS, type Move, parseMoves } from "./moveStream";
import type { ToolType } from "./types";

/**
 * How a bit gets into the spindle.
 *  - `first`: it has to be in before the program starts.
 *  - `changer`: the machine loads it (an active M6).
 *  - `stops`: the program stops so it can be changed by hand.
 *  - `runs-on`: it has to be changed by hand and the program does NOT stop; only
 *    a sender that pauses on the note in the program will.
 */
export type BitChange = "first" | "changer" | "stops" | "runs-on";

/** One loading of a bit. A bit that comes back later in the job is a second one. */
export interface BitLoad {
  tool: number;
  kind: ToolType | "drag-knife";
  /** mm; absent for a drag knife, which has an offset instead. */
  diameter?: number;
  /** A V-bit's included angle or a drill's tip angle, degrees. */
  angle?: number;
  change: BitChange;
  /** The toolpaths it cuts before the next change, in order. */
  ops: string[];
  /** The deepest it goes below the top of the stock, mm: at least how far it must stick out. */
  depth: number;
}

export interface JobFacts {
  bits: BitLoad[];
  /** The deepest cut below the top of the stock, mm. 0 when nothing is cut. */
  depth: number;
  /** How far that is past the underside, mm. Negative: that much is left standing. */
  below: number;
  /**
   * How far the edge of the bit goes past each side of the stock while it is
   * below the top, mm. 0 where it stays inside. This is what a clamp or a
   * screw beside the board has to keep clear of.
   */
  past: { left: number; right: number; front: number; back: number };
}

/**
 * `; --- <type> "<name>"  T1 dia 6mm End Mill  depth:…`: greedy, so quotes in a name
 * stay in it. The post writes `⌀` as `dia ` and `°` as `deg` (postprocessors/base.ts).
 */
const TOOLPATH = /^; --- .*?"(.*)" {2}T(\d+) (?:(?:dia |⌀)([\d.]+)mm )?(.+?) {2}depth:/;

const KINDS: [RegExp, BitLoad["kind"]][] = [
  [/^Drag Knife/, "drag-knife"],
  [/^V-Bit/, "v-bit"],
  [/^Ball Nose/, "ball-nose"],
  [/^Drill/, "drill"],
  [/^Tapered Ball Nose/, "tapered-ball-nose"],
  [/^End Mill/, "end-mill"],
];

/** Rounded to the program's own three decimals, so sums do not print as 0.30000000000000004. */
const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0;

/** The bits in the order they are loaded, each with the line its first toolpath starts on. */
function loads(gcode: string): { bit: BitLoad; line: number }[] {
  const out: { bit: BitLoad; line: number }[] = [];
  let changer = false;
  let byHand = false;
  let stopped = false;
  gcode.split(/\r?\n/).forEach((raw, i) => {
    if (raw.startsWith("; *** Manual tool change to T")) {
      byHand = true;
      // Only a stop AFTER the note is this change's: an M0 of the owner's own, in
      // the start block, waits for something else.
      stopped = false;
      return;
    }
    const at = TOOLPATH.exec(raw);
    if (!at) {
      for (const { letter, value } of lexWords(stripComments(raw))) {
        if (letter !== "M") continue;
        if (value === 6) changer = true;
        // M600 is Smoothieware's pause; its M0 does nothing.
        if (value === 0 || value === 1 || value === 600) stopped = true;
      }
      return;
    }
    const [, name, tool, diameter, label] = at;
    const kind = KINDS.find(([re]) => re.test(label))?.[1] ?? "end-mill";
    const last = out.at(-1)?.bit;
    if (last && !changer && !byHand) {
      last.ops.push(name);
      return;
    }
    const angle = /\((?:tip )?([\d.]+)(?:deg|°)\)/.exec(label);
    out.push({
      line: i + 1,
      bit: {
        tool: Number(tool),
        kind,
        ...(diameter ? { diameter: Number(diameter) } : {}),
        ...(angle ? { angle: Number(angle[1]) } : {}),
        change: changer ? "changer" : !last ? "first" : stopped ? "stops" : "runs-on",
        ops: [name],
        depth: 0,
      },
    });
    changer = byHand = stopped = false;
  });
  return out;
}

/** The furthest X and Y a move gets to on the way, arcs followed out to their sides. */
function span(m: Move): { x0: number; x1: number; y0: number; y1: number } {
  const xs = [m.px, m.x];
  const ys = [m.py, m.y];
  if ((m.motion === 2 || m.motion === 3) && (m.i || m.j)) {
    const cx = m.px + (m.i ?? 0);
    const cy = m.py + (m.j ?? 0);
    const radius = Math.hypot(m.i ?? 0, m.j ?? 0);
    const full = Math.hypot(m.x - m.px, m.y - m.py) < 1e-6;
    const from = Math.atan2(m.py - cy, m.px - cx);
    const to = Math.atan2(m.y - cy, m.x - cx);
    const turn = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const swept = full ? 2 * Math.PI : turn(m.motion === 3 ? to - from : from - to);
    for (const side of [0, 1, 2, 3]) {
      const a = (side * Math.PI) / 2;
      if (turn(m.motion === 3 ? a - from : from - a) > swept) continue;
      xs.push(cx + radius * Math.cos(a));
      ys.push(cy + radius * Math.sin(a));
    }
  }
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

/** Read the facts from `gcode`, measured against the stock `ctx` describes. */
export function jobFacts(
  gcode: string,
  ctx: Pick<LintContext, "bounds" | "zTop" | "zBottom">,
): JobFacts {
  const bits = loads(gcode);
  const { bounds } = ctx;
  const past = { left: 0, right: 0, front: 0, back: 0 };
  let low = ctx.zTop;
  let at = 0;
  for (const m of parseMoves(gcode, ctx.zTop)) {
    while (at + 1 < bits.length && m.line > bits[at + 1].line) at++;
    // Machine coordinates cannot be compared with the stock.
    if (m.machineFrame) continue;
    const z = Math.min(m.pz, m.z);
    if (z >= ctx.zTop - EPS) continue;
    const bit = bits[at]?.bit;
    if (m.motion !== 0) {
      low = Math.min(low, z);
      if (bit) bit.depth = Math.max(bit.depth, r3(ctx.zTop - z));
    }
    const radius = (bit?.diameter ?? 0) / 2;
    const s = span(m);
    past.left = Math.max(past.left, bounds.xMin - (s.x0 - radius));
    past.right = Math.max(past.right, s.x1 + radius - bounds.xMax);
    past.front = Math.max(past.front, bounds.yMin - (s.y0 - radius));
    past.back = Math.max(past.back, s.y1 + radius - bounds.yMax);
  }
  return {
    bits: bits.map((b) => b.bit),
    depth: r3(ctx.zTop - low),
    below: r3(ctx.zBottom - low),
    past: { left: r3(past.left), right: r3(past.right), front: r3(past.front), back: r3(past.back) },
  };
}
