/**
 * What the person at the machine has to know before pressing start, read back
 * from the finished program: which bits go in and in what order, whether the
 * program stops for each, how fast it turns and moves, how deep it cuts, and how
 * far past the board it reaches. For a laser: the power, speed and passes.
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

/**
 * How fast some toolpaths of one bit run. Every speed the program uses is kept: a
 * toolpath that ramps in slower than it cuts has two cutting feeds, not one.
 */
export interface CutRates {
  /** The toolpaths that run at exactly these rates, in order. */
  ops: string[];
  /** Spindle speeds, rpm. 0: the program sets none, so the person has to. Empty: nothing turns. */
  rpm: number[];
  /** Feeds along the cut, mm/min, slowest first. */
  cut: number[];
  /** Feeds straight down, mm/min, slowest first. */
  plunge: number[];
  /** The feed is written as a time for each move (G93, a cylinder), so there is no one number. */
  perMove: boolean;
}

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
  /** Its speeds and feeds: one entry when all its toolpaths share them, else one for each set. */
  rates: CutRates[];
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
  [/^Thread Mill/, "thread-mill"],
];

const kindOf = (label: string): BitLoad["kind"] =>
  KINDS.find(([re]) => re.test(label))?.[1] ?? "end-mill";

/** The bit named on a toolpath's header line, or null when `line` is not one. */
export function headerBit(line: string): { kind: BitLoad["kind"]; diameter?: number } | null {
  const at = TOOLPATH.exec(line);
  if (!at) return null;
  return { kind: kindOf(at[4]), ...(at[3] ? { diameter: Number(at[3]) } : {}) };
}

/** Rounded to the program's own three decimals, so sums do not print as 0.30000000000000004. */
const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0;

/** What a toolpath was seen doing, and the bit that does it. */
interface Seen {
  line: number;
  name: string;
  bit: BitLoad;
  rpm: Set<number>;
  cut: Set<number>;
  plunge: Set<number>;
  /** Feeds of moves that go down while they travel: a ramp, or the shape of the cut itself. */
  slope: Set<number>;
  perMove: boolean;
}

/** From this line on: the spindle's speed, 0 when it is started without one, null when it is off. */
interface Spindle {
  line: number;
  rpm: number | null;
}

/** The bits in the order they are loaded, each with the line its first toolpath starts on. */
function loads(gcode: string): {
  loaded: { bit: BitLoad; line: number }[];
  toolpaths: Seen[];
  spindle: Spindle[];
} {
  const out: { bit: BitLoad; line: number }[] = [];
  const toolpaths: Seen[] = [];
  const spindle: Spindle[] = [];
  let speed = 0;
  let turning = false;
  const see = (line: number, name: string, bit: BitLoad) =>
    toolpaths.push({
      line,
      name,
      bit,
      rpm: new Set(),
      cut: new Set(),
      plunge: new Set(),
      slope: new Set(),
      perMove: false,
    });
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
      const words = lexWords(stripComments(raw));
      const starts = words.some((w) => w.letter === "M" && (w.value === 3 || w.value === 4));
      const stops = words.some((w) => w.letter === "M" && w.value === 5);
      // An S is a spindle speed with an M3 or on a line of its own. In a pause it is seconds.
      const s = words.find((w) => w.letter === "S");
      const sets = s !== undefined && (starts || words.length === 1);
      if (sets) speed = s.value;
      if (starts) turning = true;
      if (stops) turning = false;
      if (sets || starts || stops) spindle.push({ line: i + 1, rpm: turning ? speed : null });
      for (const { letter, value } of words) {
        if (letter !== "M") continue;
        if (value === 6) changer = true;
        // M600 is Smoothieware's pause; its M0 does nothing.
        if (value === 0 || value === 1 || value === 600) stopped = true;
      }
      return;
    }
    const [, name, tool, diameter, label] = at;
    const kind = kindOf(label);
    const last = out.at(-1)?.bit;
    if (last && !changer && !byHand) {
      last.ops.push(name);
      see(i + 1, name, last);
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
        rates: [],
        depth: 0,
      },
    });
    see(i + 1, name, out[out.length - 1].bit);
    changer = byHand = stopped = false;
  });
  return { loaded: out, toolpaths, spindle };
}

const ascending = (values: Set<number>): number[] => [...values].sort((a, b) => a - b);

/** Add what one toolpath was seen doing to its bit, beside any toolpath that does the same. */
function addRates(seen: Seen): void {
  // A ramp at the plunge feed is part of going in, and that feed is already named. Any
  // other feed on a slope is one it cuts at.
  for (const f of seen.slope) if (!seen.plunge.has(f) || seen.cut.size === 0) seen.cut.add(f);
  const rates = {
    rpm: ascending(seen.rpm),
    cut: ascending(seen.cut),
    plunge: ascending(seen.plunge),
    perMove: seen.perMove,
  };
  // It moves nothing at a feed: there is no speed to give.
  if (!rates.perMove && rates.cut.length + rates.plunge.length === 0) return;
  const same = seen.bit.rates.find(({ ops: _, ...r }) => JSON.stringify(r) === JSON.stringify(rates));
  if (same) same.ops.push(seen.name);
  else seen.bit.rates.push({ ops: [seen.name], ...rates });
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
  const { loaded: bits, toolpaths, spindle } = loads(gcode);
  const { bounds } = ctx;
  const past = { left: 0, right: 0, front: 0, back: 0 };
  let low = ctx.zTop;
  let at = 0;
  let path = -1;
  let turn = -1;
  for (const m of parseMoves(gcode, ctx.zTop)) {
    while (at + 1 < bits.length && m.line > bits[at + 1].line) at++;
    while (path + 1 < toolpaths.length && m.line > toolpaths[path + 1].line) path++;
    while (turn + 1 < spindle.length && m.line >= spindle[turn + 1].line) turn++;
    // `op` is unset in the owner's own start and end blocks.
    if (m.motion !== 0 && m.op !== undefined && path >= 0) {
      const seen = toolpaths[path];
      const travels = m.motion !== 1 || m.x !== m.px || m.y !== m.py;
      const down = m.z < m.pz - 1e-9;
      if (m.invTime) seen.perMove = true;
      else if (m.f > 0 && (travels || down)) {
        (!down ? seen.cut : travels ? seen.slope : seen.plunge).add(m.f);
      }
      const rpm = spindle[turn]?.rpm ?? null;
      if (seen.bit.kind !== "drag-knife") seen.rpm.add(rpm ?? 0);
    }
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
  for (const seen of toolpaths) addRates(seen);
  return {
    bits: bits.map((b) => b.bit),
    depth: r3(ctx.zTop - low),
    below: r3(ctx.zBottom - low),
    past: { left: r3(past.left), right: r3(past.right), front: r3(past.front), back: r3(past.back) },
  };
}

/** What the beam does along one toolpath. */
export interface BeamCut {
  name: string;
  /** Percent, as typed. The program's own number for it depends on the controller. */
  percent: number;
  /** The power as the program writes it: S0 to S1000, S0 to S255 or S0 to S1. */
  s: number;
  /** The power follows a picture, and `percent` is the most it gets to. */
  varies: boolean;
  /** mm/min, slowest first. */
  feed: number[];
  passes: number;
}

export interface LaserFacts {
  /** A toolpath that never fires is null, so the list keeps step with the job's toolpaths. */
  cuts: (BeamCut | null)[];
}

/** `; --- <type> "<name>"  power:80% (S800)  passes:2  feed:300mm/min ---` (cam/lasergcode.ts). */
const BEAM = /^; --- .*?"(.*)" {2}power:([\d.]+)% \(S[\d.]+\) {2}passes:(\d+) /;

/**
 * Read a laser program. Power and speed come from its S and F words. The percentage and
 * the number of passes are only in the line above each toolpath, because the machine is
 * never told them.
 */
export function laserFacts(gcode: string): LaserFacts {
  const cuts: LaserFacts["cuts"] = [];
  let head: { name: string; percent: number; passes: number } | null = null;
  let powers = new Set<number>();
  let feeds = new Set<number>();
  let fired = false;
  const close = () => {
    if (!head) return;
    const on = ascending(powers).filter((s) => s > 0);
    cuts.push(
      fired && feeds.size > 0
        ? {
            name: head.name,
            percent: head.percent,
            s: on.at(-1) ?? 0,
            varies: on.length > 1,
            feed: ascending(feeds),
            passes: head.passes,
          }
        : null,
    );
    head = null;
    powers = new Set();
    feeds = new Set();
    fired = false;
  };
  for (const raw of gcode.split(/\r?\n/)) {
    if (raw.startsWith("; --- ")) {
      close();
      const at = BEAM.exec(raw);
      if (at) head = { name: at[1], percent: Number(at[2]), passes: Number(at[3]) };
      continue;
    }
    for (const { letter, value } of lexWords(raw)) {
      if (letter === "G" && value >= 1 && value <= 3) fired = true;
      else if (letter === "S") powers.add(value);
      else if (letter === "F") feeds.add(value);
    }
  }
  close();
  return { cuts };
}
